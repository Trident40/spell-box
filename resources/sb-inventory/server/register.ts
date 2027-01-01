import type { GearSlot, ItemDefinition, ItemSlot, LifeStage, SpellBoxPlayer, SpellBoxServerApi, SpellBoxThirdEyeApi } from '@spellbox/sdk';
import { GEAR_SLOTS, getThirdEye } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { inventorySchema, DEFAULTS, type InventoryConfig } from './config.js';
import { CLOTH_SLOTS, type ClothSlot, type InventoryGame, type Spot } from './game.js';
import { satchelBox, type Box } from './slots.js';
import { createGround, createStashes, stashId, stashMigrations, type Pile, type StashDef } from './storage.js';
import { createWardrobe, nameFromId } from './wardrobe.js';
import { bareGearId, GEAR_NAMES, sameGear } from './gear-names.js';
import { locales } from '../locales/index.js';
import { diffView, snapshot, type Snapshot, type ViewDelta } from './delta.js';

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
  /** One is used up each time it's used (food, drink, potions). */
  consume?: true;
  /**
   * Not something to be caught carrying. Set when the item's definition or the item's own metadata
   * says `illegal`, `illicit` or `contraband`: whichever resource adds such items decides, the
   * satchel only shows it.
   */
  illicit?: true;
  /** Small facts from the item's metadata the tooltip can show: [what, value]. */
  notes?: [string, string | number][];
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
  /** Staff tools this player may use from the screen. Left out for everyone else. */
  can?: { stashes?: true; wardrobe?: true };
  /** Counts up with every view sent to a screen that takes changes only (see `delta`). */
  rev?: number;
}

export type { ViewDelta } from './delta.js';

/** Where an item sits: a satchel slot, an equipment slot, or a slot of whatever the side panel shows. */
type Loc = { in: 'satchel'; slot: number } | { in: 'gear'; slot: GearSlot } | { in: 'side'; slot: number };

export interface InventoryOptions {
  resourceDir: string;
  config?: unknown;
  /** The game. Leave out in tests that don't care about clothes, positions or the ground. */
  game?: InventoryGame;
  now?: () => number;
  /** sb-3rdeye, when it's running. Looked up through the SDK when left out. */
  eye?: () => SpellBoxThirdEyeApi | undefined;
}

type Equipment = Partial<Record<GearSlot, { name: string; metadata: Record<string, unknown> }>>;
const EQUIPMENT = 'inventory:equipment';
/** Set once a character's clothes have been taken into their equipment. */
const DRESSED = 'inventory:dressed';

const fail = (reason: string) => ({ ok: false as const, reason });
type Result = { ok: true } | { ok: false; reason: string };
const OK: Result = { ok: true };

/* ------------------------------------------------------------------ what an item says about itself */

const FLAGS = ['illegal', 'illicit', 'contraband'];
/** Is this item flagged as something you shouldn't be caught with, by its definition or its own metadata? */
export const flaggedIllicit = (d: ItemDefinition | undefined, metadata: Record<string, unknown> | undefined): boolean =>
  FLAGS.some((k) => (d as Record<string, unknown> | undefined)?.[k] === true || metadata?.[k] === true);

