import { HOGWARTS_LOCATIONS } from './hogwarts.js';

/** Shipped defaults, written to config/*.json on first boot. Server owners edit those files, not this one. */

export const defaultSchool = {
  sorting: 'random',
  sortingQuiz: { questions: 6, shuffle: true },
  school: 'auto',
  allowMatureStudents: false,
  studentAllowance: '5s',
  allowanceMinutes: 15,
  graduation: { minYear: 7, minNewtPasses: 0 },
  progression: { mode: 'auto', classesPerYear: 4, autoExams: true, autoGraduate: true, leaveFromYear: 5 },
  maxPointsPerAward: 50,
  day: {
    enabled: true,
    classMinutes: 15,
    walkMinutes: 3,
    blocks: [
      { type: 'classes', count: 5, from: '08:00', meal: 'breakfast' },
      { type: 'lunch', minutes: 30, from: '12:00', meal: 'lunch' },
      { type: 'classes', count: 5, from: '13:00', meal: 'prep' },
      { type: 'free', minutes: 30, from: '17:00', meal: 'dinner' },
      { type: 'curfew', minutes: 30, from: '21:00', meal: 'none' },
    ],
    startsAt: '00:00',
    syncGameClock: true,
    pairings: [['Gryffindor', 'Slytherin'], ['Hufflepuff', 'Ravenclaw']],
    sectionsPerRoom: 2,
    autoLessons: true,
    duelingTable: true,
  },
  timetable: [],
  classes: { attendancePoints: 5, latePoints: 0, lateAfterMinutes: 2, minPresence: 0.6, seats: 40, attendInRoom: true, reminderMinutes: 5 },
  learning: { practice: true, practiceCooldownSeconds: 60, studyMinutes: 3, studyCooldownMinutes: 20 },
  guidance: { auto: true },
  curfew: { graceMinutes: 5, autoPoints: 0 },
  hourglasses: { enabled: true, gameAwards: 'refuse' },
  transcripts: { readers: ['auror', 'mlep', 'ministry'], notify: true },
  prefects: { roles: ['prefect', 'head_student'], maxPoints: 5 },
  planner: { enabled: true, key: 'o' },
};

type Lesson = { id: string; label: string; year: number; grantsSpell?: string; theory?: string[] };
export const lesson = (id: string, label: string, year: number, grantsSpell?: string, theory?: string[]): Lesson => {
  const l: Lesson = { id, label, year };
  if (grantsSpell) l.grantsSpell = grantsSpell;
  if (theory) l.theory = theory;
  return l;
};

/**
 * Each spell is taught by the subject it belongs to, in the year it's usually learned. Spell names
 * follow the game's own spell identifiers; check them against your ArcaneMP build.
 */
