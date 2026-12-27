/* sb-auror's page: the Auror Office. Case files, the wanted list, criminal records, custody and,
   for the head of a force, personnel. The client script opens it with Web.emit('open'); every
   request goes back through send('call'). */

import { formatCoins, parseCoins, type AurorCase, type AurorCustody, type AurorEvidence, type AurorReport, type AurorWarrant } from '@spellbox/sdk';
import { $, el, glyph, language, on, onLanguage, send, t, translatePage, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

type Outcome = AurorCase['outcome'];
interface Person { citizenId: string; name: string; session: number | null; distance: number | null; restrained: boolean; wand: boolean; custody: boolean; wanted: boolean }
interface Charge { id: string; label: string; fine: number; minutes: number }
interface Prisoner extends AurorCustody { online: boolean; placeLabel: string }
interface Staffer { citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean; senior: boolean; session: number | null }
interface Personnel { job: string; grades: { grade: number; label: string }[]; staff: Staffer[] }
interface Office {
  me: { name: string; job: string; grade: string; powers: string[]; onDuty: boolean; boss: boolean };
  charges: Charge[];
  limits: { maxFine: number; cellMax: number; cellDefault: number; azkabanMax: number; maxReward: number };
  cells: { name: string; label: string; held: number }[];
  azkaban: boolean;
  people: Person[];
  wanted: AurorWarrant[];
  prisoners: Prisoner[];
  recent: AurorCase[];
  treasury: number | null;
  personnel?: Personnel | null;
  investigations?: { reports: AurorReport[]; evidence: Exhibit[] } | null;
}
type Exhibit = AurorEvidence & { label: string };
interface Totals { cases: number; pardoned: number; azkaban: number; fined: number; paid: number; owed: number }
interface RecordView {
  citizenId: string; name: string; online?: boolean; cases: AurorCase[]; warrants: AurorWarrant[];
  totals?: Totals; custody: (AurorCustody & { placeLabel?: string }) | null;
}
interface Hit { citizenId: string; name: string; cases: number; warrants: number; lastAt: string; online: boolean }

type Tab = 'case' | 'wanted' | 'records' | 'custody' | 'files' | 'staff';
type Who = { citizenId: string; name: string };

const office = $('#office');
const page = office.querySelector('.page') as HTMLElement;
let data: Office | null = null;
let tab: Tab = 'case';
let busy = false;

/* ---------------- talking to the client ---------------- */

let nextId = 1;
const waiting = new Map<number, (r: any) => void>();
function call<T = any>(name: string, input: unknown = {}): Promise<T> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, reason: t('auror.ui.noAnswer') } as T); }, 10_000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    send('call', { id, name, input });
  });
}
on('reply', ({ id, result }: { id: number; result: unknown }) => { const done = waiting.get(id); waiting.delete(id); done?.(result); });

/* ---------------- little helpers ---------------- */

const can = (power: string) => !!data?.me.powers.includes(power);
const money = (n: number) => formatCoins(n, 'long', language());
const short = (n: number) => formatCoins(n, 'short', language());
const locale = () => (language() === 'no' ? 'nb' : language());
const when = (iso: string) => { try { return new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso.slice(0, 16).replace('T', ' '); } };
const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};
const metres = (cm: number | null) => (cm === null ? '' : t('auror.ui.metres', { m: Math.max(1, Math.round(cm / 100)) }));
const chargeLabel = (id: string) => data?.charges.find((c) => c.id === id)?.label ?? id;
const fill = (node: HTMLElement, ...kids: Kid[]) => node.replaceChildren(...(kids.filter(Boolean) as (Node | string)[]));
const stamp = (text: string, colour: string) => el('span', { class: `sb-stamp ${colour}` }, text);
const ribbon = (text: string, colour = '', icon?: string) => el('span', { class: `sb-ribbon ${colour}` }, icon ? glyph(icon) : null, text);
const heading = (icon: string, title: string, sub?: string, ...extra: Kid[]) => el('header', { class: 'head' },
  el('div', { class: 'head-text' }, el('h2', {}, glyph(icon), title), sub ? el('p', {}, sub) : null),
  extra.some(Boolean) ? el('div', { class: 'head-actions' }, ...extra) : null);
const button = (label: string, cls: string, onClick: () => void, disabled = false, icon?: string) => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, icon ? glyph(icon) : null, label);
  b.disabled = disabled;
  b.addEventListener('click', () => { if (!busy) onClick(); });
  return b;
};
/** A little flame: lit for someone in town (or on duty), out for someone who isn't. */
const lamp = (lit: boolean, title = '') => { const g = glyph('flame', `sb-lamp ${lit ? 'green' : 'off'}`); if (title) g.setAttribute('aria-label', title); return g; };
const empty = (text: string, icon = 'note') => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));
const person = (citizenId: string | undefined) => data?.people.find((p) => p.citizenId === citizenId);
const typing = (e: Event) => { const n = e.target as HTMLElement | null; return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT'); };

/* ---------------- dialogs and toasts ---------------- */

let closeDialog: ((v: string | null) => void) | null = null;

/**
 * A small sheet over the page (the game's browser has no prompt or confirm). Enter confirms,
 * Escape backs out. Resolves with what was typed ("yes" without an input), or null.
 */
function dialog(opts: { title?: string; body: Kid[]; confirm?: string; input?: boolean; danger?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    closeDialog?.(null);
    const box = el('input', { class: 'input', maxlength: '200' }) as HTMLInputElement;
    const done = (v: string | null) => { shade.classList.add('out'); setTimeout(() => shade.remove(), 160); closeDialog = null; resolve(v); };
    const yes = button(opts.confirm ?? t('auror.ui.confirm'), opts.danger ? 'btn-gold danger' : 'btn-gold', () => { if (!opts.input || box.value.trim()) done(opts.input ? box.value.trim() : 'yes'); });
    const no = button(t('auror.ui.cancel'), 'btn-ghost', () => done(null));
    const shade = el('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true' }, el('div', { class: 'ask-box frame' },
      opts.title ? el('h3', { class: 'ask-title' }, opts.title) : null,
      ...opts.body,
      opts.input ? box : null,
      el('div', { class: 'row end' }, no, yes),
    ));
    shade.addEventListener('mousedown', (e) => { if (e.target === shade) done(null); });
    closeDialog = done;
    office.append(shade);
    (opts.input ? box : yes).focus();
  });
}
const ask = (question: string, input = false, danger = false) => dialog({ body: [el('p', {}, question)], input, danger });

