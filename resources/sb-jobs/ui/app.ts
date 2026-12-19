/* sb-jobs: the workplace page. Your post (duty, wages, the ranks), the Ministry job board, and for
   whoever runs the place, the staff: promote, demote, let go and take people on.
   The client script sends 'open' and 'update' with a view, 'answer' with the server's reply (which
   carries a fresh view) and 'close'. The page sends tab, duty, apply, quit, hire, grade and fire.
   Who may do what is the server's business; this page only shows it. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { formatCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Member {
  citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean; online: boolean;
  lastSeen: string | null; pending: string | null; manageable: boolean; self: boolean;
}
interface Grade { grade: number; label: string; pay: number }
interface View {
  tab: 'job' | 'board' | 'staff';
  me: { citizenId: string; name: string; graduate: boolean };
  job: { id: string; label: string; grade: number; gradeLabel: string; pay: number; onDuty: boolean; dutyRequired: boolean; isBoss: boolean; unemployed: boolean; paid: boolean; ladder: Grade[] };
  paycheckMinutes: number;
  nextPayMs: number;
  board: { id: string; label: string; grade: string; pay: number; dutyRequired: boolean; missing: string[]; current: boolean }[];
  staff: null | { job: string; myGrade: number; grades: Grade[]; members: Member[]; candidates: { citizenId: string; name: string }[]; offers: string[]; book: boolean };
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
/** When the next wages land, on this page's clock. */
let payAt = 0;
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
      el('p', { class: 'hint' }, t('jobs.ui.noPostHint')),
      button(t('jobs.ui.toBoard'), 'btn-gold', () => go('board')));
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
      : el('div', { class: 'next idle' }, glyph('hourglass'), el('span', {}, t(view.me.graduate ? 'jobs.ui.notEarning' : 'jobs.ui.studentsUnpaid')))) : null);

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
      j.isBoss ? el('div', { class: 'bossline' }, glyph('crown'), el('span', {}, t('jobs.ui.bossNote')), button(t('jobs.ui.toStaff'), 'btn-gold small', () => go('staff'))) : null,
      el('div', { class: 'quitline' }, careful('quit', t('jobs.ui.quit'), t('jobs.ui.sure'), 'btn-ghost danger small', () => act('quit')))));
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
        el('div', { class: 'pay' }, el('b', {}, money(b.pay)), el('span', {}, t('jobs.ui.aPaycheck'))),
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
        s.book ? null : el('span', { class: 'warn' }, t('jobs.ui.bookOff'))),
      s.members.length > 1 || (s.members.length === 1 && !s.members[0]!.self) ? el('div', { class: 'list' }, ...rows) : empty(t('jobs.ui.noStaff'), 'users')),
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
    { id: 'board', icon: 'scroll', label: t('jobs.ui.tab.board') },
  ];
  if (view.job.isBoss) list.push({ id: 'staff', icon: 'users', label: t('jobs.ui.tab.staff'), badge: view.staff?.members.filter((m) => m.online && !m.self).length });
  if (!list.some((x) => x.id === tab)) tab = 'job';

  const close = el('button', { class: 'x', type: 'button', title: t('jobs.ui.close') }, glyph('close'));
  close.onclick = closeScreen;
  const nav = el('nav', { class: 'tabs' }, ...list.map((x) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button' }, glyph(x.icon), el('span', {}, x.label), x.badge ? el('span', { class: 'sb-seal' }, String(x.badge)) : null);
    b.onclick = () => go(x.id);
    return b;
  }));
  const body = tab === 'board' ? boardTab(view) : tab === 'staff' ? staffTab(view) : jobTab(view);
  const j = view.job;
  const card = el('div', { class: 'office frame' },
    el('header', {},
      el('div', { class: 'crest' }, glyph(tab === 'board' ? 'scroll' : j.isBoss ? 'crown' : 'briefcase', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, tab === 'board' ? t('jobs.board.title') : j.label),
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
  startTicker();
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden) { arming = null; note = null; search = ''; }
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
  // 1, 2, 3 switch tabs when nobody is typing.
  if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
  const n = ['1', '2', '3'].indexOf(e.key);
  if (n >= 0) go((['job', 'board', 'staff'] as const)[n]!);
});

send('ready');
export {};
