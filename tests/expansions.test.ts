import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { expansionError } from '../packages/sdk/src/expansion-version.js';

test('expansions compare numeric core versions and explain how to upgrade', () => {
  const check = (found?: string) => expansionError('sb-demo', found, '0.2.38');
  for (const found of ['0.2.38', '0.2.38-beta', '0.2.100', '0.10.0', '1.0.0']) assert.equal(check(found), undefined);
  for (const found of ['0.2.9', '0.1.99', '0.2.37-beta', 'bad', undefined]) {
    assert.equal(check(found)?.message, `sb-demo needs Spell-Box 0.2.38 or newer. Found ${found ?? 'unknown'}. Update Spell-Box.`);
  }
});

test('expansion archive mirrors only the staged resource and is reproducible', async t => {
  const script = new URL('../scripts/expansions.mjs', import.meta.url);
  const { packageExpansions } = await import(script.href);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expansion-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'resources/sb-creatures');
  const fixture = ['package.json', 'dist/server.js', 'dist/client.js', 'dist/ui/index.html', 'images/é.png'];
  fs.mkdirSync(path.join(root, 'resources/sb-core'), { recursive: true });
  // Every other expansion is packaged alongside: a bare folder is enough for those.
  fs.mkdirSync(path.join(root, 'resources/sb-voicecast'), { recursive: true });
  fs.writeFileSync(path.join(root, 'resources/sb-voicecast/package.json'), '{}');
  fs.mkdirSync(path.join(root, 'expansions'));
  fs.writeFileSync(path.join(root, 'expansions/old.zip'), '');
  for (const file of fixture) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), file);
  }
  const pack = () => {
    packageExpansions(root, '0.2.38');
    assert.deepEqual(fs.readdirSync(path.join(root, 'expansions')).sort(), ['sb-creatures-0.2.38.zip', 'sb-voicecast-0.2.38.zip']);
    return fs.readFileSync(path.join(root, 'expansions/sb-creatures-0.2.38.zip'));
  };
  const zip = pack();
  fs.utimesSync(path.join(dir, 'package.json'), 1, 1);
  assert.deepEqual(pack(), zip);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), fixture.length + 1);
  let pos = zip.readUInt32LE(end + 16);
  for (const key of ['INSTALL.txt', ...fixture.map(f => 'sb-creatures/' + f)].sort()) {
    assert.equal(zip.readUInt32LE(pos), 0x02014b50);
    const local = zip.readUInt32LE(pos + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const len = zip.readUInt16LE(pos + 28);
    assert.equal(zip.toString('utf8', pos + 46, pos + 46 + len), key);
    const start = local + 30 + len;
    const data = zip.subarray(start, start + zip.readUInt32LE(pos + 24));
    assert.equal(crc32(data), zip.readUInt32LE(pos + 16));
    if (key === 'INSTALL.txt') assert.match(data.toString(), /Spell-Box 0\.2\.38/);
    else assert.deepEqual(data, fs.readFileSync(path.join(root, 'resources', key)));
    pos += 46 + len;
  }
  assert.equal(pos, end);
});
