/* sb-auror's page: the Auror Office. Case files, the wanted list, criminal records and custody.
   The client script opens it with Web.emit('open'); every request goes back through send('call'). */

import { formatCoins, parseCoins, type AurorCase, type AurorCustody, type AurorWarrant } from '@spellbox/sdk';
import { $, el, glyph, language, on, onLanguage, send, t, translatePage, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

type Outcome = AurorCase['outcome'];
interface Person { citizenId: string; name: string; session: number | null; distance: number | null; restrained: boolean; wand: boolean; custody: boolean; wanted: boolean }
interface Charge { id: string; label: string; fine: number; minutes: number }
interface Prisoner extends AurorCustody { online: boolean; placeLabel: string }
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
}
interface RecordView { citizenId: string; name: string; cases: AurorCase[]; warrants: AurorWarrant[]; custody: AurorCustody | null }

type Tab = 'case' | 'wanted' | 'records' | 'custody';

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
    waiting.set(id, resolve);
    send('call', { id, name, input });
    setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, reason: t('auror.ui.noAnswer') } as T); }, 10_000);
  });
}
on('reply', ({ id, result }: { id: number; result: unknown }) => { waiting.get(id)?.(result); waiting.delete(id); });

/* ---------------- little helpers ---------------- */

const can = (power: string) => !!data?.me.powers.includes(power);
const money = (n: number) => formatCoins(n, 'long', language());
const short = (n: number) => formatCoins(n, 'short', language());
const when = (iso: string) => { try { return new Date(iso).toLocaleString(language() === 'no' ? 'nb' : language(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso.slice(0, 16).replace('T', ' '); } };
const clock = (s: number) => { const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m}:${String(r).padStart(2, '0')}`; };
const metres = (cm: number | null) => (cm === null ? '' : t('auror.ui.metres', { m: Math.max(1, Math.round(cm / 100)) }));
const chargeLabel = (id: string) => data?.charges.find((c) => c.id === id)?.label ?? id;
const fill = (node: HTMLElement, ...kids: Kid[]) => node.replaceChildren(...(kids.filter(Boolean) as (Node | string)[]));
const stamp = (text: string, colour: string) => el('span', { class: `sb-stamp ${colour}` }, text);
const ribbon = (text: string, colour = '', icon?: string) => el('span', { class: `sb-ribbon ${colour}` }, icon ? glyph(icon) : null, text);
const heading = (icon: string, title: string, sub?: string) => el('header', { class: 'head' }, el('h2', {}, glyph(icon), title), sub ? el('p', {}, sub) : null);
const button = (label: string, cls: string, onClick: () => void, disabled = false) => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, label);
  b.disabled = disabled;
  b.addEventListener('click', () => { if (!busy) onClick(); });
  return b;
};
const empty = (text: string) => el('div', { class: 'empty' }, glyph('note'), el('span', {}, text));

/** A small question over the page (the game's browser has no prompt or confirm). Null when they back out. */
function ask(question: string, input = false): Promise<string | null> {
  return new Promise((resolve) => {
    const box = el('input', { class: 'input', maxlength: '200' }) as HTMLInputElement;
    const done = (v: string | null) => { shade.remove(); resolve(v); };
    const yes = button(t('auror.ui.confirm'), 'btn-gold', () => { if (!input || box.value.trim()) done(input ? box.value.trim() : 'yes'); });
    const shade = el('div', { class: 'ask' }, el('div', { class: 'ask-box frame' },
      el('p', {}, question),
      input ? box : null,
      el('div', { class: 'row end' }, button(t('auror.ui.cancel'), 'btn-ghost', () => done(null)), yes),
    ));
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') yes.click(); if (e.key === 'Escape') { e.stopPropagation(); done(null); } });
    office.append(shade);
    if (input) box.focus();
  });
}

function toast(text: string, kind: 'ok' | 'err' = 'ok') {
  const box = office.querySelector('.toasts') as HTMLElement;
  const n = el('div', { class: `toast ${kind}` }, glyph(kind === 'ok' ? 'check' : 'alert'), el('span', {}, text));
  box.append(n);
  setTimeout(() => n.classList.add('out'), 3600);
  setTimeout(() => n.remove(), 4200);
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

const TABS: { id: Tab; icon: string; key: string; power?: string }[] = [
  { id: 'case', icon: 'scroll', key: 'auror.ui.tab.case', power: 'fine' },
  { id: 'wanted', icon: 'megaphone', key: 'auror.ui.tab.wanted' },
  { id: 'records', icon: 'document', key: 'auror.ui.tab.records', power: 'records' },
  { id: 'custody', icon: 'lock', key: 'auror.ui.tab.custody' },
];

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
  nav.replaceChildren(...TABS.filter((x) => !x.power || can(x.power)).map((x) => {
    const count = x.id === 'wanted' ? data!.wanted.length : x.id === 'custody' ? data!.prisoners.length : 0;
    const b = el('button', { class: `tab${tab === x.id ? ' on' : ''}`, type: 'button' }, glyph(x.icon), el('span', {}, t(x.key)), count ? el('span', { class: 'sb-seal' }, String(count)) : null);
    b.addEventListener('click', () => { tab = x.id; draw(); });
    return b;
  }));
  const backup = office.querySelector('.backup') as HTMLButtonElement;
  backup.replaceChildren(glyph('alert'), el('span', {}, t('auror.ui.backup')));
}
(office.querySelector('.backup') as HTMLElement).addEventListener('click', () => { void act('backup', {}, () => t('auror.ui.backupSent')); });
(office.querySelector('.close') as HTMLElement).addEventListener('click', () => send('close'));

/* ---------------- picking someone ---------------- */

/** A list of people in town (nearest first), a filter, and a box for a citizen id of someone who isn't. */
function picker(selected: string | null, onPick: (who: { citizenId: string; name: string }) => void, mark?: (p: Person) => Kid[]) {
  let filter = '';
  const list = el('div', { class: 'people' });
  const render = () => {
    const rows = (data?.people ?? []).filter((p) => !filter || p.name.toLowerCase().includes(filter) || String(p.session ?? '') === filter);
    list.replaceChildren(...(rows.length ? rows.map((p) => {
      const row = el('button', { class: `person${p.citizenId === selected ? ' on' : ''}`, type: 'button' },
        el('span', { class: 'who' }, el('b', {}, p.name), el('small', {}, [p.session !== null ? `#${p.session}` : '', metres(p.distance)].filter(Boolean).join(' · '))),
        el('span', { class: 'marks' }, ...(mark ? mark(p) : []),
          p.restrained ? stamp(t('auror.ui.bound'), 'amber') : null,
          !p.wand ? stamp(t('auror.ui.noWand'), 'dim') : null,
          p.custody ? stamp(t('auror.ui.held'), 'blue') : null,
          p.wanted ? stamp(t('auror.ui.wanted'), 'red') : null),
      );
      row.addEventListener('click', () => onPick({ citizenId: p.citizenId, name: p.name }));
      return row;
    }) : [empty(t('auror.ui.nobodyHere'))]));
  };
  const search = el('input', { class: 'input', placeholder: t('auror.ui.filter') });
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); render(); });
  const lookup = el('input', { class: 'input', placeholder: t('auror.ui.lookupHint') });
  const go = button(t('auror.ui.lookup'), 'btn-ghost small', async () => {
    const q = lookup.value.trim();
    if (!q) return;
    const r = await call('lookup', { query: q });
    if (!r?.ok) return toast(r?.reason ?? t('auror.ui.failed'), 'err');
    onPick({ citizenId: r.citizenId, name: r.name });
  });
  lookup.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  render();
  return el('div', { class: 'picker' }, search, list, el('div', { class: 'lookup' }, lookup, go));
}

