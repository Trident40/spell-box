import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

export interface LevelReward {
  /** Coin into their purse, like "5g" or 10 (Galleons). */
  purse?: number;
  /** Coin into their Gringotts vault (graduates only; students get it in their purse). */
  gringotts?: number;
  /** Items by name, with how many. */
  items?: Record<string, number>;
  /** A line on their level-up screen. */
  message?: string;
}

export interface LevelingConfig {
  /** The top level. */
  maxLevel: number;
  /** Hours of active play to go from level 1 to the top. */
  hoursToMax: number;
  /** How steep the climb is. 1 is even (every level takes as long); 2 makes early levels quick and late ones long. */
  curve: number;
  /** XP for every minute someone is actually playing. */
  xpPerMinute: number;
  /** Titles by the level they start at. A level with no entry keeps the title below it. */
  titles: Record<string, string>;
  /** What counts as being at the keyboard. */
  afk: {
    /** No activity for this many minutes and they're away: no time XP until they're back. */
    awayAfterMinutes: number;
    /**
     * Walking about and looking around only count if they've done something real (talked, typed,
     * cast, used something) within this many minutes. This is what stops auto-walk and mouse jigglers.
     */
    proofMinutes: number;
    /** Seconds of looking around (camera) in a minute that count as looking around. */
    lookSeconds: number;
    /** Metres they have to move in a minute for it to count as moving. */
    moveMetres: number;
    /**
     * How many minutes in a row a client is believed when it is the only one saying its player did
     * something (clicked in a screen, pressed a key). After that the server wants to see something
     * itself: a chat line, a command, a cast, a few steps, or their voice.
     */
    trustMinutes: number;
  };
  /** Ceilings on XP that isn't time XP, so one generous or broken source can't run away with the ladder. */
  xpCaps: {
    /** Most XP an hour one character can get from one source, by the source's name. Overrides what the source asks for. */
    sources: Record<string, number>;
    /** Most XP an hour one character can get from all capped sources together. 0 for no ceiling. */
    total: number;
  };
  /** Show their level on the game's own level and XP bar too (spread over the game's shorter ladder). */
  native: { mirror: boolean };
  celebration: {
    /**
     * The effect that bursts around them on a level-up, seen by everyone nearby: an effect path,
     * "auto" (Spell-Box picks a magic one from the game's catalog) or "" for none. /levelfx lists them.
     */
    effect: string;
    /** Size of that effect. */
    effectScale: number;
    /** A game sound event played where they stand, heard by people nearby. "" for none (the screen has its own chime). */
    sound: string;
    /** Volume of the level-up chime on their screen, 0 to 1. */
    chime: number;
    /** Tell the whole server in chat when someone reaches a level that's a multiple of this. 0 for never. */
    announceEvery: number;
    /** Gold glow on the game's camera for a moment. */
    glow: boolean;
  };
  /** The thin XP bar along the bottom of the screen. */
  bar: boolean;
  /** Rewards by level: { "10": { "purse": "5g", "items": { "chocolate_frog": 3 }, "message": "..." } }. */
  rewards: Record<string, LevelReward>;
}

export const DEFAULTS: LevelingConfig = {
  maxLevel: 100,
  hoursToMax: 500,
  curve: 2,
  xpPerMinute: 10,
  titles: {
    '1': 'Fledgling',
    '10': 'Novice',
    '20': 'Apprentice',
    '30': 'Adept',
    '40': 'Accomplished',
    '50': 'Distinguished',
    '60': 'Exceptional',
    '70': 'Masterful',
    '80': 'Illustrious',
    '90': 'Renowned',
    '100': 'Legendary',
  },
  afk: { awayAfterMinutes: 3, proofMinutes: 15, lookSeconds: 4, moveMetres: 3, trustMinutes: 30 },
  xpCaps: { sources: {}, total: 0 },
  native: { mirror: true },
  celebration: { effect: 'auto', effectScale: 1, sound: '', chime: 0.6, announceEvery: 10, glow: true },
  bar: true,
  rewards: {},
};

type Issue = { path: string[]; message: string };

