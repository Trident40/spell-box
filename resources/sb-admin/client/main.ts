import { liveKey } from '@spellbox/sdk';
import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-admin.
catchErrors('sb-admin');

/*
 * sb-admin client. The server decides everything; this side only:
 *  - draws the staff menu and passes its requests to the server (callbacks)
 *  - shows what anyone can get: announcements, staff messages, warnings, the frozen bar
 *  - moves the staff member's own body for noclip and spectating, and freezes a frozen player
 *  - labels heads with session numbers, reads the map marker, copies text to the clipboard
 */

const URL = 'fw://resources/sb-admin/dist/ui/index.html';
const core = getSpellBoxClient();
declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-admin] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};

const view = createManagedView(core, {
  resource: 'sb-admin', name: 'staff', url: URL, zIndex: 150,
  onRevoked: () => { menuOpen = false; warnOpen = false; view.emit('menu-close'); },
  onReset: () => { menuOpen = false; warnOpen = false; },
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);

/* ---------------- input: who's holding the mouse, who's holding the body ---------------- */

let menuOpen = false;
let warnOpen = false;
const focus = () => {
  if (menuOpen || warnOpen) view.take('screen', menuOpen ? 'staff menu' : 'warning');
  else view.give();
};

/** stopPlayerInput is one hold per resource, so keep our own list of reasons and only let go when it's empty. */
const holds = new Set<string>();
const hold = (why: string, on: boolean) => {
  const before = holds.size;
  if (on) holds.add(why); else holds.delete(why);
  if (!before && holds.size) safe('holding input', () => LocalPlayer.stopPlayerInput(), false);
  if (before && !holds.size) safe('releasing input', () => LocalPlayer.restorePlayerInput(), false);
};

/* ---------------- the menu ---------------- */

const ALLOWED = new Set(['refresh', 'players', 'details', 'act', 'history', 'reports', 'activity', 'search', 'panel', 'waypoint']);

core.on('sb-admin:menu', async () => {
  try {
    const state = await core.callbacks.trigger('sb-admin:open');
    if (!state || (state as { ok?: boolean }).ok === false) return;
    menuOpen = true;
    emit('menu', state);
    focus();
  } catch { /* not staff, or too quick */ }
});

const closeMenu = () => {
  if (!menuOpen) return;
  menuOpen = false;
  emit('menu-close');
  focus();
};
view.on('close', closeMenu);

view.on('call', async (p: { id?: number; name?: string; input?: Record<string, unknown> }) => {
  if (typeof p?.id !== 'number' || !ALLOWED.has(String(p.name))) return;
  let result: unknown;
  try {
    if (p.name === 'act' && p.input?.action === 'noclip' && p.input?.on === true) closeMenu();
    result = await core.callbacks.trigger(`sb-admin:${p.name}`, p.input ?? {});
  } catch (e) {
    result = { ok: false, error: String((e as Error)?.message ?? e) };
  }
  emit('reply', { id: p.id, result });
});

view.on('copy', (p: { text?: unknown }) => { if (typeof p?.text === 'string') safe('clipboard', () => Game.setClipboard(p.text as string), false); });
view.on('tpm', () => toMarker());
view.on('getloc', () => {
  const pos = safe('position', () => LocalPlayer.getPosition(), null);
  const rot = safe('rotation', () => LocalPlayer.getControlRotation(), null);
  if (!pos) return;
  const r = (n: number) => Math.round(n);
  safe('clipboard', () => Game.setClipboard(`"position": { "x": ${r(pos.x)}, "y": ${r(pos.y)}, "z": ${r(pos.z)} }, "yaw": ${r(rot?.yaw ?? 0)}`), false);
  emit('notice', { kind: 'info', key: 'admin.menu.positionCopied', seconds: 3 });
});

function toMarker() {
  const w = safe('map marker', () => Blips.waypoint(), null);
  if (!w) { emit('notice', { kind: 'info', key: 'admin.menu.markerFirst', seconds: 4 }); return; }
  core.callbacks.trigger('sb-admin:waypoint', { x: w.x, y: w.y, z: w.z })
    .then((r) => { const x = r as { ok?: boolean; error?: string }; if (x?.ok === false) emit('notice', { kind: 'info', text: x.error, seconds: 5 }); })
    .catch(() => { /* too quick */ });
}
core.on('sb-admin:tpm', () => toMarker());

core.on('sb-admin:clipboard', (p: { text?: unknown }) => {
  if (typeof p?.text === 'string') safe('clipboard', () => Game.setClipboard((p.text as string).slice(0, 500)), false);
});

// /doors: the server asks which of the game's doors are near; it only shows the answer back to this staff member.
core.on('sb-admin:doors', (p: { radius?: unknown }) => {
  const radius = Math.min(6000, Math.max(200, Number(p?.radius) || 1500));
  const doors = safe('listing doors', () => (typeof Doors === 'undefined' ? [] : Doors.list(radius))
    .filter((d) => !!d.id)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 15)
    .map((d) => ({ name: d.name, id: d.id, dist: d.dist / 100, locked: d.locked, level: d.lockLevel ?? null })), []);
  void core.callbacks.trigger('sb-admin:doorsNear', { doors }).catch(() => { /* too quick */ });
});

