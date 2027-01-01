/* sb-wizengamot's page: the court's papers. The list of cases, a case file with its exhibits and
   record, the bench during a hearing, and for the heads of the bench and of chambers, their staff.
   The client script opens it with Web.emit('open'); every request goes back through send('call'). */

import { formatCoins, parseCoins, type CourtCase, type CourtEntry, type CourtExhibit, type CourtSession, type CourtStage } from '@spellbox/sdk';
import { $, el, glyph, language, on, onLanguage, send, t, translatePage, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Charge { id: string; label: string; fine: number; minutes: number }
interface Person { citizenId: string; name: string; session: number | null; role: string; prosecute: boolean; defend: boolean }
interface Staffer { citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean; senior: boolean }
interface Personnel { job: string; grades: { grade: number; label: string }[]; staff: Staffer[] }
interface Appealable { ref: string; charges: string[]; outcome: string; fine: number; createdAt: string }
interface State {
  me: { citizenId: string; name: string; job: string; grade: string; powers: string[]; onDuty: boolean; staff: boolean; boss: boolean };
  docket: CourtCase[]; closed: CourtCase[]; mine: CourtCase[]; appealable: Appealable[];
  sessions: CourtSession[]; charges: Charge[];
  rooms: { name: string; label: string; points: string[] }[];
  limits: { maxFine: number; azkabanMultiplier: number; appeals: boolean; appealFee: number; appealDays: number; contemptFine: number; needsProsecutor: boolean; absentAfterMinutes: number; absentWarrant: boolean; chains: boolean };
  people: Person[]; personnel: Personnel | null;
}
interface Live {
  objection: { by: string; side: 'prosecution' | 'defence'; grounds: string } | null;
  vote: { convict: number; clear: number; result: 'convict' | 'clear' } | null;
  voting: boolean; voteNeeded: boolean; members: number;
  present: { citizenId: string; name: string }[]; accusedHere: boolean;
}
interface CaseFile { case: CourtCase; exhibits: CourtExhibit[]; record: CourtEntry[]; session: CourtSession | null; live: Live | null; accusedOnline: boolean }

type Tab = 'docket' | 'mine' | 'file' | 'archive' | 'staff';
const STAGES: CourtStage[] = ['opening', 'plea', 'prosecution', 'defence', 'closing', 'deliberation'];

const court = $('#court');
const page = court.querySelector('.page') as HTMLElement;
let data: State | null = null;
let tab: Tab = 'docket';
let file: CaseFile | null = null;
let busy = false;
let revision = 0;
let reading = -1;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
const desk = court.querySelector('.desk') as HTMLElement;

/* ---------------- talking to the client ---------------- */

let nextId = 1;
const waiting = new Map<number, (r: any) => void>();
function call<T = any>(name: string, input: unknown = {}, ms = 10_000): Promise<T> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, reason: t('court.ui.noAnswer') } as T); }, ms);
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
const when = (iso: string | null) => { if (!iso) return ''; try { return new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso.slice(0, 16).replace('T', ' '); } };
const hour = (iso: string) => { try { return new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }); } catch { return iso.slice(11, 16); } };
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
const empty = (text: string, icon = 'note') => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));
const typing = (e: Event) => { const n = e.target as HTMLElement | null; return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT'); };
const lamp = (lit: boolean) => glyph('flame', `sb-lamp ${lit ? 'green' : 'off'}`);
const VERDICT_COLOUR: Record<string, string> = { guilty: 'red', upheld: 'red', not_guilty: 'green', overturned: 'green', dismissed: 'dim', withdrawn: 'dim' };
const statusStamp = (c: CourtCase) => c.status === 'closed' ? stamp(t(`court.ui.verdict.${c.verdict ?? 'dismissed'}`), VERDICT_COLOUR[c.verdict ?? 'dismissed'] ?? 'dim')
  : c.status === 'session' ? stamp(t('court.ui.status.session'), 'amber') : stamp(t(c.hearingAt ? 'court.ui.status.listed' : 'court.ui.status.filed'), 'blue');

/* ---------------- dialogs and toasts ---------------- */

let closeDialog: ((v: string | null) => void) | null = null;

/** A small sheet over the page (the game's browser has no prompt or confirm). Resolves with what was typed ("yes" without an input), or null. */
function dialog(opts: { title?: string; body: Kid[]; confirm?: string; input?: boolean | 'long'; danger?: boolean; placeholder?: string; optional?: boolean }): Promise<string | null> {
  return new Promise((resolve) => {
    closeDialog?.(null);
    const box = (opts.input === 'long' ? el('textarea', { class: 'input notes', maxlength: '1000', placeholder: opts.placeholder ?? '' }) : el('input', { class: 'input', maxlength: '200', placeholder: opts.placeholder ?? '' })) as HTMLInputElement;
    const opener = document.activeElement as HTMLElement | null;
    const done = (v: string | null) => {
      if (closeDialog !== done) return;
      closeDialog = null;
      shade.remove();
      desk.inert = false;
      opener?.focus();
      resolve(v);
    };
    const yes = button(opts.confirm ?? t('court.ui.confirm'), opts.danger ? 'btn-gold danger' : 'btn-gold', () => { if (!opts.input) done('yes'); else if (box.value.trim() || opts.optional) done(box.value.trim() || ' '); });
    const no = button(t('court.ui.cancel'), 'btn-ghost', () => done(null));
    const shade = el('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true' }, el('div', { class: 'ask-box frame' },
      opts.title ? el('h3', { class: 'ask-title' }, opts.title) : null, ...opts.body, opts.input ? box : null, el('div', { class: 'row end' }, no, yes)));
    shade.addEventListener('mousedown', (e) => { if (e.target === shade) done(null); });
    desk.inert = true;
    closeDialog = done;
    court.append(shade);
    (opts.danger ? no : opts.input ? box : yes).focus();
  });
}
const ask = (question: string, danger = false) => dialog({ body: [el('p', {}, question)], danger });

