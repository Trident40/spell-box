import { formatCoins, getJobs, parseCoins, type GearSlot, type ItemDefinition, type Result, type ShopBuyCheck, type ShopInfo, type ShopPriceModifier, type SpellBoxPlayer, type SpellBoxJobsApi, type SpellBoxServerApi, type SpellBoxShopsApi, type SpellBoxThirdEyeApi, type TranslationVars } from '@spellbox/sdk';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';
import { GARMENTS } from './clothing.js';
import { DEFAULTS, GEAR_KEY, ID, SHOP_TYPES, shopsSchema, type ShopKind, type ShopsConfig, type ShopType, type Spot } from './config.js';
import { BEAN_FLAVOURS, LINES, SHOP_ITEMS } from './items.js';
import { createStore, emptyState, shopMigrations, type LedgerKind, type Listing, type ShopState, type StaffMember } from './store.js';

/** What sb-shops needs from the game. main.ts has the real one; tests pass a fake (or none). */
export interface ShopsWorld {
  /** Where a player stands, and the map they're on. */
  where(source: number): Spot | null;
  /**
   * Draws a piece of clothing on a player (by GearID) for as long as they're trying it on; null
   * takes it off again. Nothing they own or wear changes. False when the game can't.
   */
  tryOn?(source: number, slot: GearSlot, gearId: string | null): boolean;
  /** Gives back a share of full health (8 is 8%). False when the game can't say how they are. */
  heal?(source: number, percent: number): boolean;
  /**
   * Drinks a potion through the resource that knows what potions do (sb-potions), when one is
   * running and knows this one. Undefined leaves the drinking to us.
   */
  potion?(player: SpellBoxPlayer, item: string): Promise<boolean> | undefined;
  /** Puts something from their satchel on them (sb-inventory). False when it isn't running or wouldn't. */
  wear?(player: SpellBoxPlayer, item: string): boolean | Promise<boolean>;
}

export interface ShopsOptions {
  resourceDir: string;
  config?: unknown;
  world?: ShopsWorld;
  now?: () => Date;
  /** sb-3rdeye, when it's running. Asked again now and then, since it may start after us. */
  eye?: () => SpellBoxThirdEyeApi | undefined;
  /** Item pictures (sb-inventory's icon CDN), when it's running. */
  icons?: (item: string, player: SpellBoxPlayer) => string[];
  /** sb-jobs, for the trade boss's staff tab. Defaults to the running sb-jobs export. */
  jobs?: () => SpellBoxJobsApi | undefined;
}

export interface Shops {
  api: SpellBoxShopsApi;
  config: ShopsConfig;
  /** Puts the counters on the 3rd eye now (it's on a timer; tests call it by hand). */
  hookEye(): boolean;
  /** Waits for every pending database write. */
  flush(): Promise<void>;
}

interface Shop {
  id: string;
  label: string;
  kind: ShopKind;
  type: ShopType;
  job: string | null;
  catalogue: string | null;
  deedPrice: number;
  spot: Spot;
  reach: number;
  fromConfig: boolean;
  state: ShopState;
}

type Reply = { ok: true; message?: string; view?: unknown } | { ok: false; reason: string; view?: unknown };

/** Grades a Proprietor can give their staff. Rank 3 is the Proprietor (or a trade's boss). */
export const GRADES = [0, 1, 2] as const;
const MAX_STAFF = 20;
const SLACK = 150;

const int = (v: unknown, min: number, max: number, what: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`bad ${what}`);
  return n;
};
const str = (v: unknown, what: string, max = 64): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new Error(`bad ${what}`);
  return v;
};
const shopRef = (v: unknown): string => {
  const s = (v as { shop?: unknown } | null)?.shop;
  if (typeof s !== 'string' || !ID.test(s)) throw new Error('bad shop');
  return s;
};

