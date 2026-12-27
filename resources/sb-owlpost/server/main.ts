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
})).then((api) => Exports.register('owlPost', api))
  .catch((e) => { console.error('[sb-owlpost] startup failed', e); reportServerError('sb-owlpost', e, { context: 'starting up' }); });
