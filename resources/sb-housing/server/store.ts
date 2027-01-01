import type { Migration } from '@spellbox/sdk';
import type { Spot } from './config.js';

export type Tenure = 'owned' | 'mortgage' | 'rent';
export interface KeyHolder { citizenId: string; name: string }
export type HistoryKind = 'bought' | 'deposit' | 'rent' | 'instalment' | 'missed' | 'arrears' | 'paidOff' | 'transfer';
/** One line of a home's payment book. `amount` in Knuts. */
export interface HistoryLine { at: string; kind: HistoryKind; amount: number }

/** Everything about a home that changes while the server runs. */
export interface HomeState {
  /** null while nobody lives there. */
  tenure: Tenure | null;
  owner: string | null;
  ownerName: string | null;
  /** When they moved in. */
  since: string | null;
  /** What the owner calls the place ("Rose Cottage"). */
  plate: string | null;
  keys: KeyHolder[];
  locked: boolean;
  /** Mortgage: Knuts still owed to the goblins, what one instalment is, and how many are left. */
  owed: number;
  instalment: number;
  left: number;
  /** Rent: what one payment is (fixed when they moved in, so a price change never surprises a tenant). */
  rent: number;
  /** Knuts paid towards owning it (what selling up pays a share of). */
  paid: number;
  /** When the next rent or instalment is due. */
  nextDue: string | null;
  /** Payments missed and not yet made good, and what they add up to. */
  missed: number;
  arrears: number;
  /** Goes up each time the home changes hands, so a new resident gets an empty chest. */
  seq: number;
  /** A wallet operation whose outcome must be checked before another can start. */
  settlement?: { ref: string; payer: string; account: 'gringotts' | 'purse'; amount: number; recipient?: string; action?: string; paidState?: Omit<HomeState, 'settlement'> };
  /** Independent collection windows, one per former tenancy. */
  claims: { citizenId: string; name: string; seq: number; until: string }[];
  history: HistoryLine[];
}

/** A home put up in game with /homeadmin (config homes aren't stored here). */
export interface PlacedHome {
  id: string;
  label: string;
  spot: Spot;
  reach: number;
  price: number;
  rent: number;
  door: string | null;
  inside: Spot | null;
  /** 0: the inside is in the world everyone shares. */
  world: number;
  chest: Spot | null;
  chestSlots: number;
}

export const emptyState = (): HomeState => ({
  tenure: null, owner: null, ownerName: null, since: null, plate: null, keys: [], locked: true,
  owed: 0, instalment: 0, left: 0, rent: 0, paid: 0, nextDue: null, missed: 0, arrears: 0, seq: 0, claims: [], history: [],
});

