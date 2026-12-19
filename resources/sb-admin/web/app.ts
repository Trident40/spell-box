/* The web panel: the same staff screens as the in-game menu, plus a dashboard, the live console
   and staff roles. Served by sb-admin itself; it talks to /api/* on the same address and keeps
   one live stream (/api/stream) open for players, reports, staff activity, log lines and the
   dashboard numbers, so nothing on the page has to poll. */

import { el, glyph } from '@spellbox/ui-kit';
import {
  activityLine, activityScreen, ago, ask, btn, confirmIt, dialogOpen, historyScreen, icon, playerScreen, playersScreen, reportsScreen, serverScreen, toast, told, listsFrom,
} from '../shared/screens.js';
import type { Activity, Backend, Context, Lists, PlayerRow, ReportRecord } from '../shared/types.js';

/* =====================================================================================
 * The API
 * ===================================================================================== */

class SignedOut extends Error {}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api/${path}`, { credentials: 'same-origin' });
  if (r.status === 401) throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !('ok' in body)) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body as T;
}

async function post<T>(path: string, data: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Spellbox': '1' }, body: JSON.stringify(data) });
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection." } as T;
  }
  if (r.status === 401 && path !== 'login') throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !('ok' in body)) return { ok: false, error: body.error ?? `The server said ${r.status}.` } as T;
  return body as T;
}

const qs = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== false).map(([k, v]) => `${k}=${encodeURIComponent(String(v === true ? 1 : v))}`).join('&');

/** The latest player list the stream sent, so switching to Players doesn't have to ask again. */
let latestPlayers: { rows: PlayerRow[]; at: number } | null = null;

const backend: Backend = {
  inGame: false,
  players: async () => {
    if (latestPlayers && live.state === 'live' && Date.now() - latestPlayers.at < 10_000) return latestPlayers.rows;
    const rows = await get<PlayerRow[]>('players');
    latestPlayers = { rows, at: Date.now() };
    return rows;
  },
  details: (q) => get(`player?${q.source !== undefined ? `source=${q.source}` : `account=${encodeURIComponent(q.accountId ?? '')}`}`),
  act: (action, input) => post('act', { ...input, action }),
  history: (q) => get(`history?${qs({ kind: q.kind, q: q.search, active: q.active, offset: q.offset })}`),
  reports: (all) => get(`reports?${all ? 'all=1' : ''}`),
  activity: () => get('activity'),
  search: (q) => get(`search?q=${encodeURIComponent(q)}`),
};

const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => { /* not allowed */ }); };

window.addEventListener('unhandledrejection', (e) => {
  if (e.reason instanceof SignedOut) { e.preventDefault(); showLogin('You were signed out.'); }
});

/* =====================================================================================
 * Signing in
 * ===================================================================================== */

const app = document.getElementById('app')!;

/** Keeps a code typed or pasted in the XXXX-XXXX-XXXX shape. */
const shapeCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12).replace(/(.{4})(?=.)/g, '$1-');

function showLogin(message = '') {
  live.stop();
  document.title = 'Spell-Box Staff Panel';
  // Whoever signs in next gets fresh screens (their permissions may differ).
  card = null;
  order = [];
  drawer.hidden = true;
  document.body.classList.remove('drawer-open');
  const code = el('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX', maxlength: '20', autocomplete: 'one-time-code', spellcheck: 'false', autocapitalize: 'characters', 'aria-label': 'Login code' }) as HTMLInputElement;
  const err = el('div', { class: 'sbx-err', role: 'alert' }, message);
  const go = btn('Sign in', { kind: 'gold' });
  go.type = 'submit';
  code.addEventListener('input', () => {
    const at = code.selectionStart === code.value.length;
    code.value = shapeCode(code.value);
    if (at) code.setSelectionRange(code.value.length, code.value.length);
    err.textContent = '';
  });
  const form = el('form', { class: 'login-card frame' },
    el('div', { class: 'login-mark' }, glyph('shield', 'ic', true)),
    el('h1', {}, 'Spell-Box'), el('div', { class: 'login-sub' }, 'Staff panel'),
    el('label', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, 'Login code'), code),
    err, go,
    el('p', { class: 'login-help' }, 'Type ', el('kbd', {}, '/panel'), ' in game for a one-time link, or ', el('code', {}, 'sbadmin web'), ' in the server console.'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (code.value.replace(/-/g, '').length < 12) { err.textContent = 'A code has twelve letters and numbers.'; code.focus(); return; }
    go.disabled = true;
    form.classList.add('busy');
    const label = go.querySelector('span');
    if (label) label.textContent = 'Signing in…';
    const r = await post<{ ok?: boolean; error?: string }>('login', { code: code.value });
    go.disabled = false;
    form.classList.remove('busy');
    if (label) label.textContent = 'Sign in';
    if (r.ok) void start();
    else { err.textContent = r.error ?? 'That did not work.'; form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake'); code.select(); }
  });
  app.replaceChildren(el('div', { class: 'login' }, form));
  // A link from /panel carries the code after the #: sign straight in.
  const fromLink = /code=([A-Z0-9-]{12,16})/i.exec(location.hash)?.[1];
  if (fromLink) {
    history.replaceState(null, '', location.pathname);
    code.value = shapeCode(fromLink);
    form.requestSubmit();
  } else code.focus();
}

/* =====================================================================================
 * The live stream
 * ===================================================================================== */

type LiveState = 'connecting' | 'live' | 'retrying' | 'off';
type Handlers = Record<string, (data: any) => void>;

/** One EventSource, reconnected with a growing wait when it drops, and a check whether we were signed out. */
const live = (() => {
  let source: EventSource | null = null;
  let handlers: Handlers = {};
  let wait = 1_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const dot = el('div', { class: 'web-live', 'data-state': 'off', role: 'status', title: 'Live updates' }, el('i'), el('span', {}, 'Offline'));
  const label: Record<LiveState, string> = { connecting: 'Connecting…', live: 'Live', retrying: 'Reconnecting…', off: 'Offline' };
  const api = {
    state: 'off' as LiveState,
    dot,
    set(state: LiveState) { api.state = state; dot.dataset.state = state; dot.lastElementChild!.textContent = label[state]; },
    start(h: Handlers) { handlers = h; wait = 1_000; open(); },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      source?.close();
      source = null;
      api.set('off');
    },
  };
  function open() {
    source?.close();
    api.set(api.state === 'retrying' ? 'retrying' : 'connecting');
    const s = new EventSource('/api/stream');
    source = s;
    s.addEventListener('hello', () => { wait = 1_000; api.set('live'); handlers.hello?.(null); });
    for (const name of Object.keys(handlers)) {
      if (name === 'hello') continue;
      s.addEventListener(name, (e) => { try { handlers[name]!(JSON.parse((e as MessageEvent).data)); } catch (err) { console.error(`live ${name}`, err); } });
    }
    s.onerror = () => {
      if (source !== s) return;
      if (s.readyState === EventSource.CONNECTING) { api.set('retrying'); return; }
      // The browser gave up (the server said no, or went away). See whether we're still signed in, then try again.
      s.close();
      source = null;
      api.set('retrying');
      timer = setTimeout(() => {
        timer = null;
        get('me').then(() => open()).catch((e) => { if (e instanceof SignedOut) showLogin('Your session ended. Sign in again.'); else open(); });
      }, wait);
      wait = Math.min(wait * 2, 30_000);
    };
  }
  // A laptop waking up: reconnect straight away instead of waiting out the backoff.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && api.state === 'retrying' && timer) { clearTimeout(timer); timer = null; wait = 1_000; open(); }
  });
  return api;
})();

/* =====================================================================================
 * The shell
 * ===================================================================================== */

interface Me extends Partial<Lists> { name: string; accountId: string; console: boolean; online: boolean; perms: string[]; expires?: string; server: { version: string; durations: string[]; weather: string[] } }

let ctx: Context;
let page = 'dashboard';
const main = el('main', { class: 'web-main', id: 'main', tabindex: '-1' });
const drawer = el('aside', { class: 'web-drawer', 'aria-label': 'Player' });
const nav = el('nav', { class: 'web-nav', 'aria-label': 'Sections' });
/** Dims the page behind an open player card; a click on it closes the card. */
const scrim = el('div', { class: 'web-scrim', 'aria-hidden': 'true' });
scrim.addEventListener('click', () => closeCard());
let screens: Record<string, { root: HTMLElement; enter?: () => void }> = {};
let card: ReturnType<typeof playerScreen> | null = null;
let reportBadge: HTMLElement | null = null;
let order: string[] = [];

async function start() {
  let me: Me;
  try { me = await get<Me>('me'); } catch (e) { if (e instanceof SignedOut) return showLogin(); throw e; }
  const perms = new Set(me.perms);
  ctx = { backend, perms, durations: me.server.durations, weather: me.server.weather, ...listsFrom(me), ...(me.online ? { self: -1 } : {}) };

  const players = playersScreen(ctx, openCard);
  const history = historyScreen(ctx);
  const reports = reportsScreen(ctx, openCard);
  const server = serverScreen(ctx, () => screens.server?.enter?.());
  const activity = activityScreen(ctx);
  const dash = dashboard();
  const con = consoleScreen();
  const staff = staffScreen();
  const loadPlayers = () => void backend.players().then((r) => players.set(r)).catch(() => {});

  screens = {
    dashboard: { root: dash.root, enter: () => void dash.load() },
    players: { root: players.root, enter: loadPlayers },
    reports: { root: reports.root, enter: () => reports.load() },
    history: { root: history.root, enter: () => history.load() },
    console: { root: con.root, enter: () => void con.load() },
    activity: { root: activity.root, enter: () => void activity.load() },
    staff: { root: staff.root, enter: () => void staff.load() },
    server: { root: server.root, enter: () => void get<Dash>('dashboard?points=2').then((d) => server.set({ restart: d.restart ? { in: d.restart.in, reason: d.restart.reason } : null, clock: d.game })).catch(() => {}) },
  };
  const items: [string, string, string, string | null][] = [
    ['dashboard', 'gauge', 'Dashboard', null],
    ['players', 'users', 'Players', 'admin.players'],
    ['reports', 'flag', 'Reports', 'admin.reports'],
    ['history', 'clock', 'History', 'admin.history'],
    ['console', 'terminal', 'Live console', 'admin.console'],
    ['activity', 'wand', 'Staff activity', null],
    ['staff', 'crown', 'Staff roles', 'admin.roles'],
    ['server', 'server', 'Server', null],
  ];
  const shown = items.filter(([, , , p]) => !p || perms.has(p));
  order = shown.map(([id]) => id);
  nav.replaceChildren(...shown.map(([id, ic, label], i) => {
    const a = el('button', { type: 'button', class: 'web-link', 'data-page': id, title: `${label} (Alt+${i + 1})` }, icon(ic), el('span', {}, label), id === 'reports' ? el('i', { class: 'badge sb-seal', hidden: '' }) : null);
    a.addEventListener('click', () => go(id));
    return a;
  }));
  reportBadge = nav.querySelector('.badge');

  const logout = btn('', { icon: 'logout', kind: 'quiet', title: 'Sign out', onClick: async () => { await post('logout', {}).catch(() => {}); showLogin('Signed out.'); } });
  app.replaceChildren(el('div', { class: 'web-app' },
    el('a', { class: 'web-skip', href: '#main' }, 'Skip to content'),
    el('aside', { class: 'web-side' },
      el('div', { class: 'web-brand' }, el('div', { class: 'adm-mark' }, icon('shield')), el('div', {}, el('b', {}, 'Spell-Box'), el('small', {}, 'Staff panel')), live.dot),
      nav,
      el('div', { class: 'web-me' }, el('div', { class: 'web-avatar' }, (me.name.trim()[0] ?? '?').toUpperCase()), el('div', {}, el('b', {}, me.name), el('small', {}, me.console ? 'Server console' : `${me.accountId}${me.online ? ' · in game' : ''}`)), logout),
      el('div', { class: 'web-ver' }, `Spell-Box ${me.server.version}`, el('span', { class: 'web-keys' }, 'Press ', el('kbd', {}, '/'), ' to search'))),
    main, scrim, drawer));
  drawer.hidden = true;

  // Everything live arrives on the one stream.
  let reconnected = 0;
  live.start({
    // After a drop, catch up on whatever was missed while the stream was down.
    hello: () => { if (!reconnected++) return; void refreshBadge(); screens[page]?.enter?.(); },
    players: (rows: PlayerRow[]) => {
      latestPlayers = { rows, at: Date.now() };
      // Only the page on screen repaints; the other one picks the list up when it's opened.
      if (page === 'players') players.set(rows);
      if (page === 'dashboard') dash.online(rows);
    },
    activity: (a: Activity) => { activity.prepend(a); dash.activity(a); },
    report: (r: ReportRecord) => {
      if (r.status === 'open' && !r.handlerId) toast(`New report ${r.ref} from ${r.reporterName}: ${r.message.slice(0, 80)}`);
      if (page === 'reports') reports.load();
    },
    counts: (c: { openReports: number | null }) => { if (c.openReports !== null) setBadge(c.openReports); },
    stats: (s: LiveStats) => dash.stats(s),
    logs: (lines: LogLine[]) => con.lines(lines),
  });

  go(/^#\/(\w+)/.exec(location.hash)?.[1] ?? 'dashboard');
  void refreshBadge();
}

function go(id: string) {
  if (!screens[id]) id = 'dashboard';
  const changed = page !== id || !main.firstChild;
  page = id;
  history.replaceState(null, '', `#/${id}`);
  nav.querySelectorAll<HTMLElement>('.web-link').forEach((a) => { const on = a.dataset.page === id; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (changed) main.replaceChildren(screens[id]!.root);
  window.scrollTo({ top: 0 });
  screens[id]!.enter?.();
}

function openCard(q: { source?: number; accountId?: string }) {
  if (!card) {
    card = playerScreen(ctx, q, { onClose: closeCard, onChanged: () => { if (page === 'players') screens.players!.enter?.(); }, onOpen: openCard, copy });
    drawer.replaceChildren(card.root);
  } else card.show(q);
  const was = !drawer.hidden;
  drawer.hidden = false;
  document.body.classList.add('drawer-open');
  if (!was) { drawer.classList.remove('in'); void drawer.offsetWidth; drawer.classList.add('in'); }
}
function closeCard() { drawer.hidden = true; document.body.classList.remove('drawer-open'); }

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !drawer.hidden && !dialogOpen() && !document.querySelector('.sbx-veil')) { closeCard(); return; }
  if (!order.length || dialogOpen()) return;
  // Alt+1…8 jump between sections.
  if (e.altKey && !e.ctrlKey && !e.metaKey && /^[1-9]$/.test(e.key)) {
    const id = order[Number(e.key) - 1];
    if (id) { e.preventDefault(); go(id); }
    return;
  }
  // "/" jumps to the first search or input box on the page.
  if (e.key === '/' && !typing(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const box = main.querySelector<HTMLInputElement>('input[type=search], input[type=text]');
    if (box) { e.preventDefault(); box.focus(); box.select(); }
  }
});

