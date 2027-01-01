import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { coins, getPotions, getShops, getThirdEye, onPotions, withOwnDatabase, type SpellBoxPlayer } from '@spellbox/sdk';
import { acrossResources } from './boundary.js';
import { boot, flush, playable, type ResourceName, type World } from './harness.js';
import { register, type PotionsWorld } from '../resources/sb-potions/server/register.js';
import { ITEMS, PLANTS, POTIONS, RECIPES } from '../resources/sb-potions/server/content.js';
import { settings } from '../resources/sb-potions/server/config.js';
import en from '../resources/sb-potions/locales/en.json' with { type: 'json' };

const MIN = 60000;
const here = { x: 0, y: 0, z: 0, area: 'Overland', world: 0 };

describe('sb-potions', () => {
  let w: World;
  let instance: Awaited<ReturnType<typeof register>> | undefined;
  afterEach(async () => { instance?.stop(); instance = undefined; await w?.stop(); });

  async function start(options: { config?: Record<string, unknown>; resources?: ResourceName[]; leveling?: boolean } = {}) {
    w = await boot({
      resources: options.resources ?? ['sb-characters'],
      shops: { shops: [{ id: 'pippins', label: "J. Pippin's Potions", kind: 'ministry', catalogue: 'apothecary', spot: { area: 'Overland', x: 0, y: 0, z: 0 } }] },
      school: { allowMatureStudents: true, day: { enabled: false } },
    });
    const state = {
      now: 1_000_000, random: 0.99, spots: new Map<number, typeof here>(), labels: new Map<string, string>(),
      remedies: new Map<string, unknown>(), calls: [] as string[], health: true, xp: 0, modifiers: [] as ((p: SpellBoxPlayer, amount: number) => number)[],
    };
    const world: PotionsWorld = {
      where: (s) => state.spots.get(s) ?? here,
      heal: (s, percent) => { state.calls.push(`heal ${s} ${percent}`); return state.health; },
      native: (s, name, seconds) => { state.calls.push(`native ${s} ${name} ${seconds}`); return true; },
      damageTaken: (s, m) => { state.calls.push(`taken ${s} ${m}`); },
      damageGiven: (s, m) => { state.calls.push(`given ${s} ${m}`); },
      visible: (s, on) => { state.calls.push(`visible ${s} ${on}`); },
      scale: (s, v) => { state.calls.push(`scale ${s} ${v}`); },
      sleep: (s, on) => { state.calls.push(`sleep ${s} ${on}`); },
      activity: (s, id) => { state.calls.push(`activity ${s} ${id}`); },
      label: (id, _at, text) => { if (text === null) state.labels.delete(id); else state.labels.set(id, text); },
    };
    mkdirSync(join(w.dir, 'config'), { recursive: true });
    writeFileSync(join(w.dir, 'config', 'potions.json'), JSON.stringify({ drinkSeconds: 0, forage: { seconds: 0, cooldownMinutes: 10, min: 1, max: 2 }, ...options.config }));
    const fault = { method: '', skip: 0 };
    const boots = async () => {
      const sb = withOwnDatabase(acrossResources(w.sb));
      const db = new Proxy(sb.database.db as object, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (key === fault.method) return (table: string) => {
            if (table === 'sb_potions' && fault.skip-- <= 0) throw new Error('simulated potions write failure');
            return value.call(target, table);
          };
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      instance = await register({ ...sb, database: { ...sb.database, db } } as typeof sb, {
        resourceDir: w.dir, world, now: () => state.now, random: () => state.random,
        eye: getThirdEye, shops: getShops, callsPerSecond: 1000,
        mungos: () => ({ remedies: { register: (item, remedy) => { state.remedies.set(item, remedy); return true; } } }),
        leveling: () => (options.leveling ? {
          addXp(_p, amount) { state.xp += amount; return { gained: amount, level: 1, levelsGained: 0 }; },
          addModifier(fn) { state.modifiers.push(fn as never); return () => { state.modifiers.splice(state.modifiers.indexOf(fn as never), 1); }; },
        } : undefined),
      });
      w.exports['sb-potions'] = { potions: instance.api };
      instance.ready();
      return instance;
    };
    await boots();
    const owner = await playable(w, 1, 'acc-owner', 'female mature');
    const player = () => w.sb.getPlayer(1)!;
    let cb = 0;
    const act = async (source: number, place: string, action: string, arg = '', batches = 1) => {
      const id = ++cb;
      await w.host.callClient(source, 'spellbox:cb', { id, name: 'sb-potions:act', input: { place, action, arg, batches } });
      const reply = w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
      assert.ok(reply?.ok, `the callback answered (${reply?.error})`);
      return reply.result as { ok: boolean; reason?: string; message?: string; view?: any };
    };
    const place = async (what: string) => {
      await w.host.command(1, `/potionplace ${what}`);
      const line = owner.chat.at(-1)!;
      const id = line.match(/\(([0-9a-f]{12})\)/)?.[1];
      assert.ok(id, `placed: ${line}`);
      return id;
    };
    const notes = (source = 1) => w.host.getPlayer(source)!.pushed('notify').map((u) => u.message as string);
    return { state, owner, player, act, place, notes, boots, fault };
  }

  for (const item of ['bottle', 'harvest']) {
    it(`does not replay a ${item} after failed persistence and restart`, async () => {
      const { state, player, act, place, boots, fault } = await start();
      const brewing = item === 'bottle';
      const id = await place(brewing ? 'cauldron' : 'plot');
      const output = brewing ? 'wiggenweld_potion' : 'daisy_roots';
      for (const name of ['horklump_juice', 'dittany_leaves', 'daisy_seeds']) player().items.add(name, 1);
      const made = await act(1, id, brewing ? 'brew' : 'plant', brewing ? 'wiggenweld_potion' : 'daisy');
      const collect = () => act(1, id, item, made.view.brews?.[0].id);
      state.now += 10 * MIN;
      fault.method = brewing ? 'deleteFrom' : 'updateTable';
      fault.skip = brewing ? 0 : 1;
      await collect();
      instance!.stop();
      fault.method = '';
      await boots();
      await collect();
      assert.equal(player().items.count(output), brewing ? 1 : 3);
    });
  }

  it('releases a brew after a full bag and keeps it across restart', async () => {
    const { state, player, act, place, boots } = await start();
    const id = await place('cauldron');
    const bag = player().items;
    bag.add('horklump_juice', 1);
    bag.add('dittany_leaves', 1);
    const batch = (await act(1, id, 'brew', 'wiggenweld_potion')).view.brews[0].id;
    state.now += 10 * MIN;
    const add = bag.add;
    bag.add = () => false;
    assert.equal((await act(1, id, 'bottle', batch)).ok, false);
    bag.add = add;
    instance!.stop();
    await boots();
    assert.ok((await act(1, id, 'bottle', batch)).ok);
    assert.equal(bag.count('wiggenweld_potion'), 1);
    assert.equal((await act(1, id, 'bottle', batch)).ok, false);
  });

  it('returns the exact first stack if the second ingredient disappears', async () => {
    const { player, act, place } = await start();
    const id = await place('cauldron');
    const bag = player().items;
    bag.add('horklump_juice', 1, { source: 'cave' });
    bag.add('dittany_leaves', 1);
    const take = bag.take;
    let calls = 0;
    bag.take = (slot, count) => ++calls === 2 ? null : take(slot, count);
    assert.equal((await act(1, id, 'brew', 'wiggenweld_potion')).ok, false);
    assert.equal(bag.list().find((s) => s.name === 'horklump_juice')?.metadata.source, 'cave');
    assert.equal(bag.count('dittany_leaves'), 1);
  });

  it('keeps the seed when the plot cannot be reserved', async () => {
    const { player, act, place, fault } = await start();
    const id = await place('plot');
    player().items.add('daisy_seeds', 1);
    fault.method = 'updateTable';
    assert.equal((await act(1, id, 'plant', 'daisy')).ok, false);
    assert.equal(player().items.count('daisy_seeds'), 1);
  });

  it('preserves ingredient metadata when a brew cannot be saved', async () => {
    const { player, act, place, fault } = await start();
    const id = await place('cauldron');
    const bag = player().items;
    bag.add('horklump_juice', 1, { source: 'cave' });
    bag.add('dittany_leaves', 1);
    fault.method = 'insertInto';
    assert.equal((await act(1, id, 'brew', 'wiggenweld_potion')).ok, false);
    assert.equal(bag.list().find((s) => s.name === 'horklump_juice')?.metadata.source, 'cave');
  });

  it('ships content that hangs together: every seed, harvest, ingredient and bottle is a known item with a name', () => {
    const items = new Set([...Object.keys(ITEMS), 'wiggenweld_potion']);
    for (const [id, p] of Object.entries(PLANTS)) {
      assert.ok(items.has(p.seed) && items.has(p.gives), id);
      assert.ok((en as Record<string, string>)[`potions.plant.${id}`], `${id} has a name`);
    }
    for (const [id, r] of Object.entries(RECIPES)) {
      assert.ok(items.has(r.makes), id);
      assert.ok(POTIONS[r.makes], `${id} makes something that does something`);
      for (const input of Object.keys(r.inputs)) assert.ok(items.has(input), `${id}: ${input}`);
    }
    for (const item of Object.keys(ITEMS)) assert.ok((en as Record<string, string>)[`core.item.${item}`], `${item} has a label`);
    for (const item of Object.keys(POTIONS)) assert.ok(items.has(item), item);
  });

  it('merges an owner\'s file over what ships, and refuses a broken one', async () => {
    await start();
    const dir = join(w.dir, 'owner');
    mkdirSync(join(dir, 'config'), { recursive: true });
    const file = join(dir, 'config', 'potions.json');
    const load = () => settings(dir, () => {});
    writeFileSync(file, JSON.stringify({
      plants: { mandrake: false, daisy: { ...PLANTS.daisy, minutes: 1 } },
      recipes: { felix_felicis: false },
      potions: { wiggenweld_potion: { effects: [{ type: 'heal', percent: 90 }] } },
    }));
    const cfg = load();
    assert.equal(cfg.plants.mandrake, undefined);
    assert.equal(cfg.plants.daisy!.minutes, 1);
    assert.ok(cfg.plants.dittany, 'the rest still ships');
    assert.equal(cfg.recipes.felix_felicis, undefined);
    assert.deepEqual(cfg.potions.wiggenweld_potion!.effects, [{ type: 'heal', percent: 90 }]);
    writeFileSync(file, JSON.stringify({ shipped: false }));
    assert.deepEqual(Object.keys(load().plants), []);
    for (const bad of [{ reach: -1 }, { garden: { maxPlots: 0 } }, { skill: { ranks: [0, 10] } }, { plants: { Bad_Name: PLANTS.daisy } }]) {
      writeFileSync(file, JSON.stringify(bad));
      assert.throws(load, /potions.json is invalid/, JSON.stringify(bad));
    }
  });

  it('grows a plant from seed to harvest: thirst, water, fertiliser, a seed back, skill and the event', async () => {
    const { state, player, act, place, notes } = await start();
    const harvested: unknown[][] = [];
    w.sb.on('potions:harvested', (p, plant, item, count) => { harvested.push([p.source, plant, item, count]); });
    const plot = await place('plot small');
    assert.equal(state.labels.get(plot), 'Herb plot');

    assert.equal((await act(1, plot, 'plant', 'dittany')).reason, 'You need Dittany Seeds.');
    player().items.add('dittany_seeds', 2);
    player().items.add('mooncalf_dung', 1);
    assert.equal((await act(1, plot, 'plant', 'mandrake')).reason, 'Mandrake needs a bigger plot.');
    const planted = await act(1, plot, 'plant', 'dittany');
    assert.equal(planted.message, 'Dittany planted.');
    assert.equal(planted.view.crop.stage, 'seed');
    assert.equal(player().items.count('dittany_seeds'), 1);
    assert.equal(state.labels.get(plot), 'Dittany');
    assert.equal((await act(1, plot, 'plant', 'dittany')).reason, 'Something is already growing here.');
    assert.equal((await act(1, plot, 'water')).reason, 'The soil is still damp.');
    assert.equal((await act(1, plot, 'harvest')).reason, 'It is not ready yet.');

    state.now += 3 * MIN; // half way: thirsty
    instance!.tick();
    assert.equal(state.labels.get(plot), 'Dittany (thirsty)');
    assert.ok(notes().includes('Your Dittany needs watering.'));
    assert.equal((await act(1, plot, 'look')).view.crop.stage, 'wilting');
    assert.equal((await act(1, plot, 'water')).message, 'Aguamenti. The Dittany perks up.');
    assert.equal((await act(1, plot, 'water')).reason, 'It has been watered already.');

    // Mooncalf dung: what is left goes by a quarter faster, and one more comes off the plant.
    assert.equal((await act(1, plot, 'fertilise', 'bezoar')).reason, "That won't feed a plant.");
    assert.ok((await act(1, plot, 'fertilise', 'mooncalf_dung')).ok);
    assert.equal((await act(1, plot, 'fertilise', 'mooncalf_dung')).reason, 'It has been fed already.');
    state.now += 2.4 * MIN;
    instance!.tick();
    assert.equal(state.labels.get(plot), 'Dittany (ripe)');
    assert.ok(notes().includes('Your Dittany is ready to pick.'));

    state.random = 0; // a seed comes back (and a Novice gets no extra leaf)
    const picked = await act(1, plot, 'harvest');
    assert.equal(picked.message, 'You pick Dittany Leaves ×4, and save a seed.');
    assert.equal(player().items.count('dittany_leaves'), 4);
    assert.equal(player().items.count('dittany_seeds'), 2);
    assert.deepEqual(harvested, [[1, 'dittany', 'dittany_leaves', 4]]);
    assert.equal(getPotions()!.skill(player(), 'herbology').points, 6);
    assert.equal(picked.view.crop, null);
    assert.equal(state.labels.get(plot), 'Herb plot');
  });

  it('gives less to a plant nobody watered, keeps a ripe plant its planter\'s for a while, and lets it wither', async () => {
    const { state, player, act, place } = await start();
    const plot = await place('plot');
    await playable(w, 2, 'acc-2', 'female mature');
    player().items.add('daisy_seeds', 2);
    await act(1, plot, 'plant', 'daisy');
    state.now += 5 * MIN;
    assert.equal((await act(1, plot, 'water')).reason, 'It is fully grown. Too late for that.');
    assert.match((await act(2, plot, 'harvest')).reason!, /planted this\. It is theirs for now\.$/);
    assert.match((await act(2, plot, 'clear')).reason!, /planted this/);
    state.now += 31 * MIN; // the claim has run out
    assert.equal((await act(2, plot, 'harvest')).message, 'You pick Daisy Roots ×3.');
    assert.equal(w.sb.getPlayer(2)!.items.count('daisy_roots'), 3);

    await act(1, plot, 'plant', 'daisy');
    state.now += 5 * MIN + 181 * MIN;
    instance!.tick();
    assert.equal(state.labels.get(plot), 'Daisy (withered)');
    assert.equal((await act(1, plot, 'harvest')).reason, 'It has withered. Clear it and start again.');
    assert.equal((await act(2, plot, 'clear')).message, 'You clear the plot.');
  });

  it('holds a character to the plot limit and the rank a plant asks for', async () => {
    const { player, act, place } = await start({ config: { garden: { maxPlots: 1 } } });
    const a = await place('plot large');
    const b = await place('plot large');
    player().items.add('daisy_seeds', 2);
    player().items.add('mandrake_seeds', 1);
    assert.equal((await act(1, a, 'plant', 'mandrake')).reason, 'You need to be Adept for that.');
    assert.ok((await act(1, a, 'plant', 'daisy')).ok);
    assert.equal((await act(1, b, 'plant', 'daisy')).reason, 'You already have 1 plant in the ground.');
    getPotions()!.addSkill(player(), 'herbology', 210);
    assert.equal(getPotions()!.skill(player(), 'herbology').title, 'Adept');
    assert.ok((await act(1, a, 'clear')).ok);
    assert.equal((await act(1, a, 'plant', 'mandrake')).message, 'Mandrake planted.');
  });

  it('brews in batches, bottles when the time is up, and hands nothing back for a cauldron tipped out', async () => {
    const { state, player, act, place, notes } = await start();
    const brewed: unknown[][] = [];
    w.sb.on('potions:brewed', (p, recipe, item, count) => { brewed.push([p.source, recipe, item, count]); });
    const cauldron = await place('cauldron Potions Classroom');
    assert.equal(state.labels.get(cauldron), 'Potions Classroom');
    const seen = await act(1, cauldron, 'look');
    assert.equal(seen.view.screen, 'brew');
    assert.equal(seen.view.recipes.length, Object.keys(RECIPES).length);

    assert.equal((await act(1, cauldron, 'brew', 'wiggenweld_potion')).reason, 'You need Horklump Juice.');
    player().items.add('horklump_juice', 3);
    player().items.add('dittany_leaves', 2);
    assert.equal((await act(1, cauldron, 'brew', 'wiggenweld_potion', 3)).reason, 'You need Dittany Leaves.');
    assert.equal(player().items.count('horklump_juice'), 3, 'nothing was taken');
    assert.equal((await act(1, cauldron, 'brew', 'wiggenweld_potion', 4)).ok, false);
    assert.equal((await act(1, cauldron, 'brew', 'edurus_potion')).reason, 'You need to be Apprentice for that.');
    const on = await act(1, cauldron, 'brew', 'wiggenweld_potion', 2);
    assert.equal(on.message, 'The Wiggenweld Potion is on the fire.');
    assert.equal(player().items.count('horklump_juice'), 1);
    const brew = on.view.brews[0];
    assert.equal(brew.msLeft, 67500, 'the second batch adds half the time');

    assert.equal((await act(1, cauldron, 'bottle', brew.id)).reason, 'It is not done yet.');
    state.now += 68000;
    instance!.tick();
    assert.ok(notes().includes('Your Wiggenweld Potion is ready to bottle.'));
    assert.equal((await act(1, cauldron, 'bottle', brew.id)).message, 'You bottle Wiggenweld Potion ×2.');
    assert.equal(player().items.count('wiggenweld_potion'), 2);
    assert.deepEqual(brewed, [[1, 'wiggenweld_potion', 'wiggenweld_potion', 2]]);
    assert.equal(getPotions()!.skill(player(), 'potions').points, 20);
    assert.equal((await act(1, cauldron, 'bottle', brew.id)).reason, 'That batch is gone.');

    player().items.add('dittany_leaves', 1);
    const second = (await act(1, cauldron, 'brew', 'wiggenweld_potion')).view.brews[0];
    assert.equal((await act(1, cauldron, 'tip', second.id)).message, 'You tip the cauldron out.');
    assert.equal(player().items.count('horklump_juice'), 0);
    assert.equal(player().items.count('wiggenweld_potion'), 2);
  });

  it('keeps plots, crops and brews across a restart, and limits cauldrons on the fire', async () => {
    const { state, player, act, place, boots } = await start({ config: { brewing: { maxBrews: 1 } } });
    const plot = await place('plot');
    const cauldron = await place('cauldron');
    player().items.add('daisy_seeds', 1);
    player().items.add('horklump_juice', 2);
    player().items.add('dittany_leaves', 2);
    await act(1, plot, 'plant', 'daisy');
    await act(1, cauldron, 'brew', 'wiggenweld_potion');
    assert.equal((await act(1, cauldron, 'brew', 'wiggenweld_potion')).reason, 'You already have 1 cauldron on the fire.');

    instance!.stop();
    await boots();
    state.now += 10 * MIN;
    const view = (await act(1, plot, 'look')).view;
    assert.equal(view.crop.stage, 'mature');
    const brews = (await act(1, cauldron, 'look')).view.brews;
    assert.equal(brews.length, 1);
    assert.ok((await act(1, cauldron, 'bottle', brews[0].id)).ok);
    assert.equal(player().items.count('wiggenweld_potion'), 1);
  });

  it('only works where you stand, lists and removes places, and keeps /potionplace for staff', async () => {
    const { state, owner, act, place } = await start();
    const plot = await place('plot');
    const spot = await place('forage horklump_juice');
    assert.equal(state.labels.get(spot), 'Horklump Juice');
    await w.host.command(1, '/potionplace plot huge');
    assert.equal(owner.chat.at(-1), 'A plot is small, medium or large.');
    await w.host.command(1, '/potionplace forage nonsense');
    assert.equal(owner.chat.at(-1), 'There is no item called nonsense.');
    await w.host.command(1, '/potionplace list');
    assert.ok(owner.chat.some((l) => l.startsWith(`${plot}: plot (medium) in Overland`)));

    const guest = await playable(w, 2, 'acc-2', 'female mature');
    const before = guest.chat.length;
    await w.host.command(2, '/potionplace plot');
    assert.equal((await act(1, 'nope', 'look')).ok, false);
    assert.ok(guest.chat.length > before && !/Placed/.test(guest.chat.at(-1)!), 'a player without the permission places nothing');

    state.spots.set(1, { ...here, x: 5000 });
    assert.equal((await act(1, plot, 'plant', 'daisy')).reason, 'You are too far away.');
    await w.host.command(1, '/garden');
    assert.ok(owner.pushed('notify').some((u) => u.message === 'There is no herb plot here.'));
    state.spots.delete(1);
    await w.host.command(1, '/garden');
    assert.equal(owner.pushed('potions:open').at(-1).screen, 'plot');

    await w.host.command(1, `/potionplace remove ${plot}`);
    assert.equal(owner.chat.at(-1), `Removed ${plot}.`);
    assert.equal(state.labels.has(plot), false);
    assert.equal((await act(1, plot, 'look')).ok, false);
  });

  it('forages a spot, then makes you wait before it gives again', async () => {
    const { state, owner, player, place } = await start();
    await place('forage leaping_toadstool_caps');
    await w.host.command(1, '/forage');
    assert.equal(player().items.count('leaping_toadstool_caps'), 2);
    await w.host.command(1, '/forage');
    assert.ok(owner.pushed('notify').some((u) => u.message === 'You have picked this spot clean. Come back in 10 min.'));
    assert.equal(player().items.count('leaping_toadstool_caps'), 2);
    state.now += 11 * MIN;
    state.random = 0;
    await w.host.command(1, '/forage');
    assert.equal(player().items.count('leaping_toadstool_caps'), 3);
  });

  it('makes potions do something: healing, timed effects that end, and a bottle that stays when it would be wasted', async () => {
    const { state, player, notes } = await start();
    const api = getPotions()!;
    const drunk: unknown[][] = [];
    w.sb.on('potions:drunk', (p, item, by) => { drunk.push([p.source, item, by?.source ?? null]); });
    const slotOf = (item: string) => { for (let i = 0; i <= player().items.size(); i++) if (player().items.at(i)?.name === item) return i; throw new Error(`no ${item}`); };

    player().items.add('wiggenweld_potion', 1);
    player().items.add('edurus_potion', 2);
    assert.equal(await w.sb.items.use(player(), slotOf('wiggenweld_potion')), true);
    assert.deepEqual(state.calls, ['heal 1 60']);
    assert.equal(player().items.count('wiggenweld_potion'), 0);
    assert.ok(notes().includes('You drink the Wiggenweld Potion.'));

    assert.equal(await w.sb.items.use(player(), slotOf('edurus_potion')), true);
    assert.deepEqual(state.calls.slice(1), ['native 1 Edurus 60', 'taken 1 0.5']);
    assert.deepEqual(api.active(player()).map((a) => a.item), ['edurus_potion']);
    assert.equal(api.active(player())[0]!.endsAt, state.now + 60000);
    // A second bottle while the first is at work stays in the satchel.
    assert.equal(await w.sb.items.use(player(), slotOf('edurus_potion')), false);
    assert.equal(player().items.count('edurus_potion'), 1);
    assert.ok(notes().includes('Edurus Potion is still at work on you.'));

    assert.equal(api.clear(player(), 'edurus_potion'), 1);
    assert.equal(state.calls.at(-1), 'taken 1 null');
    assert.deepEqual(api.active(player()), []);
    assert.deepEqual(drunk, [[1, 'wiggenweld_potion', null], [1, 'edurus_potion', null]]);

    // Leaving mid-potion undoes what it did.
    await api.apply(player(), 'shrinking_solution');
    assert.equal(state.calls.at(-1), 'scale 1 0.6');
    w.host.leave(1);
    await flush();
    assert.equal(state.calls.at(-1), 'scale 1 null');
  });

  it('ends a timed potion by itself and says so', async () => {
    const { state, player, notes } = await start();
    const api = getPotions()!;
    w.sb.items.define('test_tonic', { label: 'Test Tonic', weight: 1, stack: true, usable: false, consume: false });
    assert.equal(api.definePotion('no_such_item', { effects: [{ type: 'heal', percent: 5 }] }), false);
    assert.equal(api.definePotion('test_tonic', { effects: [{ type: 'invisible', seconds: 1 }] }), true);
    assert.ok((await api.apply(player(), 'test_tonic')).ok);
    assert.equal(state.calls.at(-1), 'visible 1 false');
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(state.calls.at(-1), 'visible 1 true');
    assert.ok(notes().includes('The Test Tonic has worn off.'));
    assert.deepEqual(api.active(player()), []);
  });

  it('gives healers a clean hook: what treats what, giving a potion to someone, and the cured event', async () => {
    const { state, player } = await start();
    const api = getPotions()!;
    await playable(w, 2, 'acc-2', 'female mature');
    const patient = () => w.sb.getPlayer(2)!;
    const cured: unknown[][] = [];
    w.sb.on('potions:cured', (p, tags, item, by) => { cured.push([p.source, tags, item, by?.source ?? null]); });

    assert.deepEqual(api.treats('bones').map((p) => p.item), ['skele_gro']);
    assert.deepEqual(api.treats('wounds').map((p) => p.item).sort(), ['essence_of_dittany', 'wiggenweld_potion']);
    assert.deepEqual(api.get('skele_gro')!.cures, ['bones']);
    assert.equal(api.get('skele_gro')!.recipe, 'skele_gro');
    assert.equal(api.get('chocolate_frog'), undefined);
    assert.equal(api.list().length, Object.keys(POTIONS).length);

    // Straight from the healer's hand: one bottle leaves their satchel.
    assert.equal((await api.administer(player(), patient(), 'skele_gro')).ok, false);
    player().items.add('skele_gro', 1);
    const given = await api.administer(player(), patient(), 'skele_gro');
    assert.deepEqual(given, { ok: true, item: 'skele_gro', healed: true, cured: ['bones'] });
    assert.equal(player().items.count('skele_gro'), 0);
    assert.equal(state.calls.at(-1), 'heal 2 25');
    assert.deepEqual(cured, [[2, ['bones'], 'skele_gro', 1]]);

    // A ward that keeps its own stock applies the effect without a bottle.
    assert.ok((await api.apply(patient(), 'mandrake_restorative_draught', { by: player() })).ok);
    assert.deepEqual(cured[1], [2, ['petrified', 'curse'], 'mandrake_restorative_draught', 1]);
    assert.equal((await api.apply(patient(), 'chocolate_frog')).ok, false);

    // A potion that is still at work comes back to the giver.
    player().items.add('edurus_potion', 2);
    assert.ok((await api.administer(player(), patient(), 'edurus_potion')).ok);
    assert.equal((await api.administer(player(), patient(), 'edurus_potion')).ok, false);
    assert.equal(player().items.count('edurus_potion'), 1);
  });

  it('puts every potion that heals on the St Mungo\'s list of remedies, and again when the hospital restarts', async () => {
    const { state } = await start();
    assert.deepEqual(state.remedies.get('wiggenweld_potion'), { heal: 60, revive: null, castMs: 0, source: 'sb-potions' });
    assert.deepEqual(state.remedies.get('essence_of_dittany'), { heal: 100, revive: 50, castMs: 0, source: 'sb-potions' });
    assert.equal(state.remedies.has('edurus_potion'), false, 'nothing to treat with');
    state.remedies.clear();
    w.sb.emit('stmungos:ready');
    assert.equal(state.remedies.size, 7);
  });

  it('lets other resources add effects, potions, recipes and plants of their own', async () => {
    const { state, player, act, place } = await start();
    const api = getPotions()!;
    const seen: string[] = [];
    api.registerEffect('glow', ({ player: p, effect, item }) => { seen.push(`${p.source} ${item} ${effect.colour}`); return () => { seen.push('off'); }; });
    w.sb.items.define('glow_tonic', { label: 'Glow Tonic', weight: 1, stack: true, usable: true, consume: true });
    w.sb.items.define('glow_moss', { label: 'Glow Moss', weight: 1, stack: true, usable: false, consume: false });
    w.sb.items.define('glow_spores', { label: 'Glow Spores', weight: 1, stack: true, usable: false, consume: false });
    assert.equal(api.definePotion('glow_tonic', { effects: [{ type: 'glow', colour: 'green', seconds: 30 }, { type: 'cure', tags: ['gloom'] }] }), true);
    assert.equal(api.defineRecipe('glow_tonic', { makes: 'glow_tonic', count: 2, inputs: { glow_moss: 1 }, seconds: 10, level: 0 }), true);
    assert.equal(api.defineRecipe('glow_tonic', { makes: 'glow_tonic', count: 2, inputs: { glow_moss: 1 }, seconds: 10, level: 0 }), false, 'a name is taken once');
    assert.equal(api.defineRecipe('bad', { makes: 'nothing', count: 1, inputs: { glow_moss: 1 }, seconds: 10, level: 0 }), false);
    assert.equal(api.definePlant('glow_moss', { label: 'Glow Moss', seed: 'glow_spores', gives: 'glow_moss', yield: 2, minutes: 1, size: 'small', level: 0 }), true);
    assert.ok(api.plants().some((p) => p.id === 'glow_moss'));
    assert.deepEqual(api.treats('gloom').map((p) => p.item), ['glow_tonic']);

    const plot = await place('plot small');
    const cauldron = await place('cauldron');
    player().items.add('glow_spores', 1);
    assert.equal((await act(1, plot, 'plant', 'glow_moss')).message, 'Glow Moss planted.');
    state.now += MIN;
    assert.equal((await act(1, plot, 'harvest')).message, 'You pick Glow Moss ×1.');
    const brew = (await act(1, cauldron, 'brew', 'glow_tonic')).view.brews[0];
    state.now += 10000;
    assert.equal((await act(1, cauldron, 'bottle', brew.id)).message, 'You bottle Glow Tonic ×2.');
    assert.ok((await api.apply(player(), 'glow_tonic')).ok);
    assert.deepEqual(seen, ['1 glow_tonic green']);
    api.clear(player());
    assert.deepEqual(seen, ['1 glow_tonic green', 'off']);
  });

  it('raises your rank as you work and from Potions and Herbology lessons, and pays XP when sb-leveling runs', async () => {
    const { state, player, act, place, notes } = await start({ leveling: true });
    const api = getPotions()!;
    assert.deepEqual(api.skill(player(), 'potions'), { points: 0, rank: 0, title: 'Novice', next: 30 });
    w.sb.emit('player:lessonPassed', player(), 'potions', 'wiggenweld');
    w.sb.emit('player:lessonPassed', player(), 'charms', 'lumos');
    assert.equal(api.skill(player(), 'potions').points, 15);
    assert.equal(api.addSkill(player(), 'potions', 15).title, 'Apprentice');
    assert.ok(notes().includes('Your brewing has come on. You are now Apprentice in Potions.'));

    const cauldron = await place('cauldron');
    player().items.add('ashwinder_eggs', 1);
    player().items.add('mongrel_fur', 1);
    const brew = (await act(1, cauldron, 'brew', 'edurus_potion')).view.brews[0];
    state.now += 60000;
    await act(1, cauldron, 'bottle', brew.id);
    assert.equal(state.xp, 6);
    assert.equal(api.skill(player(), 'potions').points, 40);

    // Felix Felicis: XP counts for a quarter more while it lasts.
    assert.equal(state.modifiers.length, 1);
    assert.equal(state.modifiers[0]!(player(), 100), 100);
    await api.apply(player(), 'felix_felicis');
    assert.equal(state.modifiers[0]!(player(), 100), 125);
    api.clear(player());
    assert.equal(state.modifiers[0]!(player(), 100), 100);

    await w.host.command(1, '/potions');
    assert.ok(w.host.getPlayer(1)!.chat.includes('Potions: Apprentice (40). Herbology: Novice (0).'));
  });

  it('puts ingredients, seeds and potions on sb-shops price lists, and lets a shop-bought potion work', async () => {
    const { state, player } = await start({ resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-shops'] });
    const shops = w.shops!;
    assert.equal(shops.config.catalogues.apothecary!.items.horklump_juice, coins(0, 6));
    assert.equal(shops.config.catalogues.apothecary!.items.skele_gro, coins(6));
    assert.ok(shops.config.catalogues.apothecary!.items.wiggenweld_potion, 'what the shop already sold is still there');
    assert.equal(shops.config.catalogues.dogweed_deathcap!.items.mandrake_seeds, coins(2));
    assert.ok(shops.config.templates.dogweed_deathcap, 'a shop template staff can place');
    // Asking twice adds nothing twice, and an owner's price is never overwritten.
    const edurus = shops.config.catalogues.apothecary!.items.edurus_potion;
    assert.equal(getShops()!.addCatalogue('apothecary', { label: 'x', items: { edurus_potion: '99g', horklump_juice: '99g' } }), 0);
    assert.equal(shops.config.catalogues.apothecary!.items.edurus_potion, edurus);
    assert.equal(getShops()!.addCatalogue('apothecary', { label: 'x', items: { no_such_item: '1g' } }), 0);

    // A bottle of Maxima bought over the counter is a potion like any other.
    player().items.add('maxima_potion', 1);
    let slot = 0;
    for (let i = 0; i <= player().items.size(); i++) if (player().items.at(i)?.name === 'maxima_potion') slot = i;
    assert.equal(await w.sb.items.use(player(), slot), true);
    assert.deepEqual(state.calls, ['native 1 Maxima 60', 'given 1 1.5']);
    assert.equal(player().items.count('maxima_potion'), 0);
  });

  it('takes over the drinking when sb-shops would have done it, whichever of the two started last', async () => {
    const handed: string[] = [];
    w = await boot({
      resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-shops'], school: { allowMatureStudents: true, day: { enabled: false } },
      shopsWorld: { where: () => here, heal: () => { handed.push('shops healed'); return true; }, potion: (_p, item) => { handed.push(item); return item === 'wiggenweld_potion' ? Promise.resolve(true) : undefined; } },
    });
    await playable(w, 1, 'acc-owner', 'female mature');
    const p = w.sb.getPlayer(1)!;
    p.items.add('wiggenweld_potion', 1);
    assert.equal(await w.sb.items.use(p, p.data.items.find((s) => s.name === 'wiggenweld_potion')!.slot), true);
    assert.deepEqual(handed, ['wiggenweld_potion'], 'sb-shops did not heal on top');
    assert.equal(w.sb.getPlayer(1)!.items.count('wiggenweld_potion'), 0);
  });

  it('tells resources that add their own recipes when it starts, and again when it restarts', async () => {
    const { boots } = await start();
    let calls = 0;
    onPotions(w.sb, (potions) => { calls++; assert.equal(typeof potions.defineRecipe, 'function'); });
    assert.equal(calls, 1, 'already up: straight away');
    instance!.stop();
    await boots();
    assert.equal(calls, 2);
  });

  it('shows its places to the 3rd eye and offers a potion to another player only with their yes', async () => {
    const { player, place } = await start({ resources: ['sb-characters', 'sb-3rdeye'] });
    await place('plot');
    await place('cauldron');
    const mine = getThirdEye()!.list().filter((z) => z.resource === 'sb-potions');
    assert.equal(mine.length, 3, 'two places and the offer on players');
    instance!.stop();
    assert.equal(getThirdEye()!.list().filter((z) => z.resource === 'sb-potions').length, 0);
    assert.equal((await getPotions()!.apply(player(), 'wiggenweld_potion')).ok, false, 'a stopped resource does nothing');
  });
});

it('protects discard, refreshes expiring claims and keeps refusals out of browser errors', () => {
  const read = (file: string) => readFileSync(new URL('../resources/sb-potions/' + file, import.meta.url), 'utf8');
  const page = read('ui/app.ts');
  assert.ok(!read('client/main.ts').includes("emit('error'"));
  assert.ok(page.includes("on('refused'"));
  for (const action of ['tip', 'clear']) assert.ok(page.includes("discard('" + action + "'"));
  assert.ok(page.includes('left(c.claimLeft)'));
  assert.ok(page.includes('clearTimeout(watchdog)'));
  assert.ok(read('ui/style.css').includes('grid-template-rows: minmax(0, 1fr)'));
});
