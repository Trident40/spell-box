import {
  getThirdEye, GRADE_ORDER, PASSING_GRADES, type ExamGrade, type EyeOption, type House, type Result, type SpellBoxPlayer,
  type SpellBoxSchoolApi, type SpellBoxServerApi, type SpellBoxThirdEyeApi, type SubjectDefinition, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { placesSchema, schoolConfigSchema, sortingSchema, subjectsSchema, type Places, type SchoolConfig, type SortingQuestions } from './config.js';
import { commonRoomOf, defaultPlaces, defaultSchool, defaultSorting, defaultSubjects, SPECIAL_PLACES } from './defaults.js';
import { checkSorting, createSortingQuiz, sortingLabels } from './sorting.js';
import { createClasses, fromNow, GUIDANCE_KEY, type Classes, type SchoolWorld } from './classes.js';
import { locales } from '../locales/index.js';
import { clockText, createDay } from './day.js';
import { createHouseCup, createPointsLog, houseCupMigration, pointsLogMigration, type HouseCup } from './housecup.js';
import { createActions, DETENTION_KEY, type Actions, type Actor, type Detention, type Done } from './actions.js';
import { createPlanner, TERM_POINTS_KEY, YEAR_CLASSES_KEY, type Planner } from './planner.js';
import { createPlaces, fillFromDefaults, type PlacesApi } from './places.js';
import { findGameLocation, HOGWARTS_LOCATIONS } from './hogwarts.js';
import { createTranscripts, transcriptMigration, type Transcripts } from './transcript.js';

export type { SchoolWorld } from './classes.js';

export { DETENTION_KEY } from './actions.js';
export { YEAR_CLASSES_KEY } from './planner.js';
export type { PlannerView } from './planner-view.js';

export const HOUSES: Exclude<House, 'Unaffiliated'>[] = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
/** A reason in this player's language. */
const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(p.t(`school.${key}`, vars));

export interface SchoolOptions {
  resourceDir: string;
  /** Replace config/school.json (tests). */
  config?: unknown;
  random?: () => number;
  /** Replace config/places.json (tests). */
  places?: unknown;
  /** Replace config/sorting.json (tests). */
  sorting?: unknown;
  /** The clock for the timetable (tests). */
  now?: () => Date;
  /** The game: where players stand, the hourglasses, the clock. Left out in tests that don't need it. */
  world?: SchoolWorld;
  /** sb-3rdeye, when the server runs it (tests hand in their own). */
  eye?: () => SpellBoxThirdEyeApi | undefined;
}

export interface School {
  api: SpellBoxSchoolApi;
  config: SchoolConfig;
  /** One round of student pocket money. Normally on a timer. */
  allowance(): void;
  /** Sends timetable reminders that are due. Normally every minute. */
  remind(): void;
  /** One step of the school day: bells, who's in which room, curfew. Normally every few seconds. */
  tick(): void;
  /** The school planner screen. */
  planner: Planner;
  /** Puts the school's options on the 3rd eye. False when sb-3rdeye isn't running. Safe to call again. */
  attachEye(): boolean;
}

/**
 * sb-school: Hogwarts. The Sorting, classes and lessons, O.W.L.s and N.E.W.T.s, house points and the
 * House Cup, moving up a year and graduating. The school record itself lives on the character in
 * sb-core; this resource owns the rules.
 */
/**
 * `"school": "staff"` hands the school to professors in one go: no automatic lessons, years, exams
 * or graduation. `"auto"` leaves the four settings as the owner wrote them.
 */
export function applySchoolPreset(config: SchoolConfig): SchoolConfig {
  if (config.school !== 'staff') return config;
  return {
    ...config,
    day: { ...config.day, autoLessons: false },
    progression: { ...config.progression, mode: 'staff', autoExams: false, autoGraduate: false },
  };
}

export async function register(sb: SpellBoxServerApi, options: SchoolOptions): Promise<School> {
  const log = sb.logger('sb-school');
  const random = options.random ?? Math.random;
  const config = applySchoolPreset(options.config !== undefined
    ? schoolConfigSchema.parse(options.config)
    : loadConfig(options.resourceDir, 'school', schoolConfigSchema, defaultSchool, (m) => log.info(m)));
  if (config.school === 'staff') log.info('school is staff-run ("school": "staff"): classes, years, exams and graduation wait for professors and staff');
  const subjects = loadConfig(options.resourceDir, 'subjects', subjectsSchema, defaultSubjects, (m) => log.info(m)) as Record<string, SubjectDefinition>;
  const placeList: Places = options.places !== undefined
    ? placesSchema.parse(options.places)
    : loadConfig(options.resourceDir, 'places', placesSchema, defaultPlaces, (m) => log.info(m));
  const shippedPlaces = placesSchema.parse(defaultPlaces);
  if (options.places === undefined) {
    const filled = fillFromDefaults(placeList, shippedPlaces);
    if (filled.length) log.info(`using the game's own rooms for ${filled.length} places nobody had set (${filled.join(', ')}).`);
  }
  const places = createPlaces(options.places !== undefined ? null : options.resourceDir, placeList, shippedPlaces);
  const world = options.world;
  const sortingQuestions: SortingQuestions = options.sorting !== undefined
    ? sortingSchema.parse(options.sorting)
    : loadConfig(options.resourceDir, 'sorting', sortingSchema, defaultSorting, (m) => log.info(m));

  sb.i18n.register('sb-school', locales);
  sb.i18n.registerLabels(schoolLabels(subjects, placeList));
  sb.i18n.registerLabels(sortingLabels(sortingQuestions));
  const problems = checkSubjects(subjects, sb);
  if (config.sorting === 'quiz') problems.push(...checkSorting(sortingQuestions, HOUSES));
  for (const e of config.timetable) {
    if (!subjects[e.subject]) problems.push(`school.json timetable has "${e.subject}" on ${e.day}, which is not in subjects.json.`);
  }
  if (problems.length) throw new Error(`config problems:\n  - ${problems.join('\n  - ')}`);
  for (const [id, s] of Object.entries(subjects)) sb.subjects.register(id, s);
  const unplaced = [...Object.keys(subjects), ...SPECIAL_PLACES].filter((id) => !places.known(id));
  if (unplaced.length) log.info(`no position yet for ${unplaced.length} places (${unplaced.join(', ')}). Stand in each and type /place set <id> to turn on routes and auto-attendance there.`);

  /* ---- house points table ---- */
  const db = sb.database.db;
  await sb.database.migrate('school', {
    '0001_house_points': {
      async up(d) {
        await d.schema.createTable('sb_house_points')
          .addColumn('house', 'varchar(32)', (c: any) => c.primaryKey())
          .addColumn('points', 'integer', (c: any) => c.notNull().defaultTo(0))
          .execute();
        for (const house of HOUSES) await d.insertInto('sb_house_points').values({ house, points: 0 }).execute();
      },
    },
    '0002_house_cup': houseCupMigration,
    '0003_attendance': {
      async up(d) {
        await d.schema.createTable('sb_attendance')
          .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
          .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
          .addColumn('subject', 'varchar(64)', (c: any) => c.notNull())
          .addColumn('lesson', 'varchar(64)')
          .addColumn('late', 'integer', (c: any) => c.notNull().defaultTo(0))
          .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
          .execute();
        await d.schema.createIndex('sb_attendance_citizen').on('sb_attendance').column('citizen_id').execute();
      },
    },
    '0004_transcripts': transcriptMigration,
    '0005_points_log': pointsLogMigration,
  });

  /* ---- the hourglasses in the Reception Hall follow our points ---- */
  const standings: Record<string, number> = Object.fromEntries(HOUSES.map((h) => [h, 0]));
  for (const r of await db.selectFrom('sb_house_points').selectAll().execute() as { house: string; points: number }[]) standings[r.house] = Number(r.points);
  const syncHourglasses = () => {
    if (!world || !config.hourglasses.enabled) return;
    try { world.setHourglasses({ ...standings }); } catch (e) { log.warn(`couldn't set the hourglasses: ${(e as Error).message}`); }
  };
  syncHourglasses();

  /*
   * Points land in memory (and on the hourglasses) at once; the database gets one write per house
   * a moment later. A class of forty being dismissed is then a handful of writes, not forty, and
   * the hourglasses turn once.
   */
  const unsaved = new Map<string, number>();
  let written: Promise<void> = Promise.resolve();
  let writeQueued = false;
  let turnQueued = false;
  const savePoints = () => {
    if (!turnQueued) {
      turnQueued = true;
      queueMicrotask(() => { turnQueued = false; syncHourglasses(); });
    }
    if (writeQueued) return;
    writeQueued = true;
    // Chained, so writes land in order and anyone waiting on `written` sees every one of them.
    written = written.then(() => new Promise<void>((r) => setImmediate(r))).then(async () => {
      writeQueued = false;
      const batch = [...unsaved].filter(([, n]) => n !== 0);
      unsaved.clear();
      await Promise.all(batch.map(([house, n]) => db.updateTable('sb_house_points')
        .set((eb: any) => ({ points: eb('points', '+', n) })).where('house', '=', house).execute()
        .catch((e: unknown) => log.error('house points write failed', e))));
    });
  };

  /* ---- new characters ---- */
  sb.characters.setOption('sorting', config.sorting);
  sb.characters.setOption('allowMatureStudents', config.allowMatureStudents);

  /* ---- the Sorting Hat's questions ---- */
  const quiz = createSortingQuiz({
    questions: sortingQuestions,
    ask: config.sortingQuiz.questions,
    shuffle: config.sortingQuiz.shuffle,
    houses: HOUSES,
    random,
    text: (source, key, configured) => sb.i18n.label(source, key, configured),
  });
  if (config.sorting === 'quiz') {
    // The creator asks for the questions, then hands the answers back; these are the names it calls.
    sb.characters.setOption('sortingQuiz', { ask: 'sb-school:sorting:quiz', answer: 'sb-school:sorting:answer' });
    sb.callbacks.registerPreLogin('sb-school:sorting:quiz', (source) => quiz.paper(source), { perSecond: 2 });
    sb.callbacks.registerPreLogin('sb-school:sorting:answer', (source, input) => {
      const r = quiz.answer(source, input);
      return r.ok ? r : { ok: false, reason: sb.i18n.t(source, `school.sorting.${r.reason}`) };
    }, { perSecond: 2 });
    // The verdict stands until their character is really made: a refusal further along (another
    // resource's hook, the save) mustn't cost them the house they were just told.
    sb.on('character:created', (source) => quiz.forget(source));
    sb.on('account:disconnected', (source) => quiz.forget(source));
  }

  sb.characters.onCreate((draft, input, source) => {
    if (input.matureStudent) {
      if (!config.allowMatureStudents) return sb.i18n.t(sb.i18n.default, 'school.noMatureStudents');
      draft.stage = 'graduate';
      draft.school.year = 7;
      draft.school.graduatedAt = new Date().toISOString();
    }
    if (config.sorting === 'random') draft.school.house = HOUSES[Math.floor(random() * HOUSES.length)]!;
    // Made without sitting the questions (through chat, say): the Hat makes up its own mind.
    if (config.sorting === 'quiz') draft.school.house = quiz.called(source) ?? HOUSES[Math.floor(random() * HOUSES.length)]!;
    if (config.sorting === 'choice' && input.house && input.house !== 'Unaffiliated') draft.school.house = input.house;
    if (draft.stage === 'student') {
      draft.school.enrolled = Object.entries(subjects).filter(([, s]) => s.core && s.years.includes(draft.school.year)).map(([id]) => id);
    }
    return draft; // we're handed a copy, so hand it back
  });

  /* ---- the rules ---- */
  const subject = (id: string) => subjects[id];
  const subj = (p: SpellBoxPlayer, id: string) => sb.i18n.label(p.source, `school.subject.${id}`, subjects[id]?.label ?? id);
  const lessonName = (p: SpellBoxPlayer, id: string, l: { id: string; label: string }) => sb.i18n.label(p.source, `school.lesson.${id}.${l.id}`, l.label);
  const houseName = (p: SpellBoxPlayer, h: string) => p.t(`core.house.${h}`);

  const api: SpellBoxSchoolApi = {
    sort(player, house, force = false) {
      if (!HOUSES.includes(house)) return no(player, 'api.pickHouse');
      if (player.data.school.house !== 'Unaffiliated' && !force) return no(player, 'api.alreadySorted');
      player.setHouse(house);
      sb.emit('player:sorted', player, house);
      return { ok: true };
    },

    enroll(player, id) {
      const def = subject(id);
      const d = player.data;
      if (!def) return no(player, 'api.noSubject', { id });
      if (d.stage !== 'student') return no(player, 'api.studentsEnrol');
      if (!def.years.includes(d.school.year)) return no(player, 'api.notTaughtYear', { subject: subj(player, id), year: d.school.year });
      if (d.school.enrolled.includes(id)) return no(player, 'api.alreadyTaking', { subject: subj(player, id) });
      player.updateSchool((s) => { s.enrolled.push(id); return s; });
      return { ok: true };
    },

    passLesson(player, id, lessonId, opts = {}) {
      const def = subject(id);
      const lesson = def?.lessons.find((l) => l.id === lessonId);
      const d = player.data;
      if (!def || !lesson) return no(player, 'api.unknownLesson', { lesson: `${id}/${lessonId}` });
      if (d.stage !== 'student') return no(player, 'api.studentsLessons');
      if (!d.school.enrolled.includes(id)) return no(player, 'api.notEnrolled', { subject: subj(player, id) });
      if (lesson.year > d.school.year) return no(player, 'api.lessonYear', { lesson: lessonName(player, id, lesson), year: lesson.year });
      if (d.school.lessonsPassed[id]?.includes(lessonId)) return no(player, 'api.lessonPassed', { lesson: lessonName(player, id, lesson) });
      player.updateSchool((s) => { (s.lessonsPassed[id] ??= []).push(lessonId); return s; });
      // sb-spells listens for this and teaches the lesson's spell.
      sb.emit('player:lessonPassed', player, id, lessonId, opts.practised === true);
      return { ok: true };
    },

    recordExam(player, kind, id, grade) {
      if (!subject(id)) return no(player, 'api.noSubject', { id });
      if (player.data.stage !== 'student') return no(player, 'api.examsAtHogwarts');
      const year = kind === 'owl' ? 5 : 7;
      if (player.data.school.year !== year) return no(player, kind === 'owl' ? 'api.owlYear' : 'api.newtYear', { year });
      player.updateSchool((s) => { (kind === 'owl' ? s.owls : s.newts)[id] = grade; return s; });
      sb.emit('player:examRecorded', player, kind, id, grade);
      return { ok: true };
    },

    awardPoints(player, points, reason) {
      const house = player.data.school.house;
      if (!Number.isInteger(points) || points === 0) return no(player, 'api.pointsWhole');
      if (player.data.stage !== 'student') return no(player, 'api.pointsStudents');
      if (house === 'Unaffiliated') return no(player, 'api.notSorted');
      player.updateSchool((s) => { s.housePoints += points; return s; });
      standings[house] = (standings[house] ?? 0) + points;
      unsaved.set(house, (unsaved.get(house) ?? 0) + points);
      savePoints();
      // What they've earned this term, for their own line on the House Cup page.
      const mine = player.metadata.get<{ term: string; points: number }>(TERM_POINTS_KEY);
      player.metadata.set(TERM_POINTS_KEY, { term, points: (mine && mine.term === term ? mine.points : 0) + points });
      pointsLog.add(house, player.citizenId, `${player.data.charinfo.firstName} ${player.data.charinfo.lastName}`, points, reason);
      planner.refreshAll();
      player.notify(player.t(points > 0 ? 'school.points.awarded' : 'school.points.taken', { count: Math.abs(points), house: houseName(player, house), reason }), points > 0 ? 'success' : 'error');
      return { ok: true };
    },

    advanceYear(player) {
      const d = player.data;
      if (d.stage !== 'student') return no(player, 'api.studentsAdvance');
      if (d.school.year >= 7) return no(player, 'api.lastYear');
      const year = d.school.year + 1;
      player.updateSchool((s) => {
        s.year = year;
        s.enrolled = s.enrolled.filter((id) => subject(id)?.years.includes(year));
        for (const [id, def] of Object.entries(subjects)) if (def.core && def.years.includes(year) && !s.enrolled.includes(id)) s.enrolled.push(id);
        return s;
      });
      player.metadata.set(YEAR_CLASSES_KEY, 0);
      sb.emit('player:yearAdvanced', player, year);
      return { ok: true, year };
    },

    graduate(player) {
      const d = player.data;
      if (d.stage !== 'student') return no(player, 'api.alreadyGraduated');
      const rules = config.graduation;
      if (d.school.year < rules.minYear) return no(player, 'api.graduateYear', { year: rules.minYear });
      const passes = Object.values(d.school.newts).filter((g) => PASSING_GRADES.includes(g)).length;
      if (passes < rules.minNewtPasses) return no(player, 'api.graduateNewts', { count: rules.minNewtPasses, passes });
      player.updateSchool((s) => { s.enrolled = []; s.roles = []; s.graduatedAt = new Date().toISOString(); return s; });
      player.setStage('graduate');
      sb.emit('player:graduated', player);
      return { ok: true };
    },

    addRole(player, role) {
      if (!player.data.school.roles.includes(role)) player.updateSchool((s) => { s.roles.push(role); return s; });
    },
    removeRole(player, role) {
      if (player.data.school.roles.includes(role)) player.updateSchool((s) => { s.roles = s.roles.filter((r) => r !== role); return s; });
    },

    async housePoints() {
      // The running totals are kept in memory (they drive the hourglasses); let any pending write land first.
      await written;
      return { ...standings };
    },

    isPrefect(player) {
      return player.data.stage === 'student' && player.data.school.roles.some((r) => config.prefects.roles.includes(r));
    },

    classes: {
      start: (teacher, id, lesson) => classes.start(teacher, id, lesson),
      attend: (player, id) => { const r = classes.attend(player, id); return r.ok ? { ok: true } : r; },
      end: (id, pass = false) => classes.end(id, pass),
      running: () => classes.sessions().map((c) => ({ subject: c.subject, ...(c.lesson ? { lesson: c.lesson } : {}), teacher: c.teacher, attendees: c.seats.size, kind: c.kind })),
    },

    timetable: (year) => classes.upcoming(year).map((e) => ({ day: e.day, time: e.time, subject: e.subject, room: e.room, at: e.at.toISOString() })),

    day() {
      const slot = schoolDay.at(now().getTime());
      return { kind: slot.kind, gameTime: clockText(slot.gameMinute), endsAt: new Date(slot.end).toISOString(), enabled: config.day.enabled };
    },
    nextClass(player) {
      const n = classes.nextClass(player);
      return n ? { subject: n.subject, label: n.label, place: n.place, at: new Date(n.start).toISOString(), now: n.now } : null;
    },
    guide(player, place) {
      if (place !== 'next') return classes.guide.to(player, place, places.label(place));
      const n = classes.nextClass(player);
      return n ? classes.guide.to(player, n.place, n.label) : no(player, 'api.nothingOn');
    },
    clearGuide: (player) => classes.guide.clear(player),
    practise(player, which) { const r = classes.learning.practise(player, which); return r.ok ? { ok: true } : r; },
    places: {
      get: (id) => { const p = places.get(id); return p ? { label: p.label, position: p.position ? { ...p.position } : null, radius: p.radius, region: p.region } : undefined; },
      isIn: (player, id) => places.inside(id, world?.where(player.source) ?? null),
    },
    transcript: (citizenId) => transcripts.get(citizenId),

    houseCup: {
      end: (by) => cup.end(by),
      history: (limit) => cup.history(limit),
    },

    /* ---- the school planner (0.2.37) ---- */
    planner: {
      open: (player, tab) => planner.open(player, tab ?? 'timetable'),
    },
    pointsLog: (limit) => pointsLog.recent(limit),
  };

  const now = options.now ?? (() => new Date());
  const schoolDay = createDay(config.day, subjects);
  const classes = createClasses({
    sb, school: api, config, subjects, places, day: schoolDay, world, now,
    record(player, subject, lesson, late) {
      db.insertInto('sb_attendance').values({ citizen_id: player.citizenId, subject, lesson, late: late ? 1 : 0, at: now().toISOString() }).execute()
        .then(() => transcripts.save(player))
        .catch((e: unknown) => log.error('attendance write failed', e));
      // Let the lesson (and its practice) land first, then see if the year is done.
      setTimeout(() => { try { progress(player); } catch (e) { log.error('year progression failed', e); } }, 0);
    },
  });
  const transcripts = createTranscripts(sb, subjects, now);
  const pointsLog = createPointsLog(sb, now);
  await pointsLog.load();
  const cup = createHouseCup(sb, () => api.housePoints(), (winners) => {
    for (const h of HOUSES) standings[h] = 0;
    // A new term: the list of awards starts again, and so does everyone's own tally.
    term = now().toISOString();
    pointsLog.clear().catch((e: unknown) => log.error('clearing the house points log failed', e));
    syncHourglasses();
    if (world && winners.length === 1) { try { world.setBanners(winners[0]!); } catch { /* not in this build */ } }
  });

  /** Which term of the House Cup this is: when the last one ended. */
  let term = (await cup.history(1))[0]?.endedAt ?? '';
  const actions = createActions({ sb, school: api, config, subjects, classes, places, world });
  const planner = createPlanner({ sb, school: api, config, subjects, classes, day: schoolDay, cup, places, actions, pointsLog, term: () => term, now });

  // The game's own awards (quests, the single-player classes) don't count unless the server says so.
  if (config.hourglasses.enabled) world?.onGameAward((source, house, delta) => {
    if (config.hourglasses.gameAwards !== 'count') return;
    const p = sb.getPlayer(source);
    if (p && p.data.school.house.toLowerCase() === house.toLowerCase() && Math.abs(delta) <= config.maxPointsPerAward) api.awardPoints(p, delta, p.t('school.points.earnedInCastle'));
  });

  // The client reports how the wand lesson went.
  sb.callbacks.register('sb-school:practiced', (player, input: { token?: unknown; status?: unknown }) => classes.learning.result(player, input ?? {}), { perSecond: 4 });

  /* ---- moving through the years ---- */

  /** An exam grade from the share of a subject's lessons (up to that year) the student has mastered. */
  const grade = (player: SpellBoxPlayer, subjectId: string, upToYear: number): ExamGrade => {
    const lessons = subjects[subjectId]?.lessons.filter((l) => l.year <= upToYear) ?? [];
    if (!lessons.length) return 'A';
    const passed = player.data.school.lessonsPassed[subjectId] ?? [];
    const share = lessons.filter((l) => passed.includes(l.id)).length / lessons.length;
    return share >= 0.9 ? 'O' : share >= 0.7 ? 'E' : share >= 0.5 ? 'A' : share >= 0.3 ? 'P' : share >= 0.1 ? 'D' : 'T';
  };

  /** Sits a student's O.W.L.s (year 5) or N.E.W.T.s (year 7) in every subject they take. Keeps any grade a professor already set. */
  const sitExams = (player: SpellBoxPlayer, kind: 'owl' | 'newt') => {
    const done = kind === 'owl' ? player.data.school.owls : player.data.school.newts;
    const results: string[] = [];
    for (const id of player.data.school.enrolled) {
      if (done[id]) continue;
      const g = grade(player, id, kind === 'owl' ? 5 : 7);
      if (api.recordExam(player, kind, id, g).ok) results.push(`${subj(player, id)} ${g}`);
    }
    if (results.length) player.notify(player.t(kind === 'owl' ? 'school.exams.owlResults' : 'school.exams.newtResults', { results: results.join(', ') }), 'success');
  };

  const progress = (player: SpellBoxPlayer) => {
    const d = player.data;
    if (d.stage !== 'student') return;
    const count = (player.metadata.get<number>(YEAR_CLASSES_KEY) ?? 0) + 1;
    player.metadata.set(YEAR_CLASSES_KEY, count);
    const rules = config.progression;
    if (rules.mode !== 'auto') return;
    if (count < rules.classesPerYear) {
      player.notify(player.t('school.progress.classCount', { count, total: rules.classesPerYear, year: d.school.year }), 'info');
      return;
    }
    const year = d.school.year;
    if (rules.autoExams && year === 5) sitExams(player, 'owl');
    if (year < 7) {
      const r = api.advanceYear(player);
      if (r.ok) player.notify(player.t('school.progress.endOfYear', { year, next: r.year }), 'success');
      return;
    }
    if (rules.autoExams) sitExams(player, 'newt');
    if (!rules.autoGraduate) return;
    const r = api.graduate(player);
    if (r.ok) player.notify(`🎓 ${player.t('school.progress.graduated')}`, 'success');
    else player.notify(r.reason, 'error');
  };

  /* ---- pocket money ---- */
  const allowance = () => {
    if (config.studentAllowance <= 0) return;
    for (const p of sb.getPlayers()) {
      if (p.data.stage === 'student') p.money.add('purse', config.studentAllowance, p.t('school.pocketMoney'));
    }
  };
  sb.every(config.allowanceMinutes * 60_000, allowance);
  sb.every(60_000, () => classes.remind());
  const tick = () => {
    try { classes.tick(); } catch (e) { log.error('school day tick failed', e); }
    try { planner.tick(); } catch (e) { log.error('school planner tick failed', e); }
  };
  sb.every(5_000, tick);
  tick();

  // Students get told what's next when they arrive, and pointed there if it's on now.
  // Left school: the school day comes off their HUD.
  sb.on('player:stageChanged', (player) => classes.hud(player));
  sb.on('player:loaded', (player) => {
    planner.hello(player);
    classes.hud(player);
    if (player.data.stage !== 'student') return;
    const next = classes.nextClass(player);
    if (!next) return;
    const where = sb.i18n.label(player.source, `school.place.${next.place}`, places.label(next.place));
    player.notify(next.now ? player.t('school.next.onNow', { label: next.label, place: where }) : player.t('school.next.upcoming', { label: next.label, when: fromNow(player, next.start - now().getTime()), place: where }), 'info');
    if (next.now && player.metadata.get(GUIDANCE_KEY) !== false && config.guidance.auto && places.known(next.place)) classes.guide.to(player, next.place, next.label);
  });

  registerCommands(sb, api, config, subjects, classes, cup, places, transcripts, world, now, actions, planner);
  const attachEye = eyeOptions(sb, options.eye ?? (() => getThirdEye()), actions, planner, log);
  log.info(`Hogwarts is open: ${Object.keys(subjects).length} subjects, sorting is ${config.sorting === 'quiz' ? `quiz (${Math.min(config.sortingQuiz.questions || sortingQuestions.length, sortingQuestions.length)} of ${sortingQuestions.length} questions)` : config.sorting}, school day ${config.day.enabled ? `on (${schoolDay.classesPerCycle} classes a day, ${schoolDay.sections.length} sections)` : 'off'}`);
  return { api, config, allowance, remind: () => classes.remind(), tick, planner, attachEye };
}

/** The names in our config that we ship translations for (they stay translated until a server owner renames them). */
function schoolLabels(subjects: Record<string, SubjectDefinition>, placeList: Places): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, s] of Object.entries(subjects)) {
    out[`school.subject.${id}`] = s.label;
    for (const l of s.lessons) {
      out[`school.lesson.${id}.${l.id}`] = l.label;
      (l.theory ?? []).forEach((line, i) => { out[`school.lesson.${id}.${l.id}.theory.${i}`] = line; });
    }
  }
  for (const [id, pl] of Object.entries(placeList)) out[`school.place.${id}`] = pl.label;
  return out;
}

