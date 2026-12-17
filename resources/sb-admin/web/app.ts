/* The web panel: the same staff screens as the in-game menu, plus a dashboard, the live console
   and staff roles. Served by sb-admin itself; it talks to /api/* on the same address. */

import { el, glyph } from '@spellbox/ui-kit';
import {
  activityLine, activityScreen, ago, ask, btn, confirmIt, historyScreen, icon, playerScreen, playersScreen, reportsScreen, serverScreen, toast, told,
} from '../shared/screens.js';
import type { Activity, Backend, Context, PlayerRow, ReportRecord } from '../shared/types.js';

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
  const r = await fetch(`/api/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Spellbox': '1' }, body: JSON.stringify(data) });
  if (r.status === 401 && path !== 'login') throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  return body as T;
}

const qs = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== false).map(([k, v]) => `${k}=${encodeURIComponent(String(v === true ? 1 : v))}`).join('&');

const backend: Backend = {
  inGame: false,
  players: () => get('players'),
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

function showLogin(message = '') {
  stream?.close();
  stream = null;
  const code = el('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX', maxlength: '20', autocomplete: 'one-time-code', spellcheck: 'false' }) as HTMLInputElement;
  const err = el('div', { class: 'sbx-err' }, message);
  const go = btn('Sign in', { kind: 'gold' });
  go.type = 'submit';
  const form = el('form', { class: 'login-card frame' },
    el('div', { class: 'login-mark' }, glyph('shield', 'ic', true)),
    el('h1', {}, 'Spell-Box'), el('div', { class: 'login-sub' }, 'Staff panel'),
    el('label', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, 'Login code'), code),
    err, go,
    el('p', { class: 'login-help' }, 'Type ', el('kbd', {}, '/panel'), ' in game for a one-time link, or ', el('code', {}, 'sbadmin web'), ' in the server console.'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    go.disabled = true;
    const r = await post<{ ok?: boolean; error?: string }>('login', { code: code.value });
    go.disabled = false;
    if (r.ok) void start(); else err.textContent = r.error ?? 'That did not work.';
  });
  app.replaceChildren(el('div', { class: 'login' }, form));
  // A link from /panel carries the code after the #: sign straight in.
  const fromLink = /code=([A-Z0-9-]{12,16})/i.exec(location.hash)?.[1];
  if (fromLink) {
    history.replaceState(null, '', location.pathname);
    code.value = fromLink;
    form.requestSubmit();
  } else code.focus();
}

/* =====================================================================================
 * The shell
 * ===================================================================================== */

interface Me { name: string; accountId: string; console: boolean; online: boolean; perms: string[]; server: { version: string; durations: string[]; weather: string[] }; items: Context['items']; jobs: Context['jobs'] }

let stream: EventSource | null = null;
let ctx: Context;
let page = 'dashboard';
const main = el('main', { class: 'web-main' });
const drawer = el('aside', { class: 'web-drawer' });
const nav = el('nav', { class: 'web-nav' });
let screens: Record<string, { root: HTMLElement; enter?: () => void }> = {};
let card: ReturnType<typeof playerScreen> | null = null;
let reportBadge: HTMLElement | null = null;

async function start() {
  let me: Me;
  try { me = await get<Me>('me'); } catch (e) { if (e instanceof SignedOut) return showLogin(); throw e; }
  const perms = new Set(me.perms);
  ctx = { backend, perms, durations: me.server.durations, weather: me.server.weather, items: me.items ?? [], jobs: me.jobs ?? [], ...(me.online ? { self: -1 } : {}) };

  const players = playersScreen(ctx, openCard);
  const history = historyScreen(ctx);
  const reports = reportsScreen(ctx, openCard);
  const server = serverScreen(ctx, () => screens.server?.enter?.());
  const activity = activityScreen(ctx);
  const dash = dashboard();
  const con = consoleScreen();
  const staff = staffScreen();

  screens = {
    dashboard: { root: dash.root, enter: () => void loadDashboard() },
    players: { root: players.root, enter: () => void backend.players().then((r) => players.set(r)).catch(() => {}) },
    reports: { root: reports.root, enter: () => reports.load() },
    history: { root: history.root, enter: () => history.load() },
    console: { root: con.root, enter: () => void con.load() },
    activity: { root: activity.root, enter: () => void activity.load() },
    staff: { root: staff.root, enter: () => void staff.load() },
    server: { root: server.root, enter: () => void get<Dash>('dashboard').then((d) => server.set({ restart: d.restart ? { in: d.restart.in, reason: d.restart.reason } : null, clock: d.game })).catch(() => {}) },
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
  nav.replaceChildren(...items.filter(([, , , p]) => !p || perms.has(p)).map(([id, ic, label]) => {
    const a = el('button', { type: 'button', class: 'web-link', 'data-page': id }, icon(ic), el('span', {}, label), id === 'reports' ? el('i', { class: 'badge sb-seal', hidden: '' }) : null);
    a.addEventListener('click', () => go(id));
    return a;
  }));
  reportBadge = nav.querySelector('.badge');

  const logout = btn('', { icon: 'logout', kind: 'quiet', title: 'Sign out', onClick: async () => { await post('logout', {}); showLogin('Signed out.'); } });
  app.replaceChildren(el('div', { class: 'web' },
    el('aside', { class: 'web-side' },
      el('div', { class: 'web-brand' }, el('div', { class: 'adm-mark' }, icon('shield')), el('div', {}, el('b', {}, 'Spell-Box'), el('small', {}, 'Staff panel'))),
      nav,
      el('div', { class: 'web-me' }, el('div', {}, el('b', {}, me.name), el('small', {}, me.console ? 'Server console' : `${me.accountId}${me.online ? ' · in game' : ''}`)), logout),
      el('div', { class: 'web-ver' }, `Spell-Box ${me.server.version}`)),
    main, drawer));
  drawer.hidden = true;

  // Live: players, staff activity, reports, console lines.
  stream = new EventSource('/api/stream');
  stream.addEventListener('players', (e) => { const rows = JSON.parse((e as MessageEvent).data) as PlayerRow[]; players.set(rows); if (page === 'dashboard') paintOnline(rows); });
  stream.addEventListener('activity', (e) => { const a = JSON.parse((e as MessageEvent).data) as Activity; activity.prepend(a); dash.activity(a); });
  stream.addEventListener('report', (e) => {
    const r = JSON.parse((e as MessageEvent).data) as ReportRecord;
    if (r.status === 'open' && !r.handlerId) toast(`New report ${r.ref} from ${r.reporterName}: ${r.message.slice(0, 80)}`);
    if (page === 'reports') reports.load();
    void refreshBadge();
  });
  stream.addEventListener('log', (e) => con.line(JSON.parse((e as MessageEvent).data)));
  stream.onerror = () => { /* the browser reconnects on its own */ };

  go(/^#\/(\w+)/.exec(location.hash)?.[1] ?? 'dashboard');
  void refreshBadge();
}

function go(id: string) {
  if (!screens[id]) id = 'dashboard';
  page = id;
  history.replaceState(null, '', `#/${id}`);
  nav.querySelectorAll<HTMLElement>('.web-link').forEach((a) => a.classList.toggle('on', a.dataset.page === id));
  main.replaceChildren(screens[id]!.root);
  main.scrollTop = 0;
  screens[id]!.enter?.();
}

