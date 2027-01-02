import { z } from 'zod';
import { parseCoins } from '@spellbox/sdk';

/** Where the server counter lives. */
export const COUNTER_URL = 'https://spellbox-stats.spellbox.workers.dev';

/** Money in config: a number means Galleons, or write it out like "5g 3s 2k". Becomes Knuts. */
export const coinsSchema = z.union([z.number().min(0), z.string()]).transform((v, ctx) => {
  const k = parseCoins(v);
  if (k === null || k < 0) {
    ctx.addIssue({ code: 'custom', message: `"${v}" isn't an amount of money. Try 25, "25g" or "2g 5s 10k".` });
    return z.NEVER;
  }
  return k;
});

const house = z.enum(['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin']);
const grade = z.enum(['O', 'E', 'A', 'P', 'D', 'T']);
const stage = z.enum(['student', 'graduate']);

const requirements = z.object({
  stage: stage.optional(),
  newts: z.record(z.string(), grade).optional(),
  owls: z.record(z.string(), grade).optional(),
  minYear: z.number().int().min(1).max(7).optional(),
  house: z.array(z.enum(['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin', 'Unaffiliated'])).optional(),
  level: z.number().int().min(1).max(1000).optional(),
}).strict();

/** A game character id ("EleazarFig"), or "*" for any. */
const npcLookId = z.string().regex(/^(\*|[A-Za-z0-9_]{1,64})$/);

export const coreConfigSchema = z.object({
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  database: z.object({
    /** mysql (MySQL 8 / MariaDB 10.6+) for real servers. sqlite is only for local testing. */
    driver: z.enum(['sqlite', 'mysql']).default('mysql'),
    sqlite: z.object({ file: z.string().default('spellbox.db') }).prefault({}),
    mysql: z.object({
      host: z.string().default('127.0.0.1'),
      port: z.number().int().default(3306),
      user: z.string().default('spellbox'),
      password: z.string().default(''),
      database: z.string().default('spellbox'),
      /** Open connections kept in the pool. 20 comfortably covers a few hundred players. */
      connectionLimit: z.number().int().min(1).max(200).default(20),
    }).prefault({}),
    /** Warn in the console about any query slower than this (ms). 0 turns the warning off. */
    slowQueryMs: z.number().int().min(0).default(1000),
  }).prefault({}),
  characters: z.object({
    maxCharacters: z.number().int().min(1).max(10).default(3),
    nameMinLength: z.number().int().default(2),
    nameMaxLength: z.number().int().default(20),
    /** What a new character starts with. Students carry it all in their purse. */
    startingMoney: z.object({ purse: coinsSchema.default(20 * 493), gringotts: coinsSchema.default(0) }).prefault({}),
    /** Where new characters start. sb-school can still move individual characters (mature students). */
    startingStage: stage.default('student'),
    /**
     * Save face and hair changes the game reports for a character in play. Off by default: looks
     * change through player.appearance.set (a barber, a mirror), so a tampered client can't
     * rewrite its own face for good.
     */
    keepGameLookChanges: z.boolean().default(false),
    /**
     * NPC looks: a character played in the body of one of the game's own characters (a goblin, a
     * ghost, Professor Fig) instead of the one made in the creator. Off by default. Staff hand
     * them out; players only get to pick the ones listed under `creator`.
     */
    npcLooks: z.object({
      enabled: z.boolean().default(false),
      /** The game character ids staff may give. "*" lets staff give any id the game knows. */
      allowed: z.array(npcLookId).max(500).default(['EleazarFig', 'GerboldOllivander']),
      /** Ids every player may pick for themselves while making a character. */
      creator: z.array(npcLookId).max(100).default([]),
    }).prefault({}),
  }).prefault({}),
  accounts: z.object({
    /**
     * The Spell-Box login screen (username, password and PIN) before character select. Off: every
     * player still gets a Spell-Box id, tied to their ArcaneMP account, and goes straight in.
     */
    login: z.boolean().default(true),
    /** Digits in a PIN. */
    pinLength: z.object({ min: z.number().int().min(4).max(12).default(4), max: z.number().int().min(4).max(12).default(6) }).prefault({}),
    /** Refuse PINs like 0000, 1111 or 1234. */
    rejectSimplePins: z.boolean().default(true),
    passwordMinLength: z.number().int().min(6).max(64).default(8),
    /** Wrong PINs or passwords before the account locks. */
    maxAttempts: z.number().int().min(3).max(20).default(5),
    /** First lockout. Each one after that, without a good login in between, doubles (up to a day). */
    lockMinutes: z.number().int().min(1).max(1440).default(15),
    /** Wrong guesses in one visit before the player is kicked. */
    kickAfter: z.number().int().min(3).max(50).default(8),
    /** Kick anyone still on the login screen after this long. 0 never kicks. */
    loginTimeoutSeconds: z.number().int().min(0).max(3600).default(300),
    /** New players can make an account. Off: only players an admin let in through an existing link. */
    allowRegistration: z.boolean().default(true),
  }).prefault({}),
  /** What language players see. */
  language: z.object({
    /** The server's language: what everyone sees until they pick their own (and what console-made text uses). */
    default: z.string().default('en'),
    /** Languages players can pick from. Empty means every language Spell-Box ships (plus any in config/locales). */
    available: z.array(z.string()).default([]),
    /** Start each new player in their own system's language, when it's one of the above. */
    detect: z.boolean().default(true),
    /** Let players pick their own (the login screen's picker and /language). Off: everyone sees the default. */
    choose: z.boolean().default(true),
  }).prefault({}),
  economy: z.object({
    accounts: z.array(z.string()).default(['purse', 'gringotts']),
    /**
     * Days of money history to keep in the money log (sb_money_log). 0 keeps everything. A busy
     * server writes thousands of rows a day; 90 keeps three months for staff to look back over.
     */
    moneyLogDays: z.number().int().min(0).max(3650).default(0),
  }).prefault({}),
  jobs: z.object({ default: z.string().default('unemployed'), defaultGang: z.string().default('none') }).prefault({}),
  /** The red error box (top-left) and the error log. */
  errors: z.object({
    enabled: z.boolean().default(true),
    /** Who sees the red boxes: everyone, staff only (the admin.errors permission), or off. */
    show: z.enum(['everyone', 'staff', 'off']).default('everyone'),
    /**
     * How much of a SERVER error players see. staff: everyone else gets a plain message and the
     * reference (the full error is in the console under it). everyone: the scrubbed error itself.
     */
    serverDetail: z.enum(['staff', 'everyone']).default('staff'),
    /** Server errors that don't belong to one player go to staff who are online. */
    serverErrorsToStaff: z.boolean().default(true),
    /** Print errors from players' clients and UI pages to the server console. */
    logClientErrors: z.boolean().default(true),
    /** Seconds a red box stays before fading. 0 keeps it until the error log is opened. */
    fadeSeconds: z.number().int().min(0).max(600).default(12),
    /** Red boxes on screen at once; older ones wait in the error log. */
    maxOnScreen: z.number().int().min(1).max(8).default(3),
  }).prefault({}),
  /**
   * The public "servers running Spell-Box" count. Sends a random install id, the Spell-Box version
   * and a rough player count about twice a day. Nothing else. Set enabled to false to opt out.
   */
  counter: z.object({
    enabled: z.boolean().default(true),
    url: z.string().default(COUNTER_URL),
  }).prefault({}),
  permissions: z.object({
    /** Role name -> permissions. "*" grants everything. */
    roles: z.record(z.string(), z.array(z.string())).default({
      owner: ['*'],
      admin: ['admin.*', 'school.*'],
      // sb-admin's day-to-day staff tools, without money, items, bans or the server controls.
      moderator: ['admin.panel', 'admin.players', 'admin.kick', 'admin.warn', 'admin.dm', 'admin.spectate', 'admin.teleport', 'admin.freeze', 'admin.heal', 'admin.reports', 'admin.notes', 'admin.history', 'admin.noclip', 'admin.ids'],
      headmaster: ['school.*'],
      professor: ['school.teach', 'school.points', 'school.exam'],
      prefect: ['school.points'],
    }),
    /** Spell-Box ids (SB-XXXXXX) or ArcaneMP account ids that always hold the owner role. */
    owners: z.array(z.string()).default([]),
  }).prefault({}),
});
export type CoreConfig = z.infer<typeof coreConfigSchema>;

