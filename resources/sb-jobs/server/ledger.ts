import type { Migration, SpellBoxServerApi } from '@spellbox/sdk';
import type { TaskPoint } from './routes.js';

/*
 * The work ledger: what each character earned per day and job (wages, piece work, rounds finished),
 * and the task points staff placed in game with /jobpoint. Bosses read the first for "who did how
 * many rounds"; the job page reads it for today's earnings.
 *
 * Like the staff book, everything goes through one queue so writes land in the order they happened.
 */

export interface LedgerDay {
  citizenId: string;
  name: string;
  job: string;
  /** YYYY-MM-DD, the server's day. */
  day: string;
  rounds: number;
  /** Piece-work pay, Knuts. */
  bonus: number;
  wages: number;
}

export interface PlacedPoint extends TaskPoint { job: string; pool: string }

export const ledgerMigrations: Record<string, Migration> = {
  '0002_work_ledger': {
    async up(d: any) {
      await d.schema.createTable('sb_jobs_days')
        .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('day', 'varchar(10)', (c: any) => c.notNull())
        .addColumn('job', 'varchar(48)', (c: any) => c.notNull())
        .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('rounds', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('bonus', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('wages', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addPrimaryKeyConstraint('sb_jobs_days_pk', ['citizen_id', 'day', 'job'])
        .execute();
      await d.schema.createIndex('sb_jobs_days_job').on('sb_jobs_days').columns(['job', 'day']).execute();
    },
  },
  '0003_task_points': {
    async up(d: any) {
      await d.schema.createTable('sb_jobs_points')
        .addColumn('id', 'varchar(140)', (c: any) => c.primaryKey())
        .addColumn('job', 'varchar(48)', (c: any) => c.notNull())
        .addColumn('pool', 'varchar(40)', (c: any) => c.notNull())
        .addColumn('point', 'varchar(40)', (c: any) => c.notNull())
        .addColumn('label', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('area', 'varchar(80)')
        .addColumn('radius', 'integer')
        .execute();
    },
  },
};

const dayOf = (r: Record<string, unknown>): LedgerDay => ({
  citizenId: String(r.citizen_id), name: String(r.name), job: String(r.job), day: String(r.day),
  rounds: Number(r.rounds), bonus: Number(r.bonus), wages: Number(r.wages),
});

export function createLedger(sb: SpellBoxServerApi, book: { ready: Promise<void>; readonly available: boolean }) {
  const log = sb.logger('sb-jobs');
  const db = sb.database.db;
  let available = true;
  // The tables are made in the same migration run as the staff book's (see roster.ts).
  const ready: Promise<void> = book.ready.then(() => {
    if (book.available) return;
    available = false;
    log.warn('no work ledger either: rounds still pay, but nothing is kept for the boss and placed task points are not saved');
  });
  let chain: Promise<unknown> = ready;
  const queue = <T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    const run = chain.then(async () => (available ? fn() : fallback)).catch((e: Error) => { log.error(`work ledger: ${what} failed`, e); return fallback; });
    chain = run;
    return run;
  };

  return {
    ready,
    get available() { return available; },

    /** Adds to a character's line for the day. */
    add(entry: { citizenId: string; name: string; job: string; day: string; rounds?: number; bonus?: number; wages?: number }): Promise<void> {
      return queue('write a line', async () => {
        const where = (q: any) => q.where('citizen_id', '=', entry.citizenId).where('day', '=', entry.day).where('job', '=', entry.job);
        const row = await where(db.selectFrom('sb_jobs_days').selectAll()).executeTakeFirst();
        const next = {
          name: entry.name.slice(0, 80),
          rounds: Number(row?.rounds ?? 0) + (entry.rounds ?? 0),
          bonus: Number(row?.bonus ?? 0) + (entry.bonus ?? 0),
          wages: Number(row?.wages ?? 0) + (entry.wages ?? 0),
        };
        if (row) await where(db.updateTable('sb_jobs_days').set(next)).execute();
        else await db.insertInto('sb_jobs_days').values({ citizen_id: entry.citizenId, day: entry.day, job: entry.job, ...next }).execute();
      }, undefined);
    },

    /** One character's lines for a day (one per job they worked). */
    mine(citizenId: string, day: string): Promise<LedgerDay[]> {
      return queue('read a day', async () => (await db.selectFrom('sb_jobs_days').selectAll().where('citizen_id', '=', citizenId).where('day', '=', day).execute()).map(dayOf), []);
    },

    /** Everyone's lines for a job from a day on. */
    job(job: string, since: string): Promise<LedgerDay[]> {
      return queue('read a job', async () => (await db.selectFrom('sb_jobs_days').selectAll().where('job', '=', job).where('day', '>=', since).limit(5000).execute()).map(dayOf), []);
    },

    points(): Promise<PlacedPoint[]> {
      return queue('read the task points', async () => (await db.selectFrom('sb_jobs_points').selectAll().limit(5000).execute()).map((r: Record<string, unknown>): PlacedPoint => ({
        job: String(r.job), pool: String(r.pool), id: String(r.point), label: String(r.label), x: Number(r.x), y: Number(r.y), z: Number(r.z),
        ...(r.area ? { area: String(r.area) } : {}), ...(r.radius ? { radius: Number(r.radius) } : {}),
      })), []);
    },

    savePoint(p: PlacedPoint): Promise<boolean> {
      return queue('save a task point', async () => {
        const id = `${p.job}:${p.pool}:${p.id}`;
        await db.deleteFrom('sb_jobs_points').where('id', '=', id).execute();
        await db.insertInto('sb_jobs_points').values({ id, job: p.job, pool: p.pool, point: p.id, label: p.label.slice(0, 80), x: p.x, y: p.y, z: p.z, area: p.area ?? null, radius: p.radius ?? null }).execute();
        return true;
      }, false);
    },

    removePoint(job: string, pool: string, point: string): Promise<boolean> {
      return queue('remove a task point', async () => {
        const r = await db.deleteFrom('sb_jobs_points').where('id', '=', `${job}:${pool}:${point}`).executeTakeFirst();
        return Number(r?.numDeletedRows ?? 0) > 0;
      }, false);
    },
  };
}

export type Ledger = ReturnType<typeof createLedger>;
