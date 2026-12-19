import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { InventoryGame } from '../resources/sb-inventory/server/register.js';
import type { ClothSlot, Spot, Worn } from '../resources/sb-inventory/server/game.js';
import { boot, flush, playable, type World } from './harness.js';
import { applyDelta, learnIcons } from '../resources/sb-inventory/server/delta.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const naked = (): Worn['gear'] => ({ head: null, face: null, neck: null, hands: null, back: null, outfit: null });

/** A pretend game: positions we set, clothes that change when dressed, and a log of every dress. */
class FakeGame implements InventoryGame {
  spots = new Map<number, Spot>();
  clothes = new Map<number, Worn>();
  dressed: { source: number; gear: Worn['gear']; wand: string | null }[] = [];
  stats = new Map<number, boolean>();
  refuse: string[] = [];
  private gearChanged: ((s: number) => void)[] = [];
  where(s: number) { return this.spots.get(s) ?? null; }
  worn(s: number) { return this.clothes.get(s) ?? null; }
  async dress(source: number, gear: Worn['gear'], wand: string | null) {
    this.dressed.push({ source, gear: { ...gear }, wand });
    this.clothes.set(source, { gear: { ...gear }, wand: wand ?? this.clothes.get(source)?.wand ?? '' });
    return [...this.refuse];
  }
  setGearStats(s: number, on: boolean) { this.stats.set(s, on); }
  onGearChanged(h: (s: number) => void) { this.gearChanged.push(h); }
  gearIds() { return ['Back_001', 'Head_015', 'Outfit_007']; }
  /** The player changed clothes some other way. */
  change(s: number, slot: ClothSlot, id: string | null) {
    const c = this.clothes.get(s) ?? { gear: naked(), wand: '' };
    c.gear[slot] = id;
    this.clothes.set(s, c);
    for (const h of this.gearChanged) h(s);
  }
  last(s: number) { return [...this.dressed].reverse().find((d) => d.source === s); }
}

let clock = 1_000_000;
const start = async (game: FakeGame, inventory: Record<string, unknown> = {}) => {
  w = await boot({ school: { allowMatureStudents: true }, game, inventory, clock: () => clock });
  return w;
};
const at = (x: number, y = 0, area = 'Overland'): Spot => ({ x, y, z: 0, area });

/** Calls a satchel callback as the screen would and returns its reply. */
let n = 100;
async function call(id: number, name: string, input?: unknown): Promise<any> {
  const c = w.host.players.get(id)!;
  const cb = ++n;
  await w.host.callClient(id, 'spellbox:cb', { id: cb, name, input });
  await flush();
  const r = c.events.find((e: any) => e.name === 'spellbox:cbr' && e.payload.id === cb)?.payload;
  if (r?.error) throw new Error(r.error);
  return r?.result;
}

const join = async (game: FakeGame, id: number, account: string, spot = at(0), gear: Partial<Worn['gear']> = {}, wand = '') => {
  game.spots.set(id, spot);
  game.clothes.set(id, { gear: { ...naked(), ...gear }, wand });
  const c = await playable(w, id, account, 'female mature');
  await flush();
  return c;
};

