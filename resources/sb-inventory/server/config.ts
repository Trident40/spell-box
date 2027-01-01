import type { ConfigSchema } from '@spellbox/sdk/config';

export interface InventoryConfig {
  /** How much a character can carry in their satchel, in grams. 0 means no limit. Worn clothes don't count. */
  maxWeight: number;
  /** How many of the first satchel slots are the hotbar (keys 1-N of the hotbar binds). */
  hotbar: number;
  /** Keep 5–8 for the hotbar and use F1–F4 or the wheel to switch spell sets. */
  blockLoadoutKeys: boolean;
  /** false: worn clothes are looks only (no offence, defence or traits). true: they keep the game's stats. */
  gearStats: boolean;
  /** Grey out the game's own Inventory and Gear pages, so the satchel is the only way to dress. */
  blockGameMenus: boolean;
  /** How brightly the figure in the Looking Glass is lit. 1 is the game's studio light, 2 is twice that. */
  mirrorLight: number;
  /** The first time a character plays with this satchel, what they have on becomes theirs (as items). */
  takeWornClothes: boolean;
  /** How close you have to be to hand something to someone, in game units (cm). */
  giveReach: number;
  /** Default reach for stashes placed with /stash, in cm. */
  stashReach: number;
  icons: {
    /**
     * Where item pictures come from. Items with image "cdn:<path>" and every piece of clothing load
     * from here (the community hogwarts-icons CDN by default). "" turns it off: our own icons show.
     */
    cdn: string;
  };
  ground: {
    enabled: boolean;
    /** How close a pile has to be to see it, in cm. */
    reach: number;
    /** Things left on the ground vanish after this many minutes untouched. */
    minutes: number;
    slots: number;
    /** Keep what's on the ground through a restart (saved in the database). false: a restart clears it. */
    persist: boolean;
    /** Most piles on the ground at once, server-wide. */
    maxPiles: number;
  };
  /**
   * Adds a 3rd-eye option on every placed trunk and chest ("Open") and on things lying on the
   * ground ("Look through"), when sb-3rdeye is running.
   */
  thirdEye: boolean;
}

export const DEFAULTS: InventoryConfig = {
  maxWeight: 25_000,
  hotbar: 5,
  blockLoadoutKeys: true,
  gearStats: false,
  blockGameMenus: true,
  mirrorLight: 1.8,
  takeWornClothes: true,
  giveReach: 400,
  stashReach: 250,
  icons: { cdn: 'https://cdn.tools.deniz.cyou/icons/' },
  ground: { enabled: true, reach: 250, minutes: 30, slots: 30, persist: true, maxPiles: 400 },
  thirdEye: true,
};

type Issue = { path: string[]; message: string };

export const inventorySchema: ConfigSchema<InventoryConfig> = {
  safeParse(raw) {
    const r = (raw ?? {}) as Partial<InventoryConfig> & { ground?: Partial<InventoryConfig['ground']>; icons?: Partial<InventoryConfig['icons']> };
    const c: InventoryConfig = { ...DEFAULTS, ...r, ground: { ...DEFAULTS.ground, ...(r.ground ?? {}) }, icons: { ...DEFAULTS.icons, ...(r.icons ?? {}) } };
    const issues: Issue[] = [];
    const num = (path: string[], v: unknown, min: number, max: number, int = false) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) issues.push({ path, message: `should be a${int ? ' whole' : ''} number from ${min} to ${max}` });
    };
    const bool = (path: string[], v: unknown) => { if (typeof v !== 'boolean') issues.push({ path, message: 'should be true or false' }); };
    num(['maxWeight'], c.maxWeight, 0, 10_000_000);
    num(['hotbar'], c.hotbar, 0, 10, true);
    bool(['blockLoadoutKeys'], c.blockLoadoutKeys);
    bool(['gearStats'], c.gearStats);
    bool(['blockGameMenus'], c.blockGameMenus);
    num(['mirrorLight'], c.mirrorLight, 0.2, 5);
    bool(['takeWornClothes'], c.takeWornClothes);
    num(['giveReach'], c.giveReach, 50, 5000);
    num(['stashReach'], c.stashReach, 50, 5000);
    bool(['ground', 'enabled'], c.ground.enabled);
    num(['ground', 'reach'], c.ground.reach, 50, 5000);
    num(['ground', 'minutes'], c.ground.minutes, 1, 1440);
    num(['ground', 'slots'], c.ground.slots, 1, 200, true);
    bool(['ground', 'persist'], c.ground.persist);
    num(['ground', 'maxPiles'], c.ground.maxPiles, 1, 5000, true);
    bool(['thirdEye'], c.thirdEye);
    if (typeof c.icons.cdn !== 'string' || (c.icons.cdn !== '' && !/^https?:\/\/[^\s"'<>]+\/$/.test(c.icons.cdn))) issues.push({ path: ['icons', 'cdn'], message: 'should be "" or an http(s) address ending in /' });
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