export const defaultSubjects = {
  charms: { label: 'Charms', years: [1, 2, 3, 4, 5, 6, 7], core: true, lessons: [
    lesson('lumos', 'Wand-Lighting Charm', 1, 'Lumos', ['Wands up, everyone. A clear, steady voice: Lumos.', 'Light at the tip, not the handle! Mind your grip.', 'And to put it out again, Nox. Lovely.']),
    lesson('levitation', 'Levitation Charm', 1, 'Levioso', ['Today we lift. The swish comes before the flick, never after.', 'Keep the object in your mind as well as your sight.', 'Gently does it. Nobody needs a feather through the ceiling.']),
    lesson('wingardium', 'Wingardium Leviosa', 1, 'WingardiumLeviosa', ['It is Levi-OH-sa, not Levio-SAH.', 'Swish and flick. Watch my wrist.', 'Hold it steady and walk it across the room.']),
    lesson('reparo', 'Mending Charm', 2, 'Reparo', ['Broken things want to be whole again. Reparo simply reminds them.', 'Picture every piece where it belongs before you cast.']),
    lesson('revelio', 'Revealing Charm', 2, 'Revelio', ['Revelio shows what wishes to stay hidden.', 'A sweeping motion, and keep your eyes open.']),
    lesson('incendio', 'Fire-Making Spell', 3, 'Incendio', ['Fire is a fine servant and a terrible master.', 'A short, sharp jab. Point it at the brazier, please, not your neighbour.']),
    lesson('glacius', 'Freezing Charm', 3, 'Glacius', ['Glacius draws the warmth out of whatever you aim at.', 'Hold the incantation a little longer than feels comfortable.']),
    lesson('arresto', 'Arresto Momentum', 3, 'ArrestoMomentum', ['To slow a thing, you must first respect how fast it is going.', 'A firm, flat palm of a gesture. Stop it, don\'t stamp on it.']),
    lesson('accio', 'Summoning Charm', 4, 'Accio', ['Accio. You must want the object, clearly and specifically.', 'Small things first. Nobody is summoning a broom across the castle today.']),
    lesson('diffindo', 'Severing Charm', 6, 'Diffindo', ['Diffindo cuts cleanly where you point and nowhere else.', 'Precision over power. Always.']),
    lesson('disillusionment', 'Disillusionment Charm', 6, 'Disillusionment', ['You will not be invisible. You will be overlooked, which is better.', 'Tap the crown of the head, and feel it trickle down.']),
  ] },
  defence: { label: 'Defence Against the Dark Arts', years: [1, 2, 3, 4, 5, 6, 7], core: true, lessons: [
    lesson('petrificus', 'Full Body-Bind Curse', 1, 'PetrificusTotalus', ['Petrificus Totalus locks every limb at once.', 'Useful, harmless, and very embarrassing for the target.']),
    lesson('expelliarmus', 'Disarming Charm', 2, 'Expelliarmus', ['A duel is won by the one who keeps their wand.', 'Expelliarmus. Aim for the wand hand, and stand your ground.']),
    lesson('flipendo', 'Knockback Jinx', 2, 'Flipendo', ['Flipendo gives your opponent a good shove. Mind the furniture.']),
    lesson('protego', 'Shield Charm', 3, 'Protego', ['A good defence is a shield you raise before you need it.', 'Protego. Feel the barrier, then hold it.']),
    lesson('depulso', 'Banishing Charm', 3, 'Depulso', ['Depulso is Accio\'s quarrelsome cousin: it sends things away.']),
    lesson('descendo', 'Descendo', 4, 'Descendo', ['Descendo brings whatever is above you crashing down. Stand clear.']),
    lesson('stupefy', 'Stunning Spell', 5, 'Stupefy', ['Stupefy. Red light, one target, and they are out cold.', 'Your aim matters more than your volume.']),
    lesson('confringo', 'Blasting Curse', 6, 'Confringo', ['Confringo is not a toy, and this is not a game.', 'You will practise on targets only.']),
    lesson('bombarda', 'Exploding Charm', 6, 'Bombarda', ['Bombarda breaks what stands in your way. Walls, mostly.']),
  ] },
  transfiguration: { label: 'Transfiguration', years: [1, 2, 3, 4, 5, 6, 7], core: true, lessons: [
    lesson('basics', 'Matchstick to Needle', 1, undefined, ['Transfiguration is complex and dangerous. Anyone messing about leaves and does not come back.', 'Silver and pointy, please. A matchstick with ambitions is not a needle.']),
    lesson('transformation', 'Transformation Spell', 4, 'Transformation', ['Changing an object\'s shape means holding the new one firmly in mind.']),
    lesson('evanesco', 'Vanishing Spell', 5, 'Evanesco', ['Evanesco. It is on your O.W.L., so do pay attention.', 'Start with snails. Not your homework.']),
    lesson('conjuration', 'Conjuration', 6, 'Conjuration', ['Something from nothing. The hardest branch of the subject.']),
  ] },
  potions: { label: 'Potions', years: [1, 2, 3, 4, 5, 6, 7], core: true, lessons: [
    lesson('cure_boils', 'Cure for Boils', 1, undefined, ['No foolish wand-waving in this class.', 'Take the cauldron off the fire before adding the porcupine quills.']),
    lesson('wiggenweld', 'Wiggenweld Potion', 1, undefined, ['Wiggenweld heals. Brew it badly and it does not.', 'Stir clockwise. Count your stirs.']),
    lesson('edurus', 'Edurus Potion', 2, undefined, ['Edurus hardens the skin. Bottle it before it hardens your cauldron.']),
    lesson('maxima', 'Maxima Potion', 3, undefined, ['Maxima makes your spells hit harder. Measure, do not guess.']),
  ] },
  herbology: { label: 'Herbology', years: [1, 2, 3, 4, 5, 6, 7], core: true, lessons: [
    lesson('dittany', 'Dittany', 1, undefined, ['Dittany heals cuts in moments. Pick the leaves, not the stems.']),
    lesson('mandrake', 'Mandrakes', 2, undefined, ['Earmuffs on. Firmly. Now.', 'Grip it by the leaves and pull it straight up.']),
    lesson('venomous_tentacula', 'Venomous Tentacula', 4, undefined, ['Keep your hands out of reach. It is teething.']),
  ] },
  history_of_magic: { label: 'History of Magic', years: [1, 2, 3, 4, 5], core: true, lessons: [
    lesson('goblin_rebellions', 'Goblin Rebellions', 1, undefined, ['The goblin rebellions of the seventeenth and eighteenth centuries...', 'Do try to stay awake.']),
    lesson('statute', 'The Statute of Secrecy', 2, undefined, ['1689. The year wizardkind went into hiding, and why.']),
  ] },
  flying: { label: 'Flying', years: [1], core: true, lessons: [
    lesson('broom_basics', 'Broom Basics', 1, undefined, ['Stand to the left of your broom. Hand over it. Say "Up!"', 'Kick off hard, keep it steady, and come straight back down.']),
  ] },
  astronomy: { label: 'Astronomy', years: [1, 2, 3, 4, 5, 6, 7], core: true, night: true, lessons: [
    lesson('constellations', 'Constellations', 1, undefined, ['Telescopes out. Find me Orion, then the Plough.']),
    lesson('moons_of_jupiter', 'The Moons of Jupiter', 2, undefined, ['Four you can see from here. Name them.']),
  ] },
  care_of_magical_creatures: { label: 'Care of Magical Creatures', years: [3, 4, 5, 6, 7], core: false, lessons: [
    lesson('hippogriffs', 'Hippogriffs', 3, undefined, ['Bow first, and wait for it to bow back. Never insult one.']),
  ] },
  arithmancy: { label: 'Arithmancy', years: [3, 4, 5, 6, 7], core: false, lessons: [lesson('number_charts', 'Number Charts', 3, undefined, ['Every number has a character. Today we meet seven.'])] },
  divination: { label: 'Divination', years: [3, 4, 5, 6, 7], core: false, lessons: [lesson('tea_leaves', 'Reading Tea Leaves', 3, undefined, ['Swirl the dregs three times with your left hand, then turn the cup over.'])] },
};

