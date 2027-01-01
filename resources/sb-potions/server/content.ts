import type { ItemDefinition } from '@spellbox/sdk';

/*
 * What ships with sb-potions: the items, the plants, the recipes and what each potion does.
 * Owners change or add to any of it in config/potions.json (theirs win by name, `false` removes
 * one), so an update can bring new potions without anybody's file being rewritten.
 */

type Item = Omit<ItemDefinition, 'name'>;
const seed = (label: string, herb: string): Item => ({ label, weight: 15, stack: true, usable: false, consume: false, category: 'ingredient', image: `cdn:herbs/${herb}/seed.webp` });
const part = (label: string, image: string | undefined, description?: string, weight = 40): Item => ({
  label, weight, stack: true, usable: false, consume: false, category: 'ingredient', ...(image ? { image: `cdn:${image}` } : {}), ...(description ? { description } : {}),
});
const potion = (label: string, description: string, image?: string): Item => ({
  label, weight: 200, stack: true, usable: true, consume: true, category: 'potion', description, ...(image ? { image: `cdn:items/potions/${image}.webp` } : {}),
});

export const ITEMS: Record<string, Item> = {
  // Seeds
  dittany_seeds: seed('Dittany Seeds', 'dittany'),
  knotgrass_seeds: seed('Knotgrass Seeds', 'knotgrass'),
  mallowsweet_seeds: seed('Mallowsweet Seeds', 'mallowsweet'),
  daisy_seeds: seed('Daisy Seeds', 'daisy'),
  valerian_seeds: seed('Valerian Seeds', 'valerian'),
  shrivelfig_seeds: seed('Shrivelfig Seeds', 'shrivelfig'),
  fluxweed_seeds: seed('Fluxweed Seeds', 'fluxweed'),
  asphodel_seeds: seed('Asphodel Seeds', 'asphodel'),
  hellebore_seeds: seed('Hellebore Seeds', 'hellebore'),
  chomping_cabbage_seeds: seed('Chinese Chomping Cabbage Seeds', 'chomping_cabbage'),
  mandrake_seeds: seed('Mandrake Seeds', 'mandrake'),
  // What the plants give
  dittany_leaves: part('Dittany Leaves', 'items/plants/UI_T_Dittany.webp', 'Closes a wound almost as you watch.'),
  knotgrass_sprig: part('Knotgrass Sprig', 'items/plants/UI_T_Knotgrass_Byproduct.webp'),
  mallowsweet_leaves: part('Mallowsweet Leaves', 'items/plants/UI_T_Mallowsweet_Byproduct.webp'),
  daisy_roots: part('Daisy Roots', 'herbs/daisy/mature.webp'),
  valerian_sprigs: part('Valerian Sprigs', 'herbs/valerian/mature.webp', 'Smells of old socks. Sends you off beautifully.'),
  shrivelfig_fruit: part('Shrivelfig Fruit', 'items/ingredients/UI_T_Shrivelfig_Byproduct.webp'),
  fluxweed_stem: part('Fluxweed Stem', 'items/ingredients/UI_T_Fluxweed_Byproduct_Refined.webp'),
  asphodel_root: part('Asphodel Root', 'herbs/asphodel/mature.webp'),
  syrup_of_hellebore: part('Syrup of Hellebore', 'herbs/hellebore/mature.webp', 'Pressed from the petals. Blue, and very easy to overdo.', 90),
  chomping_cabbage_leaves: part('Chinese Chomping Cabbage Leaves', 'items/ingredients/UI_T_ChompingCabbage_Leaves.webp', 'Mind your fingers, even now.', 120),
  mandrake_root: part('Mandrake Root', 'items/plants/UI_T_Mandrake_Byproduct.webp', 'Stewed, it brings back those who have been cursed or petrified.', 300),
  // From the apothecary's jars, or the wild
  horklump_juice: part('Horklump Juice', 'items/potions/UI_T_HorklumpJuice.webp', undefined, 90),
  ashwinder_eggs: part('Ashwinder Eggs', 'items/ingredients/UI_T_AshwinderEggs.webp', 'Kept frozen, or they set the shelf alight.'),
  mongrel_fur: part('Mongrel Fur', 'items/ingredients/UI_T_Wolf_Byproduct.webp', undefined, 20),
  leech_juice: part('Leech Juice', 'items/ingredients/UI_T_LeechJuice.webp', undefined, 90),
  spider_fang: part('Spider Fang', 'items/ingredients/UI_T_Spider_fang.webp'),
  leaping_toadstool_caps: part('Leaping Toadstool Caps', 'items/plants/UI_T_LeapingToadstool_Byproduct.webp'),
  troll_bogeys: part('Troll Bogeys', 'items/ingredients/UI_T_TrollMucus.webp', 'Nobody asks how they are collected.', 90),
  lacewing_flies: part('Lacewing Flies', 'items/ingredients/UI_T_LacewingFlies.webp', undefined, 20),
  dugbog_tongue: part('Dugbog Tongue', 'items/ingredients/UI_T_DugbogTongue.webp', undefined, 120),
  stench_of_the_dead: part('Stench of the Dead', undefined, 'Bottled, thankfully.', 90),
  moonstone_powder: part('Powdered Moonstone', 'items/ingredients/UI_T_MoonstonePowder.webp'),
  flobberworm_mucus: part('Flobberworm Mucus', undefined, 'Thickens nearly anything.', 90),
  bezoar: part('Bezoar', undefined, 'A stone from the stomach of a goat. Saves you from most poisons.', 60),
  // For the soil
  dragon_dung_fertiliser: part('Dragon Dung Fertiliser', undefined, 'Nothing grows a plant faster. Nothing smells worse.', 500),
  mooncalf_dung: part('Mooncalf Dung', 'items/ingredients/UI_T_Mooncalf_Fertilizer.webp', 'Gathered before sunrise. Makes for a bigger harvest.', 400),
  // Potions (wiggenweld_potion is sb-core's own item)
  edurus_potion: potion('Edurus Potion', 'Hardens the skin for a while.', 'UI_T_Edurus'),
  maxima_potion: potion('Maxima Potion', 'Puts more strength behind your spells.', 'UI_T_Maxima'),
  invisibility_potion: potion('Invisibility Potion', 'Nobody sees you for a short while.', 'UI_T_InvisibilityPotion'),
  focus_potion: potion('Focus Potion', 'Clears the head. Spells come back to you sooner.', 'UI_T_AMFillPotion'),
  thunderbrew: potion('Thunderbrew', 'A storm in a bottle, and you in the middle of it.', 'wy_thunderbrew'),
  felix_felicis: potion('Felix Felicis', 'Liquid luck. Everything you learn today sticks.', 'UI_T_FelixFelicis'),
  essence_of_dittany: potion('Essence of Dittany', 'A few drops close the worst of wounds.', 'UI_T_EssenceOfDittany'),
  blood_replenishing_potion: potion('Blood-Replenishing Potion', 'Puts back what you lost.'),
  skele_gro: potion('Skele-Gro', 'Mends bones, and grows back the ones that went missing. It is not pleasant.'),
  antidote_to_common_poisons: potion('Antidote to Common Poisons', 'For bites, stings and a bad batch of somebody else\'s brewing.'),
  pepperup_potion: potion('Pepperup Potion', 'Cures a cold. Steam comes out of your ears for hours.'),
  draught_of_peace: potion('Draught of Peace', 'Calms a troubled mind.'),
  sleeping_draught: potion('Sleeping Draught', 'You will be asleep before you put the bottle down.'),
  shrinking_solution: potion('Shrinking Solution', 'Makes you rather smaller for a while.'),
  mandrake_restorative_draught: potion('Mandrake Restorative Draught', 'Returns the cursed and the petrified to themselves.'),
};

