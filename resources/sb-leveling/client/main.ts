import { liveKey } from '@spellbox/sdk';
import { createManagedView, getSpellBoxClient, catchErrors, type LevelInfo } from '@spellbox/sdk';
import { nativeLevel } from '../server/curve.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-leveling.
catchErrors('sb-leveling');

/*
 * sb-leveling client. Three jobs:
 *  - tell the server, once a minute, what this player actually did (looked around, moved, talked,
 *    typed, cast). The server decides what counts; this is only the report.
 *  - put the level on the game's own level and XP bar (spread over the game's shorter ladder).
 *  - draw it: the thin XP bar, "+XP" notes, the level-up moment and the /level screen.
 */

const URL = 'fw://resources/sb-leveling/dist/ui/index.html';
const core = getSpellBoxClient();

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-leveling] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
// The game's namespaces are globals that may not hang off globalThis, so check each one by name.
const game = {
  LocalPlayer: () => typeof LocalPlayer !== 'undefined',
  Voice: () => typeof Voice !== 'undefined',
  Events: () => typeof Events !== 'undefined',
  Progression: () => typeof Progression !== 'undefined',
  Camera: () => typeof Camera !== 'undefined',
};
const has = (ns: keyof typeof game) => { try { return game[ns](); } catch { return false; } };

interface Settings { bar: boolean; chime: number; glow: boolean; mirror: boolean }

let inPlay = false;
let info: LevelInfo | null = null;
let settings: Settings = { bar: true, chime: 0.6, glow: true, mirror: true };
let panelOpen = false;