/** Metadata the tooltip knows how to show. Anything else in there is the owning resource's business. */
const NOTE_NUMBERS = ['durability', 'quality', 'uses'];
const NOTE_TEXTS = ['note', 'madeBy', 'serial'];
const notesOf = (metadata: Record<string, unknown> | undefined): [string, string | number][] => {
  const out: [string, string | number][] = [];
  if (!metadata) return out;
  for (const k of NOTE_NUMBERS) { const v = metadata[k]; if (typeof v === 'number' && Number.isFinite(v)) out.push([k, Math.round(v * 10) / 10]); }
  for (const k of NOTE_TEXTS) { const v = metadata[k]; if (typeof v === 'string' && v.trim()) out.push([k, v.trim().slice(0, 80)]); }
  return out;
};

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
const text = (v: unknown, max: number, what: string): string => {
  if (typeof v !== 'string' || v.length > max) throw new Error(`bad ${what}`);
  // No control characters, and nothing that could pass for markup if a page ever forgot to escape it.
  return v.replace(/[\u0000-\u001f<>]/g, '').trim();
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
  /**
   * A piece of clothing another resource made into an item (a clothier's shelf in sb-shops) is only
   * known while that resource has said so, and it says so again after every restart. Someone may be
   * wearing one before it has, or after it's gone: then the piece couldn't be taken off, dropped or
   * shown on them. So clothing named after the game's own id (gear_head_009) is never forgotten:
   * asked about and missing, it's put in the wardrobe there and then.
   */
  const lost = new Set<string>();
  let remember: ((name: string) => ItemDefinition | undefined) | null = null;
  const def = (name: string): ItemDefinition | undefined => {
    const d = sb.items.get(name);
    if (d || !remember || typeof name !== 'string' || !name.startsWith('gear_') || lost.has(name)) return d;
    const back = remember(name);
    if (!back) lost.add(name);
    return back;
  };

  await sb.database.migrate('inventory', stashMigrations);
  const stashes = createStashes(sb.database.db, def, log);
  await stashes.loadPlaced();
  const eyeApi = (): SpellBoxThirdEyeApi | undefined => {
    if (!config.thirdEye) return undefined;
    try { return (options.eye ?? getThirdEye)(); } catch { return undefined; }
  };
  const ground = createGround(def, {
    slots: config.ground.slots, minutes: config.ground.minutes, maxPiles: config.ground.maxPiles, log,
    ...(config.ground.persist ? { db: sb.database.db } : {}),
    onChange: (pile, what) => eyeOnPile(pile, what === 'filled'),
  }, now);
  const wardrobe = createWardrobe(sb, options.resourceDir, log);
  const GEAR_BY_ITEM = new Map(Object.keys(GEAR_NAMES).map((id) => [nameFromId(id, 'head'), id]));
  remember = (name) => {
    const id = GEAR_BY_ITEM.get(name);
    const word = id?.split('_')[0]!.toLowerCase();
    const slot = word === 'hand' ? 'hands' : (CLOTH_SLOTS as readonly string[]).includes(word ?? '') ? word as GearSlot : null;
    if (!id || !slot) return undefined;
    return wardrobe.recall(name, id, slot) ? sb.items.get(name) : undefined;
  };
  if (config.ground.enabled && config.ground.persist) {
    try {
      const back = await ground.load();
      if (back) log.info(`${back} pile(s) of things are still lying on the ground from before the restart`);
    } catch (e) { log.error('could not read what was left on the ground', e); }
  }

  /* ---------------- helpers ---------------- */

  const weightOfList = (items: ItemSlot[]) => items.reduce((n, s) => n + (def(s.name)?.weight ?? 0) * s.count, 0);
  const satchelOf = (p: SpellBoxPlayer) => satchelBox(p.items, config.maxWeight);
  const equipmentOf = (p: SpellBoxPlayer): Equipment => ({ ...(p.metadata.get<Equipment>(EQUIPMENT) ?? {}) });
  const setEquipment = (p: SpellBoxPlayer, e: Equipment) => p.metadata.set(EQUIPMENT, e);
  const where = (p: SpellBoxPlayer): Spot | null => game?.where(p.source) ?? null;
  /** An item's name as this player reads it (translated, unless the server renamed it). */
  const itemLabel = (p: SpellBoxPlayer, name: string) => sb.i18n.label(p.source, `core.item.${name}`, def(name)?.label ?? name);
  const nameOf = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

  /**
   * Where an item's picture can come from: the server's own images folder, the item's image, the
   * icon CDN. The same item looks the same for everyone of the same gender and house, so each list
   * is worked out once and kept (clothing has a dozen addresses to try).
   */
  const iconCache = new Map<string, string[]>();
  const iconsFor = (name: string, d: ItemDefinition | undefined, who?: SpellBoxPlayer): string[] => {
    const g = (who?.data.appearance?.gender ?? who?.data.charinfo.gender) === 'male' ? 'M' : 'F';
    const house = who?.data.school.house && who.data.school.house !== 'Unaffiliated' ? who.data.school.house : 'Gryffindor';
    const k = `${name}|${d?.image ?? ''}|${d?.gear ? `${d.gear.slot}:${d.gear.id}|${g}|${house}` : ''}`;
    const hit = iconCache.get(k);
    if (hit) return hit;
    const out = buildIcons(name, d, g, house);
    if (iconCache.size > 5000) iconCache.clear();
    iconCache.set(k, out);
    return out;
  };
  function buildIcons(name: string, d: ItemDefinition | undefined, g: 'M' | 'F', house: string): string[] {
    const out = [`images/${name}.png`];
    const cdn = config.icons.cdn;
    if (d?.image) {
      if (d.image.startsWith('cdn:')) { if (cdn) out.push(cdn + d.image.slice(4)); } else out.push(d.image);
    }
    if (cdn && d?.gear && d.gear.slot !== 'wand') {
      const long = g === 'F' ? 'Female' : 'Male';
      // The game's ids can carry a variant on the end (Outfit_002_Basic) that the pictures don't
      // (UI_T_GA_Outfit_002_F), so the bare "Slot_NNN" is tried as well.
      const ids = [bareGearId(d.gear.id), d.gear.id];
      for (const id of [...new Set(ids)]) {
        for (const sfx of [`_${g}_${house}`, `_${g}`, `_${long}`, '', `_M_${house}`, '_M', '_Male', '_F']) out.push(`${cdn}items/gear/UI_T_GA_${id}${sfx}.webp`);
      }
    }
    return [...new Set(out)];
  }

  const itemView = (s: ItemSlot, viewer?: SpellBoxPlayer): ItemView => {
    const d = def(s.name);
    const notes = notesOf(s.metadata);
    return {
      icons: iconsFor(s.name, d, viewer),
      slot: s.slot, name: s.name, label: viewer ? itemLabel(viewer, s.name) : d?.label ?? s.name, count: s.count, weight: d?.weight ?? 0,
      category: d?.category ?? (d?.gear ? (d.gear.slot === 'wand' ? 'wand' : 'clothing') : 'misc'),
      usable: !!d?.usable || !!d?.gear,
      ...(d?.gear ? { gear: d.gear.slot } : {}),
      ...(d?.description ? { description: viewer ? sb.i18n.label(viewer.source, `core.item.${s.name}.description`, d.description) : d.description } : {}),
      ...(d?.consume && d.usable ? { consume: true as const } : {}),
      ...(flaggedIllicit(d, s.metadata) ? { illicit: true as const } : {}),
      ...(notes.length ? { notes } : {}),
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
  const openSide = async (p: SpellBoxPlayer, key: string, create = false, spot = where(p)): Promise<Side | string> => {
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
      if (pile === null) return p.t('inventory.ground.covered');
      if (!pile) return 'ground:new';
      return { key: `ground:${pile.id}`, kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.sub'), box: pile.list, pile };
    }
    const pile = ground.get(key.slice(7));
    if (!pile || ground.dist(pile.spot, spot) > config.ground.reach) return p.t('inventory.gone');
    return { key, kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.sub'), box: pile.list, pile };
  };

  /** Everything this player could open on the side right now, nearest first. */
  const nearbySides = (p: SpellBoxPlayer, spot = where(p)): { key: string; label: string }[] => {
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

  const sideView = async (p: SpellBoxPlayer, spot = where(p), nearby = nearbySides(p, spot)): Promise<SideView | null> => {
    let key = sides.get(p.source);
    if (!key || !nearby.some((n) => n.key === key)) key = nearby[0]?.key;
    if (!key) { sides.delete(p.source); return null; }
    sides.set(p.source, key);
    const s = await openSide(p, key, false, spot);
    if (s === 'ground:new') {
      return { key: 'ground:new', kind: 'ground', label: p.t('inventory.ground.label'), sub: p.t('inventory.ground.empty'), size: config.ground.slots, items: [], weight: 0, maxWeight: 0 };
    }
    if (typeof s === 'string') { sides.delete(p.source); return null; }
    const items = s.box.list();
    return { key: s.key, kind: s.kind, label: s.label, sub: s.sub, size: s.box.size, items: items.map((i) => itemView(i, p)), weight: weightOfList(items), maxWeight: s.box.maxWeight };
  };

  /* ---------------- the view ---------------- */

  const people = (p: SpellBoxPlayer, spot = where(p)) => {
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
    // Where they stand is asked of the game once per view, not once per part of it.
    const spot = where(p);
    const nearby = nearbySides(p, spot);
    const items = p.items.list();
    const eq = equipmentOf(p);
    const equipment = {} as Record<GearSlot, ItemView | null>;
    for (const g of GEAR_SLOTS) equipment[g] = eq[g] ? itemView({ slot: 0, name: eq[g]!.name, count: 1, metadata: eq[g]!.metadata }, p) : null;
    return {
      satchel: { size: p.items.size(), items: items.map((i) => itemView(i, p)), weight: weightOfList(items), maxWeight: config.maxWeight },
      equipment,
      hotbar: config.hotbar,
      purse: p.money.get('purse'),
      side: await sideView(p, spot, nearby),
      nearby,
      people: people(p, spot),
      blockGameMenus: config.blockGameMenus,
      mirrorLight: config.mirrorLight,
      ...staffTools(p),
    };
  };
  const staffTools = (p: SpellBoxPlayer): { can?: { stashes?: true; wardrobe?: true } } => {
    const stash = sb.permissions.has(p.source, 'admin.stashes'), wear = sb.permissions.has(p.source, 'admin.items');
    return stash || wear ? { can: { ...(stash ? { stashes: true as const } : {}), ...(wear ? { wardrobe: true as const } : {}) } } : {};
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

  const blockLoadoutKeys = config.hotbar > 0 && config.blockLoadoutKeys;
  sb.callbacks.register('sb-inventory:loadoutKeys', () => blockLoadoutKeys);
  sb.on('player:loaded', (p) => {
    p.push('inventory:loadoutKeys', blockLoadoutKeys);
    settle(p);
  });
  sb.on('player:unloaded', (cid, source) => {
    sides.delete(source); granted.delete(source); waitingForGear.delete(source); dressing.delete(source); redressAt.delete(source);
    sent.delete(source); watching.delete(source); pending.delete(source); turns.delete(source);
    void stashes.release(cid).catch((e) => log.error('saving trunks on logout failed', e));
  });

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

  /**
   * Still the same character on that connection? Anything that had to wait (a trunk loading from
   * the database) asks again before it touches a satchel: they may have logged off or switched
   * character meanwhile, and what's put into a satchel nobody holds any more would be lost.
   */
  const here = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;

  /**
   * One satchel action at a time per player. Two requests from the same screen (a fast double
   * drag, a macro) run one after the other, each seeing what the one before left behind.
   */
  const turns = new Map<number, Promise<unknown>>();
  const inTurn = <R extends Result>(p: SpellBoxPlayer, fn: () => R | Promise<R>): Promise<R | Result> => {
    const run = (turns.get(p.source) ?? Promise.resolve()).then(() => (here(p) ? fn() : fail(p.t('inventory.gone'))));
    const tail = run.then(() => undefined, () => undefined);
    turns.set(p.source, tail);
    void tail.then(() => { if (turns.get(p.source) === tail) turns.delete(p.source); });
    return run;
  };

  /**
   * An item the server has no definition for any more (it was taken out of items.json) can't be
   * put down anywhere, so it isn't picked up in the first place: it stays where it is, safe, until
   * the definition is back.
   */
  const known = (it: { name: string }) => !!def(it.name);
  const unknown = (p: SpellBoxPlayer) => fail(p.t('inventory.unknownItem'));

  /** Can `box` take `extra` grams more? The satchel's limit only counts the satchel itself. */
  const fits = (box: Box, extra: number) => !box.maxWeight || weightOfList(box.list()) + extra <= box.maxWeight;
  const tooHeavy = (p: SpellBoxPlayer, box: Box, isSatchel: boolean) => (isSatchel ? p.t('inventory.tooHeavy') : p.t('inventory.tooHeavyBox'));

  const boxFor = async (p: SpellBoxPlayer, l: Loc, side: string | undefined, create: boolean): Promise<{ box: Box; satchel: boolean } | string> => {
    if (l.in === 'satchel') return { box: satchelOf(p), satchel: true };
    if (l.in === 'side') {
      const key = side ?? sides.get(p.source);
      if (!key) return p.t('inventory.side.nothingOpen');
      const s = await openSide(p, key, create);
      if (!here(p)) return p.t('inventory.gone');
      if (typeof s === 'string') return s === 'ground:new' ? p.t('inventory.ground.nothing') : s;
      sides.set(p.source, s.key);
      return { box: s.box, satchel: false };
    }
    return 'bad place';
  };

  const weightOf = (name: string) => def(name)?.weight ?? 0;
  const equip = (p: SpellBoxPlayer, from: { box: Box; satchel: boolean }, slot: number, want?: GearSlot): Result => {
    const it = from.box.at(slot);
    const g = it ? def(it.name)?.gear : undefined;
    if (!it || !g) return fail(p.t('inventory.cantWear'));
    if (want && g.slot !== want) return fail(p.t('inventory.wrongSlot', { slot: p.t(`inventory.slot.${g.slot}`) }));
    const eq = equipmentOf(p);
    const old = eq[g.slot];
    // What you had on goes where the new piece came from, so that has to be something that can be put down.
    if (old && !known(old)) return unknown(p);
    const taken = from.box.take(slot, 1);
    if (!taken) return fail(p.t('inventory.cantWear'));
    if (old) {
      // A heavier piece coming off than the one going on has to fit, in a satchel as much as in a trunk.
      const oldWeight = def(old.name)?.weight ?? 0;
      if (oldWeight > weightOf(taken.name) && !fits(from.box, oldWeight)) { from.box.put(taken, slot); return fail(from.satchel ? p.t('inventory.tooHeavy') : p.t('inventory.noRoomOld')); }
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
    // Something the server has no definition for can't be put down anywhere. That isn't a full satchel.
    if (!known(it)) return unknown(p);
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
    if (!known(it)) return unknown(p);
    const n = count ?? it.count;
    if (n < 1 || n > it.count) return fail(p.t('inventory.notThatMany'));
    const w = (def(it.name)?.weight ?? 0) * n;
    const there = dst.box.at(to.slot);
    const merges = there && there.name === it.name && def(it.name)?.stack && JSON.stringify(there.metadata) === JSON.stringify(it.metadata);
    if (there && !merges) {
      // Swap across boxes: both sides have to fit after the swap.
      if (n !== it.count) return fail(p.t('inventory.wholeStack'));
      if (!known(there)) return unknown(p);
      const back = (def(there.name)?.weight ?? 0) * there.count;
      if (!fits(dst.box, w - back)) return fail(tooHeavy(p, dst.box, dst.satchel));
      if (!fits(src.box, back - w)) return fail(tooHeavy(p, src.box, src.satchel));
      const a = src.box.take(from.slot);
      const b = a ? dst.box.take(to.slot) : null;
      if (!a || !b) { if (a) src.box.put(a, from.slot); return fail(p.t('inventory.gone')); }
      // Both slots are empty now and both items are known, so neither put can be refused; if one
      // ever is, everything goes back exactly where it was.
      if (dst.box.put(a, to.slot) === null) { src.box.put(a, from.slot); dst.box.put(b, to.slot); return fail(p.t('inventory.wontGo')); }
      if (src.box.put(b, from.slot) === null) { dst.box.take(to.slot); src.box.put(a, from.slot); dst.box.put(b, to.slot); return fail(p.t('inventory.wontGo')); }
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
    // Opening the other side can wait on the database, and the slot may have changed meanwhile
    // (someone else took from the same chest), so weigh what's there now, not what was there.
    const still = src.box.at(from.slot);
    if (!still || still.name !== it.name) return fail(p.t('inventory.gone'));
    if (!known(still)) return unknown(p);
    if (!fits(dst.box, (def(still.name)?.weight ?? 0) * still.count)) return fail(tooHeavy(p, dst.box, dst.satchel));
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
    if (!known(s)) return unknown(p);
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
    // Where it comes from first (that can wait on the database), then where it lands, so the pile
    // is found or made in the same breath as the thing is put on it.
    const src = from.in === 'gear' ? null : await boxFor(p, from, undefined, false);
    if (typeof src === 'string') return fail(src);
    const spot = where(p);
    if (!spot) return fail(p.t('inventory.ground.noFeet'));
    const pile = ground.near(spot, config.ground.reach)[0] ?? ground.create(spot);
    if (!pile) return fail(p.t('inventory.ground.covered'));
    const dst = { box: pile.list, satchel: false };
    let r: Result;
    if (!src) r = unequip(p, (from as { slot: GearSlot }).slot, dst);
    else {
      const it = src.box.at(from.slot as number);
      if (!it) return fail(p.t('inventory.gone'));
      if (!known(it)) return unknown(p);
      if (src.box === pile.list) return OK; // already lying there
      const taken = src.box.take(from.slot as number, count ?? it.count);
      if (!taken) return fail(p.t('inventory.notThatMany'));
      r = OK;
      if (pile.list.put(taken) === null) { src.box.put(taken, from.slot as number); r = fail(p.t('inventory.ground.covered')); }
    }
    if (r.ok) sides.set(p.source, `ground:${pile.id}`);
    return r;
  };

  /* ---------------- tidying up ---------------- */

  const CATEGORY_ORDER = ['clothing', 'wand', 'potion', 'ingredient', 'food', 'book', 'document', 'tool', 'valuable', 'misc'];
  const stackKey = (s: ItemSlot) => `${s.name}|${JSON.stringify(s.metadata)}`;

  /**
   * Merges matching stacks and puts everything in order (by kind, then name) from `first` on.
   * Only ever moves things slot to slot inside the same box, so nothing can be lost or doubled
   * whatever happens halfway; if the box refuses a move it simply stops there.
   */
  const tidy = (p: SpellBoxPlayer, box: Box, first: number): number => {
    let moves = 0;
    const heads = new Map<string, number>();
    for (const s of box.list()) {
      if (s.slot < first || !def(s.name)?.stack) continue;
      const head = heads.get(stackKey(s));
      if (head === undefined) heads.set(stackKey(s), s.slot);
      else if (box.move(s.slot, head)) moves++;
    }
    const items = box.list().filter((s) => s.slot >= first);
    const rank = (s: ItemSlot) => {
      const c = def(s.name)?.category ?? (def(s.name)?.gear ? (def(s.name)!.gear!.slot === 'wand' ? 'wand' : 'clothing') : 'misc');
      const i = CATEGORY_ORDER.indexOf(c);
      return i < 0 ? CATEGORY_ORDER.length : i;
    };
    const order = items.map((s) => ({ s, rank: rank(s), label: itemLabel(p, s.name) }))
      .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label) || b.s.count - a.s.count || a.s.slot - b.s.slot)
      .map((x) => x.s);
    const pos = new Map<ItemSlot, number>(items.map((s) => [s, s.slot]));
    const occ = new Map<number, ItemSlot>(items.map((s) => [s.slot, s]));
    for (let i = 0; i < order.length; i++) {
      const it = order[i]!;
      const target = first + i;
      const from = pos.get(it)!;
      if (from === target) continue;
      const there = occ.get(target);
      if (!box.move(from, target)) break;
      moves++;
      pos.set(it, target);
      occ.set(target, it);
      if (there) { pos.set(there, from); occ.set(from, there); } else occ.delete(from);
    }
    return moves;
  };

  /** Puts the satchel (past the hotbar, which stays as the player set it) or the open side in order. */
  const sort = async (p: SpellBoxPlayer, where: 'satchel' | 'side', side: string | undefined): Promise<Result> => {
    if (where === 'satchel') { tidy(p, satchelOf(p), config.hotbar + 1); return OK; }
    const box = await boxFor(p, { in: 'side', slot: 1 }, side, false);
    if (typeof box === 'string') return fail(box);
    tidy(p, box.box, 1);
    return OK;
  };

  /** Everything from the side panel into the satchel, as much as fits. Stacks join stacks already there. */
  const takeAll = async (p: SpellBoxPlayer, side: string | undefined): Promise<Result & { moved?: number }> => {
    const src = await boxFor(p, { in: 'side', slot: 1 }, side, false);
    if (typeof src === 'string') return fail(src);
    const bag = satchelOf(p);
    let moved = 0;
    let stopped: string | null = null;
    // Whole stacks first, then part of whatever's left, so one heavy stack doesn't crowd out the
    // light things behind it.
    for (const partial of [false, true]) {
      for (const it of src.box.list()) {
        if (!known(it)) continue;
        const each = def(it.name)?.weight ?? 0;
        let n = it.count;
        if (!fits(bag, each * n)) {
          stopped ??= p.t('inventory.tooHeavy');
          if (!partial || !def(it.name)?.stack || !each || !bag.maxWeight) continue;
          n = Math.floor((bag.maxWeight - weightOfList(bag.list())) / each);
          if (n < 1) continue;
        }
        const taken = src.box.take(it.slot, n);
        if (!taken) continue;
        if (bag.put(taken) === null) { src.box.put(taken, it.slot); stopped ??= p.t('inventory.satchelFull'); continue; }
        moved++;
      }
    }
    if (!moved && stopped) return fail(stopped);
    if (!moved) return fail(p.t('inventory.ground.nothing'));
    return stopped ? { ok: false, reason: p.t('inventory.someLeft', { reason: stopped }), moved } : { ok: true, moved };
  };

  /**
   * Puts whatever the open trunk or chest already has a stack of onto that stack. The hotbar is
   * left alone: what's on it is there to be used.
   */
  const stow = async (p: SpellBoxPlayer, side: string | undefined): Promise<Result & { moved?: number }> => {
    const dst = await boxFor(p, { in: 'side', slot: 1 }, side, true);
    if (typeof dst === 'string') return fail(dst);
    const there = new Set(dst.box.list().filter((s) => def(s.name)?.stack).map(stackKey));
    const bag = satchelOf(p);
    let moved = 0;
    let stopped: string | null = null;
    for (const it of bag.list()) {
      if (it.slot <= config.hotbar || !there.has(stackKey(it)) || !known(it)) continue;
      if (!fits(dst.box, (def(it.name)?.weight ?? 0) * it.count)) { stopped ??= p.t('inventory.tooHeavyBox'); continue; }
      const taken = bag.take(it.slot);
      if (!taken) continue;
      if (dst.box.put(taken) === null) { bag.put(taken, it.slot); stopped ??= p.t('inventory.noRoom'); continue; }
      moved++;
    }
    if (!moved) return fail(stopped ?? p.t('inventory.nothingToStow'));
    return stopped ? { ok: false, reason: p.t('inventory.someLeft', { reason: stopped }), moved } : { ok: true, moved };
  };

  const destroy = (p: SpellBoxPlayer, slot: number, count: number): Result => {
    const s = p.items.at(slot);
    if (!s || s.count < count) return fail(p.t('inventory.notThatMany'));
    return p.items.take(slot, count) ? OK : fail(p.t('inventory.notThatMany'));
  };

  /* ---------------- what the screen calls; every reply carries the fresh view ---------------- */

  /*
   * A screen that opened with { diff: true } gets changes only: each reply carries a `delta`
   * against the last thing it was sent instead of the whole `view`. Anything else (older screens,
   * other resources, tests) keeps getting whole views, as before.
   */
  const sent = new Map<number, Snapshot>();
  let revs = 0;
  /** Players with the satchel open right now (as far as their screen has told us). */
  const watching = new Set<number>();

  /** A whole view for the screen, remembered so the next reply can be a delta. */
  const fullView = async (p: SpellBoxPlayer): Promise<InventoryView> => {
    const v = await view(p);
    if (!sent.has(p.source)) return v;
    const rev = ++revs;
    sent.set(p.source, snapshot(v as never, rev));
    return { ...v, rev };
  };
  const delta = async (p: SpellBoxPlayer): Promise<ViewDelta | null> => {
    const prev = sent.get(p.source);
    if (!prev) return null;
    const { delta: d, next } = diffView(prev, (await view(p)) as never, ++revs);
    sent.set(p.source, next);
    return d;
  };
  const answer = async <R extends Result>(p: SpellBoxPlayer, r: R) => {
    const d = await delta(p);
    nudgeOthers(p);
    return d ? { ...r, delta: d } : { ...r, view: await view(p) };
  };

  /*
   * Keeping everyone's screen honest: when someone changes a shared chest or a pile on the ground,
   * whoever else has that open sees it change, and someone handed something sees it arrive. Pushes
   * are gathered for a moment so a burst of moves sends one update each, not one per move.
   */
  const pending = new Set<number>();
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  const refresh = (source: number) => {
    if (!watching.has(source) || !sent.has(source)) return;
    pending.add(source);
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const who = [...pending];
      pending.clear();
      for (const s of who) {
        const p = sb.getPlayer(s);
        if (!p || !watching.has(s)) continue;
        void delta(p).then((d) => { if (d && (d.items || d.equipment || d.side !== undefined || d.sideItems || d.rest || d.satchel)) p.push('inventory:delta', d); })
          .catch((e) => log.error('pushing a satchel update failed', e));
      }
    }, 60);
    (pushTimer as { unref?: () => void }).unref?.();
  };
  /** Everyone else looking at the same shared chest or the same patch of ground as `p`. */
  const nudgeOthers = (p: SpellBoxPlayer) => {
    if (watching.size - (watching.has(p.source) ? 1 : 0) === 0) return;
    const mine = sides.get(p.source);
    if (!mine) return;
    const shared = mine.startsWith('ground:') || (mine.startsWith('stash:') && !stashes.defs.get(mine.slice(6))?.personal);
    if (!shared) return;
    const spot = mine.startsWith('ground:') ? where(p) : null;
    for (const s of watching) {
      if (s === p.source) continue;
      const theirs = sides.get(s);
      if (theirs === mine) { refresh(s); continue; }
      // Ground they could see: a pile appearing, or the one they're looking at going.
      if (spot && (!theirs || theirs.startsWith('ground:'))) {
        const o = sb.getPlayer(s);
        const at = o ? where(o) : null;
        if (at && ground.dist(at, spot) <= config.ground.reach * 2) refresh(s);
      }
    }
  };

  /** Tied up by an Auror (sb-auror sets `restrained`): they can look in the satchel but not touch it. */
  const tied = (p: SpellBoxPlayer): Result | null => (p.metadata.get('restrained') === true ? fail(p.t('inventory.restrained')) : null);

  sb.callbacks.register('sb-inventory:open', async (p, o: { diff: boolean }) => {
    if (o.diff) { if (!sent.has(p.source)) sent.set(p.source, snapshot({ satchel: { size: 0, items: [], weight: 0, maxWeight: 0 }, equipment: {}, side: null }, 0)); watching.add(p.source); }
    return fullView(p);
  }, { validate: (v) => ({ diff: (v as { diff?: unknown } | null | undefined)?.diff === true }), perSecond: 3 });
  /** The screen closed: stop pushing updates to it. */
  sb.callbacks.register('sb-inventory:close', async (p) => { watching.delete(p.source); return true; }, { perSecond: 4 });
  sb.callbacks.register('sb-inventory:side', async (p, key: string | undefined) => {
    if (key) sides.set(p.source, key);
    return answer(p, OK);
  }, { validate: sideKey, perSecond: 4 });
  sb.callbacks.register('sb-inventory:move', async (p, i: { from: Loc; to: Loc; count?: number; side?: string }) => answer(p, tied(p) ?? await inTurn(p, () => move(p, i.from, i.to, i.count, i.side))), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), to: loc(o?.to), count: optCount(o?.count), side: sideKey(o?.side) }; },
    perSecond: 8,
  });
  sb.callbacks.register('sb-inventory:quick', async (p, i: { from: Loc; side?: string }) => answer(p, tied(p) ?? await inTurn(p, () => quick(p, i.from, i.side))), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), side: sideKey(o?.side) }; },
    perSecond: 8,
  });
  sb.callbacks.register('sb-inventory:use', async (p, slot: number) => answer(p, tied(p) ?? await use(p, slot)), { validate: (v) => int(v, 1, 200, 'slot'), perSecond: 4 });
  sb.callbacks.register('sb-inventory:unequip', async (p, slot: GearSlot) => answer(p, tied(p) ?? await inTurn(p, () => unequip(p, slot, { box: satchelOf(p), satchel: true }))), { validate: gearSlot, perSecond: 4 });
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
    const r = tied(p) ?? (to ? await inTurn(p, () => give(p, input.slot, input.count, to)) : fail(p.t('inventory.nobody')));
    if (r.ok && to) refresh(to.source);
    return answer(p, r);
  }, {
    validate: (i) => { const o = i as Record<string, unknown> | null; return { slot: int(o?.slot, 1, 200, 'slot'), count: countOf(o?.count), to: countOf(o?.to) }; },
    perSecond: 2,
  });
  sb.callbacks.register('sb-inventory:drop', async (p, i: { from: Loc; count?: number }) => answer(p, tied(p) ?? await inTurn(p, () => drop(p, i.from, i.count))), {
    validate: (v) => { const o = v as Record<string, unknown> | null; return { from: loc(o?.from), count: optCount(o?.count) }; },
    perSecond: 4,
  });
  sb.callbacks.register('sb-inventory:destroy', async (p, input: { slot: number; count: number }) => answer(p, tied(p) ?? await inTurn(p, () => destroy(p, input.slot, input.count))), {
    validate: (i) => { const o = i as Record<string, unknown> | null; return { slot: int(o?.slot, 1, 200, 'slot'), count: countOf(o?.count) }; },
    perSecond: 2,
  });
  sb.callbacks.register('sb-inventory:sort', async (p, i: { where: 'satchel' | 'side'; side?: string }) => answer(p, tied(p) ?? await inTurn(p, () => sort(p, i.where, i.side))), {
    validate: (v) => {
      const o = v as Record<string, unknown> | null;
      if (o?.where !== 'satchel' && o?.where !== 'side') throw new Error('bad place');
      return { where: o.where as 'satchel' | 'side', side: sideKey(o?.side) };
    },
    perSecond: 2,
  });
  sb.callbacks.register('sb-inventory:takeAll', async (p, i: { side?: string }) => answer(p, tied(p) ?? await inTurn(p, () => takeAll(p, i.side))), {
    validate: (v) => ({ side: sideKey((v as Record<string, unknown> | null)?.side) }),
    perSecond: 2,
  });
  sb.callbacks.register('sb-inventory:stow', async (p, i: { side?: string }) => answer(p, tied(p) ?? await inTurn(p, () => stow(p, i.side))), {
    validate: (v) => ({ side: sideKey((v as Record<string, unknown> | null)?.side) }),
    perSecond: 2,
  });

  // Money moving while the satchel is open shows in the purse straight away.
  sb.on('player:moneyChanged', (p) => refresh(p.source));

  /* ---------------- the 3rd eye: trunks, chests and the ground, opened by looking at them ---------------- */

  /** Our registrations with sb-3rdeye, by what they're for ("stash:pantry", "ground:g4"). */
  const eyed = new Map<string, string>();
  const EYE = { resource: 'sb-inventory' };
  function eyeOnStash(d: StashDef, on: boolean) {
    const key = `stash:${d.id}`;
    const eye = eyeApi();
    if (!eye) return;
    try {
      const had = eyed.get(key);
      if (had) { eye.remove(had); eyed.delete(key); }
      if (!on || !d.spot) return;
      eyed.set(key, eye.addSphereZone({ center: { x: d.spot.x, y: d.spot.y, z: d.spot.z }, radius: Math.min(d.reach, 150), areaId: d.spot.area }, [{
        name: 'open', label: 'inventory.eye.open', icon: 'satchel', distance: d.reach,
        // Not yours to open (wrong house, wrong job): the eye doesn't offer it.
        canInteract: ({ player }) => { const now = stashes.defs.get(d.id); return !!now && canOpenStash(player, now, where(player)) === null; },
        onSelect: ({ player }) => open(player, key),
      }], { ...EYE, id: `sb-inventory:${key}` }));
    } catch (e) { log.warn(`3rd eye: ${key} could not be added (${(e as Error).message})`); }
  }
  function eyeOnPile(pile: Pile, on: boolean) {
    const key = `ground:${pile.id}`;
    const eye = eyeApi();
    if (!eye) return;
    try {
      const had = eyed.get(key);
      if (had) { eye.remove(had); eyed.delete(key); }
      if (!on || !config.ground.enabled) return;
      eyed.set(key, eye.addSphereZone({ center: { x: pile.spot.x, y: pile.spot.y, z: pile.spot.z }, radius: 90, areaId: pile.spot.area }, [{
        name: 'look', label: 'inventory.eye.ground', icon: 'satchel', distance: config.ground.reach,
        canInteract: () => (ground.get(pile.id)?.list.items.length ?? 0) > 0,
        onSelect: ({ player }) => open(player, key),
      }], { ...EYE, id: `sb-inventory:${key}` }));
    } catch (e) { log.warn(`3rd eye: ${key} could not be added (${(e as Error).message})`); }
  }
  /**
   * Puts every trunk, chest and pile on the 3rd eye. sb-3rdeye may start after us, or be restarted
   * while we run (which drops everything we'd added), so this is checked again whenever a
   * character loads: cheap when nothing is missing.
   */
  const eyeSync = () => {
    const eye = eyeApi();
    if (!eye) return;
    let ours = 0;
    try { ours = eye.list().filter((r) => r.resource === EYE.resource).length; } catch { return; }
    const want = [...stashes.defs.values()].filter((d) => d.spot).length + (config.ground.enabled ? [...ground.piles.values()].filter((g) => g.list.items.length).length : 0);
    if (ours >= want && eyed.size >= want) return;
    eyed.clear();
    for (const d of stashes.defs.values()) eyeOnStash(d, true);
    for (const pile of ground.piles.values()) if (pile.list.items.length) eyeOnPile(pile, true);
  };
  sb.on('player:loaded', () => eyeSync());
  eyeSync();

  /* ---------------- staff tools: placing trunks and naming clothes, from the screen or by command ---------------- */

  const placeStash = async (d: StashDef, source: number) => {
    await stashes.place(d, sb.accounts.get(source)?.spellboxId ?? String(source));
    eyeOnStash(d, true);
    for (const s of watching) refresh(s);
  };
  const removeStash = async (id: string) => {
    const d = stashes.defs.get(id);
    const done = await stashes.unplace(id);
    if (d) eyeOnStash(d, false);
    for (const s of watching) refresh(s);
    return done;
  };
  const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
  const mayPlace = (p: SpellBoxPlayer) => sb.permissions.has(p.source, 'admin.stashes');
  const mayDress = (p: SpellBoxPlayer) => sb.permissions.has(p.source, 'admin.items');
  const notStaff = (p: SpellBoxPlayer) => fail(p.t('inventory.staff.notAllowed'));

  /** Everything the "Trunks & chests" card shows: what's placed, nearest first, and what can be picked for a new one. */
  sb.callbacks.register('sb-inventory:stashes', async (p) => {
    if (!mayPlace(p)) return notStaff(p);
    const spot = where(p);
    const list = [...stashes.defs.values()].filter((d) => d.spot).map((d) => ({
      id: d.id, label: d.label, personal: d.personal, slots: d.slots, maxWeight: d.maxWeight,
      ...(d.job ? { job: d.job } : {}), ...(d.house ? { house: d.house } : {}), ...(d.stage ? { stage: d.stage } : {}),
      // Metres away, or null when it's somewhere else altogether.
      away: spot && d.spot && Number.isFinite(ground.dist(spot, d.spot)) ? Math.round(ground.dist(spot, d.spot) / 100) : null,
    })).sort((a, b) => (a.away ?? 1e9) - (b.away ?? 1e9) || a.label.localeCompare(b.label));
    const jobs = Object.entries(sb.jobs.all()).map(([name, j]) => ({ name, label: sb.i18n.label(p.source, `core.job.${name}`, j.label) })).sort((a, b) => a.label.localeCompare(b.label));
    return { ok: true as const, stashes: list, jobs, houses: HOUSES, standing: !!spot };
  }, { perSecond: 2 });

  sb.callbacks.register('sb-inventory:stashPlace', async (p, i: { id: string; label: string; slots: number; personal: boolean; maxWeight: number; job?: string; house?: string; stage?: LifeStage }) => {
    if (!mayPlace(p)) return notStaff(p);
    const spot = where(p);
    if (!spot) return fail(p.t('inventory.ground.noFeet'));
    if (!i.label) return fail(p.t('inventory.staff.needsName'));
    if (i.job && !sb.jobs.get(i.job)) return fail(p.t('inventory.staff.noJob'));
    // No id typed: one is made from the name ("Evidence Locker" -> evidence_locker), numbered if taken.
    let id = i.id;
    if (!id) {
      const base = i.label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'trunk';
      id = base;
      for (let n = 2; stashes.defs.has(id) && n < 1000; n++) id = `${base}_${n}`;
    }
    if (stashes.defs.has(id)) return fail(p.t('inventory.staff.idTaken', { id }));
    const d: StashDef = {
      id, label: i.label, personal: i.personal, slots: i.slots, maxWeight: i.maxWeight, spot, reach: config.stashReach,
      ...(i.job ? { job: i.job } : {}), ...(i.house ? { house: i.house } : {}), ...(i.stage ? { stage: i.stage } : {}),
    };
    await placeStash(d, p.source);
    log.info(`${p.citizenId} placed the stash ${id} ("${d.label}")`);
    sides.set(p.source, `stash:${id}`);
    return answer(p, { ok: true as const, id });
  }, {
    validate: (v) => {
      const o = v as Record<string, unknown> | null;
      const id = o?.id === undefined || o?.id === null || o?.id === '' ? '' : stashId(o.id);
      const stage = o?.stage === 'student' || o?.stage === 'graduate' ? o.stage : undefined;
      const house = typeof o?.house === 'string' && HOUSES.includes(o.house) ? o.house : undefined;
      const job = typeof o?.job === 'string' && /^[a-z0-9_-]{1,48}$/.test(o.job) ? o.job : undefined;
      return {
        id, label: text(o?.label, 64, 'label'), slots: int(o?.slots, 1, 200, 'slots'), personal: o?.personal !== false,
        maxWeight: o?.maxWeight === undefined || o?.maxWeight === null ? 0 : int(o.maxWeight, 0, 10_000_000, 'weight'),
        ...(job ? { job } : {}), ...(house ? { house } : {}), ...(stage ? { stage: stage as LifeStage } : {}),
      };
    },
    perSecond: 1,
  });

  sb.callbacks.register('sb-inventory:stashRemove', async (p, id: string) => {
    if (!mayPlace(p)) return notStaff(p);
    if (!stashes.defs.get(id)?.spot) return fail(p.t('inventory.stash.gone'));
    await removeStash(id);
    log.info(`${p.citizenId} removed the stash ${id}`);
    return answer(p, OK);
  }, { validate: stashId, perSecond: 1 });

  /** Which slot a game gear id is for, going by how the game names them (Head_015, Hand_004...). */
  const slotOfGear = (id: string): GearSlot | null => {
    const m = /^(head|face|neck|hand|back|outfit)s?_/i.exec(id)?.[1]?.toLowerCase();
    return m ? (m === 'hand' ? 'hands' : (m as GearSlot)) : null;
  };
  /** The item that already wears this game id, if any. */
  const itemForGear = (id: string, slot: GearSlot): string | null => {
    for (const [name, d] of Object.entries(sb.items.all())) if (d.gear?.slot === slot && (slot === 'wand' ? d.gear.id.toLowerCase() === id.toLowerCase() : sameGear(d.gear.id, id))) return name;
    return null;
  };
  let gearList: string[] | null = null;

  /** The "Wardrobe" card: what you have on (as game ids) and the game's clothing list, searched. */
  sb.callbacks.register('sb-inventory:wardrobe', async (p, filter: string) => {
    if (!mayDress(p)) return notStaff(p);
    gearList ??= (() => { const all = game?.gearIds() ?? []; return all.length ? [...new Set(all.map(bareGearId))].sort() : null; })();
    const all = gearList ?? [];
    const f = filter.toLowerCase();
    const named = (id: string) => GEAR_NAMES[bareGearId(id)] ?? '';
    const hits = f ? all.filter((id) => id.toLowerCase().includes(f) || named(id).toLowerCase().includes(f)) : all;
    const row = (id: string, slot: GearSlot | null) => {
      const item = slot ? itemForGear(id, slot) : null;
      return { id, slot, name: item ? itemLabel(p, item) : named(id), ...(item ? { item } : {}) };
    };
    const worn = game?.worn(p.source);
    return {
      ok: true as const, total: all.length, found: hits.length,
      ids: hits.slice(0, 60).map((id) => row(id, slotOfGear(id))),
      worn: worn ? [...CLOTH_SLOTS.flatMap((c) => (worn.gear[c] ? [row(bareGearId(worn.gear[c]!), c)] : [])), ...(worn.wand ? [row(worn.wand, 'wand' as GearSlot)] : [])] : [],
    };
  }, { validate: (v) => (v === undefined || v === null ? '' : text(v, 48, 'filter')), perSecond: 3 });

  sb.callbacks.register('sb-inventory:wardrobeAdd', async (p, i: { slot: GearSlot; id: string; label?: string; give: boolean }) => {
    if (!mayDress(p)) return notStaff(p);
    const name = wardrobe.learn(i.id, i.slot, i.label || undefined);
    if (!name) return fail(p.t('inventory.staff.badGear'));
    if (i.give && !p.items.add(name, 1)) return answer(p, fail(p.t('inventory.satchelFull')));
    log.info(`${p.citizenId} made ${i.id} wearable as ${name}${i.give ? ' and took one' : ''}`);
    return answer(p, { ok: true as const, item: name, label: itemLabel(p, name) });
  }, {
    validate: (v) => {
      const o = v as Record<string, unknown> | null;
      if (typeof o?.id !== 'string' || !/^[A-Za-z0-9_]{1,96}$/.test(o.id)) throw new Error('bad gear id');
      const label = o?.label === undefined || o?.label === null ? '' : text(o.label, 64, 'label');
      return { slot: gearSlot(o.slot), id: o.id, give: o?.give === true, ...(label ? { label } : {}) };
    },
    perSecond: 2,
  });

  /** Dresses them again right now and says what the game refused (the screen's version of /wardrobe check). */
  sb.callbacks.register('sb-inventory:wardrobeCheck', async (p) => {
    if (!mayDress(p)) return notStaff(p);
    if (!game) return fail(p.t('inventory.staff.noGame'));
    const { gear, wand } = wornIds(equipmentOf(p));
    const problems = await game.dress(p.source, gear, wand);
    return { ok: true as const, problems };
  }, { perSecond: 1 });

  /* ---------------- commands ---------------- */

  const open = async (p: SpellBoxPlayer, side?: string) => {
    if (side) sides.set(p.source, side);
    if (sent.has(p.source)) watching.add(p.source);
    p.push('inventory', await fullView(p));
  };

  sb.commands.register('inventory', { help: 'inventory.help.inventory' }, (p) => open(p!));
  sb.commands.register('give', { help: 'inventory.help.give' }, (p, args, source) => {
    const to = sb.findPlayer(args[0]);
    if (!to) return sb.sendChat(source, sb.i18n.t(source, 'inventory.nobodyHint'));
    const slot = Number(args[1]), count = Number(args[2] ?? 1);
    if (!Number.isInteger(slot) || slot < 1 || !Number.isInteger(count) || count < 1) return sb.sendChat(source, sb.i18n.t(source, 'inventory.help.give'));
    const r = give(p!, slot, count, to);
    if (r.ok) refresh(to.source);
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
      return sb.sendChat(source, (await removeStash(id)) ? `Removed ${id}. Whatever was in it is kept, put it back with the same id to get it again.` : `No stash called ${id}.`);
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
    await placeStash(d, source);
    sb.sendChat(source, `Placed "${d.label}" (${id}) here: ${personal ? 'everyone gets their own' : 'one shared'}, ${slots} slots. Players open it from their satchel when they're close.`);
  });

  sb.commands.register('gearids', { help: 'inventory.cmd.gearids', permission: 'admin.items' }, (_p, args, source) => {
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
    try {
      const before = ground.piles.size;
      ground.sweep();
      // Whoever was looking at a pile that just timed out sees it go.
      if (ground.piles.size !== before) for (const s of watching) if (sides.get(s)?.startsWith('ground:')) refresh(s);
    } catch (e) { log.error('ground sweep failed', e); }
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
    /**
     * Shows a player's open satchel any change made from outside it (another resource added or
     * took something). Does nothing when it isn't open. Cheap: only what changed is sent.
     */
    refresh: (p: SpellBoxPlayer) => { refresh(p.source); },
    /** Clears timed-out piles off the ground right now instead of at the next sweep. Returns how many things vanished. */
    sweepGround: (): number => {
      const gone = ground.sweep();
      for (const s of watching) if (sides.get(s)?.startsWith('ground:')) refresh(s);
      return gone;
    },
    /** Writes every trunk, chest and pile on the ground that's waiting to be saved (the server is stopping). */
    flush: async () => { await Promise.all([stashes.flush(), ground.flush()]); },
  };
  return api;
}