/**
 * Where everything is. Classrooms and common rooms come from the game's own location data, so routes,
 * attendance and curfew work out of the box. The Great Hall and the Library aren't in that data yet:
 * a member of staff stands in each and types /place set <id> (or pastes a /getloc line in here).
 */
const place = (label: string, radius = 12, game?: string) => {
  const g = game ? HOGWARTS_LOCATIONS[game] : undefined;
  if (!g) return { label, position: null, radius, region: '' };
  return { label, position: { ...g.position }, radius, region: game!, volume: structuredClone(g.volume) };
};
export const defaultPlaces = {
  charms: place('the Charms Classroom', 12, 'HOG_Class_Charms'),
  defence: place('the Defence Against the Dark Arts Classroom', 12, 'HOG_Class_DADA'),
  transfiguration: place('the Transfiguration Classroom', 12, 'HOG_Class_Transfiguration'),
  potions: place('the Potions Classroom', 12, 'HOG_Class_Potions'),
  herbology: place('Greenhouse Three', 12, 'HOG_Class_Herbology'),
  history_of_magic: place('the History of Magic Classroom', 12, 'HOG_Class_HistoryofMagic'),
  flying: place('the Quidditch pitch', 60, 'HOG_Class_Flying'),
  astronomy: place('the Astronomy Tower', 20, 'HOG_Class_Astronomy'),
  care_of_magical_creatures: place('the paddock by the forest', 30, 'HOG_Class_Beasts'),
  arithmancy: place('the Arithmancy Classroom', 12, 'HOG_Class_Arithmancy'),
  divination: place('the Divination Classroom', 12, 'HOG_Class_Divination'),
  great_hall: place('the Great Hall', 30),
  library: place('the Library', 25),
  common_gryffindor: place('the Gryffindor common room', 15, 'HOG_Gryffindor_CommonRoom'),
  common_hufflepuff: place('the Hufflepuff common room', 15, 'HOG_Hufflepuff_CommonRoom'),
  common_ravenclaw: place('the Ravenclaw common room', 15, 'HOG_Ravenclaw_CommonRoom'),
  common_slytherin: place('the Slytherin common room', 15, 'HOG_Slytherin_CommonRoom'),
};

