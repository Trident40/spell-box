import { formatCoins, GRADE_ORDER, type ExamGrade, type JobDefinition, type Requirements, type Result, type SpellBoxPlayer, type SpellBoxServerApi, type TranslationVars } from '@spellbox/sdk';
import type { Roster } from './roster.js';

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
/** A reason in this player's language. */
const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(p.t(`jobs.${key}`, vars));
const name = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const atLeast = (have: ExamGrade | undefined, need: ExamGrade) => have !== undefined && GRADE_ORDER.indexOf(have) <= GRADE_ORDER.indexOf(need);

/** The grades of a job, lowest first. */
export const gradesOf = (def: JobDefinition | undefined) => Object.entries(def?.grades ?? {})
  .map(([g, d]) => ({ grade: Number(g), ...d }))
  .filter((g) => Number.isInteger(g.grade))
  .sort((a, b) => a.grade - b.grade);

/** The highest grade a job has, or -1 for a job with none. */
export const topGrade = (def: JobDefinition | undefined) => gradesOf(def).reduce((top, g) => Math.max(top, g.grade), -1);

/** One person on a boss's staff list. */
export interface StaffMember {
  citizenId: string;
  name: string;
  grade: number;
  gradeLabel: string;
  onDuty: boolean;
  online: boolean;
  lastSeen: string | null;
  /** A change waiting for them to come back to town ("fire" or "grade:N"). */
  pending: string | null;
  /** This boss may promote, demote or let them go. */
  manageable: boolean;
  self: boolean;
}

/**
 * Running a workplace. Bosses (grades with isBoss in jobs.json, and always the top grade of every
 * job) hire, promote, demote and fire people in their own job, whether those people are in town or
 * not. Open jobs are on the Ministry job board for anyone who qualifies.
 */
