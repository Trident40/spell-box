/* sb-stmungos's page. Two things live here: the "gravely wounded" screen a fallen player looks at
   while they wait for a Healer, and the Healer's Office (the wounded, the ward, patient notes, the
   stores and, for the Healer-in-Charge, staff). The client script drives both with Web.emit; every
   request from the Office goes back through send('call'). */

import { formatCoins, type MungosCasualty, type MungosPatient, type MungosRecord } from '@spellbox/sdk';
import { $, el, glyph, glyphUrl, language, on, onLanguage, send, t, translatePage, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);
// The heart on the wounded screen is the same hand-inked one the HUD uses.
document.documentElement.style.setProperty('--sb-heart', glyphUrl('heart'));

/* =====================================================================================
 * Lying wounded
 * ===================================================================================== */

interface Wounded { secondsLeft: number; waitLeft: number; healers: number; cause: string; claimedBy: string | null; key: string }

const downBox = $('#down');
let wounded: (Wounded & { at: number; total: number }) | null = null;
let downTimer: ReturnType<typeof setInterval> | null = null;

const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};

function drawDown() {
  const w = wounded;
  if (!w) return;
  const gone = (Date.now() - w.at) / 1000;
  const left = Math.max(0, Math.ceil(w.secondsLeft - gone));
  const wait = Math.max(0, Math.ceil(w.waitLeft - gone));
  (downBox.querySelector('.cause') as HTMLElement).textContent = t(`mungos.ui.down.cause.${['creature', 'curse'].includes(w.cause) ? w.cause : 'accident'}`);
  (downBox.querySelector('.clock') as HTMLElement).textContent = clock(left);
  (downBox.querySelector('.sand i') as HTMLElement).style.width = `${Math.max(0, Math.min(100, (left / Math.max(1, w.total)) * 100))}%`;
  (downBox.querySelector('.help') as HTMLElement).textContent = w.claimedBy
    ? t('mungos.ui.down.onTheWay', { name: w.claimedBy })
    : w.healers > 0 ? t('mungos.ui.down.healers', { count: w.healers }) : t('mungos.ui.down.noHealers');
  const ask = downBox.querySelector('.plea') as HTMLElement;
  ask.replaceChildren(...(wait > 0
    ? [t('mungos.ui.down.wait', { time: clock(wait) })]
    : [el('kbd', {}, w.key), el('span', {}, t('mungos.ui.down.ward'))]));
  ask.classList.toggle('ready', wait <= 0);
  downBox.classList.toggle('claimed', !!w.claimedBy);
}

on('wounded', (p: Wounded | null) => {
  if (downTimer) { clearInterval(downTimer); downTimer = null; }
  if (!p || typeof p.secondsLeft !== 'number') {
    wounded = null;
    if (!downBox.hidden) { downBox.classList.add('leaving'); setTimeout(() => { if (!wounded) { downBox.hidden = true; downBox.classList.remove('leaving'); } }, 500); }
    return;
  }
  // The first word from the server sets how long the sand runs: later ones only top it up.
  const total = wounded ? Math.max(wounded.total, p.secondsLeft) : p.secondsLeft;
  wounded = { ...p, at: Date.now(), total };
  downBox.classList.remove('leaving');
  downBox.hidden = false;
  drawDown();
  downTimer = setInterval(drawDown, 500);
});

/* =====================================================================================
 * The Healer's Office
 * ===================================================================================== */

interface Person { citizenId: string; name: string; session: number | null; distance: number | null }
interface Casualty extends MungosCasualty { distance: number | null; tended: boolean }
interface Patient extends MungosPatient { bedLabel: string | null }
interface Bed { name: string; label: string; kind: 'bed' | 'wing'; taken: number }
interface RemedyView { item: string; label: string; heal: number; revive: number | null; carried: number }
interface Stock { item: string; label: string; price: number; carried: number }
interface Staffer { citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean; senior: boolean; session: number | null }
interface Personnel { job: string; grades: { grade: number; label: string }[]; staff: Staffer[] }
interface Office {
  me: { name: string; job: string; grade: string; powers: string[]; onDuty: boolean; boss: boolean };
  casualties: Casualty[];
  patients: Patient[];
  beds: Bed[];
  healers: number;
  remedies: RemedyView[];
  spells: { revive: number; treat: number };
  stores: Stock[];
  limit: number;
  people: Person[];
  recent: MungosRecord[];
  fund: number | null;
  aurors: boolean;
  personnel?: Personnel | null;
}
interface NotesView { citizenId: string; name: string; online: boolean; wounded: boolean; resting: boolean; records: MungosRecord[] }
interface Hit { citizenId: string; name: string; visits: number; lastAt: string; online: boolean }

