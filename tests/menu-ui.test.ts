import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGame } from './fake-client.js';

test('Keys reads all five live slots, refreshes on reopen and hides unbound controls', async () => {
  const game = new FakeGame();
  await game.start('sb-core');
  await game.start('sb-inventory');
  await game.start('sb-menu', 'resources/sb-menu/client/main.ts');
  await game.advance(200);
  const open = () => {
    const keys = ['satchel', 'hotbar', 'optional', 'legacy'].map((id) => ({
      id, label: id, resource: 'sb-inventory', bind: id, key: id === 'legacy' ? 't' : 'i',
    }));
    game.push('menu:open', { sections: [], keys });
    return game.view('sb-menu').received.filter((e) => e.event === 'open').at(-1)!.payload.keys;
  };
  game['keybinds'].set('satchel', 'r');
  for (let i = 1; i <= 5; i++) game['keybinds'].set('hotbar' + i, 'f' + i);
  assert.equal(open()[0].key, 'R');
  assert.equal(open()[1].key, 'F1 · F2 · F3 · F4 · F5');
  game['keybinds'].set('hotbar3', 'x');
  assert.equal(open()[1].key, 'F1 · F2 · X · F4 · F5');
  game.exports['sb-inventory']!.spellboxKeys = () => ({ optional: null });
  assert.deepEqual(open().map((k: { key: string }) => k.key), ['I', 'I', 'T']);
});
