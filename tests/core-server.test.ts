import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { Batcher } from '../resources/sb-core/server/kernel/batch.js';
import { RateLimiter } from '../resources/sb-core/server/kernel/ratelimit.js';
import { slowQueryLogger } from '../resources/sb-core/server/kernel/db.js';
import { Permissions } from '../resources/sb-core/server/kernel/permissions.js';
import type { Player } from '../resources/sb-core/server/core/player.js';

let w: World | undefined;
const start = async (options?: Parameters<typeof boot>[0]) => { w = await boot({ resources: ['sb-characters'], ...options }); return w; };
afterEach(async () => { await w?.stop(); w = undefined; });

/** Joins `n` players, each with a character in play. */
async function crowd(world: World, n: number): Promise<Player[]> {
  for (let i = 1; i <= n; i++) await playable(world, i, `acc-${i}`);
  return world.core.players.all();
}

describe('core: saving', () => {
  it('writes a full save of many players in one batch, not one write each', async () => {
    const world = await start();
    const list = await crowd(world, 6);
    await world.core.players.repo.flush();
    const before = world.core.players.repo.stats().saves;
    for (const p of list) p.money.add('purse', coins(1), 'wages');
    const r = await world.core.players.saveAll();
    assert.equal(r.saved, 6);
    const after = world.core.players.repo.stats().saves;
    assert.equal(after.items - before.items, 6);
    assert.equal(after.batches - before.batches, 1, 'six saves, one transaction');
    for (const p of list) {
      const row = await world.core.players.repo.get(p.citizenId);
      assert.equal(JSON.parse(row!.money).purse, coins(21));
    }
  });

  it('writes the money log of a whole payday as one insert', async () => {
    const world = await start();
    const list = await crowd(world, 5);
    await world.core.players.repo.flush();
    const before = world.core.players.repo.stats().moneyLog;
    for (const p of list) p.money.add('purse', coins(0, 3), 'payday');
    await flush();
    const after = world.core.players.repo.stats().moneyLog;
    assert.equal(after.items - before.items, 5);
    assert.equal(after.batches - before.batches, 1);
    const rows = await world.core.db.selectFrom('sb_money_log').selectAll().where('reason', '=', 'payday').execute();
    assert.equal(rows.length, 5);
    // history sees rows even while they're still queued
    list[0]!.money.remove('purse', 1, 'just now');
    const history = await world.sb.money.history(list[0]!.citizenId, 1);
    assert.equal(history[0]?.reason, 'just now');
  });

  it('only sends the columns that changed, and nothing when nothing did', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)! as Player;
    await p.save();
    await world.core.players.repo.flush();
    const repo = world.core.players.repo;
    const sent: string[][] = [];
    const real = repo.saveColumns.bind(repo);
    repo.saveColumns = (id, cols) => { sent.push(Object.keys(cols)); return real(id, cols); };

    p.metadata.set('hunger', 40);
    await p.save();
    assert.deepEqual(sent, [['metadata']]);

    // the same value again: no push, no save queued, no write
    const queued = world.later.length;
    const pushes = world.host.players.get(1)!.pushed('data').length;
    p.metadata.set('hunger', 40);
    await flush();
    assert.equal(world.later.length, queued);
    assert.equal(world.host.players.get(1)!.pushed('data').length, pushes);

    // changed and changed back: nothing to write
    p.metadata.set('hunger', 41);
    p.metadata.set('hunger', 40);
    await p.save();
    assert.equal(sent.length, 1);
  });

  it('a quick reload of a character waits for the last save of the one before', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)!;
    const citizenId = p.citizenId;
    p.money.add('purse', coins(5), 'found a purse');
    const hp = world.core.accounts.host.getPlayer(1)!;
    // Log out and straight back in, without waiting: the read must not beat the save.
    const out = world.core.players.unload(1);
    const back = world.core.players.select(hp, citizenId);
    await out;
    const r = await back;
    assert.equal(r.ok, true);
    assert.equal(world.sb.getPlayer(1)!.money.get('purse'), coins(25));
  });

  it('money paid to a character as they leave is not lost to their last save', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)!;
    const citizenId = p.citizenId;
    p.money.add('purse', coins(5), 'tips');
    const out = world.core.players.unload(1);
    const paid = await world.sb.money.addOffline(citizenId, 'purse', coins(1), 'owl post refund');
    await out;
    assert.equal(paid, true);
    const row = await world.core.players.repo.get(citizenId);
    assert.equal(JSON.parse(row!.money).purse, coins(26), 'both the tips and the refund are there');
  });

  it('saves everything still waiting when the core stops', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)!;
    const citizenId = p.citizenId;
    p.items.add('chocolate_frog', 3);
    const db = world.core.db;
    let row: { items: string } | undefined;
    // read before destroy: stop() closes the database
    const realDestroy = db.destroy.bind(db);
    db.destroy = async () => { row = await db.selectFrom('sb_characters').select('items').where('citizen_id', '=', citizenId).executeTakeFirst(); await realDestroy(); };
    await world.stop();
    w = undefined;
    assert.equal(JSON.parse(row!.items)[0]?.count, 3);
  });
});

