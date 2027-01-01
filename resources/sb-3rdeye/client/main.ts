import { liveKey } from '@spellbox/sdk';
import { catchErrors, createClientTranslator, createManagedView, getSpellBoxClient, type EyeEntityType, type EyeLocalContext, type EyeLocalOption, type SpellBoxThirdEyeClientApi } from '@spellbox/sdk';
import {
  EV, checkTarget, dist, matches, normalize, optionKey, splitKey, worthAsking,
  type EyeClientConfig, type HitForMatch, type Interest, type Normalized, type WireOption,
} from '../shared/match.js';
import { CLIENT_SLACK_CM, Latch, TraceGate, pickable, sight, type Pose, type Sight, type UiOption } from '../shared/aim.js';
import { locales } from '../locales/index.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-3rdeye.
catchErrors('sb-3rdeye');

/*
 * sb-3rdeye client. Watches the eye key, casts the eye ray from the camera, asks the server what
 * the thing under it offers, and draws the eye and the menu. Options a client script adds with
 * addLocal are matched here and never leave this machine.
 */

const URL = 'fw://resources/sb-3rdeye/dist/ui/index.html';
const RAD = Math.PI / 180;
const core = getSpellBoxClient();
const { t } = createClientTranslator(core, locales);

declare const console: { warn(...a: unknown[]): void; log(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-3rdeye] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};

let config: EyeClientConfig | null = null;
/** What the server has options for; null until it says. */
let interest: Interest | null = null;
let serverEnabled = true;
let inPlay = false;
const holds = new Set<string>();
const dbg = (...a: unknown[]) => { if (config?.debug) console.log('[sb-3rdeye]', ...a); };

/* ---------------- the screen ---------------- */

let menuOpen = false;
const view = createManagedView(core, {
  resource: 'sb-3rdeye', name: 'eye', url: URL, zIndex: 30,
  onRevoked: () => close(),
  onReset: () => { menuOpen = false; lastUi = ''; lastMenu = ''; },
});
view.on('select', (p: { key?: unknown }) => onMenuSelect(p?.key));
view.on('close', () => close());

/* ---------------- the key ---------------- */

// A row under the server's name in the game's Controls, so players can move it. The config key is the default.
let bindable = false;
const defineKey = (key: string) => {
  keyCache = '';
  bindable = safe('define the eye key', () => { Keybinds.define('eye', { label: '3rd eye (look at things)', category: 'Spell-Box', key }); return true; }, false);
};
// Asked for 20 times a second, and a player changes it once in a blue moon: read it once a second.
let keyCache = '', keyCacheAt = 0;
const eyeKey = () => {
  const now = Date.now();
  if (keyCache && now - keyCacheAt < 1000) return keyCache;
  keyCacheAt = now;
  keyCache = (bindable ? safe('read the eye key', () => Keybinds.getKey('eye'), null) : null) ?? config?.key ?? 'lalt';
  return keyCache;
};
const isDown = (key: string) => safe('key state', () => Key.isDown(key), false);

/* ---------------- local options ---------------- */

interface LocalRegistration {
  id: string;
  resource: string | null;
  spec: ReturnType<typeof checkTarget>;
  options: Normalized<EyeLocalOption>[];
}
const locals = new Map<string, LocalRegistration>();
let nextLocal = 1;

/* ---------------- aiming ---------------- */

interface Current {
  key: string; hit: HitForMatch; seq: number; sentAt: number;
  /** null while the server hasn't answered. Stays [] when the server can't have anything for it. */
  server: WireOption[] | null;
  local: WireOption[];
}
let active = false;
let toggled = false;
let current: Current | null = null;
let seq = 0;
let prevKey = false;
let prevSelect = false;
let waitForRelease = false;
let inputHeld = false;
let lastUi = '';
let menuOptions: WireOption[] = [];
let menuSeq = -1;
let lastMenu = '';
let lastAskAt = 0;
const gate = new TraceGate();
const latch = new Latch();
/** Which of 1 to 9 were down last tick, so a held key picks once. */
let prevDigits = 0;
/** When the option under the eye comes off its cooldown, to ask again then. 0 for never. */
let retryAt = 0;
/** What the eye shows this tick, worked out once and shared. */
let seen: Sight | null = null;
/** Asks closer together than this wait a tick: sweeping the eye across a room shouldn't flood the server. */
const ASK_GAP_MS = 75;

