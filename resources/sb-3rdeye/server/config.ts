import { controlKey } from '@spellbox/sdk';
import { parseCoins } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

export interface EyeConfig {
  /** Key that opens the eye: a Key.bind name like "lalt", "g" or "mouse4". Players can change it in Controls. */
  key: string;
  /** "hold" the key, or press it once to "toggle". */
  mode: 'hold' | 'toggle';
  /** Opens the menu on what the eye is on. */
  selectKey: string;
  /** How far the eye sees, in cm (15 m). */
  rayLength: number;
  /** How close you have to be to an option that doesn't say, in cm. */
  defaultDistance: number;
  /** How often the eye looks again while it's open, in ms (16 at the least). */
  traceIntervalMs: number;
  /** With a still camera the eye only looks again this often, in ms, so nothing is traced twice for nothing. */
  idleTraceMs: number;
  /** Also trace character bodies. Needed to see players who aren't duelling you. */
  traceCharacters: boolean;
  /** Stop the player walking while the eye is open (casting is always held off). */
  freezeMovement: boolean;
  /** How far the aim has to move before zones are checked again, in cm. */
  zoneGridCm: number;
  /** How many "what's here?" questions a player may ask a second. */
  resolvePerSecond: number;
  /** Slack on the server's distance check, in cm. */
  distanceToleranceCm: number;
  /** A canInteract slower than this counts as no, in ms. */
  canInteractTimeoutMs: number;
  /** Logs what people look at and pick to the server console (`3rdeye debug` toggles it). */
  debug: boolean;
  /** With exactly one option under the eye, the click runs it straight away instead of opening a one-row menu. */
  quickPick: boolean;
  /** 1 to 9 pick from the list beside the eye without opening the menu first. */
  numberKeys: boolean;
  /** In hold mode, tapping the eye key twice keeps the eye open until the next press. */
  doubleTapLatch: boolean;
  /** The built-in things you can do to another player. */
  interactions: {
    /** Switch them all off, for servers that bring their own. */
    enabled: boolean;
    /** How close you have to be for these, in cm. */
    reach: number;
    introduce: boolean;
    papers: boolean;
    coin: boolean;
    /** The most coin one hand-over can be (Knuts once loaded; "100g" in the file). 0 for no limit. */
    maxCoin: number;
    items: boolean;
    jobs: boolean;
    housePoints: boolean;
    /** Most points a prefect can give or take at once. */
    prefectMaxPoints: number;
    /** Most points staff (permission school.points) can give or take at once. */
    staffMaxPoints: number;
    /** "Who is this?" for staff with the admin.lookup permission. */
    staffLookup: boolean;
    /** Seconds before the same person can introduce themselves or show papers to the same player again. */
    cooldownSeconds: number;
  };
}

export const DEFAULTS = {
  key: 'lalt',
  mode: 'hold',
  selectKey: 'mouse1',
  rayLength: 1500,
  defaultDistance: 300,
  traceIntervalMs: 50,
  idleTraceMs: 250,
  traceCharacters: true,
  freezeMovement: false,
  zoneGridCm: 25,
  resolvePerSecond: 20,
  distanceToleranceCm: 150,
  canInteractTimeoutMs: 250,
  debug: false,
  quickPick: true,
  numberKeys: true,
  doubleTapLatch: true,
  interactions: {
    enabled: true,
    reach: 250,
    introduce: true,
    papers: true,
    coin: true,
    maxCoin: '100g',
    items: true,
    jobs: true,
    housePoints: true,
    prefectMaxPoints: 5,
    staffMaxPoints: 50,
    staffLookup: true,
    cooldownSeconds: 20,
  },
};

type Issue = { path: PropertyKey[]; message: string };

export const eyeSchema: ConfigSchema<EyeConfig> = {
  safeParse(raw: unknown) {
    const issues: Issue[] = [];
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
    const ri = (r.interactions && typeof r.interactions === 'object' ? r.interactions : {}) as Record<string, any>;
    const d = DEFAULTS as Record<string, any>;
    const di = DEFAULTS.interactions as Record<string, any>;

    const num = (src: Record<string, any>, def: Record<string, any>, k: string, path: string[], min: number) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min) { issues.push({ path, message: `should be a number, ${min} or more` }); return def[k] as number; }
      return v;
    };
    const bool = (src: Record<string, any>, def: Record<string, any>, k: string, path: string[]) => {
      const v = src[k] ?? def[k];
      if (typeof v !== 'boolean') { issues.push({ path, message: 'should be true or false' }); return def[k] as boolean; }
      return v;
    };
    const str = (k: string) => {
      const v = r[k] ?? d[k];
      if (typeof v !== 'string' || !/^[a-z0-9_]{1,24}$/i.test(v)) { issues.push({ path: [k], message: 'should be a key name like "lalt", "g" or "mouse4"' }); return d[k] as string; }
      return v.toLowerCase();
    };
    const top = (k: string, min: number) => num(r, d, k, [k], min);
    const ia = (k: string, min = 0) => num(ri, di, k, ['interactions', k], min);
    const ib = (k: string) => bool(ri, di, k, ['interactions', k]);

    const mode = r.mode ?? d.mode;
    if (mode !== 'hold' && mode !== 'toggle') issues.push({ path: ['mode'], message: 'should be "hold" or "toggle"' });
    const maxCoin = parseCoins(ri.maxCoin ?? di.maxCoin);
    if (maxCoin === null || maxCoin < 0) issues.push({ path: ['interactions', 'maxCoin'], message: 'should be an amount like "100g", or 0 for no limit' });

    const c: EyeConfig = {
      key: controlKey('3rdeye.key', str('key'), DEFAULTS.key),
      mode: mode === 'toggle' ? 'toggle' : 'hold',
      selectKey: str('selectKey'),
      rayLength: top('rayLength', 100),
      defaultDistance: top('defaultDistance', 10),
      traceIntervalMs: Math.max(16, top('traceIntervalMs', 1)),
      idleTraceMs: Math.max(16, top('idleTraceMs', 1)),
      traceCharacters: bool(r, d, 'traceCharacters', ['traceCharacters']),
      freezeMovement: bool(r, d, 'freezeMovement', ['freezeMovement']),
      zoneGridCm: top('zoneGridCm', 1),
      resolvePerSecond: top('resolvePerSecond', 1),
      distanceToleranceCm: top('distanceToleranceCm', 0),
      canInteractTimeoutMs: top('canInteractTimeoutMs', 10),
      debug: bool(r, d, 'debug', ['debug']),
      quickPick: bool(r, d, 'quickPick', ['quickPick']),
      numberKeys: bool(r, d, 'numberKeys', ['numberKeys']),
      doubleTapLatch: bool(r, d, 'doubleTapLatch', ['doubleTapLatch']),
      interactions: {
        enabled: ib('enabled'),
        reach: ia('reach', 10),
        introduce: ib('introduce'),
        papers: ib('papers'),
        coin: ib('coin'),
        maxCoin: maxCoin ?? 0,
        items: ib('items'),
        jobs: ib('jobs'),
        housePoints: ib('housePoints'),
        prefectMaxPoints: ia('prefectMaxPoints', 1),
        staffMaxPoints: ia('staffMaxPoints', 1),
        staffLookup: ib('staffLookup'),
        cooldownSeconds: ia('cooldownSeconds'),
      },
    };
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
