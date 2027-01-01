import { controlKey } from '@spellbox/sdk';
import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

/** Everything a Healer can be allowed to do. Each one is unlocked at a grade. */
export const POWERS = ['treat', 'revive', 'admit', 'discharge', 'records', 'dispensary', 'report'] as const;
export type Power = (typeof POWERS)[number];

export interface Spot { x: number; y: number; z: number }

export interface Remedy {
  /** Share of full health it gives back, 0 to 100. */
  heal: number;
  /** The share of full health someone who's down stands up with, or null when it can't bring anyone round. */
  revive: number | null;
  /** How long giving it takes, in ms. */
  castMs: number;
}

export interface MungosConfig {
  /** The key that opens the Healer's Office. Players can move it under Controls. F9 and F12 can't be used. */
  key: string;
  /** Only work while on duty (/duty). */
  dutyRequired: boolean;
  /** Which jobs are Healers, and the lowest grade (from jobs.json) that gets each power. Leave a power out and nobody in that job has it. */
  staff: Record<string, Partial<Record<Power, number>>>;
  /** How close a Healer has to be to lay hands on someone, in cm. */
  reach: number;
  wounded: {
    /** Off: the game respawns people as it always did, and Healers only treat the injured. */
    enabled: boolean;
    /** How long someone lies wounded before they're carried to the ward by themselves, in seconds. */
    bleedOutSeconds: number;
    /** How long before they may ask for the ward themselves while a Healer is on duty, in seconds. */
    waitSeconds: number;
    /** The same wait when no Healer is on duty. */
    waitSecondsNoHealers: number;
    /** Students wait for help too (they wake in the hospital wing). Off: students respawn the game's way. */
    students: boolean;
    /** Logging out while wounded: "ward" wakes them in the ward when they're back (with the bill), "forgive" lets it go. */
    logout: 'ward' | 'forgive';
  };
  /** Rennervate: bringing someone round with a wand and nothing else. */
  revive: {
    castMs: number;
    /** Share of full health they stand up with. */
    health: number;
  };
  /** Episkey: mending someone with a wand and nothing else. */
  treat: {
    castMs: number;
    /** Share of full health it gives back. */
    heal: number;
    /** Seconds before the same Healer can cast it again. Potions have no wait. */
    cooldownSeconds: number;
  };
  /** Anyone carrying a remedy that can bring someone round may use it on the wounded. */
  firstAid: {
    enabled: boolean;
    /** Only while no Healer is on duty. */
    onlyWithoutHealers: boolean;
  };
  /** Items Healers can treat with. Ones that don't exist on this server are skipped. */
  remedies: Record<string, Remedy>;
  ward: {
    /** How long a patient rests before they're let out, in seconds. 0 lets them walk straight out. */
    restSeconds: number;
    /** Share of full health they leave with when nobody treated them. */
    health: number;
    /** How far a resting patient can wander from the bed, in cm. */
    radius: number;
  };
  fees: {
    /** What waking in the ward costs (Knuts once loaded). */
    ward: number;
    /** What a Healer bringing you round costs. */
    revive: number;
    /** What a Healer treating you costs. */
    treat: number;
    /** Students pay too. */
    students: boolean;
    /** Take what's missing from the Gringotts vault when the purse runs short. What's still missing is let go. */
    fromVault: boolean;
    /** "vanish" takes the money out of the game. "fund" keeps it in the hospital fund, which the Healer-in-Charge can see. */
    mode: 'vanish' | 'fund';
  };
  /** What the hospital pays a Healer on top of their wage. */
  pay: {
    revive: number;
    treat: number;
    /** Minutes before the same patient earns the same Healer another payment. */
    cooldownMinutes: number;
  };
  /** What Healers can draw from the hospital stores, and what each costs them (Knuts once loaded). Empty closes the stores. */
  dispensary: Record<string, number>;
  /** The most of one remedy a Healer can be carrying when they draw more. */
  dispensaryLimit: number;
  auror: {
    /** Healers with the "report" power can send a patient's wounds to the Auror Office (sb-auror). */
    reports: boolean;
  };
}

