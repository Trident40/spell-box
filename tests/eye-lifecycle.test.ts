import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getThirdEye } from '@spellbox/sdk';
import { boot, playable } from './harness.js';

test('removing one resource leaves another resource on the same target usable', async (t) => {
  const position = { x: 0, y: 0, z: 0 };
  const w = await boot({
    resources: ['sb-characters', 'sb-3rdeye'], eye: { interactions: { enabled: false } },
    eyeWorld: { find: () => ({ id: 40, position }), position: () => position, areaId: () => 'Overland' },
  });
  t.after(() => w.stop());
  const client = await playable(w);
  const eye = getThirdEye()!;
  const selected: string[] = [];
  for (const owner of ['counter', 'library']) {
    eye.addEntity(40, { name: 'ask', label: owner, onSelect: () => { selected.push(owner); } }, { resource: owner });
  }

  async function call(id: number, action: string, input: unknown) {
    await w.host.callClient(1, 'spellbox:cb', { id, name: 'sb-3rdeye:' + action, input });
    const reply = client.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
    assert.ok(reply?.ok, reply?.error);
    return reply.result;
  }
  const hit = { entity: { type: 'npc', id: 40 }, levelObject: null, location: position };
  const before = await call(1, 'resolve', { seq: 1, hit });
  assert.deepEqual(before.options.map((o: { label: string }) => o.label).sort(), ['counter', 'library']);
  assert.equal(eye.removeResource('counter'), 1);
  assert.equal(eye.removeResource('counter'), 0);
  const after = await call(2, 'resolve', { seq: 2, hit });
  assert.deepEqual(after.options.map((o: { label: string }) => o.label), ['library']);
  assert.deepEqual(await call(3, 'select', { seq: 2, key: after.options[0].key }), { ok: true });
  assert.deepEqual(selected, ['library']);
});
