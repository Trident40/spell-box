import type { CreaturePen, SpellBoxServerApi } from '@spellbox/sdk';
import type { Config } from './config.js';

export type Position = Pick<CreaturePen, 'x' | 'y' | 'z' | 'area' | 'world'>;
export type Pen = Position & {
  id: string;
  species: string;
  feed: number;
  groom: number;
  muck: number | null;
};

export function snapshot(pen: Pen, now: number, config: Config): CreaturePen {
  const { feed, groom, muck, ...location } = pen;
  const meter = (at: number, hours: number) =>
    Math.max(0, Math.min(100, Math.ceil(100 * (1 - (now - at) / (hours * 3600000)))));
  return { ...location, hunger: meter(feed, config.hungerHours), grooming: meter(groom, config.groomingHours) };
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
    async list(): Promise<Pen[]> {
      const rows = await db.selectFrom(table).select('pen').execute();
      return rows.map((r: { pen: string }) => JSON.parse(r.pen));
    },
    async place(p: Pen) {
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
