import { controlKey } from '@spellbox/sdk';
import { coins, parseCoins, type JobDefinition } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';
import { LIMITS } from '../shared/article.js';

export interface Spot { area: string; x: number; y: number; z: number }

export interface ProphetConfig {
  /** The job (sb-core's jobs.json) whose members are the paper's staff. */
  job: string;
  /** Add the job below to the server when jobs.json doesn't have one by that name. */
  defineJob: boolean;
  /** The lowest grade of the job that may do each thing. The top grade can always do all of them. */
  grades: {
    /** Write stories and hand them in. */
    write: number;
    /** Read what was handed in, edit it, approve it, send it back or spike it. */
    review: number;
    /** Put an edition together and send it to press. */
    publish: number;
    /** Set the cover price, pull printed stories and see the till. */
    manage: number;
  };
  /** Staff must be on duty to use the newsroom. */
  dutyRequired: boolean;
  /** What a copy costs until the Editor-in-Chief says otherwise, in Knuts. */
  price: number;
  /** The most the Editor-in-Chief can charge for a copy, in Knuts. */
  maxPrice: number;
  edition: {
    minArticles: number;
    maxArticles: number;
    /** Minutes that must pass between two editions. 0 for none. */
    cooldownMinutes: number;
    /** Tell everyone in play when a new edition is out. */
    announce: boolean;
  };
  article: {
    headline: number;
    strap: number;
    /** Letters in the body of one story. */
    maxChars: number;
    /** Stories one reporter can have unpublished at once (drafts, handed in, approved). */
    maxOpen: number;
  };
  pictures: {
    enabled: boolean;
    /** Sites a picture may come from ("imgur.com" covers i.imgur.com). Empty allows any https link. */
    hosts: string[];
    /** Pictures on one story. */
    max: number;
  };
  pay: {
    /** Paid into the writer's vault for each of their stories that goes to press, in Knuts. */
    perArticle: number;
    /** Paid on top for the front page story, in Knuts. */
    leadBonus: number;
  };
  stands: {
    /** How close to a newsstand you have to stand, in cm. */
    reach: number;
    /** How many earlier editions a stand still sells beside the newest. */
    backIssues: number;
  };
  /** Delivery by owl: the new edition arrives by owl post (or straight into the satchel) and is paid for from the vault. */
  subscriptions: boolean;
  /** Words a story can't be handed in with. Whole words, any case. */
  bannedWords: string[];
  newsroom: {
    /** A key that opens the newsroom for staff ("f11"). Empty for none: /newsroom and the quick menu always work. */
    key: string;
  };
}

export const PROPHET_JOB: JobDefinition = {
  label: 'The Daily Prophet', open: true, requires: { stage: 'graduate' },
  grades: {
    '0': { label: 'Cub Reporter', pay: coins(12) },
    '1': { label: 'Reporter', pay: coins(20) },
    '2': { label: 'Special Correspondent', pay: coins(30) },
    '3': { label: 'Sub-Editor', pay: coins(42) },
    '4': { label: 'Editor-in-Chief', pay: coins(60), isBoss: true },
  },
};

/** What a fresh config/prophet.json is written with. */
export const DEFAULTS = {
  job: 'prophet',
  defineJob: true,
  grades: { write: 0, review: 3, publish: 3, manage: 4 },
  dutyRequired: false,
  price: '5k',
  maxPrice: '1g',
  edition: { minArticles: 1, maxArticles: 12, cooldownMinutes: 0, announce: true },
  article: { headline: LIMITS.headline, strap: LIMITS.strap, maxChars: LIMITS.chars, maxOpen: 12 },
  pictures: { enabled: true, hosts: [] as string[], max: LIMITS.pictures },
  pay: { perArticle: '2g', leadBonus: '1g' },
  stands: { reach: 350, backIssues: 3 },
  subscriptions: true,
  bannedWords: [] as string[],
  newsroom: { key: '' },
};

export const ID = /^[a-z0-9_-]{1,40}$/;
/** Keys the game keeps for itself, or that other Spell-Box screens can't share. */
const KEY = /^(?!f9$|f12$|esc$|escape$)[a-z0-9]{1,12}$/;

type Issue = { path: PropertyKey[]; message: string };

