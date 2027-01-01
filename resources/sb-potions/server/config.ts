import type { ItemDefinition } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import { ITEMS, PLANTS, POTIONS, RECIPES, SIZES, type Effect, type Plant, type Potion, type Recipe } from './content.js';

type Item = Omit<ItemDefinition, 'name'>;

/** What a fresh config/potions.json holds. The plants, recipes and potions themselves ship underneath it. */
export const defaults = {
  /**
   * Keep the plants, recipes, potions and items that come with sb-potions even though this file
   * doesn't list them, so an update can bring new ones. Yours win by name; `false` removes one.
   */
  shipped: true,
  /** How close you stand to a plot, a cauldron or a foraging spot, in cm. */
  reach: 300,
  /** A floating name over every plot, cauldron and foraging spot. */
  labels: true,
  /** Where the growth and cauldron pictures on the screens come from. '' draws our own instead. */
  art: { cdn: 'https://cdn.tools.deniz.cyou/icons/' },
  garden: {
    /** Plants one character can have in the ground at once. */
    maxPlots: 6,
    /** 2 grows everything twice as fast. */
    speed: 1,
    /** How far along (0 to 1) a plant gets thirsty. Watered after that, it gives its full harvest. */
    thirstyAt: 0.4,
    /** What a plant nobody watered gives less of. */
    parchedLoss: 1,
    /** Minutes a ripe plant is its planter's alone. After that anyone may pick it. */
    claimMinutes: 30,
    /** Minutes a ripe plant stands before it withers. 0: never. */
    witherMinutes: 180,
    /** Chance (0 to 1) a harvest gives a seed back. */
    seedBack: 0.35,
  },
  /** What can go on the soil: `speed` 2 halves the time left, `bonus` adds to the harvest. */
  fertilisers: {
    dragon_dung_fertiliser: { speed: 2, bonus: 0 },
    mooncalf_dung: { speed: 1.25, bonus: 1 },
  } as Record<string, { speed: number; bonus: number }>,
  brewing: {
    /** Cauldrons one character can have on the fire at once. */
    maxBrews: 2,
    /** Batches in one cauldron. Each one after the first adds half the recipe's time. */
    maxBatches: 3,
    /** 2 brews everything twice as fast. */
    speed: 1,
    /** Chance (0 to 1) of one bottle more, for every rank the brewer holds. */
    bonusPerRank: 0.05,
  },
  forage: { seconds: 4, cooldownMinutes: 10, min: 1, max: 2 },
  /** Seconds a potion takes to drink when it doesn't say. */
  drinkSeconds: 2,
  skill: {
    /** Skill points where each rank starts: Novice, Apprentice, Journeyman, Adept, Master. */
    ranks: [0, 30, 90, 210, 450],
    /** Points for one batch brewed, one plant harvested, one Potions or Herbology lesson passed. */
    brew: 10,
    harvest: 6,
    lesson: 15,
  },
  /** sb-leveling XP, when it is running. */
  xp: { brew: 6, harvest: 3, hourlyCap: 60 },
  items: {} as Record<string, Item | false>,
  plants: {} as Record<string, Plant | false>,
  recipes: {} as Record<string, Recipe | false>,
  potions: {} as Record<string, Potion | false>,
};

export type Config = Omit<typeof defaults, 'items' | 'plants' | 'recipes' | 'potions'> & {
  items: Record<string, Item>;
  plants: Record<string, Plant>;
  recipes: Record<string, Recipe>;
  potions: Record<string, Potion>;
};

const NAME = /^[a-z0-9_]{1,48}$/;
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

