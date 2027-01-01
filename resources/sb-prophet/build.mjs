import fs from 'node:fs';
import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui' });

// The paper's own type: a blackletter masthead and a heavy headline face (both SIL Open Font License).
fs.cpSync('ui/type', 'dist/ui/type', { recursive: true });
