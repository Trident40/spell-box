/* sb-admin's in-game page: the staff menu, plus the bits every player can get (announcements,
   staff messages, warnings, the frozen and spectating bars). The client script drives it with
   Web.emit; it answers through callEvent. */

import { el, glyph, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import {
  activityScreen, ago, btn, canGive, closePickers, dialogOpen, giveScreen, historyScreen, icon, playerScreen, playersScreen, reportsScreen, serverScreen, told, toast, listsFrom, type ServerState,
} from '../shared/screens.js';
import type { Backend, Context, Lists, ReportRecord } from '../shared/types.js';

useLocales(locales);

/* =====================================================================================
 * Talking to the client script
 * ===================================================================================== */

let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const call = <T>(name: string, input: Record<string, unknown> = {}): Promise<T> => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(t('admin.ui.timeout'))); }, 15_000);
  pending.set(id, (v) => { clearTimeout(timer); resolve(v as T); });
  send('call', { id, name, input });
});
on('reply', ({ id, result }: { id: number; result: unknown }) => { pending.get(id)?.(result); pending.delete(id); });

const backend: Backend = {
  inGame: true,
  players: (q) => call('players', q),
  details: (q) => call('details', q),
  act: async (action, input) => {
    const r = await call<{ ok: boolean; message?: string; error?: string }>('act', { ...input, action });
    return r && typeof r === 'object' && 'ok' in r ? (r as never) : { ok: false, error: t('admin.ui.timeout') };
  },
  history: (q) => call('history', q),
  reports: (all) => call('reports', { all }),
  activity: (q) => call('activity', q),
  search: (q) => call('search', { q }),
};
const copy = (text: string) => send('copy', { text });

/* =====================================================================================
 * The menu
 * ===================================================================================== */

interface MenuState {
  me: { name: string; source: number; perms: string[]; self: SelfState };
  playersRev: number;
  pageSize?: number;
  server: { version: string; uptimeSeconds: number; players: number; peak: number; restart: { in: number; reason: string } | null };
  reports: number;
  latestReports?: ReportRecord[];
  durations?: string[];
  weather?: string[];
  clock?: ServerState['clock'];
  items?: Context['items'];
  jobs?: Context['jobs'];
  gangs?: Lists['gangs'];
  subjects?: Lists['subjects'];
  spells?: Lists['spells'];
  schoolRoles?: Lists['schoolRoles'];
  npcLooks?: Lists['npcLooks'];
  defaultJob?: string;
  defaultGang?: string;
  features?: Lists['features'];
  web?: boolean;
}
type SelfState = { noclip: boolean; invisible: boolean; god: boolean; ids: boolean; spectating: number | null };
type Toggle = 'noclip' | 'invisible' | 'god' | 'ids';

const menu = document.getElementById('staff')!;
let ctx: Context | null = null;
let state: MenuState | null = null;
let tab = 'home';
let screens: {
  players: ReturnType<typeof playersScreen>;
  history: ReturnType<typeof historyScreen>;
  reports: ReturnType<typeof reportsScreen>;
  server: ReturnType<typeof serverScreen>;
  activity: ReturnType<typeof activityScreen>;
  give: ReturnType<typeof giveScreen>;
} | null = null;
let card: ReturnType<typeof playerScreen> | null = null;
const cardBox = el('aside', { class: 'adm-card' });
const body = el('div', { class: 'adm-body' });
const tabs = el('nav', { class: 'adm-tabs' });
const homeBox = el('section', { class: 'sbx-screen adm-home' });
let poll = 0;

const TABS: [id: string, icon: string, label: string, perm: string | null][] = [
  ['home', 'home', 'admin.menu.tab.home', null],
  ['players', 'users', 'admin.menu.tab.players', 'admin.players'],
  ['give', 'hand', 'admin.menu.tab.give', 'give'],
  ['reports', 'flag', 'admin.menu.tab.reports', 'admin.reports'],
  ['history', 'clock', 'admin.menu.tab.history', 'admin.history'],
  ['activity', 'wand', 'admin.menu.tab.activity', 'admin.history'],
  ['server', 'server', 'admin.menu.tab.server', null],
];
/** The tabs this staff member can open, in order: number keys 1-6 pick from these. */
let visibleTabs: string[] = [];

