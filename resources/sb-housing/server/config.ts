import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

export interface Spot { area: string; x: number; y: number; z: number; yaw?: number }

/** A home written into config/housing.json instead of being put up in game with /homeadmin. */
export interface ConfigHome {
  id: string;
  label: string;
  /** The front door, from the street. */
  spot: Spot;
  reach?: number;
  /** What it costs to buy, in Knuts. 0: not for sale. */
  price: number;
  /** What it costs to rent for one payment period, in Knuts. 0: not to let. */
  rent: number;
  /** One of the game's own doors (its persistent id, actor name or asset path), held locked and unlocked for real. */
  door?: string;
  /** Where "Go inside" puts you, for a home whose inside isn't behind a door of the game's. */
  inside?: Spot;
  /** A virtual world for the inside, so several homes can share one set of rooms without meeting each other. */
  world?: number;
  /** Where the storage chest stands. Without one it is opened from just inside the door. */
  chest?: Spot;
  chestSlots?: number;
}

export interface HousingConfig {
  /** How close to the door you have to stand, in cm, unless a home says otherwise. */
  reach: number;
  /** How many homes one character may hold at once (bought, mortgaged or rented). */
  maxHomes: number;
  /** How many keys a home can have out at once. */
  maxKeys: number;
  /** Only those who've left Hogwarts may buy or rent. */
  graduatesOnly: boolean;
  /** Hours of real time between payments (rent and mortgage instalments). 168 is a week. */
  paymentHours: number;
  /** Missed payments (still unpaid) that only bring a warning. The one after that loses the home. */
  warnings: number;
  mortgage: {
    enabled: boolean;
    /** The share of the price paid on the day, 0 to 0.9 (0.2 is a fifth). */
    deposit: number;
    /** What the goblins add to the rest, 0 to 2 (0.1 is 10% on top). */
    interest: number;
    /** How many instalments the rest is paid in. */
    instalments: number;
  };
  /** How much of what was paid towards a home the Ministry gives back when its owner sells up, 0 to 1. */
  sellBack: number;
  /** Owners can hand the deed on to another character for a price they agree. */
  allowTransfer: boolean;
  /** A home nobody lives in can be walked into, so buyers can look around. */
  viewings: boolean;
  /** Whoever stands at the door can see who lives there. */
  showResident: boolean;
  /** Alohomora (and the game's lockpicking) works on a home's real door. The owner hears about it. */
  alohomora: boolean;
  /** Jobs that may force a locked door while on duty (sb-auror's Aurors, out of the box). */
  forceEntry: { jobs: string[]; minGrade: number };
  chest: {
    enabled: boolean;
    slots: number;
    /** Grams; 0 is no limit. */
    maxWeight: number;
    /** Keyholders can open it too, not just whoever lives there. */
    keysOpen: boolean;
    /** Days (real time) someone who lost a home can still collect what was in its chest. */
    keepDays: number;
  };
  /** Virtual worlds for homes put up in game with a private inside are numbered from here. */
  worldBase: number;
  /** Who the owls about rent and mortgages come from. */
  letterFrom: string;
  /** What a home in the list below costs when it doesn't say. */
  defaultPrice: number;
  defaultRent: number;
  homes: ConfigHome[];
}

export const ID = /^[a-z0-9_-]{1,32}$/;

/** What a fresh server gets. The homes themselves are put up in game with /homeadmin. */
export const DEFAULTS = {
  reach: 300,
  maxHomes: 1,
  maxKeys: 6,
  graduatesOnly: true,
  paymentHours: 168,
  warnings: 2,
  mortgage: { enabled: true, deposit: 0.2, interest: 0.1, instalments: 8 },
  sellBack: 0.5,
  allowTransfer: true,
  viewings: true,
  showResident: true,
  alohomora: false,
  forceEntry: { jobs: ['auror'], minGrade: 0 },
  chest: { enabled: true, slots: 40, maxWeight: 0, keysOpen: true, keepDays: 7 },
  worldBase: 5200,
  letterFrom: 'Gringotts Wizarding Bank',
  defaultPrice: '400g',
  defaultRent: '12g',
  homes: [],
};

const fail = (path: (string | number)[], message: string) => ({ success: false as const, error: { issues: [{ path, message }] } });
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const share = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max;

