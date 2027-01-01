import { randomInt } from 'node:crypto';
import type { SpellBoxPlayer } from '@spellbox/sdk';

function shuffled<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

// Only opaque positions travel back from the applicant, never the score or answer key.
export async function examine(p: SpellBoxPlayer, valid: () => boolean) {
  let score = 0;
  for (const q of shuffled(['destination', 'determination', 'deliberation'])) {
    if (!valid()) return null;
    const choices = shuffled(['a', 'b', 'c']);
    const key = 'ministry.' + q;
    const picked = await p.ui.menu(p.t('ministry.exam'), choices.map((suffix, i) => ({
      label: p.t(key + '.' + suffix), value: String(i),
    })), p.t(key));
    if (!valid() || (picked !== '0' && picked !== '1' && picked !== '2')) return null;
    if (choices[Number(picked)] === 'a') score++;
  }
  return score;
}
