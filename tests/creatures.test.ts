import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { getCreatures, getJobs, getThirdEye, withOwnDatabase } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { register } from '../resources/sb-creatures/server/register.js';
import { createStore } from '../resources/sb-creatures/server/store.js';
import { settings } from '../resources/sb-creatures/server/config.js';
import de from '../resources/sb-creatures/locales/de.json' with { type: 'json' };
import { register as registerJobs } from '../resources/sb-jobs/server/register.js';

describe('creature pens', () => {
  let w: World;
  let instance: Awaited<ReturnType<typeof register>>;
  afterEach(async () => { instance?.stop(); await w?.stop(); });

  async function start(options: { jobs?: boolean; eye?: boolean; xp?: boolean; fallback?: boolean; legacy?: boolean } = {}) {
    w = await boot({ resources: ['sb-characters', ...(options.eye ? ['sb-3rdeye' as const] : [])] });
    if (options.jobs) {
      const jobs = registerJobs(withOwnDatabase(acrossResources(w.sb)), {
        resourceDir: w.dir, config: {}, ...(options.fallback ? { routes: {} } : {}),
      });
      w.exports['sb-jobs'] = { jobs };
      await jobs.ready();
    }
    const sb = withOwnDatabase(acrossResources(w.sb));
    const state = { now: 0, spawned: 0, destroyed: 0, xp: 0, pos: { x: 0, y: 0, z: 0, area: 'Overland', world: 0 } };
    const keeper = 'creature_keeper';
    if (options.legacy) {
      await (await createStore(sb)).place({ ...state.pos, id: '123456abcdef', species: 'Puffskein', feed: 0, groom: 0, muck: null });
    }
    instance = await register(sb, {
      resourceDir: w.dir, available: !options.legacy,
      now: () => state.now,
      where: () => state.pos,
      species: () => { assert.ok(!options.legacy); return ['Puffskein']; },
      spawn(pen, source) {
        assert.equal(pen.species, 'Puffskein');
        assert.equal(source, 1);
        state.spawned++;
        return { destroy() { state.destroyed++; } };
      },
      tasks: () => getJobs()?.tasks,
      eye: getThirdEye,
      leveling: () => options.xp ? {
        addXp(_p, amount, _reason, opts) {
          assert.equal(opts?.source, 'sb-creatures:care');
          assert.equal(opts.hourlyCap, 20);
          state.xp += amount;
          return { gained: amount, level: 1, levelsGained: 0 };
        },
      } : undefined,
    });
    w.exports['sb-creatures'] = { creatures: instance.api };
    const owner = await playable(w, 1, 'acc-owner');
    const player = w.sb.getPlayer(1)!;
    const pens = () => getCreatures()!.pens();
    const place = async () => {
      await w.host.command(1, '/creatureplace pen puffskein');
      await flush();
      return pens()[0]!;
    };
    const answer = async (value = true, elapsed = 4000) => {
      state.now += elapsed;
      const ask = owner.pushed('ui').at(-1);
      assert.equal(ask.kind, 'progress');
      await w.host.callClient(1, 'spellbox:uiResult', { id: ask.id, value });
      await flush();
    };
    return { sb, state, owner, player, pens, place, answer, keeper };
  }

  it('keeps care and rounds on old servers without trying to spawn animals or place new pens', async () => {
    const { owner, pens, answer, state, keeper } = await start({ legacy: true, jobs: true });
    await w.host.command(1, '/creatureplace pen Puffskein');
    assert.match(owner.chat.at(-1)!, /ArcaneMP 1\.20\.0/);
    assert.equal(pens().length, 1);
    instance.tick();
    assert.equal(state.spawned, 0);
    assert.ok(getJobs()!.tasks.routes()[keeper]!.pools.pens!.some(p => p.id === 'creatures_123456abcdef'));
    state.now = 3600000;
    assert.ok(pens()[0]!.grooming < 100);
    await w.host.command(1, '/creature groom');
    await answer();
    assert.equal(pens()[0]!.grooming, 100);
  });

  it('registers feed with translated labels per player even without sb-inventory', async () => {
    const { sb } = await start();
    const name = sb.items.get('creature_feed')!.label;
    const key = 'core.item.creature_feed';
    assert.equal(sb.i18n.label(1, key, name), 'Creature feed');
    assert.equal(sb.i18n.set(1, 'de'), true);
    assert.equal(sb.i18n.label(1, key, name), de[key]);
  });

  it('writes defaults once and validates partial owner settings without changing the file', async () => {
    await start();
    const file = join(w.dir, 'config', 'creatures.json');
    const load = () => settings(w.dir, () => {});
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).spawnRadius, 5000);
    const raw = '{"xp":{"amount":0},"reach":100}';
    writeFileSync(file, raw);
    assert.deepEqual(load().xp, { amount: 0, hourlyCap: 20 });
    assert.equal(load().reach, 100);
    assert.equal(readFileSync(file, 'utf8'), raw);
    for (const bad of [{ hungerHours: 0 }, { reach: 301, spawnRadius: 300 }, { xp: { hourlyCap: -1 } },
      { feedItem: 'no spaces' }, { groomingHours: '4' }, { careSeconds: 0 }, { cooldownSeconds: -1 }]) {
      writeFileSync(file, JSON.stringify(bad));
      assert.throws(load, /creatures.json is invalid/);
    }
  });

  it('limits placement to staff and catalog species, saves pens and streams by area, world and distance', async () => {
    const { sb, place, pens, state } = await start();
    w.host.join(2, 'acc-guest');
    await flush();
    await w.host.command(2, '/creatureplace pen Puffskein');
    await w.host.command(1, '/creatureplace pen unknown');
    assert.deepEqual(pens(), []);
    const pen = await place();
    assert.equal(pen.hunger, 100);
    const store = await createStore(sb);
    assert.equal((await store.list())[0]!.id, pen.id);
    instance.tick();
    assert.equal(state.spawned, 1);
    state.pos.world++;
    instance.tick();
    assert.equal(state.destroyed, 1);
    state.pos.world--;
    state.pos.area = 'elsewhere';
    instance.tick();
    state.pos.area = 'Overland';
    state.pos.z = 5001;
    instance.tick();
    assert.equal(state.spawned, 1);
    state.pos.z = 0;
    instance.tick();
    assert.equal(state.spawned, 2);
    await w.host.command(1, '/creatureplace remove ' + pen.id);
    assert.deepEqual(await store.list(), []);
    assert.equal(state.destroyed, 2);
  });

  it('decays both meters, spends feed once and grants capped XP without jobs or the eye', async () => {
    const { state, place, player, pens, answer, sb } = await start({ xp: true });
    await place();
    state.now += 2 * 3600000;
    assert.equal(pens()[0]!.hunger, 50);
    assert.equal(pens()[0]!.grooming, 75);
    assert.ok(player.items.add('creature_feed', 2));
    await w.host.command(1, '/creature feed');
    await answer(false);
    assert.equal(player.items.count('creature_feed'), 2);
    await w.host.command(1, '/creature feed');
    await answer();
    assert.equal(player.items.count('creature_feed'), 1);
    assert.equal(pens()[0]!.hunger, 100);
    assert.equal(((await (await createStore(sb)).list())[0] as { feed: number }).feed, state.now);
    await w.host.command(1, '/creature groom');
    await answer();
    assert.equal(pens()[0]!.grooming, 100);
    await w.host.command(1, '/creature muck');
    await answer();
    assert.equal(state.xp, 6);
    state.now += 10 * 3600000;
    assert.equal(pens()[0]!.hunger, 0);
    assert.equal(pens()[0]!.grooming, 0);
  });

  it('checks the bar, location and feed again at completion, without leveling', async () => {
    const { state, place, player, owner, answer, pens } = await start({ eye: true });
    await place();
    const zone = getThirdEye()!.list().find(z => z.resource === 'sb-creatures');
    assert.deepEqual(zone?.options, ['feed', 'groom', 'muck', 'calm']);
    state.now += 3600000;
    const before = owner.pushed('ui').length;
    await w.host.command(1, '/creature feed');
    assert.equal(owner.pushed('ui').length, before);
    assert.ok(player.items.add('creature_feed', 1));
    await w.host.command(1, '/creature feed');
    await answer(true, 10);
    await w.host.command(1, '/creature feed');
    state.pos.world++;
    await answer();
    assert.equal(player.items.count('creature_feed'), 1);
    state.pos.world--;
    await w.host.command(1, '/creature feed');
    player.items.remove('creature_feed', 1);
    await answer();
    assert.equal(pens()[0]!.hunger, 75);
    await w.host.command(1, '/creature groom');
    await answer();
    assert.equal(pens()[0]!.grooming, 100);
  });

  it('keeps shipped stops, reconciles orphaned points and removes only the pen being deleted', async () => {
    const { place, keeper } = await start({ jobs: true });
    const tasks = getJobs()!.tasks;
    const points = () => tasks.routes()[keeper]!.pools.pens!;
    const initial = points();
    assert.ok(initial.length);
    assert.ok((await tasks.addPoint(keeper, 'pens', { id: 'creatures_123456abcdef', label: 'Old', x: 0, y: 0, z: 0 })).ok);
    const pen = await place();
    await instance.refresh();
    assert.deepEqual(points().map(p => p.id), [...initial.map(p => p.id), 'creatures_' + pen.id]);
    await w.host.command(1, '/creatureplace remove ' + pen.id);
    await instance.refresh();
    assert.deepEqual(points(), initial);
  });

  it('registers a keeper route only where missing and retires it with its animals and eye zones', async () => {
    const { place, keeper, state } = await start({ jobs: true, eye: true, fallback: true });
    const tasks = getJobs()!.tasks;
    const pen = await place();
    await instance.refresh();
    const route = tasks.routes()[keeper]!;
    assert.equal(route.rounds[0]!.id, 'pencheck');
    assert.deepEqual(route.pools.pens!.map(p => p.id), ['creatures_' + pen.id]);
    instance.stop();
    assert.equal(state.destroyed, 1);
    assert.equal(tasks.routes()[keeper], undefined);
    assert.ok(!getThirdEye()!.list().some(z => z.resource === 'sb-creatures'));
  });
});