function toast(text: string, kind: 'ok' | 'err' = 'ok') {
  const box = office.querySelector('.toasts') as HTMLElement;
  while (box.childElementCount >= 4) box.firstElementChild?.remove();
  const n = el('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, glyph(kind === 'ok' ? 'check' : 'alert'), el('span', {}, text));
  box.append(n);
  setTimeout(() => n.classList.add('out'), kind === 'err' ? 5000 : 3600);
  setTimeout(() => n.remove(), kind === 'err' ? 5600 : 4200);
}

async function act(name: string, input: unknown, success: (r: any) => string) {
  if (busy) return;
  busy = true;
  office.classList.add('busy');
  try {
    const r = await call(name, input);
    if (!r?.ok) { toast(r?.reason ?? t('auror.ui.failed'), 'err'); return r; }
    if (r.state) data = r.state;
    toast(success(r));
    return r;
  } finally {
    busy = false;
    office.classList.remove('busy');
  }
}

/* ---------------- the rail ---------------- */

const TABS: { id: Tab; icon: string; key: string; power?: string; boss?: boolean; files?: boolean }[] = [
  { id: 'case', icon: 'scroll', key: 'auror.ui.tab.case', power: 'fine' },
  { id: 'wanted', icon: 'megaphone', key: 'auror.ui.tab.wanted' },
  { id: 'records', icon: 'document', key: 'auror.ui.tab.records', power: 'records' },
  { id: 'custody', icon: 'lock', key: 'auror.ui.tab.custody' },
  { id: 'files', icon: 'search', key: 'auror.ui.tab.files', files: true },
  { id: 'staff', icon: 'users', key: 'auror.ui.tab.staff', boss: true },
];
const tabsFor = () => TABS.filter((x) => (!x.power || can(x.power)) && (!x.boss || !!data?.personnel) && (!x.files || !!data?.investigations));

function go(to: Tab) {
  if (to === tab) return;
  tab = to;
  draw(true);
}

function drawRail() {
  if (!data) return;
  const me = office.querySelector('.me') as HTMLElement;
  me.replaceChildren(
    el('div', { class: 'name' }, data.me.name),
    el('div', { class: 'grade' }, data.me.grade),
    el('div', { class: 'job' }, data.me.job),
    ribbon(data.me.onDuty ? t('auror.ui.onDuty') : t('auror.ui.offDuty'), data.me.onDuty ? 'green' : 'dim'),
  );
  const nav = office.querySelector('.tabs') as HTMLElement;
  nav.replaceChildren(...tabsFor().map((x, i) => {
    const count = x.id === 'wanted' ? data!.wanted.length : x.id === 'custody' ? data!.prisoners.length : x.id === 'files' ? data!.investigations?.reports.length ?? 0 : 0;
    const b = el('button', { class: `tab${tab === x.id ? ' on' : ''}`, type: 'button', title: `${t(x.key)} (${i + 1})` },
      glyph(x.icon), el('span', { class: 'label' }, t(x.key)), count ? el('span', { class: 'sb-seal' }, String(count)) : el('kbd', {}, String(i + 1)));
    if (tab === x.id) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => go(x.id));
    return b;
  }));
  const backup = office.querySelector('.backup') as HTMLButtonElement;
  backup.replaceChildren(glyph('alert'), el('span', {}, t('auror.ui.backup')));
  (office.querySelector('.keys') as HTMLElement).textContent = t('auror.ui.keys');
}
(office.querySelector('.backup') as HTMLElement).addEventListener('click', () => { void act('backup', {}, () => t('auror.ui.backupSent')); });
(office.querySelector('.close') as HTMLElement).addEventListener('click', () => send('close'));

/* ---------------- picking someone ---------------- */

const statusMarks = (p: Person | undefined) => (p ? [
  p.restrained ? stamp(t('auror.ui.bound'), 'amber') : null,
  !p.wand ? stamp(t('auror.ui.noWand'), 'dim') : null,
  p.custody ? stamp(t('auror.ui.held'), 'blue') : null,
  p.wanted ? stamp(t('auror.ui.wanted'), 'red') : null,
] : []);

/** People in town (nearest first) with a filter, and a box for anyone who isn't: citizen id or case reference. */
function picker(onPick: (who: Who) => void, opts: { skip?: (p: Person) => boolean; lookup?: boolean } = {}) {
  let filter = '';
  const list = el('div', { class: 'people', role: 'listbox' });
  const rows = () => (data?.people ?? []).filter((p) => !opts.skip?.(p) && (!filter || p.name.toLowerCase().includes(filter) || String(p.session ?? '') === filter));
  const render = () => {
    const shown = rows();
    list.replaceChildren(...(shown.length ? shown.map((p) => {
      const row = el('button', { class: 'person', type: 'button', role: 'option' },
        el('span', { class: 'who' }, el('b', {}, p.name), el('small', {}, [p.session !== null ? `#${p.session}` : '', metres(p.distance)].filter(Boolean).join(' · '))),
        el('span', { class: 'marks' }, ...statusMarks(p)),
      );
      row.addEventListener('click', () => onPick({ citizenId: p.citizenId, name: p.name }));
      return row;
    }) : [empty(filter ? t('auror.ui.nobodyHere') : t('auror.ui.nobodyInTown'), 'users')]));
  };
  const search = el('input', { class: 'input search', placeholder: t('auror.ui.filter'), 'aria-label': t('auror.ui.filter') }) as HTMLInputElement;
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); render(); });
  // Enter takes the first match, which is nearly always the one.
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const first = rows()[0]; if (first) onPick({ citizenId: first.citizenId, name: first.name }); } });
  render();
  if (opts.lookup === false) return el('div', { class: 'picker' }, search, list);
  const lookup = el('input', { class: 'input', placeholder: t('auror.ui.lookupHint'), 'aria-label': t('auror.ui.lookupHint') }) as HTMLInputElement;
  const find = button(t('auror.ui.lookup'), 'btn-ghost small', async () => {
    const q = lookup.value.trim();
    if (!q) return;
    const r = await call('lookup', { query: q });
    if (!r?.ok) return toast(r?.reason ?? t('auror.ui.failed'), 'err');
    onPick({ citizenId: r.citizenId, name: r.name });
  });
  lookup.addEventListener('keydown', (e) => { if (e.key === 'Enter') find.click(); });
  return el('div', { class: 'picker' }, search, list, el('div', { class: 'lookup' }, lookup, find));
}

