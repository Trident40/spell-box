import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

export type ShopKind = 'ministry' | 'trade' | 'deed';
export const SHOP_KINDS: readonly ShopKind[] = ['ministry', 'trade', 'deed'];

export interface Spot { area: string; x: number; y: number; z: number }

/** A price list staff can stock a shop from. Prices in Knuts (config takes "7s", "1g 2s" or Galleons). */
export interface Catalogue {
  label: string;
  items: Record<string, number>;
}

/** A shop written into config/shops.json instead of being placed in game. */
export interface ConfigShop {
  id: string;
  label: string;
  kind: ShopKind;
  spot: Spot;
  reach?: number;
  /** Ministry shops: the price list its shelves start with. */
  catalogue?: string;
  /** Trade shops: the job (jobs.json) that runs it. */
  job?: string;
  /** Deed shops: what the deed costs, in Knuts. */
  deedPrice?: number;
}

export interface ShopsConfig {
  /** The Ministry's cut of every sale in a trade or deed shop, 0 to 0.5 (0.05 is 5%). 0 turns it off. */
  levy: number;
  /** How much of the deed price the Ministry pays back when a Proprietor sells up, 0 to 1. */
  deedRefund: number;
  /** How many deeds one character may hold at once. */
  maxDeeds: number;
  /** How close to the counter you have to stand, in cm, unless a shop says otherwise. */
  reach: number;
  /** The most one listing on a shelf can cost, in Knuts. */
  maxPrice: number;
  /** How many lines a shop keeps on its shelves (and on its "we buy" list). */
  maxListings: number;
  /** What a new deed costs when staff don't say, in Knuts. */
  defaultDeedPrice: number;
  catalogues: Record<string, Catalogue>;
  shops: ConfigShop[];
}

export const ID = /^[a-z0-9_-]{1,40}$/;

/** What a fresh server gets. The shops themselves are put up in game with /shopadmin. */
export const DEFAULTS = {
  levy: 0.05,
  deedRefund: 0.5,
  maxDeeds: 1,
  reach: 300,
  maxPrice: '10000g',
  maxListings: 40,
  defaultDeedPrice: '500g',
  catalogues: {
    honeydukes: {
      label: 'Honeydukes',
      items: { chocolate_frog: '7s', every_flavour_beans: '5s', pepper_imp: '3s', acid_pop: '2s 10k' },
    },
    three_broomsticks: {
      label: 'The Three Broomsticks',
      items: { butterbeer: '2s', pumpkin_juice: '1s', gillywater: '1s 15k' },
    },
    scrivenshaft: {
      label: "Scrivenshaft's Quill Shop",
      items: { quill: '4s', parchment: '9k', ink_bottle: '6s' },
    },
    apothecary: {
      label: 'J. Pippin\'s Potions',
      items: { wiggenweld_potion: '1g 5s', edurus_potion: '2g', maxima_potion: '2g 8s' },
    },
  },
  shops: [],
};

const fail = (path: (string | number)[], message: string) => ({ success: false as const, error: { issues: [{ path, message }] } });

