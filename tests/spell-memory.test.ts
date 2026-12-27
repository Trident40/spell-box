import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSpells } from '@spellbox/sdk';
import { boot, playable } from './harness.js';

test('a forgotten starter stays forgotten and a silent lesson is never replayed on load', async (t) => {
  const w = await boot({ resources: ['sb-characters', 'sb-spells'], spells: { starterSpells: ['Lumos'] } });
  t.after(() => w.stop());
  const client = await playable(w);
  const p = w.sb.getPlayer(1)!;
  const spells = getSpells()!;
  const learned: string[] = [];
  w.sb.on('player:spellLearned', (_p, spell) => { learned.push(spell); });
  assert.deepEqual(spells.list(p), ['Lumos']);
  assert.equal(spells.revoke(p, 'Lumos'), true);
  assert.equal(spells.grant(p, 'Accio', { lesson: false }), true);
  assert.deepEqual(learned, ['Accio']);
  assert.deepEqual(client.pushed('learnSpell'), []);

  await w.sb.characters.logout(1);
  const previous = client.pushed('spellPolicy').length;
  await w.host.command(1, '/play 1');
  assert.deepEqual(spells.list(w.sb.getPlayer(1)!), ['Accio']);
  assert.deepEqual(client.pushed('spellPolicy').slice(previous), [{ lock: true, known: ['Accio'], relock: [] }]);
  assert.deepEqual(client.pushed('learnSpell'), []);
  assert.deepEqual(learned, ['Accio']);
});
