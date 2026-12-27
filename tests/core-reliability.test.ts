import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { sql } from 'kysely';
import { coins } from '@spellbox/sdk';
import { startSpellBox, type SpellBox } from '../resources/sb-core/server/app.js';
import { createSqlBridge, isTransient, withRetry } from '../resources/sb-core/server/kernel/db.js';
import type { Logger } from '../resources/sb-core/server/kernel/log.js';
import type { Player } from '../resources/sb-core/server/core/player.js';
import { FakeHost, flush } from './fake-host.js';

/*
 * What happens when the database misbehaves: a write that fails, a connection that drops, a
 * resource that forgets to hand a connection back. Runs on a SQLite file with the failures put in
 * by hand, so it behaves the same on every machine.
 */

interface Core { sb: SpellBox; host: FakeHost; dir: string; lines: string[]; later: (() => void)[] }
const open: Core[] = [];
const dirs: string[] = [];

async function core(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rel-')), config: Record<string, unknown> = {}): Promise<Core> {
  if (!dirs.includes(dir)) dirs.push(dir);
  const host = new FakeHost(dir);
  const lines: string[] = [];
  const later: (() => void)[] = [];
  const sb = await startSpellBox(host, {
    config: { database: { driver: 'sqlite', sqlite: { file: 'test.db' } }, accounts: { login: false }, counter: { enabled: false }, permissions: { owners: ['acc-owner'] }, ...config },
    logSink: (l) => lines.push(l),
    schedule: (fn) => { later.push(fn); },
    wait: async () => {},
  });
  const c = { sb, host, dir, lines, later };
  open.push(c);
  return c;
}
const stop = async (c: Core) => { open.splice(open.indexOf(c), 1); await c.sb.stop(); };