export const shopsSchema: ConfigSchema<ShopsConfig> = {
  safeParse(raw) {
    const r = { ...DEFAULTS, ...((raw ?? {}) as Record<string, unknown>) } as Record<string, any>;
    const num = (k: string, min: number, max: number) => typeof r[k] === 'number' && r[k] >= min && r[k] <= max;
    if (!num('levy', 0, 0.5)) return fail(['levy'], 'should be between 0 and 0.5 (0.05 is 5%)');
    if (!num('deedRefund', 0, 1)) return fail(['deedRefund'], 'should be between 0 and 1 (0.5 is half back)');
    if (!num('maxDeeds', 0, 50) || !Number.isInteger(r.maxDeeds)) return fail(['maxDeeds'], 'should be a whole number from 0 to 50');
    if (!num('reach', 50, 5000)) return fail(['reach'], 'should be between 50 and 5000 (cm)');
    if (!num('maxListings', 1, 200) || !Number.isInteger(r.maxListings)) return fail(['maxListings'], 'should be a whole number from 1 to 200');
    const maxPrice = parseCoins(r.maxPrice);
    if (maxPrice === null || maxPrice <= 0) return fail(['maxPrice'], 'should be an amount like "10000g"');
    const defaultDeedPrice = parseCoins(r.defaultDeedPrice);
    if (defaultDeedPrice === null || defaultDeedPrice < 0) return fail(['defaultDeedPrice'], 'should be an amount like "500g"');

    const catalogues: Record<string, Catalogue> = {};
    if (typeof r.catalogues !== 'object' || r.catalogues === null || Array.isArray(r.catalogues)) return fail(['catalogues'], 'should be an object of price lists');
    for (const [id, c] of Object.entries(r.catalogues as Record<string, any>)) {
      if (!ID.test(id)) return fail(['catalogues', id], 'names use a-z, 0-9, _ and - only');
      if (typeof c?.label !== 'string' || !c.label.trim()) return fail(['catalogues', id, 'label'], 'needs a label');
      if (typeof c.items !== 'object' || c.items === null) return fail(['catalogues', id, 'items'], 'should be { "item": "price" }');
      const items: Record<string, number> = {};
      for (const [item, price] of Object.entries(c.items as Record<string, unknown>)) {
        const k = parseCoins(price as string | number);
        if (k === null || k <= 0) return fail(['catalogues', id, 'items', item], 'should be a price like "7s" or "1g 2s"');
        items[item] = k;
      }
      catalogues[id] = { label: c.label.trim(), items };
    }

    if (!Array.isArray(r.shops)) return fail(['shops'], 'should be a list');
    const shops: ConfigShop[] = [];
    const seen = new Set<string>();
    for (const [i, s] of (r.shops as any[]).entries()) {
      if (!s || typeof s.id !== 'string' || !ID.test(s.id)) return fail(['shops', i, 'id'], 'needs an id (a-z, 0-9, _ and -)');
      if (seen.has(s.id)) return fail(['shops', i, 'id'], `${s.id} is listed twice`);
      seen.add(s.id);
      if (typeof s.label !== 'string' || !s.label.trim()) return fail(['shops', i, 'label'], 'needs a label');
      if (!SHOP_KINDS.includes(s.kind)) return fail(['shops', i, 'kind'], 'should be "ministry", "trade" or "deed"');
      const sp = s.spot;
      if (!sp || typeof sp.area !== 'string' || ![sp.x, sp.y, sp.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return fail(['shops', i, 'spot'], 'should be { "area": "Overland", "x": 0, "y": 0, "z": 0 } (stand there and use /getloc)');
      if (s.reach !== undefined && !(typeof s.reach === 'number' && s.reach >= 50 && s.reach <= 5000)) return fail(['shops', i, 'reach'], 'should be between 50 and 5000 (cm)');
      if (s.kind === 'ministry' && s.catalogue !== undefined && !catalogues[s.catalogue]) return fail(['shops', i, 'catalogue'], `there's no catalogue called ${s.catalogue}`);
      if (s.kind === 'trade' && typeof s.job !== 'string') return fail(['shops', i, 'job'], 'a trade shop needs the job (from jobs.json) that runs it');
      let deedPrice: number | undefined;
      if (s.kind === 'deed') {
        const k = s.deedPrice === undefined ? defaultDeedPrice : parseCoins(s.deedPrice);
        if (k === null || k < 0) return fail(['shops', i, 'deedPrice'], 'should be an amount like "500g"');
        deedPrice = k;
      }
      shops.push({
        id: s.id, label: s.label.trim(), kind: s.kind, spot: { area: sp.area || 'Overland', x: sp.x, y: sp.y, z: sp.z },
        ...(s.reach !== undefined ? { reach: s.reach } : {}),
        ...(s.kind === 'ministry' && s.catalogue ? { catalogue: s.catalogue } : {}),
        ...(s.kind === 'trade' ? { job: s.job } : {}),
        ...(deedPrice !== undefined ? { deedPrice } : {}),
      });
    }
    return {
      success: true,
      data: { levy: r.levy, deedRefund: r.deedRefund, maxDeeds: r.maxDeeds, reach: r.reach, maxPrice, maxListings: r.maxListings, defaultDeedPrice, catalogues, shops },
    };
  },
};
