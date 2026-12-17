import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => Exports.register('jobs', register(sb, { resourceDir })))
  .catch((e: Error) => { console.error(`[sb-jobs] failed to start: ${e.message}`); reportServerError('sb-jobs', e, { context: 'starting up' }); });
