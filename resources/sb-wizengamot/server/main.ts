import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type CourtWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
const safe = (what: string, fn: () => unknown) => { try { fn(); } catch (e) { console.warn(`[sb-wizengamot] ${what}: ${(e as Error)?.message ?? e}`); } };

/** The game, as sb-wizengamot sees it. A missing player or API is "nothing happened", never a crash. */
const world: CourtWorld = {
  position(source) {
    const p = player(source)?.position;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  },
  area(source) {
    try { return player(source)?.location()?.areaId ?? null; } catch { return null; }
  },
  hold(source, owner, at, radius) {
    const p = player(source);
    if (!p) return false;
    try { return p.hold({ owner, x: at.x, y: at.y, z: at.z, radius, radiusZ: Math.max(300, radius), mode: 'clamp' }); } catch (e) { console.warn(`[sb-wizengamot] hold: ${(e as Error)?.message ?? e}`); return false; }
  },
  release(source, owner) { safe('release', () => player(source)?.release(owner)); },
  teleport(source, at) { safe('teleport', () => player(source)?.teleport(at.x, at.y, at.z)); },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world }))
  .then((court) => {
    Exports.register('wizengamot', court.api);
    // A hearing cut short by a restart goes back on the list, with a line in the record.
    Events.on('resourceStop', (name: unknown) => { if (name === 'sb-wizengamot') void court.stop(); });
    Events.on('resourceStart', (name: unknown) => {
      if (name === 'sb-3rdeye') setTimeout(() => court.attachEye(), 1000);
      if (name === 'sb-billboards') setTimeout(() => void court.paintBoards(), 2000);
      // sb-auror forgets the charges other resources added when it restarts.
      if (name === 'sb-auror') setTimeout(() => court.addCharges(), 1500);
    });
  })
  .catch((e: Error) => { console.error(`[sb-wizengamot] failed to start: ${e.message}`); reportServerError('sb-wizengamot', e, { context: 'starting up' }); });
