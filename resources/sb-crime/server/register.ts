import {
  coins as knuts, formatCoins, getAdmin,
  type ContrabandSeverity, type CrimeFence, type EyeOption, type ItemDefinition, type MenuItem, type Result, type SpellBoxAurorApi, type SpellBoxCrimeApi,
  type SpellBoxPlayer, type SpellBoxServerApi, type SpellBoxThirdEyeApi, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';
import { crimeSchema, DEFAULTS, NAME, type CrimeConfig, type Good } from './config.js';
import { CrimeStore, crimeMigrations, type Place, type PlaceKind, type Spot } from './store.js';

/** The game, as sb-crime needs it. main.ts fills this in from ArcaneMP; tests bring their own. */
export interface CrimeWorld {
  /** Where a player stands: the map, the game's region name ("" when it hasn't said) and the spot. */
  where(source: number): (Spot & { region: string }) | null;
  /** Knocked down or on their knees: they can't stop anyone tying them up. */
  helpless(source: number): boolean;
  /** One of the game's timed potion effects. False when the game doesn't know it. */
  effect(source: number, name: string, seconds: number): boolean;
}

export interface CrimeOptions {
  resourceDir?: string;
  config?: unknown;
  world?: CrimeWorld;
  clock?: () => number;
  random?: () => number;
  /** Waits (a brew bubbling, someone making up their mind). Tests make it instant. */
  wait?: (ms: number) => Promise<void>;
  /** sb-3rdeye, when it's running. Asked again now and then, since it may start after us. */
  eye?: () => SpellBoxThirdEyeApi | undefined;
  /** sb-auror, when it's running. Tying up, reports and contraband flags all go through it. */
  auror?: () => SpellBoxAurorApi | undefined;
}

export interface Crime {
  api: SpellBoxCrimeApi;
  config: CrimeConfig;
  /** Puts the options on the 3rd eye now (it's on a timer; tests call it by hand). */
  hookEye(): boolean;
  /** Tells sb-auror what's contraband and which charges go with it (again, after it restarts). */
  flagAll(): boolean;
  /** One pass of the smuggling clock. Runs every 5 seconds by itself. */
  tick(): Promise<void>;
  places(): Place[];
}

type Reply = { ok: true; message?: string; view?: unknown; [k: string]: unknown } | { ok: false; reason: string; view?: unknown };
type Fail = { ok: false; reason: string };
const OK: Result = { ok: true };
const fail = (reason: string): Fail => ({ ok: false, reason });
const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const first = (p: SpellBoxPlayer) => p.data.charinfo.firstName;
const SLACK = 150;
const NO_WORLD: CrimeWorld = { where: () => null, helpless: () => false, effect: () => false };

/** What sb-crime remembers on a character, so cooldowns outlast a relog and a restart. Times are ms. */
interface Memory {
  /** When they can next tie someone, rob someone, start a run. */
  tieAt?: number; robAt?: number; runAt?: number;
  /** Until when nobody can tie them up, or rob them. */
  safeUntil?: number; robbedUntil?: number;
  /** Who robbed them, and until when that robber can't again. */
  robbedBy?: Record<string, number>;
  /** Gather spots they've picked, and when each is ready again. */
  picked?: Record<string, number>;
}

interface Run { id: string; citizenId: string; drop: string; from: Spot; startedAt: number; endsAt: number; tipAt: number | null }

/** The charges sb-crime's reports usually end in. Added to the Office unless the owner already has them. */
const CHARGES: Record<string, { label: string; fine: number; minutes: number }> = {
  contraband: { label: 'Possession of Non-Tradeable Goods', fine: knuts(30), minutes: 5 },
  trafficking: { label: 'Trading in Non-Tradeable Goods', fine: knuts(80), minutes: 10 },
  illicit_brewing: { label: 'Brewing illicit potions', fine: knuts(60), minutes: 10 },
  smuggling: { label: 'Smuggling', fine: knuts(70), minutes: 10 },
  unlawful_restraint: { label: 'Unlawfully binding a witch or wizard', fine: knuts(40), minutes: 5 },
  robbery: { label: 'Robbery', fine: knuts(90), minutes: 15 },
};

const TOOLS: Record<string, Omit<ItemDefinition, 'name'>> = {
  binding_rope: { label: 'Binding Rope', weight: 250, stack: true, usable: false, consume: false, category: 'tool', description: 'Charmed to knot itself. Good for one use.' },
  smuggler_crate: { label: 'Sealed Crate', weight: 2500, stack: false, usable: false, consume: false, category: 'misc', description: 'Nailed shut, no label. Someone is waiting for it.' },
};

export function parseCrimeConfig(raw: unknown): CrimeConfig {
  const r = crimeSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/**
 * sb-crime: the wrong side of wizarding law. Illicit ingredients and potions, fences who buy and
 * sell them, binding ropes and robbery, and smuggling runs. Adults only unless config says
 * otherwise. Everything is decided here on the server; sb-auror does the tying, keeps the crime
 * reports and knows what's contraband.
 */
export async function register(sb: SpellBoxServerApi, options: CrimeOptions = {}): Promise<Crime> {
  const log = sb.logger('sb-crime');
  const clock = options.clock ?? Date.now;
  const random = options.random ?? Math.random;
  const world = options.world ?? NO_WORLD;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms) as unknown as { unref?: () => void }; t.unref?.(); }));
  const config: CrimeConfig = options.config !== undefined || !options.resourceDir
    ? parseCrimeConfig(options.config ?? DEFAULTS)
    : loadConfig(options.resourceDir, 'crime', crimeSchema, DEFAULTS, (m) => log.info(m));
  const auror = (): SpellBoxAurorApi | undefined => { try { return options.auror?.(); } catch { return undefined; } };

  sb.i18n.register('sb-crime', locales);
  for (const [name, item] of Object.entries(TOOLS)) sb.items.define(name, item);
  for (const [name, g] of Object.entries(config.goods)) {
    sb.items.define(name, { label: g.label, weight: g.weight, stack: true, usable: g.drink, consume: g.drink, category: g.category, description: g.description || undefined });
  }
  for (const [id, r] of Object.entries(config.brewing.recipes)) {
    for (const item of [r.output, ...Object.keys(r.inputs)]) if (!sb.items.get(item)) log.warn(`config brewing.recipes.${id}: there's no item called ${item}, so it can't be brewed`);
  }

  await sb.database.migrate('sb-crime', crimeMigrations);
  const store = new CrimeStore(sb.database.db, clock);
  let places: Place[] = await store.places();
  const market = await store.market();

  /* ================================================================== little helpers */

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`crime.${key}`, vars);
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(tr(p, key, vars));
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'long', p.language());
  const itemLabel = (target: number | string, name: string) => sb.i18n.label(target, `core.item.${name}`, sb.items.get(name)?.label ?? name);
  const itemText = (target: number | string, name: string) => { const d = sb.items.get(name)?.description; return d ? sb.i18n.label(target, `core.item.${name}.description`, d) : ''; };
  const still = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;
  const live = (source: number) => sb.getPlayer(source);
  const slog = (action: string, target: string | null, detail: string, by: SpellBoxPlayer | undefined) => {
    try { getAdmin()?.log(action, target, detail, by ? fullName(by) : 'sb-crime'); } catch { /* sb-admin is optional */ }
  };
  const memory = (p: SpellBoxPlayer): Memory => ({ ...(p.metadata.get<Memory>('crime') ?? {}) });
  const remember = (p: SpellBoxPlayer, change: Partial<Memory>) => {
    const m = { ...memory(p), ...change };
    const now = clock();
    for (const bag of [m.robbedBy, m.picked]) if (bag) for (const [k, t] of Object.entries(bag)) if (t <= now) delete bag[k];
    p.metadata.set('crime', m);
  };
  const minutesLeft = (until: number) => Math.max(1, Math.ceil((until - clock()) / 60_000));

  const distance = (a: Spot, b: Spot) => ((a.area || 'Overland') !== (b.area || 'Overland') ? Infinity : Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  /** Within reach of a spot. A game that can't say where they are doesn't lock them out. */
  const atPlace = (p: SpellBoxPlayer, place: Place) => { const w = world.where(p.source); return !w || distance(w, place.spot) <= config.reach + SLACK; };
  const near = (a: SpellBoxPlayer, b: SpellBoxPlayer) => {
    const wa = world.where(a.source), wb = world.where(b.source);
    return !wa || !wb || distance(wa, wb) <= config.reach + SLACK;
  };
  const nearest = (p: SpellBoxPlayer, kind: PlaceKind): Place | undefined => {
    const w = world.where(p.source);
    if (!w) return undefined;
    return places.filter((x) => x.kind === kind).map((x) => ({ x, d: distance(w, x.spot) })).filter((x) => x.d <= config.reach + SLACK).sort((a, b) => a.d - b.d)[0]?.x;
  };
  const inSafeZone = (p: SpellBoxPlayer) => {
    const region = (world.where(p.source)?.region ?? '').toLowerCase();
    return !!region && config.safeZones.regions.some((r) => region.includes(r));
  };
  /** "HM_Honeydukes" and "RegionNameNorthCoast" read badly on a report. */
  const whereText = (p: SpellBoxPlayer) => {
    const w = world.where(p.source);
    const raw = w?.region || (w?.area && w.area !== 'Overland' ? w.area : '');
    return raw.replace(/^(HOG|HM|RegionName|Region)_?/i, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().slice(0, 80);
  };
  const positionOf = (p: SpellBoxPlayer) => { const w = world.where(p.source); return w ? { x: w.x, y: w.y, z: w.z } : null; };

  const allowed = (p: SpellBoxPlayer) => !config.adultsOnly || p.data.stage === 'graduate';
  const onDuty = (p: SpellBoxPlayer) => config.blockOnDuty && (auror()?.powers(p).length ?? 0) > 0;
  /** The reason this character can't take part, or null. */
  const barred = (p: SpellBoxPlayer): Fail | null => (!allowed(p) ? no(p, 'studentsNo') : onDuty(p) ? no(p, 'onDuty') : null);

  /* ================================================================== contraband */

  const goods = new Map<string, Good>(Object.entries(config.goods));
  /** Flags other resources added while running. */
  const extra = new Map<string, { severity: ContrabandSeverity; charge?: string }>();
  const chargeFor = (g: Good) => (g.severity === 3 && g.category === 'valuable' ? 'dark_artefact' : 'contraband');
  const flagAll = (): boolean => {
    const office = auror();
    if (!office) return false;
    try {
      for (const [id, c] of Object.entries(CHARGES)) office.addCharge(id, c);
      for (const [name, g] of Object.entries(config.goods)) office.contraband.flag(name, g.severity, { charge: chargeFor(g), source: 'sb-crime' });
      for (const [name, f] of extra) office.contraband.flag(name, f.severity, { charge: f.charge, source: 'sb-crime' });
      if (config.smuggling.enabled) office.contraband.flag(config.smuggling.item, 2, { charge: 'smuggling', source: 'sb-crime' });
      return true;
    } catch (e) { log.warn(`couldn't flag contraband with sb-auror: ${(e as Error).message}`); return false; }
  };

  /** A vague description for the report: what a witness would have seen. Never a name. */
  const describe = (p: SpellBoxPlayer) => {
    const lang = sb.i18n.default;
    const who = sb.i18n.t(lang, p.data.charinfo.gender === 'female' ? 'crime.desc.witch' : 'crime.desc.wizard');
    const hex = String(p.data.appearance?.presets?.hairColour ?? '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(hex)) return sb.i18n.t(lang, 'crime.desc.plain', { who });
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
    const light = (r + g + b) / 3;
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    const hair = spread < 28 ? (light < 70 ? 'dark' : light > 150 ? 'grey' : 'brown') : r > g * 1.45 && r > b * 1.6 ? 'red' : light > 150 ? 'fair' : light < 75 ? 'dark' : 'brown';
    return sb.i18n.t(lang, 'crime.desc.with', { who, hair: sb.i18n.t(lang, `crime.desc.hair.${hair}`) });
  };

  const reportCrime = (kind: string, p: SpellBoxPlayer, extraOpts: { notify?: boolean; marker?: boolean } = {}) => {
    const office = auror();
    if (!office) return;
    void office.report({
      kind, summary: sb.i18n.t(sb.i18n.default, `crime.report.${kind}`), where: whereText(p), position: positionOf(p), description: describe(p), source: 'sb-crime', ...extraOpts,
    }).catch((e) => log.error('filing a crime report', e));
  };

  /* ================================================================== drinking the stuff */

  for (const [name, g] of goods) {
    if (!g.drink) continue;
    sb.items.useable(name, (player) => {
      const p = live(player.source);
      if (!p) return false;
      if (!allowed(p)) { p.notify(tr(p, 'studentsNo'), 'error'); return false; }
      const key = `crime.drink.${name}`;
      const text = p.t(key);
      p.notify(text === key ? tr(p, 'drink.generic', { item: itemLabel(p.source, name) }) : text, 'info');
      const fx = config.brewing.effects[name];
      if (fx?.effect) { try { world.effect(p.source, fx.effect, fx.seconds); } catch { /* words only then */ } }
      return true;
    });
  }

  /* ================================================================== the fences */

  const fenceList = () => places.filter((p) => p.kind === 'fence');
  const dealing = (f: Place): boolean => {
    if (!config.fences.enabled) return false;
    const { from, to } = config.fences.hours;
    const hour = new Date(clock()).getHours();
    const inHours = from === to ? true : from < to ? hour >= from && hour < to : hour >= from || hour < to;
    if (!inHours) return false;
    const all = fenceList();
    const n = config.fences.openAtOnce;
    if (config.fences.rotateMinutes <= 0 || all.length <= n) return true;
    const turn = Math.floor(clock() / (config.fences.rotateMinutes * 60_000));
    const at = all.findIndex((x) => x.id === f.id);
    for (let k = 0; k < n; k++) if ((turn * n + k) % all.length === at) return true;
    return false;
  };

  const glutOf = (item: string) => {
    const m = market.get(item);
    return m ? Math.max(0, m.glut - ((clock() - m.at) / 3_600_000) * config.fences.recoverPerHour) : 0;
  };
  const share = (glut: number) => Math.max(config.fences.floor, 1 - config.fences.dropPerSale * glut);
  /** What a fence pays for `count` of these right now. Each one sold makes the next worth less. */
  const quote = (item: string, count: number) => {
    const value = goods.get(item)?.value ?? 0;
    let glut = glutOf(item), total = 0;
    for (let i = 0; i < count; i++) total += Math.floor(value * share(glut++));
    return total;
  };
  const wares = (): { item: string; price: number }[] => [
    ...[...goods].filter(([, g]) => g.sell > 0).map(([item, g]) => ({ item, price: g.sell })),
    ...Object.entries(config.fences.sells).filter(([item, price]) => price > 0 && !goods.get(item)?.sell).map(([item, price]) => ({ item, price })),
  ].filter((w) => !!sb.items.get(w.item));

  const fenceView = (p: SpellBoxPlayer, f: Place) => ({
    screen: 'fence' as const,
    fence: { id: f.id, label: f.label },
    purse: p.money.get('purse'),
    max: config.fences.maxPerDeal,
    language: p.language(),
    buys: [...goods].filter(([item, g]) => g.value > 0 && !!sb.items.get(item)).map(([item, g]) => ({
      item, label: itemLabel(p.source, item), description: itemText(p.source, item), category: sb.items.get(item)?.category ?? 'misc', severity: g.severity,
      have: p.items.count(item), price: quote(item, 1), full: g.value, pct: Math.round(share(glutOf(item)) * 100),
      // What 1, 2, 3... of them fetch together, since each one sold makes the next worth less.
      totals: Array.from({ length: Math.min(p.items.count(item), config.fences.maxPerDeal) }, (_, i) => quote(item, i + 1)),
    })).sort((a, b) => Number(b.have > 0) - Number(a.have > 0) || b.full - a.full),
    sells: wares().map((w) => ({
      item: w.item, label: itemLabel(p.source, w.item), description: itemText(p.source, w.item), category: sb.items.get(w.item)?.category ?? 'misc',
      severity: goods.get(w.item)?.severity ?? null, price: w.price, have: p.items.count(w.item),
    })).sort((a, b) => a.price - b.price),
  });

  const fenceFor = (p: SpellBoxPlayer, id: unknown): Place | Fail => {
    const stop = barred(p);
    if (stop) return stop;
    const f = fenceList().find((x) => x.id === id);
    if (!f) return no(p, 'fence.gone');
    if (!atPlace(p, f)) return no(p, 'tooFarSpot');
    if (!dealing(f)) return no(p, 'fence.closed');
    return f;
  };

  function sellToFence(p: SpellBoxPlayer, f: Place, item: string, count: number): Reply {
    const g = goods.get(item);
    if (!g || g.value <= 0) return no(p, 'fence.notWanted');
    if (!Number.isInteger(count) || count < 1 || count > config.fences.maxPerDeal) return no(p, 'fence.tooMany', { max: config.fences.maxPerDeal });
    if (p.items.count(item) < count) return no(p, 'fence.haveNone');
    const total = quote(item, count);
    if (total <= 0) return no(p, 'fence.notWanted');
    if (!p.items.remove(item, count)) return no(p, 'fence.haveNone');
    if (!p.money.add('purse', total, tr(p, 'fence.ledgerSold', { item: itemLabel(p.source, item), count }))) {
      p.items.add(item, count);
      return no(p, 'failed');
    }
    const now = clock();
    const glut = glutOf(item) + count;
    market.set(item, { glut, at: now });
    store.setGlut(item, glut, now).catch((e) => log.error('saving the market', e));
    slog('fence sold', fullName(p), `${count}x ${item} for ${formatCoins(total, 'short', 'en')} at ${f.id}`, p);
    sb.emit('crime:fenced', p, f.id, 'sold', item, count, total);
    if (random() < config.fences.reportChance) reportCrime('trafficking', p);
    return { ok: true, message: tr(p, 'fence.sold', { item: itemLabel(p.source, item), count, amount: coins(p, total) }) };
  }

  function buyFromFence(p: SpellBoxPlayer, f: Place, item: string, count: number): Reply {
    const w = wares().find((x) => x.item === item);
    if (!w) return no(p, 'fence.notStocked');
    if (!Number.isInteger(count) || count < 1 || count > config.fences.maxPerDeal) return no(p, 'fence.tooMany', { max: config.fences.maxPerDeal });
    const total = w.price * count;
    if (p.money.get('purse') < total) return no(p, 'fence.cantAfford', { amount: coins(p, total) });
    if (!p.money.remove('purse', total, tr(p, 'fence.ledgerBought', { item: itemLabel(p.source, item), count }))) return no(p, 'fence.cantAfford', { amount: coins(p, total) });
    if (!p.items.add(item, count)) {
      p.money.add('purse', total, tr(p, 'fence.ledgerRefund'));
      return no(p, 'noRoom');
    }
    slog('fence bought', fullName(p), `${count}x ${item} for ${formatCoins(total, 'short', 'en')} at ${f.id}`, p);
    sb.emit('crime:fenced', p, f.id, 'bought', item, count, total);
    if (goods.has(item) && random() < config.fences.reportChance) reportCrime('trafficking', p);
    return { ok: true, message: tr(p, 'fence.bought', { item: itemLabel(p.source, item), count, amount: coins(p, total) }) };
  }

  /* ================================================================== gathering and brewing */

  async function gather(p: SpellBoxPlayer, spot: Place): Promise<Result> {
    const stop = barred(p);
    if (stop) return stop;
    if (!config.gather.enabled) return no(p, 'off');
    const item = spot.item ?? '';
    if (!sb.items.get(item)) return no(p, 'gather.nothing');
    if (!atPlace(p, spot)) return no(p, 'tooFarSpot');
    const ready = memory(p).picked?.[spot.id] ?? 0;
    if (ready > clock()) return no(p, 'gather.picked', { minutes: minutesLeft(ready) });
    if (busy.has(p.source)) return no(p, 'busy');
    busy.add(p.source);
    try {
      if (config.gather.ms > 0 && !(await p.ui.progress(tr(p, 'gather.progress', { item: itemLabel(p.source, item) }), config.gather.ms))) return no(p, 'cancelled');
      if (!still(p) || !atPlace(p, spot)) return no(p, 'tooFarSpot');
      if ((memory(p).picked?.[spot.id] ?? 0) > clock()) return no(p, 'gather.picked', { minutes: minutesLeft(memory(p).picked![spot.id]!) });
      const count = config.gather.min + Math.floor(random() * (config.gather.max - config.gather.min + 1));
      if (!p.items.add(item, count)) return no(p, 'noRoom');
      remember(p, { picked: { ...(memory(p).picked ?? {}), [spot.id]: clock() + config.gather.cooldownSeconds * 1000 } });
      p.notify(tr(p, 'gather.got', { item: itemLabel(p.source, item), count }), 'success');
      return OK;
    } finally { busy.delete(p.source); }
  }

  /** Players in the middle of something that takes time (picking, tying, rummaging): one thing at a time. */
  const busy = new Set<number>();
  const brewing = new Map<number, { recipe: string; still: string; endsAt: number }>();

  const brewView = (p: SpellBoxPlayer, s: Place) => {
    const now = brewing.get(p.source);
    return {
      screen: 'brew' as const,
      still: { id: s.id, label: s.label },
      language: p.language(),
      brewing: now ? { recipe: now.recipe, msLeft: Math.max(0, now.endsAt - clock()) } : null,
      recipes: Object.entries(config.brewing.recipes).filter(([, r]) => !!sb.items.get(r.output)).map(([id, r]) => ({
        id, label: itemLabel(p.source, r.output), description: itemText(p.source, r.output), count: r.count, seconds: r.seconds,
        risk: Math.round(r.failChance * 100), severity: goods.get(r.output)?.severity ?? null, category: sb.items.get(r.output)?.category ?? 'potion',
        inputs: Object.entries(r.inputs).map(([item, need]) => ({ item, label: itemLabel(p.source, item), need, have: p.items.count(item) })),
      })),
    };
  };

  const stillFor = (p: SpellBoxPlayer, id: unknown): Place | Fail => {
    const stop = barred(p);
    if (stop) return stop;
    if (!config.brewing.enabled) return no(p, 'off');
    const s = places.find((x) => x.kind === 'still' && x.id === id);
    if (!s) return no(p, 'brew.gone');
    if (!atPlace(p, s)) return no(p, 'tooFarSpot');
    return s;
  };

  function brew(p: SpellBoxPlayer, s: Place, recipeId: string): Reply {
    const r = config.brewing.recipes[recipeId];
    if (!r || !sb.items.get(r.output)) return no(p, 'brew.noRecipe');
    if (brewing.has(p.source) || busy.has(p.source)) return no(p, 'busy');
    const short = Object.entries(r.inputs).find(([item, need]) => p.items.count(item) < need);
    if (short) return no(p, 'brew.missing', { item: itemLabel(p.source, short[0]) });
    const job = { recipe: recipeId, still: s.id, endsAt: clock() + r.seconds * 1000 };
    brewing.set(p.source, job);
    const source = p.source, citizenId = p.citizenId;
    void wait(r.seconds * 1000).then(() => {
      if (brewing.get(source) !== job) return; // cancelled, or they left
      brewing.delete(source);
      const now = live(source);
      if (!now || now.citizenId !== citizenId) return;
      const done = (ok: boolean, text: string) => now.push('crime:brewed', { ok, message: text, view: brewView(now, s) });
      if (!atPlace(now, s)) return done(false, tr(now, 'brew.walkedOff'));
      if (Object.entries(r.inputs).some(([item, need]) => now.items.count(item) < need)) return done(false, tr(now, 'brew.missingNow'));
      for (const [item, need] of Object.entries(r.inputs)) now.items.remove(item, need);
      const label = itemLabel(now.source, r.output);
      if (random() < r.failChance) {
        slog('brew ruined', fullName(now), recipeId, now);
        sb.emit('crime:brewed', now, recipeId, false);
        return done(false, tr(now, 'brew.ruined', { item: label }));
      }
      if (!now.items.add(r.output, r.count)) {
        for (const [item, need] of Object.entries(r.inputs)) now.items.add(item, need);
        return done(false, tr(now, 'noRoom'));
      }
      slog('brewed', fullName(now), `${r.count}x ${r.output}`, now);
      sb.emit('crime:brewed', now, recipeId, true);
      if (random() < config.brewing.reportChance) reportCrime('brewing', now);
      done(true, tr(now, 'brew.done', { item: label, count: r.count }));
    }).catch((e) => log.error('brewing', e));
    return { ok: true, view: brewView(p, s) };
  }

  /* ================================================================== binding ropes */

  const yielded = new Map<string, number>();
  const robbing = new Set<string>();
  const ropeItem = config.restraint.item;
  const roped = (t: SpellBoxPlayer) => auror()?.restraint(t)?.kind === 'rope';

  /** Why `by` can't tie `target` right now, or null. */
  const cantTie = (by: SpellBoxPlayer, target: SpellBoxPlayer): Fail | null => {
    const office = auror();
    if (!config.restraint.enabled || !office) return no(by, 'off');
    const stop = barred(by);
    if (stop) return stop;
    if (target.citizenId === by.citizenId) return no(by, 'notYourself');
    if (!allowed(target)) return no(by, 'tie.student', { name: first(target) });
    if (!near(by, target)) return no(by, 'tooFar', { name: first(target) });
    if (inSafeZone(by) || inSafeZone(target)) return no(by, 'safeZone');
    if (office.isRestrained(by)) return no(by, 'tie.youBound');
    if (office.isRestrained(target) || office.custody(target.citizenId)) return no(by, 'tie.already', { name: first(target) });
    if (by.items.count(ropeItem) < 1) return no(by, 'tie.noRope');
    const mine = memory(by).tieAt ?? 0;
    if (mine > clock()) return no(by, 'tie.tooSoon', { minutes: minutesLeft(mine) });
    if ((memory(target).safeUntil ?? 0) > clock()) return no(by, 'tie.leaveThem', { name: first(target) });
    return null;
  };

  async function tie(by: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result> {
    const refused = cantTie(by, target);
    if (refused) return refused;
    if (busy.has(by.source)) return no(by, 'busy');
    busy.add(by.source);
    try {
      const helpless = world.helpless(target.source) || (yielded.get(target.citizenId) ?? 0) > clock();
      if (!helpless && !config.restraint.allowForce) {
        // Nobody gets tied up out of the blue: they're asked, and silence is a no.
        by.notify(tr(by, 'tie.asking', { name: first(target) }));
        const answer = await Promise.race([
          target.ui.menu(tr(target, 'tie.askTitle'), [
            { label: tr(target, 'tie.askYes'), description: tr(target, 'tie.askYesHint', { minutes: Math.ceil(config.restraint.maxSeconds / 60) }), value: 'yes' },
            { label: tr(target, 'tie.askNo'), value: 'no' },
          ], tr(target, 'tie.askSub')),
          wait(config.restraint.consentSeconds * 1000).then(() => null),
        ]);
        if (answer !== 'yes') return no(by, 'tie.refused', { name: first(target) });
        if (!still(by) || !still(target)) return no(by, 'gone', { name: first(target) });
      }
      if (config.restraint.tieMs > 0 && !(await by.ui.progress(tr(by, 'tie.progress'), config.restraint.tieMs))) return no(by, 'cancelled');
      if (!still(by) || !still(target)) return no(by, 'gone', { name: first(target) });
      const again = cantTie(by, target);
      if (again) return again;
      if (!by.items.remove(ropeItem, 1)) return no(by, 'tie.noRope');
      const r = await auror()!.restrain(target, undefined, { kind: 'rope', maxSeconds: config.restraint.maxSeconds, label: fullName(by), quiet: true });
      if (!r.ok) { by.items.add(ropeItem, 1); return r; }
      yielded.delete(target.citizenId);
      remember(by, { tieAt: clock() + config.restraint.cooldownSeconds * 1000 });
      target.notify(tr(target, 'tie.you', { minutes: Math.ceil(config.restraint.maxSeconds / 60) }), 'error');
      by.notify(tr(by, 'tie.done', { name: first(target) }), 'success');
      // Someone who agreed to it isn't a crime scene.
      if (helpless || config.restraint.allowForce) reportCrime('restraint', by);
      return OK;
    } finally { busy.delete(by.source); }
  }

  async function untie(by: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result> {
    const office = auror();
    if (!office) return no(by, 'off');
    if (!roped(target)) return no(by, 'untie.notRoped', { name: first(target) });
    if (!near(by, target)) return no(by, 'tooFar', { name: first(target) });
    if (office.isRestrained(by)) return no(by, 'tie.youBound');
    if (busy.has(by.source)) return no(by, 'busy');
    busy.add(by.source);
    try {
      if (config.restraint.untieMs > 0 && !(await by.ui.progress(tr(by, 'untie.progress'), config.restraint.untieMs))) return no(by, 'cancelled');
      if (!still(by) || !still(target) || !near(by, target)) return no(by, 'tooFar', { name: first(target) });
      if (!roped(target)) return no(by, 'untie.notRoped', { name: first(target) });
      const r = office.release(target, undefined, 'released');
      if (!r.ok) return r;
      by.notify(tr(by, 'untie.done', { name: first(target) }), 'success');
      slog('cut loose', fullName(target), '', by);
      return OK;
    } finally { busy.delete(by.source); }
  }

  // However the rope came off, they get a breather before anyone can tie them again.
  sb.on('auror:released', (target: SpellBoxPlayer) => {
    const t = target?.source !== undefined ? live(target.source) : undefined;
    if (t && config.restraint.protectMinutes > 0) remember(t, { safeUntil: clock() + config.restraint.protectMinutes * 60_000 });
  });

  /* ================================================================== robbery */

  const takeable = (name: string) => {
    const d = sb.items.get(name);
    return !!d && !d.gear && !config.robbery.protectedItems.includes(name) && !config.robbery.protectedCategories.includes(d.category ?? 'misc') && name !== config.smuggling.item;
  };

  const cantRob = (by: SpellBoxPlayer, target: SpellBoxPlayer): Fail | null => {
    if (!config.robbery.enabled || !auror()) return no(by, 'off');
    const stop = barred(by);
    if (stop) return stop;
    if (target.citizenId === by.citizenId) return no(by, 'notYourself');
    if (!roped(target)) return no(by, 'rob.notRoped', { name: first(target) });
    if (!near(by, target)) return no(by, 'tooFar', { name: first(target) });
    if (inSafeZone(by) || inSafeZone(target)) return no(by, 'safeZone');
    return null;
  };

  async function rob(by: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result> {
    const refused = cantRob(by, target);
    if (refused) return refused;
    const mine = memory(by).robAt ?? 0;
    if (mine > clock()) return no(by, 'rob.tooSoon', { minutes: minutesLeft(mine) });
    const theirs = memory(target);
    if ((theirs.robbedUntil ?? 0) > clock() || (theirs.robbedBy?.[by.citizenId] ?? 0) > clock()) return no(by, 'rob.picked', { name: first(target) });
    if (robbing.has(target.citizenId) || busy.has(by.source)) return no(by, 'busy');
    robbing.add(target.citizenId);
    busy.add(by.source);
    const taken = { coin: 0, items: [] as { name: string; count: number }[] };
    try {
      target.notify(tr(target, 'rob.you'), 'error');
      if (config.robbery.ms > 0 && !(await by.ui.progress(tr(by, 'rob.progress'), config.robbery.ms))) return no(by, 'cancelled');
      const begun = () => {
        if (taken.coin || taken.items.length) return;
        // From the first thing taken it counts as a robbery, whatever else they leave behind.
        remember(by, { robAt: clock() + config.robbery.cooldownMinutes * 60_000 });
        const t = memory(target);
        remember(target, { robbedUntil: clock() + config.robbery.victimCooldownMinutes * 60_000, robbedBy: { ...(t.robbedBy ?? {}), [by.citizenId]: clock() + config.robbery.pairCooldownHours * 3_600_000 } });
        reportCrime('robbery', by);
      };
      for (let round = 0; round <= config.robbery.maxItems + 1; round++) {
        if (!still(by) || !still(target)) break;
        const again = cantRob(by, target);
        if (again) { if (!taken.coin && !taken.items.length) return again; break; }
        const purse = target.money.get('purse');
        const cap = taken.coin ? 0 : Math.min(config.robbery.maxCoin, Math.floor(purse * config.robbery.maxCoinShare));
        const left = config.robbery.maxItems - taken.items.length;
        const rows: MenuItem[] = [];
        if (cap > 0) rows.push({ label: tr(by, 'rob.coin', { amount: coins(by, cap) }), description: tr(by, 'rob.coinHint'), value: 'coin' });
        if (left > 0) {
          for (const s of target.items.list().slice().sort((a, b) => a.slot - b.slot)) {
            if (takeable(s.name)) rows.push({ label: `${itemLabel(by.source, s.name)}${s.count > 1 ? ` ×${s.count}` : ''}`, value: String(s.slot) });
          }
        }
        if (!rows.length) { if (!taken.coin && !taken.items.length) by.notify(tr(by, 'rob.nothing', { name: first(target) })); break; }
        rows.push({ label: tr(by, 'rob.leave'), value: 'done' });
        const pick = await by.ui.menu(tr(by, 'rob.title', { name: first(target) }), rows, tr(by, 'rob.sub', { count: Math.max(0, left) }));
        if (!pick || pick === 'done') break;
        if (!still(by) || !still(target) || cantRob(by, target)) break;
        if (pick === 'coin') {
          if (taken.coin) continue;
          const amount = Math.min(config.robbery.maxCoin, Math.floor(target.money.get('purse') * config.robbery.maxCoinShare));
          if (amount <= 0 || !target.money.remove('purse', amount, tr(target, 'rob.ledgerLost'))) continue;
          if (!by.money.add('purse', amount, tr(by, 'rob.ledgerGot'))) { target.money.add('purse', amount, tr(target, 'rob.ledgerBack')); continue; }
          begun();
          taken.coin = amount;
          by.notify(tr(by, 'rob.tookCoin', { amount: coins(by, amount) }), 'success');
        } else {
          if (left <= 0) continue;
          const slot = target.items.at(Number(pick));
          if (!slot || !takeable(slot.name)) { by.notify(tr(by, 'rob.gone'), 'error'); continue; }
          const got = target.items.take(slot.slot);
          if (!got) continue;
          if (by.items.put({ name: got.name, count: got.count, metadata: got.metadata }) === null) {
            target.items.put({ name: got.name, count: got.count, metadata: got.metadata }, got.slot);
            by.notify(tr(by, 'noRoom'), 'error');
            continue;
          }
          begun();
          taken.items.push({ name: got.name, count: got.count });
          by.notify(tr(by, 'rob.tookItem', { item: itemLabel(by.source, got.name), count: got.count }), 'success');
        }
      }
    } finally {
      robbing.delete(target.citizenId);
      busy.delete(by.source);
    }
    if (taken.coin || taken.items.length) {
      const lost = [taken.coin ? formatCoins(taken.coin, 'short', 'en') : '', ...taken.items.map((i) => `${i.count}x ${i.name}`)].filter(Boolean).join(', ');
      slog('robbery', fullName(target), lost, by);
      if (still(target)) {
        const what = [taken.coin ? coins(target, taken.coin) : '', ...taken.items.map((i) => `${itemLabel(target.source, i.name)}${i.count > 1 ? ` ×${i.count}` : ''}`)].filter(Boolean).join(', ');
        target.notify(tr(target, 'rob.lost', { what }), 'error');
      }
      sb.emit('crime:robbed', by, target, taken);
    }
    return OK;
  }

  /* ================================================================== smuggling */

  const runs = new Map<string, Run>();
  const crate = config.smuggling.item;
  const drops = () => places.filter((p) => p.kind === 'drop');
  const crateSlot = (p: SpellBoxPlayer, run: Run) => p.items.list().find((s) => s.name === crate && s.metadata?.run === run.id);
  const marker = (p: SpellBoxPlayer, drop: Place | null, seconds = 0) => p.push('crime:marker', drop
    ? { key: 'sb-crime:run', x: drop.spot.x, y: drop.spot.y, z: drop.spot.z, label: tr(p, 'run.marker', { place: drop.label }), seconds }
    : { key: 'sb-crime:run', clear: true });

  const endRun = (p: SpellBoxPlayer | undefined, run: Run, outcome: 'delivered' | 'late' | 'lost', pay = 0) => {
    runs.delete(run.citizenId);
    if (!p) return;
    p.ui.track('crime:run', null);
    marker(p, null);
    if (outcome !== 'delivered') {
      const slot = crateSlot(p, run);
      if (slot) p.items.take(slot.slot);
      p.notify(tr(p, outcome === 'late' ? 'run.late' : 'run.lost'), 'error');
    }
    slog(`smuggling ${outcome}`, fullName(p), pay ? formatCoins(pay, 'short', 'en') : '', p);
    sb.emit('crime:smuggled', p, outcome, pay);
  };

  function startRun(p: SpellBoxPlayer, f: Place): Result {
    const stop = barred(p);
    if (stop) return stop;
    if (!config.smuggling.enabled) return no(p, 'off');
    if (!atPlace(p, f)) return no(p, 'tooFarSpot');
    if (!dealing(f)) return no(p, 'fence.closed');
    if (runs.has(p.citizenId)) return no(p, 'run.already');
    const next = memory(p).runAt ?? 0;
    if (next > clock()) return no(p, 'run.tooSoon', { minutes: minutesLeft(next) });
    const far = drops().filter((d) => distance(d.spot, f.spot) >= config.smuggling.minDistance);
    if (!far.length) return no(p, 'run.noDrops');
    const drop = far[Math.floor(random() * far.length)] ?? far[0]!;
    const now = clock();
    const run: Run = {
      id: `${p.citizenId}:${now.toString(36)}`, citizenId: p.citizenId, drop: drop.id, from: { ...f.spot }, startedAt: now,
      endsAt: now + config.smuggling.minutes * 60_000, tipAt: now + config.smuggling.tipDelaySeconds * 1000,
    };
    if (!p.items.add(crate, 1, { run: run.id })) return no(p, 'noRoom');
    runs.set(p.citizenId, run);
    remember(p, { runAt: now + config.smuggling.cooldownMinutes * 60_000 });
    p.ui.track('crime:run', { title: tr(p, 'run.track'), detail: drop.label, icon: 'box', endsInMs: run.endsAt - now });
    marker(p, drop, config.smuggling.minutes * 60);
    p.notify(tr(p, 'run.started', { place: drop.label, minutes: config.smuggling.minutes }), 'info');
    slog('smuggling started', fullName(p), `to ${drop.id}`, p);
    return OK;
  }

  function deliver(p: SpellBoxPlayer, drop: Place): Result {
    const run = runs.get(p.citizenId);
    if (!run) return no(p, 'run.none');
    if (run.drop !== drop.id) return no(p, 'run.wrongDrop');
    if (!atPlace(p, drop)) return no(p, 'tooFarSpot');
    if (clock() > run.endsAt) { endRun(p, run, 'late'); return no(p, 'run.late'); }
    const slot = crateSlot(p, run);
    if (!slot) { endRun(p, run, 'lost'); return no(p, 'run.lost'); }
    if (!p.items.take(slot.slot)) return no(p, 'failed');
    const metres = Number.isFinite(distance(run.from, drop.spot)) ? distance(run.from, drop.spot) / 100 : 0;
    const pay = Math.min(config.smuggling.maxPay, config.smuggling.pay + Math.floor(metres / 100) * config.smuggling.payPer100m);
    p.money.add('purse', pay, tr(p, 'run.ledger'));
    endRun(p, run, 'delivered', pay);
    p.notify(tr(p, 'run.paid', { amount: coins(p, pay) }), 'success');
    return OK;
  }

  async function tick() {
    const now = clock();
    for (const run of [...runs.values()]) {
      const p = sb.getPlayerByCitizenId(run.citizenId);
      if (!p) { runs.delete(run.citizenId); continue; }
      if (now > run.endsAt) { endRun(p, run, 'late'); continue; }
      if (!crateSlot(p, run)) { endRun(p, run, 'lost'); continue; }
      if (run.tipAt !== null && now >= run.tipAt) {
        run.tipAt = null;
        // Somebody always talks. Whether the Aurors hear in time is another matter.
        if (random() < config.smuggling.tipChance) reportCrime('smuggling', p, { notify: true, marker: true });
      }
    }
    for (const [cid, until] of yielded) if (until <= now) yielded.delete(cid);
  }
  sb.every(5000, () => { tick().catch((e) => log.error('smuggling clock', e)); });

  /* ================================================================== players coming and going */

  sb.on('player:loaded', (p: SpellBoxPlayer) => {
    // A crate with no run behind it (they left, or the server restarted) is just a box: it goes.
    for (const s of p.items.list()) if (s.name === crate && !runs.has(p.citizenId)) p.items.take(s.slot);
  });
  sb.on('player:unloaded', (citizenId: string, source: number) => {
    runs.delete(citizenId);
    yielded.delete(citizenId);
    robbing.delete(citizenId);
    brewing.delete(source);
    busy.delete(source);
  });

  /* ================================================================== the 3rd eye */

  const say = (p: SpellBoxPlayer, r: Result | Reply) => { if (!r.ok) p.notify(r.reason, 'error'); };
  const openFence = (p: SpellBoxPlayer, f: Place) => { const ok = fenceFor(p, f.id); if ('ok' in ok) return say(p, ok); p.push('crime:open', fenceView(p, f)); };
  const openStill = (p: SpellBoxPlayer, s: Place) => { const ok = stillFor(p, s.id); if ('ok' in ok) return say(p, ok); p.push('crime:open', brewView(p, s)); };
  const pair = (ctx: { player: SpellBoxPlayer; target: SpellBoxPlayer | null }) => {
    const by = live(ctx.player.source);
    const target = ctx.target ? live(ctx.target.source) : undefined;
    return by && target ? { by, target } : null;
  };

  const playerOptions: EyeOption[] = [
    { name: 'tie', label: 'crime.eye.tie', icon: 'link', order: 40, distance: config.reach,
      canInteract: (ctx) => { const x = pair(ctx); return !!x && config.restraint.enabled && !!auror() && allowed(x.by) && allowed(x.target) && !onDuty(x.by) && x.by.items.count(ropeItem) > 0 && !auror()!.isRestrained(x.target); },
      disabled: (ctx) => { const x = pair(ctx); return !x ? null : inSafeZone(x.by) || inSafeZone(x.target) ? 'crime.safeZone' : (memory(x.by).tieAt ?? 0) > clock() ? 'crime.eye.wait' : (memory(x.target).safeUntil ?? 0) > clock() ? 'crime.eye.leaveThem' : null; },
      onSelect: async (ctx) => { const x = pair(ctx); if (x) say(x.by, await tie(x.by, x.target)); } },
    { name: 'untie', label: 'crime.eye.untie', icon: 'hand', order: 41, distance: config.reach,
      canInteract: (ctx) => { const x = pair(ctx); return !!x && roped(x.target) && !(auror()?.can(x.by, 'restrain')); },
      onSelect: async (ctx) => { const x = pair(ctx); if (x) say(x.by, await untie(x.by, x.target)); } },
    { name: 'rob', label: 'crime.eye.rob', icon: 'satchel', order: 42, distance: config.reach,
      canInteract: (ctx) => { const x = pair(ctx); return !!x && config.robbery.enabled && allowed(x.by) && !onDuty(x.by) && roped(x.target); },
      disabled: (ctx) => { const x = pair(ctx); if (!x) return null; const t = memory(x.target); return inSafeZone(x.by) ? 'crime.safeZone' : (memory(x.by).robAt ?? 0) > clock() ? 'crime.eye.wait' : (t.robbedUntil ?? 0) > clock() || (t.robbedBy?.[x.by.citizenId] ?? 0) > clock() ? 'crime.eye.picked' : null; },
      onSelect: async (ctx) => { const x = pair(ctx); if (x) say(x.by, await rob(x.by, x.target)); } },
  ];

  const zoneOptions = (place: Place): EyeOption[] => {
    const me = (ctx: { player: SpellBoxPlayer }) => live(ctx.player.source);
    const d = config.reach + SLACK;
    if (place.kind === 'fence') return [
      { name: 'deal', label: 'crime.eye.deal', icon: 'coins', order: 1, distance: d,
        canInteract: (ctx) => { const p = me(ctx); return !!p && config.fences.enabled && allowed(p); },
        disabled: (ctx) => { const p = me(ctx); return p && onDuty(p) ? 'crime.onDuty' : dealing(place) ? null : 'crime.fence.closed'; },
        onSelect: (ctx) => { const p = me(ctx); if (p) openFence(p, place); } },
      { name: 'run', label: 'crime.eye.run', icon: 'box', order: 2, distance: d,
        canInteract: (ctx) => { const p = me(ctx); return !!p && config.smuggling.enabled && allowed(p) && !runs.has(p.citizenId) && drops().length > 0; },
        disabled: (ctx) => { const p = me(ctx); return !p ? null : onDuty(p) ? 'crime.onDuty' : !dealing(place) ? 'crime.fence.closed' : (memory(p).runAt ?? 0) > clock() ? 'crime.eye.wait' : null; },
        onSelect: (ctx) => { const p = me(ctx); if (p) say(p, startRun(p, place)); } },
    ];
    if (place.kind === 'still') return [
      { name: 'brew', label: 'crime.eye.brew', icon: 'potion', order: 1, distance: d,
        canInteract: (ctx) => { const p = me(ctx); return !!p && config.brewing.enabled && allowed(p); },
        disabled: (ctx) => { const p = me(ctx); return p && onDuty(p) ? 'crime.onDuty' : null; },
        onSelect: (ctx) => { const p = me(ctx); if (p) openStill(p, place); } },
    ];
    if (place.kind === 'gather') return [
      { name: 'gather', label: 'crime.eye.gather', icon: 'ingredient', order: 1, distance: d,
        canInteract: (ctx) => { const p = me(ctx); return !!p && config.gather.enabled && allowed(p); },
        disabled: (ctx) => { const p = me(ctx); return !p ? null : onDuty(p) ? 'crime.onDuty' : (memory(p).picked?.[place.id] ?? 0) > clock() ? 'crime.eye.pickedClean' : null; },
        onSelect: async (ctx) => { const p = me(ctx); if (p) say(p, await gather(p, place)); } },
    ];
    return [
      { name: 'deliver', label: 'crime.eye.deliver', icon: 'box', order: 1, distance: d,
        canInteract: (ctx) => { const p = me(ctx); return !!p && runs.get(p.citizenId)?.drop === place.id; },
        onSelect: (ctx) => { const p = me(ctx); if (p) say(p, deliver(p, place)); } },
    ];
  };

  let eyeAt: SpellBoxThirdEyeApi | undefined;
  const eyeZone = (eye: SpellBoxThirdEyeApi, place: Place) => {
    const area = place.spot.area && place.spot.area !== 'Overland' ? { areaId: place.spot.area } : {};
    eye.addSphereZone({ center: { x: place.spot.x, y: place.spot.y, z: place.spot.z }, radius: config.reach, ...area }, zoneOptions(place), { resource: 'sb-crime', id: `sb-crime:${place.id}` });
  };
  const hookEye = (): boolean => {
    let eye: SpellBoxThirdEyeApi | undefined;
    try { eye = options.eye?.(); } catch { eye = undefined; }
    if (!eye) { eyeAt = undefined; return false; }
    try {
      // The eye forgets everything when it restarts, so check ours are still on it.
      const ours = eye.list().filter((r) => r.resource === 'sb-crime').length;
      if (eye === eyeAt && ours === places.length + 1) return true;
      eye.removeResource('sb-crime');
      eye.addGlobalPlayer(playerOptions, { resource: 'sb-crime', id: 'sb-crime:player' });
      for (const place of places) eyeZone(eye, place);
      eyeAt = eye;
      return true;
    } catch (e) {
      log.error('putting sb-crime on the 3rd eye failed', e);
      return false;
    }
  };
  const reEye = () => { eyeAt = undefined; hookEye(); };
  hookEye();
  let flagged = flagAll();
  sb.every(10_000, () => {
    hookEye();
    // sb-auror may start after us, or restart: its flags don't survive that.
    const office = auror();
    if (!office) { flagged = false; return; }
    const sample = Object.keys(config.goods)[0];
    if (!flagged || (sample && !office.contraband.get(sample))) flagged = flagAll();
  });

  /* ================================================================== callbacks (the two screens) */

  const input = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const callback = (name: string, fn: (p: SpellBoxPlayer, i: Record<string, unknown>) => unknown, perSecond = 3) =>
    sb.callbacks.register(`sb-crime:${name}`, (p, i) => fn(p, input(i)), { perSecond });

  callback('fence', (p, i) => { const f = fenceFor(p, i.fence); return 'ok' in f ? f : { ok: true, view: fenceView(p, f) }; });
  callback('fenceSell', (p, i) => {
    const f = fenceFor(p, i.fence);
    if ('ok' in f) return f;
    return { ...sellToFence(p, f, String(i.item ?? ''), Number(i.count)), view: fenceView(p, f) };
  }, 2);
  callback('fenceBuy', (p, i) => {
    const f = fenceFor(p, i.fence);
    if ('ok' in f) return f;
    return { ...buyFromFence(p, f, String(i.item ?? ''), Number(i.count)), view: fenceView(p, f) };
  }, 2);
  callback('still', (p, i) => { const s = stillFor(p, i.still); return 'ok' in s ? s : { ok: true, view: brewView(p, s) }; });
  callback('brew', (p, i) => { const s = stillFor(p, i.still); return 'ok' in s ? s : brew(p, s, String(i.recipe ?? '')); }, 2);
  callback('brewCancel', (p) => { brewing.delete(p.source); return { ok: true }; }, 2);

  /* ================================================================== commands */

  const chat = (source: number, text: string) => sb.sendChat(source, text);
  const other = (p: SpellBoxPlayer, id: string | undefined) => {
    const t = sb.findPlayer(id);
    if (!t) p.notify(tr(p, 'nobody'), 'error');
    return t;
  };
  const here = (p: SpellBoxPlayer, kind: PlaceKind) => { const x = nearest(p, kind); if (!x) p.notify(tr(p, 'nothingHere'), 'error'); return x; };

  sb.commands.register('tie', { help: 'crime.help.tie' }, async (p, a) => { const t = other(p!, a[0]); if (t) say(p!, await tie(p!, t)); });
  sb.commands.register('untie', { help: 'crime.help.untie' }, async (p, a) => { const t = other(p!, a[0]); if (t) say(p!, await untie(p!, t)); });
  sb.commands.register('rob', { help: 'crime.help.rob' }, async (p, a) => { const t = other(p!, a[0]); if (t) say(p!, await rob(p!, t)); });
  const giveUp = (p: SpellBoxPlayer): Result => {
    if (!config.restraint.enabled || !allowed(p)) return no(p, allowed(p) ? 'off' : 'studentsNo');
    if ((yielded.get(p.citizenId) ?? 0) > clock()) { yielded.delete(p.citizenId); p.notify(tr(p, 'yield.off')); return OK; }
    yielded.set(p.citizenId, clock() + config.restraint.yieldSeconds * 1000);
    p.notify(tr(p, 'yield.on', { minutes: Math.ceil(config.restraint.yieldSeconds / 60) }));
    return OK;
  };
  sb.commands.register('yield', { help: 'crime.help.yield' }, (p) => say(p!, giveUp(p!)));
  callback('yield', (p) => giveUp(p), 1);
  // What the client needs to set itself up: the key, and whether this character takes part at all.
  callback('hello', (p) => ({ ok: true, key: config.restraint.enabled && allowed(p) ? config.restraint.yieldKey : '' }), 2);
  sb.commands.register('fence', { help: 'crime.help.fence' }, (p) => { const f = here(p!, 'fence'); if (f) openFence(p!, f); });
  sb.commands.register('brew', { help: 'crime.help.brew' }, (p) => { const s = here(p!, 'still'); if (s) openStill(p!, s); });
  sb.commands.register('gather', { help: 'crime.help.gather' }, async (p) => { const g = here(p!, 'gather'); if (g) say(p!, await gather(p!, g)); });
  sb.commands.register('smuggle', { help: 'crime.help.smuggle' }, (p) => {
    const drop = nearest(p!, 'drop');
    if (drop && runs.has(p!.citizenId)) return say(p!, deliver(p!, drop));
    const f = here(p!, 'fence');
    if (f) say(p!, startRun(p!, f));
  });

  // Staff: putting the places down. Nothing exists until they do.
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const USAGE = '/crimeplace fence <id> [label] | still <id> [label] | gather <id> <item> | drop <id> [label] | remove <id> | list | market';
  sb.commands.register('crimeplace', { help: USAGE, permission: 'admin.crime' }, async (p, args, source) => {
    const sub = (args[0] ?? 'list').toLowerCase();
    if (sub === 'list') {
      if (!places.length) return chat(source, 'Nothing placed yet. Stand where you want one: /crimeplace fence <id>, still <id>, gather <id> <item> or drop <id>.');
      for (const x of places) chat(source, `${x.kind} ${x.id}: ${x.label}${x.item ? ` [${x.item}]` : ''}${x.kind === 'fence' ? (dealing(x) ? ' (dealing)' : ' (closed)') : ''} (${Math.round(x.spot.x)}, ${Math.round(x.spot.y)}, ${Math.round(x.spot.z)}, ${x.spot.area})`);
      return;
    }
    if (sub === 'market') {
      for (const [item, g] of goods) if (g.value > 0) chat(source, `${item}: ${formatCoins(quote(item, 1), 'short', 'en')} of ${formatCoins(g.value, 'short', 'en')} (${Math.round(share(glutOf(item)) * 100)}%)`);
      return;
    }
    if (sub === 'remove') {
      const id = slug(args[1] ?? '');
      const ok = await store.removePlace(id);
      places = await store.places();
      reEye();
      return chat(source, ok ? `Removed ${id}.` : `There's nothing called ${id}. Try /crimeplace list.`);
    }
    if (!['fence', 'still', 'gather', 'drop'].includes(sub)) return chat(source, USAGE);
    if (!p) return chat(source, 'Stand where you want it, in game.');
    const spot = world.where(p.source);
    if (!spot) return chat(source, "Couldn't read where you're standing. Try again in a moment.");
    const kind = sub as PlaceKind;
    const id = slug(args[1] ?? '');
    if (!id) return chat(source, `Give it an id: /crimeplace ${kind} ${kind === 'gather' ? 'marsh-1 billywig_stings' : 'knockturn-1'}`);
    const taken = places.find((x) => x.id === id);
    if (taken && taken.kind !== kind) return chat(source, `${id} is already a ${taken.kind}. Remove it first, or pick another id.`);
    let item: string | null = null;
    let label = args.slice(2).join(' ').trim();
    if (kind === 'gather') {
      item = (args[2] ?? '').toLowerCase();
      if (!NAME.test(item) || !sb.items.get(item)) return chat(source, `There's no item called ${item || '?'}. Raw goods: ${[...goods].filter(([, g]) => g.category === 'ingredient').map(([n]) => n).join(', ')}`);
      label = args.slice(3).join(' ').trim() || sb.items.get(item)!.label;
    }
    label = label || { fence: 'A quiet word', still: 'Hidden cauldron', gather: '', drop: 'Drop point' }[kind] || id;
    await store.setPlace({ id, kind, label: label.slice(0, 64), item, spot: { area: spot.area || 'Overland', x: spot.x, y: spot.y, z: spot.z } }, fullName(p));
    places = await store.places();
    reEye();
    slog('crime place', null, `${kind} ${id}`, p);
    chat(source, `Saved ${kind} "${label}" where you're standing.${kind === 'drop' && drops().length < 2 ? ' Smuggling runs want a drop point well away from each fence.' : ''}`);
  });

  /* ================================================================== the export */

  const api: SpellBoxCrimeApi = {
    allowed: (p) => allowed(p) && !onDuty(p),
    inSafeZone: (p) => inSafeZone(p),
    flag: (item, severity, opts) => {
      const name = String(item ?? '');
      const def = sb.items.get(name);
      if (!def) return false;
      const sev = Math.min(3, Math.max(1, Math.round(Number(severity) || 1))) as ContrabandSeverity;
      extra.set(name, { severity: sev, charge: opts?.charge });
      const value = Math.max(0, Math.round(Number(opts?.value ?? 0) || 0));
      const known = goods.get(name);
      goods.set(name, known ? { ...known, severity: sev, value: value || known.value } : { label: def.label, description: def.description ?? '', weight: def.weight, category: def.category ?? 'misc', severity: sev, value, sell: 0, drink: false });
      try { auror()?.contraband.flag(name, sev, { charge: opts?.charge, source: 'sb-crime' }); } catch { /* flagged when sb-auror is back */ }
      return true;
    },
    isContraband: (item) => goods.has(String(item)) || String(item) === crate,
    goods: () => [...goods].map(([item, g]) => ({ item, severity: g.severity, value: g.value })),
    priceOf: (item) => quote(String(item), 1),
    fences: (): CrimeFence[] => fenceList().map((f) => ({ id: f.id, label: f.label, spot: { ...f.spot }, open: dealing(f) })),
    tie: (by, target) => tie(by, target),
    smuggling: (p) => runs.has(p.citizenId),
  };

  log.info(`sb-crime ready: ${goods.size} illicit goods, ${Object.keys(config.brewing.recipes).length} recipes, ${places.length} place(s) set up${auror() ? '' : ' (sb-auror not running yet: no ropes or reports until it is)'}`);
  return { api, config, hookEye, flagAll, tick, places: () => places.map((p) => ({ ...p, spot: { ...p.spot } })) };
}
