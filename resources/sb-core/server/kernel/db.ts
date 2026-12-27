import path from 'node:path';
import { CompiledQuery, Kysely, sql, type LogEvent } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { CoreConfig } from '../config-schema.js';
import type { Logger } from './log.js';
import { createNodeSqliteDialect } from './sqlite.js';

export interface AccountsTable { account_id: string; created_at: string; last_seen: string; nickname: string }
export interface CharactersTable {
  citizen_id: string;
  account_id: string;
  slot: number;
  charinfo: string;
  stage: string;
  school: string;
  job: string;
  gang: string;
  money: string;
  items: string;
  metadata: string;
  /** JSON CharacterLook, or null for characters made before looks were saved. */
  appearance: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface MoneyLogTable {
  id?: number;
  citizen_id: string;
  account: string;
  /** Knuts. */
  delta: number;
  /** Knuts. */
  balance: number;
  reason: string;
  created_at: string;
}
export interface AccountRolesTable { account_id: string; role: string; granted_by: string; created_at: string }

/** A Spell-Box account: its own id, and (with the login screen on) a username, password and PIN. */
export interface UsersTable {
  spellbox_id: string;
  username: string | null;
  /** Lowercased username, unique. */
  username_key: string | null;
  password_hash: string | null;
  pin_hash: string | null;
  failed_attempts: number;
  /** How many lockouts in a row; each one lasts twice as long as the last. */
  lock_level: number;
  locked_until: string | null;
  /** An admin reset it: the next join from a linked game account sets a new password and PIN. */
  reset_required: number;
  created_at: string;
  last_login: string | null;
  /** The language they picked ("de"), or null to follow their system / the server default. */
  language: string | null;
}
/** ArcaneMP accounts (the key file on a player's PC) linked to a Spell-Box account. */
export interface UserDevicesTable { arcane_id: string; spellbox_id: string; linked_at: string; last_seen: string }

export interface Database {
  sb_users: UsersTable;
  sb_user_devices: UserDevicesTable;
  sb_accounts: AccountsTable;
  sb_characters: CharactersTable;
  sb_money_log: MoneyLogTable;
  sb_account_roles: AccountRolesTable;
}

export type DB = Kysely<Database>;

export type Dialect = 'mysql' | 'sqlite';

/** Large JSON blobs: MySQL's TEXT tops out at 64 KB, so use MEDIUMTEXT (16 MB) there. */
const big = (d: Dialect) => sql.raw(d === 'mysql' ? 'mediumtext' : 'text');

/** Core migrations. Append only: never edit one that has shipped. */
export const coreMigrations = (dialect: Dialect): Record<string, Migration> => ({
  '0001_core': {
    async up(db: Kysely<any>) {
      await db.schema.createTable('sb_accounts')
        .addColumn('account_id', 'varchar(128)', (c) => c.primaryKey())
        .addColumn('nickname', 'varchar(128)', (c) => c.notNull().defaultTo(''))
        .addColumn('created_at', 'varchar(32)', (c) => c.notNull())
        .addColumn('last_seen', 'varchar(32)', (c) => c.notNull())
        .execute();

      await db.schema.createTable('sb_characters')
        .addColumn('citizen_id', 'varchar(16)', (c) => c.primaryKey())
        .addColumn('account_id', 'varchar(128)', (c) => c.notNull())
        .addColumn('slot', 'integer', (c) => c.notNull())
        .addColumn('charinfo', big(dialect), (c) => c.notNull())
        .addColumn('stage', 'varchar(16)', (c) => c.notNull())
        .addColumn('school', big(dialect), (c) => c.notNull())
        .addColumn('job', big(dialect), (c) => c.notNull())
        .addColumn('gang', big(dialect), (c) => c.notNull())
        .addColumn('money', big(dialect), (c) => c.notNull())
        .addColumn('items', big(dialect), (c) => c.notNull())
        .addColumn('metadata', big(dialect), (c) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c) => c.notNull())
        .addColumn('deleted_at', 'varchar(32)')
        .execute();
      await db.schema.createIndex('sb_characters_account').on('sb_characters').columns(['account_id', 'deleted_at']).execute();

      await db.schema.createTable('sb_money_log')
        .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
        .addColumn('citizen_id', 'varchar(16)', (c) => c.notNull())
        .addColumn('account', 'varchar(64)', (c) => c.notNull())
        .addColumn('delta', 'bigint', (c) => c.notNull())
        .addColumn('balance', 'bigint', (c) => c.notNull())
        .addColumn('reason', 'varchar(255)', (c) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c) => c.notNull())
        .execute();
      await db.schema.createIndex('sb_money_log_citizen').on('sb_money_log').column('citizen_id').execute();

      await db.schema.createTable('sb_account_roles')
        .addColumn('account_id', 'varchar(128)', (c) => c.notNull())
        .addColumn('role', 'varchar(64)', (c) => c.notNull())
        .addColumn('granted_by', 'varchar(128)', (c) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c) => c.notNull())
        .addPrimaryKeyConstraint('sb_account_roles_pk', ['account_id', 'role'])
        .execute();
    },
  },
  '0002_appearance': {
    async up(db: Kysely<any>) {
      await db.schema.alterTable('sb_characters').addColumn('appearance', big(dialect)).execute();
    },
  },
  '0003_spellbox_accounts': {
    async up(db: Kysely<any>) {
      await db.schema.createTable('sb_users')
        .addColumn('spellbox_id', 'varchar(16)', (c) => c.primaryKey())
        .addColumn('username', 'varchar(32)')
        .addColumn('username_key', 'varchar(32)', (c) => c.unique())
        .addColumn('password_hash', 'varchar(255)')
        .addColumn('pin_hash', 'varchar(255)')
        .addColumn('failed_attempts', 'integer', (c) => c.notNull().defaultTo(0))
        .addColumn('lock_level', 'integer', (c) => c.notNull().defaultTo(0))
        .addColumn('locked_until', 'varchar(32)')
        .addColumn('reset_required', 'integer', (c) => c.notNull().defaultTo(0))
        .addColumn('created_at', 'varchar(32)', (c) => c.notNull())
        .addColumn('last_login', 'varchar(32)')
        .execute();
      await db.schema.createTable('sb_user_devices')
        .addColumn('arcane_id', 'varchar(128)', (c) => c.primaryKey())
        .addColumn('spellbox_id', 'varchar(16)', (c) => c.notNull())
        .addColumn('linked_at', 'varchar(32)', (c) => c.notNull())
        .addColumn('last_seen', 'varchar(32)', (c) => c.notNull())
        .execute();
      await db.schema.createIndex('sb_user_devices_user').on('sb_user_devices').column('spellbox_id').execute();
    },
  },
  '0004_user_language': {
    async up(db: Kysely<any>) {
      await db.schema.alterTable('sb_users').addColumn('language', 'varchar(16)').execute();
    },
  },
});

