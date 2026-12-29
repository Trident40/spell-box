import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export const defaults = {
  spawnRadius: 5000, reach: 300, hungerHours: 4, groomingHours: 8,
  careSeconds: 4, cooldownSeconds: 60, xp: { amount: 2, hourlyCap: 20 }, feedItem: 'creature_feed',
  // The key game: taming a wild creature and calming one in a pen.
  minigame: {
    enabled: true,
    keys: ['w', 'a', 's', 'd'],
    levels: {
      gentle: { prompts: 5, ms: 1700, misses: 2 },
      steady: { prompts: 7, ms: 1350, misses: 2 },
      wary: { prompts: 9, ms: 1100, misses: 1 },
      fierce: { prompts: 12, ms: 900, misses: 1 },
    } as Record<string, Level>,
    default: 'steady',
    species: {
      Puffskein: 'gentle', Diricawl: 'gentle', Jobberknoll: 'gentle', GiantPurpleToad: 'gentle',
      Mooncalf: 'steady', Niffler: 'steady', Kneazle: 'steady', Fwooper: 'steady',
      Hippogriff: 'wary', Thestral: 'wary', Unicorn: 'wary',
      Graphorn: 'fierce', Phoenix: 'fierce',
    } as Record<string, string>,
  },
  calm: { hours: 6, xp: 4 },
  wild: { roam: 1500, reach: 800, followMinutes: 10, respawnMinutes: 5, xp: 10, maxAlive: 20 },
};
export interface Level { prompts: number; ms: number; misses: number }
export type Config = typeof defaults;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Keys the page can tell apart: a letter, a digit, an arrow or the space bar. */
export const KEY = /^([a-z0-9]|up|down|left|right|space)$/;

const schema: ConfigSchema<Config> = {
  safeParse(input) {
    const fail = (key: string, message: string) => ({ success: false as const, error: { issues: [{ path: key.split('.'), message }] } });
    if (!object(input)) return fail('creatures', 'expected an object');
    for (const key of ['xp', 'minigame', 'calm', 'wild'] as const) {
      if (input[key] !== undefined && !object(input[key])) return fail(key, 'expected an object');
    }
    const game = (input.minigame ?? {}) as Record<string, unknown>;
    for (const key of ['levels', 'species']) if (game[key] !== undefined && !object(game[key])) return fail('minigame.' + key, 'expected an object');
    const data: Config = {
      ...defaults, ...input,
      xp: { ...defaults.xp, ...(input.xp as object) },
      // An owner's own levels and species add to ours; a level they name replaces ours whole.
      minigame: {
        ...defaults.minigame, ...game,
        levels: { ...defaults.minigame.levels, ...(game.levels as Record<string, Level>) },
        species: { ...defaults.minigame.species, ...(game.species as Record<string, string>) },
      },
      calm: { ...defaults.calm, ...(input.calm as object) },
      wild: { ...defaults.wild, ...(input.wild as object) },
    };
    const whole = (key: string, value: unknown, min: number, max: number) =>
      Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max ? null
        : fail(key, 'expected a whole number from ' + min + ' to ' + max);
    for (const [key, value, min, max] of [
      ['spawnRadius', data.spawnRadius, 50, 100000], ['reach', data.reach, 50, Math.min(5000, data.spawnRadius)],
      ['hungerHours', data.hungerHours, 1, 8760], ['groomingHours', data.groomingHours, 1, 8760],
      ['careSeconds', data.careSeconds, 1, 120], ['cooldownSeconds', data.cooldownSeconds, 0, 86400],
      ['xp.amount', data.xp.amount, 0, 10000], ['xp.hourlyCap', data.xp.hourlyCap, 1, 100000],
      ['calm.hours', data.calm.hours, 1, 8760], ['calm.xp', data.calm.xp, 0, 10000],
      ['wild.roam', data.wild.roam, 100, Math.min(20000, data.spawnRadius)], ['wild.reach', data.wild.reach, 100, 5000],
      ['wild.followMinutes', data.wild.followMinutes, 0, 1440], ['wild.respawnMinutes', data.wild.respawnMinutes, 0, 10080],
      ['wild.xp', data.wild.xp, 0, 10000], ['wild.maxAlive', data.wild.maxAlive, 1, 200],
    ] as const) {
      const bad = whole(key, value, min, max);
      if (bad) return bad;
    }
    if (typeof data.feedItem !== 'string' || !/^[a-z0-9_]{1,48}$/.test(data.feedItem)) {
      return fail('feedItem', 'expected an item name (1 to 48 lowercase letters, digits or underscores)');
    }
    const g = data.minigame;
    if (typeof g.enabled !== 'boolean') return fail('minigame.enabled', 'expected true or false');
    if (!Array.isArray(g.keys) || g.keys.length < 2 || g.keys.length > 8 || new Set(g.keys).size !== g.keys.length
      || !g.keys.every(k => typeof k === 'string' && KEY.test(k))) {
      return fail('minigame.keys', 'expected 2 to 8 different keys: a lowercase letter, a digit, up, down, left, right or space');
    }
    for (const [name, level] of Object.entries(g.levels)) {
      const at = 'minigame.levels.' + name;
      if (!object(level)) return fail(at, 'expected an object');
      const bad = whole(at + '.prompts', level.prompts, 1, 40) ?? whole(at + '.ms', level.ms, 300, 10000)
        ?? whole(at + '.misses', level.misses, 0, 40);
      if (bad) return bad;
      // A run that forgives every key could be won without touching the keyboard.
      if (level.misses >= level.prompts) return fail(at + '.misses', 'expected fewer misses than prompts');
    }
    if (typeof g.default !== 'string' || !Object.hasOwn(g.levels, g.default)) return fail('minigame.default', 'expected the name of one of the levels');
    for (const [species, level] of Object.entries(g.species)) {
      if (typeof level !== 'string' || !Object.hasOwn(g.levels, level)) return fail('minigame.species.' + species, 'expected the name of one of the levels');
    }
    return { success: true, data };
  },
};

export function settings(dir: string, log: (msg: string) => void) {
  return loadConfig(dir, 'creatures', schema, defaults, log);
}

/** How hard a species is. Young ones take their parent's level unless they have their own. */
export function levelFor(cfg: Config, species: string): Level {
  const g = cfg.minigame;
  const adult = species.replace(/Offspring$/, '');
  const name = Object.hasOwn(g.species, species) ? g.species[species]! : Object.hasOwn(g.species, adult) ? g.species[adult]! : g.default;
  return namedLevel(cfg, name) ?? g.levels[g.default]!;
}

/** A level by its name in creatures.json, or undefined. Own names only: "constructor" is not a level. */
export function namedLevel(cfg: Config, name: string | undefined): Level | undefined {
  return typeof name === 'string' && Object.hasOwn(cfg.minigame.levels, name) ? cfg.minigame.levels[name] : undefined;
}
