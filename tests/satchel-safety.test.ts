import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { InventoryGame } from '../resources/sb-inventory/server/register.js';
import type { Spot, Worn } from '../resources/sb-inventory/server/game.js';
import { createGround } from '../resources/sb-inventory/server/storage.js';
import type { EyeWorld } from '../resources/sb-3rdeye/server/register.js';
import { boot, flush, playable, type World } from './harness.js';

/*
 * The satchel under pressure: everything a screen can ask for, asked badly. Two requests at once,
 * someone leaving halfway, things too far away or too heavy, items the server forgot, and what
 * happens to the ground over time and across a restart.
 */

let w: World;
afterEach(async () => { await w?.stop(); });

const naked = (): Worn['gear'] => ({ head: null, face: null, neck: null, hands: null, back: null, outfit: null });
class FakeGame implements InventoryGame {
  spots = new Map<number, Spot>();
  clothes = new Map<number, Worn>();
  ids = ['Back_001', 'Head_015', 'Head_031', 'Outfit_007', 'Neck_014'];
  where(s: number) { return this.spots.get(s) ?? null; }
  worn(s: number) { return this.clothes.get(s) ?? null; }
  async dress(source: number, gear: Worn['gear'], wand: string | null) {
    this.clothes.set(source, { gear: { ...gear }, wand: wand ?? this.clothes.get(source)?.wand ?? '' });
    return [];
  }
  setGearStats() { /* looks only */ }
  onGearChanged() { /* nothing changes behind our back here */ }
  gearIds() { return this.ids; }
}

let clock = 1_000_000;
const eyeWorld = (game: FakeGame): EyeWorld => ({
  find: (type, id) => (type === 'player' && game.spots.has(id) ? { id, position: game.spots.get(id)! } : null),
  position: (s) => game.spots.get(s) ?? null,
  areaId: (s) => game.spots.get(s)?.area ?? null,
});
const start = async (game: FakeGame, inventory: Record<string, unknown> = {}) => {
  clock = 1_000_000;
  w = await boot({ school: { allowMatureStudents: true }, game, inventory, clock: () => clock, eyeWorld: eyeWorld(game) });
  return w;
};
/** Lets the request limiter refill (it runs on real time). */
const rest = (ms = 600) => new Promise((r) => setTimeout(r, ms));
const at = (x: number, y = 0, area = 'Overland'): Spot => ({ x, y, z: 0, area });

let n = 5000;
/** Sends a satchel request without waiting for the answer; `reply` reads it later. */
function ask(id: number, name: string, input?: unknown): number {
  const cb = ++n;
  void w.host.callClient(id, 'spellbox:cb', { id: cb, name, input });
  return cb;
}
const reply = (id: number, cb: number): any => w.host.players.get(id)?.events.find((e: any) => e.name === 'spellbox:cbr' && e.payload.id === cb)?.payload;
async function call(id: number, name: string, input?: unknown): Promise<any> {
  const cb = ask(id, name, input);
  await flush();
  const r = reply(id, cb);
  if (r?.error) throw new Error(r.error);
  return r?.result;
}
const join = async (game: FakeGame, id: number, account: string, spot = at(0)) => {
  game.spots.set(id, spot);
  game.clothes.set(id, { gear: naked(), wand: '' });
  const c = await playable(w, id, account, 'female mature');
  await flush();
  return c;
};
const P = (id: number) => w.sb.getPlayer(id)!;
const inv = () => w.exports['sb-inventory']!.inventory as any;
const db = () => w.sb.database.db as any;
const stashRow = async (id: string, owner = '') => {
  await inv().flush();
  const row = await db().selectFrom('sb_stash_items').selectAll().where('stash_id', '=', id).where('owner', '=', owner).executeTakeFirst();
  return row ? JSON.parse(row.items) as { slot: number; name: string; count: number }[] : [];
};
const total = (items: { name: string; count: number }[], name: string) => items.filter((i) => i.name === name).reduce((a, i) => a + i.count, 0);