afterEach(async () => {
  for (const c of open.splice(0)) await c.sb.stop().catch(() => {});
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Joins, makes a character and plays it. */
async function play(c: Core, id = 1, account = 'acc-1'): Promise<Player> {
  const hp = c.host.join(id, account);
  await flush();
  const signed = c.sb.accounts.host.getPlayer(hp.id)!;
  const made = await c.sb.players.create(signed, { firstName: 'Ada', lastName: 'Pennyfeather' });
  assert.ok(made.ok);
  const r = await c.sb.players.select(signed, made.citizenId);
  assert.ok(r.ok);
  return r.player;
}

const lost = () => Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST' });

/** Makes character updates fail: the next `times` of them, or all of them until `broken` is switched off. */
function breakSaves(c: Core, times = Infinity, error: () => Error = lost) {
  const db = c.sb.db as unknown as { updateTable: (...a: unknown[]) => unknown };
  const real = db.updateTable.bind(db);
  const state = { broken: true, tries: 0 };
  db.updateTable = (...a: unknown[]) => {
    if (state.broken && state.tries < times && a[0] === 'sb_characters') { state.tries++; throw error(); }
    return real(...a);
  };
  return state;
}

/** Waits (in real time, a little) for something that takes a few trips round the event loop. */
async function until(what: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (what()) return; await new Promise((r) => setTimeout(r, 5)); }
  assert.fail(`never happened: ${label}`);
}

const purseInDb = async (c: Core, citizenId: string) => JSON.parse((await c.sb.players.repo.get(citizenId))!.money).purse as number;

describe('core: when a save fails', () => {
  it('tells passing errors from real ones, and tries the passing ones again', async () => {
    assert.ok(isTransient({ code: 'ER_LOCK_DEADLOCK' }));
    assert.ok(isTransient({ errno: 1213 }));
    assert.ok(isTransient(lost()));
    assert.ok(isTransient(new Error('database is locked')));
    assert.ok(!isTransient({ code: 'ER_DUP_ENTRY' }));
    assert.ok(!isTransient(new Error('Unknown column')));
    assert.ok(!isTransient(null));

    let calls = 0;
    const r = await withRetry(async () => { if (++calls < 3) throw lost(); return 'in'; }, { waitMs: 0 });
    assert.equal(r, 'in');
    assert.equal(calls, 3);

    calls = 0;
    await assert.rejects(withRetry(async () => { calls++; throw new Error('Unknown column'); }, { waitMs: 0 }), /Unknown column/);
    assert.equal(calls, 1, 'a real error is not tried again');

    calls = 0;
    await assert.rejects(withRetry(async () => { calls++; throw lost(); }, { waitMs: 0, tries: 2 }), /Connection lost/);
    assert.equal(calls, 2, 'gives up after the tries it was given');
  });

  it('rides out a database hiccup without anyone noticing', async () => {
    const c = await core();
    const p = await play(c);
    // The first two tries fail, the third (still inside the same save) goes through.
    const state = breakSaves(c, 2);
    p.money.add('purse', coins(5), 'found');
    await p.save();
    assert.equal(state.tries, 2);
    assert.equal(p.unsaved, false);
    assert.equal(await purseInDb(c, p.citizenId), coins(25));
    assert.ok(c.sb.players.repo.stats().retries >= 1);
    assert.ok(!c.lines.some((l) => l.includes('ERROR')), 'no error for something that fixed itself');
  });

  it('keeps the changes in memory and writes them once the database is back', async () => {
    const c = await core();
    const p = await play(c);
    const state = breakSaves(c);
    p.money.add('purse', coins(5), 'found');
    await p.save();
    assert.equal(p.unsaved, true, 'still to be saved');
    assert.equal(await purseInDb(c, p.citizenId), coins(20), 'nothing half-written');
    assert.ok(c.lines.some((l) => l.includes('saving character') && l.includes('failed')));
    assert.equal(c.later.length >= 1, true, 'a sooner try is queued, not just the minute save');

    const r = await c.sb.players.saveAll();
    assert.deepEqual([r.saved, r.failed], [1, 1]);

    state.broken = false;
    const again = await c.sb.players.saveAll();
    assert.deepEqual([again.saved, again.failed], [1, 0]);
    assert.equal(await purseInDb(c, p.citizenId), coins(25));
  });

  it('a character that leaves while the database is down loses nothing', async () => {
    const c = await core();
    const p = await play(c);
    const id = p.citizenId;
    const state = breakSaves(c);
    p.money.add('purse', coins(7), 'wages');
    p.items.add('chocolate_frog', 2);
    c.host.leave(1);
    const journal = path.join(c.dir, 'unsaved-characters.json');
    await until(() => fs.existsSync(journal), 'the unsaved changes are on disk');
    assert.deepEqual(c.sb.players.repo.strandedIds(), [id]);
    assert.ok(c.lines.some((l) => l.includes(id) && l.includes("didn't take")));

    // Back before the database is: they can't load a copy that is older than the one they left with.
    const hp = c.host.join(2, 'acc-1');
    await flush();
    const signed = c.sb.accounts.host.getPlayer(hp.id)!;
    const refused = await c.sb.players.select(signed, id);
    assert.deepEqual(refused, { ok: false, reason: "This character's last save is still on its way to the vault. Try again in a minute." });
    // Nobody can pay them into the old row either.
    assert.equal(await c.sb.api.money.addOffline(id, 'purse', coins(1), 'owl post'), false);

    state.broken = false;
    const r = await c.sb.players.select(signed, id);
    assert.ok(r.ok, 'the waiting changes went in first');
    assert.equal(r.player.money.get('purse'), coins(27));
    assert.equal(r.player.items.count('chocolate_frog'), 2);
    assert.ok(!fs.existsSync(journal), 'nothing left to keep');
  });

  it('writes what a crashed or stopped server left behind at the next start', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rel-'));
    const c = await core(dir);
    const p = await play(c);
    const id = p.citizenId;
    breakSaves(c);
    p.money.add('purse', coins(3), 'tip');
    await stop(c); // the database never came back
    assert.ok(c.lines.some((l) => l.includes('unsaved-characters.json') && l.includes('next start')));
    const journal = JSON.parse(fs.readFileSync(path.join(dir, 'unsaved-characters.json'), 'utf8'));
    assert.equal(journal.version, 1);
    assert.equal(journal.saves[0].citizenId, id);
    assert.ok('money' in journal.saves[0].columns);
    assert.ok(!('charinfo' in journal.saves[0].columns) && !('job' in journal.saves[0].columns), 'only what changed');

    const next = await core(dir);
    assert.equal(await purseInDb(next, id), coins(23));
    assert.ok(!fs.existsSync(path.join(dir, 'unsaved-characters.json')));
    assert.ok(next.lines.some((l) => l.includes("wrote 1 character save(s) the last run couldn't get into the database")));
  });

  it('never writes an old journal over a newer save, and keeps a file it cannot read', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rel-'));
    const c = await core(dir);
    const p = await play(c);
    const id = p.citizenId;
    p.money.add('purse', coins(10), 'gift');
    await stop(c);

    const file = path.join(dir, 'unsaved-characters.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, saves: [{ citizenId: id, at: '2020-01-01T00:00:00.000Z', columns: { money: '{"purse":1,"gringotts":0}' } }] }));
    const next = await core(dir);
    assert.equal(await purseInDb(next, id), coins(30), 'the newer save stands');
    assert.ok(next.lines.some((l) => l.includes('were dropped')));
    await stop(next);

    fs.writeFileSync(file, '{ not json');
    const third = await core(dir);
    assert.ok(third.lines.some((l) => l.includes('could not read unsaved-characters.json')));
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('unsaved-characters.json.unreadable-')), 'kept for a human to look at');
    assert.ok(!fs.existsSync(file));
  });
});