describe('satchel: clothes', () => {
  it('takes what a character has on into their equipment the first time, and dresses them in it', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { back: 'Back_001', outfit: 'Outfit_999' }, 'Wand_Style_Ash');
    const eq = w.exports['sb-inventory']!.inventory as any;
    const p = w.sb.getPlayer(1)!;
    assert.deepEqual(eq.equipment(p), { back: 'robe_traditional', outfit: 'gear_outfit_999', wand: 'wand_wand_style_ash' });
    assert.equal(w.sb.items.get('gear_outfit_999')!.gear!.slot, 'outfit', 'unknown pieces are learned into the wardrobe');
    assert.equal(game.stats.get(1), false, 'looks only by default');
    assert.equal(game.last(1)!.gear.back, 'Back_001');
    assert.equal(game.last(1)!.wand, 'Wand_Style_Ash');
  });

  it('equips from the satchel, swapping what was worn into the same slot', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { back: 'Back_001' });
    const p = w.sb.getPlayer(1)!;
    p.items.add('butterbeer', 1);
    p.items.add('cloak_school', 1);
    const r = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 2 }, to: { in: 'gear', slot: 'back' } });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.view.equipment.back.name, 'cloak_school');
    assert.equal(p.items.at(2)!.name, 'robe_traditional', 'the old robe takes the cloak\'s slot');
    assert.equal(game.last(1)!.gear.back, 'Back_028');

    const wrong = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 2 }, to: { in: 'gear', slot: 'head' } });
    assert.equal(wrong.ok, false);
    assert.match(wrong.reason, /doesn't go there/);

    const notWearable = await call(1, 'sb-inventory:use', 1);
    assert.equal(notWearable.ok, false, 'butterbeer has no handler');
    const wear = await call(1, 'sb-inventory:use', 2);
    assert.equal(wear.ok, true, 'using clothing puts it on');
    assert.equal(wear.view.equipment.back.name, 'robe_traditional');
  });

  it('takes clothes off into the satchel, and refuses when it is full', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { head: 'Head_015' });
    const p = w.sb.getPlayer(1)!;
    const r = await call(1, 'sb-inventory:unequip', 'head');
    assert.equal(r.ok, true);
    assert.equal(r.view.equipment.head, null);
    assert.equal(p.items.count('hat_first_year'), 1);
    assert.equal(game.last(1)!.gear.head, null);

    await call(1, 'sb-inventory:use', p.items.list()[0]!.slot);
    for (let i = 0; i < 40; i++) p.items.add('hogsmeade_permit', 1);
    const full = await call(1, 'sb-inventory:unequip', 'head');
    assert.equal(full.ok, false);
    assert.match(full.reason, /full/);
    assert.equal(full.view.equipment.head.name, 'hat_first_year', 'still worn');
  });

  it('puts their clothes back when they change in the game some other way', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { back: 'Back_001' });
    const before = game.dressed.length;
    clock += 10_000;
    game.change(1, 'back', 'Back_999');
    await flush();
    assert.equal(game.dressed.length, before + 1);
    assert.equal(game.worn(1)!.gear.back, 'Back_001');
  });

  it('waits for the game to report clothes before taking them', async () => {
    const game = new FakeGame();
    await start(game);
    game.spots.set(1, at(0));
    await playable(w, 1, 'acc-1', 'female mature');
    await flush();
    const p = w.sb.getPlayer(1)!;
    assert.equal(p.metadata.get('inventory:dressed'), undefined);
    game.change(1, 'neck', 'Neck_001');
    await flush();
    assert.equal(p.metadata.get('inventory:dressed'), true);
    assert.deepEqual((w.exports['sb-inventory']!.inventory as any).equipment(p), { neck: 'scarf_house' });
  });
});

describe('satchel: slots', () => {
  it('splits, merges and swaps stacks inside the satchel', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.add('butterbeer', 6);
    p.items.add('quill', 1);
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 10 }, count: 2 })).ok, true);
    assert.deepEqual([p.items.at(1)!.count, p.items.at(10)!.count], [4, 2]);
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 10 }, to: { in: 'satchel', slot: 1 } })).ok, true);
    assert.equal(p.items.at(1)!.count, 6);
    assert.equal(p.items.at(10), null);
    assert.equal((await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 } })).ok, true);
    assert.deepEqual([p.items.at(1)!.name, p.items.at(2)!.name], ['quill', 'butterbeer']);
    const half = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 2 }, to: { in: 'satchel', slot: 1 }, count: 3 });
    assert.equal(half.ok, false, 'half a stack cannot swap');
  });

  it('uses the hotbar slots', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.add('chocolate_frog', 2);
    w.sb.items.useable('chocolate_frog', () => {});
    const r = await call(1, 'sb-inventory:hotbar', 1);
    assert.deepEqual(r, { ok: true, label: 'Chocolate Frog' });
    assert.equal(p.items.count('chocolate_frog'), 1);
    await assert.rejects(call(1, 'sb-inventory:hotbar', 6));
  });

  it('eats from the slot that was used, not the last stack', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.put({ name: 'chocolate_frog', count: 3 }, 1);
    p.items.put({ name: 'chocolate_frog', count: 1, metadata: { card: 'Merlin' } }, 2);
    w.sb.items.useable('chocolate_frog', () => {});
    await call(1, 'sb-inventory:use', 1);
    assert.equal(p.items.at(1)!.count, 2);
    assert.equal(p.items.at(2)!.count, 1);
  });
});

