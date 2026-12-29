import type { CreaturePen, SpellBoxServerApi } from '@spellbox/sdk';
import type { Config } from './config.js';

export type Position = Pick<CreaturePen, 'x' | 'y' | 'z' | 'area' | 'world'>;
export type Pen = Position & {
  id: string;
  species: string;
  feed: number;
  groom: number;
  muck: number | null;
  /** When it was last calmed. Pens from before the key game have none, and count from start-up. */
  calm?: number;
};
/** A wild ground: where a wild creature of one species roams until somebody tames it. */
export type Wild = Position & { id: string; species: string; kind: 'wild' };
export const isWild = (row: Pen | Wild): row is Wild => (row as Wild).kind === 'wild';

export function snapshot(pen: Pen, now: number, config: Config): CreaturePen {
  const { feed, groom, muck, calm, ...location } = pen;
  const meter = (at: number, hours: number) =>
    Math.max(0, Math.min(100, Math.ceil(100 * (1 - (now - at) / (hours * 3600000)))));
  return { ...location, hunger: meter(feed, config.hungerHours), grooming: meter(groom, config.groomingHours),
    calm: meter(calm ?? now, config.calm.hours) };
}

// Timestamps keep care ticking even across restarts, without a database write every minute.
export async function createStore(sb: SpellBoxServerApi) {
  const { db } = sb.database;
  const table = 'sb_creatures_pens';
  await sb.database.migrate('creatures', {
    '0001_pens': {
      async up(d: any) {
        await d.schema.createTable(table)
          .addColumn('id', 'varchar(24)', (c: any) => c.primaryKey())
          .addColumn('pen', 'text', (c: any) => c.notNull()).execute();
      },
    },
  });
  return {
    async list(): Promise<(Pen | Wild)[]> {
      const rows = await db.selectFrom(table).select('pen').execute();
      return rows.map((r: { pen: string }) => JSON.parse(r.pen));
    },
    async place(p: Pen | Wild) {
      await db.insertInto(table).values({ id: p.id, pen: JSON.stringify(p) }).execute();
    },
    async save(p: Pen) {
      await db.updateTable(table).set({ pen: JSON.stringify(p) }).where('id', '=', p.id).execute();
    },
    async remove(id: string) {
      await db.deleteFrom(table).where('id', '=', id).execute();
    },
  };
}