describe('core: the money log', () => {
  it('prunes old rows a slice at a time and leaves the rest', async () => {
    const c = await core();
    const now = Date.parse('2026-12-27T00:00:00Z');
    const day = 86_400_000;
    const rows = [...Array(25).keys()].map((i) => ({
      citizen_id: 'AAAAAAAA', account: 'purse', delta: 1, balance: i, reason: `row ${i}`,
      // rows 0..14 are 100 down to 30 days old, rows 15..24 are from the last ten days
      created_at: new Date(now - (i < 15 ? (100 - i * 5) : (24 - i)) * day).toISOString(),
    }));
    await c.sb.db.insertInto('sb_money_log').values(rows).execute();
    const repo = c.sb.players.repo;
    assert.equal(await repo.pruneMoneyLog(0, { now }), 0, '0 keeps everything');
    // Slices of 4: three whole slices are older, the fourth holds the cutoff.
    const removed = await repo.pruneMoneyLog(30, { now, slice: 4 });
    const left = await c.sb.db.selectFrom('sb_money_log').select('reason').orderBy('id').execute();
    assert.equal(removed, 14);
    assert.equal(left.length, 11);
    assert.equal(left[0]!.reason, 'row 14', 'the row exactly 30 days old stays');
    assert.equal(await repo.pruneMoneyLog(30, { now, slice: 4 }), 0, 'nothing more to do');
    assert.equal(repo.stats().moneyLog.pruned, 14);
    // A cap on the work per run: the rest waits for the next one.
    assert.equal(await repo.pruneMoneyLog(5, { now, slice: 2, maxSlices: 1 }), 2);
  });

  it('is off unless economy.moneyLogDays says otherwise, and runs on a timer when it does', async () => {
    const off = await core();
    assert.equal(off.sb.config.economy.moneyLogDays, 0);
    await stop(off);
    const on = await core(undefined, { economy: { moneyLogDays: 30 } });
    await on.sb.db.insertInto('sb_money_log').values({ citizen_id: 'A', account: 'purse', delta: 1, balance: 1, reason: 'ancient', created_at: '2020-01-01T00:00:00.000Z' }).execute();
    for (const fn of on.later.splice(0)) fn();
    await flush();
    assert.equal((await on.sb.db.selectFrom('sb_money_log').selectAll().execute()).length, 0);
    assert.ok(on.lines.some((l) => l.includes('money log: removed 1 row(s) older than 30 day(s)')));
  });
});

