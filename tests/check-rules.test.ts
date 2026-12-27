import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const script = path.resolve(import.meta.dirname, '../scripts/check-rules.mjs');
const clean = {
  'client/main.ts': "catchErrors('sb-demo');\n// Web.focusView(1);",
  'ui/app.ts': "window.addEventListener('keydown', key);\nsend('ready');",
  'ui/guard.ts': 'window.addEventListener(name, handler); // check-rules: guarded',
  'locales/en.json': '{}',
  'locales/index.ts': "import en from './en.json';",
  'package.json': JSON.stringify({ mafiahub: { clientScripts: ['dist/client.js'], files: ['dist/ui/**', 'images/**'] } }),
  'build.mjs': "await buildResource({ client: 'client/main.ts', ui: 'ui' });",
  'ui/index.html': '',
  'images/logo.png': '',
};

function run(changes: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spellbox-rules-'));
  try {
    for (const [file, text] of Object.entries({ ...clean, ...changes })) {
      const dest = path.join(root, 'examples/sb-demo', file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
    }
    const manager = path.join(root, 'resources/sb-core/client/focus.ts');
    fs.mkdirSync(path.dirname(manager), { recursive: true });
    fs.writeFileSync(manager, 'Web.focusView(1);');
    const result = spawnSync(process.execPath, [script, root], { encoding: 'utf8' });
    if (result.error) throw result.error;
    return result;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('accepts a resource before building, including guarded events and static assets', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
});

const cases: [string, string, string, string[]][] = [
  ['raw client focus', 'client/tools/view.ts',
    'Web.createView({ focus: true });\nWeb.focusView(2);\nGame.lockControls(true);',
    ['view.ts:1: Use managed views', 'view.ts:1: Use managed focus', 'view.ts:2:', 'view.ts:3:']],
  ['wrong error label', 'client/main.ts', "catchErrors('other');", ["main.ts:1: Missing catchErrors('sb-demo')"]],
  ['missing ready', 'ui/app.ts', "const example = \"send('ready')\";", ['app.ts:1: Missing send']],
  ['unfiltered game events', 'ui/widgets/page.ts',
    "window.addEventListener('gameState', show);\ndocument.addEventListener(name, show);",
    ['page.ts:1: Use ui-kit', 'page.ts:2: Use ui-kit']],
  ['missing locale import', 'locales/de.json', '{}', ['locales/index.ts:1: Missing import of de.json']],
  ['manifest paths absent from the build', 'build.mjs', "await buildResource({ server: 'server/main.ts' });",
    ['package.json:1: mafiahub.clientScripts', 'package.json:1: mafiahub.files']],
];

for (const [name, file, text, messages] of cases) {
  test(`reports ${name} with file and line`, () => {
    const result = run({ [file]: text });
    assert.equal(result.status, 1);
    for (const message of messages) assert.ok(result.stderr.includes(message), result.stderr);
  });
}