// Area locks staff opened or shut for everyone (/door area). The game keeps them for the session.
core.on('sb-admin:locks', (p: { locks?: unknown }) => {
  if (!Array.isArray(p?.locks) || typeof Doors === 'undefined') return;
  for (const l of p.locks.slice(0, 100) as { id?: unknown; unlocked?: unknown }[]) {
    if (typeof l?.id === 'string' && l.id) { const id = l.id; safe('setting an area lock', () => Doors.setLock(id, l.unlocked === true), false); }
  }
});

// The menu key. Defined as soon as the script loads (the game may only take new keybinds then),
// so it's under Controls for everyone; the server decides whether pressing it opens anything.
// We also listen to the key directly, in case the keybind never fires.
let menuKey = 'f7';
let keyDefined = safe('menu key', () => { Keybinds.define('admin', { label: 'Staff menu (staff only)', category: 'Spell-Box', key: menuKey }); return true; }, false);
const boundKey = () => (keyDefined ? safe('read menu key', () => Keybinds.getKey('admin'), null) : null) ?? menuKey;
let directKey: string | null = null;
const bindDirect = () => {
  const key = boundKey();
  if (!key || key === directKey || typeof Key === 'undefined') return;
  if (directKey) { const k = directKey; safe('unbind menu key', () => Key.unbind(k, 'down', onMenuKey), false); }
  directKey = safe('bind menu key', () => { Key.bind(key, 'down', onMenuKey); return key; }, null);
};
core.on('sb-admin:staff', (p: { key?: string }) => {
  if (typeof p?.key === 'string' && p.key && p.key !== menuKey && !keyDefined) {
    menuKey = p.key;
    keyDefined = safe('menu key', () => { Keybinds.define('admin', { label: 'Staff menu (staff only)', category: 'Spell-Box', key: menuKey }); return true; }, false);
  }
  bindDirect();
});

/* ---------------- what anyone can get ---------------- */

core.on('sb-admin:notice', (p: unknown) => emit('notice', p));

core.on('sb-admin:warn', (p: unknown) => {
  emit('warn', p);
  warnOpen = true;
  focus();
});
view.on('ack', (p: { ref?: unknown }) => {
  if (typeof p?.ref === 'string') core.callbacks.trigger('sb-admin:ack', { ref: p.ref }).catch(() => { /* saved next time */ });
});
view.on('warn-done', () => { warnOpen = false; focus(); });

core.on('sb-admin:freeze', (p: { on?: boolean; text?: string }) => {
  const on = p?.on === true;
  hold('frozen', on);
  if (on) safe('stopping', () => LocalPlayer.clearVelocity(), undefined);
  emit('frozen', { on, text: String(p?.text ?? '') });
});

/* ---------------- session numbers over heads ---------------- */

