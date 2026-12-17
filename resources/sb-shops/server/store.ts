import type { Migration } from '@spellbox/sdk';
import type { ShopKind, Spot } from './config.js';

/** One line on the shelves. `count` null never runs out (Ministry shops); `price` 0 is in the back, not for sale. */
export interface Listing { item: string; count: number | null; price: number }
/** One line on the "we buy" list. `wanted` null takes any amount. */
export interface WantLine { item: string; price: number; wanted: number | null }
/** Someone a Proprietor took on. 0 Shop Assistant, 1 Shopkeeper, 2 Manager. */
export interface StaffMember { citizenId: string; name: string; grade: number }

/** Everything about a shop that changes while the server runs. */
export interface ShopState {
  owner: string | null;
  ownerName: string | null;
  staff: StaffMember[];
  stock: Listing[];
  buys: WantLine[];
  /** Knuts in the till. */
  till: number;
  /** The sign on the door says Closed. */
  closed: boolean;
  /** Ministry shops: shelves were filled from their catalogue once. */
  seeded: boolean;
}

/** A shop put up in game with /shopadmin (config shops aren't stored here). */
export interface PlacedShop {
  id: string;
  label: string;
  kind: ShopKind;
  job: string | null;
  catalogue: string | null;
  deedPrice: number;
  spot: Spot;
  reach: number;
}

export const emptyState = (): ShopState => ({ owner: null, ownerName: null, staff: [], stock: [], buys: [], till: 0, closed: false, seeded: false });

