import { controlKey } from '@spellbox/sdk';
import { parseCoins, type ContrabandSeverity, type ItemCategory } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

/** An illicit item. Defined for you unless items.json already has one of that name. */
export interface Good {
  label: string;
  description: string;
  /** Grams. */
  weight: number;
  category: ItemCategory;
  /** 1 is Class C (a fine), 2 Class B, 3 Class A (the dark stuff). */
  severity: ContrabandSeverity;
  /** What a fence pays for one before the market has its say (Knuts once loaded). 0: fences don't want it. */
  value: number;
  /** What a fence sells one for (Knuts once loaded). 0: fences don't stock it. */
  sell: number;
  /** A potion: drinking it uses it up. */
  drink: boolean;
}

export interface Recipe {
  output: string;
  count: number;
  inputs: Record<string, number>;
  /** How long the cauldron takes. */
  seconds: number;
  /** Chance the batch is ruined and the ingredients are lost, 0 to 1. */
  failChance: number;
}

export interface CrimeConfig {
  /** Students can't brew, deal, tie anyone up or be tied up. */
  adultsOnly: boolean;
  /** Officers on duty (sb-auror) can't take part. */
  blockOnDuty: boolean;
  /** How close you have to be to a spot or a person, in cm. */
  reach: number;
  safeZones: {
    /** No tying up or robbing where the game's region name has one of these in it (any case). */
    regions: string[];
  };
  goods: Record<string, Good>;
  gather: {
    enabled: boolean;
    /** How long picking takes, in ms. */
    ms: number;
    /** Seconds before the same character can pick the same spot again. */
    cooldownSeconds: number;
    min: number;
    max: number;
  };
  brewing: {
    enabled: boolean;
    recipes: Record<string, Recipe>;
    /** Chance a brew gets noticed and reported to the Aurors, 0 to 1. */
    reportChance: number;
    /** What drinking does: a game potion effect by name ("" for words only) and how long it lasts. */
    effects: Record<string, { effect: string; seconds: number }>;
  };
  fences: {
    enabled: boolean;
    /** When there are more fences placed than `openAtOnce`, they take turns: this is how long each turn lasts. 0: all open. */
    rotateMinutes: number;
    openAtOnce: number;
    /** Server-clock hours they deal between. from 20, to 6 is nights only. 0 to 24 is always. */
    hours: { from: number; to: number };
    /** Other things a fence sells, by item name (Knuts once loaded). */
    sells: Record<string, number>;
    /** Each one sold to a fence knocks this much off the next (0.04 is 4%). */
    dropPerSale: number;
    /** The price never falls below this share of the full value. */
    floor: number;
    /** How many sales the market forgets per hour. */
    recoverPerHour: number;
    /** The most of one thing a fence takes in one go. */
    maxPerDeal: number;
    /** Chance a deal gets noticed and reported, 0 to 1. */
    reportChance: number;
  };
  restraint: {
    enabled: boolean;
    /** The item that gets used up. */
    item: string;
    /** How long tying the knots takes, in ms. They have to stay in reach. */
    tieMs: number;
    /** The rope falls away by itself after this long. */
    maxSeconds: number;
    /** Seconds before the same character can tie anyone up again. */
    cooldownSeconds: number;
    /** Minutes someone who was tied up can't be tied up again. */
    protectMinutes: number;
    /** How long the other player gets to answer when asked. */
    consentSeconds: number;
    /** How long /yield (hands up) lasts. */
    yieldSeconds: number;
    /** The key that puts your hands up. Players can move it under Controls. "" for no key. */
    yieldKey: string;
    /** Tie anyone, no asking. Off by default: only someone knocked down, yielding or agreeing can be tied. */
    allowForce: boolean;
    /** How long cutting someone loose takes, in ms. */
    untieMs: number;
  };
  robbery: {
    enabled: boolean;
    /** How long going through a satchel takes, in ms. */
    ms: number;
    /** The most coin one robbery takes (Knuts once loaded), and the biggest share of the purse. */
    maxCoin: number;
    maxCoinShare: number;
    /** The most item stacks one robbery takes. */
    maxItems: number;
    /** Minutes before anyone can rob the same victim again. */
    victimCooldownMinutes: number;
    /** Hours before the same robber can rob the same victim again. */
    pairCooldownHours: number;
    /** Minutes between robberies by the same character. */
    cooldownMinutes: number;
    /** Things that can't be taken: by satchel category, and by name. */
    protectedCategories: string[];
    protectedItems: string[];
  };
  smuggling: {
    enabled: boolean;
    /** The crate they carry. */
    item: string;
    /** How long a run has. */
    minutes: number;
    /** Pay for a delivery, plus a bit per 100 m, up to the cap (Knuts once loaded). */
    pay: number;
    payPer100m: number;
    maxPay: number;
    cooldownMinutes: number;
    /** After `tipDelaySeconds`, this is the chance officers on duty hear about it. */
    tipChance: number;
    tipDelaySeconds: number;
    /** Drop points nearer the start than this (cm) aren't picked. */
    minDistance: number;
  };
}

