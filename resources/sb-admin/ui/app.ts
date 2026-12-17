/* sb-admin's in-game page: the staff menu, plus the bits every player can get (announcements,
   staff messages, warnings, the frozen and spectating bars). The client script drives it with
   Web.emit; it answers through callEvent. */

import { el, glyph, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import {
  activityScreen, btn, dialogOpen, historyScreen, icon, playerScreen, playersScreen, reportsScreen, serverScreen, told, toast, listsFrom, type ServerState,
} from '../shared/screens.js';
import type { Backend, Context, Lists, PlayerRow } from '../shared/types.js';

useLocales(locales);

/* =====================================================================================
 * Talking to the client script
 * ===================================================================================== */

let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const call = <T>(name: string, input: Record<string, unknown> = {}): Promise<T> => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('The server took too long to answer.')); }, 15_000);
  pending.set(id, (v) => { clearTimeout(timer); resolve(v as T); });
  send('call', { id, name, input });
});
on('reply', ({ id, result }: { id: number; result: unknown }) => { pending.get(id)?.(result); pending.delete(id); });

const backend: Backend = {
  inGame: true,
  players: async () => (await call<{ players: PlayerRow[] }>('refresh')).players ?? [],
  details: (q) => call('details', q),
  act: async (action, input) => {
    const r = await call<{ ok: boolean; message?: string; error?: string }>('act', { ...input, action });
    return r && typeof r === 'object' && 'ok' in r ? (r as never) : { ok: false, error: 'No answer.' };
  },
  history: (q) => call('history', q),
  reports: (all) => call('reports', { all }),
  activity: () => call('activity'),
  search: (q) => call('search', { q }),
};
const copy = (text: string) => send('copy', { text });

/* =====================================================================================
 * The menu
 * ===================================================================================== */

interface MenuState {
  me: { name: string; source: number; perms: string[]; self: { noclip: boolean; invisible: boolean; god: boolean; ids: boolean; spectating: number | null } };
  players: PlayerRow[];
  server: { version: string; uptimeSeconds: number; players: number; peak: number; restart: { in: number; reason: string } | null };
  reports: number;
  durations?: string[];
  weather?: string[];
  clock?: ServerState['clock'];
  items?: Context['items'];
  jobs?: Context['jobs'];
  gangs?: Lists['gangs'];
  subjects?: Lists['subjects'];
  spells?: Lists['spells'];
  schoolRoles?: Lists['schoolRoles'];
  defaultJob?: string;
  defaultGang?: string;
  features?: Lists['features'];
  web?: boolean;
}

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
} | null = null;
let card: ReturnType<typeof playerScreen> | null = null;
const cardBox = el('aside', { class: 'adm-card' });
const body = el('div', { class: 'adm-body' });
const tabs = el('nav', { class: 'adm-tabs' });
const homeBox = el('section', { class: 'sbx-screen adm-home' });
let poll = 0;

const TABS: [string, string, string, string | null][] = [
  ['home', 'home', 'Main', null],
  ['players', 'users', 'Players', 'admin.players'],
  ['reports', 'flag', 'Reports', 'admin.reports'],
  ['history', 'clock', 'History', 'admin.history'],
  ['activity', 'wand', 'Log', 'admin.panel'],
  ['server', 'server', 'Server', null],
];

function build(s: MenuState) {
  const perms = new Set(s.me.perms);
  ctx = {
    backend, perms, durations: s.durations ?? [], weather: s.weather ?? [], ...listsFrom(s), self: s.me.source,
  };
  screens = {
    players: playersScreen(ctx, openCard),
    history: historyScreen(ctx),
    reports: reportsScreen(ctx, openCard),
    server: serverScreen(ctx, () => void refresh()),
    activity: activityScreen(ctx),
  };
  tabs.replaceChildren(...TABS.filter(([, , , p]) => !p || perms.has(p)).map(([id, ic, label]) => {
    const b = el('button', { type: 'button', class: `adm-tab${id === tab ? ' on' : ''}`, 'data-tab': id }, icon(ic), el('span', {}, label), id === 'reports' ? el('i', { class: 'badge sb-seal', hidden: '' }) : null);
    b.addEventListener('click', () => show(id));
    return b;
  }));
  const close = btn('', { icon: 'close', kind: 'quiet', title: 'Close (Esc)', onClick: () => send('close') });
  menu.replaceChildren(
    el('div', { class: 'adm-panel frame' },
      el('header', { class: 'adm-head' },
        el('div', { class: 'adm-mark' }, glyph('shield', 'ic', true)),
        el('div', { class: 'adm-title' }, el('b', {}, 'Staff'), el('small', {}, s.me.name)),
        close),
      tabs, body),
    cardBox);
  cardBox.hidden = true;
  paint(s);
  show(tab);
}

