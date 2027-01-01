import {
  formatCoins, getAdmin, getBillboards, getJobs, getThirdEye,
  type AurorCase, type AurorContraband, type AurorCustody, type AurorEvidence, type AurorReport, type AurorRestrainOptions, type AurorRestraint, type BillboardContent, type AurorPower, type AurorWarrant, type ContrabandSeverity, type EyeOption, type MenuItem, type Result,
  type SpellBoxAurorApi, type SpellBoxPlayer, type SpellBoxServerApi, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { aurorSchema, DEFAULTS, POWERS, type AurorConfig, type Power, type Spot } from './config.js';
import { AurorStore, type Place } from './store.js';
import { locales } from '../locales/index.js';

/** The game, as sb-auror needs it. main.ts fills this in from ArcaneMP; tests bring their own. */
export interface AurorWorld {
  position(source: number): Spot | null;
  area(source: number): string | null;
  /** Keeps them within `radius` cm of `at` (the server clamps where they can go). */
  hold(source: number, owner: string, at: Spot, radius: number): boolean;
  release(source: number, owner: string): void;
  /** Walks them after another player until stopped. Their own controls are off meanwhile. */
  follow(source: number, leader: number, distance: number): boolean;
  stopFollow(source: number): void;
  teleport(source: number, at: Spot): void;
  /** Puts the wand away (it can't be drawn again while casting is off on their client). */
  holster(source: number): void;
  clip(source: number, path: string | null): void;
}

export interface AurorOptions {
  resourceDir?: string;
  config?: unknown;
  world?: AurorWorld;
  clock?: () => number;
  random?: () => number;
  /** How long a body gets to arrive in the world before it's moved or tied (ms). Tests use 0. */
  settleMs?: number;
}

export interface Auror {
  api: SpellBoxAurorApi;
  config: AurorConfig;
  store: AurorStore;
  /** One pass of the custody clock. Runs every 5 seconds by itself. */
  tick(): Promise<void>;
  /** Puts the wanted posters on the boards again. */
  paintBoards(): Promise<void>;
  /** Adds the officer options to the 3rd eye (again, after sb-3rdeye restarts). */
  attachEye(): boolean;
  /** Writes everyone's custody time down now (the resource is stopping). */
  flush(): Promise<void>;
}

type Fail = { ok: false; reason: string };
const OK: Result = { ok: true };
const fail = (reason: string): Fail => ({ ok: false, reason });
const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const first = (p: SpellBoxPlayer) => p.data.charinfo.firstName;
const dist = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const ROPES = 'sb-auror';
const CUSTODY = 'sb-auror:custody';
const MINISTRY = 'the Ministry';

/** A world where nothing moves: for servers (and tests) that run sb-auror without the game. */
const NO_WORLD: AurorWorld = {
  position: () => null, area: () => null, hold: () => false, release: () => {}, follow: () => false,
  stopFollow: () => {}, teleport: () => {}, holster: () => {}, clip: () => {},
};

interface Bound { by: string | null; escortedBy: number | null; kind: AurorRestraint['kind']; since: number; until: number | null }
type Held = AurorCustody & { lastSaved: number; tickedAt: number };
interface Meta { restrained?: boolean; wand?: string | null; /** A binding rope (not Incarcerous): when it falls away by itself, in ms. 0 for never. */ rope?: number | null }

/**
 * sb-auror: Magical Law Enforcement. Officers (jobs listed in config `forces`) get powers by grade:
 * Incarcerous, escorting, searching, taking wands, holding cells, fines, Azkaban, warrants. Case
 * files, warrants and custody are kept in the database; the ropes and the wand live on the character.
 */
export async function register(sb: SpellBoxServerApi, options: AurorOptions = {}): Promise<Auror> {
  const log = sb.logger('sb-auror');
  const clock = options.clock ?? Date.now;
  const random = options.random ?? Math.random;
  const world = options.world ?? NO_WORLD;
  const config: AurorConfig = options.config !== undefined || !options.resourceDir
    ? (() => { const r = aurorSchema.safeParse(options.config ?? DEFAULTS); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'auror', aurorSchema, DEFAULTS, (m) => log.info(m));

  sb.i18n.register('sb-auror', locales);
  sb.i18n.registerLabels(Object.fromEntries(Object.entries(config.charges).map(([id, c]) => [`auror.charge.${id}`, c.label])));
  sb.items.define('dark_artefact', {
    label: 'Cursed Artefact', weight: 300, stack: false, usable: false, consume: false, category: 'valuable',
    description: 'Something nasty wrapped in old cloth. The Ministry would very much like a word.',
  });
  /** What officers can seize on sight: the owner's list, plus whatever other resources flag while they run. */
  const contraband = new Map<string, AurorContraband>();
  for (const item of config.search.contraband) contraband.set(item, { item, severity: item === 'dark_artefact' ? 3 : 2, charge: config.charges.dark_artefact && item === 'dark_artefact' ? 'dark_artefact' : config.charges.contraband ? 'contraband' : null, source: 'config' });
  const severityOf = (item: string): ContrabandSeverity | null => contraband.get(item)?.severity ?? null;
  const CLASS = ['', 'C', 'B', 'A'] as const;

  for (const job of Object.keys(config.forces)) if (!sb.jobs.get(job)) log.warn(`config forces.${job}: there's no "${job}" job in sb-core's jobs.json, so nobody gets those powers`);

  await AurorStore.migrate(sb);
  const store = new AurorStore(sb, clock);

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`auror.${key}`, vars);
  const coins = (p: SpellBoxPlayer | string, n: number) => formatCoins(n, 'long', typeof p === 'string' ? p : p.language());
  const chargeName = (target: number | string, id: string) => sb.i18n.label(target, `auror.charge.${id}`, config.charges[id]?.label ?? id);
  const staffLog = (action: string, target: string | null, detail: string, by: SpellBoxPlayer | undefined) => {
    try { getAdmin()?.log(action, target, detail, by ? fullName(by) : MINISTRY); } catch { /* sb-admin is optional */ }
  };
  const still = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;

  /* ================================================================== powers */

  const powersOf = (p: SpellBoxPlayer): AurorPower[] => {
    const job = p.data.job;
    const force = config.forces[job.name];
    if (!force || (config.dutyRequired && !job.onDuty)) return [];
    return POWERS.filter((x) => force[x] !== undefined && job.grade >= force[x]!);
  };
  const can = (p: SpellBoxPlayer, power: Power) => powersOf(p).includes(power);
  const isOfficer = (p: SpellBoxPlayer) => !!config.forces[p.data.job.name];
  const onDuty = () => sb.getPlayers().filter((p) => powersOf(p).length > 0);

  const near = (a: SpellBoxPlayer, b: SpellBoxPlayer) => {
    const pa = world.position(a.source), pb = world.position(b.source);
    return !!pa && !!pb && dist(pa, pb) <= config.reach + 100;
  };

  /** Checks an officer may do this to that target. Returns the reason they can't, or null. */
  const refuse = (by: SpellBoxPlayer | undefined, power: Power, target?: SpellBoxPlayer): string | null => {
    if (!by) return null;
    if (!can(by, power)) return isOfficer(by) && config.dutyRequired && !by.data.job.onDuty ? tr(by, 'offDuty') : tr(by, 'noPower');
    if (target && target.citizenId === by.citizenId) return tr(by, 'notYourself');
    if (target && !near(by, target)) return tr(by, 'tooFar', { name: first(target) });
    return null;
  };

  /* ================================================================== state on the character */

  const bound = new Map<string, Bound>();
  const custody = new Map<string, Held>();
  const settle = options.settleMs ?? 3000;
  const later = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms) as unknown as { unref?: () => void }; t.unref?.(); };
  const struggled = new Map<string, number>();
  const backups = new Map<string, number>();
  /** When each prisoner may next be told off for wandering (so a hold fighting a respawn doesn't spam). */
  const pulled = new Map<string, number>();
  let places: Place[] = await store.places();

  const meta = (p: SpellBoxPlayer): Meta => ({ ...(p.metadata.get<Meta>('auror') ?? {}) });
  const setMeta = (p: SpellBoxPlayer, m: Meta) => p.metadata.set('auror', m);
  const isRestrained = (p: SpellBoxPlayer) => bound.has(p.citizenId);
  const hasWand = (p: SpellBoxPlayer) => !meta(p).wand;

  const placeLabel = (p: SpellBoxPlayer, c: AurorCustody) => (c.kind === 'azkaban' ? tr(p, 'azkaban') : places.find((x) => x.name === c.place)?.label ?? c.place);

  const pushState = (p: SpellBoxPlayer) => {
    const b = bound.get(p.citizenId);
    const c = custody.get(p.citizenId);
    p.push('sb-auror:state', {
      restrained: !!b,
      escorted: !!b?.escortedBy,
      wand: hasWand(p),
      struggle: config.restrain.struggle && !!b && !b.escortedBy,
      custody: c ? { kind: c.kind, label: placeLabel(p, c), secondsLeft: c.secondsLeft } : null,
      officer: isOfficer(p),
      powers: powersOf(p),
      key: config.key,
    });
  };

  const eyeOff = (p: SpellBoxPlayer, off: boolean) => { try { getThirdEye()?.setPlayerEnabled(p, !off); } catch { /* sb-3rdeye is optional */ } };

  const tie = (target: SpellBoxPlayer, by: SpellBoxPlayer | undefined, how: { kind?: AurorRestraint['kind']; until?: number | null; label?: string } = {}) => {
    const kind = how.kind === 'rope' ? 'rope' : 'incarcerous';
    bound.set(target.citizenId, { by: by ? fullName(by) : how.label ?? null, escortedBy: null, kind, since: clock(), until: how.until ?? null });
    target.metadata.set('restrained', true);
    setMeta(target, { ...meta(target), restrained: true, rope: kind === 'rope' ? how.until ?? 0 : null });
    const at = world.position(target.source);
    if (at) world.hold(target.source, ROPES, at, 40);
    if (config.restrain.clip) world.clip(target.source, config.restrain.clip);
    eyeOff(target, true);
    pushState(target);
  };

  const untie = (target: SpellBoxPlayer) => {
    const b = bound.get(target.citizenId);
    if (b?.escortedBy) world.stopFollow(target.source);
    bound.delete(target.citizenId);
    target.metadata.set('restrained', false);
    setMeta(target, { ...meta(target), restrained: false, rope: null });
    world.release(target.source, ROPES);
    if (config.restrain.clip) world.clip(target.source, null);
    if (!custody.has(target.citizenId)) eyeOff(target, false);
    pushState(target);
  };

  /* ================================================================== hands-on */

  async function restrain(target: SpellBoxPlayer, by?: SpellBoxPlayer, options: AurorRestrainOptions = {}): Promise<Result> {
    // Only a resource (no officer) can tie someone another way: an officer always casts Incarcerous.
    const own = by ? {} : options;
    const refused = refuse(by, 'restrain', target);
    if (refused) return fail(refused);
    const who = by ?? target;
    if (isRestrained(target)) return fail(tr(who, 'restrain.already', { name: first(target) }));
    if (custody.has(target.citizenId)) return fail(tr(who, 'inCustody', { name: first(target) }));
    if (by && config.restrain.castMs > 0) {
      const done = await by.ui.progress(tr(by, 'restrain.casting'), config.restrain.castMs);
      if (!done) return fail(tr(by, 'restrain.cancelled'));
      if (!still(target)) return fail(tr(by, 'gone', { name: first(target) }));
      const again = refuse(by, 'restrain', target);
      if (again) return fail(again);
      if (isRestrained(target)) return fail(tr(by, 'restrain.already', { name: first(target) }));
    }
    const seconds = Number(own.maxSeconds);
    const label = typeof own.label === 'string' ? own.label.slice(0, 80) : undefined;
    tie(target, by, { kind: own.kind, until: Number.isFinite(seconds) && seconds > 0 ? clock() + seconds * 1000 : null, label });
    if (!own.quiet) target.notify(by ? tr(target, 'restrain.you', { name: fullName(by) }) : tr(target, own.kind === 'rope' ? 'restrain.youRope' : 'restrain.youMinistry'), 'error');
    by?.notify(tr(by, 'restrain.done', { name: first(target) }), 'success');
    sb.emit('auror:restrained', target, by ?? null);
    try { getAdmin()?.log(own.kind === 'rope' ? 'binding rope' : 'incarcerous', fullName(target), '', by ? fullName(by) : label ?? MINISTRY); } catch { /* sb-admin is optional */ }
    return OK;
  }

  function release(target: SpellBoxPlayer, by?: SpellBoxPlayer, how: 'released' | 'escaped' | 'custody' | 'staff' | 'expired' = 'released'): Result {
    const refused = refuse(by, 'restrain', target);
    if (refused) return fail(refused);
    if (!isRestrained(target)) return fail(tr(by ?? target, 'release.notBound', { name: first(target) }));
    untie(target);
    if (how === 'expired') target.notify(tr(target, 'release.expired'), 'success');
    if (how === 'released') {
      target.notify(tr(target, by ? 'release.you' : 'release.cut'), 'success');
      by?.notify(tr(by, 'release.done', { name: first(target) }), 'success');
      staffLog('relashio', fullName(target), '', by);
    }
    sb.emit('auror:released', target, by ?? null, how);
    return OK;
  }

  function escort(target: SpellBoxPlayer, by: SpellBoxPlayer): Result {
    const refused = refuse(by, 'escort', target);
    if (refused) return fail(refused);
    const b = bound.get(target.citizenId);
    if (!b) return fail(tr(by, 'escort.notBound', { name: first(target) }));
    if (b.escortedBy === by.source) return fail(tr(by, 'escort.already', { name: first(target) }));
    if (b.escortedBy) world.stopFollow(target.source);
    world.release(target.source, ROPES);
    if (!world.follow(target.source, by.source, config.escort.distance)) {
      const at = world.position(target.source);
      if (at) world.hold(target.source, ROPES, at, 40);
      return fail(tr(by, 'escort.failed'));
    }
    b.escortedBy = by.source;
    pushState(target);
    target.notify(tr(target, 'escort.you', { name: fullName(by) }));
    by.notify(tr(by, 'escort.done', { name: first(target) }), 'success');
    return OK;
  }

  function stopEscort(target: SpellBoxPlayer): Result {
    const b = bound.get(target.citizenId);
    if (!b?.escortedBy) return fail(tr(target, 'escort.none'));
    world.stopFollow(target.source);
    const officer = sb.getPlayer(b.escortedBy);
    b.escortedBy = null;
    const at = world.position(target.source);
    if (at) world.hold(target.source, ROPES, at, 40);
    pushState(target);
    officer?.notify(tr(officer, 'escort.stopped', { name: first(target) }));
    return OK;
  }

  function takeWand(target: SpellBoxPlayer, by?: SpellBoxPlayer): Result {
    const refused = refuse(by, 'wand', target);
    if (refused) return fail(refused);
    const who = by ?? target;
    if (by && !isRestrained(target)) return fail(tr(by, 'needsBound', { name: first(target) }));
    if (!hasWand(target)) return fail(tr(who, 'wand.already', { name: first(target) }));
    setMeta(target, { ...meta(target), wand: by ? fullName(by) : MINISTRY });
    world.holster(target.source);
    pushState(target);
    target.notify(tr(target, 'wand.taken'), 'error');
    by?.notify(tr(by, 'wand.took', { name: first(target) }), 'success');
    staffLog('take wand', fullName(target), '', by);
    return OK;
  }

  function returnWand(target: SpellBoxPlayer, by?: SpellBoxPlayer): Result {
    const refused = refuse(by, 'wand', target);
    if (refused) return fail(refused);
    if (hasWand(target)) return fail(tr(by ?? target, 'wand.has', { name: first(target) }));
    setMeta(target, { ...meta(target), wand: null });
    pushState(target);
    target.notify(tr(target, 'wand.back'), 'success');
    by?.notify(tr(by, 'wand.gave', { name: first(target) }), 'success');
    return OK;
  }

  /* ---- crime reports and the evidence locker ---- */

  const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  const investigating = () => config.investigations.enabled;

  async function report(input: { kind: string; summary: string; where?: string; position?: Spot | null; description?: string; source?: string; notify?: boolean; marker?: boolean }): Promise<AurorReport | null> {
    if (!investigating()) return null;
    const kind = clean(input?.kind, 24).toLowerCase().replace(/[^a-z0-9_]+/g, '_') || 'other';
    const summary = clean(input?.summary, 300);
    if (!summary) return null;
    const pos = input.position && [input.position.x, input.position.y, input.position.z].every(Number.isFinite) ? { x: Number(input.position.x), y: Number(input.position.y), z: Number(input.position.z) } : null;
    // Never more open at once than the Office can read: the oldest goes cold.
    const open = await store.reports('open', config.investigations.maxOpen + 20);
    for (const old of open.slice(config.investigations.maxOpen - 1)) {
      const shut = await store.closeReport(old.ref, 'cold', MINISTRY);
      if (shut) sb.emit('auror:reportClosed', shut);
    }
    const r = await store.addReport({ kind, summary, where: clean(input.where, 120), position: pos, description: clean(input.description, 300), source: clean(input.source, 80) || 'server' });
    if (input.notify) {
      for (const o of onDuty()) {
        o.notify(tr(o, 'report.new', { ref: r.ref, summary: r.summary, where: r.where || tr(o, 'report.somewhere') }), 'warning');
        if (input.marker && pos) o.push('sb-auror:backup', { key: `sb-auror:report:${r.ref}`, x: pos.x, y: pos.y, z: pos.z, label: tr(o, 'report.marker', { ref: r.ref }), seconds: config.backup.seconds });
      }
    }
    sb.emit('auror:reported', r);
    return r;
  }

  async function closeReport(ref: string, outcome: string, by?: SpellBoxPlayer, caseRef: string | null = null): Promise<Result> {
    if (by && !can(by, 'records')) return fail(tr(by, 'noPower'));
    const r = await store.closeReport(String(ref ?? ''), clean(outcome, 200) || 'closed', by ? fullName(by) : MINISTRY, caseRef);
    if (!r) return fail(by ? tr(by, 'report.none') : 'No open report with that reference.');
    sb.emit('auror:reportClosed', r);
    staffLog('close report', r.suspectName, `${r.ref} ${r.outcome ?? ''}${caseRef ? ` ${caseRef}` : ''}`, by);
    return OK;
  }

  /** Who last earned a bounty off whom, so two friends can't pass the same bottle back and forth for coin. */
  const bountied = new Map<string, number>();
  const payBounty = async (by: SpellBoxPlayer, target: SpellBoxPlayer, severity: ContrabandSeverity | null): Promise<number> => {
    const b = config.search.bounty;
    if (!b.enabled || !severity) return 0;
    const amount = [0, b.classC, b.classB, b.classA][severity] ?? 0;
    if (amount <= 0) return 0;
    const key = `${by.citizenId}:${target.citizenId}`;
    if ((bountied.get(key) ?? 0) > clock()) return 0;
    bountied.set(key, clock() + b.cooldownMinutes * 60_000);
    if (bountied.size > 2000) for (const [k, t] of bountied) if (t <= clock()) bountied.delete(k);
    if (b.payTo === 'treasury') { await store.addTreasury(amount); return amount; }
    return by.money.add('gringotts', amount, tr(by, 'search.bountyLedger')) ? amount : 0;
  };

  /** Takes one slot off them and into the locker. The goods are kept, never destroyed. */
  const seize = async (target: SpellBoxPlayer, by: SpellBoxPlayer, slotNo: number): Promise<AurorEvidence | null> => {
    const taken = target.items.take(slotNo);
    if (!taken) return null;
    const label = (who: SpellBoxPlayer) => sb.i18n.label(who.source, `core.item.${taken.name}`, sb.items.get(taken.name)?.label ?? taken.name);
    const severity = severityOf(taken.name);
    let e: AurorEvidence;
    try {
      e = await store.addEvidence({ reportRef: null, item: taken.name, count: taken.count, metadata: taken.metadata ?? {}, severity, fromCitizenId: target.citizenId, fromName: fullName(target), seizedBy: fullName(by) });
    } catch (err) {
      // The locker didn't take it: they get it back rather than losing it for nothing.
      target.items.put({ name: taken.name, count: taken.count, metadata: taken.metadata });
      log.error('writing to the evidence locker', err);
      return null;
    }
    by.notify(tr(by, 'search.seized', { item: label(by), count: taken.count }), 'success');
    target.notify(tr(target, 'search.seizedYou', { item: label(target), count: taken.count }), 'error');
    const paid = await payBounty(by, target, severity);
    if (paid > 0 && config.search.bounty.payTo === 'officer') by.notify(tr(by, 'search.bounty', { amount: coins(by, paid) }), 'success');
    staffLog('seize', fullName(target), `${taken.count}x ${taken.name} ${e.ref}`, by);
    sb.emit('auror:seized', e, by);
    return e;
  };

  async function search(target: SpellBoxPlayer, by: SpellBoxPlayer): Promise<Result> {
    const refused = refuse(by, 'search', target);
    if (refused) return fail(refused);
    if (!isRestrained(target)) return fail(tr(by, 'needsBound', { name: first(target) }));
    const anything = config.search.seizeAnythingFrom >= 0 && by.data.job.grade >= config.search.seizeAnythingFrom;
    const seizable = (item: string) => anything || contraband.has(item);
    const label = (n: string) => sb.i18n.label(by.source, `core.item.${n}`, sb.items.get(n)?.label ?? n);
    const purse = target.money.get('purse');
    // Contraband first, worst first, so it can't hide at the bottom of a full satchel.
    const items = target.items.list().slice().sort((a, b) => (severityOf(b.name) ?? 0) - (severityOf(a.name) ?? 0) || a.slot - b.slot);
    const illegal = items.filter((i) => contraband.has(i.name));
    target.notify(tr(target, 'search.you', { name: fullName(by) }));
    const rows: MenuItem[] = items.map((s) => {
      const sev = severityOf(s.name);
      return {
        label: `${sev ? '⚠ ' : ''}${label(s.name)}${s.count > 1 ? ` ×${s.count}` : ''}`,
        description: sev ? tr(by, 'search.contrabandClass', { class: CLASS[sev]! }) : seizable(s.name) ? tr(by, 'search.seizable') : undefined,
        value: String(s.slot),
      };
    });
    if (illegal.length > 1) rows.unshift({ label: tr(by, 'search.seizeAll', { count: illegal.length }), description: tr(by, 'search.seizeAllHint'), value: 'all' });
    const sub = `${tr(by, 'search.purse', { amount: coins(by, purse) })}${illegal.length ? ` · ${tr(by, 'search.found', { count: illegal.length })}` : ''}`;
    const pick = await by.ui.menu(tr(by, 'search.title', { name: first(target) }), rows.length ? rows : [{ label: tr(by, 'search.empty'), value: '' }], sub);
    if (!pick) return OK;
    if (!still(target) || !near(by, target)) return fail(tr(by, 'tooFar', { name: first(target) }));
    const again = refuse(by, 'search', target);
    if (again) return fail(again);
    const seized: AurorEvidence[] = [];
    if (pick === 'all') {
      for (const s of target.items.list().filter((i) => contraband.has(i.name))) { const e = await seize(target, by, s.slot); if (e) seized.push(e); }
      if (!seized.length) return fail(tr(by, 'search.gone'));
    } else {
      const slot = target.items.at(Number(pick));
      if (!slot) return fail(tr(by, 'search.gone'));
      if (!seizable(slot.name)) return fail(tr(by, 'search.notSeizable', { item: label(slot.name) }));
      const e = await seize(target, by, slot.slot);
      if (!e) return fail(tr(by, 'search.gone'));
      seized.push(e);
    }
    // Straight onto a report, if there's one it could belong to. Otherwise it waits in the locker.
    if (investigating() && can(by, 'records')) {
      const open = await store.reports('open', 12);
      if (open.length) {
        const to = await by.ui.menu(tr(by, 'search.attachTitle'), [
          { label: tr(by, 'search.attachNone'), value: '-' },
          ...open.map((r) => ({ label: `${r.ref} · ${r.summary}`.slice(0, 90), description: [r.where, r.description].filter(Boolean).join(' · ').slice(0, 120) || undefined, value: r.ref })),
        ], tr(by, 'search.attachSub', { count: seized.length }));
        if (to && to !== '-') {
          for (const e of seized) await store.attachEvidence(e.ref, to);
          const linked = await store.reportByRef(to);
          if (linked && !linked.suspectCitizenId) await store.setReportSuspect(to, target.citizenId, fullName(target));
          by.notify(tr(by, 'search.attached', { ref: to }), 'success');
        }
      }
    }
    return OK;
  }

  /* ================================================================== custody */

  const cellsFree = () => {
    const n = new Map<string, number>();
    for (const c of custody.values()) n.set(c.place, (n.get(c.place) ?? 0) + 1);
    return places.filter((p) => p.kind === 'cell').map((p) => ({ p, n: n.get(p.name) ?? 0 }))
      .sort((a, b) => a.n - b.n || a.p.name.localeCompare(b.p.name));
  };
  const placeFor = (kind: 'cell' | 'azkaban', name?: string): Place | undefined => {
    if (kind === 'azkaban') return places.find((p) => p.kind === 'azkaban');
    if (name) return places.find((p) => p.kind === 'cell' && p.name === name);
    return cellsFree()[0]?.p;
  };
  const radiusOf = (kind: 'cell' | 'azkaban') => (kind === 'azkaban' ? config.azkaban.radius : config.cells.radius);

  const track = (p: SpellBoxPlayer) => {
    const c = custody.get(p.citizenId);
    p.ui.track('auror', c ? { title: placeLabel(p, c), detail: tr(p, c.kind === 'azkaban' ? 'custody.trackAzkaban' : 'custody.trackCell'), icon: c.kind === 'azkaban' ? 'lock' : 'key', endsInMs: c.secondsLeft * 1000 } : null);
  };

  /** Puts them in their place (after a sentence, a reconnect or a wander). */
  const lockUp = (p: SpellBoxPlayer, c: AurorCustody, move: boolean) => {
    const place = placeFor(c.kind, c.kind === 'cell' ? c.place : undefined);
    if (!place) return;
    if (move) world.teleport(p.source, place.position);
    world.hold(p.source, CUSTODY, place.position, radiusOf(c.kind));
    eyeOff(p, true);
  };

  async function putAway(target: SpellBoxPlayer, kind: 'cell' | 'azkaban', place: Place, minutes: number, caseRef: string | null): Promise<AurorCustody> {
    if (isRestrained(target)) { untie(target); sb.emit('auror:released', target, null, 'custody'); }
    if (kind === 'azkaban' && hasWand(target)) { setMeta(target, { ...meta(target), wand: MINISTRY }); world.holster(target.source); }
    const c: AurorCustody = { citizenId: target.citizenId, name: fullName(target), kind, place: kind === 'azkaban' ? 'azkaban' : place.name, secondsLeft: Math.round(minutes * 60), caseRef, since: new Date(clock()).toISOString() };
    custody.set(target.citizenId, { ...c, lastSaved: clock(), tickedAt: clock() });
    await store.putCustody(c);
    lockUp(target, c, true);
    pushState(target);
    track(target);
    target.notify(tr(target, kind === 'azkaban' ? 'custody.azkabanYou' : 'custody.cellYou', { minutes }), 'error');
    sb.emit('auror:custody', { ...c });
    return c;
  }

  async function free(citizenId: string, by?: SpellBoxPlayer, early = true): Promise<Result> {
    if (by && !can(by, 'pardon')) return fail(tr(by, 'noPower'));
    const held = custody.get(citizenId) ?? await store.custodyOf(citizenId);
    if (!held) return fail(by ? tr(by, 'custody.none') : 'Not in custody.');
    custody.delete(citizenId);
    await store.endCustody(citizenId);
    const p = sb.getPlayerByCitizenId(citizenId);
    // Let out while away: they're still standing in the cell when they come back, so that's sorted then.
    if (!p) await store.addPending(citizenId, held.kind);
    if (p) {
      world.release(p.source, CUSTODY);
      const out = places.find((x) => x.kind === 'release');
      if (out) world.teleport(p.source, out.position);
      if (held.kind === 'azkaban') setMeta(p, { ...meta(p), wand: null });
      if (!isRestrained(p)) eyeOff(p, false);
      p.ui.track('auror', null);
      pushState(p);
      p.notify(tr(p, early ? 'custody.freedEarly' : 'custody.freed'), 'success');
    }
    if (early) staffLog('free', held.name, held.kind, by);
    sb.emit('auror:freed', citizenId, held.kind, early);
    return OK;
  }

  async function tick() {
    const now = clock();
    for (const c of [...custody.values()]) {
      const p = sb.getPlayerByCitizenId(c.citizenId);
      if (!p) continue;
      // Only time in play counts, and a long stall (a server hitch) doesn't eat a sentence.
      const elapsed = (now - c.tickedAt) / 1000;
      c.tickedAt = now;
      if (elapsed > 0 && elapsed < 60) c.secondsLeft = Math.max(0, c.secondsLeft - elapsed);
      if (c.secondsLeft <= 0) { await free(c.citizenId, undefined, false); continue; }
      // Wandered off (a respawn, a fast travel the hold didn't catch): back you go.
      const place = placeFor(c.kind, c.kind === 'cell' ? c.place : undefined);
      const at = world.position(p.source);
      if (place && at && dist(at, place.position) > radiusOf(c.kind) * 1.5 + 200) {
        lockUp(p, c, true);
        if ((pulled.get(c.citizenId) ?? 0) <= now) {
          pulled.set(c.citizenId, now + 30_000);
          p.notify(tr(p, c.kind === 'azkaban' ? 'custody.pulledAzkaban' : 'custody.pulledCell'), 'error');
        }
      }
      if (now - c.lastSaved > 30_000) { c.lastSaved = now; await store.setSecondsLeft(c.citizenId, c.secondsLeft); }
    }
    // A binding rope only holds so long.
    for (const [cid, b] of [...bound]) {
      if (b.until === null || b.until > now) continue;
      const target = sb.getPlayerByCitizenId(cid);
      if (target) release(target, undefined, 'expired'); else bound.delete(cid);
    }
    // An escort whose officer has gone (logged off, off duty) stops where it is.
    for (const [cid, b] of bound) {
      if (!b.escortedBy) continue;
      const officer = sb.getPlayer(b.escortedBy);
      const target = sb.getPlayerByCitizenId(cid);
      if (target && (!officer || !can(officer, 'escort'))) stopEscort(target);
    }
  }
  sb.every(5000, () => { tick().catch((e) => log.error('custody clock', e)); });

  /* ================================================================== case files */

  const lookup = async (citizenId: string): Promise<{ citizenId: string; name: string; player?: SpellBoxPlayer } | undefined> => {
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) return { citizenId, name: fullName(p), player: p };
    const c = await sb.characters.lookup(citizenId);
    return c ? { citizenId, name: c.name } : undefined;
  };

  const checkCharges = (who: SpellBoxPlayer | undefined, ids: unknown): string[] | Fail => {
    const list = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
    if (!list.length) return fail(who ? tr(who, 'case.noCharges') : 'Pick at least one charge.');
    const bad = list.find((id) => !config.charges[id]);
    if (bad) return fail(who ? tr(who, 'case.badCharge', { charge: bad }) : `Unknown charge ${bad}.`);
    return list.slice(0, 30);
  };

  /** Takes what it can: purse first, then the vault. Returns what was paid. */
  const takeFine = async (citizenId: string, player: SpellBoxPlayer | undefined, fine: number, reason: string): Promise<number> => {
    if (fine <= 0) return 0;
    if (player) {
      const fromPurse = Math.min(player.money.get('purse'), fine);
      if (fromPurse > 0) player.money.remove('purse', fromPurse, reason);
      let paid = fromPurse;
      if (paid < fine && config.fines.fromVault) {
        const fromVault = Math.min(player.money.get('gringotts'), fine - paid);
        if (fromVault > 0 && player.money.remove('gringotts', fromVault, reason)) paid += fromVault;
      }
      return paid;
    }
    if (await sb.money.addOffline(citizenId, 'purse', -fine, reason)) return fine;
    if (config.fines.fromVault && await sb.money.addOffline(citizenId, 'gringotts', -fine, reason)) return fine;
    // Neither covers it alone. Split it the way it would go in person, going by the last balances
    // the money log saw (a guess that's wrong only makes that part fail, never overdraw).
    const known: Record<string, number | null> = { purse: null, gringotts: null };
    try {
      for (const h of await sb.money.history(citizenId, 100)) if (h.account in known && known[h.account] === null) known[h.account] = h.balance;
    } catch { /* no history: nothing more can be taken */ }
    let paid = 0;
    const fromPurse = Math.min(fine, Math.max(0, Math.floor(known.purse ?? 0)));
    if (fromPurse > 0 && await sb.money.addOffline(citizenId, 'purse', -fromPurse, reason)) paid += fromPurse;
    if (paid < fine && config.fines.fromVault) {
      const fromVault = Math.min(fine - paid, Math.max(0, Math.floor(known.gringotts ?? 0)));
      if (fromVault > 0 && await sb.money.addOffline(citizenId, 'gringotts', -fromVault, reason)) paid += fromVault;
    }
    return paid;
  };

  async function charge(input: { citizenId: string; charges: string[]; outcome: AurorCase['outcome']; notes?: string; minutes?: number; cell?: string; by?: SpellBoxPlayer; fine?: number; as?: string }) {
    const by = input.by;
    // A resource (a court, say) can put its own name on the file and set the fine itself. An officer can't.
    const signed = by ? fullName(by) : clean(input.as, 80) || MINISTRY;
    const outcome = input.outcome;
    if (!['caution', 'fine', 'cell', 'azkaban'].includes(outcome)) return fail('Unknown outcome.');
    const power: Power = outcome === 'cell' ? 'cell' : outcome === 'azkaban' ? 'azkaban' : 'fine';
    const who = await lookup(String(input.citizenId ?? ''));
    if (!who) return fail(by ? tr(by, 'nobody') : 'No such character.');
    const target = who.player;
    if (by && target?.citizenId === by.citizenId) return fail(tr(by, 'notYourself'));
    const refused = refuse(by, power, outcome === 'cell' || outcome === 'azkaban' ? target : undefined);
    if (refused) return fail(refused);
    const ids = checkCharges(by, input.charges);
    if (!Array.isArray(ids)) return ids;

    const sumFine = ids.reduce((n, id) => n + config.charges[id]!.fine, 0);
    const sumMinutes = ids.reduce((n, id) => n + config.charges[id]!.minutes, 0);
    const own = !by && Number.isFinite(input.fine) ? Math.max(0, Math.round(input.fine!)) : null;
    const fine = outcome === 'caution' ? 0 : own ?? Math.min(sumFine, config.fines.max);
    let minutes = 0;
    let place: Place | undefined;
    if (outcome === 'cell' || outcome === 'azkaban') {
      if (!target) return fail(by ? tr(by, 'case.notHere', { name: who.name }) : 'They need to be in play to be locked up.');
      if (by && !isRestrained(target)) return fail(tr(by, 'needsBound', { name: first(target) }));
      if (custody.has(target.citizenId)) return fail(tr(by ?? target, 'inCustody', { name: first(target) }));
      place = placeFor(outcome, input.cell);
      if (!place) return fail(tr(by ?? target, outcome === 'azkaban' ? 'case.noAzkaban' : 'case.noCells'));
      const asked = Number.isFinite(input.minutes) ? Math.round(input.minutes!) : NaN;
      if (outcome === 'cell') minutes = Math.min(config.cells.maxMinutes, Math.max(1, Number.isNaN(asked) ? (sumMinutes || config.cells.defaultMinutes) : asked));
      else {
        // An officer can go easier than the charges say, never harder. A resource can set anything up to the cap.
        const cap = by ? Math.min(sumMinutes, config.azkaban.maxMinutes) : config.azkaban.maxMinutes;
        minutes = Math.min(cap, Math.max(1, Number.isNaN(asked) ? sumMinutes : asked));
        if (cap < 1) return fail(tr(by ?? target, 'case.noSentence'));
      }
    }

    const ledger = by ? tr(by, 'case.ledger') : 'Ministry of Magic fine';
    const finePaid = await takeFine(who.citizenId, target, fine, target ? tr(target, 'case.ledger') : ledger);
    if (finePaid > 0 && config.fines.mode === 'treasury') await store.addTreasury(finePaid);
    const record = await store.addCase({
      citizenId: who.citizenId, suspect: who.name, officer: signed, officerCitizenId: by?.citizenId ?? null,
      charges: ids, notes: String(input.notes ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), fine, finePaid, minutes, outcome,
    });

    // Brought in: any warrant out for them is served.
    for (const closed of await store.closeWarrantsFor(who.citizenId, signed, 'served')) sb.emit('auror:warrant', closed);
    void paintBoards();

    if (target) {
      const lang = target.language();
      const list = ids.map((id) => chargeName(target.source, id)).join(', ');
      target.notify(tr(target, `case.you.${outcome}`, { ref: record.ref, charges: list, fine: coins(lang, fine) }), outcome === 'caution' ? 'info' : 'error');
      if (finePaid < fine) target.notify(tr(target, 'case.shortYou', { owed: coins(lang, fine - finePaid) }), 'error');
    }
    if (place && target) await putAway(target, outcome as 'cell' | 'azkaban', place, minutes, record.ref);
    by?.notify(tr(by, 'case.filed', { ref: record.ref, name: who.name }), 'success');
    sb.emit('auror:charged', record);
    try { getAdmin()?.log('case', who.name, `${record.ref} ${outcome}${fine ? ` ${formatCoins(fine, 'short', 'en')}` : ''}${minutes ? ` ${minutes}m` : ''}`, signed); } catch { /* sb-admin is optional */ }
    return { ok: true as const, record };
  }

  /* ================================================================== warrants and the boards */

  async function warrant(input: { citizenId: string; charges: string[]; reason?: string; reward?: number; by?: SpellBoxPlayer; as?: string }) {
    const by = input.by;
    const refused = refuse(by, 'warrant');
    if (refused) return fail(refused);
    const who = await lookup(String(input.citizenId ?? ''));
    if (!who) return fail(by ? tr(by, 'nobody') : 'No such character.');
    if (by && who.citizenId === by.citizenId) return fail(tr(by, 'notYourself'));
    const ids = checkCharges(by, input.charges);
    if (!Array.isArray(ids)) return ids;
    const reward = Math.max(0, Math.round(Number(input.reward ?? 0) || 0));
    if (reward > config.warrants.maxReward) return fail(by ? tr(by, 'warrant.rewardMax', { max: coins(by, config.warrants.maxReward) }) : 'Reward too high.');
    const open = await store.openWarrantFor(who.citizenId);
    if (open) return fail(by ? tr(by, 'warrant.already', { name: who.name, ref: open.ref }) : `Already wanted (${open.ref}).`);
    const w = await store.addWarrant({
      citizenId: who.citizenId, suspect: who.name, charges: ids, reason: String(input.reason ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim(),
      reward, issuedBy: by ? fullName(by) : clean(input.as, 80) || MINISTRY,
    });
    for (const o of onDuty()) if (o.citizenId !== by?.citizenId) o.notify(tr(o, 'warrant.issued', { name: w.suspect, ref: w.ref }));
    by?.notify(tr(by, 'warrant.done', { name: w.suspect, ref: w.ref }), 'success');
    sb.emit('auror:warrant', w);
    staffLog('warrant', w.suspect, w.ref, by);
    void paintBoards();
    return { ok: true as const, warrant: w };
  }

  async function closeWarrant(ref: string, reason: string, by?: SpellBoxPlayer): Promise<Result> {
    const refused = refuse(by, 'warrant');
    if (refused) return fail(refused);
    const w = await store.closeWarrant(String(ref ?? ''), by ? fullName(by) : MINISTRY, String(reason ?? '').trim() || 'withdrawn');
    if (!w) return fail(by ? tr(by, 'warrant.none') : 'No open warrant with that reference.');
    by?.notify(tr(by, 'warrant.closed', { ref: w.ref }), 'success');
    sb.emit('auror:warrant', w);
    staffLog('close warrant', w.suspect, w.ref, by);
    void paintBoards();
    return OK;
  }

  let painting: Promise<void> | null = null;
  let paintAgain = false;
  async function paintBoards(): Promise<void> {
    if (!config.billboards.enabled) return;
    if (painting) { paintAgain = true; return painting; }
    painting = (async () => {
      await null; // so `painting` is set before the finally below can clear it
      try {
        do {
          paintAgain = false;
          const boards = getBillboards();
          if (!boards) return;
          const match = config.billboards.match.toLowerCase();
          const mine = boards.list().filter((b) => b.label.toLowerCase().includes(match)).sort((a, b) => a.id.localeCompare(b.id));
          if (!mine.length) return;
          const lang = sb.i18n.default;
          const wanted = await store.openWarrants();
          for (const [i, b] of mine.entries()) {
            const w = wanted.length ? wanted[i % wanted.length]! : null;
            const content: BillboardContent | null = w
              ? { kind: 'template' as const, template: 'wanted' as const, fields: { name: w.suspect, crime: [w.charges.map((id) => chargeName(lang, id)).join(' · '), w.reason].filter(Boolean).join(' · '), reward: w.reward ? formatCoins(w.reward, 'long', lang) : '', picture: '' } }
              : config.billboards.emptyNotice
                ? { kind: 'template' as const, template: 'notice' as const, fields: { title: sb.i18n.t(lang, 'auror.board.emptyTitle'), body: sb.i18n.t(lang, 'auror.board.emptyBody'), footer: sb.i18n.t(lang, 'auror.board.footer') } }
                : null;
            if (!content || JSON.stringify(b.content) === JSON.stringify({ ...b.content, ...content })) continue;
            const r = await boards.update(b.id, { content });
            if (!r.ok) log.warn(`couldn't put a poster on board ${b.id}: ${r.reason}`);
          }
        } while (paintAgain);
      } catch (e) {
        log.error('wanted posters', e);
      } finally {
        painting = null;
      }
    })();
    return painting;
  }
  // A board staff name "wanted" gets a poster straight away. Our own updates come with by 0.
  sb.on('billboards:placed', (b: { label?: string }, by: number) => {
    if (by && String(b?.label ?? '').toLowerCase().includes(config.billboards.match.toLowerCase())) void paintBoards();
  });

  /* ================================================================== struggle and backup */

  async function struggle(p: SpellBoxPlayer): Promise<Result> {
    const b = bound.get(p.citizenId);
    if (!b) return fail(tr(p, 'struggle.notBound'));
    if (!config.restrain.struggle) return fail(tr(p, 'struggle.off'));
    if (b.escortedBy) return fail(tr(p, 'struggle.escorted'));
    const next = struggled.get(p.citizenId) ?? 0;
    if (next > clock()) return fail(tr(p, 'struggle.tooSoon', { seconds: Math.ceil((next - clock()) / 1000) }));
    struggled.set(p.citizenId, clock() + config.restrain.struggleCooldown * 1000);
    const done = await p.ui.progress(tr(p, 'struggle.progress'), config.restrain.struggleMs);
    if (!done || !isRestrained(p) || !still(p)) return OK;
    if (random() >= config.restrain.breakChance) {
      p.notify(tr(p, 'struggle.held'), 'error');
      return OK;
    }
    untie(p);
    p.notify(tr(p, 'struggle.free'), 'success');
    for (const o of onDuty()) {
      const at = world.position(o.source), mine = world.position(p.source);
      if (at && mine && dist(at, mine) < 5000) o.notify(tr(o, 'struggle.escaped', { name: fullName(p) }), 'error');
    }
    sb.emit('auror:released', p, null, 'escaped');
    staffLog('escaped', fullName(p), '', undefined);
    return OK;
  }

  function backup(p: SpellBoxPlayer): Result {
    if (!powersOf(p).length) return fail(tr(p, isOfficer(p) && config.dutyRequired ? 'offDuty' : 'noPower'));
    const next = backups.get(p.citizenId) ?? 0;
    if (next > clock()) return fail(tr(p, 'backup.tooSoon'));
    const at = world.position(p.source);
    if (!at) return fail(tr(p, 'backup.where'));
    backups.set(p.citizenId, clock() + config.backup.cooldown * 1000);
    for (const o of onDuty()) {
      o.push('sb-auror:backup', { key: `sb-auror:backup:${p.citizenId}`, x: at.x, y: at.y, z: at.z, label: tr(o, 'backup.marker', { name: fullName(p) }), seconds: config.backup.seconds });
      if (o.citizenId !== p.citizenId) o.notify(tr(o, 'backup.called', { name: fullName(p), grade: sb.i18n.label(o.source, `core.job.${p.data.job.name}.${p.data.job.grade}`, p.data.job.gradeLabel) }), 'error');
    }
    p.notify(tr(p, 'backup.sent'), 'success');
    sb.emit('auror:backup', p, { ...at });
    return OK;
  }

  /* ================================================================== players coming and going */

  sb.on('player:loaded', (p: SpellBoxPlayer) => {
    void (async () => {
      const held = await store.custodyOf(p.citizenId);
      if (held && held.secondsLeft > 0) {
        custody.set(p.citizenId, { ...held, lastSaved: clock(), tickedAt: clock() });
        // The body needs a moment to arrive before it can be moved.
        later(() => { if (still(p) && custody.has(p.citizenId)) { lockUp(p, held, true); track(p); pushState(p); } }, settle);
        p.notify(tr(p, 'custody.stillHeld', { minutes: Math.ceil(held.secondsLeft / 60) }), 'error');
      } else if (held) {
        await free(p.citizenId, undefined, false);
      } else {
        const away = await store.takePending(p.citizenId);
        if (away) {
          if (away.kind === 'azkaban' && meta(p).wand === MINISTRY) setMeta(p, { ...meta(p), wand: null });
          later(() => {
            if (!still(p) || custody.has(p.citizenId)) return;
            const out = places.find((x) => x.kind === 'release');
            if (out) world.teleport(p.source, out.position);
            if (!isRestrained(p)) eyeOff(p, false);
            pushState(p);
          }, settle);
          p.notify(tr(p, 'custody.freedAway'), 'success');
        }
      }
      const m = meta(p);
      if (m.restrained && config.restrain.keepOnLogout && !custody.has(p.citizenId)) {
        const rope = typeof m.rope === 'number' ? m.rope : null;
        if (rope !== null && rope > 0 && rope <= clock()) {
          // The rope's time ran out while they were away.
          p.metadata.set('restrained', false);
          setMeta(p, { ...m, restrained: false, rope: null });
        } else {
          later(() => { if (still(p) && !isRestrained(p)) { tie(p, undefined, rope === null ? {} : { kind: 'rope', until: rope || null }); p.notify(tr(p, 'restrain.stillBound'), 'error'); } }, settle);
        }
      } else if (m.restrained || p.metadata.get('restrained') === true) {
        p.metadata.set('restrained', false);
        setMeta(p, { ...m, restrained: false });
      }
      pushState(p);
      if (config.warrants.announceArrivals) {
        const w = await store.openWarrantFor(p.citizenId);
        if (w) for (const o of onDuty()) if (o.citizenId !== p.citizenId) o.notify(tr(o, 'warrant.arrived', { name: fullName(p), ref: w.ref }));
      }
    })().catch((e) => log.error(`loading ${p.citizenId}`, e));
  });

  sb.on('player:unloaded', (citizenId: string, source: number) => {
    const c = custody.get(citizenId);
    if (c) { custody.delete(citizenId); store.setSecondsLeft(citizenId, c.secondsLeft).catch((e) => log.error('saving custody time', e)); }
    bound.delete(citizenId);
    struggled.delete(citizenId);
    pulled.delete(citizenId);
    for (const [cid, b] of bound) {
      if (b.escortedBy !== source) continue;
      const t = sb.getPlayerByCitizenId(cid);
      if (t) stopEscort(t); else b.escortedBy = null;
    }
  });

  const refreshOfficer = (p: SpellBoxPlayer) => {
    pushState(p);
    if (!powersOf(p).length) for (const [cid, b] of bound) if (b.escortedBy === p.source) { const t = sb.getPlayerByCitizenId(cid); if (t) stopEscort(t); }
  };
  sb.on('player:dutyChanged', (p: SpellBoxPlayer) => refreshOfficer(p));
  sb.on('player:jobChanged', (p: SpellBoxPlayer) => refreshOfficer(p));

  /* ================================================================== the 3rd eye */

  const nobodyHeld = (t: SpellBoxPlayer | null): t is SpellBoxPlayer => !!t && !custody.has(t.citizenId);
  const say = (p: SpellBoxPlayer, r: Result) => { if (!r.ok) p.notify(r.reason, 'error'); };
  const eyeOptions: EyeOption[] = [
    { name: 'restrain', label: 'auror.eye.restrain', icon: 'wand', order: 30, distance: config.reach,
      canInteract: ({ player, target }) => nobodyHeld(target) && !isRestrained(target) && can(player, 'restrain'),
      onSelect: async ({ player, target }) => { if (target) say(player, await restrain(target, player)); } },
    { name: 'release', label: 'auror.eye.release', icon: 'hand', order: 31, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isRestrained(target) && can(player, 'restrain'),
      onSelect: ({ player, target }) => { if (target) say(player, release(target, player)); } },
    { name: 'escort', label: 'auror.eye.escort', icon: 'users', order: 32, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isRestrained(target) && bound.get(target.citizenId)?.escortedBy !== player.source && can(player, 'escort'),
      onSelect: ({ player, target }) => { if (target) say(player, escort(target, player)); } },
    { name: 'stopEscort', label: 'auror.eye.stopEscort', icon: 'hand', order: 32, distance: config.reach + 200,
      canInteract: ({ player, target }) => !!target && bound.get(target.citizenId)?.escortedBy === player.source,
      onSelect: ({ player, target }) => { if (target) say(player, stopEscort(target)); } },
    { name: 'search', label: 'auror.eye.search', icon: 'search', order: 33, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isRestrained(target) && can(player, 'search'),
      onSelect: async ({ player, target }) => { if (target) say(player, await search(target, player)); } },
    { name: 'takeWand', label: 'auror.eye.takeWand', icon: 'wand', order: 34, distance: config.reach,
      canInteract: ({ player, target }) => !!target && isRestrained(target) && hasWand(target) && can(player, 'wand'),
      onSelect: ({ player, target }) => { if (target) say(player, takeWand(target, player)); } },
    { name: 'returnWand', label: 'auror.eye.returnWand', icon: 'wand', order: 34, distance: config.reach,
      canInteract: ({ player, target }) => nobodyHeld(target) && !hasWand(target) && can(player, 'wand'),
      onSelect: ({ player, target }) => { if (target) say(player, returnWand(target, player)); } },
    { name: 'caseFile', label: 'auror.eye.caseFile', icon: 'scroll', order: 35, distance: config.reach,
      canInteract: ({ player, target }) => nobodyHeld(target) && can(player, 'fine'),
      onSelect: ({ player, target }) => { if (target) player.push('sb-auror:open', { tab: 'case', citizenId: target.citizenId }); } },
    { name: 'record', label: 'auror.eye.record', icon: 'document', order: 36, distance: config.reach,
      canInteract: ({ player, target }) => !!target && can(player, 'records'),
      onSelect: ({ player, target }) => { if (target) player.push('sb-auror:open', { tab: 'records', citizenId: target.citizenId }); } },
  ];

  const attachEye = (): boolean => {
    const eye = getThirdEye();
    if (!eye) return false;
    try {
      eye.addGlobalPlayer(eyeOptions, { resource: 'sb-auror', id: 'sb-auror:officer' });
      // Anyone already tied up or locked away keeps their eye shut.
      for (const cid of [...bound.keys(), ...custody.keys()]) { const p = sb.getPlayerByCitizenId(cid); if (p) eyeOff(p, true); }
      return true;
    } catch (e) {
      log.warn(`couldn't add the officer options to the 3rd eye: ${(e as Error).message}`);
      return false;
    }
  };

  /* ================================================================== the office screen */

  const chargeList = (p: SpellBoxPlayer) => Object.entries(config.charges).map(([id, c]) => ({ id, label: chargeName(p.source, id), fine: c.fine, minutes: c.minutes }));

  /** The boss's view of their own force: who's in town, and the grades they can hand out. Null for everyone else. */
  const personnel = (p: SpellBoxPlayer) => {
    const job = p.data.job;
    if (!job.isBoss || !isOfficer(p) || !getJobs()) return null;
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

  const officeState = async (p: SpellBoxPlayer) => {
    const powers = powersOf(p);
    const files = investigating() && powers.includes('records');
    const [wanted, prisoners, recent, treasury, reports, locker] = await Promise.all([
      store.openWarrants(),
      store.allCustody(),
      powers.includes('records') ? store.recentCases(25) : Promise.resolve([]),
      config.fines.mode === 'treasury' && p.data.job.isBoss ? store.treasury() : Promise.resolve(null),
      files ? store.reports('open', config.investigations.maxOpen) : Promise.resolve([]),
      files ? store.evidence(undefined, 120) : Promise.resolve([]),
    ]);
    const wantedIds = new Set(wanted.map((w) => w.citizenId));
    const here = world.position(p.source);
    const heldIn = new Map<string, number>();
    for (const c of custody.values()) heldIn.set(c.place, (heldIn.get(c.place) ?? 0) + 1);
    const people = sb.getPlayers().filter((o) => o.citizenId !== p.citizenId).map((o) => {
      const at = world.position(o.source);
      return {
        citizenId: o.citizenId, name: fullName(o), session: sb.accounts.details(o.source)?.sessionId ?? null,
        distance: here && at ? Math.round(dist(here, at)) : null, restrained: isRestrained(o), wand: hasWand(o),
        custody: custody.has(o.citizenId), wanted: wantedIds.has(o.citizenId),
      };
    }).sort((a, b) => (a.distance ?? 1e12) - (b.distance ?? 1e12)).slice(0, 80);
    // Live seconds for anyone held and in play, so the list counts down properly.
    const live = prisoners.map((c) => ({ ...c, secondsLeft: Math.round(custody.get(c.citizenId)?.secondsLeft ?? c.secondsLeft), online: !!sb.getPlayerByCitizenId(c.citizenId), placeLabel: placeLabel(p, c) }));
    return {
      me: { name: fullName(p), job: sb.i18n.label(p.source, `core.job.${p.data.job.name}`, p.data.job.label), grade: sb.i18n.label(p.source, `core.job.${p.data.job.name}.${p.data.job.grade}`, p.data.job.gradeLabel), powers, onDuty: p.data.job.onDuty, boss: p.data.job.isBoss },
      charges: chargeList(p),
      limits: { maxFine: config.fines.max, cellMax: config.cells.maxMinutes, cellDefault: config.cells.defaultMinutes, azkabanMax: config.azkaban.maxMinutes, maxReward: config.warrants.maxReward },
      cells: places.filter((x) => x.kind === 'cell').map((x) => ({ name: x.name, label: x.label, held: heldIn.get(x.name) ?? 0 })),
      azkaban: places.some((x) => x.kind === 'azkaban'),
      people, wanted, prisoners: live, recent, treasury,
      investigations: files ? {
        reports,
        evidence: locker.map((e) => ({ ...e, label: sb.i18n.label(p.source, `core.item.${e.item}`, sb.items.get(e.item)?.label ?? e.item) })),
      } : null,
      personnel: personnel(p),
      language: p.language(),
    };
  };

  const plainInput = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const callback = (name: string, fn: (p: SpellBoxPlayer, input: Record<string, unknown>) => unknown, perSecond = 3) =>
    sb.callbacks.register(`sb-auror:${name}`, (p, input) => fn(p, plainInput(input)), { perSecond });

  callback('office', async (p) => {
    if (!powersOf(p).length) return { ok: false, reason: tr(p, isOfficer(p) && config.dutyRequired ? 'offDuty' : 'noPower') };
    return { ok: true, state: await officeState(p) };
  });
  callback('hello', (p) => { pushState(p); return { ok: true }; });
  callback('charge', async (p, i) => {
    const r = await charge({ citizenId: String(i.citizenId ?? ''), charges: i.charges as string[], outcome: String(i.outcome ?? '') as AurorCase['outcome'], notes: String(i.notes ?? '').slice(0, 1000), minutes: i.minutes === undefined || i.minutes === null || i.minutes === '' ? undefined : Number(i.minutes), cell: i.cell ? String(i.cell) : undefined, by: p });
    if (!r.ok) return r;
    // Filed from a report: that's the investigation closed.
    const from = String(i.report ?? '').trim();
    if (from && can(p, 'records')) {
      const open = await store.reportByRef(from);
      if (open?.status === 'open') {
        if (!open.suspectCitizenId) await store.setReportSuspect(open.ref, r.record.citizenId, r.record.suspect);
        await closeReport(open.ref, 'charged', p, r.record.ref);
      }
    }
    return { ok: true, ref: r.record.ref, state: await officeState(p) };
  }, 2);
  /* ---- investigations: reports and the evidence locker ---- */
  const filesOnly = (p: SpellBoxPlayer): Fail | null => (!investigating() ? fail(tr(p, 'report.off')) : !can(p, 'records') ? fail(tr(p, 'noPower')) : null);
  callback('reportSuspect', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    const id = String(i.citizenId ?? '').trim();
    const who = id ? await lookup(id) : null;
    if (id && !who) return fail(tr(p, 'nobody'));
    const r = await store.setReportSuspect(String(i.ref ?? ''), who?.citizenId ?? null, who?.name ?? null);
    if (!r) return fail(tr(p, 'report.none'));
    staffLog('report suspect', who?.name ?? null, r.ref, p);
    return { ok: true, state: await officeState(p) };
  }, 2);
  callback('reportClose', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    const r = await closeReport(String(i.ref ?? ''), String(i.outcome ?? '').slice(0, 200), p);
    return r.ok ? { ok: true, state: await officeState(p) } : r;
  }, 2);
  callback('reportOpen', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    const summary = clean(i.summary, 300);
    if (summary.length < 4) return fail(tr(p, 'report.needsSummary'));
    const r = await report({ kind: 'report', summary, where: clean(i.where, 120), description: clean(i.description, 300), source: fullName(p) });
    return r ? { ok: true, ref: r.ref, state: await officeState(p) } : fail(tr(p, 'report.off'));
  }, 1);
  callback('reportFile', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    const r = await store.reportByRef(String(i.ref ?? ''));
    if (!r) return fail(tr(p, 'report.none'));
    const evidence = (await store.evidence(r.ref)).map((e) => ({ ...e, label: sb.i18n.label(p.source, `core.item.${e.item}`, sb.items.get(e.item)?.label ?? e.item) }));
    return { ok: true, report: r, evidence };
  }, 4);
  callback('evidenceAttach', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    const to = String(i.report ?? '').trim();
    if (to) { const r = await store.reportByRef(to); if (!r || r.status !== 'open') return fail(tr(p, 'report.none')); }
    const e = await store.attachEvidence(String(i.ref ?? ''), to ? to.toUpperCase() : null);
    if (!e) return fail(tr(p, 'evidence.none'));
    return { ok: true, state: await officeState(p) };
  }, 3);
  // Getting rid of evidence (or handing it back) is for whoever can issue warrants: not a trainee's call.
  callback('evidenceSettle', async (p, i) => {
    const no = filesOnly(p);
    if (no) return no;
    if (!can(p, 'warrant')) return fail(tr(p, 'noPower'));
    const how = i.how === 'returned' ? 'returned' : 'disposed';
    const before = await store.evidenceByRef(String(i.ref ?? ''));
    if (!before || before.status !== 'held') return fail(tr(p, 'evidence.none'));
    if (how === 'returned') {
      const owner = sb.getPlayerByCitizenId(before.fromCitizenId);
      if (!owner) return fail(tr(p, 'evidence.ownerAway', { name: before.fromName }));
      if (contraband.has(before.item)) return fail(tr(p, 'evidence.contraband'));
      // Marked first, so two clicks can never hand it back twice.
      const e = await store.settleEvidence(before.ref, 'returned');
      if (!e) return fail(tr(p, 'evidence.none'));
      if (owner.items.put({ name: e.item, count: e.count, metadata: e.metadata }) === null) {
        await store.reopenEvidence(e.ref);
        return fail(tr(p, 'evidence.noRoom', { name: before.fromName }));
      }
      owner.notify(tr(owner, 'evidence.backYou', { item: sb.i18n.label(owner.source, `core.item.${e.item}`, sb.items.get(e.item)?.label ?? e.item), count: e.count }), 'success');
    } else if (!(await store.settleEvidence(before.ref, 'disposed'))) return fail(tr(p, 'evidence.none'));
    staffLog(how === 'returned' ? 'evidence returned' : 'evidence disposed', before.fromName, `${before.ref} ${before.count}x ${before.item}`, p);
    return { ok: true, state: await officeState(p) };
  }, 2);
  callback('warrant', async (p, i) => {
    const r = await warrant({ citizenId: String(i.citizenId ?? ''), charges: i.charges as string[], reason: String(i.reason ?? '').slice(0, 500), reward: Number(i.reward ?? 0), by: p });
    return r.ok ? { ok: true, ref: r.warrant.ref, state: await officeState(p) } : r;
  }, 2);
  callback('closeWarrant', async (p, i) => {
    const r = await closeWarrant(String(i.ref ?? ''), String(i.reason ?? '').slice(0, 200), p);
    return r.ok ? { ok: true, state: await officeState(p) } : r;
  }, 2);
  callback('record', async (p, i) => {
    if (!can(p, 'records')) return fail(tr(p, 'noPower'));
    const who = await lookup(String(i.citizenId ?? ''));
    if (!who) return fail(tr(p, 'nobody'));
    const [cases, warrants, totals, stored] = await Promise.all([
      store.cases(who.citizenId), store.warrantsFor(who.citizenId), store.totals(who.citizenId),
      custody.has(who.citizenId) ? Promise.resolve(undefined) : store.custodyOf(who.citizenId),
    ]);
    const live = custody.get(who.citizenId);
    const held = live ?? stored;
    return {
      ok: true, citizenId: who.citizenId, name: who.name, online: !!who.player, cases, warrants, totals,
      custody: held ? { citizenId: held.citizenId, name: held.name, kind: held.kind, place: held.place, caseRef: held.caseRef, since: held.since, secondsLeft: Math.round(held.secondsLeft), placeLabel: placeLabel(p, held), online: !!who.player } : null,
    };
  }, 4);
  /** Someone from what was typed: a session number, a name in town, a citizen id, or a case or warrant reference. */
  const find = async (q: string): Promise<{ citizenId: string; name: string } | undefined> => {
    if (!q) return undefined;
    const online = sb.findPlayer(q);
    if (online) return { citizenId: online.citizenId, name: fullName(online) };
    if (/^[CW]-[A-Z0-9]{4,}$/i.test(q)) {
      const hit = q[0]!.toUpperCase() === 'C' ? await store.caseByRef(q) : await store.warrantByRef(q);
      if (hit) return { citizenId: hit.citizenId, name: hit.suspect };
    }
    return lookup(q);
  };
  callback('lookup', async (p, i) => {
    if (!powersOf(p).length) return fail(tr(p, 'noPower'));
    const who = await find(String(i.query ?? '').trim().slice(0, 60));
    return who ? { ok: true, citizenId: who.citizenId, name: who.name } : fail(tr(p, 'nobody'));
  }, 4);
  // Searching the files: everyone on record by name, citizen id or reference, in town or not.
  callback('search', async (p, i) => {
    if (!can(p, 'records')) return fail(tr(p, 'noPower'));
    const q = String(i.query ?? '').trim().slice(0, 60);
    const hits = await store.search(q, 20);
    const exact = hits.length ? undefined : await find(q);
    const online = new Set(sb.getPlayers().map((o) => o.citizenId));
    const list = exact ? [{ citizenId: exact.citizenId, name: exact.name, cases: 0, warrants: 0, lastAt: '' }] : hits;
    return { ok: true, hits: list.map((h) => ({ ...h, online: online.has(h.citizenId) })) };
  }, 4);
  callback('free', async (p, i) => {
    const r = await free(String(i.citizenId ?? ''), p);
    return r.ok ? { ok: true, state: await officeState(p) } : r;
  }, 2);
  /** Pardons one case: it stays on file, marked, and they're let out if that case is what's holding them. */
  async function pardon(ref: string, by?: SpellBoxPlayer, as?: string): Promise<{ ok: true; record: AurorCase } | Fail> {
    if (by && !can(by, 'pardon')) return fail(tr(by, 'noPower'));
    const signed = by ? fullName(by) : clean(as, 80) || MINISTRY;
    const c = await store.pardon(String(ref ?? ''), signed);
    if (!c) return fail(by ? tr(by, 'case.none') : 'No standing case with that reference.');
    if (custody.get(c.citizenId)?.caseRef === c.ref || (await store.custodyOf(c.citizenId))?.caseRef === c.ref) await free(c.citizenId, by);
    try { getAdmin()?.log('pardon', c.suspect, c.ref, signed); } catch { /* sb-admin is optional */ }
    sb.emit('auror:pardoned', c);
    return { ok: true, record: c };
  }
  callback('pardon', async (p, i) => {
    const r = await pardon(String(i.ref ?? ''), p);
    return r.ok ? { ok: true, state: await officeState(p) } : r;
  }, 2);
  /* ---- the boss's desk: the usual sb-jobs hiring, promoting and firing, for their own force ---- */
  const staffTarget = (p: SpellBoxPlayer, i: Record<string, unknown>): SpellBoxPlayer | Fail => {
    if (!personnel(p)) return fail(tr(p, 'staff.bossOnly'));
    const t = sb.getPlayerByCitizenId(String(i.citizenId ?? ''));
    return t ?? fail(tr(p, 'staff.notHere'));
  };
  callback('promote', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const r = getJobs()!.setGrade(p, t, Math.round(Number(i.grade)));
    if (!r.ok) return r;
    staffLog('grade', fullName(t), `${t.data.job.name} ${t.data.job.grade}`, p);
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
    // The offer waits on their answer, which can take a while: the boss hears back by owl.
    const job = p.data.job.name;
    void getJobs()!.hire(p, t).then((r) => {
      if (!still(p)) return;
      if (r.ok) { staffLog('recruit', fullName(t), job, p); p.notify(tr(p, 'staff.joined', { name: fullName(t) }), 'success'); } else p.notify(r.reason, 'error');
    }).catch((e) => log.error('recruiting', e));
    return { ok: true };
  }, 2);
  callback('backup', (p) => backup(p), 1);
  callback('struggle', (p) => struggle(p), 1);

  /* ================================================================== commands */

  const chat = (source: number, text: string) => sb.sendChat(source, text);
  const target = (p: SpellBoxPlayer, id: string | undefined) => {
    const t = sb.findPlayer(id);
    if (!t) p.notify(tr(p, 'nobody'), 'error');
    return t;
  };

  sb.commands.register('auror', { help: 'auror.help.auror', graduatesOnly: true }, (p) => {
    if (!powersOf(p!).length) return p!.notify(tr(p!, isOfficer(p!) && config.dutyRequired ? 'offDuty' : 'noPower'), 'error');
    p!.push('sb-auror:open', {});
  });
  sb.commands.register('backup', { help: 'auror.help.backup', graduatesOnly: true }, (p) => say(p!, backup(p!)));
  sb.commands.register('struggle', { help: 'auror.help.struggle' }, async (p) => say(p!, await struggle(p!)));
  sb.commands.register('incarcerous', { help: 'auror.help.incarcerous', graduatesOnly: true }, async (p, a) => { const t = target(p!, a[0]); if (t) say(p!, await restrain(t, p!)); });
  sb.commands.register('relashio', { help: 'auror.help.relashio', graduatesOnly: true }, (p, a) => { const t = target(p!, a[0]); if (t) say(p!, release(t, p!)); });
  sb.commands.register('escort', { help: 'auror.help.escort', graduatesOnly: true }, (p, a) => {
    const t = target(p!, a[0]);
    if (!t) return;
    say(p!, bound.get(t.citizenId)?.escortedBy === p!.source ? stopEscort(t) : escort(t, p!));
  });
  sb.commands.register('search', { help: 'auror.help.search', graduatesOnly: true }, async (p, a) => { const t = target(p!, a[0]); if (t) say(p!, await search(t, p!)); });

  // Staff: setting the places up, and putting things right.
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  sb.commands.register('aurorplace', { help: '/aurorplace cell <name> [label] | azkaban | release | remove <name> | list', permission: 'admin.auror' }, async (p, args, source) => {
    const sub = (args[0] ?? 'list').toLowerCase();
    if (sub === 'list') {
      if (!places.length) return chat(source, 'No Auror places yet. Stand where you want one and use /aurorplace cell <name>, /aurorplace azkaban or /aurorplace release.');
      for (const x of places) chat(source, `${x.kind} ${x.name}: ${x.label} (${Math.round(x.position.x)}, ${Math.round(x.position.y)}, ${Math.round(x.position.z)}${x.area ? `, ${x.area}` : ''})`);
      return;
    }
    if (sub === 'remove') {
      const name = slug(args[1] ?? '');
      const ok = await store.removePlace(name);
      places = await store.places();
      return chat(source, ok ? `Removed ${name}.` : `There's no place called ${name}.`);
    }
    if (!['cell', 'azkaban', 'release'].includes(sub)) return chat(source, '/aurorplace cell <name> [label] | azkaban | release | remove <name> | list');
    if (!p) return chat(source, 'Stand where you want it, in game.');
    const at = world.position(p.source);
    if (!at) return chat(source, "Couldn't read where you're standing. Try again in a moment.");
    const kind = sub as Place['kind'];
    const name = kind === 'cell' ? slug(args[1] ?? '') : kind;
    if (!name) return chat(source, 'Give the cell a name: /aurorplace cell cell-1 Ministry holding cell 1');
    const label = kind === 'cell' ? (args.slice(2).join(' ').trim() || name) : kind === 'azkaban' ? 'Azkaban' : 'Ministry release point';
    await store.setPlace({ kind, name, label, position: { x: at.x, y: at.y, z: at.z }, area: world.area(p.source) });
    places = await store.places();
    staffLog('auror place', null, `${kind} ${name}`, p);
    chat(source, `Saved ${kind} "${label}" where you're standing.`);
  });

  sb.commands.register('release', { help: 'auror.cmd.release', permission: 'admin.auror' }, async (p, args, source) => {
    const t = sb.findPlayer(args[0]);
    if (!t) return chat(source, `Nobody in play matches ${args[0] ?? '?'}.`);
    if (isRestrained(t)) { untie(t); sb.emit('auror:released', t, null, 'staff'); }
    if (custody.has(t.citizenId)) await free(t.citizenId);
    if (!hasWand(t)) setMeta(t, { ...meta(t), wand: null });
    pushState(t);
    staffLog('release', fullName(t), 'staff', p);
    chat(source, `${fullName(t)} is free, with their wand.`);
  });

  sb.commands.register('clearrecord', { help: 'auror.cmd.clearrecord', permission: 'admin.auror' }, async (p, args, source) => {
    const online = sb.findPlayer(args[0]);
    const who = online ? { citizenId: online.citizenId, name: fullName(online) } : await lookup(String(args[0] ?? ''));
    if (!who) return chat(source, `Nobody matches ${args[0] ?? '?'}.`);
    const by = p ? fullName(p) : 'Staff';
    const n = await store.pardonAll(who.citizenId, by);
    const shut = await store.closeWarrantsFor(who.citizenId, by, 'record cleared');
    for (const w of shut) sb.emit('auror:warrant', w);
    const closed = shut.length;
    if (closed) void paintBoards();
    staffLog('clear record', who.name, `${n} case(s), ${closed} warrant(s)`, p);
    chat(source, `Cleared ${who.name}: ${n} case(s) pardoned, ${closed} warrant(s) closed.`);
  });

  /* ================================================================== the export */

  const api: SpellBoxAurorApi = {
    powers: (p) => powersOf(p),
    can: (p, power) => can(p, power),
    isRestrained: (p) => isRestrained(p),
    restrain: (t, by, options) => restrain(t, by, options),
    release: (t, by, how) => release(t, by, by || how === 'released' ? 'released' : 'staff'),
    restraint: (p) => {
      const b = bound.get(p.citizenId);
      return b ? { kind: b.kind, by: b.by, since: new Date(b.since).toISOString(), escorted: !!b.escortedBy, secondsLeft: b.until === null ? null : Math.max(0, Math.round((b.until - clock()) / 1000)) } : null;
    },
    escort: (t, by) => escort(t, by),
    stopEscort: (t) => stopEscort(t),
    hasWand: (p) => hasWand(p),
    takeWand: (t, by) => takeWand(t, by),
    returnWand: (t, by) => returnWand(t, by),
    charge: (input) => charge(input),
    charges: () => Object.entries(config.charges).map(([id, c]) => ({ id, label: c.label, fine: c.fine, minutes: c.minutes })),
    pardon: (ref, by, as) => pardon(ref, by, as),
    custody: (cid) => { const c = custody.get(cid); if (!c) return null; const { lastSaved: _s, tickedAt: _t, ...rest } = c; return { ...rest, secondsLeft: Math.round(rest.secondsLeft) }; },
    prisoners: async () => (await store.allCustody()).map((c) => ({ ...c, secondsLeft: Math.round(custody.get(c.citizenId)?.secondsLeft ?? c.secondsLeft) })),
    free: (cid, by) => free(cid, by),
    warrant: (input) => warrant(input),
    closeWarrant: (ref, reason, by) => closeWarrant(ref, reason, by),
    wanted: () => store.openWarrants(),
    record: async (cid) => { const [cases, warrants] = await Promise.all([store.cases(cid), store.warrantsFor(cid)]); return { cases, warrants }; },
    treasury: () => store.treasury(),
    contraband: {
      flag: (item, severity, options) => {
        const name = String(item ?? '');
        if (!sb.items.get(name)) return false;
        const sev = (Math.min(3, Math.max(1, Math.round(Number(severity) || 1))) as ContrabandSeverity);
        const charge = options?.charge && config.charges[options.charge] ? options.charge : contraband.get(name)?.charge ?? (config.charges.contraband ? 'contraband' : null);
        contraband.set(name, { item: name, severity: sev, charge, source: clean(options?.source, 40) || 'resource' });
        return true;
      },
      // What the owner listed in auror.json stays listed whatever a resource says.
      unflag: (item) => (contraband.get(String(item))?.source === 'config' ? false : contraband.delete(String(item))),
      get: (item) => { const c = contraband.get(String(item)); return c ? { ...c } : null; },
      list: () => [...contraband.values()].map((c) => ({ ...c })),
    },
    addCharge: (id, c) => {
      const key = String(id ?? '');
      if (!/^[a-z0-9_]{1,40}$/.test(key) || config.charges[key]) return false;
      const label = clean(c?.label, 80);
      const fine = Math.round(Number(c?.fine));
      const minutes = Math.round(Number(c?.minutes));
      if (!label || !Number.isFinite(fine) || fine < 0 || !Number.isFinite(minutes) || minutes < 0) return false;
      config.charges[key] = { label, fine, minutes };
      sb.i18n.registerLabels({ [`auror.charge.${key}`]: label });
      return true;
    },
    report: (input) => report(input),
    reports: (status) => store.reports(status === 'closed' || status === 'all' ? status : 'open', 200),
    closeReport: (ref, outcome, by) => closeReport(ref, outcome, by),
    evidence: (ref) => store.evidence(ref ? String(ref) : undefined, 200),
  };

  later(() => { attachEye(); void paintBoards(); }, Math.min(settle, 1500));
  log.info(`Auror Office open: ${Object.keys(config.forces).join(', ') || 'no'} force(s), ${Object.keys(config.charges).length} charges, ${places.length} place(s) set up`);

  async function flush() {
    await Promise.all([...custody.values()].map((c) => store.setSecondsLeft(c.citizenId, c.secondsLeft).catch((e) => log.error('saving custody time', e))));
  }

  return { api, config, store, tick, paintBoards, attachEye, flush };
}
