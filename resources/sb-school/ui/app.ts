/* sb-school: the school planner. Four pages in one book: the timetable (what's on, what's next and
   the way there), the House Cup (the four hourglasses, who earned and lost what), your own record,
   and for professors, prefects and staff the page they run classes and hand out points from.
   The client script sends 'open' and 'update' with a view, 'answer' with the server's reply (which
   carries a fresh view) and 'close'. The page sends one event per button. Who may do what is the
   server's business; this page only shows it. */

import { $, crest, el, glyph, on, onLanguage, ornament, send, svg, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import type { PlannerRow, PlannerStudent, PlannerTab, PlannerView } from '../server/planner-view.js';

useLocales(locales);

type View = PlannerView;
type Staff = NonNullable<View['staff']>;

const root = $('#planner');
let v: View | null = null;
let tab: PlannerTab = 'timetable';
let busy = false;
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
/** Buttons that want a second click, by their key. */
let arming: string | null = null;
/** When the view in hand arrived, on this page's clock: every "in so many ms" counts from here. */
let stamp = 0;
let ticker = 0;
/** A fresh view came while someone was typing or choosing: draw it when they're done. */
let deferred = false;
/** A countdown ran out: a fresh view has been asked for (once). */
let asked = false;

/** What the staff page has filled in. It outlives redraws, and closes with the planner. */
const form = { student: '', points: 5, reason: '', startSubject: '', startLesson: '', presentIn: '', passSubject: '', passLesson: '', detention: '' };
const resetForm = () => Object.assign(form, { student: '', points: 5, reason: '', startSubject: '', startLesson: '', presentIn: '', passSubject: '', passLesson: '', detention: '' });

const HOUSE_ORDER = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const houseName = (h: string) => v?.houses[h] ?? h;
const KIND_ICON: Record<PlannerRow['kind'], string> = { class: 'book', lunch: 'goblet', free: 'star', curfew: 'moon' };

/* ---------------- small pieces ---------------- */

const button = (text: Kid | Kid[], cls: string, fn: () => void, disabled = false): HTMLButtonElement => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, ...(Array.isArray(text) ? text : [text]));
  if (disabled || busy) b.disabled = true;
  b.onclick = (e) => { e.stopPropagation(); fn(); };
  return b;
};
/** A button that asks "are you sure?" on the first click. */
const careful = (key: string, text: string, sure: string, cls: string, fn: () => void, disabled = false) => {
  const armed = arming === key;
  return button(armed ? sure : text, `${cls}${armed ? ' armed' : ''}`, () => {
    if (!armed) { arming = key; render(); setTimeout(() => { if (arming === key) { arming = null; render(); } }, 3500); return; }
    arming = null;
    fn();
  }, disabled);
};
const ribbon = (text: Kid, cls = '') => el('span', { class: `sb-ribbon ${cls}` }, text);
const stampMark = (text: string, cls = '') => el('span', { class: `sb-stamp ${cls}` }, text);
const empty = (text: string, icon: string, ...more: Kid[]) => el('div', { class: 'empty' }, glyph(icon, '', true), el('p', {}, text), ...more);
const card = (cls: string, icon: string, title: string, ...kids: Kid[]) => el('section', { class: `leaf ${cls}` },
  el('div', { class: 'cardhead' }, glyph(icon), el('span', {}, title)), ...kids);
/** A name that gives way (with an ellipsis) to the badges beside it. */
const nm = (text: string) => el('span', { class: 'nm' }, text);
const houseDot = (house: string) => el('i', { class: 'hdot', 'data-house': house, title: houseName(house) });

function act(event: string, payload: Record<string, unknown> = {}) {
  if (busy) return;
  busy = true;
  send(event, payload);
  render();
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; root.querySelector('.note')?.classList.remove('on'); }, 6000);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

/* ---------------- clocks ---------------- */

