import { controlKey } from '@spellbox/sdk';
import { parseCoins, type JobDefinition } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

/** What the court's own job unlocks, each at a grade. */
export const BENCH_POWERS = ['record', 'prosecute', 'preside', 'overturn'] as const;
export type BenchPower = (typeof BENCH_POWERS)[number];

export const STAGES = ['opening', 'plea', 'prosecution', 'defence', 'closing', 'deliberation'] as const;
export const POINTS = ['bench', 'dock', 'prosecution', 'defence', 'witness', 'gallery', 'exit'] as const;
export type Point = (typeof POINTS)[number];

export interface CourtConfig {
  /** The key that opens the Wizengamot's papers for court staff and advocates. Everyone else uses /court. */
  key: string;
  /** Court staff and advocates only work while on duty (/duty). */
  dutyRequired: boolean;
  court: {
    /** The job (from jobs.json, or the one this resource adds) that sits on the bench. */
    job: string;
    /** The lowest grade that gets each power. */
    powers: Record<BenchPower, number>;
  };
  defence: {
    /** The job that defends. */
    job: string;
    /** The lowest grade that can take a brief. */
    grade: number;
    /** What the Ministry pays an advocate when a case they defended closes. Knuts once loaded. "0" for nothing. */
    legalAid: number;
  };
  referral: {
    /** The sb-auror power an officer needs to send someone up for trial. */
    aurorPower: string;
  };
  room: {
    /** What the courtroom is called until staff name one with /courtplace. */
    label: string;
    /** Everyone within this many cm of the bench is "in court": they hear the gavel and can be held in contempt. */
    radius: number;
  };
  dock: {
    /** The chair's chains: the bench can hold the accused in the dock during a hearing. */
    chains: boolean;
    /** How far the chains let them move, in cm. */
    radius: number;
  };
  summons: {
    /** Someone who answers a summons is taken straight to the dock. Off, they make their own way. */
    teleport: boolean;
    /** How long they get to answer, in seconds. */
    answerSeconds: number;
  };
  session: {
    /** A trial can't open until someone has taken the prosecution. */
    needsProsecutor: boolean;
    /** The bench can hear a case without the accused, once they've been summoned and this many minutes have passed. -1 for never. */
    absentAfterMinutes: number;
  };
  verdict: {
    /** "judge": the bench decides alone. "vote": members in court always vote. "auto": a vote when at least `quorum` members are in court. */
    mode: 'judge' | 'vote' | 'auto';
    quorum: number;
    /** How long members get to raise a hand, in seconds. */
    voteSeconds: number;
  };
  sentence: {
    /** The biggest fine the court can hand down on one case (Knuts once loaded). */
    maxFine: number;
    /** Azkaban time can go up to what the charges carry, times this. sb-auror's own azkaban.maxMinutes still caps it. */
    azkabanMultiplier: number;
    /** Someone convicted while away can be fined; with this on the bench can also put out a warrant for them. */
    absentWarrant: boolean;
  };
  contempt: {
    fine: number;
    /** Seconds before the same person can be held in contempt again. */
    cooldown: number;
  };
  appeals: {
    enabled: boolean;
    /** How many days after a case was filed it can still be appealed. */
    days: number;
    /** What lodging an appeal costs (Knuts once loaded). Kept by the Ministry whatever happens. */
    fee: number;
    /** An overturned conviction gives the fine back. */
    refundFines: boolean;
  };
  docket: {
    /** Anyone can read the court list and the record of a case. Off, only the people in it and the court can. */
    public: boolean;
    /** How many cases can wait at once. */
    maxOpen: number;
    /** How many open cases one person can have against them. */
    perAccused: number;
  };
  billboards: {
    /** Put the court list on sb-billboards boards. */
    enabled: boolean;
    /** Boards whose name has this in it get the list. */
    match: string;
  };
  /** Adds the two jobs below to the server when jobs.json doesn't have them. */
  addJobs: boolean;
}

