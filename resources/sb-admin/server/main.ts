import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type AdminWorld, type DoorWorld } from './register.js';
import type { MountWorld } from './mounts.js';

const resourceDir = path.resolve(__dirname, '..');
const warn = (what: string, e: unknown) => console.warn(`[sb-admin] ${what}: ${(e as Error)?.message ?? e}`);
const safe = <T>(what: string, fn: () => T, fallback: T): T => { try { return fn(); } catch (e) { warn(what, e); return fallback; } };

/** The bits of ArcaneMP sb-admin uses. Everything is wrapped: a missing API answers "couldn't", never crashes. */
const world: AdminWorld = {
  where(source) {
    const loc = safe('reading a position', () => PlayerManager.getById(source)?.location() ?? null, null);
    return loc ? { area: loc.areaId, x: loc.x, y: loc.y, z: loc.z, yaw: loc.yaw } : null;
  },
  name(source) {
    return safe('reading a name', () => PlayerManager.getById(source)?.nickname ?? 'unknown', 'unknown');
  },
  setGhost(source, on) {
    const p = PlayerManager.getById(source);
    if (!p) return;
    safe('ghosting', () => { p.setVisible(!on); p.setCollidable(!on); p.setInvulnerable(on); }, undefined);
  },
  setVisible(source, visible) {
    safe('visibility', () => PlayerManager.getById(source)?.setVisible(visible), undefined);
  },
  setInvulnerable(source, on) {
    safe('god mode', () => PlayerManager.getById(source)?.setInvulnerable(on), undefined);
  },
  land(source) {
    const p = PlayerManager.getById(source);
    const loc = p?.location();
    if (p && loc) safe('landing', () => p.teleport({ x: loc.x, y: loc.y, z: loc.z }, undefined, undefined, { yaw: loc.yaw, snapToGround: true, groundSnapDistance: 100000 }), 0);
  },
  teleport(source, spot, snap) {
    const p = PlayerManager.getById(source);
    if (!p) return false;
    const here = p.location();
    if (here && spot.area && here.areaId !== spot.area) {
      // Another map: load it with them standing on the spot.
      return safe('map travel', () => p.travelToMap(spot.area, { position: { x: spot.x, y: spot.y, z: spot.z }, yaw: spot.yaw }) >= 0, false);
    }
    const opts = snap ? { yaw: spot.yaw, snapToGround: true, groundSnapDistance: 100000 } : { yaw: spot.yaw };
    return safe('teleport', () => p.teleport({ x: spot.x, y: spot.y, z: spot.z }, undefined, undefined, opts) >= 0, false);
  },
  heal(source) {
    const p = PlayerManager.getById(source);
    if (!p) return false;
    return safe('healing', () => {
      if (p.isDead()) p.revive({ health: 'max' });
      p.setHealth('max');
      return true;
    }, false);
  },
  onNoclipKey(handler) {
    Events.onClient('sb-admin:noclipKey', (p) => handler(p.id));
  },
  clock() {
    return safe('reading the clock', () => ({ hour: World.hour, minute: World.minute, weather: World.weather, timeScale: World.timeScale }), null);
  },
  setTime: (h, m) => safe('setting the time', () => World.setTime(h, m, 0), false),
  setWeather: (name) => safe('setting the weather', () => World.setWeather(name), false),
  setTimeScale: (v) => safe('setting the time speed', () => World.setTimeScale(v), false),
  exit() {
    safe('stopping the process', () => process.exit(0), undefined);
  },
};

/** One inventory change, answered as what went wrong (or null). The game calls back when its own inventory has taken it. */
const settle = (what: string, fn: (done: (e: { code?: string; message?: string } | null) => void) => void) => new Promise<string | null>((resolve) => {
  const t = setTimeout(() => resolve('the game took too long to answer'), 15_000);
  const done = (problem: string | null) => { clearTimeout(t); resolve(problem); };
  try { fn((e) => done(e ? `${e.code ?? 'failed'}${e.message ? `: ${e.message}` : ''}` : null)); } catch (e) { warn(what, e); done((e as Error)?.message ?? String(e)); }
});

/** Brooms and mounts sit in the game's own inventory. Older servers have no catalog: then giving one says so. */
const mounts: MountWorld | undefined = typeof InventoryCatalog === 'undefined' ? undefined : {
  list: () => safe('listing mounts', () => InventoryCatalog.list({ kind: 'mount' }).map((d) => ({ id: d.itemId, type: d.itemType })), []),
  owned: (source) => safe('reading mounts', () => PlayerManager.getById(source)?.inventory.list().filter((r) => r.kind === 'mount').map((r) => r.itemId) ?? null, null),
  async give(source, id) {
    const p = PlayerManager.getById(source);
    if (!p) return 'not connected';
    const problem = await settle('giving a mount', (done) => p.inventory.give(id, 1, {}, (e) => done(e)));
    if (problem) return problem;
    // Into the hand, not the cupboard: the game rides whatever sits in the active holder. Best effort.
    const row = safe('reading mounts', () => p.inventory.list().find((r) => r.kind === 'mount' && r.itemId.toLowerCase() === id.toLowerCase()), undefined);
    const pair = row ? safe('reading mount holders', () => InventoryCatalog.holderPair(row.holder), null) : null;
    if (row && pair && row.holder.toLowerCase() === pair.storageHolder.toLowerCase()) {
      const moved = await settle('equipping a mount', (done) => p.inventory.move(row.itemId, { fromHolder: pair.storageHolder, toHolder: pair.activeHolder }, (e) => done(e)));
      if (moved) console.warn(`[sb-admin] ${id} was given to ${source} but not equipped: ${moved}`);
    }
    return null;
  },
  async take(source, id) {
    const p = PlayerManager.getById(source);
    if (!p) return 'not connected';
    const row = safe('reading mounts', () => p.inventory.list().find((r) => r.kind === 'mount' && r.itemId.toLowerCase() === id.toLowerCase()), undefined);
    if (!row) return null;
    return settle('taking a mount', (done) => p.inventory.remove(row.itemId, row.count, { variation: row.variation, unique: row.unique }, (e) => done(e)));
  },
};
if (mounts) world.mounts = mounts;

/** The game's doors. Older servers have no Doors: then /doors and /door say so. */
const doors: DoorWorld | undefined = typeof Doors === 'undefined' ? undefined : {
  set: (selector, locked) => safe('holding a door', () => (locked === null ? Doors.clear(selector) : Doors.set(selector, { locked })), false),
  held: (selector) => safe('reading a door', () => { const s = Doors.get(selector); return !!s && s.locked !== null; }, false),
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world, ...(doors ? { doors } : {}) }))
  .then((h) => {
    Exports.register('admin', h.api);
    // Stopped or restarted on its own: let go of the web panel's port, so the next start can have it.
    Events.on('resourceStop', (name) => { if (String(name) === 'sb-admin') void h.stop().catch((e) => warn('closing the web panel', e)); });
  })
  .catch((e: Error) => { console.error(`[sb-admin] failed to start: ${e.message}`); reportServerError('sb-admin', e, { context: 'starting up' }); });
