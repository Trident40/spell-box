import { randomBytes } from 'node:crypto';
import type {
  PotionEffect, PotionEffectContext, PotionInfo, PotionResult, PotionSkill, SpellBoxLevelingApi, SpellBoxPlayer, SpellBoxPotionsApi,
  SpellBoxServerApi, SpellBoxShopsApi, SpellBoxThirdEyeApi,
} from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { RANKS, rankOf, settings } from './config.js';
import { CATALOGUES, SIZES, type Plant, type PlotSize, type Potion, type Recipe } from './content.js';
import { createStore, type Brew, type Cauldron, type Forage, type Place, type Plot, type Receipt, type Spot } from './store.js';

/** The game, as sb-potions sees it. Anything left out simply doesn't happen. */
export interface PotionsWorld {
  where(source: number): Spot | null;
  /** Gives back a share of full health (60 is 60%). False when there was nothing to give back. */
  heal?(source: number, percent: number): boolean;
  /** One of the game's own timed potion effects. */
  native?(source: number, name: string, seconds: number): boolean;
  damageTaken?(source: number, multiplier: number | null): void;
  damageGiven?(source: number, multiplier: number | null): void;
  visible?(source: number, on: boolean): void;
  scale?(source: number, scale: number | null): void;
  sleep?(source: number, on: boolean): void;
  activity?(source: number, id: string): void;
  skin?(source: number, name: string | null): void;
  /** A floating name in the world: set it, change it, or take it away with null. */
  label?(id: string, at: Spot, text: string | null): void;
}

export interface Options {
  resourceDir: string;
  world: PotionsWorld;
  now?(): number;
  /** 0 to 1. Tests pass their own. */
  random?(): number;
  eye?(): SpellBoxThirdEyeApi | undefined;
  leveling?(): Pick<SpellBoxLevelingApi, 'addXp' | 'addModifier'> | undefined;
  shops?(): Pick<SpellBoxShopsApi, 'addCatalogue'> | undefined;
  /** sb-stmungos' export, when it runs: Healers treat with the potions that heal. */
  mungos?(): { remedies?: { register(item: string, remedy: { heal?: number; revive?: number | null; castMs?: number; source?: string }): boolean } } | undefined;
  /** Calls a second the screens may make, per player. Tests raise it. */
  callsPerSecond?: number;
  /** Picture addresses for an item, best first (sb-inventory's, when it runs). */
  icons?(item: string, player: SpellBoxPlayer): string[];
}

type Craft = 'potions' | 'herbology';
type Handler = (ctx: PotionEffectContext) => void | boolean | (() => void);
interface Running { item: string; until: number; undo: (() => void)[]; timer: ReturnType<typeof setTimeout> }
type Reply = { ok: true; message?: string; view?: unknown } | { ok: false; reason: string; view?: unknown };

const resource = 'sb-potions';
const STAGES = ['seed', 'seedling', 'sprout', 'growing'] as const;
const distance = (a: Spot, b: Spot | null) => b && a.area === b.area && a.world === b.world
  ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity;

