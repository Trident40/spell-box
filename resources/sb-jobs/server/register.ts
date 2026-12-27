import fs from 'node:fs';
import path from 'node:path';
import type { ConfigSchema } from '@spellbox/sdk/config';
import { parseCoins, type SpellBoxJobsApi, type SpellBoxPlayer, type SpellBoxServerApi, type Result, type PlayerData } from '@spellbox/sdk';
import { createManagement, gradesOf, type StaffMember } from './management.js';
import { createRoster } from './roster.js';
import { createLedger } from './ledger.js';
import { createTasks, type ChoresConfig, type RoundInfo, type RoundOffer, type TasksConfig, type TasksWorld } from './tasks.js';
import { DEFAULT_ROUTES, SHIPPED_JOBS, parseRoutes, type Routes } from './routes.js';
import { WORKING_JOBS } from './default-jobs.js';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';

interface JobsConfig {
  /** How often wages are paid. */
  paycheckMinutes: number;
  /** Opens the job page. Players can rebind it in the game's controls. */
  key: string;
  /** Does the task at the point you're standing at. */
  workKey: string;
  tasks: TasksConfig;
  students: { chores: boolean; jobs: string[]; payPercent: number; duringClass: boolean; duringCurfew: boolean };
  /** Working jobs that come with sb-jobs but this server doesn't want ("window_cleaner"). */
  hideJobs: string[];
}

/** What a fresh server gets in config/jobs.json. Every key is optional in the file. */
export const DEFAULT_CONFIG = {
  paycheckMinutes: 15,
  key: 'j',
  workKey: 'h',
  tasks: {
    enabled: true,
    cooldownSeconds: 45,
    holdSeconds: 6,
    reach: 400,
    maxRoundsPerHour: 10,
    maxBonusPerHour: '60g',
    roundMinutes: 20,
    lateShare: 0.5,
    payInto: 'gringotts',
    // The crouch the game's own crawl spaces use: down on one knee while the bar fills. "" for none.
    clip: '/Game/Animation/Human/Hu_Crouch_RF_Idle_anm.Hu_Crouch_RF_Idle_anm',
  },
  students: { chores: true, jobs: ['hogwarts_caretaker', 'greenhouse'], payPercent: 50, duringClass: false, duringCurfew: false },
  hideJobs: [],
};

const KEY = /^[a-z0-9]{1,16}$/;

const configSchema: ConfigSchema<JobsConfig> = {
  safeParse(raw) {
    const issues: { path: PropertyKey[]; message: string }[] = [];
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
    const num = (from: Record<string, unknown>, d: Record<string, unknown>, k: string, min: number, max: number, at: string[]): number => {
      const v = from[k] ?? d[k];
      if (typeof v === 'number' && v >= min && v <= max) return v;
      issues.push({ path: [...at, k], message: `needs to be a number from ${min} to ${max}` });
      return d[k] as number;
    };
    const bool = (from: Record<string, unknown>, d: Record<string, unknown>, k: string, at: string[]): boolean => {
      const v = from[k] ?? d[k];
      if (typeof v === 'boolean') return v;
      issues.push({ path: [...at, k], message: 'needs to be true or false' });
      return d[k] as boolean;
    };
    const key = (k: 'key' | 'workKey'): string => {
      const v = r[k] ?? DEFAULT_CONFIG[k];
      if (typeof v === 'string' && (v === '' || KEY.test(v.toLowerCase()))) return v.toLowerCase();
      issues.push({ path: [k], message: 'needs to be a key name like "j" or "f9" ("" for no key)' });
      return DEFAULT_CONFIG[k];
    };
    const t = obj(r.tasks);
    const dt = DEFAULT_CONFIG.tasks as unknown as Record<string, unknown>;
    const cap = parseCoins((t.maxBonusPerHour ?? dt.maxBonusPerHour) as string | number);
    if (cap === null || cap < 0) issues.push({ path: ['tasks', 'maxBonusPerHour'], message: 'needs to be an amount like "60g"' });
    const payInto = t.payInto ?? dt.payInto;
    if (payInto !== 'gringotts' && payInto !== 'purse') issues.push({ path: ['tasks', 'payInto'], message: 'needs to be "gringotts" or "purse"' });
    const clip = t.clip ?? dt.clip;
    if (typeof clip !== 'string') issues.push({ path: ['tasks', 'clip'], message: 'needs to be an animation path or ""' });
    const st = obj(r.students);
    const ds = DEFAULT_CONFIG.students as unknown as Record<string, unknown>;
    const choreJobs = st.jobs ?? ds.jobs;
    if (!Array.isArray(choreJobs) || choreJobs.some((j) => typeof j !== 'string')) issues.push({ path: ['students', 'jobs'], message: 'needs to be a list of job ids' });
    const data: JobsConfig = {
      paycheckMinutes: num(r, DEFAULT_CONFIG, 'paycheckMinutes', 1, 1440, []),
      key: key('key'),
      workKey: key('workKey'),
      tasks: {
        enabled: bool(t, dt, 'enabled', ['tasks']),
        cooldownSeconds: num(t, dt, 'cooldownSeconds', 0, 3600, ['tasks']),
        holdSeconds: num(t, dt, 'holdSeconds', 0, 60, ['tasks']),
        reach: num(t, dt, 'reach', 50, 5000, ['tasks']),
        maxRoundsPerHour: num(t, dt, 'maxRoundsPerHour', 1, 1000, ['tasks']),
        maxBonusPerHour: cap ?? 0,
        roundMinutes: num(t, dt, 'roundMinutes', 1, 240, ['tasks']),
        lateShare: num(t, dt, 'lateShare', 0, 1, ['tasks']),
        payInto: payInto === 'purse' ? 'purse' : 'gringotts',
        clip: typeof clip === 'string' ? clip : '',
      },
      students: {
        chores: bool(st, ds, 'chores', ['students']),
        jobs: Array.isArray(choreJobs) ? choreJobs.filter((j): j is string => typeof j === 'string') : [],
        payPercent: num(st, ds, 'payPercent', 0, 100, ['students']),
        duringClass: bool(st, ds, 'duringClass', ['students']),
        duringCurfew: bool(st, ds, 'duringCurfew', ['students']),
      },
      hideJobs: Array.isArray(r.hideJobs) ? (r.hideJobs as unknown[]).filter((j): j is string => typeof j === 'string') : [],
    };
    return issues.length ? { success: false, error: { issues } } : { success: true, data };
  },
};

