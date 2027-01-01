import path from 'node:path';
import type { GearSlot, SpellBoxPlayer } from '@spellbox/sdk';
import { getThirdEye, reportServerError, waitForSpellBox, RESOURCES } from '@spellbox/sdk';
import { register, type ShopsWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

type InventoryExport = {
  icons?: (item: string, player?: SpellBoxPlayer) => string[];
  equip?: (player: SpellBoxPlayer, slot: number) => { ok: boolean };
};
const inventory = (): InventoryExport | undefined => {
  try { return Imports.get(RESOURCES.inventory)?.inventory as InventoryExport | undefined; } catch { return undefined; }
};

/* ---- trying clothes on: the game's cosmetic slots, which only draw (nothing is owned or worn) ---- */

const TRY_SLOT: Partial<Record<GearSlot, string>> = { head: 'SbTryHead', face: 'SbTryFace', neck: 'SbTryNeck', hands: 'SbTryHand', back: 'SbTryBack', outfit: 'SbTryOutfit' };
const bare = (id: string) => /^(?:GA_|Gear_)?((?:Back|Outfit|Head|Neck|Hand|Face)_\d+(?:_b(?=_|$))?)/i.exec(id)?.[1]?.toLowerCase() ?? id.toLowerCase();
let gearIds: string[] | null = null;
const realIds = new Map<string, string>();
/** Lists use the bare id (Outfit_002); the game's own gear data may know it as Outfit_002_Basic. */
function gameIdFor(id: string): string {
  const hit = realIds.get(id.toLowerCase());
  if (hit) return hit;
  if (!gearIds) { try { gearIds = InventoryCatalog.list({ kind: 'gear' }).map((d) => d.itemId); } catch { gearIds = []; } }
  const exact = gearIds.find((c) => c.toLowerCase() === id.toLowerCase());
  const twins = gearIds.filter((c) => bare(c) === bare(id));
  const real = exact ?? twins.find((c) => /_basic$/i.test(c)) ?? twins.sort((a, b) => a.length - b.length)[0] ?? id;
  realIds.set(id.toLowerCase(), real);
  return real;
}

/** Who has something on from the shelves, so it can come off if this resource stops under them. */
const fitting = new Set<string>();
Events.on('resourceStop', (name) => {
  if (String(name) !== 'sb-shops') return;
  for (const key of fitting) {
    const [source, slot] = key.split(':');
    try { PlayerManager.getById(Number(source))?.setCosmetic(slot!, null); } catch { /* they left */ }
  }
  fitting.clear();
});
Events.on('playerDisconnected', (p) => { for (const key of [...fitting]) if (key.startsWith(`${p.id}:`)) fitting.delete(key); });

/** The game, as sb-shops sees it: where people stand, what they try on, how they feel after a pasty. */
const world: ShopsWorld = {
  where(source) {
    try {
      const loc = PlayerManager.getById(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
  tryOn(source, slot, gearId) {
    const name = TRY_SLOT[slot];
    const p = PlayerManager.getById(source);
    if (!name || !p) return false;
    try {
      p.setCosmetic(name, gearId ? { gear: gameIdFor(gearId) } : null);
      if (gearId) fitting.add(`${source}:${name}`); else fitting.delete(`${source}:${name}`);
      return true;
    } catch (e) {
      console.warn(`[sb-shops] trying ${gearId ?? 'nothing'} on ${source}: ${(e as Error).message}`);
      return false;
    }
  },
  heal(source, percent) {
    const p = PlayerManager.getById(source);
    if (!p) return false;
    try {
      const vitals = Pvp.getVitals(source);
      const max = vitals?.max || p.maxHealth;
      if (!vitals || !(max > 0)) return false;
      // Nothing to give back to someone who's down, or already at their best.
      if (vitals.hp <= 0 || vitals.hp >= max) return false;
      p.setHealth(Math.min(max, Math.round(vitals.hp + (max * percent) / 100)));
      return true;
    } catch { return false; }
  },
  potion(player, item) {
    let potions: { get?(item: string): unknown; drink?(player: SpellBoxPlayer, item: string): Promise<boolean> } | undefined;
    try { potions = Imports.get(RESOURCES.potions)?.potions as typeof potions; } catch { return undefined; }
    if (!potions?.drink || !potions.get?.(item)) return undefined;
    return potions.drink(player, item);
  },
  wear(player, item) {
    const inv = inventory();
    const slot = player.items.list().find((i) => i.name === item)?.slot;
    if (!inv?.equip || slot === undefined) return false;
    try { return !!inv.equip(player, slot)?.ok; } catch { return false; }
  },
};

/** Clothes are sb-inventory's: give it a moment to start, so a robe on our shelves is the robe in its wardrobe. */
const settle = async (ms: number) => {
  for (let waited = 0; waited < ms && !inventory(); waited += 250) await new Promise((r) => setTimeout(r, 250));
};

waitForSpellBox()
  .then(async (sb) => {
    await settle(6000);
    return register(sb, {
      resourceDir, world,
      eye: () => getThirdEye(),
      // Item pictures come from sb-inventory (its icon CDN setting), when it's running.
      icons: (item, player) => {
        try { return inventory()?.icons?.(item, { data: player.data } as SpellBoxPlayer) ?? []; } catch { return []; }
      },
    });
  })
  .then((shops) => Exports.register('shops', shops.api))
  .catch((e: Error) => { console.error(`[sb-shops] failed to start: ${e.message}`); reportServerError('sb-shops', e, { context: 'starting up' }); });
