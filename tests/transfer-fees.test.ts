import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGringotts } from '@spellbox/sdk';
import { boot, flush, playable } from './harness.js';

test('a transfer requires the rounded fee and credits only the principal', async (t) => {
  const w = await boot({
    resources: ['sb-characters', 'sb-school', 'sb-gringotts'],
    school: { allowMatureStudents: true }, gringotts: { transferFee: 0.01 },
  });
  t.after(() => w.stop());
  await playable(w, 1, 'acc-1', 'female mature');
  await playable(w, 2, 'acc-2', 'female mature');
  const sender = w.sb.getPlayer(1)!;
  const recipient = w.sb.getPlayer(2)!;
  const bank = getGringotts()!;
  assert.equal(bank.fee(1), 1);
  assert.equal(bank.fee(149), 1);
  assert.equal(bank.fee(150), 2);

  const vault = 'gringotts';
  const before = recipient.money.get(vault);
  assert.ok(sender.money.set(vault, 151, 'One Knut short'));
  assert.equal((await bank.transfer(sender, recipient.citizenId, 150)).ok, false);
  assert.equal(sender.money.get(vault), 151);
  assert.equal(recipient.money.get(vault), before);

  assert.ok(sender.money.add(vault, 1, 'Last Knut'));
  const quote = await bank.quote(sender, recipient.citizenId, 150);
  assert.ok(quote.ok);
  assert.deepEqual([quote.fee, quote.total, quote.after], [2, 152, 0]);
  assert.ok((await bank.transfer(sender, recipient.citizenId, 150)).ok);
  await flush();
  assert.equal(sender.money.get(vault), 0);
  assert.equal(recipient.money.get(vault), before + 150);
  const debits = (await bank.statement(sender)).filter((line) => line.delta < 0);
  const credits = (await bank.statement(recipient)).filter((line) => line.delta === 150);
  assert.deepEqual(debits.map((line) => [line.delta, line.balance]), [[-152, 0]]);
  assert.deepEqual(credits.map((line) => line.balance), [before + 150]);
});
