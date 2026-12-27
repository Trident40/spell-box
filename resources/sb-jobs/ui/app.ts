/* sb-jobs: the workplace page. Your post (duty, wages, the ranks), rounds of work (start one, see
   where it's at, what today has earned), the Ministry job board, and for whoever runs the place,
   the staff: promote, demote, let go, take people on, and who did how many rounds.
   The client script sends 'open' and 'update' with a view, 'answer' with the server's reply (which
   carries a fresh view) and 'close'. The page sends tab, duty, apply, quit, hire, grade, fire, start
   and abandon. Who may do what is the server's business; this page only shows it. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { formatCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Member {
  citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean; online: boolean;
  lastSeen: string | null; pending: string | null; manageable: boolean; self: boolean;
}
interface Grade { grade: number; label: string; pay: number }
interface Offer {
  job: string; jobLabel: string; id: string; label: string; action: string; icon: string; stops: number; pay: number;
  holdSeconds: number; timeLimitSeconds: number | null; chore: boolean; ready: boolean; why: string | null;
}
interface Active {
  job: string; round: string; label: string; icon: string; chore: boolean; total: number; done: number; pay: number;
  endsInMs: number | null; point: { label: string; action: string } | null; stops: { label: string; done: boolean }[];
}
interface Work {
  chores: boolean; rounds: Offer[]; active: Active | null; cooldownMs: number;
  hour: { rounds: number; maxRounds: number; bonus: number; maxBonus: number }; blocked: string | null;
}
interface View {
  tab: 'job' | 'work' | 'board' | 'staff';
  me: { citizenId: string; name: string; graduate: boolean };
  keys: { page: string; work: string };
  work: Work | null;
  today: { wages: number; bonus: number; rounds: number };
  job: { id: string; label: string; grade: number; gradeLabel: string; pay: number; onDuty: boolean; dutyRequired: boolean; isBoss: boolean; unemployed: boolean; paid: boolean; ladder: Grade[] };
  paycheckMinutes: number;
  nextPayMs: number;
  board: { id: string; label: string; grade: string; pay: number; topPay: number; dutyRequired: boolean; missing: string[]; current: boolean; about: string; route: 'none' | 'ready' | 'empty'; bonus: number }[];
  staff: null | {
    job: string; myGrade: number; grades: Grade[]; members: Member[]; candidates: { citizenId: string; name: string }[]; offers: string[]; book: boolean;
    rounds: { citizenId: string; name: string; today: number; week: number; bonus: number }[];
  };
}

const root = $('#work');
let v: View | null = null;
let tab: View['tab'] = 'job';
let busy = false;
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
/** Buttons that want a second click, by their key. */
let arming: string | null = null;
let search = '';
/** The staff tab shows the team, or who did how many rounds. */
let staffView: 'team' | 'rounds' = 'team';
/** When the next wages land, on this page's clock. */
let payAt = 0;
/** When the next round may start, and when the one under way runs out of time (0: no clock). */
let coolAt = 0;
let dueAt = 0;
let ticker = 0;
/** A fresh view came while someone was typing: draw it when they leave the box. */
let deferred = false;

const money = (k: number) => formatCoins(k, 'short', language());

/* ---------------- small pieces ---------------- */

const button = (text: Kid, cls: string, fn: () => void, disabled = false): HTMLButtonElement => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, text);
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
const ribbon = (text: string, cls = '') => el('span', { class: `sb-ribbon ${cls}` }, text);
const stamp = (text: string, cls = '') => el('span', { class: `sb-stamp ${cls}` }, text);
const empty = (text: string, icon: string, ...more: Kid[]) => el('div', { class: 'empty' }, glyph(icon, '', true), el('p', {}, text), ...more);
const section = (title: string, ...kids: Kid[]) => el('section', { class: 'block' }, el('h3', {}, title), ...kids);