/** Charge cards to tick. */
function chargeGrid(chosen: Set<string>, onChange: () => void) {
  return el('div', { class: 'charges' }, ...(data?.charges ?? []).map((c) => {
    const card = el('button', { class: `charge${chosen.has(c.id) ? ' on' : ''}`, type: 'button' },
      el('span', { class: 'tick' }, glyph('check')),
      el('span', { class: 'what' }, c.label),
      el('span', { class: 'cost' }, c.fine ? short(c.fine) : '', c.minutes ? el('em', {}, t('auror.ui.minutesShort', { n: c.minutes })) : null),
    );
    card.addEventListener('click', () => { if (chosen.has(c.id)) chosen.delete(c.id); else chosen.add(c.id); card.classList.toggle('on'); onChange(); });
    return card;
  }));
}

/* ---------------- case file ---------------- */

const draft = { suspect: null as { citizenId: string; name: string } | null, charges: new Set<string>(), notes: '', minutes: '', cell: '' };

function drawCase() {
  if (!data) return;
  const d = data;
  const totals = el('div', { class: 'totals' });
  const outcomes = el('div', { class: 'outcomes' });
  const notes = el('textarea', { class: 'input notes', placeholder: t('auror.ui.notesHint'), maxlength: '1000' }) as HTMLTextAreaElement;
  notes.value = draft.notes;
  notes.addEventListener('input', () => { draft.notes = notes.value; });

  const refresh = () => {
    const chosen = d.charges.filter((c) => draft.charges.has(c.id));
    const fine = Math.min(chosen.reduce((n, c) => n + c.fine, 0), d.limits.maxFine);
    const minutes = chosen.reduce((n, c) => n + c.minutes, 0);
    const sentence = Math.min(minutes, d.limits.azkabanMax);
    const suspect = d.people.find((p) => p.citizenId === draft.suspect?.citizenId);
    totals.replaceChildren(
      el('div', {}, el('span', {}, t('auror.ui.fine')), el('b', {}, fine ? money(fine) : t('auror.ui.none'))),
      el('div', {}, el('span', {}, t('auror.ui.sentence')), el('b', {}, sentence ? t('auror.ui.minutes', { n: sentence }) : t('auror.ui.none'))),
    );
    const ready = !!draft.suspect && chosen.length > 0;
    const bound = !!suspect?.restrained;
    const minutesBox = el('input', { class: 'input minutes', type: 'number', min: '1', placeholder: t('auror.ui.minutesHint') }) as HTMLInputElement;
    minutesBox.value = draft.minutes;
    minutesBox.addEventListener('input', () => { draft.minutes = minutesBox.value; });
    const cellPick = el('select', { class: 'input cell' }) as HTMLSelectElement;
    cellPick.append(el('option', { value: '' }, t('auror.ui.anyCell')), ...d.cells.map((c) => el('option', { value: c.name }, `${c.label}${c.held ? ` (${c.held})` : ''}`)));
    cellPick.value = draft.cell;
    cellPick.addEventListener('change', () => { draft.cell = cellPick.value; });
    const file = (outcome: Outcome) => act('charge', {
      citizenId: draft.suspect!.citizenId, charges: [...draft.charges], outcome, notes: draft.notes,
      minutes: outcome === 'cell' || outcome === 'azkaban' ? draft.minutes : '', cell: outcome === 'cell' ? draft.cell : '',
    }, (r) => t('auror.ui.filed', { ref: r.ref })).then((r) => {
      if (!r?.ok) return;
      draft.suspect = null; draft.charges.clear(); draft.notes = ''; draft.minutes = '';
      draw();
    });
    const why = !draft.suspect ? t('auror.ui.pickSuspect') : !chosen.length ? t('auror.ui.pickCharges') : '';
    fill(outcomes, 
      why ? el('p', { class: 'hint' }, why) : null,
      el('div', { class: 'row' },
        button(t('auror.ui.caution'), 'btn-ghost', () => void file('caution'), !ready),
        button(t('auror.ui.fineOnly'), 'btn-ghost', () => void file('fine'), !ready || !fine),
      ),
      can('cell') ? el('div', { class: 'row' },
        d.cells.length ? cellPick : null,
        button(t('auror.ui.toCell'), 'btn-ghost', () => void file('cell'), !ready || !bound || !d.cells.length),
        !d.cells.length ? el('small', { class: 'hint' }, t('auror.ui.noCells')) : null,
      ) : null,
      can('azkaban') ? el('div', { class: 'row' },
        minutesBox,
        button(t('auror.ui.toAzkaban'), 'btn-gold', () => void file('azkaban'), !ready || !bound || !sentence || !d.azkaban),
        !d.azkaban ? el('small', { class: 'hint' }, t('auror.ui.noAzkaban')) : null,
      ) : null,
      ready && !bound && (can('cell') || can('azkaban')) ? el('p', { class: 'hint' }, t('auror.ui.boundFirst')) : null,
    );
  };

  fill(page, 
    heading('scroll', t('auror.ui.tab.case'), t('auror.ui.caseSub')),
    el('div', { class: 'cols' },
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.suspect')),
        draft.suspect ? el('div', { class: 'chosen' }, glyph('user'), el('b', {}, draft.suspect.name), button(t('auror.ui.change'), 'btn-ghost small', () => { draft.suspect = null; draw(); })) : null,
        draft.suspect ? null : picker(null, (who) => { draft.suspect = who; draw(); }),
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

const wdraft = { suspect: null as { citizenId: string; name: string } | null, charges: new Set<string>(), reason: '', reward: '', open: false };

function poster(w: AurorWarrant) {
  return el('article', { class: 'poster' },
    el('div', { class: 'ministry' }, t('auror.ui.posterTop')),
    el('h4', {}, t('auror.ui.wantedBig')),
    el('div', { class: 'pname' }, w.suspect),
    el('div', { class: 'pfor' }, w.charges.map(chargeLabel).join(' · ')),
    w.reason ? el('div', { class: 'preason' }, `“${w.reason}”`) : null,
    w.reward ? el('div', { class: 'preward' }, el('span', {}, t('auror.ui.reward')), el('b', {}, money(w.reward))) : null,
    el('footer', {}, el('span', {}, w.ref), el('span', {}, t('auror.ui.issuedBy', { name: w.issuedBy, when: when(w.createdAt) }))),
    can('warrant') ? button(t('auror.ui.withdraw'), 'btn-ghost small', async () => {
      const reason = await ask(t('auror.ui.withdrawWhy'), true);
      if (!reason) return;
      void act('closeWarrant', { ref: w.ref, reason }, () => t('auror.ui.withdrawn', { ref: w.ref })).then(() => draw());
    }) : null,
  );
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
      const amount = wdraft.reward.trim() ? parseCoins(wdraft.reward) : 0;
      if (amount === null) return toast(t('auror.ui.notAmount'), 'err');
      void act('warrant', { citizenId: wdraft.suspect?.citizenId, charges: [...wdraft.charges], reason: wdraft.reason, reward: amount }, (r) => t('auror.ui.issued', { ref: r.ref })).then((r) => {
        if (!r?.ok) return;
        Object.assign(wdraft, { suspect: null, reason: '', reward: '', open: false });
        wdraft.charges.clear();
        draw();
      });
    };
    return el('div', { class: 'cols issue' },
      el('section', { class: 'col' },
        el('h3', {}, t('auror.ui.suspect')),
        wdraft.suspect ? el('div', { class: 'chosen' }, glyph('user'), el('b', {}, wdraft.suspect.name), button(t('auror.ui.change'), 'btn-ghost small', () => { wdraft.suspect = null; draw(); }))
          : picker(null, (who) => { wdraft.suspect = who; draw(); }),
      ),
      el('section', { class: 'col wide' },
        el('h3', {}, t('auror.ui.charges')),
        chargeGrid(wdraft.charges, () => {}),
        el('div', { class: 'row' }, reason, reward),
        el('div', { class: 'row' },
          button(t('auror.ui.cancel'), 'btn-ghost', () => { wdraft.open = false; draw(); }),
          button(t('auror.ui.issue'), 'btn-gold', issue),
        ),
      ),
    );
  };
  fill(page, 
    heading('megaphone', t('auror.ui.tab.wanted'), t('auror.ui.wantedSub')),
    can('warrant') && !wdraft.open ? el('div', { class: 'row end' }, button(t('auror.ui.newWarrant'), 'btn-gold', () => { wdraft.open = true; draw(); })) : null,
    wdraft.open && can('warrant') ? form() : null,
    d.wanted.length ? el('div', { class: 'posters' }, ...d.wanted.map(poster)) : empty(t('auror.ui.nobodyWanted')),
  );
}

/* ---------------- records ---------------- */

let shown: RecordView | null = null;

const outcomeStamp = (c: AurorCase) => {
  const colour = { caution: 'green', fine: 'amber', cell: 'blue', azkaban: 'red' }[c.outcome];
  return stamp(t(`auror.ui.outcome.${c.outcome}`), colour);
};

function caseRow(c: AurorCase) {
  return el('article', { class: `case${c.pardonedAt ? ' pardoned' : ''}` },
    el('div', { class: 'top' }, el('b', {}, c.ref), outcomeStamp(c), c.pardonedAt ? stamp(t('auror.ui.pardoned'), 'gold') : null, el('span', { class: 'date' }, when(c.createdAt))),
    shown ? null : el('div', { class: 'who' }, glyph('user'), c.suspect),
    el('div', { class: 'for' }, c.charges.map(chargeLabel).join(' · ')),
    el('div', { class: 'facts' },
      c.fine ? el('span', {}, t('auror.ui.finePaid', { paid: short(c.finePaid), fine: short(c.fine) })) : null,
      c.minutes ? el('span', {}, t('auror.ui.minutes', { n: c.minutes })) : null,
      el('span', {}, t('auror.ui.byOfficer', { name: c.officer })),
    ),
    c.notes ? el('p', { class: 'notes-text' }, c.notes) : null,
    can('pardon') && !c.pardonedAt ? button(t('auror.ui.pardon'), 'btn-ghost small', async () => {
      if (!(await ask(t('auror.ui.pardonSure', { ref: c.ref })))) return;
      void act('pardon', { ref: c.ref }, () => t('auror.ui.pardonDone', { ref: c.ref })).then(async (r) => { if (r?.ok && shown) await openRecord(shown.citizenId); else draw(); });
    }) : null,
  );
}

async function openRecord(citizenId: string) {
  const r = await call('record', { citizenId });
  if (!r?.ok) return toast(r?.reason ?? t('auror.ui.failed'), 'err');
  shown = r as RecordView;
  tab = 'records';
  draw();
}

function drawRecords() {
  if (!data) return;
  if (!shown) {
    fill(page, 
      heading('document', t('auror.ui.tab.records'), t('auror.ui.recordsSub')),
      el('div', { class: 'cols' },
        el('section', { class: 'col' }, el('h3', {}, t('auror.ui.lookUp')), picker(null, (who) => void openRecord(who.citizenId))),
        el('section', { class: 'col wide' }, el('h3', {}, t('auror.ui.recent')), data.recent.length ? el('div', { class: 'cases' }, ...data.recent.map(caseRow)) : empty(t('auror.ui.noCases'))),
      ),
    );
    return;
  }
  const r = shown;
  const openW = r.warrants.filter((w) => !w.closedAt);
  fill(page, 
    heading('document', r.name, t('auror.ui.recordOf')),
    el('div', { class: 'row' },
      button(t('auror.ui.back'), 'btn-ghost small', () => { shown = null; draw(); }),
      can('fine') ? button(t('auror.ui.openCase'), 'btn-ghost small', () => { draft.suspect = { citizenId: r.citizenId, name: r.name }; tab = 'case'; draw(); }) : null,
      r.custody ? ribbon(t('auror.ui.inCustody', { place: r.custody.kind === 'azkaban' ? t('auror.ui.azkaban') : r.custody.place, time: clock(r.custody.secondsLeft) }), 'blue', 'lock') : null,
      openW.length ? ribbon(t('auror.ui.wantedNow', { ref: openW.map((w) => w.ref).join(', ') }), 'red', 'alert') : null,
    ),
    el('div', { class: 'summary' },
      el('div', {}, el('b', {}, String(r.cases.length)), el('span', {}, t('auror.ui.casesCount'))),
      el('div', {}, el('b', {}, String(r.cases.filter((c) => c.outcome === 'azkaban' && !c.pardonedAt).length)), el('span', {}, t('auror.ui.azkabanCount'))),
      el('div', {}, el('b', {}, short(r.cases.filter((c) => !c.pardonedAt).reduce((n, c) => n + c.fine, 0))), el('span', {}, t('auror.ui.finesTotal'))),
    ),
    r.cases.length ? el('div', { class: 'cases' }, ...r.cases.map(caseRow)) : empty(t('auror.ui.clean')),
    r.warrants.length ? el('h3', {}, t('auror.ui.warrants')) : null,
    ...r.warrants.map((w) => el('div', { class: 'warrant-line' }, el('b', {}, w.ref), w.closedAt ? stamp(w.closedReason === 'served' ? t('auror.ui.served') : t('auror.ui.closed'), 'dim') : stamp(t('auror.ui.open'), 'red'), el('span', {}, w.charges.map(chargeLabel).join(' · ')), el('span', { class: 'date' }, when(w.createdAt)))),
  );
}

/* ---------------- custody ---------------- */

function drawCustody() {
  if (!data) return;
  const d = data;
  fill(page, 
    heading('lock', t('auror.ui.tab.custody'), t('auror.ui.custodySub')),
    d.treasury !== null ? el('div', { class: 'treasury' }, glyph('coins'), el('span', {}, t('auror.ui.treasury')), el('b', {}, money(d.treasury))) : null,
    d.prisoners.length ? el('div', { class: 'cells' }, ...d.prisoners.map((p) => el('article', { class: `prisoner ${p.kind}` },
      el('span', { class: `sb-lamp${p.online ? ' green' : ' off'}` }),
      el('div', { class: 'who' }, el('b', {}, p.name), el('small', {}, `${p.placeLabel}${p.caseRef ? ` · ${p.caseRef}` : ''}`)),
      el('div', { class: 'left', 'data-left': String(p.secondsLeft), 'data-online': p.online ? '1' : '' }, clock(p.secondsLeft)),
      can('pardon') ? button(t('auror.ui.letOut'), 'btn-ghost small', async () => {
        if (!(await ask(t('auror.ui.letOutSure', { name: p.name })))) return;
        void act('free', { citizenId: p.citizenId }, () => t('auror.ui.letOutDone', { name: p.name })).then(() => draw());
      }) : null,
    ))) : empty(t('auror.ui.nobodyHeld')),
    el('p', { class: 'hint' }, t('auror.ui.onlineOnly')),
  );
}
// The custody clocks tick down on screen (for people in town; the server keeps the real time).
setInterval(() => {
  if (office.hidden || tab !== 'custody') return;
  for (const n of Array.from(page.querySelectorAll<HTMLElement>('.left[data-online="1"]'))) {
    const s = Math.max(0, Number(n.dataset.left) - 1);
    n.dataset.left = String(s);
    n.textContent = clock(s);
  }
}, 1000);

/* ---------------- opening and closing ---------------- */

function draw() {
  if (!data) return;
  if (tab === 'case' && !can('fine')) tab = 'wanted';
  if (tab === 'records' && !can('records')) tab = 'wanted';
  drawRail();
  ({ case: drawCase, wanted: drawWanted, records: drawRecords, custody: drawCustody })[tab]();
  page.scrollTop = 0;
}

on('open', ({ state, tab: want, citizenId }: { state: Office; tab: Tab | null; citizenId: string | null }) => {
  data = state;
  shown = null;
  if (want) tab = want;
  if (citizenId && want === 'case') {
    const p = state.people.find((x) => x.citizenId === citizenId);
    if (p) draft.suspect = { citizenId, name: p.name };
  }
  office.hidden = false;
  office.classList.remove('leaving');
  draw();
  if (citizenId && want === 'records') void openRecord(citizenId);
});

on('close', () => {
  if (office.hidden) return;
  office.classList.add('leaving');
  setTimeout(() => { office.hidden = true; office.classList.remove('leaving'); }, 260);
});

window.addEventListener('keydown', (e) => {
  if (office.hidden) return;
  if (e.key === 'Escape' && !office.querySelector('.ask')) { e.preventDefault(); send('close'); }
});

onLanguage(() => { translatePage(); draw(); });

// Tell the client the page is up, so what it sends from now on arrives.
send('ready');