/** Lesson ids must be unique and taught in their year; job exam requirements must name real subjects. */
function checkSubjects(subjects: Record<string, SubjectDefinition>, sb: SpellBoxServerApi): string[] {
  const problems: string[] = [];
  for (const [id, subject] of Object.entries(subjects)) {
    const seen = new Set<string>();
    for (const l of subject.lessons) {
      if (seen.has(l.id)) problems.push(`subjects.json "${id}" has the lesson id "${l.id}" twice.`);
      seen.add(l.id);
      if (!subject.years.includes(l.year)) problems.push(`subjects.json "${id}" lesson "${l.id}" is in year ${l.year}, but the subject isn't taught that year.`);
    }
  }
  // One spell, one subject: a spell is taught where it belongs, not wherever.
  const taughtBy = new Map<string, string>();
  for (const [id, subject] of Object.entries(subjects)) {
    for (const l of subject.lessons) {
      if (!l.grantsSpell) continue;
      const other = taughtBy.get(l.grantsSpell.toLowerCase());
      if (other) problems.push(`subjects.json teaches ${l.grantsSpell} in both ${other} and ${id}/${l.id}. Pick the one subject it belongs to.`);
      else taughtBy.set(l.grantsSpell.toLowerCase(), `${id}/${l.id}`);
    }
  }
  for (const [name, job] of Object.entries(sb.jobs.all())) {
    for (const s of [...Object.keys(job.requires?.newts ?? {}), ...Object.keys(job.requires?.owls ?? {})]) {
      if (!subjects[s]) problems.push(`sb-core jobs.json "${name}" requires an exam in "${s}", which is not in subjects.json.`);
    }
  }
  return problems;
}

