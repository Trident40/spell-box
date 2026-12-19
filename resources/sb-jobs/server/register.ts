import type { ConfigSchema } from '@spellbox/sdk/config';
import { type SpellBoxJobsApi, type SpellBoxPlayer, type SpellBoxServerApi, type Result, type PlayerData } from '@spellbox/sdk';
import { createManagement, gradesOf, type StaffMember } from './management.js';
import { createRoster } from './roster.js';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';

interface JobsConfig {
  /** How often wages are paid. */
  paycheckMinutes: number;
}

const configSchema: ConfigSchema<JobsConfig> = {
  safeParse(raw) {
    const minutes = (raw as Partial<JobsConfig> | null)?.paycheckMinutes ?? 15;
    if (typeof minutes !== 'number' || !(minutes >= 1)) {
      return { success: false, error: { issues: [{ path: ['paycheckMinutes'], message: 'needs to be a number of minutes, 1 or more' }] } };
    }
    return { success: true, data: { paycheckMinutes: minutes } };
  },
};

function loadConfigValue(raw: unknown): JobsConfig {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export interface JobsOptions {
  resourceDir: string;
  /** Replace config/jobs.json (tests). */
  config?: unknown;
}

/** What the workplace page draws. Amounts in Knuts. */
export interface JobsView {
  tab: 'job' | 'board' | 'staff';
  me: { citizenId: string; name: string; graduate: boolean };
  job: {
    id: string; label: string; grade: number; gradeLabel: string; pay: number; onDuty: boolean; dutyRequired: boolean;
    isBoss: boolean; unemployed: boolean; paid: boolean;
    ladder: { grade: number; label: string; pay: number }[];
  };
  paycheckMinutes: number;
  /** Until the next round of wages. */
  nextPayMs: number;
  board: { id: string; label: string; grade: string; pay: number; dutyRequired: boolean; missing: string[]; current: boolean }[];
  staff: null | {
    job: string;
    myGrade: number;
    grades: { grade: number; label: string; pay: number }[];
    members: StaffMember[];
    candidates: { citizenId: string; name: string }[];
    offers: string[];
    /** The staff book is working (offline staff are listed and can be managed). */
    book: boolean;
  };
}

export type JobsApi = SpellBoxJobsApi & {
  /** Whether this character runs their workplace (always true for the top grade of a job). */
  isBoss(player: SpellBoxPlayer): boolean;
  /** Opens the workplace page on a tab: "job", "board" or "staff". */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
  /** A boss promotes, demotes or lets go someone by citizen id, in town or not (then it waits for their return). */
  manage(boss: SpellBoxPlayer, citizenId: string, action: { fire: true } | { grade: number }): Promise<Result & { queued?: boolean }>;
  /** Milliseconds until the next round of wages. */
  nextPayday(): number;
};

const TABS = ['job', 'board', 'staff'] as const;
const DUTY_TRACK = 'sb-jobs:duty';
const CITIZEN = /^[A-Za-z0-9-]{3,32}$/;

/**
 * sb-jobs: going on and off duty, payday, the Ministry job board and the boss's office. Wages land
 * in the Gringotts vault. The jobs themselves (labels, grades, pay, exam requirements) are defined
 * in sb-core's jobs.json, so every resource sees the same list.
 */
export function register(sb: SpellBoxServerApi, options: JobsOptions): JobsApi {
  const config = options.config !== undefined
    ? loadConfigValue(options.config)
    : loadConfig(options.resourceDir, 'jobs', configSchema, { paycheckMinutes: 15 }, (m) => sb.logger('sb-jobs').info(m));
  sb.i18n.register('sb-jobs', locales);
  const roster = createRoster(sb);
  const jobs = createManagement(sb, roster);
  const { jobName, gradeName, gradeLabel, coins, isBoss } = jobs;
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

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
      p.notify(p.t('jobs.payday', { amount: coins(p, d.job.pay) }), 'success');
      if (d.job.onDuty) dutyLine(p);
    }
  };
  sb.every(interval, () => {
    nextPayAt = Date.now() + interval;
    payday();
  });

  /* ---- the workplace page ---- */

  /** Who has the page open, by source, and on which tab. */
  const watching = new Map<number, string>();
  /** Job offers sent from the page, by who they went to: the boss's citizen id. */
  const inviting = new Map<string, string>();
  const viewFor = async (p: SpellBoxPlayer, wanted: string): Promise<JobsView> => {
    const d = p.data;
    const def = sb.jobs.get(d.job.name);
    const boss = isBoss(p);
    const tab = (TABS as readonly string[]).includes(wanted) && (wanted !== 'staff' || boss) ? wanted as JobsView['tab'] : 'job';
    const ladder = gradesOf(def).map((g) => ({ grade: g.grade, label: gradeLabel(p, d.job.name, g.grade), pay: g.pay }));
    const board = Object.entries(sb.jobs.all()).filter(([, j]) => j.open).map(([id, j]) => ({
      id,
      label: jobName(p, id, j.label),
      grade: gradeLabel(p, id, 0),
      pay: j.grades['0']?.pay ?? 0,
      dutyRequired: !!j.dutyRequired,
      missing: jobs.missing(p, j.requires),
      current: d.job.name === id,
    }));
    let staff: JobsView['staff'] = null;
    if (boss) {
      const everyone = sb.getPlayers();
      const members = await jobs.team(p, everyone);
      const inJob = new Set(members.map((m) => m.citizenId));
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
      };
    }
    return {
      tab,
      me: { citizenId: p.citizenId, name: fullName(p), graduate: d.stage === 'graduate' },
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
  sb.on('player:loaded', (p: SpellBoxPlayer) => { void jobs.arrive(p); });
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

  // Tell the owner, once, about any job whose top grade wasn't marked as the boss: it gets the boss
  // menu anyway, but they might want to know.
  {
    const unmarked = Object.entries(sb.jobs.all())
      .filter(([id, def]) => id !== sb.jobs.default && gradesOf(def).length && !gradesOf(def).some((g) => g.isBoss))
      .map(([id]) => id);
    if (unmarked.length) sb.logger('sb-jobs').info(`top grade runs the workplace for: ${unmarked.join(', ')} (no grade has "isBoss" in jobs.json)`);
  }

  return { ...jobs, payday, open, nextPayday };
}
