import path from 'node:path';
import { getOwlPost, getThirdEye, reportServerError, waitForSpellBox, RESOURCES } from '@spellbox/sdk';
import { register, type ChestKeeper, type HousingWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-housing] ${what}: ${(e as Error)?.message ?? e}`); return fallback; }
};

/** Players on their way to another map, and the world they belong in once they land. */
const landing = new Map<number, number>();
Events.on('playerMapTravelCompleted', (p) => {
  const world = landing.get(p.id);
  if (world === undefined) return;
  landing.delete(p.id);
  safe('setting the world after travel', () => p.setVirtualWorld(world), undefined);
});
Events.on('playerDisconnected', (p) => { landing.delete(p.id); });

/** The game, as sb-housing sees it. A missing player or API is "nothing happened", never a crash. */
const world: HousingWorld = {
  where(source) {
    const p = player(source);
    const loc = safe('reading a location', () => p?.location(), undefined);
    return p && loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z, yaw: loc.yaw, world: p.virtualWorld } : null;
  },
  move(source, spot, toWorld) {
    const p = player(source);
    if (!p) return false;
    const here = safe('reading a location', () => p.location(), undefined);
    if (here && spot.area && (here.areaId || 'Overland') !== spot.area) {
      // Another map: load it with them standing on the spot, then put them in the right world.
      landing.set(source, toWorld);
      return safe('map travel', () => p.travelToMap(spot.area, { position: { x: spot.x, y: spot.y, z: spot.z }, ...(spot.yaw !== undefined ? { yaw: spot.yaw } : {}) }) >= 0, false);
    }
    safe('setting the world', () => { if (p.virtualWorld !== toWorld) p.setVirtualWorld(toWorld); }, undefined);
    return safe('teleport', () => p.teleport({ x: spot.x, y: spot.y, z: spot.z }, undefined, undefined, spot.yaw !== undefined ? { yaw: spot.yaw } : undefined) >= 0, false);
  },
  setWorld(source, toWorld) {
    const p = player(source);
    if (p && p.virtualWorld !== toWorld) safe('setting the world', () => p.setVirtualWorld(toWorld), undefined);
  },
  door(selector, locked) {
    if (typeof Doors === 'undefined') return false;
    if (locked === null) return safe('letting go of a door', () => Doors.clear(selector), false);
    // A locked front door is also pulled shut; an unlocked one swings as the game likes.
    return safe('holding a door', () => Doors.set(selector, locked ? { locked: true, open: false } : { locked: false, open: null }), false);
  },
  allowUnlock(source, selector) {
    const p = player(source);
    if (!p || typeof Doors === 'undefined') return false;
    return safe('allowing a lock to be picked', () => Doors.allowUnlock(p, selector), false);
  },
};

const inventory = (): ChestKeeper | undefined => {
  try { return Imports.get(RESOURCES.inventory)?.inventory as ChestKeeper | undefined; } catch { return undefined; }
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world, eye: () => getThirdEye(), inventory, owlPost: () => getOwlPost() }))
  .then((housing) => {
    Exports.register('housing', housing.api);
    Events.on('doorUnlockRequest', (p, door) => {
      try { housing.doorTried(p.id, door.selector); } catch (e) { reportServerError('sb-housing', e, { source: p.id, context: 'a door was tried' }); }
    });
    Events.on('doorUnlocked', (p, door) => {
      try { housing.doorOpened(p.id, door); } catch (e) { reportServerError('sb-housing', e, { source: p.id, context: 'a door was opened' }); }
    });
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => housing.hookEye(), 1000); });
    Events.on('resourceStop', (name: unknown) => {
      if (String(name) !== 'sb-housing') return;
      // Nobody is left to answer for the locks, so the doors go back to being the game's own.
      housing.releaseDoors();
      void housing.flush();
    });
  })
  .catch((e: Error) => { console.error(`[sb-housing] failed to start: ${e.message}`); reportServerError('sb-housing', e, { context: 'starting up' }); });
