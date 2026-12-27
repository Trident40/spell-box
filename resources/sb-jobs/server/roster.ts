import type { Migration, SpellBoxServerApi } from '@spellbox/sdk';
import { ledgerMigrations } from './ledger.js';

/*
 * The staff book: who works where, kept for characters who aren't in town. Bosses see their whole
 * team with it (not just whoever is online), and can promote, demote or let go of someone who is
 * away: the change waits in `pending` and lands, with an owl, the next time that character plays.
 *
 * Every read and write goes through one queue, so they happen in the order the events came in
 * (a boss's change can't be overtaken by the login it is waiting for).
 */

export interface RosterRow {
  citizenId: string;
  name: string;
  job: string;
  grade: number;
  lastSeen: string;
  /** "fire", or "grade:N", waiting for them to come back. */
  pending: string | null;
  pendingBy: string | null;
}

export const rosterMigrations: Record<string, Migration> = {
  '0001_roster': {
    async up(d: any) {
      await d.schema.createTable('sb_jobs_roster')
        .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
        .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('job', 'varchar(48)', (c: any) => c.notNull())
        .addColumn('grade', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('last_seen', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('pending', 'varchar(16)')
        .addColumn('pending_by', 'varchar(80)')
        .execute();
      await d.schema.createIndex('sb_jobs_roster_job').on('sb_jobs_roster').column('job').execute();
    },
  },
};

const rowOf = (r: Record<string, unknown>): RosterRow => ({
  citizenId: String(r.citizen_id), name: String(r.name), job: String(r.job), grade: Number(r.grade),
  lastSeen: String(r.last_seen), pending: (r.pending as string | null) ?? null, pendingBy: (r.pending_by as string | null) ?? null,
});

export function createRoster(sb: SpellBoxServerApi, now: () => Date = () => new Date()) {
  const log = sb.logger('sb-jobs');
  const db = sb.database.db;
  let available = true;
  const ready: Promise<void> = sb.database.migrate('sb-jobs', { ...rosterMigrations, ...ledgerMigrations }).catch((e: Error) => {
    available = false;
    log.error('the staff book could not be set up; bosses will only see staff who are in town', e);
  });
  let chain: Promise<unknown> = ready;
  /** Runs `fn` after everything queued before it. A failure is logged and answers `fallback`. */
  const queue = <T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    const run = chain.then(async () => (available ? fn() : fallback)).catch((e: Error) => { log.error(`staff book: ${what} failed`, e); return fallback; });
    chain = run;
    return run;
  };
  const stamp = () => now().toISOString();

  return {
    ready,
    get available() { return available; },

    /** Writes what we know about a character now. Anything that was waiting for them is done with. */
    save(citizenId: string, name: string, job: string, grade: number): Promise<void> {
      return queue('save', async () => {
        const values = { name: name.slice(0, 80), job, grade, last_seen: stamp(), pending: null, pending_by: null };
        const r = await db.updateTable('sb_jobs_roster').set(values).where('citizen_id', '=', citizenId).executeTakeFirst();
        if (Number(r?.numUpdatedRows ?? 0) === 0) await db.insertInto('sb_jobs_roster').values({ citizen_id: citizenId, ...values }).execute();
      }, undefined);
    },

    seen(citizenId: string): Promise<void> {
      return queue('seen', async () => { await db.updateTable('sb_jobs_roster').set({ last_seen: stamp() }).where('citizen_id', '=', citizenId).execute(); }, undefined);
    },

    get(citizenId: string): Promise<RosterRow | null> {
      return queue('read', async () => {
        const r = await db.selectFrom('sb_jobs_roster').selectAll().where('citizen_id', '=', citizenId).executeTakeFirst();
        return r ? rowOf(r) : null;
      }, null);
    },

    /** Everyone on the books for a job, most senior first. */
    staff(job: string): Promise<RosterRow[]> {
      return queue('list', async () => {
        const rows = await db.selectFrom('sb_jobs_roster').selectAll().where('job', '=', job).orderBy('grade', 'desc').orderBy('name').limit(500).execute();
        return rows.map(rowOf);
      }, []);
    },

    /** Leaves a change for someone who is away. False if they're no longer on the books for that job. */
    setPending(citizenId: string, job: string, pending: string, by: string): Promise<boolean> {
      return queue('note a change', async () => {
        const r = await db.updateTable('sb_jobs_roster').set({ pending, pending_by: by.slice(0, 80) })
          .where('citizen_id', '=', citizenId).where('job', '=', job).executeTakeFirst();
        return Number(r?.numUpdatedRows ?? 0) > 0;
      }, false);
    },

    remove(citizenId: string): Promise<void> {
      return queue('remove', async () => { await db.deleteFrom('sb_jobs_roster').where('citizen_id', '=', citizenId).execute(); }, undefined);
    },
  };
}

export type Roster = ReturnType<typeof createRoster>;