function toast(text: string, kind: 'ok' | 'err' = 'ok') {
  const box = court.querySelector('.toasts') as HTMLElement;
  while (box.childElementCount >= 4) box.firstElementChild?.remove();
  const n = el('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, glyph(kind === 'ok' ? 'check' : 'alert'), el('span', {}, text));
  box.append(n);
  setTimeout(() => n.classList.add('out'), kind === 'err' ? 5000 : 3600);
  setTimeout(() => n.remove(), kind === 'err' ? 5600 : 4200);
}

/** Sends a request, takes in whatever the server sent back (the screen, the open case) and says how it went. */
async function act(name: string, input: unknown, success?: (r: any) => string, ms?: number) {
  if (busy || !data) return null;
  const current = ++revision;
  busy = true;
  court.classList.add('busy');
  try {
    const r = await call(name, input, ms);
    if (current !== revision) return null;
    if (r?.state && !acceptState(r.state)) return null;
    if (r && 'file' in r && r.file) file = r.file;
    if (!r?.ok) { if (!r?.confirmAbsent) toast(r?.reason ?? t('court.ui.failed'), 'err'); return r; }
    if (success) toast(success(r));
    return r;
  } finally {
    if (current === revision) { busy = false; court.classList.remove('busy'); }
  }
}

/* ---------------- the rail ---------------- */

const TABS: { id: Tab; icon: string; key: string; show: () => boolean }[] = [
  { id: 'docket', icon: 'scroll', key: 'court.ui.tab.docket', show: () => true },
  { id: 'mine', icon: 'user', key: 'court.ui.tab.mine', show: () => true },
  { id: 'file', icon: 'gavel', key: 'court.ui.tab.file', show: () => can('refer') || can('prosecute') },
  { id: 'archive', icon: 'book', key: 'court.ui.tab.archive', show: () => true },
  { id: 'staff', icon: 'users', key: 'court.ui.tab.staff', show: () => !!data?.personnel },
];
const tabsFor = () => TABS.filter((x) => x.show());

function go(to: Tab) {
  if (busy) return;
  revision++;
  if (to === tab && !file) return;
  tab = to;
  file = null;
  draw(true);
}

function drawRail() {
  if (!data) return;
  const me = court.querySelector('.me') as HTMLElement;
  me.replaceChildren(...[
    el('div', { class: 'name' }, data.me.name),
    el('div', { class: 'grade' }, data.me.grade || t('court.ui.public')),
    data.me.job ? el('div', { class: 'job' }, data.me.job) : null,
    data.me.staff ? ribbon(data.me.onDuty ? t('court.ui.onDuty') : t('court.ui.offDuty'), data.me.onDuty ? 'green' : 'dim') : null,
  ].filter((n): n is HTMLElement => !!n));
  const nav = court.querySelector('.tabs') as HTMLElement;
  nav.replaceChildren(...tabsFor().map((x, i) => {
    const count = x.id === 'docket' ? data!.docket.length : x.id === 'mine' ? data!.mine.filter((c) => c.status !== 'closed').length : 0;
    const b = el('button', { class: `tab${tab === x.id ? ' on' : ''}`, type: 'button', title: `${t(x.key)} (${i + 1})` },
      glyph(x.icon), el('span', { class: 'label' }, t(x.key)), count ? el('span', { class: 'sb-seal' }, String(count)) : el('kbd', {}, String(i + 1)));
    if (tab === x.id) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => go(x.id));
    return b;
  }));
  const sitting = court.querySelector('.sitting') as HTMLElement;
  fill(sitting, ...data.sessions.map((s) => {
    const b = el('button', { class: 'sit', type: 'button' }, glyph('gavel'), el('span', {}, el('b', {}, s.roomLabel), el('small', {}, `${s.caseRef} · ${t(`court.stage.${s.stage}`)}`)));
    b.addEventListener('click', () => { void openCase(s.caseRef); });
    return b;
  }));
  (court.querySelector('.keys') as HTMLElement).textContent = t('court.ui.keys', { count: tabsFor().length });
}
(court.querySelector('.close') as HTMLElement).addEventListener('click', () => send('close'));

/* ---------------- lists of cases ---------------- */

function caseRow(c: CourtCase) {
  const row = el('button', { class: `case link ${c.kind}${c.status === 'session' ? ' sitting' : ''}`, type: 'button' },
    el('div', { class: 'top' }, el('b', {}, c.ref), c.kind === 'appeal' ? ribbon(t('court.ui.kind.appeal'), 'blue') : null, statusStamp(c), el('span', { class: 'date' }, when(c.closedAt ?? c.hearingAt ?? c.createdAt))),
    el('div', { class: 'who' }, c.kind === 'appeal' ? t('court.ui.versusAppeal', { name: c.accused }) : t('court.ui.versus', { name: c.accused })),
    el('div', { class: 'for' }, c.charges.map(chargeLabel).join(' · ')),
    el('div', { class: 'facts' },
      el('span', {}, glyph('wand'), c.prosecutor?.name ?? t('court.ui.noProsecutor')),
      el('span', {}, glyph('shield'), c.defender?.name ?? t('court.ui.selfDefence')),
      c.judge ? el('span', {}, glyph('gavel'), c.judge) : null),
  );
  row.addEventListener('click', () => { void openCase(c.ref); });
  return row;
}

async function openCase(ref: string) {
  if (!data || busy) return;
  const current = ++revision;
  reading = current;
  const r = await call('case', { ref });
  if (reading === current) reading = -1;
  if (current !== revision || closeDialog) return;
  if (!r?.ok || r.file?.case.ref !== ref) { toast(r?.reason ?? t('court.ui.failed'), 'err'); return; }
  file = r.file;
  draw(true);
}

function drawDocket() {
  const d = data!;
  fill(page,
    heading('scroll', t('court.ui.tab.docket'), t('court.ui.docketSub')),
    d.docket.length ? el('div', { class: 'cases' }, ...d.docket.map(caseRow)) : empty(t('court.ui.docketEmpty'), 'scroll'),
  );
}

function drawArchive() {
  const d = data!;
  fill(page,
    heading('book', t('court.ui.tab.archive'), t('court.ui.archiveSub')),
    d.closed.length ? el('div', { class: 'cases' }, ...d.closed.map(caseRow)) : empty(t('court.ui.archiveEmpty'), 'book'),
  );
}