describe('satchel safety: two things at once', () => {
  it('runs one player\'s requests one after the other, so a stack asked for twice moves once', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await w.host.command(1, '/stash add chest 10 shared');
    P(1).items.add('quill', 10);
    // The same drag sent twice in the same instant (a double click, a macro).
    const a = ask(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side: 'stash:chest' });
    const b = ask(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 2 }, side: 'stash:chest' });
    await flush();
    const ra = reply(1, a).result, rb = reply(1, b).result;
    assert.equal(ra.ok, true, ra.reason);
    assert.equal(rb.ok, false, 'the second one finds the slot empty');
    assert.equal(P(1).items.count('quill'), 0);
    assert.equal(total(await stashRow('chest'), 'quill'), 10, 'ten quills, not twenty');
  });

  it('gives a contested slot in a shared chest to exactly one of two people', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await join(game, 2, 'acc-2', at(40));
    await w.host.command(1, '/stash add chest 10 shared');
    P(1).items.add('butterbeer', 6);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:chest' });
    const a = ask(1, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: 'stash:chest' });
    const b = ask(2, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: 'stash:chest' });
    await flush();
    const got = [reply(1, a).result.ok, reply(2, b).result.ok];
    assert.deepEqual(got.filter(Boolean).length, 1, 'one of them got it');
    assert.equal(P(1).items.count('butterbeer') + P(2).items.count('butterbeer'), 6);
    assert.equal(total(await stashRow('chest'), 'butterbeer'), 0);
  });

  it('keeps count through a burst of splits, merges, swaps, takes and drops', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await join(game, 2, 'acc-2', at(30));
    await w.host.command(1, '/stash add chest 6 shared');
    P(1).items.add('quill', 40);
    P(2).items.add('parchment', 25);
    const everywhere = async () => {
      const pile = (await call(1, 'sb-inventory:open')).side;
      const side = (await call(1, 'sb-inventory:side', 'stash:chest')).view.side.items;
      const ground = [...(pile?.kind === 'ground' ? pile.items : [])];
      const all = [...P(1).items.list(), ...P(2).items.list(), ...side, ...ground];
      return { quill: total(all, 'quill'), parchment: total(all, 'parchment') };
    };
    let seed = 7;
    const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
    for (let round = 0; round < 12; round++) {
      const asks: [number, number][] = [];
      for (let i = 0; i < 6; i++) {
        const who = 1 + rnd(2);
        const from = rnd(2) ? { in: 'satchel', slot: 1 + rnd(4) } : { in: 'side', slot: 1 + rnd(6) };
        const to = rnd(2) ? { in: 'satchel', slot: 1 + rnd(4) } : { in: 'side', slot: 1 + rnd(6) };
        const kind = rnd(5);
        if (kind === 0) asks.push([who, ask(who, 'sb-inventory:quick', { from, side: 'stash:chest' })]);
        else if (kind === 1) asks.push([who, ask(who, 'sb-inventory:takeAll', { side: 'stash:chest' })]);
        else asks.push([who, ask(who, 'sb-inventory:move', { from, to, side: 'stash:chest', ...(rnd(2) ? { count: 1 + rnd(5) } : {}) })]);
      }
      await flush();
      for (const [who, cb] of asks) assert.ok(reply(who, cb), 'every request is answered');
      // The limiter lets a few through a second each; let it refill.
      await rest(260);
    }
    assert.deepEqual(await everywhere(), { quill: 40, parchment: 25 }, 'nothing doubled, nothing lost');
  });

  it('slows down a screen that asks too fast', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    P(1).items.add('quill', 30);
    const asks = Array.from({ length: 30 }, (_, i) => ask(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 + (i % 8) }, count: 1 }));
    await flush();
    const slow = asks.map((cb) => reply(1, cb)).filter((r) => r.error === 'slow down').length;
    assert.ok(slow >= 15, `most of a 30-request burst is turned away (${slow} were)`);
    assert.equal(P(1).items.count('quill'), 30);
    for (const name of ['give', 'drop', 'destroy', 'sort', 'takeAll', 'stow', 'quick', 'use', 'unequip', 'side', 'stashPlace', 'stashRemove', 'wardrobeAdd']) {
      const burst = Array.from({ length: 25 }, () => ask(1, `sb-inventory:${name}`, {}));
      await flush();
      assert.ok(burst.some((cb) => reply(1, cb).error === 'slow down'), `${name} is rate limited`);
    }
  });
});

