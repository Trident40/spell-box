import type { Migration } from '@spellbox/sdk';

/** Where staff put something with /crimeplace. */
export type PlaceKind = 'fence' | 'still' | 'gather' | 'drop';
export interface Spot { area: string; x: number; y: number; z: number }
export interface Place {
  id: string;
  kind: PlaceKind;
  label: string;
  /** Gather spots: what grows (or gets left) there. */
  item: string | null;
  spot: Spot;
}

export const crimeMigrations: Record<string, Migration> = {
  '001_places': {
    async up(d: any) {
      await d.schema.createTable('sb_crime_places')
        .addColumn('id', 'varchar(40)', (c: any) => c.primaryKey())
        .addColumn('kind', 'varchar(12)', (c: any) => c.notNull())
        .addColumn('label', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('item', 'varchar(64)')
        .addColumn('area', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('created_by', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
    },
  },
  // How much of each thing the fences have been sold lately. Prices lean on it, so it outlives a restart.
  '002_market': {
    async up(d: any) {
      await d.schema.createTable('sb_crime_market')
        .addColumn('item', 'varchar(64)', (c: any) => c.primaryKey())
        .addColumn('glut', 'double precision', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
    },
  },
};

export class CrimeStore {
  constructor(private readonly db: any, private readonly clock: () => number) {}

  async places(): Promise<Place[]> {
    const rows = await this.db.selectFrom('sb_crime_places').selectAll().orderBy('id').execute();
    return rows.map((r: any) => ({ id: r.id, kind: r.kind, label: r.label, item: r.item ?? null, spot: { area: r.area, x: Number(r.x), y: Number(r.y), z: Number(r.z) } }));
  }

  async setPlace(p: Place, by: string): Promise<void> {
    await this.db.deleteFrom('sb_crime_places').where('id', '=', p.id).execute();
    await this.db.insertInto('sb_crime_places').values({
      id: p.id, kind: p.kind, label: p.label.slice(0, 64), item: p.item, area: p.spot.area.slice(0, 80), x: p.spot.x, y: p.spot.y, z: p.spot.z,
      created_by: by.slice(0, 80), created_at: new Date(this.clock()).toISOString(),
    }).execute();
  }

  async removePlace(id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('sb_crime_places').where('id', '=', id).executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0) > 0;
  }

  /** item -> how many were sold, and when that was true. */
  async market(): Promise<Map<string, { glut: number; at: number }>> {
    const rows = await this.db.selectFrom('sb_crime_market').selectAll().execute();
    const out = new Map<string, { glut: number; at: number }>();
    for (const r of rows as any[]) out.set(r.item, { glut: Number(r.glut) || 0, at: Date.parse(r.updated_at) || this.clock() });
    return out;
  }

  async setGlut(item: string, glut: number, at: number): Promise<void> {
    await this.db.deleteFrom('sb_crime_market').where('item', '=', item).execute();
    await this.db.insertInto('sb_crime_market').values({ item, glut, updated_at: new Date(at).toISOString() }).execute();
  }
}
