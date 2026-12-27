import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';
import { CLOTHING_CATALOGUES } from './clothing.js';
import { CONSUMABLES, type ConsumableDef } from './items.js';

export type ShopKind = 'ministry' | 'trade' | 'deed';
export const SHOP_KINDS: readonly ShopKind[] = ['ministry', 'trade', 'deed'];

/** What a shop is for. It picks the look of the counter and how the shelves are sorted; any shop can sell anything. */
export type ShopType = 'general' | 'clothing' | 'food';
export const SHOP_TYPES: readonly ShopType[] = ['general', 'clothing', 'food'];

export interface Spot { area: string; x: number; y: number; z: number }

/**
 * A price list: what a Ministry shop's shelves start with, and what a trade or deed shop can order
 * in from its supplier. Prices in Knuts (config takes "7s", "1g 2s" or Galleons). A key is an item
 * name, or a GearID (Head_020) for clothing.
 */
export interface Catalogue {
  label: string;
  items: Record<string, number>;
}

/** A shop written into config/shops.json instead of being placed in game. */
export interface ConfigShop {
  id: string;
  label: string;
  kind: ShopKind;
  type: ShopType;
  spot: Spot;
  reach?: number;
  /** Ministry shops: the price list its shelves start with. Trade and deed shops: the supplier they order from. */
  catalogue?: string;
  /** Trade shops: the job (jobs.json) that runs it. */
  job?: string;
  /** Deed shops: what the deed costs, in Knuts. */
  deedPrice?: number;
}

/** A ready-made shop staff can put up with /shopadmin create: everything but where it stands. */
export interface Template {
  label: string;
  kind: ShopKind;
  type: ShopType;
  catalogue?: string;
  job?: string;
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
  /**
   * Keep the price lists, ready-made shops and food effects that come with sb-shops even when
   * config/shops.json doesn't list them, so an update can bring new ones. Yours win by name.
   */
  shipped: boolean;
  /** What a trade or deed shop pays its supplier, as a share of the list price (0.6 is 60%). 0 turns ordering off. */
  wholesale: number;
  clothing: {
    /** Let customers try clothes on at the counter (drawn on them while they browse, gone when they leave). */
    tryOn: boolean;
    /** Something bought while it was being tried on is put on straight away (needs sb-inventory). */
    wearBought: boolean;
  };
  consumables: {
    /** sb-shops makes its food and drink usable from the satchel. false leaves that to another resource. */
    enabled: boolean;
    items: Record<string, ConsumableDef>;
  };
  catalogues: Record<string, Catalogue>;
  templates: Record<string, Template>;
  shops: ConfigShop[];
}

export const ID = /^[a-z0-9_-]{1,40}$/;
/** A catalogue key that names clothing by the game's GearID rather than by item. */
export const GEAR_KEY = /^(Head|Face|Neck|Hand|Back|Outfit)_[A-Za-z0-9_]{1,80}$/;

const CATALOGUES = {
  honeydukes: {
    label: 'Honeydukes',
    items: {
      chocolate_frog: '7s', every_flavour_beans: '5s', pepper_imp: '3s', acid_pop: '2s 10k', sugar_quill: '2s', liquorice_wand: '1s 15k',
      fizzing_whizzbee: '3s 10k', droobles_gum: '2s', peppermint_toad: '2s 15k', chocoball: '3s 15k', cauldron_cake: '4s', pumpkin_pasty: '3s',
    },
  },
  three_broomsticks: {
    label: 'The Three Broomsticks',
    items: {
      butterbeer: '2s', pumpkin_juice: '1s', gillywater: '1s 15k', cherry_soda: '2s 10k', hot_chocolate: '1s 20k', mulled_mead: '4s', firewhisky: '7s',
      beef_stew: '6s', shepherds_pie: '7s', pumpkin_pasty: '3s 10k', treacle_tart: '4s',
    },
  },
  hogs_head: {
    label: "The Hog's Head",
    items: { butterbeer: '1s 20k', gillywater: '1s 10k', mulled_mead: '3s 15k', firewhisky: '6s', beef_stew: '4s 15k', bread_and_cheese: '2s' },
  },
  hogwarts_kitchens: {
    label: 'The Hogwarts Kitchens',
    items: {
      pumpkin_juice: '15k', tea: '10k', hot_chocolate: '20k', bread_and_cheese: '20k', pumpkin_pasty: '1s', cauldron_cake: '1s 10k',
      treacle_tart: '1s 15k', beef_stew: '2s', shepherds_pie: '2s 10k',
    },
  },
  scrivenshaft: {
    label: "Scrivenshaft's Quill Shop",
    items: { quill: '4s', parchment: '9k', ink_bottle: '6s' },
  },
  apothecary: {
    label: 'J. Pippin\'s Potions',
    items: { wiggenweld_potion: '1g 5s', edurus_potion: '2g', maxima_potion: '2g 8s' },
  },
  ...CLOTHING_CATALOGUES,
};

