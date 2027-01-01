import path from 'node:path';
import { reportServerError, waitForSpellBox } from '@spellbox/sdk';
import { register } from './register.js';

waitForSpellBox().then(sb => register(sb, {
  resourceDir: path.resolve(__dirname, '..'),
  where(source) {
    const player = PlayerManager.getById(source);
    const loc = player?.location();
    return player && loc ? { area: loc.areaId, world: player.virtualWorld, x: loc.x, y: loc.y, z: loc.z } : null;
  },
})).then(({ api, stop, attachEye }) => {
  Exports.register('ministry', api);
  Events.on('resourceStart', name => { if (name === 'sb-3rdeye') setTimeout(attachEye, 1000); });
  Events.on('resourceStop', name => { if (name === 'sb-ministry') stop(); });
}).catch(e => {
  console.error('[sb-ministry] startup failed', e);
  reportServerError('sb-ministry', e, { context: 'starting up' });
});

