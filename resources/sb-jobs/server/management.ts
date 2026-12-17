import { formatCoins, type Result, type SpellBoxPlayer, type SpellBoxServerApi, type TranslationVars } from '@spellbox/sdk';

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
/** A reason in this player's language. */
const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(p.t(`jobs.${key}`, vars));
const name = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

/**
 * Running a workplace. Bosses (grades with isBoss in jobs.json) hire, promote, demote and fire people
 * in their own job. Open jobs are on the Ministry job board for anyone who qualifies.
 */
export function createManagement(sb: SpellBoxServerApi) {
  /** Job and grade names as the player reads them (translated unless the server renamed them). */
  const jobName = (p: SpellBoxPlayer, job: string, configured?: string) => sb.i18n.label(p.source, `core.job.${job}`, configured ?? sb.jobs.get(job)?.label ?? job);
  const gradeName = (p: SpellBoxPlayer, who: SpellBoxPlayer = p) => sb.i18n.label(p.source, `core.job.${who.data.job.name}.${who.data.job.grade}`, who.data.job.gradeLabel);
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'long', p.language());
  const bossCheck = (boss: SpellBoxPlayer, target?: SpellBoxPlayer): string | null => {
    if (!boss.data.job.isBoss) return boss.t('jobs.bossOnly');
    if (target && target.citizenId === boss.citizenId) return boss.t('jobs.notYourself');
    return null;
  };

  return {
    apply(player: SpellBoxPlayer, job: string): Result {
      const def = sb.jobs.get(job);
      if (!def || !def.open) return no(player, 'notHiring', { job: def ? jobName(player, job, def.label) : job });
      if (player.data.job.name === job) return no(player, 'alreadyWork', { job: jobName(player, job, def.label) });
      const r = player.setJob(job, 0);
      if (r.ok) player.notify(player.t('jobs.welcome', { job: jobName(player, job, def.label), grade: gradeName(player) }), 'success');
      return r;
    },

    quit(player: SpellBoxPlayer): Result {
      if (player.data.job.name === sb.jobs.default) return no(player, 'noJobToQuit');
      const old = jobName(player, player.data.job.name, player.data.job.label);
      const r = player.setJob(sb.jobs.default, 0);
      if (r.ok) player.notify(player.t('jobs.quit', { job: old }));
      return r;
    },

    async hire(boss: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result> {
      const refused = bossCheck(boss, target);
      if (refused) return fail(refused);
      const job = boss.data.job;
      if (target.data.job.name === job.name) return no(boss, 'alreadyWorksFor', { name: name(target), job: jobName(boss, job.name, job.label) });
      const grade = sb.jobs.get(job.name)?.grades['0'];
      const theirJob = jobName(target, job.name, job.label);
      const answer = await target.ui.menu(target.t('jobs.offer.title', { job: theirJob }), [
        { label: target.t('jobs.offer.accept'), description: target.t('jobs.offer.terms', { grade: grade ? sb.i18n.label(target.source, `core.job.${job.name}.0`, grade.label) : target.t('jobs.offer.startingGrade'), pay: coins(target, grade?.pay ?? 0) }), value: 'yes' },
        { label: target.t('jobs.offer.decline'), value: 'no' },
      ], target.t('jobs.offer.from', { name: name(boss) }));
      if (answer !== 'yes') return no(boss, 'turnedDown', { name: name(target) });
      const r = target.setJob(job.name, 0);
      if (!r.ok) return r;
      target.notify(target.t('jobs.joined', { job: theirJob, grade: gradeName(target) }), 'success');
      return { ok: true };
    },

    setGrade(boss: SpellBoxPlayer, target: SpellBoxPlayer, grade: number): Result {
      const refused = bossCheck(boss, target);
      if (refused) return fail(refused);
      const job = boss.data.job;
      if (target.data.job.name !== job.name) return no(boss, 'notYourStaff', { name: name(target), job: jobName(boss, job.name, job.label) });
      if (!Number.isInteger(grade) || grade < 0 || grade >= job.grade) return no(boss, 'gradeRange', { max: job.grade - 1 });
      if (target.data.job.grade >= job.grade) return no(boss, 'asSenior', { name: name(target) });
      const before = target.data.job.grade;
      const r = target.setJob(job.name, grade);
      if (!r.ok) return r;
      target.setDuty(false);
      const verb = grade > before ? 'promoted' : grade < before ? 'moved' : 'kept';
      target.notify(target.t(`jobs.grade.${verb}`, { grade: gradeName(target) }), grade > before ? 'success' : 'info');
      return { ok: true };
    },

    fire(boss: SpellBoxPlayer, target: SpellBoxPlayer): Result {
      const refused = bossCheck(boss, target);
      if (refused) return fail(refused);
      const job = boss.data.job;
      if (target.data.job.name !== job.name) return no(boss, 'notYourStaff', { name: name(target), job: jobName(boss, job.name, job.label) });
      if (target.data.job.grade >= job.grade) return no(boss, 'asSenior', { name: name(target) });
      const r = target.setJob(sb.jobs.default, 0);
      if (r.ok) target.notify(target.t('jobs.fired', { job: jobName(target, job.name, job.label) }), 'error');
      return r;
    },

    jobName,
    gradeName,
    coins,

    /** Who's in, from the job's point of view. Only characters in play. */
    staff(job: string) {
      return sb.getPlayers().filter((p) => p.data.job.name === job);
    },
  };
}

export type Management = ReturnType<typeof createManagement>;