/** Place ids that aren't classrooms. */
export const SPECIAL_PLACES = ['great_hall', 'library'] as const;
export const commonRoomOf = (house: string) => `common_${house.toLowerCase()}`;

/** The Sorting Hat's questions, for `sorting: "quiz"`. Written to config/sorting.json on first boot. */
const lean = (g: string, h: string, r: string, s: string) => [
  { text: g, houses: { Gryffindor: 1 } },
  { text: h, houses: { Hufflepuff: 1 } },
  { text: r, houses: { Ravenclaw: 1 } },
  { text: s, houses: { Slytherin: 1 } },
];

export const defaultSorting = [
  {
    id: 'door',
    question: "A locked door stands at the end of a corridor you've never seen before. What do you do?",
    answers: lean(
      'Try the handle. Doors are for opening.',
      "Fetch a friend first. It'll be better with two.",
      'Study the lock until you understand it.',
      "Find out who holds the key, and what they'd want for it.",
    ),
  },
  {
    id: 'called',
    question: 'Which would you least like to be called?',
    answers: lean('A coward', 'Unkind', 'Ignorant', 'Ordinary'),
  },
  {
    id: 'blame',
    question: 'A classmate is being blamed for something you did. What now?',
    answers: lean(
      'Own up at once, in front of everyone.',
      'Own up, then help put it right.',
      'Work out a way to clear them that harms nobody.',
      "Clear their name quietly. They'll owe you one.",
    ),
  },
  {
    id: 'table',
    question: 'Four things sit on a table. Which do you reach for?',
    answers: lean(
      'A sword with a nicked blade',
      'A warm loaf, enough to share',
      'A book with no title',
      'A silver ring that fits perfectly',
    ),
  },
  {
    id: 'evening',
    question: 'You have a free evening at the castle. Where are you?',
    answers: lean(
      "Out on the grounds, where you shouldn't be",
      'Down in the kitchens with friends',
      'In the library, at the far end of it',
      'Wherever the interesting people are talking',
    ),
  },
  {
    id: 'remembered',
    question: 'What would you most like people to say of you one day?',
    answers: lean(
      'They never backed down.',
      'They never let anyone down.',
      'They never stopped asking why.',
      'They never settled for less.',
    ),
  },
  {
    id: 'spell',
    question: 'You find a spell nobody has cast in a century. What do you do with it?',
    answers: lean(
      'Try it out. How else would you know?',
      "Show a professor, in case it's dangerous.",
      'Learn how it works before anything else.',
      "Keep it to yourself until it's useful.",
    ),
  },
  {
    id: 'road',
    question: 'Which road do you take?',
    answers: lean(
      'The steep one over the cliffs',
      'The well-worn one through the village',
      'The winding one past the ruins',
      'The shortest one, whatever it runs through',
    ),
  },
];