let labelled = new Set<number>();
core.on('sb-admin:ids', (p: { on?: boolean; list?: { id: number; text: string }[] }) => {
  if (!p?.on) {
    for (const id of labelled) safe('clearing a label', () => Nametags.clearLabel(id), undefined);
    labelled = new Set();
    return;
  }
  const now = new Set<number>();
  for (const e of p.list ?? []) {
    if (typeof e?.id !== 'number') continue;
    now.add(e.id);
    safe('labelling', () => Nametags.setLabel(e.id, String(e.text).slice(0, 64), 20_000, 0xFFF4DC8A), undefined);
  }
  for (const id of labelled) if (!now.has(id)) safe('clearing a label', () => Nametags.clearLabel(id), undefined);
  labelled = now;
});

/* ---------------- noclip ---------------- */

/** cm per second. */
const SPEED = { normal: 1500, fast: 6000, slow: 300 };
const TICK = 16;

let timer = -1;
let last = 0;
/** Flip a hair each idle tick: a body that never moves reads to the game as stuck in a fall. */
let nudge = 1;
let noclipKey = false;

/**
 * The modifier keys go by a few spellings. Work out once which of them this build knows (getLabel
 * throws for a name it doesn't), so a noclip tick asks about a handful of keys instead of a dozen.
 */
const known = new Map<string, string[]>();
const spellings = (keys: string[]): string[] => {
  const id = keys.join('|');
  let ok = known.get(id);
  if (!ok) {
    ok = keys.filter((k) => { try { Key.getLabel(k); return true; } catch { return false; } });
    if (!ok.length) ok = keys;
    known.set(id, ok);
  }
  return ok;
};
/** Any of these names held. */
const down = (...keys: string[]) => spellings(keys).some((k) => { try { return Key.isDown(k); } catch { return false; } });
const SHIFT = ['leftshift', 'lshift', 'shift'];
const CTRL = ['leftcontrol', 'leftctrl', 'lctrl', 'ctrl', 'control'];
const ALT = ['leftalt', 'lalt', 'alt'];

function step(): void {
  const now = Date.now();
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const pos = LocalPlayer.getPosition();
  const rot = LocalPlayer.getControlRotation();
  if (!pos || !rot) return;

  const yaw = (rot.yaw * Math.PI) / 180;
  const pitch = (rot.pitch * Math.PI) / 180;
  // Forward follows the camera, pitch included, so looking up and pressing W climbs.
  const fwd = { x: Math.cos(pitch) * Math.cos(yaw), y: Math.cos(pitch) * Math.sin(yaw), z: Math.sin(pitch) };
  const right = { x: -Math.sin(yaw), y: Math.cos(yaw) };

  let x = 0, y = 0, z = 0;
  if (down('w')) { x += fwd.x; y += fwd.y; z += fwd.z; }
  if (down('s')) { x -= fwd.x; y -= fwd.y; z -= fwd.z; }
  if (down('d')) { x += right.x; y += right.y; }
  if (down('a')) { x -= right.x; y -= right.y; }
  if (down('space', 'spacebar')) z += 1;
  if (down(...CTRL)) z -= 1;

  const len = Math.hypot(x, y, z);
  if (len < 0.001) {
    nudge = -nudge;
    LocalPlayer.setPosition(pos.x, pos.y, pos.z + nudge * 0.5);
  } else {
    const speed = down(...SHIFT) ? SPEED.fast : down(...ALT) ? SPEED.slow : SPEED.normal;
    const d = (speed * dt) / len;
    LocalPlayer.setPosition(pos.x + x * d, pos.y + y * d, pos.z + z * d);
  }
  LocalPlayer.setRotation(rot.yaw);
  LocalPlayer.clearVelocity();
  // Keep the fall the game measures short, or landing from a long flight would hurt.
  LocalPlayer.resetFall();
}

/** Body off the ground and out of everyone's way: shared by noclip and spectating. */
function float(on: boolean, why: string) {
  if (on) {
    LocalPlayer.setCollision(false);
    LocalPlayer.suspendGravity();
    LocalPlayer.clearVelocity();
  } else {
    LocalPlayer.resetFall();
    LocalPlayer.clearVelocity();
    LocalPlayer.setCollision(true);
    LocalPlayer.restoreGravity();
  }
  hold(why, on);
}

function startNoclip(): void {
  if (timer >= 0) return;
  float(true, 'noclip');
  last = Date.now();
  timer = setInterval(() => { try { step(); } catch (e) { console.error('[sb-admin] noclip step failed', e); } }, TICK);
}

