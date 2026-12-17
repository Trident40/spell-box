import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SPELLBOX_VERSION } from '@spellbox/sdk';
import { installedVersions, mismatchedVersions } from '../resources/sb-core/server/core/versions.js';
import { startSpellBox } from '../resources/sb-core/server/app.js';
import { FakeHost } from './fake-host.js';
import { boot } from './harness.js';

const root = path.resolve(import.meta.dirname, '..');
const rootVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version as string;

function serverWith(resources: Record<string, string | null>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-versions-'));
  for (const [name, version] of Object.entries(resources)) {
    fs.mkdirSync(path.join(dir, name));
    if (version !== null) fs.writeFileSync(path.join(dir, name, 'package.json'), JSON.stringify({ name, version }));
  }
  return path.join(dir, 'sb-core');
}

describe('one version for all of Spell-Box', () => {
  it('every resource, package and the sdk carry the root version', () => {
    const out = execFileSync(process.execPath, [path.join(root, 'scripts', 'version.mjs'), '--check'], { encoding: 'utf8' });
    assert.match(out, new RegExp(`Spell-Box ${rootVersion.replace(/\./g, '\\.')}`));
    assert.equal(SPELLBOX_VERSION, rootVersion);
  });

  it('sb-core reports it through the API', async () => {
    const w = await boot();
    try {
      assert.equal(w.sb.version, rootVersion);
    } finally { await w.stop(); }
  });

  it('reads the versions of the sb-* resources next to sb-core', () => {
    const core = serverWith({ 'sb-core': '0.3.0', 'sb-ui': '0.3.0', 'sb-school': '0.2.9', 'sb-broken': null, 'honeydukes': '1.0.0' });
    assert.deepEqual(installedVersions(core), [
      { name: 'sb-core', version: '0.3.0' }, { name: 'sb-school', version: '0.2.9' }, { name: 'sb-ui', version: '0.3.0' },
    ]);
    assert.deepEqual(mismatchedVersions(core, '0.3.0'), [{ name: 'sb-school', version: '0.2.9' }]);
  });

  it('warns at start when a resource is from another release', async () => {
    const core = serverWith({ 'sb-core': rootVersion, 'sb-ui': rootVersion, 'sb-gringotts': '0.0.1' });
    const lines: string[] = [];
    const sb = await startSpellBox(new FakeHost(core), {
      config: { database: { driver: 'sqlite', sqlite: { file: ':memory:' } }, accounts: { login: false }, counter: { enabled: false } },
      logSink: (l) => lines.push(l),
    });
    await sb.stop();
    const warning = lines.find((l) => l.includes("aren't Spell-Box"));
    assert.ok(warning, 'expected a version warning');
    assert.match(warning, /sb-gringotts \(0\.0\.1\)/);
    assert.doesNotMatch(warning, /sb-ui/);
  });

  it('stays quiet when everything matches', async () => {
    const lines: string[] = [];
    const w = await boot({ logSink: (l) => lines.push(l) });
    await w.stop();
    assert.ok(!lines.some((l) => l.includes("aren't Spell-Box")));
  });

  it('a missing folder is not an error', () => {
    assert.deepEqual(installedVersions('/nonexistent/place/sb-core'), []);
  });
});
