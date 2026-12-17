import type { ItemDefinition } from '@spellbox/sdk';

/**
 * Goods the starter catalogues sell that sb-core's items.json doesn't have. Defined with
 * `sb.items.define`, so an owner's items.json entry of the same name always wins.
 */
export const SHOP_ITEMS: Record<string, Omit<ItemDefinition, 'name'>> = {
  every_flavour_beans: { label: "Bertie Bott's Every Flavour Beans", weight: 80, stack: true, usable: true, consume: true, category: 'food', description: 'A risk with every bean.' },
  pepper_imp: { label: 'Pepper Imp', weight: 15, stack: true, usable: true, consume: true, category: 'food', description: 'Makes you smoke at the mouth.' },
  acid_pop: { label: 'Acid Pop', weight: 20, stack: true, usable: true, consume: true, category: 'food', description: 'Burns a hole straight through your tongue.' },
  gillywater: { label: 'Gillywater', weight: 300, stack: true, usable: true, consume: true, category: 'food' },
  ink_bottle: { label: 'Bottle of Ink', weight: 120, stack: true, usable: false, consume: false, category: 'tool' },
  edurus_potion: { label: 'Edurus Potion', weight: 200, stack: true, usable: false, consume: false, category: 'potion', description: 'Hardens the skin for a while.' },
  maxima_potion: { label: 'Maxima Potion', weight: 200, stack: true, usable: false, consume: false, category: 'potion', description: 'Puts more strength behind your spells.' },
};