const routesSchema: ConfigSchema<Routes> = {
  safeParse(raw) {
    const { routes, problems } = parseRoutes(raw);
    return problems.length ? { success: false, error: { issues: problems.map((m) => ({ path: [], message: m })) } } : { success: true, data: routes };
  },
};

function check<T>(schema: ConfigSchema<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.map(String).join('.')}${i.path.length ? ': ' : ''}${i.message}`).join('; '));
  return r.data;
}

export interface JobsOptions {
  resourceDir: string;
  /** Replace config/jobs.json (tests). */
  config?: unknown;
  /** Replace config/routes.json (tests). */
  routes?: unknown;
  /** The game and the neighbouring resources, for the task rounds. */
  world?: TasksWorld;
  now?: () => number;
  random?: () => number;
}

/** What the workplace page draws. Amounts in Knuts. */
export interface JobsView {
  tab: 'job' | 'work' | 'board' | 'staff';
  me: { citizenId: string; name: string; graduate: boolean };
  keys: { page: string; work: string };
  job: {
    id: string; label: string; grade: number; gradeLabel: string; pay: number; onDuty: boolean; dutyRequired: boolean;
    isBoss: boolean; unemployed: boolean; paid: boolean;
    ladder: { grade: number; label: string; pay: number }[];
  };
  paycheckMinutes: number;
  /** Until the next round of wages. */
  nextPayMs: number;
  /** Rounds of work: what's on offer, the one under way, and what today has earned. Null when there are none for them. */
  work: null | {
    chores: boolean;
    rounds: RoundOffer[];
    active: RoundInfo | null;
    /** Until the next round may start. */
    cooldownMs: number;
    hour: { rounds: number; maxRounds: number; bonus: number; maxBonus: number };
    /** Why nothing can be started right now (off duty, in class), in their language. */
    blocked: string | null;
  };
  /** What today has earned so far, Knuts. */
  today: { wages: number; bonus: number; rounds: number };
  board: {
    id: string; label: string; grade: string; pay: number; topPay: number; dutyRequired: boolean; missing: string[]; current: boolean;
    /** What the job involves. */
    about: string;
    /** Piece work: "none" for a job without rounds, "empty" when its route has no points yet. */
    route: 'none' | 'ready' | 'empty';
    /** The best a round pays, Knuts. */
    bonus: number;
  }[];
  staff: null | {
    job: string;
    myGrade: number;
    grades: { grade: number; label: string; pay: number }[];
    members: StaffMember[];
    candidates: { citizenId: string; name: string }[];
    offers: string[];
    /** The staff book is working (offline staff are listed and can be managed). */
    book: boolean;
    /** Who did how many rounds: today and over the last seven days. Busiest first. */
    rounds: { citizenId: string; name: string; today: number; week: number; bonus: number }[];
  };
}

export type JobsApi = SpellBoxJobsApi & {
  /** Whether this character runs their workplace (always true for the top grade of a job). */
  isBoss(player: SpellBoxPlayer): boolean;
  /** Opens the workplace page on a tab: "job", "work", "board" or "staff". */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
  /** A boss promotes, demotes or lets go someone by citizen id, in town or not (then it waits for their return). */
  manage(boss: SpellBoxPlayer, citizenId: string, action: { fire: true } | { grade: number }): Promise<Result & { queued?: boolean }>;
  /** Milliseconds until the next round of wages. */
  nextPayday(): number;
  /** Resolves once the work ledger and the placed task points are loaded. */
  ready(): Promise<void>;
  /** Puts the task points back on the 3rd eye (it forgets them when it restarts). */
  hookEye(): boolean;
};

const TABS = ['job', 'work', 'board', 'staff'] as const;
const DUTY_TRACK = 'sb-jobs:duty';
const CITIZEN = /^[A-Za-z0-9-]{3,32}$/;

/**
 * sb-jobs: going on and off duty, payday, the Ministry job board and the boss's office. Wages land
 * in the Gringotts vault. The jobs themselves (labels, grades, pay, exam requirements) are defined
 * in sb-core's jobs.json, so every resource sees the same list.
 */
export function register(sb: SpellBoxServerApi, options: JobsOptions): JobsApi {
  const log = sb.logger('sb-jobs');
  const config = options.config !== undefined
    ? check(configSchema, options.config)
    : loadConfig(options.resourceDir, 'jobs', configSchema, DEFAULT_CONFIG, (m) => log.info(m));
  const routes = options.routes !== undefined
    ? check(routesSchema, options.routes)
    : loadConfig(options.resourceDir, 'routes', routesSchema, DEFAULT_ROUTES, (m) => log.info(m));
  const now = options.now ?? (() => Date.now());
  sb.i18n.register('sb-jobs', locales);
  const roster = createRoster(sb);
  const ledger = createLedger(sb, roster);
  const jobs = createManagement(sb, roster);
  const { jobName, gradeName, gradeLabel, coins, isBoss } = jobs;
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

  const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  /* ---- payday ---- */
  const interval = config.paycheckMinutes * 60_000;
  let nextPayAt = Date.now() + interval;
  const nextPayday = () => Math.max(0, nextPayAt - Date.now());
  /** Paid at the next payday as things stand: a paying job, and on duty if the job wants that. */
  const earning = (d: Readonly<PlayerData>) => d.stage === 'graduate' && d.job.pay > 0 && (d.job.onDuty || !sb.jobs.get(d.job.name)?.dutyRequired);

  /** The line under the purse while on duty: the post, and a countdown to the wages when they're paid. */
  const dutyLine = (p: SpellBoxPlayer) => {
    const d = p.data;
    if (!d.job.onDuty || d.job.name === sb.jobs.default) return p.ui.track(DUTY_TRACK, null);
    p.ui.track(DUTY_TRACK, {
      title: p.t('jobs.hud.onDuty', { grade: gradeName(p) }),
      detail: earning(d) ? p.t('jobs.hud.wages', { pay: coins(p, d.job.pay) }) : jobName(p, d.job.name, d.job.label),
      icon: 'briefcase',
      ...(earning(d) ? { endsInMs: nextPayday() } : {}),
    });
  };

  const payday = () => {
    // One pass over everyone in play; a job's rules are looked up once per round, not once per person.
    const dutyOnly = new Map<string, boolean>();
    const needsDuty = (job: string) => {
      let v = dutyOnly.get(job);
      if (v === undefined) { v = !!sb.jobs.get(job)?.dutyRequired; dutyOnly.set(job, v); }
      return v;
    };
    for (const p of sb.getPlayers()) {
      const d = p.data;
      if (d.stage !== 'graduate' || !(d.job.pay > 0)) continue;
      // Jobs with dutyRequired only pay while on duty; the rest pay everyone holding them.
      if (!d.job.onDuty && needsDuty(d.job.name)) continue;
      if (!p.money.add('gringotts', d.job.pay, p.t('jobs.wages', { job: jobName(p, d.job.name, d.job.label) }))) continue;
      void ledger.add({ citizenId: p.citizenId, name: fullName(p), job: d.job.name, day: dayOf(now()), wages: d.job.pay });
      p.notify(p.t('jobs.payday', { amount: coins(p, d.job.pay) }), 'success');
      if (d.job.onDuty) dutyLine(p);
    }
  };
  sb.every(interval, () => {
    nextPayAt = Date.now() + interval;
    payday();
  });

  /* ---- rounds of work ---- */
  // `open` and `refresh` are further down; the engine only calls them once someone is working.
  const tasks = createTasks(sb, {
    config: config.tasks,
    chores: { enabled: config.students.chores, jobs: config.students.jobs, payPercent: config.students.payPercent, duringClass: config.students.duringClass, duringCurfew: config.students.duringCurfew } satisfies ChoresConfig,
    routes, ledger, world: options.world, now, random: options.random,
    jobName: (p, job) => jobName(p, job),
    coins,
    open: (p, tab) => open(p, tab),
    changed: (p) => refresh(p.source),
  });
  /** What a job is about, for the board: the shipped line in their language, or what routes.json says. */
  const aboutJob = (p: SpellBoxPlayer, id: string, label: string, fromRoute: string | null): string => {
    const key = `jobs.about.${id}`;
    const shipped = sb.i18n.t('en', key);
    // A shipped description only fits the job it was written for: not one an owner renamed or rewrote.
    if (shipped !== key && (fromRoute === null || fromRoute === shipped) && sb.i18n.t('en', `core.job.${id}`) === label) return p.t(key);
    return fromRoute ?? '';
  };

  /* ---- the workplace page ---- */

  /** Who has the page open, by source, and on which tab. */
  const watching = new Map<number, string>();
  /** Job offers sent from the page, by who they went to: the boss's citizen id. */
  const inviting = new Map<string, string>();
  const viewFor = async (p: SpellBoxPlayer, wanted: string): Promise<JobsView> => {
    const d = p.data;
    const def = sb.jobs.get(d.job.name);
    const boss = isBoss(p);
    const offers = tasks.offers(p);
    const hasWork = offers.length > 0;
    const tab = (TABS as readonly string[]).includes(wanted) && (wanted !== 'staff' || boss) && (wanted !== 'work' || hasWork) ? wanted as JobsView['tab'] : 'job';
    const ladder = gradesOf(def).map((g) => ({ grade: g.grade, label: gradeLabel(p, d.job.name, g.grade), pay: g.pay }));
    const board = Object.entries(sb.jobs.all()).filter(([, j]) => j.open).map(([id, j]) => {
      const work = tasks.board(id);
      return {
        id,
        label: jobName(p, id, j.label),
        grade: gradeLabel(p, id, 0),
        pay: j.grades['0']?.pay ?? 0,
        topPay: Math.max(0, ...gradesOf(j).map((g) => g.pay)),
        dutyRequired: !!j.dutyRequired,
        missing: jobs.missing(p, j.requires),
        current: d.job.name === id,
        about: aboutJob(p, id, j.label, work.about),
        route: work.state,
        bonus: work.bonus,
      };
    });
    const mine = await ledger.mine(p.citizenId, dayOf(now()));
    const today = mine.reduce((sum, l) => ({ wages: sum.wages + l.wages, bonus: sum.bonus + l.bonus, rounds: sum.rounds + l.rounds }), { wages: 0, bonus: 0, rounds: 0 });
    let staff: JobsView['staff'] = null;
    if (boss) {
      const everyone = sb.getPlayers();
      const members = await jobs.team(p, everyone);
      const inJob = new Set(members.map((m) => m.citizenId));
      // Who did how many rounds: today, and over the last seven days.
      const day = dayOf(now());
      const tally = new Map<string, { citizenId: string; name: string; today: number; week: number; bonus: number }>();
      for (const l of tasks.has(d.job.name) ? await ledger.job(d.job.name, dayOf(now() - 6 * 86_400_000)) : []) {
        if (!l.rounds) continue;
        const row = tally.get(l.citizenId) ?? { citizenId: l.citizenId, name: l.name, today: 0, week: 0, bonus: 0 };
        row.week += l.rounds;
        row.bonus += l.bonus;
        if (l.day === day) row.today += l.rounds;
        tally.set(l.citizenId, row);
      }
      staff = {
        job: jobName(p, d.job.name, d.job.label),
        myGrade: d.job.grade,
        grades: ladder.filter((g) => g.grade < d.job.grade),
        members,
        candidates: everyone
          .filter((t) => t.data.stage === 'graduate' && !inJob.has(t.citizenId) && t.citizenId !== p.citizenId)
          .map((t) => ({ citizenId: t.citizenId, name: fullName(t) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        offers: [...inviting.entries()].filter(([, from]) => from === p.citizenId).map(([to]) => to),
        book: roster.available,
        rounds: [...tally.values()].sort((a, b) => b.week - a.week || a.name.localeCompare(b.name)).slice(0, 100),
      };
    }
    return {
      tab,
      me: { citizenId: p.citizenId, name: fullName(p), graduate: d.stage === 'graduate' },
      keys: { page: config.key, work: config.workKey },
      work: hasWork ? {
        chores: d.stage === 'student',
        rounds: offers,
        active: tasks.active(p),
        ...tasks.status(p),
        blocked: tasks.blockedFor(p),
      } : null,
      today,
      job: {
        id: d.job.name, label: jobName(p, d.job.name, d.job.label), grade: d.job.grade, gradeLabel: gradeName(p), pay: d.job.pay, onDuty: d.job.onDuty,
        dutyRequired: !!def?.dutyRequired, isBoss: boss, unemployed: d.job.name === sb.jobs.default, paid: earning(d), ladder,
      },
      paycheckMinutes: config.paycheckMinutes,
      nextPayMs: nextPayday(),
      board,
      staff,
    };
  };

  const open = async (p: SpellBoxPlayer, tab = 'job') => {
    const view = await viewFor(p, tab);
    if (sb.getPlayer(p.source)?.citizenId !== p.citizenId) return;
    watching.set(p.source, view.tab);
    p.push('jobs:open', view);
  };

  /** Fresh views for open pages, at most one per player per moment however many changes land at once. */
  const due = new Set<number>();
  const refresh = (source: number) => {
    if (!watching.has(source) || due.has(source)) return;
    due.add(source);
    setTimeout(() => {
      due.delete(source);
      const p = sb.getPlayer(source);
      const tab = watching.get(source);
      if (!p || !tab) return;
      void viewFor(p, tab).then((view) => { if (watching.has(source)) p.push('jobs:update', view); }).catch((e: Error) => sb.logger('sb-jobs').error('refreshing a workplace page failed', e));
    }, 150);
  };
  /** Everyone with the page open who cares about a change in these jobs: the person, and the bosses. */
  const touched = (p: SpellBoxPlayer, ...jobsHit: string[]) => {
    refresh(p.source);
    if (watching.size <= 1) return;
    for (const source of watching.keys()) {
      if (source === p.source) continue;
      const other = sb.getPlayer(source);
      if (other && jobsHit.includes(other.data.job.name) && isBoss(other)) refresh(source);
    }
  };

  /* ---- keeping track: the staff book, the duty line, open pages ---- */
  sb.on('player:loaded', (p: SpellBoxPlayer) => {
    void jobs.arrive(p);
    p.push('jobs:keys', { page: config.key, work: config.workKey });
  });
  sb.on('player:unloaded', (citizenId: string, source: number) => {
    watching.delete(source);
    void roster.seen(citizenId);
  });
  sb.on('player:jobChanged', (p: SpellBoxPlayer, job: PlayerData['job'], previous: PlayerData['job']) => {
    void roster.save(p.citizenId, fullName(p), job.name, job.grade);
    if (!job.onDuty) p.ui.track(DUTY_TRACK, null);
    touched(p, job.name, previous.name);
  });
  sb.on('player:dutyChanged', (p: SpellBoxPlayer) => {
    dutyLine(p);
    touched(p, p.data.job.name);
  });
  sb.on('player:infoChanged', (p: SpellBoxPlayer) => { void roster.save(p.citizenId, fullName(p), p.data.job.name, p.data.job.grade); });

  /* ---- hiring from the page: the offer runs on, the page hears how it went ---- */
  const offer = (boss: SpellBoxPlayer, target: SpellBoxPlayer): Result & { message?: string } => {
    if (inviting.has(target.citizenId) || jobs.offered(target.citizenId)) return { ok: false, reason: boss.t('jobs.offerWaiting', { name: fullName(target) }) };
    inviting.set(target.citizenId, boss.citizenId);
    void jobs.hire(boss, target).then((r) => {
      inviting.delete(target.citizenId);
      const now = sb.getPlayerByCitizenId(boss.citizenId);
      if (!now) return;
      now.notify(r.ok ? now.t('jobs.boss.accepted', { name: target.data.charinfo.firstName }) : r.reason, r.ok ? 'success' : 'error');
      refresh(now.source);
    }, () => { inviting.delete(target.citizenId); });
    return { ok: true, message: boss.t('jobs.offerSent', { name: target.data.charinfo.firstName }) };
  };

  /* ---- callbacks from the page ---- */
  const answer = async (p: SpellBoxPlayer, r: Result & { message?: string }, tab?: string) => {
    // `p` is how they were when the call came in; the view shows them after it.
    const view = await viewFor(sb.getPlayer(p.source) ?? p, tab ?? watching.get(p.source) ?? 'job');
    if (watching.has(p.source)) watching.set(p.source, view.tab);
    return r.ok ? { ok: true, message: r.message, view } : { ok: false, reason: r.reason, view };
  };
  const str = (v: unknown, key: string, max = 48): string => {
    const s = (v as Record<string, unknown> | null)?.[key];
    if (typeof s !== 'string' || !s || s.length > max) throw new Error(`bad ${key}`);
    return s;
  };
  const citizen = (v: unknown) => { const s = str(v, 'citizenId', 32); if (!CITIZEN.test(s)) throw new Error('bad citizenId'); return s; };
  const opts = <T>(validate: (v: unknown) => T) => ({ validate, perSecond: 8 });
  const done = (p: SpellBoxPlayer) => p.t('jobs.done');

  sb.callbacks.register('sb-jobs:view', async (p, i: { tab: string }) => answer(p, { ok: true }, i.tab), opts((v) => ({ tab: str(v, 'tab', 12) })));
  sb.callbacks.register('sb-jobs:close', (p) => { watching.delete(p.source); return { ok: true }; });
  // The job key: the page, wherever they are.
  sb.callbacks.register('sb-jobs:open', async (p) => {
    // Straight to the rounds for someone on one, and for students (who have chores but no post).
    await open(p, tasks.active(p) || (p.data.stage === 'student' && tasks.jobsFor(p).length) ? 'work' : 'job');
    return { ok: true };
  }, { perSecond: 2 });
  sb.callbacks.register('sb-jobs:keys', () => ({ page: config.key, work: config.workKey }), { perSecond: 2 });
  sb.callbacks.register('sb-jobs:start', async (p, i: { job: string; round: string }) => {
    const r = tasks.start(p, i.round, i.job);
    return answer(p, r, 'work');
  }, opts((v) => ({ job: str(v, 'job'), round: str(v, 'round', 40) })));
  sb.callbacks.register('sb-jobs:abandon', async (p) => answer(p, tasks.cancel(p) ? { ok: true, message: p.t('jobs.task.abandoned') } : { ok: false, reason: p.t('jobs.task.noRound') }, 'work'), { perSecond: 2 });
  // The work key (and /work): the task at the point they're standing at. Answers once the bar is done.
  sb.callbacks.register('sb-jobs:work', async (p) => tasks.work(p), { perSecond: 2 });
  sb.callbacks.register('sb-jobs:duty', async (p) => {
    if (p.data.stage !== 'graduate') return answer(p, { ok: false, reason: p.t('jobs.graduatesOnly') });
    if (p.data.job.name === sb.jobs.default) return answer(p, { ok: false, reason: p.t('jobs.noPost') });
    p.setDuty(!p.data.job.onDuty);
    const on = sb.getPlayer(p.source)?.data.job.onDuty ?? false;
    return answer(p, { ok: true, message: on ? p.t('jobs.onDuty', { grade: gradeName(p) }) : p.t('jobs.offDuty') });
  }, { perSecond: 2 });
  sb.callbacks.register('sb-jobs:apply', async (p, i: { job: string }) => {
    if (p.data.stage !== 'graduate') return answer(p, { ok: false, reason: p.t('jobs.graduatesOnly') });
    const r = jobs.apply(p, i.job);
    return answer(p, r.ok ? { ok: true, message: p.t('jobs.nowWork', { job: jobName(p, i.job) }) } : r, 'job');
  }, opts((v) => ({ job: str(v, 'job') })));
  sb.callbacks.register('sb-jobs:quit', async (p) => {
    const r = jobs.quit(p);
    return answer(p, r.ok ? { ok: true, message: p.t('jobs.youQuit') } : r, 'job');
  }, { perSecond: 2 });
  sb.callbacks.register('sb-jobs:hire', async (p, i: { citizenId: string }) => {
    const t = sb.getPlayerByCitizenId(i.citizenId);
    if (!t) return answer(p, { ok: false, reason: p.t('jobs.boss.noSuchNumber') });
    if (!isBoss(p)) return answer(p, { ok: false, reason: p.t('jobs.bossOnly') });
    return answer(p, offer(p, t), 'staff');
  }, opts((v) => ({ citizenId: citizen(v) })));
  sb.callbacks.register('sb-jobs:grade', async (p, i: { citizenId: string; grade: number }) => {
    const r = await jobs.manage(p, i.citizenId, { grade: i.grade });
    return answer(p, r.ok ? { ok: true, message: r.queued ? p.t('jobs.queued') : done(p) } : r, 'staff');
  }, opts((v) => {
    const grade = (v as { grade?: unknown } | null)?.grade;
    if (typeof grade !== 'number' || !Number.isInteger(grade) || grade < 0 || grade > 99) throw new Error('bad grade');
    return { citizenId: citizen(v), grade };
  }));
  sb.callbacks.register('sb-jobs:fire', async (p, i: { citizenId: string }) => {
    const r = await jobs.manage(p, i.citizenId, { fire: true });
    return answer(p, r.ok ? { ok: true, message: r.queued ? p.t('jobs.queued') : done(p) } : r, 'staff');
  }, opts((v) => ({ citizenId: citizen(v) })));

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const nobody = (source: number, id: string | undefined) => say(source, sb.i18n.t(source, 'jobs.nobody', { id: id ?? '?' }));

  sb.commands.register('duty', { help: 'jobs.help.duty', graduatesOnly: true }, (p, _a, source) => {
    if (p!.data.job.name === sb.jobs.default) return say(source, p!.t('jobs.noPost'));
    p!.setDuty(!p!.data.job.onDuty);
    const now = sb.getPlayer(source) ?? p!;
    say(source, now.data.job.onDuty ? now.t('jobs.onDuty', { grade: gradeName(now) }) : now.t('jobs.offDuty'));
  });

  sb.commands.register('job', { help: 'jobs.help.job' }, async (p, _a, source) => {
    const j = p!.data.job;
    say(source, p!.t(j.onDuty ? 'jobs.summaryOnDuty' : 'jobs.summary', { job: jobName(p!, j.name, j.label), grade: gradeName(p!), pay: coins(p!, j.pay), minutes: config.paycheckMinutes }));
    await open(p!, 'job');
  });

  sb.commands.register('setjob', { help: '/setjob <id> <job> <grade>', permission: 'admin.jobs' }, (_p, args, source) => {
    const t = sb.findPlayer(args[0]);
    if (!t) return nobody(source, args[0]);
    const r = t.setJob(args[1] ?? '', Number(args[2] ?? 0));
    say(source, r.ok ? 'Job set.' : r.reason);
    if (r.ok) t.notify(t.t('jobs.newEmployer', { grade: gradeLabel(t, args[1] ?? '', Number(args[2] ?? 0)) }), 'success');
  });

  sb.commands.register('setgang', { help: '/setgang <id> <gang> <grade>', permission: 'admin.jobs' }, (_p, args, source) => {
    const t = sb.findPlayer(args[0]);
    if (!t) return nobody(source, args[0]);
    const r = t.setGang(args[1] ?? '', Number(args[2] ?? 0));
    say(source, r.ok ? 'Gang set.' : r.reason);
  });

  /* ---- job board & bosses ---- */
  const target = (source: number, id: string | undefined): SpellBoxPlayer | undefined => {
    const p = sb.findPlayer(id);
    if (!p) nobody(source, id);
    return p;
  };

  sb.commands.register('jobs', { help: 'jobs.help.jobs' }, async (p, _a, source) => {
    if (!Object.values(sb.jobs.all()).some((j) => j.open)) return say(source, p!.t('jobs.board.empty'));
    await open(p!, 'board');
  });

  sb.commands.register('applyjob', { help: 'jobs.help.applyjob', graduatesOnly: true }, (p, args, source) => {
    const r = jobs.apply(p!, args[0] ?? '');
    say(source, r.ok ? p!.t('jobs.nowWork', { job: jobName(p!, args[0] ?? '') }) : r.reason);
  });

  sb.commands.register('quitjob', { help: 'jobs.help.quitjob' }, (p, _a, source) => {
    const r = jobs.quit(p!);
    say(source, r.ok ? p!.t('jobs.youQuit') : r.reason);
  });

  sb.commands.register('hire', { help: 'jobs.help.hire', graduatesOnly: true }, async (p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    say(source, p!.t('jobs.offerSent', { name: t.data.charinfo.firstName }));
    const r = await jobs.hire(p!, t);
    say(source, r.ok ? p!.t('jobs.accepted', { name: t.data.charinfo.firstName }) : r.reason);
  });

  /** Someone in town by session number, or anyone on the staff book by citizen id. */
  const staffAction = async (p: SpellBoxPlayer, source: number, id: string | undefined, action: { fire: true } | { grade: number }) => {
    const t = sb.findPlayer(id);
    if (!t && !(id && CITIZEN.test(id))) return nobody(source, id);
    const r = await jobs.manage(p, t?.citizenId ?? id!.toUpperCase(), action);
    if (!r.ok) return say(source, r.reason);
    if (r.queued) return say(source, p.t('jobs.queued'));
    say(source, 'fire' in action ? p.t('jobs.letGo', { name: t?.data.charinfo.firstName ?? id! }) : p.t('jobs.isNow', { name: t?.data.charinfo.firstName ?? id!, grade: gradeLabel(p, p.data.job.name, action.grade) }));
  };

  sb.commands.register('promote', { help: 'jobs.help.promote', graduatesOnly: true }, (p, args, source) => staffAction(p!, source, args[0], { grade: Number(args[1]) }));
  sb.commands.register('fire', { help: 'jobs.help.fire', graduatesOnly: true }, (p, args, source) => staffAction(p!, source, args[0], { fire: true }));

  /** The boss's office: the whole team, hiring and the grades, on one page. */
  sb.commands.register('boss', { help: 'jobs.help.boss', graduatesOnly: true }, async (p, _a, source) => {
    if (!isBoss(p!)) return say(source, p!.t('jobs.bossOnly'));
    await open(p!, 'staff');
  });

  /* ---- rounds: the chat fallbacks, and placing points ---- */

  sb.commands.register('round', { help: 'jobs.help.round' }, (p, args, source) => {
    const me = p!;
    if (args[0] === 'stop' || args[0] === 'cancel') return say(source, tasks.cancel(me) ? me.t('jobs.task.abandoned') : me.t('jobs.task.noRound'));
    const on = tasks.active(me);
    if (on && !args[0]) return say(source, me.t('jobs.task.status', { round: on.label, done: on.done, total: on.total, place: on.point?.label ?? '' }));
    if (args[0] === 'list') {
      const list = tasks.offers(me);
      if (!list.length) return say(source, me.t(me.data.stage === 'student' ? 'jobs.task.noChores' : 'jobs.task.noRounds'));
      for (const o of list) say(source, `${o.id}: ${o.label} (${coins(me, o.pay)})${o.why ? ` - ${o.why}` : ''}`);
      return;
    }
    const r = tasks.start(me, args[0]);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('work', { help: 'jobs.help.work' }, async (p, _a, source) => {
    const r = await tasks.work(p!);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('jobpoint', { help: '/jobpoint add <job> <pool> [name] | remove <job> <pool> <id> | list [job] [pool]: task points for job rounds', permission: 'admin.jobs' }, async (p, args, source) => {
    const [verb, job, poolName, ...rest] = args;
    if (verb === 'list') {
      const which = job ? [job] : Object.keys(tasks.routes());
      for (const j of which) {
        if (!tasks.has(j)) { say(source, `No task route for "${j}".`); continue; }
        for (const name of poolName ? [poolName] : tasks.pools(j)) {
          const points = tasks.points(j, name);
          say(source, `${j}/${name}: ${points.length ? points.map((x) => `${x.id}${tasks.isPlaced(j, name, x.id) ? '' : '*'}`).join(', ') : 'no points yet'}`);
        }
      }
      return say(source, '* comes from config/routes.json');
    }
    if ((verb !== 'add' && verb !== 'remove') || !job || !poolName) return say(source, 'Usage: /jobpoint add <job> <pool> [name] | remove <job> <pool> <id> | list [job] [pool]');
    if (verb === 'remove') {
      if (!rest[0]) return say(source, 'Which point? /jobpoint list shows their ids.');
      const r = await tasks.removePoint(job, poolName, rest[0]);
      return say(source, r.ok ? `Removed ${rest[0]} from ${job}/${poolName}.` : r.reason);
    }
    // Placed where you stand, like a shop counter or a holding cell.
    const at = p ? options.world?.where?.(source) : null;
    if (!at) return say(source, "Can't tell where you're standing.");
    const label = rest.join(' ').trim();
    const r = await tasks.addPoint(job, poolName, { label: label || '', x: at.x, y: at.y, z: at.z, ...(at.area && at.area !== 'Overland' ? { area: at.area } : {}) });
    say(source, r.ok ? `Added ${r.id} to ${job}/${poolName} (${tasks.points(job, poolName).length} in the pool now).` : r.reason);
  });

  // Tell the owner, once, about any job whose top grade wasn't marked as the boss: it gets the boss
  // menu anyway, but they might want to know.
  {
    const unmarked = Object.entries(sb.jobs.all())
      .filter(([id, def]) => id !== sb.jobs.default && gradesOf(def).length && !gradesOf(def).some((g) => g.isBoss))
      .map(([id]) => id);
    if (unmarked.length) log.info(`top grade runs the workplace for: ${unmarked.join(', ')} (no grade has "isBoss" in jobs.json)`);
  }

  // A server set up before the working jobs existed has its own jobs.json, which sb-core never
  // rewrites. Their routes are here, the jobs aren't: say so, and leave the blocks ready to paste.
  {
    // sb-core can take a job at run time, so they simply get them. An owner who doesn't want one
    // lists it in "hideJobs"; one who wants it changed pastes it into jobs.json, which always wins.
    const addedNow = new Set<string>();
    for (const id of SHIPPED_JOBS) {
      if (routes[id] && WORKING_JOBS[id] && !sb.jobs.get(id) && !config.hideJobs.includes(id) && typeof sb.jobs.define === 'function') {
        if (sb.jobs.define(id, WORKING_JOBS[id] as never)) addedNow.add(id), log.info(`added the ${id} job (it isn't in sb-core's config/jobs.json; copy it there from sb-jobs/config/jobs-to-add.json to change it, or list it in "hideJobs" to leave it out)`);
      }
    }
    const added = SHIPPED_JOBS.filter((id) => routes[id] && WORKING_JOBS[id] && addedNow.has(id));
    const missing = [...added, ...SHIPPED_JOBS.filter((id) => routes[id] && !sb.jobs.get(id) && WORKING_JOBS[id] && !config.hideJobs.includes(id))];
    const file = path.join(options.resourceDir, 'config', 'jobs-to-add.json');
    if (missing.length) {
      const stuck = missing.filter((id) => !sb.jobs.get(id));
      if (stuck.length) log.warn(`these jobs have task routes but aren't in sb-core's config/jobs.json yet: ${stuck.join(', ')}. Paste them in from sb-jobs/config/jobs-to-add.json and restart.`);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(Object.fromEntries(missing.map((id) => [id, WORKING_JOBS[id]])), null, 2)}\n`);
      } catch (e) { log.warn(`couldn't write ${file}: ${(e as Error).message}`); }
    } else if (options.config === undefined) {
      try { fs.rmSync(file, { force: true }); } catch { /* nothing to tidy */ }
    }
    const strangers = config.students.jobs.filter((id) => !routes[id]);
    if (config.students.chores && strangers.length) log.info(`students.jobs lists jobs without a task route: ${strangers.join(', ')}`);
  }

  return {
    ...jobs, payday, open, nextPayday,
    tasks: {
      register: (job: string, route: unknown, resource?: string) => tasks.register(job, route, resource),
      unregister: (job: string) => tasks.unregister(job),
      routes: () => tasks.routes(),
      start: (player: SpellBoxPlayer, round?: string, job?: string) => tasks.start(player, round, job),
      work: (player: SpellBoxPlayer) => tasks.work(player),
      cancel: (player: SpellBoxPlayer) => tasks.cancel(player),
      active: (player: SpellBoxPlayer) => tasks.active(player),
      addPoint: (job: string, pool: string, point: { id?: string; label: string; x: number; y: number; z: number; area?: string; radius?: number }) => tasks.addPoint(job, pool, point),
      removePoint: (job: string, pool: string, id: string) => tasks.removePoint(job, pool, id),
    },
    ready: () => tasks.ready,
    hookEye: () => tasks.hookEye(),
  };
}