export const DEFAULTS = {
  key: 'k',
  dutyRequired: true,
  staff: {
    healer: { treat: 0, revive: 0, records: 0, dispensary: 0, admit: 1, discharge: 1, report: 1 },
  },
  reach: 300,
  wounded: { enabled: true, bleedOutSeconds: 300, waitSeconds: 120, waitSecondsNoHealers: 20, students: true, logout: 'ward' },
  revive: { castMs: 8000, health: 25 },
  treat: { castMs: 4000, heal: 30, cooldownSeconds: 45 },
  firstAid: { enabled: true, onlyWithoutHealers: true },
  remedies: {
    wiggenweld_potion: { heal: 40, revive: null, castMs: 2000 },
    essence_of_dittany: { heal: 70, revive: 50, castMs: 3000 },
    blood_replenishing_potion: { heal: 100, revive: 80, castMs: 3000 },
  },
  ward: { restSeconds: 45, health: 60, radius: 250 },
  fees: { ward: '10g', revive: '0', treat: '0', students: false, fromVault: true, mode: 'vanish' },
  pay: { revive: '6g', treat: '2g', cooldownMinutes: 10 },
  dispensary: { wiggenweld_potion: '1g', essence_of_dittany: '3g', blood_replenishing_potion: '5g' },
  dispensaryLimit: 5,
  auror: { reports: true },
};

type Issue = { path: PropertyKey[]; message: string };
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ITEM = /^[a-z0-9_]{1,64}$/;

