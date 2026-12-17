import { getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-spells.
catchErrors('sb-spells');

/*
 * sb-spells client: applies the spell locks the server sends, plays the game's own spell lesson
 * when a spell is learned, and keeps the list of known spells handy for other client scripts.
 */

const core = getSpellBoxClient();
let known: string[] = [];

/** The game names a spell's lock Spell_<name>, e.g. Spell_Stupefy. */
const lockId = (spell: string) => `Spell_${spell}`;

core.on('spellPolicy', ({ lock, known: list, relock }: { lock?: boolean; known?: string[]; relock?: string[] }) => {
  known = Array.isArray(list) ? list : [];
  if (!lock || typeof Spells === 'undefined') return;
  try {
    // Unlocks what they know. Dropping a spell from the list can't lock it again on its own,
    // so anything that was revoked is passed as a relock too.
    Spells.setPolicy(known.map(lockId), undefined, (relock ?? []).map(lockId));
  } catch (e) {
    console.warn('[sb-spells] could not apply the spell policy', e);
  }
});

core.on('learnSpell', ({ spell }: { spell?: string }) => {
  if (!spell || typeof SpellLearning === 'undefined') return;
  try {
    if (SpellLearning.supportedSpells().includes(spell) && !SpellLearning.state()) SpellLearning.start(spell);
  } catch (e) {
    console.warn(`[sb-spells] couldn't play the lesson for ${spell}`, e);
  }
});

Exports.register('spells', { known: () => [...known] });
