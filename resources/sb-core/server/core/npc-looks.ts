import type { NpcLookChoice } from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';

/*
 * NPC looks: a character played in the body of one of the game's own characters. The game calls
 * it a transmog and forgets it when the player leaves, so the choice is kept with the character
 * (metadata) and put back on every time they load or the game redraws them.
 */

/** Where the chosen game character id sits in a character's metadata. */
export const NPC_LOOK_KEY = 'core:npcLook';
const ID = /^[A-Za-z0-9_]{1,64}$/;

type Cfg = CoreConfig['characters']['npcLooks'];

export const isNpcLookId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);

/** "EleazarFig" reads as "Eleazar Fig". */
export const npcLookLabel = (id: string): string => id.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim();

/** Whether this server hands out `id`: to anyone through staff or a resource, or to players in the creator. */
export function npcLookAllowed(cfg: Cfg, id: unknown, by: 'staff' | 'creator' = 'staff'): id is string {
  if (!cfg.enabled || !isNpcLookId(id)) return false;
  if (by === 'creator') return cfg.creator.includes(id);
  return cfg.allowed.includes('*') || cfg.allowed.includes(id) || cfg.creator.includes(id);
}

/** The ids on offer, for pickers. "*" is a rule, not a choice, so it's left out. */
export function npcLookChoices(cfg: Cfg, by: 'staff' | 'creator' = 'staff'): NpcLookChoice[] {
  if (!cfg.enabled) return [];
  const ids = by === 'creator' ? cfg.creator : [...cfg.allowed, ...cfg.creator];
  return [...new Set(ids)].filter((id) => id !== '*' && ID.test(id)).map((id) => ({ id, label: npcLookLabel(id) }));
}