function stopNoclip(): void {
  if (timer < 0) return;
  clearInterval(timer);
  timer = -1;
  float(false, 'noclip');
}

core.on('sb-admin:noclip', (p: { on?: unknown }) => {
  try {
    if (p?.on === true) startNoclip(); else stopNoclip();
    // Staff get a rebindable key the first time; other players never see the row.
    if (!noclipKey) {
      Keybinds.define('noclip', { label: 'Toggle noclip (staff)', category: 'Spell-Box', key: 'f8' });
      noclipKey = true;
    }
  } catch (e) {
    console.error('[sb-admin] noclip toggle failed', e);
  }
});

/* ---------------- spectating: the staff member's hidden body follows the target, the camera follows the body ---------------- */

let spec: { at: { x: number; y: number; z: number; yaw: number }; timer: number; asked: boolean } | null = null;

function specStep() {
  if (!spec) return;
  const pos = LocalPlayer.getPosition();
  if (!pos) return;
  const yaw = (spec.at.yaw * Math.PI) / 180;
  // Behind and above them, so the camera looks over their shoulder.
  const goal = { x: spec.at.x - Math.cos(yaw) * 380, y: spec.at.y - Math.sin(yaw) * 380, z: spec.at.z + 170 };
  const far = Math.hypot(goal.x - pos.x, goal.y - pos.y, goal.z - pos.z) > 5000;
  const k = far ? 1 : 0.12;
  LocalPlayer.setPosition(pos.x + (goal.x - pos.x) * k, pos.y + (goal.y - pos.y) * k, pos.z + (goal.z - pos.z) * k);
  LocalPlayer.clearVelocity();
  LocalPlayer.resetFall();
  if (!spec.asked && down('backspace', 'back')) {
    spec.asked = true;
    core.callbacks.trigger('sb-admin:act', { action: 'spectate', target: 'stop' }).catch(() => { if (spec) spec.asked = false; });
  }
}

core.on('sb-admin:spectate', (p: { on?: boolean; at?: { x: number; y: number; z: number; yaw: number }; label?: string }) => {
  try {
    if (p?.on && p.at) {
      if (!spec) {
        stopNoclip();
        float(true, 'spectate');
        spec = { at: p.at, timer: setInterval(() => { try { specStep(); } catch (e) { console.error('[sb-admin] spectate step failed', e); } }, TICK), asked: false };
        closeMenu();
      }
      spec.at = p.at;
      emit('spectate', { on: true, label: p.label });
    } else if (spec) {
      clearInterval(spec.timer);
      spec = null;
      float(false, 'spectate');
      emit('spectate', { on: false });
    }
  } catch (e) {
    console.error('[sb-admin] spectate failed', e);
  }
});

/* ---------------- keys ---------------- */

/** F7 (or whatever it's bound to): open or close the staff menu. The keybind and the raw key can both fire. */
let lastMenuKey = 0;
function onMenuKey() {
  const now = Date.now();
  if (now - lastMenuKey < 300) return;
  lastMenuKey = now;
  if (menuOpen) return closeMenu();
  if (otherScreen()) return;
  core.callbacks.trigger('sb-admin:key').catch((e) => console.warn('[sb-admin] menu key', e));
}

/** Another Spell-Box screen has the keyboard (the creator uses F7 for its camera panel): F7 leaves it alone. */
const otherScreen = () => {
  try {
    const owner = core.focus?.report().owner ?? null;
    return !!owner && !owner.startsWith('sb-admin');
  } catch { return false; }
};

bindDirect();
core.onPlayerData?.(() => bindDirect());

Events.on('keybindPressed', (id) => {
  if (id === 'noclip') Events.emitServer('sb-admin:noclipKey', {});
  if (id === 'admin') onMenuKey();
});


// Back to character select: nothing staff-side stays switched on in this body.
core.on('characters', () => {
  closeMenu();
  stopNoclip();
  if (spec) { clearInterval(spec.timer); spec = null; float(false, 'spectate'); emit('spectate', { on: false }); }
});

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  admin: liveKey('admin', menuKey), noclip: liveKey('noclip', 'f8'),
}));
