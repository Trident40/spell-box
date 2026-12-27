import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore, type LedgerLine, type ShopState } from '../resources/sb-shops/server/store.js';
import { boot } from './harness.js';

test('a fresh store reads the same newest 50 entries as the live ledger', async (t) => {
  const w = await boot({ resources: ['sb-shops'] });
  t.after(() => w.stop());
  const id = 'test-ledger';
  const now = () => new Date('1891-09-01T09:00:00Z');
  const open = () => createStore(w.core.db, { error: (message) => assert.fail(message) }, now);
  const store = open();
  const state: ShopState = {
    owner: null, ownerName: null, closed: false, seeded: true, till: 0, stock: [], buys: [], staff: [],
  };
  // Warm the cache first. Every entry shares a timestamp, so insertion order matters.
  assert.deepEqual(await store.history(id, 50), []);
  const expected: LedgerLine[] = [];
  for (let i = 1; i <= 51; i++) {
    const line = { kind: 'sale' as const, delta: 1, balance: i, detail: 'Sale ' + i, who: 'Ada' };
    store.ledger(id, line);
    expected.unshift({ ...line, at: now().toISOString() });
    state.till = i;
    await store.save(id, state);
  }
  await store.flush();
  const latest = await store.history(id, 51);
  assert.deepEqual(latest, expected.slice(0, 50));
  const reopened = open();
  assert.equal((await reopened.states()).get(id)?.till, 51);
  assert.deepEqual(await reopened.history(id, 51), latest);
});
