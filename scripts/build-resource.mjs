// Shared esbuild setup for the resources in this repo. Each resource's build.mjs calls this.
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { expansions } from './expansions.mjs';

const uiKit = path.resolve(import.meta.dirname, '..', 'packages', 'ui-kit');
const common = { bundle: true, legalComments: 'inline', logLevel: 'warning', sourcemap: false };

/**
 * @param {object} o
 * @param {string} [o.server] server entry (bundled to dist/server.js, CommonJS for ArcaneMP's Node 22)
 * @param {string} [o.client] client entry (dist/client.js, an IIFE for the game's V8)
 * @param {string} [o.ui] folder with app.ts + index.html (dist/ui/, plus the ui-kit theme, fonts and house crests)
 * @param {string[]} [o.external] server packages to leave out of the bundle
 */
export async function buildResource({ server, client, ui, external = [] }) {
  fs.rmSync('dist', { recursive: true, force: true });
  if (server) {
    const name = path.basename(process.cwd());
    // Only expansions use the version-checked SDK entry. Leave SDK subpaths alone.
    const guard = expansions.has(name)
      ? {
          define: { __SPELLBOX_EXPANSION__: JSON.stringify(name) },
          plugins: [{ name: 'expansion-sdk', setup(builder) {
            builder.onResolve({ filter: /^@spellbox\/sdk$/ }, () => ({
              path: path.resolve(import.meta.dirname, '../packages/sdk/src/expansion-version.ts'),
            }));
          } }],
        }
      : {};
    await build({ ...common, ...guard, entryPoints: [server], outfile: 'dist/server.js', platform: 'node', target: 'node22', format: 'cjs', external: ['node:*', ...external] });
  }
  if (client) {
    await build({ ...common, entryPoints: [client], outfile: 'dist/client.js', platform: 'neutral', target: 'es2022', format: 'iife' });
  }
  if (ui) {
    await build({ ...common, entryPoints: [path.join(ui, 'app.ts')], outfile: 'dist/ui/app.js', platform: 'browser', target: 'chrome110', format: 'iife' });
    fs.copyFileSync(path.join(ui, 'index.html'), 'dist/ui/index.html');
    fs.copyFileSync(path.join(uiKit, 'theme.css'), 'dist/ui/theme.css');
    fs.cpSync(path.join(uiKit, 'fonts'), 'dist/ui/fonts', { recursive: true });
    fs.cpSync(path.join(uiKit, 'crests'), 'dist/ui/crests', { recursive: true });
    if (fs.existsSync(path.join(ui, 'style.css'))) fs.copyFileSync(path.join(ui, 'style.css'), 'dist/ui/style.css');
  }
  console.log(`built ${path.basename(process.cwd())}`);
}