/** What to tell an owner when MySQL says no, by its error code. */
const MYSQL_HINTS: Record<string, string> = {
  ECONNREFUSED: 'nothing answered on that address and port. Is MySQL running, and listening on that port?',
  ENOTFOUND: "that host name doesn't resolve. Check \"host\" for a typo (127.0.0.1 for a database on this machine).",
  EAI_AGAIN: "that host name doesn't resolve right now. Check \"host\" and the machine's DNS.",
  ETIMEDOUT: 'the connection timed out. A firewall may be in the way, or the host is wrong.',
  ER_ACCESS_DENIED_ERROR: 'MySQL turned down that user and password. Check "user" and "password", and that the user may connect from this machine.',
  ER_DBACCESS_DENIED_ERROR: 'the user may not use that database. GRANT ALL ON <database>.* TO the user.',
  ER_BAD_DB_ERROR: 'that database does not exist yet. Create it first: CREATE DATABASE <name> CHARACTER SET utf8mb4;',
  ER_NOT_SUPPORTED_AUTH_MODE: "the user's login method isn't supported. Use mysql_native_password or caching_sha2_password.",
  PROTOCOL_CONNECTION_LOST: 'the connection dropped while connecting. Check the port is MySQL\'s and not something else.',
};
/** Errors that won't fix themselves by waiting. */
const NO_RETRY = new Set(['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR', 'ENOTFOUND', 'ER_NOT_SUPPORTED_AUTH_MODE']);

/** Errors that are about the moment, not the query: the same statement can work a second later. */
const TRANSIENT = new Set([
  'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ECONNRESET', 'ECONNREFUSED',
  'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN', 'ER_QUERY_INTERRUPTED',
  'ER_CONNECTION_KILLED', 'ERR_SQLITE_BUSY',
]);

/** Whether trying the same thing again shortly could work (a deadlock, a dropped connection, a database restarting). */
export function isTransient(e: unknown): boolean {
  const err = e as { code?: unknown; errno?: unknown; errcode?: unknown; message?: unknown; fatal?: unknown } | null;
  if (!err || typeof err !== 'object') return false;
  if (typeof err.code === 'string' && TRANSIENT.has(err.code)) return true;
  // MariaDB/MySQL: 1213 deadlock, 1205 lock wait timeout, 1927 connection killed, 1053 shutting down. SQLite: 5 busy, 6 locked.
  if (err.errno === 1213 || err.errno === 1205 || err.errno === 1927 || err.errno === 1053 || err.errcode === 5 || err.errcode === 6) return true;
  const text = typeof err.message === 'string' ? err.message : '';
  return /connection (is )?(closed|lost)|closed state|database is locked|Deadlock found/i.test(text);
}

