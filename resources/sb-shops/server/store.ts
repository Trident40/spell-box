import type { Migration } from '@spellbox/sdk';
import type { ShopKind, ShopType, Spot } from './config.js';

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
  /** What the shop is for: a general counter, a clothier or somewhere to eat and drink. */
  type: ShopType;
  job: string | null;
  /** Ministry shops: the price list the shelves were filled from. Trade and deed shops: their supplier. */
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
  // What a shop is for (general, clothing, food). Shops from before this are general.
  '0002_shop_type': {
    async up(d: any) {
      await d.schema.alterTable('sb_shops').addColumn('type', 'varchar(16)').execute();
    },
  },
};

/** What the till's history keeps: a sale, a buy from a customer, the levy, money in or out. */
export type LedgerKind = 'sale' | 'levy' | 'bought' | 'withdraw' | 'deposit' | 'deed' | 'staff' | 'supply';
export interface LedgerLine { at: string; kind: LedgerKind; delta: number; balance: number; detail: string; who: string }

const parse = <T>(text: unknown, fallback: T): T => {
  try { return typeof text === 'string' ? JSON.parse(text) as T : fallback; } catch { return fallback; }
};

/** How many ledger lines each shop keeps in memory for the till page. */
const RECENT = 50;

type StateRow = Record<string, unknown>;
type LedgerRow = { shop_id: string; kind: LedgerKind; delta: number; balance: number; detail: string; who: string; created_at: string };

/**
 * Shops live in memory and are written to the database one shop at a time, in order. Changes that
 * land while a write is under way are gathered up and go in the next one, so a busy counter costs
 * one write per burst instead of one per sale. The state and the ledger lines that go with it are
 * written in one transaction: the till and its history never disagree, even after a crash.
 */
