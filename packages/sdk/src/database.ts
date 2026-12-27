import {
  CompiledQuery, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type DatabaseConnection, type Dialect, type Driver, type QueryResult,
} from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';

/** The raw database calls sb-core exports. Plain data in and out, so they work from any resource. */
export interface SqlBridge {
  readonly dialect: 'mysql' | 'sqlite';
  execute(sql: string, parameters?: readonly unknown[], connection?: number): Promise<{ rows: Record<string, unknown>[]; numAffectedRows?: number; insertId?: number }>;
  /** Holds one connection until `release`, for transactions and migration locks. */
  reserve(): Promise<number>;
  release(connection: number): void;
}

class BridgeConnection implements DatabaseConnection {
  constructor(private readonly bridge: SqlBridge, readonly id: number) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const r = await this.bridge.execute(query.sql, query.parameters, this.id);
    return {
      rows: r.rows as R[],
      ...(r.numAffectedRows !== undefined ? { numAffectedRows: BigInt(r.numAffectedRows) } : {}),
      ...(r.insertId !== undefined ? { insertId: BigInt(r.insertId) } : {}),
    };
  }

  // eslint-disable-next-line require-yield
  async *streamQuery(): AsyncIterableIterator<never> {
    throw new Error('Streaming queries are not supported through sb-core.');
  }
}

class BridgeDriver implements Driver {
  constructor(private readonly bridge: SqlBridge) {}
  async init() {}
  async acquireConnection() { return new BridgeConnection(this.bridge, await this.bridge.reserve()); }
  async beginTransaction(c: DatabaseConnection) {
    await c.executeQuery(CompiledQuery.raw(this.bridge.dialect === 'mysql' ? 'start transaction' : 'begin'));
  }
  async commitTransaction(c: DatabaseConnection) { await c.executeQuery(CompiledQuery.raw('commit')); }
  async rollbackTransaction(c: DatabaseConnection) { await c.executeQuery(CompiledQuery.raw('rollback')); }
  async releaseConnection(c: DatabaseConnection) { this.bridge.release((c as BridgeConnection).id); }
  async destroy() {}
}

function bridgeDialect(bridge: SqlBridge): Dialect {
  const mysql = bridge.dialect === 'mysql';
  return {
    createAdapter: () => (mysql ? new MysqlAdapter() : new SqliteAdapter()),
    createDriver: () => new BridgeDriver(bridge),
    createQueryCompiler: () => (mysql ? new MysqlQueryCompiler() : new SqliteQueryCompiler()),
    createIntrospector: (db) => (mysql ? new MysqlIntrospector(db) : new SqliteIntrospector(db)),
  };
}

export interface SpellBoxDatabase {
  /** A Kysely instance that belongs to your resource and talks to Spell-Box's database. */
  readonly db: any;
  readonly dialect: 'mysql' | 'sqlite';
  /** Runs your migrations once each, tracked per owner. Never edit one that has shipped; add a new one. */
  migrate(owner: string, migrations: Record<string, Migration>): Promise<void>;
}

/**
 * Builds your resource's own handle on the Spell-Box database. `getSpellBox()` and
 * `waitForSpellBox()` already do this for `sb.database`, so you rarely need to call it yourself.
 */
export function createDatabase(bridge: SqlBridge, log?: { info(m: string): void; error(m: string): void }): SpellBoxDatabase {
  const db = new Kysely<any>({ dialect: bridgeDialect(bridge) });
  return {
    db,
    dialect: bridge.dialect,
    async migrate(owner, migrations) {
      if (typeof owner !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(owner)) {
        throw new TypeError(`sb.database.migrate(owner, migrations): owner is your resource's short name (letters, numbers, - and _), got ${JSON.stringify(owner)}`);
      }
      if (!migrations || typeof migrations !== 'object' || Array.isArray(migrations)) {
        throw new TypeError(`sb.database.migrate("${owner}", migrations): migrations must be an object like { '0001_first': { up } }`);
      }
      for (const [name, m] of Object.entries(migrations)) {
        if (!m || typeof (m as Migration).up !== 'function') throw new TypeError(`sb.database.migrate("${owner}", migrations): "${name}" has no up(db) function`);
      }
      const table = `sb_migrations_${owner.replace(/[^a-z0-9_]/gi, '_')}`;
      const migrator = new Migrator({
        db,
        provider: { getMigrations: async () => migrations },
        migrationTableName: table,
        migrationLockTableName: `${table}_lock`,
      });
      const { error, results } = await migrator.migrateToLatest();
      const why = error instanceof Error ? error.message : error ? String(error) : '';
      for (const r of results ?? []) {
        if (r.status === 'Success') log?.info(`migration ${owner}/${r.migrationName} applied`);
        if (r.status === 'Error') log?.error(`migration ${owner}/${r.migrationName} failed: ${why || 'unknown error'}`);
      }
      if (error) {
        // Says whose tables these are and what to do, like sb-core's own migrations do.
        const e = error instanceof Error ? error : new Error(String(error));
        e.message = `database update for ${owner} failed: ${e.message}. Nothing after it was applied; fix the cause and restart the resource.`;
        throw e;
      }
    },
  };
}
