import {
  formatCoins, getLeveling, getSchool, getSpells, GRADE_ORDER, parseCoins,
  type CharInfo, type ExamGrade, type House, type SchoolRecord, type SpellBoxPlayer, type SpellBoxServerApi,
} from '@spellbox/sdk';
import type { AdminStore } from './store.js';

/*
 * Staff editing a character: school year, house, student or graduate, exam results, house points,
 * school roles, spells, level, job and grade, gang, duty, name and details, money and items.
 *
 * These are overrides. A professor's /advanceyear follows the school's rules; staff here can put
 * anyone anywhere (a year 2 into year 6, a graduate back in school, a job they don't qualify for).
 * Every change lands in the staff log, and in the player's history as an E-... edit, so it
 * survives a restart and shows on their card next to their warns and bans.
 */

/** What actions.ts hands over, so the edits are registered the same way as every other action. */
export interface EditKit {
  sb: SpellBoxServerApi;
  store: AdminStore;
  action(name: string, perm: string, run: (actor: EditActor, input: Record<string, unknown>) => Promise<EditResult> | EditResult): void;
  needCharacter(input: Record<string, unknown>): SpellBoxPlayer | EditResult;
  record(actor: EditActor, action: string, target: string | null, detail: string): void;
  label(source: number): string;
}

export interface EditActor { accountId: string; name: string; source?: number; via: 'game' | 'web' | 'console' }
export type EditResult = { ok: true; message: string; data?: unknown } | { ok: false; error: string };

const ok = (message: string, data?: unknown): EditResult => (data === undefined ? { ok: true, message } : { ok: true, message, data });
const no = (error: string): EditResult => ({ ok: false, error });
const isResult = (x: unknown): x is EditResult => typeof x === 'object' && x !== null && 'ok' in x;
const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const HOUSES: House[] = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin', 'Unaffiliated'];
/** sb-school counts classes attended this year under this key (it moves them up a year at 4). */
const YEAR_CLASSES_KEY = 'school:yearClasses';
/** School roles staff are offered first. Any other role id can be typed. */
export const SCHOOL_ROLES = ['prefect', 'head_student', 'quidditch_captain'];
const SPELL = /^[A-Za-z0-9_]{1,64}$/;
const ROLE = /^[a-z0-9_]{1,32}$/;

const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const examName = (kind: string) => (kind === 'owl' ? 'O.W.L.' : 'N.E.W.T.');

/** The lists the staff screens fill their pickers from (only what the viewer may use). */
export function editLists(sb: SpellBoxServerApi, perms: Set<string>) {
  const school = perms.has('admin.school');
  const subjects = school || perms.has('admin.spells') ? sb.subjects.all() : {};
  const lessonSpells = new Set<string>();
  for (const s of Object.values(subjects)) for (const l of s.lessons ?? []) if (l.grantsSpell) lessonSpells.add(l.grantsSpell);
  return {
    gangs: perms.has('admin.jobs')
      ? Object.entries(sb.gangs.all()).map(([name, d]) => ({ name, label: d.label, grades: Object.entries(d.grades ?? {}).map(([g, v]) => ({ grade: Number(g), label: (v as { label?: string }).label ?? g })) }))
      : [],
    subjects: school ? Object.entries(subjects).map(([id, s]) => ({ id, label: s.label })).sort((a, b) => a.label.localeCompare(b.label)) : [],
    spells: perms.has('admin.spells') ? [...lessonSpells].sort() : [],
    schoolRoles: school ? SCHOOL_ROLES : [],
    defaultJob: sb.jobs.default,
    defaultGang: sb.gangs.default,
    features: { school: !!getSchool(), spells: !!getSpells(), leveling: !!getLeveling() },
  };
}

