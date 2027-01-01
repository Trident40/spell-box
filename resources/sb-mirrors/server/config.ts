import { controlKey } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export const defaults = {
  item: 'two_way_mirror', key: '', reachCm: 300, exchangeSeconds: 30,
  ringSeconds: 25, callMinutes: 15, messageChars: 240, messagesPerMinute: 12,
  callsPerMinute: 4, contactLimit: 80, inboxLimit: 200, retentionDays: 30,
};
export type Config = typeof defaults;
const schema: ConfigSchema<Config> = {
  safeParse(raw) {
    const bad = (key: string) => ({ success: false as const, error: { issues: [{ path: [key], message: 'Invalid mirror setting' }] } });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('mirrors');
    const v = { ...defaults, ...raw };
    for (const k of Object.keys(defaults) as (keyof Config)[]) {
      const value = v[k];
      if (k === 'item' || k === 'key') {
        if (typeof value !== 'string' || !(k === 'item' ? /^[a-z0-9_]{1,48}$/ : /^[a-z0-9]{0,16}$/).test(value)) return bad(k);
      } else if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 ||
        value > (k === 'messageChars' ? 1000 : k === 'contactLimit' ? 200 : 10000)) return bad(k);
    }
    v.key = controlKey('mirrors.key', v.key, '');
    return { success: true, data: v };
  },
};
export const settings = (dir: string, log: (message: string) => void) => loadConfig(dir, 'mirrors', schema, defaults, log);