export type PlotSize = 'small' | 'medium' | 'large';
export const SIZES: readonly PlotSize[] = ['small', 'medium', 'large'];

export interface Plant {
  label: string;
  /** The item that is planted. */
  seed: string;
  /** What a harvest gives, and how many (before care and skill). */
  gives: string;
  yield: number;
  /** Minutes from seed to ripe. */
  minutes: number;
  /** The smallest plot it fits in. */
  size: PlotSize;
  /** The Herbology rank needed, 0 (Novice) to 4 (Master). */
  level: number;
  /** Folder of growth pictures on the icon CDN (herbs/<art>/sprout.webp ...). */
  art?: string;
}

export const PLANTS: Record<string, Plant> = {
  dittany: { label: 'Dittany', seed: 'dittany_seeds', gives: 'dittany_leaves', yield: 3, minutes: 6, size: 'small', level: 0, art: 'dittany' },
  knotgrass: { label: 'Knotgrass', seed: 'knotgrass_seeds', gives: 'knotgrass_sprig', yield: 3, minutes: 6, size: 'small', level: 0, art: 'knotgrass' },
  mallowsweet: { label: 'Mallowsweet', seed: 'mallowsweet_seeds', gives: 'mallowsweet_leaves', yield: 3, minutes: 8, size: 'small', level: 0, art: 'mallowsweet' },
  daisy: { label: 'Daisy', seed: 'daisy_seeds', gives: 'daisy_roots', yield: 4, minutes: 5, size: 'small', level: 0, art: 'daisy' },
  valerian: { label: 'Valerian', seed: 'valerian_seeds', gives: 'valerian_sprigs', yield: 3, minutes: 8, size: 'small', level: 1, art: 'valerian' },
  shrivelfig: { label: 'Shrivelfig', seed: 'shrivelfig_seeds', gives: 'shrivelfig_fruit', yield: 3, minutes: 10, size: 'medium', level: 1, art: 'shrivelfig' },
  fluxweed: { label: 'Fluxweed', seed: 'fluxweed_seeds', gives: 'fluxweed_stem', yield: 2, minutes: 12, size: 'medium', level: 1, art: 'fluxweed' },
  asphodel: { label: 'Asphodel', seed: 'asphodel_seeds', gives: 'asphodel_root', yield: 2, minutes: 12, size: 'medium', level: 2, art: 'asphodel' },
  hellebore: { label: 'Hellebore', seed: 'hellebore_seeds', gives: 'syrup_of_hellebore', yield: 2, minutes: 12, size: 'medium', level: 2, art: 'hellebore' },
  chomping_cabbage: { label: 'Chinese Chomping Cabbage', seed: 'chomping_cabbage_seeds', gives: 'chomping_cabbage_leaves', yield: 2, minutes: 15, size: 'large', level: 2, art: 'chomping_cabbage' },
  mandrake: { label: 'Mandrake', seed: 'mandrake_seeds', gives: 'mandrake_root', yield: 1, minutes: 20, size: 'large', level: 3, art: 'mandrake' },
};

