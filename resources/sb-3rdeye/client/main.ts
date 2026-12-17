import { catchErrors, createClientTranslator, createManagedView, getSpellBoxClient, type EyeEntityType, type EyeLocalContext, type EyeLocalOption, type SpellBoxThirdEyeClientApi } from '@spellbox/sdk';
import {
  EV, byOrder, checkTarget, dist, matches, normalize, optionKey, splitKey,
  type EyeClientConfig, type HitForMatch, type Normalized, type WireOption,
} from '../shared/match.js';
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
let serverEnabled = true;
let inPlay = false;
const holds = new Set<string>();
const dbg = (...a: unknown[]) => { if (config?.debug) console.log('[sb-3rdeye]', ...a); };

/* ---------------- the screen ---------------- */

let menuOpen = false;
const view = createManagedView(core, {
  resource: 'sb-3rdeye', name: 'eye', url: URL, zIndex: 30,
  onRevoked: () => close(),
  onReset: () => { menuOpen = false; lastUi = ''; },
});
view.on('select', (p: { key?: unknown }) => onMenuSelect(p?.key));
view.on('close', () => close());

/* ---------------- the key ---------------- */

// A row under the server's name in the game's Controls, so players can move it. The config key is the default.
let bindable = false;
const defineKey = (key: string) => {
  bindable = safe('define the eye key', () => { Keybinds.define('eye', { label: '3rd eye (look at things)', category: 'Spell-Box', key }); return true; }, false);
};
const eyeKey = () => (bindable ? safe('read the eye key', () => Keybinds.getKey('eye'), null) : null) ?? config?.key ?? 'lalt';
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

interface Current { key: string; hit: HitForMatch; seq: number; sentAt: number; server: WireOption[] | null; local: WireOption[] }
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

function trace(): HitForMatch | null {
  const cam = Camera.capture();
  if (!cam || !config) return null;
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
  c.sentAt = Date.now();
  const mySeq = c.seq;
  core.callbacks.trigger<{ seq?: number; options?: WireOption[] }>(EV.resolve, {
    seq: mySeq, hit: { entity: c.hit.entity, levelObject: c.hit.levelObject, location: c.hit.location },
  }, 3000).then((r) => {
    if (current !== c || r?.seq !== c.seq || !Array.isArray(r.options)) return;
    c.server = r.options.map((o) => ({ ...o, local: false }));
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
      out.push({ key: optionKey(reg.id, opt.name), label: opt.label, icon: opt.icon, distance: opt.distance, order: opt.order, local: true });
    }
  }
  return out;
}

const myDistance = (to: { x: number; y: number; z: number }) => {
  const me = safe('position', () => LocalPlayer.getPosition(), null);
  return me ? dist(me, to) : Infinity;
};

function visible(): WireOption[] {
  if (!current) return [];
  const d = myDistance(current.hit.location);
  return [...(current.server ?? []), ...current.local].filter((o) => d <= o.distance + 50).sort(byOrder);
}

function pushUi() {
  const options = visible().map(({ key, label, icon }) => ({ key, label, icon }));
  const state = JSON.stringify({ active, options, kind: current?.hit.entity?.type ?? null });
  if (state === lastUi) return;
  lastUi = state;
  view.emit('state', JSON.parse(state));
}

function tick() {
  if (!config || menuOpen) return;
  const ok = enabled() && !busy();
  const down = ok && isDown(eyeKey());
  if (config.mode === 'toggle') {
    if (down && !prevKey) toggled = !toggled;
    if (!ok) toggled = false;
  }
  prevKey = down;
  if (waitForRelease && !down) waitForRelease = false;
  const want = ok && !waitForRelease && (config.mode === 'hold' ? down : toggled);

  if (!want) {
    if (active) deactivate();
    return;
  }
  if (!active) {
    active = true;
    holdInput(true);
    prevSelect = isDown(config.selectKey); // a click already held down isn't a pick
  }

  let hit: HitForMatch | null = null;
  try { hit = trace(); } catch (e) { dbg('trace failed', e); }
  const key = hit ? hitKey(hit) : 'none';
  if (!hit) {
    current = null;
  } else if (!current || current.key !== key) {
    const c: Current = { key, hit, seq: 0, sentAt: 0, server: null, local: [] };
    current = c;
    ask(c);
    void matchLocal(hit, myDistance(hit.location)).then((local) => { if (current === c) { c.local = local; pushUi(); } });
  } else if (current.server === null && Date.now() - current.sentAt > 500) {
    ask(current); // the server was busy: ask again
  }
  pushUi();

  const sel = isDown(config.selectKey);
  if (sel && !prevSelect && visible().length > 0) openMenu();
  prevSelect = sel;
}

function openMenu() {
  if (!current) return;
  menuOptions = visible();
  menuSeq = current.seq;
  menuOpen = true;
  const k = eyeKey();
  const releaseKey = config?.mode === 'hold' && /^[lr]?alt$/i.test(k) ? 'Alt' : null;
  view.emit('menu', { open: true, releaseKey, options: menuOptions.map(({ key, label, icon }) => ({ key, label, icon })) });
  view.take('screen', '3rd eye menu');
}

function onMenuSelect(key: unknown) {
  if (!menuOpen || typeof key !== 'string') return;
  const opt = menuOptions.find((o) => o.key === key);
  const hit = current?.hit;
  const forSeq = menuSeq;
  close();
  if (!opt || !hit) return;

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
  if (d > o.distance + 50) return;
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
  active = false;
  toggled = false;
  current = null;
  holdInput(false);
  lastUi = '';
  view.emit('state', { active: false, options: [], kind: null });
}

function close() {
  if (menuOpen) {
    menuOpen = false;
    view.emit('menu', { open: false, options: [] });
    view.give();
  }
  deactivate();
  // The key may still be down: wait for a fresh press before the eye opens again.
  prevKey = true;
  waitForRelease = true;
}

/* ---------------- from the server ---------------- */

let ticking = false;
let lastKeyDefault = '';
function configure(p: { config?: EyeClientConfig; enabled?: boolean } | undefined) {
  if (!p?.config) return;
  config = p.config;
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
core.on(EV.invalidate, () => { if (current && active && !menuOpen) ask(current); });
// Back to character select: the eye shuts and stays shut until the next character loads.
core.on('characters', () => { inPlay = false; close(); });

// A resource restart (or this script arriving after the character loaded) asks for the config itself.
core.callbacks.trigger<{ config?: EyeClientConfig; enabled?: boolean }>(EV.hello).then(configure).catch(() => { /* no character yet: it comes with player:loaded */ });

if (typeof Events !== 'undefined') {
  Events.on('resourceStop', (name: unknown) => {
    if (typeof name !== 'string' || name === 'sb-3rdeye') return;
    for (const [id, reg] of locals) if (reg.resource === name) locals.delete(id);
    holds.delete(name);
  });
}

/* ---------------- the client export ---------------- */

const api: SpellBoxThirdEyeClientApi = {
  addLocal(target, options, meta) {
    const spec = checkTarget(target, false);
    const opts = normalize(options, config?.defaultDistance ?? 300);
    const id = meta?.id ? String(meta.id) : `local:${meta?.resource ?? 'anon'}:${nextLocal++}`;
    locals.set(id, { id, resource: meta?.resource ?? null, spec, options: opts });
    if (current) current.key = ''; // match again on the next tick
    return id;
  },
  removeLocal(id) {
    const ok = locals.delete(id);
    if (ok && current) current.key = '';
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
