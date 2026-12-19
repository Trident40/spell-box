import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type AurorWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
const safe = (what: string, fn: () => unknown) => { try { fn(); } catch (e) { console.warn(`[sb-auror] ${what}: ${(e as Error)?.message ?? e}`); } };

/** The game, as sb-auror sees it. A missing player or API is "nothing happened", never a crash. */
const world: AurorWorld = {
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
    try { return p.hold({ owner, x: at.x, y: at.y, z: at.z, radius, radiusZ: Math.max(300, radius), mode: 'clamp' }); } catch (e) { console.warn(`[sb-auror] hold: ${(e as Error)?.message ?? e}`); return false; }
  },
  release(source, owner) { safe('release', () => player(source)?.release(owner)); },
  follow(source, leader, distance) {
    const p = player(source);
    if (!p) return false;
    try { return p.follow(leader, { owner: 'sb-auror', gait: 'walk', distanceCm: distance, lockInput: true }); } catch (e) { console.warn(`[sb-auror] follow: ${(e as Error)?.message ?? e}`); return false; }
  },
  stopFollow(source) { safe('stop follow', () => player(source)?.stopMoving('sb-auror')); },
  teleport(source, at) { safe('teleport', () => player(source)?.teleport(at.x, at.y, at.z)); },
  holster(source) { safe('holster', () => player(source)?.wand.unequip()); },
  clip(source, clipPath) {
    safe('clip', () => {
      const p = player(source);
      if (!p) return;
      if (clipPath) p.playClip(clipPath, { loop: true, hold: true }); else p.stopClip();
    });
  },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world }))
  .then((auror) => {
    Exports.register('auror', auror.api);
    // sb-3rdeye restarting forgets everyone's options: put ours back when it's up again.
    // A restart mid-sentence keeps the time served so far (it's otherwise written every 30 seconds).
    Events.on('resourceStop', (name: unknown) => { if (name === 'sb-auror') void auror.flush(); });
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => auror.attachEye(), 1000); if (name === 'sb-billboards') setTimeout(() => void auror.paintBoards(), 2000); });
  })
  .catch((e: Error) => { console.error(`[sb-auror] failed to start: ${e.message}`); reportServerError('sb-auror', e, { context: 'starting up' }); });