type Tab = 'wounded' | 'ward' | 'notes' | 'stores' | 'staff';

const office = $('#office');
const page = office.querySelector('.page') as HTMLElement;
let data: Office | null = null;
let dataAt = 0;
let tab: Tab = 'wounded';
let busy = false;
let session = 0;
let revision = 0;
const drafts = new Map<string, string>();
let shown: NotesView | null = null;
let hits: Hit[] | null = null;
let query = '';

/* ---------------- talking to the client ---------------- */

let nextId = 1;
const waiting = new Map<number, (r: any) => void>();
function call<T = any>(name: string, input: unknown = {}): Promise<T> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, reason: t('mungos.ui.noAnswer') } as T); }, 10_000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    send('call', { id, name, input });
  });
}
on('reply', ({ id, result }: { id: number; result: unknown }) => { const done = waiting.get(id); waiting.delete(id); done?.(result); });

/* ---------------- little helpers ---------------- */

const can = (power: string) => !!data?.me.powers.includes(power);
const money = (n: number) => formatCoins(n, 'long', language());
const locale = () => (language() === 'no' ? 'nb' : language());
const when = (iso: string) => { try { return new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso.slice(0, 16).replace('T', ' '); } };
const metres = (cm: number | null) => (cm === null ? '' : t('mungos.ui.metres', { m: Math.max(1, Math.round(cm / 100)) }));
const fill = (node: HTMLElement, ...kids: Kid[]) => node.replaceChildren(...(kids.filter(Boolean) as (Node | string)[]));
const stamp = (text: string, colour: string) => el('span', { class: `sb-stamp ${colour}` }, text);
const ribbon = (text: string, colour = '', icon?: string) => el('span', { class: `sb-ribbon ${colour}` }, icon ? glyph(icon) : null, text);
const heading = (icon: string, title: string, sub?: string, ...extra: Kid[]) => el('header', { class: 'head' },
  el('div', { class: 'head-text' }, el('h2', {}, glyph(icon), title), sub ? el('p', {}, sub) : null),
  extra.some(Boolean) ? el('div', { class: 'head-actions' }, ...extra) : null);
const button = (label: string, cls: string, onClick: (button: HTMLButtonElement) => void, disabled = false, icon?: string) => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, icon ? glyph(icon) : null, label);
  b.disabled = disabled;
  b.addEventListener('click', () => { if (!busy) onClick(b); });
  return b;
};
const lamp = (lit: boolean, title = '') => { const g = glyph('flame', `sb-lamp ${lit ? 'green' : 'off'}`); if (title) g.setAttribute('aria-label', title); return g; };
const empty = (text: string, icon = 'note') => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));
const typing = (e: Event) => { const n = e.target as HTMLElement | null; return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT'); };
/** Seconds the server gave, less the time since it said so. */
const live = (seconds: number) => Math.max(0, Math.round(seconds - (Date.now() - dataAt) / 1000));
const causeStamp = (cause: string | null) => (cause === 'curse' ? stamp(t('mungos.ui.cause.curse'), 'red') : cause === 'creature' ? stamp(t('mungos.ui.cause.creature'), 'amber') : cause ? stamp(t('mungos.ui.cause.accident'), 'dim') : null);
const remedyName = (id: string | null) => (!id ? '' : id === 'rennervate' || id === 'episkey' ? t(`mungos.ui.spell.${id}`) : data?.remedies.find((m) => m.item === id)?.label ?? id);

/* ---------------- dialogs and toasts ---------------- */

let closeDialog: ((v: string | null) => void) | null = null;

/** A small sheet over the page (the game's browser has no prompt or confirm). Enter activates the focused button, Escape backs out. */
function ask(question: string, danger = false): Promise<string | null> {
  return new Promise((resolve) => {
    closeDialog?.(null);
    const before = document.activeElement;
    const done = (v: string | null) => {
      shade.remove();
      closeDialog = null;
      if (before instanceof HTMLElement) before.focus();
      resolve(v);
    };
    const yes = button(t('mungos.ui.confirm'), danger ? 'btn-gold danger' : 'btn-gold', () => done('yes'));
    const no = button(t('mungos.ui.cancel'), 'btn-ghost', () => done(null));
    const shade = el('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true' }, el('div', { class: 'ask-box frame' }, el('p', {}, question), el('div', { class: 'row end' }, no, yes)));
    shade.addEventListener('mousedown', (e) => { if (e.target === shade) done(null); });
    closeDialog = done;
    office.append(shade);
    shade.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === no ? yes : no).focus(); }
    });
    (danger ? no : yes).focus();
  });
}

