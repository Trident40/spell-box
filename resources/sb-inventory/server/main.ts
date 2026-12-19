import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register } from './register.js';
import { CLOTH_SLOTS, type ClothSlot, type InventoryGame, type Worn } from './game.js';
import { sameGear } from './gear-names.js';

const resourceDir = path.resolve(__dirname, '..');

/** Our slot names to the game's (GearSlotTypes: Head, Face, Neck, Hand, Back, Outfit). */
const GAME_SLOT: Record<ClothSlot, string> = { head: 'Head', face: 'Face', neck: 'Neck', hands: 'Hand', back: 'Back', outfit: 'Outfit' };
const OUR_SLOT = new Map(Object.entries(GAME_SLOT).map(([ours, theirs]) => [theirs.toLowerCase(), ours as ClothSlot]));

const asPromise = <T>(fn: (done: (problem: string | null, value?: T) => void) => void, ms = 15_000) => new Promise<{ problem: string | null; value?: T }>((resolve) => {
  const t = setTimeout(() => resolve({ problem: 'the game took too long to answer' }), ms);
  try {
    fn((problem, value) => { clearTimeout(t); resolve({ problem, value }); });
  } catch (e) {
    clearTimeout(t);
    resolve({ problem: (e as Error).message });
  }
});
/*
 * Our clothes use the bare id (Outfit_002), the game's own rows can carry more (Outfit_002_Basic).
 * To hand the game a piece we look up the id its catalog really uses, once per id.
 */
let catalogGear: string[] | null = null;
const realIds = new Map<string, string>();
function gameIdFor(id: string): string {
  const hit = realIds.get(id.toLowerCase());
  if (hit) return hit;
  if (!catalogGear) { try { catalogGear = InventoryCatalog.list({ kind: 'gear' }).map((d) => d.itemId); } catch { catalogGear = []; } }
  const exact = catalogGear.find((c) => c.toLowerCase() === id.toLowerCase());
  const twins = catalogGear.filter((c) => sameGear(c, id));
  const real = exact ?? twins.find((c) => /_basic$/i.test(c)) ?? twins.sort((a, b) => a.length - b.length)[0] ?? id;
  realIds.set(id.toLowerCase(), real);
  return real;
}

const why = (e: { code?: string; message?: string } | null) => (e ? `${e.code ?? 'failed'}${e.message ? `: ${e.message}` : ''}` : null);

/** The real game: positions, the gear manager, the wand and the game's own inventory rows. */
const game: InventoryGame = {
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { x: loc.x, y: loc.y, z: loc.z, area: loc.areaId } : null;
  },
  worn(source) {
    const p = PlayerManager.getById(source);
    const eq = p?.gear.equipped();
    if (!p || !eq) return null;
    const out: Worn = { gear: { head: null, face: null, neck: null, hands: null, back: null, outfit: null }, wand: p.wand.style() };
    for (const [slot, item] of Object.entries(eq)) {
      const ours = OUR_SLOT.get(slot.toLowerCase());
      if (ours && item) out.gear[ours] = item.itemId;
    }
    return out;
  },
  async dress(source, gear, wand) {
    const p = PlayerManager.getById(source);
    if (!p) return ['not connected'];
    // What the player should hear about (a piece that really won't go on), and what only the server
    // console needs (tidying the game's own inventory, the wand).
    const problems: string[] = [];
    const notes: string[] = [];
    const wanted = Object.values(gear).filter((id): id is string => !!id);
    const gearRows = () => p.inventory.list().filter((r) => r.kind === 'gear');

    // 1. Make sure they own each piece. One give each, so a bad id only spoils itself.
    //    A row they already own counts whatever its full id is (Outfit_002_Basic is our Outfit_002).
    for (const id of wanted) {
      if (gearRows().some((r) => sameGear(r.itemId, id))) continue;
      const real = gameIdFor(id);
      const r = await asPromise((done) => p.inventory.patch([{ op: 'give', itemId: real, count: 1, identified: true }], {}, (e) => done(why(e as never))));
      if (r.problem) problems.push(`${id}${real !== id ? ` (as ${real})` : ''}: couldn't be given (${r.problem})`);
    }

    // 2. Put each slot right, wearing the row they own under the id the game gave it.
    const slots = p.gear.slots();
    if (slots.length) {
      const changes: Record<string, string | null> = {};
      const rows = gearRows();
      for (const c of CLOTH_SLOTS) {
        const name = slots.find((s) => s.toLowerCase() === GAME_SLOT[c].toLowerCase());
        if (!name) continue;
        const id = gear[c];
        const owned = id ? rows.find((r) => sameGear(r.itemId, id)) : undefined;
        changes[name] = id ? owned?.itemId ?? gameIdFor(id) : null;
      }
      const r = await asPromise<{ changes?: readonly { slot: string; ok: boolean; code?: string; message?: string }[] }>((done) =>
        p.gear.apply(changes, (e, result) => done(why(e), result ?? undefined)));
      if (r.problem) problems.push(`gear: ${r.problem}`);
      for (const c of r.value?.changes ?? []) {
        if (c.ok) continue;
        // Taking off something that's already off isn't worth bothering anyone about.
        if (c.code === 'GEAR_SLOT_EMPTY') continue;
        problems.push(`${c.slot} ${changes[c.slot] ?? '(empty)'}: ${c.code ?? 'failed'}${c.message ? ` ${c.message}` : ''}`);
      }
    }

    // 3. Tidy up: the game's own inventory keeps only what they wear, so there's nothing else to
    //    change into. Best effort, after they're dressed, and never the player's problem.
    const keep = gearRows().filter((r) => !wanted.some((id) => sameGear(id, r.itemId)) && !r.equipped);
    for (const row of keep) {
      const r = await asPromise((done) => p.inventory.patch([{ op: 'remove', itemId: row.itemId, count: row.count, variation: row.variation, unique: row.unique }], {}, (e) => done(why(e as never))));
      if (r.problem) notes.push(`left ${row.itemId} in the game inventory (${r.problem})`);
    }

    if (wand && wand !== p.wand.style()) {
      const r = await asPromise((done) => p.wand.setStyle(wand, (e) => done(e ? `${e.code}: ${e.message}` : null)));
      if (r.problem) notes.push(`wand ${wand}: ${r.problem}`);
    }
    if (notes.length) console.warn(`[sb-inventory] dressing ${source}: ${notes.join('; ')}`);
    return problems;
  },
  setGearStats(source, on) {
    const p = PlayerManager.getById(source);
    if (!p) return;
    p.setGearStatMultiplier(on ? null : 0);
    p.setGearTraits(on ? null : false);
  },
  onGearChanged(handler) {
    Events.on('playerGearChanged', (p) => {
      try { handler(p.id); } catch (e) { console.error('[sb-inventory] gear change', e); reportServerError('sb-inventory', e, { source: p.id, context: 'gear changed in game' }); }
    });
  },
  gearIds() {
    try { return InventoryCatalog.list({ kind: 'gear' }).map((d) => d.itemId); } catch { return []; }
  },
};

waitForSpellBox()
  .then(async (sb) => {
    const api = await register(sb, { resourceDir, game });
    Exports.register('inventory', api);
    // Trunk writes are gathered for a moment; make sure the last ones land before we go.
    Events.on('resourceStop', (name) => { if (String(name) === 'sb-inventory') void api.flush(); });
  })
  .catch((e: Error) => { console.error(`[sb-inventory] failed to start: ${e.message}`); reportServerError('sb-inventory', e, { context: 'starting up' }); });