export function createManagement(sb: SpellBoxServerApi, roster: Roster) {
  /** Job and grade names as the player reads them (translated unless the server renamed them). */
  const jobName = (p: SpellBoxPlayer, job: string, configured?: string) => sb.i18n.label(p.source, `core.job.${job}`, configured ?? sb.jobs.get(job)?.label ?? job);
  const gradeLabel = (p: SpellBoxPlayer, job: string, grade: number) => {
    const g = sb.jobs.get(job)?.grades[String(grade)];
    return sb.i18n.label(p.source, `core.job.${job}.${grade}`, g?.label ?? String(grade));
  };
  const gradeName = (p: SpellBoxPlayer, who: SpellBoxPlayer = p) => sb.i18n.label(p.source, `core.job.${who.data.job.name}.${who.data.job.grade}`, who.data.job.gradeLabel);
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'long', p.language());
  const subjectLabel = (p: SpellBoxPlayer, id: string) => {
    const label = sb.subjects.get(id)?.label;
    return label ? sb.i18n.label(p.source, `school.subject.${id}`, label) : id;
  };

  /**
   * Whether this character runs their workplace. Every job but the default one has someone in
   * charge: grades marked isBoss, and the top grade even when jobs.json forgot to mark it. This
   * doesn't lean on sb-core having fixed the definitions, so the boss menu is there for every job.
   */
  const isBoss = (p: SpellBoxPlayer): boolean => {
    const { name: job, grade } = p.data.job;
    if (job === sb.jobs.default) return false;
    if (p.data.job.isBoss) return true;
    const def = sb.jobs.get(job);
    return !!def && (!!def.grades[String(grade)]?.isBoss || grade === topGrade(def));
  };

  /** What this character is still missing for a job, in their language. Empty when they qualify. */
  const missing = (p: SpellBoxPlayer, req: Requirements | undefined): string[] => {
    if (!req) return [];
    const d = p.data;
    const out: string[] = [];
    if (req.stage && d.stage !== req.stage) out.push(p.t(req.stage === 'graduate' ? 'core.requires.graduate' : 'core.requires.student'));
    if (req.minYear && (d.stage !== 'student' || d.school.year < req.minYear)) out.push(p.t('core.requires.year', { year: req.minYear }));
    if (req.house && !req.house.includes(d.school.house)) out.push(p.t('core.requires.house', { houses: req.house.map((h) => p.t(`core.house.${h}`)).join(', ') }));
    const level = (d.metadata?.leveling as { level?: unknown } | undefined)?.level;
    if (req.level && (typeof level === 'number' ? Math.floor(level) : 1) < req.level) out.push(p.t('core.requires.level', { level: req.level }));
    for (const [s, g] of Object.entries(req.owls ?? {})) if (!atLeast(d.school.owls[s], g)) out.push(p.t('core.requires.owl', { grade: g, subject: subjectLabel(p, s) }));
    for (const [s, g] of Object.entries(req.newts ?? {})) if (!atLeast(d.school.newts[s], g)) out.push(p.t('core.requires.newt', { grade: g, subject: subjectLabel(p, s) }));
    return out;
  };

  const bossCheck = (boss: SpellBoxPlayer, target?: { citizenId: string }): string | null => {
    if (!isBoss(boss)) return boss.t('jobs.bossOnly');
    if (target && target.citizenId === boss.citizenId) return boss.t('jobs.notYourself');
    return null;
  };
  /** Still the same character in play? A job offer can take two minutes to answer. */
  const live = (p: SpellBoxPlayer) => {
    const now = sb.getPlayerByCitizenId(p.citizenId);
    return now && now.source === p.source ? now : undefined;
  };

  /** Job offers waiting for an answer, by the citizen id of whoever was offered. One at a time each. */
  const offers = new Map<string, { job: string; from: string }>();

  /** Sets a grade and keeps them on duty if they were: a promotion shouldn't send anyone home. */
  const regrade = (target: SpellBoxPlayer, job: string, grade: number): Result => {
    const wasOnDuty = target.data.job.onDuty;
    const r = target.setJob(job, grade, { force: true });
    if (r.ok && wasOnDuty) target.setDuty(true);
    return r;
  };

  const api = {
    isBoss,
    missing,

    apply(player: SpellBoxPlayer, job: string): Result {
      const def = sb.jobs.get(job);
      if (!def || !def.open) return no(player, 'notHiring', { job: def ? jobName(player, job, def.label) : job });
      if (player.data.job.name === job) return no(player, 'alreadyWork', { job: jobName(player, job, def.label) });
      const r = player.setJob(job, 0);
      // `player` is how they were before the change, so the new grade is named from the job itself.
      if (r.ok) player.notify(player.t('jobs.welcome', { job: jobName(player, job, def.label), grade: gradeLabel(player, job, 0) }), 'success');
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
      const def = sb.jobs.get(job.name);
      if (target.data.job.name === job.name) return no(boss, 'alreadyWorksFor', { name: name(target), job: jobName(boss, job.name, job.label) });
      if (offers.has(target.citizenId)) return no(boss, 'offerWaiting', { name: name(target) });
      // No point asking someone who can't take the post: say so now, not after they've said yes.
      // Read the target's record but word it in the boss's language, so they know what to tell them.
      const lacks = missing({ data: target.data, t: (k: string, v?: Record<string, unknown>) => boss.t(k, v as never) } as unknown as SpellBoxPlayer, def?.requires);
      if (lacks.length) return fail(`${boss.t('jobs.doesNotQualify', { name: name(target), job: jobName(boss, job.name, job.label) })} ${lacks.join(', ')}`);
      const grade = def?.grades['0'];
      const theirJob = jobName(target, job.name, job.label);
      offers.set(target.citizenId, { job: job.name, from: boss.citizenId });
      let answer: string | null;
      try {
        answer = await target.ui.menu(target.t('jobs.offer.title', { job: theirJob }), [
          { label: target.t('jobs.offer.accept'), description: target.t('jobs.offer.terms', { grade: grade ? gradeLabel(target, job.name, 0) : target.t('jobs.offer.startingGrade'), pay: coins(target, grade?.pay ?? 0) }), value: 'yes' },
          { label: target.t('jobs.offer.decline'), value: 'no' },
        ], target.t('jobs.offer.from', { name: name(boss) }));
      } finally {
        offers.delete(target.citizenId);
      }
      if (answer !== 'yes') return no(boss, 'turnedDown', { name: name(target) });
      // Two minutes is long enough for things to change: check again before anyone is signed up.
      const nowBoss = live(boss);
      const nowTarget = live(target);
      if (!nowTarget) return no(boss, 'leftTown', { name: name(target) });
      if (!nowBoss || nowBoss.data.job.name !== job.name || !isBoss(nowBoss)) {
        nowTarget.notify(nowTarget.t('jobs.offerLapsed', { job: theirJob }), 'error');
        return no(boss, 'bossOnly');
      }
      if (nowTarget.data.job.name === job.name) return no(boss, 'alreadyWorksFor', { name: name(target), job: jobName(boss, job.name, job.label) });
      const r = nowTarget.setJob(job.name, 0);
      if (!r.ok) return r;
      nowTarget.notify(nowTarget.t('jobs.joined', { job: theirJob, grade: gradeLabel(nowTarget, job.name, 0) }), 'success');
      return { ok: true };
    },

    setGrade(boss: SpellBoxPlayer, target: SpellBoxPlayer, grade: number): Result {
      const refused = bossCheck(boss, target);
      if (refused) return fail(refused);
      const job = boss.data.job;
      if (target.data.job.name !== job.name) return no(boss, 'notYourStaff', { name: name(target), job: jobName(boss, job.name, job.label) });
      if (!Number.isInteger(grade) || grade < 0 || grade >= job.grade || !sb.jobs.get(job.name)?.grades[String(grade)]) return no(boss, 'gradeRange', { max: job.grade - 1 });
      if (target.data.job.grade >= job.grade) return no(boss, 'asSenior', { name: name(target) });
      const before = target.data.job.grade;
      if (grade === before) return no(boss, 'alreadyGrade', { name: name(target), grade: gradeLabel(boss, job.name, grade) });
      const r = regrade(target, job.name, grade);
      if (!r.ok) return r;
      const verb = grade > before ? 'promoted' : 'moved';
      target.notify(target.t(`jobs.grade.${verb}`, { grade: gradeLabel(target, job.name, grade) }), grade > before ? 'success' : 'info');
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

    /**
     * Promote, demote or let go someone on the staff book by citizen id: straight away if they're in
     * town, or noted down for their next visit if not.
     */
    async manage(boss: SpellBoxPlayer, citizenId: string, action: { fire: true } | { grade: number }): Promise<Result & { queued?: boolean }> {
      const target = sb.getPlayerByCitizenId(citizenId);
      if (target) return 'fire' in action ? api.fire(boss, target) : api.setGrade(boss, target, action.grade);
      const refused = bossCheck(boss, { citizenId });
      if (refused) return fail(refused);
      const job = boss.data.job;
      const row = await roster.get(citizenId);
      if (!row || row.job !== job.name) return no(boss, 'notOnBooks');
      if (row.grade >= job.grade) return no(boss, 'asSenior', { name: row.name });
      let pending = 'fire';
      if ('grade' in action) {
        const g = action.grade;
        if (!Number.isInteger(g) || g < 0 || g >= job.grade || !sb.jobs.get(job.name)?.grades[String(g)]) return no(boss, 'gradeRange', { max: job.grade - 1 });
        if (g === row.grade) return no(boss, 'alreadyGrade', { name: row.name, grade: gradeLabel(boss, job.name, g) });
        pending = `grade:${g}`;
      }
      if (!(await roster.setPending(citizenId, job.name, pending, name(boss)))) return no(boss, 'notOnBooks');
      return { ok: true, queued: true };
    },

    /** Runs whatever a boss left for this character while they were away. Called when they arrive. */
    async arrive(p: SpellBoxPlayer): Promise<void> {
      const row = await roster.get(p.citizenId);
      const now = live(p);
      if (!now) return;
      if (row?.pending && row.job === now.data.job.name) {
        const job = row.job;
        const label = jobName(now, job);
        if (row.pending === 'fire') {
          if (now.setJob(sb.jobs.default, 0).ok) now.notify(now.t('jobs.firedAway', { job: label, name: row.pendingBy ?? '?' }), 'error');
        } else {
          const g = Number(row.pending.slice(6));
          if (sb.jobs.get(job)?.grades[String(g)] && now.setJob(job, g, { force: true }).ok) {
            now.notify(now.t(g > row.grade ? 'jobs.promotedAway' : 'jobs.movedAway', { job: label, grade: gradeLabel(now, job, g), name: row.pendingBy ?? '?' }), g > row.grade ? 'success' : 'info');
          }
        }
      }
      const after = live(p) ?? now;
      await roster.save(after.citizenId, name(after), after.data.job.name, after.data.job.grade);
    },

    /** The boss's whole team: in town first, then the staff book. Nobody twice. */
    async team(boss: SpellBoxPlayer, everyone: SpellBoxPlayer[] = sb.getPlayers()): Promise<StaffMember[]> {
      const job = boss.data.job.name;
      // One look at who's in town (every player handed across costs a copy), then the book for the rest.
      const here = everyone.filter((p) => p.data.job.name === job);
      const online = new Set(everyone.map((p) => p.citizenId));
      const book = (await roster.staff(job)).filter((r) => !online.has(r.citizenId));
      const mine = boss.data.job.grade;
      const members: StaffMember[] = [
        ...here.map((p) => ({
          citizenId: p.citizenId, name: name(p), grade: p.data.job.grade, gradeLabel: gradeName(boss, p), onDuty: p.data.job.onDuty,
          online: true, lastSeen: null, pending: null, manageable: p.citizenId !== boss.citizenId && p.data.job.grade < mine, self: p.citizenId === boss.citizenId,
        })),
        ...book.map((r) => ({
          citizenId: r.citizenId, name: r.name, grade: r.grade, gradeLabel: gradeLabel(boss, job, r.grade), onDuty: false,
          online: false, lastSeen: r.lastSeen, pending: r.pending, manageable: r.grade < mine, self: false,
        })),
      ];
      return members.sort((a, b) => Number(b.online) - Number(a.online) || b.grade - a.grade || a.name.localeCompare(b.name));
    },

    /** Whether someone has a job offer waiting for their answer. */
    offered: (citizenId: string) => offers.has(citizenId),

    jobName,
    gradeName,
    gradeLabel,
    coins,

    /** Who's in, from the job's point of view. Only characters in play. */
    staff(job: string) {
      return sb.getPlayers().filter((p) => p.data.job.name === job);
    },
  };
  return api;
}

export type Management = ReturnType<typeof createManagement>;