const left = (ms: number) => ms - (Date.now() - stamp);
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};
/** A countdown the ticker keeps moving: only its text changes. */
const countdown = (ms: number, cls = '') => el('b', { class: `countdown ${cls}`, 'data-ms': String(ms) }, mmss(left(ms)));
const castleTime = (view: View) => {
  const minute = (view.day.minute + ((Date.now() - stamp) / 1000) * view.day.perSecond) % 1440;
  const m = Math.floor(minute);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const ago = (ms: number) => {
  const m = Math.floor((ms + (Date.now() - stamp)) / 60_000);
  if (m < 1) return t('school.ui.ago.now');
  if (m < 60) return t('school.ui.ago.min', { m });
  if (m < 1440) return t('school.ui.ago.hours', { h: Math.floor(m / 60) });
  return t('school.ui.ago.days', { d: Math.floor(m / 1440) });
};

/** One timer for every clock on the page, touching only their text. Stops when the page closes. */
function tick() {
  if (!v) return;
  for (const n of Array.from(root.querySelectorAll<HTMLElement>('.countdown'))) n.textContent = mmss(left(Number(n.dataset.ms)));
  const c = root.querySelector('.castle b');
  if (c) c.textContent = castleTime(v);
  // The bell went while the planner was open: ask for the new timetable (the server usually beats us to it).
  if (!asked && !busy && v.day.enabled && left(v.day.endsInMs) < -1500) { asked = true; send('tab', { tab }); }
}
function startTicker() {
  if (ticker) return;
  ticker = window.setInterval(() => { if (root.hidden) { clearInterval(ticker); ticker = 0; return; } tick(); }, 1000);
}

/* ---------------- the timetable ---------------- */

function rowOf(r: PlannerRow, view: View): HTMLElement {
  const title = r.subject ?? (r.kind === 'class' ? t('school.hud.free') : r.kind === 'lunch' ? t('school.hud.lunch') : r.kind === 'curfew' ? t('school.hud.curfew') : t('school.hud.freeTime'));
  const icon = r.subject ? (r.kind === 'curfew' ? 'moon' : 'book') : r.kind === 'class' ? 'bell' : KIND_ICON[r.kind];
  const when = r.state === 'now'
    ? el('div', { class: 'when' }, ribbon(t('school.ui.now'), 'gold'), el('span', {}, t('school.ui.endsIn'), ' ', countdown(r.endsInMs)))
    : el('div', { class: 'when' }, r.state === 'next' ? ribbon(t('school.ui.nextUp'), 'blue') : null, el('span', {}, t('school.ui.startsIn'), ' ', countdown(r.startsInMs)));
  const where = [r.place, r.detail].filter(Boolean).join(' · ');
  return el('li', { class: `slot ${r.state} k-${r.kind}${r.subject ? ' mine' : ''}` },
    el('span', { class: 'time' }, r.time),
    el('span', { class: 'mark' }, glyph(icon)),
    el('div', { class: 'what' },
      el('b', {}, nm(title), r.seated ? ribbon(t('school.ui.inSeat'), 'green') : null),
      where ? el('span', {}, where) : r.kind === 'curfew' && view.me.student ? el('span', {}, t('school.hud.curfewDetail')) : null),
    when,
    r.subjectId && view.me.student && !r.seated ? iconButton('goto', t('school.ui.showWay'), () => act('route', { place: r.subjectId! })) : el('span', { class: 'nogo' }));
}

const iconButton = (icon: string, title: string, fn: () => void, disabled = false) => {
  const b = button(glyph(icon), 'btn-ghost icon', fn, disabled);
  b.title = title;
  return b;
};

function timetableTab(view: View): HTMLElement {
  const tt = view.timetable;
  const n = tt.next;

  const hero = n
    ? el('div', { class: `leaf hero${n.now ? ' on' : ''}` },
      el('div', { class: 'cardhead' }, glyph(n.seated ? 'check' : n.now ? 'bell' : 'hourglass'), el('span', {}, t(n.seated ? 'school.ui.inSeat' : n.now ? 'school.ui.onNow' : 'school.ui.next'))),
      el('h3', {}, n.label),
      el('div', { class: 'place' }, glyph('pin'), el('span', {}, n.place)),
      n.topic ? el('p', { class: 'fine' }, n.topic) : null,
      el('div', { class: 'count' },
        el('span', {}, t(n.seated ? 'school.ui.endsIn' : n.now ? (n.startsInMs > 0 ? 'school.ui.lessonIn' : 'school.ui.begun') : 'school.ui.startsIn')),
        n.seated ? countdown(view.day.endsInMs, 'big') : n.now && n.startsInMs <= 0 ? el('b', { class: 'big late' }, glyph('alert')) : countdown(n.startsInMs, 'big')),
      n.seated ? null : el('div', { class: 'go' },
        button([glyph('goto'), t('school.ui.showWay')], 'btn-gold wide', () => act('route', { place: 'next' }), !n.marked),
        el('div', { class: 'pair' },
          button([glyph('wand'), t('school.ui.pointMe')], 'btn-ghost small', () => act('pointme'), !n.marked),
          n.now ? button([glyph('check'), t('school.ui.takeSeat')], 'btn-ghost small', () => act('attend')) : null)),
      !n.marked && !n.seated ? el('p', { class: 'fine' }, t('school.ui.notMarked')) : null)
    : el('div', { class: 'leaf hero idle' },
      el('div', { class: 'cardhead' }, glyph('star'), el('span', {}, t('school.ui.next'))),
      el('h3', {}, t(view.me.student ? 'school.ui.nothingNext' : 'school.ui.noLessons')),
      el('p', { class: 'fine' }, t(view.me.student ? 'school.ui.nothingNextHint' : 'school.ui.noLessonsHint')));

  const way = view.me.student || tt.places.length ? card('way', 'pin', t('school.ui.findWay'),
    tt.places.length ? el('div', { class: 'chips' }, ...tt.places.map((p) => button([glyph(p.icon), p.label], 'btn-ghost chip', () => act('route', { place: p.id })))) : null,
    tt.route ? el('div', { class: 'routing' }, glyph('goto'), el('span', {}, t('school.ui.routeTo', { place: tt.route })), button(t('school.ui.stopRoute'), 'btn-ghost small', () => act('routeOff'))) : null,
    view.me.student ? el('label', { class: 'switchline' },
      el('span', {}, t('school.ui.autoRoutes')),
      toggle(tt.guidance, (onNow) => act('guidance', { on: onNow }))) : null) : null;

  const list = view.day.enabled && tt.rows.length
    ? el('ol', { class: 'day' }, ...tt.rows.map((r) => rowOf(r, view)))
    : empty(t('school.ui.dayOff'), 'bell');

  return el('div', { class: 'ttwrap' },
    el('div', { class: 'side' }, hero, way),
    el('div', { class: 'main' },
      el('div', { class: 'listhead' }, el('h3', {}, t('school.ui.today')), view.me.section ? el('i', {}, view.me.section) : null),
      list,
      tt.teaching.length ? el('div', { class: 'extra' }, el('h3', {}, t('school.ui.teachingNow')),
        el('div', { class: 'chips' }, ...tt.teaching.map((c) => ribbon([c.subject, ' · ', c.teacher].join(''), 'amber')))) : null,
      tt.specials.length ? el('div', { class: 'extra' }, el('h3', {}, t('school.ui.specials')),
        el('ul', { class: 'plain' }, ...tt.specials.map((s) => el('li', {}, glyph('star'), el('span', {}, s))))) : null));
}

const toggle = (on: boolean, fn: (next: boolean) => void) => {
  const b = el('button', { class: `switch${on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(on) }, el('i', {}));
  if (busy) b.disabled = true;
  b.onclick = () => fn(!on);
  return b;
};

/* ---------------- the House Cup ---------------- */

let glassId = 0;
/** One of the four hourglasses in the Reception Hall: the gems pile up in the bottom bulb. */
function hourglass(level: number): SVGElement {
  const id = `g${glassId++}`;
  // The bottom bulb runs from y=62 (the neck) to y=110 (the base); the top one empties as it fills.
  const fill = 110 - Math.max(0, Math.min(1, level)) * 44;
  const top = 14 + Math.max(0, Math.min(1, level)) * 40;
  return svg(`
    <svg viewBox="0 0 80 124" class="glass" aria-hidden="true">
      <defs>
        <clipPath id="${id}b"><path d="M40 62 C58 70 66 84 66 110 H14 C14 84 22 70 40 62 Z"/></clipPath>
        <clipPath id="${id}t"><path d="M14 14 H66 C66 40 58 54 40 62 C22 54 14 40 14 14 Z"/></clipPath>
        <linearGradient id="${id}s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></linearGradient>
        <pattern id="${id}p" width="9" height="8" patternUnits="userSpaceOnUse"><path d="M0 4 L4.5 0 L9 4 L4.5 8 Z" fill="rgba(255,255,255,.16)"/><path d="M4.5 0 L9 4 L4.5 8" fill="none" stroke="rgba(0,0,0,.22)" stroke-width=".6"/></pattern>
      </defs>
      <g clip-path="url(#${id}t)"><rect class="gem dim" x="10" y="${top}" width="60" height="${Math.max(0, 62 - top)}"/><rect x="10" y="${top}" width="60" height="${Math.max(0, 62 - top)}" fill="url(#${id}p)"/></g>
      <g clip-path="url(#${id}b)"><rect class="gem" x="10" y="${fill}" width="60" height="${110 - fill}"/><rect x="10" y="${fill}" width="60" height="${110 - fill}" fill="url(#${id}p)"/></g>
      <path class="pane" d="M14 14 H66 C66 40 58 54 40 62 C58 70 66 84 66 110 H14 C14 84 22 70 40 62 C22 54 14 40 14 14 Z"/>
      <path d="M14 14 H66 C66 40 58 54 40 62 C58 70 66 84 66 110 H14 C14 84 22 70 40 62 C22 54 14 40 14 14 Z" fill="url(#${id}s)"/>
      <path class="brass" d="M8 6 H72 a3 3 0 0 1 3 3 v2 a3 3 0 0 1 -3 3 H8 a3 3 0 0 1 -3 -3 V9 a3 3 0 0 1 3 -3 Z M8 110 H72 a3 3 0 0 1 3 3 v2 a3 3 0 0 1 -3 3 H8 a3 3 0 0 1 -3 -3 v-2 a3 3 0 0 1 3 -3 Z"/>
      <path class="post" d="M9.5 14 V110 M70.5 14 V110"/>
    </svg>`);
}

function cupTab(view: View): HTMLElement {
  const c = view.cup;
  const top = Math.max(1, ...c.standings.map((s) => s.points));
  const best = c.standings[0]?.points ?? 0;
  const place = new Map(c.standings.map((s, i) => [s.house, i]));
  const glasses = HOUSE_ORDER.map((h) => {
    const s = c.standings.find((x) => x.house === h) ?? { house: h, points: 0 };
    const leading = best > 0 && s.points === best;
    return el('div', { class: `house${leading ? ' lead' : ''}${c.mine?.house === h ? ' mine' : ''}`, 'data-house': h },
      el('div', { class: 'laurel' }, leading ? glyph('crown') : null),
      hourglass(s.points <= 0 ? 0 : 0.08 + 0.92 * (s.points / top)),
      el('div', { class: 'hname' }, crest(h), el('span', {}, houseName(h))),
      el('div', { class: 'hpoints' }, String(s.points)),
      el('div', { class: 'hrank' }, leading ? ribbon(t('school.ui.cup.leading'), 'gold') : el('span', {}, t('school.ui.cup.place', { n: (place.get(h) ?? 0) + 1 })), c.mine?.house === h ? ribbon(t('school.ui.cup.yours')) : null));
  });

  const recent = c.recent.length
    ? el('ul', { class: 'ledger' }, ...c.recent.map((e) => el('li', { class: `${e.points < 0 ? 'minus' : 'plus'}${e.mine ? ' me' : ''}` },
      el('b', { class: 'amount' }, `${e.points > 0 ? '+' : '−'}${Math.abs(e.points)}`),
      houseDot(e.house),
      el('div', { class: 'what' }, el('b', {}, nm(e.name), e.mine ? ribbon(t('school.ui.cup.you')) : null), el('span', {}, e.reason)),
      el('span', { class: 'ago' }, ago(e.agoMs)))))
    : el('p', { class: 'hint' }, t('school.ui.cup.none'));

  const mine = c.mine
    ? el('div', { class: 'leaf yours', 'data-house': c.mine.house },
      el('div', { class: 'cardhead' }, glyph('star'), el('span', {}, t('school.ui.cup.yourPart'))),
      el('div', { class: 'two' },
        el('div', {}, el('b', {}, String(c.mine.term)), el('span', {}, t('school.ui.cup.term'))),
        el('div', {}, el('b', {}, String(c.mine.allTime)), el('span', {}, t('school.ui.cup.allTime')))))
    : null;

  return el('div', { class: 'cupwrap' },
    el('div', { class: 'main' },
      el('div', { class: 'glasses' }, ...glasses),
      el('div', { class: 'under' },
        c.past.length ? el('div', { class: 'past' }, glyph('goblet'), el('span', {}, t('school.ui.cup.past')),
          ...c.past.map((p) => el('span', { class: 'won' }, ...p.winners.map((h) => houseDot(h)), el('b', {}, p.winners.map(houseName).join(' & ')), el('i', {}, p.date)))) : el('span', {}),
        c.canEnd ? careful('cupEnd', t('school.ui.cup.end'), t('school.ui.cup.endSure'), 'btn-ghost danger small', () => act('cupEnd')) : null)),
    el('aside', { class: 'side' }, mine, el('div', { class: 'leaf lately' }, el('div', { class: 'cardhead' }, glyph('scroll'), el('span', {}, t('school.ui.cup.recent'))), recent)));
}

/* ---------------- my record ---------------- */

const GRADE_TONE: Record<string, string> = { O: 'gold', E: 'green', A: 'blue', P: 'amber', D: 'red', T: 'red' };

function recordTab(view: View): HTMLElement {
  const r = view.record;
  const pips = r.progress ? el('div', { class: 'pips' }, ...Array.from({ length: Math.min(r.progress.total, 24) }, (_, i) => el('i', { class: i < r.progress!.count ? 'on' : '' }))) : null;
  const facts = el('div', { class: 'leaf facts' },
    el('div', { class: 'cardhead' }, glyph('mortarboard'), el('span', {}, r.student ? t('school.ui.year', { year: r.year }) : t('school.ui.graduate'))),
    r.progress ? el('div', { class: 'yearline' }, pips, el('span', {}, t('school.ui.rec.classes', { count: r.progress.count, total: r.progress.total }))) : null,
    !r.student && r.graduatedAt ? el('p', { class: 'fine' }, t('school.transcript.left', { date: r.graduatedAt.slice(0, 10) })) : null,
    el('div', { class: 'three' },
      el('div', {}, el('b', {}, String(r.lessons)), el('span', {}, t('school.ui.rec.lessons'))),
      el('div', {}, el('b', {}, r.attended === null ? '…' : String(r.attended)), el('span', {}, t('school.ui.rec.attended'))),
      el('div', {}, el('b', {}, r.attended === null ? '…' : String(r.late)), el('span', {}, t('school.ui.rec.late')))));

  const detention = r.detention ? el('div', { class: 'leaf warn' },
    el('div', { class: 'cardhead' }, glyph('gavel'), el('span', {}, t('school.ui.rec.detention'))),
    el('p', {}, r.detention.reason),
    el('p', { class: 'fine' }, t('school.ui.rec.detentionBy', { by: r.detention.by }))) : null;

  const practise = r.practise.length ? card('practise', 'wand', t('school.ui.rec.practise'),
    el('ul', { class: 'todo' }, ...r.practise.map((p) => el('li', {}, el('div', { class: 'what' }, el('b', {}, nm(p.label)), el('span', {}, p.spell)),
      button(t('school.ui.rec.practiseBtn'), 'btn-gold small', () => act('practise', { which: p.id }))))),
    el('p', { class: 'fine' }, t('school.ui.rec.practiseHint'))) : null;

  const spells = card('spells', 'sparkle', t('school.transcript.spells'),
    r.spells.length ? el('div', { class: 'chips' }, ...r.spells.map((s) => ribbon(s))) : el('p', { class: 'fine' }, t('school.transcript.noneYet')));

  const rows = r.subjects.map((s) => {
    const share = s.total ? Math.round((s.passed / s.total) * 100) : 0;
    return el('div', { class: `subject${s.enrolled || !r.student ? '' : ' off'}${r.student ? '' : ' past'}` },
      el('div', { class: 'what' },
        el('b', {}, nm(s.label), r.student ? ribbon(t(s.core ? 'school.ui.rec.core' : 'school.ui.rec.elective'), s.core ? '' : 'dim') : null),
        el('span', {}, s.next ? t('school.ui.rec.nextLesson', { lesson: s.next }) : s.enrolled ? t('school.ui.rec.caughtUp') : s.canEnroll ? t('school.ui.rec.notTaking') : '')),
      el('div', { class: 'progress' }, el('div', { class: 'bar' }, el('i', { style: `width:${share}%` })), el('span', {}, `${s.passed}/${s.total}`)),
      el('div', { class: 'grades' },
        s.owl ? el('span', { class: 'grade' }, el('i', {}, t('school.ui.rec.owl')), stampMark(s.owl, GRADE_TONE[s.owl] ?? 'dim')) : null,
        s.newt ? el('span', { class: 'grade' }, el('i', {}, t('school.ui.rec.newt')), stampMark(s.newt, GRADE_TONE[s.newt] ?? 'dim')) : null),
      el('div', { class: 'doit' },
        s.canEnroll ? button(t('school.ui.rec.enrol'), 'btn-ghost small', () => act('enroll', { subject: s.id }))
          : s.next ? button([glyph('book'), t('school.ui.rec.study')], 'btn-ghost small', () => act('study', { subject: s.id })) : null));
  });

  return el('div', { class: 'recwrap' },
    el('div', { class: 'side' }, facts, detention, practise, spells),
    el('div', { class: 'main' },
      el('div', { class: 'listhead' }, el('h3', {}, t('school.ui.rec.subjects')), r.student ? el('i', {}, t('school.ui.rec.studyHint')) : null),
      rows.length ? el('div', { class: 'subjects' }, ...rows) : empty(t('school.ui.rec.noSubjects'), 'scroll')));
}

/* ---------------- the staff page ---------------- */

/** A drop-down. Choosing redraws the page (other fields may depend on it). */
function select(value: string, options: (HTMLOptionElement | HTMLOptGroupElement)[], onPick: (value: string) => void, placeholder?: string): HTMLSelectElement {
  const s = el('select', { class: 'input' });
  if (placeholder !== undefined) s.append(new Option(placeholder, ''));
  s.append(...options);
  s.value = value;
  if (s.value !== value) s.value = '';
  if (busy) s.disabled = true;
  s.onchange = () => { onPick(s.value); render(); };
  s.onblur = flushDeferred;
  return s;
}
const group = (label: string, list: PlannerStudent[]) => {
  const g = el('optgroup', { label });
  g.append(...list.map((x) => new Option(`${x.name} · ${houseName(x.house)} · ${t('school.ui.year', { year: x.year })}`, x.citizenId)));
  return g;
};
/** A text box that keeps what's typed across redraws. */
function textBox(value: string, placeholder: string, max: number, onType: (value: string) => void, onEnter?: () => void): HTMLInputElement {
  const i = el('input', { class: 'input', type: 'text', spellcheck: 'false', maxlength: String(max), placeholder });
  i.value = value;
  i.oninput = () => onType(i.value);
  i.onblur = flushDeferred;
  if (onEnter) i.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); onEnter(); } };
  return i;
}
function flushDeferred() { if (deferred) { deferred = false; setTimeout(() => { if (!busy) render(); }); } }

function staffTab(view: View): HTMLElement {
  const s = view.staff;
  if (!s) return empty(t('school.ui.staff.only'), 'mortarboard');
  const chosen = s.students.find((x) => x.citizenId === form.student) ?? null;
  if (!chosen) form.student = '';

  /* ---- classes ---- */
  let classes: HTMLElement | null = null;
  if (s.teach) {
    const subject = s.subjects.find((x) => x.id === form.startSubject) ?? null;
    if (!subject) { form.startSubject = ''; form.startLesson = ''; }
    const start = el('div', { class: 'formrow' },
      el('label', { class: 'field' }, el('span', {}, t('school.ui.staff.subject')),
        select(form.startSubject, s.subjects.map((x) => new Option(x.label, x.id)), (val) => { form.startSubject = val; form.startLesson = ''; }, t('school.ui.staff.pickSubject'))),
      el('label', { class: 'field' }, el('span', {}, t('school.ui.staff.lesson')),
        select(form.startLesson, (subject?.lessons ?? []).map((l) => new Option(`${t('school.ui.staff.yearShort', { year: l.year })} · ${l.label}`, l.id)), (val) => { form.startLesson = val; }, t('school.ui.staff.noLesson'))),
      button([glyph('bell'), t('school.ui.staff.start')], 'btn-gold small', () => act('classStart', { subject: form.startSubject, lesson: form.startLesson }), !subject));

    const running = s.running.length ? el('div', { class: 'running' }, ...s.running.map((c) => el('div', { class: `session${c.mine ? ' mine' : ''}` },
      el('div', { class: 'what' },
        el('b', {}, nm(c.label), c.mine ? ribbon(t('school.ui.staff.yours'), 'gold') : c.kind === 'auto' ? ribbon(t('school.ui.staff.selfRun'), 'dim') : ribbon(c.teacher, 'amber')),
        el('span', {}, [c.lesson, t('school.ui.staff.seated', { count: c.seated.length }), t('school.ui.staff.minutes', { m: c.minutes })].filter(Boolean).join(' · '))),
      el('div', { class: 'doit' },
        button(t('school.ui.staff.dismiss'), 'btn-ghost small', () => act('classEnd', { subject: c.subject, pass: false })),
        c.kind === 'live' ? button(t('school.ui.staff.dismissPass'), 'btn-gold small', () => act('classEnd', { subject: c.subject, pass: true })) : null),
      c.seated.length ? el('div', { class: 'roll' }, ...c.seated.map((x) => el('span', { class: 'pupil' }, houseDot(x.house), x.name, x.late ? ribbon(t('school.ui.staff.late'), 'red') : null))) : null)))
      : el('p', { class: 'hint' }, t('school.ui.staff.noneRunning'));

    classes = card('classes', 'bell', t('school.ui.staff.classes'), start, el('h4', {}, t('school.ui.staff.running')), running);
  }

  /* ---- one student ---- */
  const near = s.students.filter((x) => x.near);
  const far = s.students.filter((x) => !x.near);
  const picker = s.students.length
    ? select(form.student, [...(near.length ? [group(t('school.ui.staff.nearby'), near)] : []), ...(far.length ? [group(t(near.length ? 'school.ui.staff.everyone' : 'school.ui.staff.inCastle'), far)] : [])], (val) => { form.student = val; }, t('school.ui.staff.pick'))
    : null;

  const max = s.maxPoints;
  if (form.points > max) form.points = Math.max(1, max);
  const amount = el('div', { class: 'amount' },
    iconButton('minus', '−', () => { form.points = Math.max(1, form.points - 1); render(); }, form.points <= 1),
    el('b', {}, String(form.points)),
    iconButton('plus', '+', () => { form.points = Math.min(max, form.points + 1); render(); }, form.points >= max),
    el('div', { class: 'quick' }, ...[1, 5, 10, 20, 50].filter((n) => n <= max).map((n) => {
      const b = button(String(n), `btn-ghost chip${form.points === n ? ' on' : ''}`, () => { form.points = n; render(); });
      return b;
    })));
  const give = (sign: 1 | -1) => act('award', { citizenId: form.student, points: sign * form.points, reason: form.reason });
  const points = max > 0 ? el('div', { class: 'tool' },
    el('h4', {}, glyph('hourglass'), t('school.ui.staff.points'), el('i', {}, t('school.ui.staff.upTo', { count: max }))),
    amount,
    textBox(form.reason, t('school.ui.staff.reasonHint'), 120, (val) => { form.reason = val; }),
    el('div', { class: 'pair' },
      button([glyph('plus'), t('school.ui.staff.award')], 'btn-gold small', () => give(1), !chosen),
      button([glyph('minus'), t('school.ui.staff.take')], 'btn-ghost danger small', () => give(-1), !chosen))) : null;

  let teachTools: HTMLElement | null = null;
  if (s.teach) {
    const open = s.running.filter((c) => !chosen || !c.seated.some((x) => x.citizenId === chosen.citizenId));
    if (!open.some((c) => c.subject === form.presentIn)) form.presentIn = open.find((c) => c.mine)?.subject ?? open[0]?.subject ?? '';
    const passSubject = s.subjects.find((x) => x.id === form.passSubject) ?? null;
    if (!passSubject) { form.passSubject = ''; form.passLesson = ''; }
    const lessons = (passSubject?.lessons ?? []).filter((l) => !chosen || l.year <= chosen.year);
    if (!lessons.some((l) => l.id === form.passLesson)) form.passLesson = '';
    teachTools = el('div', { class: 'tool' },
      el('h4', {}, glyph('check'), t('school.ui.staff.attendance')),
      el('div', { class: 'formrow' },
        select(form.presentIn, open.map((c) => new Option(c.label, c.subject)), (val) => { form.presentIn = val; }, open.length ? undefined : t('school.ui.staff.noneRunning')),
        button(t('school.ui.staff.markPresent'), 'btn-ghost small', () => act('present', { citizenId: form.student, subject: form.presentIn }), !chosen || !form.presentIn)),
      el('h4', {}, glyph('book'), t('school.ui.staff.passLesson')),
      el('div', { class: 'formrow' },
        select(form.passSubject, s.subjects.map((x) => new Option(x.label, x.id)), (val) => { form.passSubject = val; form.passLesson = ''; }, t('school.ui.staff.pickSubject')),
        select(form.passLesson, lessons.map((l) => new Option(`${t('school.ui.staff.yearShort', { year: l.year })} · ${l.label}`, l.id)), (val) => { form.passLesson = val; }, t('school.ui.staff.pickLesson')),
        button(t('school.ui.staff.pass'), 'btn-ghost small', () => act('passLesson', { citizenId: form.student, subject: form.passSubject, lesson: form.passLesson }), !chosen || !form.passLesson)));
  }

  const held = chosen ? s.detentions.find((d) => d.citizenId === chosen.citizenId) : undefined;
  const sendDetention = () => { if (chosen && form.detention.trim()) { const reason = form.detention; form.detention = ''; act('detention', { citizenId: chosen.citizenId, reason }); } };
  const detention = s.patrol ? el('div', { class: 'tool' },
    el('h4', {}, glyph('gavel'), t('school.ui.staff.detention')),
    held
      ? el('div', { class: 'formrow' }, el('span', { class: 'heldfor' }, held.reason), s.teach ? button(t('school.ui.staff.lift'), 'btn-ghost small', () => act('detentionClear', { citizenId: held.citizenId })) : null)
      : el('div', { class: 'formrow' },
        textBox(form.detention, t('school.ui.staff.detentionHint'), 160, (val) => { form.detention = val; const b = root.querySelector<HTMLButtonElement>('.givedet'); if (b) b.disabled = !chosen || !val.trim() || busy; }, sendDetention),
        (() => { const b = button(t('school.ui.staff.giveDetention'), 'btn-ghost danger small givedet', sendDetention, !chosen || !form.detention.trim()); return b; })())) : null;

  const student = card('student', 'user', t('school.ui.staff.student'),
    picker ?? el('p', { class: 'hint' }, t('school.ui.staff.noStudents')),
    chosen ? el('div', { class: 'chosen', 'data-house': chosen.house }, crest(chosen.house),
      el('div', { class: 'what' }, el('b', {}, chosen.name), el('span', {}, `${houseName(chosen.house)} · ${t('school.ui.year', { year: chosen.year })}`)),
      chosen.near ? ribbon(t('school.ui.staff.nearby'), 'green') : null, held ? stampMark(t('school.ui.staff.detention'), 'red') : null) : null,
    el('div', { class: `tools${chosen ? '' : ' idle'}` }, points, teachTools, detention));

  /* ---- patrol ---- */
  const person = (x: { citizenId: string; name: string; house: string }, extra: Kid, ...acts: Kid[]) => el('li', {},
    houseDot(x.house), el('div', { class: 'what' }, el('b', {}, x.name), extra),
    el('div', { class: 'doit' }, iconButton('user', t('school.ui.staff.choose'), () => { form.student = x.citizenId; render(); }, !s.students.some((y) => y.citizenId === x.citizenId)), ...acts));
  const patrol = s.patrol ? card('patrol', 'moon', t('school.ui.staff.patrol'),
    el('div', { class: 'state' }, s.curfew ? stampMark(t('school.hud.curfew'), 'blue') : stampMark(t('school.ui.staff.notCurfew'), 'dim')),
    el('h4', {}, t('school.ui.staff.outOfBed')),
    s.outOfBed.length ? el('ul', { class: 'people' }, ...s.outOfBed.map((x) => person(x, null)))
      : el('p', { class: 'hint' }, t(s.curfew ? 'school.patrol.allInBed' : 'school.ui.staff.afterCurfew')),
    el('h4', {}, t('school.ui.staff.inDetention')),
    s.detentions.length ? el('ul', { class: 'people' }, ...s.detentions.map((d) => person(d, el('span', {}, d.reason),
      s.teach ? button(t('school.ui.staff.lift'), 'btn-ghost small', () => act('detentionClear', { citizenId: d.citizenId })) : null)))
      : el('p', { class: 'hint' }, t('school.ui.staff.noDetentions'))) : null;

  return el('div', { class: `staffwrap${classes ? '' : ' narrow'}` }, el('div', { class: 'col' }, classes, patrol), el('div', { class: 'col' }, student));
}

/* ---------------- the whole page ---------------- */

function tabs(view: View) {
  const list: { id: PlannerTab; icon: string; label: string; badge?: number }[] = [
    { id: 'timetable', icon: 'clock', label: t('school.ui.tab.timetable') },
    { id: 'cup', icon: 'goblet', label: t('school.ui.tab.cup') },
    { id: 'record', icon: 'scroll', label: t('school.ui.tab.record'), badge: view.record.practise.length },
  ];
  if (view.staff) list.push({ id: 'staff', icon: 'mortarboard', label: t('school.ui.tab.staff'), badge: view.staff.outOfBed.length });
  return list;
}

function go(next: PlannerTab) {
  if (tab === next || busy) return;
  tab = next;
  arming = null;
  render();
  // Each page is drawn from what we have, then freshened (the record counts classes on the way).
  act('tab', { tab: next });
}

function render() {
  if (!v) return;
  const view = v;
  const list = tabs(view);
  if (!list.some((x) => x.id === tab)) tab = 'timetable';

  const close = el('button', { class: 'x', type: 'button', title: t('school.ui.close') }, glyph('close'));
  close.onclick = closeScreen;
  const nav = el('nav', { class: 'tabs' }, ...list.map((x, i) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button', title: String(i + 1) }, glyph(x.icon), el('span', {}, x.label), x.badge ? el('span', { class: 'sb-seal' }, String(x.badge)) : null);
    b.onclick = () => go(x.id);
    return b;
  }));
  const body = tab === 'cup' ? cupTab(view) : tab === 'record' ? recordTab(view) : tab === 'staff' ? staffTab(view) : timetableTab(view);
  const sorted = HOUSE_ORDER.includes(view.me.house);
  const kind = view.day.kind === 'class' ? t('school.ui.lessons') : view.day.kind === 'lunch' ? t('school.hud.lunch') : view.day.kind === 'curfew' ? t('school.hud.curfew') : t('school.hud.freeTime');
  const page = el('div', { class: 'planner frame', 'data-house': sorted ? view.me.house : 'Unaffiliated' },
    el('header', {},
      el('div', { class: 'shield' }, sorted ? crest(view.me.house) : glyph('mortarboard', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, t('school.ui.title')),
        el('div', { class: 'sub' },
          el('i', {}, view.me.name),
          view.me.student ? ribbon(t('school.ui.year', { year: view.me.year })) : ribbon(t(view.staff ? 'school.ui.staffMember' : 'school.ui.graduate'), 'dim'),
          sorted ? ribbon(houseName(view.me.house), 'house') : view.me.student ? ribbon(t('school.record.unsorted'), 'dim') : null,
          ...view.me.roles.slice(0, 2).map((r) => stampMark(r.replace(/_/g, ' '), 'gold')))),
      view.day.enabled ? el('div', { class: 'castle' }, el('span', {}, kind), el('b', {}, castleTime(view)), el('i', {}, t('school.ui.castleTime'))) : null,
      close),
    ornament(),
    nav,
    el('div', { class: `body t-${tab}` }, body),
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}` }, note?.text ?? ''), busy ? el('div', { class: 'quill' }, glyph('wand')) : null),
  );
  const scroll = root.querySelector('.body')?.scrollTop ?? 0;
  root.replaceChildren(el('div', { class: 'veil' }), page);
  const fresh = root.querySelector('.body');
  if (fresh && scroll) fresh.scrollTop = scroll;
}