const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/**
 * Runs `fn`, and again (after a short wait that grows) when it fails for a reason that passes by
 * itself. Only for work that is safe to repeat as a whole: a transaction, or a write that sets
 * values instead of adding to them.
 */
export async function withRetry<T>(fn: () => Promise<T>, options: { tries?: number; waitMs?: number; onRetry?: (e: unknown, attempt: number) => void } = {}): Promise<T> {
  const tries = options.tries ?? 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= tries || !isTransient(e)) throw e;
      options.onRetry?.(e, attempt);
      // A little randomness, so two transactions that locked each other don't meet again in step.
      await sleep((options.waitMs ?? 40) * 3 ** (attempt - 1) * (0.75 + Math.random() / 2));
    }
  }
}

/** What the database layer has seen since start, for `spellbox stats` and the start-up summary. */
export interface DatabaseHealth {
  /** "mysql 127.0.0.1:3306/spellbox (pool of 20)". */
  describe: string;
  slowQueries: number;
  /** Times a query had to wait because every pooled connection was busy. */
  waited: number;
  /** Connections open, idle and queries waiting for one right now (mysql only). */
  pool(): { open: number; idle: number; waiting: number; limit: number } | null;
}
const health = new WeakMap<object, DatabaseHealth>();
export function databaseHealth(db: DB): DatabaseHealth {
  return health.get(db) ?? { describe: 'unknown', slowQueries: 0, waited: 0, pool: () => null };
}

/**
 * Warns about queries slower than `slowMs`, at most once every 10 seconds (with a count of the
 * ones it skipped), so a struggling database shows up in the console without burying it.
 */
export function slowQueryLogger(slowMs: number, log: Logger, clock: () => number = Date.now, onSlow?: () => void): ((event: LogEvent) => void) | undefined {
  if (!(slowMs > 0)) return undefined;
  let quietUntil = 0;
  let skipped = 0;
  return (event) => {
    if (event.level !== 'query' || event.queryDurationMillis < slowMs) return;
    onSlow?.();
    const t = clock();
    if (t < quietUntil) { skipped++; return; }
    quietUntil = t + 10_000;
    const text = event.query.sql.replace(/\s+/g, ' ').slice(0, 160);
    log.warn(`slow query: ${Math.round(event.queryDurationMillis)} ms for ${text}${skipped ? ` (and ${skipped} more slow ones since the last warning)` : ''}`);
    skipped = 0;
  };
}

class StaticProvider implements MigrationProvider {
  constructor(private readonly migrations: Record<string, Migration>) {}
  async getMigrations() { return this.migrations; }
}