describe('core: callbacks', () => {
  it('refuses bad input without raising a server error', async () => {
    const world = await start();
    await playable(world);
    const before = world.core.errors.recent(100).length;
    await world.host.callClient(1, 'spellbox:cb', { id: 7, name: 'spellbox:useItem', input: 'not a slot' });
    const reply = world.host.players.get(1)!.events.filter((e) => e.name === 'spellbox:cbr').at(-1)!.payload;
    assert.deepEqual(reply, { id: 7, ok: false, error: 'request rejected' });
    assert.equal(world.core.errors.recent(100).length, before, 'a client sending junk is not a server bug');
  });
});

describe('core: rate limits', () => {
  it('forgets a player in one go and drops refilled buckets', () => {
    let t = 0;
    const rl = new RateLimiter(() => t);
    assert.equal(rl.take('1:a', 1, 1), true);
    assert.equal(rl.take('1:a', 1, 1), false);
    rl.take('1:b', 1, 2);
    rl.take('12:a', 1, 1);
    rl.forget('1:');
    assert.equal(rl.size, 1, 'player 12 is untouched');
    assert.equal(rl.take('1:a', 1, 1), true, 'a fresh bucket after forget');
    rl.forget('1:a');
    assert.equal(rl.size, 1);
    t = 500;
    assert.equal(rl.sweep(), 1, 'half refilled: kept');
    t = 1000;
    assert.equal(rl.sweep(), 0, 'full again: dropped');
    assert.equal(rl.size, 0);
  });
});

describe('core: batcher', () => {
  it('chunks, keeps per-item failures apart and waits on flush', async () => {
    const seen: number[][] = [];
    const b = new Batcher<number>(async (items) => { seen.push(items); return items.map((i) => (i === 3 ? new Error('three') : undefined)); }, { max: 2, parallel: 1 });
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map((i) => b.add(i)));
    assert.deepEqual(seen, [[1, 2], [3, 4], [5]]);
    assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    void b.add(6);
    await b.flush();
    assert.deepEqual(seen.at(-1), [6]);
    assert.equal(b.stats.failed, 1);
  });
});

describe('core: database', () => {
  it('warns about slow queries without flooding the console', () => {
    const lines: string[] = [];
    let t = 0;
    const log = { debug() {}, info() {}, warn: (m: string) => lines.push(m), error() {}, child() { return log; } };
    const slow = slowQueryLogger(100, log, () => t)!;
    const event = (ms: number) => ({ level: 'query', queryDurationMillis: ms, query: { sql: 'select  *\n from sb_characters', parameters: [] } }) as never;
    slow(event(50));
    slow(event(150));
    slow(event(300));
    t = 11_000;
    slow(event(200));
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /150 ms for select \* from sb_characters/);
    assert.match(lines[1]!, /and 1 more slow/);
    assert.equal(slowQueryLogger(0, log), undefined, '0 turns it off');
  });

  it('checks permissions for owners by either id', async () => {
    const perms = new Permissions(undefined as never, { owner: ['*'], staff: ['admin.*'] }, ['arcane-1']);
    perms.alias('SB-AAAAAA', 'arcane-1');
    assert.equal(perms.has('SB-AAAAAA', 'anything'), true);
    assert.equal(perms.has('SB-BBBBBB', 'admin.kick'), false);
    (perms as unknown as { grants: Map<string, Set<string>> }).grants.set('SB-BBBBBB', new Set(['staff']));
    assert.equal(perms.has('SB-BBBBBB', 'admin.kick'), true);
    assert.equal(perms.has('SB-BBBBBB', 'admin'), false, '"admin.*" is not "admin"');
    assert.equal(perms.has('SB-BBBBBB', 'school.points'), false);
  });
});