/** The character half of a player's card: everything staff can edit, as plain data. */
export function characterDetails(sb: SpellBoxServerApi, p: SpellBoxPlayer) {
  const d = p.data;
  const lv = (() => { try { return getLeveling()?.get(p) ?? null; } catch { return null; } })();
  const spells = (() => { try { return getSpells()?.list(p) ?? null; } catch { return null; } })();
  return {
    name: fullName(p), firstName: d.charinfo.firstName, lastName: d.charinfo.lastName, citizenId: p.citizenId,
    stage: d.stage, house: d.school?.house ?? 'Unaffiliated', year: d.school?.year ?? null,
    birthdate: d.charinfo.birthdate, nationality: d.charinfo.nationality, gender: d.charinfo.gender,
    job: d.job ? { name: d.job.name, label: d.job.label, grade: d.job.grade, gradeLabel: d.job.gradeLabel, onDuty: d.job.onDuty, isBoss: d.job.isBoss } : null,
    gang: d.gang ? { name: d.gang.name, label: d.gang.label, grade: d.gang.grade, gradeLabel: d.gang.gradeLabel } : null,
    money: Object.fromEntries(Object.entries(d.money).map(([k, v]) => [k, formatCoins(v as number)])),
    school: {
      owls: { ...(d.school?.owls ?? {}) }, newts: { ...(d.school?.newts ?? {}) }, housePoints: d.school?.housePoints ?? 0,
      roles: [...(d.school?.roles ?? [])], enrolled: [...(d.school?.enrolled ?? [])], graduatedAt: d.school?.graduatedAt ?? null,
    },
    level: lv ? { level: lv.level, xp: lv.xp, title: lv.title, maxLevel: lv.maxLevel } : null,
    spells,
  };
}

