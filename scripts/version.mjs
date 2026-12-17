// One version for all of Spell-Box. The root package.json holds it; everything else copies it.
//
//   node scripts/version.mjs            prints the version
//   node scripts/version.mjs 0.3.0      sets it everywhere (every package.json + the sdk's version.ts)
//   node scripts/version.mjs --check    fails if anything has drifted (pnpm verify runs this)
//
// The example resources under examples/ keep their own versions: they're stand-ins for
// someone else's resource, not part of Spell-Box.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// Same rule the server count uses, so every version we ship is one it accepts.
const SEMVER = /^\d{1,3}\.\d{1,3}\.\d{1,3}(-[0-9a-z.]{1,20})?$/;
const sdkVersionFile = path.join(root, 'packages', 'sdk', 'src', 'version.ts');

function manifests() {
  const list = [path.join(root, 'package.json'), path.join(root, 'tests', 'package.json')];
  for (const dir of ['packages', 'resources']) {
    for (const name of fs.readdirSync(path.join(root, dir)).sort()) {
      const file = path.join(root, dir, name, 'package.json');
      if (fs.existsSync(file)) list.push(file);
    }
  }
  return list;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const rel = (file) => path.relative(root, file);
const sdkSource = (v) => `// Written by scripts/version.mjs. Change the version with \`pnpm set-version <x.y.z>\`, not by hand.\n\n/** The Spell-Box version this was built from. Every sb-* resource in a release carries the same one. */\nexport const SPELLBOX_VERSION = '${v}';\n`;

const arg = process.argv[2];
const current = readJson(path.join(root, 'package.json')).version;

if (!arg) {
  console.log(current);
} else if (arg === '--check') {
  const wrong = [];
  for (const file of manifests()) {
    const v = readJson(file).version;
    if (v !== current) wrong.push(`${rel(file)} says ${v}`);
  }
  const sdk = fs.existsSync(sdkVersionFile) ? fs.readFileSync(sdkVersionFile, 'utf8') : '';
  if (sdk !== sdkSource(current)) wrong.push(`${rel(sdkVersionFile)} is out of date`);
  if (wrong.length) {
    console.error(`Spell-Box is ${current}, but:\n  - ${wrong.join('\n  - ')}\nRun: pnpm set-version ${current}`);
    process.exit(1);
  }
  console.log(`Spell-Box ${current}: every resource matches`);
} else {
  const next = arg.replace(/^v/, '');
  if (!SEMVER.test(next)) {
    console.error(`"${arg}" isn't a version. Use major.minor.patch, like 0.3.0 (or 0.3.0-beta.1)`);
    process.exit(1);
  }
  for (const file of manifests()) {
    // Swap just the value so the rest of the file (key order, spacing) stays as it was.
    const text = fs.readFileSync(file, 'utf8');
    const updated = text.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${next}"`);
    if (updated === text && readJson(file).version !== next) throw new Error(`${rel(file)} has no "version" field`);
    fs.writeFileSync(file, updated);
  }
  fs.writeFileSync(sdkVersionFile, sdkSource(next));
  console.log(`Spell-Box ${current} -> ${next}`);
}