function openCard(q: { source?: number; accountId?: string }) {
  if (!card) {
    card = playerScreen(ctx, q, { onClose: () => { drawer.hidden = true; }, onChanged: () => { if (page === 'players') screens.players!.enter?.(); }, onOpen: openCard, copy });
    drawer.replaceChildren(card.root);
  } else card.show(q);
  drawer.hidden = false;
  drawer.classList.remove('in');
  void drawer.offsetWidth;
  drawer.classList.add('in');
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden && !document.querySelector('.sbx-veil')) drawer.hidden = true; });

async function refreshBadge() {
  if (!reportBadge || !ctx.perms.has('admin.reports')) return;
  const open = await backend.reports(false).catch(() => []);
  reportBadge.hidden = !open.length;
  reportBadge.textContent = String(open.length);
}

/* =====================================================================================
 * Dashboard
 * ===================================================================================== */

interface Dash {
  version: string; uptimeSeconds: number; players: number; peak: number; memoryMb: number; heapMb: number; cpuPercent: number; load: number[];
  chart: { t: string; n: number }[]; openReports: number | null; activeBans: number; activity: Activity[]; restart: { at: string; in: number; reason: string } | null;
  game: { hour: number; minute: number; weather: string; timeScale: number } | null;
}

const dashEls = { stats: el('div', { class: 'web-stats' }), chart: el('div', { class: 'web-chart' }), online: el('div', { class: 'sbx-list' }), feed: el('div', { class: 'sbx-list' }), restart: el('div') };

