import {
  formatCoins, getAdmin, getAuror, getJobs, getThirdEye, onMenu,
  type EyeOption, type HealerPower, type MenuItem, type MungosCasualty, type MungosPatient, type MungosRecord, type MungosRemedy, type Result,
  type SpellBoxPlayer, type SpellBoxServerApi, type SpellBoxStMungosApi, type TranslationVars, type WoundCause,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { mungosSchema, DEFAULTS, POWERS, type MungosConfig, type Power, type Spot } from './config.js';
import { MungosStore, newRef, type Place } from './store.js';
import { locales } from '../locales/index.js';

/** The game, as sb-stmungos needs it. main.ts fills this in from ArcaneMP; tests bring their own. */
export interface MungosWorld {
  position(source: number): Spot | null;
  virtualWorld(source: number): number | null;
  area(source: number): string | null;
  /** Health right now and at its fullest, or null when the game hasn't said yet. */
  vitals(source: number): { hp: number; max: number } | null;
  isDead(source: number): boolean;
  /** true keeps them where they fall instead of the game's own respawn. false hands that back to the game. */
  holdDeath(source: number, on: boolean): void;
  /** Stands a fallen player up where they lie, at this share of full health (1 to 100). False when they aren't down. */
  revive(source: number, share: number): boolean;
  /** Respawns a fallen player at a spot (or their usual spawn). False when they aren't down. */
  respawn(source: number, at: Spot | null): boolean;
  /** Gives back a share of full health (8 is 8%). False when nothing changed. */
  heal(source: number, share: number): boolean;
  /** Sets health to a share of full health. */
  setHealth(source: number, share: number): void;
  /** Keeps them within `radius` cm of `at`. */
  hold(source: number, at: Spot, radius: number): boolean;
  release(source: number): void;
  teleport(source: number, at: Spot): void;
}

export interface MungosOptions {
  resourceDir?: string;
  config?: unknown;
  world?: MungosWorld;
  clock?: () => number;
  /** How long a body gets to arrive in the world before it's moved or held (ms). Tests use 0. */
  settleMs?: number;
}

export interface Mungos {
  api: SpellBoxStMungosApi;
  config: MungosConfig;
  store: MungosStore;
  /** The game says this player just fell. Returns true when they're now waiting for a Healer (the fall is held). */
  died(source: number, cause: WoundCause): boolean;
  /** Another player's spell just struck this one down (the next fall is put down to a curse). */
  struck(source: number): void;
  /** The game says this player is back on their feet (a revive or a respawn landed). */
  stoodUp(source: number): void;
  /** One pass of the clocks. Runs every 5 seconds by itself. */
  tick(): Promise<void>;
  /** Adds the Healer options to the 3rd eye (again, after sb-3rdeye restarts). */
  attachEye(): boolean;
  /** The resource is stopping: nobody is left lying there, and resting time is written down. */
  flush(): void;
}

type Fail = { ok: false; reason: string };
const OK: Result = { ok: true };
const fail = (reason: string): Fail => ({ ok: false, reason });
const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const first = (p: SpellBoxPlayer) => p.data.charinfo.firstName;
const dist = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const HOSPITAL = "St Mungo's";
const SPELL_REVIVE = 'rennervate';
const SPELL_TREAT = 'episkey';

/** A world where nothing moves: for servers (and tests) that run sb-stmungos without the game. */
const NO_WORLD: MungosWorld = {
  position: () => null, area: () => null, virtualWorld: () => null, vitals: () => null, isDead: () => false, holdDeath: () => {}, revive: () => false,
  respawn: () => false, heal: () => false, setHealth: () => {}, hold: () => false, release: () => {}, teleport: () => {},
};

interface Down { citizenId: string; source: number; name: string; cause: WoundCause; since: number; until: number; at: Spot | null; claimedBy: string | null; claimantId: string | null }
interface Rest { citizenId: string; name: string; bed: string | null; secondsLeft: number; since: number; tickedAt: number; lastSaved: number }
interface Meta { down?: boolean; cause?: WoundCause; rest?: { bed: string | null; secondsLeft: number; since: number } | null }

/**
 * sb-stmungos: St Mungo's Hospital for Magical Maladies and Injuries. A player who falls lies
 * wounded where they fell until a Healer brings them round, or they're carried to a ward bed.
 * Healers (jobs listed in config `staff`) get powers by grade. Patient notes, beds and the fund
 * are kept in the database; who's wounded or resting lives on the character.
 */
export async function register(sb: SpellBoxServerApi, options: MungosOptions = {}): Promise<Mungos> {
  const log = sb.logger('sb-stmungos');
  const clock = options.clock ?? Date.now;
  const world = options.world ?? NO_WORLD;
  const config: MungosConfig = options.config !== undefined || !options.resourceDir
    ? (() => { const r = mungosSchema.safeParse(options.config ?? DEFAULTS); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'stmungos', mungosSchema, DEFAULTS, (m) => log.info(m));

  sb.i18n.register('sb-stmungos', locales);
  // The two potions Healers work with, for servers where nothing else brews them. Whoever defined them first keeps them.
  if (!sb.items.get('essence_of_dittany')) {
    sb.items.define('essence_of_dittany', { label: 'Essence of Dittany', weight: 150, stack: true, usable: false, consume: false, category: 'potion', description: 'A few drops close an open wound. Healers never go without it.' });
  }
  if (!sb.items.get('blood_replenishing_potion')) {
    sb.items.define('blood_replenishing_potion', { label: 'Blood-Replenishing Potion', weight: 200, stack: true, usable: false, consume: false, category: 'potion', description: "Puts back what a bad wound took. St Mungo's keeps it by the crate." });
  }

  for (const job of Object.keys(config.staff)) if (!sb.jobs.get(job)) log.warn(`config staff.${job}: there's no "${job}" job in sb-core's jobs.json, so nobody gets those powers`);

  await MungosStore.migrate(sb);
  const store = new MungosStore(sb, clock);

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`mungos.${key}`, vars);
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'long', p.language());
  const itemLabel = (who: SpellBoxPlayer | number | string, item: string) => sb.i18n.label(typeof who === 'object' ? who.source : who, `core.item.${item}`, sb.items.get(item)?.label ?? item);
  const staffLog = (action: string, target: string | null, detail: string, by: SpellBoxPlayer | undefined) => {
    try { getAdmin()?.log(action, target, detail, by ? fullName(by) : HOSPITAL); } catch { /* sb-admin is optional */ }
  };
  const still = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;
  const settle = options.settleMs ?? 3000;
  const later = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms) as unknown as { unref?: () => void }; t.unref?.(); };
  const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

  /* ================================================================== powers */

  const powersOf = (p: SpellBoxPlayer): HealerPower[] => {
    const job = p.data.job;
    const staff = config.staff[job.name];
    if (!staff || (config.dutyRequired && !job.onDuty)) return [];
    return POWERS.filter((x) => staff[x] !== undefined && job.grade >= staff[x]!);
  };
  const can = (p: SpellBoxPlayer, power: Power) => powersOf(p).includes(power);
  const isHealer = (p: SpellBoxPlayer) => !!config.staff[p.data.job.name];
  const available = (p: SpellBoxPlayer) => !down.has(p.citizenId) && !resting.has(p.citizenId) && !world.isDead(p.source);
  const responder = (p: SpellBoxPlayer) => available(p) && can(p, 'revive');
  const onDuty = () => sb.getPlayers().filter(responder);
  const authorised = (p: SpellBoxPlayer, power: Power) => {
    const current = sb.getPlayer(p.source);
    return current?.citizenId === p.citizenId && can(current, power);
  };
  const noPower = (p: SpellBoxPlayer) => tr(p, isHealer(p) && config.dutyRequired && !p.data.job.onDuty ? 'offDuty' : 'noPower');

  const near = (a: SpellBoxPlayer, b: SpellBoxPlayer) => {
    const pa = world.position(a.source), pb = world.position(b.source);
    const area = world.area(a.source), instance = world.virtualWorld(a.source);
    return !!area?.trim() && area === world.area(b.source) && Number.isInteger(instance) && instance === world.virtualWorld(b.source)
      && !!pa && !!pb && dist(pa, pb) <= config.reach;
  };

  /* ================================================================== remedies */

  const remedies = new Map<string, MungosRemedy>();
  for (const [item, m] of Object.entries(config.remedies)) remedies.set(item, { item, heal: m.heal, revive: m.revive, castMs: m.castMs, source: 'config' });
  /** The remedies this player carries that exist on this server, best first. */
  const carried = (p: SpellBoxPlayer, need: 'revive' | 'heal') => [...remedies.values()]
    .filter((m) => (need === 'revive' ? m.revive !== null : m.heal > 0) && !!sb.items.get(m.item) && p.items.count(m.item) > 0)
    .sort((a, b) => (need === 'revive' ? (b.revive ?? 0) - (a.revive ?? 0) : b.heal - a.heal));

  /* ================================================================== state on the character */

  const down = new Map<string, Down>();
  const resting = new Map<string, Rest>();
  const exempt = new Set<number>();
  /** Patients someone is bent over right now, so two Healers don't both spend a potion on one. */
  const tending = new Set<string>();
  const cursed = new Map<number, number>();
  const episkey = new Map<string, number>();
  const paid = new Map<string, number>();
  /** Health to set once the game says they're standing again (a respawn starts full). */
  const pendingHealth = new Map<number, number>();
  let places: Place[] = await store.places();

  const meta = (p: SpellBoxPlayer): Meta => ({ ...(p.metadata.get<Meta>('mungos') ?? {}) });
  const setMeta = (p: SpellBoxPlayer, m: Meta) => p.metadata.set('mungos', m);
  const isWounded = (p: SpellBoxPlayer) => down.has(p.citizenId);
  const lawHolds = (p: SpellBoxPlayer) => { try { const a = getAuror(); return !!a && (a.isRestrained(p) || !!a.custody(p.citizenId)); } catch { return false; } };
  const eyeOff = (p: SpellBoxPlayer, off: boolean) => { if (off || !lawHolds(p)) try { getThirdEye()?.setPlayerEnabled(p, !off); } catch { /* sb-3rdeye is optional */ } };

  const waitLeft = (d: Down) => {
    const wait = onDuty().length > 0 ? config.wounded.waitSeconds : config.wounded.waitSecondsNoHealers;
    return Math.max(0, Math.ceil((d.since + wait * 1000 - clock()) / 1000));
  };
  const bedLabel = (name: string | null) => (name ? places.find((x) => x.name === name)?.label ?? name : null);

  const pushState = (p: SpellBoxPlayer) => {
    const d = down.get(p.citizenId);
    const r = resting.get(p.citizenId);
    p.push('sb-stmungos:state', {
      wounded: d ? { secondsLeft: Math.max(0, Math.ceil((d.until - clock()) / 1000)), waitLeft: waitLeft(d), healers: onDuty().length, cause: d.cause, claimedBy: d.claimedBy } : null,
      rest: r ? { label: bedLabel(r.bed) ?? tr(p, 'ward.name'), secondsLeft: Math.round(r.secondsLeft) } : null,
      healer: isHealer(p),
      powers: powersOf(p),
      key: config.key,
    });
  };
  const releaseClaims = (citizenId: string) => {
    for (const d of down.values()) {
      if (d.claimantId !== citizenId) continue;
      d.claimantId = null;
      d.claimedBy = null;
    }
  };
  const pushWounded = () => { for (const d of down.values()) { const p = sb.getPlayerByCitizenId(d.citizenId); if (p) pushState(p); } };

  const alertKey = (cid: string) => `sb-stmungos:down:${cid}`;
  const alertHealers = (d: Down, only?: SpellBoxPlayer) => {
    for (const h of only ? [only] : onDuty()) {
      if (!responder(h)) continue;
      if (!only) h.notify(tr(h, 'alert.new', { name: d.name }), 'warning');
      if (d.at) h.push('sb-stmungos:alert', { key: alertKey(d.citizenId), x: d.at.x, y: d.at.y, z: d.at.z, label: tr(h, 'alert.marker', { name: d.name }), seconds: Math.max(10, Math.ceil((d.until - clock()) / 1000)) });
    }
  };
  const alertOff = (cid: string) => { for (const h of sb.getPlayers()) if (isHealer(h)) h.push('sb-stmungos:alertOff', { key: alertKey(cid) }); };

  /** Forgets that they're down (they were revived, carried off, or left). */
  const clearDown = (cid: string, p?: SpellBoxPlayer) => {
    if (!down.delete(cid)) return;
    tending.delete(cid);
    alertOff(cid);
    if (p) { const m = meta(p); setMeta(p, { ...m, down: false }); eyeOff(p, false); }
  };

  /* ================================================================== money */

  const refund = (p: SpellBoxPlayer, account: 'purse' | 'gringotts', amount: number, reason: string, ref: string) => {
    if (!amount) return true;
    const detail = ref + ' refund ' + p.citizenId + ' ' + account + ' ' + amount;
    try {
      if (still(p) && p.money.add(account, amount, reason + ' ' + ref)) return true;
      log.error(detail + ' refused');
    } catch (e) { log.error(detail, e); }
    return false;
  };

  /** Takes what it can: purse first, then the vault. What's still missing is let go. Returns what was paid. */
  const takeFee = async (p: SpellBoxPlayer, fee: number, reason: string): Promise<number> => {
    if (fee <= 0 || (p.data.stage === 'student' && !config.fees.students)) return 0;
    let got = 0;
    const fromPurse = Math.min(p.money.get('purse'), fee);
    if (fromPurse > 0 && p.money.remove('purse', fromPurse, reason)) got += fromPurse;
    const purse = got;
    if (got < fee && config.fees.fromVault) {
      const fromVault = Math.min(p.money.get('gringotts'), fee - got);
      if (fromVault > 0 && p.money.remove('gringotts', fromVault, reason)) got += fromVault;
    }
    if (got > 0 && config.fees.mode === 'fund') {
      try { await store.addFund(got); }
      catch (e) {
        const ref = newRef('F');
        log.error(ref + ' fund credit ' + p.citizenId + ' ' + got, e);
        const vault = got - purse;
        if (refund(p, 'purse', purse, reason, ref)) got -= purse;
        if (refund(p, 'gringotts', vault, reason, ref)) got -= vault;
      }
    }
    return got;
  };

  /** The hospital's thanks, once per patient every `cooldownMinutes` so two friends can't farm it. */
  const payHealer = (by: SpellBoxPlayer, patient: SpellBoxPlayer, amount: number, power: Power): number => {
    if (amount <= 0 || !still(patient) || !authorised(by, power) || !available(by)) return 0;
    const key = `${by.citizenId}:${patient.citizenId}`;
    if ((paid.get(key) ?? 0) > clock()) return 0;
    try {
      if (!by.money.add('gringotts', amount, tr(by, 'pay.ledger'))) {
        log.error(newRef('B') + ' bonus refused ' + key + ' ' + amount);
        return 0;
      }
    } catch (e) { log.error(newRef('B') + ' bonus ' + key + ' ' + amount, e); return 0; }
    paid.set(key, clock() + config.pay.cooldownMinutes * 60_000);
    if (paid.size > 2000) for (const [k, t] of paid) if (t <= clock()) paid.delete(k);
    return amount;
  };

  const note = async (r: Omit<MungosRecord, 'ref' | 'createdAt'>): Promise<MungosRecord | null> => {
    try { return await store.addRecord(r); } catch (e) { log.error('writing patient notes', e); return null; }
  };

  /* ================================================================== falling */

  const eligible = (p: SpellBoxPlayer) => config.wounded.enabled && !exempt.has(p.source) && (p.data.stage !== 'student' || config.wounded.students);

  function died(source: number, cause: WoundCause): boolean {
    const p = sb.getPlayer(source);
    if (!p || !eligible(p)) return false;
    world.holdDeath(source, true);
    if (down.has(p.citizenId)) return true;
    // Falling out of a ward bed is a new wound: the rest is over.
    if (resting.delete(p.citizenId)) { world.release(source); p.ui.track('mungos', null); }
    pendingHealth.delete(source);
    const struckAt = cursed.get(source) ?? 0;
    const why: WoundCause = cause === 'creature' ? 'creature' : clock() - struckAt < 15_000 ? 'curse' : cause;
    cursed.delete(source);
    const d: Down = { citizenId: p.citizenId, source, name: fullName(p), cause: why, since: clock(), until: clock() + config.wounded.bleedOutSeconds * 1000, at: world.position(source), claimedBy: null, claimantId: null };
    down.set(p.citizenId, d);
    setMeta(p, { ...meta(p), down: true, cause: why, rest: null });
    eyeOff(p, true);
    releaseClaims(p.citizenId);
    pushWounded();
    const healers = onDuty().length;
    p.notify(tr(p, healers ? 'down.youHealers' : 'down.youAlone', { count: healers }), 'error');
    alertHealers(d);
    sb.emit('stmungos:wounded', p, why);
    return true;
  }

  function struck(source: number) { cursed.set(source, clock()); }

  function stoodUp(source: number) {
    const share = pendingHealth.get(source);
    if (share === undefined) return;
    pendingHealth.delete(source);
    world.setHealth(source, share);
  }

  /* ================================================================== the ward */

  const bedsTaken = () => { const n = new Map<string, number>(); for (const r of resting.values()) if (r.bed) n.set(r.bed, (n.get(r.bed) ?? 0) + 1); return n; };
  /** The emptiest bed of the right kind: the hospital wing for students, St Mungo's for everyone else, either when that's all there is. */
  const pickBed = (p: SpellBoxPlayer): Place | undefined => {
    const want = p.data.stage === 'student' ? 'wing' : 'bed';
    const taken = bedsTaken();
    const beds = places.filter((x) => x.kind !== 'exit');
    const mine = beds.filter((x) => x.kind === want);
    return (mine.length ? mine : beds).map((x) => ({ x, n: taken.get(x.name) ?? 0 })).sort((a, b) => a.n - b.n || a.x.name.localeCompare(b.x.name))[0]?.x;
  };

  const track = (p: SpellBoxPlayer) => {
    const r = resting.get(p.citizenId);
    p.ui.track('mungos', r ? { title: bedLabel(r.bed) ?? tr(p, 'ward.name'), detail: tr(p, 'ward.track'), icon: 'heart', endsInMs: r.secondsLeft * 1000 } : null);
  };

  const startRest = (p: SpellBoxPlayer, bed: Place | undefined, seconds: number, since = clock()) => {
    resting.set(p.citizenId, { citizenId: p.citizenId, name: fullName(p), bed: bed?.name ?? null, secondsLeft: seconds, since, tickedAt: clock(), lastSaved: clock() });
    setMeta(p, { ...meta(p), down: false, rest: { bed: bed?.name ?? null, secondsLeft: Math.round(seconds), since } });
    // The body needs a moment to arrive before it can be held to the bed.
    if (bed) later(() => { if (still(p) && resting.get(p.citizenId)?.bed === bed.name) world.hold(p.source, bed.position, config.ward.radius); }, settle);
    track(p);
    pushState(p);
  };

  /**
   * Carries a wounded player off. Someone the Aurors are holding isn't going anywhere: they come
   * round where they lie instead, so falling is never a way out of the ropes or a cell.
   */
  async function toWard(p: SpellBoxPlayer, why: 'gaveUp' | 'bledOut' | 'healer' | 'returned', by?: SpellBoxPlayer): Promise<void> {
    const d = down.get(p.citizenId);
    const cause = d?.cause ?? meta(p).cause ?? null;
    if (why !== 'returned' && lawHolds(p)) {
      if (!world.revive(p.source, config.ward.health)) world.setHealth(p.source, config.ward.health);
      clearDown(p.citizenId, p);
      pushState(p);
      p.notify(tr(p, 'ward.heldByLaw'), 'warning');
      await note({ citizenId: p.citizenId, patient: fullName(p), healer: by ? fullName(by) : HOSPITAL, healerCitizenId: by?.citizenId ?? null, kind: 'revived', cause, remedy: null, notes: '', fee: 0 });
      sb.emit('stmungos:revived', p, by ?? null, null);
      return;
    }
    const bed = pickBed(p);
    clearDown(p.citizenId, p);
    if (why === 'returned') {
      // Back after logging out wounded: the game already stood them up, so it's a walk to the bed.
      if (bed) later(() => { if (still(p)) world.teleport(p.source, bed.position); }, settle);
      later(() => { if (still(p)) world.setHealth(p.source, config.ward.health); }, settle);
    } else {
      pendingHealth.set(p.source, config.ward.health);
      if (!world.respawn(p.source, bed?.position ?? null)) {
        // The game doesn't think they're down (it got there first): move them the ordinary way.
        pendingHealth.delete(p.source);
        if (bed) world.teleport(p.source, bed.position);
        world.setHealth(p.source, config.ward.health);
      }
    }
    const fee = await takeFee(p, config.fees.ward, tr(p, 'fee.ledgerWard'));
    if (config.ward.restSeconds > 0) startRest(p, bed, config.ward.restSeconds);
    else { setMeta(p, { ...meta(p), down: false, rest: null }); pushState(p); }
    const where = bed?.label ?? tr(p, 'ward.name');
    p.notify(tr(p, `ward.you.${why}`, { where }), 'info');
    if (fee > 0) p.notify(tr(p, 'fee.paid', { amount: coins(p, fee) }), 'info');
    await note({ citizenId: p.citizenId, patient: fullName(p), healer: by ? fullName(by) : HOSPITAL, healerCitizenId: by?.citizenId ?? null, kind: 'admitted', cause, remedy: null, notes: '', fee });
    by?.notify(tr(by, 'ward.sent', { name: first(p), where }), 'success');
    staffLog('ward', fullName(p), why, by);
    sb.emit('stmungos:admitted', p, bed?.name ?? null, why);
  }

  async function giveUp(p: SpellBoxPlayer): Promise<Result> {
    const d = down.get(p.citizenId);
    if (!d) return fail(tr(p, 'down.notDown'));
    const wait = waitLeft(d);
    if (wait > 0) return fail(tr(p, 'down.wait', { seconds: wait }));
    if (tending.has(p.citizenId)) return fail(tr(p, 'down.beingTended'));
    await toWard(p, 'gaveUp');
    return OK;
  }

  async function admit(target: SpellBoxPlayer, by?: SpellBoxPlayer): Promise<Result> {
    if (by && (!authorised(by, 'admit') || !available(by))) return fail(noPower(by));
    if (by && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    if (!isWounded(target)) return fail(by ? tr(by, 'notWounded', { name: first(target) }) : 'They are not wounded.');
    if (tending.has(target.citizenId)) return fail(by ? tr(by, 'busy', { name: first(target) }) : 'Someone is tending to them.');
    await toWard(target, 'healer', by);
    return OK;
  }

  async function discharge(citizenId: string, by?: SpellBoxPlayer, early = true): Promise<Result> {
    if (by && !can(by, 'discharge')) return fail(noPower(by));
    const r = resting.get(citizenId);
    if (!r) return fail(by ? tr(by, 'ward.notResting') : 'Not resting in the ward.');
    resting.delete(citizenId);
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) {
      setMeta(p, { ...meta(p), rest: null });
      world.release(p.source);
      const out = places.find((x) => x.kind === 'exit');
      // Students wake in the castle: the way out of St Mungo's isn't theirs.
      if (out && r.bed && places.find((x) => x.name === r.bed)?.kind === 'bed') world.teleport(p.source, out.position);
      if (by) world.setHealth(p.source, 100);
      p.ui.track('mungos', null);
      pushState(p);
      if (responder(p)) refreshHealer(p);
      p.notify(tr(p, by ? 'ward.dischargedBy' : 'ward.discharged', { name: by ? fullName(by) : '' }), 'success');
    }
    if (by) {
      by.notify(tr(by, 'ward.dischargeDone', { name: r.name }), 'success');
      await note({ citizenId, patient: r.name, healer: fullName(by), healerCitizenId: by.citizenId, kind: 'discharged', cause: null, remedy: null, notes: '', fee: 0 });
      staffLog('discharge', r.name, '', by);
    }
    sb.emit('stmungos:discharged', citizenId, early);
    return OK;
  }

  /* ================================================================== hands-on */

  /** Asks a Healer what to use when they carry something that would do. Null when they closed the menu. */
  const chooseMeans = async (by: SpellBoxPlayer, target: SpellBoxPlayer, need: 'revive' | 'heal', spell: boolean): Promise<string | null> => {
    const have = carried(by, need);
    if (!have.length) return spell ? (need === 'revive' ? SPELL_REVIVE : SPELL_TREAT) : null;
    const rows: MenuItem[] = have.map((m) => ({
      label: `${itemLabel(by, m.item)} ×${by.items.count(m.item)}`,
      description: need === 'revive' ? tr(by, 'means.revives', { share: m.revive ?? 0 }) : tr(by, 'means.heals', { share: m.heal }),
      value: m.item,
    }));
    if (spell) {
      rows.push(need === 'revive'
        ? { label: tr(by, 'means.rennervate'), description: tr(by, 'means.revives', { share: config.revive.health }), value: SPELL_REVIVE }
        : { label: tr(by, 'means.episkey'), description: tr(by, 'means.heals', { share: config.treat.heal }), value: SPELL_TREAT });
    }
    if (rows.length === 1) return rows[0]!.value;
    return by.ui.menu(tr(by, need === 'revive' ? 'means.titleRevive' : 'means.titleTreat', { name: first(target) }), rows, tr(by, 'means.sub'));
  };

  const firstAidAllowed = () => config.firstAid.enabled && (!config.firstAid.onlyWithoutHealers || onDuty().length === 0);

  async function revive(target: SpellBoxPlayer, by?: SpellBoxPlayer, opts: { health?: number; remedy?: string; ask?: boolean } = {}): Promise<Result> {
    const who = by ?? target;
    if (by && by.citizenId === target.citizenId) return fail(tr(by, 'notYourself'));
    if (!isWounded(target)) return fail(by ? tr(by, 'notWounded', { name: first(target) }) : 'They are not wounded.');
    const healer = !!by && can(by, 'revive');
    if (by && !healer && !firstAidAllowed()) return fail(isHealer(by) ? noPower(by) : tr(by, 'firstAid.no'));
    if (by && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    if (tending.has(target.citizenId)) return fail(tr(who, 'busy', { name: first(target) }));

    let means: string | null = opts.remedy ?? null;
    if (by && !means) means = opts.ask ? await chooseMeans(by, target, 'revive', healer) : (carried(by, 'revive')[0]?.item ?? (healer ? SPELL_REVIVE : null));
    if (by && !means) return fail(opts.ask && (healer || carried(by, 'revive').length) ? tr(by, 'cancelled') : tr(by, 'firstAid.nothing'));
    if (by && opts.ask && (!still(by) || !available(by) || (healer ? !authorised(by, 'revive') : !firstAidAllowed()))) return fail(noPower(by));
    if (by && opts.ask && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    const remedy = means && means !== SPELL_REVIVE ? remedies.get(means) : undefined;
    if (means && means !== SPELL_REVIVE && (!remedy || remedy.revive === null)) return fail(by ? tr(by, 'means.wontRevive', { item: itemLabel(by, means) }) : `${means} can't bring anyone round.`);
    if (by && remedy && by.items.count(remedy.item) < 1) return fail(tr(by, 'means.none', { item: itemLabel(by, remedy.item) }));
    // They may have wandered off, or been seen to, while the menu was open.
    if (!isWounded(target) || !still(target)) return fail(tr(who, 'gone', { name: first(target) }));
    if (tending.has(target.citizenId)) return fail(tr(who, 'busy', { name: first(target) }));

    tending.add(target.citizenId);
    try {
      const castMs = remedy ? remedy.castMs : config.revive.castMs;
      if (by && castMs > 0) {
        target.notify(tr(target, 'revive.tending', { name: fullName(by) }));
        const done = await by.ui.progress(remedy ? tr(by, 'revive.giving', { item: itemLabel(by, remedy.item) }) : tr(by, 'revive.casting'), castMs);
        if (!done) return fail(tr(by, 'cancelled'));
      }
      if (!still(target) || !isWounded(target)) return fail(tr(who, 'gone', { name: first(target) }));
      if (by && (!still(by) || !available(by) || (healer ? !authorised(by, 'revive') : !firstAidAllowed() || !remedy))) return fail(noPower(by));
      if (by && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
      if (by && remedy && !by.items.remove(remedy.item, 1)) return fail(tr(by, 'means.none', { item: itemLabel(by, remedy.item) }));
      const share = Math.min(100, Math.max(1, Math.round(Number(opts.health) || remedy?.revive || config.revive.health)));
      if (!world.revive(target.source, share)) {
        if (by && remedy) by.items.add(remedy.item, 1);
        // The game says they aren't down after all: nothing left to wait for.
        if (!world.isDead(target.source)) { clearDown(target.citizenId, target); pushState(target); }
        return fail(tr(who, 'revive.failed', { name: first(target) }));
      }
      const cause = down.get(target.citizenId)?.cause ?? null;
      clearDown(target.citizenId, target);
      pushState(target);
      if (responder(target)) refreshHealer(target);
      const fee = by && healer ? await takeFee(target, config.fees.revive, tr(target, 'fee.ledgerRevive')) : 0;
      const bonus = by && healer ? payHealer(by, target, config.pay.revive, 'revive') : 0;
      target.notify(by ? tr(target, 'revive.you', { name: fullName(by) }) : tr(target, 'revive.youNobody'), 'success');
      if (fee > 0) target.notify(tr(target, 'fee.paid', { amount: coins(target, fee) }), 'info');
      by?.notify(tr(by, 'revive.done', { name: first(target) }) + (bonus > 0 ? ` ${tr(by, 'pay.earned', { amount: coins(by, bonus) })}` : ''), 'success');
      await note({
        citizenId: target.citizenId, patient: fullName(target), healer: by ? (healer ? fullName(by) : `First aid: ${fullName(by)}`) : HOSPITAL, healerCitizenId: by?.citizenId ?? null,
        kind: 'revived', cause, remedy: remedy?.item ?? (by ? SPELL_REVIVE : null), notes: '', fee,
      });
      staffLog('revive', fullName(target), remedy?.item ?? SPELL_REVIVE, by);
      sb.emit('stmungos:revived', target, by ?? null, remedy?.item ?? null);
      return OK;
    } finally {
      tending.delete(target.citizenId);
    }
  }

  async function treat(target: SpellBoxPlayer, by?: SpellBoxPlayer, opts: { heal?: number; remedy?: string; ask?: boolean } = {}): Promise<Result> {
    const who = by ?? target;
    if (by && by.citizenId === target.citizenId) return fail(tr(by, 'notYourself'));
    if (by && !can(by, 'treat')) return fail(noPower(by));
    if (isWounded(target)) return fail(tr(who, 'treat.wounded', { name: first(target) }));
    if (by && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    const v = world.vitals(target.source);
    if (by && !v) return fail(tr(by, 'treat.cantTell', { name: first(target) }));
    if (v && v.hp >= v.max) return fail(tr(who, 'treat.fine', { name: first(target) }));

    let means: string | null = opts.remedy ?? null;
    if (by && !means) means = opts.ask ? await chooseMeans(by, target, 'heal', true) : SPELL_TREAT;
    if (by && !means) return fail(tr(by, 'cancelled'));
    if (by && opts.ask && (!authorised(by, 'treat') || !available(by))) return fail(noPower(by));
    if (by && opts.ask && (!still(target) || isWounded(target) || !near(by, target))) return fail(tr(by, 'gone', { name: first(target) }));
    const remedy = means && means !== SPELL_TREAT ? remedies.get(means) : undefined;
    if (means && means !== SPELL_TREAT && (!remedy || remedy.heal <= 0)) return fail(by ? tr(by, 'means.wontHeal', { item: itemLabel(by, means) }) : `${means} doesn't heal.`);
    if (by && remedy && by.items.count(remedy.item) < 1) return fail(tr(by, 'means.none', { item: itemLabel(by, remedy.item) }));
    if (by && !remedy) {
      const next = episkey.get(by.citizenId) ?? 0;
      if (next > clock()) return fail(tr(by, 'treat.tooSoon', { seconds: Math.ceil((next - clock()) / 1000) }));
    }
    const castMs = remedy ? remedy.castMs : config.treat.castMs;
    if (by && castMs > 0) {
      const done = await by.ui.progress(remedy ? tr(by, 'revive.giving', { item: itemLabel(by, remedy.item) }) : tr(by, 'treat.casting'), castMs);
      if (!done) return fail(tr(by, 'cancelled'));
    }
    if (!still(target) || isWounded(target)) return fail(tr(who, 'gone', { name: first(target) }));
    if (by && (!authorised(by, 'treat') || !available(by))) return fail(noPower(by));
    if (by && !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    if (by && remedy && !by.items.remove(remedy.item, 1)) return fail(tr(by, 'means.none', { item: itemLabel(by, remedy.item) }));
    const share = Math.min(100, Math.max(1, Math.round(Number(opts.heal) || remedy?.heal || config.treat.heal)));
    if (!world.heal(target.source, share)) {
      if (by && remedy) by.items.add(remedy.item, 1);
      return fail(tr(who, 'treat.fine', { name: first(target) }));
    }
    if (by && !remedy) episkey.set(by.citizenId, clock() + config.treat.cooldownSeconds * 1000);
    const fee = by ? await takeFee(target, config.fees.treat, tr(target, 'fee.ledgerTreat')) : 0;
    const bonus = by ? payHealer(by, target, config.pay.treat, 'treat') : 0;
    target.notify(by ? tr(target, 'treat.you', { name: fullName(by) }) : tr(target, 'treat.youNobody'), 'success');
    if (fee > 0) target.notify(tr(target, 'fee.paid', { amount: coins(target, fee) }), 'info');
    by?.notify(tr(by, 'treat.done', { name: first(target) }) + (bonus > 0 ? ` ${tr(by, 'pay.earned', { amount: coins(by, bonus) })}` : ''), 'success');
    if (by) {
      await note({ citizenId: target.citizenId, patient: fullName(target), healer: fullName(by), healerCitizenId: by.citizenId, kind: 'treated', cause: null, remedy: remedy?.item ?? SPELL_TREAT, notes: '', fee });
    }
    sb.emit('stmungos:treated', target, by ?? null, remedy?.item ?? null, share);
    return OK;
  }

  function examine(target: SpellBoxPlayer, by: SpellBoxPlayer): Result {
    if (!can(by, 'treat')) return fail(noPower(by));
    if (!near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    const d = down.get(target.citizenId);
    if (d) { by.notify(tr(by, `examine.down.${d.cause}`, { name: first(target), seconds: Math.max(0, Math.ceil((d.until - clock()) / 1000)) }), 'warning'); return OK; }
    const v = world.vitals(target.source);
    if (!v || !(v.max > 0)) { by.notify(tr(by, 'treat.cantTell', { name: first(target) })); return OK; }
    const share = Math.round((v.hp / v.max) * 100);
    by.notify(tr(by, share >= 100 ? 'examine.well' : share >= 60 ? 'examine.scratched' : share >= 25 ? 'examine.hurt' : 'examine.bad', { name: first(target), share }), share >= 60 ? 'info' : 'warning');
    return OK;
  }

  function claim(by: SpellBoxPlayer, citizenId: string): Result {
    if (!responder(by)) return fail(noPower(by));
    const d = down.get(citizenId);
    if (!d) return fail(tr(by, 'alert.gone'));
    d.claimantId = by.citizenId;
    d.claimedBy = fullName(by);
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) { p.notify(tr(p, 'down.onTheWay', { name: fullName(by) }), 'success'); pushState(p); }
    alertHealers(d, by);
    by.notify(tr(by, 'alert.claimed', { name: d.name }), 'success');
    return OK;
  }

  /* ================================================================== the clocks */

  async function tick() {
    const now = clock();
    for (const d of [...down.values()]) {
      const p = sb.getPlayerByCitizenId(d.citizenId);
      if (!p) { down.delete(d.citizenId); alertOff(d.citizenId); continue; }
      if (d.until <= now && !tending.has(d.citizenId)) await toWard(p, 'bledOut').catch((e) => log.error(`carrying ${d.citizenId} to the ward`, e));
    }
    for (const r of [...resting.values()]) {
      const p = sb.getPlayerByCitizenId(r.citizenId);
      if (!p) continue;
      // Only time in play counts, and a long stall (a server hitch) doesn't eat the rest.
      const elapsed = (now - r.tickedAt) / 1000;
      r.tickedAt = now;
      if (elapsed > 0 && elapsed < 60) r.secondsLeft = Math.max(0, r.secondsLeft - elapsed);
      if (r.secondsLeft <= 0) { await discharge(r.citizenId, undefined, false); continue; }
      if (now - r.lastSaved > 30_000) { r.lastSaved = now; setMeta(p, { ...meta(p), rest: { bed: r.bed, secondsLeft: Math.round(r.secondsLeft), since: r.since } }); }
    }
    if (cursed.size > 500) for (const [s, t] of cursed) if (now - t > 60_000) cursed.delete(s);
  }
  sb.every(5000, () => { tick().catch((e) => log.error('ward clock', e)); });

  /* ================================================================== players coming and going */

  const arrive = (p: SpellBoxPlayer) => {
    const m = meta(p);
    if (eligible(p)) later(() => { if (still(p) && eligible(p)) world.holdDeath(p.source, true); }, Math.min(settle, 1000));
    if (m.down) {
      if (world.isDead(p.source) && eligible(p)) {
        // sb-stmungos restarted while they lay there: the wait starts over.
        setMeta(p, { ...m, down: false });
        died(p.source, m.cause ?? 'accident');
      } else if (config.wounded.logout === 'ward' && eligible(p)) {
        void toWard(p, 'returned').catch((e) => log.error(`admitting ${p.citizenId}`, e));
      } else setMeta(p, { ...m, down: false });
    } else if (m.rest && m.rest.secondsLeft > 0 && !resting.has(p.citizenId)) {
      const bed = places.find((x) => x.name === m.rest!.bed);
      startRest(p, bed, m.rest.secondsLeft, m.rest.since);
      p.notify(tr(p, 'ward.stillResting'), 'info');
    } else if (m.rest) setMeta(p, { ...m, rest: null });
    pushState(p);
    // A Healer coming on shift sees who's already waiting.
    if (can(p, 'revive')) for (const d of down.values()) alertHealers(d, p);
  };
  sb.on('player:loaded', (p: SpellBoxPlayer) => { try { arrive(p); } catch (e) { log.error(`loading ${p.citizenId}`, e); } });

  sb.on('player:unloaded', (citizenId: string, source: number) => {
    if (down.delete(citizenId)) alertOff(citizenId);
    tending.delete(citizenId);
    resting.delete(citizenId);
    exempt.delete(source);
    pendingHealth.delete(source);
    cursed.delete(source);
    episkey.delete(citizenId);
    releaseClaims(citizenId);
    pushWounded();
  });

  const refreshHealer = (p: SpellBoxPlayer) => {
    pushState(p);
    if (!responder(p)) releaseClaims(p.citizenId);
    if (responder(p)) for (const d of down.values()) alertHealers(d, p);
    else for (const d of down.values()) p.push('sb-stmungos:alertOff', { key: alertKey(d.citizenId) });
    // How long the wounded wait depends on whether a Healer is on duty.
    pushWounded();
  };
  sb.on('player:dutyChanged', (p: SpellBoxPlayer) => refreshHealer(p));
  sb.on('player:jobChanged', (p: SpellBoxPlayer) => refreshHealer(p));

  /* ================================================================== the 3rd eye */

  const say = (p: SpellBoxPlayer, r: Result) => { if (!r.ok) p.notify(r.reason, 'error'); };
  const eyeOptions: EyeOption[] = [
    { name: 'revive', label: 'mungos.eye.revive', icon: 'heart', order: 20, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isWounded(target) && (can(player, 'revive') || (firstAidAllowed() && carried(player, 'revive').length > 0)),
      onSelect: async ({ player, target }) => { if (target) say(player, await revive(target, player, { ask: true })); } },
    { name: 'admit', label: 'mungos.eye.admit', icon: 'home', order: 21, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isWounded(target) && can(player, 'admit'),
      prompt: { type: 'confirm', text: 'mungos.eye.admitSure' },
      onSelect: async ({ player, target }) => { if (target) say(player, await admit(target, player)); } },
    { name: 'treat', label: 'mungos.eye.treat', icon: 'potion', order: 22, distance: config.reach,
      canInteract: ({ player, target }) => !!target && !isWounded(target) && can(player, 'treat'),
      onSelect: async ({ player, target }) => { if (target) say(player, await treat(target, player, { ask: true })); } },
    { name: 'examine', label: 'mungos.eye.examine', icon: 'search', order: 23, distance: config.reach,
      canInteract: ({ player, target }) => !!target && can(player, 'treat'),
      onSelect: ({ player, target }) => { if (target) say(player, examine(target, player)); } },
    { name: 'notes', label: 'mungos.eye.notes', icon: 'document', order: 24, distance: config.reach,
      canInteract: ({ player, target }) => !!target && can(player, 'records'),
      onSelect: ({ player, target }) => { if (target) player.push('sb-stmungos:open', { tab: 'notes', citizenId: target.citizenId }); } },
  ];

  const attachEye = (): boolean => {
    const eye = getThirdEye();
    if (!eye) return false;
    try {
      eye.addGlobalPlayer(eyeOptions, { resource: 'sb-stmungos', id: 'sb-stmungos:healer' });
      for (const cid of down.keys()) { const p = sb.getPlayerByCitizenId(cid); if (p) eyeOff(p, true); }
      return true;
    } catch (e) {
      log.warn(`couldn't add the Healer options to the 3rd eye: ${(e as Error).message}`);
      return false;
    }
  };

  /* ================================================================== the quick menu */

  onMenu(sb, (menu) => {
    menu.registerEntry({ id: 'stmungos:office', label: 'mungos.menu.office', description: 'mungos.menu.officeAbout', glyph: 'heart', section: 'work', order: 55, visible: (p) => powersOf(p).length > 0, command: 'healer', key: 'stmungos:office' });
    menu.registerKey({ id: 'stmungos:office', label: 'mungos.menu.key', resource: 'sb-stmungos', bind: 'mungos', key: config.key, order: 65, visible: (p) => isHealer(p) });
  });

  /* ================================================================== the office screen */

  const casualty = (d: Down): MungosCasualty => ({
    citizenId: d.citizenId, name: d.name, cause: d.cause, since: new Date(d.since).toISOString(),
    secondsLeft: Math.max(0, Math.ceil((d.until - clock()) / 1000)), waitLeft: waitLeft(d), position: d.at ? { ...d.at } : null, claimedBy: d.claimedBy,
  });
  const patient = (r: Rest): MungosPatient => ({ citizenId: r.citizenId, name: r.name, bed: r.bed, secondsLeft: Math.round(r.secondsLeft), since: new Date(r.since).toISOString() });

  /** The boss's view of their own staff: who's in town, and the grades they can hand out. Null for everyone else. */
  const personnel = (p: SpellBoxPlayer) => {
    const job = p.data.job;
    if (!job.isBoss || !isHealer(p) || !getJobs()) return null;
    const def = sb.jobs.get(job.name);
    const gradeLabel = (g: number, fallback: string) => sb.i18n.label(p.source, `core.job.${job.name}.${g}`, fallback);
    const grades = Object.entries(def?.grades ?? {}).map(([g, d]) => ({ grade: Number(g), label: gradeLabel(Number(g), d.label) }))
      .filter((g) => g.grade < job.grade).sort((a, b) => a.grade - b.grade);
    const staff = sb.getPlayers().filter((o) => o.data.job.name === job.name && o.citizenId !== p.citizenId).map((o) => ({
      citizenId: o.citizenId, name: fullName(o), grade: o.data.job.grade, gradeLabel: gradeLabel(o.data.job.grade, o.data.job.gradeLabel),
      onDuty: o.data.job.onDuty, senior: o.data.job.grade >= job.grade, session: sb.accounts.details(o.source)?.sessionId ?? null,
    })).sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name));
    return { job: sb.i18n.label(p.source, `core.job.${job.name}`, job.label), grades, staff };
  };

  const aurorReports = () => { try { return config.auror.reports && !!getAuror(); } catch { return false; } };

  const officeState = async (p: SpellBoxPlayer) => {
    const powers = powersOf(p);
    const [recent, fund] = await Promise.all([
      powers.includes('records') ? store.recent(25) : Promise.resolve([]),
      config.fees.mode === 'fund' && p.data.job.isBoss ? store.fund() : Promise.resolve(null),
    ]);
    const here = world.position(p.source);
    const away = (at: Spot | null) => (here && at ? Math.round(dist(here, at)) : null);
    const taken = bedsTaken();
    const people = sb.getPlayers().filter((o) => o.citizenId !== p.citizenId).map((o) => ({
      citizenId: o.citizenId, name: fullName(o), session: sb.accounts.details(o.source)?.sessionId ?? null, distance: away(world.position(o.source)),
    })).sort((a, b) => (a.distance ?? 1e12) - (b.distance ?? 1e12)).slice(0, 80);
    return {
      me: { name: fullName(p), job: sb.i18n.label(p.source, `core.job.${p.data.job.name}`, p.data.job.label), grade: sb.i18n.label(p.source, `core.job.${p.data.job.name}.${p.data.job.grade}`, p.data.job.gradeLabel), powers, onDuty: p.data.job.onDuty, boss: p.data.job.isBoss },
      casualties: [...down.values()].map((d) => ({ ...casualty(d), distance: away(world.position(d.source) ?? d.at), tended: tending.has(d.citizenId) })).sort((a, b) => a.secondsLeft - b.secondsLeft),
      patients: [...resting.values()].map((r) => ({ ...patient(r), bedLabel: bedLabel(r.bed) })).sort((a, b) => a.secondsLeft - b.secondsLeft),
      beds: places.filter((x) => x.kind !== 'exit').map((x) => ({ name: x.name, label: x.label, kind: x.kind, taken: taken.get(x.name) ?? 0 })),
      healers: onDuty().length,
      remedies: [...remedies.values()].filter((m) => !!sb.items.get(m.item)).map((m) => ({ item: m.item, label: itemLabel(p, m.item), heal: m.heal, revive: m.revive, carried: p.items.count(m.item) })),
      spells: { revive: config.revive.health, treat: config.treat.heal },
      stores: powers.includes('dispensary') ? Object.entries(config.dispensary).filter(([item]) => !!sb.items.get(item)).map(([item, price]) => ({ item, label: itemLabel(p, item), price, carried: p.items.count(item) })) : [],
      limit: config.dispensaryLimit,
      people, recent: await store.forOffice(recent), fund,
      aurors: aurorReports() && powers.includes('report'),
      personnel: personnel(p),
      language: p.language(),
    };
  };

  type Input = Record<string, unknown>;
  const text = (max: number, empty = false) => (v: unknown) => typeof v === 'string' && v.length <= max && (empty || !!v.trim());
  const integer = (min: number, max: number) => (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  const person = { citizenId: text(32) };
  const fields: Record<string, Record<string, (v: unknown) => boolean>> = {
    office: {}, hello: {}, giveUp: {}, claim: person, admit: person, discharge: person, notes: person, dismiss: person, recruit: person,
    search: { query: text(60, true) },
    write: { ref: text(16), notes: text(500, true) },
    report: { ref: text(16), notes: (v) => v === undefined || text(500, true)(v) },
    promote: { ...person, grade: integer(0, 255) },
    draw: { item: text(64), count: (v) => v === undefined || integer(1, 20)(v) },
  };
  const validate = (name: string) => (value: unknown): Input => {
    const shape = fields[name]!;
    const input = value === undefined && !Object.keys(shape).length ? {} : value;
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some((key) => !Object.prototype.hasOwnProperty.call(shape, key))
      || Object.entries(shape).some(([key, check]) => !check((input as Input)[key]))) throw new Error('Invalid ' + name);
    return input as Input;
  };
  const callback = (name: string, fn: (p: SpellBoxPlayer, input: Input) => unknown, perSecond = 3) =>
    sb.callbacks.register('sb-stmungos:' + name, async (p, input) => {
      const result = await fn(p, input);
      if (name === 'hello' || name === 'giveUp') return result;
      const live = sb.getPlayer(p.source);
      const job = live?.data.job;
      if (live?.citizenId !== p.citizenId || !job || job.name !== p.data.job.name || job.grade !== p.data.job.grade
        || job.onDuty !== p.data.job.onDuty || job.isBoss !== p.data.job.isBoss) return fail(noPower(p));
      return result;
    }, { perSecond, validate: validate(name) });
  const withState = async (p: SpellBoxPlayer, r: Result) => (r.ok ? { ok: true, state: await officeState(p) } : r);

  const lookup = async (citizenId: string): Promise<{ citizenId: string; name: string } | undefined> => {
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) return { citizenId, name: fullName(p) };
    const c = await sb.characters.lookup(citizenId);
    return c ? { citizenId, name: c.name } : undefined;
  };

  callback('office', async (p) => {
    if (!powersOf(p).length) return fail(noPower(p));
    return { ok: true, state: await officeState(p) };
  });
  callback('hello', (p) => { pushState(p); return { ok: true }; });
  callback('giveUp', (p) => giveUp(p), 2);
  callback('claim', async (p, i) => withState(p, claim(p, String(i.citizenId ?? ''))), 2);
  callback('admit', async (p, i) => {
    const t = sb.getPlayerByCitizenId(String(i.citizenId ?? ''));
    return t ? withState(p, await admit(t, p)) : fail(tr(p, 'alert.gone'));
  }, 2);
  callback('discharge', async (p, i) => withState(p, await discharge(String(i.citizenId ?? ''), p)), 2);
  callback('notes', async (p, i) => {
    if (!can(p, 'records')) return fail(noPower(p));
    const who = await lookup(String(i.citizenId ?? ''));
    if (!who) return fail(tr(p, 'nobody'));
    const records = await store.forOffice(await store.records(who.citizenId));
    const online = sb.getPlayerByCitizenId(who.citizenId);
    return { ok: true, citizenId: who.citizenId, name: who.name, online: !!online, wounded: down.has(who.citizenId), resting: resting.has(who.citizenId), records };
  }, 4);
  callback('search', async (p, i) => {
    if (!can(p, 'records')) return fail(noPower(p));
    const q = String(i.query ?? '').trim().slice(0, 60);
    const hits = await store.search(q, 20);
    const online = new Set(sb.getPlayers().map((o) => o.citizenId));
    const found = hits.length ? undefined : sb.findPlayer(q);
    const list = found ? [{ citizenId: found.citizenId, name: fullName(found), visits: 0, lastAt: '' }] : hits;
    return { ok: true, hits: list.map((h) => ({ ...h, online: online.has(h.citizenId) })) };
  }, 4);
  callback('write', async (p, i) => {
    if (!can(p, 'records')) return fail(noPower(p));
    const r = await store.setNotes(String(i.ref ?? ''), clean(i.notes, 500), () => authorised(p, 'records'));
    if (!r) return fail(tr(p, 'notes.none'));
    return { ok: true, record: r };
  }, 2);
  callback('draw', async (p, i) => {
    if (!can(p, 'dispensary')) return fail(noPower(p));
    const item = String(i.item ?? '');
    const price = config.dispensary[item];
    if (price === undefined || !sb.items.get(item)) return fail(tr(p, 'stores.none'));
    const count = Number(i.count ?? 1);
    if (p.items.count(item) + count > config.dispensaryLimit) return fail(tr(p, 'stores.limit', { limit: config.dispensaryLimit, item: itemLabel(p, item) }));
    const cost = price * count;
    const account = p.money.get('purse') >= cost ? 'purse' : p.money.get('gringotts') >= cost ? 'gringotts' : null;
    if (cost > 0 && !account) return fail(tr(p, 'stores.cantAfford', { amount: coins(p, cost) }));
    if (cost > 0 && !p.money.remove(account!, cost, tr(p, 'stores.ledger'))) return fail(tr(p, 'stores.cantAfford', { amount: coins(p, cost) }));
    if (!p.items.add(item, count)) {
      if (cost > 0) refund(p, account!, cost, tr(p, 'stores.ledger'), newRef('F'));
      return fail(tr(p, 'stores.noRoom'));
    }
    if (cost > 0 && config.fees.mode === 'fund') {
      try { await store.addFund(cost); }
      catch (e) {
        // The goods have already changed hands. Reconcile the credit without giving a free item.
        log.error(newRef('F') + ' stores credit ' + p.citizenId + ' ' + item + ' x' + count + ' ' + cost, e);
      }
    }
    return { ok: true, state: await officeState(p) };
  }, 3);
  // Curse wounds are the Aurors' business. The report names the patient and the place, never a culprit: that's for them to find.
  callback('report', async (p, i) => {
    if (!can(p, 'report')) return fail(noPower(p));
    if (!aurorReports()) return fail(tr(p, 'report.off'));
    const r = await store.recordByRef(String(i.ref ?? ''));
    if (!r) return fail(tr(p, 'notes.none'));
    if (r.cause !== 'curse') return fail(tr(p, 'report.off'));
    if (!await store.reserveReport(r.ref)) return fail(tr(p, 'report.already'));
    if (!authorised(p, 'report')) {
      await store.releaseReport(r.ref);
      return fail(noPower(p));
    }
    let reportRef: string | undefined;
    try {
      const lang = sb.i18n.default;
      const filed = await getAuror()!.report({
        kind: 'wounding', summary: sb.i18n.t(lang, `mungos.report.summary.${r.cause ?? 'accident'}`, { name: r.patient }),
        description: clean(i.notes, 300) || r.notes.slice(0, 300), source: `${HOSPITAL}: ${fullName(p)}`, notify: true,
      });
      if (!filed) {
        await store.releaseReport(r.ref);
        return fail(tr(p, 'report.off'));
      }
      reportRef = filed.ref;
      await store.linkReport(r.ref, reportRef);
    } catch (e) {
      // Never retry an ambiguous external write. Keep the reservation for reconciliation.
      log.error('Check Auror report ' + r.ref + ' ' + (reportRef ?? 'unknown'), e);
      if (!reportRef) return fail(tr(p, 'report.off'));
    }
    staffLog('auror report', r.patient, r.ref + ' ' + reportRef, p);
    return { ok: true, ref: reportRef, record: r };
  }, 1);

  /* ---- the boss's desk: the usual sb-jobs hiring, promoting and firing, for their own staff ---- */
  const staffTarget = (p: SpellBoxPlayer, i: Record<string, unknown>): SpellBoxPlayer | Fail => {
    if (!personnel(p)) return fail(tr(p, 'staff.bossOnly'));
    const t = sb.getPlayerByCitizenId(String(i.citizenId ?? ''));
    return t ?? fail(tr(p, 'staff.notHere'));
  };
  callback('promote', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const r = getJobs()!.setGrade(p, t, Number(i.grade));
    if (!r.ok) return r;
    const job = sb.getPlayerByCitizenId(t.citizenId)?.data.job;
    if (job) staffLog('grade', fullName(t), job.name + ' ' + job.grade, p);
    return { ok: true, state: await officeState(p) };
  }, 2);
  callback('dismiss', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const job = p.data.job.name;
    const r = getJobs()!.fire(p, t);
    if (!r.ok) return r;
    staffLog('dismiss', fullName(t), job, p);
    return { ok: true, state: await officeState(p) };
  }, 2);
  callback('recruit', (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    if (t.data.job.name === p.data.job.name) return fail(tr(p, 'staff.already', { name: first(t) }));
    // The offer waits on their answer, which can take a while: the boss hears back when it comes.
    const job = p.data.job.name;
    void getJobs()!.hire(p, t).then((r) => {
      if (!still(p)) return;
      if (r.ok) { staffLog('recruit', fullName(t), job, p); p.notify(tr(p, 'staff.joined', { name: fullName(t) }), 'success'); } else p.notify(r.reason, 'error');
    }).catch((e) => log.error('recruiting', e));
    return { ok: true };
  }, 2);

  /* ================================================================== commands */

  const chat = (source: number, text: string) => sb.sendChat(source, text);
  const target = (p: SpellBoxPlayer, id: string | undefined) => {
    const t = sb.findPlayer(id);
    if (!t) p.notify(tr(p, 'nobody'), 'error');
    return t;
  };

  sb.commands.register('healer', { help: 'mungos.help.healer', graduatesOnly: true }, (p) => {
    if (!powersOf(p!).length) return p!.notify(noPower(p!), 'error');
    p!.push('sb-stmungos:open', {});
  });
  sb.commands.register('ward', { help: 'mungos.help.ward' }, async (p) => say(p!, await giveUp(p!)));
  sb.commands.register('rennervate', { help: 'mungos.help.rennervate' }, async (p, a) => { const t = target(p!, a[0]); if (t) say(p!, await revive(t, p!, { ask: true })); });
  sb.commands.register('episkey', { help: 'mungos.help.episkey', graduatesOnly: true }, async (p, a) => { const t = target(p!, a[0]); if (t) say(p!, await treat(t, p!, { ask: true })); });

  // Staff: setting the places up, and putting things right.
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const PLACE_HELP = '/mungoplace bed <name> [label] | wing <name> [label] | exit | remove <name> | list';
  sb.commands.register('mungoplace', { help: PLACE_HELP, permission: 'admin.stmungos' }, async (p, args, source) => {
    const sub = (args[0] ?? 'list').toLowerCase();
    if (sub === 'list') {
      if (!places.length) return chat(source, "No St Mungo's places yet. Stand where you want one and use /mungoplace bed <name>, /mungoplace wing <name> (the Hogwarts hospital wing, for students) or /mungoplace exit.");
      for (const x of places) chat(source, `${x.kind} ${x.name}: ${x.label} (${Math.round(x.position.x)}, ${Math.round(x.position.y)}, ${Math.round(x.position.z)}${x.area ? `, ${x.area}` : ''})`);
      return;
    }
    if (sub === 'remove') {
      const name = slug(args[1] ?? '');
      const ok = await store.removePlace(name);
      places = await store.places();
      return chat(source, ok ? `Removed ${name}.` : `There's no place called ${name}.`);
    }
    if (!['bed', 'wing', 'exit'].includes(sub)) return chat(source, PLACE_HELP);
    if (!p) return chat(source, 'Stand where you want it, in game.');
    const at = world.position(p.source);
    if (!at) return chat(source, "Couldn't read where you're standing. Try again in a moment.");
    const kind = sub as Place['kind'];
    const name = kind === 'exit' ? 'exit' : slug(args[1] ?? '');
    if (!name || name === 'exit' && kind !== 'exit') return chat(source, `Give the bed a name: /mungoplace ${kind} ${kind}-1 ${kind === 'wing' ? 'Hospital wing, bed 1' : 'Spell Damage ward, bed 1'}`);
    const label = kind === 'exit' ? "St Mungo's way out" : (args.slice(2).join(' ').trim() || name);
    await store.setPlace({ kind, name, label, position: { x: at.x, y: at.y, z: at.z }, area: world.area(p.source) });
    places = await store.places();
    staffLog('mungo place', null, `${kind} ${name}`, p);
    chat(source, `Saved ${kind} "${label}" where you're standing.`);
  });

  sb.commands.register('mend', { help: 'mungos.cmd.mend', permission: 'admin.stmungos' }, async (p, args, source) => {
    const t = sb.findPlayer(args[0]);
    if (!t) return chat(source, `Nobody in play matches ${args[0] ?? '?'}.`);
    if (isWounded(t)) {
      if (!world.revive(t.source, 100)) world.setHealth(t.source, 100);
      clearDown(t.citizenId, t);
      sb.emit('stmungos:revived', t, null, null);
    } else world.setHealth(t.source, 100);
    if (resting.has(t.citizenId)) await discharge(t.citizenId);
    pushState(t);
    staffLog('mend', fullName(t), 'staff', p);
    chat(source, `${fullName(t)} is back on their feet.`);
  });

  /* ================================================================== the export */

  const api: SpellBoxStMungosApi = {
    powers: (p) => powersOf(p),
    can: (p, power) => can(p, power),
    healersOnDuty: () => onDuty().length,
    isWounded: (p) => isWounded(p),
    casualties: () => [...down.values()].map(casualty),
    patients: () => [...resting.values()].map(patient),
    revive: (t, by, o) => revive(t, by, { health: o?.health, remedy: o?.remedy }),
    treat: (t, by, o) => treat(t, by, { heal: o?.heal, remedy: o?.remedy }),
    admit: (t, by) => admit(t, by),
    discharge: (cid, by) => discharge(String(cid), by),
    exempt: (p, on) => {
      if (on) { exempt.add(p.source); world.holdDeath(p.source, false); }
      else { exempt.delete(p.source); if (eligible(p)) world.holdDeath(p.source, true); }
    },
    remedies: {
      register: (item, m) => {
        const name = String(item ?? '');
        if (!/^[a-z0-9_]{1,64}$/.test(name) || remedies.get(name)?.source === 'config') return false;
        const heal = Math.min(100, Math.max(0, Number(m?.heal) || 0));
        const rv = m?.revive === null || m?.revive === undefined ? null : Math.min(100, Math.max(1, Number(m.revive) || 1));
        if (heal <= 0 && rv === null) return false;
        const castMs = Math.min(60_000, Math.max(0, Number.isFinite(Number(m?.castMs)) ? Number(m!.castMs) : 2000));
        remedies.set(name, { item: name, heal, revive: rv, castMs, source: clean(m?.source, 40) || 'resource' });
        return true;
      },
      unregister: (item) => (remedies.get(String(item))?.source === 'config' ? false : remedies.delete(String(item))),
      get: (item) => { const m = remedies.get(String(item)); return m ? { ...m } : null; },
      list: () => [...remedies.values()].map((m) => ({ ...m })),
    },
    records: (cid) => store.records(String(cid)),
    fund: () => (config.fees.mode === 'fund' ? store.fund() : Promise.resolve(0)),
  };

  // Anyone already in play when this (re)starts.
  for (const p of sb.getPlayers()) { try { arrive(p); } catch (e) { log.error(`loading ${p.citizenId}`, e); } }
  later(() => { attachEye(); sb.emit('stmungos:ready'); }, Math.min(settle, 1500));
  log.info(`St Mungo's is open: ${Object.keys(config.staff).join(', ') || 'no'} Healer job(s), ${remedies.size} remedies, ${places.filter((x) => x.kind !== 'exit').length} bed(s) set up${config.wounded.enabled ? '' : ' (the wounded respawn the game\'s way)'}`);

  function flush() {
    // Nobody is left lying there with no resource to carry them off, and coming back isn't billed as a ward stay.
    for (const d of down.values()) { const p = sb.getPlayerByCitizenId(d.citizenId); if (p) setMeta(p, { ...meta(p), down: false }); }
    for (const p of sb.getPlayers()) world.holdDeath(p.source, false);
    for (const r of resting.values()) {
      const p = sb.getPlayerByCitizenId(r.citizenId);
      if (p) { setMeta(p, { ...meta(p), rest: { bed: r.bed, secondsLeft: Math.round(r.secondsLeft), since: r.since } }); world.release(p.source); }
    }
  }

  return { api, config, store, died, struck, stoodUp, tick, attachEye, flush };
}