/** The chosen person, with how things stand for them and a way to pick someone else. */
function chosen(who: Who, onChange: () => void) {
  const p = person(who.citizenId);
  return el('div', { class: 'chosen' },
    lamp(!!p, p ? t('auror.ui.inTown') : t('auror.ui.away')),
    el('div', { class: 'who' },
      el('b', {}, who.name),
      el('small', {}, p ? [p.session !== null ? `#${p.session}` : '', metres(p.distance)].filter(Boolean).join(' · ') || t('auror.ui.inTown') : t('auror.ui.away')),
      el('span', { class: 'marks' }, ...statusMarks(p)),
    ),
    button(t('auror.ui.change'), 'btn-ghost small', onChange),
  );
}

/** Charge cards to tick. */
function chargeGrid(picked: Set<string>, onChange: () => void) {
  return el('div', { class: 'charges' }, ...(data?.charges ?? []).map((c) => {
    const card = el('button', { class: `charge${picked.has(c.id) ? ' on' : ''}`, type: 'button', 'aria-pressed': String(picked.has(c.id)) },
      el('span', { class: 'tick' }, glyph('check')),
      el('span', { class: 'what' }, c.label),
      el('span', { class: 'cost' }, c.fine ? short(c.fine) : '', c.minutes ? el('em', {}, t('auror.ui.minutesShort', { n: c.minutes })) : null),
    );
    card.addEventListener('click', () => {
      if (picked.has(c.id)) picked.delete(c.id); else picked.add(c.id);
      card.classList.toggle('on', picked.has(c.id));
      card.setAttribute('aria-pressed', String(picked.has(c.id)));
      onChange();
    });
    return card;
  }));
}

/* ---------------- case file ---------------- */

const draft = { suspect: null as Who | null, charges: new Set<string>(), notes: '', minutes: '', cell: '', report: '' };
const clearDraft = () => { draft.suspect = null; draft.charges.clear(); draft.notes = ''; draft.minutes = ''; draft.cell = ''; draft.report = ''; };

/** What a case adds up to, worked out the way the Office will (the server has the last word). */
function tally(d: Office) {
  const picked = d.charges.filter((c) => draft.charges.has(c.id));
  const fine = Math.min(picked.reduce((n, c) => n + c.fine, 0), d.limits.maxFine);
  const carries = picked.reduce((n, c) => n + c.minutes, 0);
  const asked = draft.minutes.trim() ? Math.round(Number(draft.minutes)) : NaN;
  const own = Number.isFinite(asked) && asked > 0 ? asked : NaN;
  const cell = Math.min(d.limits.cellMax, Math.max(1, Number.isNaN(own) ? (carries || d.limits.cellDefault) : own));
  const cap = Math.min(carries, d.limits.azkabanMax);
  const azkaban = cap < 1 ? 0 : Math.min(cap, Math.max(1, Number.isNaN(own) ? carries : own));
  return { picked, fine, carries, cell, azkaban };
}

function drawCase() {
  if (!data) return;
  const d = data;
  const totals = el('div', { class: 'totals' });
  const outcomes = el('div', { class: 'outcomes' });
  const notes = el('textarea', { class: 'input notes', placeholder: t('auror.ui.notesHint'), maxlength: '1000', 'aria-label': t('auror.ui.notes') }) as HTMLTextAreaElement;
  notes.value = draft.notes;
  notes.addEventListener('input', () => { draft.notes = notes.value; });

  const lockable = can('cell') || can('azkaban');
  const timeBox = el('input', { class: 'input minutes', type: 'number', min: '1', inputmode: 'numeric', 'aria-label': t('auror.ui.time') }) as HTMLInputElement;
  timeBox.value = draft.minutes;
  timeBox.addEventListener('input', () => { draft.minutes = timeBox.value; refresh(); });
  const cellPick = el('select', { class: 'input cell', 'aria-label': t('auror.ui.cellTime') }) as HTMLSelectElement;
  cellPick.append(el('option', { value: '' }, t('auror.ui.anyCell')), ...d.cells.map((c) => el('option', { value: c.name }, `${c.label}${c.held ? ` (${c.held})` : ''}`)));
  cellPick.value = draft.cell;
  cellPick.addEventListener('change', () => { draft.cell = cellPick.value; });

  const file = async (outcome: Outcome) => {
    if (!draft.suspect) return;
    const sum = tally(d);
    const minutes = outcome === 'cell' ? sum.cell : outcome === 'azkaban' ? sum.azkaban : 0;
    const fine = outcome === 'caution' ? 0 : sum.fine;
    const where = outcome === 'cell' ? (d.cells.find((c) => c.name === draft.cell)?.label ?? t('auror.ui.anyCell')) : outcome === 'azkaban' ? t('auror.ui.azkaban') : '';
    const line = (k: string, v: Kid) => el('div', { class: 'sheet-line' }, el('span', {}, k), el('b', {}, v));
    const ok = await dialog({
      title: t('auror.ui.sheetTitle', { name: draft.suspect.name }),
      confirm: t('auror.ui.sheetFile'),
      danger: outcome === 'azkaban',
      body: [
        el('div', { class: 'sheet' },
          line(t('auror.ui.sheetOutcome'), stamp(t(`auror.ui.outcome.${outcome}`), { caution: 'green', fine: 'amber', cell: 'blue', azkaban: 'red' }[outcome])),
          line(t('auror.ui.charges'), sum.picked.map((c) => c.label).join(' · ')),
          line(t('auror.ui.fine'), fine ? money(fine) : t('auror.ui.none')),
          minutes ? line(t('auror.ui.time'), t('auror.ui.minutes', { n: minutes })) : null,
          where ? line(t('auror.ui.sheetWhere'), where) : null,
        ),
        fine ? el('p', { class: 'hint' }, t('auror.ui.sheetPay')) : null,
      ],
    });
    if (!ok) return;
    const r = await act('charge', {
      citizenId: draft.suspect.citizenId, charges: [...draft.charges], outcome, notes: draft.notes,
      minutes: outcome === 'cell' || outcome === 'azkaban' ? minutes : '', cell: outcome === 'cell' ? draft.cell : '', report: draft.report,
    }, (x) => t('auror.ui.filed', { ref: x.ref }));
    if (!r?.ok) return;
    clearDraft();
    draw(true);
  };

  const warrantInstead = () => {
    if (!draft.suspect) return;
    Object.assign(wdraft, { suspect: { ...draft.suspect }, open: true });
    wdraft.charges = new Set(draft.charges);
    go('wanted');
  };

  function refresh() {
    const sum = tally(d);
    const suspect = person(draft.suspect?.citizenId);
    const away = !!draft.suspect && !suspect;
    const ready = !!draft.suspect && sum.picked.length > 0;
    const bound = !!suspect?.restrained;
    const held = !!suspect?.custody;
    timeBox.placeholder = t('auror.ui.timeHint', { n: sum.carries || d.limits.cellDefault });
    fill(totals,
      el('div', {}, el('span', {}, t('auror.ui.fine')), el('b', {}, sum.fine ? money(sum.fine) : t('auror.ui.none'))),
      can('cell') ? el('div', {}, el('span', {}, t('auror.ui.cellTime')), el('b', {}, ready ? t('auror.ui.minutes', { n: sum.cell }) : t('auror.ui.none'))) : null,
      can('azkaban') ? el('div', { class: sum.azkaban ? 'grave' : '' }, el('span', {}, t('auror.ui.sentence')), el('b', {}, sum.azkaban ? t('auror.ui.minutes', { n: sum.azkaban }) : t('auror.ui.none'))) : null,
    );
    const why = !draft.suspect ? t('auror.ui.pickSuspect') : !sum.picked.length ? t('auror.ui.pickCharges') : '';
    const lockWhy = !ready ? '' : away ? t('auror.ui.awayHint', { name: draft.suspect!.name }) : held ? t('auror.ui.alreadyHeld', { name: draft.suspect!.name })
      : !bound ? t('auror.ui.boundFirst') : '';
    const canLock = ready && !away && bound && !held;
    fill(outcomes,
      why ? el('p', { class: 'hint' }, why) : null,
      el('div', { class: 'row' },
        button(t('auror.ui.caution'), 'btn-ghost', () => void file('caution'), !ready, 'note'),
        button(t('auror.ui.fineOnly'), 'btn-ghost', () => void file('fine'), !ready || !sum.fine, 'coins'),
      ),
      lockable ? el('div', { class: 'row lock' },
        el('label', { class: 'time' }, el('span', {}, t('auror.ui.time')), timeBox),
        can('cell') && d.cells.length ? cellPick : null,
        can('cell') ? button(t('auror.ui.toCell'), 'btn-ghost', () => void file('cell'), !canLock || !d.cells.length, 'key') : null,
        can('azkaban') ? button(t('auror.ui.toAzkaban'), 'btn-gold danger', () => void file('azkaban'), !canLock || !sum.azkaban || !d.azkaban, 'lock') : null,
      ) : null,
      lockable && can('cell') && !d.cells.length ? el('small', { class: 'hint' }, t('auror.ui.noCells')) : null,
      lockable && can('azkaban') && !d.azkaban ? el('small', { class: 'hint' }, t('auror.ui.noAzkaban')) : null,
      lockable && lockWhy ? el('p', { class: `hint${away ? ' warn' : ''}` }, lockWhy) : null,
      away && can('warrant') && ready ? el('div', { class: 'row' }, button(t('auror.ui.warrantInstead'), 'btn-ghost small', warrantInstead, false, 'megaphone')) : null,
    );
  }

  fill(page,
    heading('scroll', t('auror.ui.tab.case'), t('auror.ui.caseSub'),
      draft.report ? ribbon(t('auror.ui.fromReport', { ref: draft.report }), 'amber', 'search') : null,
      draft.suspect || draft.charges.size || draft.notes ? button(t('auror.ui.clear'), 'btn-ghost small', () => { clearDraft(); draw(); }, false, 'undo') : null),
    el('div', { class: 'cols' },
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.suspect')),
        draft.suspect ? chosen(draft.suspect, () => { draft.suspect = null; draw(); }) : picker((who) => { draft.suspect = who; draw(); }),
      ),
      el('section', { class: 'col wide' },
        el('h3', {}, t('auror.ui.charges')),
        chargeGrid(draft.charges, refresh),
        el('h3', {}, t('auror.ui.notes')),
        notes,
        totals,
        outcomes,
      ),
    ),
  );
  refresh();
}

