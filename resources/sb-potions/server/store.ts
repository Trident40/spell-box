import type { SpellBoxServerApi } from '@spellbox/sdk';
import type { PlotSize } from './content.js';

export interface Spot { x: number; y: number; z: number; area: string; world: number }
/** What is in the ground. Times are timestamps, so growing carries on across a restart. */
export interface Crop {
  plant: string;
  /** Who planted it: citizen id and name. */
  by: string;
  byName: string;
  planted: number;
  ripeAt: number;
  watered: boolean;
  fertiliser?: string;
  /** Extra harvest from what went on the soil. */
  bonus: number;
}
export type Plot = Spot & { id: string; kind: 'plot'; size: PlotSize; crop?: Crop };
export type Cauldron = Spot & { id: string; kind: 'cauldron'; label: string };
export type Forage = Spot & { id: string; kind: 'forage'; item: string };
export type Place = Plot | Cauldron | Forage;
/** A batch on the fire. It belongs to one character, at one cauldron. */
export interface Brew { id: string; kind: 'brew'; cauldron: string; by: string; recipe: string; batches: number; started: number; readyAt: number }
export type Receipt = {
  kind: 'pending'; id: string; ref: string; by: string; action: string;
  source: Plot | Brew; details: unknown;
};
export type Row = Place | Brew | Receipt;

export async function createStore(sb: SpellBoxServerApi) {
  const { db } = sb.database;
  const table = 'sb_potions';
  await sb.database.migrate('potions', {
    '0001_rows': {
      async up(d: any) {
        await d.schema.createTable(table)
          .addColumn('id', 'varchar(32)', (c: any) => c.primaryKey())
          .addColumn('kind', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('data', 'text', (c: any) => c.notNull()).execute();
      },
    },
  });
  return {
    async list(): Promise<Row[]> {
      const rows = await db.selectFrom(table).select('data').execute();
      return rows.map((r: { data: string }) => JSON.parse(r.data));
    },
    async add(row: Row) {
      await db.insertInto(table).values({ id: row.id, kind: row.kind, data: JSON.stringify(row) }).execute();
    },
    /** Compare the exact version read, so even a stale worker cannot claim it twice. */
    async replace(before: Row, after: Row) {
      const result = await db.updateTable(table).set({ kind: after.kind, data: JSON.stringify(after) })
        .where('id', '=', before.id).where('data', '=', JSON.stringify(before)).executeTakeFirst();
      if (Number(result.numUpdatedRows) !== 1) throw new Error(`Stale potions row ${before.id}`);
    },
    async finish(receipt: Receipt) {
      const result = await db.deleteFrom(table).where('id', '=', receipt.id)
        .where('data', '=', JSON.stringify(receipt)).executeTakeFirst();
      if (Number(result.numDeletedRows) !== 1) throw new Error(`Stale receipt ${receipt.ref}`);
    },
    async remove(id: string) {
      await db.deleteFrom(table).where('id', '=', id).execute();
    },
  };
}
