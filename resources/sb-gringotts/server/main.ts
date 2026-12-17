import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => Exports.register('gringotts', register(sb, { resourceDir })))
  .catch((e: Error) => { console.error(`[sb-gringotts] failed to start: ${e.message}`); reportServerError('sb-gringotts', e, { context: 'starting up' }); });
