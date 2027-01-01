import { controlKey } from '@spellbox/sdk';
import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

/** Everything a member of a force can be allowed to do. Each one is unlocked at a grade. */
export const POWERS = ['restrain', 'escort', 'search', 'wand', 'cell', 'fine', 'azkaban', 'warrant', 'records', 'pardon'] as const;
export type Power = (typeof POWERS)[number];

export interface Charge {
  /** What the case file and the wanted poster say. Translated unless you rename it. */
  label: string;
  /** In Knuts once loaded ("25g" in the file). */
  fine: number;
  /** Minutes in Azkaban. 0 means it's a fine-only offence. */
  minutes: number;
}

export interface Spot { x: number; y: number; z: number }

export interface AurorConfig {
  /** The key that opens the Auror Office. Players can move it under Controls. F9 and F12 can't be used. */
  key: string;
  /** Only work while on duty (/duty). */
  dutyRequired: boolean;
  /** Which jobs are law enforcement, and the lowest grade (from jobs.json) that gets each power. Leave a power out and nobody in that job has it. */
  forces: Record<string, Partial<Record<Power, number>>>;
  /** How close an officer has to be for anything hands-on, in cm. */
  reach: number;
  restrain: {
    /** How long casting Incarcerous takes, in ms. */
    castMs: number;
    /** Tied-up players can struggle to break loose. */
    struggle: boolean;
    /** How long one struggle takes, in ms. */
    struggleMs: number;
    /** Chance one struggle works, 0 to 1. */
    breakChance: number;
    /** Seconds between struggles. */
    struggleCooldown: number;
    /** An AnimSequence path to hold a tied-up player in, or "" for none. */
    clip: string;
    /** Keep them restrained if they log out (they come back tied up where they were). */
    keepOnLogout: boolean;
  };
  escort: {
    /** How far behind the officer they walk, in cm. */
    distance: number;
  };
  search: {
    /** Items an officer can seize. Everything else is only looked at. */
    contraband: string[];
    /** Officers of this grade or higher can seize anything. -1 for nobody. */
    seizeAnythingFrom: number;
    /** What a seizure of contraband pays, once per suspect every `cooldownMinutes`. Knuts once loaded. */
    bounty: {
      enabled: boolean;
      /** "officer" pays whoever made the seizure, "treasury" pays the Ministry treasury. */
      payTo: 'officer' | 'treasury';
      /** By class of contraband: C is the mildest, A the worst. */
      classC: number;
      classB: number;
      classA: number;
      /** Minutes before the same suspect is worth another bounty to the same officer. */
      cooldownMinutes: number;
    };
  };
  investigations: {
    /** Crime reports and the evidence locker in the Office. */
    enabled: boolean;
    /** How many reports stay open at once. The oldest goes cold when a new one would go over. */
    maxOpen: number;
  };
  cells: {
    /** The longest anyone can be kept in a holding cell, in minutes. */
    maxMinutes: number;
    /** How long a cell holds someone if the officer doesn't say, in minutes. */
    defaultMinutes: number;
    /** How far a prisoner can wander from the middle of the cell, in cm. */
    radius: number;
  };
  azkaban: {
    /** The longest sentence, in minutes. Only time online counts. */
    maxMinutes: number;
    /** How far a prisoner can wander from the Azkaban spot, in cm. */
    radius: number;
  };
  fines: {
    /** The biggest fine one case can hand out (Knuts once loaded). */
    max: number;
    /** "vanish" takes the money out of the game. "treasury" keeps it in the Ministry treasury, which the Office can see. */
    mode: 'vanish' | 'treasury';
    /** Take what's missing from the Gringotts vault when the purse runs short. */
    fromVault: boolean;
  };
  /** Every charge an officer can pick. Fines and minutes add up across the charges on a case. */
  charges: Record<string, Charge>;
  warrants: {
    /** The biggest reward a warrant can carry (Knuts once loaded). */
    maxReward: number;
    /** On-duty officers hear about it when someone with a warrant comes into town. */
    announceArrivals: boolean;
  };
  billboards: {
    /** Fill sb-billboards boards with wanted posters. */
    enabled: boolean;
    /** Boards whose name has this in it get the posters. */
    match: string;
    /** When nobody is wanted, the boards say so instead. */
    emptyNotice: boolean;
  };
  backup: {
    /** How long a call for backup stays on the map, in seconds. */
    seconds: number;
    /** Seconds between calls from the same officer. */
    cooldown: number;
  };
}