export function createStore(db: any, log: { error(m: string, e?: unknown): void }, now: () => Date) {
  const chains = new Map<string, Promise<void>>();
  const exists = new Set<string>();
  /** What is waiting to be written, per shop: the newest state and every ledger line since the last write. */
  const pending = new Map<string, { row: StateRow | null; lines: LedgerRow[] }>();
  /** The last lines of each shop's ledger, newest first, once someone has looked. */
  const recent = new Map<string, LedgerLine[]>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();

  const run = (shopId: string, job: () => Promise<void>) => {
    const next = (chains.get(shopId) ?? Promise.resolve()).then(job).catch((e) => log.error(`saving shop ${shopId} failed`, e));
    chains.set(shopId, next);
    return next;
  };

  const writeBatch = async (id: string) => {
    const batch = pending.get(id);
    if (!batch || (!batch.row && !batch.lines.length)) return;
    pending.delete(id);
    const { row, lines } = batch;
    try {
      await db.transaction().execute(async (trx: any) => {
        if (row) {
          if (exists.has(id)) {
            const r = await trx.updateTable('sb_shop_state').set(row).where('shop_id', '=', id).executeTakeFirst();
            // Someone removed the row under us (or it never made it): put it back.
            if (Number(r?.numUpdatedRows ?? 1) === 0) await trx.insertInto('sb_shop_state').values({ shop_id: id, ...row }).execute();
          } else await trx.insertInto('sb_shop_state').values({ shop_id: id, ...row }).execute();
        }
        if (lines.length) await trx.insertInto('sb_shop_ledger').values(lines).execute();
      });
      if (row) exists.add(id);
    } catch (e) {
      // Keep it for the next write, so nothing is lost while the database is away.
      const later = pending.get(id);
      pending.set(id, { row: later?.row ?? row, lines: [...lines, ...(later?.lines ?? [])] });
      if (!retries.has(id)) {
        const t = setTimeout(() => { retries.delete(id); void schedule(id); }, 5000);
        (t as { unref?: () => void }).unref?.();
        retries.set(id, t);
      }
      throw e;
    }
  };

  /** Queues one write for this shop, unless one is already waiting (it will pick up this change too). */
  const queued = new Set<string>();
  const schedule = (id: string): Promise<void> => {
    if (queued.has(id)) return chains.get(id) ?? Promise.resolve();
    queued.add(id);
    return run(id, async () => { queued.delete(id); await writeBatch(id); });
  };
  const batchOf = (id: string) => {
    let b = pending.get(id);
    if (!b) { b = { row: null, lines: [] }; pending.set(id, b); }
    return b;
  };

  return {
    async placed(): Promise<PlacedShop[]> {
      const rows: any[] = await db.selectFrom('sb_shops').selectAll().execute();
      return rows.map((r) => ({
        id: r.id, label: r.label, kind: r.kind, type: (['clothing', 'food'].includes(r.type) ? r.type : 'general') as ShopType, job: r.job ?? null, catalogue: r.catalogue ?? null, deedPrice: Number(r.deed_price),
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
        label: s.label, kind: s.kind, type: s.type, job: s.job, catalogue: s.catalogue, deed_price: s.deedPrice,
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
      await schedule(id);
      await run(id, async () => {
        pending.delete(id);
        await db.deleteFrom('sb_shops').where('id', '=', id).execute();
        await db.deleteFrom('sb_shop_state').where('shop_id', '=', id).execute();
        exists.delete(id);
        recent.delete(id);
      });
    },
    save(id: string, s: ShopState): Promise<void> {
      // A snapshot now, so the write is of this moment even if it waits behind another.
      batchOf(id).row = {
        owner: s.owner, owner_name: s.ownerName, till: s.till, closed: s.closed ? 1 : 0, seeded: s.seeded ? 1 : 0,
        staff: JSON.stringify(s.staff), stock: JSON.stringify(s.stock), buys: JSON.stringify(s.buys), updated_at: now().toISOString(),
      };
      return schedule(id);
    },
    /** Writes a ledger line with the next save of this shop (call `save` straight after). */
    ledger(id: string, line: Omit<LedgerLine, 'at'>): void {
      const at = now().toISOString();
      const clean = { ...line, detail: line.detail.slice(0, 255), who: line.who.slice(0, 80) };
      batchOf(id).lines.push({ shop_id: id, kind: clean.kind, delta: clean.delta, balance: clean.balance, detail: clean.detail, who: clean.who, created_at: at });
      const mem = recent.get(id);
      if (mem) { mem.unshift({ at, ...clean }); if (mem.length > RECENT) mem.length = RECENT; }
    },
    /** The newest lines of a shop's ledger. Read from the database once, then kept in memory. */
    async history(id: string, limit = 25): Promise<LedgerLine[]> {
      if (!recent.has(id)) {
        // Read inside the shop's write queue, so nothing is half-written while we look: what isn't in
        // the database yet is still waiting in `pending`, and the two never overlap.
        await run(id, async () => {
          if (recent.has(id)) return;
          const rows: any[] = await db.selectFrom('sb_shop_ledger').selectAll().where('shop_id', '=', id).orderBy('id', 'desc').limit(RECENT).execute();
          const waiting = (pending.get(id)?.lines ?? []).slice().reverse().map((r) => ({ at: r.created_at, kind: r.kind, delta: r.delta, balance: r.balance, detail: r.detail, who: r.who }));
          recent.set(id, [...waiting, ...rows.map((r) => ({ at: r.created_at, kind: r.kind, delta: Number(r.delta), balance: Number(r.balance), detail: r.detail, who: r.who }))].slice(0, RECENT));
        });
      }
      const mem = recent.get(id) ?? [];
      return mem.slice(0, Math.min(limit, RECENT)).map((l) => ({ ...l }));
    },
    async flush(): Promise<void> {
      for (const id of pending.keys()) void schedule(id);
      await Promise.all([...chains.values()]);
    },
  };
}
export type Store = ReturnType<typeof createStore>;