describe('satchel safety: leaving halfway', () => {
  it('leaves a trunk alone when its owner logs off before the move runs', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await join(game, 2, 'acc-2', at(40));
    await w.host.command(1, '/stash add chest 10 shared');
    P(1).items.add('quill', 9);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:chest' });
    // Player 2 asks to take them and is gone before the server gets to it.
    ask(2, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: 'stash:chest' });
    w.host.leave(2);
    await flush();
    assert.equal(total(await stashRow('chest'), 'quill'), 9, 'still in the chest, not in a satchel nobody holds');
    const back = (await call(1, 'sb-inventory:side', 'stash:chest')).view.side.items;
    assert.equal(back[0].count, 9);
  });

  it('keeps what was in a personal trunk when the owner leaves in the middle of filling it', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await w.host.command(1, '/stash add dorm 10 personal');
    const cid = P(1).citizenId;
    P(1).items.add('parchment', 12);
    await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, count: 5, side: 'stash:dorm' });
    ask(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, count: 4, side: 'stash:dorm' });
    w.host.leave(1);
    await flush();
    await new Promise((r) => setTimeout(r, 30));
    const inTrunk = total(await stashRow('dorm', cid), 'parchment');
    const row = await db().selectFrom('sb_characters').selectAll().where('citizen_id', '=', cid).executeTakeFirst();
    const carried = total(JSON.parse(row.items ?? '[]'), 'parchment');
    assert.equal(inTrunk + carried, 12, `trunk ${inTrunk} + satchel ${carried}`);
  });
});

