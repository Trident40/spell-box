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
  // Sweets
  sugar_quill: { label: 'Sugar Quill', weight: 15, stack: true, usable: true, consume: true, category: 'food', description: 'Looks like you are only thinking about what to write next.' },
  liquorice_wand: { label: 'Liquorice Wand', weight: 20, stack: true, usable: true, consume: true, category: 'food' },
  fizzing_whizzbee: { label: 'Fizzing Whizzbee', weight: 15, stack: true, usable: true, consume: true, category: 'food', description: 'Lifts you a few inches off the ground. Or feels like it.' },
  droobles_gum: { label: "Drooble's Best Blowing Gum", weight: 10, stack: true, usable: true, consume: true, category: 'food', description: 'Bluebell bubbles that will not pop for days.' },
  peppermint_toad: { label: 'Peppermint Toad', weight: 20, stack: true, usable: true, consume: true, category: 'food', description: 'Hops in the stomach.' },
  chocoball: { label: 'Chocoball', weight: 30, stack: true, usable: true, consume: true, category: 'food', description: 'Full of strawberry mousse and clotted cream.' },
  // Something proper to eat
  cauldron_cake: { label: 'Cauldron Cake', weight: 90, stack: true, usable: true, consume: true, category: 'food' },
  pumpkin_pasty: { label: 'Pumpkin Pasty', weight: 110, stack: true, usable: true, consume: true, category: 'food', description: 'Still warm from the trolley.' },
  treacle_tart: { label: 'Treacle Tart', weight: 120, stack: true, usable: true, consume: true, category: 'food' },
  bread_and_cheese: { label: 'Bread and Cheese', weight: 200, stack: true, usable: true, consume: true, category: 'food' },
  beef_stew: { label: 'Bowl of Stew', weight: 450, stack: true, usable: true, consume: true, category: 'food', description: 'Thick enough to stand a spoon in.' },
  shepherds_pie: { label: "Shepherd's Pie", weight: 400, stack: true, usable: true, consume: true, category: 'food' },
  // Something to wash it down
  mulled_mead: { label: 'Mulled Mead', weight: 400, stack: true, usable: true, consume: true, category: 'food', description: 'Oak-matured and served hot.' },
  firewhisky: { label: 'Firewhisky', weight: 350, stack: true, usable: true, consume: true, category: 'food', description: 'Burns all the way down. Not for students.' },
  cherry_soda: { label: 'Cherry Syrup and Soda', weight: 300, stack: true, usable: true, consume: true, category: 'food', description: 'With ice and a little umbrella.' },
  hot_chocolate: { label: 'Hot Chocolate', weight: 300, stack: true, usable: true, consume: true, category: 'food' },
  tea: { label: 'Cup of Tea', weight: 250, stack: true, usable: true, consume: true, category: 'food' },
  ink_bottle: { label: 'Bottle of Ink', weight: 120, stack: true, usable: false, consume: false, category: 'tool' },
  edurus_potion: { label: 'Edurus Potion', weight: 200, stack: true, usable: false, consume: false, category: 'potion', description: 'Hardens the skin for a while.' },
  maxima_potion: { label: 'Maxima Potion', weight: 200, stack: true, usable: false, consume: false, category: 'potion', description: 'Puts more strength behind your spells.' },
};

/** How eating or drinking something goes: how long it takes and how much of your health it gives back. */
export interface ConsumableDef { kind: 'food' | 'drink' | 'potion'; heal: number; seconds: number; ofAge?: boolean }

/**
 * What the food and drink sb-shops knows does when you use it. `heal` is a share of full health
 * (8 is 8%); there's no hunger or thirst in Spell-Box, so a meal is a small pick-me-up and nothing more.
 * Owners change any of it under `consumables.items` in config/shops.json.
 */
export const CONSUMABLES: Record<string, ConsumableDef> = {
  butterbeer: { kind: 'drink', heal: 8, seconds: 3 },
  pumpkin_juice: { kind: 'drink', heal: 5, seconds: 3 },
  gillywater: { kind: 'drink', heal: 4, seconds: 3 },
  mulled_mead: { kind: 'drink', heal: 8, seconds: 3 },
  firewhisky: { kind: 'drink', heal: 6, seconds: 3, ofAge: true },
  cherry_soda: { kind: 'drink', heal: 5, seconds: 3 },
  hot_chocolate: { kind: 'drink', heal: 7, seconds: 3 },
  tea: { kind: 'drink', heal: 5, seconds: 3 },
  chocolate_frog: { kind: 'food', heal: 5, seconds: 2 },
  every_flavour_beans: { kind: 'food', heal: 2, seconds: 2 },
  pepper_imp: { kind: 'food', heal: 2, seconds: 2 },
  acid_pop: { kind: 'food', heal: 2, seconds: 2 },
  sugar_quill: { kind: 'food', heal: 2, seconds: 2 },
  liquorice_wand: { kind: 'food', heal: 2, seconds: 2 },
  fizzing_whizzbee: { kind: 'food', heal: 3, seconds: 2 },
  droobles_gum: { kind: 'food', heal: 2, seconds: 2 },
  peppermint_toad: { kind: 'food', heal: 3, seconds: 2 },
  chocoball: { kind: 'food', heal: 4, seconds: 2 },
  cauldron_cake: { kind: 'food', heal: 8, seconds: 3 },
  pumpkin_pasty: { kind: 'food', heal: 10, seconds: 4 },
  treacle_tart: { kind: 'food', heal: 10, seconds: 4 },
  bread_and_cheese: { kind: 'food', heal: 10, seconds: 4 },
  beef_stew: { kind: 'food', heal: 20, seconds: 5 },
  shepherds_pie: { kind: 'food', heal: 20, seconds: 5 },
  wiggenweld_potion: { kind: 'potion', heal: 60, seconds: 2 },
};

/** Things that say something of their own when you have one (shops.eat.line.<item> in the locales). */
export const LINES: readonly string[] = ['butterbeer', 'chocolate_frog', 'pepper_imp', 'acid_pop', 'firewhisky'];
/** How many flavours a Bertie Bott's bean can turn out to be (shops.eat.bean.1 and up). */
export const BEAN_FLAVOURS = 6;