function act(event: string, payload: Record<string, unknown> = {}) {
  if (busy) return;
  busy = true;
  send(event, payload);
  render();
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; root.querySelector('.note')?.classList.remove('on'); }, 5000);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};
/** One timer for every countdown on the page, touching only their text. Stops when the page closes. */
function tick() {
  const left = clock(payAt - Date.now());
  for (const n of Array.from(root.querySelectorAll('.countdown'))) n.textContent = left;
  if (dueAt) for (const n of Array.from(root.querySelectorAll('.deadline'))) n.textContent = clock(dueAt - Date.now());
  if (!coolAt) return;
  const wait = coolAt - Date.now();
  // The moment the wait is over the buttons come back: one redraw, unless someone is mid-click.
  if (wait <= 0) { coolAt = 0; if (!busy && !arming && tab === 'work') render(); return; }
  for (const n of Array.from(root.querySelectorAll('.cooling'))) n.textContent = clock(wait);
}
function startTicker() {
  if (ticker) return;
  ticker = window.setInterval(() => { if (root.hidden) { clearInterval(ticker); ticker = 0; return; } tick(); }, 1000);
}

const day = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  try { return new Intl.DateTimeFormat(language(), { day: 'numeric', month: 'short' }).format(d); } catch { return iso.slice(0, 10); }
};

/* ---------------- your post ---------------- */

function jobTab(view: View): HTMLElement {
  const j = view.job;
  if (j.unemployed) {
    return empty(t('jobs.ui.noPost'), 'briefcase',
      el('p', { class: 'hint' }, t(view.work?.chores ? 'jobs.ui.noPostStudent' : 'jobs.ui.noPostHint')),
      view.work?.chores ? button(t('jobs.ui.toChores'), 'btn-gold', () => go('work')) : button(t('jobs.ui.toBoard'), 'btn-gold', () => go('board')));
  }
  const dutyCard = el('div', { class: `post duty${j.onDuty ? ' on' : ''}` },
    el('div', { class: 'cardhead' }, glyph('flag'), el('span', {}, t('jobs.ui.duty'))),
    el('div', { class: 'state' }, j.onDuty ? stamp(t('jobs.ui.onDutyStamp'), 'green') : stamp(t('jobs.ui.offDutyStamp'), 'dim')),
    button(j.onDuty ? t('jobs.ui.goOff') : t('jobs.ui.goOn'), j.onDuty ? 'btn-ghost wide' : 'btn-gold wide', () => act('duty'), !view.me.graduate),
    el('p', { class: 'fine' }, t(j.dutyRequired ? 'jobs.ui.dutyPaid' : 'jobs.ui.alwaysPaid')));

  const wages = el('div', { class: 'post wages' },
    el('div', { class: 'cardhead' }, glyph('coins'), el('span', {}, t('jobs.ui.wages'))),
    el('div', { class: 'big' }, j.pay > 0 ? money(j.pay) : '—'),
    el('p', { class: 'fine' }, j.pay > 0 ? t('jobs.ui.perPaycheck', { minutes: view.paycheckMinutes }) : t('jobs.ui.unpaid')),
    j.pay > 0 ? (j.paid
      ? el('div', { class: 'next' }, el('span', {}, t('jobs.ui.nextWages')), el('b', { class: 'countdown' }, clock(payAt - Date.now())))
      : el('div', { class: 'next idle' }, glyph('hourglass'), el('span', {}, t(view.me.graduate ? 'jobs.ui.notEarning' : 'jobs.ui.studentsUnpaid')))) : null,
    view.today.wages + view.today.bonus > 0 ? el('div', { class: 'next' }, el('span', {}, t('jobs.ui.today')), el('b', {}, money(view.today.wages + view.today.bonus))) : null);

  const top = j.ladder.length ? j.ladder[j.ladder.length - 1]!.grade : 0;
  const ladder = section(t('jobs.ui.ladder'), el('ol', { class: 'ladder' }, ...[...j.ladder].reverse().map((g) => el('li', { class: g.grade === j.grade ? 'me' : g.grade < j.grade ? 'below' : '' },
    el('span', { class: 'rung' }, g.grade === top ? glyph('crown') : String(g.grade + 1)),
    el('span', { class: 'gname' }, g.label),
    g.grade === j.grade ? ribbon(t('jobs.ui.you')) : null,
    el('span', { class: 'gpay' }, money(g.pay))))));

  return el('div', { class: 'jobwrap' },
    el('div', { class: 'cards' }, dutyCard, wages),
    el('div', { class: 'stack' },
      ladder,
      view.work ? el('div', { class: 'bossline work' }, glyph('pin'),
        el('span', {}, view.work.active ? t('jobs.ui.roundOn', { round: view.work.active.label, done: view.work.active.done, total: view.work.active.total }) : t('jobs.ui.workNote')),
        button(t('jobs.ui.toWork'), 'btn-gold small', () => go('work'))) : null,
      j.isBoss ? el('div', { class: 'bossline' }, glyph('crown'), el('span', {}, t('jobs.ui.bossNote')), button(t('jobs.ui.toStaff'), 'btn-gold small', () => go('staff'))) : null,
      el('div', { class: 'quitline' }, careful('quit', t('jobs.ui.quit'), t('jobs.ui.sure'), 'btn-ghost danger small', () => act('quit')))));
}