/* ---------------- the wanted list ---------------- */

const wdraft = { suspect: null as Who | null, charges: new Set<string>(), reason: '', reward: '', open: false };

function poster(w: AurorWarrant) {
  const card = el('article', { class: 'poster' },
    el('div', { class: 'ministry' }, t('auror.ui.posterTop')),
    el('h4', {}, t('auror.ui.wantedBig')),
    el('div', { class: 'pname' }, w.suspect),
    person(w.citizenId) ? stamp(t('auror.ui.inTown'), 'red') : null,
    el('div', { class: 'pfor' }, w.charges.map(chargeLabel).join(' · ')),
    w.reason ? el('div', { class: 'preason' }, `“${w.reason}”`) : null,
    w.reward ? el('div', { class: 'preward' }, el('span', {}, t('auror.ui.reward')), el('b', {}, money(w.reward))) : null,
    el('footer', {}, el('span', {}, w.ref), el('span', {}, t('auror.ui.issuedBy', { name: w.issuedBy, when: when(w.createdAt) }))),
    el('div', { class: 'row center' },
      can('records') ? button(t('auror.ui.record'), 'btn-ghost small', () => void openRecord(w.citizenId)) : null,
      can('warrant') ? button(t('auror.ui.withdraw'), 'btn-ghost small', async () => {
        const reason = await ask(t('auror.ui.withdrawWhy'), true);
        if (!reason) return;
        void act('closeWarrant', { ref: w.ref, reason }, () => t('auror.ui.withdrawn', { ref: w.ref })).then(() => draw());
      }) : null,
    ),
  );
  return card;
}

function drawWanted() {
  if (!data) return;
  const d = data;
  const form = () => {
    const reason = el('input', { class: 'input', placeholder: t('auror.ui.reasonHint'), maxlength: '200' }) as HTMLInputElement;
    reason.value = wdraft.reason;
    reason.addEventListener('input', () => { wdraft.reason = reason.value; });
    const reward = el('input', { class: 'input', placeholder: t('auror.ui.rewardHint', { max: short(d.limits.maxReward) }) }) as HTMLInputElement;
    reward.value = wdraft.reward;
    reward.addEventListener('input', () => { wdraft.reward = reward.value; });
    const issue = () => {
      if (!wdraft.suspect) return toast(t('auror.ui.pickSuspect'), 'err');
      if (!wdraft.charges.size) return toast(t('auror.ui.pickCharges'), 'err');
      const amount = wdraft.reward.trim() ? parseCoins(wdraft.reward) : 0;
      if (amount === null) return toast(t('auror.ui.notAmount'), 'err');
      void act('warrant', { citizenId: wdraft.suspect.citizenId, charges: [...wdraft.charges], reason: wdraft.reason, reward: amount }, (r) => t('auror.ui.issued', { ref: r.ref })).then((r) => {
        if (!r?.ok) return;
        Object.assign(wdraft, { suspect: null, reason: '', reward: '', open: false });
        wdraft.charges.clear();
        draw();
      });
    };
    return el('div', { class: 'cols issue' },
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.suspect')),
        wdraft.suspect ? chosen(wdraft.suspect, () => { wdraft.suspect = null; draw(); }) : picker((who) => { wdraft.suspect = who; draw(); }),
      ),
      el('section', { class: 'col wide' },
        el('h3', {}, t('auror.ui.charges')),
        chargeGrid(wdraft.charges, () => {}),
        el('div', { class: 'row' }, reason, reward),
        el('div', { class: 'row end' },
          button(t('auror.ui.cancel'), 'btn-ghost', () => { wdraft.open = false; draw(); }),
          button(t('auror.ui.issue'), 'btn-gold', issue, false, 'megaphone'),
        ),
      ),
    );
  };
  fill(page,
    heading('megaphone', t('auror.ui.tab.wanted'), t('auror.ui.wantedSub'),
      can('warrant') && !wdraft.open ? button(t('auror.ui.newWarrant'), 'btn-gold', () => { wdraft.open = true; draw(); }, false, 'plus') : null),
    wdraft.open && can('warrant') ? form() : null,
    d.wanted.length ? el('div', { class: 'posters' }, ...d.wanted.map(poster)) : empty(t('auror.ui.nobodyWanted'), 'seal'),
  );
}

