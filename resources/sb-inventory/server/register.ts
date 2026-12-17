import type { GearSlot, ItemDefinition, ItemSlot, LifeStage, SpellBoxPlayer, SpellBoxServerApi } from '@spellbox/sdk';
import { GEAR_SLOTS } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { inventorySchema, DEFAULTS, type InventoryConfig } from './config.js';
import { CLOTH_SLOTS, type ClothSlot, type InventoryGame, type Spot } from './game.js';
import { satchelBox, type Box } from './slots.js';
import { createGround, createStashes, stashId, stashMigrations, type Pile, type StashDef } from './storage.js';
import { createWardrobe } from './wardrobe.js';
import { bareGearId, sameGear } from './gear-names.js';
import { locales } from '../locales/index.js';

export type { InventoryConfig } from './config.js';
export type { InventoryGame } from './game.js';

/* ------------------------------------------------------------------ what the screen gets */

export interface ItemView {
  slot: number;
  name: string;
  label: string;
  count: number;
  /** Grams, for one. */
  weight: number;
  category: string;
  usable: boolean;
  gear?: GearSlot;
  description?: string;
  /** Pictures to try in order; the screen falls back to its own icon when none loads. */
  icons: string[];
}

export interface SideView {
  /** "ground:g4", "ground:new", "stash:gryffindor_trunk" */
  key: string;
  kind: 'ground' | 'stash';
  label: string;
  sub: string;
  size: number;
  items: ItemView[];
  weight: number;
  maxWeight: number;
}

export interface InventoryView {
  satchel: { size: number; items: ItemView[]; weight: number; maxWeight: number };
  equipment: Record<GearSlot, ItemView | null>;
  hotbar: number;
  purse: number;
  side: SideView | null;
  /** Other things nearby that could go in the side panel. */
  nearby: { key: string; label: string }[];
  /** People close enough to hand something to. */
  people: { id: number; name: string }[];
  /** Turns the game's own inventory and gear pages off while set. */
  blockGameMenus: boolean;
  mirrorLight: number;
}

/** Where an item sits: a satchel slot, an equipment slot, or a slot of whatever the side panel shows. */
type Loc = { in: 'satchel'; slot: number } | { in: 'gear'; slot: GearSlot } | { in: 'side'; slot: number };

export interface InventoryOptions {
  resourceDir: string;
  config?: unknown;
  /** The game. Leave out in tests that don't care about clothes, positions or the ground. */
  game?: InventoryGame;
  now?: () => number;
}

type Equipment = Partial<Record<GearSlot, { name: string; metadata: Record<string, unknown> }>>;
const EQUIPMENT = 'inventory:equipment';
/** Set once a character's clothes have been taken into their equipment. */
const DRESSED = 'inventory:dressed';

const fail = (reason: string) => ({ ok: false as const, reason });
type Result = { ok: true } | { ok: false; reason: string };
const OK: Result = { ok: true };

/* ------------------------------------------------------------------ input checks */

const int = (v: unknown, min: number, max: number, what: string) => {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw new Error(`bad ${what}`);
  return v as number;
};
const countOf = (v: unknown) => int(v, 1, 1_000_000, 'count');
const optCount = (v: unknown) => (v === undefined || v === null ? undefined : countOf(v));
const gearSlot = (v: unknown): GearSlot => {
  if (!GEAR_SLOTS.includes(v as GearSlot)) throw new Error('bad gear slot');
  return v as GearSlot;
};
const loc = (v: unknown): Loc => {
  const o = v as { in?: unknown; slot?: unknown } | null;
  if (o?.in === 'gear') return { in: 'gear', slot: gearSlot(o.slot) };
  if (o?.in === 'satchel' || o?.in === 'side') return { in: o.in, slot: int(o.slot, 1, 200, 'slot') };
  throw new Error('bad place');
};
const sideKey = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !/^(ground:(new|g\d{1,9})|stash:[a-z0-9_-]{1,48})$/.test(v)) throw new Error('bad side');
  return v;
};

/**
 * sb-inventory: the satchel. Items in numbered slots with weights, clothes and a wand worn in
 * equipment slots (and put on the character for real), a hotbar, trunks and stashes, and the
 * ground. The server decides everything; the screen only asks.
 */