const enabled = () => !!config && inPlay && serverEnabled && holds.size === 0;

/** Another Spell-Box screen (satchel, a menu) or the chat has the keyboard: the eye stays shut. */
const busy = () => {
  const owner = safe('focus owner', () => core.focus?.report().owner ?? null, null);
  if (owner && !owner.startsWith('sb-3rdeye')) return true;
  return typeof Chat !== 'undefined' && safe('chat open', () => Chat.isOpen(), false);
};

function holdInput(on: boolean) {
  if (on === inputHeld) return;
  inputHeld = on;
  // Only casting is held off while the eye is open, so the click that opens the menu isn't also a spell.
  safe('casting', () => LocalPlayer.setCastingEnabled(!on), undefined);
  if (config?.freezeMovement) safe('movement', () => (on ? LocalPlayer.stopPlayerInput() : LocalPlayer.restorePlayerInput()), undefined);
}

function trace(cam: Pose): HitForMatch | null {
  if (!config) return null;
  const pitch = cam.rotation.pitch * RAD, yaw = cam.rotation.yaw * RAD;
  const start = cam.position;
  const end = {
    x: start.x + Math.cos(pitch) * Math.cos(yaw) * config.rayLength,
    y: start.y + Math.cos(pitch) * Math.sin(yaw) * config.rayLength,
    z: start.z + Math.sin(pitch) * config.rayLength,
  };
  // The normal trace only sees other players while they're duelling you, so bodies get a second, pawn-only trace.
  let best = World.lineTrace(start, end);
  if (config.traceCharacters) {
    const pawn = World.lineTrace(start, end, { objectTypes: ['pawn'] });
    if (pawn?.entity && (!best || pawn.distance <= best.distance + 1)) best = pawn;
  }
  if (!best || best.startPenetrating) return null;
  return {
    entity: best.entity ? { type: best.entity.type as EyeEntityType, id: best.entity.id } : null,
    levelObject: best.levelObject ?? null,
    location: { x: best.location.x, y: best.location.y, z: best.location.z },
  };
}

function hitKey(hit: HitForMatch): string {
  if (hit.entity) return `e:${hit.entity.type}:${hit.entity.id}`;
  if (hit.levelObject) return `l:${hit.levelObject}`;
  const g = config?.zoneGridCm ?? 25;
  return `p:${Math.round(hit.location.x / g)}:${Math.round(hit.location.y / g)}:${Math.round(hit.location.z / g)}`;
}

function ask(c: Current) {
  c.seq = ++seq;
  c.sentAt = lastAskAt = Date.now();
  const mySeq = c.seq;
  core.callbacks.trigger<{ seq?: number; options?: WireOption[] }>(EV.resolve, {
    seq: mySeq, hit: { entity: c.hit.entity, levelObject: c.hit.levelObject, location: c.hit.location },
  }, 3000).then((r) => {
    if (current !== c || r?.seq !== c.seq || !Array.isArray(r.options)) return;
    c.server = r.options.map((o) => ({ ...o, local: false }));
    // A cooldown that ends while they're still looking: ask again then, so the row comes back by itself.
    const waits = r.options.flatMap((o) => [o, ...(o.children ?? [])]).map((o) => o.retryIn ?? 0).filter((ms) => ms > 0);
    retryAt = waits.length ? Date.now() + Math.min(...waits) + 60 : 0;
    seen = null;
    pushUi();
  }).catch(() => { /* too quick: asked again shortly */ });
}

