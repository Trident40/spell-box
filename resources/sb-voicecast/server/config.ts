import { controlKey } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export interface VoiceCastConfig {
  /** The server's own switch. Off: nobody is listened to and every spoken cast is refused. */
  enabled: boolean;
  /**
   * toggle: the key (or /voicecast) switches listening on and off.
   * hold: the wand only listens while the key is held down, like raising it to cast.
   */
  mode: 'toggle' | 'hold';
  /** The default key. Players can move it in Controls. Empty: no key, /voicecast only. */
  key: string;
  /** Whether a character who has never touched the setting starts with voice casting on. */
  onByDefault: boolean;
  /** The shortest gap between two spoken casts by one player, in seconds. */
  cooldownSeconds: number;
  /** Spells nobody may cast by voice, by the name the spellbook uses ("Stupefy"). */
  blocked: string[];
  /** Play the game's failed cast (a spark and a sputter) when a spoken cast is refused. */
  fizzle: boolean;
  /** Show a line on the HUD while the wand is listening. */
  hud: boolean;
  /** For setting up: every player sees a toast for each word their game hears and what came of it. */
  debug: boolean;
}

export const defaults: VoiceCastConfig = {
  enabled: true, mode: 'toggle', key: 'f11', onByDefault: false, cooldownSeconds: 1.5, blocked: [], fizzle: true, hud: true, debug: false,
};

const schema: ConfigSchema<VoiceCastConfig> = {
  safeParse(raw) {
    const bad = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) return bad('voicecast', 'should be an object');
    const c = { ...defaults, ...(raw as Partial<VoiceCastConfig> | null) };
    for (const k of ['enabled', 'onByDefault', 'fizzle', 'hud', 'debug'] as const) if (typeof c[k] !== 'boolean') return bad(k, 'should be true or false');
    if (c.mode !== 'toggle' && c.mode !== 'hold') return bad('mode', 'should be "toggle" or "hold"');
    if (typeof c.key !== 'string' || !/^[a-z0-9_]{0,24}$/.test(c.key)) return bad('key', 'should be a key name like "f11", or "" for no key');
    if (typeof c.cooldownSeconds !== 'number' || !(c.cooldownSeconds >= 0.5 && c.cooldownSeconds <= 60)) return bad('cooldownSeconds', 'should be a number from 0.5 to 60');
    if (!Array.isArray(c.blocked) || c.blocked.some((x) => typeof x !== 'string' || !/^[A-Za-z0-9_ ]{1,64}$/.test(x))) return bad('blocked', 'should be a list of spell names like "Stupefy"');
    return { success: true, data: { ...c, blocked: [...new Set(c.blocked)], key: c.key ? controlKey('voicecast.key', c.key, defaults.key) : '' } };
  },
};

export function fromValue(raw: unknown): VoiceCastConfig {
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export const settings = (dir: string, log: (message: string) => void) => loadConfig(dir, 'voicecast', schema, defaults, log);
