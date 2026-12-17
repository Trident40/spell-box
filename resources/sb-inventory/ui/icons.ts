/*
 * The satchel's own item pictures: Spell-Box's hand-inked glyphs (ui-kit), one per kind of
 * thing. Used when an item has no picture (or the picture can't load), and for the empty
 * equipment slots.
 */
import { glyphMarkup, hasGlyph } from '@spellbox/ui-kit';

/** The picture for an item: its gear slot for wearables, otherwise its category. */
export function iconFor(kind: string | undefined, detail = true): string {
  return glyphMarkup(hasGlyph(kind) ? kind! : 'misc', '', detail);
}
