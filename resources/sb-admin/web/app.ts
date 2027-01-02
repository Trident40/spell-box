/* The web panel: the same staff screens as the in-game menu, plus a dashboard, the live console
   and staff roles. Served by sb-admin itself; it talks to /api/* on the same address and keeps
   one live stream (/api/stream) open for players, reports, staff activity, log lines and the
   dashboard numbers, so nothing on the page has to poll. */

import { el, glyph, language, t, useLocales } from '@spellbox/ui-kit';
import { LANGUAGES, matchLanguage } from '@spellbox/sdk/i18n';
import { locales } from '../locales/index.js';
import {
  activityLine, activityScreen, ago, ask, btn, canGive, confirmIt, dialogOpen, giveScreen, historyScreen, icon, playerScreen, playersScreen, reportsScreen, serverScreen, toast, told, listsFrom,
} from '../shared/screens.js';
import type { Activity, Backend, Context, Lists, PlayerPage, PlayerRow, ReportRecord } from '../shared/types.js';

/* =====================================================================================
 * Language: the panel runs in an ordinary browser, so it picks its own. What you chose last
 * time wins, then the browser's language, then the server's default.
 * ===================================================================================== */

useLocales(locales);
const tw = (key: string, vars?: Record<string, string | number>) => t(`admin.web.${key}`, vars);
function permissionTitle(id: string, fallback = '') {
  const key = 'admin.perm.' + id.slice('admin.'.length);
  const title = t(key);
  return id.startsWith('admin.') && title !== key ? title : fallback;
}

const LANG_KEY = 'sbadmin.lang';
let offered: { code: string; native: string }[] = Object.keys(locales).map((code) => ({ code, native: LANGUAGES[code]?.native ?? code }));
let serverLanguage = 'en';

/** ui-kit takes its language from sb-core in game; here we hand it over ourselves. */
function applyLanguage(code: string) {
  window.dispatchEvent(new CustomEvent('sb:lang', { detail: { lang: code, fallback: 'en', available: offered.map((l) => l.code), choose: true, overrides: {} } }));
  document.documentElement.lang = code;
}
function pickLanguage(): string {
  const codes = offered.map((l) => l.code);
  let saved: string | null = null;
  try { saved = localStorage.getItem(LANG_KEY); } catch { /* private mode */ }
  if (saved && codes.includes(saved)) return saved;
  return matchLanguage(Array.from(navigator.languages ?? [navigator.language]), codes) ?? (codes.includes(serverLanguage) ? serverLanguage : 'en');
}
/** The picker: a plain select, so it works with a keyboard and a screen reader. `after` redraws the page. */
function languagePicker(after: () => void): HTMLElement {
  const sel = el('select', { class: 'web-lang', 'aria-label': tw('language'), title: tw('language') },
    ...offered.map((l) => el('option', { value: l.code }, l.native))) as HTMLSelectElement;
  sel.value = language();
  sel.addEventListener('change', () => {
    try { localStorage.setItem(LANG_KEY, sel.value); } catch { /* private mode */ }
    applyLanguage(sel.value);
    after();
  });
  return el('label', { class: 'web-lang-wrap' }, icon('globe'), sel);
}
applyLanguage(pickLanguage());
/** Asks the server which languages it offers and which is its own (works signed out). */
const hello = fetch('/api/hello', { credentials: 'same-origin' }).then((r) => r.json()).then((h: { language?: string; languages?: { code: string; native: string }[] }) => {
  if (Array.isArray(h.languages) && h.languages.length) offered = h.languages.filter((l) => l.code in locales);
  if (typeof h.language === 'string') serverLanguage = h.language;
  applyLanguage(pickLanguage());
}).catch(() => { /* the bundled list will do */ });

/* =====================================================================================
 * The API
 * ===================================================================================== */