describe('core: connections lent to other resources', () => {
  const quiet = () => {
    const lines: string[] = [];
    const log: Logger = { debug() {}, info() {}, warn: (m) => lines.push(`WARN ${m}`), error: (m) => lines.push(`ERROR ${m}`), child: () => log };
    return { lines, log };
  };

  it('reports a connection nobody uses, then rolls it back and takes it back', async () => {
    const c = await core();
    const { lines, log } = quiet();
    let t = 0;
    const bridge = createSqlBridge(c.sb.db, { log, clock: () => t, warnIdleMs: 30_000, reclaimIdleMs: 120_000 });
    await c.sb.db.schema.createTable('t_bridge').addColumn('n', 'integer').execute();

    const conn = await bridge.reserve();
    await bridge.execute('begin', [], conn);
    await bridge.execute('insert into t_bridge (n) values (?)', [1], conn);
    assert.deepEqual(bridge.stats(), { held: 1, reclaimed: 0 });

    t = 10_000; bridge.sweep();
    assert.equal(lines.length, 0, 'ten seconds is nothing');
    t = 40_000; bridge.sweep(); bridge.sweep();
    assert.equal(lines.length, 1, 'said once');
    assert.match(lines[0]!, /WARN a resource has held a database connection for 40 s without using it, inside a transaction; last query: insert into t_bridge/);

    t = 200_000; bridge.sweep();
    await flush();
    assert.match(lines[1]!, /ERROR took back a database connection .* \(its open transaction was rolled back\)/);
    assert.deepEqual(bridge.stats(), { held: 0, reclaimed: 1 });
    // Everyone else can use the database again, and the half-done work is gone.
    const rows = await sql<{ n: number }>`select n from t_bridge`.execute(c.sb.db);
    assert.equal(rows.rows.length, 0);
    await assert.rejects(bridge.execute('select 1', [], conn), /was already released/);
  });

  it('a connection in use is never taken away, and a forgotten transaction does not leak into the next user', async () => {
    const c = await core();
    const { lines, log } = quiet();
    let t = 0;
    const bridge = createSqlBridge(c.sb.db, { log, clock: () => t });
    await c.sb.db.schema.createTable('t_bridge2').addColumn('n', 'integer').execute();
    const conn = await bridge.reserve();
    await bridge.execute('begin', [], conn);
    await bridge.execute('insert into t_bridge2 (n) values (?)', [1], conn);
    t = 100_000;
    await bridge.execute('insert into t_bridge2 (n) values (?)', [2], conn); // still busy with it
    t = 125_000; bridge.sweep();
    assert.equal(lines.length, 0, 'used 25 s ago: left alone');
    // Released without commit or rollback (a resource that threw half way).
    bridge.release(conn);
    await flush();
    const rows = await sql<{ n: number }>`select n from t_bridge2`.execute(c.sb.db);
    assert.equal(rows.rows.length, 0, 'rolled back on release');

    // The normal path is untouched: commit, then release.
    const ok = await bridge.reserve();
    await bridge.execute('begin', [], ok);
    await bridge.execute('insert into t_bridge2 (n) values (?)', [3], ok);
    await bridge.execute('commit', [], ok);
    bridge.release(ok);
    await flush();
    assert.equal((await sql<{ n: number }>`select n from t_bridge2`.execute(c.sb.db)).rows.length, 1);
  });

  it('says what was wrong with a bad execute call', async () => {
    const c = await core();
    await assert.rejects(c.sb.api.database.execute('' as string), /sb\.database\.execute\(sql, parameters\): sql must be a non-empty string/);
    await assert.rejects(c.sb.api.database.execute('select 1', 'x' as never), /parameters must be an array/);
  });
});

