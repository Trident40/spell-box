import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui' });
fs.copyFileSync('shared/panel.css', 'dist/ui/panel.css');

// The web panel: the same theme and staff screens, served by sb-admin's own little web server.
const uiKit = path.resolve(import.meta.dirname, '..', '..', 'packages', 'ui-kit');
await build({ entryPoints: ['web/app.ts'], outfile: 'dist/web/app.js', bundle: true, minify: true, platform: 'browser', target: 'es2022', format: 'iife', legalComments: 'inline', logLevel: 'warning' });
fs.copyFileSync('web/index.html', 'dist/web/index.html');
fs.copyFileSync('web/style.css', 'dist/web/style.css');
fs.copyFileSync('shared/panel.css', 'dist/web/panel.css');
fs.copyFileSync(path.join(uiKit, 'theme.css'), 'dist/web/theme.css');
fs.cpSync(path.join(uiKit, 'fonts'), 'dist/web/fonts', { recursive: true });
console.log('built sb-admin web panel');