describe('satchel safety: reach, weight and room', () => {
  it('only lets you pick up what is at your feet', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(5000));
    await join(game, 3, 'acc-3', at(0, 0, 'Hogsmeade'));
    P(1).items.add('quill', 3);
    const dropped = await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    const key: string = dropped.view.side.key;
    for (const far of [2, 3]) {
      for (const [name, input] of [
        ['move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 1 }, side: key }],
        ['quick', { from: { in: 'side', slot: 1 }, side: key }],
        ['takeAll', { side: key }],
        ['sort', { where: 'side', side: key }],
      ] as const) {
        const r = await call(far, `sb-inventory:${name}`, input);
        assert.equal(r.ok, false, `${name} from far away`);
      }
      assert.equal(P(far).items.count('quill'), 0);
    }
    // Same spot, another map: the distance is not just the numbers.
    assert.equal((await call(3, 'sb-inventory:open')).side?.items?.length ?? 0, 0);
    game.spots.set(2, at(100));
    assert.equal((await call(2, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: key })).ok, true);
    assert.equal(P(2).items.count('quill'), 3);
  });

  it('checks the weight on every way into a satchel', async () => {
    const game = new FakeGame();
    await start(game, { maxWeight: 1000 });
    await join(game, 1, 'acc-owner', at(0));
    await join(game, 2, 'acc-2', at(50));
    await w.host.command(1, '/stash add chest 10 shared');
    P(1).items.add('butterbeer', 2); // 800 g
    P(2).items.add('butterbeer', 2);
    await call(2, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:chest' });
    P(2).items.add('textbook_standard_spells', 1); // 900 g
    const side = 'stash:chest';
    assert.match((await call(1, 'sb-inventory:move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 4 }, side })).reason, /too heavy/);
    assert.match((await call(1, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side })).reason, /too heavy/);
    assert.match((await call(1, 'sb-inventory:takeAll', { side })).reason, /too heavy/);
    // Handing over: the other one can't carry it either, and it stays with the giver.
    const session = w.sb.accounts.get(1)!.sessionId;
    const given = await call(2, 'sb-inventory:give', { slot: 1, count: 1, to: session });
    assert.match(given.reason, /can't carry/);
    assert.equal(P(2).items.count('textbook_standard_spells'), 1);
    // A swap across boxes has to fit both ways.
    const swap = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, count: 1, side });
    assert.equal(swap.ok, true, 'onto the same stack is fine');
    assert.equal(P(1).items.count('butterbeer'), 1);
    assert.equal(total(await stashRow('chest'), 'butterbeer'), 3);
  });

  it('weighs the piece coming off when clothes are swapped', async () => {
    const game = new FakeGame();
    await start(game, { maxWeight: 500 });
    await join(game, 1, 'acc-1');
    const p = P(1);
    // Wearing the heavy cloak (1300 g, doesn't count while worn); a 250 g scarf can't swap with it,
    // but a lighter robe for the same slot can't either if the cloak wouldn't fit in the satchel.
    p.items.add('cloak_school', 1);
    assert.equal((await call(1, 'sb-inventory:use', 1)).ok, true);
    p.items.add('robe_traditional', 1); // 1100 g: already over what 500 g allows, but it's in there
    const r = await call(1, 'sb-inventory:use', 1);
    assert.equal(r.ok, false);
    assert.match(r.reason, /too heavy/);
    assert.equal(inv().equipment(p).back, 'cloak_school', 'still wearing the cloak');
    assert.equal(p.items.count('robe_traditional'), 1, 'and the robe is still in the satchel');
  });

  it('hands things over only up close, puts them back when pockets are full, and never to yourself', async () => {
    const game = new FakeGame();
    await start(game, { maxWeight: 0 }); // no weight limit here: this one is about room
    await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(100));
    const to = w.sb.accounts.get(2)!.sessionId, me = w.sb.accounts.get(1)!.sessionId;
    P(1).items.add('quill', 5);
    assert.equal((await call(1, 'sb-inventory:give', { slot: 1, count: 6, to })).ok, false, 'more than you have');
    assert.equal((await call(1, 'sb-inventory:give', { slot: 1, count: 1, to: me })).ok, false, 'to yourself');
    await rest();
    assert.equal((await call(1, 'sb-inventory:give', { slot: 1, count: 1, to: 999 })).ok, false, 'to nobody');
    game.spots.set(2, at(3000));
    await rest();
    assert.match((await call(1, 'sb-inventory:give', { slot: 1, count: 1, to })).reason, /too far/);
    game.spots.set(2, at(100));
    // Every slot of theirs taken by something that doesn't stack.
    for (let i = 0; i < P(2).items.size(); i++) P(2).items.add('textbook_standard_spells', 1);
    await rest();
    const full = await call(1, 'sb-inventory:give', { slot: 1, count: 2, to });
    assert.equal(full.ok, false);
    assert.match(full.reason, /pockets are full/);
    assert.equal(P(1).items.at(1)?.count, 5, 'back in the slot it came from');
    assert.equal(P(2).items.count('quill'), 0);
    P(2).items.take(3);
    await rest();
    const ok = await call(1, 'sb-inventory:give', { slot: 1, count: 2, to });
    assert.equal(ok.ok, true, ok.reason);
    assert.equal(P(1).items.count('quill'), 3);
    assert.equal(P(2).items.count('quill'), 2);
  });

  it('refuses nonsense from a page', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    P(1).items.add('quill', 5);
    const bad: [string, unknown][] = [
      ['move', { from: { in: 'satchel', slot: 0 }, to: { in: 'satchel', slot: 2 } }],
      ['move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 }, count: -1 }],
      ['move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 }, count: 1.5 }],
      ['move', { from: { in: 'satchel', slot: 1 }, to: { in: 'elsewhere', slot: 2 } }],
      ['move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side: 'stash:../../etc' }],
      ['move', { from: { in: 'gear', slot: 'tail' }, to: { in: 'satchel', slot: 2 } }],
      ['drop', { from: { in: 'satchel', slot: 1 }, count: 0 }],
      ['destroy', { slot: 1, count: 1e9 }],
      ['give', { slot: 1, count: 1, to: 'everyone' }],
      ['side', 'ground:g1; drop table'],
      ['sort', { where: 'bank' }],
      ['use', '1'],
    ];
    for (const [name, input] of bad) {
      await assert.rejects(call(1, `sb-inventory:${name}`, input), /request rejected/, `${name} ${JSON.stringify(input)}`);
      await rest(130);
    }
    // Things that are well-formed but not possible.
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 150 } })).ok, false, 'past the last slot');
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 }, count: 6 })).ok, false, 'more than the stack');
    assert.equal((await call(1, 'sb-inventory:destroy', { slot: 1, count: 6 })).ok, false);
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'gear', slot: 'head' } })).ok, false, 'a quill is not a hat');
    assert.equal(P(1).items.count('quill'), 5);
  });

  it('leaves an item the server no longer knows exactly where it is', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await w.host.command(1, '/stash add attic 10 shared');
    // Someone took "old_thing" out of items.json while three of them sat in a chest.
    await db().insertInto('sb_stash_items').values({ stash_id: 'attic', owner: '', items: JSON.stringify([{ slot: 1, name: 'old_thing', count: 3, metadata: {} }, { slot: 2, name: 'quill', count: 2, metadata: {} }]), updated_at: 'x' }).execute();
    const side = 'stash:attic';
    P(1).items.add('parchment', 1);
    for (const [name, input] of [
      ['quick', { from: { in: 'side', slot: 1 }, side }],
      ['move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 9 }, side }],
      ['move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side }],
      ['drop', { from: { in: 'side', slot: 1 } }],
    ] as const) {
      const r = await call(1, `sb-inventory:${name}`, input);
      assert.equal(r.ok, false, name);
      assert.match(r.reason, /no longer knows/);
    }
    const all = await call(1, 'sb-inventory:takeAll', { side });
    assert.equal(all.moved, 1, 'the quills come, the unknown thing stays');
    assert.deepEqual((await stashRow('attic')).map((i) => [i.name, i.count]), [['old_thing', 3]]);
  });
});

