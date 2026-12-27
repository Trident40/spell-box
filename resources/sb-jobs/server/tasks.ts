import type { Result, SpellBoxPlayer, SpellBoxServerApi, SpellBoxShopsApi, SpellBoxThirdEyeApi } from '@spellbox/sdk';
import type { Ledger } from './ledger.js';
import { DESK_POOL, SHOPS_POOL, parsePoint, parseRoute, poolsOf, type Routes, type TaskPoint, type TaskRound, type TaskRoute } from './routes.js';

/*
 * The task engine: rounds of actual work. A worker starts a round (from the job page, a job's desk
 * or /round), is sent to a handful of points picked at random from the round's pool, does the task
 * at each one (3rd eye, the work key or /work: a short bar while they stay put), and is paid a
 * piece-rate bonus when the last one is done.
 *
 * Everything is decided here on the server: who may start what, where they stand, how long the bar
 * really took, the cooldown between rounds and the hourly caps. The client only shows it.
 */

export interface Where { area: string; x: number; y: number; z: number }

/** The game and the neighbours, as the task engine sees them. All optional: tests and bare servers run without. */
export interface TasksWorld {
  /** Where a player stands, or null when the game can't say. */
  where?(source: number): Where | null;
  /** Plays (or with null, stops) a work animation on a player. */
  clip?(source: number, clipPath: string | null): void;
  eye?(): SpellBoxThirdEyeApi | undefined;
  shops?(): SpellBoxShopsApi | undefined;
  /** In ropes, a cell or Azkaban (sb-auror). */
  restrained?(player: SpellBoxPlayer): boolean;
  /** Away from the keyboard (sb-leveling). */
  away?(player: SpellBoxPlayer): boolean;
  /** Where the school day is (sb-school), or null when there isn't one. */
  schoolDay?(): 'class' | 'lunch' | 'free' | 'curfew' | null;
}

export interface TasksConfig {
  enabled: boolean;
  /** Between finishing (or abandoning) a round and starting the next. */
  cooldownSeconds: number;
  /** The bar at each point, unless the round says otherwise. */
  holdSeconds: number;
  /** How close to a point you have to stand, in cm, unless the point says otherwise. */
  reach: number;
  maxRoundsPerHour: number;
  /** The most piece-work pay one character can earn in an hour, Knuts. */
  maxBonusPerHour: number;
  /** A round nobody finishes is dropped after this long. */
  roundMinutes: number;
  /** What a late delivery still pays, 0 to 1. */
  lateShare: number;
  /** Where graduates' piece-work pay goes. Students are always paid in coin. */
  payInto: 'gringotts' | 'purse';
  /** An animation played while the bar fills ("" for none). */
  clip: string;
}

export interface ChoresConfig {
  enabled: boolean;
  /** Jobs whose rounds students may do as chores, without holding the job. */
  jobs: string[];
  /** What a student earns of the round's bonus, in percent. */
  payPercent: number;
  duringClass: boolean;
  duringCurfew: boolean;
}

/** One stop of a round under way. */
interface Stop { point: TaskPoint; pool: string; zone: string; pickup: boolean; holdMs: number }

interface Round {
  citizenId: string;
  job: string;
  def: TaskRound;
  chore: boolean;
  stops: Stop[];
  index: number;
  startedAt: number;
  deadline: number | null;
  /** The bar is filling. */
  working: boolean;
}

/** A round as other resources and the job page see it. Plain data. */
export interface RoundInfo {
  job: string;
  round: string;
  label: string;
  icon: string;
  /** A student doing it as a chore. */
  chore: boolean;
  total: number;
  done: number;
  /** What it pays if finished now, Knuts. */
  pay: number;
  startedAt: string;
  /** Milliseconds left on the clock, or null for a round without one. */
  endsInMs: number | null;
  /** Where the worker is headed now. */
  point: (TaskPoint & { action: string }) | null;
  stops: { label: string; done: boolean }[];
}

/** A round on offer to this player. */
export interface RoundOffer {
  job: string;
  jobLabel: string;
  id: string;
  label: string;
  action: string;
  icon: string;
  stops: number;
  /** What this player would be paid for it, Knuts. */
  pay: number;
  holdSeconds: number;
  timeLimitSeconds: number | null;
  chore: boolean;
  /** There are points to go to. */
  ready: boolean;
  /** Why it can't be started (no route yet, a grade), in their language; null when it can. */
  why: string | null;
}

