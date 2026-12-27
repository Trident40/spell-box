import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => {
    const menu = register(sb, { resourceDir });
    Exports.register('menu', menu.api);
    // Resources that started before us add their entries now (see `onMenu` in the SDK).
    menu.ready();
  })
  .catch((e: Error) => { console.error(`[sb-menu] failed to start: ${e.message}`); reportServerError('sb-menu', e, { context: 'starting up' }); });