export const DEFAULTS = {
  adultsOnly: true,
  blockOnDuty: true,
  reach: 300,
  safeZones: { regions: ['hogwarts', 'hog_'] },
  goods: {
    billywig_stings: { label: 'Dried Billywig Stings', description: 'A pinch makes you giddy. More than a pinch makes you float.', weight: 20, category: 'ingredient', severity: 1, value: '10s', sell: '1g', drink: false },
    doxy_venom: { label: 'Doxy Venom', description: 'Milked by someone with very thick gloves.', weight: 60, category: 'ingredient', severity: 1, value: '1g', sell: '2g', drink: false },
    nightshade_essence: { label: 'Essence of Nightshade', description: 'Three drops too many and nobody wakes up.', weight: 60, category: 'ingredient', severity: 1, value: '1g', sell: '2g', drink: false },
    tentacula_seeds: { label: 'Venomous Tentacula Seeds', description: 'Class C Non-Tradeable. They bite through paper bags.', weight: 40, category: 'ingredient', severity: 1, value: '2g', sell: '3g 8s', drink: false },
    occamy_eggshell: { label: 'Occamy Eggshell', description: 'Pure silver, and somebody robbed a nest for it.', weight: 90, category: 'ingredient', severity: 2, value: '4g', sell: '6g', drink: false },
    acromantula_venom: { label: 'Acromantula Venom', description: 'Nearly impossible to collect from a live one.', weight: 80, category: 'ingredient', severity: 2, value: '6g', sell: '9g', drink: false },
    billywig_fizz: { label: 'Billywig Fizz', description: 'A fizzing blue tonic. Your feet may leave the floor.', weight: 150, category: 'potion', severity: 1, value: '3g', sell: 0, drink: true },
    bootleg_felix: { label: 'Bootleg Felix Felicis', description: 'Looks like liquid luck. Brewed in a cellar.', weight: 120, category: 'potion', severity: 2, value: '16g', sell: 0, drink: true },
    living_death: { label: 'Draught of Living Death', description: 'Unlabelled, stoppered with black wax. Don\'t.', weight: 150, category: 'potion', severity: 3, value: '26g', sell: 0, drink: true },
    dark_artefact: { label: 'Cursed Artefact', description: 'Something nasty wrapped in old cloth. The Ministry would very much like a word.', weight: 300, category: 'valuable', severity: 3, value: '40g', sell: '60g', drink: false },
    hand_of_glory: { label: 'Hand of Glory', description: 'Gives light only to the one who holds it. Best friend of thieves.', weight: 400, category: 'valuable', severity: 3, value: '60g', sell: '90g', drink: false },
    erumpent_horn: { label: 'Erumpent Horn', description: 'Class B Tradeable, with a permit. This one has no permit. Do not drop.', weight: 900, category: 'valuable', severity: 2, value: '25g', sell: 0, drink: false },
  },
  gather: { enabled: true, ms: 6000, cooldownSeconds: 300, min: 1, max: 2 },
  brewing: {
    enabled: true,
    recipes: {
      billywig_fizz: { output: 'billywig_fizz', count: 1, inputs: { billywig_stings: 2 }, seconds: 30, failChance: 0.1 },
      bootleg_felix: { output: 'bootleg_felix', count: 1, inputs: { occamy_eggshell: 1, tentacula_seeds: 1 }, seconds: 60, failChance: 0.25 },
      living_death: { output: 'living_death', count: 1, inputs: { nightshade_essence: 2, acromantula_venom: 1 }, seconds: 90, failChance: 0.3 },
    },
    reportChance: 0.1,
    effects: {
      billywig_fizz: { effect: '', seconds: 60 },
      bootleg_felix: { effect: '', seconds: 120 },
      living_death: { effect: '', seconds: 30 },
    },
  },
  fences: {
    enabled: true, rotateMinutes: 45, openAtOnce: 1, hours: { from: 0, to: 24 },
    sells: { binding_rope: '2g' },
    dropPerSale: 0.04, floor: 0.35, recoverPerHour: 6, maxPerDeal: 10, reportChance: 0.05,
  },
  restraint: { enabled: true, item: 'binding_rope', tieMs: 4000, maxSeconds: 300, cooldownSeconds: 600, protectMinutes: 30, consentSeconds: 20, yieldSeconds: 120, yieldKey: 'y', allowForce: false, untieMs: 3000 },
  robbery: {
    enabled: true, ms: 3000, maxCoin: '15g', maxCoinShare: 0.5, maxItems: 2, victimCooldownMinutes: 120, pairCooldownHours: 24, cooldownMinutes: 20,
    protectedCategories: ['wand', 'document', 'clothing'], protectedItems: [],
  },
  smuggling: { enabled: true, item: 'smuggler_crate', minutes: 8, pay: '12g', payPer100m: '4s', maxPay: '40g', cooldownMinutes: 20, tipChance: 0.5, tipDelaySeconds: 90, minDistance: 3000 },
};