class SignedOut extends Error {}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api/${path}`, { credentials: 'same-origin', headers: { 'X-Spellbox-Lang': language() } });
  if (r.status === 401) throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !('ok' in body)) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body as T;
}

async function post<T>(path: string, data: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Spellbox': '1', 'X-Spellbox-Lang': language() }, body: JSON.stringify(data) });
  } catch {
    return { ok: false, error: tw('unreachable') } as T;
  }
  if (r.status === 401 && path !== 'login') throw new SignedOut();
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !('ok' in body)) return { ok: false, error: body.error ?? tw('status', { status: r.status }) } as T;
  return body as T;
}

const qs = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== false).map(([k, v]) => `${k}=${encodeURIComponent(String(v === true ? 1 : v))}`).join('&');

const backend: Backend = {
  inGame: false,
  players: (q) => get<PlayerPage>(`players?${qs({ q: q.search, offset: q.offset, limit: q.limit })}`),
  details: (q) => get(`player?${q.source !== undefined ? `source=${q.source}` : `account=${encodeURIComponent(q.accountId ?? '')}`}`),
  act: (action, input) => post('act', { ...input, action }),
  history: (q) => get(`history?${qs({ kind: q.kind, q: q.search, active: q.active, offset: q.offset })}`),
  reports: (all) => get(`reports?${all ? 'all=1' : ''}`),
  activity: (q) => get(`activity?${qs({ q: q.search, via: q.via, offset: q.offset })}`),
  search: (q) => get(`search?q=${encodeURIComponent(q)}`),
};

const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => { /* not allowed */ }); };

window.addEventListener('unhandledrejection', (e) => {
  if (e.reason instanceof SignedOut) { e.preventDefault(); showLogin(tw('signedOutNote')); }
});

/* =====================================================================================
 * Signing in
 * ===================================================================================== */

const app = document.getElementById('app')!;

/** Keeps a code typed or pasted in the XXXX-XXXX-XXXX shape. */
const shapeCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12).replace(/(.{4})(?=.)/g, '$1-');

/** The login card's hint, with /panel and sbadmin web set as keys wherever the sentence puts them. */
function helpLine(): (Node | string)[] {
  const out: (Node | string)[] = [];
  for (const part of tw('help').split(/(\{panel\}|\{console\})/)) {
    if (part === '{panel}') out.push(el('kbd', {}, '/panel'));
    else if (part === '{console}') out.push(el('code', {}, 'sbadmin web'));
    else if (part) out.push(part);
  }
  return out;
}

function showLogin(message = '') {
  live.stop();
  document.title = tw('title');
  // Whoever signs in next gets fresh screens (their permissions may differ).
  card = null;
  order = [];
  drawer.hidden = true;
  document.body.classList.remove('drawer-open');
  const code = el('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX', maxlength: '20', autocomplete: 'one-time-code', spellcheck: 'false', autocapitalize: 'characters', 'aria-label': tw('code') }) as HTMLInputElement;
  const err = el('div', { class: 'sbx-err', role: 'alert' }, message);
  const go = btn(tw('signIn'), { kind: 'gold' });
  go.type = 'submit';
  code.addEventListener('input', () => {
    const at = code.selectionStart === code.value.length;
    code.value = shapeCode(code.value);
    if (at) code.setSelectionRange(code.value.length, code.value.length);
    err.textContent = '';
  });
  const form = el('form', { class: 'login-card frame' },
    el('div', { class: 'login-mark' }, glyph('shield', 'ic', true)),
    el('h1', {}, 'Spell-Box'), el('div', { class: 'login-sub' }, tw('sub')),
    el('label', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, tw('code')), code),
    err, go,
    el('p', { class: 'login-help' }, ...helpLine()),
    languagePicker(() => showLogin()));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (code.value.replace(/-/g, '').length < 12) { err.textContent = tw('codeShape'); code.focus(); return; }
    go.disabled = true;
    form.classList.add('busy');
    const label = go.querySelector('span');
    if (label) label.textContent = tw('signingIn');
    const r = await post<{ ok?: boolean; error?: string }>('login', { code: code.value });
    go.disabled = false;
    form.classList.remove('busy');
    if (label) label.textContent = tw('signIn');
    if (r.ok) void start();
    else { err.textContent = r.error ?? t('admin.ui.failed'); form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake'); code.select(); }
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
  const dot = el('div', { class: 'web-live', 'data-state': 'off', role: 'status', title: tw('live.title') }, el('i'), el('span', {}, ''));
  const api = {
    state: 'off' as LiveState,
    dot,
    set(state: LiveState) { api.state = state; dot.dataset.state = state; dot.lastElementChild!.textContent = tw(`live.${state}`); dot.title = tw('live.title'); },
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
        get('me').then(() => open()).catch((e) => { if (e instanceof SignedOut) showLogin(tw('sessionEnded')); else open(); });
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

interface Me extends Partial<Lists> { name: string; accountId: string; console: boolean; online: boolean; perms: string[]; expires?: string; server: { version: string; durations: string[]; weather: string[]; pageSize?: number } }

let ctx: Context;
let page = 'dashboard';
const main = el('main', { class: 'web-main', id: 'main', tabindex: '-1' });
const drawer = el('aside', { class: 'web-drawer' });
const nav = el('nav', { class: 'web-nav' });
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
  ctx = { backend, perms, durations: me.server.durations, weather: me.server.weather, pageSize: me.server.pageSize ?? 50, ...listsFrom(me), ...(me.online ? { self: -1 } : {}) };

  const players = playersScreen(ctx, openCard);
  const history = historyScreen(ctx);
  const reports = reportsScreen(ctx, openCard);
  const server = serverScreen(ctx, () => screens.server?.enter?.());
  const activity = activityScreen(ctx);
  const give = giveScreen(ctx, () => {});
  const dash = dashboard();
  const con = consoleScreen();
  const staff = staffScreen();

  screens = {
    dashboard: { root: dash.root, enter: () => void dash.load() },
    players: { root: players.root, enter: () => players.load() },
    give: { root: give.root, enter: () => give.load() },
    reports: { root: reports.root, enter: () => reports.load() },
    history: { root: history.root, enter: () => history.load() },
    console: { root: con.root, enter: () => void con.load() },
    activity: { root: activity.root, enter: () => void activity.load() },
    staff: { root: staff.root, enter: () => void staff.load() },
    server: { root: server.root, enter: () => void get<Dash>('dashboard?points=2').then((d) => server.set({ restart: d.restart ? { in: d.restart.in, reason: d.restart.reason } : null, clock: d.game })).catch(() => {}) },
  };
  const items: [string, string, string, string | null][] = [
    ['dashboard', 'gauge', tw('nav.dashboard'), null],
    ['players', 'users', t('admin.menu.tab.players'), 'admin.players'],
    ['give', 'hand', t('admin.menu.tab.give'), 'give'],
    ['reports', 'flag', t('admin.menu.tab.reports'), 'admin.reports'],
    ['history', 'clock', t('admin.menu.tab.history'), 'admin.history'],
    ['console', 'terminal', tw('nav.console'), 'admin.console'],
    ['activity', 'wand', t('admin.ui.log.title'), 'admin.history'],
    ['staff', 'crown', tw('nav.staff'), 'admin.roles'],
    ['server', 'server', t('admin.menu.tab.server'), null],
  ];
  const shown = items.filter(([, , , p]) => !p || (p === 'give' ? canGive(ctx!) : perms.has(p)));
  order = shown.map(([id]) => id);
  nav.replaceChildren(...shown.map(([id, ic, label], i) => {
    const a = el('button', { type: 'button', class: 'web-link', 'data-page': id, title: `${label} (Alt+${i + 1})` }, icon(ic), el('span', {}, label), id === 'reports' ? el('i', { class: 'badge sb-seal', hidden: '' }) : null);
    a.addEventListener('click', () => go(id));
    return a;
  }));
  reportBadge = nav.querySelector('.badge');

  const logout = btn('', { icon: 'logout', kind: 'quiet', title: tw('signOut'), onClick: async () => { await post('logout', {}).catch(() => {}); showLogin(tw('signedOut')); } });
  app.replaceChildren(el('div', { class: 'web-app' },
    el('a', { class: 'web-skip', href: '#main' }, tw('skip')),
    el('aside', { class: 'web-side' },
      el('div', { class: 'web-brand' }, el('div', { class: 'adm-mark' }, icon('shield')), el('div', {}, el('b', {}, 'Spell-Box'), el('small', {}, tw('sub'))), live.dot),
      nav,
      el('div', { class: 'web-me' }, el('div', { class: 'web-avatar' }, (me.name.trim()[0] ?? '?').toUpperCase()), el('div', {}, el('b', {}, me.name), el('small', {}, me.console ? tw('console') : `${me.accountId}${me.online ? ` · ${tw('inGame')}` : ''}`)), logout),
      languagePicker(() => { live.stop(); void start(); }),
      el('div', { class: 'web-ver' }, `Spell-Box ${me.server.version}`, el('span', { class: 'web-keys' }, el('kbd', {}, '/'), ` ${t('admin.ui.search')}`))),
    main, scrim, drawer));
  drawer.hidden = true;

  // Everything live arrives on the one stream.
  let reconnected = 0;
  live.start({
    // After a drop, catch up on whatever was missed while the stream was down.
    hello: () => { if (!reconnected++) return; void refreshBadge(); screens[page]?.enter?.(); },
    // The stream only says the list changed; whichever page is on screen fetches what it shows.
    players: (p: { online: number; rev: number }) => {
      if (page === 'players') players.changed(p.rev);
      if (page === 'dashboard') dash.online(p.online);
    },
    activity: (a: Activity) => { activity.prepend(a); dash.activity(a); },
    report: (r: ReportRecord) => {
      if (r.status === 'open' && !r.handlerId) toast(tw('newReport', { ref: r.ref, name: r.reporterName, message: r.message.slice(0, 80) }));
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
  document.title = n ? `(${n}) ${tw('title')}` : tw('title');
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

  for (const k of Object.keys(dashTiles) as (keyof typeof dashTiles)[]) delete dashTiles[k];
  dashTiles.players = tile('users', t('admin.menu.stat.online'));
  dashTiles.uptime = tile('clock', t('admin.menu.stat.uptime'));
  dashTiles.memory = tile('server', tw('dash.memory'));
  dashTiles.cpu = tile('gauge', 'CPU');
  if (ctx.perms.has('admin.reports')) dashTiles.reports = tile('flag', t('admin.menu.stat.reports'));
  dashTiles.bans = tile('gavel', t('admin.ui.history.active'));
  stats.replaceChildren(...Object.values(dashTiles).map((t) => t!.root));
  chartBox.replaceChildren(el('div', { class: 'web-skel', style: 'height:200px' }));

  const paintRestart = () => restart.replaceChildren(...(restartAt ? [el('div', { class: 'sbx-callout warn' }, icon('power'), el('span', {}, `${t('admin.ui.server.restart')} ${ago(restartAt.at)} · ${restartAt.reason}`))] : []));
  const paintStats = (s: Omit<LiveStats, 'last'>) => {
    dashTiles.players!.set(String(s.players), '', `${t('admin.menu.stat.online')} · ${t('admin.menu.stat.peak')} ${s.peak}`);
    dashTiles.uptime!.set(uptime(s.uptimeSeconds));
    dashTiles.memory!.set(`${s.memoryMb} MB`, s.memoryMb > 4096 ? 'warn' : '', `${tw('dash.memory')} · heap ${s.heapMb} MB`);
    dashTiles.cpu!.set(`${s.cpuPercent}%`, s.cpuPercent >= 90 ? 'bad' : s.cpuPercent >= 60 ? 'warn' : '', `CPU · ${tw('dash.load')} ${s.load.map((l) => l.toFixed(2)).join(' ')}`);
    dashTiles.bans!.set(String(s.activeBans));
  };

  const root = el('section', { class: 'sbx-screen web-dash' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, tw('nav.dashboard')), status, btn('', { icon: 'refresh', kind: 'quiet', title: tw('refresh'), onClick: () => void load() })),
    restart, stats,
    el('div', { class: 'web-card' }, el('h3', {}, tw('dash.chart')), chartBox),
    el('div', { class: 'web-cols' },
      el('div', { class: 'web-card' }, el('h3', {}, t('admin.ui.players.online'), onlineCount), online),
      el('div', { class: 'web-card' }, el('h3', {}, t('admin.ui.log.title')), feed)));

  function paintOnline(rows: PlayerRow[], total: number) {
    onlineCount.textContent = String(total);
    online.replaceChildren(...(rows.length ? rows.slice(0, 12).map((p) => {
      const b = el('button', { type: 'button', class: 'sbx-player', 'data-house': p.character?.house ?? 'Unaffiliated' },
        el('span', { class: 'sbx-session' }, String(p.session)), el('span', { class: 'sbx-who' }, el('b', {}, p.character?.name ?? p.nickname), el('small', {}, [p.nickname, p.ping >= 0 ? `${p.ping}ms` : ''].filter(Boolean).join(' · '))));
      b.addEventListener('click', () => openCard({ source: p.source }));
      return b;
    }) : [el('div', { class: 'sbx-empty' }, t('admin.ui.players.none'))]), ...(total > rows.length ? [btn(tw('dash.all', { count: total }), { kind: 'quiet', onClick: () => go('players') })] : []));
  }
  /** The first dozen players, asked for at most every few seconds however often the list changes. */
  let onlineAt = 0;
  let onlineTimer: ReturnType<typeof setTimeout> | null = null;
  const loadOnline = () => {
    onlineAt = Date.now();
    void backend.players({ limit: 12 }).then((p) => paintOnline(p.rows, p.online)).catch(() => {});
  };

  async function load() {
    if (loading) return;
    loading = true;
    root.classList.add('busy');
    try {
      const d = await get<Dash>('dashboard?points=360').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
      if (!d) {
        status.replaceChildren(el('span', { class: 'sbx-err' }, `${t('admin.ui.loadFailed')} `), btn(tw('retry'), { kind: 'quiet', onClick: () => void load() }));
        return;
      }
      status.replaceChildren();
      paintStats(d);
      if (d.openReports !== null) setBadge(d.openReports);
      restartAt = d.restart ? { at: d.restart.at, reason: d.restart.reason } : null;
      paintRestart();
      points = d.chart;
      chartBox.replaceChildren(chart(points));
      feed.replaceChildren(...(d.activity.length ? d.activity.map(activityLine) : [el('div', { class: 'sbx-empty' }, t('admin.ui.log.quiet'))]));
      if (ctx.perms.has('admin.players')) loadOnline();
      else { onlineCount.textContent = String(d.players); online.replaceChildren(); }
    } finally {
      loading = false;
      root.classList.remove('busy');
    }
  }

  return {
    root, load,
    online(n: number) {
      onlineCount.textContent = String(n);
      if (!ctx.perms.has('admin.players') || onlineTimer) return;
      const wait = Math.max(0, 5_000 - (Date.now() - onlineAt));
      onlineTimer = setTimeout(() => { onlineTimer = null; if (page === 'dashboard') loadOnline(); }, wait);
    },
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
  if (points.length < 2) return el('div', { class: 'sbx-empty' }, tw('dash.chartEmpty'));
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
  svg.setAttribute('aria-label', `${tw('dash.chart')}: ${points.at(-1)!.n}, ${t('admin.menu.stat.peak')} ${max}`);
  svg.innerHTML = `<defs><linearGradient id="web-chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#d4af37" stop-opacity=".35"/><stop offset="1" stop-color="#d4af37" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${area}" fill="url(#web-chart-fill)"/><path d="${line}" class="ln"/>`;

  // Labels are HTML on top, so they don't stretch with the SVG.
  const hhmm = (at: number) => new Date(at).toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' });
  const yLabels = [0, 0.5, 1].map((f) => { const n = Math.round(max * f); return el('span', { class: 'web-chart-y', style: `top:${(y(n) / H) * 100}%` }, String(n)); });
  const xLabels = [0, 0.25, 0.5, 0.75, 1].map((f) => el('span', { class: 'web-chart-x', style: `left:${((P + f * (W - P * 2)) / W) * 100}%` }, hhmm(t0 + f * (t1 - t0))));
  const guide = el('div', { class: 'web-chart-guide', hidden: '' });
  const dot = el('div', { class: 'web-chart-dot', hidden: '' });
  const tip = el('div', { class: 'web-chart-tip', hidden: '' });
  const last = points.at(-1)!;
  const plot = el('div', { class: 'web-chart-plot' }, svg, ...yLabels, guide, dot, tip);
  const wrap = el('div', { class: 'web-chart-wrap' }, plot, el('div', { class: 'web-chart-axis' }, ...xLabels), el('div', { class: 'web-chart-now' }, `${last.n} ${t('admin.menu.stat.online')}`));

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
    tip.textContent = `${points[i]!.n} ${t('admin.menu.stat.online')} · ${hhmm(times[i]!)}`;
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
  const input = el('input', { type: 'text', placeholder: tw('con.placeholder'), spellcheck: 'false', autocomplete: 'off', 'aria-label': tw('nav.console') }) as HTMLInputElement;
  const find = el('input', { type: 'search', placeholder: tw('con.filter'), class: 'web-con-find', 'aria-label': tw('con.filter') }) as HTMLInputElement;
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
    else { unseen += batch.length; newer.hidden = false; newer.textContent = `↓ ${tw('con.newLines', { count: unseen })}`; }
    count();
  };
  const add = (lines: LogLine[]) => {
    queue.push(...lines);
    if (queue.length > MAX_LINES * 2) queue = queue.slice(-MAX_LINES);
    // rAF doesn't run in a hidden tab; the queue is capped, and drains when the tab comes back.
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const count = () => { shownCount.textContent = tw('con.lines', { count: out.childElementCount }); };

  const filterRows = () => {
    needle = find.value.trim().toLowerCase();
    for (const r of Array.from(out.children)) (r as HTMLElement).hidden = !matches(r);
  };
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  find.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(filterRows, 120); });

  const levels = el('div', { class: 'web-seg', role: 'group', 'aria-label': t('admin.ui.all') }, ...([['all', t('admin.ui.all')], ['warn', tw('con.warnings')], ['error', tw('con.errors')]] as const).map(([v, label]) => {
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
    if (!r.ok) add([{ at: new Date().toISOString(), level: 'error', text: r.error ?? t('admin.ui.failed') }]);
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
      toast(hits.join(', '));
    }
  });

  const clear = btn('', { icon: 'close', kind: 'quiet', title: tw('con.clear'), onClick: () => { queue = []; out.replaceChildren(); count(); jump(); } });
  const root = el('section', { class: 'sbx-screen web-con' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, tw('nav.console')), el('small', { class: 'sbx-dim' }, tw('con.sub'))),
    el('p', { class: 'sbx-hint' }, tw('con.warning')),
    el('div', { class: 'web-con-bar' }, levels, find, shownCount, clear),
    el('div', { class: 'web-con-out' }, out, newer),
    el('div', { class: 'sbx-inline web-con-in' }, el('span', { class: 'prompt' }, '›'), input, btn(tw('con.run'), { kind: 'gold', onClick: () => void run() })), cmds);
  return {
    root,
    lines(lines: LogLine[]) { if (loaded) add(lines); },
    async load() {
      const r = await get<{ lines: LogLine[]; commands: string[] }>('console').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
      if (!r) { out.replaceChildren(el('div', { class: 'sbx-empty' }, t('admin.ui.loadFailed'))); return; }
      queue = [];
      out.replaceChildren();
      stick = true;
      loaded = true;
      add(r.lines);
      commands = r.commands;
      cmds.replaceChildren(...r.commands.map((c) => { const b = el('button', { type: 'button', class: 'sbx-chip' }, c); b.addEventListener('click', () => { input.value = `${c} `; input.focus(); }); return b; }));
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
  const filter = el('input', { type: 'search', placeholder: tw('staff.filter'), class: 'sbx-search' }) as HTMLInputElement;
  const count = el('span', { class: 'sbx-count' });
  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, tw('nav.staff')), count, btn(tw('staff.give'), { kind: 'gold', icon: 'crown', onClick: () => void give() })),
    el('p', { class: 'sbx-hint' }, tw('staff.hint')),
    filter, list, el('h3', {}, tw('staff.roles')), roles);
  let roleNames: string[] = [];
  let holders: { accountId: string; role: string; grantedBy: string; at: string; username: string | null }[] = [];

  async function give() {
    const v = await ask(tw('staff.give'), [
      { name: 'account', label: tw('staff.who'), required: true, placeholder: tw('staff.whoHint') },
      { name: 'role', label: t('admin.ui.c.role'), type: 'select', options: roleNames.map((r) => ({ value: r, label: r })) },
    ], { confirm: tw('staff.give') });
    if (v && told(await backend.act('role', { account: v.account, role: v.role }))) void load();
  }

  function paint() {
    const q = filter.value.trim().toLowerCase();
    const shown = holders.filter((h) => !q || [h.username, h.accountId, h.role].some((v) => v?.toLowerCase().includes(q)));
    count.textContent = String(holders.length);
    list.replaceChildren(...(shown.length ? shown.map((h) => el('div', { class: 'sbx-line web-holder' },
      el('b', {}, h.username ?? h.accountId), el('code', {}, h.accountId), el('i', { class: 'tag staff sb-ribbon' }, h.role), el('span', { class: 'sbx-dim' }, `${t('admin.ui.by', { name: h.grantedBy })} · ${ago(h.at)}`),
      btn(t('admin.ui.remove'), { kind: 'quiet', icon: 'close', onClick: async () => {
        if (await confirmIt(tw('staff.takeTitle', { role: h.role, name: h.username ?? h.accountId }), tw('staff.takeText'), t('admin.ui.remove'), true)
          && told(await backend.act('role', { account: h.accountId, role: h.role, remove: true }))) void load();
      } }))) : [el('div', { class: 'sbx-empty' }, holders.length ? t('admin.ui.players.noMatch') : tw('staff.none'))]));
  }
  filter.addEventListener('input', paint);

  async function load() {
    const r = await get<{ roles: Record<string, string[]>; holders: typeof holders; permissions: Record<string, string> }>('staff').catch((e) => { if (e instanceof SignedOut) throw e; return null; });
    if (!r) { list.replaceChildren(el('div', { class: 'sbx-empty' }, t('admin.ui.loadFailed'))); return; }
    roleNames = Object.keys(r.roles);
    holders = r.holders;
    paint();
    roles.replaceChildren(...Object.entries(r.roles).map(([role, perms]) => el('div', { class: 'web-role' },
      el('b', {}, role), el('div', { class: 'web-perms' }, ...perms.map((p) => el('code', { title: permissionTitle(p, r.permissions[p]) }, p))))));
  }
  return { root, load };
}

// A /panel link pasted into a tab that's already open: sign in with it (or again, as whoever it belongs to).
window.addEventListener('hashchange', () => { if (/code=/i.test(location.hash)) showLogin(); });

void hello.then(() => start()).catch((e) => { if (e instanceof SignedOut) showLogin(); else showLogin(String(e?.message ?? e)); });