const HOUR = 3_600_000;
const SLACK = 150;
const DESK_REACH = 350;
const TRACK = 'sb-jobs:round';
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

export function createTasks(sb: SpellBoxServerApi, options: {
  config: TasksConfig;
  chores: ChoresConfig;
  routes: Routes;
  ledger: Ledger;
  world?: TasksWorld | undefined;
  now?: (() => number) | undefined;
  random?: (() => number) | undefined;
  jobName(p: SpellBoxPlayer, job: string): string;
  coins(p: SpellBoxPlayer, knuts: number): string;
  /** Opens the job page (the desk's "work ledger" option). */
  open(p: SpellBoxPlayer, tab: string): Promise<void>;
  /** Something about this player's work changed: redraw their page. */
  changed(p: SpellBoxPlayer): void;
}) {
  const { config, chores, ledger } = options;
  const world = options.world ?? {};
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  const log = sb.logger('sb-jobs');

  /** Routes by job: the ones from config, then the ones other resources registered. */
  const routes = new Map<string, { route: TaskRoute; resource: string | null }>();
  for (const [job, route] of Object.entries(options.routes)) routes.set(job, { route, resource: null });
  /** Points staff placed in game, by "job:pool". */
  const placed = new Map<string, TaskPoint[]>();
  const rounds = new Map<string, Round>();
  const lastEnded = new Map<string, number>();
  const hourly = new Map<string, { at: number; pay: number }[]>();

  const live = (p: SpellBoxPlayer) => sb.getPlayer(p.source) ?? p;
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const today = () => new Date(now()).toISOString().slice(0, 10);

  /* ---------------- names, in the reader's language ---------------- */

  // Shipped names have a translation; anything an owner renamed (or another resource added) reads as written.
  const roundLabel = (p: SpellBoxPlayer, job: string, r: TaskRound) => sb.i18n.label(p.source, `jobs.round.${job}.${r.id}`, r.label);
  const actionLabel = (p: SpellBoxPlayer, job: string, r: TaskRound, pickup = false) => (pickup
    ? sb.i18n.label(p.source, `jobs.pickup.${job}.${r.id}`, r.pickupAction ?? r.action)
    : sb.i18n.label(p.source, `jobs.action.${job}.${r.id}`, r.action));
  const placeLabel = (p: SpellBoxPlayer, point: TaskPoint) => sb.i18n.label(p.source, `jobs.place.${point.id}`, point.label);

  /* ---------------- pools ---------------- */

  const shopPoints = (): TaskPoint[] => {
    let list: ReturnType<SpellBoxShopsApi['list']> = [];
    try { list = world.shops?.()?.list() ?? []; } catch { /* sb-shops isn't running */ }
    return list.filter((s) => !s.closed).map((s) => ({
      id: `shop-${s.id}`, label: s.label, x: s.spot.x, y: s.spot.y, z: s.spot.z,
      ...(s.spot.area && s.spot.area !== 'Overland' ? { area: s.spot.area } : {}), radius: Math.max(config.reach, s.reach),
    }));
  };
  const pool = (job: string, name: string): TaskPoint[] => (name === SHOPS_POOL
    ? shopPoints()
    : [...(routes.get(job)?.route.pools[name] ?? []), ...(placed.get(`${job}:${name}`) ?? [])]);
  const zoneOf = (job: string, poolName: string, point: TaskPoint) => (poolName === SHOPS_POOL ? `jobs:pt:${SHOPS_POOL}:${point.id}` : `jobs:pt:${job}:${poolName}:${point.id}`);
  /** Every point a round could send someone to, each once (a counter can be in two pools). */
  const candidates = (job: string, r: TaskRound): { point: TaskPoint; pool: string }[] => {
    const seen = new Set<string>();
    const out: { point: TaskPoint; pool: string }[] = [];
    for (const name of poolsOf(r)) {
      for (const point of pool(job, name)) {
        const key = `${point.area ?? ''}:${Math.round(point.x / 100)}:${Math.round(point.y / 100)}:${Math.round(point.z / 100)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ point, pool: name });
      }
    }
    return out;
  };
  const ready = (job: string, r: TaskRound) => candidates(job, r).length > 0 && (!r.pickup || pool(job, r.pickup).length > 0);

  /* ---------------- who may do what ---------------- */

  const isChore = (p: SpellBoxPlayer, job: string) => p.data.stage === 'student' && chores.enabled && chores.jobs.includes(job) && routes.has(job);
  /** The jobs whose rounds this player can see: their own, or the chores open to students. */
  const jobsFor = (p: SpellBoxPlayer): string[] => {
    if (!config.enabled) return [];
    if (p.data.stage === 'student') return chores.enabled ? chores.jobs.filter((j) => routes.has(j) && !!sb.jobs.get(j)) : [];
    return routes.has(p.data.job.name) ? [p.data.job.name] : [];
  };

  /** Why this player can't work right now (in their words), or null. */
  const blocked = (p: SpellBoxPlayer, job: string, chore: boolean): string | null => {
    if (world.restrained?.(p)) return p.t('jobs.task.restrained');
    if (world.away?.(p)) return p.t('jobs.task.away');
    if (chore) {
      const day = world.schoolDay?.() ?? null;
      if (day === 'class' && !chores.duringClass) return p.t('jobs.task.inClass');
      if (day === 'curfew' && !chores.duringCurfew) return p.t('jobs.task.curfew');
      return null;
    }
    if (p.data.job.name !== job) return p.t('jobs.task.notYourJob');
    if (!p.data.job.onDuty) return p.t('jobs.task.offDuty');
    return null;
  };

  const inLastHour = (citizenId: string) => {
    const list = (hourly.get(citizenId) ?? []).filter((e) => now() - e.at < HOUR);
    if (list.length) hourly.set(citizenId, list); else hourly.delete(citizenId);
    return { rounds: list.length, bonus: list.reduce((n, e) => n + e.pay, 0), oldest: list[0]?.at ?? null };
  };
  const cooldownLeft = (citizenId: string) => Math.max(0, (lastEnded.get(citizenId) ?? -Infinity) + config.cooldownSeconds * 1000 - now());

  /** What a finished round pays this player, before the hourly cap. */
  const payOf = (def: TaskRound, chore: boolean, visited: number, late = false): number => {
    let pay = def.bonus * Math.min(1, visited / def.stops);
    if (chore) pay *= chores.payPercent / 100;
    if (late) pay *= config.lateShare;
    return Math.max(0, Math.floor(pay));
  };

  /* ---------------- the HUD, the map, the 3rd eye ---------------- */

  const stopAction = (p: SpellBoxPlayer, r: Round, s: Stop) => actionLabel(p, r.job, r.def, s.pickup);
  const show = (p: SpellBoxPlayer, r: Round) => {
    const s = r.stops[r.index];
    if (!s) return;
    const left = r.deadline === null ? null : r.deadline - now();
    p.ui.track(TRACK, {
      title: `${roundLabel(p, r.job, r.def)} · ${r.index}/${r.stops.length}`,
      detail: `${stopAction(p, r, s)}: ${placeLabel(p, s.point)}`,
      icon: r.def.icon ?? 'briefcase',
      // A late round still counts (for less): the clock simply runs out.
      ...(left !== null && left > 0 ? { endsInMs: left } : {}),
    });
    p.push('jobs:point', { on: true, x: s.point.x, y: s.point.y, z: s.point.z, label: placeLabel(p, s.point), route: stopAction(p, r, s) });
  };
  const hide = (p: SpellBoxPlayer) => {
    p.ui.track(TRACK, null);
    p.push('jobs:point', { on: false });
  };

  let eyeAt: SpellBoxThirdEyeApi | undefined;
  /** Zones we want on the eye: the stops of rounds under way, and every job's desk. */
  const zones = new Map<string, { point: TaskPoint; desk: string | null }>();
  const workOption = (zone: string) => ({
    name: 'work', label: 'jobs.eye.work', icon: 'tool', order: 1,
    canInteract: (ctx: { player: SpellBoxPlayer }) => {
      const r = rounds.get(ctx.player.citizenId);
      return !!r && !r.working && r.stops[r.index]?.zone === zone;
    },
    onSelect: async (ctx: { player: SpellBoxPlayer }) => {
      const p = sb.getPlayer(ctx.player.source);
      if (!p) return;
      const done = await work(p);
      if (!done.ok) live(p).notify(done.reason, 'error');
    },
  });
  const deskOptions = (job: string) => [
    {
      name: 'start', label: 'jobs.eye.start', icon: 'flag', order: 1,
      canInteract: (ctx: { player: SpellBoxPlayer }) => jobsFor(ctx.player).includes(job) && !rounds.has(ctx.player.citizenId),
      onSelect: (ctx: { player: SpellBoxPlayer }) => {
        const p = sb.getPlayer(ctx.player.source);
        if (!p) return;
        const started = start(p, undefined, job);
        if (!started.ok) p.notify(started.reason, 'error');
      },
    },
    {
      name: 'ledger', label: 'jobs.eye.ledger', icon: 'scroll', order: 2,
      canInteract: (ctx: { player: SpellBoxPlayer }) => jobsFor(ctx.player).includes(job),
      onSelect: async (ctx: { player: SpellBoxPlayer }) => { const p = sb.getPlayer(ctx.player.source); if (p) await options.open(p, 'work'); },
    },
  ];
  const putZone = (eye: SpellBoxThirdEyeApi, id: string) => {
    const z = zones.get(id);
    if (!z) return;
    const radius = z.desk ? DESK_REACH : z.point.radius ?? config.reach;
    const reach = { distance: radius + SLACK };
    const opts = z.desk ? deskOptions(z.desk).map((o) => ({ ...o, ...reach })) : [{ ...workOption(id), ...reach }];
    eye.addSphereZone({ center: { x: z.point.x, y: z.point.y, z: z.point.z }, radius, ...(z.point.area ? { areaId: z.point.area } : {}) }, opts as never, { resource: 'sb-jobs', id });
  };
  /** Puts our zones on the 3rd eye. It forgets them when it restarts, so this runs now and then. */
  const hookEye = (): boolean => {
    let eye: SpellBoxThirdEyeApi | undefined;
    try { eye = world.eye?.(); } catch { eye = undefined; }
    if (!eye) { eyeAt = undefined; return false; }
    try {
      const ours = eye.list().filter((r) => r.resource === 'sb-jobs').length;
      if (eye === eyeAt && ours === zones.size) return true;
      eye.removeResource('sb-jobs');
      for (const id of zones.keys()) putZone(eye, id);
      eyeAt = eye;
      return true;
    } catch (e) {
      log.error('putting the task points on the 3rd eye failed', e);
      return false;
    }
  };
  const wantZone = (id: string, point: TaskPoint, desk: string | null = null) => {
    zones.set(id, { point, desk });
    if (!eyeAt) return;
    try { putZone(eyeAt, id); } catch (e) { log.error('updating the 3rd eye failed', e); }
  };
  const dropZone = (id: string) => {
    if (!zones.delete(id) || !eyeAt) return;
    try { eyeAt.remove(id); } catch { /* the eye is gone: nothing to take off */ }
  };
  /** Takes a round's stops off the eye, unless someone else's round is using them. */
  const releaseZones = (r: Round) => {
    const inUse = new Set<string>();
    for (const other of rounds.values()) if (other !== r) for (const s of other.stops) inUse.add(s.zone);
    for (const s of r.stops) if (!inUse.has(s.zone)) dropZone(s.zone);
  };
  const desks = () => {
    for (const id of [...zones.keys()]) if (zones.get(id)!.desk) dropZone(id);
    if (!config.enabled) return;
    for (const job of routes.keys()) for (const point of pool(job, DESK_POOL)) wantZone(`jobs:desk:${job}:${point.id}`, point, job);
  };

  /* ---------------- rounds ---------------- */

  const info = (p: SpellBoxPlayer, r: Round): RoundInfo => {
    const s = r.stops[r.index] ?? null;
    return {
      job: r.job, round: r.def.id, label: roundLabel(p, r.job, r.def), icon: r.def.icon ?? 'briefcase', chore: r.chore,
      total: r.stops.length, done: r.index,
      pay: payOf(r.def, r.chore, r.stops.filter((x) => !x.pickup).length, r.deadline !== null && now() > r.deadline),
      startedAt: new Date(r.startedAt).toISOString(),
      endsInMs: r.deadline === null ? null : Math.max(0, r.deadline - now()),
      point: s ? { ...s.point, label: placeLabel(p, s.point), action: stopAction(p, r, s) } : null,
      stops: r.stops.map((x, i) => ({ label: placeLabel(p, x.point), done: i < r.index })),
    };
  };

  /** Ends a round without pay. The cooldown still runs, so nobody rerolls for the nearest points. */
  const drop = (citizenId: string, why?: string) => {
    const r = rounds.get(citizenId);
    if (!r) return false;
    rounds.delete(citizenId);
    releaseZones(r);
    lastEnded.set(citizenId, now());
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) {
      hide(p);
      if (r.working) world.clip?.(p.source, null);
      if (why) p.notify(why, 'warning');
      sb.emit('jobs:roundAbandoned', p, info(p, r));
      options.changed(p);
    }
    return true;
  };

  /** A round nobody is finishing doesn't stay on the HUD forever. */
  const expire = (citizenId: string) => {
    const r = rounds.get(citizenId);
    if (!r || r.working || now() - r.startedAt < config.roundMinutes * 60_000) return;
    const p = sb.getPlayerByCitizenId(citizenId);
    drop(citizenId, p ? p.t('jobs.task.expired', { round: roundLabel(p, r.job, r.def) }) : undefined);
  };

  const pick = <T>(list: T[], count: number): T[] => {
    const from = [...list];
    const out: T[] = [];
    while (out.length < count && from.length) out.push(from.splice(Math.min(from.length - 1, Math.floor(random() * from.length)), 1)[0]!);
    return out;
  };

  const offers = (p: SpellBoxPlayer): RoundOffer[] => jobsFor(p).flatMap((job) => {
    const chore = isChore(p, job);
    return (routes.get(job)?.route.rounds ?? []).map((r) => {
      const ok = ready(job, r);
      const grade = !chore && (r.minGrade ?? 0) > p.data.job.grade;
      const available = Math.min(r.stops, candidates(job, r).length);
      return {
        job, jobLabel: options.jobName(p, job), id: r.id, label: roundLabel(p, job, r), action: actionLabel(p, job, r), icon: r.icon ?? 'briefcase',
        stops: ok ? available + (r.pickup ? 1 : 0) : r.stops + (r.pickup ? 1 : 0), pay: payOf(r, chore, ok ? available : r.stops),
        holdSeconds: r.holdSeconds ?? config.holdSeconds, timeLimitSeconds: r.timeLimitSeconds ?? null, chore, ready: ok,
        why: !ok ? p.t('jobs.task.noRoute') : grade ? p.t('jobs.task.grade') : null,
      };
    });
  });

  function start(player: SpellBoxPlayer, roundId?: string, jobId?: string): Result {
    const p = live(player);
    if (!config.enabled) return fail(p.t('jobs.task.off'));
    const mine = jobsFor(p);
    if (!mine.length) return fail(p.t(p.data.stage === 'student' ? 'jobs.task.noChores' : 'jobs.task.noRounds'));
    expire(p.citizenId);
    if (rounds.has(p.citizenId)) return fail(p.t('jobs.task.already'));
    // No round named: any of theirs that has somewhere to go.
    let job = jobId ?? (roundId ? mine.find((j) => routes.get(j)!.route.rounds.some((r) => r.id === roundId)) : undefined) ?? mine[0]!;
    if (!mine.includes(job)) return fail(p.t('jobs.task.notYourJob'));
    let def = roundId ? routes.get(job)?.route.rounds.find((r) => r.id === roundId) : undefined;
    if (!roundId) {
      const open = (jobId ? [job] : mine).flatMap((j) => routes.get(j)!.route.rounds.filter((r) => ready(j, r) && (isChore(p, j) || (r.minGrade ?? 0) <= p.data.job.grade)).map((r) => ({ j, r })));
      const one = pick(open, 1)[0];
      if (!one) return fail(p.t('jobs.task.noRoute'));
      job = one.j;
      def = one.r;
    }
    if (!def) return fail(p.t('jobs.task.noSuchRound'));
    const chore = isChore(p, job);
    const why = blocked(p, job, chore);
    if (why) return fail(why);
    if (!chore && (def.minGrade ?? 0) > p.data.job.grade) return fail(p.t('jobs.task.grade'));
    const wait = cooldownLeft(p.citizenId);
    if (wait > 0) return fail(p.t('jobs.task.cooldown', { seconds: Math.ceil(wait / 1000) }));
    const hour = inLastHour(p.citizenId);
    if (hour.rounds >= config.maxRoundsPerHour || hour.bonus >= config.maxBonusPerHour) {
      return fail(p.t('jobs.task.hourCap', { minutes: Math.max(1, Math.ceil(((hour.oldest ?? now()) + HOUR - now()) / 60_000)) }));
    }
    const from = candidates(job, def);
    if (!from.length || (def.pickup && !pool(job, def.pickup).length)) return fail(p.t('jobs.task.noRoute'));

    const holdMs = Math.round((def.holdSeconds ?? config.holdSeconds) * 1000);
    const stops: Stop[] = [];
    if (def.pickup) {
      const at = pick(pool(job, def.pickup), 1)[0]!;
      stops.push({ point: at, pool: def.pickup, zone: zoneOf(job, def.pickup, at), pickup: true, holdMs });
    }
    for (const c of pick(from, def.stops)) stops.push({ point: c.point, pool: c.pool, zone: zoneOf(job, c.pool, c.point), pickup: false, holdMs });
    const r: Round = {
      citizenId: p.citizenId, job, def, chore, stops, index: 0, startedAt: now(),
      deadline: def.timeLimitSeconds ? now() + def.timeLimitSeconds * 1000 : null, working: false,
    };
    rounds.set(p.citizenId, r);
    for (const s of stops) wantZone(s.zone, s.point);
    show(p, r);
    p.notify(p.t('jobs.task.started', { round: roundLabel(p, job, def), place: placeLabel(p, stops[0]!.point) }), 'info');
    sb.emit('jobs:roundStarted', p, info(p, r));
    options.changed(p);
    return { ok: true };
  }

  /** How far a player is from a stop, in cm: Infinity on another map, null when the game can't say. */
  const distanceTo = (p: SpellBoxPlayer, point: TaskPoint): number | null => {
    if (!world.where) return 0;
    const at = world.where(p.source);
    if (!at) return null;
    if ((at.area || 'Overland') !== (point.area || 'Overland')) return Infinity;
    return Math.hypot(at.x - point.x, at.y - point.y, at.z - point.z);
  };
  const near = (p: SpellBoxPlayer, s: Stop): string | null => {
    const d = distanceTo(p, s.point);
    if (d === null) return p.t('jobs.task.cantTell');
    return d <= (s.point.radius ?? config.reach) + SLACK ? null : p.t('jobs.task.tooFar', { place: placeLabel(p, s.point) });
  };

  const finish = (p: SpellBoxPlayer, r: Round) => {
    rounds.delete(p.citizenId);
    releaseZones(r);
    hide(p);
    lastEnded.set(p.citizenId, now());
    const late = r.deadline !== null && now() > r.deadline;
    const hour = inLastHour(p.citizenId);
    const earned = payOf(r.def, r.chore, r.stops.filter((s) => !s.pickup).length, late);
    const pay = Math.max(0, Math.min(earned, config.maxBonusPerHour - hour.bonus));
    const label = roundLabel(p, r.job, r.def);
    // Students have no vault of their own to be paid into.
    const account = r.chore ? 'purse' : config.payInto;
    const paid = pay > 0 && p.money.add(account, pay, p.t(r.chore ? 'jobs.task.reasonChore' : 'jobs.task.reason', { round: label }));
    const got = paid ? pay : 0;
    hourly.set(p.citizenId, [...(hourly.get(p.citizenId) ?? []), { at: now(), pay: got }]);
    void ledger.add({ citizenId: p.citizenId, name: fullName(p), job: r.job, day: today(), rounds: 1, bonus: got });
    const key = late ? 'jobs.task.finishedLate' : got < earned ? 'jobs.task.finishedCapped' : 'jobs.task.finished';
    p.notify(p.t(key, { round: label, amount: options.coins(p, got) }), 'success');
    sb.emit('jobs:roundFinished', p, { ...info(p, r), done: r.stops.length, point: null, pay: got }, got);
    options.changed(p);
  };

  /** Does the task at the point they're standing at. Resolves once the bar is done (or didn't count). */
  async function work(player: SpellBoxPlayer): Promise<Result> {
    let p = live(player);
    expire(p.citizenId);
    const r = rounds.get(p.citizenId);
    if (!r) return fail(p.t('jobs.task.noRound'));
    if (r.working) return fail(p.t('jobs.task.busy'));
    const s = r.stops[r.index]!;
    const why = blocked(p, r.job, r.chore);
    if (why) return fail(why);
    const far = near(p, s);
    if (far) return fail(far);

    r.working = true;
    const began = now();
    if (config.clip) world.clip?.(p.source, config.clip);
    let filled = false;
    try {
      filled = s.holdMs > 0 ? await p.ui.progress(stopAction(p, r, s), s.holdMs) : true;
    } catch { filled = false; }
    r.working = false;
    const still = sb.getPlayerByCitizenId(r.citizenId);
    if (still && config.clip) world.clip?.(still.source, null);
    // Things move on while a bar fills: they left, the round was dropped, they were hauled off.
    if (!still || rounds.get(r.citizenId) !== r || r.stops[r.index] !== s) return fail(p.t('jobs.task.interrupted'));
    p = still;
    if (!filled) return fail(p.t('jobs.task.interrupted'));
    // The bar is drawn by their client: its word alone isn't taken for how long it took.
    if (now() - began < s.holdMs * 0.9) return fail(p.t('jobs.task.tooQuick'));
    const after = blocked(p, r.job, r.chore) ?? near(p, s);
    if (after) return fail(after);

    r.index++;
    sb.emit('jobs:pointDone', p, info(p, r), r.index);
    if (r.index >= r.stops.length) { finish(p, r); return { ok: true }; }
    show(p, r);
    p.notify(p.t('jobs.task.next', { place: placeLabel(p, r.stops[r.index]!.point), done: r.index, total: r.stops.length }), 'info');
    options.changed(p);
    return { ok: true };
  }

  /* ---------------- keeping rounds honest as things change ---------------- */

  sb.on('player:unloaded', (citizenId: string) => {
    const r = rounds.get(citizenId);
    if (!r) return;
    rounds.delete(citizenId);
    releaseZones(r);
    lastEnded.set(citizenId, now());
  });
  sb.on('player:jobChanged', (p: SpellBoxPlayer) => {
    const r = rounds.get(p.citizenId);
    if (r && !r.chore && r.job !== p.data.job.name) drop(p.citizenId, p.t('jobs.task.dropped'));
  });
  sb.on('player:dutyChanged', (p: SpellBoxPlayer, onDuty: boolean) => {
    const r = rounds.get(p.citizenId);
    if (r && !r.chore && !onDuty) drop(p.citizenId, p.t('jobs.task.dropped'));
  });
  sb.on('player:stageChanged', (p: SpellBoxPlayer) => { if (rounds.has(p.citizenId)) drop(p.citizenId, p.t('jobs.task.dropped')); });
  sb.on('auror:restrained', (p: SpellBoxPlayer) => { if (rounds.has(p.citizenId)) drop(p.citizenId, p.t('jobs.task.dropped')); });
  sb.on('player:languageChanged', (source: number) => {
    const p = sb.getPlayer(source);
    const r = p && rounds.get(p.citizenId);
    if (p && r) show(p, r);
  });
  sb.every(30_000, () => { for (const id of [...rounds.keys()]) expire(id); });
  sb.every(15_000, () => { hookEye(); });

  // Points staff placed, once the ledger is up. Config points with the same id win.
  const loaded = ledger.ready.then(() => ledger.points()).then((list) => {
    for (const pt of list) {
      const key = `${pt.job}:${pt.pool}`;
      const { job: _j, pool: _p, ...point } = pt;
      if (routes.get(pt.job)?.route.pools[pt.pool]?.some((x) => x.id === point.id)) continue;
      placed.set(key, [...(placed.get(key) ?? []).filter((x) => x.id !== point.id), point]);
    }
    desks();
    hookEye();
  });
  desks();
  hookEye();

  /* ---------------- points and routes: staff and other resources ---------------- */

  const poolNames = (job: string): string[] => {
    const route = routes.get(job)?.route;
    if (!route) return [];
    const used = route.rounds.flatMap((r) => [...poolsOf(r), ...(r.pickup ? [r.pickup] : [])]).filter((n) => n !== SHOPS_POOL);
    return [...new Set([...Object.keys(route.pools), ...used, DESK_POOL])];
  };

  return {
    ready: loaded,
    get enabled() { return config.enabled; },
    start,
    work,
    hookEye,
    offers,
    jobsFor,

    cancel(player: SpellBoxPlayer): boolean {
      const r = rounds.get(player.citizenId);
      if (!r || r.working) return false;
      return drop(player.citizenId);
    },

    active(player: SpellBoxPlayer): RoundInfo | null {
      expire(player.citizenId);
      const r = rounds.get(player.citizenId);
      return r ? info(live(player), r) : null;
    },

    /** Where this player stands with the cooldown and the hourly caps. */
    status(player: SpellBoxPlayer) {
      const hour = inLastHour(player.citizenId);
      return { cooldownMs: cooldownLeft(player.citizenId), hour: { rounds: hour.rounds, maxRounds: config.maxRoundsPerHour, bonus: hour.bonus, maxBonus: config.maxBonusPerHour } };
    },

    /** Why nothing can be started right now (off duty, in class...), or null. */
    blockedFor(player: SpellBoxPlayer): string | null {
      const mine = jobsFor(player);
      return mine.length ? blocked(player, mine[0]!, isChore(player, mine[0]!)) : null;
    },

    /** What the job board says about a job's work: none at all, a route to walk, or one still to be laid out. */
    board(job: string): { state: 'none' | 'ready' | 'empty'; bonus: number; about: string | null } {
      const route = config.enabled ? routes.get(job)?.route : undefined;
      if (!route || !route.rounds.length) return { state: 'none', bonus: 0, about: route?.about ?? null };
      const open = route.rounds.filter((r) => ready(job, r));
      return { state: open.length ? 'ready' : 'empty', bonus: Math.max(...(open.length ? open : route.rounds).map((r) => r.bonus)), about: route.about ?? null };
    },

    has: (job: string) => routes.has(job),
    pools: poolNames,
    points: (job: string, poolName: string) => pool(job, poolName).map((x) => ({ ...x })),
    isPlaced: (job: string, poolName: string, id: string) => !!placed.get(`${job}:${poolName}`)?.some((x) => x.id === id),

    /** Adds a point to a pool (staff, /jobpoint add). Saved in the database, on top of routes.json. */
    async addPoint(job: string, poolName: string, raw: Omit<TaskPoint, 'id'> & { id?: string }): Promise<Result & { id?: string }> {
      if (!routes.has(job)) return fail(`No task route for "${job}".`);
      if (!poolNames(job).includes(poolName)) return fail(`"${job}" has no pool "${poolName}". Pools: ${poolNames(job).join(', ')}.`);
      await loaded;
      const taken = new Set(pool(job, poolName).map((x) => x.id));
      let n = taken.size + 1;
      while (!raw.id && taken.has(`${poolName}-${n}`)) n++;
      const problems: string[] = [];
      const point = parsePoint({ ...raw, id: raw.id ?? `${poolName}-${n}` }, problems, 'point');
      if (!point) return fail(problems.join('; '));
      if (routes.get(job)!.route.pools[poolName]?.some((x) => x.id === point.id)) return fail(`"${point.id}" is already in routes.json for that pool.`);
      const key = `${job}:${poolName}`;
      placed.set(key, [...(placed.get(key) ?? []).filter((x) => x.id !== point.id), point]);
      if (!(await ledger.savePoint({ ...point, job, pool: poolName }))) log.warn(`task point ${key}:${point.id} is in place until the next restart only (the database didn't take it)`);
      if (poolName === DESK_POOL) desks();
      return { ok: true, id: point.id };
    },

    async removePoint(job: string, poolName: string, id: string): Promise<Result> {
      await loaded;
      const key = `${job}:${poolName}`;
      const list = placed.get(key) ?? [];
      if (!list.some((x) => x.id === id)) {
        return fail(routes.get(job)?.route.pools[poolName]?.some((x) => x.id === id) ? `"${id}" comes from config/routes.json: take it out there.` : `No point "${id}" in ${job}/${poolName}.`);
      }
      placed.set(key, list.filter((x) => x.id !== id));
      await ledger.removePoint(job, poolName, id);
      if (poolName === DESK_POOL) desks();
      return { ok: true };
    },

    /** Another resource's route. Plain data in; the job itself must exist in jobs.json. */
    register(job: string, raw: unknown, resource?: string): Result {
      const problems: string[] = [];
      const route = parseRoute(raw, problems, job, 'knuts');
      if (!route || problems.length) return fail(problems.join('; ') || 'not a route');
      if (!sb.jobs.get(job)) return fail(`"${job}" is not a job in jobs.json`);
      if (routes.get(job)?.resource === null) return fail(`"${job}" already has a route in config/routes.json`);
      routes.set(job, { route, resource: resource ?? 'unknown' });
      desks();
      for (const p of sb.getPlayers()) if (jobsFor(p).includes(job)) options.changed(p);
      return { ok: true };
    },

    unregister(job: string): boolean {
      if (!routes.get(job) || routes.get(job)!.resource === null) return false;
      for (const [citizenId, r] of [...rounds]) if (r.job === job) drop(citizenId);
      routes.delete(job);
      desks();
      return true;
    },

    routes(): Record<string, TaskRoute> {
      return Object.fromEntries([...routes].map(([job, r]) => [job, { ...r.route, pools: Object.fromEntries(poolNames(job).map((n) => [n, pool(job, n)])) }]));
    },
  };
}

export type Tasks = ReturnType<typeof createTasks>;
