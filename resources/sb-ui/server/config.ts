import type { ConfigSchema } from '@spellbox/sdk/config';

/** sb-ui's config/hud.json: what the HUD shows, and the breath (stamina) rules. */
export interface HudConfig {
  health: {
    show: boolean;
    /** "184 / 220" next to the bar. */
    numbers: boolean;
    /** At or under this percentage the heart beats and the screen edges go red. 0 turns that off. */
    lowAt: number;
  };
  stamina: {
    /** false: no breath meter, and sprinting is the game's own (unlimited). */
    enabled: boolean;
    max: number;
    /** Spent per second of sprinting. */
    sprintPerSecond: number;
    jumpCost: number;
    dodgeCost: number;
    /** Comes back per second, once you've stopped spending it for `regenDelay` seconds. */
    regenPerSecond: number;
    regenDelay: number;
    /** Run out and you can't sprint again until it's back above this percentage. */
    windedBelow: number;
  };
  /** Broom boost and the mount's health while riding. */
  mounts: boolean;
  /** Where you are (Hogwarts Castle, floor 3) above the name card. */
  location: boolean;
  /** The castle clock, when sb-school runs the game's time. */
  clock: boolean;
  /** Lines resources keep on screen: the lesson that's on, a shift, a countdown. */
  tracker: boolean;
  /** Their session number (#12) next to their name. */
  session: boolean;
  /** The little mark under the meters. text "" shows Spell-Box; put your server's name in. */
  brand: { show: boolean; text: string };
  /** Bigger or smaller than the 1080p layout, on top of the screen's own scaling. 0.6 to 1.6. */
  scale: number;
  /** Where the health and breath meters sit: "bottom-centre" (default, clear of the minimap) or "bottom-left". */
  vitals: 'bottom-left' | 'bottom-centre';
  /**
   * House crest pictures on the name card: a path inside sb-ui's dist/ui folder (the default is the
   * crests Spell-Box ships with) or an address, with {house} (Gryffindor...) or {house_lower} in it. Loaded by each player's game at runtime. "" or a picture
   * that doesn't load draws Spell-Box's own shield.
   */
  crests: string;
  /** The game's own HUD groups to hide while playing (names from Hud.groups(), logged in the client console). */
  hideGameHud: string[];
  /**
   * Seconds of nothing happening (full health, full breath, purse untouched) before the meters and
   * the name card fade back to let the game breathe. Anything that changes brings them straight back. 0: never.
   */
  fadeWhenIdle: number;
}

export const DEFAULTS: HudConfig = {
  health: { show: true, numbers: true, lowAt: 25 },
  stamina: { enabled: true, max: 100, sprintPerSecond: 12, jumpCost: 6, dodgeCost: 10, regenPerSecond: 18, regenDelay: 1.2, windedBelow: 30 },
  mounts: true,
  location: true,
  clock: true,
  tracker: true,
  session: true,
  brand: { show: true, text: '' },
  scale: 1,
  vitals: 'bottom-centre',
  crests: 'crests/{house}.webp',
  hideGameHud: [],
  fadeWhenIdle: 12,
};

type Issue = { path: string[]; message: string };

export const hudSchema: ConfigSchema<HudConfig> = {
  safeParse(raw) {
    const r = (raw ?? {}) as Partial<HudConfig>;
    const c: HudConfig = {
      ...DEFAULTS, ...r,
      health: { ...DEFAULTS.health, ...(r.health ?? {}) },
      stamina: { ...DEFAULTS.stamina, ...(r.stamina ?? {}) },
      brand: { ...DEFAULTS.brand, ...(r.brand ?? {}) },
    };
    const issues: Issue[] = [];
    const num = (path: string[], v: unknown, min: number, max: number) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) issues.push({ path, message: `should be a number from ${min} to ${max}` });
    };
    const bool = (path: string[], v: unknown) => { if (typeof v !== 'boolean') issues.push({ path, message: 'should be true or false' }); };
    bool(['health', 'show'], c.health.show);
    bool(['health', 'numbers'], c.health.numbers);
    num(['health', 'lowAt'], c.health.lowAt, 0, 90);
    bool(['stamina', 'enabled'], c.stamina.enabled);
    num(['stamina', 'max'], c.stamina.max, 1, 10_000);
    for (const k of ['sprintPerSecond', 'jumpCost', 'dodgeCost', 'regenPerSecond'] as const) num(['stamina', k], c.stamina[k], 0, 10_000);
    num(['stamina', 'regenDelay'], c.stamina.regenDelay, 0, 60);
    num(['stamina', 'windedBelow'], c.stamina.windedBelow, 0, 100);
    for (const k of ['mounts', 'location', 'clock', 'tracker', 'session'] as const) bool([k], c[k]);
    bool(['brand', 'show'], c.brand.show);
    if (typeof c.brand.text !== 'string' || c.brand.text.length > 40) issues.push({ path: ['brand', 'text'], message: 'should be text, 40 characters at most' });
    num(['scale'], c.scale, 0.6, 1.6);
    if (typeof c.crests !== 'string' || (c.crests !== '' && !c.crests.includes('{house'))) issues.push({ path: ['crests'], message: 'should be "" or an address with {house} in it' });
    if (c.vitals !== 'bottom-left' && c.vitals !== 'bottom-centre') issues.push({ path: ['vitals'], message: 'should be "bottom-left" or "bottom-centre"' });
    num(['fadeWhenIdle'], c.fadeWhenIdle, 0, 600);
    if (!Array.isArray(c.hideGameHud) || c.hideGameHud.some((g) => typeof g !== 'string')) issues.push({ path: ['hideGameHud'], message: 'should be a list of HUD group names' });
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