export function registerCharacterActions(k: EditKit): void {
  const { sb, store, action, needCharacter, record, label } = k;

  /** Writes the change down twice: the live staff log, and the player's history (E-...). */
  async function edited(actor: EditActor, p: SpellBoxPlayer, verb: string, summary: string) {
    record(actor, verb, label(p.source), summary);
    const q = fresh(p);
    await store.add({
      kind: 'edit', accountId: q.data.accountId, targetName: fullName(q), citizenId: p.citizenId, ids: [],
      reason: summary.slice(0, 500), authorId: actor.accountId, authorName: actor.name, expiresAt: null,
    });
  }
  /**
   * A player handed over from sb-core is a copy: its `data` is how they were when we got them. After
   * a change, read them again.
   */
  const fresh = (p: SpellBoxPlayer): SpellBoxPlayer => sb.getPlayer(p.source) ?? p;
  const tell = (p: SpellBoxPlayer, key: string, vars?: Record<string, string | number>) => p.notify(p.t(key, vars), 'info');
  const houseIn = (p: SpellBoxPlayer, h: string) => p.t(`core.house.${h}`);

  /** The core subjects for a year, plus anything they already take that's still taught then. */
  const enrolmentFor = (s: SchoolRecord, year: number): string[] => {
    const subjects = sb.subjects.all();
    const keep = s.enrolled.filter((id) => subjects[id]?.years.includes(year));
    for (const [id, def] of Object.entries(subjects)) if (def.core && def.years.includes(year) && !keep.includes(id)) keep.push(id);
    return keep;
  };

  /* ---------------- who they are ---------------- */

  action('charinfo', 'admin.character', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const change: Partial<CharInfo> = {};
    if (input.firstName !== undefined && clean(input.firstName, 40)) change.firstName = clean(input.firstName, 40);
    if (input.lastName !== undefined && clean(input.lastName, 40)) change.lastName = clean(input.lastName, 40);
    if (input.birthdate !== undefined && clean(input.birthdate, 10)) change.birthdate = clean(input.birthdate, 10);
    if (input.nationality !== undefined && clean(input.nationality, 40)) change.nationality = clean(input.nationality, 40);
    if (input.gender === 'male' || input.gender === 'female') change.gender = input.gender;
    const before = { ...p.data.charinfo };
    const r = p.setInfo(change);
    if (!r.ok) return no(r.reason);
    const after = fresh(p).data.charinfo;
    const parts: string[] = [];
    if (`${before.firstName} ${before.lastName}` !== `${after.firstName} ${after.lastName}`) parts.push(`name ${before.firstName} ${before.lastName} → ${after.firstName} ${after.lastName}`);
    if (before.birthdate !== after.birthdate) parts.push(`birthdate ${before.birthdate} → ${after.birthdate}`);
    if (before.nationality !== after.nationality) parts.push(`nationality ${before.nationality} → ${after.nationality}`);
    if (before.gender !== after.gender) parts.push(`${before.gender === 'female' ? 'witch' : 'wizard'} → ${after.gender === 'female' ? 'witch' : 'wizard'}`);
    if (!parts.length) return no('Nothing changed.');
    await edited(actor, p, 'changed the details of', parts.join(', '));
    if (before.firstName !== after.firstName || before.lastName !== after.lastName) tell(p, 'admin.edit.name', { name: `${after.firstName} ${after.lastName}` });
    else tell(p, 'admin.edit.details');
    return ok(`Updated ${label(p.source)}: ${parts.join(', ')}.`);
  });

  action('charselect', 'admin.character', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const who = label(p.source);
    const source = p.source;
    await sb.characters.logout(source);
    sb.push(source, 'sb-admin:notice', { kind: 'info', text: sb.i18n.t(source, 'admin.edit.charselect'), seconds: 8 });
    record(actor, 'sent to character select', who, '');
    return ok(`Sent ${who} back to character select.`);
  });

  /* ---------------- school ---------------- */

  action('year', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const year = Math.round(Number(input.year));
    if (!Number.isInteger(year) || year < 1 || year > 7) return no('The year is 1 to 7.');
    const was = p.data.school.year;
    if (was === year) return no(`${label(p.source)} is already in year ${year}.`);
    const student = p.data.stage === 'student';
    p.updateSchool((s) => ({ ...s, year, enrolled: student ? enrolmentFor(s, year) : s.enrolled }));
    if (student) {
      p.metadata.set(YEAR_CLASSES_KEY, 0);
      if (year > was) sb.emit('player:yearAdvanced', p, year);
    }
    await edited(actor, p, 'set the school year of', `year ${was} → ${year}`);
    tell(p, student ? 'admin.edit.year' : 'admin.edit.record', { year });
    return ok(`${label(p.source)} is now ${student ? 'in' : 'recorded as leaving after'} year ${year}.`);
  });

  action('house', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const house = HOUSES.find((h) => h.toLowerCase() === clean(input.house, 16).toLowerCase());
    if (!house) return no(`Pick one of: ${HOUSES.join(', ')}.`);
    const was = p.data.school.house;
    if (was === house) return no(`${label(p.source)} is already ${house}.`);
    const school = getSchool();
    if (school && house !== 'Unaffiliated') {
      const r = school.sort(p, house, true);
      if (!r.ok) return no(r.reason);
    } else p.setHouse(house);
    await edited(actor, p, 'changed the house of', `${was} → ${house}`);
    tell(p, house === 'Unaffiliated' ? 'admin.edit.unsorted' : 'admin.edit.house', { house: houseIn(p, house) });
    return ok(`${label(p.source)} is now ${house === 'Unaffiliated' ? 'unsorted' : `in ${house}`}.`);
  });

  action('stage', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const stage = input.stage === 'student' || input.stage === 'graduate' ? input.stage : null;
    if (!stage) return no('Student or graduate?');
    if (p.data.stage === stage) return no(`${label(p.source)} is already a ${stage}.`);
    if (stage === 'graduate') {
      p.updateSchool((s) => ({ ...s, enrolled: [], roles: [], graduatedAt: new Date().toISOString() }));
      p.setStage('graduate');
      sb.emit('player:graduated', p);
    } else {
      p.updateSchool((s) => {
        const year = Math.min(7, Math.max(1, s.year || 1));
        return { ...s, year, graduatedAt: null, enrolled: enrolmentFor(s, year) };
      });
      p.metadata.set(YEAR_CLASSES_KEY, 0);
      p.setStage('student');
    }
    const year = fresh(p).data.school.year;
    await edited(actor, p, stage === 'graduate' ? 'graduated' : 'sent back to Hogwarts', stage === 'graduate' ? 'student → graduate' : `graduate → student, year ${year}`);
    tell(p, stage === 'graduate' ? 'admin.edit.graduate' : 'admin.edit.student', { year });
    return ok(stage === 'graduate' ? `${label(p.source)} has left Hogwarts.` : `${label(p.source)} is back at Hogwarts, year ${year}.`);
  });

  action('exam', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const kind = input.kind === 'owl' || input.kind === 'newt' ? input.kind : null;
    if (!kind) return no('O.W.L. or N.E.W.T.?');
    const subject = clean(input.subject, 64);
    const results = kind === 'owl' ? p.data.school.owls : p.data.school.newts;
    if (!sb.subjects.get(subject) && !(subject in results)) return no(`No subject called ${subject || '?'}.`);
    const raw = clean(input.grade, 8).toUpperCase();
    const clear = raw === '' || raw === 'NONE' || raw === '-';
    const grade = clear ? null : (GRADE_ORDER as readonly string[]).includes(raw) ? raw as ExamGrade : undefined;
    if (grade === undefined) return no('Grades are O, E, A, P, D or T (or none to clear it).');
    const was = results[subject] ?? null;
    if (was === grade) return no('That is already their result.');
    p.updateSchool((s) => {
      const list = { ...(kind === 'owl' ? s.owls : s.newts) };
      if (grade) list[subject] = grade; else delete list[subject];
      return kind === 'owl' ? { ...s, owls: list } : { ...s, newts: list };
    });
    if (grade) sb.emit('player:examRecorded', p, kind, subject, grade);
    const subjectLabel = sb.subjects.get(subject)?.label ?? subject;
    await edited(actor, p, `set a ${examName(kind)} result for`, `${examName(kind)} ${subjectLabel}: ${was ?? 'none'} → ${grade ?? 'none'}`);
    tell(p, 'admin.edit.record');
    return ok(`${examName(kind)} ${subjectLabel} for ${label(p.source)}: ${grade ?? 'cleared'}.`);
  });

  action('points', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const school = getSchool();
    if (!school) return no('House points need sb-school.');
    const n = Math.round(Number(input.points));
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 1000) return no('Points are a whole number from -1000 to 1000, not 0.');
    const reason = clean(input.reason, 120) || p.t('admin.edit.pointsReason');
    const house = p.data.school.house;
    const r = school.awardPoints(p, n, reason);
    if (!r.ok) return no(r.reason);
    await edited(actor, p, n > 0 ? 'gave house points to' : 'took house points from', `${n > 0 ? '+' : ''}${n} ${house}${input.reason ? `: ${reason}` : ''}`);
    return ok(`${n > 0 ? '+' : ''}${n} to ${house} for ${label(p.source)}.`);
  });

  action('schoolRole', 'admin.school', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const role = clean(input.role, 32).toLowerCase().replace(/[\s-]+/g, '_');
    if (!ROLE.test(role)) return no('School roles look like prefect or head_student.');
    const remove = input.remove === true;
    const has = p.data.school.roles.includes(role);
    if (remove ? !has : has) return no(remove ? `They aren't ${role}.` : `They're already ${role}.`);
    if (!remove && p.data.stage !== 'student') return no('School roles are for students.');
    const school = getSchool();
    if (school) (remove ? school.removeRole : school.addRole)(p, role);
    else p.updateSchool((s) => ({ ...s, roles: remove ? s.roles.filter((r) => r !== role) : [...s.roles, role] }));
    await edited(actor, p, remove ? 'took a school role from' : 'gave a school role to', `${remove ? '-' : '+'}${role}`);
    tell(p, 'admin.edit.record');
    return ok(`${remove ? 'Took' : 'Gave'} ${role} ${remove ? 'from' : 'to'} ${label(p.source)}.`);
  });

  /* ---------------- spells and levels ---------------- */

  action('spell', 'admin.spells', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const spells = getSpells();
    if (!spells) return no('Spells need sb-spells.');
    const spell = clean(input.spell, 64);
    if (!SPELL.test(spell)) return no('Spell names look like Lumos or WingardiumLeviosa.');
    const remove = input.remove === true;
    const done = remove ? spells.revoke(p, spell) : spells.grant(p, spell, { lesson: input.lesson === true });
    if (!done) return no(remove ? "They don't know that one." : 'They already know that one.');
    await edited(actor, p, remove ? 'took a spell from' : 'taught a spell to', `${remove ? '-' : '+'}${spell}`);
    return ok(`${remove ? 'Took' : 'Taught'} ${spell} ${remove ? 'from' : 'to'} ${label(p.source)}.`);
  });

  action('level', 'admin.level', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const leveling = getLeveling();
    if (!leveling) return no('Levels need sb-leveling.');
    const before = leveling.get(p);
    const mode = input.mode === 'add' || input.mode === 'take' ? input.mode : 'set';
    const n = Math.round(Number(input.value));
    const why = `admin ${mode} by ${actor.name}`;
    if (mode === 'set') {
      if (!Number.isInteger(n) || n < 1 || n > before.maxLevel) return no(`Levels go from 1 to ${before.maxLevel}.`);
      leveling.setLevel(p, n, why);
    } else {
      if (!Number.isInteger(n) || n <= 0 || n > 10_000_000) return no('XP is a whole number above 0.');
      if (mode === 'add') leveling.addXp(p, n, why, { skipModifiers: true });
      else leveling.removeXp(p, n, why);
    }
    const after = leveling.get(p);
    const summary = mode === 'set' ? `level ${before.level} → ${after.level}` : `${mode === 'add' ? '+' : '-'}${n} XP (level ${before.level} → ${after.level})`;
    await edited(actor, p, mode === 'set' ? 'set the level of' : mode === 'add' ? 'gave XP to' : 'took XP from', summary);
    if (mode !== 'add') tell(p, 'admin.edit.level', { level: after.level });
    return ok(`${label(p.source)}: ${summary}.`);
  });

  /* ---------------- work ---------------- */

  action('job', 'admin.jobs', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const remove = input.remove === true;
    const job = remove ? sb.jobs.default : clean(input.job, 32);
    const grade = remove ? 0 : Math.max(0, Math.round(Number(input.grade ?? 0)) || 0);
    const def = sb.jobs.get(job);
    if (!def) return no(`No job called ${job || '?'}.`);
    if (!def.grades[String(grade)]) return no(`${def.label} has no grade ${grade}. Grades: ${Object.keys(def.grades).join(', ')}.`);
    const was = p.data.job;
    if (was.name === job && was.grade === grade) return no(`${label(p.source)} is already ${was.label}${was.gradeLabel && was.gradeLabel !== was.label ? ` · ${was.gradeLabel}` : ''}.`);
    // Staff override: the job's requirements (N.E.W.T.s, stage, level) don't apply here.
    const r = p.setJob(job, grade, { force: true });
    if (!r.ok) return no(r.reason);
    const now = fresh(p).data.job;
    const name = (j: { label: string; gradeLabel: string }) => `${j.label}${j.gradeLabel && j.gradeLabel !== j.label ? ` · ${j.gradeLabel}` : ''}`;
    await edited(actor, p, remove ? 'removed the job of' : 'set the job of', `${name(was)} → ${name(now)}`);
    tell(p, remove ? 'admin.edit.jobRemoved' : 'admin.edit.job', { job: name(now) });
    return ok(remove ? `${label(p.source)} no longer has a job (${now.label}).` : `${label(p.source)} is now ${name(now)}.`);
  });

  action('duty', 'admin.jobs', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const on = typeof input.on === 'boolean' ? input.on : !p.data.job.onDuty;
    if (p.data.job.onDuty === on) return no(`They're already ${on ? 'on' : 'off'} duty.`);
    p.setDuty(on);
    await edited(actor, p, on ? 'put on duty' : 'took off duty', `${p.data.job.label} ${on ? 'on' : 'off'} duty`);
    return ok(`${label(p.source)} is ${on ? 'on' : 'off'} duty.`);
  });

  action('gang', 'admin.jobs', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const remove = input.remove === true;
    const gang = remove ? sb.gangs.default : clean(input.gang, 32);
    const grade = remove ? 0 : Math.max(0, Math.round(Number(input.grade ?? 0)) || 0);
    const def = sb.gangs.get(gang);
    if (!def) return no(`No group called ${gang || '?'}.`);
    if (!def.grades[String(grade)]) return no(`${def.label} has no rank ${grade}.`);
    const was = p.data.gang;
    if (was.name === gang && was.grade === grade) return no('That is already their group and rank.');
    const r = p.setGang(gang, grade, { force: true });
    if (!r.ok) return no(r.reason);
    const now = fresh(p).data.gang;
    await edited(actor, p, remove ? 'removed the group of' : 'set the group of', `${was.label} ${was.gradeLabel} → ${now.label} ${now.gradeLabel}`);
    return ok(`${label(p.source)} is now ${now.label} (${now.gradeLabel}).`);
  });

  /* ---------------- money and items ---------------- */

  action('money', 'admin.money', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const account = clean(input.account, 24) || 'purse';
    if (!(account in p.data.money)) return no(`No account called ${account}. They have: ${Object.keys(p.data.money).join(', ')}.`);
    const op = input.op === 'set' ? 'set' : input.op === 'take' || input.take === true ? 'take' : 'give';
    const amount = typeof input.amount === 'number' ? Math.round(input.amount) : parseCoins(String(input.amount ?? ''));
    if (amount === null || !Number.isFinite(amount)) return no('Amounts look like 5g, 12s, 40k or 5g 3s 2k.');
    if (op === 'set' ? amount < 0 : amount === 0) return no(op === 'set' ? "Money can't go below nothing." : 'Amounts look like 5g, 12s, 40k or 5g 3s 2k.');
    const take = op === 'take' || (op === 'give' && amount < 0);
    const abs = Math.abs(amount);
    const was = p.money.get(account);
    const why = `admin ${op === 'set' ? 'set' : take ? 'removal' : 'grant'} by ${actor.name}`;
    const done = op === 'set' ? p.money.set(account, abs, why) : take ? p.money.remove(account, abs, why) : p.money.add(account, abs, why);
    if (!done) return no(take ? "They don't have that much." : "Couldn't change that account.");
    const summary = op === 'set' ? `${account} ${formatCoins(was)} → ${formatCoins(abs)}` : `${take ? '-' : '+'}${formatCoins(abs)} ${account}`;
    await edited(actor, p, op === 'set' ? 'set the money of' : take ? 'took money from' : 'gave money to', summary);
    return ok(op === 'set' ? `Set ${label(p.source)}'s ${account} to ${formatCoins(abs)}.` : `${take ? 'Took' : 'Gave'} ${formatCoins(abs)} ${take ? 'from' : 'to'} ${label(p.source)} (${account}).`);
  });

  action('item', 'admin.items', async (actor, input) => {
    const p = needCharacter(input); if (isResult(p)) return p;
    const item = clean(input.item, 64);
    const count = Math.max(1, Math.min(Math.round(Number(input.count ?? 1)) || 1, 1000));
    if (!sb.items.get(item)) return no(`No item called ${item || '?'}.`);
    const take = input.take === true;
    if (take) {
      const has = p.items.count(item);
      if (has < count) return no(`They only have ${has}x ${item}.`);
      if (!p.items.remove(item, count)) return no("Couldn't take that.");
    } else if (!p.items.add(item, count)) return no("Couldn't give that (full pockets?).");
    await edited(actor, p, take ? 'took items from' : 'gave', `${take ? '-' : '+'}${count}x ${item}`);
    return ok(`${take ? 'Took' : 'Gave'} ${count}x ${item} ${take ? 'from' : 'to'} ${label(p.source)}.`);
  });
}