export const housingMigrations: Record<string, Migration> = {
  '0001_homes': {
    async up(d: any) {
      await d.schema.createTable('sb_homes')
        .addColumn('id', 'varchar(32)', (c: any) => c.primaryKey())
        .addColumn('label', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('price', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('rent', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('reach', 'double precision', (c: any) => c.notNull())
        .addColumn('spot', 'varchar(255)', (c: any) => c.notNull())
        .addColumn('door', 'varchar(255)')
        .addColumn('inside', 'varchar(255)')
        .addColumn('world', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('chest', 'varchar(255)')
        .addColumn('chest_slots', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('created_by', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_home_state')
        .addColumn('home_id', 'varchar(32)', (c: any) => c.primaryKey())
        .addColumn('owner', 'varchar(32)')
        .addColumn('tenure', 'varchar(16)')
        .addColumn('state', 'text', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createIndex('sb_home_state_owner').on('sb_home_state').column('owner').execute();
    },
  },
};

const parse = <T>(text: unknown, fallback: T): T => {
  try { return typeof text === 'string' ? (JSON.parse(text) as T) ?? fallback : fallback; } catch { return fallback; }
};

/**
 * Homes live in memory and are written to the database one home at a time, in order. A change that
 * lands while a write is under way waits and goes in the next one, so a newer state can never be
 * overwritten by an older one. A write that fails is tried again a few seconds later.
 */
export function createStore(db: any, log: { error(m: string, e?: unknown): void }, now: () => Date) {
  const chains = new Map<string, Promise<void>>();
  const exists = new Set<string>();
  const pending = new Map<string, HomeState>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();

  const persist = async (id: string, state: HomeState) => {
    const row = { owner: state.owner, tenure: state.tenure, state: JSON.stringify(state), updated_at: now().toISOString() };
    if (exists.has(id)) {
      const r = await db.updateTable('sb_home_state').set(row).where('home_id', '=', id).executeTakeFirst();
      if (Number(r?.numUpdatedRows ?? 1) === 0) await db.insertInto('sb_home_state').values({ home_id: id, ...row }).execute();
    } else await db.insertInto('sb_home_state').values({ home_id: id, ...row }).execute();
    exists.add(id);
  };

  const write = async (id: string) => {
    const state = pending.get(id);
    if (!state) return;
    pending.delete(id);
    try {
      await persist(id, state);
    } catch (e) {
      // Keep it for the next try, unless something newer is already waiting.
      if (!pending.has(id)) pending.set(id, state);
      if (!retries.has(id)) {
        const t = setTimeout(() => { retries.delete(id); void schedule(id); }, 5000);
        (t as { unref?: () => void }).unref?.();
        retries.set(id, t);
      }
      throw e;
    }
  };
  const schedule = (id: string): Promise<void> => {
    const next = (chains.get(id) ?? Promise.resolve()).then(() => write(id)).catch((e) => log.error(`saving home ${id} failed`, e));
    chains.set(id, next);
    return next;
  };

  const fromRow = (r: any): PlacedHome => ({
    id: r.id, label: r.label, price: Number(r.price), rent: Number(r.rent), reach: Number(r.reach),
    spot: parse<Spot>(r.spot, { area: 'Overland', x: 0, y: 0, z: 0 }), door: r.door ?? null, inside: parse<Spot | null>(r.inside, null),
    world: Number(r.world) || 0, chest: parse<Spot | null>(r.chest, null), chestSlots: Number(r.chest_slots) || 0,
  });

  return {
    async placed(): Promise<PlacedHome[]> {
      const rows: any[] = await db.selectFrom('sb_homes').selectAll().execute();
      return rows.map(fromRow);
    },
    async states(): Promise<Map<string, HomeState>> {
      const rows: any[] = await db.selectFrom('sb_home_state').selectAll().execute();
      const out = new Map<string, HomeState>();
      for (const r of rows) {
        exists.add(r.home_id);
        const { previous, ...saved } = parse<Partial<HomeState> & { previous?: HomeState['claims'][number] }>(r.state, {});
        const state = { ...emptyState(), ...saved };
        if (previous) state.claims.push(previous);
        if (state.tenure === 'mortgage') state.arrears = Math.min(state.arrears, state.owed);
        out.set(r.home_id, state);
      }
      return out;
    },
    /** Writes a placed home (new, or changed by /homeadmin). */
    async place(h: PlacedHome, by: string): Promise<void> {
      const row = {
        label: h.label, price: h.price, rent: h.rent, reach: h.reach, spot: JSON.stringify(h.spot), door: h.door,
        inside: h.inside ? JSON.stringify(h.inside) : null, world: h.world, chest: h.chest ? JSON.stringify(h.chest) : null, chest_slots: h.chestSlots,
      };
      const had = await db.selectFrom('sb_homes').select('id').where('id', '=', h.id).executeTakeFirst();
      if (had) await db.updateTable('sb_homes').set(row).where('id', '=', h.id).execute();
      else await db.insertInto('sb_homes').values({ id: h.id, ...row, created_by: by.slice(0, 80), created_at: now().toISOString() }).execute();
    },
    /** Takes a placed home down, with everything it remembered. */
    async remove(id: string): Promise<void> {
      pending.delete(id);
      await (chains.get(id) ?? Promise.resolve());
      await db.deleteFrom('sb_homes').where('id', '=', id).execute();
      await db.deleteFrom('sb_home_state').where('home_id', '=', id).execute();
      exists.delete(id);
    },
    /** A wallet boundary needs an acknowledged write, never a deferred retry. */
    checkpoint(id: string, state: HomeState): Promise<void> {
      const snapshot = JSON.parse(JSON.stringify(state)) as HomeState;
      const next = (chains.get(id) ?? Promise.resolve()).then(() => {
        pending.delete(id);
        return persist(id, snapshot);
      });
      chains.set(id, next.catch(() => {}));
      return next;
    },
    /** Queues the newest state of one home to be written. */
    save(id: string, state: HomeState): void {
      pending.set(id, JSON.parse(JSON.stringify(state)) as HomeState);
      void schedule(id);
    },
    /** Waits for every write that is under way or queued. */
    async flush(): Promise<void> {
      for (const id of [...pending.keys()]) void schedule(id);
      await Promise.all([...chains.values()]);
    },
  };
}
export type HousingStore = ReturnType<typeof createStore>;
