import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, playable } from './harness.js';
import { FakeGame } from './fake-client.js';
import { inventorySchema } from '../resources/sb-inventory/server/config.js';

async function satchel(fail = '') {
  const game = new FakeGame();
  const holds: boolean[] = [], sets: number[] = [], calls: unknown[] = [];
  game.extra.Spells = {
    setLoadoutKeysEnabled: (on: boolean) => holds.push(on),
    setCurrentLoadout: (index: number) => sets.push(index),
    setLoadoutWheelEnabled: () => calls.push('wheel'),
  };
  await game.start('sb-core');
  game.toServer = (event, payload: any) => {
    if (event === 'spellbox:cb' && payload.name === 'sb-inventory:hotbar') calls.push(payload.input);
  };
  if (fail) {
    const key = game['globals']('sb-inventory').Key;
    game.extra.Key = { ...key, bind: (name: string, ...args: any[]) => {
      if (name === fail) throw Error('unavailable');
      return (key.bind as Function)(name, ...args);
    } };
  }
  await game.start('sb-inventory');
  await game.advance(200);
  game.push('data', { citizenId: 'A' });
  return { game, holds, sets, calls };
}

test('inventory protects the hotbar by default and validates the opt-out', () => {
  for (const [config, expected] of [[{}, true], [{ blockLoadoutKeys: false }, false]] as const) {
    const result = inventorySchema.safeParse(config);
    assert.ok(result.success);
    assert.equal(result.data.blockLoadoutKeys, expected);
  }
  assert.equal(inventorySchema.safeParse({ blockLoadoutKeys: 'false' }).success, false);
});

test('one hold, F1–F4 restore the four sets, hotbar and wheel remain separate', async () => {
  const { game, holds, sets, calls } = await satchel();
  game.push('inventory:loadoutKeys', true);
  game.push('inventory:loadoutKeys', true);
  assert.deepEqual(holds, [false]);
  for (let i = 1; i <= 4; i++) {
    game.pressKey('f' + i);
    game.pressKey(String(i + 4));
    game.pressKeybind('hotbar' + i);
  }
  game.pressKey('wheelup');
  assert.deepEqual(sets, [0, 1, 2, 3]);
  assert.deepEqual(calls, [1, 2, 3, 4]);
  game.chatOpen = true;
  game.pressKey('f1');
  game.chatOpen = false;
  game.locks.set('game', 1);
  game.pressKey('f1');
  game.locks.clear();
  game.view('sb-inventory').focus++;
  game.pressKey('f1');
  game.view('sb-inventory').focus--;
  game.push('characters');
  game.pressKey('f1');
  assert.deepEqual(holds, [false]);
  game['fire']('resourceStop', null, 'sb-inventory');
  game.push('data', { citizenId: 'B' });
  game.pressKey('f2');
  assert.deepEqual(holds, [false, true]);
  assert.deepEqual(sets, [0, 1, 2, 3]);
});

test('opt-out or a failed function key leaves native set keys alone', async () => {
  for (const fail of ['', 'f3']) {
    const { game, holds, sets } = await satchel(fail);
    game.push('inventory:loadoutKeys', !!fail);
    game.pressKey('f1');
    assert.deepEqual(holds, []);
    assert.deepEqual(sets, []);
  }
});

test('the server sends the effective setting on login and on resource restart', async () => {
  for (const [inventory, expected] of [[{}, true], [{ hotbar: 0 }, false], [{ blockLoadoutKeys: false }, false]] as const) {
    const w = await boot({ inventory, resources: ['sb-characters', 'sb-school', 'sb-inventory'] });
    try {
      const player = await playable(w, 1, 'acc-1');
      assert.equal(player.pushed('inventory:loadoutKeys').at(-1), expected);
      await w.host.callClient(1, 'spellbox:cb', { name: 'sb-inventory:loadoutKeys', id: 813, input: {} });
      const reply = w.host.getPlayer(1)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 813);
      assert.equal(reply?.payload.result, expected);
    } finally { await w.stop(); }
  }
});