const localCtx = (reg: LocalRegistration, opt: Normalized<EyeLocalOption>, hit: HitForMatch, distance: number): EyeLocalContext => ({
  hit: { entity: hit.entity, levelObject: hit.levelObject, location: hit.location }, distance, registrationId: reg.id, option: opt.name, args: opt.raw.args,
});

async function matchLocal(hit: HitForMatch, distance: number): Promise<WireOption[]> {
  const out: WireOption[] = [];
  for (const reg of locals.values()) {
    if (!matches(reg.spec, hit)) continue;
    for (const opt of reg.options) {
      if (typeof opt.raw.canInteract === 'function') {
        try { if ((await opt.raw.canInteract(localCtx(reg, opt, hit, distance))) === false) continue; } catch (e) { console.warn(`[sb-3rdeye] ${reg.id}/${opt.name} canInteract:`, e); continue; }
      }
      const wire: WireOption = { key: optionKey(reg.id, opt.name), label: opt.label, icon: opt.icon, distance: opt.distance, order: opt.order, local: true };
      if (opt.group) wire.group = opt.group;
      const d = opt.raw.disabled;
      const off = safe(`${reg.id}/${opt.name} disabled`, () => (typeof d === 'function' ? d(localCtx(reg, opt, hit, distance)) : d), true);
      if (off) wire.disabled = typeof off === 'string' ? off : t('eye.client.denied');
      out.push(wire);
    }
  }
  return out;
}

const myDistance = (to: { x: number; y: number; z: number }) => {
  const me = safe('position', () => LocalPlayer.getPosition(), null);
  return me ? dist(me, to) : Infinity;
};

const NOTHING = sight([], 0);
/** The options in reach, in menu order. Costs a position read and a sort, so it's kept for the tick. */
const look = (): Sight => (seen ??= current ? sight([...(current.server ?? []), ...current.local], myDistance(current.hit.location)) : NOTHING);
const visible = () => look().options;
/** One row for the page. With `d` (the distance now), what's out of reach is greyed out, sub-menus included. */
const toUi = (o: WireOption, d?: number): UiOption => {
  const row: UiOption = { key: o.key, label: o.label, icon: o.icon };
  const off = o.disabled ?? (d !== undefined && d > o.distance + CLIENT_SLACK_CM ? t('eye.client.tooFar') : undefined);
  if (off) row.disabled = off;
  if (o.group) row.group = o.group;
  if (o.children) row.children = o.children.map((c) => toUi(c, d));
  return row;
};
const uiSig = (rows: readonly UiOption[]): string => rows.map((r) => `${r.key}\u0002${r.label}\u0002${r.icon ?? ''}\u0002${r.disabled ?? ''}\u0002${r.group ?? ''}${r.children ? `[${uiSig(r.children)}]` : ''}`).join('\n');
/** Every option that runs something, sub-menus opened out. */
const leaves = (list: readonly WireOption[]): WireOption[] => list.flatMap((o) => (o.children ? leaves(o.children) : [o]));
/** What the eye is resting on, for the line above the list. */
const kindOf = (hit: HitForMatch | undefined) => (hit?.entity?.type ?? (hit?.levelObject ? 'levelObject' : hit ? 'place' : null));

/** Sends the page what it should show, only when that changed. */
function pushUi() {
  const s = look();
  const kind = kindOf(current?.hit);
  // Closer is rounded to half metres, so walking up doesn't repaint the page every tick.
  const closer = s.far ? Math.ceil(s.closer / 50) * 50 : 0;
  const rows = s.options.map((o) => toUi(o));
  const quick = !!config?.quickPick && rows.length === 1 && !rows[0]!.children && !rows[0]!.disabled;
  const sig = `${active ? 1 : 0}|${kind}|${closer}|${current?.server === null ? 'w' : ''}|${quick ? 'q' : ''}|${latch.latched ? 'L' : ''}\n${uiSig(rows)}`;
  if (sig === lastUi) return;
  lastUi = sig;
  view.emit('state', { active, kind, far: s.far, closer, waiting: current?.server === null, options: rows, quick, numbers: !!config?.numberKeys, latched: latch.latched });
}