const TEMPLATES = {
  gladrags: { label: 'Gladrags Wizardwear', kind: 'ministry', type: 'clothing', catalogue: 'gladrags' },
  malkins: { label: "Madam Malkin's Robes for All Occasions", kind: 'ministry', type: 'clothing', catalogue: 'malkins' },
  second_hand_robes: { label: 'Second-Hand Robes', kind: 'ministry', type: 'clothing', catalogue: 'second_hand_robes' },
  three_broomsticks: { label: 'The Three Broomsticks', kind: 'ministry', type: 'food', catalogue: 'three_broomsticks' },
  hogs_head: { label: "The Hog's Head", kind: 'ministry', type: 'food', catalogue: 'hogs_head' },
  honeydukes: { label: 'Honeydukes', kind: 'ministry', type: 'food', catalogue: 'honeydukes' },
  hogwarts_kitchens: { label: 'The Hogwarts Kitchens', kind: 'ministry', type: 'food', catalogue: 'hogwarts_kitchens' },
  scrivenshaft: { label: "Scrivenshaft's Quill Shop", kind: 'ministry', type: 'general', catalogue: 'scrivenshaft' },
  apothecary: { label: "J. Pippin's Potions", kind: 'ministry', type: 'general', catalogue: 'apothecary' },
};

/** What a fresh server gets. The shops themselves are put up in game with /shopadmin. */
export const DEFAULTS = {
  levy: 0.05,
  deedRefund: 0.5,
  maxDeeds: 1,
  reach: 300,
  maxPrice: '10000g',
  maxListings: 80,
  defaultDeedPrice: '500g',
  shipped: true,
  wholesale: 0.6,
  clothing: { tryOn: true, wearBought: true },
  consumables: { enabled: true, items: CONSUMABLES },
  catalogues: CATALOGUES,
  templates: TEMPLATES,
  shops: [],
};