export const DEFAULTS = {
  key: 'u',
  dutyRequired: true,
  court: { job: 'wizengamot', powers: { record: 0, prosecute: 1, preside: 2, overturn: 3 } },
  defence: { job: 'advocate', grade: 0, legalAid: '15g' },
  referral: { aurorPower: 'fine' },
  room: { label: 'Courtroom Ten', radius: 2500 },
  dock: { chains: true, radius: 150 },
  summons: { teleport: true, answerSeconds: 60 },
  session: { needsProsecutor: true, absentAfterMinutes: 5 },
  verdict: { mode: 'auto', quorum: 3, voteSeconds: 45 },
  sentence: { maxFine: '2500g', azkabanMultiplier: 2, absentWarrant: true },
  contempt: { fine: '25g', cooldown: 60 },
  appeals: { enabled: true, days: 7, fee: '10g', refundFines: true },
  docket: { public: true, maxOpen: 40, perAccused: 3 },
  billboards: { enabled: true, match: 'court' },
  addJobs: true,
};

/** The two workplaces, added with sb.jobs.define when the owner's jobs.json doesn't have them. Pay in Knuts. */
export const JOBS: Record<string, JobDefinition> = {
  wizengamot: {
    label: 'Wizengamot', dutyRequired: true, requires: { stage: 'graduate' },
    grades: {
      '0': { label: 'Court Scribe', pay: 493 * 28 },
      '1': { label: 'Interrogator', pay: 493 * 48 },
      '2': { label: 'Elder of the Wizengamot', pay: 493 * 75 },
      '3': { label: 'Chief Warlock', pay: 493 * 110, isBoss: true },
    },
  },
  advocate: {
    label: "Advocates' Chambers", dutyRequired: true, requires: { stage: 'graduate' },
    grades: {
      '0': { label: 'Junior Advocate', pay: 493 * 24 },
      '1': { label: 'Advocate', pay: 493 * 40 },
      '2': { label: 'Head of Chambers', pay: 493 * 65, isBoss: true },
    },
  },
};