export interface Recipe {
  /** The potion it makes, and how many bottles a batch gives. */
  makes: string;
  count: number;
  inputs: Record<string, number>;
  /** Seconds on the fire, for one batch. */
  seconds: number;
  /** The Potions rank needed, 0 (Novice) to 4 (Master). */
  level: number;
}

export const RECIPES: Record<string, Recipe> = {
  wiggenweld_potion: { makes: 'wiggenweld_potion', count: 1, inputs: { horklump_juice: 1, dittany_leaves: 1 }, seconds: 45, level: 0 },
  pepperup_potion: { makes: 'pepperup_potion', count: 1, inputs: { knotgrass_sprig: 1, ashwinder_eggs: 1 }, seconds: 45, level: 0 },
  shrinking_solution: { makes: 'shrinking_solution', count: 1, inputs: { daisy_roots: 2, shrivelfig_fruit: 1, leech_juice: 1 }, seconds: 60, level: 0 },
  antidote_to_common_poisons: { makes: 'antidote_to_common_poisons', count: 1, inputs: { bezoar: 1, mallowsweet_leaves: 1 }, seconds: 60, level: 0 },
  edurus_potion: { makes: 'edurus_potion', count: 1, inputs: { ashwinder_eggs: 1, mongrel_fur: 1 }, seconds: 60, level: 1 },
  maxima_potion: { makes: 'maxima_potion', count: 1, inputs: { leech_juice: 1, spider_fang: 1 }, seconds: 60, level: 1 },
  sleeping_draught: { makes: 'sleeping_draught', count: 1, inputs: { valerian_sprigs: 2, flobberworm_mucus: 1 }, seconds: 75, level: 1 },
  essence_of_dittany: { makes: 'essence_of_dittany', count: 1, inputs: { dittany_leaves: 3, flobberworm_mucus: 1 }, seconds: 75, level: 1 },
  blood_replenishing_potion: { makes: 'blood_replenishing_potion', count: 1, inputs: { dittany_leaves: 1, leech_juice: 1, mallowsweet_leaves: 1 }, seconds: 90, level: 2 },
  focus_potion: { makes: 'focus_potion', count: 1, inputs: { lacewing_flies: 1, fluxweed_stem: 1, dugbog_tongue: 1 }, seconds: 90, level: 2 },
  invisibility_potion: { makes: 'invisibility_potion', count: 1, inputs: { leaping_toadstool_caps: 1, knotgrass_sprig: 1, troll_bogeys: 1 }, seconds: 90, level: 2 },
  draught_of_peace: { makes: 'draught_of_peace', count: 1, inputs: { moonstone_powder: 1, syrup_of_hellebore: 1, valerian_sprigs: 1 }, seconds: 105, level: 2 },
  thunderbrew: { makes: 'thunderbrew', count: 1, inputs: { leech_juice: 1, shrivelfig_fruit: 1, stench_of_the_dead: 1 }, seconds: 120, level: 3 },
  skele_gro: { makes: 'skele_gro', count: 1, inputs: { chomping_cabbage_leaves: 1, dugbog_tongue: 1, asphodel_root: 1 }, seconds: 120, level: 3 },
  mandrake_restorative_draught: { makes: 'mandrake_restorative_draught', count: 1, inputs: { mandrake_root: 1, asphodel_root: 1, moonstone_powder: 1 }, seconds: 150, level: 4 },
  felix_felicis: { makes: 'felix_felicis', count: 1, inputs: { ashwinder_eggs: 2, fluxweed_stem: 2, lacewing_flies: 2, moonstone_powder: 1 }, seconds: 180, level: 4 },
};

