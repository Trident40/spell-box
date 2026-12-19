import type { ItemDefinition, ItemSlot, LifeStage, Migration } from '@spellbox/sdk';
import { SlotList } from './slots.js';
import type { Spot } from './game.js';

/** A trunk, chest or cupboard players can open. Placed with /stash or registered by another resource. */
export interface StashDef {
  id: string;
  label: string;
  /** Every character gets their own contents (a dormitory trunk). Otherwise everyone shares one (a common-room chest). */
  personal: boolean;
  slots: number;
  /** Grams; 0 = no limit. */
  maxWeight: number;
  /** Where it stands. null: only opened by a resource (openStash), never by walking up to it. */
  spot: Spot | null;
  /** How close you have to be, in game units (cm). */
  reach: number;
  /** Only this job may open it (any grade). */
  job?: string;
  /** Only this house may open it. */
  house?: string;
  /** Only students, or only those who've left Hogwarts, may open it. */
  stage?: LifeStage;
}

const ID = /^[a-z0-9_-]{1,48}$/;
export const stashId = (v: unknown): string => {
  if (typeof v !== 'string' || !ID.test(v)) throw new Error('bad stash id');
  return v;
};

export const stashMigrations: Record<string, Migration> = {
  '0001_stashes': {
    async up(d: any) {
      await d.schema.createTable('sb_stashes')
        .addColumn('id', 'varchar(48)', (c: any) => c.primaryKey())
        .addColumn('label', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('personal', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('slots', 'integer', (c: any) => c.notNull())
        .addColumn('max_weight', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('area', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('reach', 'double precision', (c: any) => c.notNull())
        .addColumn('job', 'varchar(48)')
        .addColumn('house', 'varchar(16)')
        .addColumn('created_by', 'varchar(64)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_stash_items')
        .addColumn('stash_id', 'varchar(48)', (c: any) => c.notNull())
        .addColumn('owner', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('items', 'text', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .addPrimaryKeyConstraint('sb_stash_items_pk', ['stash_id', 'owner'])
        .execute();
    },
  },
  '0002_stash_stage': {
    async up(d: any) {
      await d.schema.alterTable('sb_stashes').addColumn('stage', 'varchar(16)').execute();
    },
  },
};

interface Loaded { list: SlotList; exists: boolean; saving: Promise<void>; dirty: boolean; timer: ReturnType<typeof setTimeout> | null; lastWrite: number }

/**
 * Stash contents live in the database and in memory once opened. Writes go one after another per
 * stash, so a newer state can never be overwritten by an older one. The first change is written
 * straight away; changes that follow quickly (someone emptying a trunk slot by slot) are gathered
 * into one write a moment later instead of one write each.
 */
export function createStashes(db: any, def: (name: string) => ItemDefinition | undefined, log: { error(m: string, e?: unknown): void }, gather = 750) {
  const defs = new Map<string, StashDef>();
  const open = new Map<string, Loaded>();
  const loading = new Map<string, Promise<Loaded>>();

  const key = (id: string, owner: string) => `${id}|${owner}`;

  const write = (id: string, owner: string, l: Loaded) => {
    l.lastWrite = Date.now();
    l.saving = l.saving.then(async () => {
      if (!l.dirty) return;
      l.dirty = false;
      const items = JSON.stringify(l.list.items);
      const at = new Date().toISOString();
      try {
        if (l.exists) {
          await db.updateTable('sb_stash_items').set({ items, updated_at: at }).where('stash_id', '=', id).where('owner', '=', owner).execute();
        } else {
          await db.insertInto('sb_stash_items').values({ stash_id: id, owner, items, updated_at: at }).execute();
          l.exists = true;
        }
      } catch (e) {
        l.dirty = true;
        log.error(`saving stash ${id} failed`, e);
      }
    });
  };

  const save = (id: string, owner: string, l: Loaded) => {
    l.dirty = true;
    if (l.timer) return; // already gathering: the write at the end of the moment takes this change too
    const wait = l.lastWrite + gather - Date.now();
    if (wait <= 0) { write(id, owner, l); return; }
    l.timer = setTimeout(() => { l.timer = null; write(id, owner, l); }, wait);
    (l.timer as { unref?: () => void }).unref?.();
  };

  /** Writes anything waiting right now instead of at the end of the moment. */
  const settle = (id: string, owner: string, l: Loaded) => {
    if (l.timer) { clearTimeout(l.timer); l.timer = null; }
    if (l.dirty) write(id, owner, l);
    return l.saving;
  };

  return {
    defs,
    async loadPlaced(): Promise<void> {
      const rows: any[] = await db.selectFrom('sb_stashes').selectAll().execute();
      for (const r of rows) {
        defs.set(r.id, {
          id: r.id, label: r.label, personal: !!r.personal, slots: Number(r.slots), maxWeight: Number(r.max_weight),
          spot: { area: r.area, x: Number(r.x), y: Number(r.y), z: Number(r.z) }, reach: Number(r.reach),
          ...(r.job ? { job: r.job } : {}), ...(r.house ? { house: r.house } : {}), ...(r.stage ? { stage: r.stage } : {}),
        });
      }
    },
    async place(d: StashDef, by: string): Promise<void> {
      if (!d.spot) throw new Error('a placed stash needs a spot');
      const row = {
        label: d.label, personal: d.personal ? 1 : 0, slots: d.slots, max_weight: d.maxWeight, area: d.spot.area,
        x: d.spot.x, y: d.spot.y, z: d.spot.z, reach: d.reach, job: d.job ?? null, house: d.house ?? null, stage: d.stage ?? null, created_by: by,
      };
      const had = await db.selectFrom('sb_stashes').select('id').where('id', '=', d.id).executeTakeFirst();
      if (had) await db.updateTable('sb_stashes').set(row).where('id', '=', d.id).execute();
      else await db.insertInto('sb_stashes').values({ id: d.id, ...row }).execute();
      defs.set(d.id, d);
    },
    /** Removes a placed stash. Its contents stay in the database in case it was a mistake. */
    async unplace(id: string): Promise<boolean> {
      const r = await db.deleteFrom('sb_stashes').where('id', '=', id).executeTakeFirst();
      const had = defs.delete(id);
      return had || Number(r?.numDeletedRows ?? 0) > 0;
    },
    async contents(id: string, owner: string): Promise<SlotList> {
      const k = key(id, owner);
      const have = open.get(k);
      if (have) return have.list;
      let p = loading.get(k);
      if (!p) {
        p = (async () => {
          const d = defs.get(id);
          const row = await db.selectFrom('sb_stash_items').select('items').where('stash_id', '=', id).where('owner', '=', owner).executeTakeFirst();
          let items: ItemSlot[] = [];
          try { items = row ? JSON.parse(row.items) : []; } catch { log.error(`stash ${id} had unreadable contents, starting it empty`); }
          const l: Loaded = { exists: !!row, saving: Promise.resolve(), dirty: false, timer: null, lastWrite: 0, list: null as unknown as SlotList };
          l.list = new SlotList(items, d?.slots ?? 40, d?.maxWeight ?? 0, def, () => save(id, owner, l));
          open.set(k, l);
          return l;
        })().finally(() => loading.delete(k));
        loading.set(k, p);
      }
      return (await p).list;
    },
    /** Writes everything still waiting and waits for it (shutdown, tests). */
    async flush(): Promise<void> {
      await Promise.all([...open.entries()].map(([k, l]) => { const [id, owner] = k.split('|') as [string, string]; return settle(id, owner, l); }));
    },
    /**
     * Lets go of one character's personal trunks once they're saved (they logged off), so memory
     * doesn't fill up with every trunk anyone has ever opened. They load again on the next open.
     */
    async release(owner: string): Promise<void> {
      if (!owner) return;
      const mine = [...open.entries()].filter(([k]) => k.endsWith(`|${owner}`));
      await Promise.all(mine.map(async ([k, l]) => {
        const [id] = k.split('|') as [string];
        await settle(id, owner, l);
        if (!l.dirty && !l.timer && open.get(k) === l) open.delete(k);
      }));
    },
    /** How many stash contents are held in memory right now. */
    loaded: () => open.size,
  };
}
export type Stashes = ReturnType<typeof createStashes>;

/** A pile of things on the ground. Memory only: it goes when the server restarts or it times out. */
export interface Pile { id: string; spot: Spot; list: SlotList; expires: number }

export function createGround(def: (name: string) => ItemDefinition | undefined, slots: number, minutes: number, now: () => number) {
  const piles = new Map<string, Pile>();
  let next = 1;
  const dist = (a: Spot, b: Spot) => (a.area !== b.area ? Infinity : Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  const touch = (p: Pile) => { p.expires = now() + minutes * 60_000; };

  return {
    piles,
    near(spot: Spot, reach: number): Pile[] {
      return [...piles.values()].filter((p) => p.list.items.length > 0 && dist(p.spot, spot) <= reach)
        .sort((a, b) => dist(a.spot, spot) - dist(b.spot, spot));
    },
    get(id: string): Pile | undefined { return piles.get(id); },
    /** A new, empty pile at your feet (it disappears again if nothing is put in it). */
    create(spot: Spot): Pile {
      const id = `g${next++}`;
      const p: Pile = { id, spot: { ...spot }, expires: 0, list: null as unknown as SlotList };
      p.list = new SlotList([], slots, 0, def, () => touch(p));
      touch(p);
      piles.set(id, p);
      return p;
    },
    /** Drops empty and expired piles. Returns how many things vanished. */
    sweep(): number {
      let gone = 0;
      for (const [id, p] of piles) {
        if (p.list.items.length === 0 || p.expires <= now()) {
          gone += p.list.items.length;
          piles.delete(id);
        }
      }
      return gone;
    },
    dist,
  };
}
export type Ground = ReturnType<typeof createGround>;