function setBadge(n: number) {
  if (reportBadge) { reportBadge.hidden = !n; reportBadge.textContent = n > 99 ? '99+' : String(n); }
  document.title = n ? `(${n}) Spell-Box Staff Panel` : 'Spell-Box Staff Panel';
  dashTiles.reports?.set(String(n), n ? 'warn' : '');
}

async function refreshBadge() {
  if (!ctx?.perms.has('admin.reports')) return;
  const c = await get<{ openReports: number | null }>('counts').catch(() => null);
  if (c?.openReports != null) setBadge(c.openReports);
}

/* =====================================================================================
 * Dashboard
 * ===================================================================================== */

interface LogLine { at: string; level: string; text: string }
interface LiveStats { uptimeSeconds: number; players: number; peak: number; memoryMb: number; heapMb: number; cpuPercent: number; load: number[]; last: { t: string; n: number } | null; activeBans: number }
interface Dash {
  version: string; uptimeSeconds: number; players: number; peak: number; memoryMb: number; heapMb: number; cpuPercent: number; load: number[];
  chart: { t: string; n: number }[]; openReports: number | null; activeBans: number; activity: Activity[]; restart: { at: string; in: number; reason: string } | null;
  game: { hour: number; minute: number; weather: string; timeScale: number } | null;
}

