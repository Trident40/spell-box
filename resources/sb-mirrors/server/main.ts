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
})).then(({ api, stop }) => {
  Exports.register('mirrors', api);
  Events.on('resourceStop', name => { if (name === 'sb-mirrors') stop(); });
}).catch(e => {
  console.error('[sb-mirrors] startup failed', e);
  reportServerError('sb-mirrors', e, { context: 'starting up' });
});