/* ---------------- rounds of work ---------------- */

const keyName = (k: string) => (k.length <= 3 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1));
const meter = (part: number, whole: number) => el('div', { class: 'meter' }, el('i', { style: `width:${Math.max(0, Math.min(100, whole > 0 ? (part / whole) * 100 : 0)).toFixed(1)}%` }));

function workTab(view: View): HTMLElement {
  const w = view.work;
  if (!w) return empty(t('jobs.ui.noRounds'), 'pin', button(t('jobs.ui.toBoard'), 'btn-gold', () => go('board')));
  const cooling = !w.active && coolAt > Date.now();
  const capped = w.hour.rounds >= w.hour.maxRounds || w.hour.bonus >= w.hour.maxBonus;

  const todayCard = el('div', { class: 'post today' },
    el('div', { class: 'cardhead' }, glyph('coins'), el('span', {}, t('jobs.ui.today'))),
    el('div', { class: 'big' }, money(view.today.wages + view.today.bonus)),
    el('dl', { class: 'tally' },
      ...(w.chores ? [] : [el('dt', {}, t('jobs.ui.todayWages')), el('dd', {}, money(view.today.wages))]),
      el('dt', {}, t(w.chores ? 'jobs.ui.todayChores' : 'jobs.ui.todayPiece')), el('dd', {}, money(view.today.bonus)),
      el('dt', {}, t('jobs.ui.todayRounds')), el('dd', {}, String(view.today.rounds))));
  const hourCard = el('div', { class: 'post hour' },
    el('div', { class: 'cardhead' }, glyph('hourglass'), el('span', {}, t('jobs.ui.thisHour'))),
    el('div', { class: 'cap' }, el('span', {}, t('jobs.ui.hourRounds')), el('b', {}, `${w.hour.rounds} / ${w.hour.maxRounds}`)),
    meter(w.hour.rounds, w.hour.maxRounds),
    el('div', { class: 'cap' }, el('span', {}, t(w.chores ? 'jobs.ui.todayChores' : 'jobs.ui.todayPiece')), el('b', {}, `${money(w.hour.bonus)} / ${money(w.hour.maxBonus)}`)),
    meter(w.hour.bonus, w.hour.maxBonus),
    el('p', { class: 'fine' }, t(capped ? 'jobs.ui.hourFull' : 'jobs.ui.hourHint')));

  const a = w.active;
  const activePanel = a ? el('section', { class: 'round-on' },
    el('div', { class: 'round-head' },
      el('div', { class: 'round-icon' }, glyph(a.icon, '', true)),
      el('div', { class: 'round-title' },
        el('h3', {}, a.label),
        el('p', {}, a.point ? t('jobs.ui.nextStop', { action: a.point.action, place: a.point.label }) : '')),
      a.endsInMs !== null ? el('div', { class: `clock tight${a.endsInMs <= 0 ? ' late' : ''}` }, el('span', {}, t(a.endsInMs <= 0 ? 'jobs.ui.late' : 'jobs.ui.timeLeft')), el('b', { class: 'deadline' }, clock(dueAt - Date.now()))) : null,
      el('div', { class: 'round-pay' }, el('b', {}, `+${money(a.pay)}`), el('span', {}, t('jobs.ui.whenDone')))),
    el('ol', { class: 'stops' }, ...a.stops.map((st, i) => el('li', { class: st.done ? 'done' : i === a.done ? 'now' : '' },
      el('span', { class: 'bead' }, st.done ? glyph('check') : String(i + 1)),
      el('span', { class: 'stop' }, st.label)))),
    el('div', { class: 'round-foot' },
      el('p', { class: 'fine' }, view.keys.work ? t('jobs.ui.howKey', { key: keyName(view.keys.work) }) : t('jobs.ui.how')),
      careful('abandon', t('jobs.ui.abandon'), t('jobs.ui.sure'), 'btn-ghost danger small', () => act('abandon')))) : null;

  const notice = a ? null
    : w.blocked ? el('div', { class: 'bossline warn' }, glyph('alert'), el('span', {}, w.blocked),
      !w.chores && !view.job.onDuty ? button(t('jobs.ui.goOn'), 'btn-gold small', () => act('duty'), !view.me.graduate) : null)
      : capped ? el('div', { class: 'bossline warn' }, glyph('hourglass'), el('span', {}, t('jobs.ui.hourFull')))
        : cooling ? el('div', { class: 'bossline' }, glyph('hourglass'), el('span', {}, t('jobs.ui.cooldown')), el('b', { class: 'cooling' }, clock(coolAt - Date.now()))) : null;

  let lastJob = '';
  const cards: Kid[] = [];
  for (const o of w.rounds) {
    if (w.chores && o.jobLabel !== lastJob) { lastJob = o.jobLabel; cards.push(el('h4', { class: 'chore-of' }, o.jobLabel)); }
    const mine = a?.job === o.job && a.round === o.id;
    const can = o.ready && !o.why && !a && !w.blocked && !cooling && !capped;
    const state = mine ? stamp(t('jobs.ui.underWay'), 'green')
      : !o.ready ? stamp(t('jobs.ui.noRoute'), 'amber')
        : button(t('jobs.ui.start'), 'btn-gold small', () => act('start', { job: o.job, round: o.id }), !can);
    cards.push(el('article', { class: `round${mine ? ' mine' : ''}${o.ready ? '' : ' unready'}` },
      el('div', { class: 'round-icon' }, glyph(o.icon, '', true)),
      el('div', { class: 'round-what' },
        el('h4', {}, o.label),
        el('p', {}, o.why ?? t('jobs.ui.roundLine', { count: o.stops, action: o.action })),
        el('div', { class: 'tags' },
          o.timeLimitSeconds ? ribbon(t('jobs.ui.timed', { time: clock(o.timeLimitSeconds * 1000) }), 'blue') : null,
          o.chore && !w.chores ? ribbon(t('jobs.ui.chore'), 'dim') : null)),
      el('div', { class: 'round-pay' }, el('b', {}, `+${money(o.pay)}`), el('span', {}, t('jobs.ui.aRound'))),
      el('div', { class: 'round-act' }, state)));
  }

  return el('div', { class: 'jobwrap workwrap' },
    el('div', { class: 'cards' }, todayCard, hourCard),
    el('div', { class: 'stack' },
      activePanel,
      notice,
      section(t(w.chores ? 'jobs.ui.choresTitle' : 'jobs.ui.roundsTitle'),
        el('p', { class: 'hint' }, t(w.chores ? 'jobs.ui.choresHint' : 'jobs.ui.roundsHint')),
        el('div', { class: 'rounds' }, ...cards))));
}

