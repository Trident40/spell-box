import type { ConfigSchema } from '@spellbox/sdk/config';
import { type SpellBoxJobsApi, type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';
import { createManagement } from './management.js';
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

/**
 * sb-jobs: going on and off duty, and payday. Wages land in the Gringotts vault. The jobs themselves
 * (labels, grades, pay, exam requirements) are defined in sb-core's jobs.json, so every resource
 * sees the same list.
 */
export function register(sb: SpellBoxServerApi, options: JobsOptions): SpellBoxJobsApi {
  const config = options.config !== undefined
    ? loadConfigValue(options.config)
    : loadConfig(options.resourceDir, 'jobs', configSchema, { paycheckMinutes: 15 }, (m) => sb.logger('sb-jobs').info(m));
  sb.i18n.register('sb-jobs', locales);
  const jobs = createManagement(sb);
  const { jobName, gradeName, coins } = jobs;

  const payday = () => {
    for (const p of sb.getPlayers()) {
      const d = p.data;
      if (d.stage !== 'graduate' || d.job.pay <= 0) continue;
      const job = sb.jobs.get(d.job.name);
      // Jobs with dutyRequired only pay while on duty; the rest pay everyone holding them.
      if (!d.job.onDuty && job?.dutyRequired) continue;
      p.money.add('gringotts', d.job.pay, p.t('jobs.wages', { job: jobName(p, d.job.name, d.job.label) }));
      p.notify(p.t('jobs.payday', { amount: coins(p, d.job.pay) }), 'success');
    }
  };
  sb.every(config.paycheckMinutes * 60_000, payday);

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const nobody = (source: number, id: string | undefined) => say(source, sb.i18n.t(source, 'jobs.nobody', { id: id ?? '?' }));

  sb.commands.register('duty', { help: 'jobs.help.duty', graduatesOnly: true }, (p, _a, source) => {
    p!.setDuty(!p!.data.job.onDuty);
    say(source, p!.data.job.onDuty ? p!.t('jobs.onDuty', { grade: gradeName(p!) }) : p!.t('jobs.offDuty'));
  });

  sb.commands.register('job', { help: 'jobs.help.job' }, (p, _a, source) => {
    const j = p!.data.job;
    say(source, p!.t(j.onDuty ? 'jobs.summaryOnDuty' : 'jobs.summary', { job: jobName(p!, j.name, j.label), grade: gradeName(p!), pay: coins(p!, j.pay), minutes: config.paycheckMinutes }));
  });

  sb.commands.register('setjob', { help: '/setjob <id> <job> <grade>', permission: 'admin.jobs' }, (_p, args, source) => {
    const t = sb.findPlayer(args[0]);
    if (!t) return nobody(source, args[0]);
    const r = t.setJob(args[1] ?? '', Number(args[2] ?? 0));
    say(source, r.ok ? 'Job set.' : r.reason);
    if (r.ok) t.notify(t.t('jobs.newEmployer', { grade: gradeName(t) }), 'success');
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
    const open = Object.entries(sb.jobs.all()).filter(([, j]) => j.open);
    if (!open.length) return say(source, p!.t('jobs.board.empty'));
    const pick = await p!.ui.menu(p!.t('jobs.board.title'), open.map(([id, j]) => ({
      label: jobName(p!, id, j.label),
      description: p!.t('jobs.offer.terms', { grade: sb.i18n.label(source, `core.job.${id}.0`, j.grades['0']?.label ?? ''), pay: coins(p!, j.grades['0']?.pay ?? 0) }),
      value: id,
    })), p!.t('jobs.board.subtitle'));
    if (!pick) return;
    const r = jobs.apply(p!, pick);
    if (!r.ok) p!.notify(r.reason, 'error');
  });

  sb.commands.register('applyjob', { help: 'jobs.help.applyjob', graduatesOnly: true }, (p, args, source) => {
    const r = jobs.apply(p!, args[0] ?? '');
    say(source, r.ok ? p!.t('jobs.nowWork', { job: jobName(p!, p!.data.job.name, p!.data.job.label) }) : r.reason);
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

  sb.commands.register('promote', { help: 'jobs.help.promote', graduatesOnly: true }, (p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const r = jobs.setGrade(p!, t, Number(args[1]));
    say(source, r.ok ? p!.t('jobs.isNow', { name: t.data.charinfo.firstName, grade: gradeName(p!, t) }) : r.reason);
  });

  sb.commands.register('fire', { help: 'jobs.help.fire', graduatesOnly: true }, (p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const r = jobs.fire(p!, t);
    say(source, r.ok ? p!.t('jobs.letGo', { name: t.data.charinfo.firstName }) : r.reason);
  });

  /** The boss menu: the team in play, then what to do with whoever you pick. */
  sb.commands.register('boss', { help: 'jobs.help.boss', graduatesOnly: true }, async (p, _a, source) => {
    const boss = p!;
    if (!boss.data.job.isBoss) return say(source, boss.t('jobs.bossOnly'));
    const team = jobs.staff(boss.data.job.name).filter((t) => t.citizenId !== boss.citizenId);
    const pick = await boss.ui.menu(jobName(boss, boss.data.job.name, boss.data.job.label), [
      ...team.map((t) => ({ label: `${t.data.charinfo.firstName} ${t.data.charinfo.lastName}`, description: `${gradeName(boss, t)}${t.data.job.onDuty ? ` · ${boss.t('jobs.boss.onDuty')}` : ''}`, value: String(t.source) })),
      { label: boss.t('jobs.boss.hire'), description: boss.t('jobs.boss.hireDetail'), value: 'hire' },
    ], boss.t('jobs.boss.inTown', { count: team.length }));
    if (!pick) return;
    if (pick === 'hire') {
      const id = await boss.ui.input(boss.t('jobs.boss.hire'), boss.t('jobs.boss.hirePrompt'), '12');
      const t = sb.findPlayer(id ?? undefined);
      if (!t) return boss.notify(boss.t('jobs.boss.noSuchNumber'), 'error');
      const r = await jobs.hire(boss, t);
      return boss.notify(r.ok ? boss.t('jobs.boss.accepted', { name: t.data.charinfo.firstName }) : r.reason, r.ok ? 'success' : 'error');
    }
    const t = sb.getPlayer(Number(pick));
    if (!t) return;
    const def = sb.jobs.get(boss.data.job.name)!;
    const grades = Object.entries(def.grades).map(([g, d]) => ({ grade: Number(g), ...d })).filter((g) => g.grade < boss.data.job.grade);
    const action = await boss.ui.menu(`${t.data.charinfo.firstName} ${t.data.charinfo.lastName}`, [
      ...grades.filter((g) => g.grade !== t.data.job.grade).map((g) => ({ label: boss.t('jobs.boss.makeThem', { grade: sb.i18n.label(source, `core.job.${boss.data.job.name}.${g.grade}`, g.label) }), description: boss.t('jobs.boss.perPaycheck', { pay: coins(boss, g.pay) }), value: `grade:${g.grade}` })),
      { label: boss.t('jobs.boss.letGo'), description: boss.t('jobs.boss.letGoDetail'), value: 'fire' },
    ], gradeName(boss, t));
    if (!action) return;
    const r = action === 'fire' ? jobs.fire(boss, t) : jobs.setGrade(boss, t, Number(action.slice(6)));
    boss.notify(r.ok ? boss.t('jobs.done') : r.reason, r.ok ? 'success' : 'error');
  });

  return { payday, ...jobs };
}
