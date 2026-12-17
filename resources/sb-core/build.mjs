import { buildResource } from '../../scripts/build-resource.mjs';

// Optional database drivers are only loaded when the config picks them.
await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui', external: ['pg', 'better-sqlite3'] });
