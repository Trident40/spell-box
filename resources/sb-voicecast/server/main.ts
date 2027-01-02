import path from 'node:path';
import { reportServerError, waitForSpellBox } from '@spellbox/sdk';
import { register } from './register.js';

waitForSpellBox()
  .then((sb) => Exports.register('voicecast', register(sb, { resourceDir: path.resolve(__dirname, '..') })))
  .catch((e: Error) => { console.error(`[sb-voicecast] failed to start: ${e.message}`); reportServerError('sb-voicecast', e, { context: 'starting up' }); });
