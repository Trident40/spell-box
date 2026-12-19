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

/**
 * Warns about queries slower than `slowMs`, at most once every 10 seconds (with a count of the
 * ones it skipped), so a struggling database shows up in the console without burying it.
 */
export function slowQueryLogger(slowMs: number, log: Logger, clock: () => number = Date.now): ((event: LogEvent) => void) | undefined {
  if (!(slowMs > 0)) return undefined;
  let quietUntil = 0;
  let skipped = 0;
  return (event) => {
    if (event.level !== 'query' || event.queryDurationMillis < slowMs) return;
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
    const slow = slowQueryLogger(config.slowQueryMs, log);
    const db = new Kysely<Database>({ dialect: createNodeSqliteDialect(file), ...(slow ? { log: slow } : {}) });
    log.warn(`database: sqlite ${file}. Fine for testing, switch to mysql before you open the server to players.`);
    await sql`select 1`.execute(db);
    return db;
  }

  const { createPool } = await import('mysql2');
  const { MysqlDialect } = await import('kysely');
  const m = config.mysql;
  const slow = slowQueryLogger(config.slowQueryMs, log);
  const db = new Kysely<Database>({
    ...(slow ? { log: slow } : {}),
    dialect: new MysqlDialect({
      pool: createPool({
        host: m.host, port: m.port, user: m.user, password: m.password, database: m.database,
        connectionLimit: m.connectionLimit, waitForConnections: true, queueLimit: 0,
        enableKeepAlive: true, keepAliveInitialDelay: 10_000,
        timezone: 'Z', charset: 'utf8mb4_unicode_ci', supportBigNumbers: true,
      }),
    }),
  });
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
 */
export function createSqlBridge(db: DB) {
  const held = new Map<number, { conn: Kysely<any>; done: () => void }>();
  let next = 0;
  const plain = (r: { rows: unknown[]; numAffectedRows?: bigint; insertId?: bigint }): BridgeResult => ({
    rows: r.rows as Record<string, unknown>[],
    ...(r.numAffectedRows !== undefined ? { numAffectedRows: Number(r.numAffectedRows) } : {}),
    ...(r.insertId !== undefined ? { insertId: Number(r.insertId) } : {}),
  });
  return {
    async execute(text: string, parameters: readonly unknown[] = [], connection?: number): Promise<BridgeResult> {
      const target = connection === undefined ? db : held.get(connection)?.conn;
      if (!target) throw new Error(`database connection ${connection} was already released`);
      return plain(await target.executeQuery(CompiledQuery.raw(text, [...parameters])));
    },
    reserve(): Promise<number> {
      return new Promise((resolve, reject) => {
        db.connection().execute(async (conn) => {
          const id = ++next;
          await new Promise<void>((done) => { held.set(id, { conn, done }); resolve(id); });
        }).catch(reject);
      });
    },
    release(connection: number): void {
      const h = held.get(connection);
      held.delete(connection);
      h?.done();
    },
    releaseAll(): void {
      for (const id of [...held.keys()]) this.release(id);
    },
  };
}