describe('satchel safety: clothes another resource made into items', () => {
  it('takes off and drops a worn piece whose item has not been defined since the restart', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    // Bought at a clothier before the restart: the shop hasn't made these items again yet.
    assert.equal(w.sb.items.get('gear_head_009'), undefined);
    P(1).metadata.set('inventory:equipment', { head: { name: 'gear_head_009', metadata: {} }, hands: { name: 'gear_hand_005', metadata: {} } });
    const seen = await inv().view(P(1));
    assert.equal(seen.equipment.head.label, 'Smart Fedora');
    assert.equal(seen.equipment.head.gear, 'head');

    const off = await call(1, 'sb-inventory:unequip', 'head');
    assert.equal(off.ok, true, off.reason);
    assert.equal(P(1).items.count('gear_head_009'), 1);
    assert.equal(w.sb.items.get('gear_head_009')?.gear?.id, 'Head_009');

    const dropped = await call(1, 'sb-inventory:drop', { from: { in: 'gear', slot: 'hands' } });
    assert.equal(dropped.ok, true, dropped.reason);
    assert.deepEqual(inv().equipment(P(1)), {});

    // And back on again, which dresses them in the game's own piece.
    const slot = P(1).items.list().find((i) => i.name === 'gear_head_009')!.slot;
    assert.equal((await call(1, 'sb-inventory:use', slot)).ok, true);
    await flush();
    assert.equal(game.clothes.get(1)!.gear.head, 'Head_009');
  });

  it('says a worn piece is unknown, not that the satchel is full, when nothing can name it', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    P(1).metadata.set('inventory:equipment', { head: { name: 'gear_made_up', metadata: {} } });
    for (const [name, input] of [['unequip', 'head'], ['drop', { from: { in: 'gear', slot: 'head' } }]] as const) {
      const r = await call(1, `sb-inventory:${name}`, input);
      assert.equal(r.ok, false, name);
      assert.match(r.reason, /no longer knows/);
    }
    assert.deepEqual(inv().equipment(P(1)), { head: 'gear_made_up' });
  });
});

