import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acrossResources } from './boundary.js';
import { boot, flush, playable, type World } from './harness.js';
import { coins, withOwnDatabase } from '@spellbox/sdk';
import { settings } from '../resources/sb-owlpost/server/config.js';
import type { DeliveryAdapter } from '../resources/sb-owlpost/server/delivery.js';
import { register } from '../resources/sb-owlpost/server/register.js';

const origin = { area: 'Overland', world: 3, x: 100, y: 200, z: 50 };

function recording() {
  const timers = new Map<() => void, number>();
  const calls: { species: string; options: unknown }[] = [];
  const paths: unknown[] = [];
  const destroyed: number[] = [];
  const stopped: number[] = [];
  const state = {
    now: 0, probes: 0, mode: 'ok',
    position: { ...origin } as typeof origin | null,
    hooks: undefined as Parameters<DeliveryAdapter['listen']>[0] | undefined,
  };
  function advance(ms: number) {
    const end = state.now + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1] - b[1])[0];
      if (!next || next[1] > end) break;
      state.now = next[1];
      timers.delete(next[0]);
      next[0]();
    }
    state.now = end;
  }
  const adapter: DeliveryAdapter = {
    now: () => state.now,
    later(ms, fn) {
      timers.set(fn, state.now + ms);
      return () => { timers.delete(fn); };
    },
    locate: () => state.position,
    listen: (hooks) => { state.hooks = hooks; },
    beasts() {
      state.probes++;
      if (state.mode === 'missing') return undefined;
      return {
        catalog() {
          if (state.mode === 'throws') throw new Error('catalog unavailable');
          return [{ id: 'Owl', canFly: state.mode !== 'ground' }];
        },
        create(species, options) {
          const id = calls.push({ species, options });
          if (state.mode === 'spawn') throw new Error('no spawn');
          return {
            id, capturable: true,
            moveAlong(points, opts) {
              paths.push({ points, opts, capturable: this.capturable });
              if (state.mode === 'move') throw new Error('bad path');
              return state.mode !== 'gone';
            },
            stop() {
              stopped.push(id);
              state.hooks!.ended(id, 'stopped');
              if (state.mode === 'stop') throw new Error('stop failed');
            },
            destroy() { destroyed.push(id); },
          };
        },
      };
    },
  };
  return { adapter, state, advance, calls, paths, destroyed, stopped, timers };
}

