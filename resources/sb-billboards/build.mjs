import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ server: 'server/main.ts', client: 'client/main.ts', ui: 'ui' });

// The board designs: one small page that draws whichever design its address asks for.
const uiKit = path.resolve(import.meta.dirname, '..', '..', 'packages', 'ui-kit');
fs.mkdirSync('dist/boards', { recursive: true });
await build({ entryPoints: ['boards/boards.ts'], outfile: 'dist/boards/boards.js', bundle: true, platform: 'browser', target: 'chrome110', format: 'iife', legalComments: 'inline', logLevel: 'warning' });
fs.copyFileSync('boards/index.html', 'dist/boards/index.html');
fs.copyFileSync('boards/boards.css', 'dist/boards/boards.css');
fs.cpSync(path.join(uiKit, 'fonts'), 'dist/boards/fonts', { recursive: true });