function drawMine() {
  const d = data!;
  const appeals = d.limits.appeals ? el('section', {},
    el('h3', {}, t('court.ui.appealTitle')),
    el('p', { class: 'hint' }, t('court.ui.appealHint', { days: d.limits.appealDays, fee: money(d.limits.appealFee) })),
    d.appealable.length ? el('div', { class: 'cases' }, ...d.appealable.map((a) => el('div', { class: 'case' },
      el('div', { class: 'top' }, el('b', {}, a.ref), stamp(t(`court.ui.outcome.${a.outcome}`), a.outcome === 'azkaban' ? 'red' : 'amber'), el('span', { class: 'date' }, when(a.createdAt))),
      el('div', { class: 'for' }, a.charges.map(chargeLabel).join(' · ')),
      a.fine ? el('div', { class: 'facts' }, el('span', {}, glyph('coins'), money(a.fine))) : null,
      button(t('court.ui.appealLodge'), 'btn-ghost small', async () => {
        const grounds = await dialog({ title: t('court.ui.appealAsk', { ref: a.ref }), body: [el('p', { class: 'hint' }, t('court.ui.appealFee', { fee: money(d.limits.appealFee) }))], input: 'long', placeholder: t('court.ui.appealGrounds'), confirm: t('court.ui.appealLodge') });
        if (!grounds) return;
        const r = await act('appeal', { caseRef: a.ref, grounds }, (x) => t('court.ui.appealDone', { ref: x.ref }));
        if (r?.ok) draw(true);
      }, false, 'scroll'),
    ))) : empty(t('court.ui.appealNone'), 'check'),
  ) : null;
  fill(page,
    heading('user', t('court.ui.tab.mine'), t('court.ui.mineSub')),
    d.mine.length ? el('div', { class: 'cases' }, ...d.mine.map(caseRow)) : empty(t('court.ui.mineEmpty'), 'check'),
    appeals,
  );
}

/* ---------------- sending someone up for trial ---------------- */

const draft = { who: null as { citizenId: string; name: string } | null, charges: new Set<string>(), summary: '', filter: '' };

function picker(onPick: (who: { citizenId: string; name: string }) => void, skip: (p: Person) => boolean = () => false) {
  let filter = '';
  const list = el('div', { class: 'people', role: 'listbox' });
  const rows = () => (data?.people ?? []).filter((p) => !skip(p) && (!filter || p.name.toLowerCase().includes(filter) || String(p.session ?? '') === filter));
  const render = () => {
    const shown = rows();
    list.replaceChildren(...(shown.length ? shown.map((p) => {
      const row = el('button', { class: 'person', type: 'button', role: 'option' },
        el('span', { class: 'who' }, el('b', {}, p.name), el('small', {}, [p.session !== null ? `#${p.session}` : '', p.role].filter(Boolean).join(' · '))));
      row.addEventListener('click', () => onPick({ citizenId: p.citizenId, name: p.name }));
      return row;
    }) : [empty(t('court.ui.nobody'), 'users')]));
  };
  const search = el('input', { class: 'input search', placeholder: t('court.ui.filter'), 'aria-label': t('court.ui.filter') }) as HTMLInputElement;
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); render(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const first = rows()[0]; if (first) onPick({ citizenId: first.citizenId, name: first.name }); } });
  render();
  return el('div', { class: 'picker' }, search, list);
}

function chargeGrid(ids: string[] | null, picked: Set<string>, onChange: () => void) {
  const list = (data?.charges ?? []).filter((c) => !ids || ids.includes(c.id));
  return el('div', { class: 'charges' }, ...list.map((c) => {
    const card = el('button', { class: `charge${picked.has(c.id) ? ' on' : ''}`, type: 'button', 'aria-pressed': String(picked.has(c.id)) },
      el('span', { class: 'tick' }, glyph('check')), el('span', { class: 'what' }, c.label),
      el('span', { class: 'cost' }, c.fine ? short(c.fine) : '', c.minutes ? el('em', {}, t('court.ui.minutesShort', { n: c.minutes })) : null));
    card.addEventListener('click', () => {
      if (picked.has(c.id)) picked.delete(c.id); else picked.add(c.id);
      card.classList.toggle('on', picked.has(c.id));
      card.setAttribute('aria-pressed', String(picked.has(c.id)));
      onChange();
    });
    return card;
  }));
}

function drawFile() {
  const summary = el('textarea', { class: 'input notes', maxlength: '1000', placeholder: t('court.ui.summaryHint'), 'aria-label': t('court.ui.summary') }) as HTMLTextAreaElement;
  summary.value = draft.summary;
  summary.addEventListener('input', () => { draft.summary = summary.value; });
  const go = button(t('court.ui.fileGo'), 'btn-gold', async () => {
    if (!draft.who) return;
    if (!(await ask(t('court.ui.fileSure', { name: draft.who.name, count: draft.charges.size })))) return;
    const r = await act('file', { citizenId: draft.who.citizenId, charges: [...draft.charges], summary: draft.summary }, (x) => t('court.ui.fileDone', { ref: x.ref }));
    if (!r?.ok) return;
    draft.who = null; draft.charges.clear(); draft.summary = '';
    tab = 'docket';
    draw(true);
  }, true, 'gavel');
  const ready = () => { go.disabled = !draft.who || !draft.charges.size; };
  ready();
  fill(page,
    heading('gavel', t('court.ui.tab.file'), t('court.ui.fileSub'), ribbon([t('court.ui.draft'), draft.who?.name].filter(Boolean).join(' · '))),
    el('div', { class: 'cols' },
      el('section', { class: 'col' },
        el('h3', {}, t('court.ui.accused')),
        draft.who
          ? el('div', { class: 'chosen' }, el('div', { class: 'who' }, el('b', {}, draft.who.name)), button(t('court.ui.change'), 'btn-ghost small', () => { draft.who = null; draw(); }))
          : picker((who) => { draft.who = who; draw(); }),
      ),
      el('section', { class: 'col' },
        el('h3', {}, t('court.ui.charges')),
        chargeGrid(null, draft.charges, ready),
        el('h3', {}, t('court.ui.summary')),
        summary,
        el('div', { class: 'row end' }, go),
      ),
    ),
  );
}

/* ---------------- a case file ---------------- */

const recordLine = (e: CourtEntry) => {
  const vars: Record<string, string | number> = { ...e.vars };
  if (typeof vars.stage === 'string') vars.stage = t(`court.stage.${vars.stage}`);
  if (typeof vars.side === 'string') vars.side = t(`court.side.${vars.side}`);
  const line = e.kind === 'note' ? e.text : [t(`court.log.${e.kind}`, { ...vars, name: vars.name ?? e.speaker }), e.text ? `“${e.text}”` : ''].filter(Boolean).join(' ');
  return el('div', { class: `line ${e.kind.split('.')[0]}` }, el('time', {}, hour(e.at)), el('b', {}, e.speaker), el('span', {}, line));
};