function toast(text: string, kind: 'ok' | 'err' = 'ok') {
  const box = office.querySelector('.toasts') as HTMLElement;
  while (box.childElementCount >= 4) box.firstElementChild?.remove();
  const n = el('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, glyph(kind === 'ok' ? 'check' : 'alert'), el('span', {}, text));
  box.append(n);
  setTimeout(() => n.classList.add('out'), kind === 'err' ? 5000 : 3600);
  setTimeout(() => n.remove(), kind === 'err' ? 5600 : 4200);
}

const take = (state: Office | undefined) => { if (state) { data = state; dataAt = Date.now(); } };

async function act(name: string, input: unknown, success: (r: any) => string) {
  if (busy) return;
  const ticket = session;
  revision++;
  busy = true;
  office.classList.add('busy');
  try {
    const r = await call(name, input);
    if (ticket !== session) return;
    if (!r?.ok) { toast(r?.reason ?? t('mungos.ui.failed'), 'err'); return r; }
    take(r.state);
    toast(success(r));
    return r;
  } finally {
    if (ticket === session) { busy = false; office.classList.remove('busy'); }
  }
}

/* ---------------- the rail ---------------- */

const TABS: { id: Tab; icon: string; key: string; power?: string; boss?: boolean }[] = [
  { id: 'wounded', icon: 'heart', key: 'mungos.ui.tab.wounded' },
  { id: 'ward', icon: 'home', key: 'mungos.ui.tab.ward' },
  { id: 'notes', icon: 'document', key: 'mungos.ui.tab.notes', power: 'records' },
  { id: 'stores', icon: 'potion', key: 'mungos.ui.tab.stores', power: 'dispensary' },
  { id: 'staff', icon: 'users', key: 'mungos.ui.tab.staff', boss: true },
];
const tabsFor = () => TABS.filter((x) => (!x.power || can(x.power)) && (!x.boss || !!data?.personnel));

function go(to: Tab) {
  if (to === tab || busy) return;
  revision++;
  tab = to;
  draw(true);
}

function drawRail() {
  if (!data) return;
  const crest = office.querySelector('.crest') as HTMLElement;
  if (!crest.childElementCount) crest.append(glyph('wand', 'wand'), glyph('wand', 'bone'));
  fill(office.querySelector('.me') as HTMLElement,
    el('div', { class: 'name' }, data.me.name),
    el('div', { class: 'grade' }, data.me.grade),
    el('div', { class: 'job' }, data.me.job),
    ribbon(data.me.onDuty ? t('mungos.ui.onDuty') : t('mungos.ui.offDuty'), data.me.onDuty ? 'green' : 'dim'),
  );
  fill(office.querySelector('.tabs') as HTMLElement, ...tabsFor().map((x, i) => {
    const count = x.id === 'wounded' ? data!.casualties.length : x.id === 'ward' ? data!.patients.length : 0;
    const b = el('button', { class: `tab${tab === x.id ? ' on' : ''}`, type: 'button', title: `${t(x.key)} (${i + 1})` },
      glyph(x.icon), el('span', { class: 'label' }, t(x.key)), count ? el('span', { class: `sb-seal${x.id === 'wounded' ? ' urgent' : ''}` }, String(count)) : el('kbd', {}, String(i + 1)));
    if (tab === x.id) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => go(x.id));
    return b;
  }));
  (office.querySelector('.keys') as HTMLElement).textContent = t(tab === 'notes' ? 'mungos.ui.searchKeys' : 'mungos.ui.keys', { count: tabsFor().length });
}
(office.querySelector('.close') as HTMLElement).addEventListener('click', () => send('close'));

