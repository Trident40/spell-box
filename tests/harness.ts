import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forgetExports, withOwnDatabase, type SpellBoxServerApi } from '@spellbox/sdk';
import { startSpellBox, type SpellBox } from '../resources/sb-core/server/app.js';
import { register as registerCharacters } from '../resources/sb-characters/server/register.js';
import { register as registerSchool, type School } from '../resources/sb-school/server/register.js';
import { register as registerSorting, type Sorting } from '../resources/sb-sorting/server/register.js';
import { register as registerSpells } from '../resources/sb-spells/server/register.js';
import { register as registerJobs } from '../resources/sb-jobs/server/register.js';
import { register as registerAdmin, type AdminHandle, type AdminWorld } from '../resources/sb-admin/server/register.js';
import { register as registerGringotts } from '../resources/sb-gringotts/server/register.js';
import { register as registerInventory } from '../resources/sb-inventory/server/register.js';
import { register as registerLeveling, type Leveling, type LevelingWorld } from '../resources/sb-leveling/server/register.js';
import { register as registerBillboards, type Billboards, type BillboardWorld } from '../resources/sb-billboards/server/register.js';
import { register as registerEye, type ThirdEye, type EyeWorld } from '../resources/sb-3rdeye/server/register.js';
import { register as registerAuror, type Auror, type AurorWorld } from '../resources/sb-auror/server/register.js';
import { register as registerShops, type Shops, type ShopsWorld } from '../resources/sb-shops/server/register.js';
import { FakeHost, flush, type FakePlayer } from './fake-host.js';
import { acrossResources } from './boundary.js';

/**
 * SQLite in memory by default. Set SPELLBOX_TEST_MYSQL=user:password@host:port/database to run the
 * same suite against a real MySQL/MariaDB (the database is wiped before every boot).
 */
const MYSQL = process.env.SPELLBOX_TEST_MYSQL?.match(/^([^:]+):([^@]*)@([^:/]+):(\d+)\/(\w+)$/);

async function database() {
  if (!MYSQL) return { driver: 'sqlite', sqlite: { file: ':memory:' } };
  const [, user, password, host, port, name] = MYSQL;
  const { createConnection } = await import('mysql2/promise');
  const conn = await createConnection({ host, port: Number(port), user, password });
  await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
  await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
  await conn.end();
  return { driver: 'mysql', mysql: { host, port: Number(port), user, password, database: name } };
}

export type ResourceName = 'sb-characters' | 'sb-school' | 'sb-sorting' | 'sb-spells' | 'sb-jobs' | 'sb-admin' | 'sb-gringotts' | 'sb-inventory' | 'sb-leveling' | 'sb-3rdeye' | 'sb-billboards' | 'sb-auror' | 'sb-shops';
export const ALL: ResourceName[] = ['sb-characters', 'sb-school', 'sb-sorting', 'sb-spells', 'sb-jobs', 'sb-admin', 'sb-gringotts', 'sb-inventory', 'sb-leveling', 'sb-3rdeye'];

export interface World {
  dir: string;
  host: FakeHost;
  core: SpellBox;
  sb: SpellBoxServerApi;
  school?: School;
  sorting?: Sorting;
  jobs?: import('@spellbox/sdk').SpellBoxJobsApi;
  leveling?: Leveling;
  billboards?: Billboards;
  eye?: ThirdEye;
  auror?: Auror;
  shops?: Shops;
  admin?: AdminHandle;
  /** Debounced saves waiting to run. */
  later: (() => void)[];
  /** What `Imports.get(name)` returns, for SDK helpers and example resources. */
  exports: Record<string, Record<string, unknown>>;
  stop(): Promise<void>;
}