const sideOf = (c: CourtCase): 'prosecution' | 'defence' | null => {
  const me = data!.me.citizenId;
  return c.prosecutor?.citizenId === me && can('prosecute') ? 'prosecution' : (c.defender?.citizenId === me && can('defend')) || (c.citizenId === me && !c.defender) ? 'defence' : null;
};

async function addExhibit(c: CourtCase, side: 'prosecution' | 'defence') {
  const title = await dialog({ title: t('court.ui.exhibitAdd'), body: [el('p', { class: 'hint' }, t(side === 'prosecution' ? 'court.ui.exhibitHintLocker' : 'court.ui.exhibitHint'))], input: true, placeholder: t('court.ui.exhibitTitle') });
  if (!title) return;
  const locker = side === 'prosecution' && /^E-[A-Z0-9]{4,}$/i.test(title.trim()) ? title.trim() : '';
  const body = await dialog({ title: t('court.ui.exhibitBody'), body: [], input: 'long', optional: true, placeholder: t('court.ui.exhibitBodyHint') });
  if (body === null) return;
  const r = await act('exhibit', { ref: c.ref, title: locker ? '' : title, body: body.trim(), locker }, () => t('court.ui.exhibitDone'));
  if (r?.ok) draw();
}

function exhibitCard(f: CaseFile, e: CourtExhibit, judge: boolean) {
  const rule = (ruling: string) => async () => { const r = await act('rule', { exhibit: e.ref, ruling }); if (r?.ok) draw(); };
  return el('div', { class: `exhibit ${e.side}${e.ruling ? ` ${e.ruling}` : ''}` },
    glyph(e.lockerRef ? 'box' : 'document'),
    el('div', { class: 'who' }, el('b', {}, e.title), el('small', {}, `${e.ref} · ${e.addedBy}${e.lockerRef ? ` · ${e.lockerRef}` : ''}`)),
    e.ruling ? stamp(t(`court.ui.ruling.${e.ruling}`), e.ruling === 'admitted' ? 'green' : 'red') : null,
    e.body ? el('p', { class: 'body' }, e.body) : null,
    judge && f.session ? el('div', { class: 'row tight' },
      button(t('court.ui.admit'), 'btn-ghost small', rule('admitted'), e.ruling === 'admitted'),
      button(t('court.ui.strike'), 'btn-ghost small danger', rule('struck'), e.ruling === 'struck')) : null,
  );
}

/** Everything the presiding witch or wizard does during a hearing. */
function benchPanel(f: CaseFile) {
  const c = f.case, s = f.session!, live = f.live!;
  const redo = (r: any) => { if (r?.ok) draw(); };
  const steps = el('div', { class: 'steps' }, ...STAGES.map((st, i) => {
    const b = el('button', { class: `step${s.stage === st ? ' on' : ''}${STAGES.indexOf(s.stage) > i ? ' done' : ''}`, type: 'button' }, el('i', {}, String(i + 1)), el('span', {}, t(`court.stage.${st}`)));
    b.addEventListener('click', () => { if (!busy && s.stage !== st) void act('stage', { stage: st }).then(redo); });
    return b;
  }));
  const tools = el('div', { class: 'row' },
    button(t('court.ui.order'), 'btn-ghost small', () => { void act('order', {}); }, false, 'gavel'),
    data!.limits.chains ? button(t(s.chained ? 'court.ui.unchain' : 'court.ui.chain'), 'btn-ghost small', () => { void act('chains', { on: !s.chained }).then(redo); }, !s.chained && !live.accusedHere, 'lock') : null,
    button(t(live.voting ? 'court.ui.voting' : 'court.ui.vote', { n: live.members }), 'btn-ghost small', async () => {
      if (!(await ask(t('court.ui.voteSure', { n: live.members })))) return;
      void act('vote', {}, undefined, 135_000).then(redo);
    }, live.voting || live.members < 2, 'hand'),
    el('span', { class: 'grow' }),
    button(t('court.ui.adjourn'), 'btn-ghost small danger', async () => { if (await ask(t('court.ui.adjournSure'), true)) void act('adjourn', {}, () => t('court.ui.adjourned')).then(redo); }),
  );
  const objection = live.objection ? el('div', { class: 'objection' },
    glyph('alert'), el('div', { class: 'who' }, el('b', {}, t('court.ui.objectionBy', { name: live.objection.by, side: t(`court.side.${live.objection.side}`) })), el('small', {}, live.objection.grounds || t('court.ui.noGrounds'))),
    button(t('court.ui.sustain'), 'btn-gold small', () => { void act('objection', { ruling: 'sustained' }).then(redo); }),
    button(t('court.ui.overrule'), 'btn-ghost small', () => { void act('objection', { ruling: 'overruled' }).then(redo); }),
  ) : null;
  const vote = live.vote ? el('p', { class: `hint ${live.vote.result === 'convict' ? 'warn' : 'good'}` }, t(`court.ui.voteResult.${c.kind}.${live.vote.result}`, { convict: live.vote.convict, clear: live.vote.clear }))
    : live.voteNeeded ? el('p', { class: 'hint warn' }, t('court.ui.voteFirst', { n: live.members })) : null;

  const people = live.present.length ? el('details', { class: 'present' },
    el('summary', {}, t('court.ui.present', { n: live.present.length })),
    el('div', { class: 'cells' }, ...live.present.map((o) => el('div', { class: 'staffer' }, el('div', { class: 'who' }, el('b', {}, o.name)),
      button(t('court.ui.contempt'), 'btn-ghost small danger', async () => { if (await ask(t('court.ui.contemptSure', { name: o.name, fine: money(data!.limits.contemptFine) }), true)) void act('contempt', { citizenId: o.citizenId }).then(redo); }),
      o.citizenId !== c.citizenId ? button(t('court.ui.remove'), 'btn-ghost small', async () => { if (await ask(t('court.ui.removeSure', { name: o.name }))) void act('remove', { citizenId: o.citizenId }).then(redo); }) : null,
    )))) : null;

  return el('section', { class: 'bench frame' },
    el('h3', {}, glyph('crown'), t('court.ui.bench')),
    steps, tools, objection, vote, verdictForm(f), people);
}

