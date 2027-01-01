import { controlKey } from '@spellbox/sdk';
import { parseCoins } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export interface Spot { area: string; x: number; y: number; z: number }
export interface Office extends Spot { id: string; label: string }

const defaults = {
  /** The default key that opens Owl Post. Players can move it under Controls. */
  key: 'p',
  postage: { letter: '3s', parcel: '12s' },
  limits: { subject: 60, body: 1200, inbox: 50, perMinute: 4 },
  office: { radius: 250 },
  parcel: { maxStacks: 4 },
  delivery: { enabled: false, areas: ['Overland'], maxOwls: 8, lifetimeSeconds: 12, cooldownSeconds: 30 },
  offices: [] as Office[],
};
export type Config = Omit<typeof defaults, 'postage'> & { postage: { letter: number; parcel: number } };

const schema: ConfigSchema<Config> = {
  safeParse(input) {
    const fail = (key: string) => ({ success: false as const, error: { issues: [{ path: [key], message: 'invalid Owl Post setting' }] } });
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('owlpost');
    const raw = input as Partial<typeof defaults>;
    const key = (raw.key ?? defaults.key);
    // The game keeps escape, f9 and f12 for itself.
    if (typeof key !== 'string' || !/^[a-z0-9_]{1,24}$/i.test(key) || ['escape', 'f9', 'f12'].includes(key.toLowerCase())) return fail('key');
    const limits = { ...defaults.limits, ...raw.limits };
    const office = { ...defaults.office, ...raw.office };
    const parcel = { ...defaults.parcel, ...raw.parcel };
    if (raw.delivery !== undefined && (!raw.delivery || typeof raw.delivery !== 'object' || Array.isArray(raw.delivery)))
      return fail('delivery');
    const delivery = { ...defaults.delivery, ...raw.delivery };
    if (typeof delivery.enabled !== 'boolean') return fail('delivery.enabled');
    if (!Array.isArray(delivery.areas) || delivery.areas.some((a) => typeof a !== 'string' || !a.trim()))
      return fail('delivery.areas');
    for (const key of ['maxOwls', 'lifetimeSeconds', 'cooldownSeconds'] as const) {
      const value = delivery[key];
      if (!Number.isSafeInteger(value) || value < (key === 'cooldownSeconds' ? 0 : 1) ||
          (key !== 'maxOwls' && value * 1000 > 2147483647)) return fail('delivery.' + key);
    }
    const postage = { ...defaults.postage, ...raw.postage };
    if (![postage.letter, postage.parcel].every((n) => typeof n === 'string' || typeof n === 'number')) return fail('postage');
    const letter = parseCoins(postage.letter);
    const rate = parseCoins(postage.parcel);
    if (letter === null || rate === null || ![letter, rate].every((n) => Number.isSafeInteger(n) && n >= 0)) return fail('postage');
    if (!Number.isFinite(office.radius) || office.radius <= 0) return fail('office.radius');
    if (!Number.isSafeInteger(parcel.maxStacks) || parcel.maxStacks < 1) return fail('parcel.maxStacks');
    for (const [k, v] of Object.entries(limits)) {
      if (!Number.isSafeInteger(v) || v < 1 || v > 16000) return fail('limits.' + k);
    }
    const offices = raw.offices ?? [];
    const ids = new Set<string>();
    if (!Array.isArray(offices)) return fail('offices');
    for (const o of offices) {
      if (!o || typeof o.id !== 'string' || !/^[\w-]+$/.test(o.id) || ids.has(o.id)
        || typeof o.label !== 'string' || !o.label.trim() || typeof o.area !== 'string' || !o.area
        || ![o.x, o.y, o.z].every(Number.isFinite)) return fail('offices');
      ids.add(o.id);
    }
    return { success: true, data: { key: controlKey('owlpost.key', key.toLowerCase(), defaults.key), limits, office, parcel, offices, delivery, postage: { letter, parcel: rate } } };
  },
};

export function settings(dir: string, input?: unknown): Config {
  if (input === undefined) return loadConfig(dir, 'owlpost', schema, defaults);
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Invalid owlpost.json: ' + result.error.issues[0]!.path.join('.'));
  return result.data;
}