describe('core: players coming and going while the database is slow', () => {
  it('keeps the roles of someone who rejoins before their last save has finished', async () => {
    const c = await core();
    const p = await play(c, 1, 'acc-owner');
    const account = p.data.accountId;
    await c.sb.api.permissions.grant(account, 'admin', 'console');
    assert.ok(c.sb.api.permissions.has(1, 'admin.kick'));

    // Their last save hangs.
    const repo = c.sb.players.repo;
    const real = repo.saveColumns.bind(repo);
    let letGo!: () => void;
    const held = new Promise<void>((r) => { letGo = r; });
    repo.saveColumns = async (id, columns) => { await held; return real(id, columns); };
    p.money.add('purse', 1, 'pocket change');
    c.host.leave(1);
    await flush();

    // Back on a new connection while that save is still out.
    c.host.join(2, 'acc-owner');
    await flush();
    assert.ok(c.sb.api.permissions.has(2, 'admin.kick'), 'roles read for the new visit');
    letGo();
    await flush();
    assert.ok(c.sb.api.permissions.has(2, 'admin.kick'), 'the old visit finishing must not take them away');
  });

  it('a reused connection number waits for the one before it, and never inherits its character', async () => {
    const c = await core();
    const p = await play(c, 1, 'acc-1');
    const id = p.citizenId;
    const events: string[] = [];
    c.sb.api.on('account:connected', (s) => events.push(`connected ${s}`));
    c.sb.api.on('account:disconnected', (s) => events.push(`disconnected ${s}`));
    c.sb.api.on('player:unloaded', (_c, s) => events.push(`unloaded ${s}`));

    const repo = c.sb.players.repo;
    const real = repo.saveColumns.bind(repo);
    let letGo!: () => void;
    const held = new Promise<void>((r) => { letGo = r; });
    repo.saveColumns = async (cid, columns) => { await held; return real(cid, columns); };
    p.money.add('purse', 1, 'pocket change');
    c.host.leave(1);
    // Someone else gets connection number 1 straight away.
    c.host.join(1, 'acc-2');
    await flush();
    assert.deepEqual(events, [], 'the newcomer is held until the last one is put away');
    letGo();
    await flush();
    assert.deepEqual(events, ['unloaded 1', 'disconnected 1', 'connected 1']);
    assert.equal(c.sb.players.get(1), undefined);
    assert.equal(await purseInDb(c, id), coins(20) + 1);
  });

  it('does not load a character for someone who left while it was being read', async () => {
    const c = await core();
    const p = await play(c);
    const id = p.citizenId;
    await c.sb.players.unload(1);
    const signed = c.sb.accounts.host.getPlayer(1)!;

    const repo = c.sb.players.repo;
    const real = repo.get.bind(repo);
    let letGo!: () => void;
    const held = new Promise<void>((r) => { letGo = r; });
    repo.get = async (cid) => { await held; return real(cid); };
    const selecting = c.sb.players.select(signed, id);
    await flush();
    c.host.leave(1);
    // The same number is back in use by the time the read returns.
    c.host.join(1, 'acc-2');
    letGo();
    const r = await selecting;
    assert.deepEqual(r, { ok: false, reason: 'You left the server.' });
    await flush();
    assert.equal(c.sb.players.getByCitizenId(id), undefined, 'not stranded "in play"');
  });

  it('still lets a player in when their roles or last-seen stamp cannot be read', async () => {
    const c = await core();
    const repo = c.sb.players.repo;
    repo.touchAccount = async () => { throw lost(); };
    const seen: number[] = [];
    c.sb.api.on('account:connected', (s) => seen.push(s));
    c.host.join(1, 'acc-1');
    await flush();
    assert.deepEqual(seen, [1], 'the character screen still gets its cue');
    assert.ok(c.lines.some((l) => l.includes('could not record the visit')));
  });

  it('asks a player to rejoin when their account cannot be looked up, instead of leaving them behind the veil', async () => {
    const c = await core();
    const db = c.sb.db as unknown as { selectFrom: (...a: unknown[]) => unknown };
    const real = db.selectFrom.bind(db);
    db.selectFrom = (...a: unknown[]) => { if (a[0] === 'sb_user_devices as d') throw new Error('Unknown column'); return real(...a); };
    const p = c.host.join(1, 'acc-1');
    await flush();
    assert.equal(p.kicked, "The server couldn't look up your account just now. Join again in a minute.");
    assert.ok(c.lines.some((l) => l.includes('could not look up the account of nick1')));
  });
});

/*
 * The same against a real MySQL/MariaDB, when one is given (SPELLBOX_TEST_MYSQL): connections
 * killed under a save, and the locks only InnoDB takes.
 */