const freshRuling = () => ({ convicted: new Set<string>(), outcome: 'fine', fine: '', minutes: '', judgment: '', release: true, warrant: false, forRef: '', owner: '' });
let ruling = freshRuling();

function verdictForm(f: CaseFile) {
  const c = f.case, s = f.session!, d = data!;
  if (ruling.forRef !== c.ref || ruling.owner !== d.me.citizenId) {
    ruling = { ...freshRuling(), convicted: new Set(c.plea === 'guilty' ? c.charges : []), forRef: c.ref, owner: d.me.citizenId };
  }
  const context = [s.roomLabel, c.ref, c.sourceCaseRef, c.accused].filter(Boolean).join(' · ');
  const editing = el('p', { class: 'hint' }, t('court.ui.draft') + ' · ' + context);
  const judgment = el('textarea', { class: 'input notes', maxlength: '1000', placeholder: t('court.ui.judgmentHint'), 'aria-label': t('court.ui.judgment') }) as HTMLTextAreaElement;
  judgment.value = ruling.judgment;
  judgment.addEventListener('input', () => { ruling.judgment = judgment.value; });
  const done = (r: any) => { if (r?.ok) { ruling.forRef = ''; draw(true); } };

  if (c.kind === 'appeal') {
    const decide = (overturn: boolean) => async () => {
      if (!(await ask(t(overturn ? 'court.ui.overturnSure' : 'court.ui.upholdSure', { ref: c.sourceCaseRef ?? '' }) + ' · ' + context, true))) return;
      void act('verdict', { overturn, judgment: ruling.judgment }, () => t('court.ui.verdictDone')).then(done);
    };
    return el('div', { class: 'verdict' }, el('h3', {}, t('court.ui.decision')), editing, judgment,
      el('div', { class: 'row end' }, button(t('court.ui.uphold'), 'btn-ghost danger', decide(false)), button(t('court.ui.overturn'), 'btn-gold', decide(true), false, 'check')));
  }

  const away = s.absent || !f.live?.accusedHere;
  const sums = el('div', { class: 'totals' });
  const sentence = el('div', { class: 'sentence' });
  const go = button('', 'btn-gold', () => { void hand(); }, false, 'gavel');
  const picked = () => d.charges.filter((x) => ruling.convicted.has(x.id));
  const carries = () => ({ fine: picked().reduce((n, x) => n + x.fine, 0), minutes: picked().reduce((n, x) => n + x.minutes, 0) });
  const refresh = () => {
    const guilty = ruling.convicted.size > 0;
    const sum = carries();
    fill(sums,
      el('div', {}, el('span', {}, t('court.ui.carriesFine')), el('b', {}, sum.fine ? money(sum.fine) : t('court.ui.none'))),
      el('div', { class: sum.minutes ? 'grave' : '' }, el('span', {}, t('court.ui.carriesTime')), el('b', {}, sum.minutes ? t('court.ui.minutes', { n: Math.ceil(sum.minutes * d.limits.azkabanMultiplier) }) : t('court.ui.none'))));
    sentence.hidden = !guilty;
    go.replaceChildren(glyph('gavel'), t(guilty ? 'court.ui.convict' : 'court.ui.acquit'));
    go.classList.toggle('danger', guilty);
  };
  const outcome = el('select', { class: 'input', 'aria-label': t('court.ui.sentence') }) as HTMLSelectElement;
  for (const o of ['caution', 'fine', 'cell', 'azkaban']) { const opt = el('option', { value: o }, t(`court.ui.outcome.${o}`)) as HTMLOptionElement; opt.disabled = away && (o === 'cell' || o === 'azkaban'); outcome.append(opt); }
  outcome.value = ruling.outcome;
  const fine = el('input', { class: 'input minutes', placeholder: t('court.ui.fineHint'), 'aria-label': t('court.ui.fine') }) as HTMLInputElement;
  fine.value = ruling.fine;
  fine.addEventListener('input', () => { ruling.fine = fine.value; });
  const minutes = el('input', { class: 'input minutes', type: 'number', min: '1', placeholder: t('court.ui.timeHint'), 'aria-label': t('court.ui.time') }) as HTMLInputElement;
  minutes.value = ruling.minutes;
  minutes.addEventListener('input', () => { ruling.minutes = minutes.value; });
  const show = () => { fine.parentElement!.hidden = ruling.outcome === 'caution'; minutes.parentElement!.hidden = ruling.outcome !== 'cell' && ruling.outcome !== 'azkaban'; };
  outcome.addEventListener('change', () => { ruling.outcome = outcome.value; show(); });
  const check = (label: string, key: 'release' | 'warrant') => {
    const box = el('input', { type: 'checkbox' }) as HTMLInputElement;
    box.checked = ruling[key];
    box.addEventListener('change', () => { ruling[key] = box.checked; });
    return el('label', { class: 'check' }, box, el('span', {}, label));
  };
  fill(sentence,
    el('div', { class: 'row lock' },
      el('label', { class: 'time' }, el('span', {}, t('court.ui.sentence')), outcome),
      el('label', { class: 'time' }, el('span', {}, t('court.ui.fine')), fine),
      el('label', { class: 'time' }, el('span', {}, t('court.ui.time')), minutes)),
    away ? el('p', { class: 'hint warn' }, t('court.ui.absentSentence')) : null,
    away && d.limits.absentWarrant ? check(t('court.ui.absentWarrant'), 'warrant') : null,
  );
  show();

  async function hand() {
    const guilty = ruling.convicted.size > 0;
    const parsed = ruling.fine.trim() ? parseCoins(ruling.fine.trim()) : null;
    if (guilty && ruling.fine.trim() && parsed === null) return toast(t('court.ui.fineBad'), 'err');
    const sum = carries();
    const line = (k: string, v: Kid) => el('div', { class: 'sheet-line' }, el('span', {}, k), el('b', {}, v));
    const shownFine = ruling.outcome === 'caution' ? 0 : Math.min(d.limits.maxFine, parsed ?? sum.fine);
    const ok = await dialog({
      title: t('court.ui.verdictTitle', { name: c.accused }), confirm: t('court.ui.verdictGo'), danger: true,
      body: [el('div', { class: 'sheet' },
        el('p', { class: 'hint' }, context),
        line(t('court.ui.verdictWord'), stamp(t(`court.ui.verdict.${guilty ? 'guilty' : 'not_guilty'}`), guilty ? 'red' : 'green')),
        guilty ? line(t('court.ui.charges'), picked().map((x) => x.label).join(' · ')) : null,
        guilty ? line(t('court.ui.sentence'), t(`court.ui.outcome.${ruling.outcome}`)) : null,
        guilty && shownFine ? line(t('court.ui.fine'), money(shownFine)) : null,
        guilty && (ruling.outcome === 'cell' || ruling.outcome === 'azkaban') && (ruling.minutes || sum.minutes) ? line(t('court.ui.time'), t('court.ui.minutes', { n: Number(ruling.minutes) || sum.minutes })) : null,
      ), el('p', { class: 'hint' }, t('court.ui.verdictFinal'))],
    });
    if (!ok) return;
    void act('verdict', {
      convicted: [...ruling.convicted], judgment: ruling.judgment, outcome: ruling.outcome, fine: parsed ?? '', minutes: ruling.minutes,
      release: ruling.release, warrant: ruling.warrant,
    }, () => t('court.ui.verdictDone')).then(done);
  }

  refresh();
  return el('div', { class: 'verdict' },
    el('h3', {}, t('court.ui.verdictHead')),
    el('p', { class: 'hint' }, t('court.ui.verdictHint')),
    chargeGrid(c.charges, ruling.convicted, refresh), sums, sentence,
    check(t('court.ui.releaseIfCleared'), 'release'),
    editing, judgment, el('div', { class: 'row end' }, go));
}