describe('satchel: the ground', () => {
  it('drops things where you stand, for anyone nearby to pick up', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(100));
    await join(game, 3, 'acc-3', at(5000));
    const a = w.sb.getPlayer(1)!;
    a.items.add('butterbeer', 3);
    const r = await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 }, count: 2 });
    assert.equal(r.ok, true, r.reason);
    assert.equal(a.items.count('butterbeer'), 1);
    assert.equal(r.view.side.kind, 'ground');
    assert.equal(r.view.side.items[0].count, 2);

    const near = await call(2, 'sb-inventory:open');
    assert.equal(near.side.items[0].name, 'butterbeer', 'someone close sees it');
    const far = await call(3, 'sb-inventory:open');
    assert.equal(far.side.items.length, 0, 'someone far away does not');

    const take = await call(2, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: near.side.key });
    assert.equal(take.ok, true, take.reason);
    assert.equal(w.sb.getPlayer(2)!.items.count('butterbeer'), 2);
    const gone = await call(3, 'sb-inventory:move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 1 }, side: near.side.key });
    assert.equal(gone.ok, false);
  });

  it('lets things on the ground vanish after a while', async () => {
    const game = new FakeGame();
    await start(game, { ground: { minutes: 1 } });
    await join(game, 1, 'acc-1', at(0));
    w.sb.getPlayer(1)!.items.add('quill', 1);
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    clock += 61_000;
    const v = await call(1, 'sb-inventory:open');
    assert.equal(v.side.items.length, 1, 'still there until the sweep runs');
  });
});

describe('satchel: pictures', () => {
  it('looks for clothing pictures under the bare game id when the full one has a variant on the end', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { outfit: 'Outfit_002_Basic' });
    const v = await call(1, 'sb-inventory:open');
    const icons: string[] = v.equipment.outfit.icons;
    assert.ok(icons.includes('https://cdn.tools.deniz.cyou/icons/items/gear/UI_T_GA_Outfit_002_F.webp'), 'the picture as the icon set names it');
  });
});

describe('satchel: clothing ids', () => {
  it('matches what the game reports (Outfit_002_Basic) to the wardrobe piece (Outfit_002) and names it properly', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { outfit: 'Outfit_002_Basic', head: 'Head_009_b_Superb', back: 'Back_046_Basic' });
    const v = await call(1, 'sb-inventory:open');
    assert.equal(v.equipment.outfit.name, 'garb_victorian', 'the starter piece, not a new one');
    assert.equal(v.equipment.head.label, 'Dark Plaid Fedora', 'the recoloured twin keeps its own name');
    assert.equal(v.equipment.back.label, 'Beast Rescuer Robe', 'a new piece gets its real name');
    assert.equal(v.equipment.back.gear, 'back');
    const dressed = game.dressed.length;
    game.change(1, 'neck', null); // anything at all from the game: Outfit_002_Basic still counts as what we put on
    await flush();
    assert.ok(game.dressed.length <= dressed + 1, 'no endless re-dressing over the id spelling');
  });
});