/** A dashboard tile that is built once and then only has its text changed. */
function tile(ic: string, labelText: string) {
  const value = el('b', {}, '–');
  const sub = el('small', {}, labelText);
  const root = el('div', { class: 'web-stat loading' }, el('span', { class: 'web-stat-ic' }, icon(ic)), el('div', {}, value, sub));
  return {
    root,
    set(v: string, tone = '', subText?: string) {
      root.classList.remove('loading');
      if (value.textContent !== v) { value.textContent = v; root.classList.remove('tick'); void root.offsetWidth; root.classList.add('tick'); }
      root.className = root.className.replace(/\b(warn|bad|good)\b/g, '').trim();
      if (tone) root.classList.add(tone);
      if (subText !== undefined) sub.textContent = subText;
    },
  };
}
const dashTiles: Partial<Record<'players' | 'uptime' | 'memory' | 'cpu' | 'reports' | 'bans', ReturnType<typeof tile>>> = {};

const uptime = (up: number) => (up >= 86400 ? `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h` : up >= 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m`);

function dashboard() {
  const stats = el('div', { class: 'web-stats' });
  const chartBox = el('div', { class: 'web-chart' });
  const online = el('div', { class: 'sbx-list' });
  const feed = el('div', { class: 'sbx-list' });
  const restart = el('div');
  const onlineCount = el('span', { class: 'sbx-count' });
  const status = el('div', { class: 'web-dash-status' });
  let points: { t: string; n: number }[] = [];
  let restartAt: { at: string; reason: string } | null = null;
  let loading = false;

  dashTiles.players = tile('users', 'online');
  dashTiles.uptime = tile('clock', 'uptime');
  dashTiles.memory = tile('server', 'memory');
  dashTiles.cpu = tile('gauge', 'CPU');
  if (ctx.perms.has('admin.reports')) dashTiles.reports = tile('flag', 'open reports');
  dashTiles.bans = tile('gavel', 'bans in force');
  stats.replaceChildren(...Object.values(dashTiles).map((t) => t!.root));
  chartBox.replaceChildren(el('div', { class: 'web-skel', style: 'height:200px' }));

  const paintRestart = () => restart.replaceChildren(...(restartAt ? [el('div', { class: 'sbx-callout warn' }, icon('power'), el('span', {}, `Restart ${ago(restartAt.at)} · ${restartAt.reason}`))] : []));
  const paintStats = (s: Omit<LiveStats, 'last'>) => {
    dashTiles.players!.set(String(s.players), '', `online · peak ${s.peak}`);
    dashTiles.uptime!.set(uptime(s.uptimeSeconds));
    dashTiles.memory!.set(`${s.memoryMb} MB`, s.memoryMb > 4096 ? 'warn' : '', `memory · heap ${s.heapMb} MB`);
    dashTiles.cpu!.set(`${s.cpuPercent}%`, s.cpuPercent >= 90 ? 'bad' : s.cpuPercent >= 60 ? 'warn' : '', `CPU · load ${s.load.map((l) => l.toFixed(2)).join(' ')}`);
    dashTiles.bans!.set(String(s.activeBans));
  };

  const root = el('section', { class: 'sbx-screen web-dash' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Dashboard'), status, btn('', { icon: 'refresh', kind: 'quiet', title: 'Refresh', onClick: () => void load() })),
    restart, stats,
    el('div', { class: 'web-card' }, el('h3', {}, 'Players, last 24 hours'), chartBox),
    el('div', { class: 'web-cols' },
      el('div', { class: 'web-card' }, el('h3', {}, 'Online now', onlineCount), online),
      el('div', { class: 'web-card' }, el('h3', {}, 'Staff activity'), feed)));

  function paintOnline(rows: PlayerRow[]) {
    onlineCount.textContent = String(rows.length);
    online.replaceChildren(...(rows.length ? rows.slice(0, 12).map((p) => {
      const b = el('button', { type: 'button', class: 'sbx-player', 'data-house': p.character?.house ?? 'Unaffiliated' },
        el('span', { class: 'sbx-session' }, String(p.session)), el('span', { class: 'sbx-who' }, el('b', {}, p.character?.name ?? p.nickname), el('small', {}, [p.nickname, p.ping >= 0 ? `${p.ping}ms` : ''].filter(Boolean).join(' · '))));
      b.addEventListener('click', () => openCard({ source: p.source }));
      return b;
    }) : [el('div', { class: 'sbx-empty' }, 'Nobody is online.')]), ...(rows.length > 12 ? [btn(`All ${rows.length} players`, { kind: 'quiet', onClick: () => go('players') })] : []));
  }

  async function load() {
    if (loading) return;
    loading = true;
    root.classList.add('busy');
    try {
      const d = await get<Dash>('dashboard?points=360').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
      if (!d) {
        status.replaceChildren(el('span', { class: 'sbx-err' }, "Couldn't load the dashboard. "), btn('Try again', { kind: 'quiet', onClick: () => void load() }));
        return;
      }
      status.replaceChildren();
      paintStats(d);
      if (d.openReports !== null) setBadge(d.openReports);
      restartAt = d.restart ? { at: d.restart.at, reason: d.restart.reason } : null;
      paintRestart();
      points = d.chart;
      chartBox.replaceChildren(chart(points));
      feed.replaceChildren(...(d.activity.length ? d.activity.map(activityLine) : [el('div', { class: 'sbx-empty' }, 'Quiet so far.')]));
      if (ctx.perms.has('admin.players')) paintOnline(await backend.players().catch(() => []));
      else { onlineCount.textContent = String(d.players); online.replaceChildren(el('div', { class: 'sbx-empty' }, `${d.players} online.`)); }
    } finally {
      loading = false;
      root.classList.remove('busy');
    }
  }

  return {
    root, load,
    online(rows: PlayerRow[]) { if (ctx.perms.has('admin.players')) paintOnline(rows); },
    activity(a: Activity) {
      if (page !== 'dashboard') return;
      feed.querySelector('.sbx-empty')?.remove();
      feed.prepend(activityLine(a));
      while (feed.children.length > 15) feed.lastElementChild!.remove();
    },
    stats(s: LiveStats) {
      if (page !== 'dashboard') return;
      paintStats(s);
      paintRestart();
      // A new minute on the chart: add it on the end instead of fetching the whole day again.
      if (s.last && points.at(-1)?.t !== s.last.t) {
        points = [...points, s.last].slice(-360);
        chartBox.replaceChildren(chart(points));
      }
    },
  };
}

/** An area chart of players online, drawn as SVG, with a readout under the pointer. */
function chart(points: { t: string; n: number }[]): Element {
  if (points.length < 2) return el('div', { class: 'sbx-empty' }, 'The chart fills in as the server runs (a point a minute).');
  const W = 1000, H = 200, P = 28, B = 22;
  const max = Math.max(4, ...points.map((p) => p.n));
  const times = points.map((p) => Date.parse(p.t));
  const t0 = times[0]!, t1 = times.at(-1)!;
  const x = (t: number) => P + ((t - t0) / Math.max(1, t1 - t0)) * (W - P * 2);
  const y = (n: number) => H - B - (n / max) * (H - B - 12);
  const xs = times.map(x);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${xs[i]!.toFixed(1)},${y(p.n).toFixed(1)}`).join(' ');
  const area = `${line} L${xs.at(-1)!.toFixed(1)},${H - B} L${P},${H - B} Z`;
  const grid = [0, 0.5, 1].map((f) => { const n = Math.round(max * f); return `<line x1="${P}" x2="${W - P}" y1="${y(n)}" y2="${y(n)}" class="g"/>`; }).join('');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Players online over time, ${points.at(-1)!.n} now, highest ${max}`);
  svg.innerHTML = `<defs><linearGradient id="web-chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d4af37" stop-opacity=".35"/><stop offset="1" stop-color="#d4af37" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#web-chart-fill)"/><path d="${line}" class="ln"/>`;

  // Labels are HTML on top, so they don't stretch with the SVG.
  const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const yLabels = [0, 0.5, 1].map((f) => { const n = Math.round(max * f); return el('span', { class: 'web-chart-y', style: `top:${(y(n) / H) * 100}%` }, String(n)); });
  const xLabels = [0, 0.25, 0.5, 0.75, 1].map((f) => el('span', { class: 'web-chart-x', style: `left:${((P + f * (W - P * 2)) / W) * 100}%` }, hhmm(t0 + f * (t1 - t0))));
  const guide = el('div', { class: 'web-chart-guide', hidden: '' });
  const dot = el('div', { class: 'web-chart-dot', hidden: '' });
  const tip = el('div', { class: 'web-chart-tip', hidden: '' });
  const last = points.at(-1)!;
  const plot = el('div', { class: 'web-chart-plot' }, svg, ...yLabels, guide, dot, tip);
  const wrap = el('div', { class: 'web-chart-wrap' }, plot, el('div', { class: 'web-chart-axis' }, ...xLabels), el('div', { class: 'web-chart-now' }, `${last.n} now`));

  const hide = () => { guide.hidden = dot.hidden = tip.hidden = true; };
  plot.addEventListener('pointerleave', hide);
  plot.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    const fx = ((e.clientX - r.left) / r.width) * W;
    // Nearest point by binary search: xs is sorted.
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid]! < fx) lo = mid; else hi = mid; }
    const i = Math.abs(xs[lo]! - fx) <= Math.abs(xs[hi]! - fx) ? lo : hi;
    const px = (xs[i]! / W) * 100, py = (y(points[i]!.n) / H) * 100;
    guide.style.left = dot.style.left = `${px}%`;
    dot.style.top = `${py}%`;
    tip.textContent = `${points[i]!.n} online · ${hhmm(times[i]!)}`;
    tip.style.left = `${Math.min(88, Math.max(12, px))}%`;
    guide.hidden = dot.hidden = tip.hidden = false;
  });
  return wrap;
}

