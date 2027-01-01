import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { test } from 'node:test';
import { FakeGame } from './fake-client.js';

test('court ignores an opening that completes after character selection', async () => {
  const game = new FakeGame();
  await game.start('sb-core');
  await game.start('sb-wizengamot', 'resources/sb-wizengamot/client/main.ts');
  await game.advance(200);
  const view = game.view('sb-wizengamot');
  const requests: number[] = [];
  game.toServer = (name, payload) => {
    if (name === 'spellbox:cb') requests.push((payload as { id: number }).id);
  };
  game.push('sb-wizengamot:open', {});
  assert.equal(requests.length, 1);
  game.push('characters');
  game.fromServer('spellbox:cbr', { id: requests[0], result: { ok: true, state: {} }, ok: true });
  await game.advance(100);
  assert.equal(view.received.some(m => m.event === 'open'), false);
  assert.deepEqual(game.captured(), []);
});

test('court cancels old teardown, clears drafts and leaves Cancel to the focused button', () => {
  const src = readFileSync(new URL('../resources/sb-wizengamot/ui/app.ts', import.meta.url), 'utf8');
  const script = ts.transpile(src.replace(/^import .*$/gm, '') + `
    draw = () => {};
    ({ draft, showDialog: () => { closeDialog = () => {}; } })
  `, { target: ts.ScriptTarget.ES2022 });
  const handlers: Record<string, Function> = {};
  const on = (event: string, fn: Function) => { handlers[event] = fn; };
  const noop = () => {};
  const timers = new Set<Function>();
  const court = {
    hidden: true, classList: { add: noop, remove: noop }, querySelectorAll: () => [],
    querySelector: () => ({ addEventListener: noop, click: () => assert.fail('activated default in dialog') }),
  };
  const api = runInNewContext(script, {
    $: () => court, on, window: { addEventListener: on }, onLanguage: noop, send: noop,
    useLocales: noop, locales: {}, setInterval: noop, clearInterval: noop,
    setTimeout(fn: Function) { timers.add(fn); return fn; }, clearTimeout(fn: Function) { timers.delete(fn); },
  });
  handlers.open!({ state: { me: { citizenId: 'A' } } });
  api.draft.summary = 'private';
  handlers.close!();
  handlers.open!({ state: { me: { citizenId: 'B' } } });
  for (const fn of timers) fn();
  assert.equal(court.hidden, false);
  assert.equal(api.draft.summary, '');
  api.showDialog();
  handlers.keydown!({ key: 'Enter', target: { tagName: 'BUTTON' }, preventDefault: () => assert.fail('suppressed native Enter') });
});