function drawCaseFile() {
  const f = file!, c = f.case, d = data!;
  const side = sideOf(c);
  const open = c.status !== 'closed';
  const judge = !!f.session && f.session.judge.citizenId === d.me.citizenId && can('preside');
  const redo = (r: any) => { if (r?.ok) draw(); };
  const clerk = can('record') || can('preside');

  const party = (icon: string, role: string, who: { name: string } | null, fallback: string, ...actions: Kid[]) => el('div', { class: 'party' },
    glyph(icon), el('div', { class: 'who' }, el('small', {}, role), el('b', {}, who?.name ?? fallback)), ...actions);
  const appointBtn = (which: 'prosecution' | 'defence') => can('preside') && open ? button(t('court.ui.appoint'), 'btn-ghost small', async () => {
    const pool = d.people.filter((p) => (which === 'prosecution' ? p.prosecute : p.defend) && p.citizenId !== c.citizenId);
    const pick = el('select', { class: 'input' }) as HTMLSelectElement;
    pick.append(el('option', { value: '' }, t(which === 'prosecution' ? 'court.ui.noProsecutor' : 'court.ui.selfDefence')), ...pool.map((p) => el('option', { value: p.citizenId }, `${p.name}${p.role ? ` (${p.role})` : ''}`)));
    if (!(await dialog({ title: t(`court.ui.appoint.${which}`), body: [pick] }))) return;
    void act('appoint', { ref: c.ref, side: which, citizenId: pick.value }).then(redo);
  }) : null;

  const parties = el('section', { class: 'parties' },
    party('wand', t('court.side.prosecution'), c.prosecutor, t('court.ui.noProsecutor'),
      open && !c.prosecutor && can('prosecute') && c.citizenId !== d.me.citizenId ? button(t('court.ui.takeProsecution'), 'btn-gold small', () => { void act('take', { ref: c.ref, side: 'prosecution' }, () => t('court.ui.taken')).then(redo); }) : null,
      open && c.prosecutor?.citizenId === d.me.citizenId ? button(t('court.ui.stepDown'), 'btn-ghost small', () => { void act('drop', { ref: c.ref }).then(redo); }) : null,
      appointBtn('prosecution')),
    party('shield', t('court.side.defence'), c.defender, t('court.ui.selfDefence'),
      open && !c.defender && can('defend') && c.citizenId !== d.me.citizenId ? button(t('court.ui.offerDefence'), 'btn-gold small', () => { void act('take', { ref: c.ref, side: 'defence' }, () => t('court.ui.offered', { name: c.accused })); }, !f.accusedOnline) : null,
      open && c.defender && (c.defender.citizenId === d.me.citizenId || c.citizenId === d.me.citizenId) ? button(t(c.citizenId === d.me.citizenId ? 'court.ui.letGo' : 'court.ui.stepDown'), 'btn-ghost small', () => { void act('drop', { ref: c.ref }).then(redo); }) : null,
      appointBtn('defence')),
    party('gavel', t('court.ui.benchRole'), c.judge ? { name: c.judge } : null, t('court.ui.noBench')),
  );

  // Listing, summoning, opening: what gets a case in front of the bench.
  const roomPick = el('select', { class: 'input' }) as HTMLSelectElement;
  roomPick.append(...d.rooms.map((r) => el('option', { value: r.name }, r.label)));
  if (c.room) roomPick.value = c.room;
  const openHearing = async (absent = false) => {
    const r = await act('open', { ref: c.ref, room: roomPick.value, absent }, () => t('court.ui.opened'));
    if (r?.confirmAbsent) { if (await ask(r.reason, true)) return openHearing(true); return; }
    redo(r);
  };
  const needsChief = c.kind === 'appeal' && !can('overturn');
  const hearing = open && !f.session ? el('section', { class: 'hearing' },
    el('h3', {}, t('court.ui.hearing')),
    el('div', { class: 'row' },
      el('span', { class: 'listed' }, glyph('clock'), c.hearingAt ? t('court.ui.listedFor', { when: when(c.hearingAt), room: d.rooms.find((r) => r.name === c.room)?.label ?? '' }) : t('court.ui.notListed')),
      c.summonedAt ? ribbon(t('court.ui.summonedAt', { when: when(c.summonedAt) }), 'amber', 'mail') : null,
      lamp(f.accusedOnline), el('small', { class: 'dim' }, t(f.accusedOnline ? 'court.ui.accusedInTown' : 'court.ui.accusedAway')),
    ),
    clerk ? el('div', { class: 'row' },
      d.rooms.length > 1 ? roomPick : null,
      button(t('court.ui.list'), 'btn-ghost small', async () => {
        const m = await dialog({ title: t('court.ui.listAsk'), body: [el('p', { class: 'hint' }, t('court.ui.listHint'))], input: true, placeholder: '30' });
        if (m === null) return;
        void act('schedule', { ref: c.ref, minutes: Number(m) || 0, room: roomPick.value }, () => t('court.ui.listDone')).then(redo);
      }, false, 'clock'),
      button(t('court.ui.summon'), 'btn-ghost small', () => { void act('summon', { ref: c.ref }, (r) => t(`court.ui.summoned.${r.summoned ?? 'told'}`, { name: c.accused })).then(redo); }, false, 'mail'),
      el('span', { class: 'grow' }),
      can('preside') ? button(t('court.ui.open'), 'btn-gold', () => { void openHearing(); }, needsChief || (c.kind === 'trial' && d.limits.needsProsecutor && !c.prosecutor), 'gavel') : null,
    ) : null,
    can('preside') && needsChief ? el('p', { class: 'hint' }, t('court.ui.needsChief')) : null,
    can('preside') && c.kind === 'trial' && d.limits.needsProsecutor && !c.prosecutor ? el('p', { class: 'hint' }, t('court.ui.needsProsecutor')) : null,
  ) : null;

  // A hearing in progress, for everyone who isn't presiding.
  const sittingNow = f.session ? el('section', { class: 'sitting-now' },
    glyph('gavel'), el('div', { class: 'who' }, el('b', {}, t('court.ui.sittingIn', { room: f.session.roomLabel })), el('small', {}, `${t(`court.stage.${f.session.stage}`)} · ${f.session.judge.name}${f.session.absent ? ` · ${t('court.ui.absent')}` : ''}`)),
    f.session.chained ? ribbon(t('court.ui.chained'), 'red', 'lock') : null,
    c.plea ? stamp(t(`court.ui.plea.${c.plea}`), c.plea === 'guilty' ? 'red' : 'green') : null,
    side ? button(t('court.ui.object'), 'btn-ghost small danger', async () => {
      const grounds = await dialog({ title: t('court.ui.objectAsk'), body: [], input: true, optional: true, placeholder: t('court.ui.objectHint') });
      if (grounds === null) return;
      void act('object', { ref: c.ref, grounds: grounds.trim() }).then(redo);
    }, !!f.live?.objection, 'alert') : null,
    can('record') || judge ? button(t('court.ui.note'), 'btn-ghost small', async () => {
      const text = await dialog({ title: t('court.ui.noteAsk'), body: [], input: 'long', placeholder: t('court.ui.noteHint') });
      if (!text) return;
      void act('note', { ref: c.ref, text }).then(redo);
    }, false, 'note') : null,
  ) : null;

  const exhibits = (which: 'prosecution' | 'defence') => {
    const list = f.exhibits.filter((e) => e.side === which);
    return el('section', { class: 'col' },
      el('h3', {}, t(`court.ui.exhibits.${which}`), open && side === which ? button(t('court.ui.exhibitAdd'), 'btn-ghost small', () => { void addExhibit(c, which); }, false, 'plus') : null),
      list.length ? el('div', { class: 'cells' }, ...list.map((e) => exhibitCard(f, e, judge))) : empty(t('court.ui.exhibitsNone'), 'document'));
  };

  const mineToEnd = open && (c.kind === 'appeal' ? c.citizenId === d.me.citizenId || c.defender?.citizenId === d.me.citizenId : c.prosecutor?.citizenId === d.me.citizenId || (!c.prosecutor && c.filedByCitizenId === d.me.citizenId));
  const endings = open && (mineToEnd || can('preside')) ? el('div', { class: 'row end' },
    mineToEnd ? button(t('court.ui.withdraw'), 'btn-ghost small danger', async () => {
      const why = await dialog({ title: t('court.ui.withdrawAsk', { ref: c.ref }), body: [], input: true, optional: true, danger: true, placeholder: t('court.ui.reason') });
      if (why === null) return;
      void act('withdraw', { ref: c.ref, reason: why.trim() }, () => t('court.ui.withdrawn')).then(redo);
    }) : null,
    can('preside') ? button(t('court.ui.dismiss'), 'btn-ghost small danger', async () => {
      const why = await dialog({ title: t('court.ui.dismissAsk', { ref: c.ref }), body: [], input: true, danger: true, placeholder: t('court.ui.reason') });
      if (!why) return;
      void act('dismiss', { ref: c.ref, reason: why }, () => t('court.ui.dismissed')).then(redo);
    }) : null,
  ) : null;

  const closed = c.status === 'closed' ? el('section', { class: 'judgment' },
    el('div', { class: 'row' }, statusStamp(c), el('span', { class: 'dim' }, when(c.closedAt)), c.judge ? el('span', { class: 'dim' }, c.judge) : null),
    c.convicted.length ? el('p', {}, t('court.ui.convictedOf', { charges: c.convicted.map(chargeLabel).join(' · ') })) : null,
    c.sentence ? el('p', {}, [t(`court.ui.outcome.${c.sentence.outcome}`), c.sentence.fine ? money(c.sentence.fine) : '', c.sentence.minutes ? t('court.ui.minutes', { n: c.sentence.minutes }) : '', c.aurorCaseRef ?? ''].filter(Boolean).join(' · ')) : null,
    c.judgment ? el('blockquote', {}, c.judgment) : null,
  ) : null;

  const back = button(t('court.ui.back'), 'btn-ghost small', () => { go(tab); }, false, 'back');
  fill(page,
    heading(c.kind === 'appeal' ? 'scroll' : 'gavel', c.ref, t(c.kind === 'appeal' ? 'court.ui.versusAppeal' : 'court.ui.versus', { name: c.accused }), statusStamp(c), back),
    el('section', { class: 'parchment' },
      el('div', { class: 'seal' }, 'W'),
      el('small', {}, t(c.kind === 'appeal' ? 'court.ui.paper.appeal' : 'court.ui.paper.trial', { ref: c.sourceCaseRef ?? '' })),
      el('h4', {}, c.accused),
      el('ul', {}, ...c.charges.map((id) => el('li', { class: c.status === 'closed' && c.verdict === 'guilty' ? (c.convicted.includes(id) ? 'stuck' : 'fell') : '' }, chargeLabel(id)))),
      c.summary ? el('p', {}, c.summary) : null,
      el('footer', {}, el('span', {}, t('court.ui.filedBy', { name: c.filedBy })), el('span', {}, when(c.createdAt))),
    ),
    parties, closed, hearing, sittingNow,
    judge && f.session ? benchPanel(f) : null,
    el('div', { class: 'cols even' }, exhibits('prosecution'), exhibits('defence')),
    el('section', {}, el('h3', {}, t('court.ui.record')), f.record.length ? el('div', { class: 'record' }, ...f.record.map(recordLine)) : empty(t('court.ui.recordEmpty'))),
    endings,
  );
}