/** A hand-rolled check (no zod in resources): every field falls back to its default, bad ones are named. */
export const mungosSchema: ConfigSchema<MungosConfig> = {
  safeParse(raw: unknown) {
    const issues: Issue[] = [];
    const r: Obj = isObj(raw) ? raw : {};
    const D = DEFAULTS as Obj;
    const sect = (k: string): [Obj, Obj] => [isObj(r[k]) ? r[k] : {}, D[k]];

    const num = (src: Obj, def: Obj, k: string, path: string[], min: number, max = Infinity) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) { issues.push({ path, message: `should be a number from ${min}${max < Infinity ? ` to ${max}` : ' up'}` }); return def[k] as number; }
      return v;
    };
    const bool = (src: Obj, def: Obj, k: string, path: string[]) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'boolean') { issues.push({ path, message: 'should be true or false' }); return def[k] as boolean; }
      return v;
    };
    const money = (src: Obj, def: Obj, k: string, path: string[]) => {
      const n = parseCoins(src[k] ?? def[k]);
      if (n === null || n < 0) { issues.push({ path, message: 'should be an amount like "10g" or "3g 4s"' }); return parseCoins(def[k])!; }
      return n;
    };

    // staff
    const staff: MungosConfig['staff'] = {};
    const rawStaff = isObj(r.staff) ? r.staff : D.staff;
    for (const [job, powers] of Object.entries(rawStaff as Obj)) {
      if (!isObj(powers)) { issues.push({ path: ['staff', job], message: 'should be { "power": lowest grade, ... }' }); continue; }
      const out: Partial<Record<Power, number>> = {};
      for (const [p, g] of Object.entries(powers)) {
        if (!(POWERS as readonly string[]).includes(p)) { issues.push({ path: ['staff', job, p], message: `isn't a power. Pick from: ${POWERS.join(', ')}` }); continue; }
        if (typeof g !== 'number' || !Number.isInteger(g) || g < 0) { issues.push({ path: ['staff', job, p], message: 'should be a grade number, 0 or more' }); continue; }
        out[p as Power] = g;
      }
      staff[job] = out;
    }

    // remedies
    const remedies: MungosConfig['remedies'] = {};
    const rawRemedies = isObj(r.remedies) ? r.remedies : D.remedies;
    for (const [item, m] of Object.entries(rawRemedies as Obj)) {
      const path = ['remedies', item];
      if (!ITEM.test(item)) { issues.push({ path, message: 'item names are lower case letters, numbers and _' }); continue; }
      if (!isObj(m)) { issues.push({ path, message: 'should be { "heal": 40, "revive": null, "castMs": 2000 }' }); continue; }
      const heal = m.heal ?? 0;
      if (typeof heal !== 'number' || !(heal >= 0 && heal <= 100)) { issues.push({ path: [...path, 'heal'], message: 'should be a share of full health, 0 to 100' }); continue; }
      const revive = m.revive ?? null;
      if (revive !== null && (typeof revive !== 'number' || !(revive >= 1 && revive <= 100))) { issues.push({ path: [...path, 'revive'], message: 'should be null, or the share of full health they stand up with (1 to 100)' }); continue; }
      const castMs = m.castMs ?? 2000;
      if (typeof castMs !== 'number' || !(castMs >= 0 && castMs <= 60000)) { issues.push({ path: [...path, 'castMs'], message: 'should be milliseconds, 0 to 60000' }); continue; }
      if (heal <= 0 && revive === null) { issues.push({ path, message: 'does nothing: give it a "heal" or a "revive"' }); continue; }
      remedies[item] = { heal, revive, castMs };
    }

    // dispensary
    const dispensary: MungosConfig['dispensary'] = {};
    const rawStores = isObj(r.dispensary) ? r.dispensary : D.dispensary;
    for (const [item, price] of Object.entries(rawStores as Obj)) {
      const n = parseCoins(price);
      if (!ITEM.test(item) || n === null || n < 0) { issues.push({ path: ['dispensary', item], message: 'should be "item_name": "price", like "wiggenweld_potion": "1g"' }); continue; }
      dispensary[item] = n;
    }

    const [ws, dws] = sect('wounded');
    const [rs, drs] = sect('revive');
    const [ts, dts] = sect('treat');
    const [fa, dfa] = sect('firstAid');
    const [wd, dwd] = sect('ward');
    const [fs, dfs] = sect('fees');
    const [ps, dps] = sect('pay');
    const [as, das] = sect('auror');

    const logout = ws.logout ?? dws.logout;
    if (logout !== 'ward' && logout !== 'forgive') issues.push({ path: ['wounded', 'logout'], message: 'should be "ward" or "forgive"' });
    const mode = fs.mode ?? dfs.mode;
    if (mode !== 'vanish' && mode !== 'fund') issues.push({ path: ['fees', 'mode'], message: 'should be "vanish" or "fund"' });
    const key = r.key ?? D.key;
    if (typeof key !== 'string' || !/^[a-z0-9_]{1,24}$/i.test(key)) issues.push({ path: ['key'], message: 'should be a key name like "k" or "f5" (not f9 or f12: the game keeps those)' });
    else if (['f9', 'f12', 'escape'].includes(key.toLowerCase())) issues.push({ path: ['key'], message: 'the game keeps f9, f12 and escape for itself: pick another key' });

    const c: MungosConfig = {
      key: typeof key === 'string' ? controlKey('stmungos.key', key.toLowerCase(), DEFAULTS.key) : D.key,
      dutyRequired: bool(r, D, 'dutyRequired', ['dutyRequired']),
      staff,
      reach: num(r, D, 'reach', ['reach'], 50, 2000),
      wounded: {
        enabled: bool(ws, dws, 'enabled', ['wounded', 'enabled']),
        bleedOutSeconds: num(ws, dws, 'bleedOutSeconds', ['wounded', 'bleedOutSeconds'], 10, 3600),
        waitSeconds: num(ws, dws, 'waitSeconds', ['wounded', 'waitSeconds'], 0, 3600),
        waitSecondsNoHealers: num(ws, dws, 'waitSecondsNoHealers', ['wounded', 'waitSecondsNoHealers'], 0, 3600),
        students: bool(ws, dws, 'students', ['wounded', 'students']),
        logout: logout === 'forgive' ? 'forgive' : 'ward',
      },
      revive: { castMs: num(rs, drs, 'castMs', ['revive', 'castMs'], 0, 60000), health: num(rs, drs, 'health', ['revive', 'health'], 1, 100) },
      treat: {
        castMs: num(ts, dts, 'castMs', ['treat', 'castMs'], 0, 60000),
        heal: num(ts, dts, 'heal', ['treat', 'heal'], 1, 100),
        cooldownSeconds: num(ts, dts, 'cooldownSeconds', ['treat', 'cooldownSeconds'], 0, 3600),
      },
      firstAid: { enabled: bool(fa, dfa, 'enabled', ['firstAid', 'enabled']), onlyWithoutHealers: bool(fa, dfa, 'onlyWithoutHealers', ['firstAid', 'onlyWithoutHealers']) },
      remedies,
      ward: {
        restSeconds: num(wd, dwd, 'restSeconds', ['ward', 'restSeconds'], 0, 3600),
        health: num(wd, dwd, 'health', ['ward', 'health'], 1, 100),
        radius: num(wd, dwd, 'radius', ['ward', 'radius'], 50, 5000),
      },
      fees: {
        ward: money(fs, dfs, 'ward', ['fees', 'ward']),
        revive: money(fs, dfs, 'revive', ['fees', 'revive']),
        treat: money(fs, dfs, 'treat', ['fees', 'treat']),
        students: bool(fs, dfs, 'students', ['fees', 'students']),
        fromVault: bool(fs, dfs, 'fromVault', ['fees', 'fromVault']),
        mode: mode === 'fund' ? 'fund' : 'vanish',
      },
      pay: {
        revive: money(ps, dps, 'revive', ['pay', 'revive']),
        treat: money(ps, dps, 'treat', ['pay', 'treat']),
        cooldownMinutes: num(ps, dps, 'cooldownMinutes', ['pay', 'cooldownMinutes'], 0),
      },
      dispensary,
      dispensaryLimit: num(r, D, 'dispensaryLimit', ['dispensaryLimit'], 1, 100),
      auror: { reports: bool(as, das, 'reports', ['auror', 'reports']) },
    };
    if (c.wounded.waitSeconds > c.wounded.bleedOutSeconds) issues.push({ path: ['wounded', 'waitSeconds'], message: 'can\'t be longer than bleedOutSeconds' });
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
