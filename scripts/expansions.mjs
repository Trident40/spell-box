import fs from 'node:fs';
import path from 'node:path';
import { storeZip } from './store-zip.mjs';

export const expansions = new Map([
  ['sb-creatures', [
    'Start sb-creatures after sb-core and sb-ui and before sb-shops.',
    'Give staff the admin.creatures permission.',
    'To sell feed, add "creature_feed": "1s" to catalogues.hogwarts_kitchens.items in sb-shops/config/shops.json. Reload and restock the shop.',
  ]],
  ['sb-voicecast', [
    'Start sb-voicecast after sb-core, sb-ui and sb-spells.',
    'Voice casting needs ArcaneMP 1.21 or newer, on the server and on every player who wants to use it.',
    'Players switch it on for themselves with /voicecast or the N key. Settings are in sb-voicecast/config/voicecast.json.',
  ]],
]);

function install(name, version, notes) {
  const steps = [
    'Check your Spell-Box version in the startup log. Update Spell-Box first if it is older.',
    'Stop the server. Back up your config and data.',
    `Copy the ${name} folder into your server's resources folder. Keep your existing config if you are updating.`,
    `List ${name} once in your server config. ${notes[0]}`,
    'Start the server and check the log. The first start creates the default config.',
    ...notes.slice(1),
  ];
  return Buffer.from([`${name} ${version} for Spell-Box`, '', `${name} needs Spell-Box ${version} or newer.`, '',
    ...steps.map((step, i) => `${i + 1}. ${step}`), '',
    `https://trident40.github.io/spell-box-docs/modules/${name}`, ''].join('\n'));
}

function collect(files, dir, prefix) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Expected directory: ${dir}`);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const key = prefix + '/' + entry.name;
    if (/[\\:]/.test(entry.name)) throw new Error(`Unsafe archive path: ${key}`);
    if (entry.isDirectory()) collect(files, file, key);
    else if (entry.isFile()) files.set(key, fs.readFileSync(file));
    else throw new Error(`Cannot archive ${file}`);
  }
}

export function packageExpansions(build, version) {
  const out = path.join(build, 'expansions');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const [name, notes] of expansions) {
    const files = new Map([['INSTALL.txt', install(name, version, notes)]]);
    collect(files, path.join(build, 'resources', name), name);
    const filename = `${name}-${version}.zip`;
    fs.writeFileSync(path.join(out, filename), storeZip(files));
    console.log(`packaged expansion -> build/expansions/${filename}`);
  }
}
