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
