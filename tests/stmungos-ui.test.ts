import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeGame } from './fake-client.js';

for (const exit of ['characters', 'demotion', 'resourceStop']) {
  test('a late Office reply cannot take focus after ' + exit, async () => {
    const game = new FakeGame();
    await game.start('sb-core');
    await game.start('sb-stmungos', 'resources/sb-stmungos/client/main.ts');
    await game.advance(200);
    const view = game.view('sb-stmungos');
    let id = 0;
    game.toServer = (name, payload) => {
      if (name === 'spellbox:cb') id = (payload as { id: number }).id;
    };
    const state = { healer: true, key: 'k', powers: ['records', 'treat'] };
    game.push('sb-stmungos:state', state);
    game.push('sb-stmungos:open', {});
    assert.ok(id);
    if (exit === 'characters') game.push(exit);
    else if (exit === 'resourceStop') game['fire'](exit, null, 'sb-stmungos');
    else game.push('sb-stmungos:state', { ...state, powers: ['treat'] });
    game.fromServer('spellbox:cbr', { id, result: { ok: true, state: {} }, ok: true });
    await game.advance(10);
    assert.equal(view.focus, 0);
  });
}

const root = fileURLToPath(new URL('../resources/sb-stmungos/', import.meta.url));
for (const [lang, word] of [['de', 'Kündigen'], ['fr', 'Licencier']] as const) {
  test(lang + ' distinguishes dismissing staff from discharging a patient', () => {
    const labels = JSON.parse(readFileSync(join(root, 'locales', lang + '.json'), 'utf8'));
    assert.equal(labels['mungos.ui.dismiss'], word);
    assert.notEqual(labels['mungos.ui.discharge'], word);
  });
}

// Run the actual Office bundle in an isolated profile when a local browser is available.
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
test('Office keyboard, navigation, drafts and pending actions', { skip: !chrome }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'mungos-'));
  try {
    const { buildSync } = createRequire(join(root, 'package.json'))('esbuild');
    buildSync({ entryPoints: [join(root, 'ui/app.ts')], outfile: join(dir, 'app.js'), bundle: true, platform: 'browser' });
    const html = readFileSync(join(root, 'ui/index.html'), 'utf8');
    writeFileSync(join(dir, 'style.css'), readFileSync(join(root, 'ui/style.css')));
    const run = `
      const calls = [], errors = [];
      window.callEvent = (event, raw) => { if (event === 'call') calls.push(JSON.parse(raw)); };
      const emit = (name, detail) => dispatchEvent(new CustomEvent(name, { detail }));
      const find = selector => document.querySelector(selector);
      const check = (ok, label) => { if (!ok) errors.push(label); };
      const person = { citizenId: 'C1', name: 'Ada Winter', session: 1, distance: 2 };
      const record = { ref: 'M-A', cause: 'curse', kind: 'revived', patient: person.name, healer: 'A', fee: 0,
        notes: '[R-TEST]', createdAt: '2027-01-01T00:00:00Z' };
      const state = { me: { name: 'A', powers: ['records','dispensary','report'], grade: 'Boss', job: 'Healer' },
        casualties: [{ ...person, secondsLeft: 90, cause: 'curse' }], patients: [], beds: [], healers: 1,
        remedies: [], spells: { revive: 30, treat: 15 }, stores: [{ item: 'a', label: 'A', price: 1, carried: 0 }],
        limit: 5, people: [person], recent: [record], aurors: true, fund: null,
        personnel: { job: 'Healer', grades: [{ grade: 0, label: 'Junior' }], staff: [{ ...person, grade: 0 }] } };
      const open = tab => emit('open', { state, tab });
      const reply = () => emit('reply', { id: calls.at(-1).id, result: { ok: true, ...person, records: [record] } });
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      (async () => {
        open('staff');
        find('.staffer .danger').click();
        const cancel = find('.ask .btn-ghost');
        cancel.focus();
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        if (cancel.dispatchEvent(enter)) cancel.click();
        await pause(1);
        check(!calls.some(c => c.name === 'dismiss'), 'Enter on Cancel');
        emit('close');
        open('notes');
        await pause(350);
        check(!find('#office').hidden, 'reopen');
        check(find('.case .danger'), 'free text cannot mark a report');
        find('textarea').value = 'draft';
        find('textarea').dispatchEvent(new Event('input'));
        find('.hit').click();
        reply();
        await pause(1);
        check(find('textarea').value === 'draft', 'draft');
        find('.hit').click();
        emit('close');
        open('ward');
        reply();
        await pause(1);
        check(!find('textarea'), 'late file');
        open('stores');
        find('.shelf button').click();
        check(find('.shelf button').disabled, 'pending');
        emit('close');
        state.me.powers = ['treat'];
        state.personnel = null;
        open('wounded');
        check(find('.keys').textContent.includes('2') && !find('.keys').textContent.includes('/'), 'keys');
        check(parseFloat(getComputedStyle(find('.casualty .row')).marginTop) >= 0, 'triage overlap');
        document.body.textContent = 'RESULT ' + JSON.stringify(errors);
      })().catch(e => document.body.textContent = String(e));
    `;
    const file = join(dir, 'index.html');
    writeFileSync(file, html.replace('</body>', () => '<script>' + run + '</script></body>'));
    const result = execFileSync(chrome!, ['--headless', '--disable-background-networking', '--no-first-run',
      '--user-data-dir=' + join(dir, 'profile'), '--virtual-time-budget=1500', '--dump-dom', pathToFileURL(file).href],
    { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.match(result.slice(-500), /RESULT \[\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