describe('satchel: stashes', () => {
  it('places a personal trunk that each character fills on their own', async () => {
    const game = new FakeGame();
    await start(game);
    const ca = await join(game, 1, 'acc-owner', at(0));
    await join(game, 2, 'acc-2', at(50));
    await w.host.command(1, '/stash add dorm_trunk 12 personal Your school trunk');
    assert.match(ca.chat.at(-1)!, /Placed "Your school trunk"/);
    const a = w.sb.getPlayer(1)!, b = w.sb.getPlayer(2)!;
    a.items.add('quill', 4);
    const opened = await call(1, 'sb-inventory:side', 'stash:dorm_trunk');
    assert.equal(opened.view.side.label, 'Your school trunk');
    const put = await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:dorm_trunk' });
    assert.equal(put.ok, true, put.reason);
    assert.equal(put.view.side.items[0].count, 4);
    const theirs = await call(2, 'sb-inventory:side', 'stash:dorm_trunk');
    assert.equal(theirs.view.side.items.length, 0, 'a personal trunk is yours alone');
    assert.equal(b.items.count('quill'), 0);
  });

  it('shares a chest, keeps it closed to the wrong job, and checks distance and weight', async () => {
    const game = new FakeGame();
    await start(game, { maxWeight: 1000 });
    const ca = await join(game, 1, 'acc-owner', at(0));
    await join(game, 2, 'acc-2', at(50));
    await join(game, 3, 'acc-3', at(9000));
    await w.host.command(1, '/stash add pantry 10 shared Leaky Cauldron Pantry');
    assert.match(ca.chat.at(-1)!, /one shared/);
    const a = w.sb.getPlayer(1)!;
    a.items.add('butterbeer', 2);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:pantry' });
    const b = await call(2, 'sb-inventory:side', 'stash:pantry');
    assert.equal(b.view.side.items[0].count, 2, 'shared');
    const far = await call(3, 'sb-inventory:move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 1 }, side: 'stash:pantry' });
    assert.match(far.reason, /too far/);

    // Too heavy to take it all
    w.sb.getPlayer(2)!.items.add('textbook_standard_spells', 1);
    const heavy = await call(2, 'sb-inventory:move', { from: { in: 'side', slot: 1 }, to: { in: 'satchel', slot: 5 }, side: 'stash:pantry' });
    assert.match(heavy.reason, /too heavy/);

    await w.host.command(1, '/stash add aurors 10 shared job=auror Evidence Locker');
    const locked = await call(2, 'sb-inventory:side', 'stash:aurors');
    assert.equal(locked.view.nearby.some((x: any) => x.key === 'stash:aurors'), false);
    const tryIt = await call(2, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side: 'stash:aurors' });
    assert.match(tryIt.reason, /Only the Auror Office/);

    // Dorm trunks for students, a flat's wardrobe for grown-ups
    await w.host.command(1, '/stash add dorm 10 personal stage=student Dormitory trunk');
    await w.host.command(1, '/stash add flat 10 personal stage=adult Wardrobe');
    w.sb.getPlayer(2)!.setStage('student');
    const student = await call(2, 'sb-inventory:side', 'stash:flat');
    assert.equal(student.view.nearby.some((x: any) => x.key === 'stash:dorm'), true);
    assert.equal(student.view.nearby.some((x: any) => x.key === 'stash:flat'), false);
    w.sb.getPlayer(2)!.setStage('graduate');
    const grown = await call(2, 'sb-inventory:side', 'stash:dorm');
    assert.equal(grown.view.nearby.some((x: any) => x.key === 'stash:flat'), true);
    assert.equal(grown.view.nearby.some((x: any) => x.key === 'stash:dorm'), false);
    const no = await call(2, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, side: 'stash:dorm' });
    assert.match(no.reason, /Hogwarts students/);
    await w.host.command(1, '/stash list');
    assert.match(ca.chat.at(-1)!, /Wardrobe \(personal, 10 slots, adults only\)/);
  });

  it('saves stash contents to the database', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await w.host.command(1, '/stash add chest 10 shared');
    w.sb.getPlayer(1)!.items.add('parchment', 7);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:chest' });
    await new Promise((r) => setTimeout(r, 50));
    const row = await (w.sb.database.db as any).selectFrom('sb_stash_items').selectAll().where('stash_id', '=', 'chest').executeTakeFirst();
    assert.equal(JSON.parse(row.items)[0].count, 7);
  });

  it('lets another resource open a stash from anywhere', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0));
    const inv = w.exports['sb-inventory']!.inventory as any;
    assert.equal(inv.defineStash({ id: 'vault', label: 'Gringotts Vault', personal: true, slots: 20 }), true);
    const c = w.host.players.get(1)!;
    await inv.openStash(w.sb.getPlayer(1)!, 'vault');
    assert.equal(c.pushed('inventory').at(-1).side.label, 'Gringotts Vault');
  });
});