function build(s: MenuState) {
  const perms = new Set(s.me.perms);
  ctx = {
    backend, perms, durations: s.durations ?? [], weather: s.weather ?? [], ...listsFrom(s), self: s.me.source, pageSize: s.pageSize ?? state?.pageSize ?? 50,
  };
  screens = {
    players: playersScreen(ctx, openCard),
    history: historyScreen(ctx),
    reports: reportsScreen(ctx, openCard),
    server: serverScreen(ctx, () => void refresh()),
    activity: activityScreen(ctx),
    give: giveScreen(ctx, () => void refresh()),
  };
  const shown = TABS.filter(([, , , p]) => !p || (p === 'give' ? canGive(ctx!) : perms.has(p)));
  visibleTabs = shown.map(([id]) => id);
  if (!visibleTabs.includes(tab)) tab = 'home';
  tabs.replaceChildren(...shown.map(([id, ic, key], i) => {
    const b = el('button', { type: 'button', class: `adm-tab${id === tab ? ' on' : ''}`, 'data-tab': id, title: `${t(key)} (${i + 1})` },
      icon(ic), el('span', {}, t(key)), id === 'reports' ? el('i', { class: 'badge sb-seal', hidden: '' }) : null);
    b.addEventListener('click', () => show(id));
    return b;
  }));
  const close = btn('', { icon: 'close', kind: 'quiet', title: t('admin.menu.close'), onClick: () => send('close') });
  menu.replaceChildren(
    el('div', { class: 'adm-panel frame' },
      el('header', { class: 'adm-head' },
        el('div', { class: 'adm-mark' }, glyph('shield', 'ic', true)),
        el('div', { class: 'adm-title' }, el('b', {}, t('admin.menu.title')), el('small', {}, s.me.name)),
        headOnline,
        close),
      tabs, body),
    cardBox);
  cardBox.hidden = true;
  buildHome(s);
  paint(s);
  show(tab);
}

/** The badge, the front page, and whether the player list changed: everything the five-second poll brings. */
const headOnline = el('span', { class: 'adm-online' });
function paint(s: MenuState) {
  state = { ...state, ...s } as MenuState;
  if (!ctx || !screens) return;
  // The poll only carries a counter; the list is fetched (one page) when it moved and the tab is open.
  if (tab === 'players') screens.players.changed(s.playersRev);
  screens.server.set({ restart: s.server.restart, clock: state.clock ?? null });
  const badge = tabs.querySelector('.badge') as HTMLElement | null;
  if (badge) { badge.hidden = !s.reports; badge.textContent = s.reports > 99 ? '99+' : String(s.reports); }
  headOnline.replaceChildren(glyph('flame', 'sb-lamp green'), el('span', {}, String(s.server.players)));
  headOnline.title = t('admin.menu.stat.online');
  paintHome();
}