/* ---------------- the wounded ---------------- */

function satchel() {
  if (!data) return null;
  const line = (icon: string, name: string, facts: string, count: string | null) => el('div', { class: 'remedy' }, glyph(icon), el('div', { class: 'who' }, el('b', {}, name), el('small', {}, facts)), count !== null ? el('span', { class: 'count' }, count) : stamp(t('mungos.ui.always'), 'green'));
  const facts = (heal: number, revive: number | null) => [heal > 0 ? t('mungos.ui.heals', { share: heal }) : '', revive !== null ? t('mungos.ui.revives', { share: revive }) : ''].filter(Boolean).join(' · ');
  return el('section', { class: 'col' },
    el('h3', {}, t('mungos.ui.yourKit')),
    el('div', { class: 'cells' },
      can('revive') ? line('wand', t('mungos.ui.spell.rennervate'), facts(0, data.spells.revive), null) : null,
      can('treat') ? line('wand', t('mungos.ui.spell.episkey'), facts(data.spells.treat, null), null) : null,
      ...data.remedies.map((m) => { const row = line('potion', m.label, facts(m.heal, m.revive), `×${m.carried}`); if (!m.carried) row.classList.add('none'); return row; }),
    ),
    el('p', { class: 'hint' }, t('mungos.ui.kitHint')),
  );
}

function drawWounded() {
  if (!data) return;
  const card = (c: Casualty) => el('article', { class: `casualty${c.claimedBy ? ' claimed' : ''}` },
    el('div', { class: 'top' }, el('b', {}, c.name), causeStamp(c.cause), c.tended ? stamp(t('mungos.ui.tended'), 'green') : null,
      el('span', { class: 'left', 'data-left': String(c.secondsLeft) }, clock(live(c.secondsLeft)))),
    el('div', { class: 'facts' },
      c.distance !== null ? el('span', {}, glyph('pin'), metres(c.distance)) : null,
      el('span', {}, glyph('user'), c.claimedBy ? t('mungos.ui.claimedBy', { name: c.claimedBy }) : t('mungos.ui.unclaimed'))),
    el('div', { class: 'row end' },
      can('admit') ? button(t('mungos.ui.admit'), 'btn-ghost small', async () => {
        if (!(await ask(t('mungos.ui.admitSure', { name: c.name })))) return;
        void act('admit', { citizenId: c.citizenId }, () => t('mungos.ui.admitted', { name: c.name })).then((r) => { if (r?.ok) draw(); });
      }, false, 'home') : null,
      can('revive') ? button(t('mungos.ui.onMyWay'), 'btn-gold small', () => {
        void act('claim', { citizenId: c.citizenId }, () => t('mungos.ui.marked', { name: c.name })).then((r) => { if (r?.ok) draw(); });
      }, false, 'goto') : null,
    ),
  );
  fill(page,
    heading('heart', t('mungos.ui.tab.wounded'), t('mungos.ui.woundedSub', { count: data.healers })),
    el('div', { class: 'cols flip' },
      el('section', { class: 'col wide' },
        el('h3', {}, t('mungos.ui.waiting')),
        data.casualties.length ? el('div', { class: 'cells' }, ...data.casualties.map(card)) : empty(t('mungos.ui.nobodyWounded'), 'check'),
        el('p', { class: 'hint' }, t('mungos.ui.woundedHint')),
      ),
      satchel(),
    ),
  );
}

/* ---------------- the ward ---------------- */

