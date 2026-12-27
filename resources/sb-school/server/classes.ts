import type { SpellBoxPlayer, SpellBoxSchoolApi, SpellBoxServerApi, SubjectDefinition, TranslationVars } from '@spellbox/sdk';
import type { SchoolConfig } from './config.js';
import { clockText, type Day, type Slot } from './day.js';
import { commonRoomOf } from './defaults.js';
import type { PlacesApi, Spot } from './places.js';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Lessons studied in theory and waiting for practice, by subject. Character metadata. */
export const STUDIED_KEY = 'school:studied';
/** false when the student switched the automatic route off. */
export const GUIDANCE_KEY = 'school:guidance';

/** What sb-school needs from the game itself. main.ts wires it to ArcaneMP; tests use a fake. */
export interface SchoolWorld {
  where(source: number): Spot | null;
  /** The four hourglasses in the Reception Hall. */
  setHourglasses(points: Record<string, number>): void;
  /** The game tried to award points itself (a quest, a single-player lesson). */
  onGameAward(handler: (source: number, house: string, delta: number) => void): void;
  setClock(minuteOfDay: number, minutesPerSecond: number): void;
  setMeal(meal: string): void;
  setDuelingTable(up: boolean): void;
  setBanners(house: string): void;
}

interface Seat {
  citizenId: string;
  joinedAt: number;
  late: boolean;
  /** Presence samples: how many ticks they were in the room, out of how many since they sat down. */
  inside: number;
  total: number;
  /** The lesson this student is on (in a self-run class everyone works on their own next lesson). */
  lesson?: string;
}

export interface ClassSession {
  id: string;
  subject: string;
  /** auto: the timetable runs it. live: a professor does. */
  kind: 'auto' | 'live';
  /** Sections taking it (auto). Live classes take every student enrolled in the subject. */
  sections: string[] | null;
  /** Years taking it (night classes take a whole year). */
  year?: number;
  /** The lesson a professor is teaching. */
  lesson?: string;
  /** The professor, for the API and the console: "Professor Fig", or "the Charms professor" for a self-run class. */
  teacher: string;
  /** A live class's professor's last name (players see "Professor <name>" in their own language). */
  teacherName?: string;
  teacherSource?: number;
  startedAt: number;
  lessonStart: number;
  endsAt?: number;
  seats: Map<string, Seat>;
  turnedAway: Set<string>;
  beats: number;
}

export type TimetableEntry = SchoolConfig['timetable'][number];

/** The next time this fixed slot comes round after `now`, in the server's local time. */
export function nextOccurrence(entry: TimetableEntry, now: Date): Date {
  const [h, m] = entry.time.split(':').map(Number) as [number, number];
  const at = new Date(now);
  at.setHours(h, m, 0, 0);
  let ahead = (DAYS.indexOf(entry.day) - now.getDay() + 7) % 7;
  if (ahead === 0 && at.getTime() <= now.getTime()) ahead = 7;
  at.setDate(at.getDate() + ahead);
  return at;
}

const forYear = (entry: TimetableEntry, year: number) => !entry.years || entry.years.includes(year);

/** "in 4 min", "in 1 h 20 min", in the player's language. */
export const fromNow = (p: { t(key: string, vars?: TranslationVars): string }, ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return p.t('school.time.now');
  if (m < 60) return p.t('school.time.inMinutes', { m });
  return m % 60 ? p.t('school.time.inHoursMinutes', { h: Math.floor(m / 60), m: m % 60 }) : p.t('school.time.inHours', { h: Math.floor(m / 60) });
};

/** One slot of the school day as one player has it. */
export interface PlanRow {
  key: string;
  kind: 'class' | 'lunch' | 'free' | 'curfew';
  start: number;
  end: number;
  /** When the lesson itself begins (after walking time). The slot's start for anything else. */
  lessonStart: number;
  /** Castle time at the start, in minutes after midnight. */
  gameMinute: number;
  now: boolean;
  /** Their lesson in this slot, or null: a free period, lunch, plain curfew. */
  subject: string | null;
}

export interface NextClass {
  subject: string;
  label: string;
  place: string;
  start: number;
  lessonStart: number;
  /** Already on (the bell has gone). */
  now: boolean;
  live: boolean;
  teacher?: string;
}

/**
 * The school day in motion: self-run lessons in every class slot, professors' live classes, who's
 * in the room, the theory and practice that teach spells, the gold route to the next class, lunch
 * and curfew, and the game's clock to match.
 */