export async function openDatabase(config: CoreConfig['database'], resourceDir: string, log: Logger): Promise<DB> {
  if (config.driver === 'sqlite') {
    const file = config.sqlite.file === ':memory:' ? ':memory:' : path.resolve(resourceDir, config.sqlite.file);
    const h: DatabaseHealth = { describe: `sqlite ${file}`, slowQueries: 0, waited: 0, pool: () => null };
    const slow = slowQueryLogger(config.slowQueryMs, log, Date.now, () => { h.slowQueries++; });
    const db = new Kysely<Database>({ dialect: createNodeSqliteDialect(file), ...(slow ? { log: slow } : {}) });
    health.set(db, h);
    log.warn(`database: sqlite ${file}. Fine for testing, switch to mysql before you open the server to players.`);
    await sql`select 1`.execute(db);
    return db;
  }

  const { createPool } = await import('mysql2');
  const { MysqlDialect } = await import('kysely');
  const m = config.mysql;
  const pool = createPool({
    host: m.host, port: m.port, user: m.user, password: m.password, database: m.database,
    connectionLimit: m.connectionLimit, waitForConnections: true, queueLimit: 0,
    enableKeepAlive: true, keepAliveInitialDelay: 10_000,
    timezone: 'Z', charset: 'utf8mb4_unicode_ci', supportBigNumbers: true,
  });
  // mysql2 keeps these on the pool itself; read defensively so a new version can't break start-up.
  const size = (key: string): number => {
    const v = (pool as unknown as Record<string, { length?: number } | undefined>)[key];
    return typeof v?.length === 'number' ? v.length : 0;
  };
  const h: DatabaseHealth = {
    describe: `mysql ${m.host}:${m.port}/${m.database} (pool of ${m.connectionLimit})`,
    slowQueries: 0,
    waited: 0,
    pool: () => ({ open: size('_allConnections'), idle: size('_freeConnections'), waiting: size('_connectionQueue'), limit: m.connectionLimit }),
  };
  // Every connection busy and a query had to queue: fine now and then, a problem when it keeps happening.
  let quietUntil = 0;
  let sinceWarned = 0;
  pool.on('enqueue', () => {
    h.waited++;
    sinceWarned++;
    const t = Date.now();
    if (t < quietUntil) return;
    quietUntil = t + 30_000;
    log.warn(`all ${m.connectionLimit} database connections are busy; ${sinceWarned} quer${sinceWarned === 1 ? 'y' : 'ies'} had to wait (${h.pool()?.waiting ?? 0} waiting now). `
      + 'If this keeps coming up, look for slow queries above, then raise database.mysql.connectionLimit in config/core.json.');
    sinceWarned = 0;
  });
  // A dropped connection is replaced by the pool; without a listener Node would treat it as a crash.
  pool.on('connection', (conn) => { conn.on('error', (e: Error & { code?: string }) => log.debug(`a database connection dropped (${e.code ?? e.message}); the pool opens a new one`)); });
  const slow = slowQueryLogger(config.slowQueryMs, log, Date.now, () => { h.slowQueries++; });
  const db = new Kysely<Database>({
    ...(slow ? { log: slow } : {}),
    dialect: new MysqlDialect({ pool }),
  });
  health.set(db, h);
  // The database often starts alongside the game server, so give it a few tries.
  for (let attempt = 1; ; attempt++) {
    try {
      await sql`select 1`.execute(db);
      break;
    } catch (e) {
      const err = e as Error & { code?: string };
      if (attempt >= 5 || (err.code && NO_RETRY.has(err.code))) {
        await db.destroy().catch(() => {});
        const hint = err.code ? MYSQL_HINTS[err.code] : undefined;
        throw new Error(
          `can't connect to MySQL at ${m.host}:${m.port} as "${m.user}" (database "${m.database}"): ${err.code ?? err.message}.\n` +
          (hint ? `  ${hint.replace('<database>', m.database).replace('<name>', m.database)}\n` : '') +
          '  Check the "database.mysql" block in config/core.json. For a quick local test you can set "driver": "sqlite".',
        );
      }
      log.warn(`MySQL not reachable yet (${err.code ?? err.message}), attempt ${attempt} of 5, retrying in ${attempt * 2}s...`);
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  log.info(`database: mysql ${m.host}:${m.port}/${m.database} (pool of ${m.connectionLimit})`);
  return db;
}

/** Runs pending migrations for one owner (the core, or a resource built on Spell-Box). */
export async function migrate(db: DB, owner: string, migrations: Record<string, Migration>, log: Logger): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: new StaticProvider(migrations),
    migrationTableName: `sb_migrations_${owner.replace(/[^a-z0-9_]/gi, '_')}`,
    migrationLockTableName: `sb_migrations_${owner.replace(/[^a-z0-9_]/gi, '_')}_lock`,
  });
  const { error, results } = await migrator.migrateToLatest();
  for (const r of results ?? []) {
    if (r.status === 'Success') log.info(`migration ${owner}/${r.migrationName} applied`);
    if (r.status === 'Error') log.error(`migration ${owner}/${r.migrationName} failed: ${(error as Error | undefined)?.message ?? 'unknown error'}`);
  }
  if (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    e.message = `database update for ${owner} failed: ${e.message}. Nothing after it was applied; fix the cause and restart.`;
    throw e;
  }
}

/** What a query sent from another resource gets back. Plain data only, so it survives the trip. */
export interface BridgeResult {
  rows: Record<string, unknown>[];
  numAffectedRows?: number;
  insertId?: number;
}

/**
 * Lets other resources use the database without ever touching the Kysely object itself.
 *
 * ArcaneMP passes values between resources by their own properties only, so a Kysely instance
 * handed to another resource arrives without its methods (no `schema`, no `selectFrom`). Instead,
 * each resource builds its own Kysely (the SDK does it) and sends compiled SQL here. A connection
 * can be held for a while (transactions, migration locks) and is addressed by a number.
 *
 * A held connection is one the pool can't give to anyone else (and on SQLite, the only one there
 * is). So they are watched: one that sits unused for a while is reported, and one that has been
 * forgotten (its resource stopped mid-transaction) is rolled back and taken back.
 */