export const DEFAULTS = {
  key: 'f5',
  dutyRequired: true,
  forces: {
    auror: { restrain: 0, escort: 0, search: 0, wand: 0, cell: 0, fine: 0, records: 0, azkaban: 1, warrant: 2, pardon: 3 },
    mlep: { restrain: 0, escort: 0, search: 0, cell: 0, fine: 0, records: 0, wand: 1, warrant: 2 },
  },
  reach: 250,
  restrain: { castMs: 1500, struggle: true, struggleMs: 5000, breakChance: 0.2, struggleCooldown: 30, clip: '', keepOnLogout: true },
  escort: { distance: 140 },
  search: { contraband: ['dark_artefact'], seizeAnythingFrom: 2, bounty: { enabled: true, payTo: 'officer', classC: '1g', classB: '3g', classA: '8g', cooldownMinutes: 30 } },
  investigations: { enabled: true, maxOpen: 60 },
  cells: { maxMinutes: 15, defaultMinutes: 5, radius: 180 },
  azkaban: { maxMinutes: 60, radius: 1500 },
  fines: { max: '1000g', mode: 'vanish', fromVault: true },
  charges: {
    disturbance: { label: 'Disturbing the peace', fine: '10g', minutes: 0 },
    hexing: { label: 'Hexing another witch or wizard', fine: '25g', minutes: 0 },
    apparition: { label: 'Apparating without a licence', fine: '20g', minutes: 0 },
    muggle_artefacts: { label: 'Misuse of Muggle artefacts', fine: '30g', minutes: 0 },
    theft: { label: 'Theft', fine: '40g', minutes: 5 },
    resisting: { label: 'Resisting arrest', fine: '20g', minutes: 5 },
    assault: { label: 'Cursing another witch or wizard', fine: '50g', minutes: 10 },
    dark_artefact: { label: 'Possession of a dark artefact', fine: '75g', minutes: 10 },
    impersonation: { label: 'Impersonating a Ministry official', fine: '60g', minutes: 10 },
    animagus: { label: 'Being an unregistered Animagus', fine: '100g', minutes: 15 },
    secrecy: { label: 'Breaching the Statute of Secrecy', fine: '150g', minutes: 20 },
    unforgivable: { label: 'Use of an Unforgivable Curse', fine: '500g', minutes: 60 },
    contraband: { label: 'Possession of Non-Tradeable Goods', fine: '30g', minutes: 5 },
    trafficking: { label: 'Trading in Non-Tradeable Goods', fine: '80g', minutes: 10 },
    illicit_brewing: { label: 'Brewing illicit potions', fine: '60g', minutes: 10 },
    smuggling: { label: 'Smuggling', fine: '70g', minutes: 10 },
    unlawful_restraint: { label: 'Unlawfully binding a witch or wizard', fine: '40g', minutes: 5 },
    robbery: { label: 'Robbery', fine: '90g', minutes: 15 },
  },
  warrants: { maxReward: '500g', announceArrivals: true },
  billboards: { enabled: true, match: 'wanted', emptyNotice: true },
  backup: { seconds: 180, cooldown: 30 },
};