function tick() {
  if (!config) return;
  seen = null;
  if (menuOpen) { watchMenu(); return; }
  // The cheap check first: with the key up and the eye shut there's nothing else to ask the game.
  const raw = isDown(eyeKey());
  const latching = config.mode === 'hold' && config.doubleTapLatch !== false;
  if (!raw && !active && !toggled && !latch.latched) {
    prevKey = false; waitForRelease = false;
    if (latching) latch.feed(false, Date.now()); // the release of a tap still counts
    return;
  }
  const ok = enabled() && !busy();
  const down = ok && raw;
  if (config.mode === 'toggle') {
    if (down && !prevKey) toggled = !toggled;
    if (!ok) toggled = false;
  }
  prevKey = down;
  if (waitForRelease && !down) waitForRelease = false;
  let held = down;
  if (latching) {
    if (!ok || waitForRelease) latch.reset();
    else held = latch.feed(down, Date.now());
  }
  const want = ok && !waitForRelease && (config.mode === 'hold' ? held : toggled);

  if (!want) {
    if (active) deactivate();
    return;
  }
  if (!active) {
    active = true;
    gate.reset();
    gate.idleMs = config.idleTraceMs ?? 250;
    holdInput(true);
    prevSelect = isDown(config.selectKey); // a click already held down isn't a pick
    prevDigits = 0x3fe; // and neither is a number already held down
  }

  const now = Date.now();
  const cam = safe('camera', () => Camera.capture(), null);
  if (!cam) {
    current = null;
  } else if (gate.due(cam, now)) {
    gate.traced(cam, now);
    let hit: HitForMatch | null = null;
    try { hit = trace(cam); } catch (e) { dbg('trace failed', e); }
    aimAt(hit, now);
  } else if (current && current.server === null && current.sentAt === 0 && now - lastAskAt >= ASK_GAP_MS) {
    ask(current); // held back by the gap last time
  }
  if (current && current.server === null && current.sentAt > 0 && now - current.sentAt > 500) ask(current); // the server was busy: ask again
  if (retryAt && now >= retryAt) { retryAt = 0; if (current?.server) ask(current); } // a cooldown ran out
  seen = null;
  pushUi();

  const rows = visible();
  const sel = isDown(config.selectKey);
  const click = sel && !prevSelect;
  prevSelect = sel;
  if (click && rows.some(pickable)) {
    // One thing to do: do it. A menu with a single row is a click wasted.
    if (config.quickPick && rows.length === 1 && !rows[0]!.children) pickNow(rows[0]!);
    else openMenu();
    return;
  }
  if (config.numberKeys !== false && rows.length) {
    let digits = 0;
    const n = Math.min(9, rows.length);
    for (let i = 1; i <= n; i++) if (isDown(String(i))) digits |= 1 << i;
    const fresh = digits & ~prevDigits;
    prevDigits = digits;
    if (fresh) {
      const row = rows[31 - Math.clz32(fresh & -fresh) - 1];
      if (row && pickable(row)) { if (row.children) openMenu(row.key); else pickNow(row); }
    }
  }
}

/** Picks an option straight from the list beside the eye, without the menu. */
function pickNow(opt: WireOption) {
  const hit = current?.hit;
  if (!hit || !pickable(opt)) return;
  menuOptions = visible();
  menuSeq = current!.seq;
  view.emit('picked', { key: opt.key });
  runPick(opt, hit, menuSeq);
}

/** Local options changed: check the thing under the eye against them again. */
function rematch() {
  const c = current;
  if (!c) return;
  // Only the local half: the server's answer for this spot hasn't changed.
  void matchLocal(c.hit, myDistance(c.hit.location)).then((local) => { if (current === c) { c.local = local; pushUi(); } });
}