const MYSQL = process.env.SPELLBOX_TEST_MYSQL?.match(/^([^:]+):([^@]*)@([^:/]+):(\d+)\/(\w+)$/);

describe('core: a real MySQL under stress', { skip: !MYSQL && 'set SPELLBOX_TEST_MYSQL to run' }, () => {
  const [, user, password, dbHost, port, name] = MYSQL ?? [];
  const admin = async () => (await import('mysql2/promise')).createConnection({ host: dbHost, port: Number(port), user, password });

  async function mysqlCore(): Promise<Core> {
    const conn = await admin();
    await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
    await conn.end();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rel-'));
    return core(dir, { database: { driver: 'mysql', mysql: { host: dbHost, port: Number(port), user, password, database: name, connectionLimit: 8 } } });
  }

  /** Cuts every connection the core has open, the way a database restart or a flaky network does. */
  async function killConnections(): Promise<number> {
    const conn = await admin();
    const [rows] = await conn.query('SELECT id FROM information_schema.processlist WHERE db = ? AND id <> CONNECTION_ID()', [name]);
    for (const r of rows as { id: number }[]) await conn.query(`KILL ${Number(r.id)}`).catch(() => {});
    await conn.end();
    return (rows as unknown[]).length;
  }

  it('many brand-new players joining in the same moment all get an account', async () => {
    const c = await mysqlCore();
    for (let i = 1; i <= 40; i++) c.host.join(i, `new-${i}`);
    await until(() => c.sb.accounts.host.getPlayers().length === 40 || c.lines.some((l) => l.includes('ERROR')), 'everyone signed in');
    assert.deepEqual(c.lines.filter((l) => l.includes('ERROR')), []);
    assert.equal(new Set(c.sb.accounts.host.getPlayers().map((p) => p.accountId)).size, 40);
  });

  it('a save lands after every connection was cut', async () => {
    const c = await mysqlCore();
    const p = await play(c);
    assert.ok(await killConnections() >= 1);
    p.money.add('purse', coins(5), 'found');
    await p.save();
    assert.equal(p.unsaved, false);
    assert.equal(await purseInDb(c, p.citizenId), coins(25));
  });

  it('a full save with connections dying under it loses nothing and writes nothing twice', async () => {
    const c = await mysqlCore();
    const list: Player[] = [];
    for (let i = 1; i <= 60; i++) list.push(await play(c, i, `acc-${i}`));
    await c.sb.players.saveAll();
    for (let round = 0; round < 3; round++) {
      for (const p of list) { p.money.add('purse', coins(1), `round ${round}`); p.items.add('chocolate_frog', 1); }
      const saving = c.sb.players.saveAll();
      await killConnections();
      await saving;
      // Whatever didn't make it is still in memory and goes in with the next save.
      for (let i = 0; i < 5 && list.some((p) => p.unsaved); i++) await c.sb.players.saveAll();
      assert.equal(list.filter((p) => p.unsaved).length, 0, `round ${round}: everything saved`);
    }
    await c.sb.players.repo.flush();
    const rows = await c.sb.db.selectFrom('sb_characters').select(['citizen_id', 'money', 'items']).execute();
    assert.equal(rows.length, 60);
    for (const r of rows) {
      assert.equal(JSON.parse(r.money).purse, coins(23), 'three payments, each counted once');
      assert.deepEqual((JSON.parse(r.items) as { name: string; count: number }[]).map((s) => [s.name, s.count]), [['chocolate_frog', 3]]);
    }
  });

  it('stopping with the database gone keeps the changes for the next start', async () => {
    const c = await mysqlCore();
    const p = await play(c);
    const id = p.citizenId;
    p.money.add('purse', coins(9), 'last minute');
    // The database "goes away": every write fails from here on.
    breakSaves(c);
    await stop(c);
    assert.ok(fs.existsSync(path.join(c.dir, 'unsaved-characters.json')));
    const next = await core(c.dir, { database: { driver: 'mysql', mysql: { host: dbHost, port: Number(port), user, password, database: name } } });
    assert.equal(await purseInDb(next, id), coins(29));
  });
});