function paint(s: MenuState) {
  state = { ...state, ...s } as MenuState;
  if (!ctx || !screens) return;
  screens.players.set(s.players);
  screens.server.set({ restart: s.server.restart, clock: state.clock ?? null });
  const badge = tabs.querySelector('.badge') as HTMLElement | null;
  if (badge) { badge.hidden = !s.reports; badge.textContent = String(s.reports); }
  paintHome();
}

function show(id: string) {
  tab = id;
  tabs.querySelectorAll<HTMLElement>('.adm-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
  if (!screens) return;
  const pick: Record<string, HTMLElement> = { home: homeBox, players: screens.players.root, reports: screens.reports.root, history: screens.history.root, server: screens.server.root, activity: screens.activity.root };
  body.replaceChildren(pick[id] ?? homeBox);
  body.scrollTop = 0;
  if (id === 'reports') screens.reports.load();
  if (id === 'history') screens.history.load();
  if (id === 'activity') void screens.activity.load();
}

function openCard(q: { source?: number; accountId?: string }) {
  if (!ctx) return;
  if (!card) {
    card = playerScreen(ctx, q, { onClose: closeCard, onChanged: () => void refresh(), onOpen: openCard, copy });
    cardBox.replaceChildren(card.root);
  } else card.show(q);
  cardBox.hidden = false;
  cardBox.classList.remove('in');
  void cardBox.offsetWidth;
  cardBox.classList.add('in');
}
function closeCard() { cardBox.hidden = true; }

async function refresh() {
  try {
    const s = await call<MenuState>('refresh');
    if (s && 'me' in s) paint(s);
  } catch { /* the next tick tries again */ }
}

/* ---------- the Main tab ---------- */

function toggleCard(id: 'noclip' | 'invisible' | 'god' | 'ids', label: string, hint: string, ic: string, perm: string) {
  if (!ctx?.perms.has(perm) || !state) return null;
  const onNow = state.me.self[id];
  const b = el('button', { type: 'button', class: `adm-toggle${onNow ? ' on' : ''}` },
    el('span', { class: 'adm-toggle-ic' }, icon(ic)),
    el('span', { class: 'adm-toggle-text' }, el('b', {}, label), el('small', {}, hint)),
    el('span', { class: 'adm-switch' }, el('i')));
  b.addEventListener('click', async () => {
    const r = await backend.act(id, { on: !state!.me.self[id] });
    if (told(r)) { state!.me.self[id] = !state!.me.self[id]; paintHome(); if (id === 'noclip' && state!.me.self.noclip) send('close'); }
  });
  return b;
}

function paintHome() {
  if (!ctx || !state) return;
  const s = state;
  const up = s.server.uptimeSeconds;
  const stat = (n: string | number, l: string) => el('div', { class: 'adm-stat' }, el('b', {}, String(n)), el('small', {}, l));
  const can = (p: string) => ctx!.perms.has(p);
  const quick = [
    can('admin.heal') ? btn('Heal me', { icon: 'heart', onClick: async () => { told(await backend.act('heal', { target: 'me' })); } }) : null,
    can('admin.teleport') ? btn('To map marker', { icon: 'pin', onClick: () => send('tpm') }) : null,
    can('admin.getloc') ? btn('Copy my position', { icon: 'copy', onClick: () => send('getloc') }) : null,
    s.web ? btn('Web panel link', { icon: 'link', onClick: async () => { const r = await call<{ ok: boolean; message?: string; error?: string }>('panel'); told(r.ok ? { ok: true, message: 'Login link copied. Paste it in your browser (works once, 5 minutes).' } : r); } }) : null,
    s.me.self.spectating !== null ? btn('Stop spectating', { icon: 'eye', kind: 'gold', onClick: async () => { told(await backend.act('spectate', { target: 'stop' })); void refresh(); } }) : null,
  ].filter(Boolean) as HTMLElement[];

  homeBox.replaceChildren(...([
    el('div', { class: 'adm-stats' },
      stat(s.server.players, 'online'), stat(s.server.peak, 'peak'),
      stat(up >= 3600 ? `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m` : `${Math.floor(up / 60)}m`, 'uptime'),
      stat(s.reports, 'open reports')),
    s.server.restart ? el('div', { class: 'sbx-callout warn' }, icon('power'), el('span', {}, `Restart in ${Math.ceil(s.server.restart.in / 60)} min · ${s.server.restart.reason}`)) : null,
    el('h3', {}, 'You'),
    el('div', { class: 'adm-toggles' },
      toggleCard('noclip', 'Noclip', 'Fly through walls, unseen', 'wand', 'admin.noclip'),
      toggleCard('invisible', 'Invisible', 'Nobody else can see you', 'ghost', 'admin.ghost'),
      toggleCard('god', 'God mode', 'Nothing can hurt you', 'shield', 'admin.ghost'),
      toggleCard('ids', 'Show IDs', 'Session numbers over heads', 'hash', 'admin.ids')),
    quick.length ? el('div', { class: 'sbx-btns adm-quick' }, ...quick) : null,
    can('admin.teleport') ? el('div', { class: 'sbx-block' }, el('h3', {}, 'Teleport to coordinates'), coordsForm()) : null,
    can('admin.announce') ? el('div', { class: 'sbx-block' }, el('h3', {}, 'Announce'), announceForm()) : null,
    el('p', { class: 'sbx-hint' }, `Spell-Box ${s.server.version}. Esc closes, /admin or your staff key opens.`),
  ].filter(Boolean) as Node[]));
}

function coordsForm() {
  const x = el('input', { type: 'text', placeholder: 'x   y   z  (paste from /getloc works too)' }) as HTMLInputElement;
  const go = btn('Go', { icon: 'pin', onClick: async () => {
    const n = (x.value.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    if (n.length < 3) return toast('Three numbers: x y z.', false);
    told(await backend.act('tp', { x: n[0], y: n[1], z: n[2], ...(n[3] !== undefined ? { yaw: n[3] } : {}) }));
  } });
  x.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  return el('div', { class: 'sbx-inline' }, x, go);
}

function announceForm() {
  const tx = el('input', { type: 'text', maxlength: '400', placeholder: 'Everyone sees this on screen' }) as HTMLInputElement;
  const go = btn('Send', { icon: 'megaphone', onClick: async () => { if (tx.value.trim() && told(await backend.act('announce', { text: tx.value }))) tx.value = ''; } });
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
  document.querySelectorAll('.sbx-veil').forEach((v) => v.remove());
});

window.addEventListener('keydown', (e) => {
  // F7 closes it from inside too: while the page has the keyboard, the game's keybind can't fire.
  if (e.key === 'F7' && !menu.hidden) { e.preventDefault(); send('close'); return; }
  if (e.key !== 'Escape' || menu.hidden || dialogOpen()) return;
  e.preventDefault();
  if (!cardBox.hidden) closeCard(); else send('close');
});

/* =====================================================================================
 * For everyone: notices, warnings, frozen, spectating
 * ===================================================================================== */

const notices = document.getElementById('notices')!;
const ICON_FOR: Record<string, string> = { announce: 'megaphone', dm: 'mail', restart: 'power', report: 'flag', info: 'shield' };

on('notice', (n: { kind: string; title?: string; text: string; by?: string; seconds?: number }) => {
  if (!n?.text) return;
  const card = el('div', { class: `notice ${n.kind}` },
    el('div', { class: 'notice-ic' }, icon(ICON_FOR[n.kind] ?? 'shield')),
    el('div', { class: 'notice-body' },
      n.title ? el('div', { class: 'notice-title' }, n.title, n.by ? el('span', {}, ` · ${n.by}`) : null) : null,
      el('div', { class: 'notice-text' }, n.text)),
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
  if (isOn) specBox.replaceChildren(icon('eye'), el('span', {}, 'Spectating ', el('b', {}, label ?? '')), el('kbd', {}, 'Backspace'), el('span', { class: 'dim' }, 'to stop'));
});

// Text that changes with the language (the warning screen is the only long-lived bit).
onLanguage(() => { if (!warnBox.hidden && warnQueue.length) nextWarn(); });

// Tell the client script we're listening; until then everything it sends is held back.
send('ready');