/* ---------------- the job board ---------------- */

function boardTab(view: View): HTMLElement {
  if (!view.board.length) return empty(t('jobs.board.empty'), 'scroll');
  const employed = !view.job.unemployed;
  return el('div', { class: 'boardwrap' },
    el('p', { class: 'hint' }, t('jobs.board.subtitle')),
    el('div', { class: 'notices' }, ...view.board.map((b, i) => {
      const ok = !b.missing.length;
      const apply = b.current ? stamp(t('jobs.ui.yourPost'), 'gold')
        : employed
          ? careful(`apply:${b.id}`, t('jobs.ui.apply'), t('jobs.ui.switch', { job: view.job.label }), 'btn-gold small', () => act('apply', { job: b.id }), !ok)
          : button(t('jobs.ui.apply'), 'btn-gold small', () => act('apply', { job: b.id }), !ok);
      return el('article', { class: `notice${ok ? '' : ' locked'}${b.current ? ' current' : ''}`, style: `--tilt:${((i * 37) % 5) - 2}` },
        el('div', { class: 'pin' }),
        el('h4', {}, b.label),
        el('p', { class: 'start' }, t('jobs.ui.startsAs', { grade: b.grade })),
        b.about ? el('p', { class: 'about' }, b.about) : null,
        el('div', { class: 'pay' }, el('b', {}, b.topPay > b.pay ? `${money(b.pay)} – ${money(b.topPay)}` : money(b.pay)), el('span', {}, t('jobs.ui.aPaycheck'))),
        b.route === 'none' ? null : el('div', { class: 'piece' }, glyph('coins'), el('span', {}, t('jobs.ui.pieceWork', { amount: money(b.bonus) }))),
        b.route === 'empty' ? el('p', { class: 'noroute' }, glyph('alert'), el('span', {}, t('jobs.ui.noRouteBoard'))) : null,
        el('div', { class: 'tags' }, b.dutyRequired ? ribbon(t('jobs.ui.paidOnDuty'), 'blue') : null, ok ? ribbon(t('jobs.ui.qualify'), 'green') : null),
        ok ? null : el('ul', { class: 'needs' }, ...b.missing.map((m) => el('li', {}, glyph('lock'), el('span', {}, m)))),
        el('div', { class: 'act' }, apply));
    })));
}