export async function register(sb: SpellBoxServerApi, options: Options) {
  const log = sb.logger(resource);
  const cfg = settings(options.resourceDir, (msg) => log.info(msg));
  const { world } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  sb.i18n.register(resource, locales);
  for (const [name, item] of Object.entries(cfg.items)) sb.items.define(name, item);

  const def = (name: string) => sb.items.get(name);
  const itemLabel = (target: number | string, name: string) => sb.i18n.label(target, `core.item.${name}`, def(name)?.label ?? name);
  const plantLabel = (target: number | string, id: string) => sb.i18n.label(target, `potions.plant.${id}`, plants.get(id)?.label ?? id);
  const nameOf = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const live = (p: SpellBoxPlayer | undefined | null) => {
    const now = p ? sb.getPlayer(p.source) : undefined;
    return now && now.citizenId === p!.citizenId ? now : undefined;
  };
  const where = (source: number) => { try { return world.where(source); } catch { return null; } };
  const quiet = <T>(what: string, fn: () => T): T | undefined => { try { return fn(); } catch (e) { log.error(what, e); return undefined; } };
  const icons = (item: string, p: SpellBoxPlayer): string[] => {
    const own = quiet('item pictures', () => options.icons?.(item, p)) ?? [];
    if (own.length) return own;
    const image = def(item)?.image;
    return image?.startsWith('cdn:') ? (cfg.art.cdn ? [cfg.art.cdn + image.slice(4)] : []) : image ? [image] : [];
  };

  /* ---------------- what can be grown, brewed and drunk ---------------- */

  const plants = new Map<string, Plant>();
  const recipes = new Map<string, Recipe>();
  const potions = new Map<string, Potion>();
  const addPlant = (id: string, p: Plant, quietly = false): boolean => {
    if (plants.has(id)) return false;
    const missing = [p.seed, p.gives].find((i) => !def(i));
    if (missing) { if (!quietly) log.warn(`plants.${id}: there's no item called ${missing}, so it can't be grown`); return false; }
    plants.set(id, p);
    sb.i18n.registerLabels({ [`potions.plant.${id}`]: p.label });
    return true;
  };
  const addRecipe = (id: string, r: Recipe, quietly = false): boolean => {
    if (recipes.has(id)) return false;
    const missing = [r.makes, ...Object.keys(r.inputs)].find((i) => !def(i));
    if (missing) { if (!quietly) log.warn(`recipes.${id}: there's no item called ${missing}, so it can't be brewed`); return false; }
    recipes.set(id, r);
    return true;
  };
  for (const [id, p] of Object.entries(cfg.plants)) addPlant(id, p);
  for (const [id, r] of Object.entries(cfg.recipes)) addRecipe(id, r);

  /* ---------------- skill ---------------- */

  const points = (p: SpellBoxPlayer, craft: Craft) => Math.max(0, Math.floor(Number(p.metadata.get<Record<string, number>>('potions:skill')?.[craft]) || 0));
  const skillOf = (p: SpellBoxPlayer, craft: Craft): PotionSkill => {
    const pts = points(p, craft);
    const rank = rankOf(cfg, pts);
    return { points: pts, rank, title: p.t(`potions.rank.${RANKS[rank]}`), next: cfg.skill.ranks[rank + 1] ?? null };
  };
  const addSkill = (p: SpellBoxPlayer, craft: Craft, amount: number): PotionSkill => {
    const before = rankOf(cfg, points(p, craft));
    if (amount > 0) {
      const all = { ...(p.metadata.get<Record<string, number>>('potions:skill') ?? {}) };
      all[craft] = points(p, craft) + Math.floor(amount);
      p.metadata.set('potions:skill', all);
    }
    const after = skillOf(p, craft);
    if (after.rank > before) p.notify(p.t(`potions.rankUp.${craft}`, { rank: after.title }), 'success');
    return after;
  };
  const xp = (p: SpellBoxPlayer, amount: number, key: string, source: string) => {
    quiet('granting XP', () => { if (amount) options.leveling?.()?.addXp(p, amount, p.t(key), { source, hourlyCap: cfg.xp.hourlyCap }); });
  };
  const offLesson = sb.on('player:lessonPassed', (player, subject) => {
    const p = live(player);
    if (p && cfg.skill.lesson && (subject === 'potions' || subject === 'herbology')) addSkill(p, subject, cfg.skill.lesson);
  });

  /* ---------------- potions at work ---------------- */

  const running = new Map<string, Map<string, Running>>();
  /** Felix Felicis and friends: citizen id -> how much more their XP counts. */
  const lucky = new Map<string, number>();
  let offModifier: (() => void) | undefined;
  const hookLeveling = () => {
    quiet('hooking sb-leveling', () => {
      offModifier = options.leveling?.()?.addModifier((player, amount) => Math.round(amount * (lucky.get(player.citizenId) ?? 1)));
    });
  };
  hookLeveling();

  const handlers = new Map<string, Handler>();
  const seconds = (e: PotionEffect) => Math.max(1, Number(e.seconds) || 0);
  handlers.set('heal', ({ player, effect }) => world.heal?.(player.source, Number(effect.percent) || 0) ?? false);
  handlers.set('native', ({ player, effect }) => world.native?.(player.source, String(effect.name), seconds(effect)) ?? false);
  handlers.set('damageTaken', ({ player, effect }) => {
    if (!world.damageTaken) return false;
    world.damageTaken(player.source, Number(effect.multiplier));
    return () => world.damageTaken!(player.source, null);
  });
  handlers.set('damageGiven', ({ player, effect }) => {
    if (!world.damageGiven) return false;
    world.damageGiven(player.source, Number(effect.multiplier));
    return () => world.damageGiven!(player.source, null);
  });
  handlers.set('invisible', ({ player }) => {
    if (!world.visible) return false;
    world.visible(player.source, false);
    return () => world.visible!(player.source, true);
  });
  handlers.set('scale', ({ player, effect }) => {
    if (!world.scale) return false;
    world.scale(player.source, Number(effect.scale));
    return () => world.scale!(player.source, null);
  });
  handlers.set('sleep', ({ player }) => {
    if (!world.sleep) return false;
    world.sleep(player.source, true);
    return () => world.sleep!(player.source, false);
  });
  handlers.set('skin', ({ player, effect }) => {
    if (!world.skin) return false;
    world.skin(player.source, String(effect.name));
    return () => world.skin!(player.source, null);
  });
  handlers.set('activity', ({ player, effect }) => { if (!world.activity) return false; world.activity(player.source, String(effect.id)); return true; });
  handlers.set('xp', ({ player, effect }) => {
    lucky.set(player.citizenId, Number(effect.multiplier) || 1);
    return () => { lucky.delete(player.citizenId); };
  });
  // Nothing to do to the body: the event after the potion takes hold is the whole point.
  handlers.set('cure', () => true);

  const curesOf = (potion: Potion) => [...new Set(potion.effects.filter((e) => e.type === 'cure').flatMap((e) => (Array.isArray(e.tags) ? e.tags as string[] : [])))];
  const lasting = (potion: Potion) => Math.max(0, ...potion.effects.map((e) => ('seconds' in e ? seconds(e) : 0)));

  function end(citizenId: string, item?: string): number {
    const mine = running.get(citizenId);
    if (!mine) return 0;
    let ended = 0;
    for (const r of [...mine.values()]) {
      if (item && r.item !== item) continue;
      clearTimeout(r.timer);
      mine.delete(r.item);
      for (const undo of r.undo) quiet('ending a potion', undo);
      const p = sb.getPlayerByCitizenId(citizenId);
      if (p) quiet('clearing the tracker', () => p.ui.track(`potions:${r.item}`, null));
      ended++;
    }
    if (!mine.size) running.delete(citizenId);
    return ended;
  }

  /** The potion takes hold. Nothing is taken from anyone here. */
  function takeHold(target: SpellBoxPlayer, item: string, by: SpellBoxPlayer | null): PotionResult {
    const p = live(target);
    const potion = potions.get(item);
    if (!p) return { ok: false, reason: 'They are not here.' };
    if (!potion) return { ok: false, reason: p.t('potions.notPotion') };
    const label = itemLabel(p.source, item);
    const lasts = lasting(potion);
    if (lasts > 0 && running.get(p.citizenId)?.has(item)) return { ok: false, reason: p.t('potions.stillWorking', { item: label }) };
    const undo: (() => void)[] = [];
    let healed = false;
    let did = 0;
    for (const effect of potion.effects) {
      const handler = handlers.get(effect.type);
      if (!handler) { log.warn(`${item}: nothing knows the effect "${effect.type}"`); continue; }
      let result: ReturnType<Handler>;
      try { result = handler({ player: p, item, effect, by }); } catch (e) { log.error(`The ${effect.type} effect of ${item}`, e); continue; }
      if (result === false) continue;
      did++;
      if (effect.type === 'heal') healed = true;
      if (typeof result === 'function') {
        const off = result;
        // Each effect runs for its own time; the potion counts as at work until the last one is done.
        const own = 'seconds' in effect ? seconds(effect) : lasts;
        if (own < lasts) { const t = setTimeout(() => quiet('ending an effect', off), own * 1000); t.unref?.(); undo.push(() => { clearTimeout(t); off(); }); }
        else undo.push(off);
      }
    }
    if (lasts > 0) {
      const mine = running.get(p.citizenId) ?? running.set(p.citizenId, new Map()).get(p.citizenId)!;
      const timer = setTimeout(() => {
        end(p.citizenId, item);
        const still = sb.getPlayerByCitizenId(p.citizenId);
        if (still) still.notify(still.t('potions.woreOff', { item: itemLabel(still.source, item) }));
      }, lasts * 1000);
      timer.unref?.();
      mine.set(item, { item, until: now() + lasts * 1000, undo, timer });
      quiet('tracking a potion', () => p.ui.track(`potions:${item}`, { title: label, detail: p.t('potions.hud.working'), icon: 'potion', endsInMs: lasts * 1000 }));
    }
    const cured = curesOf(potion);
    const line = p.t(`potions.drank.${item}`);
    p.notify(line === `potions.drank.${item}` ? p.t(did ? 'potions.drank' : 'potions.drankNothing', { item: label }) : line, 'success');
    sb.emit('potions:drunk', p, item, by);
    if (cured.length) sb.emit('potions:cured', p, cured, item, by);
    return { ok: true, item, healed, cured };
  }

  const usable = new Set<string>();
  const addPotion = (item: string, potion: Potion): boolean => {
    const d = def(item);
    if (!d) { log.warn(`potions.${item}: there's no item called ${item}`); return false; }
    if (!d.usable) log.warn(`potions.${item}: the item isn't marked usable, so it can only be given with the API`);
    potions.set(item, potion);
    if (d.usable && !usable.has(item)) {
      usable.add(item);
      sb.items.useable(item, (player) => drink(player, item));
    }
    return true;
  };
  /** From the satchel: a moment to drink it, then it takes hold. False leaves the bottle where it was. */
  async function drink(player: SpellBoxPlayer, item: string): Promise<boolean> {
    const p = live(player);
    const potion = potions.get(item);
    if (!p || !potion) return false;
    const label = itemLabel(p.source, item);
    if (lasting(potion) > 0 && running.get(p.citizenId)?.has(item)) { p.notify(p.t('potions.stillWorking', { item: label }), 'error'); return false; }
    const ms = Math.round((potion.seconds ?? cfg.drinkSeconds) * 1000);
    if (ms > 0 && !(await p.ui.progress(p.t('potions.drinking', { item: label }), ms))) return false;
    const r = takeHold(p, item, null);
    if (!r.ok) p.notify(r.reason, 'error');
    return r.ok;
  }
  for (const [item, potion] of Object.entries(cfg.potions)) addPotion(item, potion);

  const offUnload = sb.on('player:unloaded', (citizenId: string) => { end(citizenId); told.forEach((k) => { if (k.endsWith(`:${citizenId}`)) told.delete(k); }); });

  /* ---------------- the world: plots, cauldrons, foraging spots ---------------- */

  const store = await createStore(sb);
  const places = new Map<string, Place>();
  const brews = new Map<string, Brew>();
  for (const row of await store.list()) {
    if (row.kind === 'pending') {
      log.error(`Reconcile potions ${row.action} ${row.ref} for ${row.by} at ${row.id} before releasing the row`);
      continue;
    }
    if (row.kind === 'brew') brews.set(row.id, row); else places.set(row.id, row);
  }
  const busy = new Set<string>();
  const gathered = new Map<string, number>();
  /** Reminders already sent: "<row id>:<citizen id>". */
  const told = new Set<string>();
  let stopped = false;

  const near = (p: SpellBoxPlayer, place: Place) => !stopped && places.get(place.id) === place && !!live(p) && distance(place, where(p.source)) <= cfg.reach;
  const nearest = <K extends Place['kind']>(p: SpellBoxPlayer, kind: K): Extract<Place, { kind: K }> | undefined => {
    const pos = where(p.source);
    return [...places.values()].filter((q): q is Extract<Place, { kind: K }> => q.kind === kind && distance(q, pos) <= cfg.reach)
      .sort((a, b) => distance(a, pos) - distance(b, pos))[0];
  };

  const cropState = (plot: Plot) => {
    const c = plot.crop;
    if (!c) return null;
    const plant = plants.get(c.plant);
    const t = now();
    const total = Math.max(1, c.ripeAt - c.planted);
    const progress = Math.max(0, Math.min(1, (t - c.planted) / total));
    const ripe = t >= c.ripeAt;
    const withered = ripe && cfg.garden.witherMinutes > 0 && t >= c.ripeAt + cfg.garden.witherMinutes * 60000;
    const thirsty = !c.watered && !ripe && progress >= cfg.garden.thirstyAt;
    const stage = withered ? 'withered' : ripe ? 'mature' : thirsty ? 'wilting' : STAGES[Math.min(3, Math.floor(progress * 4))]!;
    const claimLeft = ripe && !withered ? Math.max(0, c.ripeAt + cfg.garden.claimMinutes * 60000 - t) : 0;
    const harvest = Math.max(1, (plant?.yield ?? 1) + c.bonus - (c.watered ? 0 : cfg.garden.parchedLoss));
    return { c, plant, progress, ripe, withered, thirsty, stage, claimLeft, harvest, msLeft: Math.max(0, c.ripeAt - t), total };
  };
  const plantedBy = (citizenId: string) => [...places.values()].filter((q) => q.kind === 'plot' && q.crop?.by === citizenId && !cropState(q)?.withered).length;

  const labelText = (place: Place): string => {
    const lang = sb.i18n.default;
    if (place.kind === 'cauldron') return place.label;
    if (place.kind === 'forage') return sb.i18n.t(lang, 'potions.label.forage', { item: itemLabel(lang, place.item) });
    const s = cropState(place);
    if (!s) return sb.i18n.t(lang, 'potions.label.empty');
    const key = s.withered ? 'withered' : s.ripe ? 'ripe' : s.thirsty ? 'thirsty' : 'growing';
    return sb.i18n.t(lang, `potions.label.${key}`, { plant: plantLabel(lang, s.c.plant) });
  };
  const shown = new Map<string, string>();
  const relabel = (place: Place) => {
    if (!cfg.labels || !world.label) return;
    const text = labelText(place);
    if (shown.get(place.id) === text) return;
    shown.set(place.id, text);
    quiet('labelling a place', () => world.label!(place.id, place, text));
  };
  const unlabel = (id: string) => {
    if (shown.delete(id)) quiet('removing a label', () => world.label?.(id, { x: 0, y: 0, z: 0, area: '', world: 0 }, null));
  };

  /* ---------------- views for the page ---------------- */

  const skillView = (p: SpellBoxPlayer, craft: Craft) => {
    const s = skillOf(p, craft);
    return { ...s, from: cfg.skill.ranks[s.rank]!, craft };
  };
  const thing = (p: SpellBoxPlayer, item: string) => ({ item, label: itemLabel(p.source, item), have: p.items.count(item), icons: icons(item, p), category: def(item)?.category ?? 'misc' });
  const fits = (plot: Plot, plant: Plant) => SIZES.indexOf(plot.size) >= SIZES.indexOf(plant.size);

  function plotView(p: SpellBoxPlayer, plot: Plot) {
    const s = cropState(plot);
    const rank = skillOf(p, 'herbology').rank;
    return {
      screen: 'plot' as const,
      place: { id: plot.id, size: plot.size },
      art: cfg.art.cdn,
      skill: skillView(p, 'herbology'),
      planted: plantedBy(p.citizenId), max: cfg.garden.maxPlots,
      crop: s && {
        plant: s.c.plant, label: plantLabel(p.source, s.c.plant), art: s.plant?.art ?? null, stage: s.stage, progress: s.progress, msLeft: s.msLeft,
        witherLeft: cfg.garden.witherMinutes > 0 ? Math.max(0, s.c.ripeAt + cfg.garden.witherMinutes * 60000 - now()) : 0,
        ripe: s.ripe, withered: s.withered, thirsty: s.thirsty, watered: s.c.watered,
        fertiliser: s.c.fertiliser ? itemLabel(p.source, s.c.fertiliser) : null,
        mine: s.c.by === p.citizenId, byName: s.c.byName, claimLeft: s.c.by === p.citizenId ? 0 : s.claimLeft,
        harvest: s.harvest, gives: s.plant ? thing(p, s.plant.gives) : null,
      },
      seeds: s ? [] : [...plants.entries()].map(([id, plant]) => ({
        plant: id, label: plantLabel(p.source, id), art: plant.art ?? null, seed: thing(p, plant.seed), gives: itemLabel(p.source, plant.gives),
        yield: plant.yield, minutes: Math.max(1, Math.round(plant.minutes / cfg.garden.speed)), size: plant.size, fits: fits(plot, plant),
        level: plant.level, rank: p.t(`potions.rank.${RANKS[plant.level]}`), locked: rank < plant.level,
      })).sort((a, b) => a.level - b.level || a.label.localeCompare(b.label)),
      fertilisers: s && !s.ripe && !s.c.fertiliser ? Object.keys(cfg.fertilisers).filter((i) => def(i)).map((i) => thing(p, i)) : [],
    };
  }

  const brewTime = (r: Recipe, batches: number) => Math.round((r.seconds * (1 + (batches - 1) / 2) * 1000) / cfg.brewing.speed);
  const describe = (p: SpellBoxPlayer, potion: Potion | undefined): string[] => (potion?.effects ?? []).map((e) => {
    const vars = {
      percent: Math.round(Number(e.percent) || Math.abs(1 - Number(e.multiplier)) * 100), seconds: Number(e.seconds) || 0,
      tags: Array.isArray(e.tags) ? e.tags.map((t) => { const k = `potions.tag.${t}`; const s = p.t(k); return s === k ? t : s; }).join(', ') : '',
    };
    const key = e.type === 'scale' ? (Number(e.scale) < 1 ? 'potions.fx.smaller' : 'potions.fx.larger') : `potions.fx.${e.type}`;
    const text = p.t(key, vars);
    return text === key ? '' : text;
  }).filter((line, i, all) => line && all.indexOf(line) === i);

  function brewView(p: SpellBoxPlayer, cauldron: Cauldron) {
    const rank = skillOf(p, 'potions').rank;
    const t = now();
    const mine = [...brews.values()].filter((b) => b.by === p.citizenId);
    return {
      screen: 'brew' as const,
      place: { id: cauldron.id, label: cauldron.label },
      art: cfg.art.cdn,
      skill: skillView(p, 'potions'),
      maxBatches: cfg.brewing.maxBatches,
      slots: { used: mine.length, max: cfg.brewing.maxBrews },
      brews: mine.map((b) => {
        const r = recipes.get(b.recipe);
        return {
          ingredients: r ? Object.entries(r.inputs).map(([item, n]) => `${itemLabel(p.source, item)} ×${n * b.batches}`).join(', ') : '',
          id: b.id, label: itemLabel(p.source, r?.makes ?? b.recipe), icons: r ? icons(r.makes, p) : [], batches: b.batches,
          msLeft: Math.max(0, b.readyAt - t), total: Math.max(1, b.readyAt - b.started), ready: t >= b.readyAt,
          // A cauldron staff took away: its batches can be bottled at any other.
          here: b.cauldron === cauldron.id || !places.has(b.cauldron),
          at: (places.get(b.cauldron) as Cauldron | undefined)?.label ?? cauldron.label,
        };
      }).sort((a, b) => Number(b.here) - Number(a.here) || a.msLeft - b.msLeft),
      recipes: [...recipes.entries()].map(([id, r]) => ({
        id, ...thing(p, r.makes), about: sb.i18n.label(p.source, `core.item.${r.makes}.description`, def(r.makes)?.description ?? ''),
        count: r.count, seconds: Math.round(brewTime(r, 1) / 1000), level: r.level, rank: p.t(`potions.rank.${RANKS[r.level]}`), locked: rank < r.level,
        does: describe(p, potions.get(r.makes)),
        inputs: Object.entries(r.inputs).map(([item, need]) => ({ ...thing(p, item), need })),
      })).sort((a, b) => a.level - b.level || a.label.localeCompare(b.label)),
    };
  }

  /* ---------------- herbology ---------------- */

  const no = (p: SpellBoxPlayer, key: string, vars: Record<string, string | number> = {}): Reply => ({ ok: false, reason: p.t(`potions.${key}`, vars) });

  // While a receipt occupies the row, neither a restart nor another worker can
  // issue the contents again. Unknown inventory outcomes need reconciliation.
  const receiptFor = (p: SpellBoxPlayer, source: Plot | Brew, action: string, details: unknown): Receipt => ({
    kind: 'pending', id: source.id, by: p.citizenId, ref: randomBytes(12).toString('hex'), action,
    source: JSON.parse(JSON.stringify(source)), details,
  });
  const pendingError = (p: SpellBoxPlayer, receipt: Receipt, e: unknown) => {
    log.error(`Check potions ${receipt.action} ${receipt.ref} for ${receipt.by} at ${receipt.id}`, e);
    return no(p, 'error');
  };
  const gardeners = new Set<string>();

  async function tend(p: SpellBoxPlayer, plot: Plot, action: string, arg: string): Promise<Reply> {
    if (!near(p, plot)) return no(p, 'far');
    if (busy.has(plot.id) || gardeners.has(p.citizenId)) return no(p, 'busy');
    gardeners.add(p.citizenId);
    let receipt: Receipt | undefined;
    const reserve = async (details: unknown) => {
      const next = receiptFor(p, plot, action, details);
      await store.replace(plot, next);
      receipt = next;
      return near(p, plot);
    };
    const release = async (reply: Reply) => {
      if (receipt) await store.replace(receipt, receipt.source);
      return reply;
    };
    busy.add(plot.id);
    try {
      const done = async (key: string, vars: Record<string, string | number> = {}): Promise<Reply> => {
        if (!receipt) throw new Error('Plot was not reserved');
        await store.replace(receipt, plot);
        receipt = undefined;
        relabel(plot);
        return { ok: true, message: p.t(`potions.${key}`, vars), view: plotView(p, plot) };
      };
      const s = cropState(plot);
      if (action === 'plant') {
        const plant = plants.get(arg);
        if (s) return no(p, 'plot.taken');
        if (!plant) return no(p, 'plot.noPlant');
        if (!fits(plot, plant)) return no(p, 'plot.tooSmall', { plant: plantLabel(p.source, arg) });
        if (skillOf(p, 'herbology').rank < plant.level) return no(p, 'needRank', { rank: p.t(`potions.rank.${RANKS[plant.level]}`) });
        if (plantedBy(p.citizenId) >= cfg.garden.maxPlots) return no(p, 'plot.tooMany', { max: cfg.garden.maxPlots });
        if (!await reserve({ input: plant.seed, plant: arg })) return await release(no(p, 'far'));
        if (!p.items.remove(plant.seed, 1)) return await release(no(p, 'need', { item: itemLabel(p.source, plant.seed) }));
        const t = now();
        plot.crop = { plant: arg, by: p.citizenId, byName: nameOf(p), planted: t, ripeAt: t + Math.round((plant.minutes * 60000) / cfg.garden.speed), watered: cfg.garden.thirstyAt >= 1, bonus: 0 };
        told.delete(`${plot.id}:${p.citizenId}`);
        track(p, plot);
        return await done('plot.planted', { plant: plantLabel(p.source, arg) });
      }
      if (!s) return no(p, 'plot.bare');
      const label = plantLabel(p.source, s.c.plant);
      if (action === 'water') {
        if (s.c.watered) return no(p, 'plot.wet');
        if (s.ripe) return no(p, 'plot.tooLate');
        if (!s.thirsty) return no(p, 'plot.notThirsty');
        if (!await reserve({})) return await release(no(p, 'far'));
        s.c.watered = true;
        return await done('plot.watered', { plant: label });
      }
      if (action === 'fertilise') {
        const f = Object.hasOwn(cfg.fertilisers, arg) ? cfg.fertilisers[arg] : undefined;
        if (!f || !def(arg)) return no(p, 'plot.noFertiliser');
        if (s.ripe) return no(p, 'plot.tooLate');
        if (s.c.fertiliser) return no(p, 'plot.fed');
        if (!await reserve({ input: arg, plant: arg })) return await release(no(p, 'far'));
        if (!p.items.remove(arg, 1)) return await release(no(p, 'need', { item: itemLabel(p.source, arg) }));
        const t = now();
        // The time already grown stays as it was; what is left goes by faster.
        const left = Math.round((s.c.ripeAt - t) / f.speed);
        const grown = t - s.c.planted;
        s.c.ripeAt = t + left;
        s.c.planted = s.c.ripeAt - Math.max(1, Math.round(grown + left));
        s.c.fertiliser = arg;
        s.c.bonus += f.bonus;
        const owner = sb.getPlayerByCitizenId(s.c.by);
        if (owner) track(owner, plot);
        return await done('plot.fertilised', { plant: label });
      }
      const staff = sb.permissions.has(p.source, 'admin.potions');
      const free = s.c.by === p.citizenId || s.withered || (s.ripe && s.claimLeft <= 0);
      if (action === 'clear') {
        if (!free && !staff) return no(p, 'plot.notYours', { name: s.c.byName });
        if (!await reserve({})) return await release(no(p, 'far'));
        const owner = sb.getPlayerByCitizenId(s.c.by);
        delete plot.crop;
        if (owner) quiet('clearing the tracker', () => owner.ui.track(`potions:plot:${plot.id}`, null));
        return await done('plot.cleared');
      }
      if (action === 'harvest') {
        if (!s.plant) return no(p, 'plot.noPlant');
        if (s.withered) return no(p, 'plot.withered');
        if (!s.ripe) return no(p, 'plot.notRipe');
        if (!free) return no(p, 'plot.notYours', { name: s.c.byName });
        const rank = skillOf(p, 'herbology').rank;
        const count = s.harvest + (random() < rank * 0.1 ? 1 : 0);
        if (!await reserve({ output: s.plant.gives, count })) return await release(no(p, 'far'));
        if (!p.items.add(s.plant.gives, count)) return await release(no(p, 'full'));
        delete plot.crop;
        const seedBack = random() < cfg.garden.seedBack && p.items.add(s.plant.seed, 1);
        addSkill(p, 'herbology', cfg.skill.harvest);
        xp(p, cfg.xp.harvest, 'potions.xp.harvest', 'sb-potions:harvest');
        quiet('clearing the tracker', () => p.ui.track(`potions:plot:${plot.id}`, null));
        sb.emit('potions:harvested', p, s.c.plant, s.plant.gives, count);
        return await done(seedBack ? 'plot.harvestedSeed' : 'plot.harvested', { count, item: itemLabel(p.source, s.plant.gives), plant: label });
      }
      return no(p, 'unknown');
    } catch (e) {
      if (receipt) {
        places.delete(plot.id);
        unlabel(plot.id);
        return pendingError(p, receipt, e);
      }
      log.error(`Reserving plot ${plot.id}`, e);
      return no(p, 'error');
    } finally { busy.delete(plot.id); gardeners.delete(p.citizenId); }
  }

  function track(p: SpellBoxPlayer, plot: Plot) {
    const c = plot.crop;
    if (!c) return;
    quiet('tracking a plant', () => p.ui.track(`potions:plot:${plot.id}`, {
      title: plantLabel(p.source, c.plant), detail: p.t('potions.hud.growing'), icon: 'ingredient', endsInMs: Math.max(1000, c.ripeAt - now()),
    }));
  }

  /* ---------------- foraging ---------------- */

  async function gather(p: SpellBoxPlayer, spot: Forage): Promise<boolean> {
    const fail = (key: string, vars = {}) => { p.notify(p.t(`potions.${key}`, vars), 'error'); return false; };
    if (!near(p, spot)) return fail('far');
    if (!def(spot.item)) return fail('unknown');
    const key = `${spot.id}:${p.citizenId}`;
    const wait = (gathered.get(key) ?? 0) + cfg.forage.cooldownMinutes * 60000 - now();
    if (wait > 0) return fail('forage.wait', { minutes: Math.ceil(wait / 60000) });
    if (busy.has(key)) return false;
    busy.add(key);
    try {
      const label = itemLabel(p.source, spot.item);
      if (cfg.forage.seconds > 0 && !(await p.ui.progress(p.t('potions.forage.gathering', { item: label }), Math.round(cfg.forage.seconds * 1000)))) return false;
      if (!near(p, spot)) return fail('far');
      const count = cfg.forage.min + Math.floor(random() * (cfg.forage.max - cfg.forage.min + 1));
      if (!p.items.add(spot.item, count)) return fail('full');
      gathered.set(key, now());
      p.notify(p.t('potions.forage.got', { count, item: label }), 'success');
      return true;
    } finally { busy.delete(key); }
  }

  /* ---------------- brewing ---------------- */

  async function atCauldron(p: SpellBoxPlayer, cauldron: Cauldron, action: string, input: { recipe?: string; batches?: number; brew?: string }): Promise<Reply> {
    if (!near(p, cauldron)) return no(p, 'far');
    const lock = `brew:${p.citizenId}`;
    if (busy.has(lock)) return no(p, 'busy');
    busy.add(lock);
    try {
      if (action === 'brew') {
        const r = recipes.get(input.recipe ?? '');
        const batches = Math.floor(Number(input.batches) || 1);
        if (!r) return no(p, 'brew.noRecipe');
        if (batches < 1 || batches > cfg.brewing.maxBatches) return no(p, 'unknown');
        if (skillOf(p, 'potions').rank < r.level) return no(p, 'needRank', { rank: p.t(`potions.rank.${RANKS[r.level]}`) });
        if ([...brews.values()].filter((b) => b.by === p.citizenId).length >= cfg.brewing.maxBrews) return no(p, 'brew.tooMany', { max: cfg.brewing.maxBrews });
        const short = Object.entries(r.inputs).find(([item, need]) => p.items.count(item) < need * batches);
        if (short) return no(p, 'need', { item: itemLabel(p.source, short[0]) });
        const stacks = p.items.list().flatMap((slot) => {
          if (!Object.hasOwn(r.inputs, slot.name)) return [];
          return [{ ...slot }];
        });
        const t = now();
        const brew: Brew = { id: randomBytes(8).toString('hex'), kind: 'brew', cauldron: cauldron.id, by: p.citizenId, recipe: input.recipe!, batches, started: t, readyAt: t + brewTime(r, batches) };
        const receipt = receiptFor(p, brew, action, stacks);
        try {
          await store.add(receipt);
          if (!near(p, cauldron)) { await store.finish(receipt); return no(p, 'far'); }
          const taken: typeof stacks = [];
          for (const [item, need] of Object.entries(r.inputs)) {
            let left = need * batches;
            for (const stack of stacks) {
              if (stack.name !== item || !left) continue;
              const current = p.items.at(stack.slot);
              if (!current || current.name !== item || JSON.stringify(current.metadata) !== JSON.stringify(stack.metadata)) continue;
              const part = p.items.take(stack.slot, Math.min(current.count, stack.count, left));
              if (!part) break;
              taken.push(part);
              left -= part.count;
            }
            if (!left) continue;
            const missing = taken.filter((part) => p.items.put(part, part.slot) === null && p.items.put(part) === null);
            if (missing.length) {
              await store.replace(receipt, { ...receipt, action: 'restore', details: missing });
              throw new Error('Ingredient return refused');
            }
            await store.finish(receipt);
            return no(p, 'need', { item: itemLabel(p.source, item) });
          }
          await store.replace(receipt, brew);
        } catch (e) { return pendingError(p, receipt, e); }
        brews.set(brew.id, brew);
        trackBrew(p, brew);
        return { ok: true, message: p.t('potions.brew.started', { item: itemLabel(p.source, r.makes) }), view: brewView(p, cauldron) };
      }
      if (action === 'bottle' || action === 'tip') {
        const brew = brews.get(input.brew ?? '');
        if (!brew || brew.by !== p.citizenId) return no(p, 'brew.gone');
        if (brew.cauldron !== cauldron.id && places.has(brew.cauldron)) return no(p, 'brew.elsewhere');
        const r = recipes.get(brew.recipe);
        if (action === 'bottle') {
          if (!r) return no(p, 'brew.noRecipe');
          if (now() < brew.readyAt) return no(p, 'brew.notReady');
          const rank = skillOf(p, 'potions').rank;
          const count = r.count * brew.batches + (random() < rank * cfg.brewing.bonusPerRank ? 1 : 0);
          const receipt = receiptFor(p, brew, action, { output: r.makes, count });
          try {
            await store.replace(brew, receipt);
            brews.delete(brew.id);
            const here = near(p, cauldron);
            if (!here || !p.items.add(r.makes, count)) {
              await store.replace(receipt, brew);
              brews.set(brew.id, brew);
              return no(p, here ? 'full' : 'far');
            }
            await store.finish(receipt);
          } catch (e) { return pendingError(p, receipt, e); }
          quiet('clearing the tracker', () => p.ui.track(`potions:brew:${brew.id}`, null));
          addSkill(p, 'potions', cfg.skill.brew * brew.batches);
          xp(p, cfg.xp.brew * brew.batches, 'potions.xp.brew', 'sb-potions:brew');
          sb.emit('potions:brewed', p, brew.recipe, r.makes, count);
          return { ok: true, message: p.t('potions.brew.bottled', { count, item: itemLabel(p.source, r.makes) }), view: brewView(p, cauldron) };
        }
        // Tipped out: the ingredients are gone, the cauldron is free.
        try { await store.remove(brew.id); }
        catch (e) { log.error(`Tipping brew ${brew.id}`, e); return no(p, 'error'); }
        brews.delete(brew.id);
        quiet('clearing the tracker', () => p.ui.track(`potions:brew:${brew.id}`, null));
        return { ok: true, message: p.t('potions.brew.tipped'), view: brewView(p, cauldron) };
      }
      return no(p, 'unknown');
    } finally { busy.delete(lock); }
  }

  function trackBrew(p: SpellBoxPlayer, brew: Brew) {
    const r = recipes.get(brew.recipe);
    const at = places.get(brew.cauldron) as Cauldron | undefined;
    quiet('tracking a brew', () => p.ui.track(`potions:brew:${brew.id}`, {
      title: itemLabel(p.source, r?.makes ?? brew.recipe), detail: at?.label ?? p.t('potions.hud.brewing'), icon: 'potion', endsInMs: Math.max(1000, brew.readyAt - now()),
    }));
  }

  /* ---------------- the page's callbacks ---------------- */

  const text = (v: unknown, max = 48) => (typeof v === 'string' && v.length <= max ? v : '');
  sb.callbacks.register<{ place: string; action: string; arg: string; batches: number }, Reply>('sb-potions:act', async (player, input) => {
    const p = live(player);
    const place = places.get(input.place);
    if (!p || !place) return { ok: false, reason: player.t('potions.gone') };
    if (place.kind === 'plot') return input.action === 'look' ? { ok: true, view: plotView(p, place) } : withView(await tend(p, place, input.action, input.arg), () => plotView(p, place));
    if (place.kind === 'cauldron') {
      return input.action === 'look' ? { ok: true, view: brewView(p, place) }
        : withView(await atCauldron(p, place, input.action, { recipe: input.arg, brew: input.arg, batches: input.batches }), () => brewView(p, place));
    }
    return { ok: false, reason: p.t('potions.unknown') };
  }, {
    perSecond: options.callsPerSecond ?? 4,
    validate: (i) => {
      const o = (i && typeof i === 'object' ? i : {}) as Record<string, unknown>;
      return { place: text(o.place, 32), action: text(o.action, 16), arg: text(o.arg), batches: Number.isInteger(o.batches) ? o.batches as number : 1 };
    },
  });
  /** A refusal still sends what the place looks like now, so the page is never left showing a stale one. */
  const withView = (r: Reply, view: () => unknown): Reply => (r.view ? r : { ...r, view: quiet('drawing a view', view) });

  const open = (p: SpellBoxPlayer, place: Plot | Cauldron) => {
    if (!near(p, place)) { p.notify(p.t('potions.far'), 'error'); return false; }
    p.push('potions:open', place.kind === 'plot' ? plotView(p, place) : brewView(p, place));
    return true;
  };

  /* ---------------- handing someone a potion ---------------- */

  async function offer(from: SpellBoxPlayer, to: SpellBoxPlayer): Promise<boolean> {
    const carried = [...potions.keys()].filter((i) => from.items.count(i) > 0);
    if (!carried.length) { from.notify(from.t('potions.offer.none'), 'error'); return false; }
    const item = await from.ui.menu(from.t('potions.offer.title', { name: nameOf(to) }), carried.map((i) => ({ label: itemLabel(from.source, i), description: def(i)?.description, value: i })));
    const giver = live(from);
    const taker = live(to);
    if (!item || !giver || !taker) return false;
    giver.notify(giver.t('potions.offer.asked', { name: nameOf(taker) }));
    const answer = await taker.ui.menu(taker.t('potions.offer.question', { name: nameOf(giver), item: itemLabel(taker.source, item) }), [
      { label: taker.t('potions.offer.drink'), value: 'yes' }, { label: taker.t('potions.offer.refuse'), value: 'no' },
    ]);
    const a = live(from);
    const b = live(to);
    if (!a || !b) return false;
    if (answer !== 'yes') { a.notify(a.t('potions.offer.refused', { name: nameOf(b) }), 'error'); return false; }
    if (distance(where(a.source) ?? { x: 0, y: 0, z: 0, area: '?', world: -1 }, where(b.source)) > 600) { a.notify(a.t('potions.far'), 'error'); return false; }
    const r = await api.administer(a, b, item);
    if (!r.ok) a.notify(r.reason, 'error');
    else a.notify(a.t('potions.offer.given', { name: nameOf(b), item: itemLabel(a.source, item) }), 'success');
    return r.ok;
  }

  /* ---------------- the 3rd eye ---------------- */

  function zones() {
    quiet('registering 3rd eye zones', () => {
      const eye = options.eye?.();
      if (!eye) return;
      eye.removeResource(resource);
      for (const place of places.values()) {
        const { x, y, z, area, id } = place;
        const zone = { center: { x, y, z }, radius: cfg.reach, ...(area && area !== 'Overland' ? { areaId: area } : {}) };
        const common = { distance: cfg.reach, canInteract: ({ player }: { player: SpellBoxPlayer }) => near(player, place) };
        if (place.kind === 'forage') {
          eye.addSphereZone(zone, { ...common, name: 'gather', label: 'potions.eye.gather', icon: 'ingredient', onSelect: ({ player }) => gather(player, place) }, { resource, id: `place:${id}` });
        } else {
          eye.addSphereZone(zone, {
            ...common, name: 'open', label: place.kind === 'plot' ? 'potions.eye.tend' : 'potions.eye.brew', icon: place.kind === 'plot' ? 'ingredient' : 'potion',
            onSelect: ({ player }) => open(player, place),
          }, { resource, id: `place:${id}` });
        }
      }
      eye.addGlobalPlayer({
        name: 'potion', label: 'potions.eye.offer', icon: 'potion', distance: 300,
        canInteract: ({ player }) => [...potions.keys()].some((i) => player.items.count(i) > 0),
        onSelect: ({ player, target }) => (target ? offer(player, target) : false),
      }, { resource, id: 'offer' });
    });
  }

  /* ---------------- commands ---------------- */

  sb.commands.register('garden', { help: 'potions.help.garden' }, (p) => {
    if (!p) return;
    const plot = nearest(p, 'plot');
    if (!plot) return p.notify(p.t('potions.noPlot'), 'error');
    open(p, plot);
  });
  sb.commands.register('brew', { help: 'potions.help.brew' }, (p) => {
    if (!p) return;
    const cauldron = nearest(p, 'cauldron');
    if (!cauldron) return p.notify(p.t('potions.noCauldron'), 'error');
    open(p, cauldron);
  });
  sb.commands.register('forage', { help: 'potions.help.forage' }, async (p) => {
    if (!p) return;
    const spot = nearest(p, 'forage');
    if (!spot) return p.notify(p.t('potions.noForage'), 'error');
    await gather(p, spot);
  });
  sb.commands.register('potions', { help: 'potions.help.potions' }, (p) => {
    if (!p) return;
    const brewing = skillOf(p, 'potions');
    const herbs = skillOf(p, 'herbology');
    sb.sendChat(p.source, p.t('potions.summary.skill', { potions: brewing.title, potionPoints: brewing.points, herbology: herbs.title, herbologyPoints: herbs.points }));
    const t = now();
    for (const b of brews.values()) {
      if (b.by !== p.citizenId) continue;
      const label = itemLabel(p.source, recipes.get(b.recipe)?.makes ?? b.recipe);
      const at = (places.get(b.cauldron) as Cauldron | undefined)?.label ?? '?';
      sb.sendChat(p.source, t >= b.readyAt ? p.t('potions.summary.brewReady', { item: label, place: at }) : p.t('potions.summary.brewing', { item: label, place: at, minutes: Math.ceil((b.readyAt - t) / 60000) }));
    }
    for (const q of places.values()) {
      if (q.kind !== 'plot' || q.crop?.by !== p.citizenId) continue;
      const s = cropState(q)!;
      const label = plantLabel(p.source, q.crop.plant);
      sb.sendChat(p.source, s.withered ? p.t('potions.summary.withered', { plant: label }) : s.ripe ? p.t('potions.summary.ripe', { plant: label })
        : p.t(s.thirsty ? 'potions.summary.thirsty' : 'potions.summary.growing', { plant: label, minutes: Math.ceil(s.msLeft / 60000) }));
    }
    for (const r of running.get(p.citizenId)?.values() ?? []) {
      sb.sendChat(p.source, p.t('potions.summary.active', { item: itemLabel(p.source, r.item), seconds: Math.max(1, Math.ceil((r.until - t) / 1000)) }));
    }
  });

  sb.commands.register('potionplace', { permission: 'admin.potions', help: 'potions.staff.help' }, async (_, args, source) => {
    const say = (key: string, vars = {}) => sb.sendChat(source, sb.i18n.t(source, `potions.staff.${key}`, vars));
    const [command, ...rest] = args;
    const value = rest.join(' ').trim();
    const add = async (make: (pos: Spot, id: string) => Place) => {
      const pos = where(source);
      if (!pos) { say('location'); return undefined; }
      const place = make(pos, randomBytes(6).toString('hex'));
      await store.add(place);
      places.set(place.id, place);
      relabel(place);
      zones();
      return place;
    };
    if (command === 'list') {
      if (!places.size) return say('empty');
      for (const q of places.values()) {
        const what = q.kind === 'plot' ? q.size : q.kind === 'cauldron' ? q.label : q.item;
        say('entry', { id: q.id, kind: q.kind, what, area: q.area, x: Math.round(q.x), y: Math.round(q.y), z: Math.round(q.z) });
      }
    } else if (command === 'remove' && value) {
      const place = places.get(value);
      if (!place) return say('missing');
      if (busy.has(value)) return say('missing');
      await store.remove(value);
      places.delete(value);
      unlabel(value);
      if (place.kind === 'plot' && place.crop) {
        const owner = sb.getPlayerByCitizenId(place.crop.by);
        if (owner) quiet('clearing the tracker', () => owner.ui.track(`potions:plot:${value}`, null));
      }
      zones();
      say('removed', { id: value });
    } else if (command === 'plot') {
      const size = (value || 'medium').toLowerCase() as PlotSize;
      if (!SIZES.includes(size)) return say('sizes');
      const place = await add((pos, id) => ({ ...pos, id, kind: 'plot', size }));
      if (place) say('placedPlot', { id: place.id, size });
    } else if (command === 'cauldron') {
      const label = (value || sb.i18n.t(sb.i18n.default, 'potions.label.cauldron')).slice(0, 48);
      const place = await add((pos, id) => ({ ...pos, id, kind: 'cauldron', label }));
      if (place) say('placedCauldron', { id: place.id, label });
    } else if (command === 'forage' && value) {
      const item = value.toLowerCase();
      if (!def(item)) return say('noItem', { item });
      const place = await add((pos, id) => ({ ...pos, id, kind: 'forage', item }));
      if (place) say('placedForage', { id: place.id, item: itemLabel(source, item) });
    } else say('usage');
  });

  /* ---------------- reminders ---------------- */

  function tick() {
    if (stopped) return;
    const t = now();
    for (const brew of brews.values()) {
      if (t < brew.readyAt || told.has(`${brew.id}:${brew.by}`)) continue;
      const p = sb.getPlayerByCitizenId(brew.by);
      if (!p) continue;
      told.add(`${brew.id}:${brew.by}`);
      p.notify(p.t('potions.brew.ready', { item: itemLabel(p.source, recipes.get(brew.recipe)?.makes ?? brew.recipe) }), 'success');
    }
    for (const place of places.values()) {
      if (place.kind !== 'plot') continue;
      relabel(place);
      const s = cropState(place);
      if (!s) continue;
      const p = sb.getPlayerByCitizenId(s.c.by);
      if (!p) continue;
      const tell = (kind: string, key: string) => {
        const k = `${place.id}:${kind}:${s.c.planted}:${s.c.by}`;
        if (told.has(k)) return;
        told.add(k);
        p.notify(p.t(key, { plant: plantLabel(p.source, s.c.plant) }), kind === 'ripe' ? 'success' : 'warning');
      };
      if (s.ripe && !s.withered) tell('ripe', 'potions.plot.ripe');
      else if (s.thirsty) tell('thirsty', 'potions.plot.thirsty');
    }
  }

  // Back in play: what they left growing and bubbling goes back on their HUD.
  const offLoad = sb.on('player:loaded', (p) => {
    for (const brew of brews.values()) if (brew.by === p.citizenId && now() < brew.readyAt) trackBrew(p, brew);
    for (const place of places.values()) if (place.kind === 'plot' && place.crop?.by === p.citizenId && now() < place.crop.ripeAt) track(p, place);
  });

  /* ---------------- sb-shops ---------------- */

  function stock() {
    quiet('handing price lists to sb-shops', () => {
      const shops = options.shops?.();
      if (!shops?.addCatalogue) return;
      for (const [id, list] of Object.entries(CATALOGUES)) {
        const items = Object.fromEntries(Object.entries(list.items).filter(([item]) => def(item)));
        shops.addCatalogue(id, { label: list.label, items, ...(list.template ? { template: list.template } : {}) });
      }
    });
  }

  /* ---------------- sb-stmungos ---------------- */

  /** Every potion that heals goes on the Healers' list of remedies. An owner's own entry there wins. */
  function remedies() {
    quiet('handing remedies to sb-stmungos', () => {
      const ward = options.mungos?.()?.remedies;
      if (!ward?.register) return;
      for (const [item, potion] of potions) {
        const heal = potion.effects.find((e) => e.type === 'heal');
        if (!heal) continue;
        const revive = Number(heal.revive);
        ward.register(item, {
          heal: Math.min(100, Math.max(0, Number(heal.percent) || 0)), revive: revive >= 1 ? Math.min(100, revive) : null,
          castMs: Math.round((potion.seconds ?? cfg.drinkSeconds) * 1000), source: resource,
        });
      }
    });
  }
  const offMungos = sb.on('stmungos:ready', remedies);

  /* ---------------- the export ---------------- */

  const info = (item: string, potion: Potion): PotionInfo => ({
    item, label: def(item)?.label ?? item, effects: potion.effects.map((e) => ({ ...e })), cures: curesOf(potion),
    recipe: [...recipes.entries()].find(([, r]) => r.makes === item)?.[0] ?? null,
  });
  const api: SpellBoxPotionsApi = {
    list: () => [...potions.entries()].map(([item, potion]) => info(item, potion)),
    get: (item) => { const potion = potions.get(item); return potion ? info(item, potion) : undefined; },
    treats: (tag) => [...potions.entries()].filter(([, potion]) => curesOf(potion).includes(tag)).map(([item, potion]) => info(item, potion)),
    recipes: () => [...recipes.entries()].map(([id, r]) => ({ id, ...r, inputs: { ...r.inputs } })),
    plants: () => [...plants.entries()].map(([id, { art: _art, ...p }]) => ({ id, ...p })),
    apply: async (target, item, opts) => {
      if (stopped || !target) return { ok: false, reason: 'sb-potions has stopped' };
      return takeHold(target, String(item), live(opts?.by) ?? null);
    },
    administer: async (from, target, item) => {
      const giver = live(from);
      const taker = live(target);
      if (stopped || !giver || !taker) return { ok: false, reason: 'They are not here.' };
      if (!potions.has(item)) return { ok: false, reason: giver.t('potions.notPotion') };
      if (!giver.items.remove(item, 1)) return { ok: false, reason: giver.t('potions.need', { item: itemLabel(giver.source, item) }) };
      const r = takeHold(taker, item, giver);
      if (!r.ok && !giver.items.add(item, 1)) log.error(`Could not hand ${item} back to ${giver.citizenId}`);
      return r;
    },
    drink: async (player, item) => (stopped || !player ? false : drink(player, String(item))),
    active: (player) => [...(running.get(player?.citizenId)?.values() ?? [])].map((r) => ({ item: r.item, endsAt: r.until })),
    clear: (player, item) => end(player?.citizenId, item),
    skill: (player, craft) => { const p = live(player); return p ? skillOf(p, craft === 'herbology' ? 'herbology' : 'potions') : { points: 0, rank: 0, title: '', next: cfg.skill.ranks[1] ?? null }; },
    addSkill: (player, craft, amount) => { const p = live(player); return p ? addSkill(p, craft === 'herbology' ? 'herbology' : 'potions', Number(amount) || 0) : { points: 0, rank: 0, title: '', next: cfg.skill.ranks[1] ?? null }; },
    definePotion: (item, potion) => {
      if (typeof item !== 'string' || !potion || !Array.isArray(potion.effects) || !potion.effects.every((e) => e && typeof e.type === 'string')) return false;
      return addPotion(item, { effects: potion.effects.map((e) => ({ ...e })), ...(typeof potion.seconds === 'number' ? { seconds: potion.seconds } : {}) });
    },
    defineRecipe: (id, r) => {
      if (typeof id !== 'string' || !/^[a-z0-9_]{1,48}$/.test(id) || !r || typeof r.makes !== 'string' || !r.inputs || typeof r.inputs !== 'object') return false;
      const inputs = Object.fromEntries(Object.entries(r.inputs).filter(([, n]) => Number.isInteger(n) && n > 0));
      if (!Object.keys(inputs).length) return false;
      return addRecipe(id, { makes: r.makes, count: Math.max(1, Math.floor(r.count) || 1), inputs, seconds: Math.max(1, Number(r.seconds) || 60), level: Math.min(4, Math.max(0, Math.floor(r.level) || 0)) }, true);
    },
    definePlant: (id, p) => {
      if (typeof id !== 'string' || !/^[a-z0-9_]{1,48}$/.test(id) || !p || typeof p.seed !== 'string' || typeof p.gives !== 'string') return false;
      return addPlant(id, {
        label: String(p.label || id).slice(0, 60), seed: p.seed, gives: p.gives, yield: Math.max(1, Math.floor(p.yield) || 1), minutes: Math.max(0.1, Number(p.minutes) || 10),
        size: SIZES.includes(p.size) ? p.size : 'small', level: Math.min(4, Math.max(0, Math.floor(p.level) || 0)),
      }, true);
    },
    registerEffect: (type, handler) => {
      if (typeof type !== 'string' || typeof handler !== 'function') return;
      handlers.set(type, (ctx) => handler(ctx));
    },
  };

  for (const place of places.values()) relabel(place);
  zones();
  stock();
  remedies();
  const cancel = sb.every(5000, tick);
  // A neighbour may publish its export a moment after it starts: make sure our zones are really there.
  const reconcile = sb.every(30000, () => {
    quiet('checking 3rd eye zones', () => {
      const eye = options.eye?.();
      if (eye && eye.list().filter((z) => z.resource === resource).length !== places.size + 1) zones();
    });
  });

  return {
    api, config: cfg, tick,
    /** Once the export is published: lets resources that add potions and recipes know we are here. */
    ready: () => sb.emit('potions:ready'),
    /** sb-3rdeye, sb-shops or sb-leveling (re)started: tell them about us again. */
    refresh(name?: string) {
      if (stopped) return;
      if (!name || name === 'sb-3rdeye') zones();
      if (!name || name === 'sb-shops') stock();
      if (!name || name === 'sb-stmungos') remedies();
      if (!name || name === 'sb-leveling') { quiet('unhooking sb-leveling', () => offModifier?.()); hookLeveling(); }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancel();
      reconcile();
      offLesson();
      offUnload();
      offLoad();
      offMungos();
      for (const citizenId of [...running.keys()]) end(citizenId);
      quiet('unhooking sb-leveling', () => offModifier?.());
      for (const id of [...shown.keys()]) unlabel(id);
      quiet('removing 3rd eye zones', () => options.eye?.()?.removeResource(resource));
    },
  };
}