export function createClasses(deps: {
  sb: SpellBoxServerApi;
  school: SpellBoxSchoolApi;
  config: SchoolConfig;
  subjects: Record<string, SubjectDefinition>;
  places: PlacesApi;
  day: Day;
  world?: SchoolWorld;
  now: () => Date;
  record(player: SpellBoxPlayer, subject: string, lesson: string | null, late: boolean): void;
}) {
  const { sb, school, config, subjects, places, day, world } = deps;
  const log = sb.logger('sb-school');
  const sessions = new Map<string, ClassSession>();
  const label = (id: string) => subjects[id]?.label ?? id;
  const fail = (reason: string) => ({ ok: false as const, reason });
  const time = () => deps.now().getTime();
  const lessonOf = (subject: string, id?: string) => (id ? subjects[subject]?.lessons.find((l) => l.id === id) : undefined);

  /* What players read is in their own language. Names from school.json / places.json are
     translated while they still read as shipped (sb.i18n.label). */
  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`school.${key}`, vars);
  const subj = (p: SpellBoxPlayer, id: string) => sb.i18n.label(p.source, `school.subject.${id}`, label(id));
  const lessonName = (p: SpellBoxPlayer, subject: string, id?: string) => {
    const l = lessonOf(subject, id);
    return l ? sb.i18n.label(p.source, `school.lesson.${subject}.${l.id}`, l.label) : undefined;
  };
  const room = (p: SpellBoxPlayer, id: string) => sb.i18n.label(p.source, `school.place.${id}`, places.label(id));
  const teacherOf = (p: SpellBoxPlayer, s: ClassSession) => (s.kind === 'auto'
    ? tr(p, 'class.autoTeacher', { subject: subj(p, s.subject) })
    : s.teacherName ? tr(p, 'class.professor', { name: s.teacherName }) : tr(p, 'class.aProfessor'));

  /* ---------------- where people are, and the route ---------------- */

  /** Where each player is being guided to, by citizen id. */
  const routes = new Map<string, { place: string; why: string }>();
  const where = (p: SpellBoxPlayer) => world?.where(p.source) ?? null;
  const inPlace = (p: SpellBoxPlayer, place: string) => places.inside(place, where(p));
  const wantsRoute = (p: SpellBoxPlayer) => config.guidance.auto && p.metadata.get(GUIDANCE_KEY) !== false;

  const guide = {
    /** Shows the gold route to a place on the map, minimap and compass. */
    to(p: SpellBoxPlayer, place: string, why: string): { ok: true } | { ok: false; reason: string } {
      const spot = places.get(place);
      if (!spot) return fail(tr(p, 'guide.noPlace', { place }));
      if (!spot.position) return fail(tr(p, 'guide.notMarked', { place: room(p, place), id: place }));
      if (inPlace(p, place)) { guide.clear(p); return fail(tr(p, 'guide.alreadyThere', { place: room(p, place) })); }
      routes.set(p.citizenId, { place, why });
      p.push('sb-school:guide', { on: true, key: 'sb-school:target', ...spot.position, label: cap(room(p, place)), route: why, radius: spot.radius });
      return { ok: true };
    },
    clear(p: SpellBoxPlayer) {
      if (routes.delete(p.citizenId)) p.push('sb-school:guide', { on: false });
    },
    target: (p: SpellBoxPlayer) => routes.get(p.citizenId),
    /** Automatic routes respect the student's /nextclass off; quietly skip places nobody has set. */
    auto(p: SpellBoxPlayer, place: string, why: string) {
      if (wantsRoute(p) && places.known(place) && !inPlace(p, place)) guide.to(p, place, why);
    },
  };

  /* ---------------- who's in which class ---------------- */

  const students = () => sb.getPlayers().filter((p) => p.data.stage === 'student');
  const sectionOf = (p: SpellBoxPlayer) => day.sectionOf(p.data.school.house, p.data.school.year);

  /** Is this student meant to be in this class? */
  const belongs = (s: ClassSession, p: SpellBoxPlayer) => {
    const d = p.data.school;
    if (!d.enrolled.includes(s.subject)) return false;
    if (s.sections) return s.sections.includes(sectionOf(p).key);
    if (s.year !== undefined) return d.year === s.year;
    return true;
  };

  /** The session this student should be at right now, if any. */
  const sessionFor = (p: SpellBoxPlayer) => {
    for (const s of sessions.values()) if (belongs(s, p)) return s;
    return undefined;
  };

  /** The next lesson this student hasn't studied or passed in a subject (within their year). */
  const nextLesson = (p: SpellBoxPlayer, subject: string) => {
    const done = new Set([...(p.data.school.lessonsPassed[subject] ?? []), ...(studied(p)[subject] ?? [])]);
    return subjects[subject]?.lessons.find((l) => l.year <= p.data.school.year && !done.has(l.id));
  };

  const studied = (p: SpellBoxPlayer) => p.metadata.get<Record<string, string[]>>(STUDIED_KEY) ?? {};

  /** Takes a student's seat. False if the class is full. */
  const seat = (s: ClassSession, p: SpellBoxPlayer): boolean => {
    if (s.seats.has(p.citizenId)) return true;
    if (config.classes.seats > 0 && s.seats.size >= config.classes.seats) {
      if (!s.turnedAway.has(p.citizenId)) {
        s.turnedAway.add(p.citizenId);
        p.notify(tr(p, 'class.full', { place: cap(room(p, s.subject)), id: s.subject }), 'error');
      }
      return false;
    }
    const at = time();
    const late = at > s.lessonStart + config.classes.lateAfterMinutes * 60_000;
    const lesson = s.kind === 'live' ? s.lesson : nextLesson(p, s.subject)?.id;
    s.seats.set(p.citizenId, { citizenId: p.citizenId, joinedAt: at, late, inside: 0, total: 0, ...(lesson ? { lesson } : {}) });
    guide.clear(p);
    const topic = lessonName(p, s.subject, lesson);
    p.notify(late
      ? (s.kind === 'live' ? tr(p, 'class.lateLive', { subject: subj(p, s.subject), teacher: teacherOf(p, s) }) : tr(p, 'class.late', { subject: subj(p, s.subject) }))
      : (topic ? tr(p, 'class.seatedTopic', { subject: subj(p, s.subject), topic }) : tr(p, 'class.seated', { subject: subj(p, s.subject) })), late ? 'error' : 'info');
    hudLine(p, day.at(at)); // "head to..." becomes "in your seat"
    return true;
  };

  const open = (s: ClassSession) => {
    sessions.set(s.id, s);
    sb.emit('school:classStarted', s.subject, s.lesson ?? null, s.teacherSource ?? 0);
    if (s.kind === 'live') refreshHud(s);
  };
  /** A professor's class started or ended: the students it's for see it on their HUD. */
  const refreshHud = (s: ClassSession) => {
    const slot = day.at(time());
    for (const p of students()) if (belongs(s, p)) hudLine(p, slot);
  };

  /** Dismisses a class: credit for everyone who stayed, then theory studied and practice offered. */
  const finish = (s: ClassSession, pass: boolean) => {
    sessions.delete(s.id);
    if (s.kind === 'live') refreshHud(s);
    const known = places.known(s.subject);
    let present = 0;
    let passed = 0;
    for (const seatRow of s.seats.values()) {
      const p = sb.getPlayerByCitizenId(seatRow.citizenId);
      if (!p || p.data.stage !== 'student') continue;
      // With a classroom set, they have to have actually stayed in it.
      if (known && seatRow.total > 0 && seatRow.inside / seatRow.total < config.classes.minPresence) {
        p.notify(tr(p, 'class.leftEarly', { subject: subj(p, s.subject) }), 'error');
        continue;
      }
      present++;
      const points = seatRow.late ? config.classes.latePoints : config.classes.attendancePoints;
      if (points !== 0) school.awardPoints(p, points, tr(p, seatRow.late ? 'points.lateTo' : 'points.attended', { subject: subj(p, s.subject) }));
      else p.notify(tr(p, 'class.dismissed', { subject: subj(p, s.subject) }));
      deps.record(p, s.subject, seatRow.lesson ?? null, seatRow.late);
      // Self-run classes always teach their lesson; a professor decides with "pass".
      if (seatRow.lesson && (s.kind === 'auto' || pass) && learning.study(p, s.subject, seatRow.lesson, true)) passed++;
    }
    sb.emit('school:classEnded', s.subject, s.lesson ?? null, [...s.seats.keys()]);
    return { present, passed };
  };

  /* ---------------- theory and practice ---------------- */

  const pending = new Map<string, { subject: string; lesson: string; spell: string; token: number; at: number }>();
  const cooldowns = new Map<string, number>();
  const studyCooldowns = new Map<string, number>();
  let token = 0;

  const learning = {
    /**
     * The theory is done. A lesson with a spell then needs practice (unless practice is off); one
     * without is simply passed. Returns true when the lesson moved forward.
     */
    study(p: SpellBoxPlayer, subject: string, lessonId: string, practiseNow: boolean): boolean {
      const lesson = lessonOf(subject, lessonId);
      if (!lesson) return false;
      if (p.data.school.lessonsPassed[subject]?.includes(lessonId)) return false;
      if (!lesson.grantsSpell || !config.learning.practice) return school.passLesson(p, subject, lessonId).ok;
      const list = studied(p);
      if (!list[subject]?.includes(lessonId)) p.metadata.set(STUDIED_KEY, { ...list, [subject]: [...(list[subject] ?? []), lessonId] });
      if (practiseNow) learning.offer(p, subject, lessonId);
      else p.notify(tr(p, 'learn.theoryDone', { lesson: lessonName(p, subject, lessonId)! }), 'info');
      return true;
    },

    /** Lessons studied and waiting for practice: [subject, lesson] pairs. */
    waiting(p: SpellBoxPlayer): [string, string][] {
      return Object.entries(studied(p)).flatMap(([subj, ids]) => ids.filter((id) => !p.data.school.lessonsPassed[subj]?.includes(id)).map((id) => [subj, id] as [string, string]));
    },

    /** Sends the game's wand lesson to the student's screen. */
    offer(p: SpellBoxPlayer, subject: string, lessonId: string) {
      const lesson = lessonOf(subject, lessonId)!;
      const t = ++token;
      pending.set(p.citizenId, { subject, lesson: lessonId, spell: lesson.grantsSpell!, token: t, at: time() });
      p.notify(tr(p, 'learn.practiseNow', { lesson: lessonName(p, subject, lessonId)! }), 'info');
      p.push('sb-school:practice', { token: t, spell: lesson.grantsSpell, label: lessonName(p, subject, lessonId) });
    },

    /** /practice: try a studied spell again, in its classroom or the library. */
    practise(p: SpellBoxPlayer, which?: string) {
      const waiting = learning.waiting(p);
      if (!waiting.length) return fail(tr(p, 'learn.nothingToPractise'));
      const w = which?.toLowerCase();
      const pick = w ? waiting.find(([subj, id]) => subj === w || id === w || lessonOf(subj, id)!.grantsSpell?.toLowerCase() === w) : waiting[0];
      if (!pick) return fail(tr(p, 'learn.pickOne', { list: waiting.map(([s, id]) => lessonOf(s, id)!.grantsSpell ?? id).join(', ') }));
      const [subject, lessonId] = pick;
      const rooms = [subject, 'library'].filter((id) => places.known(id));
      if (rooms.length && !rooms.some((id) => inPlace(p, id))) return fail(tr(p, 'learn.practiseWhere', { place: room(p, subject), library: room(p, 'library') }));
      const wait = (cooldowns.get(p.citizenId) ?? 0) - time();
      if (wait > 0) return fail(tr(p, 'learn.wandRest', { count: Math.ceil(wait / 1000) }));
      const busy = pending.get(p.citizenId);
      if (busy && time() - busy.at < 180_000) return fail(tr(p, 'learn.alreadyPractising'));
      learning.offer(p, subject, lessonId);
      return { ok: true as const };
    },

    /** The client's report on the wand lesson. */
    async result(p: SpellBoxPlayer, input: { token?: unknown; status?: unknown }) {
      const job = pending.get(p.citizenId);
      if (!job || input.token !== job.token) return false;
      pending.delete(p.citizenId);
      const name = lessonName(p, job.subject, job.lesson)!;
      cooldowns.set(p.citizenId, time() + config.learning.practiceCooldownSeconds * 1000);
      if (input.status === 'unsupported') {
        // The game has no wand lesson for this spell: a moment of practice instead.
        const done = await p.ui.progress(tr(p, 'learn.practising', { lesson: name }), 8000);
        if (!done) { p.notify(tr(p, 'learn.stopped'), 'error'); return false; }
      } else if (input.status !== 'completed') {
        p.notify(tr(p, 'learn.notQuite', { lesson: name }), 'error');
        return false;
      }
      return learning.pass(p, job.subject, job.lesson);
    },

    pass(p: SpellBoxPlayer, subject: string, lessonId: string) {
      const r = school.passLesson(p, subject, lessonId, { practised: true });
      if (!r.ok) return false;
      const list = studied(p);
      if (list[subject]) p.metadata.set(STUDIED_KEY, { ...list, [subject]: list[subject]!.filter((id) => id !== lessonId) });
      p.notify(tr(p, 'learn.mastered', { lesson: lessonName(p, subject, lessonId)! }), 'success');
      return true;
    },

    /** Whether /study would start right now, and on which lesson. Starts nothing. */
    canRead(p: SpellBoxPlayer, subject: string) {
      const def = subjects[subject];
      if (!def) return fail(tr(p, 'noSubject', { subject }));
      if (!p.data.school.enrolled.includes(subject)) return fail(tr(p, 'notTaking', { subject: subj(p, subject) }));
      const lesson = nextLesson(p, subject);
      if (!lesson) return fail(tr(p, 'study.caughtUp', { subject: subj(p, subject) }));
      if (places.known('library') && !inPlace(p, 'library')) return fail(tr(p, 'study.goToLibrary', { library: room(p, 'library') }));
      const wait = (studyCooldowns.get(p.citizenId) ?? 0) - time();
      if (wait > 0) return fail(tr(p, 'study.eyesRest', { when: fromNow(p, wait) }));
      return { ok: true as const, lesson };
    },

    /** /study: catch up on a missed lesson in the library. Slower, and no house points. */
    async read(p: SpellBoxPlayer, subject: string) {
      const check = learning.canRead(p, subject);
      if (!check.ok) return check;
      const lesson = check.lesson;
      studyCooldowns.set(p.citizenId, time() + config.learning.studyCooldownMinutes * 60_000);
      const name = lessonName(p, subject, lesson.id)!;
      const done = await p.ui.progress(tr(p, 'study.reading', { lesson: name }), config.learning.studyMinutes * 60_000);
      if (!done) { studyCooldowns.delete(p.citizenId); return fail(tr(p, 'study.putDown')); }
      if (places.known('library') && !inPlace(p, 'library')) return fail(tr(p, 'study.wandered'));
      learning.study(p, subject, lesson.id, false);
      return { ok: true as const, lesson: name };
    },
  };

  /* ---------------- the day ticking along ---------------- */

  let lastSlot = '';
  let lastBlock = -1;
  let tableUp: boolean | null = null;
  const outOfBed = new Set<string>();
  const curfewFined = new Set<string>();
  /** Students let out of a night class: time to walk back before they count as out of bed. */
  const walkingHome = new Map<string, number>();

  /** Names the class for a route and a toast: "Charms", or "Charms with Professor Fig". */
  const why = (p: SpellBoxPlayer, s: ClassSession) => (s.kind === 'live' ? tr(p, 'class.withTeacher', { subject: subj(p, s.subject), teacher: teacherOf(p, s) }) : subj(p, s.subject));

  /* ---- the HUD: what's on for each student, and the castle clock for everyone ---- */

  /** "Next: Potions at 10:15" (castle time) for a student between lessons, or null when nothing is coming. */
  const nextUp = (p: SpellBoxPlayer) => {
    const n = nextClass(p);
    if (!n || n.now) return null;
    return tr(p, 'hud.nextUp', { subject: n.label, time: clockText(day.at(n.start).gameMinute) });
  };

  /**
   * The HUD line for a student this slot: their lesson, lunch, a free period or curfew. In a lesson
   * it says where to go until they're seated, then what's being taught; between lessons it says
   * what's next, so the card always answers "where should I be?".
   */
  const hudLine = (p: SpellBoxPlayer, slot: Slot) => {
    if (!config.day.enabled) return;
    const at = time();
    const s = sessionFor(p);
    const left = (end: number) => Math.max(0, end - at);
    if (s) {
      const seated = s.seats.get(p.citizenId);
      const teacher = s.kind === 'live' ? ` · ${teacherOf(p, s)}` : '';
      const detail = seated
        ? tr(p, 'hud.inSeat', { lesson: lessonName(p, s.subject, seated.lesson) ?? cap(room(p, s.subject)) })
        : tr(p, 'hud.goTo', { place: cap(room(p, s.subject)) });
      p.push('hud:track', { key: 'sb-school:day', title: subj(p, s.subject), detail: `${detail}${teacher}`, icon: seated ? 'book' : 'pin', startsInMs: Math.max(0, s.lessonStart - at), ...(s.endsAt !== undefined ? { endsInMs: left(s.endsAt) } : {}) });
      return;
    }
    const next = slot.kind === 'class' || slot.kind === 'free' ? nextUp(p) : null;
    const line = {
      class: { title: tr(p, 'hud.free'), detail: next ?? tr(p, 'hud.freeDetail'), icon: 'bell' },
      lunch: { title: tr(p, 'hud.lunch'), detail: cap(room(p, 'great_hall')), icon: 'goblet' },
      free: { title: tr(p, 'hud.freeTime'), detail: next ?? tr(p, 'hud.freeTimeDetail'), icon: 'star' },
      curfew: { title: tr(p, 'hud.curfew'), detail: tr(p, 'hud.curfewDetail'), icon: 'moon' },
    }[slot.kind];
    p.push('hud:track', { key: 'sb-school:day', ...line, endsInMs: left(slot.end) });
  };
  const hudClock = (p: SpellBoxPlayer, slot: Slot) => {
    if (config.day.enabled && config.day.syncGameClock) p.push('hud:clock', { minute: slot.gameMinute, perSecond: slot.minutesPerSecond });
  };
  /** A player just arrived: their HUD gets the clock, and students get what's on. */
  const hudHello = (p: SpellBoxPlayer) => {
    const slot = day.at(time());
    hudClock(p, slot);
    if (p.data.stage === 'student') hudLine(p, slot);
    else p.push('hud:track', { key: 'sb-school:day', off: true });
  };

  const bell = (slot: Slot) => {
    // A new slot: whatever was on is over.
    for (const s of [...sessions.values()]) if (s.kind === 'auto') finish(s, false);
    outOfBed.clear();
    walkingHome.clear();
    if (slot.kind !== 'curfew') curfewFined.clear();

    if (slot.kind === 'class' && config.day.autoLessons) {
      const plan = day.plan(slot.classId!);
      const bySubject = new Map<string, string[]>();
      for (const [section, subject] of plan) bySubject.set(subject, [...(bySubject.get(subject) ?? []), section]);
      for (const [subject, sections] of bySubject) {
        open({ id: `${slot.key}:${subject}`, subject, kind: 'auto', sections, teacher: `the ${label(subject)} professor`, startedAt: slot.start, lessonStart: slot.lessonStart!, endsAt: slot.end, seats: new Map(), turnedAway: new Set(), beats: 0 });
      }
    }
    if (slot.kind === 'curfew' && config.day.autoLessons) {
      const night = day.nightPlan(slot.cycle);
      const end = Math.min(slot.end, slot.start + config.day.classMinutes * 60_000);
      if (night) open({ id: `${slot.key}:${night.subject}`, subject: night.subject, kind: 'auto', sections: null, year: night.year, teacher: `the ${label(night.subject)} professor`, startedAt: slot.start, lessonStart: slot.start + config.day.walkMinutes * 60_000, endsAt: end, seats: new Map(), turnedAway: new Set(), beats: 0 });
    }

    const mins = Math.round((slot.end - slot.start) / 60_000);
    for (const p of students()) {
      const s = sessionFor(p);
      if (s) {
        p.notify(slot.kind === 'curfew'
          ? `🌙 ${tr(p, 'bell.nightClass', { class: why(p, s), place: room(p, s.subject) })}`
          : `🔔 ${tr(p, 'bell.class', { class: why(p, s), place: room(p, s.subject), minutes: config.day.walkMinutes })}`, 'info');
        guide.auto(p, s.subject, why(p, s));
        continue;
      }
      if (slot.kind === 'class') { guide.clear(p); p.notify(`🔔 ${tr(p, 'bell.free')}`, 'info'); }
      if (slot.kind === 'lunch') { p.notify(`🍽️ ${tr(p, 'bell.lunch', { place: room(p, 'great_hall'), minutes: mins })}`, 'info'); guide.auto(p, 'great_hall', tr(p, 'hud.lunch')); }
      if (slot.kind === 'free') { guide.clear(p); p.notify(tr(p, 'bell.freeTime', { minutes: mins }), 'info'); }
      if (slot.kind === 'curfew') {
        const common = commonRoomOf(p.data.school.house);
        p.notify(`🌙 ${tr(p, 'bell.curfew', { place: places.known(common) ? room(p, common) : tr(p, 'bell.yourCommonRoom') })}`, 'info');
        guide.auto(p, common, tr(p, 'hud.curfew'));
      }
    }
    for (const p of sb.getPlayers()) hudHello(p);
  };

  /** Points the game's clock and the Great Hall at this block of the day. */
  const syncWorld = (slot: Slot, force: boolean) => {
    if (!world || !config.day.syncGameClock) return;
    if (!force && slot.block === lastBlock) return;
    lastBlock = slot.block;
    try {
      world.setClock(slot.gameMinute, slot.minutesPerSecond);
      if (slot.meal) world.setMeal(slot.meal);
    } catch (e) { log.warn(`couldn't set the game clock: ${(e as Error).message}`); }
  };

  /**
   * A self-run class that ends before the bell. Its students see the new state on their HUD, and
   * after the night class they get a few minutes (the curfew grace) to walk back to bed, with the
   * route home, rather than being out of bed the moment the professor stops talking.
   */
  const dismissEarly = (s: ClassSession, slot: Slot, at: number) => {
    const theirs = students().filter((p) => belongs(s, p));
    finish(s, false);
    const night = config.day.enabled && slot.kind === 'curfew' && s.year !== undefined;
    for (const p of theirs) {
      if (night) {
        const common = commonRoomOf(p.data.school.house);
        walkingHome.set(p.citizenId, at + Math.max(1, config.curfew.graceMinutes) * 60_000);
        if (places.known(common)) {
          p.notify(`🌙 ${tr(p, 'curfew.afterNightClass', { place: room(p, common) })}`, 'info');
          guide.auto(p, common, tr(p, 'hud.curfew'));
        }
      }
      hudLine(p, slot);
    }
  };

  const tick = () => {
    const at = time();
    const slot = day.at(at);
    if (config.day.enabled && slot.key !== lastSlot) {
      const first = lastSlot === '';
      lastSlot = slot.key;
      bell(slot); // starting up mid-slot still opens that slot's classes
      syncWorld(slot, first);
    } else if (config.day.enabled) syncWorld(slot, false);

    // Self-run classes that have run their time (the night class, or a weekly-only setup).
    for (const s of sessions.values()) if (s.endsAt !== undefined && at >= s.endsAt) dismissEarly(s, slot, at);

    const curfewOn = config.day.enabled && slot.kind === 'curfew' && at >= slot.start + config.curfew.graceMinutes * 60_000;
    for (const p of students()) {
      const r = routes.get(p.citizenId);
      const s = sessionFor(p);
      // Nowhere to be and nobody checking: no need to ask the game where they are.
      if (!r && !s && !curfewOn) continue;
      const pos = where(p);
      // Arrived where the route was going.
      if (r && places.inside(r.place, pos)) {
        guide.clear(p);
        p.notify(tr(p, 'guide.arrived', { place: room(p, r.place) }), 'success');
      }
      if (s) {
        const seated = s.seats.get(p.citizenId);
        if (!seated) { if (places.inside(s.subject, pos)) seat(s, p); }
        else if (at >= s.lessonStart) { seated.total++; if (!places.known(s.subject) || places.inside(s.subject, pos)) seated.inside++; }
      }
      // Curfew: out of bed is anywhere but your common room (or the night class you're in).
      if (curfewOn) {
        const common = commonRoomOf(p.data.school.house);
        const excused = !!s || (walkingHome.get(p.citizenId) ?? 0) > at; // at (or just out of) the night class
        if (places.known(common) && pos && !excused && !places.inside(common, pos)) {
          if (!outOfBed.has(p.citizenId)) p.notify(tr(p, 'curfew.outOfBed'), 'error');
          outOfBed.add(p.citizenId);
          if (config.curfew.autoPoints > 0 && !curfewFined.has(p.citizenId)) {
            curfewFined.add(p.citizenId);
            school.awardPoints(p, -config.curfew.autoPoints, tr(p, 'points.outOfBed'));
          }
        } else outOfBed.delete(p.citizenId);
      }
    }

    // Anyone else being shown the way (a graduate sent to the library by another resource).
    for (const [citizenId, r] of routes) {
      const p = sb.getPlayerByCitizenId(citizenId);
      if (!p || p.data.stage === 'student') continue;
      if (places.inside(r.place, where(p))) {
        guide.clear(p);
        p.notify(tr(p, 'guide.arrived', { place: room(p, r.place) }), 'success');
      }
    }

    // The professor's lines, spread through the lesson, to everyone seated.
    for (const s of sessions.values()) {
      if (s.kind !== 'auto' || s.endsAt === undefined || at < s.lessonStart) continue;
      const beats = 3;
      const due = Math.min(beats, Math.floor(((at - s.lessonStart) / (s.endsAt - s.lessonStart)) * beats) + 1);
      for (; s.beats < due; s.beats++) {
        for (const seatRow of s.seats.values()) {
          const p = sb.getPlayerByCitizenId(seatRow.citizenId);
          if (!p) continue;
          const l = lessonOf(s.subject, seatRow.lesson);
          const said = l?.theory?.[s.beats];
          const line = said !== undefined
            ? sb.i18n.label(p.source, `school.lesson.${s.subject}.${l!.id}.theory.${s.beats}`, said)
            : s.beats === 0 ? tr(p, 'class.today', { lesson: lessonName(p, s.subject, seatRow.lesson) ?? tr(p, 'class.revision') }) : undefined;
          if (line) p.notify(`📜 ${line}`, 'info');
        }
      }
    }

    // The duelling table comes up for Defence lessons that teach a spell.
    if (world && config.day.duelingTable) {
      let up = false;
      for (const s of sessions.values()) {
        if (s.subject !== 'defence') continue;
        for (const x of s.seats.values()) if (lessonOf('defence', x.lesson)?.grantsSpell) { up = true; break; }
        if (up) break;
      }
      if (up !== tableUp) { tableUp = up; try { world.setDuelingTable(up); } catch { /* not in this build */ } }
    }
  };

  /* ---------------- what's next, for a student ---------------- */

  const nextClass = (p: SpellBoxPlayer): NextClass | null => {
    const d = p.data.school;
    const live = sessionFor(p);
    if (live && !live.seats.has(p.citizenId)) {
      return { subject: live.subject, label: why(p, live), place: live.subject, start: live.startedAt, lessonStart: live.lessonStart, now: true, live: live.kind === 'live', teacher: teacherOf(p, live) };
    }
    const found: NextClass[] = [];
    if (config.day.enabled && config.day.autoLessons) {
      const section = sectionOf(p);
      for (const slot of day.upcoming(time(), 48)) {
        if (slot.kind === 'class') {
          const subject = day.plan(slot.classId!).get(section.key);
          if (subject && d.enrolled.includes(subject) && !(live && live.subject === subject && slot.start <= time())) {
            found.push({ subject, label: subj(p, subject), place: subject, start: slot.start, lessonStart: slot.lessonStart!, now: slot.start <= time(), live: false });
            break;
          }
        }
        if (slot.kind === 'curfew') {
          const night = day.nightPlan(slot.cycle);
          if (night && night.year === d.year && d.enrolled.includes(night.subject) && slot.start > time()) {
            found.push({ subject: night.subject, label: subj(p, night.subject), place: night.subject, start: slot.start, lessonStart: slot.start + config.day.walkMinutes * 60_000, now: false, live: false });
            break;
          }
        }
      }
    }
    const fixed = upcoming(d.year).find((e) => d.enrolled.includes(e.subject));
    if (fixed) found.push({ subject: fixed.subject, label: subj(p, fixed.subject), place: fixed.subject, start: fixed.at.getTime(), lessonStart: fixed.at.getTime(), now: false, live: false });
    return found.sort((a, b) => a.start - b.start)[0] ?? null;
  };

  /**
   * The coming slots of the school day for one player, the one that's on now first. Plain facts
   * (which subject, when, is it theirs): /timetable words them for chat and the planner draws them.
   * Graduates and staff get the same day with no lessons of their own.
   */
  const plan = (p: SpellBoxPlayer, count = 6): PlanRow[] => {
    const d = p.data.school;
    const out: PlanRow[] = [];
    if (!config.day.enabled) return out;
    const student = p.data.stage === 'student';
    const section = sectionOf(p);
    const at = time();
    for (const slot of day.upcoming(at, 64)) {
      if (out.length >= count) break;
      const row: PlanRow = { key: slot.key, kind: slot.kind, start: slot.start, end: slot.end, lessonStart: slot.lessonStart ?? slot.start, gameMinute: day.at(slot.start).gameMinute, now: slot.start <= at, subject: null };
      if (slot.kind === 'class') {
        const subject = day.plan(slot.classId!).get(section.key);
        if (student && subject && d.enrolled.includes(subject)) row.subject = subject;
      } else if (slot.kind === 'curfew') {
        const night = day.nightPlan(slot.cycle);
        if (student && night && night.year === d.year && d.enrolled.includes(night.subject)) { row.subject = night.subject; row.lessonStart = slot.start + config.day.walkMinutes * 60_000; }
      }
      out.push(row);
    }
    return out;
  };

  /** The student's next few classes, soonest first (for /timetable). */
  const schedule = (p: SpellBoxPlayer, count = 6) => plan(p, count).map((row) => {
    const clock = clockText(row.gameMinute);
    const text = row.kind === 'class'
      ? `${clock} ${row.subject ? tr(p, 'timetable.class', { subject: subj(p, row.subject), place: room(p, row.subject) }) : tr(p, 'hud.free')}`
      : row.kind === 'curfew'
        ? `${clock} ${row.subject ? tr(p, 'timetable.curfewNight', { subject: subj(p, row.subject), place: room(p, row.subject) }) : tr(p, 'hud.curfew')}`
        : `${clock} ${tr(p, row.kind === 'lunch' ? 'hud.lunch' : 'hud.freeTime')}`;
    // The slot that's on now stands out from the rest of the list.
    return { at: row.start, text: row.now ? `» ${text}` : text };
  });

  /* ---------------- fixed timetable extras ---------------- */

  const upcoming = (year?: number) => {
    const at = deps.now();
    return config.timetable
      .filter((e) => year === undefined || forYear(e, year))
      .map((e) => ({ ...e, at: nextOccurrence(e, at) }))
      .sort((a, b) => a.at.getTime() - b.at.getTime());
  };

  const api = {
    /** Sends a player's HUD the castle clock and, for a student, what's on now. */
    hud: hudHello,
    sessions: () => [...sessions.values()],
    guide,
    learning,
    nextClass,
    schedule,
    plan,
    /** The class this student should be at right now, if one is on. */
    sessionFor,
    /** The next lesson they'd be taught in a subject (not studied or passed yet), if any is left this year. */
    nextLesson,
    /** A student has the automatic routes on (they can switch them off). */
    wantsRoute,
    teacherOf,
    outOfBed: () => [...outOfBed],
    tick,
    sectionOf,
    /** "Year 3 Gryffindor & Slytherin" in the player's language. */
    sectionName: (p: SpellBoxPlayer, section: { year: number; houses: string[] }) => tr(p, 'section', { year: section.year, houses: section.houses.map((h) => p.t(`core.house.${h}`)).join(' & ') }),

    /** A professor starts a class. A self-run class of that subject running now is handed over to them. */
    start(teacherSource: number, subject: string, lesson?: string) {
      const def = subjects[subject];
      const say = (key: string, vars?: TranslationVars) => sb.i18n.t(teacherSource, `school.${key}`, vars);
      const name = sb.i18n.label(teacherSource, `school.subject.${subject}`, def?.label ?? subject);
      if (!def) return fail(say('noSubject', { subject }));
      if (lesson && !def.lessons.some((l) => l.id === lesson)) return fail(say('teach.noLesson', { subject: name, lesson }));
      if ([...sessions.values()].some((s) => s.kind === 'live' && s.subject === subject)) return fail(say('teach.running', { subject: name }));
      const p = sb.getPlayer(teacherSource);
      const teacher = p ? `Professor ${p.data.charinfo.lastName}` : 'a professor';
      const at = time();
      const s: ClassSession = { id: `live:${subject}`, subject, kind: 'live', sections: null, teacher, ...(p ? { teacherName: p.data.charinfo.lastName } : {}), teacherSource, startedAt: at, lessonStart: at, seats: new Map(), turnedAway: new Set(), beats: 0, ...(lesson ? { lesson } : {}) };
      for (const auto of [...sessions.values()]) {
        if (auto.kind !== 'auto' || auto.subject !== subject) continue;
        sessions.delete(auto.id);
        for (const [id, row] of auto.seats) s.seats.set(id, { ...row, ...(lesson ? { lesson } : {}) });
      }
      open(s);
      for (const st of students()) {
        if (!st.data.school.enrolled.includes(subject)) continue;
        const who = teacherOf(st, s);
        if (s.seats.has(st.citizenId)) { st.notify(tr(st, 'teach.takesOver', { teacher: who }), 'info'); continue; }
        const what = lesson ? `${subj(st, subject)}: ${lessonName(st, subject, lesson)}` : subj(st, subject);
        st.notify(places.known(subject)
          ? tr(st, 'teach.startingIn', { class: what, teacher: who, place: room(st, subject) })
          : tr(st, 'teach.starting', { class: what, teacher: who }), 'info');
        guide.auto(st, subject, why(st, s));
      }
      return { ok: true as const };
    },

    attend(player: SpellBoxPlayer, subject?: string) {
      const d = player.data;
      if (d.stage !== 'student') return fail(tr(player, 'attend.studentsOnly'));
      const mine = [...sessions.values()].filter((s) => belongs(s, player));
      const s = subject ? mine.find((x) => x.subject === subject) : mine.length === 1 ? mine[0] : undefined;
      if (!s) {
        if (subject && !d.school.enrolled.includes(subject)) return fail(tr(player, 'notTaking', { subject: subj(player, subject) }));
        if (!mine.length) return fail(tr(player, 'attend.noneRunning'));
        return fail(tr(player, 'attend.pickOne', { list: mine.map((o) => o.subject).join(' | ') }));
      }
      if (s.seats.has(player.citizenId)) return fail(tr(player, 'attend.already'));
      if (config.classes.attendInRoom && places.known(s.subject) && !inPlace(player, s.subject)) {
        guide.auto(player, s.subject, why(player, s));
        return fail(tr(player, 'attend.beThere', { place: room(player, s.subject) }));
      }
      if (!seat(s, player)) return fail(tr(player, 'attend.full'));
      return { ok: true as const, subject: s.subject };
    },

    /**
     * A professor marks a student present: they get their seat wherever they are standing (the
     * professor has seen them). A live class of that subject first, else the self-run one.
     */
    present(student: SpellBoxPlayer, subject: string, actorSource: number) {
      const say = (key: string, vars?: TranslationVars) => sb.i18n.t(actorSource, `school.${key}`, vars);
      const running = [...sessions.values()].filter((x) => x.subject === subject);
      const s = running.find((x) => x.kind === 'live') ?? running[0];
      const name = student.data.charinfo.firstName;
      if (!s) return fail(say('teach.notRunning', { subject: sb.i18n.label(actorSource, `school.subject.${subject}`, label(subject)) }));
      if (student.data.stage !== 'student') return fail(say('attend.studentsOnly'));
      if (!belongs(s, student)) return fail(say('staff.notTheirs', { name }));
      if (s.seats.has(student.citizenId)) return fail(say('staff.alreadySeated', { name }));
      if (!seat(s, student)) return fail(say('attend.full'));
      return { ok: true as const };
    },

    /** A professor ends their class. With `pass`, everyone present gets the lesson's theory (and practice). */
    end(subject: string, pass: boolean) {
      const s = [...sessions.values()].find((x) => x.subject === subject && x.kind === 'live') ?? [...sessions.values()].find((x) => x.subject === subject);
      if (!s) return fail(sb.i18n.t(sb.i18n.default, 'school.teach.notRunning', { subject: sb.i18n.label(sb.i18n.default, `school.subject.${subject}`, label(subject)) }));
      return { ok: true as const, ...finish(s, pass) };
    },

    upcoming,

    /** Reminders for fixed timetable classes. Called every minute. */
    remind() {
      const mins = config.classes.reminderMinutes;
      if (!mins) return;
      const at = deps.now();
      for (const e of config.timetable) {
        const until = Math.round((nextOccurrence(e, at).getTime() - at.getTime()) / 60_000);
        if (until !== mins) continue;
        for (const p of students()) {
          const d = p.data;
          if (d.school.enrolled.includes(e.subject) && forYear(e, d.school.year)) {
            p.notify(e.room
              ? tr(p, 'timetable.reminderRoom', { subject: subj(p, e.subject), minutes: mins, room: e.room })
              : tr(p, 'timetable.reminder', { subject: subj(p, e.subject), minutes: mins }), 'info');
            guide.auto(p, e.subject, subj(p, e.subject));
          }
        }
      }
    },

    describe(p: SpellBoxPlayer, e: TimetableEntry) {
      return `${tr(p, `day.${e.day}`)} ${e.time}: ${subj(p, e.subject)}${e.room ? ` (${e.room})` : ''}`;
    },
  };

  // A professor who logs off mid-lesson doesn't leave the class open forever.
  sb.on('account:disconnected', (source) => {
    for (const s of [...sessions.values()]) if (s.kind === 'live' && s.teacherSource === source) finish(s, false);
  });
  sb.on('player:unloaded', (citizenId) => {
    routes.delete(citizenId);
    pending.delete(citizenId);
    walkingHome.delete(citizenId);
    // Cooldowns outlive a relog on purpose; ones that have run out are just clutter.
    const at = time();
    if ((cooldowns.get(citizenId) ?? 0) <= at) cooldowns.delete(citizenId);
    if ((studyCooldowns.get(citizenId) ?? 0) <= at) studyCooldowns.delete(citizenId);
  });

  return api;
}

export type Classes = ReturnType<typeof createClasses>;
