import { parseCoins } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export const kinds = ['apparition', 'broom', 'trade'] as const;
export const defaults = {
  job: 'ministry', issueGrade: 1, revokeGrade: 2, requireDuty: true,
  reachCm: 300, offerSeconds: 60, account: 'purse',
  exam: { pass: 3, cooldownSeconds: 120, validMinutes: 30 },
  types: {
    apparition: { fee: '1g', days: 365, graduatesOnly: true },
    broom: { fee: '5s', days: 90, graduatesOnly: false },
    trade: { fee: '10s', days: 90, graduatesOnly: true },
  },
};
export type Config = typeof defaults;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: number, min = 1, max = 86400) => Number.isSafeInteger(v) && v >= min && v <= max;
export const schema: ConfigSchema<Config> = {
  safeParse(raw) {
    const bad = (key: string) => ({ success: false as const, error: { issues: [{ path: key.split('.'), message: 'Invalid Ministry setting' }] } });
    if (!object(raw)) return bad('ministry');
    if (raw.exam !== undefined && !object(raw.exam)) return bad('exam');
    if (raw.types !== undefined && !object(raw.types)) return bad('types');
    const types = raw.types ?? {};
    for (const key of Object.keys(types)) if (!kinds.some(k => k === key)) return bad('types.' + key);
    const c = { ...defaults, ...raw, exam: { ...defaults.exam, ...raw.exam }, types: { ...defaults.types } };
    if (typeof c.job !== 'string' || !/^[a-z0-9_]{1,48}$/.test(c.job)) return bad('job');
    if (typeof c.requireDuty !== 'boolean') return bad('requireDuty');
    if (!['purse', 'gringotts'].includes(c.account)) return bad('account');
    for (const key of ['issueGrade', 'revokeGrade'] as const) if (!int(c[key], 0)) return bad(key);
    if (!int(c.reachCm, 1, 10000)) return bad('reachCm');
    if (!int(c.offerSeconds, 1, 3600)) return bad('offerSeconds');
    if (!int(c.exam.pass, 1, 3)) return bad('exam.pass');
    if (!int(c.exam.cooldownSeconds)) return bad('exam.cooldownSeconds');
    if (!int(c.exam.validMinutes)) return bad('exam.validMinutes');
    for (const k of kinds) {
      const path = 'types.' + k;
      const row = types[k];
      if (row !== undefined && !object(row)) return bad(path);
      const t = c.types[k] = { ...defaults.types[k], ...row };
      if (!int(t.days, 1, 36500)) return bad(path + '.days');
      if (typeof t.graduatesOnly !== 'boolean') return bad(path + '.graduatesOnly');
      if (typeof t.fee !== 'string' || !t.fee.trim() || t.fee.includes('-') || !int(parseCoins(t.fee) ?? -1, 0, 2147483647)) return bad(path + '.fee');
    }
    return { success: true, data: c };
  },
};
export const settings = (dir: string, log: (s: string) => void) => loadConfig(dir, 'ministry', schema, defaults, log);
