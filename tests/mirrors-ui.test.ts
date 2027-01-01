import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGame } from './fake-client.js';

for (const exit of ['escape', 'characters', 'mirrors:close', 'resourceStop']) {
  test('mirrors: a ring is passive and focus returns on ' + exit, async () => {
    const game = new FakeGame();
    const resource = 'sb-mirrors';
    await game.start('sb-core');
    await game.start(resource, 'resources/sb-mirrors/client/main.ts');
    await game.advance(200);
    const view = game.view(resource);
    assert.equal(game['keybinds'].has('mirrors'), false);
    game.push('mirrors:key', { key: '', label: 'Mirror' });
    assert.equal(game['keybinds'].has('mirrors'), false);
    game.push('mirrors:key', { key: 'f9', label: 'Mirror' });
    assert.equal(game['keybinds'].get('mirrors'), 'f9');
    const requests: { id: number; name: string; input: unknown }[] = [];
    game.toServer = (name, payload) => {
      if (name === 'spellbox:cb') requests.push(payload as typeof requests[number]);
    };
    game.push('mirrors:changed', {});
    assert.deepEqual(game.captured(), []);
    game.push('mirrors:open', {});
    assert.ok(view.focus > 0);
    assert.deepEqual(requests[0]?.input, { op: 'open' });
    game.fromServer('spellbox:cbr', { id: requests[0]!.id, result: { ok: true }, ok: true });
    await game.advance(10);
    game.page(view, 'mirrorRequest', { op: 'page' });
    assert.equal(requests.at(-1)?.name, 'sb-mirrors:act');
    const id = requests.at(-1)!.id;
    if (exit === 'escape') game.page(view, 'mirrorLeave');
    else if (exit === 'resourceStop') game['fire'](exit, null, resource);
    else game.push(exit);
    game.fromServer('spellbox:cbr', { id, result: { ok: true }, ok: true });
    await game.advance(100);
    assert.equal(view.received.filter(m => m.event === 'mirrorReply').length, 1);
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey('w'), 'game');
  });
}