describe('satchel safety: the ground over time', () => {
  it('sweeps away what has lain too long, and tells whoever was looking', async () => {
    const game = new FakeGame();
    await start(game, { ground: { minutes: 1 } });
    await join(game, 1, 'acc-1');
    P(1).items.add('quill', 2);
    await call(1, 'sb-inventory:open', { diff: true });
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    clock += 30_000;
    assert.equal(inv().sweepGround(), 0, 'not yet');
    clock += 31_000;
    assert.equal(inv().sweepGround(), 1, 'one stack gone');
    await new Promise((r) => setTimeout(r, 120));
    const pushed = w.host.players.get(1)!.pushed('inventory:delta').at(-1);
    assert.ok(pushed && (pushed.side !== undefined || pushed.sideItems), 'the open screen saw it go');
    const v = await call(1, 'sb-inventory:open');
    assert.equal(v.side.key, 'ground:new');
  });

  it('touching a pile keeps it', async () => {
    const game = new FakeGame();
    await start(game, { ground: { minutes: 1 } });
    await join(game, 1, 'acc-1');
    P(1).items.add('quill', 4);
    const d = await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 2 });
    clock += 50_000;
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 1 });
    clock += 50_000;
    assert.equal(inv().sweepGround(), 0);
    assert.equal((await call(1, 'sb-inventory:side', d.view.side.key)).view.side.items[0].count, 3);
  });

  it('keeps what is on the ground through a restart, but not what timed out meanwhile', async () => {
    const game = new FakeGame();
    await start(game, { ground: { minutes: 10 } });
    await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(4000));
    P(1).items.add('quill', 7);
    P(2).items.add('parchment', 3);
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    clock += 5 * 60_000;
    await call(2, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    await inv().flush();
    const rows = await db().selectFrom('sb_ground_piles').selectAll().execute();
    assert.equal(rows.length, 2);

    // The server comes back seven minutes later: the first pile is past its ten, the second isn't.
    const def = (name: string) => w.sb.items.get(name);
    const later = clock + 7 * 60_000;
    const again = createGround(def, { slots: 30, minutes: 10, maxPiles: 400, db: db() }, () => later);
    assert.equal(await again.load(), 1);
    assert.equal(again.near(at(4000), 250)[0]!.list.items[0]!.name, 'parchment');
    assert.equal(again.near(at(0), 250).length, 0);
    assert.equal((await db().selectFrom('sb_ground_piles').selectAll().execute()).length, 1, 'the stale row is cleared out');
    // New piles don't reuse an id that's still lying about.
    const fresh = again.create(at(9000))!;
    assert.notEqual(fresh.id, again.near(at(4000), 250)[0]!.id);

    // Picked up before the restart: nothing comes back.
    await call(2, 'sb-inventory:takeAll', {});
    await inv().flush();
    assert.equal((await db().selectFrom('sb_ground_piles').selectAll().execute()).filter((r: any) => r.area === 'Overland' && r.x === 4000).length, 0);
  });

  it('can be told to forget the ground on restart', async () => {
    const game = new FakeGame();
    await start(game, { ground: { persist: false } });
    await join(game, 1, 'acc-1');
    P(1).items.add('quill', 1);
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    await inv().flush();
    assert.equal((await db().selectFrom('sb_ground_piles').selectAll().execute()).length, 0);
  });

  it('stops making new piles at the limit, without losing what was being dropped', async () => {
    const game = new FakeGame();
    await start(game, { ground: { maxPiles: 2 } });
    await join(game, 1, 'acc-1', at(0));
    P(1).items.add('quill', 9);
    for (const x of [0, 2000]) {
      game.spots.set(1, at(x));
      assert.equal((await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 1 })).ok, true);
      await rest();
    }
    game.spots.set(1, at(4000));
    const third = await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 1 });
    assert.equal(third.ok, false);
    assert.match(third.reason, /covered/);
    const dragged = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side: 'ground:new' });
    assert.equal(dragged.ok, false);
    assert.equal(P(1).items.count('quill'), 7);
    // Onto a pile that's already there is still fine.
    game.spots.set(1, at(2000));
    assert.equal((await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 1 })).ok, true);
  });

  it('does not sweep a pile from under someone who is just putting something on it', async () => {
    const def = (name: string) => w.sb.items.get(name);
    const game = new FakeGame();
    await start(game);
    let t = 0;
    const g = createGround(def, { slots: 5, minutes: 1, maxPiles: 10 }, () => t);
    const pile = g.create(at(0))!;
    t += 5_000;
    g.sweep();
    assert.ok(g.get(pile.id), 'an empty pile gets a moment');
    t += 20_000;
    g.sweep();
    assert.equal(g.get(pile.id), undefined, 'then it goes');
    // Whoever still held it and puts something down brings it back instead of losing the item.
    assert.equal(pile.list.put({ name: 'quill', count: 2 }), 1);
    assert.equal(g.near(at(0), 100)[0]?.list.items[0]?.count, 2);
  });
});

