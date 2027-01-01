import {
  formatCoins, onMenu, parseCoins, type HomeBuyCheck, type HomeInfo, type HomeTenure, type Result, type SpellBoxHousingApi, type SpellBoxOwlPostApi,
  type SpellBoxPlayer, type SpellBoxServerApi, type SpellBoxThirdEyeApi, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';
import { DEFAULTS, ID, housingSchema, type HousingConfig, type Spot } from './config.js';
import { createStore, emptyState, housingMigrations, type HistoryKind, type HomeState, type PlacedHome } from './store.js';

/** Where someone stands: the map, the spot and (when the game says) the virtual world. */
export type Where = Spot & { world?: number };

/** What sb-housing needs from the game. main.ts has the real one; tests pass a fake (or none). */
export interface HousingWorld {
  where(source: number): Where | null;
  /** Stands a player on a spot, in a virtual world (0 is the one everyone shares). False when the game can't. */
  move?(source: number, spot: Spot, world: number): boolean;
  /** Puts a player who is already standing in the right place into a virtual world. */
  setWorld?(source: number, world: number): void;
  /** Holds one of the game's own doors locked or unlocked for everyone; null lets go of it. */
  door?(selector: string, locked: boolean | null): boolean;
  /** Lets one player open a held lock with their own Alohomora and the game's lockpicking. */
  allowUnlock?(source: number, selector: string): boolean;
}

/** The parts of sb-inventory's export a home's chest uses. */
export interface ChestKeeper {
  defineStash(d: { id: string; label: string; personal: boolean; slots: number; maxWeight?: number }): boolean;
  openStash(p: SpellBoxPlayer, id: string): Promise<Result>;
  closeStash(p: SpellBoxPlayer, id: string): void;
}

export interface HousingOptions {
  resourceDir: string;
  config?: unknown;
  world?: HousingWorld;
  now?: () => Date;
  /** sb-3rdeye, when it's running. Asked again now and then, since it may start after us. */
  eye?: () => SpellBoxThirdEyeApi | undefined;
  /** sb-inventory, for the storage chest. */
  inventory?: () => ChestKeeper | undefined;
  /** sb-owlpost, for letters about rent and mortgages. */
  owlPost?: () => SpellBoxOwlPostApi | undefined;
}

export interface Housing {
  api: SpellBoxHousingApi;
  config: HousingConfig;
  /** Puts the doors on the 3rd eye now (it's on a timer; tests call it by hand). */
  hookEye(): boolean;
  /** Collects every payment that has come due (it's on a timer; tests call it by hand). */
  tick(): Promise<void>;
  /** The game says a player tried a lock the server holds shut (a key press or Alohomora). */
  doorTried(source: number, selector: string): void;
  /** The game says a player got a held lock open themselves. */
  doorOpened(source: number, door: { name?: string; id?: string; path?: string }): void;
  /** Holds every home's real door the way its state says (after the game forgot, or on start). */
  applyDoors(): void;
  /** Lets go of every real door (the resource is stopping). */
  releaseDoors(): void;
  /** Waits for every pending database write. */
  flush(): Promise<void>;
}

interface Home extends PlacedHome {
  fromConfig: boolean;
  state: HomeState;
}

type Reply = { ok: true; message?: string; view?: unknown } | { ok: false; reason: string; view?: unknown };
type VacateReason = 'sold' | 'transferred' | 'ended' | 'evicted' | 'repossessed' | 'staff';

const SLACK = 150;
const HISTORY = 30;
const PLATE = /^[\p{L}\p{N} '’.,&-]{2,40}$/u;

const int = (v: unknown, min: number, max: number, what: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`bad ${what}`);
  return n;
};
const homeRef = (v: unknown): string => {
  const s = (v as { home?: unknown } | null)?.home;
  if (typeof s !== 'string' || !ID.test(s)) throw new Error('bad home');
  return s;
};

export function parseHousingConfig(raw: unknown): HousingConfig {
  const r = housingSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/** What a mortgage on this price comes to: paid on the day, then so many instalments. Knuts. */
export function mortgageTerms(price: number, m: HousingConfig['mortgage']) {
  const deposit = Math.round(price * m.deposit);
  const total = Math.round((price - deposit) * (1 + m.interest));
  const instalment = Math.ceil(total / m.instalments);
  return { deposit, total, instalment, instalments: m.instalments };
}

/**
 * sb-housing: homes players buy outright, buy on a Gringotts mortgage, or rent. Each has a front
 * door (one of the game's own, locked for real, or a spot that takes you inside), a storage chest,
 * keys for friends, and payments that come out of the vault whether or not its resident is in
 * play. Miss too many and the home goes back on the market.
 */
export async function register(sb: SpellBoxServerApi, options: HousingOptions): Promise<Housing> {
  const log = sb.logger('sb-housing');
  const now = options.now ?? (() => new Date());
  const config = options.config !== undefined ? parseHousingConfig(options.config) : loadConfig(options.resourceDir, 'housing', housingSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;
  const PERIOD = config.paymentHours * 3_600_000;

  sb.i18n.register('sb-housing', locales);

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`housing.${key}`, vars);
  const fail = (reason: string): Reply => ({ ok: false, reason });
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(tr(p, key, vars));
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'short', p.language());
  const nameOf = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const isAdmin = (p: SpellBoxPlayer) => sb.permissions.has(p.source, 'admin.housing');
  const live = (source: number) => sb.getPlayer(source);

  /* ---------------- the homes ---------------- */

  await sb.database.migrate('housing', housingMigrations);
  const store = createStore(sb.database.db, log, now);
  const homes = new Map<string, Home>();
  {
    const states = await store.states();
    for (const c of config.homes) {
      homes.set(c.id, {
        id: c.id, label: c.label, spot: c.spot, reach: c.reach ?? config.reach, price: c.price, rent: c.rent, door: c.door ?? null,
        inside: c.inside ?? null, world: c.world ?? 0, chest: c.chest ?? null, chestSlots: c.chestSlots ?? 0, fromConfig: true,
        state: states.get(c.id) ?? emptyState(),
      });
    }
    for (const h of await store.placed()) {
      if (homes.has(h.id)) { log.warn(`${h.id} is in config/housing.json and was also put up in game; the one in the file wins`); continue; }
      homes.set(h.id, { ...h, fromConfig: false, state: states.get(h.id) ?? emptyState() });
    }
  }
  for (const h of homes.values()) {
    if (h.state.settlement) log.error(`Check housing settlement ${h.state.settlement.ref} before reopening ${h.id}`);
  }
  const save = (h: Home) => { if (!h.state.settlement) store.save(h.id, h.state); };
  const titleOf = (h: Home) => h.state.plate ?? h.label;
  const heldBy = (citizenId: string) => [...homes.values()].filter((h) => h.state.owner === citizenId).length;
  const livesIn = (citizenId: string, h: Home) => h.state.owner === citizenId;
  const hasKey = (citizenId: string, h: Home) => livesIn(citizenId, h) || h.state.keys.some((k) => k.citizenId === citizenId);
  const stashOf = (h: Home, seq = h.state.seq) => `home-${h.id}-${seq}`;
  const note = (h: Home, kind: HistoryKind, amount: number) => {
    h.state.history.unshift({ at: now().toISOString(), kind, amount });
    if (h.state.history.length > HISTORY) h.state.history.length = HISTORY;
  };

  const info = (h: Home): HomeInfo => ({
    id: h.id, label: h.label, plate: h.state.plate, spot: { area: h.spot.area, x: h.spot.x, y: h.spot.y, z: h.spot.z }, reach: h.reach,
    price: h.price, rent: h.rent, door: h.door, hasInside: !!h.inside, fromConfig: h.fromConfig, tenure: h.state.tenure,
    resident: h.state.owner ? { citizenId: h.state.owner, name: h.state.ownerName ?? '' } : null,
    keys: h.state.keys.map((k) => ({ ...k })), locked: h.state.locked, nextDue: h.state.nextDue, missed: h.state.missed,
    arrears: h.state.arrears, owed: h.state.owed,
  });

  /* ---------------- where people are ---------------- */

  const distance = (a: Spot, b: Spot) => ((a.area || 'Overland') !== (b.area || 'Overland') ? Infinity : Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  /** Homes a player walked into with "Go inside". Kept on the character too, so it survives a relog. */
  const insideOf = new Map<number, string>();
  /** Homes opened from anywhere (/myhome, a resource): paying and keys can be seen to, doors can't. */
  const remote = new Map<number, Set<string>>();
  /** Chests opened for a player, so they can be shut again when they walk off or lose their key. */
  const chests = new Map<number, { home: string; stash: string }>();

  const nearSpot = (p: SpellBoxPlayer, spot: Spot | null, reach: number) => {
    if (!spot) return false;
    const w = world?.where(p.source);
    return !w || distance(w, spot) <= reach + SLACK;
  };
  const atDoor = (p: SpellBoxPlayer, h: Home) => nearSpot(p, h.spot, h.reach);
  /** Standing in the home's own rooms: they walked in, and (where the game tells us) are still about. */
  const indoors = (p: SpellBoxPlayer, h: Home) => !!h.inside && insideOf.get(p.source) === h.id;
  /** At the property in person: the door, just inside it, or by the chest. */
  const atHome = (p: SpellBoxPlayer, h: Home) => atDoor(p, h) || indoors(p, h) || (!!h.chest && nearSpot(p, h.chest, h.reach));
  const canSee = (p: SpellBoxPlayer, h: Home) => atHome(p, h) || (remote.get(p.source)?.has(h.id) ?? false);
  const nearest = (p: SpellBoxPlayer): Home | undefined => {
    const inside = insideOf.get(p.source);
    if (inside && homes.has(inside)) return homes.get(inside);
    const w = world?.where(p.source);
    if (!w) return undefined;
    return [...homes.values()].map((h) => ({ h, d: distance(w, h.spot) })).filter((x) => x.d <= x.h.reach + SLACK).sort((a, b) => a.d - b.d)[0]?.h;
  };
  const others = (p: SpellBoxPlayer, h: Home) => sb.getPlayers().filter((o) => {
    if (o.source === p.source) return false;
    const a = world?.where(p.source);
    const b = world?.where(o.source);
    return !a || !b || distance(a, b) <= h.reach * 3;
  });

  /* ---------------- the real door ---------------- */

  /** A home nobody lives in stands open for viewings, unless the owner of the server says otherwise. */
  const shut = (h: Home) => (h.state.tenure ? h.state.locked : !config.viewings);
  const applyDoor = (h: Home) => {
    if (!h.door || !world?.door) return;
    try { world.door(h.door, shut(h)); } catch (e) { log.error(`holding the door of ${h.id} failed`, e); }
  };
  const applyDoors = () => { for (const h of homes.values()) applyDoor(h); };
  const releaseDoors = () => {
    for (const h of homes.values()) {
      if (!h.door || !world?.door) continue;
      try { world.door(h.door, null); } catch { /* the game is going down with us */ }
    }
  };
  applyDoors();

  const setLocked = (h: Home, locked: boolean, by: SpellBoxPlayer | null, how: 'key' | 'forced' | 'system') => {
    if (h.state.locked === locked) return;
    h.state.locked = locked;
    save(h);
    applyDoor(h);
    sb.emit('housing:locked', h.id, locked, by, how);
    refresh(h);
  };

  /* ---------------- letters ---------------- */

  /** A notice on their screen if they're about, and an owl either way (when sb-owlpost is running). */
  const letter = (citizenId: string, key: string, vars: TranslationVars, kind: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    const them = sb.getPlayerByCitizenId(citizenId);
    const target = them?.source ?? sb.i18n.default;
    const body = sb.i18n.t(target, `housing.letter.${key}`, vars);
    them?.notify(body, kind);
    let post: SpellBoxOwlPostApi | undefined;
    try { post = options.owlPost?.(); } catch { post = undefined; }
    if (!post) return;
    const subject = sb.i18n.t(target, `housing.letter.${key}.subject`, vars);
    void post.send({ from: { name: config.letterFrom }, to: citizenId, subject, body })
      .then((r) => { if (!r.ok) log.warn(`the owl to ${citizenId} about ${String(vars.home ?? '')} didn't go: ${r.reason}`); })
      .catch((e) => log.error('sending an owl failed', e));
  };
  const money = (target: number | string, n: number) => formatCoins(n, 'short', typeof target === 'number' ? sb.i18n.language(target) : target);
  const langOf = (citizenId: string) => sb.getPlayerByCitizenId(citizenId)?.source ?? sb.i18n.default;

  /* ---------------- the page ---------------- */

  const roleOf = (p: SpellBoxPlayer, h: Home): 'resident' | 'keyholder' | 'visitor' => (livesIn(p.citizenId, h) ? 'resident' : hasKey(p.citizenId, h) ? 'keyholder' : 'visitor');
  const chestKeeper = (): ChestKeeper | undefined => {
    if (!config.chest.enabled) return undefined;
    try { return options.inventory?.(); } catch { return undefined; }
  };
  const mayOpenChest = (p: SpellBoxPlayer, h: Home) => !!h.state.tenure && (livesIn(p.citizenId, h) || (config.chest.keysOpen && hasKey(p.citizenId, h)));
  const atChest = (p: SpellBoxPlayer, h: Home) => (h.chest ? nearSpot(p, h.chest, h.reach) : h.inside ? indoors(p, h) : atDoor(p, h));
  const mayEnter = (p: SpellBoxPlayer, h: Home) => isAdmin(p) || hasKey(p.citizenId, h) || (h.state.tenure ? !h.state.locked : config.viewings);
  const belongingsOf = (p: SpellBoxPlayer, h: Home) => {
    return h.state.claims.find((c) => c.citizenId === p.citizenId && Date.parse(c.until) > now().getTime());
  };
  const refundOf = (h: Home) => Math.round(Math.min(h.state.paid, h.price > 0 ? h.price : h.state.paid) * config.sellBack);
  /** Why this player can't take the place (in their words), or null when they can. */
  const whyNot = (p: SpellBoxPlayer, h: Home): string | null => {
    if (h.state.tenure) return tr(p, 'taken');
    if (config.graduatesOnly && p.data.stage !== 'graduate') return tr(p, 'stillAtSchool');
    if (heldBy(p.citizenId) >= config.maxHomes) return tr(p, 'tooManyHomes', { count: config.maxHomes });
    return null;
  };

  function viewFor(p: SpellBoxPlayer, h: Home) {
    const s = h.state;
    const role = roleOf(p, h);
    const admin = isAdmin(p);
    const here = atHome(p, h);
    const terms = h.price > 0 && config.mortgage.enabled ? mortgageTerms(h.price, config.mortgage) : null;
    const resident = role === 'resident';
    return {
      now: now().toISOString(),
      home: {
        id: h.id, label: h.label, plate: s.plate, status: s.tenure ?? 'vacant', price: h.price, rent: h.rent,
        hasInside: !!h.inside, hasDoor: !!h.door, hasChest: !!chestKeeper(),
        locked: s.tenure ? s.locked : !config.viewings,
        resident: s.owner && (config.showResident || role !== 'visitor' || admin) ? s.ownerName : null,
      },
      you: {
        role, admin, here, inside: indoors(p, h), vault: p.money.get('gringotts'), purse: p.money.get('purse'),
        cannot: whyNot(p, h),
        canEnter: !!h.inside && here && !indoors(p, h) && mayEnter(p, h),
        canLock: !!s.tenure && here && (role !== 'visitor' || admin),
        canChest: !!chestKeeper() && mayOpenChest(p, h) && atChest(p, h),
        belongings: !!chestKeeper() && !!belongingsOf(p, h) && here,
      },
      terms: {
        periodHours: config.paymentHours, warnings: config.warnings, sellBack: config.sellBack, maxKeys: config.maxKeys,
        mortgage: terms, transfer: config.allowTransfer, keepDays: chestKeeper() ? config.chest.keepDays : 0,
      },
      tenancy: resident || (admin && s.tenure) ? {
        tenure: s.tenure, since: s.since, nextDue: s.nextDue, missed: s.missed, arrears: s.arrears, owed: s.owed, left: s.left,
        instalment: s.tenure === 'mortgage' ? Math.min(s.instalment, s.owed) : 0, rent: s.rent, paid: s.paid, refund: s.tenure === 'rent' ? 0 : refundOf(h),
        keys: s.keys.map((k) => ({ ...k })), history: s.history.slice(0, 12),
        nearby: resident && here ? others(p, h).map((o) => ({ id: o.source, name: nameOf(o), hasKey: hasKey(o.citizenId, h) })) : [],
      } : null,
    };
  }

  const openFor = async (p: SpellBoxPlayer, h: Home, fromAfar = false): Promise<Result> => {
    if (fromAfar) {
      if (!remote.has(p.source)) remote.set(p.source, new Set());
      remote.get(p.source)!.add(h.id);
    } else if (!atHome(p, h)) return { ok: false, reason: tr(p, 'notHere') };
    p.push('housing:open', viewFor(p, h));
    return { ok: true };
  };
  /** Everyone with this home's page up sees it as it is now. The client ignores it unless that home is open. */
  function refresh(h: Home) {
    for (const o of sb.getPlayers()) {
      if (!canSee(o, h)) continue;
      try { o.push('housing:refresh', viewFor(o, h)); } catch (e) { log.error('refreshing a home page failed', e); }
    }
  }

  /* ---------------- moving in ---------------- */

  const checks: HomeBuyCheck[] = [];
  /** Homes with a deal under way (a hook thinking, an offer out): one at a time. */
  const dealing = new Set<string>();
  const blocked = (h: Home) => dealing.has(h.id) || !!h.state.settlement;

  // Wallet and housing writes cannot share a transaction. Save the intent first.
  // A crash or a lost wallet reply leaves the reference in place for reconciliation.
  async function settle<T>(h: Home, kind: string, payer: string, amount: number, account: 'gringotts' | 'purse',
    run: () => T | Promise<T>, recipient?: string): Promise<T | undefined> {
    if (blocked(h)) return;
    const ref = `${h.id}/${h.state.seq}/${kind}/${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const before = JSON.parse(JSON.stringify(h.state)) as HomeState;
    const intent = { ref, payer, account, amount, recipient, action: kind, paidState: paidState(h, kind, payer, amount, recipient) };
    dealing.add(h.id);
    h.state.settlement = intent;
    try {
      await store.checkpoint(h.id, h.state);
      const result = await run();
      const final = { ...h.state };
      delete final.settlement;
      await store.checkpoint(h.id, final);
      delete h.state.settlement;
      return result;
    } catch (e) {
      h.state = { ...before, settlement: intent };
      applyDoor(h);
      refresh(h);
      log.error(`Check housing settlement ${ref} (${payer}, ${account}, ${amount}) before retrying`, e);
      return;
    } finally { dealing.delete(h.id); }
  }

  const accountFor = (p: SpellBoxPlayer, amount: number) => p.money.get('gringotts') >= amount ? 'gringotts' : 'purse';
  /** Takes coin from the vault, or the purse when the vault is short. */
  const charge = (p: SpellBoxPlayer, amount: number, reason: string): boolean => {
    if (amount <= 0) return true;
    if (p.money.get('gringotts') >= amount) return p.money.remove('gringotts', amount, reason);
    if (p.money.get('purse') >= amount) return p.money.remove('purse', amount, reason);
    return false;
  };
  const canPay = (p: SpellBoxPlayer, amount: number) => p.money.get('gringotts') >= amount || p.money.get('purse') >= amount;

  const moveIn = (h: Home, who: { citizenId: string; name: string }, tenure: HomeTenure) => {
    const s = h.state;
    s.tenure = tenure; s.owner = who.citizenId; s.ownerName = who.name; s.since = now().toISOString();
    s.plate = null; s.keys = []; s.locked = true; s.missed = 0; s.arrears = 0; s.seq += 1;
    s.owed = 0; s.instalment = 0; s.left = 0; s.rent = 0; s.paid = 0; s.nextDue = null; s.history = [];
  };

  function startTenancy(h: Home, how: 'outright' | 'mortgage' | 'rent', who: { citizenId: string; name: string }) {
    const terms = mortgageTerms(h.price, config.mortgage);
    moveIn(h, who, how === 'outright' ? 'owned' : how);
    const s = h.state;
    if (how === 'outright') { s.paid = h.price; note(h, 'bought', h.price); }
    if (how === 'mortgage') {
      s.paid = terms.deposit; s.owed = terms.total; s.instalment = terms.instalment; s.left = terms.instalments;
      s.nextDue = new Date(now().getTime() + PERIOD).toISOString();
      note(h, 'deposit', terms.deposit);
      // Nothing left to pay (a full deposit, or a free home): it's simply theirs.
      if (s.owed <= 0) { s.tenure = 'owned'; s.nextDue = null; s.left = 0; }
    }
    if (how === 'rent') {
      s.rent = h.rent;
      s.nextDue = new Date(now().getTime() + PERIOD).toISOString();
      note(h, 'rent', h.rent);
    }
  }

  async function take(p: SpellBoxPlayer, h: Home, how: 'outright' | 'mortgage' | 'rent', expected: number): Promise<Reply> {
    if (!atHome(p, h)) return no(p, 'notHere');
    if (blocked(h)) return no(p, 'busy');
    const why = whyNot(p, h);
    if (why) return fail(why);
    if (how === 'rent' ? h.rent <= 0 : h.price <= 0) return no(p, how === 'rent' ? 'notToLet' : 'notForSale');
    if (how === 'mortgage' && !config.mortgage.enabled) return no(p, 'noMortgages');
    const quotedPrice = h.price;
    const terms = mortgageTerms(h.price, config.mortgage);
    const first = how === 'outright' ? h.price : how === 'mortgage' ? terms.deposit : h.rent;
    // The page shows a price; if staff changed it since, say so instead of charging something else.
    if (expected !== first) return no(p, 'pricesChanged');
    if (!canPay(p, first)) return no(p, 'short', { amount: coins(p, first) });
    if (checks.length) {
      dealing.add(h.id);
      try {
        for (const check of checks) {
          const reason = await check(p, info(h), how);
          if (typeof reason === 'string' && reason) return fail(reason);
        }
      } catch (e) {
        log.error('a canBuy check threw', e);
        return no(p, 'wentWrong');
      } finally { dealing.delete(h.id); }
      const again = live(p.source) ? whyNot(p, h) : tr(p, 'wentWrong');
      if (again) return fail(again);
    }
    const account = accountFor(p, first);
    return await settle<Reply>(h, how, p.citizenId, first, account, () => {
      if (live(p.source)?.citizenId !== p.citizenId || !atHome(p, h)) return no(p, 'notHere');
      if (homes.get(h.id) !== h || (how === 'rent' ? h.rent !== first : h.price !== quotedPrice)) return no(p, 'pricesChanged');
      const denied = whyNot(p, h);
      if (denied) return fail(denied);
      const reason = tr(p, how === 'outright' ? 'ledger.bought' : how === 'mortgage' ? 'ledger.deposit' : 'ledger.rent', { home: h.label });
      if (first > 0 && !p.money.remove(account, first, reason)) return no(p, 'short', { amount: coins(p, first) });
      startTenancy(h, how, { citizenId: p.citizenId, name: nameOf(p) });
      save(h);
      applyDoor(h);
      sb.emit('housing:movedIn', h.id, p.citizenId, h.state.tenure!);
      refresh(h);
      const key = how === 'outright' ? 'bought' : how === 'mortgage' ? 'mortgaged' : 'rented';
      return { ok: true, message: tr(p, key, { home: h.label, amount: coins(p, first) }) };
    }) ?? no(p, 'wentWrong');

  }

  /* ---------------- moving out ---------------- */

  const putOut = (source: number, h: Home) => {
    insideOf.delete(source);
    const p = live(source);
    try { p?.metadata.set('housing.inside', null); } catch { /* they're leaving anyway */ }
    try { world?.move?.(source, h.spot, 0); } catch (e) { log.error('showing someone out failed', e); }
    if (p) sb.emit('housing:left', p, h.id);
  };
  const shutChests = (h: Home, only?: (citizenId: string) => boolean) => {
    const keeper = chestKeeper();
    for (const [source, open] of chests) {
      if (open.home !== h.id) continue;
      const p = live(source);
      if (only && p && !only(p.citizenId)) continue;
      chests.delete(source);
      if (p) { try { keeper?.closeStash(p, open.stash); } catch { /* sb-inventory went away */ } }
    }
  };

  /** Empties a home: its resident and their keys are gone, and it goes back on the market. */
  function clearTenancy(h: Home) {
    const s = h.state;
    const was = s.owner!;
    const keep = config.chest.enabled && config.chest.keepDays > 0;
    const previous = keep ? { citizenId: was, name: s.ownerName ?? '', seq: s.seq, until: new Date(now().getTime() + config.chest.keepDays * 86_400_000).toISOString() } : null;
    h.state = { ...emptyState(), seq: s.seq, settlement: s.settlement, claims: previous ? [...s.claims, previous] : s.claims };
  }

  function handOver(h: Home, who: { citizenId: string; name: string }, price: number) {
    const paid = h.state.paid;
    clearTenancy(h);
    moveIn(h, who, 'owned');
    h.state.paid = paid;
    note(h, 'transfer', price);
  }

  const vacate = (h: Home, reason: VacateReason) => {
    const s = h.state;
    const was = s.owner;
    if (!was) return;
    const holders = s.keys.map((k) => k.citizenId);
    shutChests(h);
    for (const [source, id] of [...insideOf]) if (id === h.id) putOut(source, h);
    clearTenancy(h);
    save(h);
    applyDoor(h);
    for (const id of holders) {
      const them = sb.getPlayerByCitizenId(id);
      them?.notify(tr(them, 'keyUseless', { home: h.label }), 'warning');
    }
    sb.emit('housing:vacated', h.id, was, reason);
    refresh(h);
  };

  function leave(p: SpellBoxPlayer, h: Home): Reply {
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    if (h.state.tenure === 'rent') {
      vacate(h, 'ended');
      return { ok: true, message: tr(p, 'tenancyEnded', { home: h.label }) };
    }
    const refund = refundOf(h);
    if (refund > 0 && !p.money.add('gringotts', refund, tr(p, 'ledger.sold', { home: h.label }))) return no(p, 'wentWrong');
    vacate(h, 'sold');
    return { ok: true, message: tr(p, 'soldUp', { home: h.label, amount: coins(p, refund) }) };
  }

  const offer = async (target: SpellBoxPlayer, title: string, detail: string): Promise<boolean> => {
    const pick = await target.ui.menu(title, [
      { label: tr(target, 'offer.accept'), description: detail, value: 'yes' },
      { label: tr(target, 'offer.decline'), value: 'no' },
    ]);
    return pick === 'yes';
  };

  /** Hands the deed to someone standing by, for a price they agree to. Only a home owned outright. */
  async function transfer(p: SpellBoxPlayer, h: Home, targetSource: number, price: number): Promise<Reply> {
    if (!config.allowTransfer) return no(p, 'noTransfers');
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    if (h.state.tenure !== 'owned') return no(p, 'notPaidOff');
    if (!atHome(p, h)) return no(p, 'notHere');
    if (blocked(h)) return no(p, 'busy');
    const t = live(targetSource);
    if (!t || t.source === p.source || !others(p, h).some((o) => o.source === t.source)) return no(p, 'noOneThere');
    if (config.graduatesOnly && t.data.stage !== 'graduate') return no(p, 'theyAreAtSchool', { name: nameOf(t) });
    if (heldBy(t.citizenId) >= config.maxHomes) return no(p, 'theyHaveEnough', { name: nameOf(t) });
    p.notify(tr(p, 'offerSent', { name: nameOf(t) }), 'info');
    dealing.add(h.id);
    let yes = false;
    try {
      yes = await offer(t, tr(t, 'offer.title', { home: h.label }), tr(t, 'offer.detail', { name: nameOf(p), home: h.label, amount: coins(t, price) }));
    } catch (e) { log.error('offering a deed failed', e); } finally { dealing.delete(h.id); }
    if (!yes) return no(p, 'turnedDown', { name: nameOf(t) });
    const account = accountFor(t, price);
    return await settle<Reply>(h, 'transfer', t.citizenId, price, account, () => {
      const buyer = live(t.source);
      const seller = live(p.source);
      if (!buyer || !seller || buyer.citizenId !== t.citizenId || seller.citizenId !== p.citizenId || h.state.owner !== p.citizenId || h.state.tenure !== 'owned') return no(p, 'wentWrong');
      if (!atHome(seller, h) || !others(seller, h).some((o) => o.citizenId === buyer.citizenId)) return no(p, 'noOneThere');
      if (config.graduatesOnly && buyer.data.stage !== 'graduate') return no(p, 'theyAreAtSchool', { name: nameOf(buyer) });
      if (heldBy(buyer.citizenId) >= config.maxHomes) return no(p, 'theyHaveEnough', { name: nameOf(buyer) });
      if (price > 0 && !buyer.money.remove(account, price, tr(buyer, 'ledger.bought', { home: h.label }))) {
        buyer.notify(tr(buyer, 'short', { amount: coins(buyer, price) }), 'error');
        return no(p, 'theyCantAfford', { name: nameOf(buyer) });
      }
      if (price > 0 && !seller.money.add('gringotts', price, tr(seller, 'ledger.handedOn', { home: h.label, name: nameOf(buyer) }))) {
        if (!buyer.money.add(account, price, tr(buyer, 'ledger.refund', { home: h.label }))) throw new Error('Buyer refund refused');
        return no(p, 'wentWrong');
      }
      // The old owner can still come back for what was in the chest; the new one starts with an empty one.
      shutChests(h);
      for (const [source, id] of [...insideOf]) if (id === h.id && source !== buyer.source) putOut(source, h);
      handOver(h, { citizenId: buyer.citizenId, name: nameOf(buyer) }, price);
      save(h);
      applyDoor(h);
      sb.emit('housing:vacated', h.id, p.citizenId, 'transferred');
      sb.emit('housing:movedIn', h.id, buyer.citizenId, 'owned');
      buyer.notify(tr(buyer, 'deedReceived', { home: h.label }), 'success');
      refresh(h);
      return { ok: true, message: tr(p, 'deedHanded', { home: h.label, name: nameOf(buyer) }) };
    }, p.citizenId) ?? no(p, 'wentWrong');
  }

  /* ---------------- payments ---------------- */

  const paidOff = (h: Home, amount = 0) => {
    const s = h.state;
    s.tenure = 'owned'; s.owed = 0; s.left = 0; s.instalment = 0; s.nextDue = null; s.missed = 0; s.arrears = 0;
    note(h, 'paidOff', amount);
  };

  function clearArrears(h: Home, amount: number) {
    const s = h.state;
    s.arrears = 0; s.missed = 0;
    note(h, 'arrears', amount);
    if (s.tenure === 'mortgage') {
      s.owed = Math.max(0, s.owed - amount); s.paid += amount;
      s.left = s.instalment > 0 ? Math.ceil(s.owed / s.instalment) : 0;
      if (s.owed <= 0) paidOff(h);
    }
  }

  function applyInstalment(h: Home, amount: number) {
    const s = h.state;
    if (s.tenure === 'rent') return note(h, 'rent', amount);
    s.owed = Math.max(0, s.owed - amount); s.paid += amount; s.left = Math.max(0, s.left - 1);
    s.arrears = Math.min(s.arrears, s.owed);
    note(h, 'instalment', amount);
    if (!s.owed) paidOff(h);
  }

  function advanceDue(s: HomeState, at: number) {
    const due = Date.parse(s.nextDue!);
    s.nextDue = new Date(due + PERIOD > at ? due + PERIOD : at + PERIOD).toISOString();
  }

  // Capture the housing change before contacting a wallet. Recovery needs no live
  // character, current price or second payment. Older records only have the reference.
  function paidState(home: Home, action: string, payer: string, amount: number, recipient?: string) {
    const h = { ...home, state: JSON.parse(JSON.stringify(home.state)) as HomeState };
    const s = h.state;
    delete s.settlement;
    const player = sb.getPlayerByCitizenId(payer);
    const who = { citizenId: payer, name: player ? nameOf(player) : payer };
    switch (action) {
      case 'outright': case 'rent': case 'mortgage':
        if (s.owner || amount !== (action === 'rent' ? h.rent : action === 'mortgage' ? mortgageTerms(h.price, config.mortgage).deposit : h.price)) return;
        startTenancy(h, action, who);
        break;
      case 'transfer':
        if (!recipient || s.owner !== recipient || s.tenure !== 'owned') return;
        handOver(h, who, amount);
        break;
      case 'leave':
        if (s.owner !== payer) return;
        clearTenancy(h);
        break;
      case 'payoff':
        if (s.owner !== payer || s.tenure !== 'mortgage' || s.owed !== amount) return;
        s.paid += amount;
        paidOff(h, amount);
        break;
      case 'arrears':
        if (s.owner !== payer || !amount || s.arrears !== amount) return;
        clearArrears(h, amount);
        break;
      case 'collect':
        if (s.owner !== payer || !s.nextDue || amount !== (s.tenure === 'rent' ? s.rent : Math.min(s.instalment, s.owed))) return;
        advanceDue(s, now().getTime());
        applyInstalment(h, amount);
        break;
      default: return;
    }
    return h.state;
  }

  /** Pays what was missed, which also wipes the warnings. */
  function payArrears(p: SpellBoxPlayer, h: Home): Reply {
    const s = h.state;
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    if (s.arrears <= 0) return no(p, 'nothingOwed');
    const amount = s.tenure === 'mortgage' ? Math.min(s.arrears, s.owed) : s.arrears;
    if (!charge(p, amount, tr(p, 'ledger.arrears', { home: h.label }))) return no(p, 'short', { amount: coins(p, amount) });
    clearArrears(h, amount);
    if (s.tenure === 'owned') sb.emit('housing:paidOff', h.id, p.citizenId);
    save(h);
    refresh(h);
    return { ok: true, message: tr(p, 'arrearsPaid', { home: h.label, amount: coins(p, amount) }) };
  }

  /** Clears the whole mortgage today. */
  function payOff(p: SpellBoxPlayer, h: Home): Reply {
    const s = h.state;
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    if (s.tenure !== 'mortgage') return no(p, 'noMortgage');
    const amount = s.owed;
    if (!charge(p, amount, tr(p, 'ledger.paidOff', { home: h.label }))) return no(p, 'short', { amount: coins(p, amount) });
    s.paid += amount;
    paidOff(h, amount);
    sb.emit('housing:paidOff', h.id, p.citizenId);
    save(h);
    refresh(h);
    return { ok: true, message: tr(p, 'mortgageCleared', { home: h.label }) };
  }

  async function collect(h: Home): Promise<void> {
    const s = h.state;
    if (blocked(h) || !s.owner || !s.nextDue || (s.tenure !== 'rent' && s.tenure !== 'mortgage')) return;
    const at = now().getTime();
    if (Date.parse(s.nextDue) > at) return;
    const owner = s.owner;
    const tenure = s.tenure;
    const amount = tenure === 'rent' ? s.rent : Math.min(s.instalment, s.owed);
    await settle(h, 'collect', owner, amount, 'gringotts', async () => {
      const reason = sb.i18n.t(langOf(owner), tenure === 'rent' ? 'housing.ledger.rent' : 'housing.ledger.instalment', { home: h.label });
      const ok = amount <= 0 || await sb.money.addOffline(owner, 'gringotts', -amount, reason);
      // They sold up, paid it off or were moved on while the goblins were counting: put it back.
      if (h.state !== s || s.owner !== owner || s.tenure !== tenure) {
        if (ok && amount > 0 && !await sb.money.addOffline(owner, 'gringotts', amount, sb.i18n.t(langOf(owner), 'housing.ledger.refund', { home: h.label }))) throw new Error('Collection reversal refused');
        return;
      }
      // One payment per visit. A server that was off for a month doesn't come back to a street of evictions.
      advanceDue(s, at);
      sb.emit('housing:payment', h.id, owner, amount, ok);
      if (ok) {
        applyInstalment(h, amount);
        if (h.state.tenure === 'owned') {
          sb.emit('housing:paidOff', h.id, owner);
          letter(owner, 'paidOff', { home: h.label }, 'success');
        }
        save(h);
        refresh(h);
        return;
      }
      s.missed += 1;
      s.arrears = tenure === 'rent' ? s.arrears + amount : Math.min(s.owed, s.arrears + amount);
      note(h, 'missed', amount);
      if (s.missed > config.warnings) {
        vacate(h, tenure === 'rent' ? 'evicted' : 'repossessed');
        letter(owner, tenure === 'rent' ? 'evicted' : 'repossessed', { home: h.label, days: config.chest.keepDays }, 'error');
        return;
      }
      save(h);
      refresh(h);
      const left = config.warnings - s.missed;
      letter(owner, left > 0 ? 'missed' : 'lastWarning', { home: h.label, amount: money(langOf(owner), s.arrears), left }, 'warning');
    });
  }

  async function tick(): Promise<void> {
    const at = now().getTime();
    for (const h of [...homes.values()]) {
      if (blocked(h)) continue;
      const claims = h.state.claims.filter((c) => Date.parse(c.until) > at);
      if (claims.length !== h.state.claims.length) { h.state.claims = claims; save(h); }
      await collect(h);
    }
    // Chests shut behind people who walked off, and nobody is "inside" a home they're nowhere near.
    const keeper = chestKeeper();
    for (const [source, open] of [...chests]) {
      const p = live(source);
      const h = homes.get(open.home);
      if (p && h && (open.stash === stashOf(h) ? atChest(p, h) && mayOpenChest(p, h) : atDoor(p, h))) continue;
      chests.delete(source);
      if (p) { try { keeper?.closeStash(p, open.stash); } catch { /* sb-inventory went away */ } }
    }
    for (const [source, id] of [...insideOf]) {
      const p = live(source);
      const h = homes.get(id);
      const w = world?.where(source);
      if (!p || !h || !h.inside) { insideOf.delete(source); continue; }
      if (!w) continue;
      if (distance(w, h.inside) > 15_000) {
        insideOf.delete(source);
        p.metadata.set('housing.inside', null);
      } else if (h.world && w.world !== undefined && w.world !== h.world) {
        // Back from a relog, standing in the right rooms but the wrong world.
        try { world?.setWorld?.(source, h.world); } catch (e) { log.error('putting someone back in their home failed', e); }
      }
    }
  }
  sb.every(60_000, () => { void tick(); });

  /* ---------------- keys and the lock ---------------- */

  function lock(p: SpellBoxPlayer, h: Home, locked: boolean): Reply {
    if (!h.state.tenure) return no(p, 'nobodyHome');
    if (!hasKey(p.citizenId, h) && !isAdmin(p)) return no(p, 'noKey');
    if (!atHome(p, h)) return no(p, 'notHere');
    setLocked(h, locked, p, 'key');
    return { ok: true, message: tr(p, locked ? 'nowLocked' : 'nowUnlocked', { home: titleOf(h) }) };
  }

  function keys(p: SpellBoxPlayer, h: Home, action: 'give' | 'revoke' | 'return' | 'changeLocks', input: { target?: number; citizenId?: string }): Reply {
    const s = h.state;
    if (action === 'return') {
      const mine = s.keys.find((k) => k.citizenId === p.citizenId);
      if (!mine) return no(p, 'noKey');
      s.keys = s.keys.filter((k) => k !== mine);
      save(h);
      shutChests(h, (id) => id === p.citizenId);
      sb.emit('housing:keyChanged', h.id, p.citizenId, false);
      const owner = s.owner ? sb.getPlayerByCitizenId(s.owner) : undefined;
      owner?.notify(tr(owner, 'keyHandedBack', { name: nameOf(p), home: titleOf(h) }), 'info');
      refresh(h);
      return { ok: true, message: tr(p, 'keyReturned', { home: titleOf(h) }) };
    }
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    if (action === 'give') {
      if (!atHome(p, h)) return no(p, 'notHere');
      const t = input.target !== undefined ? live(input.target) : undefined;
      if (!t || t.source === p.source || !others(p, h).some((o) => o.source === t.source)) return no(p, 'noOneThere');
      if (hasKey(t.citizenId, h)) return no(p, 'alreadyHasKey', { name: nameOf(t) });
      if (s.keys.length >= config.maxKeys) return no(p, 'tooManyKeys', { count: config.maxKeys });
      s.keys.push({ citizenId: t.citizenId, name: nameOf(t) });
      save(h);
      sb.emit('housing:keyChanged', h.id, t.citizenId, true);
      t.notify(tr(t, 'keyReceived', { name: nameOf(p), home: titleOf(h) }), 'success');
      refresh(h);
      return { ok: true, message: tr(p, 'keyGiven', { name: nameOf(t) }) };
    }
    if (action === 'revoke') {
      const k = s.keys.find((x) => x.citizenId === input.citizenId);
      if (!k) return no(p, 'noSuchKey');
      s.keys = s.keys.filter((x) => x !== k);
      save(h);
      shutChests(h, (id) => id === k.citizenId);
      sb.emit('housing:keyChanged', h.id, k.citizenId, false);
      const them = sb.getPlayerByCitizenId(k.citizenId);
      them?.notify(tr(them, 'keyTaken', { home: titleOf(h) }), 'warning');
      refresh(h);
      return { ok: true, message: tr(p, 'keyRevoked', { name: k.name }) };
    }
    // New locks: every key that's out stops working.
    const gone = s.keys;
    if (!gone.length) return no(p, 'noKeysOut');
    s.keys = [];
    save(h);
    shutChests(h, (id) => id !== p.citizenId);
    for (const k of gone) {
      sb.emit('housing:keyChanged', h.id, k.citizenId, false);
      const them = sb.getPlayerByCitizenId(k.citizenId);
      them?.notify(tr(them, 'keyTaken', { home: titleOf(h) }), 'warning');
    }
    refresh(h);
    return { ok: true, message: tr(p, 'locksChanged', { count: gone.length }) };
  }

  function plate(p: SpellBoxPlayer, h: Home, text: string): Reply {
    if (!livesIn(p.citizenId, h)) return no(p, 'notYours');
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean && !PLATE.test(clean)) return no(p, 'badPlate');
    h.state.plate = clean || null;
    save(h);
    refresh(h);
    return { ok: true, message: clean ? tr(p, 'plateSet', { name: clean }) : tr(p, 'plateCleared') };
  }

  /* ---------------- going in and out ---------------- */

  function enter(p: SpellBoxPlayer, h: Home): Reply {
    if (!h.inside) return no(p, 'noInside');
    if (!atDoor(p, h)) return no(p, 'notHere');
    if (!mayEnter(p, h)) return no(p, h.state.tenure ? 'lockedOut' : 'noViewings');
    if (!world?.move) return no(p, 'wentWrong');
    let moved = false;
    try { moved = world.move(p.source, h.inside, h.world); } catch (e) { log.error('taking someone inside failed', e); }
    if (!moved) return no(p, 'wentWrong');
    insideOf.set(p.source, h.id);
    p.metadata.set('housing.inside', h.id);
    sb.emit('housing:entered', p, h.id);
    return { ok: true };
  }

  function goOut(p: SpellBoxPlayer, h: Home): Reply {
    if (!h.inside) return no(p, 'noInside');
    let moved = false;
    try { moved = world?.move?.(p.source, h.spot, 0) ?? false; } catch (e) { log.error('showing someone out failed', e); }
    if (!moved) return no(p, 'wentWrong');
    insideOf.delete(p.source);
    p.metadata.set('housing.inside', null);
    const open = chests.get(p.source);
    if (open?.home === h.id) { chests.delete(p.source); try { chestKeeper()?.closeStash(p, open.stash); } catch { /* sb-inventory went away */ } }
    sb.emit('housing:left', p, h.id);
    return { ok: true };
  }

  /** Someone at the door makes themselves heard by whoever is in (or by the resident, when they're close by). */
  function knock(p: SpellBoxPlayer, h: Home): Reply {
    if (!h.state.tenure) return no(p, 'nobodyHome');
    if (!atDoor(p, h)) return no(p, 'notHere');
    let heard = 0;
    for (const o of sb.getPlayers()) {
      if (o.source === p.source) continue;
      const w = world?.where(o.source);
      const inHome = insideOf.get(o.source) === h.id;
      const close = hasKey(o.citizenId, h) && !!w && distance(w, h.spot) <= 3000;
      if (!inHome && !close) continue;
      o.notify(tr(o, 'knocking', { name: nameOf(p), home: titleOf(h) }), 'info');
      heard += 1;
    }
    return { ok: true, message: tr(p, heard ? 'knocked' : 'knockedNoAnswer') };
  }

  async function openChest(p: SpellBoxPlayer, h: Home): Promise<Reply> {
    const keeper = chestKeeper();
    if (!keeper) return no(p, 'noChest');
    if (!mayOpenChest(p, h)) return no(p, 'noKey');
    if (!atChest(p, h)) return no(p, h.inside && !h.chest ? 'chestIndoors' : 'notHere');
    const stash = stashOf(h);
    try {
      // sb-inventory forgets stashes it didn't place when it restarts, so name ours every time.
      if (!keeper.defineStash({ id: stash, label: tr(p, 'chest.label', { home: titleOf(h) }), personal: false, slots: h.chestSlots || config.chest.slots, maxWeight: config.chest.maxWeight })) return no(p, 'noChest');
      const before = chests.get(p.source);
      if (before && before.stash !== stash) keeper.closeStash(p, before.stash);
      chests.set(p.source, { home: h.id, stash });
      const r = await keeper.openStash(p, stash);
      return r.ok ? { ok: true } : fail(r.reason);
    } catch (e) {
      log.error('opening a chest failed', e);
      return no(p, 'wentWrong');
    }
  }

  /** Someone who lost the place comes back for what was in its chest. */
  async function collectBelongings(p: SpellBoxPlayer, h: Home): Promise<Reply> {
    const keeper = chestKeeper();
    const prev = belongingsOf(p, h);
    if (!keeper || !prev) return no(p, 'nothingLeft');
    if (!atDoor(p, h)) return no(p, 'notHere');
    const stash = stashOf(h, prev.seq);
    try {
      if (!keeper.defineStash({ id: stash, label: tr(p, 'chest.belongings', { home: h.label }), personal: false, slots: h.chestSlots || config.chest.slots, maxWeight: config.chest.maxWeight })) return no(p, 'noChest');
      const before = chests.get(p.source);
      if (before && before.stash !== stash) keeper.closeStash(p, before.stash);
      chests.set(p.source, { home: h.id, stash });
      const r = await keeper.openStash(p, stash);
      return r.ok ? { ok: true } : fail(r.reason);
    } catch (e) {
      log.error('opening left belongings failed', e);
      return no(p, 'wentWrong');
    }
  }

  /* ---------------- forcing the door ---------------- */

  const mayForce = (p: SpellBoxPlayer) => config.forceEntry.jobs.includes(p.data.job.name) && p.data.job.onDuty && p.data.job.grade >= config.forceEntry.minGrade;
  const forced = (h: Home, by: SpellBoxPlayer, ministry: boolean) => {
    setLocked(h, false, by, 'forced');
    if (h.state.owner && h.state.owner !== by.citizenId) letter(h.state.owner, ministry ? 'forcedMinistry' : 'forced', { home: titleOf(h) }, 'warning');
  };
  function force(p: SpellBoxPlayer, h: Home): Reply {
    if (!mayForce(p)) return no(p, 'noKey');
    if (!h.state.tenure || !h.state.locked) return no(p, 'notLocked');
    if (!atDoor(p, h)) return no(p, 'notHere');
    forced(h, p, true);
    return { ok: true, message: tr(p, 'forcedOpen', { home: titleOf(h) }) };
  }

  const byDoor = (...names: (string | undefined)[]) => [...homes.values()].find((h) => h.door && names.includes(h.door));
  function doorTried(source: number, selector: string): void {
    const h = byDoor(selector);
    const p = live(source);
    if (!h || !p) return;
    if (!h.state.tenure) { p.notify(tr(p, 'noViewings'), 'info'); return; }
    if (hasKey(p.citizenId, h)) {
      setLocked(h, false, p, 'key');
      p.notify(tr(p, 'nowUnlocked', { home: titleOf(h) }), 'success');
      return;
    }
    if (config.alohomora && world?.allowUnlock) {
      try { if (world.allowUnlock(source, selector)) return; } catch (e) { log.error('letting someone pick a lock failed', e); }
    }
    p.notify(tr(p, 'lockHolds'), 'warning');
  }
  function doorOpened(source: number, door: { name?: string; id?: string; path?: string }): void {
    const h = byDoor(door.id, door.name, door.path);
    const p = live(source);
    if (!h || !p || !h.state.tenure || !h.state.locked) return;
    if (hasKey(p.citizenId, h)) setLocked(h, false, p, 'key'); else forced(h, p, false);
  }

  /* ---------------- callbacks from the page ---------------- */

  const homeOf = (id: string) => {
    const h = homes.get(id);
    if (!h) throw new Error('no such home');
    return h;
  };
  const answer = (p: SpellBoxPlayer, h: Home, r: Reply) => ({ ...r, view: viewFor(p, h) });
  const opts = (validate: (i: Record<string, unknown>) => unknown) => ({ validate: (v: unknown): any => { homeRef(v); return validate((v ?? {}) as Record<string, unknown>); }, perSecond: 6 });
  const guard = (p: SpellBoxPlayer, h: Home): Reply | null => blocked(h) ? no(p, 'busy') : canSee(p, h) ? null : no(p, 'notHere');

  sb.callbacks.register('sb-housing:view', (p, i: { home: string }) => {
    const h = homeOf(i.home);
    return guard(p, h) ?? { ok: true, view: viewFor(p, h) };
  }, opts((i) => ({ home: homeRef(i) })));

  sb.callbacks.register('sb-housing:close', (p, i: { home: string }) => {
    remote.get(p.source)?.delete(i.home);
    return { ok: true };
  }, opts((i) => ({ home: homeRef(i) })));

  sb.callbacks.register('sb-housing:take', async (p, i: { home: string; how: 'outright' | 'mortgage' | 'rent'; amount: number }) => {
    const h = homeOf(i.home);
    return answer(p, h, guard(p, h) ?? await take(p, h, i.how, i.amount));
  }, opts((i) => {
    if (i.how !== 'outright' && i.how !== 'mortgage' && i.how !== 'rent') throw new Error('bad how');
    return { home: homeRef(i), how: i.how, amount: int(i.amount, 0, Number.MAX_SAFE_INTEGER, 'amount') };
  }));

  sb.callbacks.register('sb-housing:lock', (p, i: { home: string; locked: boolean }) => {
    const h = homeOf(i.home);
    return answer(p, h, guard(p, h) ?? lock(p, h, i.locked));
  }, opts((i) => ({ home: homeRef(i), locked: i.locked === true })));

  sb.callbacks.register('sb-housing:key', (p, i: { home: string; action: 'give' | 'revoke' | 'return' | 'changeLocks'; target?: number; citizenId?: string }) => {
    const h = homeOf(i.home);
    return answer(p, h, guard(p, h) ?? keys(p, h, i.action, i));
  }, opts((i) => {
    if (!['give', 'revoke', 'return', 'changeLocks'].includes(i.action as string)) throw new Error('bad action');
    return {
      home: homeRef(i), action: i.action,
      ...(i.target !== undefined ? { target: int(i.target, 0, 1e9, 'target') } : {}),
      ...(typeof i.citizenId === 'string' ? { citizenId: i.citizenId.slice(0, 32) } : {}),
    };
  }));

  sb.callbacks.register('sb-housing:pay', async (p, i: { home: string; what: 'arrears' | 'mortgage' }) => {
    const h = homeOf(i.home);
    if (!livesIn(p.citizenId, h)) return answer(p, h, no(p, 'notYours'));
    const amount = i.what === 'mortgage' ? h.state.owed : h.state.arrears;
    const account = accountFor(p, amount);
    return answer(p, h, guard(p, h) ?? await settle<Reply>(h, i.what === 'mortgage' ? 'payoff' : i.what, p.citizenId, amount, account, () => {
      if (live(p.source)?.citizenId !== p.citizenId || !canSee(p, h)) return no(p, 'notHere');
      if (accountFor(p, amount) !== account) return no(p, 'wentWrong');
      return i.what === 'mortgage' ? payOff(p, h) : payArrears(p, h);
    }) ?? no(p, 'wentWrong'));
  }, opts((i) => ({ home: homeRef(i), what: i.what === 'mortgage' ? 'mortgage' : 'arrears' })));

  sb.callbacks.register('sb-housing:leave', async (p, i: { home: string }) => {
    const h = homeOf(i.home);
    if (!livesIn(p.citizenId, h)) return answer(p, h, no(p, 'notYours'));
    const amount = h.state.tenure === 'rent' ? 0 : refundOf(h);
    return answer(p, h, guard(p, h) ?? await settle<Reply>(h, 'leave', p.citizenId, amount, 'gringotts', () => {
      if (live(p.source)?.citizenId !== p.citizenId || !canSee(p, h)) return no(p, 'notHere');
      return leave(p, h);
    }) ?? no(p, 'wentWrong'));
  }, opts((i) => ({ home: homeRef(i) })));

  sb.callbacks.register('sb-housing:transfer', async (p, i: { home: string; target: number; price: number }) => {
    const h = homeOf(i.home);
    return answer(p, h, guard(p, h) ?? await transfer(p, h, i.target, i.price));
  }, opts((i) => ({ home: homeRef(i), target: int(i.target, 0, 1e9, 'target'), price: int(i.price, 0, Number.MAX_SAFE_INTEGER, 'price') })));

  sb.callbacks.register('sb-housing:plate', (p, i: { home: string; text: string }) => {
    const h = homeOf(i.home);
    return answer(p, h, guard(p, h) ?? plate(p, h, i.text));
  }, opts((i) => ({ home: homeRef(i), text: typeof i.text === 'string' ? i.text.slice(0, 60) : '' })));

  sb.callbacks.register('sb-housing:go', async (p, i: { home: string; where: 'in' | 'out' | 'chest' | 'belongings' | 'knock' }) => {
    const h = homeOf(i.home);
    const r = i.where === 'in' ? enter(p, h) : i.where === 'out' ? goOut(p, h) : i.where === 'chest' ? await openChest(p, h) : i.where === 'belongings' ? await collectBelongings(p, h) : knock(p, h);
    // Going somewhere closes the page: no view comes back with a yes.
    return r.ok && i.where !== 'knock' ? { ...r, closed: true } : answer(p, h, r);
  }, opts((i) => {
    if (!['in', 'out', 'chest', 'belongings', 'knock'].includes(i.where as string)) throw new Error('bad where');
    return { home: homeRef(i), where: i.where };
  }));

  /* ---------------- coming and going from the server ---------------- */

  const remember = (p: SpellBoxPlayer) => {
    const id = p.metadata.get<string | null>('housing.inside');
    if (typeof id === 'string' && homes.get(id)?.inside) insideOf.set(p.source, id);
    else if (id) p.metadata.set('housing.inside', null);
  };
  sb.on('player:loaded', (player) => remember(live(player.source) ?? player));
  // We may be starting (again) with people already indoors.
  for (const p of sb.getPlayers()) remember(p);
  sb.on('player:unloaded', (_c, source) => {
    insideOf.delete(source); remote.delete(source); chests.delete(source);
  });

  /* ---------------- the 3rd eye ---------------- */

  let eyeAt: SpellBoxThirdEyeApi | undefined;
  let zones = 0;
  const told = (p: SpellBoxPlayer, r: Reply) => {
    if (!r.ok) p.notify(r.reason, 'error'); else if (r.message) p.notify(r.message, 'success');
    return r.ok;
  };
  const eyeZones = (eye: SpellBoxThirdEyeApi, h: Home) => {
    const zone = (spot: Spot) => ({ center: { x: spot.x, y: spot.y, z: spot.z }, radius: h.reach, ...(spot.area && spot.area !== 'Overland' ? { areaId: spot.area } : {}) });
    const d = h.reach + SLACK;
    const who = (ctx: { player: SpellBoxPlayer }) => live(ctx.player.source);
    const page = { name: 'home', label: 'housing.eye.home', icon: 'home', order: 1, distance: d, onSelect: async (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); if (p) told(p, await openFor(p, h) as Reply); } };
    const lockOpts = [
      { name: 'unlock', label: 'housing.eye.unlock', icon: 'key', order: 3, distance: d, canInteract: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); return !!p && !!h.state.tenure && h.state.locked && (hasKey(p.citizenId, h) || isAdmin(p)); }, onSelect: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); if (p) told(p, lock(p, h, false)); } },
      { name: 'lock', label: 'housing.eye.lock', icon: 'lock', order: 3, distance: d, canInteract: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); return !!p && !!h.state.tenure && !h.state.locked && (hasKey(p.citizenId, h) || isAdmin(p)); }, onSelect: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); if (p) told(p, lock(p, h, true)); } },
    ];
    const chestOpt = (inHere: (p: SpellBoxPlayer) => boolean) => ({
      name: 'chest', label: 'housing.eye.chest', icon: 'box', order: 4, distance: d,
      canInteract: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); return !!p && !!chestKeeper() && mayOpenChest(p, h) && inHere(p); },
      onSelect: async (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); if (p) told(p, await openChest(p, h)); },
    });
    let n = 0;
    eye.addSphereZone(zone(h.spot), [
      page,
      { name: 'enter', label: 'housing.eye.enter', icon: 'door', order: 2, distance: d, canInteract: (ctx) => { const p = who(ctx); return !!p && !!h.inside && !indoors(p, h); }, onSelect: (ctx) => { const p = who(ctx); if (p) told(p, enter(p, h)); } },
      ...lockOpts,
      ...(!h.chest && !h.inside ? [chestOpt(() => true)] : []),
      { name: 'knock', label: 'housing.eye.knock', icon: 'bell', order: 5, distance: d, cooldown: 10, canInteract: (ctx) => { const p = who(ctx); return !!p && !!h.state.tenure && !hasKey(p.citizenId, h); }, onSelect: (ctx) => { const p = who(ctx); if (p) told(p, knock(p, h)); } },
      { name: 'belongings', label: 'housing.eye.belongings', icon: 'box', order: 6, distance: d, canInteract: (ctx) => { const p = who(ctx); return !!p && !!chestKeeper() && !!belongingsOf(p, h); }, onSelect: async (ctx) => { const p = who(ctx); if (p) told(p, await collectBelongings(p, h)); } },
      {
        name: 'force', label: 'housing.eye.force', icon: 'shield', order: 7, distance: d,
        prompt: { type: 'confirm', text: 'housing.eye.forceSure' },
        canInteract: (ctx) => { const p = who(ctx); return !!p && mayForce(p) && !!h.state.tenure && h.state.locked && !hasKey(p.citizenId, h); },
        onSelect: (ctx) => { const p = who(ctx); if (p) told(p, force(p, h)); },
      },
    ], { resource: 'sb-housing', id: `home:${h.id}:door` });
    n += 1;
    if (h.inside) {
      // Several homes can share one set of rooms (each in its own world), so every option asks whose rooms these are.
      const mine = (p: SpellBoxPlayer) => indoors(p, h);
      eye.addSphereZone(zone(h.inside), [
        { ...page, canInteract: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); return !!p && mine(p); } },
        { name: 'leave', label: 'housing.eye.leave', icon: 'logout', order: 2, distance: d, canInteract: (ctx) => { const p = who(ctx); return !!p && mine(p); }, onSelect: (ctx) => { const p = who(ctx); if (p) told(p, goOut(p, h)); } },
        ...lockOpts.map((o) => ({ ...o, canInteract: (ctx: { player: SpellBoxPlayer }) => { const p = who(ctx); return !!p && mine(p) && o.canInteract(ctx); } })),
        ...(!h.chest ? [chestOpt(mine)] : []),
      ], { resource: 'sb-housing', id: `home:${h.id}:inside` });
      n += 1;
    }
    if (h.chest) {
      eye.addSphereZone(zone(h.chest), [chestOpt((p) => !h.inside || !h.world || indoors(p, h))], { resource: 'sb-housing', id: `home:${h.id}:chest` });
      n += 1;
    }
    return n;
  };
  const hookEye = (): boolean => {
    let eye: SpellBoxThirdEyeApi | undefined;
    try { eye = options.eye?.(); } catch { eye = undefined; }
    if (!eye) { eyeAt = undefined; return false; }
    try {
      // The eye forgets everything when it restarts, so check our doors are still on it.
      const ours = eye.list().filter((r) => r.resource === 'sb-housing').length;
      if (eye === eyeAt && ours === zones) return true;
      eye.removeResource('sb-housing');
      zones = 0;
      for (const h of homes.values()) zones += eyeZones(eye, h);
      eyeAt = eye;
      return true;
    } catch (e) {
      log.error('putting the front doors on the 3rd eye failed', e);
      return false;
    }
  };
  /** A home was put up, moved or taken down: do the eye again from scratch (staff work, so it's rare). */
  const reEye = () => { eyeAt = undefined; hookEye(); };
  hookEye();
  sb.every(10_000, () => { hookEye(); });

  /* ---------------- the quick menu ---------------- */

  onMenu(sb, (menu) => menu.registerEntry({
    id: 'housing:home', label: 'housing.menu.home', description: 'housing.menu.homeSub', glyph: 'home', section: 'you', order: 60, command: 'myhome',
    visible: (p) => [...homes.values()].some((h) => hasKey(p.citizenId, h)),
  }));

  /* ---------------- commands ---------------- */

  const say = (source: number, msg: string) => sb.sendChat(source, msg);

  sb.commands.register('home', { help: 'housing.help.home' }, async (p, _a, source) => {
    const h = nearest(p!);
    if (!h) return say(source, tr(p!, 'noDoor'));
    const r = await openFor(p!, h);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('myhome', { help: 'housing.help.myhome' }, async (p, _a, source) => {
    const player = p!;
    const mine = [...homes.values()].filter((h) => hasKey(player.citizenId, h));
    if (!mine.length) return say(source, tr(player, 'noHome'));
    let h = mine[0]!;
    if (mine.length > 1) {
      const pick = await player.ui.menu(tr(player, 'myHomes'), mine.map((x) => ({
        label: titleOf(x), value: x.id,
        description: livesIn(player.citizenId, x) ? tr(player, `tenure.${x.state.tenure}`) : tr(player, 'keyOf', { name: x.state.ownerName ?? '' }),
      })));
      const picked = pick ? homes.get(pick) : undefined;
      const still = live(source);
      if (!picked || !still || !hasKey(still.citizenId, picked)) return;
      h = picked;
    }
    await openFor(live(source) ?? player, h, true);
  });

  const slug = (label: string) => {
    const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || 'home';
    let id = base;
    for (let n = 2; homes.has(id); n++) id = `${base}_${n}`;
    return id;
  };
  const spotText = (s: Spot) => `${s.area} ${Math.round(s.x)}, ${Math.round(s.y)}, ${Math.round(s.z)}`;
  const describe = (h: Home) => {
    const s = h.state;
    const who = s.tenure ? `${s.ownerName} (${s.tenure}${s.missed ? `, ${s.missed} missed` : ''})` : 'empty';
    const bits = [h.door ? 'real door' : '', h.inside ? (h.world ? `inside, world ${h.world}` : 'inside') : '', h.chest ? 'chest spot' : ''].filter(Boolean).join(', ');
    return `${h.id}: ${h.label}. ${h.price ? formatCoins(h.price, 'short') : 'not for sale'} / rent ${h.rent ? formatCoins(h.rent, 'short') : 'none'}. ${who}${bits ? `. ${bits}` : ''}${h.fromConfig ? ' [config]' : ''}`;
  };
  const USAGE = '/homeadmin create <price> <rent> <name> | list | settlements | settle <id> <reference> paid|unpaid | info <id> | move <id> | inside <id> [private|shared|none] | chest <id> [none | slots <n>] | door <id> [none|<door>] | price <id> <amount> | rent <id> <amount> | rename <id> <name> | reach <id> <cm> | setowner <id> <player> | evict <id> | collect <id> | goto <id> | remove <id>';
  /** Doors a staff member's game listed for /homeadmin door, waiting for them to pick one. */
  const doorAsks = new Map<number, string>();

  const settlementAction = (h: Home, entry: NonNullable<HomeState['settlement']>) => {
    const kind = entry.action ?? entry.ref.split('/')[2] ?? 'unknown';
    // Before 0.2.40 both a new deposit and an early payoff used "mortgage".
    return kind === 'mortgage' && h.state.tenure === 'mortgage' ? 'payoff' : kind;
  };

  async function resolveSettlement(h: Home, ref: string, outcome: 'paid' | 'unpaid', by: string) {
    const entry = h.state.settlement;
    if (!entry || entry.ref !== ref || dealing.has(h.id)) return 'No matching paused settlement. Check /homeadmin settlements.';
    const action = settlementAction(h, entry);
    const next: HomeState | undefined = outcome === 'unpaid' ? { ...h.state } : entry.paidState ?? paidState(h, action, entry.payer, entry.amount, entry.recipient);
    if (!next) return 'Cannot reconstruct the original terms. The settlement is still paused.';
    delete next.settlement;
    dealing.add(h.id);
    try {
      try { await store.checkpoint(h.id, next); }
      catch (e) {
        log.error(`Settlement ${ref} write unconfirmed for ${by} (${outcome})`, e);
        return 'Could not confirm the save. Check the record before trying again.';
      }
      const old = h.state;
      h.state = next;
      log.info(`${by} resolved ${ref} as ${outcome}: ${action} ${entry.payer} ${entry.account} ${entry.amount} Knuts`);
      if (old.owner && old.owner !== next.owner) {
        shutChests(h);
        for (const [source, id] of [...insideOf]) if (id === h.id && live(source)?.citizenId !== next.owner) putOut(source, h);
      }
      applyDoor(h);
      refresh(h);
      return `Resolved ${ref} as ${outcome}. No money moved.`;
    } finally { dealing.delete(h.id); }
  }

  sb.commands.register('homeadmin', { help: 'housing.cmd.homeadmin', permission: 'admin.housing' }, async (p, args, source) => {
    const [sub, id, ...rest] = args;
    const h = id ? homes.get(id) : undefined;
    if (sub === 'settlements' || sub === 'settle') {
      const actor = p ? `${nameOf(p)} (${p.citizenId})` : 'console';
      log.info(`${actor} used /homeadmin ${args.join(' ')}`);
      if (sub === 'settlements') {
        let count = 0;
        for (const home of homes.values()) {
          const entry = home.state.settlement;
          if (!entry || dealing.has(home.id)) continue;
          const recipient = entry.recipient ? ` to ${entry.recipient}` : '';
          say(source, `${home.id} ${entry.ref} ${settlementAction(home, entry)} payer ${entry.payer}${recipient} ${entry.account} ${formatCoins(entry.amount, 'short')}`);
          count++;
        }
        if (!count) say(source, 'No paused housing settlements.');
        return;
      }
      const [ref, outcome] = rest;
      if (!h || !ref || rest.length !== 2 || (outcome !== 'paid' && outcome !== 'unpaid')) {
        return say(source, '/homeadmin settle <id> <reference> paid|unpaid');
      }
      return say(source, await resolveSettlement(h, ref, outcome, actor));
    }
    if (h && blocked(h) && sub !== 'info') return say(source, 'This home has a pending transaction.');
    const by = p ? nameOf(p) : 'console';
    const need = () => { say(source, id ? `No home called ${id}. Try /homeadmin list.` : `Which home? /homeadmin ${sub} <id>`); };
    const placedOnly = () => { say(source, `${h!.id} lives in config/housing.json; change it there.`); };
    const here = (): Spot | null => {
      const w = p ? world?.where(p.source) : null;
      return w ? { area: w.area, x: w.x, y: w.y, z: w.z, ...(w.yaw !== undefined ? { yaw: w.yaw } : {}) } : null;
    };
    const changed = async (home: Home) => { await store.place(home, by); reEye(); refresh(home); };
    switch (sub) {
      case 'create': {
        const price = parseCoins(id ?? '');
        const rent = parseCoins(rest[0] ?? '');
        const label = rest.slice(1).join(' ').trim();
        if (price === null || rent === null || price < 0 || rent < 0 || !label || label.length > 64) return say(source, '/homeadmin create <price> <rent> <name>   e.g. /homeadmin create 400g 12g Number Four, High Street   (0 for not for sale, or not to let)');
        if (price === 0 && rent === 0) return say(source, 'A home needs a price, a rent, or both.');
        const spot = here();
        if (!spot) return say(source, 'Stand at the front door with a character first.');
        const home: Home = { id: slug(label), label, spot, reach: config.reach, price, rent, door: null, inside: null, world: 0, chest: null, chestSlots: 0, fromConfig: false, state: emptyState() };
        homes.set(home.id, home);
        await changed(home);
        return say(source, `Put up ${describe(home)} Next: /homeadmin door ${home.id} to lock a real door, or /homeadmin inside ${home.id} from where people should arrive indoors.`);
      }
      case 'list': {
        if (!homes.size) return say(source, 'No homes yet. Stand at a front door and use /homeadmin create <price> <rent> <name>.');
        for (const x of homes.values()) say(source, describe(x));
        return;
      }
      case 'info': {
        if (!h) return need();
        say(source, describe(h));
        say(source, `Door spot ${spotText(h.spot)}, reach ${h.reach} cm${h.door ? `. Door ${h.door}` : ''}${h.inside ? `. Inside ${spotText(h.inside)}` : ''}${h.chest ? `. Chest ${spotText(h.chest)}` : ''}`);
        if (h.state.tenure) say(source, `Keys: ${h.state.keys.map((k) => k.name).join(', ') || 'none'}. ${h.state.locked ? 'Locked' : 'Unlocked'}. Next payment ${h.state.nextDue ?? 'none'}, arrears ${formatCoins(h.state.arrears, 'short')}, owed ${formatCoins(h.state.owed, 'short')}.`);
        return;
      }
      case 'move': case 'inside': case 'chest': case 'door': case 'price': case 'rent': case 'rename': case 'reach': case 'remove': {
        if (!h) return need();
        if (h.fromConfig) return placedOnly();
        if (sub === 'move') {
          const spot = here();
          if (!spot) return say(source, 'Stand at the new front door with a character first.');
          h.spot = spot;
          await changed(h);
          return say(source, `${h.label}'s front door is now at ${spotText(spot)}.`);
        }
        if (sub === 'inside') {
          const mode = rest[0] ?? 'shared';
          if (!['private', 'shared', 'none'].includes(mode)) return say(source, `/homeadmin inside ${h.id} [private|shared|none]   private gives the home its own world, so several homes can use the same rooms`);
          if (mode === 'none') { h.inside = null; h.world = 0; }
          else {
            const spot = here();
            if (!spot) return say(source, 'Stand where people should arrive indoors with a character first.');
            h.inside = spot;
            h.world = mode === 'private' ? (h.world || Math.max(config.worldBase, ...[...homes.values()].map((x) => x.world)) + 1) : 0;
          }
          for (const [s, at] of [...insideOf]) if (at === h.id && !h.inside) insideOf.delete(s);
          await changed(h);
          return say(source, h.inside ? `"Go inside" at ${h.label} now arrives at ${spotText(h.inside)}${h.world ? ` in its own world (${h.world})` : ''}.` : `${h.label} has no "Go inside" now.`);
        }
        if (sub === 'chest') {
          if (rest[0] === 'none') h.chest = null;
          else if (rest[0] === 'slots') {
            const n = Number(rest[1]);
            if (!Number.isInteger(n) || n < 1 || n > 200) return say(source, `/homeadmin chest ${h.id} slots <1-200>`);
            h.chestSlots = n;
            await changed(h);
            return say(source, `${h.label}'s chest holds ${n} slots now.`);
          } else {
            const spot = here();
            if (!spot) return say(source, 'Stand where the chest is with a character first.');
            h.chest = spot;
          }
          await changed(h);
          return say(source, h.chest ? `${h.label}'s chest is at ${spotText(h.chest)}.` : `${h.label}'s chest is opened from ${h.inside ? 'just inside the door' : 'the front door'} now.`);
        }
        if (sub === 'door') {
          const sel = rest.join(' ').trim();
          if (!sel) {
            if (!p) return say(source, `/homeadmin door ${h.id} <door id, name or asset path | none>`);
            doorAsks.set(source, h.id);
            p.push('housing:doors', { home: h.id });
            return say(source, 'Looking for doors near you...');
          }
          if (h.door && world?.door) { try { world.door(h.door, null); } catch { /* it was never held */ } }
          h.door = sel === 'none' ? null : sel.slice(0, 255);
          await changed(h);
          applyDoor(h);
          return say(source, h.door ? `${h.label} locks ${h.door} now.` : `${h.label} no longer locks a door of the game's.`);
        }
        if (sub === 'price' || sub === 'rent') {
          const amount = parseCoins(rest.join(' '));
          if (amount === null || amount < 0) return say(source, `/homeadmin ${sub} ${h.id} <amount, like 400g or "12g 8s"; 0 for none>`);
          if ((sub === 'price' ? amount : h.price) === 0 && (sub === 'rent' ? amount : h.rent) === 0) return say(source, 'A home needs a price, a rent, or both.');
          if (sub === 'price') h.price = amount; else h.rent = amount;
          await changed(h);
          return say(source, `${h.label}: ${sub} is ${amount ? formatCoins(amount, 'short') : 'off'} now.${h.state.tenure ? ' Whoever lives there keeps the terms they moved in on.' : ''}`);
        }
        if (sub === 'rename') {
          const label = rest.join(' ').trim();
          if (!label || label.length > 64) return say(source, `/homeadmin rename ${h.id} <name, up to 64 letters>`);
          h.label = label;
          await changed(h);
          return say(source, `${h.id} is now called ${label}.`);
        }
        if (sub === 'reach') {
          const n = Number(rest[0]);
          if (!(n >= 50 && n <= 5000)) return say(source, `/homeadmin reach ${h.id} <50-5000 cm>`);
          h.reach = n;
          await changed(h);
          return say(source, `${h.label}: reach is ${n} cm now.`);
        }
        // remove
        if (h.state.tenure) return say(source, `${h.state.ownerName} lives in ${h.label}. /homeadmin evict ${h.id} first.`);
        if (h.door && world?.door) { try { world.door(h.door, null); } catch { /* it was never held */ } }
        homes.delete(h.id);
        await store.remove(h.id);
        reEye();
        return say(source, `Took down ${h.label}. Anything left in its chest stays in the database under ${stashOf(h)}.`);
      }
      case 'setowner': {
        if (!h) return need();
        const t = sb.findPlayer(rest[0]);
        if (!t) return say(source, `/homeadmin setowner ${h.id} <player: session number, Spell-Box id or citizen id> (they have to be in play)`);
        if (h.state.owner === t.citizenId) return say(source, `${nameOf(t)} already lives there.`);
        if (h.state.tenure) vacate(h, 'staff');
        moveIn(h, { citizenId: t.citizenId, name: nameOf(t) }, 'owned');
        // A gift from staff: nothing was paid, so selling it back to the Ministry pays nothing.
        note(h, 'bought', 0);
        save(h);
        applyDoor(h);
        sb.emit('housing:movedIn', h.id, t.citizenId, 'owned');
        t.notify(tr(t, 'deedReceived', { home: h.label }), 'success');
        refresh(h);
        return say(source, `${h.label} belongs to ${nameOf(t)} now. It's a gift: selling it back to the Ministry pays them nothing.`);
      }
      case 'evict': {
        if (!h) return need();
        if (!h.state.tenure) return say(source, `Nobody lives in ${h.label}.`);
        const who = h.state.ownerName;
        const owner = h.state.owner!;
        vacate(h, 'staff');
        letter(owner, 'staffEvicted', { home: h.label, days: config.chest.keepDays }, 'error');
        return say(source, `${who} is out of ${h.label}, and it's back on the market.`);
      }
      case 'collect': {
        if (!h) return need();
        if (!h.state.nextDue) return say(source, `${h.label} has no payment coming.`);
        h.state.nextDue = now().toISOString();
        await collect(h);
        return say(source, `Collected. ${describe(h)}`);
      }
      case 'goto': {
        if (!h) return need();
        if (!p || !world?.move?.(p.source, h.spot, 0)) return say(source, 'Could not take you there.');
        return;
      }
      default: return say(source, USAGE);
    }
  });

  /** The staff member's game answers /homeadmin door with the doors it can see around them. */
  sb.callbacks.register('sb-housing:doors', async (p, i: { home: string; doors: { name: string; id: string; dist: number }[] }) => {
    const h = homes.get(i.home);
    if (!isAdmin(p) || !h || h.fromConfig || doorAsks.get(p.source) !== h.id) return { ok: false };
    doorAsks.delete(p.source);
    if (!i.doors.length) { say(p.source, 'No doors of the game\'s within a few metres. Stand right at one and try again.'); return { ok: true }; }
    const pick = await p.ui.menu(`${h.label}: which door?`, i.doors.map((d) => ({ label: d.name, description: `${(d.dist / 100).toFixed(1)} m away`, value: d.id || d.name })));
    const still = live(p.source);
    if (!pick || !still || !isAdmin(still) || homes.get(h.id) !== h) return { ok: true };
    if (h.door && world?.door) { try { world.door(h.door, null); } catch { /* it was never held */ } }
    h.door = pick;
    await store.place(h, nameOf(still));
    applyDoor(h);
    refresh(h);
    say(p.source, `${h.label} locks ${pick} now. Whoever lives there locks and unlocks it for real.`);
    return { ok: true };
  }, {
    perSecond: 2,
    validate: (v: unknown): any => {
      const i = (v ?? {}) as Record<string, unknown>;
      if (!Array.isArray(i.doors)) throw new Error('bad doors');
      return {
        home: homeRef(i),
        doors: i.doors.slice(0, 12).map((d: any) => ({ name: String(d?.name ?? '').slice(0, 120), id: String(d?.id ?? '').slice(0, 255), dist: Number(d?.dist) || 0 })).filter((d) => d.name),
      };
    },
  });

  /* ---------------- the export other resources use ---------------- */

  const api: SpellBoxHousingApi = {
    list: () => [...homes.values()].map(info),
    get: (id) => { const h = homes.get(id); return h ? info(h) : undefined; },
    homesOf: (citizenId) => [...homes.values()].filter((h) => h.state.owner === citizenId).map(info),
    hasKey: (citizenId, id) => { const h = homes.get(id); return !!h && hasKey(citizenId, h); },
    inside: (player) => insideOf.get(player.source) ?? null,
    open: async (player, id) => {
      const h = homes.get(id);
      const p = live(player.source);
      if (!h || !p) return { ok: false, reason: 'no such home' };
      return openFor(p, h, true);
    },
    setLocked: (id, locked) => {
      const h = homes.get(id);
      if (!h || blocked(h) || !h.state.tenure) return false;
      setLocked(h, !!locked, null, 'system');
      return true;
    },
    evict: async (id) => {
      const h = homes.get(id);
      if (!h || blocked(h) || !h.state.tenure) return false;
      const owner = h.state.owner!;
      vacate(h, 'staff');
      letter(owner, 'staffEvicted', { home: h.label, days: config.chest.keepDays }, 'error');
      return true;
    },
    canBuy: (check) => { checks.push(check); },
  };

  log.info(`${homes.size} ${homes.size === 1 ? 'home' : 'homes'} on the books`);
  return { api, config, hookEye, tick, doorTried, doorOpened, applyDoors, releaseDoors, flush: () => store.flush() };
}