/* ---------------- records ---------------- */

let shown: RecordView | null = null;
let query = '';
let hits: Hit[] | null = null;
let searchSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const outcomeStamp = (c: AurorCase) => {
  const colour = { caution: 'green', fine: 'amber', cell: 'blue', azkaban: 'red' }[c.outcome];
  return stamp(t(`auror.ui.outcome.${c.outcome}`), colour);
};

function caseRow(c: AurorCase) {
  const row = el('article', { class: `case${c.pardonedAt ? ' pardoned' : ''}${shown ? '' : ' link'}` },
    el('div', { class: 'top' }, el('b', {}, c.ref), outcomeStamp(c), c.pardonedAt ? stamp(t('auror.ui.pardoned'), 'gold') : null, el('span', { class: 'date' }, when(c.createdAt))),
    shown ? null : el('div', { class: 'who' }, glyph('user'), c.suspect),
    el('div', { class: 'for' }, c.charges.map(chargeLabel).join(' · ')),
    el('div', { class: 'facts' },
      c.fine ? el('span', { class: c.finePaid < c.fine && !c.pardonedAt ? 'owing' : '' }, t('auror.ui.finePaid', { paid: short(c.finePaid), fine: short(c.fine) })) : null,
      c.minutes ? el('span', {}, t('auror.ui.minutes', { n: c.minutes })) : null,
      el('span', {}, t('auror.ui.byOfficer', { name: c.officer })),
      c.pardonedAt && c.pardonedBy ? el('span', {}, t('auror.ui.pardonedBy', { name: c.pardonedBy })) : null,
    ),
    c.notes ? el('p', { class: 'notes-text' }, c.notes) : null,
    shown && can('pardon') && !c.pardonedAt ? button(t('auror.ui.pardon'), 'btn-ghost small', async () => {
      if (!(await ask(t('auror.ui.pardonSure', { ref: c.ref })))) return;
      const r = await act('pardon', { ref: c.ref }, () => t('auror.ui.pardonDone', { ref: c.ref }));
      if (r?.ok && shown) await openRecord(shown.citizenId, true); else draw();
    }, false, 'seal') : null,
  );
  // From the latest files, a click opens that person's record.
  if (!shown) { row.tabIndex = 0; row.addEventListener('click', () => void openRecord(c.citizenId)); row.addEventListener('keydown', (e) => { if (e.key === 'Enter') void openRecord(c.citizenId); }); }
  return row;
}

async function openRecord(citizenId: string, keepScroll = false) {
  const r = await call('record', { citizenId });
  if (!r?.ok) return toast(r?.reason ?? t('auror.ui.failed'), 'err');
  shown = r as RecordView;
  if (tab !== 'records') { tab = 'records'; draw(true); } else draw(!keepScroll);
}

function runSearch(now = false) {
  clearTimeout(searchTimer);
  const q = query.trim();
  if (q.length < 2) { hits = null; drawHits(); return; }
  searchTimer = setTimeout(async () => {
    const mine = ++searchSeq;
    const box = page.querySelector('.hits');
    box?.classList.add('loading');
    const r = await call('search', { query: q });
    if (mine !== searchSeq) return;
    hits = r?.ok ? r.hits : [];
    drawHits();
  }, now ? 0 : 250);
}

function drawHits() {
  const box = page.querySelector<HTMLElement>('.hits');
  if (!box) return;
  box.classList.remove('loading');
  if (hits === null) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(...(hits.length ? hits.map((h) => {
    const row = el('button', { class: 'person hit', type: 'button' },
      lamp(h.online),
      el('span', { class: 'who' }, el('b', {}, h.name), el('small', {}, [h.cases || h.warrants ? t('auror.ui.hitCounts', { cases: h.cases, warrants: h.warrants }) : '', h.lastAt ? when(h.lastAt) : ''].filter(Boolean).join(' · '))),
    );
    row.addEventListener('click', () => void openRecord(h.citizenId));
    return row;
  }) : [empty(t('auror.ui.noHits'), 'search')]));
}

