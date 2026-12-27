import { z } from 'zod';
import { parseCoins } from '@spellbox/sdk';

/** Money in config: a number means Galleons, or write it out like "5g 3s 2k". Becomes Knuts. */
const coins = z.union([z.number().min(0), z.string()]).transform((v, ctx) => {
  const k = parseCoins(v);
  if (k === null || k < 0) {
    ctx.addIssue({ code: 'custom', message: `"${v}" isn't an amount of money. Try 25, "25g" or "2g 5s 10k".` });
    return z.NEVER;
  }
  return k;
});

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use 24 hour time like "19:30"');
const HOUSE = z.enum(['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin']);

const MEAL = z.enum(['none', 'prep', 'breakfast', 'lunch', 'dinner', 'dessert']);

/**
 * One block of the school day. Classes come in a run of `count` lessons, the rest are a stretch of
 * minutes. `from` is the in-game time of day the block starts at: the game clock is driven so each
 * block plays out between its own `from` and the next block's.
 */
const block = z.discriminatedUnion('type', [
  z.object({ type: z.literal('classes'), count: z.number().int().min(1).max(24), from: clock, meal: MEAL.optional() }).strict(),
  z.object({ type: z.enum(['lunch', 'free', 'curfew']), minutes: z.number().int().min(5).max(240), from: clock, meal: MEAL.optional() }).strict(),
]);