export const itemsSchema = z.record(z.string(), z.object({
  label: z.string(),
  weight: z.number().min(0).default(0),
  stack: z.boolean().default(true),
  usable: z.boolean().default(false),
  consume: z.boolean().default(false),
  description: z.string().optional(),
  image: z.string().optional(),
  category: z.enum(['food', 'potion', 'ingredient', 'book', 'document', 'tool', 'clothing', 'wand', 'valuable', 'misc']).optional(),
  gear: z.object({
    slot: z.enum(['head', 'face', 'neck', 'hands', 'back', 'outfit', 'wand']),
    id: z.string().regex(/^[A-Za-z0-9_]{1,96}$/, 'a game GearID or wand style: letters, numbers and _'),
  }).strict().optional(),
}).strict().refine((i) => !(i.gear && i.stack), { message: 'wearable items (with "gear") must have "stack": false' }));

export const jobsSchema = z.record(z.string(), z.object({
  label: z.string(),
  grades: z.record(z.string().regex(/^\d+$/), z.object({ label: z.string(), pay: coinsSchema, isBoss: z.boolean().optional() })),
  requires: requirements.optional(),
  dutyRequired: z.boolean().optional(),
  /** Listed on the job board: anyone who meets the requirements can sign up at the lowest grade. */
  open: z.boolean().optional(),
}).strict());

export const gangsSchema = z.record(z.string(), z.object({
  label: z.string(),
  grades: z.record(z.string().regex(/^\d+$/), z.object({ label: z.string(), isBoss: z.boolean().optional() })),
  requires: requirements.optional(),
}).strict());

export { house, grade };