/* ---------------- the staff ---------------- */

function staffTab(view: View): HTMLElement {
  const s = view.staff;
  if (!s) return empty(t('jobs.bossOnly'), 'crown');
  const label = (g: number) => s.grades.find((x) => x.grade === g)?.label ?? view.job.ladder.find((x) => x.grade === g)?.label ?? String(g);
  const up = (g: number) => s.grades.filter((x) => x.grade > g).sort((a, b) => a.grade - b.grade)[0];
  const down = (g: number) => s.grades.filter((x) => x.grade < g).sort((a, b) => b.grade - a.grade)[0];
  const online = s.members.filter((m) => m.online).length;

  const rows = s.members.map((m) => {
    const pend = m.pending === 'fire' ? ribbon(t('jobs.ui.pendingFire'), 'red')
      : m.pending?.startsWith('grade:') ? ribbon(t('jobs.ui.pendingGrade', { grade: label(Number(m.pending.slice(6))) }), 'amber') : null;
    const u = up(m.grade);
    const d = down(m.grade);
    const acts = m.manageable ? el('div', { class: 'doit' },
      u ? button(glyph('plus'), 'btn-ghost icon', () => act('grade', { citizenId: m.citizenId, grade: u.grade })) : null,
      d ? button(glyph('minus'), 'btn-ghost icon', () => act('grade', { citizenId: m.citizenId, grade: d.grade })) : null,
      careful(`fire:${m.citizenId}`, t('jobs.boss.letGo'), t('jobs.ui.sure'), 'btn-ghost danger small', () => act('fire', { citizenId: m.citizenId }))) : el('div', { class: 'doit' });
    // Tooltips name the grade a click leads to.
    const [plus, minus] = Array.from(acts.querySelectorAll('.icon')) as HTMLElement[];
    if (u && plus) plus.title = t('jobs.ui.promote', { grade: u.label });
    if (d && (u ? minus : plus)) (u ? minus! : plus!).title = t('jobs.ui.demote', { grade: d.label });
    return el('div', { class: `person${m.self ? ' self' : ''}${m.online ? '' : ' away'}` },
      el('span', { class: `dot${m.online ? ' on' : ''}`, title: m.online ? t('jobs.ui.inTown') : t('jobs.ui.away', { date: day(m.lastSeen) }) }),
      el('div', { class: 'who' },
        el('b', {}, m.name, m.self ? ribbon(t('jobs.ui.you')) : null),
        el('span', {}, m.gradeLabel, m.online ? (m.onDuty ? ` · ${t('jobs.boss.onDuty')}` : '') : ` · ${t('jobs.ui.away', { date: day(m.lastSeen) })}`)),
      el('div', { class: 'facts' }, pend),
      acts);
  });

  // Workplaces with rounds get a second view: who did how many, today and this week.
  const hasLedger = !!view.work || s.rounds.length > 0;
  const ledgerOn = hasLedger && staffView === 'rounds';
  const seg = (id: typeof staffView, icon: string, text: string) => {
    const b = el('button', { class: `segbtn${staffView === id ? ' on' : ''}`, type: 'button' }, glyph(icon), el('span', {}, text));
    b.onclick = () => { if (staffView !== id) { staffView = id; arming = null; render(); } };
    return b;
  };

  const box = el('input', { class: 'input', type: 'text', spellcheck: 'false', placeholder: t('jobs.ui.search') });
  box.value = search;
  const list = el('div', { class: 'cands' });
  const fill = () => {
    const qq = search.trim().toLowerCase();
    const shown = s.candidates.filter((c) => !qq || c.name.toLowerCase().includes(qq)).slice(0, 60);
    list.replaceChildren(...(shown.length ? shown.map((c) => {
      const waiting = s.offers.includes(c.citizenId);
      return el('div', { class: 'cand' }, glyph('user'), el('span', {}, c.name),
        waiting ? ribbon(t('jobs.ui.waiting'), 'amber') : button(t('jobs.ui.offer'), 'btn-ghost small', () => act('hire', { citizenId: c.citizenId })));
    }) : [el('p', { class: 'hint' }, s.candidates.length ? t('jobs.ui.noMatch') : t('jobs.ui.nobodyToHire'))]));
  };
  // Typing filters the list in place; nothing else on the page is redrawn.
  box.oninput = () => { search = box.value; fill(); };
  box.onblur = () => { if (deferred) { deferred = false; setTimeout(render); } };
  fill();

  return el('div', { class: 'split' },
    el('div', { class: 'main' },
      el('div', { class: 'counts' },
        el('span', {}, glyph('users'), t('jobs.ui.onBooks', { count: s.members.length })),
        el('span', {}, el('i', { class: 'dot on' }), t('jobs.ui.inTownCount', { count: online })),
        s.book ? null : el('span', { class: 'warn' }, t('jobs.ui.bookOff')),
        hasLedger ? el('div', { class: 'seg' }, seg('team', 'users', t('jobs.ui.tab.staff')), seg('rounds', 'pin', t('jobs.ui.ledger'))) : null),
      ledgerOn
        ? (s.rounds.length ? el('table', { class: 'ledger' },
          el('thead', {}, el('tr', {}, el('th', {}, t('jobs.ui.ledgerWho')), el('th', {}, t('jobs.ui.ledgerToday')), el('th', {}, t('jobs.ui.ledgerWeek')), el('th', {}, t('jobs.ui.ledgerPaid')))),
          el('tbody', {}, ...s.rounds.map((r) => el('tr', { class: r.citizenId === view.me.citizenId ? 'self' : '' },
            el('td', {}, r.name), el('td', {}, String(r.today)), el('td', {}, String(r.week)), el('td', {}, money(r.bonus))))))
          : empty(t('jobs.ui.ledgerEmpty'), 'pin'))
        : s.members.length > 1 || (s.members.length === 1 && !s.members[0]!.self) ? el('div', { class: 'list' }, ...rows) : empty(t('jobs.ui.noStaff'), 'users')),
    el('aside', { class: 'hire' },
      el('h3', {}, t('jobs.boss.hire')),
      el('p', { class: 'fine' }, t('jobs.ui.hireHint')),
      box,
      list));
}