export const schoolConfigSchema = z.object({
  /**
   * random: the Hat decides on creation. quiz: the Hat asks its questions in the creator and decides
   * from the answers. choice: picked in the creator (or once with /sort). staff: a professor sorts them.
   */
  sorting: z.enum(['random', 'quiz', 'choice', 'staff']).default('random'),
  /** For `sorting: "quiz"`. The questions themselves are in config/sorting.json. */
  sortingQuiz: z.object({
    /** How many questions each new character is asked, drawn at random from sorting.json. 0: all of them. */
    questions: z.number().int().min(0).max(50).default(6),
    /** Ask in a different order every time, with the answers shuffled too. Off: the questions drawn keep the file's order. */
    shuffle: z.boolean().default(true),
  }).prefault({}),
  /**
   * Who runs the school. "auto": the settings below are used exactly as written (out of the box
   * that is a school that runs itself). "staff": professors and staff run it: classes only happen
   * when someone teaches them (`day.autoLessons` off), and years, exams and graduation wait for
   * staff (`progression.mode` "staff", `autoExams` and `autoGraduate` off), whatever those four say.
   */
  school: z.enum(['auto', 'staff']).default('auto'),
  /** Lets a new character skip school and start as a graduate. */
  allowMatureStudents: z.boolean().default(false),
  /** Pocket money for students, paid into their purse every `allowanceMinutes`. */
  studentAllowance: coins.default(5 * 29),
  allowanceMinutes: z.number().min(1).default(15),
  graduation: z.object({
    minYear: z.number().int().min(1).max(7).default(7),
    /** How many passed N.E.W.T.s are needed to graduate. */
    minNewtPasses: z.number().int().min(0).default(0),
  }).prefault({}),
  /**
   * How fast students get through Hogwarts. School is the opening chapter: by default a student
   * moves up a year every 4 classes, so the whole thing is a day or two of play.
   */
  progression: z.object({
    /** auto: students move up on their own after `classesPerYear`. staff: only /advanceyear does it. */
    mode: z.enum(['auto', 'staff']).default('auto'),
    classesPerYear: z.number().int().min(1).max(500).default(4),
    /** Grade O.W.L.s (end of year 5) and N.E.W.T.s (end of year 7) from the lessons each student mastered. */
    autoExams: z.boolean().default(true),
    /** Graduate automatically at the end of year 7. */
    autoGraduate: z.boolean().default(true),
    /** From this year students can /leaveschool and go straight to adult life. 0: never. */
    leaveFromYear: z.number().int().min(0).max(7).default(5),
  }).prefault({}),
  /** Points a single staff command may award or remove. */
  maxPointsPerAward: z.number().int().min(1).default(50),

  /**
   * The school day: a cycle of blocks that repeats around the clock, so whenever someone plays
   * there's a lesson coming up. Each year is split into sections by house pairing, and every
   * class slot the timetable rotates the sections through their subjects.
   */
  day: z.object({
    enabled: z.boolean().default(true),
    /** Length of one class slot, bell to bell. */
    classMinutes: z.number().int().min(5).max(120).default(15),
    /** The first few minutes after the bell are for getting there. The lesson starts after this. */
    walkMinutes: z.number().int().min(0).max(30).default(3),
    blocks: z.array(block).min(1).default([
      { type: 'classes', count: 5, from: '08:00', meal: 'breakfast' },
      { type: 'lunch', minutes: 30, from: '12:00', meal: 'lunch' },
      { type: 'classes', count: 5, from: '13:00', meal: 'prep' },
      { type: 'free', minutes: 30, from: '17:00', meal: 'dinner' },
      { type: 'curfew', minutes: 30, from: '21:00', meal: 'none' },
    ]),
    /**
     * A cycle starts at this real time of day (server local time). The default day is 4 hours, so
     * it starts again at 00:00, 04:00, 08:00 and so on. A cycle that doesn't divide 24 hours just
     * keeps rolling.
     */
    startsAt: clock.default('00:00'),
    /** Drive the game's clock (and the Great Hall's tables) from the school day, so curfew is at night for everyone. */
    syncGameClock: z.boolean().default(true),
    /** Houses that share lessons. A house left out gets a section of its own. */
    pairings: z.array(z.array(HOUSE).min(1)).default([['Gryffindor', 'Slytherin'], ['Hufflepuff', 'Ravenclaw']]),
    /** Sections one room holds at once. 2 lets both halves of a year share a lesson. */
    sectionsPerRoom: z.number().int().min(1).max(14).default(2),
    /** Lessons run themselves when no professor takes them. Off: a class only happens when staff run it. */
    autoLessons: z.boolean().default(true),
    /** Raise the duelling table in the Defence classroom while a Defence lesson is on. */
    duelingTable: z.boolean().default(true),
  }).prefault({}),

  /** Extra one-off classes at fixed times, in the server's local time (on top of the school day). */
  timetable: z.array(z.object({
    day: z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
    time: clock,
    subject: z.string(),
    room: z.string().default(''),
    /** Optional: only for these years. */
    years: z.array(z.number().int().min(1).max(7)).optional(),
  }).strict()).default([]),

  classes: z.object({
    /** House points for each student who attends a class to the end. */
    attendancePoints: z.number().int().min(0).default(5),
    /** Points for turning up late (counted from the start of the lesson). Negative takes points. */
    latePoints: z.number().int().min(-50).max(50).default(0),
    /** Minutes into the lesson before a new arrival counts as late. */
    lateAfterMinutes: z.number().int().min(0).max(60).default(2),
    /** Share of the lesson a student has to spend in the room (0 to 1) for it to count. */
    minPresence: z.number().min(0).max(1).default(0.6),
    /** Students per class. Anyone after that is told to catch up in the library. 0 is no limit. */
    seats: z.number().int().min(0).default(40),
    /** /attend only works inside the classroom (once the classroom has a place set). */
    attendInRoom: z.boolean().default(true),
    /** Minutes before a fixed timetable class that students get a heads-up. 0 turns it off. */
    reminderMinutes: z.number().int().min(0).max(120).default(5),
  }).prefault({}),

  /** How spells are learned: theory in class, then practice with the game's own wand lesson. */
  learning: z.object({
    /** After the theory, students practise the spell (the game's wand-tracing lesson) before they know it. Off: the theory is enough. */
    practice: z.boolean().default(true),
    /** Seconds between practice attempts. */
    practiceCooldownSeconds: z.number().int().min(0).default(60),
    /** Catching up on a lesson in the library with /study takes this long. */
    studyMinutes: z.number().min(0.25).max(60).default(3),
    /** Minutes between two /study sessions. */
    studyCooldownMinutes: z.number().min(0).default(20),
  }).prefault({}),

  /** The gold route to your next class. */
  guidance: z.object({
    /** Students get the route automatically at the bell, at lunch and at curfew. They can switch it off with /nextclass off. */
    auto: z.boolean().default(true),
  }).prefault({}),

  curfew: z.object({
    /** Minutes into curfew before a student outside their common room counts as out of bed. */
    graceMinutes: z.number().int().min(0).max(60).default(5),
    /** Points taken automatically for being out of bed (once per curfew). 0: leave it to prefects and staff. */
    autoPoints: z.number().int().min(0).max(50).default(0),
  }).prefault({}),

  /** The four hourglasses in the Reception Hall follow the server's house points. */
  hourglasses: z.object({
    enabled: z.boolean().default(true),
    /** What happens when the game itself tries to award points (a quest, a single-player class): refuse, or count them. */
    gameAwards: z.enum(['refuse', 'count']).default('refuse'),
  }).prefault({}),

  /** Hogwarts records (O.W.L.s, N.E.W.T.s, spells) that employers can pull up with /transcript. */
  transcripts: z.object({
    /** Jobs (from sb-core's jobs.json) whose staff can look anyone up while on duty. Every job's boss can too. */
    readers: z.array(z.string()).default(['auror', 'mlep', 'ministry']),
    /** Tell the character when someone pulls their record. */
    notify: z.boolean().default(true),
  }).prefault({}),
  /** The school planner: the screen with the timetable, the House Cup, your record and the staff page. */
  planner: z.object({
    /** Off: no screen and no key. The chat commands answer in chat like they used to. */
    enabled: z.boolean().default(true),
    /** The key that opens it. Players can move it under Controls. The game keeps escape, f9 and f12 for itself. */
    key: z.string().regex(/^[a-z0-9_]{1,24}$/i).refine((k) => !['escape', 'f9', 'f12'].includes(k.toLowerCase()), 'the game keeps escape, f9 and f12 for itself: pick another key').default('o'),
  }).prefault({}),
  prefects: z.object({
    /** School roles (set with /schoolrole) that count as prefects. */
    roles: z.array(z.string()).default(['prefect', 'head_student']),
    /** Most points a prefect can give or take at once. */
    maxPoints: z.number().int().min(1).default(5),
  }).prefault({}),
});
export type SchoolConfig = z.infer<typeof schoolConfigSchema>;

