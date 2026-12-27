import path from 'node:path';
import { getAuror, getLeveling, getSchool, getShops, getThirdEye, waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';
import type { TasksWorld } from './tasks.js';

const resourceDir = path.resolve(__dirname, '..');

declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
/** A neighbour that isn't running (or is mid-restart) is simply "no". */
const ask = <T>(fn: () => T, otherwise: T): T => { try { return fn(); } catch { return otherwise; } };

/** The game and the neighbouring resources, as the task rounds see them. */
const world: TasksWorld = {
  where(source) {
    try {
      const loc = player(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
  clip(source, clipPath) {
    try {
      const p = player(source);
      if (!p) return;
      if (clipPath) p.playClip(clipPath, { loop: true, hold: true }); else p.stopClip();
    } catch (e) { console.warn(`[sb-jobs] work animation: ${(e as Error)?.message ?? e}`); }
  },
  eye: () => ask(() => getThirdEye(), undefined),
  shops: () => ask(() => getShops(), undefined),
  // In ropes, or locked up: no work gets done.
  restrained: (p) => ask(() => { const auror = getAuror(); return !!auror && (auror.isRestrained(p) || !!auror.custody(p.citizenId)); }, false),
  away: (p) => ask(() => !!getLeveling()?.isAway(p), false),
  schoolDay: () => ask(() => { const day = getSchool()?.day(); return day && day.enabled ? day.kind : null; }, null),
};

waitForSpellBox()
  .then((sb) => {
    const jobs = register(sb, { resourceDir, world });
    Exports.register('jobs', jobs);
    // sb-3rdeye restarting forgets every option: put the task points back when it's up again.
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => jobs.hookEye(), 1000); });
  })
  .catch((e: Error) => { console.error(`[sb-jobs] failed to start: ${e.message}`); reportServerError('sb-jobs', e, { context: 'starting up' }); });
