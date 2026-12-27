import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, playable } from './harness.js';

test('concurrent offline debits share one balance and record only the successful debit', async (t) => {
  const w = await boot({ resources: ['sb-characters'] });
  t.after(() => w.stop());
  await playable(w);
  const p = w.sb.getPlayer(1)!;
  const id = p.citizenId;
  assert.ok(p.money.set('purse', 100, 'Starting purse'));
  await w.sb.characters.logout(1);
  assert.equal(w.sb.getPlayerByCitizenId(id), undefined);

  const reasons = ['First order', 'Second order'];
  const paid = await Promise.all(reasons.map((reason) => w.sb.money.addOffline(id, 'purse', -75, reason)));
  assert.equal(paid.filter(Boolean).length, 1);
  const rows = (await w.sb.money.history(id)).filter((line) => reasons.includes(line.reason));
  assert.deepEqual(rows.map(({ reason, account, delta, balance }) => ({ reason, account, delta, balance })), [
    { reason: reasons[paid.indexOf(true)], account: 'purse', delta: -75, balance: 25 },
  ]);

  await w.host.command(1, '/play 1');
  assert.equal(w.sb.getPlayer(1)!.money.get('purse'), 25);
});