/** Boots sb-core on a fake host plus whichever resources you ask for, like a server would. */
export async function boot(options: { core?: Record<string, unknown>; school?: Record<string, unknown>; sorting?: Record<string, unknown>; questions?: unknown; places?: Record<string, unknown>; world?: import('../resources/sb-school/server/register.js').SchoolWorld; spells?: Record<string, unknown>; gringotts?: Record<string, unknown>; inventory?: Record<string, unknown>; game?: import('../resources/sb-inventory/server/register.js').InventoryGame; leveling?: Record<string, unknown>; levelingWorld?: LevelingWorld; eye?: Record<string, unknown>; eyeWorld?: EyeWorld; billboards?: Record<string, unknown>; billboardWorld?: BillboardWorld; admin?: Record<string, unknown>; adminWorld?: AdminWorld; adminDoors?: import('../resources/sb-admin/server/register.js').DoorWorld; shops?: Record<string, unknown>; shopsWorld?: ShopsWorld; auror?: Record<string, unknown>; aurorWorld?: AurorWorld; random?: () => number; houseCup?: () => Record<string, number>; characters?: Parameters<typeof registerCharacters>[1]; resources?: ResourceName[]; now?: () => Date; clock?: () => number; logSink?: (line: string) => void } = {}): Promise<World> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spellbox-'));
  const resourceDir = (name: string) => { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const host = new FakeHost(resourceDir('sb-core'));
  const later: (() => void)[] = [];
  const core = await startSpellBox(host, {
    config: { database: await database(), permissions: { owners: ['acc-owner'] }, accounts: { login: false }, ...options.core },
    ...(options.clock ? { now: options.clock } : {}),
    logSink: options.logSink ?? (process.env.SB_LOG ? console.log : () => {}),
    random: (() => { let i = 0; return () => ((i++ * 0.37) % 1); })(),
    schedule: (fn) => { later.push(fn); },
  });
  const sb = core.api;
  // A resource starting or stopping on a real server comes with an event that makes the SDK ask
  // for its exports afresh. Here a test just swaps the entry, so that does the same job.
  const exports: World['exports'] = new Proxy({ 'sb-core': { core: sb } } as World['exports'], {
    set(target, key, value) { target[String(key)] = value; forgetExports(String(key)); return true; },
    deleteProperty(target, key) { delete target[String(key)]; forgetExports(String(key)); return true; },
  });
  const world: World = {
    dir, host, core, sb, later, exports,
    async stop() { await world.admin?.stop(); await core.stop(); fs.rmSync(dir, { recursive: true, force: true }); },
  };

  // Each resource gets sb-core's API the way the real server hands it over (see boundary.ts),
  // then the SDK gives it its own database handle, exactly like waitForSpellBox() does in game.
  const remote = withOwnDatabase(acrossResources(sb));
  try {
    for (const r of options.resources ?? ALL) {
      if (r === 'sb-characters') registerCharacters(remote, options.characters);
      if (r === 'sb-school') {
        // The school day runs on the wall clock, so tests that aren't about it switch it off.
        world.school = await registerSchool(remote, {
          resourceDir: resourceDir(r), config: options.school ?? { day: { enabled: false } },
          ...(options.now ? { now: options.now } : {}), ...(options.places ? { places: options.places } : {}), ...(options.world ? { world: options.world } : {}),
          sortingRunning: () => !!exports['sb-sorting'], sortingCheckMs: 0,
        });
        exports[r] = { school: world.school.api };
      }
      if (r === 'sb-sorting') {
        world.sorting = registerSorting(remote, {
          resourceDir: resourceDir(r), config: options.sorting ?? {}, ...(options.questions !== undefined ? { questions: options.questions } : {}),
          school: () => acrossResources(exports['sb-school'])?.school as never, random: () => 0.6,
        });
        exports[r] = { sorting: world.sorting.api };
      }
      if (r === 'sb-spells') exports[r] = { spells: registerSpells(remote, { resourceDir: resourceDir(r), config: options.spells ?? {} }) };
      if (r === 'sb-jobs') { world.jobs = registerJobs(remote, { resourceDir: resourceDir(r), config: {} }); exports[r] = { jobs: world.jobs }; }
      if (r === 'sb-admin') {
        world.admin = await registerAdmin(remote, { config: options.admin ?? {}, listen: false, ...(options.adminWorld ? { world: options.adminWorld } : {}), ...(options.adminDoors ? { doors: options.adminDoors } : {}), ...(options.clock ? { clock: options.clock } : {}) });
        exports[r] = { admin: world.admin.api };
      }
      if (r === 'sb-gringotts') exports[r] = { gringotts: registerGringotts(remote, { resourceDir: resourceDir(r), config: options.gringotts ?? {} }) };
      if (r === 'sb-leveling') {
        world.leveling = await registerLeveling(remote, { resourceDir: resourceDir(r), config: options.leveling ?? {}, ...(options.levelingWorld ? { world: options.levelingWorld } : {}), ...(options.clock ? { now: options.clock } : {}) });
        exports[r] = { leveling: world.leveling.api };
      }
      if (r === 'sb-billboards') {
        world.billboards = await registerBillboards(remote, {
          resourceDir: resourceDir(r), config: options.billboards ?? { houseCupSeconds: 0 },
          ...(options.billboardWorld ? { world: options.billboardWorld } : {}), ...(options.houseCup ? { houseCup: options.houseCup } : {}),
          newId: (() => { let i = 0; return () => `b${++i}`; })(),
        });
        exports[r] = { billboards: world.billboards.api };
      }
      if (r === 'sb-3rdeye') {
        // Nobody is anywhere unless the test says so: a world where every player stands at the origin.
        const eyeWorld: EyeWorld = options.eyeWorld ?? { find: (type, id) => (type === 'player' && host.getPlayer(id) ? { id, position: { x: 0, y: 0, z: 0 } } : null), position: () => ({ x: 0, y: 0, z: 0 }), areaId: () => null };
        world.eye = registerEye(remote, { resourceDir: resourceDir(r), config: options.eye ?? {}, world: eyeWorld });
        exports[r] = { eye: world.eye.api };
      }
      if (r === 'sb-auror') {
        world.auror = await registerAuror(remote, { config: options.auror ?? {}, settleMs: 0, ...(options.aurorWorld ? { world: options.aurorWorld } : {}), ...(options.clock ? { clock: options.clock } : {}), ...(options.random ? { random: options.random } : {}) });
        exports[r] = { auror: world.auror.api };
      }
      if (r === 'sb-shops') {
        world.shops = await registerShops(remote, {
          resourceDir: resourceDir(r), config: options.shops ?? {}, ...(options.shopsWorld ? { world: options.shopsWorld } : {}),
          eye: () => exports['sb-3rdeye']?.eye as never,
        });
        exports[r] = { shops: world.shops.api };
      }
      if (r === 'sb-inventory') exports[r] = { inventory: await registerInventory(remote, { resourceDir: resourceDir(r), config: options.inventory ?? {}, ...(options.game ? { game: options.game } : {}), ...(options.clock ? { now: options.clock } : {}) }) };
    }
  } catch (e) {
    await world.stop(); // a resource refused to start: don't leave the database pool open
    throw e;
  }
  (globalThis as any).Imports = { get: (name: string) => acrossResources(exports[name]) };
  return world;
}

/** Joins, makes a character with /newchar and plays it with /play. */
export async function playable(w: World, id = 1, account = 'acc-1', extra = ''): Promise<FakePlayer> {
  const p = w.host.join(id, account);
  await flush();
  await w.host.command(id, `/newchar Ada Pennyfeather ${extra}`.trim());
  await w.host.command(id, '/play 1');
  return p;
}

export { flush };