describe('satchel: what items say about themselves', () => {
  it('marks what is used up, what is illicit, and shows the facts it knows from metadata', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    const p = P(1);
    p.items.add('butterbeer', 1);
    p.items.add('quill', 1, { illicit: true, quality: 82.46, note: 'Hexed <b>nib</b>', secretId: 'abc' });
    p.items.add('parchment', 1, { contraband: true });
    p.items.add('robe_traditional', 1);
    const v = await call(1, 'sb-inventory:open');
    const by = (name: string) => v.satchel.items.find((i: any) => i.name === name);
    assert.equal(by('butterbeer').consume, true);
    assert.equal(by('butterbeer').illicit, undefined);
    assert.equal(by('quill').illicit, true);
    assert.deepEqual(by('quill').notes, [['quality', 82.5], ['note', 'Hexed <b>nib</b>']], 'only the facts it knows; text is shown as text by the page');
    assert.equal(by('parchment').illicit, true);
    assert.equal(by('robe_traditional').gear, 'back');
    assert.equal(by('robe_traditional').consume, undefined);
  });
});

describe('satchel: staff tools on the screen', () => {
  it('shows them only to staff, and checks the permission on the server', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    await join(game, 2, 'acc-2', at(50));
    assert.deepEqual((await call(1, 'sb-inventory:open')).can, { stashes: true, wardrobe: true });
    assert.equal((await call(2, 'sb-inventory:open')).can, undefined);
    for (const [name, input] of [
      ['stashes', undefined], ['stashPlace', { label: 'Mine', slots: 10, personal: true }], ['stashRemove', 'anything'],
      ['wardrobe', 'head'], ['wardrobeAdd', { slot: 'head', id: 'Head_031' }], ['wardrobeCheck', undefined],
    ] as const) {
      await rest(350);
      const r = await call(2, `sb-inventory:${name}`, input);
      assert.equal(r.ok, false, name);
      assert.match(r.reason, /staff/i);
    }
    assert.equal((await call(2, 'sb-inventory:open')).nearby.some((x: any) => x.key.startsWith('stash:')), false);
  });

  it('places a trunk where you stand, lists it, and takes it away again', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await join(game, 2, 'acc-2', at(60));
    await call(2, 'sb-inventory:open', { diff: true });
    const placed = await call(1, 'sb-inventory:stashPlace', { label: 'Evidence Locker', slots: 24, personal: false, job: 'auror', maxWeight: 50_000 });
    assert.equal(placed.ok, true, placed.reason);
    assert.equal(placed.id, 'evidence_locker', 'an id made from the name');
    await rest(1100);
    const second = await call(1, 'sb-inventory:stashPlace', { label: 'Evidence Locker', slots: 10, personal: true, house: 'Ravenclaw', stage: 'student' });
    assert.equal(second.id, 'evidence_locker_2');
    await rest(1100);
    const third = await call(1, 'sb-inventory:stashPlace', { label: 'Lost Property', slots: 10, personal: false });
    assert.equal(third.view.side.label, 'Lost Property', 'one you can open yourself opens on the side straight away');
    await rest(1100);
    await call(1, 'sb-inventory:stashRemove', 'lost_property');
    await rest(1100);
    const clash = await call(1, 'sb-inventory:stashPlace', { id: 'evidence_locker', label: 'Again', slots: 10, personal: true });
    assert.match(clash.reason, /already/);
    assert.equal((await call(1, 'sb-inventory:stashPlace', { label: '   ', slots: 10, personal: true }).catch(() => ({ ok: false }))).ok, false, 'needs a name');

    const list = await call(1, 'sb-inventory:stashes');
    assert.deepEqual(list.stashes.map((s: any) => [s.id, s.slots, s.personal, s.job ?? s.house, s.away]), [['evidence_locker', 24, false, 'auror', 0], ['evidence_locker_2', 10, true, 'Ravenclaw', 0]]);
    assert.ok(list.jobs.some((j: any) => j.name === 'auror'));
    // Saved like one placed by command.
    const row = await db().selectFrom('sb_stashes').selectAll().where('id', '=', 'evidence_locker').executeTakeFirst();
    assert.equal(row.max_weight, 50_000);
    assert.equal(row.job, 'auror');

    await rest(1100);
    const removed = await call(1, 'sb-inventory:stashRemove', 'evidence_locker_2');
    assert.equal(removed.ok, true, removed.reason);
    assert.equal((await call(1, 'sb-inventory:stashes')).stashes.length, 1);
    assert.equal((await call(1, 'sb-inventory:stashRemove', 'evidence_locker_2').catch(() => ({ ok: false }))).ok, false);
  });

  it('finds the game\'s clothing, makes a piece wearable and hands one over', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner');
    game.clothes.set(1, { gear: { ...naked(), neck: 'Neck_014_Basic' }, wand: '' });
    const all = await call(1, 'sb-inventory:wardrobe', '');
    assert.equal(all.total, game.ids.length);
    assert.deepEqual(all.worn.map((x: any) => [x.id, x.slot, x.item]), [['Neck_014', 'neck', 'scarf_wool']]);
    await rest();
    const hats = await call(1, 'sb-inventory:wardrobe', 'head');
    assert.deepEqual(hats.ids.map((x: any) => x.id), ['Head_015', 'Head_031']);
    assert.equal(hats.ids[0].item, 'hat_first_year', 'already an item');
    const byName = await call(1, 'sb-inventory:wardrobe', 'sorcerer');
    assert.deepEqual(byName.ids.map((x: any) => x.id), ['Head_031'], 'searches the names too');

    await rest();
    const added = await call(1, 'sb-inventory:wardrobeAdd', { slot: 'outfit', id: 'Outfit_044', label: 'Travelling Clothes', give: true });
    assert.equal(added.ok, true, added.reason);
    assert.equal(added.label, 'Travelling Clothes');
    assert.equal(P(1).items.count(added.item), 1);
    assert.equal(w.sb.items.get(added.item)?.gear?.id, 'Outfit_044');
    await assert.rejects(call(1, 'sb-inventory:wardrobeAdd', { slot: 'outfit', id: 'Outfit 44; rm', give: false }), /request rejected/);
    const check = await call(1, 'sb-inventory:wardrobeCheck');
    assert.deepEqual(check.problems, []);
  });
});