describe('Owl Post flights', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  async function start(delivery: Record<string, unknown> = {}, mode = 'ok') {
    w = await boot({ resources: ['sb-characters'] });
    const game = recording();
    game.state.mode = mode;
    const api = await register(withOwnDatabase(acrossResources(w.sb)), {
      resourceDir: w.dir, config: { delivery: { enabled: true, ...delivery }, offices: [{ ...origin, id: 'post', label: 'Post' }] },
      where: () => origin, inventory: () => true, delivery: game.adapter,
    });
    const client = await playable(w);
    const to = w.sb.getPlayer(1)!.citizenId;
    const send = (id = to) => api.send({ to: id, body: 'Private letter', from: { name: 'Private sender' } });
    return { ...game, api, send, client, to };
  }

  it('merges defaults without rewriting an owner file and validates delivery settings', async () => {
    w = await boot({ resources: [] });
    assert.deepEqual(settings(w.dir).delivery, {
      enabled: false, areas: ['Overland'], maxOwls: 8, lifetimeSeconds: 12, cooldownSeconds: 30,
    });
    const file = join(w.dir, 'config', 'owlpost.json');
    const custom = '{"delivery":{"areas":["Hogsmeade"],"cooldownSeconds":0}}';
    writeFileSync(file, custom);
    assert.deepEqual(settings(w.dir).delivery, {
      enabled: false, areas: ['Hogsmeade'], maxOwls: 8, lifetimeSeconds: 12, cooldownSeconds: 0,
    });
    assert.equal(readFileSync(file, 'utf8'), custom);
    for (const delivery of [false, { enabled: 1 }, { areas: [''] }, { areas: 'Overland' }, { maxOwls: 0 },
      { lifetimeSeconds: 0 }, { cooldownSeconds: -1 }, { lifetimeSeconds: 1.5 }]) {
      assert.throws(() => settings(w.dir, { delivery }), /delivery/);
    }
  });

  for (const mode of ['off', 'missing', 'ground', 'throws']) {
    it('keeps ordinary post working with delivery ' + mode, async () => {
      const g = await start({ enabled: mode !== 'off' }, mode);
      assert.ok((await g.send()).ok);
      assert.ok((await g.send()).ok);
      g.advance(10000);
      assert.equal(g.state.probes, mode === 'off' ? 0 : 1);
      assert.equal(g.state.hooks, undefined);
      assert.equal(g.calls.length, 0);
      assert.equal(await g.api.unread(g.to), 2);
      assert.equal(g.client.pushed('owlpost:changed').length, 2);
    });
  }

  it('flies once on arrival with no sender data and stands briefly after landing', async () => {
    const g = await start();
    assert.ok((await g.send()).ok);
    assert.match(g.client.pushed('notify').at(-1).message, /Private sender/);
    assert.equal(g.calls.length, 0);
    g.advance(0);
    assert.deepEqual(g.calls, [{ species: 'Owl', options: { preferredOwnerId: 1, x: -800, y: 500, z: 550 } }]);
    assert.deepEqual(g.paths, [{
      points: [{ x: -150, y: 350, z: 300, air: true }, { x: 100, y: 350, z: 50 }],
      opts: { loop: 'once', then: 'stand' }, capturable: false,
    }]);
    g.state.hooks!.ended(99, 'unreachable');
    g.state.hooks!.ended(1, 'arrived');
    g.advance(2000);
    g.state.hooks!.ended(1, 'arrived');
    g.advance(999);
    assert.deepEqual(g.destroyed, []);
    g.advance(1);
    assert.deepEqual(g.destroyed, [1]);
    assert.equal(g.timers.size, 0);
  });

  it('never spawns for a refused letter, offline mail or the login summary', async () => {
    const g = await start();
    assert.equal((await g.api.send({ to: g.to, body: ' ' })).ok, false);
    await w.sb.characters.logout(1);
    assert.ok((await g.send()).ok);
    await w.host.command(1, '/play 1');
    await flush();
    assert.equal(g.client.pushed('owlpost:changed').at(-1).unread, 1);
    g.advance(1000);
    assert.equal(g.calls.length, 0);
  });

  it('skips missing, invalid and excluded locations and rechecks the instance before spawning', async () => {
    const g = await start({ areas: ['Village'], cooldownSeconds: 0 });
    for (const position of [null, origin, { ...origin, area: 'Village', z: NaN }]) {
      g.state.position = position;
      await g.send();
      g.advance(0);
    }
    g.state.position = { ...origin, area: 'Village' };
    await g.send();
    g.state.position.world++;
    g.advance(0);
    assert.equal(g.calls.length, 0);
    await g.send();
    g.advance(0);
    assert.equal(g.calls.length, 1);
    g.state.position.x += 2000;
    g.advance(500);
    assert.deepEqual(g.destroyed, [1]);
  });

  it('counts pending flights toward the cap, drops bursts and honors the cooldown', async () => {
    const g = await start({ maxOwls: 1 });
    await playable(w, 2, 'acc-2');
    const other = w.sb.getPlayer(2)!.citizenId;
    await Promise.all([g.send(), g.send()]);
    await g.send(other);
    g.advance(0);
    await g.send();
    g.advance(12000);
    assert.deepEqual(g.destroyed, [1]);
    assert.equal(g.calls.length, 1);
    await g.send();
    g.advance(18000);
    assert.equal(g.calls.length, 1);
    await g.send();
    g.advance(0);
    assert.equal(g.calls.length, 2);
    assert.equal(await g.api.unread(other), 1);
    assert.equal(await g.api.unread(g.to), 5);
  });

  it('retires failed flights once and ignores stale callbacks after a source is reused', async () => {
    const g = await start({ cooldownSeconds: 0 });
    await g.send();
    const stale = [...g.timers.keys()][0]!;
    g.state.hooks!.left(1);
    await w.sb.characters.logout(1);
    await w.host.command(1, '/newchar Ben Finch');
    await w.host.command(1, '/play 2');
    const other = w.sb.getPlayer(1)!.citizenId;
    assert.notEqual(other, g.to);
    await g.send(other);
    stale();
    g.advance(0);
    assert.equal(g.calls.length, 1);
    g.state.mode = 'stop';
    g.state.hooks!.ended(1, 'unreachable');
    g.state.hooks!.ended(1, 'targetGone');
    assert.deepEqual(g.destroyed, [1]);
    g.state.mode = 'ok';
    await g.send(other);
    g.advance(0);
    await w.sb.characters.logout(1);
    assert.deepEqual(g.destroyed, [1, 2]);
    assert.equal(g.timers.size, 0);
  });

  it('cleans active and pending birds on travel, disconnect and resource stop', async () => {
    const g = await start({ cooldownSeconds: 0 });
    await playable(w, 2, 'acc-2');
    const other = w.sb.getPlayer(2)!.citizenId;
    await g.send();
    g.advance(0);
    g.state.position = null;
    g.advance(500);
    g.state.position = origin;
    await g.send();
    g.advance(0);
    g.state.hooks!.left(1);
    assert.deepEqual(g.destroyed, [1, 2]);
    await g.send();
    g.advance(0);
    await g.send(other);
    g.state.hooks!.stop();
    g.state.hooks!.stop();
    assert.ok((await g.send()).ok);
    g.advance(30000);
    assert.deepEqual(g.stopped, [1, 2, 3]);
    assert.deepEqual(g.destroyed, [1, 2, 3]);
    assert.equal(g.calls.length, 3);
    assert.equal(g.timers.size, 0);
  });

  for (const mode of ['off', 'spawn', 'move', 'gone']) {
    it('preserves postage, notifications and collection when visual mode is ' + mode, async () => {
      const g = await start({ enabled: mode !== 'off', cooldownSeconds: 0 }, mode);
      await playable(w, 2, 'acc-2');
      const sender = w.sb.getPlayer(2)!;
      const recipient = w.sb.getPlayer(1)!;
      const name = 'chocolate_frog';
      const slot = sender.items.put({ name, count: 1 })!;
      sender.money.set('purse', coins(1), 'Postage');
      async function request(source: number, action: string, input: unknown) {
        const id = source;
        await w.host.callClient(source, 'spellbox:cb', { id, name: 'sb-owlpost:' + action, input });
        await flush();
        const answer = w.host.players.get(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id);
        assert.ok(answer?.payload.result.ok);
      }
      let letterId = 0;
      w.sb.on('owlpost:sent', (_from, _to, id) => { letterId = id; });
      await request(2, 'send', { to: g.to, body: 'A gift', items: [{ slot, name, count: 1 }] });
      g.advance(0);
      assert.equal(sender.money.get('purse'), coins(1, -12));
      assert.equal(sender.items.count(name), 0);
      assert.equal(await g.api.unread(g.to), 1);
      assert.equal(g.client.pushed('owlpost:changed').length, 1);
      assert.equal(g.calls.length, mode === 'off' ? 0 : 1);
      assert.equal(g.destroyed.length, mode === 'move' || mode === 'gone' ? 1 : 0);
      assert.equal(g.timers.size, 0);
      assert.ok(letterId > 0);
      await request(1, 'collect', { id: letterId });
      assert.equal(recipient.items.count(name), 1);
      assert.equal(await g.api.unread(g.to), 0);
    });
  }
});
