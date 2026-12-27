import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SpellBoxPlayer } from '@spellbox/sdk';
import { boot, flush, playable } from './harness.js';
import { acrossResources } from './boundary.js';

test('external changes refresh an open satchel and stop when it closes', async (t) => {
  const w = await boot({ resources: ['sb-characters', 'sb-inventory'] });
  t.after(() => w.stop());
  const client = await playable(w);
  const player = w.sb.getPlayer(1)!;
  const inventory = acrossResources(w.exports['sb-inventory']!.inventory) as { refresh(p: SpellBoxPlayer): void };
  let id = 0;
  async function call(action: string) {
    await w.host.callClient(1, 'spellbox:cb', { id: ++id, name: 'sb-inventory:' + action, input: { diff: true } });
    await flush();
    const reply = client.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
    assert.ok(reply && !reply.error, reply?.error);
    return reply.result;
  }
  async function addAndRefresh() {
    assert.ok(player.items.add('quill', 2));
    inventory.refresh(player);
    // Allow the satchel's 60 ms update batch and its async view to complete.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await flush();
  }
  const first = await call('open');
  await addAndRefresh();
  const changes = client.pushed('inventory:delta');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].items.set[0].name, 'quill');
  assert.equal(changes[0].items.set[0].count, 2);
  assert.ok(changes[0].rev > first.rev);
  assert.equal(await call('close'), true);
  await addAndRefresh();
  assert.equal(player.items.count('quill'), 4);
  assert.equal(client.pushed('inventory:delta').length, 1);
});
