import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getLeveling } from '@spellbox/sdk';
import { boot, playable } from './harness.js';

test('removing XP drops multiple levels once and keeps the zero floor after reloading', async (t) => {
  const w = await boot({ resources: ['sb-characters', 'sb-leveling'] });
  t.after(() => w.stop());
  await playable(w);
  const p = w.sb.getPlayer(1)!;
  const levels = getLeveling()!;
  levels.setLevel(p, 7, 'Starting level');
  const changes: number[][] = [];
  w.sb.on('player:levelChanged', (player, to, from) => {
    if (player.citizenId === p.citizenId) changes.push([from, to]);
  });

  const remaining = levels.xpFor(3);
  assert.equal(levels.removeXp(p, levels.xpFor(7) - remaining, 'Correction').level, 3);
  assert.equal(levels.get(p).xp, remaining);
  assert.deepEqual(changes, [[7, 3]]);
  assert.equal(levels.removeXp(p, remaining + 1, 'Reset').level, 1);
  levels.removeXp(p, 100, 'Already at zero');
  assert.deepEqual(changes, [[7, 3], [3, 1]]);
  assert.equal(levels.get(p).xp, 0);

  await w.sb.characters.logout(1);
  await w.host.command(1, '/play 1');
  const loaded = levels.get(w.sb.getPlayer(1)!);
  assert.equal(loaded.level, 1);
  assert.equal(loaded.xp, 0);
  assert.deepEqual(changes, [[7, 3], [3, 1]]);
});
