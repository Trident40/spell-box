import path from 'node:path';
import { getThirdEye, reportServerError, waitForSpellBox } from '@spellbox/sdk';
import { register, type ProphetWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

/** The game, as sb-prophet sees it: only where people stand, so a newsstand knows who is at it. */
const world: ProphetWorld = {
  where(source) {
    try {
      const loc = PlayerManager.getById(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world, eye: () => getThirdEye() }))
  .then((prophet) => {
    Exports.register('prophet', prophet.api);
    // sb-3rdeye restarting forgets every zone: put the newsstands back when it's up again.
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => prophet.hookEye(), 1000); });
    Events.on('resourceStop', (name: unknown) => { if (name === 'sb-prophet') void prophet.flush(); });
  })
  .catch((e: Error) => { console.error(`[sb-prophet] failed to start: ${e.message}`); reportServerError('sb-prophet', e, { context: 'starting up' }); });