describe('satchel: the 3rd eye', () => {
  let seq = 0;
  const look = async (from: number, location: { x: number; y: number; z: number }) => {
    const s = ++seq;
    const r = await call(from, 'sb-3rdeye:resolve', { seq: s, hit: { entity: null, levelObject: null, location } });
    return { seq: s, options: (r?.options ?? []) as { key: string; label: string }[] };
  };

  it('opens a trunk by looking at it, for those it belongs to', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await join(game, 2, 'acc-2', at(60));
    await w.host.command(1, '/stash add snakes 10 shared house=Slytherin Slytherin Chest');
    P(1).setHouse('Slytherin');
    P(2).setHouse('Hufflepuff');
    const mine = await look(1, { x: 20, y: 0, z: 0 });
    const open = mine.options.find((o) => /Open/.test(o.label));
    assert.ok(open, `offered (${mine.options.map((o) => o.label).join(', ')})`);
    await call(1, 'sb-3rdeye:select', { seq: mine.seq, key: open.key });
    await flush();
    assert.equal(w.host.players.get(1)!.pushed('inventory').at(-1).side.label, 'Slytherin Chest');
    const theirs = await look(2, { x: 20, y: 0, z: 0 });
    assert.equal(theirs.options.some((o) => /Open/.test(o.label)), false, 'not offered to another house');
    // Taken away: the eye stops offering it.
    await w.host.command(1, '/stash remove snakes');
    assert.equal((await look(1, { x: 20, y: 0, z: 0 })).options.some((o) => /Open/.test(o.label)), false);
  });

  it('offers what is lying on the ground, until it has been picked up', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(100));
    P(1).items.add('quill', 2);
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    const seen = await look(2, { x: 30, y: 0, z: 0 });
    const opt = seen.options.find((o) => /lying here/.test(o.label));
    assert.ok(opt, `offered (${seen.options.map((o) => o.label).join(', ')})`);
    await call(2, 'sb-3rdeye:select', { seq: seen.seq, key: opt.key });
    await flush();
    const opened = w.host.players.get(2)!.pushed('inventory').at(-1);
    assert.equal(opened.side.items[0].name, 'quill');
    await call(2, 'sb-inventory:takeAll', {});
    assert.equal((await look(2, { x: 30, y: 0, z: 0 })).options.some((o) => /lying here/.test(o.label)), false);
    assert.equal((w.eye!.api as any).list().filter((r: any) => r.resource === 'sb-inventory').length, 0);
  });
});