/** The eye moved onto something: ask about it if it's new. */
function aimAt(hit: HitForMatch | null, now: number) {
  if (!hit) { current = null; retryAt = 0; return; }
  const key = hitKey(hit);
  if (current && current.key === key) { current.hit = hit; return; }
  const worth = worthAsking(interest, hit);
  const c: Current = { key, hit, seq: 0, sentAt: 0, server: worth ? null : [], local: [] };
  current = c;
  retryAt = 0;
  if (worth && now - lastAskAt >= ASK_GAP_MS) ask(c);
  if (locals.size) void matchLocal(hit, myDistance(hit.location)).then((local) => { if (current === c) { c.local = local; pushUi(); } });
}

/**
 * While the menu is open the eye stops tracing, but you can still walk. Options you've walked out
 * of reach of grey out, and come back when you return.
 */
function watchMenu() {
  if (!current) return;
  const d = myDistance(current.hit.location);
  const rows = menuOptions.map((o) => toUi(o, d));
  const sig = uiSig(rows);
  if (sig === lastMenu) return;
  lastMenu = sig;
  view.emit('menu', { open: true, update: true, options: rows });
}

/** Opens the menu on what the eye is on. With `into`, straight into that option's sub-menu. */
function openMenu(into?: string) {
  if (!current) return;
  menuOptions = visible();
  menuSeq = current.seq;
  menuOpen = true;
  const k = eyeKey();
  const releaseKey = config?.mode === 'hold' && /^[lr]?alt$/i.test(k) ? 'Alt' : null;
  const options = menuOptions.map((o) => toUi(o));
  lastMenu = uiSig(options);
  view.emit('menu', { open: true, releaseKey: latch.latched ? null : releaseKey, kind: kindOf(current.hit), options, into: into ?? null });
  view.take('screen', '3rd eye menu');
}

function onMenuSelect(key: unknown) {
  if (!menuOpen || typeof key !== 'string') return;
  const opt = leaves(menuOptions).find((o) => o.key === key);
  const hit = current?.hit;
  const forSeq = menuSeq;
  if (opt && !pickable(opt)) return; // greyed out: the page shouldn't send it, and it does nothing
  if (opt && hit && myDistance(hit.location) > opt.distance + CLIENT_SLACK_CM) { notify(t('eye.client.tooFar')); return; }
  if (!opt || !hit) { close(); return; }
  runPick(opt, hit, forSeq);
}

/** Shuts the eye and runs the pick: on the server, or here for a local option. */
function runPick(opt: WireOption, hit: HitForMatch, forSeq: number) {
  const key = opt.key;
  close();

  if (!opt.local) {
    core.callbacks.trigger<{ ok?: boolean; reason?: string }>(EV.select, { seq: forSeq, key }).then((r) => {
      if (r?.ok) return;
      if (r?.reason && ['tooFar', 'denied', 'gone'].includes(r.reason)) notify(t(`eye.client.${r.reason}`));
    }).catch(() => notify(t('eye.client.failed')));
    return;
  }
  const split = splitKey(key);
  const reg = split && locals.get(split[0]);
  const o = reg?.options.find((x) => x.name === split![1]);
  if (!reg || !o) return;
  const d = myDistance(hit.location);
  if (d > o.distance + CLIENT_SLACK_CM) return;
  const ctx = localCtx(reg, o, hit, d);
  try { void Promise.resolve(o.raw.onSelect?.(ctx)).catch((e) => console.warn(`[sb-3rdeye] ${reg.id}/${o.name}:`, e)); } catch (e) { console.warn(`[sb-3rdeye] ${reg.id}/${o.name}:`, e); }
  if (o.raw.event) safe('local event', () => Events.emit(o.raw.event!, ctx), undefined);
  if (o.raw.serverEvent) safe('server event', () => Events.emitServer(o.raw.serverEvent!, { option: o.name, args: o.raw.args ?? null, hit: ctx.hit }), undefined);
}

function notify(text: string) {
  const ui = safe('sb-ui', () => Imports.get('sb-ui')?.ui as { notify?: (m: string, k?: string) => void } | undefined, undefined);
  if (ui?.notify) safe('notify', () => ui.notify!(text, 'error'), undefined);
  else safe('notify', () => Game.notify(text), undefined);
}

