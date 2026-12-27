import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui' });