function show(id: string) {
  tab = id;
  tabs.querySelectorAll<HTMLElement>('.adm-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
  if (!screens) return;
  const pick: Record<string, HTMLElement> = { home: homeBox, players: screens.players.root, reports: screens.reports.root, history: screens.history.root, server: screens.server.root, activity: screens.activity.root, give: screens.give.root };
  body.replaceChildren(pick[id] ?? homeBox);
  body.scrollTop = 0;
  closePickers();
  if (id === 'players') screens.players.load();
  if (id === 'give') screens.give.load();
  if (id === 'reports') screens.reports.load();
  if (id === 'history') screens.history.load();
  if (id === 'activity') void screens.activity.load();
}

function openCard(q: { source?: number; accountId?: string }) {
  if (!ctx) return;
  if (!card) {
    card = playerScreen(ctx, q, { onClose: closeCard, onChanged: () => { void refresh(); if (tab === 'players') screens?.players.load(); }, onOpen: openCard, copy });
    cardBox.replaceChildren(card.root);
  } else card.show(q);
  cardBox.hidden = false;
  cardBox.classList.remove('in');
  void cardBox.offsetWidth;
  cardBox.classList.add('in');
}
function closeCard() { cardBox.hidden = true; }

/** One poll at a time: a slow server shouldn't pile requests up behind each other. */
let refreshing: Promise<void> | null = null;
function refresh(): Promise<void> {
  refreshing ??= (async () => {
    try {
      const s = await call<MenuState>('refresh');
      if (s && 'me' in s && !menu.hidden) paint(s);
    } catch { /* the next tick tries again */ } finally { refreshing = null; }
  })();
  return refreshing;
}

/* ---------- the Main tab ---------- *
 * Built once when the menu opens, then only the numbers, switches and reports are updated, so
 * whatever staff are typing in the teleport or announce boxes survives the poll.
 */

const home = {
  stats: el('div', { class: 'adm-stats' }),
  restart: el('div', { class: 'sbx-callout warn adm-restart', hidden: '' }),
  toggles: el('div', { class: 'adm-toggles' }),
  quick: el('div', { class: 'sbx-btns adm-quick' }),
  reports: el('div', { class: 'adm-reports' }),
  footer: el('p', { class: 'sbx-hint adm-foot' }),
};
const toggleEls = new Map<Toggle, HTMLButtonElement>();
let spectateBtn: HTMLElement | null = null;

const TOGGLES: [Toggle, string, string][] = [
  ['noclip', 'wand', 'admin.noclip'], ['invisible', 'ghost', 'admin.ghost'], ['god', 'shield', 'admin.ghost'], ['ids', 'hash', 'admin.ids'],
];

function buildHome(s: MenuState) {
  const can = (p: string) => !!ctx?.perms.has(p);
  toggleEls.clear();
  home.toggles.replaceChildren(...TOGGLES.filter(([, , perm]) => can(perm)).map(([id, ic]) => {
    const b = el('button', { type: 'button', class: 'adm-toggle', 'aria-pressed': 'false' },
      el('span', { class: 'adm-toggle-ic' }, icon(ic)),
      el('span', { class: 'adm-toggle-text' }, el('b', {}, t(`admin.menu.${id}`)), el('small', {}, t(`admin.menu.${id}.hint`))),
      el('span', { class: 'adm-switch' }, el('i'))) as HTMLButtonElement;
    b.addEventListener('click', () => void flip(id, b));
    toggleEls.set(id, b);
    return b;
  }));

  spectateBtn = btn(t('admin.menu.stopSpectating'), { icon: 'eye', kind: 'gold', onClick: async () => { told(await backend.act('spectate', { target: 'stop' })); void refresh(); } });
  home.quick.replaceChildren(...[
    can('admin.heal') ? btn(t('admin.menu.healMe'), { icon: 'heart', onClick: async () => { told(await backend.act('heal', { target: 'me' })); } }) : null,
    can('admin.teleport') ? btn(t('admin.menu.toMarker'), { icon: 'pin', onClick: () => send('tpm') }) : null,
    can('admin.teleport') ? btn(t('admin.menu.return'), { icon: 'undo', title: t('admin.menu.return.hint'), onClick: async () => { told(await backend.act('return', {})); } }) : null,
    can('admin.getloc') ? btn(t('admin.menu.copyPos'), { icon: 'copy', onClick: () => send('getloc') }) : null,
    s.web ? btn(t('admin.menu.webLink'), { icon: 'link', onClick: async () => { const r = await call<{ ok: boolean; message?: string; error?: string }>('panel'); told(r.ok ? { ok: true, message: t('admin.menu.webLinkCopied') } : r); } }) : null,
    spectateBtn,
  ].filter(Boolean) as HTMLElement[]);

  homeBox.replaceChildren(...([
    home.stats,
    home.restart,
    can('admin.reports') ? el('div', { class: 'sbx-block' }, el('div', { class: 'sbx-row-head' }, el('h3', {}, t('admin.menu.reportsTitle')),
      el('button', { type: 'button', class: 'sbx-link adm-more' }, t('admin.menu.reportsAll'))), home.reports) : null,
    home.toggles.childElementCount ? el('h3', {}, t('admin.menu.you')) : null,
    home.toggles.childElementCount ? home.toggles : null,
    home.quick,
    can('admin.teleport') ? el('div', { class: 'sbx-block' }, el('h3', {}, t('admin.menu.tpTitle')), coordsForm()) : null,
    can('admin.announce') ? el('div', { class: 'sbx-block' }, el('h3', {}, t('admin.menu.announceTitle')), announceForm()) : null,
    home.footer,
  ].filter(Boolean) as Node[]));
  homeBox.querySelector('.adm-more')?.addEventListener('click', () => show('reports'));
}

/** A switch on the Main tab. Locked while the server answers, and set to what the server says. */
async function flip(id: Toggle, b: HTMLButtonElement) {
  if (!state || b.classList.contains('busy')) return;
  const want = !state.me.self[id];
  b.classList.add('busy');
  try {
    const r = await backend.act(id, { on: want });
    if (told(r)) {
      const on = r.ok ? (r.data as { on?: unknown } | undefined)?.on : undefined;
      state.me.self[id] = typeof on === 'boolean' ? on : want;
      paintHome();
      if (id === 'noclip' && state.me.self.noclip) send('close');
    }
  } finally { b.classList.remove('busy'); }
}

const uptime = (up: number) => (up >= 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m`);

function paintHome() {
  if (!ctx || !state) return;
  const s = state;
  const stat = (n: string | number, key: string, ic: string, hot = false) =>
    el('div', { class: `adm-stat${hot ? ' hot' : ''}` }, icon(ic), el('b', {}, String(n)), el('small', {}, t(key)));
  home.stats.replaceChildren(
    stat(s.server.players, 'admin.menu.stat.online', 'users'), stat(s.server.peak, 'admin.menu.stat.peak', 'star'),
    stat(uptime(s.server.uptimeSeconds), 'admin.menu.stat.uptime', 'clock'), stat(s.reports, 'admin.menu.stat.reports', 'flag', s.reports > 0));

  home.restart.hidden = !s.server.restart;
  if (s.server.restart) home.restart.replaceChildren(icon('power'), el('span', {}, t('admin.menu.restart', { minutes: Math.ceil(s.server.restart.in / 60), reason: s.server.restart.reason })));

  for (const [id, b] of toggleEls) {
    const on = s.me.self[id];
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  if (spectateBtn) spectateBtn.hidden = s.me.self.spectating === null;
  home.footer.textContent = t('admin.menu.footer', { version: s.server.version });
  paintReports(s.latestReports ?? []);
}

let reportsSig = '';
function paintReports(list: ReportRecord[]) {
  const sig = JSON.stringify(list.map((r) => [r.ref, r.status, r.handlerName]));
  if (sig === reportsSig && home.reports.childElementCount) return;
  reportsSig = sig;
  if (!list.length) { home.reports.replaceChildren(el('div', { class: 'sbx-empty adm-calm' }, t('admin.menu.reportsNone'))); return; }
  home.reports.replaceChildren(...list.map((r) => {
    const who = r.targetName ? `${r.reporterName} → ${r.targetName}` : r.reporterName;
    const take = r.status === 'open' && ctx?.perms.has('admin.reports')
      ? btn(t('admin.menu.reportTake'), { icon: 'flag', kind: 'quiet', onClick: async () => { if (told(await backend.act('report', { ref: r.ref, status: 'claimed' }))) void refresh(); } })
      : el('small', { class: 'sbx-dim' }, t('admin.menu.reportTaken', { name: r.handlerName ?? '?' }));
    const row = el('div', { class: `adm-report ${r.status}` },
      el('div', { class: 'adm-report-main' },
        el('div', { class: 'adm-report-top' }, el('code', {}, r.ref), el('b', {}, who), el('span', { class: 'sbx-dim' }, ago(r.createdAt))),
        el('div', { class: 'adm-report-msg' }, r.message)),
      take);
    row.querySelector('.adm-report-main')!.addEventListener('click', () => show('reports'));
    return row;
  }));
}

function coordsForm() {
  const x = el('input', { type: 'text', placeholder: t('admin.menu.tpPlaceholder') }) as HTMLInputElement;
  const go = btn(t('admin.menu.tpGo'), { icon: 'pin', onClick: async () => {
    const n = (x.value.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    if (n.length < 3) return toast(t('admin.menu.tpNeed'), false);
    told(await backend.act('tp', { x: n[0], y: n[1], z: n[2], ...(n[3] !== undefined ? { yaw: n[3] } : {}) }));
  } });
  x.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  return el('div', { class: 'sbx-inline' }, x, go);
}

function announceForm() {
  const tx = el('input', { type: 'text', maxlength: '400', placeholder: t('admin.menu.announcePlaceholder') }) as HTMLInputElement;
  let sending = false;
  const go = btn(t('admin.menu.announceSend'), { icon: 'megaphone', onClick: async () => {
    if (sending || !tx.value.trim()) return;
    sending = true; go.disabled = true;
    try { if (told(await backend.act('announce', { text: tx.value }))) tx.value = ''; } finally { sending = false; go.disabled = false; }
  } });
  tx.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  return el('div', { class: 'sbx-inline' }, tx, go);
}

on('menu', (s: MenuState) => {
  if (!s?.me) return;
  menu.hidden = false;
  document.body.classList.add('menu-open');
  build(s);
  clearInterval(poll);
  poll = window.setInterval(() => void refresh(), 5000);
});
on('menu-close', () => {
  menu.hidden = true;
  document.body.classList.remove('menu-open');
  clearInterval(poll);
  cardBox.hidden = true;
  closePickers();
  document.querySelectorAll('.sbx-veil').forEach((v) => v.remove());
});

const typing = (e: KeyboardEvent) => {
  const tg = e.target as HTMLElement | null;
  return !!tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || tg.isContentEditable);
};

window.addEventListener('keydown', (e) => {
  // F7 closes it from inside too: while the page has the keyboard, the game's keybind can't fire.
  if (e.key === 'F7' && !menu.hidden) { e.preventDefault(); send('close'); return; }
  if (menu.hidden || dialogOpen()) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    // In a box: the first Esc leaves the box, the next one closes.
    if (typing(e)) { (e.target as HTMLElement).blur(); return; }
    if (!cardBox.hidden) closeCard(); else send('close');
    return;
  }
  if (typing(e) || e.ctrlKey || e.altKey || e.metaKey) return;
  // 1-6: jump between tabs. "/": find a player.
  if (/^[1-9]$/.test(e.key)) {
    const id = visibleTabs[Number(e.key) - 1];
    if (id) { e.preventDefault(); show(id); }
    return;
  }
  if (e.key === '/' && visibleTabs.includes('players') && screens) {
    e.preventDefault();
    show('players');
    (screens.players.root.querySelector('input[type=search]') as HTMLInputElement | null)?.focus();
  }
});

// A new report while the menu is open: the badge and the front page catch up straight away.
on('notice', (n: { kind?: string }) => {
  if (n?.kind !== 'report' || menu.hidden) return;
  void refresh();
  if (tab === 'reports') screens?.reports.load();
});

/* =====================================================================================
 * For everyone: notices, warnings, frozen, spectating
 * ===================================================================================== */

const notices = document.getElementById('notices')!;
const ICON_FOR: Record<string, string> = { announce: 'megaphone', dm: 'mail', restart: 'power', report: 'flag', info: 'shield' };

on('notice', (n: { kind: string; title?: string; text?: string; key?: string; by?: string; seconds?: number }) => {
  // The client script sends its own lines as a key, so they come out in the player's language.
  const text = n?.key ? t(n.key) : n?.text;
  if (!text) return;
  // The same line twice in a row (a double click, a key held down) just restarts the one on screen.
  const same = Array.from(notices.children).find((c) => !c.classList.contains('out') && (c as HTMLElement).dataset.text === `${n.kind}|${text}`) as HTMLElement | undefined;
  same?.remove();
  const card = el('div', { class: `notice ${n.kind}`, 'data-text': `${n.kind}|${text}` },
    el('div', { class: 'notice-ic' }, icon(ICON_FOR[n.kind] ?? 'shield')),
    el('div', { class: 'notice-body' },
      n.title ? el('div', { class: 'notice-title' }, n.title, n.by ? el('span', {}, ` · ${n.by}`) : null) : null,
      el('div', { class: 'notice-text' }, text)),
    el('div', { class: 'notice-bar' }));
  const ms = Math.max(3, Math.min(n.seconds ?? 8, 120)) * 1000;
  (card.querySelector('.notice-bar') as HTMLElement).style.animationDuration = `${ms}ms`;
  notices.append(card);
  while (notices.children.length > 3) notices.firstElementChild!.remove();
  setTimeout(() => { card.classList.add('out'); setTimeout(() => card.remove(), 400); }, ms);
});

const warnBox = document.getElementById('warn')!;
const warnQueue: { ref: string; reason: string; by: string; at: string; hold: number }[] = [];

let warnTimer = 0;
function nextWarn() {
  clearInterval(warnTimer);
  const w = warnQueue[0];
  if (!w) { warnBox.hidden = true; send('warn-done'); return; }
  let left = Math.max(0, w.hold);
  const ack = el('button', { type: 'button', class: 'warn-ack' }) as HTMLButtonElement;
  const paintAck = () => { ack.disabled = left > 0; ack.textContent = left > 0 ? t('admin.warn.wait', { seconds: left }) : t('admin.warn.ack'); };
  paintAck();
  warnTimer = window.setInterval(() => { left--; paintAck(); if (left <= 0) clearInterval(warnTimer); }, 1000);
  ack.addEventListener('click', () => {
    if (left > 0) return;
    send('ack', { ref: w.ref });
    warnQueue.shift();
    warnBox.classList.add('out');
    setTimeout(() => { warnBox.classList.remove('out'); nextWarn(); }, 350);
  });
  warnBox.replaceChildren(el('div', { class: 'warn-card' },
    el('div', { class: 'warn-sigil' }, glyph('alert', 'ic', true)),
    el('h1', {}, t('admin.warn.title')),
    el('p', { class: 'warn-reason' }, w.reason),
    el('div', { class: 'warn-by' }, t('admin.warn.by', { staff: w.by, date: new Date(w.at).toLocaleString() })),
    el('div', { class: 'warn-note' }, t('admin.warn.note'), el('code', {}, w.ref)),
    ack));
  warnBox.hidden = false;
}

on('warn', (w: { ref: string; reason: string; by: string; at: string; hold: number }) => {
  if (!w?.ref || warnQueue.some((x) => x.ref === w.ref)) return;
  warnQueue.push(w);
  if (warnQueue.length === 1) nextWarn();
});

const frozenBox = document.getElementById('frozen')!;
on('frozen', ({ on: isOn, text }: { on: boolean; text: string }) => {
  frozenBox.hidden = !isOn;
  frozenBox.replaceChildren(icon('snow'), el('span', {}, text));
  if (!isOn && text) toastPlayer(text);
});
const toastPlayer = (text: string) => {
  const card = el('div', { class: 'notice info' }, el('div', { class: 'notice-ic' }, icon('shield')), el('div', { class: 'notice-body' }, el('div', { class: 'notice-text' }, text)), el('div', { class: 'notice-bar' }));
  (card.querySelector('.notice-bar') as HTMLElement).style.animationDuration = '4000ms';
  notices.append(card);
  setTimeout(() => { card.classList.add('out'); setTimeout(() => card.remove(), 400); }, 4000);
};

const specBox = document.getElementById('spectate')!;
on('spectate', ({ on: isOn, label }: { on: boolean; label?: string }) => {
  specBox.hidden = !isOn;
  if (isOn) specBox.replaceChildren(icon('eye'), el('span', {}, t('admin.spectate.watching'), ' ', el('b', {}, label ?? '')), el('kbd', {}, 'Backspace'), el('span', { class: 'dim' }, t('admin.spectate.stop')));
});

// Text that changes with the language (the warning screen is the only long-lived bit).
onLanguage(() => {
  if (!warnBox.hidden && warnQueue.length) nextWarn();
  // The menu's own words: build it again in the new language, keeping the tab.
  if (!menu.hidden && state) build(state);
});

// Tell the client script we're listening; until then everything it sends is held back.
send('ready');
