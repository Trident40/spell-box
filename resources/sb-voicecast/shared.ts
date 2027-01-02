/*
 * Spell names, three ways: the spellbook writes "Wingardium Leviosa" or "Stupefy", the game's
 * speech list gives the gameplay name ("Wingardium", "Expulso"), and a config file might say
 * either. Both sides squash a name with this before comparing.
 */
const SAME: Record<string, string> = { wingardiumleviosa: 'wingardium', bombarda: 'expulso', imperio: 'imperius' };

export function spellKey(name: string): string {
  const k = String(name).toLowerCase().replace(/^spell_/, '').replace(/[^a-z0-9]/g, '');
  return SAME[k] ?? k;
}

/** What the server tells the client whenever something about voice casting changes for them. */
export interface VoiceCastState {
  /** The server's switch and the player's own, together. */
  on: boolean;
  /** Who listens: this resource's own recogniser, or the game's speech feature. */
  engine: 'spellbox' | 'game';
  /** Own recogniser: how sure it has to be, 0.4 to 0.95. */
  strictness: number;
  /** Own recogniser: the owner's extra spells and ways of saying them. */
  words: Record<string, string[]>;
  /** Own recogniser: hold the microphone only while they talk, or for as long as it's on. */
  microphone: 'talking' | 'open';
  mode: 'toggle' | 'hold';
  key: string;
  /** The spells this character may say (squashed with spellKey), or null when every spell is open. */
  spells: string[] | null;
  /** Spells nobody may say, squashed the same way. */
  blocked: string[];
  fizzle: boolean;
  hud: boolean;
  /** Setting up: toast every word heard and what came of it. */
  debug?: boolean;
  /** Text in the player's language. */
  labels: { key: string; listening: string; waiting: string; unavailable: string; allow: string };
}