function deactivate() {
  const was = active;
  active = false;
  toggled = false;
  current = null;
  seen = null;
  retryAt = 0;
  holdInput(false);
  lastUi = '';
  if (was) view.emit('state', { active: false, options: [], kind: null, far: false, closer: 0 });
  prevDigits = 0;
}

function close() {
  if (menuOpen) {
    menuOpen = false;
    lastMenu = '';
    view.emit('menu', { open: false, options: [] });
    view.give();
  }
  deactivate();
  latch.reset();
  // The key may still be down: wait for a fresh press before the eye opens again.
  prevKey = true;
  waitForRelease = true;
}

/* ---------------- from the server ---------------- */

let ticking = false;
let lastKeyDefault = '';
function configure(p: { config?: EyeClientConfig; enabled?: boolean; interest?: Interest } | undefined) {
  if (!p?.config) return;
  config = p.config;
  if (p.interest) interest = p.interest;
  serverEnabled = p.enabled !== false;
  inPlay = true;
  if (lastKeyDefault !== config.key) { lastKeyDefault = config.key; defineKey(config.key); }
  if (!ticking) { ticking = true; setInterval(tick, config.traceIntervalMs); }
  dbg('ready on', eyeKey(), config.mode);
}

core.on(EV.config, (p) => configure(p));
core.on(EV.enabled, (p: { enabled?: boolean }) => {
  serverEnabled = p?.enabled !== false;
  if (!serverEnabled) close();
});
core.on(EV.invalidate, () => { if (current && active && !menuOpen && worthAsking(interest, current.hit)) ask(current); });
core.on(EV.interest, (p: Interest) => {
  if (!p || !Array.isArray(p.globals)) return;
  interest = p;
  // Something that had nothing may have something now.
  if (current && active && !menuOpen && worthAsking(interest, current.hit)) { current.server = null; ask(current); }
});
// Back to character select: the eye shuts and stays shut until the next character loads.
core.on('characters', () => { inPlay = false; close(); });

// A resource restart (or this script arriving after the character loaded) asks for the config itself.
core.callbacks.trigger<{ config?: EyeClientConfig; enabled?: boolean; interest?: Interest }>(EV.hello).then(configure).catch(() => { /* no character yet: it comes with player:loaded */ });

if (typeof Events !== 'undefined') {
  Events.on('resourceStop', (name: unknown) => {
    if (typeof name !== 'string') return;
    if (name === 'sb-3rdeye') {
      // Going away ourselves: give casting (and walking) back before the script is torn down.
      safe('stop', () => { close(); holdInput(false); }, undefined);
      return;
    }
    let dropped = false;
    for (const [id, reg] of locals) if (reg.resource === name) { locals.delete(id); dropped = true; }
    holds.delete(name);
    if (!dropped) return;
    // An open menu holding one of its options closes; otherwise the eye just matches again.
    if (menuOpen && menuOptions.some((o) => o.local && !locals.has(splitKey(o.key)?.[0] ?? ''))) close();
    else rematch();
  });
}

/* ---------------- the client export ---------------- */

const api: SpellBoxThirdEyeClientApi = {
  addLocal(target, options, meta) {
    const spec = checkTarget(target, false);
    const opts = normalize(options, config?.defaultDistance ?? 300);
    const id = meta?.id ? String(meta.id) : `local:${meta?.resource ?? 'anon'}:${nextLocal++}`;
    locals.set(id, { id, resource: meta?.resource ?? null, spec, options: opts });
    rematch();
    return id;
  },
  removeLocal(id) {
    const ok = locals.delete(id);
    if (ok) rematch();
    return ok;
  },
  setEnabled(on, holder = 'default') {
    if (on) holds.delete(holder);
    else { holds.add(holder); close(); }
  },
  isActive: () => active,
  close,
};
Exports.register('eye', api);

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  eye: liveKey('eye', config?.key ?? 'lalt'),
}));