/* ---------------- the bench's and chambers' own staff ---------------- */

function drawStaff() {
  const staff = data!.personnel!;
  const inJob = new Set(staff.staff.map((s) => s.citizenId));
  const row = (s: Staffer) => {
    const pick = el('select', { class: 'input grade', 'aria-label': t('court.ui.rank') }) as HTMLSelectElement;
    pick.append(...staff.grades.map((g) => el('option', { value: String(g.grade) }, g.label)));
    pick.value = String(s.grade);
    return el('div', { class: `staffer${s.onDuty ? ' duty' : ''}` }, lamp(s.onDuty),
      el('div', { class: 'who' }, el('b', {}, s.name), el('small', {}, s.gradeLabel)),
      s.senior ? null : pick,
      s.senior ? null : button(t('court.ui.setRank'), 'btn-ghost small', () => { void act('promote', { citizenId: s.citizenId, grade: Number(pick.value) }, () => t('court.ui.rankSet', { name: s.name })).then((r) => { if (r?.ok) draw(); }); }),
      s.senior ? null : button(t('court.ui.discharge'), 'btn-ghost small danger', async () => {
        if (!(await ask(t('court.ui.dischargeSure', { name: s.name }), true))) return;
        void act('discharge', { citizenId: s.citizenId }, () => t('court.ui.discharged', { name: s.name })).then((r) => { if (r?.ok) draw(); });
      }));
  };
  fill(page,
    heading('users', t('court.ui.tab.staff'), t('court.ui.staffSub', { job: staff.job })),
    el('div', { class: 'cols flip' },
      el('section', { class: 'col' }, el('h3', {}, t('court.ui.team')), staff.staff.length ? el('div', { class: 'cells' }, ...staff.staff.map(row)) : empty(t('court.ui.staffEmpty'), 'users')),
      el('section', { class: 'col' }, el('h3', {}, t('court.ui.recruit')), el('p', { class: 'hint' }, t('court.ui.recruitHint')),
        picker(async (who) => {
          if (!(await ask(t('court.ui.recruitSure', { name: who.name, job: staff.job })))) return;
          void act('recruit', { citizenId: who.citizenId }, () => t('court.ui.offerSent', { name: who.name }));
        }, (p) => inJob.has(p.citizenId))),
    ),
  );
}