/* =====================================================================================
 * Live console
 * ===================================================================================== */

const MAX_LINES = 2000;

function consoleScreen() {
  const out = el('div', { class: 'web-console', role: 'log', 'aria-live': 'off', 'data-only': 'all' });
  const input = el('input', { type: 'text', placeholder: 'A Spell-Box console command, e.g. sbadmin players  (Tab completes, ↑ ↓ for history)', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Console command' }) as HTMLInputElement;
  const find = el('input', { type: 'search', placeholder: 'Filter lines…', class: 'web-con-find', 'aria-label': 'Filter log lines' }) as HTMLInputElement;
  const cmds = el('div', { class: 'sbx-chips' });
  const newer = el('button', { type: 'button', class: 'web-con-newer', hidden: '' });
  const shownCount = el('span', { class: 'sbx-dim web-con-count' });
  let commands: string[] = [];
  const past: string[] = (() => { try { return JSON.parse(sessionStorage.getItem('sbadmin.console') ?? '[]'); } catch { return []; } })();
  let at = -1;
  let stick = true;
  let unseen = 0;
  let loaded = false;
  let queue: LogLine[] = [];
  let frame = 0;
  let needle = '';

  const matches = (row: Element) => !needle || (row.textContent ?? '').toLowerCase().includes(needle);
  const jump = () => { out.scrollTop = out.scrollHeight; stick = true; unseen = 0; newer.hidden = true; };
  newer.addEventListener('click', jump);
  out.addEventListener('scroll', () => {
    stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 30;
    if (stick) { unseen = 0; newer.hidden = true; }
  });

  const row = (l: LogLine) => {
    const r = el('div', { class: `ln ${l.level}` }, el('span', { class: 't' }, new Date(l.at).toLocaleTimeString()), el('span', { class: 'x' }, l.text));
    if (needle && !matches(r)) r.hidden = true;
    return r;
  };
  // Lines are added once a frame, all together, so a burst of logging doesn't relayout the page hundreds of times.
  const flush = () => {
    frame = 0;
    if (!queue.length) return;
    const batch = queue.length > MAX_LINES ? queue.slice(-MAX_LINES) : queue;
    queue = [];
    const frag = document.createDocumentFragment();
    for (const l of batch) frag.append(row(l));
    out.append(frag);
    const extra = out.childElementCount - MAX_LINES;
    for (let i = 0; i < extra; i++) out.firstElementChild!.remove();
    if (stick) out.scrollTop = out.scrollHeight;
    else { unseen += batch.length; newer.hidden = false; newer.textContent = `↓ ${unseen} new line${unseen === 1 ? '' : 's'}`; }
    count();
  };
  const add = (lines: LogLine[]) => {
    queue.push(...lines);
    if (queue.length > MAX_LINES * 2) queue = queue.slice(-MAX_LINES);
    // rAF doesn't run in a hidden tab; the queue is capped, and drains when the tab comes back.
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const count = () => { shownCount.textContent = `${out.childElementCount} lines`; };

  const filterRows = () => {
    needle = find.value.trim().toLowerCase();
    for (const r of Array.from(out.children)) (r as HTMLElement).hidden = !matches(r);
  };
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  find.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(filterRows, 120); });

  const levels = el('div', { class: 'web-seg', role: 'group', 'aria-label': 'Show' }, ...([['all', 'All'], ['warn', 'Warnings'], ['error', 'Errors']] as const).map(([v, label]) => {
    const b = el('button', { type: 'button', class: v === 'all' ? 'on' : '', 'aria-pressed': String(v === 'all') }, label);
    b.addEventListener('click', () => {
      out.dataset.only = v;
      levels.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      if (stick) out.scrollTop = out.scrollHeight;
    });
    return b;
  }));

  const run = async () => {
    const text = input.value.trim();
    if (!text) return;
    if (past[0] !== text) past.unshift(text);
    past.length = Math.min(past.length, 50);
    try { sessionStorage.setItem('sbadmin.console', JSON.stringify(past)); } catch { /* private mode */ }
    at = -1;
    input.value = '';
    add([{ at: new Date().toISOString(), level: 'cmd', text: `> ${text}` }]);
    jump();
    const r = await post<{ ok: boolean; error?: string }>('console', { line: text });
    if (!r.ok) add([{ at: new Date().toISOString(), level: 'error', text: r.error ?? 'That failed.' }]);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void run();
    else if (e.key === 'ArrowUp' && past.length) { at = Math.min(at + 1, past.length - 1); input.value = past[at]!; e.preventDefault(); }
    else if (e.key === 'ArrowDown') { at = Math.max(at - 1, -1); input.value = at >= 0 ? past[at]! : ''; e.preventDefault(); }
    else if (e.key === 'Tab' && input.value.trim() && !input.value.includes(' ')) {
      // Finish the command name: the only match, or as far as all the matches agree.
      const typed = input.value.trim().toLowerCase();
      const hits = commands.filter((c) => c.toLowerCase().startsWith(typed));
      if (!hits.length) return;
      e.preventDefault();
      if (hits.length === 1) { input.value = `${hits[0]} `; return; }
      let common = hits[0]!;
      for (const h of hits) while (!h.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
      input.value = common;
      toast(`Matches: ${hits.join(', ')}`);
    }
  });

  const clear = btn('', { icon: 'close', kind: 'quiet', title: 'Clear the view (the server log is untouched)', onClick: () => { queue = []; out.replaceChildren(); count(); jump(); } });
  const root = el('section', { class: 'sbx-screen web-con' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Live console'), el('small', { class: 'sbx-dim' }, 'Spell-Box log lines as they happen')),
    el('div', { class: 'web-con-bar' }, levels, find, shownCount, clear),
    el('div', { class: 'web-con-out' }, out, newer),
    el('div', { class: 'sbx-inline web-con-in' }, el('span', { class: 'prompt' }, '›'), input, btn('Run', { kind: 'gold', onClick: () => void run() })), cmds);
  return {
    root,
    lines(lines: LogLine[]) { if (loaded) add(lines); },
    async load() {
      const r = await get<{ lines: LogLine[]; commands: string[] }>('console').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
      if (!r) { out.replaceChildren(el('div', { class: 'sbx-empty' }, "Couldn't load the console.")); return; }
      queue = [];
      out.replaceChildren();
      stick = true;
      loaded = true;
      add(r.lines);
      commands = r.commands;
      cmds.replaceChildren(el('span', { class: 'sbx-dim' }, 'Commands: '), ...r.commands.map((c) => { const b = el('button', { type: 'button', class: 'sbx-chip' }, c); b.addEventListener('click', () => { input.value = `${c} `; input.focus(); }); return b; }));
      input.focus();
    },
  };
}

/* =====================================================================================
 * Staff roles
 * ===================================================================================== */

function staffScreen() {
  const list = el('div', { class: 'sbx-list' });
  const roles = el('div', { class: 'web-roles' });
  const filter = el('input', { type: 'search', placeholder: 'Filter by name, SB id or role…', class: 'sbx-search' }) as HTMLInputElement;
  const count = el('span', { class: 'sbx-count' });
  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Staff roles'), count, btn('Give a role', { kind: 'gold', icon: 'crown', onClick: () => void give() })),
    el('p', { class: 'sbx-hint' }, "Roles and what they allow live in sb-core's config/core.json (permissions.roles). Owners listed there aren't shown here."),
    filter, list, el('h3', {}, 'Roles on this server'), roles);
  let roleNames: string[] = [];
  let holders: { accountId: string; role: string; grantedBy: string; at: string; username: string | null }[] = [];

  async function give() {
    const v = await ask('Give a role', [
      { name: 'account', label: 'Who', required: true, placeholder: 'SB-id, username, or session number' },
      { name: 'role', label: 'Role', type: 'select', options: roleNames.map((r) => ({ value: r, label: r })) },
    ], { confirm: 'Give role' });
    if (v && told(await backend.act('role', { account: v.account, role: v.role }))) void load();
  }

  function paint() {
    const q = filter.value.trim().toLowerCase();
    const shown = holders.filter((h) => !q || [h.username, h.accountId, h.role].some((v) => v?.toLowerCase().includes(q)));
    count.textContent = `${holders.length} staff`;
    list.replaceChildren(...(shown.length ? shown.map((h) => el('div', { class: 'sbx-line web-holder' },
      el('b', {}, h.username ?? h.accountId), el('code', {}, h.accountId), el('i', { class: 'tag staff sb-ribbon' }, h.role), el('span', { class: 'sbx-dim' }, `by ${h.grantedBy} · ${ago(h.at)}`),
      btn('Remove', { kind: 'quiet', icon: 'close', onClick: async () => {
        if (await confirmIt(`Take ${h.role} from ${h.username ?? h.accountId}?`, 'They lose everything the role allowed, straight away.', 'Take it', true)
          && told(await backend.act('role', { account: h.accountId, role: h.role, remove: true }))) void load();
      } }))) : [el('div', { class: 'sbx-empty' }, holders.length ? 'Nobody matches that.' : 'Nobody holds a role yet.')]));
  }
  filter.addEventListener('input', paint);

  async function load() {
    const r = await get<{ roles: Record<string, string[]>; holders: typeof holders; permissions: Record<string, string> }>('staff').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
    if (!r) { list.replaceChildren(el('div', { class: 'sbx-empty' }, "Couldn't load the staff list.")); return; }
    roleNames = Object.keys(r.roles);
    holders = r.holders;
    paint();
    roles.replaceChildren(...Object.entries(r.roles).map(([role, perms]) => el('div', { class: 'web-role' },
      el('b', {}, role), el('div', { class: 'web-perms' }, ...perms.map((p) => el('code', { title: r.permissions[p] ?? '' }, p))))));
  }
  return { root, load };
}

// A /panel link pasted into a tab that's already open: sign in with it (or again, as whoever it belongs to).
window.addEventListener('hashchange', () => { if (/code=/i.test(location.hash)) showLogin(); });

void start().catch((e) => { if (e instanceof SignedOut) showLogin(); else showLogin(String(e?.message ?? e)); });
