import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => Exports.register('spells', register(sb, { resourceDir })))
  .catch((e: Error) => { console.error(`[sb-spells] failed to start: ${e.message}`); reportServerError('sb-spells', e, { context: 'starting up' }); });