export function parseShopsConfig(raw: unknown): ShopsConfig {
  const r = shopsSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/**
 * sb-shops: counters players walk up to. Ministry shops are stocked by staff and never run out;
 * trade shops are run by a job from jobs.json; deed shops are bought by a player, who becomes the
 * Proprietor and takes on their own staff. Every sale goes into the shop's till (less the
 * Ministry's levy), and the Proprietor or boss takes it to their Gringotts vault.
 */
export async function register(sb: SpellBoxServerApi, options: ShopsOptions): Promise<Shops> {
  const log = sb.logger('sb-shops');
  const now = options.now ?? (() => new Date());
  const config = options.config !== undefined ? parseShopsConfig(options.config) : loadConfig(options.resourceDir, 'shops', shopsSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;

  sb.i18n.register('sb-shops', locales);
  for (const [name, item] of Object.entries(SHOP_ITEMS)) sb.items.define(name, item);

  /* ---------------- clothing in price lists ---------------- */

  /** Head_020 and Head_020_Basic are the same hat: the game adds bits to the end, lists use the bare id. */
  const bareGear = (id: string) => {
    const m = /^(?:GA_|Gear_)?(Back|Outfit|Head|Neck|Hand|Face)_0*(\d+)(_b(?=_|$))?/i.exec(id);
    return m ? `${m[1]!.toLowerCase()}_${m[2]!.padStart(3, '0')}${m[3] ? '_b' : ''}` : id.toLowerCase();
  };
  let wearables: Map<string, string> | null = null;
  /**
   * A price list names clothing by GearID. This finds the item that wears it (from items.json or
   * sb-inventory's wardrobe), or makes one from the names we know. Null for a piece nobody knows.
   */
  const itemFor = (key: string): string | null => {
    if (!GEAR_KEY.test(key)) return key;
    if (!wearables) {
      wearables = new Map();
      for (const [name, d] of Object.entries(sb.items.all())) if (d.gear && d.gear.slot !== 'wand' && !wearables.has(bareGear(d.gear.id))) wearables.set(bareGear(d.gear.id), name);
    }
    const bare = bareGear(key);
    const known = wearables.get(bare);
    if (known) return known;
    const id = Object.keys(GARMENTS).find((g) => g.toLowerCase() === bare);
    const g = id ? GARMENTS[id] : undefined;
    if (!id || !g) return null;
    const name = g[2] ?? `gear_${bare}`;
    sb.items.define(name, {
      label: g[1], weight: g[0] === 'outfit' ? 1200 : g[0] === 'back' ? 1300 : g[0] === 'face' ? 30 : 250,
      stack: false, usable: false, consume: false, category: 'clothing', gear: { slot: g[0], id },
    });
    if (!sb.items.get(name)?.gear) return null;
    wearables.set(bare, name);
    return name;
  };
  /** Every price list with its clothing turned into items, worked out the first time it's wanted. */
  const lists = new Map<string, { item: string; price: number }[]>();
  const listOf = (id: string | null): { item: string; price: number }[] => {
    const cat = id ? config.catalogues[id] : undefined;
    if (!id || !cat) return [];
    let list = lists.get(id);
    if (!list) {
      list = [];
      for (const [key, price] of Object.entries(cat.items)) {
        const item = itemFor(key);
        if (!item || !sb.items.get(item)) { log.warn(`catalogue ${id}: there's no item called ${key}, left it out`); continue; }
        if (!list.some((l) => l.item === item)) list.push({ item, price });
      }
      lists.set(id, list);
    }
    return list;
  };

  // Every piece of clothing on a price list is made an item now, not the first time someone looks
  // at the shelves: people who bought one before the restart are already wearing it.
  for (const id of Object.keys(config.catalogues)) listOf(id);

  await sb.database.migrate('sb-shops', shopMigrations);
  const store = createStore(sb.database.db, log, now);

  /* ---------------- loading ---------------- */

  const shops = new Map<string, Shop>();
  const states = await store.states();
  for (const c of config.shops) {
    if (c.kind === 'trade' && !sb.jobs.get(c.job!)) log.warn(`shop ${c.id}: there's no job called ${c.job} in jobs.json, so nobody can run it`);
    shops.set(c.id, {
      id: c.id, label: c.label, kind: c.kind, type: c.type, job: c.job ?? null, catalogue: c.catalogue ?? null, deedPrice: c.deedPrice ?? 0,
      spot: c.spot, reach: c.reach ?? config.reach, fromConfig: true, state: states.get(c.id) ?? emptyState(),
    });
  }
  for (const p of await store.placed()) {
    if (shops.has(p.id)) { log.warn(`shop ${p.id} is in config/shops.json and was also put up in game; the config one wins`); continue; }
    shops.set(p.id, { ...p, fromConfig: false, state: states.get(p.id) ?? emptyState() });
  }

  const save = (s: Shop) => { void store.save(s.id, s.state); refresh(s); };
  /** A line in the till's ledger. It is written together with the shop's state, in one transaction. */
  const ledger = (s: Shop, kind: LedgerKind, delta: number, detail: string, who: string) => {
    store.ledger(s.id, { kind, delta, balance: s.state.till, detail, who });
    save(s);
  };

  /* ---------------- other people looking at the same counter ---------------- */

  /**
   * When a shop changes, everyone else with its page open gets a fresh view, so nobody tries to buy
   * the bottle that just went. Changes in one go are gathered and sent once.
   */
  const stale = new Set<string>();
  let refreshing = false;
  const refresh = (s: Shop) => {
    stale.add(s.id);
    if (refreshing) return;
    refreshing = true;
    void Promise.resolve().then(async () => {
      // Let the change that called us finish (and answer its own player) first.
      await new Promise<void>((r) => setTimeout(r, 0));
      refreshing = false;
      const ids = [...stale];
      const skip = new Map(quiet);
      stale.clear();
      quiet.clear();
      for (const id of ids) {
        const shop = shops.get(id);
        if (!shop) continue;
        for (const source of viewers(id)) {
          if (skip.get(id)?.has(source)) continue;
          const p = sb.getPlayer(source);
          if (!p || !canReach(p, shop)) continue;
          try { p.push('shops:refresh', await viewFor(p, shop)); } catch (e) { log.error('refreshing a shop page failed', e); }
        }
      }
    });
  };
  /** Players already getting a fresh view in the answer to their own action, per shop. */
  const quiet = new Map<string, Set<number>>();
  const answered = (p: SpellBoxPlayer, s: Shop) => {
    if (!stale.has(s.id)) return;
    if (!quiet.has(s.id)) quiet.set(s.id, new Set());
    quiet.get(s.id)!.add(p.source);
  };
  const viewers = (id: string) => {
    const out = new Set<number>();
    for (const m of [near, remote]) for (const [source, ids] of m) if (ids.has(id)) out.add(source);
    return out;
  };

  /** Puts every line of a Ministry shop's price list that isn't on its shelves yet onto them. Says how many it added. */
  const restock = (s: Shop): number => {
    let added = 0;
    for (const { item, price } of listOf(s.catalogue)) {
      if (s.state.stock.some((l) => l.item === item)) continue;
      s.state.stock.push({ item, count: null, price });
      added++;
    }
    return added;
  };
  /** Ministry shops fill their shelves from their catalogue the first time they open. */
  const seed = (s: Shop) => {
    if (s.kind !== 'ministry' || s.state.seeded) return;
    restock(s);
    s.state.seeded = true;
    save(s);
  };
  for (const s of shops.values()) seed(s);
  log.info(`${shops.size} shop${shops.size === 1 ? '' : 's'} open for business`);

  /* ---------------- who's who ---------------- */

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`shops.${key}`, vars);
  const fail = (reason: string): Reply => ({ ok: false, reason });
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(tr(p, key, vars));
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'short', p.language());
  // Item definitions come from sb-core, and every call across resources copies them. They rarely
  // change, so each is kept for a minute.
  const DEF_TTL = 60_000;
  const defs = new Map<string, { d: ItemDefinition | undefined; at: number }>();
  const def = (name: string): ItemDefinition | undefined => {
    const t = now().getTime();
    const hit = defs.get(name);
    if (hit && t - hit.at < DEF_TTL) return hit.d;
    const d = sb.items.get(name);
    defs.set(name, { d, at: t });
    return d;
  };
  /** Every item, sorted by its name in one language, for the price pickers. Kept a minute per language. */
  const catalogue = new Map<string, { at: number; list: { item: string; label: string }[] }>();
  const allItems = (p: SpellBoxPlayer) => {
    const lang = p.language();
    const t = now().getTime();
    const hit = catalogue.get(lang);
    if (hit && t - hit.at < DEF_TTL) return hit.list;
    const list = Object.keys(sb.items.all()).map((n) => ({ item: n, label: itemLabel(p.source, n) })).sort((a, b) => a.label.localeCompare(b.label));
    catalogue.set(lang, { at: t, list });
    return list;
  };
  const itemLabel = (target: number | string, name: string) => sb.i18n.label(target, `core.item.${name}`, def(name)?.label ?? name);
  const nameOf = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const jobsApi = (): SpellBoxJobsApi | undefined => {
    try { return options.jobs ? options.jobs() : getJobs(); } catch { return undefined; }
  };
  const isAdmin = (p: SpellBoxPlayer) => sb.permissions.has(p.source, 'admin.shops');
  const graduate = (p: SpellBoxPlayer) => p.data.stage === 'graduate';

  /** -1 nobody, 0 Shop Assistant, 1 Shopkeeper, 2 Manager, 3 Proprietor (or the trade's boss). */
  const rankOf = (p: SpellBoxPlayer, s: Shop): number => {
    if (s.kind === 'trade') {
      if (!s.job || p.data.job.name !== s.job) return -1;
      if (p.data.job.isBoss) return 3;
      return p.data.job.grade >= 1 ? 1 : 0;
    }
    if (s.kind === 'deed') {
      if (s.state.owner === p.citizenId) return 3;
      return s.state.staff.find((m) => m.citizenId === p.citizenId)?.grade ?? -1;
    }
    return -1;
  };
  /** What a player may do in a shop. Staff (admin.shops) can run any shop but never empty a till. */
  const powers = (p: SpellBoxPlayer, s: Shop) => {
    const rank = rankOf(p, s);
    const admin = isAdmin(p);
    const ministry = s.kind === 'ministry';
    return {
      rank, admin,
      stock: !ministry && (rank >= 0 || admin),
      /** Ordering from the supplier spends the till, so it's for the people who answer for it. */
      order: !ministry && rank >= 2 && config.wholesale > 0 && listOf(s.catalogue).length > 0,
      price: ministry ? admin : rank >= 1 || admin,
      sign: rank >= 1 || admin,
      till: !ministry && (rank >= 2 || admin),
      withdraw: !ministry && rank === 3,
      deposit: !ministry && rank >= 2,
      staff: (s.kind === 'deed' && !!s.state.owner && (rank >= 2 || admin)) || (s.kind === 'trade' && rank === 3 && !!jobsApi()),
      /** The highest grade this player can hand out, or fire below (in a trade shop, their job grade). */
      staffPower: s.kind === 'trade' ? (rank === 3 ? p.data.job.grade : -1) : admin ? 3 : rank,
      deed: s.kind === 'deed' && rank === 3,
    };
  };
  const rankLabel = (p: SpellBoxPlayer, s: Shop, rank: number) => {
    if (rank < 0) return isAdmin(p) ? tr(p, 'rank.admin') : '';
    if (s.kind === 'trade') return p.data.job.gradeLabel;
    return tr(p, `rank.${rank}`);
  };

  /* ---------------- standing at the counter ---------------- */

  /** Shops a player opened by walking up (eye, /shop), and ones opened for them from anywhere. */
  const near = new Map<number, Set<string>>();
  const remote = new Map<number, Set<string>>();
  const grant = (m: Map<number, Set<string>>, source: number, id: string) => {
    if (!m.has(source)) m.set(source, new Set());
    m.get(source)!.add(id);
  };
  const distance = (a: Spot, b: Spot) => ((a.area || 'Overland') !== (b.area || 'Overland') ? Infinity : Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  const inReach = (p: SpellBoxPlayer, s: Shop) => {
    const w = world?.where(p.source);
    return !w || distance(w, s.spot) <= s.reach + SLACK;
  };
  /** At the counter in person: buying, selling and stocking need that. */
  const atCounter = (p: SpellBoxPlayer, s: Shop) => (near.get(p.source)?.has(s.id) ?? false) && inReach(p, s);
  /** Opened from anywhere (/myshops, a resource): the till, prices, staff and deed can be seen to. */
  const canReach = (p: SpellBoxPlayer, s: Shop) => atCounter(p, s) || (remote.get(p.source)?.has(s.id) ?? false);
  sb.on('player:unloaded', (_c, source) => {
    near.delete(source); remote.delete(source);
    // Back to character select with a hat still on from the shelves: it comes off, it isn't theirs.
    takeOff(source);
  });

  /* ---------------- trying clothes on ---------------- */

  /** What each customer has on from the shelves right now, by slot. Drawn on them only: nothing is theirs yet. */
  const trying = new Map<number, Map<GearSlot, { item: string; shop: string }>>();
  const canTryOn = () => config.clothing.tryOn && !!world?.tryOn;
  const takeOff = (source: number, slot?: GearSlot) => {
    const on = trying.get(source);
    if (!on) return;
    for (const g of slot ? [slot] : [...on.keys()]) {
      if (!on.delete(g)) continue;
      try { world?.tryOn?.(source, g, null); } catch (e) { log.error('taking a tried-on piece off failed', e); }
    }
    if (!on.size) trying.delete(source);
  };

  /* ---------------- hooks from other resources ---------------- */

  const checks: ShopBuyCheck[] = [];
  const modifiers: ShopPriceModifier[] = [];
  const priceFor = async (p: SpellBoxPlayer, s: Shop, item: string, base: number) => {
    if (!modifiers.length) return base;
    let price = base;
    for (const m of modifiers) {
      try {
        const v = Number(await m(p, info(s), item, price));
        if (Number.isFinite(v)) price = Math.max(0, Math.round(v));
      } catch (e) { log.error('a price modifier failed', e); }
    }
    return price;
  };

  /* ---------------- what the page shows ---------------- */

  const info = (s: Shop): ShopInfo => ({
    id: s.id, label: s.label, kind: s.kind, type: s.type, catalogue: s.catalogue, job: s.job, deedPrice: s.deedPrice, spot: { ...s.spot }, reach: s.reach, fromConfig: s.fromConfig,
    owner: s.state.owner ? { citizenId: s.state.owner, name: s.state.ownerName ?? s.state.owner } : null,
    staff: s.state.staff.map((m) => ({ ...m })), closed: s.state.closed, till: s.state.till,
    stock: s.state.stock.map((l) => ({ ...l })), buys: s.state.buys.map((w) => ({ ...w })),
  });

  const icons = (p: SpellBoxPlayer, item: string): string[] => {
    try { return options.icons?.(item, p) ?? []; } catch { return []; }
  };
  /**
   * How the shelves sort an item: clothing by where it's worn, food and drink by which it is,
   * everything else by its kind in items.json.
   */
  const groupOf = (item: string): string => {
    const d = def(item);
    if (d?.gear) return d.gear.slot;
    const c = config.consumables.items[item];
    if (c && c.kind !== 'potion') return c.kind;
    return d?.category ?? 'misc';
  };
  const itemView = (p: SpellBoxPlayer, item: string) => {
    const d = def(item);
    const c = config.consumables.enabled ? config.consumables.items[item] : undefined;
    return {
      item, label: itemLabel(p.source, item), icons: icons(p, item), category: d?.category ?? 'misc', group: groupOf(item),
      ...(d?.gear && d.gear.slot !== 'wand' ? { wear: d.gear.slot } : {}),
      ...(c && c.heal > 0 ? { heal: c.heal } : {}),
      ...(config.consumables.items[item]?.ofAge ? { ofAge: true } : {}),
    };
  };
  const jobLabel = (p: SpellBoxPlayer, job: string | null) => (job ? sb.i18n.label(p.source, `jobs.${job}`, sb.jobs.get(job)?.label ?? job) : '');
  const others = (p: SpellBoxPlayer, s: Shop) => sb.getPlayers().filter((o) => {
    if (o.source === p.source || !graduate(o)) return false;
    if (s.kind === 'trade' && s.job && o.data.job.name === s.job) return false;
    if (o.citizenId === s.state.owner || s.state.staff.some((m) => m.citizenId === o.citizenId)) return false;
    const a = world?.where(o.source);
    return !a || distance(a, s.spot) <= s.reach * 3;
  });

  async function viewFor(p: SpellBoxPlayer, s: Shop, tab?: string) {
    const can = powers(p, s);
    const inside = can.rank >= 0 || can.admin;
    const shelves = [];
    for (const l of s.state.stock) {
      if (!inside && (l.price <= 0 || l.count === 0)) continue;
      shelves.push({ ...itemView(p, l.item), count: l.count, price: l.price, yours: l.price > 0 ? await priceFor(p, s, l.item, l.price) : 0 });
    }
    const buys = s.state.buys
      .filter((w) => inside || w.wanted === null || w.wanted > 0)
      .map((w) => ({ ...itemView(p, w.item), price: w.price, wanted: w.wanted, have: p.items.count(w.item) }));
    const deedFor = s.kind === 'deed'
      ? { price: s.deedPrice, forSale: !s.state.owner, refund: Math.round(s.deedPrice * config.deedRefund), held: heldBy(p.citizenId), max: config.maxDeeds }
      : null;
    const here = atCounter(p, s);
    const worn = trying.get(p.source);
    const supply = can.order
      ? listOf(s.catalogue).map((l) => ({ ...itemView(p, l.item), list: l.price, cost: wholesaleOf(l.price), onShelf: s.state.stock.find((x) => x.item === l.item)?.count ?? 0 }))
      : null;
    return {
      tab: tab ?? (s.kind === 'deed' && !s.state.owner ? 'deed' : 'shelves'),
      shop: {
        id: s.id, label: s.label, kind: s.kind, type: s.type, job: jobLabel(p, s.job), owner: s.state.ownerName, closed: s.state.closed,
        levy: s.kind === 'ministry' ? 0 : config.levy, here,
      },
      // The looking glass: there when this counter has something to wear and the game can show it.
      fitting: here && canTryOn() && shelves.some((l) => 'wear' in l),
      trying: Object.fromEntries([...(worn ?? [])].filter(([, t]) => t.shop === s.id).map(([slot, t]) => [slot, t.item])),
      supply,
      supplier: supply ? config.catalogues[s.catalogue!]?.label ?? '' : '',
      me: {
        citizenId: p.citizenId, rank: can.rank, rankLabel: rankLabel(p, s, can.rank), admin: can.admin,
        purse: p.money.get('purse'), vault: graduate(p) ? p.money.get('gringotts') : null, ofAge: graduate(p),
      },
      can: { order: can.order, stock: can.stock, price: can.price, sign: can.sign, till: can.till, withdraw: can.withdraw, deposit: can.deposit, staff: can.staff, deed: can.deed, staffPower: can.staffPower },
      shelves,
      buys,
      satchel: can.stock ? p.items.list().map((i) => ({ slot: i.slot, ...itemView(p, i.name), count: i.count, shelvable: Object.keys(i.metadata ?? {}).length === 0 })) : null,
      items: can.price ? allItems(p) : null,
      till: can.till ? { balance: s.state.till, ledger: await store.history(s.id, 20) } : null,
      // Staff who can't manage anyone still see who they work with (and can hand in their notice).
      staff: can.staff || (s.kind === 'deed' && !!s.state.owner && can.rank >= 0 && can.rank < 3) ? { ...staffView(p, s, can.staff ? can.staffPower : 0), manage: can.staff } : null,
      deed: deedFor,
      nearby: can.deed ? others(p, s).map((o) => ({ id: o.source, name: nameOf(o) })) : null,
      maxPrice: config.maxPrice,
    };
  }

  /** The staff tab: a Proprietor's own staff, or, for a trade's boss, everyone in the job who is in play. */
  function staffView(p: SpellBoxPlayer, s: Shop, power: number) {
    const nearby = others(p, s).map((o) => ({ id: o.source, name: nameOf(o) }));
    if (s.kind === 'trade' && s.job) {
      const job = sb.jobs.get(s.job);
      const gradeName = (g: number) => sb.i18n.label(p.source, `core.job.${s.job}.${g}`, job?.grades[String(g)]?.label ?? String(g));
      return {
        kind: 'trade' as const,
        owner: nameOf(p),
        ownerLabel: rankLabel(p, s, 3),
        members: sb.getPlayers().filter((o) => o.data.job.name === s.job && o.citizenId !== p.citizenId)
          .map((o) => ({ citizenId: o.citizenId, name: nameOf(o), grade: o.data.job.grade, gradeLabel: gradeName(o.data.job.grade), online: true, self: false }))
          .sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name)),
        grades: Object.keys(job?.grades ?? {}).map(Number).filter((g) => Number.isInteger(g) && g < power).sort((a, b) => a - b).map((g) => ({ grade: g, label: gradeName(g) })),
        nearby,
      };
    }
    return {
      kind: 'deed' as const,
      owner: s.state.ownerName,
      ownerLabel: tr(p, 'rank.3'),
      members: s.state.staff.map((m) => ({ ...m, gradeLabel: tr(p, `rank.${m.grade}`), online: !!sb.getPlayerByCitizenId(m.citizenId), self: m.citizenId === p.citizenId }))
        .sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name)),
      grades: GRADES.filter((g) => g < power).map((g) => ({ grade: g, label: tr(p, `rank.${g}`) })),
      nearby,
    };
  }

  const heldBy = (citizenId: string) => [...shops.values()].filter((s) => s.kind === 'deed' && s.state.owner === citizenId).length;

  /** Opens the counter page on the player's screen. */
  async function openFor(p: SpellBoxPlayer, s: Shop, tab?: string, anywhere = false): Promise<Result> {
    if (anywhere) grant(remote, p.source, s.id);
    else {
      if (!inReach(p, s)) return { ok: false, reason: tr(p, 'tooFar') };
      grant(near, p.source, s.id);
    }
    p.push('shops:open', await viewFor(p, s, tab));
    return { ok: true };
  }

  /* ---------------- buying ---------------- */

  async function buy(p: SpellBoxPlayer, s: Shop, basket: { item: string; count: number }[], expected: number, pay: 'purse' | 'gringotts'): Promise<Reply> {
    if (!atCounter(p, s)) return no(p, 'notHere');
    if (s.kind === 'deed' && !s.state.owner) return no(p, 'emptyPremises');
    if (s.state.closed && rankOf(p, s) < 0) return no(p, 'closed');
    if (pay === 'gringotts' && !graduate(p)) return no(p, 'noVault');
    const merged = new Map<string, number>();
    for (const b of basket) merged.set(b.item, (merged.get(b.item) ?? 0) + b.count);
    if (!merged.size) return no(p, 'emptyBasket');

    // Everything that can wait (other resources' checks and prices) happens before anything changes.
    const lines: { item: string; count: number; price: number; base: number }[] = [];
    for (const [item, count] of merged) {
      const l = s.state.stock.find((x) => x.item === item);
      if (!l || l.price <= 0) return no(p, 'notOnSale', { item: itemLabel(p.source, item) });
      if (l.count !== null && l.count < count) return no(p, 'onlyHave', { count: l.count, item: itemLabel(p.source, item) });
      if (config.consumables.items[item]?.ofAge && !graduate(p)) return no(p, 'notOfAge', { item: itemLabel(p.source, item) });
      for (const check of checks) {
        try {
          const why = await check(p, info(s), item, count);
          if (typeof why === 'string' && why) return fail(why);
        } catch (e) { log.error('a buy check failed', e); return no(p, 'refused'); }
      }
      lines.push({ item, count, price: await priceFor(p, s, item, l.price), base: l.price });
    }
    const total = lines.reduce((n, l) => n + l.price * l.count, 0);
    if (total !== expected) return no(p, 'pricesChanged');

    // From here on nothing waits, so nobody else can buy the same last bottle in between.
    if (!atCounter(p, s)) return no(p, 'notHere');
    for (const l of lines) {
      const now = s.state.stock.find((x) => x.item === l.item);
      if (!now || now.price !== l.base) return no(p, 'pricesChanged');
      if (now.count !== null && now.count < l.count) return no(p, 'onlyHave', { count: now.count, item: itemLabel(p.source, l.item) });
    }
    if (p.money.get(pay) < total) return no(p, pay === 'purse' ? 'shortPurse' : 'shortVault', { amount: coins(p, total) });
    const added: typeof lines = [];
    const undo = () => { for (const a of added) p.items.remove(a.item, a.count); };
    for (const l of lines) {
      if (!p.items.add(l.item, l.count)) { undo(); return no(p, 'noRoom'); }
      added.push(l);
    }
    if (total > 0 && !p.money.remove(pay, total, tr(p, 'ledger.paid', { shop: s.label }))) { undo(); return no(p, 'shortPurse', { amount: coins(p, total) }); }
    for (const l of lines) {
      const now = s.state.stock.find((x) => x.item === l.item)!;
      if (now.count !== null) now.count -= l.count;
    }
    if (s.kind !== 'ministry' && total > 0) {
      const levy = config.levy > 0 ? Math.round(total * config.levy) : 0;
      const what = lines.map((l) => `${l.count} × ${itemLabel(sb.i18n.default, l.item)}`).join(', ');
      s.state.till += total;
      ledger(s, 'sale', total, what, nameOf(p));
      if (levy > 0) {
        s.state.till -= levy;
        ledger(s, 'levy', -levy, `${Math.round(config.levy * 1000) / 10}%`, 'Ministry of Magic');
      }
    }
    save(s);
    sb.emit('shop:purchased', p, s.id, lines.map(({ item, count, price }) => ({ item, count, price })), total);
    const said = lines.map((l) => `${l.count} × ${itemLabel(p.source, l.item)}`).join(', ');
    // What they had on from the shelves and have now paid for goes on for real; the rest comes off.
    const worn = [...(trying.get(p.source) ?? [])].filter(([, t]) => t.shop === s.id && lines.some((l) => l.item === t.item));
    let wearing = 0;
    for (const [slot, t] of worn) {
      takeOff(p.source, slot);
      if (!config.clothing.wearBought || !world?.wear) continue;
      try { if (await world.wear(p, t.item)) wearing++; } catch (e) { log.error('putting bought clothes on failed', e); }
    }
    return { ok: true, message: tr(p, wearing ? 'boughtWearing' : 'bought', { items: said, amount: coins(p, total) }) };
  }

  /* ---------------- selling to the shop ---------------- */

  function paySeller(p: SpellBoxPlayer, amount: number, reason: string, reference: string) {
    const before = p.money.get('purse');
    let refused = false;
    try {
      const result = p.money.add('purse', amount, reason);
      if (result === true) return 'paid';
      refused = result === false;
    } catch (e) {
      log.error(`Seller payout threw ${reference} amount=${amount}`, e);
    }
    // A lost reply can follow a successful credit. Only an explicit refusal
    // with no balance change is safe to compensate or retry.
    const delta = p.money.get('purse') - before;
    if (delta === amount) return 'paid';
    if (refused && delta === 0) return 'refused';
    log.error(`Verify seller payout before compensating ${reference} amount=${amount} purseChange=${delta}`);
    return 'unknown';
  }

  function sellTo(p: SpellBoxPlayer, s: Shop, item: string, count: number, expected: number): Reply {
    if (!atCounter(p, s)) return no(p, 'notHere');
    if (s.kind === 'deed' && !s.state.owner) return no(p, 'emptyPremises');
    if (s.state.closed && rankOf(p, s) < 0) return no(p, 'closed');
    const w = s.state.buys.find((x) => x.item === item);
    if (!w || (w.wanted !== null && w.wanted <= 0)) return no(p, 'notBuying', { item: itemLabel(p.source, item) });
    if (w.wanted !== null && count > w.wanted) return no(p, 'onlyWants', { count: w.wanted, item: itemLabel(p.source, item) });
    if (w.price !== expected) return no(p, 'pricesChanged');
    if (p.items.count(item) < count) return no(p, 'youHaveOnly', { count: p.items.count(item), item: itemLabel(p.source, item) });
    let total = w.price * count;
    if (s.kind !== 'ministry' && s.state.till < total) return no(p, 'tillShort');
    let line = s.kind === 'ministry' ? undefined : s.state.stock.find((l) => l.item === item);
    if (s.kind !== 'ministry' && !line && s.state.stock.length >= config.maxListings) return no(p, 'shelvesFull');
    // Core removes from the last matching slot first, possibly taking only part of a stack.
    const stacks = p.items.list().filter((stack) => stack.name === item).reverse();
    const reason = tr(p, 'ledger.soldTo', { shop: s.label });
    const ref = randomUUID();
    const reference = `ref=${ref} shop=${s.id} seller=${p.citizenId} item=${item}`;
    if (!p.items.remove(item, count)) return no(p, 'youHaveOnly', { count: p.items.count(item), item: itemLabel(p.source, item) });
    if (total > 0) {
      const result = paySeller(p, total, reason, reference);
      if (result === 'unknown') return no(p, 'refused');
      if (result === 'refused') {
        let left = count;
        for (const stack of stacks) {
          const n = Math.min(left, stack.count);
          left -= n;
          const part = { name: item, count: n, metadata: stack.metadata };
          try {
            if ((p.items.put(part, stack.slot) ?? p.items.put(part)) !== null) count -= n;
          } catch (e) {
            log.error(`Verify seller inventory and payout ${reference} slot=${stack.slot} amount=${count * w.price}`, e);
            return no(p, 'refused');
          }
          if (!left) break;
        }
        if (!count) return no(p, 'refused');
        total = w.price * count;
        log.warn(`Could not return goods, retrying seller payout ${reference} count=${count} amount=${total}`);
        const recovery = paySeller(p, total, `${reason} (ref=${ref})`, reference);
        if (recovery === 'refused') log.error(`Unpaid seller ${reference} count=${count} owed=${total}`);
        if (recovery !== 'paid') return no(p, 'refused');
      }
    }
    if (s.kind !== 'ministry') {
      if (!line) { line = { item, count: 0, price: 0 }; s.state.stock.push(line); }
      line.count = (line.count ?? 0) + count;
      if (total > 0) {
        s.state.till -= total;
        ledger(s, 'bought', -total, `${count} × ${itemLabel(sb.i18n.default, item)}`, nameOf(p));
      }
    }
    if (w.wanted !== null) w.wanted -= count;
    save(s);
    sb.emit('shop:sold', p, s.id, item, count, total);
    return { ok: true, message: tr(p, 'sold', { count, item: itemLabel(p.source, item), amount: coins(p, total) }) };
  }

  /* ---------------- the looking glass ---------------- */

  /** Tries a piece from the shelves on (or takes it off again when it's already on). No item: everything off. */
  function tryOn(p: SpellBoxPlayer, s: Shop, item: string | null): Reply {
    if (item === null) { takeOff(p.source); return { ok: true }; }
    if (!canTryOn()) return no(p, 'noFitting');
    if (!atCounter(p, s)) return no(p, 'notHere');
    const line = s.state.stock.find((l) => l.item === item);
    const gear = def(item)?.gear;
    const inside = rankOf(p, s) >= 0 || isAdmin(p);
    if (!line || !gear || gear.slot === 'wand' || (!inside && (line.price <= 0 || line.count === 0))) return no(p, 'cantTryOn');
    const on = trying.get(p.source) ?? new Map<GearSlot, { item: string; shop: string }>();
    if (on.get(gear.slot)?.item === item) { takeOff(p.source, gear.slot); return { ok: true }; }
    let shown = false;
    try { shown = world!.tryOn!(p.source, gear.slot, gear.id); } catch (e) { log.error('trying a piece on failed', e); }
    if (!shown) return no(p, 'noFitting');
    on.set(gear.slot, { item, shop: s.id });
    trying.set(p.source, on);
    return { ok: true };
  }

  /* ---------------- ordering from the supplier ---------------- */

  const wholesaleOf = (price: number) => Math.max(1, Math.round(price * config.wholesale));

  /** Buys stock in from the shop's supplier, out of the till, straight onto the shelves. */
  function order(p: SpellBoxPlayer, s: Shop, item: string, count: number, expected: number): Reply {
    const can = powers(p, s);
    if (!can.order) return no(p, 'notStaff');
    if (!canReach(p, s)) return no(p, 'notHere');
    const offer = listOf(s.catalogue).find((l) => l.item === item);
    if (!offer) return no(p, 'notSupplied', { item: itemLabel(p.source, item) });
    const each = wholesaleOf(offer.price);
    if (each !== expected) return no(p, 'pricesChanged');
    const total = each * count;
    if (s.state.till < total) return no(p, 'tillCantCover', { amount: coins(p, total) });
    let line = s.state.stock.find((l) => l.item === item);
    if (!line && s.state.stock.length >= config.maxListings) return no(p, 'shelvesFull');
    // A new line goes on sale at the list price; one already there keeps the price its shopkeeper set.
    if (!line) { line = { item, count: 0, price: Math.min(offer.price, config.maxPrice) }; s.state.stock.push(line); }
    line.count = (line.count ?? 0) + count;
    s.state.till -= total;
    ledger(s, 'supply', -total, `${count} × ${itemLabel(sb.i18n.default, item)}`, nameOf(p));
    save(s);
    return { ok: true, message: tr(p, 'ordered', { count, item: itemLabel(p.source, item), amount: coins(p, total) }) };
  }

  /* ---------------- the back room ---------------- */

  function stock(p: SpellBoxPlayer, s: Shop, slot: number, count: number, price: number | undefined): Reply {
    const can = powers(p, s);
    if (!can.stock) return no(p, 'notStaff');
    if (!atCounter(p, s) && !can.admin) return no(p, 'notHere');
    const it = p.items.at(slot);
    if (!it) return no(p, 'nothingThere');
    if (Object.keys(it.metadata ?? {}).length) return no(p, 'cantShelve', { item: itemLabel(p.source, it.name) });
    let line = s.state.stock.find((l) => l.item === it.name);
    if (!line && s.state.stock.length >= config.maxListings) return no(p, 'shelvesFull');
    if (price !== undefined && price > config.maxPrice) return no(p, 'tooDear', { amount: coins(p, config.maxPrice) });
    const taken = p.items.take(slot, Math.min(count, it.count));
    if (!taken) return no(p, 'nothingThere');
    if (!line) { line = { item: taken.name, count: 0, price: 0 }; s.state.stock.push(line); }
    line.count = (line.count ?? 0) + taken.count;
    if (price !== undefined && can.price) line.price = price;
    save(s);
    return { ok: true, message: tr(p, 'shelved', { count: taken.count, item: itemLabel(p.source, taken.name) }) };
  }

  function unstock(p: SpellBoxPlayer, s: Shop, item: string, count: number): Reply {
    const can = powers(p, s);
    if (!can.stock) return no(p, 'notStaff');
    if (!atCounter(p, s) && !can.admin) return no(p, 'notHere');
    const line = s.state.stock.find((l) => l.item === item);
    if (!line || line.count === null || line.count <= 0) return no(p, 'noneOnShelf');
    const n = Math.min(count, line.count);
    if (!p.items.add(item, n)) return no(p, 'noRoom');
    line.count -= n;
    if (line.count === 0 && line.price === 0) s.state.stock = s.state.stock.filter((l) => l !== line);
    save(s);
    return { ok: true, message: tr(p, 'unshelved', { count: n, item: itemLabel(p.source, item) }) };
  }

  function setPrice(p: SpellBoxPlayer, s: Shop, item: string, price: number): Reply {
    const can = powers(p, s);
    if (!can.price) return no(p, 'notStaff');
    if (!canReach(p, s)) return no(p, 'notHere');
    if (price > config.maxPrice) return no(p, 'tooDear', { amount: coins(p, config.maxPrice) });
    const line = s.state.stock.find((l) => l.item === item);
    if (!line) {
      // Ministry shelves have no stock to bring in: staff simply add a line.
      if (s.kind !== 'ministry' || price <= 0) return no(p, 'noneOnShelf');
      if (!def(item)) return no(p, 'noSuchItem');
      if (s.state.stock.length >= config.maxListings) return no(p, 'shelvesFull');
      s.state.stock.push({ item, count: null, price });
    } else if (price <= 0 && (line.count === null || line.count === 0)) {
      s.state.stock = s.state.stock.filter((l) => l !== line);
    } else line.price = price;
    save(s);
    return { ok: true, message: price > 0 ? tr(p, 'priced', { item: itemLabel(p.source, item), amount: coins(p, price) }) : tr(p, 'offSale', { item: itemLabel(p.source, item) }) };
  }

  function want(p: SpellBoxPlayer, s: Shop, item: string, price: number, wanted: number | null): Reply {
    const can = powers(p, s);
    if (!can.price) return no(p, 'notStaff');
    if (!canReach(p, s)) return no(p, 'notHere');
    if (!def(item)) return no(p, 'noSuchItem');
    if (price > config.maxPrice) return no(p, 'tooDear', { amount: coins(p, config.maxPrice) });
    const line = s.state.buys.find((w) => w.item === item);
    if (price <= 0) {
      s.state.buys = s.state.buys.filter((w) => w.item !== item);
      save(s);
      return { ok: true, message: tr(p, 'noLongerBuying', { item: itemLabel(p.source, item) }) };
    }
    if (!line && s.state.buys.length >= config.maxListings) return no(p, 'shelvesFull');
    if (line) { line.price = price; line.wanted = wanted; } else s.state.buys.push({ item, price, wanted });
    save(s);
    return { ok: true, message: tr(p, 'buying', { item: itemLabel(p.source, item), amount: coins(p, price) }) };
  }

  /* ---------------- the till ---------------- */

  function till(p: SpellBoxPlayer, s: Shop, action: 'withdraw' | 'deposit', amount: number): Reply {
    const can = powers(p, s);
    if (!canReach(p, s)) return no(p, 'notHere');
    if (action === 'withdraw') {
      if (!can.withdraw) return no(p, 'onlyOwnerTill');
      if (amount > s.state.till) return no(p, 'tillOnly', { amount: coins(p, s.state.till) });
      const to = graduate(p) ? 'gringotts' : 'purse';
      if (!p.money.add(to, amount, tr(p, 'ledger.takings', { shop: s.label }))) return no(p, 'refused');
      s.state.till -= amount;
      ledger(s, 'withdraw', -amount, '', nameOf(p));
      save(s);
      return { ok: true, message: tr(p, to === 'gringotts' ? 'withdrewVault' : 'withdrewPurse', { amount: coins(p, amount) }) };
    }
    if (!can.deposit) return no(p, 'notStaff');
    if (p.money.get('purse') < amount) return no(p, 'shortPurse', { amount: coins(p, amount) });
    if (!p.money.remove('purse', amount, tr(p, 'ledger.float', { shop: s.label }))) return no(p, 'shortPurse', { amount: coins(p, amount) });
    s.state.till += amount;
    ledger(s, 'deposit', amount, '', nameOf(p));
    save(s);
    return { ok: true, message: tr(p, 'deposited', { amount: coins(p, amount) }) };
  }

  /* ---------------- staff (deed shops) ---------------- */

  const offer = async (target: SpellBoxPlayer, title: string, detail: string): Promise<boolean> => {
    const pick = await target.ui.menu(title, [
      { label: tr(target, 'offer.accept'), description: detail, value: 'yes' },
      { label: tr(target, 'offer.decline'), value: 'no' },
    ]);
    return pick === 'yes';
  };

  /** A trade's boss runs their people through sb-jobs, the same as its /boss menu. */
  async function tradeStaff(p: SpellBoxPlayer, s: Shop, action: 'hire' | 'grade' | 'fire' | 'quit', input: { target?: number; citizenId?: string; grade?: number }): Promise<Reply> {
    if (!canReach(p, s)) return no(p, 'notHere');
    const can = powers(p, s);
    const jobs = jobsApi();
    if (!can.staff || !jobs) return no(p, 'notStaff');
    if (action === 'quit') return no(p, 'notStaff');
    if (action === 'hire') {
      const t = input.target !== undefined ? sb.getPlayer(input.target) : undefined;
      if (!t || t.source === p.source) return no(p, 'noOneThere');
      if (!graduate(t)) return no(p, 'stillAtSchool', { name: nameOf(t) });
      if (t.data.job.name === s.job) return no(p, 'alreadyStaff', { name: nameOf(t) });
      const a = world?.where(t.source);
      if (a && distance(a, s.spot) > s.reach * 3) return no(p, 'tooFarAway', { name: nameOf(t) });
      p.notify(tr(p, 'offerSent', { name: nameOf(t) }), 'info');
      const r = await jobs.hire(p, t);
      return r.ok ? { ok: true, message: tr(p, 'hired', { name: nameOf(t) }) } : fail(r.reason);
    }
    const t = input.citizenId ? sb.getPlayerByCitizenId(input.citizenId) : undefined;
    if (!t || t.data.job.name !== s.job) return no(p, 'noOneThere');
    if (t.data.job.grade >= can.staffPower) return no(p, 'notAbove', { name: nameOf(t) });
    if (action === 'grade') {
      const g = input.grade ?? -1;
      if (g < 0 || g >= can.staffPower) return no(p, 'notAbove', { name: nameOf(t) });
      const r = jobs.setGrade(p, t, g);
      if (!r.ok) return fail(r.reason);
      refresh(s);
      return { ok: true, message: tr(p, 'graded', { name: nameOf(t), grade: sb.i18n.label(p.source, `core.job.${s.job}.${g}`, sb.jobs.get(s.job!)?.grades[String(g)]?.label ?? String(g)) }) };
    }
    const r = jobs.fire(p, t);
    if (!r.ok) return fail(r.reason);
    refresh(s);
    return { ok: true, message: tr(p, 'fired', { name: nameOf(t) }) };
  }

  async function staffAction(p: SpellBoxPlayer, s: Shop, action: 'hire' | 'grade' | 'fire' | 'quit', input: { target?: number; citizenId?: string; grade?: number }): Promise<Reply> {
    if (s.kind === 'trade') return tradeStaff(p, s, action, input);
    if (s.kind !== 'deed' || !s.state.owner) return no(p, 'notStaff');
    if (!canReach(p, s)) return no(p, 'notHere');
    if (action === 'quit') {
      if (!s.state.staff.some((m) => m.citizenId === p.citizenId)) return no(p, 'notStaff');
      s.state.staff = s.state.staff.filter((m) => m.citizenId !== p.citizenId);
      save(s);
      sb.getPlayerByCitizenId(s.state.owner)?.notify(tr(sb.getPlayerByCitizenId(s.state.owner)!, 'staffQuit', { name: nameOf(p), shop: s.label }), 'info');
      return { ok: true, message: tr(p, 'youQuit', { shop: s.label }) };
    }
    const can = powers(p, s);
    if (!can.staff) return no(p, 'notStaff');
    if (action === 'hire') {
      const t = input.target !== undefined ? sb.getPlayer(input.target) : undefined;
      if (!t || t.source === p.source) return no(p, 'noOneThere');
      if (!graduate(t)) return no(p, 'stillAtSchool', { name: nameOf(t) });
      if (t.citizenId === s.state.owner || s.state.staff.some((m) => m.citizenId === t.citizenId)) return no(p, 'alreadyStaff', { name: nameOf(t) });
      if (s.state.staff.length >= MAX_STAFF) return no(p, 'staffFull', { count: MAX_STAFF });
      const a = world?.where(t.source);
      if (a && distance(a, s.spot) > s.reach * 3) return no(p, 'tooFarAway', { name: nameOf(t) });
      p.notify(tr(p, 'offerSent', { name: nameOf(t) }), 'info');
      const yes = await offer(t, tr(t, 'offer.jobTitle', { shop: s.label }), tr(t, 'offer.job', { name: nameOf(p), shop: s.label, grade: tr(t, 'rank.0') }));
      if (!yes) return no(p, 'turnedDown', { name: nameOf(t) });
      // Things may have changed while they thought about it.
      if (!s.state.owner || s.state.staff.some((m) => m.citizenId === t.citizenId) || s.state.staff.length >= MAX_STAFF) return no(p, 'refused');
      s.state.staff.push({ citizenId: t.citizenId, name: nameOf(t), grade: 0 });
      save(s);
      t.notify(tr(t, 'welcome', { shop: s.label }), 'success');
      return { ok: true, message: tr(p, 'hired', { name: nameOf(t) }) };
    }
    const m = s.state.staff.find((x) => x.citizenId === input.citizenId);
    if (!m) return no(p, 'noOneThere');
    if (m.grade >= can.staffPower) return no(p, 'notAbove', { name: m.name });
    if (action === 'grade') {
      const g = input.grade ?? -1;
      if (!GRADES.includes(g as 0) || g >= can.staffPower) return no(p, 'notAbove', { name: m.name });
      m.grade = g;
      save(s);
      const them = sb.getPlayerByCitizenId(m.citizenId);
      them?.notify(tr(them, 'newGrade', { shop: s.label, grade: tr(them, `rank.${g}`) }), 'info');
      return { ok: true, message: tr(p, 'graded', { name: m.name, grade: tr(p, `rank.${g}`) }) };
    }
    s.state.staff = s.state.staff.filter((x) => x !== m);
    save(s);
    const them = sb.getPlayerByCitizenId(m.citizenId);
    them?.notify(tr(them, 'letGo', { shop: s.label }), 'error');
    return { ok: true, message: tr(p, 'fired', { name: m.name }) };
  }

  /* ---------------- deeds ---------------- */

  /**
   * Takes whatever's in the till for the Proprietor, there and then. The coin reaches their vault a
   * moment later (they may be away), but the till is already empty, so nothing can pay it out twice.
   */
  const takeTill = (s: Shop): { citizenId: string; amount: number; label: string } | null => {
    if (!s.state.owner || s.state.till <= 0) return null;
    const amount = s.state.till;
    s.state.till = 0;
    ledger(s, 'withdraw', -amount, '', s.state.ownerName ?? s.state.owner);
    return { citizenId: s.state.owner, amount, label: s.label };
  };
  const payOut = async (out: { citizenId: string; amount: number; label: string } | null, reasonKey = 'shops.ledger.takings') => {
    if (!out || out.amount <= 0) return;
    const reason = sb.i18n.t(sb.getPlayerByCitizenId(out.citizenId)?.source ?? sb.i18n.default, reasonKey, { shop: out.label });
    if (!(await sb.money.addOffline(out.citizenId, 'gringotts', out.amount, reason))) {
      log.warn(`couldn't pay ${out.amount} Knuts from ${out.label} to ${out.citizenId}`);
    }
  };
  /** Shops with a deed deal under way (an offer out, a sale going through): one at a time. */
  const dealing = new Set<string>();

  const setOwner = (s: Shop, owner: { citizenId: string; name: string } | null) => {
    const previous = s.state.owner;
    s.state.owner = owner?.citizenId ?? null;
    s.state.ownerName = owner?.name ?? null;
    if (owner) s.state.staff = s.state.staff.filter((m) => m.citizenId !== owner.citizenId);
    else { s.state.staff = []; s.state.buys = []; s.state.stock = []; s.state.closed = false; }
    save(s);
    sb.emit('shop:deedChanged', s.id, s.state.owner, previous);
  };

  async function deed(p: SpellBoxPlayer, s: Shop, action: 'buy' | 'sell' | 'transfer', input: { target?: number; price?: number }): Promise<Reply> {
    if (s.kind !== 'deed') return no(p, 'noDeed');
    if (!canReach(p, s)) return no(p, 'notHere');
    if (dealing.has(s.id)) return no(p, 'deedBusy');
    // Every change below happens before the first wait, so two clicks (or two offers) can never
    // both go through: by the time the second one looks, the deed has already changed hands.
    if (action === 'buy') {
      if (s.state.owner) return no(p, 'deedTaken');
      if (!graduate(p)) return no(p, 'noVault');
      if (heldBy(p.citizenId) >= config.maxDeeds) return no(p, 'tooManyDeeds', { count: config.maxDeeds });
      if (p.money.get('gringotts') < s.deedPrice) return no(p, 'shortVault', { amount: coins(p, s.deedPrice) });
      if (s.deedPrice > 0 && !p.money.remove('gringotts', s.deedPrice, tr(p, 'ledger.deed', { shop: s.label }))) return no(p, 'shortVault', { amount: coins(p, s.deedPrice) });
      s.state.till = 0;
      setOwner(s, { citizenId: p.citizenId, name: nameOf(p) });
      ledger(s, 'deed', 0, '', nameOf(p));
      return { ok: true, message: tr(p, 'deedBought', { shop: s.label, amount: coins(p, s.deedPrice) }) };
    }
    if (s.state.owner !== p.citizenId) return no(p, 'onlyOwner');
    if (action === 'sell') {
      if (s.state.stock.some((l) => (l.count ?? 0) > 0)) return no(p, 'clearShelves');
      const takings = takeTill(s);
      const refund = Math.round(s.deedPrice * config.deedRefund);
      ledger(s, 'deed', 0, '', 'Ministry of Magic');
      setOwner(s, null);
      if (refund > 0) p.money.add('gringotts', refund, tr(p, 'ledger.deedBack', { shop: s.label }));
      await payOut(takings);
      return { ok: true, message: tr(p, 'deedSold', { shop: s.label, amount: coins(p, refund) }) };
    }
    // Handing it on, for a price the other player agrees to.
    const t = input.target !== undefined ? sb.getPlayer(input.target) : undefined;
    const price = input.price ?? 0;
    if (!t || t.source === p.source) return no(p, 'noOneThere');
    if (!graduate(t)) return no(p, 'stillAtSchool', { name: nameOf(t) });
    if (heldBy(t.citizenId) >= config.maxDeeds) return no(p, 'theyHaveEnough', { name: nameOf(t) });
    if (price > config.maxPrice) return no(p, 'tooDear', { amount: coins(p, config.maxPrice) });
    const a = world?.where(t.source);
    if (a && distance(a, s.spot) > s.reach * 3) return no(p, 'tooFarAway', { name: nameOf(t) });
    p.notify(tr(p, 'offerSent', { name: nameOf(t) }), 'info');
    dealing.add(s.id);
    let yes = false;
    try {
      yes = await offer(t, tr(t, 'offer.deedTitle', { shop: s.label }), tr(t, 'offer.deed', { name: nameOf(p), shop: s.label, amount: coins(t, price) }));
    } finally { dealing.delete(s.id); }
    if (!yes) return no(p, 'turnedDown', { name: nameOf(t) });
    if (s.state.owner !== p.citizenId || !sb.getPlayer(t.source)) return no(p, 'refused');
    if (heldBy(t.citizenId) >= config.maxDeeds) return no(p, 'theyHaveEnough', { name: nameOf(t) });
    if (price > 0) {
      if (t.money.get('gringotts') < price || !t.money.remove('gringotts', price, tr(t, 'ledger.deed', { shop: s.label }))) {
        t.notify(tr(t, 'shortVault', { amount: coins(t, price) }), 'error');
        return no(p, 'theyCantAfford', { name: nameOf(t) });
      }
      p.money.add('gringotts', price, tr(p, 'ledger.deedSale', { shop: s.label, name: nameOf(t) }));
    }
    const takings = takeTill(s);
    ledger(s, 'deed', 0, '', nameOf(t));
    setOwner(s, { citizenId: t.citizenId, name: nameOf(t) });
    t.notify(tr(t, 'deedReceived', { shop: s.label }), 'success');
    await payOut(takings);
    return { ok: true, message: tr(p, 'deedHanded', { shop: s.label, name: nameOf(t) }) };
  }

  function sign(p: SpellBoxPlayer, s: Shop, closed: boolean): Reply {
    if (!powers(p, s).sign) return no(p, 'notStaff');
    if (!canReach(p, s)) return no(p, 'notHere');
    s.state.closed = closed;
    save(s);
    return { ok: true, message: tr(p, closed ? 'nowClosed' : 'nowOpen', { shop: s.label }) };
  }

  /* ---------------- callbacks from the page ---------------- */

  const shopOf = (id: string) => {
    const s = shops.get(id);
    if (!s) throw new Error('no such shop');
    return s;
  };
  const answer = async (p: SpellBoxPlayer, s: Shop, r: Reply) => { answered(p, s); return { ...r, view: await viewFor(p, s, undefined) }; };
  const count = (v: unknown) => int(v, 1, 9999, 'count');
  const price = (v: unknown) => int(v, 0, Number.MAX_SAFE_INTEGER, 'price');
  const item = (v: unknown) => str(v, 'item', 64);
  const opts = (validate: (i: Record<string, unknown>) => unknown) => ({ validate: (v: unknown): any => { shopRef(v); return validate((v ?? {}) as Record<string, unknown>); }, perSecond: 6 });

  sb.callbacks.register('sb-shops:view', async (p, i: { shop: string; tab?: string }) => {
    const s = shopOf(i.shop);
    if (!canReach(p, s)) return { ok: false, reason: tr(p, 'notHere') };
    return { ok: true, view: await viewFor(p, s, i.tab) };
  }, opts((i) => ({ shop: shopRef(i), ...(typeof i.tab === 'string' ? { tab: i.tab.slice(0, 16) } : {}) })));

  sb.callbacks.register('sb-shops:close', (p, i: { shop: string }) => {
    near.get(p.source)?.delete(i.shop);
    remote.get(p.source)?.delete(i.shop);
    // Whatever they were trying on goes back on the rail.
    takeOff(p.source);
    return { ok: true };
  }, opts((i) => ({ shop: shopRef(i) })));

  sb.callbacks.register('sb-shops:buy', async (p, i: { shop: string; basket: { item: string; count: number }[]; total: number; pay: 'purse' | 'gringotts' }) => {
    const s = shopOf(i.shop);
    return answer(p, s, await buy(p, s, i.basket, i.total, i.pay));
  }, opts((i) => {
    if (!Array.isArray(i.basket) || i.basket.length > 40) throw new Error('bad basket');
    return {
      shop: shopRef(i), total: price(i.total), pay: i.pay === 'gringotts' ? 'gringotts' : 'purse',
      basket: i.basket.map((b: any) => ({ item: item(b?.item), count: count(b?.count) })),
    };
  }));

  sb.callbacks.register('sb-shops:tryon', async (p, i: { shop: string; item: string | null }) => {
    const s = shopOf(i.shop);
    return answer(p, s, tryOn(p, s, i.item));
  }, opts((i) => ({ shop: shopRef(i), item: i.item === null || i.item === undefined ? null : item(i.item) })));

  sb.callbacks.register('sb-shops:order', async (p, i: { shop: string; item: string; count: number; price: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, order(p, s, i.item, i.count, i.price));
  }, opts((i) => ({ shop: shopRef(i), item: item(i.item), count: count(i.count), price: price(i.price) })));

  sb.callbacks.register('sb-shops:sell', async (p, i: { shop: string; item: string; count: number; price: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, sellTo(p, s, i.item, i.count, i.price));
  }, opts((i) => ({ shop: shopRef(i), item: item(i.item), count: count(i.count), price: price(i.price) })));

  sb.callbacks.register('sb-shops:stock', async (p, i: { shop: string; slot: number; count: number; price?: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, stock(p, s, i.slot, i.count, i.price));
  }, opts((i) => ({ shop: shopRef(i), slot: int(i.slot, 1, 200, 'slot'), count: count(i.count), ...(i.price !== undefined && i.price !== null ? { price: price(i.price) } : {}) })));

  sb.callbacks.register('sb-shops:unstock', async (p, i: { shop: string; item: string; count: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, unstock(p, s, i.item, i.count));
  }, opts((i) => ({ shop: shopRef(i), item: item(i.item), count: count(i.count) })));

  sb.callbacks.register('sb-shops:price', async (p, i: { shop: string; item: string; price: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, setPrice(p, s, i.item, i.price));
  }, opts((i) => ({ shop: shopRef(i), item: item(i.item), price: price(i.price) })));

  sb.callbacks.register('sb-shops:want', async (p, i: { shop: string; item: string; price: number; wanted: number | null }) => {
    const s = shopOf(i.shop);
    return answer(p, s, want(p, s, i.item, i.price, i.wanted));
  }, opts((i) => ({ shop: shopRef(i), item: item(i.item), price: price(i.price), wanted: i.wanted === null || i.wanted === undefined ? null : int(i.wanted, 0, 99999, 'wanted') })));

  sb.callbacks.register('sb-shops:till', async (p, i: { shop: string; action: 'withdraw' | 'deposit'; amount: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, till(p, s, i.action, i.amount));
  }, opts((i) => ({ shop: shopRef(i), action: i.action === 'deposit' ? 'deposit' : 'withdraw', amount: int(i.amount, 1, Number.MAX_SAFE_INTEGER, 'amount') })));

  sb.callbacks.register('sb-shops:staff', async (p, i: { shop: string; action: 'hire' | 'grade' | 'fire' | 'quit'; target?: number; citizenId?: string; grade?: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, await staffAction(p, s, i.action, i));
  }, opts((i) => {
    const action = ['hire', 'grade', 'fire', 'quit'].includes(i.action as string) ? i.action : (() => { throw new Error('bad action'); })();
    return {
      shop: shopRef(i), action,
      ...(i.target !== undefined ? { target: int(i.target, 0, 1_000_000, 'target') } : {}),
      ...(i.citizenId !== undefined ? { citizenId: str(i.citizenId, 'citizen', 32) } : {}),
      ...(i.grade !== undefined ? { grade: int(i.grade, 0, 100, 'grade') } : {}),
    };
  }));

  sb.callbacks.register('sb-shops:deed', async (p, i: { shop: string; action: 'buy' | 'sell' | 'transfer'; target?: number; price?: number }) => {
    const s = shopOf(i.shop);
    return answer(p, s, await deed(p, s, i.action, i));
  }, opts((i) => {
    const action = ['buy', 'sell', 'transfer'].includes(i.action as string) ? i.action : (() => { throw new Error('bad action'); })();
    return { shop: shopRef(i), action, ...(i.target !== undefined ? { target: int(i.target, 0, 1_000_000, 'target') } : {}), ...(i.price !== undefined ? { price: price(i.price) } : {}) };
  }));

  sb.callbacks.register('sb-shops:sign', async (p, i: { shop: string; closed: boolean }) => {
    const s = shopOf(i.shop);
    return answer(p, s, sign(p, s, i.closed));
  }, opts((i) => ({ shop: shopRef(i), closed: !!i.closed })));

  /* ---------------- eating and drinking ---------------- */

  // Nothing in Spell-Box tracks hunger or thirst, so food is a small comfort: a moment to eat it,
  // a little health back, a line on the screen. All of it is config (consumables).
  if (config.consumables.enabled) {
    for (const [name, c] of Object.entries(config.consumables.items)) {
      const d = sb.items.get(name);
      if (!d) continue;
      if (!d.usable) { log.warn(`consumables: ${name} isn't marked usable in items.json, so it can't be eaten or drunk`); continue; }
      sb.items.useable(name, async (player) => {
        const p = sb.getPlayer(player.source) ?? player;
        if (c.kind === 'potion') {
          let brewed: Promise<boolean> | undefined;
          try { brewed = world?.potion?.(p, name); } catch (e) { log.error('handing a potion to sb-potions failed', e); }
          if (brewed) return brewed;
        }
        const label = itemLabel(p.source, name);
        if (c.ofAge && !graduate(p)) { p.notify(tr(p, 'notOfAge', { item: label }), 'error'); return false; }
        if (c.seconds > 0 && !(await p.ui.progress(tr(p, c.kind === 'food' ? 'eat.eating' : 'eat.drinking', { item: label }), Math.round(c.seconds * 1000)))) return false;
        let better = false;
        if (c.heal > 0) { try { better = world?.heal?.(p.source, c.heal) ?? false; } catch (e) { log.error('restoring health failed', e); } }
        const line = name === 'every_flavour_beans' ? tr(p, `eat.bean.${1 + Math.floor(Math.random() * BEAN_FLAVOURS)}`)
          : LINES.includes(name) ? tr(p, `eat.line.${name}`)
          : tr(p, c.kind === 'food' ? 'eat.ate' : 'eat.drank', { item: label });
        p.notify(better ? `${line} ${tr(p, 'eat.better')}` : line, 'success');
        return true;
      });
    }
  }

  /* ---------------- the 3rd eye ---------------- */

  let eyeAt: SpellBoxThirdEyeApi | undefined;
  const live = (source: number) => sb.getPlayer(source);
  const eyeZone = (eye: SpellBoxThirdEyeApi, s: Shop) => {
    const area = s.spot.area && s.spot.area !== 'Overland' ? { areaId: s.spot.area } : {};
    eye.addSphereZone({ center: { x: s.spot.x, y: s.spot.y, z: s.spot.z }, radius: s.reach, ...area }, [
      {
        name: 'browse', label: 'shops.eye.browse', icon: 'coins', order: 1, distance: s.reach + SLACK,
        canInteract: () => !(s.kind === 'deed' && !s.state.owner),
        onSelect: async (ctx) => { const p = live(ctx.player.source); if (p) await openFor(p, s, 'shelves'); },
      },
      {
        name: 'sell', label: 'shops.eye.sell', icon: 'hand', order: 2, distance: s.reach + SLACK,
        canInteract: () => !(s.kind === 'deed' && !s.state.owner) && s.state.buys.some((w) => w.wanted === null || w.wanted > 0),
        onSelect: async (ctx) => { const p = live(ctx.player.source); if (p) await openFor(p, s, 'sell'); },
      },
      {
        name: 'backroom', label: 'shops.eye.backroom', icon: 'box', order: 3, distance: s.reach + SLACK,
        canInteract: (ctx) => { const p = live(ctx.player.source); return !!p && (rankOf(p, s) >= 0 || isAdmin(p)); },
        onSelect: async (ctx) => { const p = live(ctx.player.source); if (p) await openFor(p, s, s.kind === 'ministry' ? 'shelves' : 'stock'); },
      },
      {
        name: 'deed', label: 'shops.eye.deed', icon: 'scroll', order: 4, distance: s.reach + SLACK,
        canInteract: () => s.kind === 'deed' && !s.state.owner,
        onSelect: async (ctx) => { const p = live(ctx.player.source); if (p) await openFor(p, s, 'deed'); },
      },
    ], { resource: 'sb-shops', id: `shop:${s.id}` });
  };
  const hookEye = (): boolean => {
    const eye = options.eye?.();
    if (!eye) { eyeAt = undefined; return false; }
    try {
      // The eye forgets everything when it restarts, so check our counters are still on it.
      const ours = eye.list().filter((r) => r.resource === 'sb-shops').length;
      if (eye === eyeAt && ours === shops.size) return true;
      eye.removeResource('sb-shops');
      for (const s of shops.values()) eyeZone(eye, s);
      eyeAt = eye;
      return true;
    } catch (e) {
      log.error('putting the shop counters on the 3rd eye failed', e);
      return false;
    }
  };
  const reEye = (s: Shop | null, removed?: string) => {
    if (!eyeAt) return;
    try {
      if (removed) eyeAt.remove(`shop:${removed}`);
      if (s) eyeZone(eyeAt, s);
    } catch (e) { log.error('updating the 3rd eye failed', e); }
  };
  hookEye();
  sb.every(10_000, () => { hookEye(); });

  /* ---------------- commands ---------------- */

  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const nearest = (p: SpellBoxPlayer): Shop | undefined => {
    const w = world?.where(p.source);
    if (!w) return undefined;
    return [...shops.values()].map((s) => ({ s, d: distance(w, s.spot) })).filter((x) => x.d <= x.s.reach + SLACK).sort((a, b) => a.d - b.d)[0]?.s;
  };

  sb.commands.register('shop', { help: 'shops.help.shop' }, async (p, _a, source) => {
    const s = nearest(p!);
    if (!s) return say(source, tr(p!, 'noCounter'));
    const r = await openFor(p!, s);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('myshops', { help: 'shops.help.myshops' }, async (p, _a, source) => {
    const player = p!;
    const mine = [...shops.values()].filter((s) => rankOf(player, s) >= 0);
    if (!mine.length) return say(source, tr(player, 'noShops'));
    const pick = await player.ui.menu(tr(player, 'myShops'), mine.map((s) => {
      const rank = rankOf(player, s);
      return { label: s.label, description: rank >= 2 ? `${rankLabel(player, s, rank)} · ${tr(player, 'inTill', { amount: coins(player, s.state.till) })}` : rankLabel(player, s, rank), value: s.id };
    }));
    const s = pick ? shops.get(pick) : undefined;
    if (!s) return;
    await openFor(player, s, rankOf(player, s) >= 2 ? 'till' : 'stock', true);
  });

  /* ---- staff tools (English, like every staff tool) ---- */

  const slug = (label: string) => {
    const base = label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'shop';
    let id = base;
    for (let n = 2; shops.has(id); n++) id = `${base}_${n}`;
    return id;
  };
  const hereOf = (p: SpellBoxPlayer): Spot | null => world?.where(p.source) ?? null;
  const describe = (s: Shop) => {
    const supplied = s.catalogue ? `, supplied by ${s.catalogue}` : '';
    const who = s.kind === 'deed' ? (s.state.owner ? `Proprietor ${s.state.ownerName}${supplied}` : `for sale at ${formatCoins(s.deedPrice, 'short')}${supplied}`) : s.kind === 'trade' ? `run by ${s.job}${supplied}` : `Ministry (${s.catalogue ?? 'own list'})`;
    return `${s.id}: ${s.label} [${s.kind}${s.type === 'general' ? '' : `, ${s.type}`}] ${who}, ${s.state.stock.length} lines, till ${formatCoins(s.state.till, 'short')}${s.fromConfig ? ', config' : ''}${s.state.closed ? ', closed' : ''}`;
  };

  const TYPE_MENU = [
    { label: 'General', description: 'Quills, potions, anything', value: 'general' },
    { label: 'Clothing', description: 'Shelves sorted by where things are worn, with a looking glass to try them on', value: 'clothing' },
    { label: 'Food and drink', description: 'A pub, a sweet shop, a kitchen', value: 'food' },
  ];

  async function create(p: SpellBoxPlayer, source: number, wanted?: string) {
    const spot = hereOf(p);
    if (!spot) return say(source, "Can't tell where you're standing.");
    let kind: ShopKind | null = null;
    let type: ShopType = 'general';
    let job: string | null = null;
    let catalogue: string | null = null;
    let deedPrice = 0;
    let suggested = '';

    // A ready-made shop first: the name, the kind and the price list are already decided.
    const ready = Object.entries(config.templates);
    let pick: string | null = wanted ?? null;
    if (pick && pick !== 'custom' && !config.templates[pick]) return say(source, `No ready-made shop called ${pick}. There's ${ready.map(([id]) => id).join(', ') || 'none'}.`);
    if (!pick && ready.length) {
      pick = await p.ui.menu('New shop', [
        ...ready.map(([id, t]) => ({ label: t.label, description: `${t.kind === 'ministry' ? 'Ministry-stocked' : t.kind === 'trade' ? `Trade, run by ${t.job}` : 'Deed'}${t.type === 'general' ? '' : `, ${t.type}`}`, value: id })),
        { label: 'Something else', description: 'Pick the kind, the type and the price list yourself', value: 'custom' },
      ], 'Stand at the counter first');
      if (!pick) return;
    }
    const tpl = pick && pick !== 'custom' ? config.templates[pick] : undefined;
    if (tpl) {
      if (tpl.kind === 'trade' && !sb.jobs.get(tpl.job!)) return say(source, `${tpl.label} is run by the job ${tpl.job}, which isn't in jobs.json.`);
      kind = tpl.kind; type = tpl.type; job = tpl.job ?? null; catalogue = tpl.catalogue ?? null; deedPrice = tpl.deedPrice ?? 0; suggested = tpl.label;
    } else {
      kind = await p.ui.menu('New shop', [
        { label: 'Ministry-stocked', description: 'Staff set the shelves, stock never runs out', value: 'ministry' },
        { label: 'Trade', description: 'Run by a job from jobs.json', value: 'trade' },
        { label: 'Deed', description: 'Empty premises a player can buy', value: 'deed' },
      ], 'Stand at the counter first') as ShopKind | null;
      if (!kind) return;
      const lists = Object.entries(config.catalogues).map(([id, c]) => ({ label: c.label, description: `${Object.keys(c.items).length} items`, value: id }));
      if (kind === 'ministry') {
        const list = await p.ui.menu('Stock it from', [...lists, { label: 'Empty shelves', description: 'Add lines yourself in the back room', value: '-' }]);
        if (!list) return;
        if (list !== '-') { catalogue = list; suggested = config.catalogues[list]!.label; }
      } else if (kind === 'trade') {
        const j = await p.ui.menu('Which job runs it?', Object.entries(sb.jobs.all()).filter(([id]) => id !== sb.jobs.default).map(([id, d]) => ({ label: d.label, description: id, value: id })));
        if (!j) return;
        job = j;
        suggested = sb.jobs.get(j)?.label ?? j;
      } else {
        const typed = await p.ui.input('Deed price', 'What the deed costs', formatCoins(config.defaultDeedPrice, 'short'));
        if (typed === null) return;
        const k = typed.trim() ? parseCoins(typed) : config.defaultDeedPrice;
        if (k === null || k < 0) return say(source, 'That is not an amount.');
        deedPrice = k;
      }
      const t = await p.ui.menu('What is it for?', TYPE_MENU) as ShopType | null;
      if (!t) return;
      type = t;
      if (kind !== 'ministry' && config.wholesale > 0) {
        const list = await p.ui.menu('Who supplies it?', [
          { label: 'Nobody', description: 'Its staff bring everything in themselves', value: '-' },
          ...lists.map((l) => ({ ...l, description: `${l.description}, ordered in at ${Math.round(config.wholesale * 100)}% of the list price` })),
        ]);
        if (!list) return;
        if (list !== '-') catalogue = list;
      }
    }
    const label = ((await p.ui.input('Name over the door', 'Shop name', suggested || 'Dervish and Banges')) ?? '').trim().slice(0, 64) || suggested;
    if (!label) return;
    const s: Shop = { id: slug(label), label, kind, type, job, catalogue, deedPrice, spot, reach: config.reach, fromConfig: false, state: emptyState() };
    await store.place(s, nameOf(p));
    shops.set(s.id, s);
    seed(s);
    reEye(s);
    say(source, `Opened ${describe(s)}`);
  }

  sb.commands.register('shopadmin', { help: 'shops.cmd.shopadmin', permission: 'admin.shops' }, async (p, args, source) => {
    const [sub, id, ...rest] = args;
    const s = id ? shops.get(id) : undefined;
    const need = () => { say(source, id ? `No shop called ${id}. Try /shopadmin list.` : `Which shop? /shopadmin ${sub} <id>`); };
    const placedOnly = () => { say(source, `${s!.id} lives in config/shops.json; change it there.`); };
    switch (sub) {
      case 'create': if (!p) return say(source, 'Play a character first.'); return create(p, source, id);
      case 'type': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        const t = rest[0] as ShopType;
        if (!SHOP_TYPES.includes(t)) return say(source, `/shopadmin type ${s.id} <${SHOP_TYPES.join(' | ')}>`);
        s.type = t;
        await store.place(s, p ? nameOf(p) : 'console');
        refresh(s);
        return say(source, `${s.label} is now a ${t} shop.`);
      }
      case 'supplier': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        if (s.kind === 'ministry') return say(source, `${s.label} is Ministry-stocked: its shelves never run out. Use /shopadmin restock ${s.id} to add lines from a price list.`);
        const list = rest[0];
        if (!list || (list !== 'none' && !config.catalogues[list])) return say(source, `/shopadmin supplier ${s.id} <${Object.keys(config.catalogues).join(' | ')} | none>`);
        s.catalogue = list === 'none' ? null : list;
        await store.place(s, p ? nameOf(p) : 'console');
        refresh(s);
        return say(source, s.catalogue ? `${s.label} now orders from ${config.catalogues[s.catalogue]!.label}.` : `${s.label} has no supplier now.`);
      }
      case 'restock': {
        if (!s) return need();
        if (s.kind !== 'ministry') return say(source, `${s.label} isn't Ministry-stocked: its staff order from the back room.`);
        const list = rest[0] ?? s.catalogue;
        if (!list || !config.catalogues[list]) return say(source, `/shopadmin restock ${s.id} <${Object.keys(config.catalogues).join(' | ')}>`);
        const before = s.catalogue;
        s.catalogue = list;
        const added = restock(s);
        if (s.fromConfig) s.catalogue = before; else await store.place(s, p ? nameOf(p) : 'console');
        save(s);
        return say(source, added ? `Added ${added} line${added === 1 ? '' : 's'} from ${config.catalogues[list]!.label} to ${s.label}. Prices already on the shelves were left alone.` : `${s.label} already has everything on that list.`);
      }
      case 'list': {
        if (!shops.size) return say(source, 'No shops yet. Stand at a counter and use /shopadmin create.');
        for (const x of shops.values()) say(source, describe(x));
        return;
      }
      case 'open': if (!s) return need(); if (!p) return say(source, 'Play a character first.'); await openFor(p, s, s.kind === 'ministry' ? 'shelves' : 'stock', true); return;
      case 'move': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        const spot = p ? hereOf(p) : null;
        if (!spot) return say(source, "Can't tell where you're standing.");
        s.spot = spot;
        await store.place(s, p ? nameOf(p) : 'console');
        reEye(s);
        return say(source, `${s.id} moved here.`);
      }
      case 'rename': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        const label = rest.join(' ').trim().slice(0, 64);
        if (!label) return say(source, '/shopadmin rename <id> <name>');
        s.label = label;
        await store.place(s, p ? nameOf(p) : 'console');
        return say(source, `${s.id} is now ${label}.`);
      }
      case 'price': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        if (s.kind !== 'deed') return say(source, `${s.id} isn't a deed shop.`);
        const k = parseCoins(rest.join(' '));
        if (k === null || k < 0) return say(source, '/shopadmin price <id> <amount>');
        s.deedPrice = k;
        await store.place(s, p ? nameOf(p) : 'console');
        return say(source, `${s.id}'s deed now costs ${formatCoins(k, 'short')}.`);
      }
      case 'reach': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        const cm = Number(rest[0]);
        if (!(cm >= 50 && cm <= 5000)) return say(source, '/shopadmin reach <id> <50-5000 cm>');
        s.reach = cm;
        await store.place(s, p ? nameOf(p) : 'console');
        reEye(s);
        return say(source, `${s.id} reaches ${cm} cm from the counter.`);
      }
      case 'setowner': {
        if (!s) return need();
        if (s.kind !== 'deed') return say(source, `${s.id} isn't a deed shop.`);
        const t = sb.findPlayer(rest[0]);
        if (!t) return say(source, 'Nobody by that id is playing.');
        if (dealing.has(s.id)) return say(source, `${s.label} has a deed offer waiting for an answer. Try again in a moment.`);
        const takings = takeTill(s);
        setOwner(s, { citizenId: t.citizenId, name: nameOf(t) });
        await payOut(takings);
        t.notify(tr(t, 'deedReceived', { shop: s.label }), 'success');
        return say(source, `${nameOf(t)} now holds the deed to ${s.label}.`);
      }
      case 'evict': {
        if (!s) return need();
        if (s.kind !== 'deed' || !s.state.owner) return say(source, `${s.id} has no Proprietor.`);
        if (dealing.has(s.id)) return say(source, `${s.label} has a deed offer waiting for an answer. Try again in a moment.`);
        const who = s.state.ownerName;
        const takings = takeTill(s);
        const refund = { citizenId: s.state.owner, amount: s.deedPrice, label: s.label };
        setOwner(s, null);
        await payOut(takings);
        await payOut(refund, 'shops.ledger.deedBack');
        return say(source, `${who} was paid the till and the full deed price back. ${s.label} is for sale again (its shelves were cleared).`);
      }
      case 'remove': {
        if (!s) return need();
        if (s.fromConfig) return placedOnly();
        if (s.state.owner) return say(source, `${s.label} still has a Proprietor. /shopadmin evict ${s.id} first.`);
        await store.unplace(s.id);
        shops.delete(s.id);
        reEye(null, s.id);
        return say(source, `${s.label} is gone.`);
      }
      default:
        return say(source, '/shopadmin create [ready-made] | list | open <id> | move <id> | rename <id> <name> | type <id> <type> | supplier <id> <list> | restock <id> [list] | price <id> <amount> | reach <id> <cm> | setowner <id> <player> | evict <id> | remove <id>');
    }
  });

  /* ---------------- the export ---------------- */

  const api: SpellBoxShopsApi = {
    list: () => [...shops.values()].map(info),
    get: (id) => { const s = shops.get(id); return s ? info(s) : undefined; },
    rankOf: (player, id) => { const s = shops.get(id); const p = sb.getPlayer(player.source); return s && p ? rankOf(p, s) : -1; },
    open: async (player, id, tab) => {
      const s = shops.get(id);
      const p = sb.getPlayer(player.source);
      if (!s || !p) return { ok: false, reason: 'no such shop or player' };
      return openFor(p, s, tab, true);
    },
    addStock: (id, name, n, at) => {
      const s = shops.get(id);
      if (!s || !def(name) || !Number.isInteger(n) || n <= 0) return false;
      let line = s.state.stock.find((l) => l.item === name);
      if (!line) {
        if (s.state.stock.length >= config.maxListings || (s.kind === 'ministry' && !(at && at > 0))) return false;
        line = { item: name, count: s.kind === 'ministry' ? null : 0, price: 0 };
        s.state.stock.push(line);
      }
      if (line.count !== null) line.count += n;
      if (at !== undefined && Number.isInteger(at) && at >= 0 && at <= config.maxPrice) line.price = at;
      save(s);
      return true;
    },
    removeStock: (id, name, n) => {
      const s = shops.get(id);
      const line = s?.state.stock.find((l) => l.item === name);
      if (!s || !line || line.count === null || !(n > 0)) return 0;
      const took = Math.min(Math.floor(n), line.count);
      line.count -= took;
      save(s);
      return took;
    },
    setPrice: (id, name, at) => {
      const s = shops.get(id);
      const line = s?.state.stock.find((l) => l.item === name);
      if (!s || !line || !Number.isInteger(at) || at < 0 || at > config.maxPrice) return false;
      line.price = at;
      save(s);
      return true;
    },
    payTill: (id, amount, reason) => {
      const s = shops.get(id);
      if (!s || s.kind === 'ministry' || !Number.isInteger(amount) || s.state.till + amount < 0) return false;
      s.state.till += amount;
      ledger(s, amount >= 0 ? 'deposit' : 'withdraw', amount, String(reason).slice(0, 200), 'Server');
      save(s);
      return true;
    },
    canBuy: (check) => { checks.push(check); },
    priceModifier: (m) => { modifiers.push(m); },
    addCatalogue: (id, extra) => {
      if (typeof id !== 'string' || !ID.test(id) || !extra || typeof extra.label !== 'string' || !extra.label.trim() || !extra.items || typeof extra.items !== 'object') return 0;
      const list = config.catalogues[id] ?? (config.catalogues[id] = { label: extra.label.trim().slice(0, 60), items: {} });
      let added = 0;
      for (const [item, price] of Object.entries(extra.items)) {
        const knuts = parseCoins(price);
        // What the owner priced in config/shops.json stays as they wrote it.
        if (Object.hasOwn(list.items, item) || !def(item) || knuts === null || knuts <= 0 || knuts > config.maxPrice) continue;
        list.items[item] = knuts;
        added++;
      }
      if (added) lists.delete(id);
      const tpl = extra.template;
      if (tpl && typeof tpl.label === 'string' && tpl.label.trim() && !config.templates[id]) {
        config.templates[id] = { label: tpl.label.trim().slice(0, 60), kind: tpl.kind ?? 'ministry', type: tpl.type ?? 'general', catalogue: id };
      }
      // A Ministry shop that has never been opened fills from the list by itself; one that has is
      // left as its staff arranged it (/shopadmin restock brings the new lines in).
      return added;
    },
  };

  return { api, config, hookEye, flush: () => store.flush() };
}

export type { Listing, StaffMember };
