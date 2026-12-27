import type { SpellBoxServerApi } from '@spellbox/sdk';

export interface CupResult {
  /** More than one when there's a tie at the top. */
  winners: string[];
  standings: Record<string, number>;
  endedAt: string;
}

/**
 * The House Cup. Points pile up in sb_house_points during a term; ending the term crowns the winner,
 * writes the result into sb_house_cup and starts every house from zero again.
 */
export function createHouseCup(sb: SpellBoxServerApi, standings: () => Promise<Record<string, number>>, onEnd: (winners: string[]) => void = () => {}) {
  const db = sb.database.db;

  return {
    async end(endedBy: string): Promise<CupResult> {
      const points = await standings();
      const top = Math.max(...Object.values(points));
      const winners = Object.entries(points).filter(([, n]) => n === top).map(([h]) => h).sort();
      const endedAt = new Date().toISOString();
      await db.insertInto('sb_house_cup').values({
        ended_at: endedAt, winners: winners.join(','), standings: JSON.stringify(points), ended_by: endedBy.slice(0, 128),
      }).execute();
      await db.updateTable('sb_house_points').set({ points: 0 }).execute();
      onEnd(winners);

      for (const p of sb.getPlayers()) {
        const mine = winners.includes(p.data.school.house);
        const names = winners.map((h) => p.t(`core.house.${h}`));
        const line = winners.length === 1
          ? p.t('school.cup.won', { house: names[0]!, count: top })
          : p.t('school.cup.tie', { houses: names.join(' & '), count: top });
        p.notify(`🏆 ${line}${mine && p.data.stage === 'student' ? ` ${p.t('school.cup.wellDone')}` : ''}`, mine ? 'success' : 'info');
        p.push('houseCup', { winners, standings: points });
      }
      sb.emit('school:houseCupWon', winners, points);
      return { winners, standings: points, endedAt };
    },

    async history(limit = 5): Promise<CupResult[]> {
      const rows: { ended_at: string; winners: string; standings: string }[] = await db.selectFrom('sb_house_cup')
        .selectAll().orderBy('id', 'desc').limit(limit).execute();
      return rows.map((r) => ({ winners: r.winners.split(','), standings: JSON.parse(r.standings), endedAt: r.ended_at }));
    },
  };
}

export type HouseCup = ReturnType<typeof createHouseCup>;

export const houseCupMigration = {
  async up(d: any) {
    await d.schema.createTable('sb_house_cup')
      .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
      .addColumn('ended_at', 'varchar(32)', (c: any) => c.notNull())
      .addColumn('winners', 'varchar(128)', (c: any) => c.notNull())
      .addColumn('standings', 'varchar(512)', (c: any) => c.notNull())
      .addColumn('ended_by', 'varchar(128)', (c: any) => c.notNull())
      .execute();
  },
};

/** One award or deduction this term, as the House Cup page shows it. */
export interface PointsEntry {
  house: string;
  citizenId: string;
  name: string;
  /** Negative for points taken. */
  points: number;
  reason: string;
  at: string;
}

export const pointsLogMigration = {
  async up(d: any) {
    await d.schema.createTable('sb_house_points_log')
      .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
      .addColumn('house', 'varchar(32)', (c: any) => c.notNull())
      .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
      .addColumn('name', 'varchar(128)', (c: any) => c.notNull())
      .addColumn('points', 'integer', (c: any) => c.notNull())
      .addColumn('reason', 'varchar(255)', (c: any) => c.notNull())
      .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
      .execute();
  },
};

/** Rows kept in sb_house_points_log. Older ones are swept now and then; a new term starts it empty. */
const LOG_ROWS = 400;

/**
 * This term's awards and deductions, newest first. The last few dozen live in memory for the House
 * Cup page; every one is also written to sb_house_points_log (batched, like the points themselves)
 * so the list is still there after a restart.
 */
export function createPointsLog(sb: SpellBoxServerApi, now: () => Date, keep = 60) {
  const db = sb.database.db;
  const log = sb.logger('sb-school');
  const recent: PointsEntry[] = [];
  let waiting: PointsEntry[] = [];
  let written: Promise<void> = Promise.resolve();
  let queued = false;
  let sinceSweep = 0;

  const sweep = async () => {
    const rows: { id: number }[] = await db.selectFrom('sb_house_points_log').select('id').orderBy('id', 'desc').limit(1).offset(LOG_ROWS).execute();
    if (rows[0]) await db.deleteFrom('sb_house_points_log').where('id', '<=', Number(rows[0].id)).execute();
  };

  return {
    /** Reads the newest rows back in after a restart. */
    async load() {
      const rows: { house: string; citizen_id: string; name: string; points: number; reason: string; at: string }[] = await db.selectFrom('sb_house_points_log')
        .selectAll().orderBy('id', 'desc').limit(keep).execute();
      recent.splice(0, recent.length, ...rows.map((r) => ({ house: r.house, citizenId: r.citizen_id, name: r.name, points: Number(r.points), reason: r.reason, at: r.at })));
    },

    add(house: string, citizenId: string, name: string, points: number, reason: string) {
      const entry: PointsEntry = { house, citizenId, name: name.slice(0, 128), points, reason: reason.slice(0, 255), at: now().toISOString() };
      recent.unshift(entry);
      if (recent.length > keep) recent.length = keep;
      waiting.push(entry);
      if (queued) return;
      queued = true;
      written = written.then(() => new Promise<void>((r) => setImmediate(r))).then(async () => {
        queued = false;
        const batch = waiting;
        waiting = [];
        if (!batch.length) return;
        try {
          await db.insertInto('sb_house_points_log').values(batch.map((e) => ({ house: e.house, citizen_id: e.citizenId, name: e.name, points: e.points, reason: e.reason, at: e.at }))).execute();
          sinceSweep += batch.length;
          if (sinceSweep >= 100) { sinceSweep = 0; await sweep(); }
        } catch (e) { log.error('house points log write failed', e); }
      });
    },

    recent: (limit = keep): PointsEntry[] => recent.slice(0, limit),

    /** A new term: the list starts again. */
    async clear() {
      recent.length = 0;
      waiting = [];
      await written;
      await db.deleteFrom('sb_house_points_log').execute();
    },

    /** Resolves once everything added so far is in the database. */
    settled: () => written,
  };
}

export type PointsLog = ReturnType<typeof createPointsLog>;