/* ---------------- opening and closing ---------------- */

function draw(top = false) {
  if (!data) return;
  if (!tabsFor().some((x) => x.id === tab)) tab = 'docket';
  const scroll = page.scrollTop;
  drawRail();
  if (file) drawCaseFile(); else ({ docket: drawDocket, mine: drawMine, file: drawFile, archive: drawArchive, staff: drawStaff })[tab]();
  page.scrollTop = top ? 0 : scroll;
  page.classList.remove('turn');
  if (top) { void page.offsetWidth; page.classList.add('turn'); }
}

// A hearing moves on while the papers are open: the open case is read again every few seconds.
let poll: ReturnType<typeof setInterval> | null = null;
const stopPolling = () => { if (poll) clearInterval(poll); poll = null; };
function reset() {
  revision++;
  clearTimeout(hideTimer);
  stopPolling();
  closeDialog?.(null);
  for (const finish of waiting.values()) finish(null);
  waiting.clear();
  busy = false;
  court.classList.remove('busy');
  data = null;
  file = null;
  tab = 'docket';
  draft.who = null;
  draft.summary = draft.filter = '';
  draft.charges.clear();
  ruling = freshRuling();
  court.querySelectorAll('.me, .tabs, .sitting, .page, .toasts, .keys').forEach((node) => node.replaceChildren());
}

function acceptState(state: State) {
  if (state.me.citizenId !== data?.me.citizenId) {
    reset();
    court.hidden = true;
    send('close');
    return false;
  }
  data = state;
  return true;
}

async function reread() {
  const paused = () => reading === revision || !data || court.hidden || busy || closeDialog || typing({ target: document.activeElement } as unknown as Event);
  if (paused()) return;
  const current = ++revision;
  const ref = file?.case.ref;
  reading = current;
  const r = await call('state');
  if (reading === current) reading = -1;
  if (current !== revision || paused() || !r?.ok || !acceptState(r.state)) return;
  if (ref) {
    reading = current;
    const c = await call('case', { ref });
    if (reading === current) reading = -1;
    if (current !== revision || paused()) return;
    file = c?.ok && c.file?.case.ref === ref ? c.file : null;
  }
  draw();
}

on('open', ({ state, tab: want, citizenId, name, ref }: { state: State; tab: Tab | null; citizenId: string | null; name: string | null; ref: string | null }) => {
  reset();
  data = state;
  if (want) tab = want;
  if (want === 'file' && citizenId) { draft.who = { citizenId, name: name ?? state.people.find((p) => p.citizenId === citizenId)?.name ?? citizenId }; draft.charges.clear(); draft.summary = ''; }
  court.hidden = false;
  court.classList.remove('leaving');
  draw(true);
  if (ref) void openCase(ref);
  stopPolling();
  poll = setInterval(() => { void reread(); }, 5000);
});
on('changed', () => { void reread(); });

on('close', () => {
  if (court.hidden) return;
  reset();
  court.classList.add('leaving');
  hideTimer = setTimeout(() => { court.hidden = true; court.classList.remove('leaving'); }, 260);
});

window.addEventListener('keydown', (e) => {
  if (!data || court.hidden) return;
  if (e.repeat && ['Enter', ' ', 'Escape'].includes(e.key)) { e.preventDefault(); return; }
  if (closeDialog) {
    if (e.key === 'Escape') { e.preventDefault(); closeDialog(null); }
    else if (e.key === 'Tab') {
      const controls = Array.from(court.querySelectorAll<HTMLElement>('.ask :is(button, input, textarea, select):enabled'));
      const i = controls.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      controls[i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (typing(e)) { (e.target as HTMLElement).blur(); return; }
    e.preventDefault();
    if (file) { go(tab); } else send('close');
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