/**
 * One thing a potion does. The kinds sb-potions knows:
 *  heal        { percent, revive? }         a share of full health back (60 is 60%). `revive` is for sb-stmungos: the share
 *                                           a Healer brings a fallen patient round with when they treat with this potion
 *  native      { name, seconds }            one of the game's own timed potion effects, by its name in the game
 *  damageTaken { multiplier, seconds }      0.5 halves what hits you
 *  damageGiven { multiplier, seconds }      1.5 puts half as much again behind your spells
 *  invisible   { seconds }                  other players can't see you
 *  scale       { scale, seconds }           0.6 is rather small, 1.4 rather large
 *  sleep       { seconds }                  out cold on the floor
 *  activity    { id }                       one of the game's little scenes ("pepperup": steam from the ears)
 *  skin        { name, seconds }            one of the game's skin effects, by name
 *  xp          { multiplier, seconds }      sb-leveling XP counts for more
 *  cure        { tags: [...] }              says what it treats ("wounds", "poison"...) for resources like a hospital
 * Other resources add kinds of their own with `getPotions().registerEffect`.
 */
export interface Effect { type: string; [option: string]: unknown }
export interface Potion { effects: Effect[]; /** Seconds to drink it. */ seconds?: number }

export const POTIONS: Record<string, Potion> = {
  wiggenweld_potion: { effects: [{ type: 'heal', percent: 60 }, { type: 'cure', tags: ['wounds'] }] },
  essence_of_dittany: { effects: [{ type: 'heal', percent: 100, revive: 50 }, { type: 'cure', tags: ['wounds', 'burns', 'bleeding'] }] },
  blood_replenishing_potion: { effects: [{ type: 'heal', percent: 40, revive: 25 }, { type: 'cure', tags: ['bleeding'] }] },
  skele_gro: { effects: [{ type: 'heal', percent: 25 }, { type: 'cure', tags: ['bones'] }] },
  antidote_to_common_poisons: { effects: [{ type: 'heal', percent: 15 }, { type: 'cure', tags: ['poison'] }] },
  pepperup_potion: { effects: [{ type: 'activity', id: 'pepperup' }, { type: 'heal', percent: 10 }, { type: 'cure', tags: ['cold'] }] },
  draught_of_peace: { effects: [{ type: 'cure', tags: ['panic', 'shock'] }] },
  mandrake_restorative_draught: { effects: [{ type: 'heal', percent: 100, revive: 60 }, { type: 'cure', tags: ['petrified', 'curse'] }] },
  edurus_potion: { effects: [{ type: 'native', name: 'Edurus', seconds: 60 }, { type: 'damageTaken', multiplier: 0.5, seconds: 60 }] },
  maxima_potion: { effects: [{ type: 'native', name: 'Maxima', seconds: 60 }, { type: 'damageGiven', multiplier: 1.5, seconds: 60 }] },
  focus_potion: { effects: [{ type: 'native', name: 'Focus', seconds: 45 }] },
  thunderbrew: { effects: [{ type: 'native', name: 'Thunderbrew', seconds: 30 }] },
  invisibility_potion: { effects: [{ type: 'native', name: 'Invisibility', seconds: 30 }, { type: 'invisible', seconds: 30 }] },
  felix_felicis: { effects: [{ type: 'xp', multiplier: 1.25, seconds: 600 }] },
  sleeping_draught: { effects: [{ type: 'sleep', seconds: 20 }] },
  shrinking_solution: { effects: [{ type: 'scale', scale: 0.6, seconds: 120 }] },
};