export const subjectsSchema = z.record(z.string(), z.object({
  label: z.string(),
  years: z.array(z.number().int().min(1).max(7)),
  core: z.boolean().default(false),
  /** Only taught during curfew (Astronomy). */
  night: z.boolean().default(false),
  lessons: z.array(z.object({
    id: z.string(),
    label: z.string(),
    year: z.number().int().min(1).max(7),
    grantsSpell: z.string().optional(),
    /** What the professor tells the class, one line at a time through the lesson. */
    theory: z.array(z.string()).optional(),
  }).strict()),
}).strict());

/**
 * The Sorting Hat's questions (config/sorting.json). Every answer leans towards one house or more:
 * `houses` says how many points it's worth to each. Most points at the end wins.
 */
export const sortingSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9_]+$/, 'lower case letters, numbers and _ only'),
  question: z.string().min(1).max(300),
  answers: z.array(z.object({
    text: z.string().min(1).max(200),
    houses: z.partialRecord(HOUSE, z.number().min(0).max(100)),
  }).strict()).min(2).max(6),
}).strict());
export type SortingQuestions = z.infer<typeof sortingSchema>;

const spot = z.object({ x: z.number(), y: z.number(), z: z.number() });

/** Where things are: a classroom per subject, plus the Great Hall, the library and each common room. */
export const placesSchema = z.record(z.string(), z.object({
  label: z.string(),
  /** Stand there and type /place set <id>, or paste a /getloc line. null until someone does. */
  position: spot.nullable().default(null),
  yaw: z.number().optional(),
  /** Metres. Anyone this close counts as in the room. */
  radius: z.number().min(1).max(500).default(12),
  /** The game's own name for the room (like HOG_Class_Potions). Being in it counts too. */
  region: z.string().default(''),
  /**
   * The room's own shape, from the game: a box (centre and half-size in centimetres, turned `yaw`
   * degrees). When it's there, being inside the box is what counts, and `radius` is ignored.
   */
  volume: z.object({ center: spot, extent: spot, yaw: z.number().default(0) }).strict().optional(),
}).strict());
export type Places = z.infer<typeof placesSchema>;
export type Place = Places[string];