function drawWard() {
  if (!data) return;
  const inBed = (name: string) => data!.patients.filter((p) => p.bed === name);
  const bed = (b: Bed) => {
    const who = inBed(b.name);
    return el('article', { class: `bed${who.length ? ' taken' : ''} ${b.kind}` }, glyph('home'),
      el('div', { class: 'who' }, el('b', {}, b.label), el('small', {}, who.length ? who.map((p) => p.name).join(', ') : t('mungos.ui.bedFree'))),
      b.kind === 'wing' ? stamp(t('mungos.ui.wing'), 'blue') : null);
  };
  const row = (p: Patient) => el('article', { class: 'patient' }, glyph('heart'),
    el('div', { class: 'who' }, el('b', {}, p.name), el('small', {}, p.bedLabel ?? t('mungos.ui.noBed'))),
    el('span', { class: 'left', 'data-left': String(p.secondsLeft) }, clock(live(p.secondsLeft))),
    can('discharge') ? button(t('mungos.ui.discharge'), 'btn-ghost small', () => {
      void act('discharge', { citizenId: p.citizenId }, () => t('mungos.ui.discharged', { name: p.name })).then((r) => { if (r?.ok) draw(); });
    }) : null,
  );
  fill(page,
    heading('home', t('mungos.ui.tab.ward'), t('mungos.ui.wardSub')),
    data.fund !== null ? el('div', { class: 'treasury' }, glyph('coins'), el('span', {}, t('mungos.ui.fund')), el('b', {}, money(data.fund))) : null,
    el('div', { class: 'cols' },
      el('section', { class: 'col' },
        el('h3', {}, t('mungos.ui.beds')),
        data.beds.length ? el('div', { class: 'cells' }, ...data.beds.map(bed)) : empty(t('mungos.ui.noBeds'), 'home'),
      ),
      el('section', { class: 'col wide' },
        el('h3', {}, t('mungos.ui.resting')),
        data.patients.length ? el('div', { class: 'cells' }, ...data.patients.map(row)) : empty(t('mungos.ui.nobodyResting'), 'check'),
        el('p', { class: 'hint' }, t('mungos.ui.wardHint')),
      ),
    ),
  );
}

/* ---------------- patient notes ---------------- */