/* ---------------- the whole page ---------------- */

function go(next: View['tab']) {
  if (tab === next || busy) return;
  tab = next;
  arming = null;
  render();
  // The board and the staff list change while the page is open: ask for a fresh copy.
  if (next !== 'job') act('tab', { tab: next });
}

function render() {
  if (!v) return;
  const view = v;
  const list: { id: View['tab']; icon: string; label: string; badge?: number }[] = [
    { id: 'job', icon: 'briefcase', label: t('jobs.ui.tab.job') },
  ];
  if (view.work) list.push({ id: 'work', icon: 'pin', label: t(view.work.chores ? 'jobs.ui.tab.chores' : 'jobs.ui.tab.work'), badge: view.work.active ? view.work.active.total - view.work.active.done : undefined });
  list.push({ id: 'board', icon: 'scroll', label: t('jobs.ui.tab.board') });
  if (view.job.isBoss) list.push({ id: 'staff', icon: 'users', label: t('jobs.ui.tab.staff'), badge: view.staff?.members.filter((m) => m.online && !m.self).length });
  if (!list.some((x) => x.id === tab)) tab = 'job';

  const close = el('button', { class: 'x', type: 'button', title: t('jobs.ui.close') }, glyph('close'));
  close.onclick = closeScreen;
  const nav = el('nav', { class: 'tabs' }, ...list.map((x) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button' }, glyph(x.icon), el('span', {}, x.label), x.badge ? el('span', { class: 'sb-seal' }, String(x.badge)) : null);
    b.onclick = () => go(x.id);
    return b;
  }));
  const body = tab === 'board' ? boardTab(view) : tab === 'staff' ? staffTab(view) : tab === 'work' ? workTab(view) : jobTab(view);
  const j = view.job;
  const card = el('div', { class: 'office frame' },
    el('header', {},
      el('div', { class: 'crest' }, glyph(tab === 'board' ? 'scroll' : tab === 'work' ? 'pin' : j.isBoss ? 'crown' : 'briefcase', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, tab === 'board' ? t('jobs.board.title') : j.unemployed && view.work?.chores ? t('jobs.ui.choresTitle') : j.label),
        el('div', { class: 'sub' },
          el('i', {}, view.me.name),
          j.unemployed ? null : ribbon(j.gradeLabel),
          j.unemployed ? null : j.onDuty ? stamp(t('jobs.ui.onDutyStamp'), 'green') : stamp(t('jobs.ui.offDutyStamp'), 'dim'))),
      j.paid ? el('div', { class: 'clock' }, el('span', {}, t('jobs.ui.nextWages')), el('b', { class: 'countdown' }, clock(payAt - Date.now()))) : null,
      close),
    ornament(),
    nav,
    el('div', { class: `body t-${tab}` }, body),
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}` }, note?.text ?? ''), busy ? el('div', { class: 'quill' }, glyph('wand')) : null),
  );
  root.replaceChildren(el('div', { class: 'veil' }), card);
}

function take(data: View) {
  v = data;
  payAt = Date.now() + data.nextPayMs;
  coolAt = data.work && data.work.cooldownMs > 0 ? Date.now() + data.work.cooldownMs : 0;
  dueAt = data.work?.active && data.work.active.endsInMs !== null ? Date.now() + data.work.active.endsInMs : 0;
  startTicker();
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden) { arming = null; note = null; search = ''; staffView = 'team'; }
  take(data);
  tab = data.tab;
  busy = false;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => {
  // Something changed (a new hire, a paycheck, someone came to town). Keep the tab; don't interrupt a click.
  take(data);
  if (busy) return;
  if (document.activeElement?.tagName === 'INPUT') { deferred = true; return; }
  render();
});
on('answer', (a: { action: string; ok: boolean; message?: string; reason?: string; key?: string; view?: View }) => {
  busy = false;
  if (a.view) { take(a.view); tab = a.view.tab; }
  render();
  if (!a.ok) say(a.reason ?? t(a.key ?? 'jobs.ui.wentWrong'), 'err');
  else if (a.message) say(a.message, 'ok');
});
on('close', () => { root.hidden = true; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (arming) { arming = null; render(); return; }
    closeScreen();
    return;
  }
  // 1 to 4 switch tabs, in the order they're shown, when nobody is typing.
  if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
  const n = ['1', '2', '3', '4'].indexOf(e.key);
  const shown = Array.from(root.querySelectorAll<HTMLElement>('.tab'));
  if (n >= 0 && shown[n]) shown[n]!.click();
});

send('ready');
export {};