function registerCommands(sb: SpellBoxServerApi, school: SpellBoxSchoolApi, config: SchoolConfig, subjects: Record<string, SubjectDefinition>, classes: Classes, cup: HouseCup, places: PlacesApi, transcripts: Transcripts, world: SchoolWorld | undefined, now: () => Date, actions: Actions, planner: Planner): void {
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const house = (s: string | undefined) => HOUSES.find((h) => h.toLowerCase() === s?.toLowerCase());
  const report = (source: number, r: Result, okMsg: string) => say(source, r.ok ? okMsg : r.reason);
  /* Players read their own language. Staff-only tools answer in English, but what their target sees is translated. */
  const tx = (source: number, key: string, vars?: TranslationVars) => sb.i18n.t(source, `school.${key}`, vars);
  const subj = (source: number, id: string) => sb.i18n.label(source, `school.subject.${id}`, subjects[id]?.label ?? id);
  const room = (source: number, id: string) => sb.i18n.label(source, `school.place.${id}`, places.label(id));
  const houseIn = (source: number, h: string) => sb.i18n.t(source, `core.house.${h}`);
  /** "4 minutes", "1 hour 20 minutes" in the player's language. */
  const duration = (source: number, ms: number) => {
    const m = Math.max(1, Math.round(ms / 60_000));
    const h = Math.floor(m / 60);
    const mins = sb.i18n.t(source, 'core.time.minutes', { count: m % 60 });
    return h ? (m % 60 ? `${sb.i18n.t(source, 'core.time.hours', { count: h })} ${mins}` : sb.i18n.t(source, 'core.time.hours', { count: h })) : mins;
  };
  const standingsLine = (source: number, pts: Record<string, number>) => Object.entries(pts).sort((a, b) => b[1] - a[1]).map(([h, n]) => `${houseIn(source, h)} ${n}`).join(' | ');
  const target = (source: number, id: string | undefined): SpellBoxPlayer | undefined => {
    const p = sb.findPlayer(id);
    if (!p) say(source, tx(source, 'cmd.nobody', { id: id ?? '?' }));
    return p;
  };
  const actor = (source: number, player?: SpellBoxPlayer): Actor => ({ source, player });
  /** Says how a shared action went. */
  const tell = (source: number, r: Done) => say(source, r.ok ? r.message : r.reason);
  /** Info commands open the planner on the right page for players who have it; everyone else reads chat. */
  const screen = async (p: SpellBoxPlayer | undefined, tab: string) => !!p && planner.open(p, tab);

  /* ---- everyone ---- */

  sb.commands.register('housepoints', { help: 'school.help.housepoints', preLogin: true }, async (p, _a, source) => {
    if (await screen(p, 'cup')) return;
    const pts = await school.housePoints();
    say(source, standingsLine(source, pts));
  });

  /* ---- students ---- */

  sb.commands.register('school', { help: 'school.help.school' }, async (p, args, source) => {
    // /school [timetable|cup|record|staff]: the planner. Without the screen, students get their record in chat.
    if (await screen(p, args[0]?.toLowerCase() ?? 'timetable')) return;
    if (p!.data.stage !== 'student') return say(source, sb.i18n.t(source, 'core.commands.studentsOnly'));
    const s = p!.data.school;
    say(source, tx(source, 'record.summary', { house: s.house === 'Unaffiliated' ? tx(source, 'record.unsorted') : houseIn(source, s.house), year: s.year, points: s.housePoints }));
    say(source, tx(source, 'record.classes', { classes: s.enrolled.map((id) => subj(source, id)).join(', ') || tx(source, 'record.none') }));
    const owls = Object.entries(s.owls).map(([id, g]) => `${subj(source, id)} ${g}`).join(', ');
    if (owls) say(source, tx(source, 'record.owls', { grades: owls }));
    if (s.roles.length) say(source, tx(source, 'record.roles', { roles: s.roles.join(', ') }));
    const detention = p!.metadata.get<Detention>(DETENTION_KEY);
    if (detention) say(source, tx(source, 'record.detention', { reason: detention.reason }));
    const waiting = classes.learning.waiting(p!);
    if (waiting.length) say(source, tx(source, 'record.toPractise', { spells: waiting.map(([s, id]) => subjects[s]?.lessons.find((l) => l.id === id)?.grantsSpell ?? id).join(', ') }));
    if (config.progression.mode === 'auto') {
      say(source, tx(source, 'progress.classCount', { count: Math.min(p!.metadata.get<number>(YEAR_CLASSES_KEY) ?? 0, config.progression.classesPerYear), total: config.progression.classesPerYear, year: s.year }));
    }
    // Counted by the database rather than fetching every class they ever sat.
    const [row] = await sb.database.db.selectFrom('sb_attendance')
      .select((eb: any) => [eb.fn.countAll().as('n'), eb.fn.sum('late').as('late')])
      .where('citizen_id', '=', p!.citizenId).execute() as { n: number | string; late: number | string | null }[];
    const count = Number(row?.n ?? 0);
    const late = Number(row?.late ?? 0);
    if (count) say(source, late ? tx(source, 'record.attendedLate', { count, late }) : tx(source, 'record.attended', { count }));
  });

  sb.commands.register('sort', { help: 'school.help.sort', studentsOnly: true }, (p, args, source) => {
    if (config.sorting !== 'choice') return say(source, tx(source, config.sorting === 'staff' ? 'sort.byStaff' : 'sort.decided'));
    const h = house(args[0]);
    if (!h) return say(source, tx(source, 'sort.pickOne', { houses: HOUSES.join(', ') }));
    report(source, school.sort(p!, h), tx(source, 'sort.spoken', { house: houseIn(source, h) }));
  });

  sb.commands.register('leaveschool', { help: 'school.help.leaveschool', studentsOnly: true }, async (p, args, source) => {
    const from = config.progression.leaveFromYear;
    if (!from) return say(source, tx(source, 'leave.never'));
    if (p!.data.school.year < from) return say(source, tx(source, 'leave.tooEarly', { from, year: p!.data.school.year }));
    if (args[0] !== 'confirm') return say(source, tx(source, 'leave.confirm'));
    p!.updateSchool((s) => { s.enrolled = []; s.roles = []; s.graduatedAt = new Date().toISOString(); return s; });
    p!.setStage('graduate');
    sb.emit('player:graduated', p!);
    p!.notify(tx(source, 'leave.done'), 'success');
  });

  sb.commands.register('subjects', { help: 'school.help.subjects', studentsOnly: true }, async (p, _a, source) => {
    if (await screen(p, 'record')) return;
    const year = p!.data.school.year;
    for (const [id, s] of Object.entries(subjects)) {
      if (s.years.includes(year)) say(source, `${id}: ${subj(source, id)}${s.core ? ` ${tx(source, 'subjects.core')}` : ''}${p!.data.school.enrolled.includes(id) ? ` - ${tx(source, 'subjects.enrolled')}` : ''}`);
    }
  });

  sb.commands.register('enroll', { help: 'school.help.enroll', studentsOnly: true }, (p, args, source) => {
    report(source, school.enroll(p!, args[0] ?? ''), tx(source, 'enroll.done', { subject: subj(source, args[0] ?? '') }));
  });

  /* ---- staff ---- */

  sb.commands.register('points', { help: '/points <id> <+/-n> <reason>', permission: 'school.points' }, async (p, args, source) => {
    // On its own: the House Cup page (or the standings in chat).
    if (!args.length) {
      if (await screen(p, 'cup')) return;
      return say(source, standingsLine(source, await school.housePoints()));
    }
    const t = target(source, args[0]);
    if (!t) return;
    tell(source, actions.staffPoints(actor(source, p), t, Number(args[1]), args.slice(2).join(' ')));
  });

  sb.commands.register('sortplayer', { help: '/sortplayer <id> <house>', permission: 'school.teach' }, (_p, args, source) => {
    const t = target(source, args[0]);
    const h = house(args[1]);
    if (!t) return;
    if (!h) return say(source, `Pick one of: ${HOUSES.join(', ')}`);
    report(source, school.sort(t, h, true), `Sorted into ${h}.`);
    t.notify(t.t('school.sort.spoken', { house: t.t(`core.house.${h}`) }), 'success');
  });

  sb.commands.register('passlesson', { help: '/passlesson <id> <subject> <lesson>', permission: 'school.teach' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    tell(source, actions.passLesson(actor(source), t, args[1] ?? '', args[2] ?? ''));
  });

  sb.commands.register('exam', { help: '/exam <id> owl|newt <subject> <O|E|A|P|D|T>', permission: 'school.exam' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const kind = args[1] === 'owl' || args[1] === 'newt' ? args[1] : undefined;
    const grade = args[3]?.toUpperCase() as ExamGrade | undefined;
    if (!kind || !grade || !GRADE_ORDER.includes(grade)) return say(source, 'Usage: /exam <id> owl|newt <subject> <O|E|A|P|D|T>');
    report(source, school.recordExam(t, kind, args[2] ?? '', grade), 'Result recorded.');
  });

  sb.commands.register('advanceyear', { help: '/advanceyear <id>', permission: 'school.teach' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const r = school.advanceYear(t);
    say(source, r.ok ? `Now in year ${r.year}.` : r.reason);
    if (r.ok) t.notify(t.t('school.progress.nowYear', { year: r.year }), 'success');
  });

  sb.commands.register('graduate', { help: '/graduate <id>', permission: 'school.teach' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const r = school.graduate(t);
    report(source, r, `${t.data.charinfo.firstName} has graduated.`);
    if (r.ok) t.notify(t.t('school.progress.congratulations'), 'success');
  });

  sb.commands.register('schoolrole', { help: '/schoolrole <id> add|remove <role>', permission: 'school.teach' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t || !args[2]) return say(source, 'Usage: /schoolrole <id> add|remove <role>');
    if (args[1] === 'add') school.addRole(t, args[2]); else school.removeRole(t, args[2]);
    say(source, 'Done.');
  });

  /* ---- classes & timetable ---- */

  sb.commands.register('timetable', { help: 'school.help.timetable' }, async (p, _a, source) => {
    if (await screen(p, 'timetable')) return;
    const d = p!.data;
    const day = school.day();
    if (day.enabled) say(source, tx(source, 'timetable.now', { time: day.gameTime, what: tx(source, `timetable.kind.${day.kind}`), left: duration(source, Date.parse(day.endsAt) - now().getTime()) }));
    if (d.stage === 'student') {
      const section = classes.sectionOf(p!);
      say(source, tx(source, 'timetable.section', { section: classes.sectionName(p!, section) }));
      for (const line of classes.schedule(p!)) say(source, line.text);
    }
    const extra = d.stage === 'student'
      ? classes.upcoming(d.school.year).filter((e) => d.school.enrolled.includes(e.subject))
      : classes.upcoming();
    for (const e of extra.slice(0, 3)) say(source, tx(source, 'timetable.special', { what: classes.describe(p!, e) }));
    const running = classes.sessions().filter((c) => c.kind === 'live');
    if (running.length) say(source, tx(source, 'timetable.teaching', { classes: running.map((c) => tx(source, 'class.withTeacher', { subject: subj(source, c.subject), teacher: c.teacherName ? tx(source, 'class.professor', { name: c.teacherName }) : c.teacher })).join(', ') }));
  });

  sb.commands.register('nextclass', { help: 'school.help.nextclass', studentsOnly: true }, (p, args, source) => {
    const arg = args[0]?.toLowerCase();
    if (arg === 'off') return tell(source, actions.guidance(p!, false));
    if (arg === 'on') tell(source, actions.guidance(p!, true));
    if (arg && arg !== 'on') return tell(source, actions.route(p!, arg));
    const next = classes.nextClass(p!);
    if (!next) return say(source, tx(source, 'route.nothing'));
    const when = next.now ? tx(source, 'route.onNow') : fromNow(p!, next.start - now().getTime());
    say(source, tx(source, 'route.next', { label: next.label, when, place: room(source, next.place) }));
    const r = school.guide(p!, next.place);
    if (r.ok) say(source, tx(source, 'route.follow'));
    else say(source, r.reason);
  });

  sb.commands.register('pointme', { help: 'school.help.pointme', studentsOnly: true }, (p, _a, source) => {
    const r = actions.pointMe(p!);
    if (!r.ok) return say(source, r.reason);
    p!.push('sb-school:pointme', { x: r.x, y: r.y, z: r.z, label: r.label });
  });

  sb.commands.register('practice', { help: 'school.help.practice', studentsOnly: true }, (p, args, source) => {
    const r = classes.learning.practise(p!, args[0]);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('study', { help: 'school.help.study', studentsOnly: true }, async (p, args, source) => {
    if (!args[0]) return say(source, tx(source, 'study.usage', { subjects: p!.data.school.enrolled.join(', ') }));
    const r = await classes.learning.read(p!, args[0].toLowerCase());
    say(source, r.ok ? tx(source, 'study.done', { lesson: r.lesson }) : r.reason);
  });

  sb.commands.register('outofbed', { help: 'school.help.outofbed', preLogin: true }, (p, _a, source) => {
    const r = actions.outOfBed(actor(source, p));
    if (!r.ok) return say(source, r.reason);
    const out = r.students;
    if (!out.length) return say(source, tx(source, r.curfew ? 'patrol.allInBed' : 'patrol.notCurfew'));
    say(source, tx(source, 'patrol.outOfBed', { names: out.map((x) => `${x.data.charinfo.firstName} ${x.data.charinfo.lastName} (${houseIn(source, x.data.school.house)}, ${sb.accounts.get(x.source)?.sessionId ?? x.source})`).join(', ') }));
  });

  /* ---- Hogwarts records: for employers and the Auror Office ---- */

  /** Shows a record as a card (sb-ui) and in chat. */
  const showRecord = async (to: number, citizenId: string) => {
    const t = await transcripts.get(citizenId);
    if (!t) return false;
    const card = transcripts.describe(t, (key, vars) => tx(to, key, vars), (id) => subj(to, id), (h) => houseIn(to, h));
    say(to, `📜 ${card.title}: ${card.subtitle}`);
    for (const [k, v] of card.lines) say(to, `${k}: ${v}`);
    const viewer = sb.getPlayer(to);
    viewer?.ui.menu(card.title, [...card.lines.map(([k, v], i) => ({ label: k, description: v, value: String(i) })), { label: tx(to, 'record.close'), value: 'close' }], card.subtitle).catch(() => {});
    return true;
  };

  /** Staff, bosses of any job, and on-duty staff of the reader jobs (Aurors by default). */
  const mayRead = (p: SpellBoxPlayer | undefined, source: number) => {
    if (sb.permissions.has(source, 'school.teach')) return true;
    const job = p?.data.job;
    if (!job || p!.data.stage !== 'graduate') return false;
    return job.isBoss || (config.transcripts.readers.includes(job.name) && job.onDuty);
  };

  sb.commands.register('transcript', { help: 'school.help.transcript', preLogin: true }, async (p, args, source) => {
    // On its own: your own record, on the planner.
    if (!args[0] && await screen(p, 'record')) return;
    if (!mayRead(p, source)) return say(source, tx(source, 'transcript.notAllowed'));
    const who = args[0];
    if (!who) return say(source, tx(source, 'transcript.usage'));
    const target = sb.findPlayer(who);
    const citizenId = target?.citizenId ?? who.toUpperCase();
    if (!(await showRecord(source, citizenId))) return say(source, tx(source, 'transcript.none', { who }));
    if (config.transcripts.notify && p && citizenId !== p.citizenId) {
      const them = sb.getPlayerByCitizenId(citizenId);
      them?.notify(them.t('school.transcript.requested', { who: sb.i18n.label(them.source, `core.job.${p.data.job.name}`, p.data.job.label) }), 'info');
    }
  });

  sb.commands.register('showrecord', { help: 'school.help.showrecord' }, async (p, args, source) => {
    const to = sb.findPlayer(args[0]);
    if (!to) return say(source, tx(source, 'showrecord.usage'));
    await showRecord(to.source, p!.citizenId);
    to.notify(to.t('school.showrecord.received', { name: `${p!.data.charinfo.firstName} ${p!.data.charinfo.lastName}` }), 'info');
    say(source, tx(source, 'showrecord.given', { name: to.data.charinfo.firstName }));
  });

  /* ---- places: where the classrooms are ---- */

  sb.commands.register('place', { help: '/place set <id> [radius] | use <id> <game room> | clear <id> | list | here | rooms', permission: 'school.places', preLogin: true }, (_p, args, source) => {
    const [action, raw, radiusArg] = args;
    const id = raw?.toLowerCase();
    if (action === 'list') {
      for (const [pid, pl] of Object.entries(places.all())) {
        const how = pl.volume ? `the game's room${pl.region ? ` ${pl.region}` : ''}` : `${pl.radius} m${pl.region ? `, ${pl.region}` : ''}`;
        say(source, `${pid}: ${pl.label} ${pl.position ? `(set, ${how})` : '- not set'}`);
      }
      return;
    }
    if (action === 'rooms') {
      const filter = raw?.toLowerCase();
      const ids = Object.keys(HOGWARTS_LOCATIONS).filter((k) => !filter || k.toLowerCase().includes(filter));
      return say(source, ids.length ? `The game's rooms: ${ids.join(', ')}` : `No game room matches "${raw}".`);
    }
    if (action === 'use' && id) {
      if (!places.get(id) && !subjects[id]) return say(source, `There's no place "${id}". Use a subject id, great_hall, library or common_<house> (see /place list).`);
      const found = radiusArg ? findGameLocation(radiusArg) : undefined;
      if (!found) return say(source, `Usage: /place use <id> <game room>, like /place use potions HOG_Class_Potions. /place rooms lists them.`);
      const pl = places.use(id, found[0], found[1], places.get(id)?.label ?? subjects[id]?.label);
      return say(source, `${pl.label} is now the game's ${found[0]}. Saved to config/places.json.`);
    }
    const here = world?.where(source) ?? null;
    if (action === 'here') {
      const inside = Object.keys(places.all()).filter((pid) => places.inside(pid, here));
      return say(source, inside.length ? `You're in: ${inside.map((pid) => places.label(pid)).join(', ')}` : `You're in none of the school's places.${here?.region ? ` The game calls this spot ${here.region}.` : ''}`);
    }
    if (action === 'set' && id) {
      if (!places.get(id) && !subjects[id]) return say(source, `There's no place "${id}". Use a subject id, great_hall, library or common_<house> (see /place list).`);
      if (!here) return say(source, "Can't read your position right now (still loading in?).");
      const radius = radiusArg ? Number(radiusArg) : undefined;
      if (radius !== undefined && (!Number.isFinite(radius) || radius < 1 || radius > 500)) return say(source, 'The radius is in metres, between 1 and 500.');
      const pl = places.set(id, here, radius, places.get(id)?.label ?? subjects[id]?.label);
      return say(source, `${pl.label} is here now (${pl.radius} m around you${pl.region ? `, and anywhere the game calls ${pl.region}` : ''}). Saved to config/places.json.`);
    }
    if (action === 'clear' && id) {
      if (!places.clear(id)) return say(source, `There's no place "${id}".`);
      return say(source, places.known(id) ? `${places.label(id)} is back to the game's own room.` : `${places.label(id)} is no longer set.`);
    }
    say(source, 'Usage: /place set <id> [radius in metres] | /place use <id> <game room> | /place clear <id> | /place list | /place here | /place rooms [filter]');
  });

  sb.commands.register('attend', { help: 'school.help.attend', studentsOnly: true }, (p, args, source) => {
    const r = classes.attend(p!, args[0]);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('class', { help: '/class start <subject> [lesson] | end <subject> [pass] | present <id> <subject> | list', permission: 'school.teach' }, async (p, args, source) => {
    const [action, subject, extra] = args;
    // On its own: the staff page, for those who have the planner.
    if (!action && await screen(p, 'staff')) return;
    if (action === 'start' && subject) return tell(source, actions.startClass(actor(source, p), subject, extra));
    if (action === 'end' && subject) return tell(source, actions.endClass(actor(source, p), subject, extra === 'pass'));
    if (action === 'present' && subject) {
      const t = target(source, subject);
      if (!t) return;
      const which = extra ?? actions.classFor(actor(source, p), t);
      return which ? tell(source, actions.markPresent(actor(source, p), t, which)) : say(source, tx(source, 'attend.noneRunning'));
    }
    if (action === 'list') {
      const running = classes.sessions();
      if (!running.length) return say(source, 'No classes running.');
      for (const c of running) say(source, `${subjects[c.subject]?.label ?? c.subject}${c.lesson ? ` (${c.lesson})` : ''}: ${c.kind === 'auto' ? `self-run for ${c.sections?.join(', ') ?? `year ${c.year}`}` : c.teacher}, ${c.seats.size} attending`);
      return;
    }
    say(source, 'Usage: /class start <subject> [lesson] | /class end <subject> [pass] | /class present <id> [subject] | /class list');
  });

  /* ---- the House Cup ---- */

  sb.commands.register('housecup', { help: 'school.help.housecup', preLogin: true }, async (_p, args, source) => {
    if (args[0] === 'end') {
      if (!sb.permissions.has(source, 'school.housecup')) return say(source, sb.i18n.t(source, 'core.commands.noPermission'));
      const r = await cup.end(`player ${source}`);
      return say(source, `Term over. Winner${r.winners.length > 1 ? 's' : ''}: ${r.winners.join(', ')}. Points are back to zero.`);
    }
    if (await screen(_p, 'cup')) return;
    const pts = await school.housePoints();
    say(source, tx(source, 'cup.thisTerm', { standings: standingsLine(source, pts) }));
    const past = await cup.history(3);
    if (past.length) say(source, tx(source, 'cup.past', { winners: past.map((c) => `${c.winners.map((h) => houseIn(source, h)).join(' & ')} (${c.endedAt.slice(0, 10)})`).join(', ') }));
  });

  /* ---- prefects ---- */

  sb.commands.register('prefect', { help: 'school.help.prefect', studentsOnly: true }, (p, args, source) => {
    if (!school.isPrefect(p!)) return say(source, tx(source, 'prefect.only'));
    const t = target(source, args[0]);
    if (!t) return;
    tell(source, actions.prefectPoints(actor(source, p), t, Number(args[1]), args.slice(2).join(' ')));
  });

  sb.commands.register('detention', { help: 'school.help.detention', preLogin: true }, (p, args, source) => {
    if (args[0] === 'clear') {
      if (!actions.can.teach(actor(source, p))) return say(source, tx(source, 'detention.staffClear'));
      const t = target(source, args[1]);
      if (!t) return;
      return tell(source, actions.clearDetention(actor(source, p), t));
    }
    if (!actions.can.patrol(actor(source, p))) return say(source, tx(source, 'detention.notAllowed'));
    const t = target(source, args[0]);
    if (!t) return;
    tell(source, actions.detention(actor(source, p), t, args.slice(1).join(' ')));
  });
}

/**
 * The school's own options on the 3rd eye, for staff and prefects looking at a student: mark them
 * present, hand out or lift a detention, open them on the staff page. (Giving and taking house
 * points is one of sb-3rdeye's built-in options.) Every pick runs the same action as the command.
 * Returns the function that attaches them: false while sb-3rdeye isn't there.
 */
function eyeOptions(sb: SpellBoxServerApi, eye: () => SpellBoxThirdEyeApi | undefined, actions: Actions, planner: Planner, log: ReturnType<SpellBoxServerApi['logger']>): () => boolean {
  const actor = (p: SpellBoxPlayer): Actor => ({ source: p.source, player: p });
  const student = (t: SpellBoxPlayer | null): t is SpellBoxPlayer => !!t && t.data.stage === 'student';
  const inDetention = (t: SpellBoxPlayer) => !!t.metadata.get<Detention>(DETENTION_KEY);
  const tell = (p: SpellBoxPlayer, r: Done) => p.notify(r.ok ? r.message : r.reason, r.ok ? 'success' : 'error');
  const options: EyeOption[] = [
    { name: 'present', label: 'school.eye.present', icon: 'check', order: 40,
      canInteract: ({ player, target }) => student(target) && actions.can.teach(actor(player)) && !!actions.classFor(actor(player), target),
      onSelect: ({ player, target }) => {
        const subject = target && actions.classFor(actor(player), target);
        if (target && subject) tell(player, actions.markPresent(actor(player), target, subject));
      } },
    { name: 'detention', label: 'school.eye.detention', icon: 'gavel', order: 41,
      canInteract: ({ player, target }) => student(target) && actions.can.patrol(actor(player)) && !inDetention(target),
      onSelect: async ({ player, target }) => {
        if (!target) return;
        const reason = await player.ui.input(player.t('school.eye.detention'), player.t('school.eye.detentionWhy', { name: target.data.charinfo.firstName }));
        if (!reason?.trim()) return;
        const them = sb.getPlayerByCitizenId(target.citizenId);
        if (them) tell(player, actions.detention(actor(player), them, reason));
      } },
    { name: 'liftDetention', label: 'school.eye.liftDetention', icon: 'check', order: 41,
      canInteract: ({ player, target }) => student(target) && actions.can.teach(actor(player)) && inDetention(target),
      onSelect: ({ player, target }) => { if (target) tell(player, actions.clearDetention(actor(player), target)); } },
    { name: 'planner', label: 'school.eye.planner', icon: 'mortarboard', order: 42,
      canInteract: ({ player, target }) => student(target) && actions.can.staff(actor(player)) && planner.hasScreen(player.source),
      onSelect: ({ player, target }) => { if (target) void planner.open(player, 'staff', { student: target.citizenId }); } },
  ];
  return () => {
    try {
      const api = eye();
      if (!api) return false;
      api.addGlobalPlayer(options, { resource: 'sb-school', id: 'sb-school:staff' });
      return true;
    } catch (e) {
      log.warn(`couldn't add the school's options to the 3rd eye: ${(e as Error).message}`);
      return false;
    }
  };
}