export const shopMigrations: Record<string, Migration> = {
  '0001_shops': {
    async up(d: any) {
      await d.schema.createTable('sb_shops')
        .addColumn('id', 'varchar(40)', (c: any) => c.primaryKey())
        .addColumn('label', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('kind', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('job', 'varchar(48)')
        .addColumn('catalogue', 'varchar(40)')
        .addColumn('deed_price', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('area', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('reach', 'double precision', (c: any) => c.notNull())
        .addColumn('created_by', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_shop_state')
        .addColumn('shop_id', 'varchar(40)', (c: any) => c.primaryKey())
        .addColumn('owner', 'varchar(32)')
        .addColumn('owner_name', 'varchar(80)')
        .addColumn('till', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('closed', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('seeded', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('staff', 'text', (c: any) => c.notNull())
        .addColumn('stock', 'text', (c: any) => c.notNull())
        .addColumn('buys', 'text', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_shop_ledger')
        .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
        .addColumn('shop_id', 'varchar(40)', (c: any) => c.notNull())
        .addColumn('kind', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('delta', 'bigint', (c: any) => c.notNull())
        .addColumn('balance', 'bigint', (c: any) => c.notNull())
        .addColumn('detail', 'varchar(255)', (c: any) => c.notNull())
        .addColumn('who', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createIndex('sb_shop_ledger_shop').on('sb_shop_ledger').column('shop_id').execute();
    },
  },
};

/** What the till's history keeps: a sale, a buy from a customer, the levy, money in or out. */
export type LedgerKind = 'sale' | 'levy' | 'bought' | 'withdraw' | 'deposit' | 'deed' | 'staff';
export interface LedgerLine { at: string; kind: LedgerKind; delta: number; balance: number; detail: string; who: string }

const parse = <T>(text: unknown, fallback: T): T => {
  try { return typeof text === 'string' ? JSON.parse(text) as T : fallback; } catch { return fallback; }
};

/**
 * Shops live in memory; every change is written straight away, one write after another per shop,
 * so a newer state is never overwritten by an older one.
 */
export function createStore(db: any, log: { error(m: string, e?: unknown): void }, now: () => Date) {
  const chains = new Map<string, Promise<void>>();
  const exists = new Set<string>();

  const run = (shopId: string, job: () => Promise<void>) => {
    const next = (chains.get(shopId) ?? Promise.resolve()).then(job).catch((e) => log.error(`saving shop ${shopId} failed`, e));
    chains.set(shopId, next);
    return next;
  };

  return {
    async placed(): Promise<PlacedShop[]> {
      const rows: any[] = await db.selectFrom('sb_shops').selectAll().execute();
      return rows.map((r) => ({
        id: r.id, label: r.label, kind: r.kind, job: r.job ?? null, catalogue: r.catalogue ?? null, deedPrice: Number(r.deed_price),
        spot: { area: r.area, x: Number(r.x), y: Number(r.y), z: Number(r.z) }, reach: Number(r.reach),
      }));
    },
    async states(): Promise<Map<string, ShopState>> {
      const rows: any[] = await db.selectFrom('sb_shop_state').selectAll().execute();
      const out = new Map<string, ShopState>();
      for (const r of rows) {
        exists.add(r.shop_id);
        out.set(r.shop_id, {
          owner: r.owner ?? null, ownerName: r.owner_name ?? null, till: Number(r.till), closed: !!Number(r.closed), seeded: !!Number(r.seeded),
          staff: parse(r.staff, []), stock: parse(r.stock, []), buys: parse(r.buys, []),
        });
      }
      return out;
    },
    async place(s: PlacedShop, by: string): Promise<void> {
      const row = {
        label: s.label, kind: s.kind, job: s.job, catalogue: s.catalogue, deed_price: s.deedPrice,
        area: s.spot.area, x: s.spot.x, y: s.spot.y, z: s.spot.z, reach: s.reach,
      };
      await run(s.id, async () => {
        const had = await db.selectFrom('sb_shops').select('id').where('id', '=', s.id).executeTakeFirst();
        if (had) await db.updateTable('sb_shops').set(row).where('id', '=', s.id).execute();
        else await db.insertInto('sb_shops').values({ id: s.id, ...row, created_by: by, created_at: now().toISOString() }).execute();
      });
    },
    /** Takes a placed shop down. Its state goes too; the ledger stays for the record. */
    async unplace(id: string): Promise<void> {
      await run(id, async () => {
        await db.deleteFrom('sb_shops').where('id', '=', id).execute();
        await db.deleteFrom('sb_shop_state').where('shop_id', '=', id).execute();
        exists.delete(id);
      });
    },
    save(id: string, s: ShopState): Promise<void> {
      // A snapshot now, so the write is of this moment even if it waits behind another.
      const row = {
        owner: s.owner, owner_name: s.ownerName, till: s.till, closed: s.closed ? 1 : 0, seeded: s.seeded ? 1 : 0,
        staff: JSON.stringify(s.staff), stock: JSON.stringify(s.stock), buys: JSON.stringify(s.buys), updated_at: now().toISOString(),
      };
      return run(id, async () => {
        if (exists.has(id)) await db.updateTable('sb_shop_state').set(row).where('shop_id', '=', id).execute();
        else { await db.insertInto('sb_shop_state').values({ shop_id: id, ...row }).execute(); exists.add(id); }
      });
    },
    ledger(id: string, line: Omit<LedgerLine, 'at'>): Promise<void> {
      const at = now().toISOString();
      return run(id, async () => {
        await db.insertInto('sb_shop_ledger').values({ shop_id: id, kind: line.kind, delta: line.delta, balance: line.balance, detail: line.detail.slice(0, 255), who: line.who.slice(0, 80), created_at: at }).execute();
      });
    },
    async history(id: string, limit = 25): Promise<LedgerLine[]> {
      await chains.get(id);
      const rows: any[] = await db.selectFrom('sb_shop_ledger').selectAll().where('shop_id', '=', id).orderBy('id', 'desc').limit(limit).execute();
      return rows.map((r) => ({ at: r.created_at, kind: r.kind, delta: Number(r.delta), balance: Number(r.balance), detail: r.detail, who: r.who }));
    },
    async flush(): Promise<void> { await Promise.all([...chains.values()]); },
  };
}
export type Store = ReturnType<typeof createStore>;
