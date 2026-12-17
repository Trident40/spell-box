import fs from 'node:fs';
import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ client: 'client/main.ts', ui: 'ui' });
fs.copyFileSync('ui/crest.svg', 'dist/ui/crest.svg');
