import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGame } from './fake-client.js';

test('the spellbook key leaves dismount alone while /spells still opens the book', async () => {
  const game = new FakeGame();
  let mounted = true;
  game.extra.Broom = { isMounted: () => mounted };
  await game.start('sb-core');
  await game.start('sb-spells', 'resources/sb-spells/client/main.ts');
  await game.advance(500);
  game.push('data', { citizenId: 'A' });
  const calls: string[] = [];
  game.toServer = (name, payload: any) => { if (name === 'spellbox:cb') calls.push(payload.name); };
  game.pressKeybind('spellbook');
  assert.equal(calls.length, 0);
  game.push('spells:open', { view: {} });
  const view = game.view('sb-spells');
  assert.ok(view.focus);
  game.page(view, 'close');
  mounted = false;
  await game.advance(500);
  game.pressKeybind('spellbook');
  assert.ok(calls.includes('sb-spells:book'));
});
