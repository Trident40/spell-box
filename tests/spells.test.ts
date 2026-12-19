import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSpells } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const start = async (spells: Record<string, unknown> = {}) => {
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, spells });
  return w;
};

describe('sb-spells', () => {
  it('relocks a forgotten spell and tells the player', async () => {
    await start();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const spells = getSpells()!;
    spells.grant(p, 'Accio', { lesson: false });
    await flush();
    assert.ok(spells.revoke(p, 'Accio'));
    await flush();
    assert.deepEqual(c.pushed('spellPolicy').at(-1), { lock: true, known: [], relock: ['Accio'] });
    assert.match(c.pushed('notify').at(-1).message, /Accio has slipped from your memory/);
  });

  it('never learns the same spell twice in different capitals', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const spells = getSpells()!;
    assert.equal(spells.grant(p, 'Lumos', { lesson: false }), true);
    assert.equal(spells.grant(p, 'lumos', { lesson: false }), false);
    assert.deepEqual(spells.list(p), ['Lumos']);
  });

  it('staff can type spell names in any case', async () => {
    await start();
    const c = await playable(w, 1, 'acc-owner');
    await w.host.command(1, '/teachspell 1 lumos');
    assert.deepEqual(getSpells()!.list(w.sb.getPlayer(1)!), ['Lumos'], 'the name the lessons use');
    assert.match(c.chat.at(-1)!, /Taught Lumos/);
    await w.host.command(1, '/forgetspell 1 LUMOS');
    assert.deepEqual(getSpells()!.list(w.sb.getPlayer(1)!), []);
    assert.match(c.chat.at(-1)!, /Lumos is gone/);
  });

  it('lists what you know in order', async () => {
    await start();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    for (const s of ['Revelio', 'Accio', 'Lumos']) getSpells()!.grant(p, s, { lesson: false });
    await w.host.command(1, '/spells');
    assert.match(c.chat.at(-1)!, /Accio, Lumos, Revelio/);
  });
});