const fail = (path: (string | number)[], message: string) => ({ success: false as const, error: { issues: [{ path, message }] } });
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const shopsSchema: ConfigSchema<ShopsConfig> = {
  safeParse(raw) {
    const given = (isObject(raw) ? raw : {}) as Record<string, any>;
    const r = { ...DEFAULTS, ...given } as Record<string, any>;
    const num = (k: string, min: number, max: number) => typeof r[k] === 'number' && r[k] >= min && r[k] <= max;
    if (!num('levy', 0, 0.5)) return fail(['levy'], 'should be between 0 and 0.5 (0.05 is 5%)');
    if (!num('deedRefund', 0, 1)) return fail(['deedRefund'], 'should be between 0 and 1 (0.5 is half back)');
    if (!num('maxDeeds', 0, 50) || !Number.isInteger(r.maxDeeds)) return fail(['maxDeeds'], 'should be a whole number from 0 to 50');
    if (!num('reach', 50, 5000)) return fail(['reach'], 'should be between 50 and 5000 (cm)');
    if (!num('maxListings', 1, 200) || !Number.isInteger(r.maxListings)) return fail(['maxListings'], 'should be a whole number from 1 to 200');
    if (!num('wholesale', 0, 1)) return fail(['wholesale'], 'should be between 0 and 1 (0.6 is 60% of the list price, 0 turns ordering off)');
    if (typeof r.shipped !== 'boolean') return fail(['shipped'], 'should be true or false');
    const maxPrice = parseCoins(r.maxPrice);
    if (maxPrice === null || maxPrice <= 0) return fail(['maxPrice'], 'should be an amount like "10000g"');
    const defaultDeedPrice = parseCoins(r.defaultDeedPrice);
    if (defaultDeedPrice === null || defaultDeedPrice < 0) return fail(['defaultDeedPrice'], 'should be an amount like "500g"');

    // What ships with sb-shops sits underneath the owner's own lists, so an update can add a price
    // list or a ready-made shop without anyone's file being rewritten. Theirs win by name.
    const under = <T>(shipped: Record<string, T>, own: unknown): unknown => (r.shipped && isObject(own) ? { ...shipped, ...own } : own);

    if (!isObject(r.clothing)) return fail(['clothing'], 'should be { "tryOn": true, "wearBought": true }');
    const clothing = { ...DEFAULTS.clothing, ...r.clothing };
    for (const k of ['tryOn', 'wearBought'] as const) if (typeof clothing[k] !== 'boolean') return fail(['clothing', k], 'should be true or false');

    if (!isObject(r.consumables)) return fail(['consumables'], 'should be { "enabled": true, "items": { ... } }');
    const enabled = r.consumables.enabled ?? true;
    if (typeof enabled !== 'boolean') return fail(['consumables', 'enabled'], 'should be true or false');
    const rawEffects = under(CONSUMABLES, r.consumables.items ?? {});
    if (!isObject(rawEffects)) return fail(['consumables', 'items'], 'should be { "butterbeer": { "kind": "drink", "heal": 8, "seconds": 3 } }');
    const effects: Record<string, ConsumableDef> = {};
    for (const [item, e] of Object.entries(rawEffects)) {
      // false takes an item off the list: sb-shops leaves it alone.
      if (e === false || e === null) continue;
      if (!isObject(e)) return fail(['consumables', 'items', item], 'should be { "kind": "food", "heal": 5, "seconds": 3 }, or false');
      const kind = e.kind ?? 'food';
      if (!['food', 'drink', 'potion'].includes(kind)) return fail(['consumables', 'items', item, 'kind'], 'should be "food", "drink" or "potion"');
      const heal = e.heal ?? 0;
      if (typeof heal !== 'number' || heal < 0 || heal > 100) return fail(['consumables', 'items', item, 'heal'], 'should be between 0 and 100 (percent of full health)');
      const seconds = e.seconds ?? 3;
      if (typeof seconds !== 'number' || seconds < 0 || seconds > 60) return fail(['consumables', 'items', item, 'seconds'], 'should be between 0 and 60');
      effects[item] = { kind, heal, seconds, ...(e.ofAge === true ? { ofAge: true } : {}) };
    }

    const rawCatalogues = under(CATALOGUES, r.catalogues);
    const catalogues: Record<string, Catalogue> = {};
    if (!isObject(rawCatalogues)) return fail(['catalogues'], 'should be an object of price lists');
    for (const [id, c] of Object.entries(rawCatalogues)) {
      if (!ID.test(id)) return fail(['catalogues', id], 'names use a-z, 0-9, _ and - only');
      if (typeof c?.label !== 'string' || !c.label.trim()) return fail(['catalogues', id, 'label'], 'needs a label');
      if (!isObject(c.items)) return fail(['catalogues', id, 'items'], 'should be { "item": "price" }');
      const items: Record<string, number> = {};
      for (const [item, price] of Object.entries(c.items as Record<string, unknown>)) {
        const k = parseCoins(price as string | number);
        if (k === null || k <= 0) return fail(['catalogues', id, 'items', item], 'should be a price like "7s" or "1g 2s"');
        items[item] = k;
      }
      catalogues[id] = { label: c.label.trim(), items };
    }

    /** The parts a shop in the list and a ready-made one share. */
    const premises = (s: Record<string, any>, path: (string | number)[]): { ok: true; kind: ShopKind; type: ShopType; catalogue?: string; job?: string; deedPrice?: number } | ReturnType<typeof fail> => {
      if (typeof s.label !== 'string' || !s.label.trim()) return fail([...path, 'label'], 'needs a label');
      if (!SHOP_KINDS.includes(s.kind)) return fail([...path, 'kind'], 'should be "ministry", "trade" or "deed"');
      const type: ShopType = s.type ?? 'general';
      if (!SHOP_TYPES.includes(type)) return fail([...path, 'type'], 'should be "general", "clothing" or "food"');
      if (s.catalogue !== undefined && s.catalogue !== null && !catalogues[s.catalogue]) return fail([...path, 'catalogue'], `there's no catalogue called ${s.catalogue}`);
      if (s.kind === 'trade' && typeof s.job !== 'string') return fail([...path, 'job'], 'a trade shop needs the job (from jobs.json) that runs it');
      let deedPrice: number | undefined;
      if (s.kind === 'deed') {
        const k = s.deedPrice === undefined ? defaultDeedPrice : parseCoins(s.deedPrice);
        if (k === null || k < 0) return fail([...path, 'deedPrice'], 'should be an amount like "500g"');
        deedPrice = k;
      }
      return { ok: true, kind: s.kind, type, ...(s.catalogue ? { catalogue: s.catalogue } : {}), ...(s.kind === 'trade' ? { job: s.job } : {}), ...(deedPrice !== undefined ? { deedPrice } : {}) };
    };

    const rawTemplates = under(TEMPLATES, r.templates);
    if (!isObject(rawTemplates)) return fail(['templates'], 'should be an object of ready-made shops');
    const templates: Record<string, Template> = {};
    for (const [id, tpl] of Object.entries(rawTemplates)) {
      if (tpl === false || tpl === null) continue;
      if (!ID.test(id)) return fail(['templates', id], 'names use a-z, 0-9, _ and - only');
      if (!isObject(tpl)) return fail(['templates', id], 'should be { "label", "kind", "type", "catalogue" }, or false');
      // A ready-made shop whose price list the owner took away just isn't offered.
      if (tpl.catalogue && !catalogues[tpl.catalogue] && !(isObject(given.templates) && id in given.templates)) continue;
      const p = premises(tpl, ['templates', id]);
      if (!('ok' in p)) return p;
      const { ok: _ok, ...rest } = p;
      templates[id] = { label: tpl.label.trim(), ...rest };
    }

    if (!Array.isArray(r.shops)) return fail(['shops'], 'should be a list');
    const shops: ConfigShop[] = [];
    const seen = new Set<string>();
    for (const [i, s] of (r.shops as any[]).entries()) {
      if (!s || typeof s.id !== 'string' || !ID.test(s.id)) return fail(['shops', i, 'id'], 'needs an id (a-z, 0-9, _ and -)');
      if (seen.has(s.id)) return fail(['shops', i, 'id'], `${s.id} is listed twice`);
      seen.add(s.id);
      const p = premises(s, ['shops', i]);
      if (!('ok' in p)) return p;
      const sp = s.spot;
      if (!sp || typeof sp.area !== 'string' || ![sp.x, sp.y, sp.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return fail(['shops', i, 'spot'], 'should be { "area": "Overland", "x": 0, "y": 0, "z": 0 } (stand there and use /getloc)');
      if (s.reach !== undefined && !(typeof s.reach === 'number' && s.reach >= 50 && s.reach <= 5000)) return fail(['shops', i, 'reach'], 'should be between 50 and 5000 (cm)');
      const { ok: _ok, ...rest } = p;
      shops.push({ id: s.id, label: s.label.trim(), ...rest, spot: { area: sp.area || 'Overland', x: sp.x, y: sp.y, z: sp.z }, ...(s.reach !== undefined ? { reach: s.reach } : {}) });
    }
    return {
      success: true,
      data: {
        levy: r.levy, deedRefund: r.deedRefund, maxDeeds: r.maxDeeds, reach: r.reach, maxPrice, maxListings: r.maxListings, defaultDeedPrice,
        shipped: r.shipped, wholesale: r.wholesale, clothing, consumables: { enabled, items: effects }, catalogues, templates, shops,
      },
    };
  },
};
