// Copies the built resources into build/resources/, ready to drop into a server, plus the SDK
// (build/sdk/) and the example resources (build/examples/) for people writing their own.
import fs from 'node:fs';
import path from 'node:path';
import { packageExpansions } from './expansions.mjs';

const root = path.resolve(import.meta.dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const out = path.join(root, 'build', 'resources');
fs.rmSync(out, { recursive: true, force: true });

for (const name of fs.readdirSync(path.join(root, 'resources'))) {
  const src = path.join(root, 'resources', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  if (manifest.version !== version) throw new Error(`${name} is ${manifest.version} but Spell-Box is ${version}. Run: pnpm set-version ${version}`);
  if (!fs.existsSync(path.join(src, 'dist'))) throw new Error(`${name} isn't built yet, run pnpm build first`);
  const dest = path.join(out, name);
  fs.mkdirSync(dest, { recursive: true });
  // Server owners get a manifest without dev stuff, and no node_modules (everything is bundled).
  const { devDependencies, dependencies, scripts, ...clean } = manifest;
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(clean, null, 2) + '\n');
  fs.cpSync(path.join(src, 'dist'), path.join(dest, 'dist'), { recursive: true });
  // Folders a resource ships to players besides dist/ (sb-billboards' images/), as listed in its manifest.
  for (const glob of manifest.mafiahub?.files ?? []) {
    const dir = glob.endsWith('/**') ? glob.slice(0, -3) : null;
    if (dir && !dir.startsWith('dist') && fs.existsSync(path.join(src, dir))) fs.cpSync(path.join(src, dir), path.join(dest, dir), { recursive: true });
  }
  for (const f of ['README.md']) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE'));
  console.log(`packaged ${name} ${version} -> build/resources/${name}`);
}
// The SDK and the example resource, so people building their own resources have everything in the download.
// Each example carries its own copy of the SDK and a standalone tsconfig, so the folder works
// wherever it's copied to, with no repo around it.
const standaloneTsconfig = (include, types) => JSON.stringify({
  compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, skipLibCheck: true, noEmit: true, types },
  include,
}, null, 2) + '\n';

const sdkOut = path.join(root, 'build', 'sdk');
fs.rmSync(sdkOut, { recursive: true, force: true });
fs.cpSync(path.join(root, 'packages', 'sdk', 'src'), path.join(sdkOut, 'src'), { recursive: true });
{
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'sdk', 'package.json'), 'utf8'));
  if (manifest.version !== version) throw new Error(`@spellbox/sdk is ${manifest.version} but Spell-Box is ${version}. Run: pnpm set-version ${version}`);
  const { devDependencies, scripts, ...clean } = manifest;
  fs.writeFileSync(path.join(sdkOut, 'package.json'), JSON.stringify(clean, null, 2) + '\n');
  fs.copyFileSync(path.join(root, 'packages', 'sdk', 'README.md'), path.join(sdkOut, 'README.md'));
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(sdkOut, 'LICENSE'));
  console.log(`packaged @spellbox/sdk ${version} -> build/sdk`);
}

const examplesOut = path.join(root, 'build', 'examples');
fs.rmSync(examplesOut, { recursive: true, force: true });
for (const name of fs.readdirSync(path.join(root, 'examples'))) {
  const src = path.join(root, 'examples', name);
  const dest = path.join(examplesOut, name);
  fs.cpSync(src, dest, { recursive: true, filter: (f) => !/[\\/](node_modules|dist)([\\/]|$)/.test(path.relative(root, f)) });
  const manifest = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  for (const deps of [manifest.dependencies, manifest.devDependencies]) {
    if (deps?.['@spellbox/sdk']) deps['@spellbox/sdk'] = 'file:./spellbox-sdk';
  }
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(dest, 'tsconfig.json'), standaloneTsconfig(['server'], ['node', '@hogwartsmp/types/server']));
  fs.cpSync(sdkOut, path.join(dest, 'spellbox-sdk'), { recursive: true });
  console.log(`packaged example ${name} -> build/examples/${name}`);
}

packageExpansions(path.join(root, 'build'), version);
fs.writeFileSync(path.join(root, 'build', 'VERSION'), version + '\n');
console.log(`Spell-Box ${version} is in build/ (resources/, sdk/, examples/)`);
