import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coins, getGringotts } from '@spellbox/sdk';
import { boot, playable } from './harness.js';

test('a vault statement still includes a deposit after 100 purse entries', {
  todo: 'Filter history by account before applying the row limit',
}, async (t) => {
  const w = await boot({ resources: ['sb-characters', 'sb-school', 'sb-gringotts'], school: { allowMatureStudents: true } });
  t.after(() => w.stop());
  await playable(w, 1, 'acc-1', 'female mature');
  const player = w.sb.getPlayer(1)!;
  const bank = getGringotts()!;
  assert.ok(bank.deposit(player, coins(1)).ok);
  const deposit = await bank.statement(player, 1);
  assert.equal(deposit[0]?.delta, coins(1));
  for (let i = 0; i < 100; i++) assert.ok(player.money.add('purse', 1, 'Pocket money'));
  assert.deepEqual(await bank.statement(player, 1), deposit);
});