function drawRecords() {
  if (!data) return;
  if (!shown) {
    const box = el('input', { class: 'input search files', placeholder: t('auror.ui.searchFiles'), 'aria-label': t('auror.ui.searchFiles') }) as HTMLInputElement;
    box.value = query;
    box.addEventListener('input', () => { query = box.value; runSearch(); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { if (hits?.length === 1) void openRecord(hits[0]!.citizenId); else runSearch(true); } });
    fill(page,
      heading('document', t('auror.ui.tab.records'), t('auror.ui.recordsSub')),
      el('div', { class: 'cols' },
        el('section', { class: 'col' },
          el('h3', {}, t('auror.ui.searchTitle')),
          box,
          el('div', { class: 'people hits', hidden: '' }),
          el('h3', {}, t('auror.ui.lookUp')),
          picker((who) => void openRecord(who.citizenId), { lookup: false }),
        ),
        el('section', { class: 'col wide' }, el('h3', {}, t('auror.ui.recent')), data.recent.length ? el('div', { class: 'cases' }, ...data.recent.map(caseRow)) : empty(t('auror.ui.noCases'), 'document')),
      ),
    );
    drawHits();
    return;
  }
  const r = shown;
  const openW = r.warrants.filter((w) => !w.closedAt);
  const tot = r.totals ?? {
    cases: r.cases.length, pardoned: r.cases.filter((c) => c.pardonedAt).length, azkaban: r.cases.filter((c) => c.outcome === 'azkaban' && !c.pardonedAt).length,
    fined: r.cases.filter((c) => !c.pardonedAt).reduce((n, c) => n + c.fine, 0), paid: r.cases.filter((c) => !c.pardonedAt).reduce((n, c) => n + c.finePaid, 0), owed: 0,
  };
  const here = r.online ?? !!person(r.citizenId);
  fill(page,
    heading('document', r.name, t('auror.ui.recordOf'),
      button(t('auror.ui.back'), 'btn-ghost small', () => { shown = null; draw(true); }, false, 'back')),
    el('div', { class: 'row' },
      ribbon(here ? t('auror.ui.inTown') : t('auror.ui.away'), here ? 'green' : 'dim', here ? 'eye' : 'moon'),
      r.custody ? ribbon(t('auror.ui.inCustody', { place: r.custody.placeLabel ?? (r.custody.kind === 'azkaban' ? t('auror.ui.azkaban') : r.custody.place), time: clock(r.custody.secondsLeft) }), 'blue', 'lock') : null,
      openW.length ? ribbon(t('auror.ui.wantedNow', { ref: openW.map((w) => w.ref).join(', ') }), 'red', 'alert') : null,
      el('span', { class: 'grow' }),
      can('fine') ? button(t('auror.ui.openCase'), 'btn-ghost small', () => { clearDraft(); draft.suspect = { citizenId: r.citizenId, name: r.name }; go('case'); }, false, 'scroll') : null,
      can('warrant') && !openW.length ? button(t('auror.ui.newWarrant'), 'btn-ghost small', () => { Object.assign(wdraft, { suspect: { citizenId: r.citizenId, name: r.name }, open: true }); wdraft.charges.clear(); go('wanted'); }, false, 'megaphone') : null,
    ),
    el('div', { class: 'summary' },
      el('div', {}, el('b', {}, String(tot.cases)), el('span', {}, t('auror.ui.casesCount'))),
      el('div', {}, el('b', {}, String(tot.azkaban)), el('span', {}, t('auror.ui.azkabanCount'))),
      el('div', {}, el('b', {}, short(tot.fined)), el('span', {}, t('auror.ui.finesTotal'))),
      el('div', { class: tot.owed ? 'owing' : '' }, el('b', {}, short(tot.owed)), el('span', {}, t('auror.ui.owed'))),
    ),
    tot.cases > r.cases.length ? el('p', { class: 'hint' }, t('auror.ui.showingLatest', { n: r.cases.length, total: tot.cases })) : null,
    r.cases.length ? el('div', { class: 'cases' }, ...r.cases.map(caseRow)) : empty(t('auror.ui.clean'), 'check'),
    r.warrants.length ? el('h3', {}, t('auror.ui.warrants')) : null,
    ...r.warrants.map((w) => el('div', { class: 'warrant-line' },
      el('b', {}, w.ref),
      w.closedAt ? stamp(w.closedReason === 'served' ? t('auror.ui.served') : t('auror.ui.closed'), 'dim') : stamp(t('auror.ui.open'), 'red'),
      el('span', {}, w.charges.map(chargeLabel).join(' · ')),
      el('span', { class: 'date' }, when(w.createdAt)))),
  );
}

/* ---------------- custody ---------------- */

let ticking: ReturnType<typeof setInterval> | undefined;
const stopTicking = () => { if (ticking) { clearInterval(ticking); ticking = undefined; } };

function drawCustody() {
  if (!data) return;
  const d = data;
  fill(page,
    heading('lock', t('auror.ui.tab.custody'), t('auror.ui.custodySub')),
    d.treasury !== null ? el('div', { class: 'treasury' }, glyph('coins'), el('span', {}, t('auror.ui.treasury')), el('b', {}, money(d.treasury))) : null,
    d.prisoners.length ? el('div', { class: 'cells' }, ...d.prisoners.map((p) => el('article', { class: `prisoner ${p.kind}${p.online ? '' : ' away'}` },
      lamp(p.online, p.online ? t('auror.ui.inTown') : t('auror.ui.away')),
      el('div', { class: 'who' }, el('b', {}, p.name), el('small', {}, [p.placeLabel, p.caseRef, t('auror.ui.since', { when: when(p.since) })].filter(Boolean).join(' · '))),
      el('div', { class: 'left', 'data-left': String(p.secondsLeft), 'data-online': p.online ? '1' : '' }, clock(p.secondsLeft)),
      can('records') ? button(t('auror.ui.record'), 'btn-ghost small', () => void openRecord(p.citizenId)) : null,
      can('pardon') ? button(t('auror.ui.letOut'), 'btn-ghost small', async () => {
        if (!(await ask(t('auror.ui.letOutSure', { name: p.name })))) return;
        void act('free', { citizenId: p.citizenId }, () => t('auror.ui.letOutDone', { name: p.name })).then(() => draw());
      }, false, 'key') : null,
    ))) : empty(t('auror.ui.nobodyHeld'), 'key'),
    el('p', { class: 'hint' }, t('auror.ui.onlineOnly')),
  );
  // The clocks count down on screen for people in town; the server keeps the real time.
  if (!ticking) ticking = setInterval(() => {
    if (office.hidden || tab !== 'custody') return stopTicking();
    for (const n of Array.from(page.querySelectorAll<HTMLElement>('.left[data-online="1"]'))) {
      const s = Math.max(0, Number(n.dataset.left) - 1);
      n.dataset.left = String(s);
      n.textContent = clock(s);
    }
  }, 1000);
}

/* ---------------- investigations: crime reports and the evidence locker ---------------- */

let openReport = '';
let linking = false;
let writing = false;
const CLASS = ['', 'C', 'B', 'A'];
const kindName = (kind: string) => { const key = `auror.ui.kind.${kind}`; const text = t(key); return text === key ? kind.replace(/_/g, ' ') : text; };
const classStamp = (severity: number | null) => (severity ? stamp(t('auror.ui.classOf', { class: CLASS[severity] ?? '?' }), severity >= 3 ? 'red' : severity === 2 ? 'amber' : 'dim') : null);