type Issue = { path: PropertyKey[]; message: string };
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A hand-rolled check (no zod in resources): every field falls back to its default, bad ones are named. */
export const aurorSchema: ConfigSchema<AurorConfig> = {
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
    const str = (src: Obj, def: Obj, k: string, path: string[], test: RegExp, hint: string) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'string' || !test.test(v)) { issues.push({ path, message: hint }); return def[k] as string; }
      return v;
    };
    const money = (src: Obj, def: Obj, k: string, path: string[]) => {
      const n = parseCoins(src[k] ?? def[k]);
      if (n === null || n < 0) { issues.push({ path, message: 'should be an amount like "25g" or "3g 4s"' }); return parseCoins(def[k])!; }
      return n;
    };

    // forces
    const forces: AurorConfig['forces'] = {};
    const rawForces = isObj(r.forces) ? r.forces : D.forces;
    for (const [job, powers] of Object.entries(rawForces as Obj)) {
      if (!isObj(powers)) { issues.push({ path: ['forces', job], message: 'should be { "power": lowest grade, ... }' }); continue; }
      const out: Partial<Record<Power, number>> = {};
      for (const [p, g] of Object.entries(powers)) {
        if (!(POWERS as readonly string[]).includes(p)) { issues.push({ path: ['forces', job, p], message: `isn't a power. Pick from: ${POWERS.join(', ')}` }); continue; }
        if (typeof g !== 'number' || !Number.isInteger(g) || g < 0) { issues.push({ path: ['forces', job, p], message: 'should be a grade number, 0 or more' }); continue; }
        out[p as Power] = g;
      }
      forces[job] = out;
    }

    // charges
    const charges: AurorConfig['charges'] = {};
    const rawCharges = isObj(r.charges) ? r.charges : D.charges;
    for (const [id, c] of Object.entries(rawCharges as Obj)) {
      const path = ['charges', id];
      if (!/^[a-z0-9_]{1,40}$/.test(id)) { issues.push({ path, message: 'charge ids are lower case letters, numbers and _' }); continue; }
      if (!isObj(c) || typeof c.label !== 'string' || !c.label.trim()) { issues.push({ path, message: 'needs a "label"' }); continue; }
      const fine = parseCoins(c.fine ?? 0);
      if (fine === null || fine < 0) { issues.push({ path: [...path, 'fine'], message: 'should be an amount like "25g"' }); continue; }
      const minutes = c.minutes ?? 0;
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0) { issues.push({ path: [...path, 'minutes'], message: 'should be whole minutes, 0 or more' }); continue; }
      charges[id] = { label: c.label.trim().slice(0, 80), fine, minutes };
    }
    if (!Object.keys(charges).length && !issues.length) issues.push({ path: ['charges'], message: 'needs at least one charge' });

    const [rs, ds] = sect('restrain');
    const [es, des] = sect('escort');
    const [ss, dss] = sect('search');
    const [cs, dcs] = sect('cells');
    const [as, das] = sect('azkaban');
    const [fs, dfs] = sect('fines');
    const [ws, dws] = sect('warrants');
    const [bs, dbs] = sect('billboards');
    const [ks, dks] = sect('backup');
    const [is, dis] = sect('investigations');
    const bs2: Obj = isObj(ss.bounty) ? ss.bounty : {};
    const dbs2: Obj = dss.bounty;
    const payTo = bs2.payTo ?? dbs2.payTo;
    if (payTo !== 'officer' && payTo !== 'treasury') issues.push({ path: ['search', 'bounty', 'payTo'], message: 'should be "officer" or "treasury"' });

    const contraband = ss.contraband ?? dss.contraband;
    if (!Array.isArray(contraband) || contraband.some((x) => typeof x !== 'string')) issues.push({ path: ['search', 'contraband'], message: 'should be a list of item names' });
    const mode = fs.mode ?? dfs.mode;
    if (mode !== 'vanish' && mode !== 'treasury') issues.push({ path: ['fines', 'mode'], message: 'should be "vanish" or "treasury"' });

    const c: AurorConfig = {
      key: str(r, D, 'key', ['key'], /^[a-z0-9_]{1,24}$/i, 'should be a key name like "f5" or "o" (not f9 or f12: the game keeps those)').toLowerCase(),
      dutyRequired: bool(r, D, 'dutyRequired', ['dutyRequired']),
      forces,
      reach: num(r, D, 'reach', ['reach'], 50, 2000),
      restrain: {
        castMs: num(rs, ds, 'castMs', ['restrain', 'castMs'], 0, 20000),
        struggle: bool(rs, ds, 'struggle', ['restrain', 'struggle']),
        struggleMs: num(rs, ds, 'struggleMs', ['restrain', 'struggleMs'], 500, 60000),
        breakChance: num(rs, ds, 'breakChance', ['restrain', 'breakChance'], 0, 1),
        struggleCooldown: num(rs, ds, 'struggleCooldown', ['restrain', 'struggleCooldown'], 0),
        clip: typeof (rs.clip ?? ds.clip) === 'string' ? String(rs.clip ?? ds.clip) : (issues.push({ path: ['restrain', 'clip'], message: 'should be an animation path or ""' }), ''),
        keepOnLogout: bool(rs, ds, 'keepOnLogout', ['restrain', 'keepOnLogout']),
      },
      escort: { distance: num(es, des, 'distance', ['escort', 'distance'], 50, 3000) },
      search: {
        contraband: Array.isArray(contraband) ? contraband.map(String) : [],
        seizeAnythingFrom: num(ss, dss, 'seizeAnythingFrom', ['search', 'seizeAnythingFrom'], -1),
        bounty: {
          enabled: bool(bs2, dbs2, 'enabled', ['search', 'bounty', 'enabled']),
          payTo: payTo === 'treasury' ? 'treasury' : 'officer',
          classC: money(bs2, dbs2, 'classC', ['search', 'bounty', 'classC']),
          classB: money(bs2, dbs2, 'classB', ['search', 'bounty', 'classB']),
          classA: money(bs2, dbs2, 'classA', ['search', 'bounty', 'classA']),
          cooldownMinutes: num(bs2, dbs2, 'cooldownMinutes', ['search', 'bounty', 'cooldownMinutes'], 0),
        },
      },
      investigations: {
        enabled: bool(is, dis, 'enabled', ['investigations', 'enabled']),
        maxOpen: num(is, dis, 'maxOpen', ['investigations', 'maxOpen'], 1, 500),
      },
      cells: {
        maxMinutes: num(cs, dcs, 'maxMinutes', ['cells', 'maxMinutes'], 1, 240),
        defaultMinutes: num(cs, dcs, 'defaultMinutes', ['cells', 'defaultMinutes'], 1, 240),
        radius: num(cs, dcs, 'radius', ['cells', 'radius'], 50, 5000),
      },
      azkaban: {
        maxMinutes: num(as, das, 'maxMinutes', ['azkaban', 'maxMinutes'], 1, 10080),
        radius: num(as, das, 'radius', ['azkaban', 'radius'], 100, 50000),
      },
      fines: { max: money(fs, dfs, 'max', ['fines', 'max']), mode: mode === 'treasury' ? 'treasury' : 'vanish', fromVault: bool(fs, dfs, 'fromVault', ['fines', 'fromVault']) },
      charges,
      warrants: { maxReward: money(ws, dws, 'maxReward', ['warrants', 'maxReward']), announceArrivals: bool(ws, dws, 'announceArrivals', ['warrants', 'announceArrivals']) },
      billboards: {
        enabled: bool(bs, dbs, 'enabled', ['billboards', 'enabled']),
        match: str(bs, dbs, 'match', ['billboards', 'match'], /^.{1,40}$/, 'should be a bit of a board name, like "wanted"'),
        emptyNotice: bool(bs, dbs, 'emptyNotice', ['billboards', 'emptyNotice']),
      },
      backup: { seconds: num(ks, dks, 'seconds', ['backup', 'seconds'], 10, 3600), cooldown: num(ks, dks, 'cooldown', ['backup', 'cooldown'], 0) },
    };
    if (['f9', 'f12', 'escape'].includes(c.key)) issues.push({ path: ['key'], message: 'the game keeps f9, f12 and escape for itself: pick another key' });
    if (issues.length) return { success: false, error: { issues } };
    c.key = controlKey('auror.key', c.key, DEFAULTS.key);
    return { success: true, data: c };
  },
};