export async function register(sb: SpellBoxServerApi, options: InventoryOptions) {
  const log = sb.logger('sb-inventory');
  sb.i18n.register('sb-inventory', locales);
  const config: InventoryConfig = options.config !== undefined
    ? (() => { const r = inventorySchema.safeParse(options.config); if (!r.success) throw new Error(r.error.issues[0]!.message); return r.data; })()
    : loadConfig(options.resourceDir, 'inventory', inventorySchema, DEFAULTS, (m) => log.info(m));
  const game = options.game;
  const now = options.now ?? Date.now;
  const def = (name: string): ItemDefinition | undefined => sb.items.get(name);

  await sb.database.migrate('inventory', stashMigrations);
  const stashes = createStashes(sb.database.db, def, log);
  await stashes.loadPlaced();
  const ground = createGround(def, config.ground.slots, config.ground.minutes, now);
  const wardrobe = createWardrobe(sb, options.resourceDir, log);

  /* ---------------- helpers ---------------- */

  const weightOfList = (items: ItemSlot[]) => items.reduce((n, s) => n + (def(s.name)?.weight ?? 0) * s.count, 0);
  const satchelOf = (p: SpellBoxPlayer) => satchelBox(p.items, config.maxWeight);
  const equipmentOf = (p: SpellBoxPlayer): Equipment => ({ ...(p.metadata.get<Equipment>(EQUIPMENT) ?? {}) });
  const setEquipment = (p: SpellBoxPlayer, e: Equipment) => p.metadata.set(EQUIPMENT, e);
  const where = (p: SpellBoxPlayer): Spot | null => game?.where(p.source) ?? null;
  /** An item's name as this player reads it (translated, unless the server renamed it). */
  const itemLabel = (p: SpellBoxPlayer, name: string) => sb.i18n.label(p.source, `core.item.${name}`, def(name)?.label ?? name);
  const nameOf = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

  /** Where an item's picture can come from: the server's own images folder, the item's image, the icon CDN. */
  const iconsFor = (name: string, d: ItemDefinition | undefined, who?: SpellBoxPlayer): string[] => {
    const out = [`images/${name}.png`];
    const cdn = config.icons.cdn;
    if (d?.image) {
      if (d.image.startsWith('cdn:')) { if (cdn) out.push(cdn + d.image.slice(4)); } else out.push(d.image);
    }
    if (cdn && d?.gear && d.gear.slot !== 'wand') {
      const g = (who?.data.appearance?.gender ?? who?.data.charinfo.gender) === 'male' ? 'M' : 'F';
      const house = who?.data.school.house && who.data.school.house !== 'Unaffiliated' ? who.data.school.house : 'Gryffindor';
      const long = g === 'F' ? 'Female' : 'Male';
      // The game's ids can carry a variant on the end (Outfit_002_Basic) that the pictures don't
      // (UI_T_GA_Outfit_002_F), so the bare "Slot_NNN" is tried as well.
      const ids = [bareGearId(d.gear.id), d.gear.id];
      for (const id of [...new Set(ids)]) {
        for (const sfx of [`_${g}_${house}`, `_${g}`, `_${long}`, '', `_M_${house}`, '_M', '_Male', '_F']) out.push(`${cdn}items/gear/UI_T_GA_${id}${sfx}.webp`);
      }
    }
    return [...new Set(out)];
  };

  const itemView = (s: ItemSlot, viewer?: SpellBoxPlayer): ItemView => {
    const d = def(s.name);
    return {
      icons: iconsFor(s.name, d, viewer),
      slot: s.slot, name: s.name, label: viewer ? itemLabel(viewer, s.name) : d?.label ?? s.name, count: s.count, weight: d?.weight ?? 0,
      category: d?.category ?? (d?.gear ? (d.gear.slot === 'wand' ? 'wand' : 'clothing') : 'misc'),
      usable: !!d?.usable || !!d?.gear,
      ...(d?.gear ? { gear: d.gear.slot } : {}),
      ...(d?.description ? { description: viewer ? sb.i18n.label(viewer.source, `core.item.${s.name}.description`, d.description) : d.description } : {}),
    };
  };

  /* ---------------- side panel: the ground, trunks, stashes ---------------- */

  /** What each player has open on the side. Resources can open a stash without anyone standing near it. */
  const sides = new Map<number, string>();
  /** Stashes opened by a resource (openStash) for this player: no distance check for those. */
  const granted = new Map<number, Set<string>>();

  const canOpenStash = (p: SpellBoxPlayer, d: StashDef, spot: Spot | null): string | null => {
    if (d.job && p.data.job.name !== d.job) return p.t('inventory.stash.jobOnly', { job: sb.i18n.label(p.source, `core.job.${d.job}`, sb.jobs.get(d.job)?.label ?? d.job) });
    if (d.house && p.data.school.house !== d.house) return p.t('inventory.stash.houseOnly', { house: p.t(`core.house.${d.house}`) });
    if (d.stage && p.data.stage !== d.stage) return d.stage === 'student' ? p.t('inventory.stash.students') : p.t('inventory.stash.graduates');
    if (granted.get(p.source)?.has(d.id)) return null;
    if (!d.spot) return p.t('inventory.stash.elsewhere');
    if (!spot || ground.dist(spot, d.spot) > d.reach) return p.t('inventory.stash.tooFar');
    return null;
  };

  interface Side { key: string; kind: 'ground' | 'stash'; label: string; sub: string; box: Box; pile?: Pile; stash?: StashDef }

  /** Resolves a side key to an open box, checking the player may use it. Creates a new pile for "ground:new". */
  const openSide = async (p: SpellBoxPlayer, key: string, create = false): Promise<Side | string> => {
    const spot = where(p);
    if (key.startsWith('stash:')) {
      const d = stashes.defs.get(key.slice(6));
      if (!d) return p.t('inventory.stash.gone');
      const why = canOpenStash(p, d, spot);
      if (why) return why;
      const box = await stashes.contents(d.id, d.personal ? p.citizenId : '');
      return { key, kind: 'stash', label: d.label, sub: d.personal ? p.t('inventory.side.personal') : p.t('inventory.side.shared'), box, stash: d };
    }
    if (!config.ground.enabled) return p.t('inventory.ground.off');
    if (!spot) return p.t('inventory.ground.noFeet');
    if (key === 'ground:new') {
      const pile = ground.near(spot, config.ground.reach)[0] ?? (create ? ground.create(spot) : undefined);
      if (!pile) return 'ground:new';
      return { key: `ground:${pile.id}`, kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.sub'), box: pile.list, pile };
    }
    const pile = ground.get(key.slice(7));
    if (!pile || ground.dist(pile.spot, spot) > config.ground.reach) return p.t('inventory.gone');
    return { key, kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.sub'), box: pile.list, pile };
  };

  /** Everything this player could open on the side right now, nearest first. */
  const nearbySides = (p: SpellBoxPlayer): { key: string; label: string }[] => {
    const spot = where(p);
    const out: { key: string; label: string; d: number }[] = [];
    for (const d of stashes.defs.values()) {
      if (granted.get(p.source)?.has(d.id)) { out.push({ key: `stash:${d.id}`, label: d.label, d: -1 }); continue; }
      if (!d.spot || !spot) continue;
      const dist = ground.dist(spot, d.spot);
      if (dist <= d.reach && !canOpenStash(p, d, spot)) out.push({ key: `stash:${d.id}`, label: d.label, d: dist });
    }
    if (spot && config.ground.enabled) {
      const piles = ground.near(spot, config.ground.reach);
      piles.forEach((g, i) => out.push({ key: `ground:${g.id}`, label: piles.length > 1 ? p.t('inventory.ground.numbered', { n: i + 1 }) : p.t('inventory.ground.label'), d: ground.dist(spot, g.spot) + 0.001 }));
      if (!piles.length) out.push({ key: 'ground:new', label: p.t('inventory.ground.label'), d: Infinity });
    }
    return out.sort((a, b) => a.d - b.d).map(({ key, label }) => ({ key, label }));
  };

  const sideView = async (p: SpellBoxPlayer): Promise<SideView | null> => {
    const nearby = nearbySides(p);
    let key = sides.get(p.source);
    if (!key || !nearby.some((n) => n.key === key)) key = nearby[0]?.key;
    if (!key) { sides.delete(p.source); return null; }
    sides.set(p.source, key);
    const s = await openSide(p, key);
    if (s === 'ground:new') {
      return { key: 'ground:new', kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.empty'), size: config.ground.slots, items: [], weight: 0, maxWeight: 0 };
    }
    if (typeof s === 'string') { sides.delete(p.source); return null; }
    const items = s.box.list();
    return { key: s.key, kind: s.kind, label: s.label, sub: s.sub, size: s.box.size, items: items.map((i) => itemView(i, p)), weight: weightOfList(items), maxWeight: s.box.maxWeight };
  };

  /* ---------------- the view ---------------- */

  const people = (p: SpellBoxPlayer) => {
    const spot = where(p);
    if (!spot && game) return [];
    return sb.getPlayers().filter((o) => o.source !== p.source).flatMap((o) => {
      if (game) {
        const s = where(o);
        if (!s || ground.dist(s, spot!) > config.giveReach) return [];
      }
      const session = sb.accounts.get(o.source)?.sessionId;
      return [{ id: session ?? o.source, name: nameOf(o) }];
    }).slice(0, 12);
  };

  const view = async (p: SpellBoxPlayer): Promise<InventoryView> => {
    const items = p.items.list();
    const eq = equipmentOf(p);
    const equipment = {} as Record<GearSlot, ItemView | null>;
    for (const g of GEAR_SLOTS) equipment[g] = eq[g] ? itemView({ slot: 0, name: eq[g]!.name, count: 1, metadata: eq[g]!.metadata }, p) : null;
    return {
      satchel: { size: p.items.size(), items: items.map((i) => itemView(i, p)), weight: weightOfList(items), maxWeight: config.maxWeight },
      equipment,
      hotbar: config.hotbar,
      purse: p.money.get('purse'),
      side: await sideView(p),
      nearby: nearbySides(p),
      people: people(p),
      blockGameMenus: config.blockGameMenus,
      mirrorLight: config.mirrorLight,
    };
  };

  /* ---------------- clothes on the character ---------------- */

  const dressing = new Map<number, number>();
  const wornIds = (eq: Equipment) => {
    const gear = {} as Record<ClothSlot, string | null>;
    for (const c of CLOTH_SLOTS) gear[c] = eq[c] ? def(eq[c]!.name)?.gear?.id ?? null : null;
    return { gear, wand: eq.wand ? def(eq.wand.name)?.gear?.id ?? null : null };
  };

  /** Puts the character's equipment on them in game. Problems go to the log and the player. */
  const dress = async (p: SpellBoxPlayer, quiet = false) => {
    if (!game) return;
    const { gear, wand } = wornIds(equipmentOf(p));
    dressing.set(p.source, now());
    try {
      const problems = await game.dress(p.source, gear, wand);
      if (problems.length) {
        log.warn(`dressing ${p.citizenId}: ${problems.join('; ')}`);
        if (!quiet) p.notify(p.t('inventory.dressFailed'), 'error');
      }
    } catch (e) {
      log.error(`dressing ${p.citizenId} failed`, e);
    } finally {
      dressing.set(p.source, now());
    }
  };

  /** First time a character plays with this satchel: what they have on becomes theirs, as items. */
  const takeWorn = (p: SpellBoxPlayer): boolean => {
    if (p.metadata.get(DRESSED)) return true;
    if (!game) { p.metadata.set(DRESSED, true); return true; }
    const worn = game.worn(p.source);
    if (!worn) return false;
    const eq = equipmentOf(p);
    if (config.takeWornClothes) {
      for (const c of CLOTH_SLOTS) {
        const id = worn.gear[c];
        if (!id || eq[c]) continue;
        const name = wardrobe.learn(id, c);
        if (name) eq[c] = { name, metadata: {} };
      }
      if (worn.wand && !eq.wand) {
        const name = wardrobe.learn(worn.wand, 'wand');
        if (name) eq.wand = { name, metadata: {} };
      }
      setEquipment(p, eq);
    }
    p.metadata.set(DRESSED, true);
    return true;
  };

  const waitingForGear = new Set<number>();
  const settle = (p: SpellBoxPlayer) => {
    if (!game) return;
    game.setGearStats(p.source, config.gearStats);
    if (takeWorn(p)) { waitingForGear.delete(p.source); void dress(p, true); } else waitingForGear.add(p.source);
  };

  sb.on('player:loaded', (p) => settle(p));
  sb.on('player:unloaded', (_cid, source) => { sides.delete(source); granted.delete(source); waitingForGear.delete(source); dressing.delete(source); });

  const redressAt = new Map<number, number>();
  game?.onGearChanged((source) => {
    const p = sb.getPlayer(source);
    if (!p) return;
    if (waitingForGear.has(source)) { settle(p); return; }
    // Our own dressing echoes back for a moment; after that, a change we didn't make gets undone.
    if (now() - (dressing.get(source) ?? 0) < 3000) return;
    const worn = game.worn(source);
    if (!worn) return;
    const want = wornIds(equipmentOf(p)).gear;
    const same = CLOTH_SLOTS.every((c) => (!want[c] && !worn.gear[c]) || sameGear(want[c], worn.gear[c]));
    if (same || now() - (redressAt.get(source) ?? 0) < 5000) return;
    redressAt.set(source, now());
    log.debug(`${p.citizenId} changed clothes outside the satchel, putting theirs back`);
    void dress(p, true);
  });

  /* ---------------- moving things ---------------- */

  /** Can `box` take `extra` grams more? The satchel's limit only counts the satchel itself. */
  const fits = (box: Box, extra: number) => !box.maxWeight || weightOfList(box.list()) + extra <= box.maxWeight;
  const tooHeavy = (p: SpellBoxPlayer, box: Box, isSatchel: boolean) => (isSatchel ? p.t('inventory.tooHeavy') : p.t('inventory.tooHeavyBox'));

  const boxFor = async (p: SpellBoxPlayer, l: Loc, side: string | undefined, create: boolean): Promise<{ box: Box; satchel: boolean } | string> => {
    if (l.in === 'satchel') return { box: satchelOf(p), satchel: true };
    if (l.in === 'side') {
      const key = side ?? sides.get(p.source);
      if (!key) return p.t('inventory.side.nothingOpen');
      const s = await openSide(p, key, create);
      if (typeof s === 'string') return s === 'ground:new' ? p.t('inventory.ground.nothing') : s;
      sides.set(p.source, s.key);
      return { box: s.box, satchel: false };
    }
    return 'bad place';
  };

  const equip = (p: SpellBoxPlayer, from: { box: Box; satchel: boolean }, slot: number, want?: GearSlot): Result => {
    const it = from.box.at(slot);
    const g = it ? def(it.name)?.gear : undefined;
    if (!it || !g) return fail(p.t('inventory.cantWear'));
    if (want && g.slot !== want) return fail(p.t('inventory.wrongSlot', { slot: p.t(`inventory.slot.${g.slot}`) }));
    const eq = equipmentOf(p);
    const old = eq[g.slot];
    const taken = from.box.take(slot, 1);
    if (!taken) return fail(p.t('inventory.cantWear'));
    if (old) {
      // What you had on goes where the new piece came from.
      if (!from.satchel && !fits(from.box, def(old.name)?.weight ?? 0)) { from.box.put(taken, slot); return fail(p.t('inventory.noRoomOld')); }
      if (from.box.put({ name: old.name, count: 1, metadata: old.metadata }, slot) === null) { from.box.put(taken, slot); return fail(p.t('inventory.noRoomWorn')); }
    }
    eq[g.slot] = { name: taken.name, metadata: taken.metadata };
    setEquipment(p, eq);
    void dress(p);
    return OK;
  };

  const unequip = (p: SpellBoxPlayer, slot: GearSlot, to: { box: Box; satchel: boolean }, at?: number): Result => {
    const eq = equipmentOf(p);
    const it = eq[slot];
    if (!it) return fail(p.t('inventory.notWearing'));
    const w = def(it.name)?.weight ?? 0;
    if (!fits(to.box, w)) return fail(tooHeavy(p, to.box, to.satchel));
    const there = at !== undefined ? to.box.at(at) : null;
    if (there) {
      // Dropped onto another piece for the same slot: swap them.
      if (def(there.name)?.gear?.slot === slot) return equip(p, to, at!, slot);
      at = undefined;
    }
    if (to.box.put({ name: it.name, count: 1, metadata: it.metadata }, at) === null) return fail(to.satchel ? p.t('inventory.satchelFull') : p.t('inventory.noRoom'));
    delete eq[slot];
    setEquipment(p, eq);
    void dress(p);
    return OK;
  };

  const move = async (p: SpellBoxPlayer, from: Loc, to: Loc, count: number | undefined, side: string | undefined): Promise<Result> => {
    if (from.in === 'gear' && to.in === 'gear') return from.slot === to.slot ? OK : fail(p.t('inventory.doesntGo'));
    if (to.in === 'gear') {
      const src = await boxFor(p, from, side, false);
      if (typeof src === 'string') return fail(src);
      return equip(p, src, from.slot as number, to.slot);
    }
    const dst = await boxFor(p, to, side, true);
    if (typeof dst === 'string') return fail(dst);
    if (from.in === 'gear') return unequip(p, from.slot, dst, to.slot);
    const src = await boxFor(p, from, side, false);
    if (typeof src === 'string') return fail(src);
    if (src.box === dst.box || (src.satchel && dst.satchel)) {
      return (src.satchel ? satchelOf(p) : src.box).move(from.slot, to.slot, count) ? OK : fail(p.t('inventory.wontGo'));
    }
    const it = src.box.at(from.slot);
    if (!it) return fail(p.t('inventory.gone'));
    const n = count ?? it.count;
    if (n < 1 || n > it.count) return fail(p.t('inventory.notThatMany'));
    const w = (def(it.name)?.weight ?? 0) * n;
    const there = dst.box.at(to.slot);
    const merges = there && there.name === it.name && def(it.name)?.stack && JSON.stringify(there.metadata) === JSON.stringify(it.metadata);
    if (there && !merges) {
      // Swap across boxes: both sides have to fit after the swap.
      if (n !== it.count) return fail(p.t('inventory.wholeStack'));
      const back = (def(there.name)?.weight ?? 0) * there.count;
      if (!fits(dst.box, w - back)) return fail(tooHeavy(p, dst.box, dst.satchel));
      if (!fits(src.box, back - w)) return fail(tooHeavy(p, src.box, src.satchel));
      const a = src.box.take(from.slot)!;
      const b = dst.box.take(to.slot)!;
      dst.box.put(a, to.slot);
      src.box.put(b, from.slot);
      return OK;
    }
    if (!fits(dst.box, w)) return fail(tooHeavy(p, dst.box, dst.satchel));
    const taken = src.box.take(from.slot, n);
    if (!taken) return fail(p.t('inventory.notThatMany'));
    if (dst.box.put(taken, to.slot) === null) { src.box.put(taken, from.slot); return fail(p.t('inventory.wontGo')); }
    return OK;
  };

  /** Ctrl-click: send it to the other side (the open stash or the ground), or back into the satchel. Clothes go on and off. */
  const quick = async (p: SpellBoxPlayer, from: Loc, side: string | undefined): Promise<Result> => {
    if (from.in === 'gear') return unequip(p, from.slot, { box: satchelOf(p), satchel: true });
    const src = await boxFor(p, from, side, false);
    if (typeof src === 'string') return fail(src);
    const it = src.box.at(from.slot);
    if (!it) return fail(p.t('inventory.gone'));
    let dst: { box: Box; satchel: boolean } | string;
    if (src.satchel) {
      const key = side ?? sides.get(p.source);
      if (!key) return def(it.name)?.gear ? equip(p, src, from.slot) : fail(p.t('inventory.side.nothingOpen'));
      dst = await boxFor(p, { in: 'side', slot: 1 }, key, true);
    } else dst = { box: satchelOf(p), satchel: true };
    if (typeof dst === 'string') return fail(dst);
    if (!fits(dst.box, (def(it.name)?.weight ?? 0) * it.count)) return fail(tooHeavy(p, dst.box, dst.satchel));
    const taken = src.box.take(from.slot);
    if (!taken) return fail(p.t('inventory.gone'));
    if (dst.box.put(taken) === null) { src.box.put(taken, from.slot); return fail(dst.satchel ? p.t('inventory.satchelFull') : p.t('inventory.noRoom')); }
    return OK;
  };

  const use = async (p: SpellBoxPlayer, slot: number): Promise<Result> => {
    const it = p.items.at(slot);
    if (!it) return fail(p.t('inventory.gone'));
    if (def(it.name)?.gear) return equip(p, { box: satchelOf(p), satchel: true }, slot);
    return (await sb.items.use(p, slot)) ? OK : fail(p.t('inventory.cantUse'));
  };

  const give = (p: SpellBoxPlayer, slot: number, count: number, to: SpellBoxPlayer): Result => {
    if (p.metadata.get('restrained') === true) return fail(p.t('inventory.restrained'));
    const s = p.items.at(slot);
    if (!s || s.count < count) return fail(p.t('inventory.notThatMany'));
    if (to.citizenId === p.citizenId) return fail(p.t('inventory.giveSelf'));
    if (game) {
      const a = where(p), b = where(to);
      if (!a || !b || ground.dist(a, b) > config.giveReach) return fail(p.t('inventory.give.tooFar', { name: to.data.charinfo.firstName }));
    }
    if (config.maxWeight && weightOfList(to.items.list()) + (def(s.name)?.weight ?? 0) * count > config.maxWeight) return fail(p.t('inventory.give.cantCarry', { name: to.data.charinfo.firstName }));
    // Take first, then give, then hand back if their pockets were full: nothing can be duplicated.
    const taken = p.items.take(slot, count);
    if (!taken) return fail(p.t('inventory.notThatMany'));
    const landed = def(s.name)?.stack ? to.items.put(taken) !== null : to.items.add(taken.name, taken.count, taken.metadata);
    if (!landed) {
      p.items.put(taken, slot) ?? p.items.add(taken.name, taken.count, taken.metadata);
      return fail(p.t('inventory.give.pocketsFull', { name: to.data.charinfo.firstName }));
    }
    to.notify(to.t('inventory.give.received', { name: `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`, count, item: itemLabel(to, s.name) }), 'success');
    return OK;
  };

  const drop = async (p: SpellBoxPlayer, from: Loc, count: number | undefined): Promise<Result> => {
    if (!config.ground.enabled) return fail(p.t('inventory.ground.off'));
    const spot = where(p);
    if (!spot) return fail(p.t('inventory.ground.noFeet'));
    const pile = ground.near(spot, config.ground.reach)[0] ?? ground.create(spot);
    sides.set(p.source, `ground:${pile.id}`);
    const dst = { box: pile.list, satchel: false };
    if (from.in === 'gear') return unequip(p, from.slot, dst);
    const src = await boxFor(p, from, undefined, false);
    if (typeof src === 'string') return fail(src);
    const it = src.box.at(from.slot);
    if (!it) return fail(p.t('inventory.gone'));
    const taken = src.box.take(from.slot, count ?? it.count);
    if (!taken) return fail(p.t('inventory.notThatMany'));
    if (pile.list.put(taken) === null) { src.box.put(taken, from.slot); return fail(p.t('inventory.ground.covered')); }
    return OK;
  };

  const destroy = (p: SpellBoxPlayer, slot: number, count: number): Result => {
    const s = p.items.at(slot);
    if (!s || s.count < count) return fail(p.t('inventory.notThatMany'));
    return p.items.take(slot, count) ? OK : fail(p.t('inventory.notThatMany'));
  };

  /* ---------------- what the screen calls; every reply carries the fresh view ---------------- */

  const answer = async (p: SpellBoxPlayer, r: Result) => ({ ...r, view: await view(p) });
  /** Tied up by an Auror (sb-auror sets `restrained`): they can look in the satchel but not touch it. */
  const tied = (p: SpellBoxPlayer): Result | null => (p.metadata.get('restrained') === true ? fail(p.t('inventory.restrained')) : null);

  sb.callbacks.register('sb-inventory:open', (p) => view(p), { perSecond: 3 });
  sb.callbacks.register('sb-inventory:side', async (p, key: string | undefined) => {
    if (key) sides.set(p.source, key);
    return answer(p, OK);
  }, { validate: sideKey, perSecond: 4 });
  sb.callbacks.register('sb-inventory:move', async (p, i: { from: Loc; to: Loc; count?: number; side?: string }) => answer(p, tied(p) ?? await move(p, i.from, i.to, i.count, i.side)), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), to: loc(o?.to), count: optCount(o?.count), side: sideKey(o?.side) }; },
    perSecond: 8,
  });
  sb.callbacks.register('sb-inventory:quick', async (p, i: { from: Loc; side?: string }) => answer(p, tied(p) ?? await quick(p, i.from, i.side)), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), side: sideKey(o?.side) }; },
    perSecond: 8,
  });
  sb.callbacks.register('sb-inventory:use', async (p, slot: number) => answer(p, tied(p) ?? await use(p, slot)), { validate: (v) => int(v, 1, 200, 'slot'), perSecond: 4 });
  sb.callbacks.register('sb-inventory:unequip', async (p, slot: GearSlot) => answer(p, tied(p) ?? unequip(p, slot, { box: satchelOf(p), satchel: true })), { validate: gearSlot, perSecond: 4 });
  sb.callbacks.register('sb-inventory:hotbar', async (p, n: number) => {
    const it = p.items.at(n);
    const bound = tied(p);
    if (bound) return bound;
    if (!it) return { ok: false, reason: p.t('inventory.hotbarEmpty', { n }) };
    const r = await use(p, n);
    return r.ok ? { ok: true, label: itemLabel(p, it.name) } : r;
  }, { validate: (v) => int(v, 1, config.hotbar, 'hotbar slot'), perSecond: 4 });
  sb.callbacks.register('sb-inventory:give', async (p, input: { slot: number; count: number; to: number }) => {
    const to = sb.findPlayer(input.to);
    return answer(p, tied(p) ?? (to ? give(p, input.slot, input.count, to) : fail(p.t('inventory.nobody'))));
  }, {
    validate: (i) => { const o = i as Record<string, unknown> | null; return { slot: int(o?.slot, 1, 200, 'slot'), count: countOf(o?.count), to: countOf(o?.to) }; },
    perSecond: 2,
  });
  sb.callbacks.register('sb-inventory:drop', async (p, i: { from: Loc; count?: number }) => answer(p, tied(p) ?? await drop(p, i.from, i.count)), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), count: optCount(o?.count) }; },
    perSecond: 4,
  });
  sb.callbacks.register('sb-inventory:destroy', async (p, input: { slot: number; count: number }) => answer(p, tied(p) ?? destroy(p, input.slot, input.count)), {
    validate: (i) => { const o = i as Record<string, unknown> | null; return { slot: int(o?.slot, 1, 200, 'slot'), count: countOf(o?.count) }; },
    perSecond: 2,
  });

  /* ---------------- commands ---------------- */

  const open = async (p: SpellBoxPlayer, side?: string) => {
    if (side) sides.set(p.source, side);
    p.push('inventory', await view(p));
  };

  sb.commands.register('inventory', { help: 'inventory.help.inventory' }, (p) => open(p!));
  sb.commands.register('give', { help: 'inventory.help.give' }, (p, args, source) => {
    const to = sb.findPlayer(args[0]);
    if (!to) return sb.sendChat(source, sb.i18n.t(source, 'inventory.nobodyHint'));
    const r = give(p!, Number(args[1]), Number(args[2] ?? 1), to);
    sb.sendChat(source, r.ok ? sb.i18n.t(source, 'inventory.handedOver') : r.reason);
  });

  sb.commands.register('stash', { help: '/stash add <id> <slots> <personal|shared> [job=x] [house=x] [stage=student|adult] [label] · /stash remove <id> · /stash list', permission: 'admin.stashes' }, async (p, args, source) => {
    const [what, rawId, rawSlots, kind, ...label] = args;
    if (what === 'list') {
      const all = [...stashes.defs.values()];
      return sb.sendChat(source, all.length ? all.map((d) => `${d.id}: ${d.label} (${d.personal ? 'personal' : 'shared'}, ${d.slots} slots${d.job ? `, ${d.job} only` : ''}${d.house ? `, ${d.house} only` : ''}${d.stage ? `, ${d.stage === 'student' ? 'students' : 'adults'} only` : ''})`).join(' · ') : 'No stashes placed yet.');
    }
    if (what === 'remove') {
      const id = rawId?.toLowerCase();
      if (!id) return sb.sendChat(source, '/stash remove <id>');
      return sb.sendChat(source, (await stashes.unplace(id)) ? `Removed ${id}. Whatever was in it is kept, put it back with the same id to get it again.` : `No stash called ${id}.`);
    }
    if (what !== 'add' || !rawId || !rawSlots) return sb.sendChat(source, '/stash add <id> <slots> <personal|shared> [label]  (stand where it should be)');
    const id = rawId.toLowerCase();
    try { stashId(id); } catch { return sb.sendChat(source, 'Stash ids are lowercase letters, numbers, _ and -.'); }
    const slots = Number(rawSlots);
    if (!Number.isInteger(slots) || slots < 1 || slots > 200) return sb.sendChat(source, 'Slots: 1 to 200.');
    const spot = p ? where(p) : null;
    if (!spot) return sb.sendChat(source, "Couldn't tell where you're standing. Try again in a moment.");
    let job: string | undefined, house: string | undefined, stage: string | undefined;
    const words = label.filter((w) => {
      const m = /^(job|house|stage)=(.+)$/.exec(w);
      if (m?.[1] === 'job') job = m[2];
      else if (m?.[1] === 'stage') stage = m[2]!.toLowerCase();
      else if (m?.[1] === 'house') house = m[2]![0]!.toUpperCase() + m[2]!.slice(1).toLowerCase();
      return !m;
    });
    if (job && !sb.jobs.get(job)) return sb.sendChat(source, `There is no job called ${job}.`);
    // "adult" reads better in a command; the core calls it graduate.
    const lifeStage: LifeStage | undefined = stage === 'student' ? 'student' : stage === 'adult' || stage === 'graduate' ? 'graduate' : undefined;
    if (stage && !lifeStage) return sb.sendChat(source, 'stage= is student or adult.');
    const personal = kind !== 'shared';
    const d: StashDef = {
      id, label: words.join(' ').slice(0, 64) || (personal ? 'Trunk' : 'Chest'), personal, slots, maxWeight: 0, spot, reach: config.stashReach,
      ...(job ? { job } : {}), ...(house ? { house } : {}), ...(lifeStage ? { stage: lifeStage } : {}),
    };
    await stashes.place(d, sb.accounts.get(source)?.spellboxId ?? String(source));
    sb.sendChat(source, `Placed "${d.label}" (${id}) here: ${personal ? 'everyone gets their own' : 'one shared'}, ${slots} slots. Players open it from their satchel when they're close.`);
  });

  sb.commands.register('gearids', { help: '/gearids [filter]: the game ids for clothing, for wardrobe.json', permission: 'admin.items' }, (_p, args, source) => {
    const all = game?.gearIds() ?? [];
    if (!all.length) return sb.sendChat(source, "The game didn't hand over its gear list.");
    const f = (args[0] ?? '').toLowerCase();
    const hits = all.filter((id) => id.toLowerCase().includes(f));
    sb.sendChat(source, `${hits.length} of ${all.length}${f ? ` matching "${f}"` : ''}: ${hits.slice(0, 40).join(', ')}${hits.length > 40 ? ' …' : ''}`);
    log.info(`gear ids${f ? ` matching "${f}"` : ''}: ${hits.join(', ')}`);
  });

  sb.commands.register('wardrobe', { help: '/wardrobe add <slot> <GearID> <label> · /wardrobe worn · /wardrobe check', permission: 'admin.items' }, (p, args, source) => {
    const [what, rawSlot, id, ...label] = args;
    if (what === 'worn' && p) {
      const worn = game?.worn(p.source);
      if (!worn) return sb.sendChat(source, "The game hasn't said what you're wearing yet.");
      return sb.sendChat(source, `You have on: ${CLOTH_SLOTS.map((c) => `${c}=${worn.gear[c] ?? '-'}`).join(', ')}, wand=${worn.wand || '-'}`);
    }
    if (what === 'check' && p) {
      // Dress them again right now and say exactly what the game refused, so nobody has to dig
      // through the server console.
      if (!game) return sb.sendChat(source, 'No game to ask.');
      const { gear, wand } = wornIds(equipmentOf(p));
      sb.sendChat(source, `Putting on: ${CLOTH_SLOTS.map((c) => `${c}=${gear[c] ?? '-'}`).join(', ')}`);
      void game.dress(p.source, gear, wand).then((problems) => {
        sb.sendChat(source, problems.length ? `The game said no to: ${problems.join(' | ')}` : 'Everything went on fine.');
        const w = game.worn(p.source);
        if (w) sb.sendChat(source, `Now wearing: ${CLOTH_SLOTS.map((c) => `${c}=${w.gear[c] ?? '-'}`).join(', ')}`);
      });
      return;
    }
    if (what !== 'add' || !rawSlot || !id) return sb.sendChat(source, '/wardrobe add <head|face|neck|hands|back|outfit|wand> <GearID> <label>');
    let slot: GearSlot;
    try { slot = gearSlot(rawSlot.toLowerCase()); } catch { return sb.sendChat(source, 'Slots: head, face, neck, hands, back, outfit, wand.'); }
    const name = wardrobe.learn(id, slot, label.join(' ') || undefined);
    sb.sendChat(source, name ? `Wearable item: ${name}. Give it with your usual item command.` : "That id doesn't look right.");
  });

  /* ---------------- timers ---------------- */

  const sweep = setInterval(() => {
    try { ground.sweep(); } catch (e) { log.error('ground sweep failed', e); }
  }, 30_000);
  (sweep as { unref?: () => void }).unref?.();

  /* ---------------- the export other resources use ---------------- */

  const api = {
    view,
    weight: (p: SpellBoxPlayer) => weightOfList(p.items.list()),
    use,
    give,
    /** What a character wears, by slot: item names. */
    equipment: (p: SpellBoxPlayer): Partial<Record<GearSlot, string>> => Object.fromEntries(Object.entries(equipmentOf(p)).map(([k, v]) => [k, v!.name])),
    /** Web addresses an item's picture can load from, best first (empty when the icon CDN is off). Other screens use it (sb-shops). */
    icons: (name: string, p?: SpellBoxPlayer): string[] => iconsFor(name, def(name), p).filter((u) => /^https?:\/\//.test(u)),
    /** Puts a wearable item from their satchel on them. */
    equip: (p: SpellBoxPlayer, slot: number) => equip(p, { box: satchelOf(p), satchel: true }, slot),
    unequip: (p: SpellBoxPlayer, slot: GearSlot) => unequip(p, slot, { box: satchelOf(p), satchel: true }),
    /**
     * Registers a stash that a resource opens itself (a Gringotts vault, a shop's back room). It
     * isn't placed in the world; open it for a player with `openStash`.
     */
    defineStash: (d: { id: string; label: string; personal: boolean; slots: number; maxWeight?: number; job?: string; house?: string; stage?: LifeStage }): boolean => {
      try { stashId(d.id); } catch { return false; }
      if (stashes.defs.get(d.id)?.spot) return false; // a placed one already has that id
      stashes.defs.set(d.id, { ...d, maxWeight: d.maxWeight ?? 0, spot: null, reach: 0 });
      return true;
    },
    /** Opens the satchel for a player with this stash on the side, wherever they are. */
    openStash: async (p: SpellBoxPlayer, id: string): Promise<Result> => {
      const d = stashes.defs.get(id);
      if (!d) return fail(p.t('inventory.stash.gone'));
      if (!granted.has(p.source)) granted.set(p.source, new Set());
      granted.get(p.source)!.add(id);
      await open(p, `stash:${id}`);
      return OK;
    },
    /** Stops a resource-opened stash being reachable for this player again (they walked away from the counter). */
    closeStash: (p: SpellBoxPlayer, id: string) => { granted.get(p.source)?.delete(id); },
  };
  return api;
}
