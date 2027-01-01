import path from 'node:path';
import { getSchool, reportServerError, RESOURCES, waitForSpellBox } from '@spellbox/sdk';
import { register } from './register.js';

// dist/server.js -> resource root, where config/ lives
const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => register(sb, {
    resourceDir,
    // Resources sit side by side, so sb-school's config is one folder over. Only read on the very first start.
    schoolConfigDir: path.resolve(resourceDir, '..', 'sb-school', 'config'),
    school: () => getSchool(),
  }))
  .then((sorting) => {
    Exports.register('sorting', sorting.api);
    // A restarted school tells the creator that staff do the sorting. Put the Hat's note back once it's up.
    Events.on('resourceStart', (name: unknown) => { if (name === RESOURCES.school) setTimeout(() => sorting.announce(), 2000); });
  })
  .catch((e: Error) => { console.error(`[sb-sorting] failed to start: ${e.message}`); reportServerError('sb-sorting', e, { context: 'starting up' }); });