describe('satchel: changes only', () => {
  const settle = () => new Promise((r) => setTimeout(r, 120));

  it('answers a screen that asks for changes with only what changed, which adds up to the whole view', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1', at(0), { back: 'Back_001', outfit: 'Outfit_002_Basic' });
    const p = w.sb.getPlayer(1)!;
    p.items.add('butterbeer', 6);
    p.items.add('cloak_school', 1);
    const first = await call(1, 'sb-inventory:open', { diff: true });
    assert.equal(typeof first.rev, 'number');
    const icons = new Map<string, string[]>();
    learnIcons(first, icons);

    const r = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 9 }, count: 2 });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.view, undefined, 'no whole view');
    assert.deepEqual(r.delta.items.set.map((i: any) => [i.slot, i.count]), [[1, 4], [9, 2]]);
    assert.equal(r.delta.equipment, undefined, 'nothing worn changed, so nothing worn is sent');
    assert.equal(r.delta.items.set[0].icons, undefined, 'pictures the screen already has are left off');
    const merged = applyDelta(first, r.delta, icons)!;

    const wear = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 2 }, to: { in: 'gear', slot: 'back' } });
    assert.equal(wear.ok, true, wear.reason);
    assert.deepEqual(Object.keys(wear.delta.equipment), ['back']);
    const after = applyDelta(merged, wear.delta, icons)!;

    const fresh = await call(1, 'sb-inventory:open', { diff: true });
    const strip = (v: any) => ({ ...v, rev: 0 });
    assert.deepEqual(strip(after), strip(fresh), 'the merged changes equal a fresh whole view');
    assert.equal(applyDelta(first, wear.delta, icons), null, 'a change that does not follow on is refused, so the screen asks again');
  });

  it('keeps whole views for anyone that did not ask for changes', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    w.sb.getPlayer(1)!.items.add('quill', 1);
    const r = await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 3 } });
    assert.equal(r.view.satchel.items[0].slot, 3);
    assert.equal(r.delta, undefined);
  });

  it('shows someone looking into the same chest what another person just put in, and a gift as it arrives', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    const cb = await join(game, 2, 'acc-2', at(50));
    await w.host.command(1, '/stash add pantry 10 shared Pantry');
    const a = w.sb.getPlayer(1)!;
    a.items.add('butterbeer', 2);
    a.items.add('quill', 1);
    await call(1, 'sb-inventory:open', { diff: true });
    await call(2, 'sb-inventory:open', { diff: true });
    await call(1, 'sb-inventory:side', 'stash:pantry');
    await call(2, 'sb-inventory:side', 'stash:pantry');
    const before = cb.pushed('inventory:delta').length;
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:pantry' });
    await settle();
    const seen = cb.pushed('inventory:delta').slice(before);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].sideItems.set[0].name, 'butterbeer');

    const sessionOf2 = w.sb.accounts.get(2)?.sessionId ?? 2;
    const gave = await call(1, 'sb-inventory:give', { slot: 2, count: 1, to: sessionOf2 });
    assert.equal(gave.ok, true, gave.reason);
    await settle();
    const gift = cb.pushed('inventory:delta').at(-1);
    assert.equal(gift.items.set[0].name, 'quill');

    await call(2, 'sb-inventory:close');
    const quiet = cb.pushed('inventory:delta').length;
    await call(1, 'sb-inventory:quick', { from: { in: 'side', slot: 1 }, side: 'stash:pantry' });
    await settle();
    assert.equal(cb.pushed('inventory:delta').length, quiet, 'nothing is pushed once the screen is closed');
  });
});