export interface BridgeOptions {
  log?: Logger;
  clock?: () => number;
  /** Warn about a held connection nobody has used for this long (ms). */
  warnIdleMs?: number;
  /** Roll back and take back a held connection nobody has used for this long (ms). */
  reclaimIdleMs?: number;
}

interface Held {
  conn: Kysely<any>;
  done: () => void;
  since: number;
  lastUsed: number;
  /** Queries running on it right now. */
  running: number;
  inTransaction: boolean;
  lastSql: string;
  warned: boolean;
}

const TX_BEGIN = /^\s*(start\s+transaction|begin)\b/i;
const TX_END = /^\s*(commit|rollback)\b(?!\s+to\b)/i;

export function createSqlBridge(db: DB, options: BridgeOptions = {}) {
  const held = new Map<number, Held>();
  const clock = options.clock ?? Date.now;
  const warnIdleMs = options.warnIdleMs ?? 30_000;
  const reclaimIdleMs = options.reclaimIdleMs ?? 120_000;
  let next = 0;
  let reclaimed = 0;
  const plain = (r: { rows: unknown[]; numAffectedRows?: bigint; insertId?: bigint }): BridgeResult => ({
    rows: r.rows as Record<string, unknown>[],
    ...(r.numAffectedRows !== undefined ? { numAffectedRows: Number(r.numAffectedRows) } : {}),
    ...(r.insertId !== undefined ? { insertId: Number(r.insertId) } : {}),
  });
  /** Hands a connection back. One left inside a transaction is rolled back first, so the next user doesn't inherit it. */
  const letGo = async (id: number): Promise<void> => {
    const h = held.get(id);
    if (!h) return;
    held.delete(id);
    if (h.inTransaction) {
      try { await h.conn.executeQuery(CompiledQuery.raw('rollback')); } catch { /* the connection is gone anyway */ }
    }
    h.done();
  };
  return {
    async execute(text: string, parameters: readonly unknown[] = [], connection?: number): Promise<BridgeResult> {
      if (typeof text !== 'string' || !text.trim()) throw new TypeError('sb.database.execute(sql, parameters): sql must be a non-empty string');
      if (!Array.isArray(parameters)) throw new TypeError('sb.database.execute(sql, parameters): parameters must be an array');
      if (connection === undefined) return plain(await db.executeQuery(CompiledQuery.raw(text, [...parameters])));
      const h = held.get(connection);
      if (!h) throw new Error(`database connection ${connection} was already released (a held connection is taken back after ${Math.round(reclaimIdleMs / 1000)} s without a query)`);
      h.running++;
      h.lastSql = text;
      try {
        const r = await h.conn.executeQuery(CompiledQuery.raw(text, [...parameters]));
        if (TX_BEGIN.test(text)) h.inTransaction = true;
        else if (TX_END.test(text)) h.inTransaction = false;
        return plain(r);
      } finally {
        h.running--;
        h.lastUsed = clock();
      }
    },
    reserve(): Promise<number> {
      return new Promise((resolve, reject) => {
        db.connection().execute(async (conn) => {
          const id = ++next;
          const t = clock();
          await new Promise<void>((done) => {
            held.set(id, { conn, done, since: t, lastUsed: t, running: 0, inTransaction: false, lastSql: '', warned: false });
            resolve(id);
          });
        }).catch(reject);
      });
    },
    release(connection: number): void {
      void letGo(connection);
    },
    releaseAll(): void {
      for (const id of [...held.keys()]) void letGo(id);
    },
    /** Connections held right now, and how many were taken back since start. */
    stats(): { held: number; reclaimed: number } { return { held: held.size, reclaimed }; },
    /** Looks for held connections nobody is using. Called on a timer by the core. */
    sweep(): void {
      const t = clock();
      for (const [id, h] of held) {
        if (h.running > 0) continue;
        const idle = t - h.lastUsed;
        const what = h.lastSql ? `last query: ${h.lastSql.replace(/\s+/g, ' ').slice(0, 120)}` : 'no query was ever run on it';
        if (idle >= reclaimIdleMs) {
          reclaimed++;
          options.log?.error(`took back a database connection a resource held for ${Math.round((t - h.since) / 1000)} s without releasing it${h.inTransaction ? ' (its open transaction was rolled back)' : ''}; ${what}. `
            + 'A resource stopped or threw in the middle of a transaction: wrap the work in db.transaction().execute(...) so it always ends.');
          void letGo(id);
        } else if (idle >= warnIdleMs && !h.warned) {
          h.warned = true;
          options.log?.warn(`a resource has held a database connection for ${Math.round((t - h.since) / 1000)} s without using it${h.inTransaction ? ', inside a transaction' : ''}; ${what}. It is taken back if this goes on.`);
        }
      }
    },
  };
}
