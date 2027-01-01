import fs from 'node:fs';
import path from 'node:path';
import type { GearSlot, ItemDefinition, SpellBoxServerApi } from '@spellbox/sdk';
import { bareGearId, GEAR_NAMES, sameGear } from './gear-names.js';

/**
 * config/wardrobe.json: the clothes and wands this server knows, as items. Owners can add pieces
 * by hand or in game (/wardrobe add), and whatever a character is wearing the first time they
 * play with the new satchel is added here on its own, so it can go into their equipment.
 * Labels are guesses from the game's ids at first: rename them here to anything you like.
 */
export interface WardrobeEntry {
  label: string;
  gear: { slot: GearSlot; id: string };
  weight?: number;
  description?: string;
  image?: string;
}


/**
 * What a fresh server's wardrobe.json starts with: school basics and a few things for grown-ups.
 * The ids are the game's own GearIDs; /gearids in game lists every one the game knows.
 */
export const STARTER: Record<string, WardrobeEntry> = {
  robe_traditional: { label: 'Traditional School Robe', gear: { slot: 'back', id: 'Back_001' }, weight: 1100, description: 'The robe every first-year is measured for.' },
  robe_classical: { label: 'Classical School Robe', gear: { slot: 'back', id: 'Back_003' }, weight: 1100 },
  robe_trimmed: { label: 'Trimmed School Robe', gear: { slot: 'back', id: 'Back_005' }, weight: 1100 },
  robe_scholars: { label: "Scholar's Robe", gear: { slot: 'back', id: 'Back_012' }, weight: 1100 },
  cloak_school: { label: 'Traditional School Cloak', gear: { slot: 'back', id: 'Back_028' }, weight: 1300 },
  cloak_house: { label: 'Charming House Cloak', gear: { slot: 'back', id: 'Back_035' }, weight: 1300 },
  cloak_highland: { label: 'Highland Explorer Cloak', gear: { slot: 'back', id: 'Back_009' }, weight: 1400 },
  coat_overcoat: { label: 'Rugged Overcoat', gear: { slot: 'back', id: 'Back_014' }, weight: 1600 },
  coat_leather: { label: 'Leather Longcoat', gear: { slot: 'back', id: 'Back_079' }, weight: 1800 },
  robe_dress: { label: 'Fashionable Dress Robes', gear: { slot: 'back', id: 'Back_133' }, weight: 1200, description: 'For the Yule Ball, or a very good dinner.' },
  uniform_plaid: { label: 'Plaid Formal School Uniform', gear: { slot: 'outfit', id: 'Outfit_003' }, weight: 1200 },
  uniform_jumper: { label: 'Jumper School Uniform', gear: { slot: 'outfit', id: 'Outfit_007' }, weight: 1200 },
  uniform_tie: { label: 'Plaid Shirt and Tie School Uniform', gear: { slot: 'outfit', id: 'Outfit_006' }, weight: 1100 },
  uniform_prefect: { label: 'Prefect School Uniform', gear: { slot: 'outfit', id: 'Outfit_013' }, weight: 1200 },
  nightwear_light: { label: 'Light Nightwear', gear: { slot: 'outfit', id: 'Outfit_018' }, weight: 600 },
  garb_victorian: { label: 'Common Victorian Garb', gear: { slot: 'outfit', id: 'Outfit_002' }, weight: 1300 },
  garb_rustic: { label: 'Rustic Garb', gear: { slot: 'outfit', id: 'Outfit_101' }, weight: 1300 },
  ensemble_shopkeeper: { label: "Shopkeeper's Ensemble", gear: { slot: 'outfit', id: 'Outfit_076' }, weight: 1300 },
  ensemble_aristocratic: { label: 'Aristocratic Ensemble', gear: { slot: 'outfit', id: 'Outfit_102' }, weight: 1400 },
  hat_first_year: { label: 'First-Year Cap', gear: { slot: 'head', id: 'Head_015' }, weight: 200 },
  hat_sorcerer: { label: 'Classic Sorcerer Hat', gear: { slot: 'head', id: 'Head_031' }, weight: 300 },
  hat_bowler: { label: 'Black Bowler Hat', gear: { slot: 'head', id: 'Head_008' }, weight: 300 },
  hat_top: { label: 'Stylish Top Hat', gear: { slot: 'head', id: 'Head_020' }, weight: 350 },
  hat_flatcap: { label: 'Leather Flatcap', gear: { slot: 'head', id: 'Head_033' }, weight: 200 },
  hat_herbologist: { label: 'Light Herbologist Hat', gear: { slot: 'head', id: 'Head_026' }, weight: 250 },
  scarf_house: { label: 'Striped House Colour Scarf', gear: { slot: 'neck', id: 'Neck_001' }, weight: 250 },
  scarf_emblem: { label: 'House Emblem Scarf', gear: { slot: 'neck', id: 'Neck_018' }, weight: 250 },
  scarf_wool: { label: 'Dusky Wool Scarf', gear: { slot: 'neck', id: 'Neck_014' }, weight: 250 },
  necklace_stone: { label: 'Stone Necklace', gear: { slot: 'neck', id: 'Neck_007' }, weight: 80 },
  gloves_herbology: { label: 'Dragonhide Herbologist Gloves', gear: { slot: 'hands', id: 'Hand_004' }, weight: 250, description: 'Bites from a Venomous Tentacula not included.' },
  gloves_leather_black: { label: 'Black Leather Gloves', gear: { slot: 'hands', id: 'Hand_007' }, weight: 150 },
  gloves_leather_brown: { label: 'Brown Leather Gloves', gear: { slot: 'hands', id: 'Hand_011' }, weight: 150 },
  gloves_fingerless: { label: 'Black Fingerless Gloves', gear: { slot: 'hands', id: 'Hand_013' }, weight: 120 },
  spectacles_round: { label: 'Silver Rimmed Circular Spectacles', gear: { slot: 'face', id: 'Face_004' }, weight: 30 },
  spectacles_halfmoon: { label: 'Gold Rimmed Half-moon Spectacles', gear: { slot: 'face', id: 'Face_007' }, weight: 30 },
  goggles_quidditch: { label: 'Quidditch Goggles', gear: { slot: 'face', id: 'Face_023' }, weight: 120 },
};