function dashboard() {
  const root = el('section', { class: 'sbx-screen web-dash' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Dashboard'), btn('', { icon: 'refresh', kind: 'quiet', title: 'Refresh', onClick: () => void loadDashboard() })),
    dashEls.restart, dashEls.stats,
    el('div', { class: 'web-card' }, el('h3', {}, 'Players, last 24 hours'), dashEls.chart),
    el('div', { class: 'web-cols' },
      el('div', { class: 'web-card' }, el('h3', {}, 'Online now'), dashEls.online),
      el('div', { class: 'web-card' }, el('h3', {}, 'Staff activity'), dashEls.feed)));
  return {
    root,
    activity(a: Activity) { if (page === 'dashboard') { dashEls.feed.querySelector('.sbx-empty')?.remove(); dashEls.feed.prepend(activityLine(a)); while (dashEls.feed.children.length > 15) dashEls.feed.lastElementChild!.remove(); } },
  };
}

function paintOnline(rows: PlayerRow[]) {
  dashEls.online.replaceChildren(...(rows.length ? rows.slice(0, 12).map((p) => {
    const b = el('button', { type: 'button', class: 'sbx-player', 'data-house': p.character?.house ?? 'Unaffiliated' },
      el('span', { class: 'sbx-session' }, String(p.session)), el('span', { class: 'sbx-who' }, el('b', {}, p.character?.name ?? p.nickname), el('small', {}, `${p.nickname} · ${p.ping >= 0 ? `${p.ping}ms` : ''}`)));
    b.addEventListener('click', () => openCard({ source: p.source }));
    return b;
  }) : [el('div', { class: 'sbx-empty' }, 'Nobody is online.')]), ...(rows.length > 12 ? [btn(`All ${rows.length} players`, { kind: 'quiet', onClick: () => go('players') })] : []));
}

async function loadDashboard() {
  const d = await get<Dash>('dashboard').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
  if (!d) return;
  const up = d.uptimeSeconds;
  const stat = (value: string, labelText: string, ic: string, tone = '') => el('div', { class: `web-stat ${tone}` }, icon(ic), el('div', {}, el('b', {}, value), el('small', {}, labelText)));
  dashEls.stats.replaceChildren(
    stat(String(d.players), `online · peak ${d.peak}`, 'users'),
    stat(up >= 86400 ? `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h` : up >= 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m`, 'uptime', 'clock'),
    stat(`${d.memoryMb} MB`, `memory · heap ${d.heapMb} MB`, 'server'),
    stat(`${d.cpuPercent}%`, `CPU · load ${d.load.map((l) => l.toFixed(2)).join(' ')}`, 'gauge'),
    ...(d.openReports !== null ? [stat(String(d.openReports), 'open reports', 'flag', d.openReports ? 'warn' : '')] : []),
    stat(String(d.activeBans), 'bans in force', 'gavel'));
  dashEls.restart.replaceChildren(...(d.restart ? [el('div', { class: 'sbx-callout warn' }, icon('power'), el('span', {}, `Restart ${ago(d.restart.at)} · ${d.restart.reason}`))] : []));
  dashEls.chart.replaceChildren(chart(d.chart));
  dashEls.feed.replaceChildren(...(d.activity.length ? d.activity.map(activityLine) : [el('div', { class: 'sbx-empty' }, 'Quiet so far.')]));
  if (ctx.perms.has('admin.players')) paintOnline(await backend.players().catch(() => []));
  else dashEls.online.replaceChildren(el('div', { class: 'sbx-empty' }, `${d.players} online.`));
}

/** An area chart of players online, drawn as SVG. */
function chart(points: { t: string; n: number }[]): Element {
  if (points.length < 2) return el('div', { class: 'sbx-empty' }, 'The chart fills in as the server runs (a point a minute).');
  const W = 1000, H = 200, P = 24;
  const max = Math.max(4, ...points.map((p) => p.n));
  const t0 = Date.parse(points[0]!.t), t1 = Date.parse(points.at(-1)!.t);
  const x = (t: string) => P + ((Date.parse(t) - t0) / Math.max(1, t1 - t0)) * (W - P * 2);
  const y = (n: number) => H - P - (n / max) * (H - P * 2);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.n).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.at(-1)!.t).toFixed(1)},${H - P} L${P},${H - P} Z`;
  const grid = [0, 0.5, 1].map((f) => { const n = Math.round(max * f); return `<line x1="${P}" x2="${W - P}" y1="${y(n)}" y2="${y(n)}" class="g"/><text x="${P - 6}" y="${y(n) + 4}" class="l" text-anchor="end">${n}</text>`; }).join('');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.innerHTML = `<defs><linearGradient id="fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d4af37" stop-opacity=".35"/><stop offset="1" stop-color="#d4af37" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#fill)"/><path d="${line}" class="ln"/>`;
  const last = points.at(-1)!;
  const wrap = el('div', { class: 'web-chart-wrap' }, svg, el('div', { class: 'web-chart-now' }, `${last.n} now`));
  return wrap;
}

/* =====================================================================================
 * Live console
 * ===================================================================================== */

function consoleScreen() {
  const out = el('div', { class: 'web-console' });
  const input = el('input', { type: 'text', placeholder: 'A Spell-Box console command, e.g. sbadmin players', spellcheck: 'false' }) as HTMLInputElement;
  const cmds = el('div', { class: 'sbx-chips' });
  const past: string[] = [];
  let at = -1;
  let stick = true;
  out.addEventListener('scroll', () => { stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 30; });

  const line = (l: { at: string; level: string; text: string }) => {
    const row = el('div', { class: `ln ${l.level}` }, el('span', { class: 't' }, new Date(l.at).toLocaleTimeString()), el('span', { class: 'x' }, l.text));
    out.append(row);
    while (out.children.length > 1500) out.firstElementChild!.remove();
    if (stick) out.scrollTop = out.scrollHeight;
  };
  const run = async () => {
    const text = input.value.trim();
    if (!text) return;
    past.unshift(text); at = -1;
    input.value = '';
    line({ at: new Date().toISOString(), level: 'cmd', text: `> ${text}` });
    const r = await post<{ ok: boolean; error?: string }>('console', { line: text });
    if (!r.ok) line({ at: new Date().toISOString(), level: 'error', text: r.error ?? 'That failed.' });
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void run();
    if (e.key === 'ArrowUp' && past.length) { at = Math.min(at + 1, past.length - 1); input.value = past[at]!; e.preventDefault(); }
    if (e.key === 'ArrowDown') { at = Math.max(at - 1, -1); input.value = at >= 0 ? past[at]! : ''; e.preventDefault(); }
  });

  const root = el('section', { class: 'sbx-screen web-con' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Live console'), el('small', { class: 'sbx-dim' }, 'Spell-Box log lines as they happen')),
    out, el('div', { class: 'sbx-inline web-con-in' }, el('span', { class: 'prompt' }, '›'), input, btn('Run', { kind: 'gold', onClick: () => void run() })), cmds);
  return {
    root, line: (l: { at: string; level: string; text: string }) => { if (out.isConnected || out.childElementCount) line(l); },
    async load() {
      const r = await get<{ lines: { at: string; level: string; text: string }[]; commands: string[] }>('console').catch(() => null);
      if (!r) return;
      out.replaceChildren();
      stick = true;
      for (const l of r.lines) line(l);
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
  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Staff roles'), btn('Give a role', { kind: 'gold', icon: 'crown', onClick: () => void give() })),
    el('p', { class: 'sbx-hint' }, "Roles and what they allow live in sb-core's config/core.json (permissions.roles). Owners listed there aren't shown here."),
    list, el('h3', {}, 'Roles on this server'), roles);
  let roleNames: string[] = [];

  async function give() {
    const v = await ask('Give a role', [
      { name: 'account', label: 'Who', required: true, placeholder: 'SB-id, username, or session number' },
      { name: 'role', label: 'Role', type: 'select', options: roleNames.map((r) => ({ value: r, label: r })) },
    ], { confirm: 'Give role' });
    if (v && told(await backend.act('role', { account: v.account, role: v.role }))) void load();
  }

  async function load() {
    const r = await get<{ roles: Record<string, string[]>; holders: { accountId: string; role: string; grantedBy: string; at: string; username: string | null }[]; permissions: Record<string, string> }>('staff').catch(() => null);
    if (!r) return;
    roleNames = Object.keys(r.roles);
    list.replaceChildren(...(r.holders.length ? r.holders.map((h) => el('div', { class: 'sbx-line web-holder' },
      el('b', {}, h.username ?? h.accountId), el('code', {}, h.accountId), el('i', { class: 'tag staff sb-ribbon' }, h.role), el('span', { class: 'sbx-dim' }, `by ${h.grantedBy} · ${ago(h.at)}`),
      btn('Remove', { kind: 'quiet', icon: 'close', onClick: async () => {
        if (await confirmIt(`Take ${h.role} from ${h.username ?? h.accountId}?`, 'They lose everything the role allowed, straight away.', 'Take it', true)
          && told(await backend.act('role', { account: h.accountId, role: h.role, remove: true }))) void load();
      } }))) : [el('div', { class: 'sbx-empty' }, 'Nobody holds a role yet.')]));
    roles.replaceChildren(...Object.entries(r.roles).map(([role, perms]) => el('div', { class: 'web-role' },
      el('b', {}, role), el('div', { class: 'web-perms' }, ...perms.map((p) => el('code', { title: r.permissions[p] ?? '' }, p))))));
  }
  return { root, load };
}

// A /panel link pasted into a tab that's already on the login page.
window.addEventListener('hashchange', () => { if (/code=/i.test(location.hash) && document.querySelector('.login')) showLogin(); });

void start().catch((e) => { if (e instanceof SignedOut) showLogin(); else showLogin(String(e?.message ?? e)); });
