import path from 'node:path';
import { getAuror, getThirdEye, reportServerError, waitForSpellBox } from '@spellbox/sdk';
import { register, type CrimeWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };

/** Players the game says are on their knees (the near-death kneel), until it says they're up. */
const downed = new Set<number>();
Events.on('playerDowned', (p) => { downed.add(p.id); });
Events.on('playerDownedEnded', (p) => { downed.delete(p.id); });
Events.on('playerDisconnected', (p) => { downed.delete(p.id); });

/** The game, as sb-crime sees it. A missing player or API is "nothing happened", never a crash. */
const world: CrimeWorld = {
  where(source) {
    try {
      const loc = player(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', region: loc.regionId || '', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
  helpless(source) {
    try { return downed.has(source) || !!player(source)?.isRagdoll(); } catch { return false; }
  },
  effect(source, name, seconds) {
    try { return !!player(source)?.effects.apply(name, seconds); } catch (e) { console.warn(`[sb-crime] effect ${name}: ${(e as Error)?.message ?? e}`); return false; }
  },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world, eye: () => getThirdEye(), auror: () => getAuror() }))
  .then((crime) => {
    Exports.register('crime', crime.api);
    // Both forget what we told them when they restart: tell them again once they're up.
    Events.on('resourceStart', (name: unknown) => {
      if (name === 'sb-3rdeye') setTimeout(() => crime.hookEye(), 1000);
      if (name === 'sb-auror') setTimeout(() => crime.flagAll(), 1500);
    });
  })
  .catch((e: Error) => { console.error(`[sb-crime] failed to start: ${e.message}`); reportServerError('sb-crime', e, { context: 'starting up' }); });