export const levelingSchema: ConfigSchema<LevelingConfig> = {
  safeParse(raw) {
    const r = (raw ?? {}) as Partial<LevelingConfig>;
    const c: LevelingConfig = {
      ...DEFAULTS, ...r,
      titles: r.titles ?? DEFAULTS.titles,
      afk: { ...DEFAULTS.afk, ...(r.afk ?? {}) },
      xpCaps: { sources: { ...((r.xpCaps as Partial<LevelingConfig['xpCaps']> | undefined)?.sources ?? {}) }, total: (r.xpCaps as Partial<LevelingConfig['xpCaps']> | undefined)?.total ?? 0 },
      native: { ...DEFAULTS.native, ...(r.native ?? {}) },
      celebration: { ...DEFAULTS.celebration, ...(r.celebration ?? {}) },
      rewards: {},
    };
    const issues: Issue[] = [];
    const num = (path: string[], v: unknown, min: number, max: number, int = false) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) {
        issues.push({ path, message: `should be ${int ? 'a whole number' : 'a number'} from ${min} to ${max}` });
      }
    };
    const bool = (path: string[], v: unknown) => { if (typeof v !== 'boolean') issues.push({ path, message: 'should be true or false' }); };

    num(['maxLevel'], c.maxLevel, 2, 1000, true);
    num(['hoursToMax'], c.hoursToMax, 1, 100_000);
    num(['curve'], c.curve, 0.5, 5);
    num(['xpPerMinute'], c.xpPerMinute, 1, 10_000, true);
    if (!c.titles || typeof c.titles !== 'object' || Array.isArray(c.titles)) issues.push({ path: ['titles'], message: 'should be { "level": "Title" }' });
    else {
      for (const [k, v] of Object.entries(c.titles)) {
        if (!/^\d+$/.test(k) || Number(k) < 1) issues.push({ path: ['titles', k], message: 'keys are levels, like "10"' });
        if (typeof v !== 'string' || !v.trim() || v.length > 32) issues.push({ path: ['titles', k], message: 'should be a title, 32 characters at most' });
      }
    }
    num(['afk', 'awayAfterMinutes'], c.afk.awayAfterMinutes, 1, 120, true);
    num(['afk', 'proofMinutes'], c.afk.proofMinutes, 1, 240, true);
    num(['afk', 'lookSeconds'], c.afk.lookSeconds, 1, 60);
    num(['afk', 'moveMetres'], c.afk.moveMetres, 0.5, 500);
    num(['afk', 'trustMinutes'], c.afk.trustMinutes, 1, 1440, true);
    num(['xpCaps', 'total'], c.xpCaps.total, 0, 100_000_000, true);
    if (!c.xpCaps.sources || typeof c.xpCaps.sources !== 'object' || Array.isArray(c.xpCaps.sources)) issues.push({ path: ['xpCaps', 'sources'], message: 'should be { "source name": XP an hour }' });
    else for (const [k, v] of Object.entries(c.xpCaps.sources)) num(['xpCaps', 'sources', k], v, 0, 100_000_000, true);
    bool(['native', 'mirror'], c.native.mirror);
    if (typeof c.celebration.effect !== 'string') issues.push({ path: ['celebration', 'effect'], message: 'should be an effect path, "auto" or ""' });
    num(['celebration', 'effectScale'], c.celebration.effectScale, 0.1, 10);
    if (typeof c.celebration.sound !== 'string') issues.push({ path: ['celebration', 'sound'], message: 'should be a game sound event name or ""' });
    num(['celebration', 'chime'], c.celebration.chime, 0, 1);
    num(['celebration', 'announceEvery'], c.celebration.announceEvery, 0, 1000, true);
    bool(['celebration', 'glow'], c.celebration.glow);
    bool(['bar'], c.bar);

    const rewards = r.rewards ?? {};
    if (typeof rewards !== 'object' || Array.isArray(rewards)) issues.push({ path: ['rewards'], message: 'should be { "level": { ... } }' });
    else {
      for (const [k, v] of Object.entries(rewards as Record<string, Record<string, unknown>>)) {
        if (!/^\d+$/.test(k)) { issues.push({ path: ['rewards', k], message: 'keys are levels, like "10"' }); continue; }
        const out: LevelReward = {};
        for (const acc of ['purse', 'gringotts'] as const) {
          if (v?.[acc] === undefined) continue;
          const coins = parseCoins(v[acc] as string | number);
          if (coins === null || coins < 0) issues.push({ path: ['rewards', k, acc], message: 'should be an amount like 5, "5g" or "2g 5s"' });
          else out[acc] = coins;
        }
        if (v?.items !== undefined) {
          const items = v.items as Record<string, unknown>;
          if (!items || typeof items !== 'object' || Object.values(items).some((n) => typeof n !== 'number' || n < 1 || !Number.isInteger(n))) {
            issues.push({ path: ['rewards', k, 'items'], message: 'should be { "item_name": count }' });
          } else out.items = items as Record<string, number>;
        }
        if (v?.message !== undefined) {
          if (typeof v.message !== 'string' || v.message.length > 120) issues.push({ path: ['rewards', k, 'message'], message: 'should be text, 120 characters at most' });
          else out.message = v.message;
        }
        c.rewards[k] = out;
      }
    }
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