export const CATEGORIES: readonly string[] = ['food', 'potion', 'ingredient', 'book', 'document', 'tool', 'clothing', 'wand', 'valuable', 'misc'];
export const NAME = /^[a-z0-9_]{1,48}$/;

type Issue = { path: PropertyKey[]; message: string };
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A hand-rolled check (no zod in resources): every field falls back to its default, bad ones are named. */
export const crimeSchema: ConfigSchema<CrimeConfig> = {
  safeParse(raw: unknown) {
    const issues: Issue[] = [];
    const r: Obj = isObj(raw) ? raw : {};
    const D = DEFAULTS as Obj;
    const sect = (k: string): [Obj, Obj] => [isObj(r[k]) ? r[k] : {}, D[k]];
    const num = (src: Obj, def: Obj, k: string, path: string[], min: number, max = Infinity) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) { issues.push({ path: [...path, k], message: `should be a number from ${min}${max < Infinity ? ` to ${max}` : ' up'}` }); return def[k] as number; }
      return v;
    };
    const bool = (src: Obj, def: Obj, k: string, path: string[]) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'boolean') { issues.push({ path: [...path, k], message: 'should be true or false' }); return def[k] as boolean; }
      return v;
    };
    const coin = (v: unknown, path: string[]): number => {
      const n = parseCoins(v as string | number);
      if (n === null || n < 0) { issues.push({ path, message: 'should be an amount like "25g" or "3g 4s"' }); return 0; }
      return n;
    };
    const money = (src: Obj, def: Obj, k: string, path: string[]) => coin(src[k] ?? def[k], [...path, k]);
    const name = (src: Obj, def: Obj, k: string, path: string[]) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'string' || !NAME.test(v)) { issues.push({ path: [...path, k], message: 'should be an item name (lower case letters, numbers and _)' }); return def[k] as string; }
      return v;
    };
    const words = (v: unknown, fallback: string[], path: string[]) => {
      if (v === undefined) return fallback;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) { issues.push({ path, message: 'should be a list of words' }); return fallback; }
      return v.map((x) => String(x).trim()).filter(Boolean);
    };

    const goods: CrimeConfig['goods'] = {};
    for (const [id, g] of Object.entries((isObj(r.goods) ? r.goods : D.goods) as Obj)) {
      const path = ['goods', id];
      if (!NAME.test(id)) { issues.push({ path, message: 'item names are lower case letters, numbers and _' }); continue; }
      if (!isObj(g) || typeof g.label !== 'string' || !g.label.trim()) { issues.push({ path, message: 'needs a "label"' }); continue; }
      const severity = g.severity ?? 1;
      if (![1, 2, 3].includes(severity)) { issues.push({ path: [...path, 'severity'], message: 'should be 1 (Class C), 2 (Class B) or 3 (Class A)' }); continue; }
      const category = g.category ?? 'misc';
      if (!CATEGORIES.includes(category)) { issues.push({ path: [...path, 'category'], message: `should be one of: ${CATEGORIES.join(', ')}` }); continue; }
      const weight = g.weight ?? 100;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) { issues.push({ path: [...path, 'weight'], message: 'should be grams, 0 or more' }); continue; }
      goods[id] = {
        label: g.label.trim().slice(0, 64), description: typeof g.description === 'string' ? g.description.slice(0, 200) : '', weight, category, severity,
        value: coin(g.value ?? 0, [...path, 'value']), sell: coin(g.sell ?? 0, [...path, 'sell']), drink: g.drink === true,
      };
    }

    const [gs, dgs] = sect('gather');
    const [bs, dbs] = sect('brewing');
    const [fs, dfs] = sect('fences');
    const [rs, drs] = sect('restraint');
    const [os, dos] = sect('robbery');
    const [ss, dss] = sect('smuggling');
    const [zs, dzs] = sect('safeZones');

    const recipes: Record<string, Recipe> = {};
    for (const [id, c] of Object.entries((isObj(bs.recipes) ? bs.recipes : dbs.recipes) as Obj)) {
      const path = ['brewing', 'recipes', id];
      if (!NAME.test(id)) { issues.push({ path, message: 'recipe ids are lower case letters, numbers and _' }); continue; }
      if (!isObj(c) || typeof c.output !== 'string' || !NAME.test(c.output)) { issues.push({ path, message: 'needs an "output" item' }); continue; }
      if (!isObj(c.inputs) || !Object.keys(c.inputs).length || Object.entries(c.inputs).some(([k, n]) => !NAME.test(k) || !Number.isInteger(n) || (n as number) < 1 || (n as number) > 50)) { issues.push({ path: [...path, 'inputs'], message: 'should be { "item": how many, ... }' }); continue; }
      const count = c.count ?? 1, seconds = c.seconds ?? 30, failChance = c.failChance ?? 0;
      if (!Number.isInteger(count) || count < 1 || count > 20) { issues.push({ path: [...path, 'count'], message: 'should be 1 to 20' }); continue; }
      if (typeof seconds !== 'number' || seconds < 1 || seconds > 1800) { issues.push({ path: [...path, 'seconds'], message: 'should be 1 to 1800' }); continue; }
      if (typeof failChance !== 'number' || failChance < 0 || failChance > 1) { issues.push({ path: [...path, 'failChance'], message: 'should be 0 to 1' }); continue; }
      recipes[id] = { output: c.output, count, inputs: { ...c.inputs }, seconds, failChance };
    }
    const effects: CrimeConfig['brewing']['effects'] = {};
    for (const [id, e] of Object.entries((isObj(bs.effects) ? bs.effects : dbs.effects) as Obj)) {
      if (!isObj(e) || typeof (e.effect ?? '') !== 'string' || typeof (e.seconds ?? 60) !== 'number') { issues.push({ path: ['brewing', 'effects', id], message: 'should be { "effect": "name or empty", "seconds": 60 }' }); continue; }
      effects[id] = { effect: String(e.effect ?? '').slice(0, 80), seconds: Math.min(3600, Math.max(1, e.seconds ?? 60)) };
    }
    const sells: Record<string, number> = {};
    for (const [id, v] of Object.entries((isObj(fs.sells) ? fs.sells : dfs.sells) as Obj)) {
      if (!NAME.test(id)) { issues.push({ path: ['fences', 'sells', id], message: 'item names are lower case letters, numbers and _' }); continue; }
      sells[id] = coin(v, ['fences', 'sells', id]);
    }
    const hs: Obj = isObj(fs.hours) ? fs.hours : {};

    const c: CrimeConfig = {
      adultsOnly: bool(r, D, 'adultsOnly', []),
      blockOnDuty: bool(r, D, 'blockOnDuty', []),
      reach: num(r, D, 'reach', [], 50, 2000),
      safeZones: { regions: words(zs.regions, dzs.regions, ['safeZones', 'regions']).map((x) => x.toLowerCase()) },
      goods,
      gather: {
        enabled: bool(gs, dgs, 'enabled', ['gather']), ms: num(gs, dgs, 'ms', ['gather'], 0, 120_000),
        cooldownSeconds: num(gs, dgs, 'cooldownSeconds', ['gather'], 0), min: num(gs, dgs, 'min', ['gather'], 1, 50), max: num(gs, dgs, 'max', ['gather'], 1, 50),
      },
      brewing: { enabled: bool(bs, dbs, 'enabled', ['brewing']), recipes, reportChance: num(bs, dbs, 'reportChance', ['brewing'], 0, 1), effects },
      fences: {
        enabled: bool(fs, dfs, 'enabled', ['fences']), rotateMinutes: num(fs, dfs, 'rotateMinutes', ['fences'], 0, 1440), openAtOnce: num(fs, dfs, 'openAtOnce', ['fences'], 1, 50),
        hours: { from: num(hs, dfs.hours, 'from', ['fences', 'hours'], 0, 24), to: num(hs, dfs.hours, 'to', ['fences', 'hours'], 0, 24) },
        sells, dropPerSale: num(fs, dfs, 'dropPerSale', ['fences'], 0, 1), floor: num(fs, dfs, 'floor', ['fences'], 0, 1),
        recoverPerHour: num(fs, dfs, 'recoverPerHour', ['fences'], 0, 100_000), maxPerDeal: num(fs, dfs, 'maxPerDeal', ['fences'], 1, 100), reportChance: num(fs, dfs, 'reportChance', ['fences'], 0, 1),
      },
      restraint: {
        enabled: bool(rs, drs, 'enabled', ['restraint']), item: name(rs, drs, 'item', ['restraint']), tieMs: num(rs, drs, 'tieMs', ['restraint'], 0, 60_000),
        maxSeconds: num(rs, drs, 'maxSeconds', ['restraint'], 10, 3600), cooldownSeconds: num(rs, drs, 'cooldownSeconds', ['restraint'], 0), protectMinutes: num(rs, drs, 'protectMinutes', ['restraint'], 0),
        consentSeconds: num(rs, drs, 'consentSeconds', ['restraint'], 5, 120), yieldSeconds: num(rs, drs, 'yieldSeconds', ['restraint'], 5, 3600),
        yieldKey: typeof (rs.yieldKey ?? drs.yieldKey) === 'string' && /^[a-z0-9_]{0,24}$/i.test(rs.yieldKey ?? drs.yieldKey) && !['f9', 'f12', 'escape'].includes(String(rs.yieldKey ?? drs.yieldKey).toLowerCase())
          ? controlKey('crime.restraint.yieldKey', String(rs.yieldKey ?? drs.yieldKey).toLowerCase(), '') : (issues.push({ path: ['restraint', 'yieldKey'], message: 'should be a key name like "h", or "" for none (not f9, f12 or escape: the game keeps those)' }), ''),
        allowForce: bool(rs, drs, 'allowForce', ['restraint']), untieMs: num(rs, drs, 'untieMs', ['restraint'], 0, 60_000),
      },
      robbery: {
        enabled: bool(os, dos, 'enabled', ['robbery']), ms: num(os, dos, 'ms', ['robbery'], 0, 60_000), maxCoin: money(os, dos, 'maxCoin', ['robbery']),
        maxCoinShare: num(os, dos, 'maxCoinShare', ['robbery'], 0, 1), maxItems: num(os, dos, 'maxItems', ['robbery'], 0, 20),
        victimCooldownMinutes: num(os, dos, 'victimCooldownMinutes', ['robbery'], 0), pairCooldownHours: num(os, dos, 'pairCooldownHours', ['robbery'], 0), cooldownMinutes: num(os, dos, 'cooldownMinutes', ['robbery'], 0),
        protectedCategories: words(os.protectedCategories, dos.protectedCategories, ['robbery', 'protectedCategories']), protectedItems: words(os.protectedItems, dos.protectedItems, ['robbery', 'protectedItems']),
      },
      smuggling: {
        enabled: bool(ss, dss, 'enabled', ['smuggling']), item: name(ss, dss, 'item', ['smuggling']), minutes: num(ss, dss, 'minutes', ['smuggling'], 1, 120),
        pay: money(ss, dss, 'pay', ['smuggling']), payPer100m: money(ss, dss, 'payPer100m', ['smuggling']), maxPay: money(ss, dss, 'maxPay', ['smuggling']),
        cooldownMinutes: num(ss, dss, 'cooldownMinutes', ['smuggling'], 0), tipChance: num(ss, dss, 'tipChance', ['smuggling'], 0, 1), tipDelaySeconds: num(ss, dss, 'tipDelaySeconds', ['smuggling'], 0),
        minDistance: num(ss, dss, 'minDistance', ['smuggling'], 0),
      },
    };
    if (c.gather.min > c.gather.max) issues.push({ path: ['gather', 'min'], message: 'should not be more than max' });
    for (const [id, rec] of Object.entries(c.brewing.recipes)) {
      // The output and every input have to be something this file (or items.json) knows; checked again at start against the real item list.
      if (rec.output in rec.inputs) issues.push({ path: ['brewing', 'recipes', id], message: 'a recipe can\'t need what it makes' });
    }
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