const SLOTS: GearSlot[] = ['head', 'face', 'neck', 'hands', 'back', 'outfit', 'wand'];
const NAME = /^[a-z0-9_]{1,48}$/;

/** "Hat_WitchPointy_02" -> "Witch Pointy Hat 02"-ish. Good enough until an owner renames it. */
export function labelFromId(id: string, slot: GearSlot): string {
  const words = id.replace(/^(GA|GearID|Gear)_/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[_\s]+/).filter(Boolean);
  const nice = words.map((w) => (/^\d+$/.test(w) ? `No. ${Number(w)}` : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join(' ');
  if (slot === 'wand') return nice ? `Wand (${nice})` : 'Wand';
  return nice || 'Clothing';
}

/** Item names are lowercase; long game ids get a short hash so the name stays under 48 characters. */
export function nameFromId(id: string, slot: GearSlot): string {
  const prefix = slot === 'wand' ? 'wand_' : 'gear_';
  const base = (prefix + id.toLowerCase().replace(/[^a-z0-9_]/g, '_')).replace(/_+/g, '_');
  if (base.length <= 48) return base;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `${base.slice(0, 40)}_${h.toString(36).slice(0, 7)}`;
}

function read(file: string, warn: (m: string) => void): Record<string, WardrobeEntry> {
  if (!fs.existsSync(file)) return {};
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`config/wardrobe.json is not valid JSON: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('config/wardrobe.json should be an object of items');
  const out: Record<string, WardrobeEntry> = {};
  for (const [name, v] of Object.entries(raw as Record<string, any>)) {
    if (!NAME.test(name)) { warn(`wardrobe.json: skipped "${name}" (names are lowercase letters, numbers and _)`); continue; }
    if (typeof v?.label !== 'string' || !SLOTS.includes(v?.gear?.slot) || typeof v?.gear?.id !== 'string' || !/^[A-Za-z0-9_]{1,96}$/.test(v.gear.id)) {
      warn(`wardrobe.json: skipped "${name}" (needs a label and gear: { slot, id })`);
      continue;
    }
    out[name] = {
      label: v.label, gear: { slot: v.gear.slot, id: v.gear.id },
      ...(typeof v.weight === 'number' && v.weight >= 0 ? { weight: v.weight } : {}),
      ...(typeof v.description === 'string' ? { description: v.description } : {}),
      ...(typeof v.image === 'string' ? { image: v.image } : {}),
    };
  }
  return out;
}

export function createWardrobe(sb: SpellBoxServerApi, resourceDir: string, log: { info(m: string): void; warn(m: string): void }) {
  const file = path.join(resourceDir, 'config', 'wardrobe.json');
  const fresh = !fs.existsSync(file);
  const entries = fresh ? { ...STARTER } : read(file, log.warn);

  // Pieces picked up from what people wore before we knew the game's names got made-up labels
  // ("Outfit No. 2 Basic"). Give them their real names; anything an owner renamed is left alone.
  let renamed = 0;
  for (const e of Object.values(entries)) {
    const real = GEAR_NAMES[bareGearId(e.gear.id)];
    if (real && e.label !== real && e.label === labelFromId(e.gear.id, e.gear.slot)) { e.label = real; renamed++; }
  }

  const asItem = (e: WardrobeEntry): Omit<ItemDefinition, 'name'> => ({
    label: e.label, weight: e.weight ?? (e.gear.slot === 'wand' ? 30 : e.gear.slot === 'outfit' ? 1200 : 300),
    stack: false, usable: false, consume: false, category: e.gear.slot === 'wand' ? 'wand' : 'clothing', gear: e.gear,
    ...(e.description ? { description: e.description } : {}), ...(e.image ? { image: e.image } : {}),
  });

  for (const [name, e] of Object.entries(entries)) {
    if (!sb.items.define(name, asItem(e)) && !sb.items.get(name)?.gear) log.warn(`wardrobe.json: "${name}" clashes with an item in sb-core's items.json that isn't wearable`);
  }

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(entries, null, 2) + '\n');
  };
  if (fresh || renamed) {
    try { save(); log.info(fresh ? 'wrote default config/wardrobe.json' : `named ${renamed} piece(s) of clothing in config/wardrobe.json`); } catch (e) { log.warn(`could not write config/wardrobe.json: ${(e as Error).message}`); }
  }

  return {
    /** The item that wears this game id in this slot, from items.json or the wardrobe. Made if there is none yet. */
    learn(id: string, slot: GearSlot, label?: string): string | null {
      for (const [name, def] of Object.entries(sb.items.all())) {
        if (def.gear?.slot === slot && (slot === 'wand' ? def.gear.id.toLowerCase() === id.toLowerCase() : sameGear(def.gear.id, id))) return name;
      }
      if (!/^[A-Za-z0-9_]{1,96}$/.test(id)) return null;
      // Kept under the bare id (Outfit_002, not Outfit_002_Basic) so it matches the lists and pictures.
      if (slot !== 'wand') id = bareGearId(id);
      const name = nameFromId(id, slot);
      const entry: WardrobeEntry = { label: label ?? GEAR_NAMES[id] ?? labelFromId(id, slot), gear: { slot, id } };
      if (!sb.items.define(name, asItem(entry))) return sb.items.get(name)?.gear ? name : null;
      entries[name] = entry;
      try { save(); } catch (e) { log.warn(`could not write config/wardrobe.json: ${(e as Error).message}`); }
      log.info(`wardrobe: added ${name} (${slot}, ${id}). Rename it in config/wardrobe.json if you like.`);
      return name;
    },
    /**
     * Makes a piece of clothing an item again under the name it already goes by, for as long as the
     * server runs. Nothing is written to wardrobe.json: whoever first made it an item still owns it.
     */
    recall(name: string, id: string, slot: GearSlot): boolean {
      if (sb.items.get(name)) return !!sb.items.get(name)?.gear;
      return sb.items.define(name, asItem({ label: GEAR_NAMES[id] ?? labelFromId(id, slot), gear: { slot, id } }));
    },
    entries: () => ({ ...entries }),
  };
}
export type Wardrobe = ReturnType<typeof createWardrobe>;
