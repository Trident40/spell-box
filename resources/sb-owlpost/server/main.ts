import path from 'node:path';
import { getThirdEye, reportServerError, RESOURCES, waitForSpellBox } from '@spellbox/sdk';
import { register } from './register.js';

waitForSpellBox().then((sb) => register(sb, {
  resourceDir: path.resolve(__dirname, '..'),
  where(source) {
    try {
      const loc = PlayerManager.getById(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
  inventory() {
    try { return !!Imports.get(RESOURCES.inventory)?.inventory; } catch { return false; }
  },
  eye: () => getThirdEye(),
  delivery: {
    beasts: () => typeof Beast === 'undefined' ? undefined : Beast,
    locate(source) {
      const player = PlayerManager.getById(source);
      const loc = player?.location();
      return player && loc ? { area: loc.areaId || 'Overland', world: player.virtualWorld, x: loc.x, y: loc.y, z: loc.z } : null;
    },
    now: Date.now,
    later(ms, fn) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    listen(hooks) {
      Events.on('beastMoveEnded', (beast, reason) => hooks.ended(beast.id, reason));
      Events.on('playerDisconnected', (player) => hooks.left(player.id));
      Events.on('playerLocationChanged', (player) => hooks.left(player.id));
      Events.on('resourceStop', (name) => { if (name === 'sb-owlpost') hooks.stop(); });
    },
  },
})).then((api) => Exports.register('owlPost', api))
  .catch((e) => { console.error('[sb-owlpost] startup failed', e); reportServerError('sb-owlpost', e, { context: 'starting up' }); });