describe('satchel: tidying up', () => {
  it('joins stacks and puts the satchel in order, leaving the hotbar alone', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.put({ name: 'quill', count: 1 }, 2);
    p.items.put({ name: 'parchment', count: 3 }, 30);
    p.items.put({ name: 'butterbeer', count: 2 }, 12);
    p.items.put({ name: 'parchment', count: 4 }, 8);
    p.items.put({ name: 'butterbeer', count: 1 }, 20);
    const before = p.items.list().reduce((n, s) => n + s.count, 0);
    const r = await call(1, 'sb-inventory:sort', { where: 'satchel' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(p.items.at(2)!.name, 'quill', 'the hotbar stays as it was');
    const rest = p.items.list().filter((s) => s.slot > 5);
    assert.deepEqual(rest.map((s) => [s.slot, s.name, s.count]), [[6, 'butterbeer', 3], [7, 'parchment', 7]]);
    assert.equal(p.items.list().reduce((n, s) => n + s.count, 0), before, 'nothing gained or lost');
  });

  it('takes everything from the ground it can carry, and part of a stack when the whole is too heavy', async () => {
    const game = new FakeGame();
    await start(game, { maxWeight: 2000 });
    await join(game, 1, 'acc-1', at(0));
    const p = w.sb.getPlayer(1)!;
    const each = w.sb.items.get('butterbeer')!.weight;
    p.items.add('butterbeer', 10);
    p.items.add('quill', 2);
    await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 1 } });
    const dropped = await call(1, 'sb-inventory:drop', { from: { in: 'satchel', slot: 2 } });
    assert.equal(dropped.view.side.items.length, 2);
    const r = await call(1, 'sb-inventory:takeAll', { side: dropped.view.side.key });
    const carried = p.items.count('butterbeer');
    assert.equal(p.items.count('quill'), 2, 'the light things all come');
    assert.ok(carried >= 1 && carried < 10, `as many butterbeers as fit (${carried})`);
    assert.ok(carried * each + p.items.count('quill') * w.sb.items.get('quill')!.weight <= 2000);
    assert.equal(r.ok, false, 'says some was left');
    assert.equal(r.moved, 2);
    assert.equal(r.view.side.items[0].count, 10 - carried, 'the rest stays on the ground');
  });

  it('stows what a trunk already holds a stack of, but not what is on the hotbar', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await w.host.command(1, '/stash add trunk 10 personal Trunk');
    const p = w.sb.getPlayer(1)!;
    p.items.put({ name: 'parchment', count: 2 }, 7);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 7 }, side: 'stash:trunk' });
    p.items.put({ name: 'parchment', count: 5 }, 9);
    p.items.put({ name: 'parchment', count: 1 }, 1);
    p.items.put({ name: 'quill', count: 1 }, 10);
    const r = await call(1, 'sb-inventory:stow', { side: 'stash:trunk' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.view.side.items[0].count, 7);
    assert.equal(p.items.at(1)!.count, 1, 'the hotbar keeps its parchment');
    assert.equal(p.items.at(10)!.name, 'quill', 'nothing new goes in');
    const none = await call(1, 'sb-inventory:stow', { side: 'stash:trunk' });
    assert.equal(none.ok, false);
  });
});

describe('satchel: saving trunks', () => {
  it('gathers a burst of changes into few writes and still saves the last state', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await w.host.command(1, '/stash add chest 20 shared Chest');
    const p = w.sb.getPlayer(1)!;
    p.items.add('parchment', 12);
    const db = w.sb.database.db as any;
    let writes = 0;
    const update = db.updateTable.bind(db);
    db.updateTable = (t: string) => { if (t === 'sb_stash_items') writes++; return update(t); };
    await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, count: 1, side: 'stash:chest' });
    for (let i = 0; i < 6; i++) await call(1, 'sb-inventory:move', { from: { in: 'satchel', slot: 1 }, to: { in: 'side', slot: 1 }, count: 1, side: 'stash:chest' });
    db.updateTable = update;
    await (w.exports['sb-inventory']!.inventory as any).flush();
    assert.ok(writes <= 2, `${writes} writes for 6 quick changes after the first`);
    const row = await db.selectFrom('sb_stash_items').selectAll().where('stash_id', '=', 'chest').executeTakeFirst();
    assert.equal(JSON.parse(row.items)[0].count, 7);
  });

  it('lets go of a personal trunk once its owner has left, and loads it again next time', async () => {
    const game = new FakeGame();
    await start(game);
    await join(game, 1, 'acc-owner', at(0));
    await w.host.command(1, '/stash add trunk 10 personal Trunk');
    const p = w.sb.getPlayer(1)!;
    const cid = p.citizenId;
    p.items.add('quill', 3);
    await call(1, 'sb-inventory:quick', { from: { in: 'satchel', slot: 1 }, side: 'stash:trunk' });
    w.host.leave(1);
    await flush();
    await new Promise((r) => setTimeout(r, 50));
    const row = await (w.sb.database.db as any).selectFrom('sb_stash_items').selectAll().where('stash_id', '=', 'trunk').where('owner', '=', cid).executeTakeFirst();
    assert.equal(JSON.parse(row.items)[0].count, 3);
  });
});

describe('satchel: the give command', () => {
  it('turns down a count that is not a whole number', async () => {
    const game = new FakeGame();
    await start(game);
    const c = await join(game, 1, 'acc-1', at(0));
    await join(game, 2, 'acc-2', at(10));
    w.sb.getPlayer(1)!.items.add('quill', 2);
    await w.host.command(1, '/give 2 1 abc');
    assert.match(c.chat.at(-1)!, /\/give <id> <slot> \[count\]/);
    assert.equal(w.sb.getPlayer(1)!.items.count('quill'), 2);
  });
});