/** Price lists sb-potions hands to sb-shops when it is running. */
export const CATALOGUES: Record<string, { label: string; template?: { label: string; kind: 'ministry'; type: 'general' }; items: Record<string, string> }> = {
  apothecary: {
    label: "J. Pippin's Potions",
    items: {
      horklump_juice: '6s', ashwinder_eggs: '9s', mongrel_fur: '7s', leech_juice: '7s', spider_fang: '10s', leaping_toadstool_caps: '8s',
      troll_bogeys: '12s', lacewing_flies: '9s', dugbog_tongue: '14s', stench_of_the_dead: '1g', moonstone_powder: '1g 4s', flobberworm_mucus: '5s', bezoar: '1g',
      pepperup_potion: '1g', antidote_to_common_poisons: '2g', essence_of_dittany: '3g', blood_replenishing_potion: '3g', sleeping_draught: '2g 8s',
      shrinking_solution: '2g', draught_of_peace: '4g', invisibility_potion: '4g', focus_potion: '4g', thunderbrew: '5g', skele_gro: '6g',
    },
  },
  dogweed_deathcap: {
    label: 'Dogweed and Deathcap',
    template: { label: 'Dogweed and Deathcap', kind: 'ministry', type: 'general' },
    items: {
      dittany_seeds: '3s', knotgrass_seeds: '3s', mallowsweet_seeds: '4s', daisy_seeds: '2s', valerian_seeds: '6s', shrivelfig_seeds: '8s',
      fluxweed_seeds: '10s', asphodel_seeds: '12s', hellebore_seeds: '12s', chomping_cabbage_seeds: '1g', mandrake_seeds: '2g',
      dragon_dung_fertiliser: '8s', mooncalf_dung: '12s',
    },
  },
};