function drawFiles() {
  const inv = data?.investigations;
  if (!data || !inv) return;
  if (openReport && !inv.reports.some((r) => r.ref === openReport)) { openReport = ''; linking = false; }

  const exhibit = (e: Exhibit, inFile = false) => {
    const pick = el('select', { class: 'input attach', 'aria-label': t('auror.ui.attachTo') }) as HTMLSelectElement;
    pick.append(el('option', { value: '' }, t('auror.ui.attachNone')), ...inv.reports.map((r) => el('option', { value: r.ref }, `${r.ref} · ${kindName(r.kind)}`)));
    pick.value = e.reportRef && inv.reports.some((r) => r.ref === e.reportRef) ? e.reportRef : '';
    pick.addEventListener('change', () => { void act('evidenceAttach', { ref: e.ref, report: pick.value }, () => (pick.value ? t('auror.ui.attached', { ref: pick.value }) : t('auror.ui.detached'))).then(() => draw()); });
    return el('article', { class: `exhibit${e.severity ? ` sev${e.severity}` : ''}` },
      glyph(e.severity ? 'alert' : 'box'),
      el('div', { class: 'who' },
        el('b', {}, `${e.label}${e.count > 1 ? ` ×${e.count}` : ''}`),
        el('small', {}, [e.ref, t('auror.ui.seizedFrom', { name: e.fromName, officer: e.seizedBy }), when(e.seizedAt)].join(' · ')),
      ),
      classStamp(e.severity),
      inFile ? null : pick,
      can('warrant') ? el('div', { class: `row tight${e.severity && !inFile ? ' beside' : ''}` },
        e.severity ? null : button(t('auror.ui.giveBack'), 'btn-ghost small', async () => {
          if (!(await ask(t('auror.ui.giveBackSure', { item: e.label, name: e.fromName })))) return;
          void act('evidenceSettle', { ref: e.ref, how: 'returned' }, () => t('auror.ui.givenBack', { name: e.fromName })).then(() => draw());
        }, false, 'hand'),
        button(t('auror.ui.dispose'), 'btn-ghost small danger', async () => {
          if (!(await ask(t('auror.ui.disposeSure', { item: e.label }), false, true))) return;
          void act('evidenceSettle', { ref: e.ref, how: 'disposed' }, () => t('auror.ui.disposed', { ref: e.ref })).then(() => draw());
        }, false, 'flame'),
      ) : null,
    );
  };

  const reportCard = (r: AurorReport) => {
    const on = r.ref === openReport;
    const mine = inv.evidence.filter((e) => e.reportRef === r.ref);
    const suspect = r.suspectCitizenId ? { citizenId: r.suspectCitizenId, name: r.suspectName ?? r.suspectCitizenId } : null;
    const card = el('article', { class: `report${on ? ' on' : ''}` },
      el('div', { class: 'top' }, el('b', {}, r.ref), stamp(kindName(r.kind), 'amber'), mine.length ? stamp(t('auror.ui.exhibits', { n: mine.length }), 'blue') : null,
        suspect ? stamp(t('auror.ui.suspectNamed'), 'red') : null, el('span', { class: 'date' }, when(r.createdAt))),
      el('div', { class: 'sum' }, r.summary),
      el('div', { class: 'facts' },
        r.where ? el('span', {}, glyph('pin'), r.where) : null,
        r.description ? el('span', {}, glyph('eye'), r.description) : null,
      ),
    );
    const head = card.querySelector('.top') as HTMLElement;
    card.tabIndex = 0;
    const toggle = () => { openReport = on ? '' : r.ref; linking = false; draw(); };
    head.addEventListener('click', toggle);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === card) toggle(); });
    if (!on) { card.classList.add('link'); card.addEventListener('click', (e) => { if (!head.contains(e.target as Node)) toggle(); }); return card; }

    card.append(...([
      el('h3', {}, t('auror.ui.suspect')),
      linking ? picker((who) => { linking = false; void act('reportSuspect', { ref: r.ref, citizenId: who.citizenId }, () => t('auror.ui.suspectLinked', { name: who.name, ref: r.ref })).then(() => draw()); })
        : suspect ? el('div', { class: 'chosen' },
          lamp(!!person(suspect.citizenId), person(suspect.citizenId) ? t('auror.ui.inTown') : t('auror.ui.away')),
          el('div', { class: 'who' }, el('b', {}, suspect.name), el('span', { class: 'marks' }, ...statusMarks(person(suspect.citizenId)))),
          can('records') ? button(t('auror.ui.record'), 'btn-ghost small', () => void openRecord(suspect.citizenId)) : null,
          button(t('auror.ui.change'), 'btn-ghost small', () => { linking = true; draw(); }),
        )
        : el('div', { class: 'row' }, el('p', { class: 'hint' }, t('auror.ui.suspectNone')), button(t('auror.ui.linkSuspect'), 'btn-ghost small', () => { linking = true; draw(); }, false, 'user')),
      mine.length ? el('h3', {}, t('auror.ui.evidenceHere')) : null,
      mine.length ? el('div', { class: 'cells' }, ...mine.map((e) => exhibit(e, true))) : null,
      el('div', { class: 'row end' },
        button(t('auror.ui.closeNoCharge'), 'btn-ghost small', async () => {
          const why = await ask(t('auror.ui.closeWhy'), true);
          if (!why) return;
          void act('reportClose', { ref: r.ref, outcome: why }, () => t('auror.ui.reportClosed', { ref: r.ref })).then(() => draw());
        }, false, 'close'),
        can('warrant') && suspect ? button(t('auror.ui.newWarrant'), 'btn-ghost small', () => { Object.assign(wdraft, { suspect: { ...suspect }, open: true, reason: r.summary.slice(0, 200) }); wdraft.charges.clear(); go('wanted'); }, false, 'megaphone') : null,
        can('fine') ? button(t('auror.ui.toCase'), 'btn-gold small', () => {
          clearDraft();
          draft.suspect = suspect;
          draft.report = r.ref;
          draft.notes = `${r.ref}: ${r.summary}`;
          go('case');
        }, !suspect, 'scroll') : null,
      ),
    ].filter(Boolean) as Node[]));
    return card;
  };

  const form = () => {
    const summary = el('input', { class: 'input', maxlength: '300', placeholder: t('auror.ui.reportSummaryHint') }) as HTMLInputElement;
    const where = el('input', { class: 'input', maxlength: '120', placeholder: t('auror.ui.reportWhereHint') }) as HTMLInputElement;
    const desc = el('input', { class: 'input', maxlength: '300', placeholder: t('auror.ui.reportDescHint') }) as HTMLInputElement;
    const save = () => {
      if (summary.value.trim().length < 4) return toast(t('auror.ui.reportSummaryHint'), 'err');
      void act('reportOpen', { summary: summary.value, where: where.value, description: desc.value }, (x) => t('auror.ui.reportOpened', { ref: x.ref })).then((x) => { if (x?.ok) { writing = false; openReport = x.ref; draw(); } });
    };
    for (const box of [summary, where, desc]) box.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    setTimeout(() => summary.focus(), 0);
    return el('div', { class: 'report writing' }, summary, el('div', { class: 'row' }, where, desc),
      el('div', { class: 'row end' }, button(t('auror.ui.cancel'), 'btn-ghost small', () => { writing = false; draw(); }), button(t('auror.ui.reportSave'), 'btn-gold small', save, false, 'check')));
  };

  const loose = inv.evidence;
  fill(page,
    heading('search', t('auror.ui.tab.files'), t('auror.ui.filesSub'),
      writing ? null : button(t('auror.ui.newReport'), 'btn-gold', () => { writing = true; draw(); }, false, 'plus')),
    el('div', { class: 'cols files' },
      el('section', { class: 'col wide' },
        el('h3', {}, t('auror.ui.openReports')),
        writing ? form() : null,
        inv.reports.length ? el('div', { class: 'cases' }, ...inv.reports.map(reportCard)) : (writing ? null : empty(t('auror.ui.noReports'), 'check')),
      ),
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.locker')),
        loose.length ? el('div', { class: 'cells' }, ...loose.map((e) => exhibit(e))) : empty(t('auror.ui.lockerEmpty'), 'box'),
        el('p', { class: 'hint' }, t('auror.ui.lockerHint')),
      ),
    ),
  );
}

