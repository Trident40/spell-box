import fs from 'node:fs';
import path from 'node:path';
import { build, transform } from 'esbuild';
import { buildResource } from '../../scripts/build-resource.mjs';

await buildResource({ client: 'client/main.ts', ui: 'ui' });
fs.copyFileSync('ui/crest.svg', 'dist/ui/crest.svg');

/*
 * The login page is the first thing every player waits on, so it gets a leaner page than the
 * shared build gives: minified, and carrying only the glyphs it draws instead of the whole set
 * (that set is most of the bundle). The house crest pictures aren't used here at all.
 */
const uiKitSrc = path.resolve('..', '..', 'packages', 'ui-kit', 'src');
const sources = [path.resolve('ui', 'app.ts'), ...fs.readdirSync(uiKitSrc).filter((f) => f.endsWith('.ts') && !f.includes('.data.')).map((f) => path.join(uiKitSrc, f))];
const wanted = new Set(['sparkle']); // the fallback for a name that isn't there
for (const file of sources) {
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/glyph(?:Markup|Url)?\(\s*'([a-z0-9-]+)'/g)) wanted.add(m[1]);
}

const dataFile = path.join(uiKitSrc, 'glyphs.data.ts');
const { code } = await transform(fs.readFileSync(dataFile, 'utf8'), { loader: 'ts', format: 'cjs' });
const mod = { exports: {} };
new Function('module', 'exports', code)(mod, mod.exports);
const all = mod.exports.GLYPH_DATA;
const missing = [...wanted].filter((n) => !all[n]);
if (missing.length) throw new Error(`sb-login uses glyphs that don't exist: ${missing.join(', ')}`);
const subset = Object.fromEntries([...wanted].sort().map((n) => [n, all[n]]));

await build({
  entryPoints: ['ui/app.ts'], outfile: 'dist/ui/app.js', bundle: true, minify: true, legalComments: 'inline',
  logLevel: 'warning', sourcemap: false, platform: 'browser', target: 'chrome110', format: 'iife',
  plugins: [{
    name: 'login-glyphs',
    setup(b) {
      b.onLoad({ filter: /glyphs\.data\.ts$/ }, () => ({ contents: `export const GLYPH_DATA = ${JSON.stringify(subset)};`, loader: 'js' }));
    },
  }],
});
fs.rmSync('dist/ui/crests', { recursive: true, force: true });