type Issue = { path: PropertyKey[]; message: string };
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A hand-rolled check (no zod in resources): every field falls back to its default, bad ones are named. */
export const courtSchema: ConfigSchema<CourtConfig> = {
  safeParse(raw: unknown) {
    const issues: Issue[] = [];
    const r: Obj = isObj(raw) ? raw : {};
    const D = DEFAULTS as Obj;
    const sect = (k: string): [Obj, Obj, string] => [isObj(r[k]) ? r[k] : {}, D[k], k];
    const num = ([src, def, s]: [Obj, Obj, string], k: string, min: number, max = Infinity) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) { issues.push({ path: [s, k], message: `should be a number from ${min}${max < Infinity ? ` to ${max}` : ' up'}` }); return def[k] as number; }
      return v;
    };
    const bool = ([src, def, s]: [Obj, Obj, string], k: string) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'boolean') { issues.push({ path: [s, k], message: 'should be true or false' }); return def[k] as boolean; }
      return v;
    };
    const str = ([src, def, s]: [Obj, Obj, string], k: string, test: RegExp, hint: string) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'string' || !test.test(v)) { issues.push({ path: [s, k], message: hint }); return def[k] as string; }
      return v;
    };
    const money = ([src, def, s]: [Obj, Obj, string], k: string) => {
      const n = parseCoins(src[k] ?? def[k]);
      if (n === null || n < 0) { issues.push({ path: [s, k], message: 'should be an amount like "25g" or "3g 4s"' }); return parseCoins(def[k])!; }
      return n;
    };
    const JOB = /^[a-z0-9_]{1,48}$/;
    const jobHint = 'should be a job name from jobs.json (lower case letters, numbers and _)';

    const court = sect('court'), defence = sect('defence'), referral = sect('referral'), room = sect('room'), dock = sect('dock');
    const summons = sect('summons'), session = sect('session'), verdict = sect('verdict'), sentence = sect('sentence');
    const contempt = sect('contempt'), appeals = sect('appeals'), docket = sect('docket'), boards = sect('billboards');

    const rawPowers = isObj(court[0].powers) ? court[0].powers : {};
    const powers = {} as Record<BenchPower, number>;
    for (const p of BENCH_POWERS) {
      const g = rawPowers[p] ?? D.court.powers[p];
      if (typeof g !== 'number' || !Number.isInteger(g) || g < 0) { issues.push({ path: ['court', 'powers', p], message: 'should be a grade number, 0 or more' }); powers[p] = D.court.powers[p]; } else powers[p] = g;
    }
    for (const p of Object.keys(rawPowers)) if (!(BENCH_POWERS as readonly string[]).includes(p)) issues.push({ path: ['court', 'powers', p], message: `isn't a power. Pick from: ${BENCH_POWERS.join(', ')}` });

    const mode = verdict[0].mode ?? verdict[1].mode;
    if (!['judge', 'vote', 'auto'].includes(mode)) issues.push({ path: ['verdict', 'mode'], message: 'should be "judge", "vote" or "auto"' });
    const top: [Obj, Obj, string] = [r, D, ''];
    const key = (() => { const v = r.key ?? D.key; if (typeof v !== 'string' || !/^[a-z0-9_]{1,24}$/i.test(v)) { issues.push({ path: ['key'], message: 'should be a key name like "u" or "f11"' }); return D.key as string; } return v.toLowerCase(); })();
    if (['f9', 'f12', 'escape'].includes(key)) issues.push({ path: ['key'], message: 'the game keeps f9, f12 and escape for itself: pick another key' });
    const flag = (k: string) => { const v = r[k] ?? D[k]; if (typeof v !== 'boolean') { issues.push({ path: [k], message: 'should be true or false' }); return D[k] as boolean; } return v; };
    void top;

    const c: CourtConfig = {
      key: controlKey('wizengamot.key', key, DEFAULTS.key),
      dutyRequired: flag('dutyRequired'),
      court: { job: str(court, 'job', JOB, jobHint), powers },
      defence: { job: str(defence, 'job', JOB, jobHint), grade: num(defence, 'grade', 0, 50), legalAid: money(defence, 'legalAid') },
      referral: { aurorPower: str(referral, 'aurorPower', /^(restrain|escort|search|wand|cell|fine|azkaban|warrant|records|pardon)$/, 'should be an sb-auror power, like "fine" or "warrant"') },
      room: { label: str(room, 'label', /^.{1,60}$/, 'should be a name, like "Courtroom Ten"'), radius: num(room, 'radius', 300, 20000) },
      dock: { chains: bool(dock, 'chains'), radius: num(dock, 'radius', 40, 2000) },
      summons: { teleport: bool(summons, 'teleport'), answerSeconds: num(summons, 'answerSeconds', 10, 110) },
      session: { needsProsecutor: bool(session, 'needsProsecutor'), absentAfterMinutes: num(session, 'absentAfterMinutes', -1, 10080) },
      verdict: { mode: ['judge', 'vote', 'auto'].includes(mode) ? mode : 'auto', quorum: num(verdict, 'quorum', 1, 50), voteSeconds: num(verdict, 'voteSeconds', 10, 110) },
      sentence: { maxFine: money(sentence, 'maxFine'), azkabanMultiplier: num(sentence, 'azkabanMultiplier', 1, 10), absentWarrant: bool(sentence, 'absentWarrant') },
      contempt: { fine: money(contempt, 'fine'), cooldown: num(contempt, 'cooldown', 0) },
      appeals: { enabled: bool(appeals, 'enabled'), days: num(appeals, 'days', 1, 365), fee: money(appeals, 'fee'), refundFines: bool(appeals, 'refundFines') },
      docket: { public: bool(docket, 'public'), maxOpen: num(docket, 'maxOpen', 1, 500), perAccused: num(docket, 'perAccused', 1, 20) },
      billboards: { enabled: bool(boards, 'enabled'), match: str(boards, 'match', /^.{1,40}$/, 'should be a bit of a board name, like "court"') },
      addJobs: flag('addJobs'),
    };
    if (c.court.job === c.defence.job) issues.push({ path: ['defence', 'job'], message: 'the defence needs a different job from the bench' });
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