export const prophetSchema: ConfigSchema<ProphetConfig> = {
  safeParse(value: unknown) {
    const issues: Issue[] = [];
    const bad = (path: string, message: string) => { issues.push({ path: path.split('.'), message }); };
    const given = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, any>;
    const part = (name: keyof typeof DEFAULTS) => {
      const g = given[name];
      if (g !== undefined && (!g || typeof g !== 'object' || Array.isArray(g))) bad(name, 'should be an object');
      return { ...(DEFAULTS[name] as object), ...(g && typeof g === 'object' && !Array.isArray(g) ? g : {}) } as Record<string, any>;
    };
    const whole = (path: string, v: unknown, min: number, max: number): number => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) { bad(path, `should be a whole number from ${min} to ${max}`); return min; }
      return n;
    };
    const money = (path: string, v: unknown, min = 0): number => {
      const n = typeof v === 'string' || typeof v === 'number' ? parseCoins(v) : null;
      if (n === null || n < min || n > coins(100_000)) { bad(path, 'should be an amount of coin, like "5k", "2s" or "1g 3s"'); return min; }
      return n;
    };
    const flag = (path: string, v: unknown): boolean => {
      if (typeof v !== 'boolean') bad(path, 'should be true or false');
      return v === true;
    };
    const words = (path: string, v: unknown, max: number): string[] => {
      if (!Array.isArray(v) || v.some((w) => typeof w !== 'string') || v.length > max) { bad(path, `should be a list of up to ${max} pieces of text`); return []; }
      return (v as string[]).map((w) => w.trim().toLowerCase()).filter(Boolean);
    };

    const job = typeof given.job === 'string' ? given.job : DEFAULTS.job;
    if (!/^[a-z0-9_]{1,48}$/.test(job)) bad('job', 'should be the id of a job: lowercase letters, numbers and _');

    const g = part('grades');
    const grades = { write: whole('grades.write', g.write, 0, 20), review: whole('grades.review', g.review, 0, 20), publish: whole('grades.publish', g.publish, 0, 20), manage: whole('grades.manage', g.manage, 0, 20) };

    const price = money('price', given.price ?? DEFAULTS.price);
    const maxPrice = money('maxPrice', given.maxPrice ?? DEFAULTS.maxPrice);
    if (price > maxPrice) bad('price', 'is more than maxPrice');

    const e = part('edition');
    const edition = {
      minArticles: whole('edition.minArticles', e.minArticles, 1, 40), maxArticles: whole('edition.maxArticles', e.maxArticles, 1, 40),
      cooldownMinutes: whole('edition.cooldownMinutes', e.cooldownMinutes, 0, 10_080), announce: flag('edition.announce', e.announce),
    };
    if (edition.minArticles > edition.maxArticles) bad('edition.minArticles', 'is more than edition.maxArticles');

    const a = part('article');
    const article = {
      headline: whole('article.headline', a.headline, 20, 140), strap: whole('article.strap', a.strap, 0, 240),
      maxChars: whole('article.maxChars', a.maxChars, 200, 20_000), maxOpen: whole('article.maxOpen', a.maxOpen, 1, 100),
    };

    const pic = part('pictures');
    const hosts = words('pictures.hosts', pic.hosts, 40).map((h) => h.replace(/^https?:\/\//, '').replace(/\/.*$/, ''));
    if (hosts.some((h) => !/^[a-z0-9.-]{3,100}$/.test(h))) bad('pictures.hosts', 'should be site names like "imgur.com"');
    const pictures = { enabled: flag('pictures.enabled', pic.enabled), hosts, max: whole('pictures.max', pic.max, 0, 6) };

    const pay = part('pay');
    const s = part('stands');
    const n = part('newsroom');
    const key = typeof n.key === 'string' ? n.key.trim().toLowerCase() : '';
    if (typeof n.key !== 'string' || (key && !KEY.test(key))) bad('newsroom.key', 'should be a key name like "f11", or "" for none (F9, F12 and Esc are the game\'s)');

    if (issues.length) return { success: false as const, error: { issues } };
    return {
      success: true as const,
      data: {
        job, defineJob: flag('defineJob', given.defineJob ?? DEFAULTS.defineJob), grades,
        dutyRequired: flag('dutyRequired', given.dutyRequired ?? DEFAULTS.dutyRequired),
        price, maxPrice, edition, article, pictures,
        pay: { perArticle: money('pay.perArticle', pay.perArticle), leadBonus: money('pay.leadBonus', pay.leadBonus) },
        stands: { reach: whole('stands.reach', s.reach, 50, 5000), backIssues: whole('stands.backIssues', s.backIssues, 0, 50) },
        subscriptions: flag('subscriptions', given.subscriptions ?? DEFAULTS.subscriptions),
        bannedWords: words('bannedWords', given.bannedWords ?? DEFAULTS.bannedWords, 500),
        newsroom: { key: controlKey('prophet.newsroom.key', key, '') },
      },
    };
  },
};