/* ---------------- personnel (the head of the force) ---------------- */

function drawStaff() {
  const staff = data?.personnel;
  if (!data || !staff) return;
  const inForce = new Set(staff.staff.map((s) => s.citizenId));
  const row = (s: Staffer) => {
    const pick = el('select', { class: 'input grade', 'aria-label': t('auror.ui.setGrade') }) as HTMLSelectElement;
    pick.append(...staff.grades.map((g) => el('option', { value: String(g.grade) }, g.label)));
    pick.value = String(s.grade);
    const set = button(t('auror.ui.setGrade'), 'btn-ghost small', () => {
      const grade = Number(pick.value);
      const label = staff.grades.find((g) => g.grade === grade)?.label ?? pick.value;
      void act('promote', { citizenId: s.citizenId, grade }, () => t('auror.ui.gradeSet', { name: s.name, grade: label })).then((r) => { if (r?.ok) draw(); });
    }, true);
    pick.addEventListener('change', () => { set.disabled = Number(pick.value) === s.grade; });
    return el('article', { class: `staffer${s.onDuty ? ' duty' : ''}` },
      lamp(s.onDuty, s.onDuty ? t('auror.ui.onDuty') : t('auror.ui.offDuty')),
      el('div', { class: 'who' }, el('b', {}, s.name), el('small', {}, [s.gradeLabel, s.session !== null ? `#${s.session}` : ''].filter(Boolean).join(' · '))),
      s.senior ? el('small', { class: 'hint' }, t('auror.ui.senior')) : el('div', { class: 'row' },
        pick, set,
        button(t('auror.ui.dismiss'), 'btn-ghost small danger', async () => {
          if (!(await ask(t('auror.ui.dismissSure', { name: s.name }), false, true))) return;
          void act('dismiss', { citizenId: s.citizenId }, () => t('auror.ui.dismissed', { name: s.name })).then((r) => { if (r?.ok) draw(); });
        }),
      ),
    );
  };
  fill(page,
    heading('users', t('auror.ui.tab.staff'), t('auror.ui.staffSub', { job: staff.job })),
    el('div', { class: 'cols' },
      el('section', { class: 'col wide' },
        el('h3', {}, t('auror.ui.team')),
        staff.staff.length ? el('div', { class: 'cells' }, ...staff.staff.map(row)) : empty(t('auror.ui.staffEmpty'), 'users'),
      ),
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.recruit')),
        el('p', { class: 'hint' }, t('auror.ui.recruitHint')),
        picker(async (who) => {
          if (!(await ask(t('auror.ui.recruitSure', { name: who.name, job: staff.job })))) return;
          void act('recruit', { citizenId: who.citizenId }, () => t('auror.ui.offerSent', { name: who.name }));
        }, { skip: (p) => inForce.has(p.citizenId), lookup: false }),
      ),
    ),
  );
  // The roster on the left, the recruiting on the right.
  page.querySelector('.cols')?.classList.add('flip');
}

/* ---------------- opening and closing ---------------- */

function draw(top = false) {
  if (!data) return;
  if (tab === 'case' && !can('fine')) tab = 'wanted';
  if (tab === 'records' && !can('records')) tab = 'wanted';
  if (tab === 'staff' && !data.personnel) tab = 'wanted';
  if (tab === 'files' && !data.investigations) tab = 'wanted';
  if (tab !== 'custody') stopTicking();
  const scroll = page.scrollTop;
  drawRail();
  ({ case: drawCase, wanted: drawWanted, records: drawRecords, custody: drawCustody, files: drawFiles, staff: drawStaff })[tab]();
  page.scrollTop = top ? 0 : scroll;
  page.classList.remove('turn');
  if (top) { void page.offsetWidth; page.classList.add('turn'); }
}

on('open', ({ state, tab: want, citizenId }: { state: Office; tab: Tab | null; citizenId: string | null }) => {
  data = state;
  shown = null;
  hits = null;
  query = '';
  if (want) tab = want;
  if (citizenId && want === 'case') {
    const p = state.people.find((x) => x.citizenId === citizenId);
    if (p) { clearDraft(); draft.suspect = { citizenId, name: p.name }; }
  }
  if (citizenId && want === 'wanted' && can('warrant')) {
    const p = state.people.find((x) => x.citizenId === citizenId);
    if (p) Object.assign(wdraft, { suspect: { citizenId, name: p.name }, open: true });
  }
  office.hidden = false;
  office.classList.remove('leaving');
  draw(true);
  if (citizenId && want === 'records') void openRecord(citizenId);
});

on('close', () => {
  if (office.hidden) return;
  closeDialog?.(null);
  stopTicking();
  office.classList.add('leaving');
  setTimeout(() => { office.hidden = true; office.classList.remove('leaving'); }, 260);
});

window.addEventListener('keydown', (e) => {
  if (office.hidden) return;
  if (closeDialog) {
    if (e.key === 'Escape') { e.preventDefault(); closeDialog(null); }
    else if (e.key === 'Enter' && !typing(e)) { e.preventDefault(); (office.querySelector('.ask .btn-gold') as HTMLButtonElement | null)?.click(); }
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

onLanguage(() => { translatePage(); draw(); });

// Tell the client the page is up, so what it sends from now on arrives.
send('ready');