function take(data: View) {
  v = data;
  stamp = Date.now();
  asked = false;
  startTicker();
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

const typing = () => { const a = document.activeElement?.tagName; return a === 'INPUT' || a === 'SELECT'; };

on('open', (data: { view: View; student?: string }) => {
  if (!data?.view) return;
  const wasHidden = root.hidden;
  if (wasHidden) { arming = null; note = null; resetForm(); }
  take(data.view);
  tab = data.view.tab;
  // Opened from the 3rd eye on a student: they're already picked.
  if (typeof data.student === 'string') form.student = data.student;
  busy = false;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => {
  // Something changed (the bell, points, a class starting). Keep the tab; don't interrupt a click or a text box.
  take(data);
  if (busy) return;
  if (typing()) { deferred = true; return; }
  render();
});
on('answer', (a: { action: string; ok: boolean; message?: string; reason?: string; key?: string; view?: View }) => {
  busy = false;
  if (a.view) { take(a.view); if (a.action === 'tab') tab = a.view.tab; }
  if (a.ok && a.action === 'award') form.reason = '';
  if (typing() && a.action === 'tab') deferred = true; else render();
  if (!a.ok) say(a.reason ?? t(a.key ?? 'school.ui.wentWrong'), 'err');
  else if (a.message) say(a.message, 'ok');
});
on('close', () => { root.hidden = true; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (arming) { arming = null; render(); return; }
    if (typing()) { (document.activeElement as HTMLElement).blur(); return; }
    closeScreen();
    return;
  }
  // 1 to 4 switch pages when nobody is typing.
  if (typing() || !v) return;
  const list = tabs(v);
  const n = ['1', '2', '3', '4'].indexOf(e.key);
  if (n >= 0 && list[n]) go(list[n]!.id);
});

send('ready');
// For the client script: this player has a planner (so /timetable and friends can open it).
send('hello');
export {};