const schema: ConfigSchema<Config> = {
  safeParse(input) {
    const issues: { path: PropertyKey[]; message: string }[] = [];
    const bad = (path: string, message: string) => { issues.push({ path: path.split('.'), message }); };
    const raw = object(input) ? input : {};
    const section = <K extends 'art' | 'garden' | 'brewing' | 'forage' | 'skill' | 'xp'>(key: K): (typeof defaults)[K] => {
      if (raw[key] !== undefined && !object(raw[key])) bad(key, 'expected an object');
      return { ...defaults[key], ...(object(raw[key]) ? raw[key] : {}) };
    };
    const num = (path: string, v: unknown, min: number, max: number, whole = false) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v))) bad(path, `expected ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}`);
    };
    const shipped = raw.shipped === undefined ? true : raw.shipped;
    if (typeof shipped !== 'boolean') bad('shipped', 'expected true or false');
    const labels = raw.labels === undefined ? true : raw.labels;
    if (typeof labels !== 'boolean') bad('labels', 'expected true or false');
    const reach = raw.reach ?? defaults.reach;
    num('reach', reach, 50, 5000);
    const drinkSeconds = raw.drinkSeconds ?? defaults.drinkSeconds;
    num('drinkSeconds', drinkSeconds, 0, 60);
    const art = section('art');
    if (typeof art.cdn !== 'string' || (art.cdn && !/^https:\/\/[^\s"'<>]+\/$/.test(art.cdn))) bad('art.cdn', 'expected an https address ending in /, or ""');
    const garden = section('garden');
    num('garden.maxPlots', garden.maxPlots, 1, 100, true);
    num('garden.speed', garden.speed, 0.01, 1000);
    num('garden.thirstyAt', garden.thirstyAt, 0, 1);
    num('garden.parchedLoss', garden.parchedLoss, 0, 100, true);
    num('garden.claimMinutes', garden.claimMinutes, 0, 100000);
    num('garden.witherMinutes', garden.witherMinutes, 0, 100000);
    num('garden.seedBack', garden.seedBack, 0, 1);
    const brewing = section('brewing');
    num('brewing.maxBrews', brewing.maxBrews, 1, 20, true);
    num('brewing.maxBatches', brewing.maxBatches, 1, 20, true);
    num('brewing.speed', brewing.speed, 0.01, 1000);
    num('brewing.bonusPerRank', brewing.bonusPerRank, 0, 1);
    const forage = section('forage');
    num('forage.seconds', forage.seconds, 0, 60);
    num('forage.cooldownMinutes', forage.cooldownMinutes, 0, 100000);
    num('forage.min', forage.min, 1, 50, true);
    num('forage.max', forage.max, Math.max(1, Number(forage.min) || 1), 50, true);
    const skill = section('skill');
    if (!Array.isArray(skill.ranks) || skill.ranks.length !== 5 || skill.ranks[0] !== 0
      || !skill.ranks.every((r, i) => Number.isInteger(r) && (i === 0 || r > skill.ranks[i - 1]!))) bad('skill.ranks', 'expected five rising whole numbers starting at 0');
    for (const k of ['brew', 'harvest', 'lesson'] as const) num('skill.' + k, skill[k], 0, 100000, true);
    const xp = section('xp');
    for (const k of ['brew', 'harvest'] as const) num('xp.' + k, xp[k], 0, 100000, true);
    num('xp.hourlyCap', xp.hourlyCap, 1, 1000000, true);

    /** The shipped table with the owner's on top; `false` takes a shipped entry out. */
    const merged = <T>(key: 'items' | 'plants' | 'recipes' | 'potions' | 'fertilisers', ours: Record<string, T>): Record<string, T> => {
      const theirs = raw[key];
      if (theirs !== undefined && !object(theirs)) { bad(key, 'expected an object'); return {}; }
      const out: Record<string, T> = shipped ? { ...ours } : {};
      for (const [name, value] of Object.entries(theirs ?? {})) {
        if (!NAME.test(name)) { bad(`${key}.${name}`, 'names use a-z, 0-9 and _ only'); continue; }
        if (value === false) { delete out[name]; continue; }
        if (!object(value)) { bad(`${key}.${name}`, 'expected an object, or false to leave it out'); continue; }
        out[name] = value as T;
      }
      return out;
    };

    const items = merged('items', ITEMS);
    for (const [name, it] of Object.entries(items)) {
      if (typeof it.label !== 'string' || !it.label.trim()) bad(`items.${name}.label`, 'needs a label');
      num(`items.${name}.weight`, it.weight, 0, 1000000);
      items[name] = Object.assign({ stack: true, usable: false, consume: false }, it);
    }
    const fertilisers = merged('fertilisers', defaults.fertilisers);
    for (const [name, f] of Object.entries(fertilisers)) {
      num(`fertilisers.${name}.speed`, f.speed, 1, 100);
      num(`fertilisers.${name}.bonus`, f.bonus, 0, 100, true);
    }
    const plants = merged('plants', PLANTS);
    for (const [id, p] of Object.entries(plants)) {
      const at = `plants.${id}`;
      if (typeof p.label !== 'string' || !p.label.trim()) bad(at + '.label', 'needs a label');
      for (const k of ['seed', 'gives'] as const) if (typeof p[k] !== 'string' || !NAME.test(p[k])) bad(`${at}.${k}`, 'expected an item name');
      num(at + '.yield', p.yield, 1, 100, true);
      num(at + '.minutes', p.minutes, 0.1, 100000);
      if (!SIZES.includes(p.size)) bad(at + '.size', 'expected small, medium or large');
      num(at + '.level', p.level, 0, 4, true);
      if (p.art !== undefined && (typeof p.art !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(p.art))) bad(at + '.art', 'expected a folder name like dittany');
    }
    const recipes = merged('recipes', RECIPES);
    for (const [id, r] of Object.entries(recipes)) {
      const at = `recipes.${id}`;
      if (typeof r.makes !== 'string' || !NAME.test(r.makes)) bad(at + '.makes', 'expected an item name');
      num(at + '.count', r.count, 1, 100, true);
      num(at + '.seconds', r.seconds, 1, 86400);
      num(at + '.level', r.level, 0, 4, true);
      if (!object(r.inputs) || !Object.keys(r.inputs).length || Object.keys(r.inputs).length > 8) { bad(at + '.inputs', 'expected 1 to 8 ingredients: { "item": how many }'); continue; }
      for (const [item, need] of Object.entries(r.inputs)) {
        if (!NAME.test(item)) bad(`${at}.inputs.${item}`, 'expected an item name');
        num(`${at}.inputs.${item}`, need, 1, 100, true);
      }
      if (typeof r.makes === 'string' && Object.hasOwn(r.inputs, r.makes)) bad(at, "a recipe can't need what it makes");
    }
    const potions = merged('potions', POTIONS);
    for (const [name, p] of Object.entries(potions)) {
      const at = `potions.${name}`;
      if (!Array.isArray(p.effects) || p.effects.length > 12) { bad(at + '.effects', 'expected a list of up to 12 effects'); continue; }
      if (p.seconds !== undefined) num(at + '.seconds', p.seconds, 0, 60);
      p.effects.forEach((e: Effect, i: number) => {
        if (!object(e) || typeof e.type !== 'string' || !/^[A-Za-z0-9:_-]{1,40}$/.test(e.type)) return bad(`${at}.effects.${i}`, 'expected { "type": "heal", ... }');
        const f = `${at}.effects.${i}`;
        if ('seconds' in e) num(f + '.seconds', e.seconds, 1, 86400);
        if (e.type === 'heal') num(f + '.percent', e.percent, 1, 100);
        if (e.type === 'damageTaken' || e.type === 'damageGiven' || e.type === 'xp') num(f + '.multiplier', e.multiplier, 0, 10);
        if (e.type === 'scale') num(f + '.scale', e.scale, 0.25, 3);
        if ((e.type === 'native' || e.type === 'skin') && (typeof e.name !== 'string' || !/^[A-Za-z0-9_]{1,48}$/.test(e.name))) bad(f + '.name', 'expected a name of letters and digits');
        if (e.type === 'activity' && (typeof e.id !== 'string' || !/^[a-z]{1,24}$/.test(e.id))) bad(f + '.id', 'expected an activity id like pepperup');
        if (e.type === 'cure' && (!Array.isArray(e.tags) || !e.tags.length || !e.tags.every((t) => typeof t === 'string' && /^[a-z0-9_:-]{1,32}$/.test(t)))) bad(f + '.tags', 'expected a list of tags like ["wounds"]');
        if (['native', 'damageTaken', 'damageGiven', 'invisible', 'scale', 'sleep', 'skin', 'xp'].includes(e.type) && !('seconds' in e)) bad(f + '.seconds', 'needs seconds');
      });
    }
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: { shipped, reach, labels, drinkSeconds, art, garden, fertilisers, brewing, forage, skill, xp, items, plants, recipes, potions } };
  },
};

export function settings(dir: string, log: (msg: string) => void): Config {
  return loadConfig(dir, 'potions', schema, defaults, log);
}

export const RANKS = ['novice', 'apprentice', 'journeyman', 'adept', 'master'] as const;
/** The rank (0 to 4) a number of skill points stands at. */
export function rankOf(cfg: Config, points: number): number {
  let rank = 0;
  cfg.skill.ranks.forEach((at, i) => { if (points >= at) rank = i; });
  return rank;
}