export function readSpot(sp: unknown): Spot | null {
  if (!isObject(sp) || ![sp.x, sp.y, sp.z].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  if (sp.area !== undefined && typeof sp.area !== 'string') return null;
  if (sp.yaw !== undefined && !(typeof sp.yaw === 'number' && Number.isFinite(sp.yaw))) return null;
  return { area: sp.area || 'Overland', x: sp.x, y: sp.y, z: sp.z, ...(sp.yaw !== undefined ? { yaw: sp.yaw } : {}) };
}
const SPOT_HINT = 'should be { "area": "Overland", "x": 0, "y": 0, "z": 0 } (stand there and use /getloc)';

export const housingSchema: ConfigSchema<HousingConfig> = {
  safeParse(raw) {
    const given = (isObject(raw) ? raw : {}) as Record<string, any>;
    const r = { ...DEFAULTS, ...given } as Record<string, any>;
    if (!share(r.reach, 50, 5000)) return fail(['reach'], 'should be between 50 and 5000 (cm)');
    if (!whole(r.maxHomes, 0, 20)) return fail(['maxHomes'], 'should be a whole number from 0 to 20');
    if (!whole(r.maxKeys, 0, 30)) return fail(['maxKeys'], 'should be a whole number from 0 to 30');
    if (!share(r.paymentHours, 0.01, 24 * 90)) return fail(['paymentHours'], 'should be between 0.01 and 2160 (hours; 168 is a week)');
    if (!whole(r.warnings, 0, 20)) return fail(['warnings'], 'should be a whole number from 0 to 20');
    if (!share(r.sellBack, 0, 1)) return fail(['sellBack'], 'should be between 0 and 1 (0.5 is half back)');
    if (!whole(r.worldBase, 1, 1_000_000)) return fail(['worldBase'], 'should be a whole number from 1 to 1000000');
    for (const k of ['graduatesOnly', 'allowTransfer', 'viewings', 'showResident', 'alohomora'] as const) {
      if (typeof r[k] !== 'boolean') return fail([k], 'should be true or false');
    }
    if (typeof r.letterFrom !== 'string' || !r.letterFrom.trim() || r.letterFrom.length > 60) return fail(['letterFrom'], 'should be a name of up to 60 letters');

    if (!isObject(r.mortgage)) return fail(['mortgage'], 'should be { "enabled": true, "deposit": 0.2, "interest": 0.1, "instalments": 8 }');
    const mortgage = { ...DEFAULTS.mortgage, ...r.mortgage };
    if (typeof mortgage.enabled !== 'boolean') return fail(['mortgage', 'enabled'], 'should be true or false');
    if (!share(mortgage.deposit, 0, 0.9)) return fail(['mortgage', 'deposit'], 'should be between 0 and 0.9 (0.2 is a fifth of the price)');
    if (!share(mortgage.interest, 0, 2)) return fail(['mortgage', 'interest'], 'should be between 0 and 2 (0.1 adds 10%)');
    if (!whole(mortgage.instalments, 1, 520)) return fail(['mortgage', 'instalments'], 'should be a whole number from 1 to 520');

    if (!isObject(r.forceEntry)) return fail(['forceEntry'], 'should be { "jobs": ["auror"], "minGrade": 0 }');
    const forceEntry = { ...DEFAULTS.forceEntry, ...r.forceEntry };
    if (!Array.isArray(forceEntry.jobs) || forceEntry.jobs.some((j: unknown) => typeof j !== 'string')) return fail(['forceEntry', 'jobs'], 'should be a list of job names (empty turns it off)');
    if (!whole(forceEntry.minGrade, 0, 100)) return fail(['forceEntry', 'minGrade'], 'should be a whole number, 0 or more');

    if (!isObject(r.chest)) return fail(['chest'], 'should be { "enabled": true, "slots": 40 }');
    const chest = { ...DEFAULTS.chest, ...r.chest };
    for (const k of ['enabled', 'keysOpen'] as const) if (typeof chest[k] !== 'boolean') return fail(['chest', k], 'should be true or false');
    if (!whole(chest.slots, 1, 200)) return fail(['chest', 'slots'], 'should be a whole number from 1 to 200');
    if (!share(chest.maxWeight, 0, 100_000_000)) return fail(['chest', 'maxWeight'], 'should be grams, or 0 for no limit');
    if (!share(chest.keepDays, 0, 365)) return fail(['chest', 'keepDays'], 'should be between 0 and 365 (days)');

    const defaultPrice = parseCoins(r.defaultPrice);
    if (defaultPrice === null || defaultPrice < 0) return fail(['defaultPrice'], 'should be an amount like "400g"');
    const defaultRent = parseCoins(r.defaultRent);
    if (defaultRent === null || defaultRent < 0) return fail(['defaultRent'], 'should be an amount like "12g"');

    if (!Array.isArray(r.homes)) return fail(['homes'], 'should be a list');
    const homes: ConfigHome[] = [];
    const seen = new Set<string>();
    for (const [i, h] of (r.homes as any[]).entries()) {
      if (!isObject(h) || typeof h.id !== 'string' || !ID.test(h.id)) return fail(['homes', i, 'id'], 'needs an id (a-z, 0-9, _ and -, up to 32)');
      if (seen.has(h.id)) return fail(['homes', i, 'id'], `${h.id} is listed twice`);
      seen.add(h.id);
      if (typeof h.label !== 'string' || !h.label.trim() || h.label.length > 64) return fail(['homes', i, 'label'], 'needs a label of up to 64 letters');
      const spot = readSpot(h.spot);
      if (!spot) return fail(['homes', i, 'spot'], SPOT_HINT);
      if (h.reach !== undefined && !share(h.reach, 50, 5000)) return fail(['homes', i, 'reach'], 'should be between 50 and 5000 (cm)');
      const price = h.price === undefined ? defaultPrice : parseCoins(h.price);
      if (price === null || price < 0) return fail(['homes', i, 'price'], 'should be an amount like "400g", or 0 for not for sale');
      const rent = h.rent === undefined ? defaultRent : parseCoins(h.rent);
      if (rent === null || rent < 0) return fail(['homes', i, 'rent'], 'should be an amount like "12g", or 0 for not to let');
      if (price === 0 && rent === 0) return fail(['homes', i, 'price'], 'a home needs a price, a rent, or both');
      if (h.door !== undefined && (typeof h.door !== 'string' || !h.door.trim() || h.door.length > 255)) return fail(['homes', i, 'door'], 'should be a door of the game\'s (/homeadmin door shows the ones nearby)');
      let inside: Spot | undefined;
      if (h.inside !== undefined) {
        const s = readSpot(h.inside);
        if (!s) return fail(['homes', i, 'inside'], SPOT_HINT);
        inside = s;
      }
      if (h.world !== undefined && !whole(h.world, 1, 2_000_000_000)) return fail(['homes', i, 'world'], 'should be a whole number above 0');
      if (h.world !== undefined && !inside) return fail(['homes', i, 'world'], 'only a home with an "inside" can have its own world');
      let chestSpot: Spot | undefined;
      if (h.chest !== undefined) {
        const s = readSpot(h.chest);
        if (!s) return fail(['homes', i, 'chest'], SPOT_HINT);
        chestSpot = s;
      }
      if (h.chestSlots !== undefined && !whole(h.chestSlots, 1, 200)) return fail(['homes', i, 'chestSlots'], 'should be a whole number from 1 to 200');
      homes.push({
        id: h.id, label: h.label.trim(), spot, price, rent,
        ...(h.reach !== undefined ? { reach: h.reach } : {}),
        ...(h.door !== undefined ? { door: h.door.trim() } : {}),
        ...(inside ? { inside } : {}),
        ...(h.world !== undefined ? { world: h.world } : {}),
        ...(chestSpot ? { chest: chestSpot } : {}),
        ...(h.chestSlots !== undefined ? { chestSlots: h.chestSlots } : {}),
      });
    }
    return {
      success: true,
      data: {
        reach: r.reach, maxHomes: r.maxHomes, maxKeys: r.maxKeys, graduatesOnly: r.graduatesOnly, paymentHours: r.paymentHours, warnings: r.warnings,
        mortgage, sellBack: r.sellBack, allowTransfer: r.allowTransfer, viewings: r.viewings, showResident: r.showResident, alohomora: r.alohomora,
        forceEntry: { jobs: forceEntry.jobs, minGrade: forceEntry.minGrade }, chest, worldBase: r.worldBase, letterFrom: r.letterFrom.trim(),
        defaultPrice, defaultRent, homes,
      },
    };
  },
};
