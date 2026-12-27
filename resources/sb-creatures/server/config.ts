import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export const defaults = {
  spawnRadius: 5000, reach: 300, hungerHours: 4, groomingHours: 8,
  careSeconds: 4, cooldownSeconds: 60, xp: { amount: 2, hourlyCap: 20 }, feedItem: 'creature_feed',
};
export type Config = typeof defaults;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const schema: ConfigSchema<Config> = {
  safeParse(input) {
    const fail = (key: string, message: string) => ({ success: false as const, error: { issues: [{ path: key.split('.'), message }] } });
    if (!object(input)) return fail('creatures', 'expected an object');
    if (input.xp !== undefined && !object(input.xp)) return fail('xp', 'expected an object');
    const data = { ...defaults, ...input, xp: { ...defaults.xp, ...input.xp } };
    for (const [key, value, min, max] of [
      ['spawnRadius', data.spawnRadius, 50, 100000], ['reach', data.reach, 50, Math.min(5000, data.spawnRadius)],
      ['hungerHours', data.hungerHours, 1, 8760], ['groomingHours', data.groomingHours, 1, 8760],
      ['careSeconds', data.careSeconds, 1, 120], ['cooldownSeconds', data.cooldownSeconds, 0, 86400],
      ['xp.amount', data.xp.amount, 0, 10000], ['xp.hourlyCap', data.xp.hourlyCap, 1, 100000],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < min || value > max) return fail(key, 'expected a whole number from ' + min + ' to ' + max);
    }
    if (typeof data.feedItem !== 'string' || !/^[a-z0-9_]{1,48}$/.test(data.feedItem)) {
      return fail('feedItem', 'expected an item name (1 to 48 lowercase letters, digits or underscores)');
    }
    return { success: true, data };
  },
};

export function settings(dir: string, log: (msg: string) => void) {
  return loadConfig(dir, 'creatures', schema, defaults, log);
}
