import { controlKey } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

export interface VoiceCastConfig {
  /**
   * Who does the listening.
   * spellbox: the recogniser that ships with this resource. It hears the player's microphone while
   *   they are talking in voice chat (push to talk held, or speaking on voice activation).
   * game: the game's own speech feature.
   */
  engine: 'spellbox' | 'game';
  /** spellbox engine: how sure it has to be that a spell was said, 0.4 (lenient) to 0.95 (strict). */
  strictness: number;
  /**
   * spellbox engine: more spells to listen for, or more ways to say one. The name is what the wand
   * casts by; the list is how it's said: { "Stupefy": ["stupefy", "stupify"] }.
   */
  words: Record<string, string[]>;
  /**
   * spellbox engine: when the player's microphone is held.
   * talking: only while they talk (or hold the key, in hold mode), and let go straight after. The
   *   game shows its own "Recording" notice while a page has the microphone, so it shows just then.
   * open: for as long as voice casting is switched on. Never misses the start of a word.
   */
  microphone: 'talking' | 'open';
  /** The server's own switch. Off: nobody is listened to and every spoken cast is refused. */
  enabled: boolean;
  /**
   * toggle: the key (or /voicecast) switches voice casting on and off.
   * hold: the wand only listens while the key is held down, like raising it to cast (with the
   *   spellbox engine the key is all it takes; they needn't be talking in voice chat too).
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
  engine: 'spellbox', strictness: 0.7, words: {}, microphone: 'talking', enabled: true, mode: 'toggle', key: 'f11', onByDefault: false, cooldownSeconds: 1.5, blocked: [], fizzle: true, hud: true, debug: false,
};

const schema: ConfigSchema<VoiceCastConfig> = {
  safeParse(raw) {
    const bad = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (raw !== null && raw !== undefined && (typeof raw !== 'object' || Array.isArray(raw))) return bad('voicecast', 'should be an object');
    const c = { ...defaults, ...(raw as Partial<VoiceCastConfig> | null) };
    for (const k of ['enabled', 'onByDefault', 'fizzle', 'hud', 'debug'] as const) if (typeof c[k] !== 'boolean') return bad(k, 'should be true or false');
    if (c.engine !== 'spellbox' && c.engine !== 'game') return bad('engine', 'should be "spellbox" or "game"');
    if (typeof c.strictness !== 'number' || !(c.strictness >= 0.4 && c.strictness <= 0.95)) return bad('strictness', 'should be a number from 0.4 to 0.95');
    const words = c.words as unknown;
    if (!words || typeof words !== 'object' || Array.isArray(words)) return bad('words', 'should look like { "Stupefy": ["stupefy"] }');
    const entries = Object.entries(words as Record<string, unknown>);
    if (entries.length > 200) return bad('words', 'has too many spells (200 at most)');
    for (const [name, forms] of entries) {
      if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) return bad(`words.${name}`, 'should be the name the wand casts by, like "Stupefy"');
      if (!Array.isArray(forms) || !forms.length || forms.length > 12 || forms.some((f) => typeof f !== 'string' || !/^[A-Za-z' ]{3,64}$/.test(f))) {
        return bad(`words.${name}`, 'should be a list of 1 to 12 ways to say it, in plain letters');
      }
    }
    if (c.microphone !== 'talking' && c.microphone !== 'open') return bad('microphone', 'should be "talking" or "open"');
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