async function openNotes(citizenId: string) {
  const ticket = ++revision;
  const r = await call<NotesView & { ok: boolean; reason?: string }>('notes', { citizenId });
  if (ticket !== revision || !can('records')) return;
  if (!r?.ok) { toast(r?.reason ?? t('mungos.ui.failed'), 'err'); return; }
  shown = r;
  tab = 'notes';
  draw(true);
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
function runSearch(q: string) {
  const ticket = session;
  query = q;
  if (searchTimer) clearTimeout(searchTimer);
  if (q.trim().length < 2) { hits = null; drawHits(); return; }
  searchTimer = setTimeout(async () => {
    const r = await call<{ ok: boolean; hits?: Hit[] }>('search', { query: q });
    if (ticket !== session || query !== q) return;
    hits = r?.ok ? r.hits ?? [] : [];
    drawHits();
  }, 250);
}

function drawHits() {
  const box = page.querySelector('.hits') as HTMLElement | null;
  if (!box || !data) return;
  const rows: Hit[] = hits ?? data.people.slice(0, 12).map((p) => ({ citizenId: p.citizenId, name: p.name, visits: -1, lastAt: '', online: true }));
  fill(box, ...(rows.length ? rows.map((h) => {
    const b = el('button', { class: `person hit${shown?.citizenId === h.citizenId ? ' on' : ''}`, type: 'button' }, lamp(h.online, h.online ? t('mungos.ui.inTown') : t('mungos.ui.away')),
      el('span', { class: 'who' }, el('b', {}, h.name), el('small', {}, h.visits < 0 ? t('mungos.ui.inTown') : [t('mungos.ui.visits', { count: h.visits }), h.lastAt ? when(h.lastAt) : ''].filter(Boolean).join(' · '))));
    b.addEventListener('click', () => { void openNotes(h.citizenId); });
    return b;
  }) : [empty(t('mungos.ui.noHits'), 'search')]));
}

function recordCard(r: MungosRecord & { reported?: boolean }, withName: boolean) {
  const reported = r.reported;
  const notes = el('textarea', { class: 'input notes', maxlength: '500', placeholder: t('mungos.ui.notesPlaceholder'), 'aria-label': t('mungos.ui.notes') }) as HTMLTextAreaElement;
  notes.value = drafts.get(r.ref) ?? r.notes;
  const save = button(t('mungos.ui.save'), 'btn-ghost small', async () => {
    const submitted = notes.value;
    const out = await act('write', { ref: r.ref, notes: submitted }, () => t('mungos.ui.saved'));
    if (out?.ok) {
      if (drafts.get(r.ref) === submitted) drafts.delete(r.ref);
      for (const entry of [...(data?.recent ?? []), ...(shown?.records ?? [])]) {
        if (entry.ref === r.ref) entry.notes = out.record.notes;
      }
      draw();
    }
  }, notes.value === r.notes);
  notes.addEventListener('input', () => {
    save.disabled = notes.value === r.notes;
    if (save.disabled) drafts.delete(r.ref); else drafts.set(r.ref, notes.value);
  });
  const kind = { revived: 'gold', treated: 'green', admitted: 'blue', discharged: 'dim' }[r.kind] ?? 'dim';
  return el('article', { class: `case ${r.kind}` },
    el('div', { class: 'top' }, el('b', {}, r.ref), stamp(t(`mungos.ui.kind.${r.kind}`), kind), causeStamp(r.cause), reported ? stamp(t('mungos.ui.reported'), 'red') : null, el('span', { class: 'date' }, when(r.createdAt))),
    withName ? el('div', { class: 'who' }, r.patient) : null,
    el('div', { class: 'facts' },
      el('span', {}, glyph('user'), r.healer),
      r.remedy ? el('span', {}, glyph(r.remedy === 'rennervate' || r.remedy === 'episkey' ? 'wand' : 'potion'), remedyName(r.remedy)) : null,
      r.fee > 0 ? el('span', {}, glyph('coins'), money(r.fee)) : null),
    can('records') ? notes : null,
    el('div', { class: 'row end' },
      data?.aurors && r.cause === 'curse' && !reported ? button(t('mungos.ui.report'), 'btn-ghost small danger', async () => {
        if (!(await ask(t('mungos.ui.reportSure', { name: r.patient })))) return;
        const out = await act('report', { ref: r.ref, notes: notes.value }, (x) => t('mungos.ui.reportSent', { ref: x.ref }));
        if (out?.ok) {
          for (const entry of [...(data?.recent ?? []), ...(shown?.records ?? [])]) {
            if (entry.ref === r.ref) Object.assign(entry, { reported: true });
          }
          draw();
        }
      }, false, 'shield') : null,
      save),
  );
}

function drawNotes() {
  if (!data) return;
  const box = el('input', { class: 'input search files', placeholder: t('mungos.ui.searchNotes'), 'aria-label': t('mungos.ui.searchNotes') }) as HTMLInputElement;
  box.value = query;
  box.addEventListener('input', () => runSearch(box.value));
  const file = shown;
  fill(page,
    heading('document', t('mungos.ui.tab.notes'), t('mungos.ui.notesSub')),
    el('div', { class: 'cols' },
      el('section', { class: 'col' }, box, el('div', { class: 'people hits' })),
      el('section', { class: 'col wide' },
        file ? el('div', { class: 'chosen' }, lamp(file.online), el('div', { class: 'who' }, el('b', {}, file.name), el('small', {}, t('mungos.ui.visits', { count: file.records.length }))),
          el('div', { class: 'marks' }, file.wounded ? stamp(t('mungos.ui.isWounded'), 'red') : null, file.resting ? stamp(t('mungos.ui.isResting'), 'blue') : null),
          button(t('mungos.ui.back'), 'btn-ghost small', () => { revision++; shown = null; draw(); })) : el('h3', {}, t('mungos.ui.recent')),
        (() => {
          const list = file ? file.records : data!.recent;
          return list.length ? el('div', { class: 'cases' }, ...list.map((r) => recordCard(r, !file))) : empty(t(file ? 'mungos.ui.noNotes' : 'mungos.ui.noRecent'), 'document');
        })(),
      ),
    ),
  );
  drawHits();
}

/* ---------------- the stores ---------------- */

function drawStores() {
  if (!data) return;
  const limit = data.limit;
  const shelf = (s: Stock) => el('article', { class: 'shelf' }, glyph('potion'),
    el('div', { class: 'who' }, el('b', {}, s.label), el('small', {}, (() => { const m = data!.remedies.find((x) => x.item === s.item); return m ? [m.heal > 0 ? t('mungos.ui.heals', { share: m.heal }) : '', m.revive !== null ? t('mungos.ui.revives', { share: m.revive }) : ''].filter(Boolean).join(' · ') : ''; })())),
    el('span', { class: 'count' }, t('mungos.ui.carrying', { count: s.carried, limit })),
    el('span', { class: 'price' }, s.price > 0 ? money(s.price) : t('mungos.ui.free')),
    button(t('mungos.ui.draw'), 'btn-gold small', (selected) => {
      const ticket = session;
      for (const b of Array.from(page.querySelectorAll<HTMLButtonElement>('.shelf button'))) {
        b.disabled = true;
      }
      selected.setAttribute('aria-busy', 'true');
      selected.textContent = t('mungos.ui.pending');
      void act('draw', { item: s.item, count: 1 }, () => t('mungos.ui.drawn', { item: s.label })).then(() => { if (ticket === session && tab === 'stores') draw(); });
    }, s.carried >= limit, 'plus'),
  );
  fill(page,
    heading('potion', t('mungos.ui.tab.stores'), t('mungos.ui.storesSub', { limit })),
    data.stores.length ? el('div', { class: 'cells' }, ...data.stores.map(shelf)) : empty(t('mungos.ui.storesEmpty'), 'potion'),
  );
}

/* ---------------- staff (the Healer-in-Charge) ---------------- */

function drawStaff() {
  const staff = data?.personnel;
  if (!data || !staff) return;
  const inHouse = new Set(staff.staff.map((s) => s.citizenId));
  const row = (s: Staffer) => {
    const pick = el('select', { class: 'input grade', 'aria-label': t('mungos.ui.setGrade') }) as HTMLSelectElement;
    pick.append(...staff.grades.map((g) => el('option', { value: String(g.grade) }, g.label)));
    pick.value = String(s.grade);
    const set = button(t('mungos.ui.setGrade'), 'btn-ghost small', () => {
      const grade = Number(pick.value);
      const label = staff.grades.find((g) => g.grade === grade)?.label ?? pick.value;
      void act('promote', { citizenId: s.citizenId, grade }, () => t('mungos.ui.gradeSet', { name: s.name, grade: label })).then((r) => { if (r?.ok) draw(); });
    }, true);
    pick.addEventListener('change', () => { set.disabled = Number(pick.value) === s.grade; });
    return el('article', { class: `staffer${s.onDuty ? ' duty' : ''}` },
      lamp(s.onDuty, s.onDuty ? t('mungos.ui.onDuty') : t('mungos.ui.offDuty')),
      el('div', { class: 'who' }, el('b', {}, s.name), el('small', {}, [s.gradeLabel, s.session !== null ? `#${s.session}` : ''].filter(Boolean).join(' · '))),
      s.senior ? el('small', { class: 'hint' }, t('mungos.ui.senior')) : el('div', { class: 'row' },
        pick, set,
        button(t('mungos.ui.dismiss'), 'btn-ghost small danger', async () => {
          if (!(await ask(t('mungos.ui.dismissSure', { name: s.name }), true))) return;
          void act('dismiss', { citizenId: s.citizenId }, () => t('mungos.ui.dismissed', { name: s.name })).then((r) => { if (r?.ok) draw(); });
        }),
      ),
    );
  };
  const nearby = data.people.filter((p) => !inHouse.has(p.citizenId));
  fill(page,
    heading('users', t('mungos.ui.tab.staff'), t('mungos.ui.staffSub', { job: staff.job })),
    el('div', { class: 'cols flip' },
      el('section', { class: 'col wide' },
        el('h3', {}, t('mungos.ui.team')),
        staff.staff.length ? el('div', { class: 'cells' }, ...staff.staff.map(row)) : empty(t('mungos.ui.staffEmpty'), 'users'),
      ),
      el('section', { class: 'col' },
        el('h3', {}, t('mungos.ui.recruit')),
        el('p', { class: 'hint' }, t('mungos.ui.recruitHint')),
        el('div', { class: 'people' }, ...(nearby.length ? nearby.map((p) => {
          const b = el('button', { class: 'person', type: 'button' }, el('span', { class: 'who' }, el('b', {}, p.name), el('small', {}, [p.session !== null ? `#${p.session}` : '', metres(p.distance)].filter(Boolean).join(' · '))));
          b.addEventListener('click', async () => {
            if (busy || !(await ask(t('mungos.ui.recruitSure', { name: p.name, job: staff.job })))) return;
            void act('recruit', { citizenId: p.citizenId }, () => t('mungos.ui.offerSent', { name: p.name }));
          });
          return b;
        }) : [empty(t('mungos.ui.nobodyInTown'), 'users')])),
      ),
    ),
  );
}

/* ---------------- opening and closing ---------------- */

function draw(top = false) {
  if (!data) return;
  if (!tabsFor().some((x) => x.id === tab)) tab = 'wounded';
  const scroll = page.scrollTop;
  drawRail();
  ({ wounded: drawWounded, ward: drawWard, notes: drawNotes, stores: drawStores, staff: drawStaff })[tab]();
  page.scrollTop = top ? 0 : scroll;
  page.classList.remove('turn');
  if (top) { void page.offsetWidth; page.classList.add('turn'); }
}

// The clocks on the page run by themselves, and the lists are read again every few seconds:
// the wounded don't wait for a Healer to press refresh.
let ticking: ReturnType<typeof setInterval> | null = null;
let beats = 0;
const stopTicking = () => { if (ticking) { clearInterval(ticking); ticking = null; } };
const startTicking = () => {
  stopTicking();
  beats = 0;
  ticking = setInterval(async () => {
    for (const n of Array.from(page.querySelectorAll<HTMLElement>('[data-left]'))) n.textContent = clock(live(Number(n.dataset.left)));
    if (++beats % 8 || busy || closeDialog || office.hidden || (tab !== 'wounded' && tab !== 'ward')) return;
    const ticket = revision;
    const r = await call<{ ok: boolean; state?: Office }>('office');
    if (ticket !== revision || !r?.ok || office.hidden || busy || closeDialog) return;
    take(r.state);
    draw();
  }, 1000);
};

function resetOffice() {
  session++;
  revision++;
  stopTicking();
  closeDialog?.(null);
  if (searchTimer) clearTimeout(searchTimer);
  for (const done of waiting.values()) done({ ok: false });
  waiting.clear();
  drafts.clear();
  office.querySelector('.toasts')?.replaceChildren();
  query = '';
  busy = false;
  office.classList.remove('busy');
}

on('open', ({ state, tab: want, citizenId }: { state: Office; tab: Tab | null; citizenId: string | null }) => {
  resetOffice();
  take(state);
  shown = null;
  hits = null;
  query = '';
  tab = want ?? 'wounded';
  office.hidden = false;
  office.classList.remove('leaving');
  draw(true);
  startTicking();
  if (citizenId && want === 'notes') void openNotes(citizenId);
});

on('close', () => {
  if (office.hidden) return;
  resetOffice();
  const ticket = session;
  data = null;
  shown = null;
  hits = null;
  office.classList.add('leaving');
  setTimeout(() => { if (ticket !== session) return; page.replaceChildren(); office.hidden = true; office.classList.remove('leaving'); }, 260);
});

window.addEventListener('keydown', (e) => {
  if (office.hidden || !data) return;
  if (closeDialog) {
    if (e.key === 'Escape') { e.preventDefault(); closeDialog(null); }
    return;
  }
  if (e.key === 'Escape') {
    if (typing(e)) { (e.target as HTMLElement).blur(); return; }
    e.preventDefault();
    send('close');
    return;
  }
  if (typing(e) || e.ctrlKey || e.altKey || e.metaKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 9) { const x = tabsFor()[n - 1]; if (x) { e.preventDefault(); go(x.id); } return; }
  if (e.key === '/') {
    const box = page.querySelector<HTMLInputElement>('input.search');
    if (box) { e.preventDefault(); box.focus(); box.select(); }
  }
});

onLanguage(() => { translatePage(); draw(); drawDown(); });

// Tell the client the page is up, so what it sends from now on arrives.
send('ready');