const view = createManagedView(core, {
  resource: 'sb-leveling', name: 'leveling', url: URL, zIndex: 40, replay: ['state'],
  onRevoked: () => closePanel(),
  onReset: () => { panelOpen = false; },
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);

/* ---------------- what the player did this minute ---------------- */

const counts = { look: 0, move: 0, talk: 0, acts: 0, keys: 0 };
let lastRot: { pitch: number; yaw: number } | null = null;
let lastPos: { x: number; y: number; z: number } | null = null;
let lastSent = 0;
let lastCovered = false;

const angle = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

const act = () => {
  counts.acts++;
  // Coming back from away shouldn't wait for the minute: tell the server now (it rate-limits us).
  if (info?.away && Date.now() - lastSent > 1500) send();
};

const send = () => {
  if (!inPlay) return;
  lastSent = Date.now();
  const report = { ...counts };
  counts.look = counts.move = counts.talk = counts.acts = counts.keys = 0;
  core.callbacks.trigger('sb-leveling:pulse', report).catch(() => { /* too quick, or not loaded */ });
};

const sample = () => {
  if (!inPlay) return;
  if (has('LocalPlayer')) {
    const rot = safe('camera', () => LocalPlayer.getControlRotation(), null);
    if (rot) {
      if (lastRot && (angle(rot.yaw, lastRot.yaw) > 1.5 || angle(rot.pitch, lastRot.pitch) > 1.5)) counts.look++;
      lastRot = { pitch: rot.pitch, yaw: rot.yaw };
    }
    const pos = safe('position', () => LocalPlayer.getPosition(), null);
    if (pos) {
      if (lastPos && Math.hypot(pos.x - lastPos.x, pos.y - lastPos.y, pos.z - lastPos.z) > 50) counts.move++;
      lastPos = { x: pos.x, y: pos.y, z: pos.z };
    }
  }
  if (has('Voice') && safe('voice', () => Voice.isTalking(), false)) {
    counts.talk++;
    if (info?.away && Date.now() - lastSent > 1500) send();
  }
  // One look at the focus manager a second: it builds a full report, so don't ask twice.
  const report = safe('focus report', () => core.focus?.report() ?? null, null);
  const keysAgo = report?.gameKeysMsAgo ?? null;
  if (keysAgo !== null && keysAgo < 1200) counts.keys++;
  const owner = report?.owner ?? null;
  // Typing or clicking in a Spell-Box screen (the satchel, a shop, a letter) is someone at the
  // keyboard, even though the game itself hears nothing. A jiggler never clicks.
  if (owner && report) {
    const screen = report.views.find((v) => `${v.resource}/${v.name}` === owner);
    if (screen && screen.lastInputMsAgo !== null && screen.lastInputMsAgo < 1100) act();
  }

  // Another Spell-Box screen has the mouse (satchel, menus): tuck the bar away under it.
  // Only told when it changes, not every second.
  const covered = !!owner && !owner.startsWith('sb-leveling');
  if (covered !== lastCovered) { lastCovered = covered; emit('covered', { on: covered }); }
};

if (has('Events')) {
  Events.on('chatSend', () => { act(); });
  Events.on('localSpellCast', () => act());
  Events.on('keybindPressed', () => act());
  Events.on('voiceStart', () => { counts.talk++; if (info?.away && Date.now() - lastSent > 1500) send(); });
  Events.on('localJumped', () => { counts.move++; });
  Events.on('localDodged', () => { counts.move++; });
  // The game's own pastimes: a door or chest, an emote, a cauldron, a herb plot, a letter.
  const also = ['objectInteracted', 'emoteWheelSlotSelected', 'brewingInput', 'herbInput', 'mailRead'] as const;
  for (const e of also) safe(`listening to ${e}`, () => (Events.on as (e: string, f: () => void) => void)(e, () => act()), undefined);
}

let ticks = 0;
setInterval(() => {
  sample();
  if (++ticks % 60 === 0) send();
}, 1000);

/* ---------------- the game's own level ---------------- */

let nativeMax = 0;
const findNativeMax = (): number => {
  if (nativeMax || !has('Progression')) return nativeMax;
  if (safe('native level', () => Progression.getLevel(), -1) < 0) return 0; // not ready yet
  let top = 1;
  for (let l = 1; l <= 300; l++) {
    if (!safe('level bounds', () => Progression.getLevelBounds(l), null)) break;
    top = l;
  }
  nativeMax = top;
  return nativeMax;
};

let mirrorTimer = 0;
const mirror = (celebrating = false) => {
  if (!settings.mirror || !info || !has('Progression')) return;
  const max = findNativeMax();
  if (!max) {
    // The game's level system isn't up yet (still loading in): try again shortly.
    if (!mirrorTimer) mirrorTimer = setTimeout(() => { mirrorTimer = 0; mirror(); }, 2000) as unknown as number;
    return;
  }
  const target = nativeLevel(info.level, info.maxLevel, max);
  const b = safe('level bounds', () => Progression.getLevelBounds(target), null);
  if (!b) return;
  const span = Math.max(0, b.end - b.start - 1);
  const points = b.start + Math.floor(span * (info.level >= info.maxLevel ? 1 : info.progress));
  const current = safe('native points', () => Progression.getPoints(), -1);
  if (current === points) return;
  // Crossing one of the game's levels plays its own fanfare. Ours is the show, so keep it quiet.
  const crossing = safe('native level', () => Progression.getLevel(), target) !== target;
  if (crossing && has('LocalPlayer')) safe('mute', () => LocalPlayer.muteNotifications(celebrating ? 6000 : 3000), 0);
  safe('set native points', () => Progression.setPoints(points, { preserveTalentPoints: false, source: 'Spell-Box', detail: 'level' }), null);
};

/* ---------------- the gold glow ---------------- */

const glow = (big: boolean) => {
  if (!settings.glow || !has('Camera')) return;
  safe('glow', () => Camera.setPostProcess('sb-leveling:glow', {
    settings: { BloomIntensity: big ? 3.2 : 2.2, SceneColorTint: { r: 1.12, g: 1.04, b: 0.82 }, VignetteIntensity: 0.65 },
    weight: 1, priority: 40, fade: 0.35,
  }), false);
  setTimeout(() => safe('glow off', () => Camera.removePostProcess('sb-leveling:glow', 2.2), false), big ? 3200 : 2200);
};

/* ---------------- from the server ---------------- */

core.on('sb-leveling:state', (p: { info?: LevelInfo; settings?: Partial<Settings> }) => {
  if (!p?.info) return;
  inPlay = true;
  info = p.info;
  settings = { ...settings, ...(p.settings ?? {}) };
  emit('state', { info, settings });
  mirror();
});

core.on('sb-leveling:xp', (p: { amount?: number; reason?: string; capped?: boolean }) => {
  if (typeof p?.amount === 'number') emit('xp', { amount: p.amount, reason: String(p.reason ?? ''), capped: !!p.capped });
});

core.on('sb-leveling:levelup', (p: Record<string, unknown>) => {
  if (!p || typeof p.to !== 'number') return;
  emit('levelup', { ...p, chime: settings.chime });
  glow(!!p.milestone);
  mirror(true);
});

/* ---------------- the level screen and its key ---------------- */

// A row under the server's name in the game's Controls, so players can move it.
const LEVEL_KEY = 'l';
const keyOk = typeof Keybinds !== 'undefined' && safe('level key', () => { Keybinds.define('level', { label: 'Level and titles', category: 'Spell-Box', key: LEVEL_KEY }); return true; }, false);
/** The key as a web page names it ("F7", "l"), so the screen can close on the same key that opened it. */
const pageKey = (): string | null => {
  const k = keyOk ? safe('read the level key', () => Keybinds.getKey('level'), null) : null;
  return k && /^(f\d{1,2}|[a-z0-9])$/i.test(k) ? k : null;
};

let opening = false;
async function openPanel() {
  if (!inPlay || panelOpen || opening) return;
  opening = true;
  try {
    const data = await core.callbacks.trigger<Record<string, unknown>>('sb-leveling:open');
    if (!inPlay) return;
    emit('panel', { ...data, key: pageKey() });
    panelOpen = true;
    view.take('screen', 'level');
  } catch { /* not loaded yet */ } finally { opening = false; }
}
core.on('sb-leveling:panel', () => { void openPanel(); });
if (has('Events')) {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'level') return;
    // Another Spell-Box screen is up (the satchel, a shop): leave it be.
    const owner = safe('focus owner', () => core.focus?.report().owner ?? null, null);
    if (panelOpen) closePanel();
    else if (!owner) void openPanel();
  });
}

function closePanel() {
  if (!panelOpen) return;
  panelOpen = false;
  emit('panel-close');
  view.give();
}
view.on('close', () => closePanel());
view.on('top', async () => {
  try { emit('top', await core.callbacks.trigger('sb-leveling:fame')); } catch { emit('top', { rows: [], me: null, failed: true }); }
});

// Back to character select: nothing of this character stays on screen.
core.on('characters', () => {
  inPlay = false;
  info = null;
  closePanel();
  emit('reset');
  lastRot = lastPos = null;
  lastCovered = false;
});

Exports.register('leveling', {
  /** The level as this client last heard it, or null before a character is in play. */
  get: () => (info ? { ...info } : null),
});

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  level: liveKey('level', LEVEL_KEY),
}));
