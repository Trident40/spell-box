import { parseCoins } from '@spellbox/sdk';

/*
 * Task routes: the actual work a job has to offer. A route is plain data: pools of points in the
 * world, and the kinds of round a worker can start, each drawing a few points at random from a pool.
 * The shipped ones are written to config/routes.json on first boot; owners edit that file, staff add
 * points in game with /jobpoint, and other resources register their own through the `jobs` export.
 *
 * Positions are world centimetres (what /getloc prints), reach too.
 */

export interface TaskPoint {
  id: string;
  /** Where it is, in words ("Charms classroom"). */
  label: string;
  x: number;
  y: number;
  z: number;
  /** The map it's on, when that isn't the open world. */
  area?: string;
  /** How close you have to stand, in cm. Left out: config `tasks.reach`. */
  radius?: number;
}

export interface TaskRound {
  id: string;
  label: string;
  /** What you do at each point ("Scrub the floor"): the 3rd-eye option and the progress bar. */
  action: string;
  icon?: string;
  /** The pool (or pools) the stops are drawn from. "@shops" is every counter sb-shops knows about. */
  pool: string | string[];
  /** How many points one round visits. */
  stops: number;
  /** Paid on top of the wage when the round is finished. Knuts. */
  bonus: number;
  /** How long the bar takes at each point. Left out: config `tasks.holdSeconds`. */
  holdSeconds?: number;
  /** A delivery: the round starts with one stop from this pool (the post office counter). */
  pickup?: string;
  /** What you do at the pick-up ("Collect the parcels"). */
  pickupAction?: string;
  /** A round against the clock. Finishing late pays `lateShare` of the bonus. */
  timeLimitSeconds?: number;
  /** The lowest grade that may start it. */
  minGrade?: number;
}

export interface TaskRoute {
  /** What the job involves, for the job board. */
  about?: string;
  pools: Record<string, TaskPoint[]>;
  rounds: TaskRound[];
}

export type Routes = Record<string, TaskRoute>;

export const SHOPS_POOL = '@shops';
/** A job's own counter: where "Start a round" is offered on the 3rd eye. */
export const DESK_POOL = 'desk';
const ID = /^[a-z0-9_-]{1,40}$/;
const POOL = /^@?[a-z0-9_-]{1,40}$/;

const pt = (id: string, label: string, x: number, y: number, z: number, radius?: number): TaskPoint => ({ id, label, x, y, z, ...(radius ? { radius } : {}) });

/*
 * Hogwarts points come from the game's own room data (the same numbers sb-school ships for its
 * classrooms): the spot the game walks people to in each room. Hogsmeade has no such data, so the
 * village pools start empty and are filled in game with /jobpoint add.
 */
const CLASSROOMS: TaskPoint[] = [
  pt('charms', 'Charms classroom', 350602, -459653, -82200),
  pt('dada', 'Defence Against the Dark Arts classroom', 348997, -456880, -84297),
  pt('transfiguration', 'Transfiguration classroom', 346360, -460631, -85798),
  pt('potions', 'Potions classroom', 357404, -462496, -85650),
  pt('history', 'History of Magic classroom', 345611, -464068, -85700),
  pt('arithmancy', 'Arithmancy classroom', 353755, -466357, -81900),
  pt('divination', 'Divination classroom', 359251, -466714, -80500),
  pt('muggle_studies', 'Muggle Studies classroom', 348673, -464963, -87500),
  pt('music', 'Music room', 346989, -467855, -84300),
  pt('alchemy', 'Alchemy classroom', 350794, -462655, -87500),
  pt('astronomy', 'Astronomy classroom', 347576, -458731, -78698),
  pt('detention', 'Detention chamber', 371800, -454103, -83877),
  pt('art', 'Art Appreciation gallery', 363912, -454464, -82050),
];

const CORRIDORS: TaskPoint[] = [
  pt('charms_corridor', 'Corridor outside Charms', 349562, -460011, -82200),
  pt('dada_corridor', 'Corridor outside Defence Against the Dark Arts', 350244, -456159, -84298),
  pt('history_corridor', 'Corridor outside History of Magic', 346490, -465405, -85697),
  pt('astronomy_stairs', 'Astronomy Tower landing', 348893, -458927, -78698),
  pt('divination_stairs', 'Foot of the Divination stairs', 359104, -466395, -81499),
];

/** Rooms with tall windows: the cleaner works from the room's own spot, with a wider reach. */
const CASTLE_WINDOWS: TaskPoint[] = [
  pt('astronomy_tower', 'Top of the Astronomy Tower', 347288, -460082, -74855, 700),
  pt('astronomy', 'Astronomy classroom', 347576, -458731, -78698, 700),
  pt('divination', 'Divination classroom', 359251, -466714, -80500, 700),
  pt('charms', 'Charms classroom', 350602, -459653, -82200, 700),
  pt('art', 'Art Appreciation gallery', 363912, -454464, -82050, 700),
  pt('music', 'Music room', 346989, -467855, -84300, 700),
  pt('arithmancy', 'Arithmancy classroom', 353755, -466357, -81900, 700),
];

/** The Herbology greenhouse: its doorway spot, and four more down the middle of the room's own box. */
const GREENHOUSE: TaskPoint[] = [
  pt('greenhouse_1', 'Greenhouse, bed 1', 356200, -473765, -86797, 500),
  pt('greenhouse_2', 'Greenhouse, bed 2', 356400, -474097, -86797, 500),
  pt('greenhouse_3', 'Greenhouse, bed 3', 356582, -474453, -86797, 500),
  pt('greenhouse_4', 'Greenhouse, bed 4', 356763, -474810, -86797, 500),
  pt('greenhouse_5', 'Greenhouse, bed 5', 356900, -475077, -86797, 500),
];

const PENS: TaskPoint[] = [
  pt('beasts_class', 'Beasts classroom', 339407, -455342, -85499, 600),
  pt('pens', 'Beast pens', 336950, -455620, -85530, 600),
  pt('pens_walk', "Beast pens, the keeper's walk", 337724, -455594, -85550, 600),
];

export const DEFAULT_ROUTES: Record<string, unknown> = {
  hogwarts_caretaker: {
    about: 'Keep the castle spotless: scrub classroom floors and mop the corridors before Peeves undoes it all.',
    pools: { classrooms: CLASSROOMS, corridors: CORRIDORS, desk: [] },
    rounds: [
      { id: 'classrooms', label: 'Classroom rounds', action: 'Scrub the floor', icon: 'broom', pool: 'classrooms', stops: 4, bonus: '6g' },
      { id: 'corridors', label: 'Corridor rounds', action: 'Mop the flagstones', icon: 'broom', pool: 'corridors', stops: 3, bonus: '4g' },
    ],
  },
  hogsmeade_sweeper: {
    about: 'Keep Hogsmeade tidy: sweep the cobbles of the High Street and clear what the wind blew in.',
    pools: { streets: [], desk: [] },
    rounds: [
      { id: 'sweeping', label: 'Street sweeping', action: 'Sweep the cobbles', icon: 'broom', pool: 'streets', stops: 5, bonus: '5g' },
      { id: 'litter', label: 'Litter round', action: 'Clear the litter', icon: 'box', pool: 'streets', stops: 4, bonus: '4g', holdSeconds: 4 },
    ],
  },
  window_cleaner: {
    about: 'A bucket, a cloth and a Scouring Charm: wash the shopfronts of Hogsmeade and the tall windows of the castle.',
    pools: { castle: CASTLE_WINDOWS, shopfronts: [], desk: [] },
    rounds: [
      { id: 'castle', label: 'Castle windows', action: 'Wash the panes', icon: 'twinkle', pool: 'castle', stops: 4, bonus: '6g' },
      { id: 'shopfronts', label: 'Hogsmeade shopfronts', action: 'Wash the shop window', icon: 'twinkle', pool: 'shopfronts', stops: 4, bonus: '5g' },
    ],
  },
  greenhouse: {
    about: 'Look after the Herbology greenhouses: water, repot and prune, and mind the ones that bite.',
    pools: { beds: GREENHOUSE, desk: [] },
    rounds: [
      { id: 'watering', label: 'Watering round', action: 'Water the plants', icon: 'ingredient', pool: 'beds', stops: 3, bonus: '4g', holdSeconds: 5 },
      { id: 'repotting', label: 'Repotting', action: 'Repot the seedlings', icon: 'ingredient', pool: 'beds', stops: 3, bonus: '5g', holdSeconds: 8 },
      { id: 'pruning', label: 'Pruning', action: 'Prune the leaves', icon: 'ingredient', pool: 'beds', stops: 4, bonus: '5g' },
    ],
  },
  owl_post: {
    about: 'Collect parcels at the Owl Post Office and get them to shops and front doors before the clock runs out.',
    pools: { office: [], doors: [], desk: [] },
    rounds: [
      { id: 'parcels', label: 'Parcel round', action: 'Hand over the parcel', icon: 'mail', pool: ['doors', SHOPS_POOL], stops: 3, bonus: '8g', holdSeconds: 3, pickup: 'office', pickupAction: 'Collect the parcels', timeLimitSeconds: 360 },
      { id: 'express', label: 'Express owl', action: 'Hand over the letter', icon: 'wing', pool: ['doors', SHOPS_POOL], stops: 1, bonus: '4g', holdSeconds: 3, pickup: 'office', pickupAction: 'Collect the express letter', timeLimitSeconds: 150 },
    ],
  },
  shop_assistant: {
    about: 'Help out along the High Street: restock shelves in the shops and run errands for the shopkeepers.',
    pools: { errands: [], desk: [] },
    rounds: [
      { id: 'restock', label: 'Restocking round', action: 'Restock the shelves', icon: 'box', pool: SHOPS_POOL, stops: 3, bonus: '5g' },
      { id: 'errands', label: 'Errands', action: 'Run the errand', icon: 'hand', pool: 'errands', stops: 3, bonus: '5g', holdSeconds: 4 },
    ],
  },
  creature_keeper: {
    about: 'Feed, groom and muck out the magical creatures in the Hogwarts beast pens.',
    pools: { pens: PENS, paddock: [pt('paddock', 'Magical Creatures paddock', 368550, -480162, -87280, 600)], desk: [] },
    rounds: [
      { id: 'feeding', label: 'Feeding round', action: 'Fill the feeding trough', icon: 'paw', pool: 'pens', stops: 3, bonus: '5g', holdSeconds: 5 },
      { id: 'grooming', label: 'Grooming', action: 'Groom the creature', icon: 'paw', pool: 'pens', stops: 2, bonus: '4g', holdSeconds: 8 },
      { id: 'mucking', label: 'Mucking out', action: 'Muck out the pen', icon: 'broom', pool: 'pens', stops: 3, bonus: '6g', holdSeconds: 8 },
      { id: 'paddock', label: 'Paddock check', action: 'Check on the herd', icon: 'paw', pool: 'paddock', stops: 1, bonus: '3g' },
    ],
  },
};

/** Jobs the shipped routes belong to, and the default job-board lines for jobs without a route. */
export const SHIPPED_JOBS = Object.keys(DEFAULT_ROUTES);

/* ---------------- reading routes (config and other resources) ---------------- */

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length >= 1 && v.length <= max;

export function parsePoint(raw: unknown, problems: string[], at: string): TaskPoint | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') { problems.push(`${at}: expected a point { id, label, x, y, z }`); return null; }
  if (typeof r.id !== 'string' || !ID.test(r.id)) { problems.push(`${at}.id: lowercase letters, numbers, _ and -`); return null; }
  if (!fin(r.x) || !fin(r.y) || !fin(r.z)) { problems.push(`${at}: x, y and z should be numbers (world cm, as /getloc prints them)`); return null; }
  if (r.radius !== undefined && !(fin(r.radius) && r.radius >= 50 && r.radius <= 5000)) { problems.push(`${at}.radius: 50 to 5000 (cm)`); return null; }
  if (r.area !== undefined && !text(r.area, 80)) { problems.push(`${at}.area: a map name`); return null; }
  return {
    id: r.id, label: text(r.label, 80) ? r.label.trim() : r.id, x: Math.round(r.x), y: Math.round(r.y), z: Math.round(r.z),
    ...(typeof r.area === 'string' && r.area !== 'Overland' ? { area: r.area } : {}), ...(fin(r.radius) ? { radius: r.radius } : {}),
  };
}

/** One job's route, checked. Anything wrong is added to `problems` and that part is left out. */
export function parseRoute(raw: unknown, problems: string[], at: string, numbersAre: 'galleons' | 'knuts' = 'galleons'): TaskRoute | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || Array.isArray(r)) { problems.push(`${at}: expected { pools, rounds }`); return null; }
  const pools: Record<string, TaskPoint[]> = {};
  for (const [name, list] of Object.entries((r.pools ?? {}) as Record<string, unknown>)) {
    if (!ID.test(name)) { problems.push(`${at}.pools.${name}: lowercase letters, numbers, _ and -`); continue; }
    if (!Array.isArray(list)) { problems.push(`${at}.pools.${name}: expected a list of points`); continue; }
    const seen = new Set<string>();
    pools[name] = [];
    list.forEach((p, i) => {
      const point = parsePoint(p, problems, `${at}.pools.${name}.${i}`);
      if (!point) return;
      if (seen.has(point.id)) { problems.push(`${at}.pools.${name}.${i}: "${point.id}" is there twice`); return; }
      seen.add(point.id);
      pools[name]!.push(point);
    });
  }
  const rounds: TaskRound[] = [];
  const ids = new Set<string>();
  (Array.isArray(r.rounds) ? r.rounds : []).forEach((x: unknown, i: number) => {
    const o = x as Record<string, unknown> | null;
    const here = `${at}.rounds.${i}`;
    if (!o || typeof o !== 'object') { problems.push(`${here}: expected a round`); return; }
    if (typeof o.id !== 'string' || !ID.test(o.id) || ids.has(o.id)) { problems.push(`${here}.id: a short id, used once`); return; }
    const poolNames = (Array.isArray(o.pool) ? o.pool : [o.pool]).filter((n): n is string => typeof n === 'string' && POOL.test(n));
    if (!poolNames.length) { problems.push(`${here}.pool: the name of a pool (or a list of them)`); return; }
    const stops = o.stops === undefined ? 3 : o.stops;
    if (!fin(stops) || !Number.isInteger(stops) || stops < 1 || stops > 12) { problems.push(`${here}.stops: 1 to 12`); return; }
    // In config a bare number is Galleons, like wages in jobs.json; from another resource it's Knuts, like every other API.
    const bonus = typeof o.bonus === 'number' && numbersAre === 'knuts' ? (Number.isFinite(o.bonus) ? Math.round(o.bonus) : null)
      : typeof o.bonus === 'string' || typeof o.bonus === 'number' ? parseCoins(o.bonus) : o.bonus === undefined ? 0 : null;
    if (bonus === null || !(bonus >= 0)) { problems.push(`${here}.bonus: an amount like "5g" or "2g 8s"`); return; }
    const secs = (k: string, min: number, max: number): number | undefined | null => {
      if (o[k] === undefined || o[k] === null) return undefined;
      if (!fin(o[k]) || (o[k] as number) < min || (o[k] as number) > max) { problems.push(`${here}.${k}: ${min} to ${max}`); return null; }
      return o[k] as number;
    };
    const hold = secs('holdSeconds', 0, 60);
    const limit = secs('timeLimitSeconds', 20, 3600);
    const minGrade = secs('minGrade', 0, 99);
    if (hold === null || limit === null || minGrade === null) return;
    if (o.pickup !== undefined && !(typeof o.pickup === 'string' && ID.test(o.pickup))) { problems.push(`${here}.pickup: the name of a pool`); return; }
    ids.add(o.id);
    rounds.push({
      id: o.id, label: text(o.label, 60) ? o.label.trim() : o.id, action: text(o.action, 60) ? o.action.trim() : 'Work',
      ...(text(o.icon, 200) ? { icon: o.icon } : {}),
      pool: poolNames.length === 1 ? poolNames[0]! : poolNames, stops, bonus,
      ...(hold !== undefined ? { holdSeconds: hold } : {}),
      ...(typeof o.pickup === 'string' ? { pickup: o.pickup, ...(text(o.pickupAction, 60) ? { pickupAction: o.pickupAction.trim() } : {}) } : {}),
      ...(limit !== undefined ? { timeLimitSeconds: limit } : {}),
      ...(minGrade !== undefined ? { minGrade: Math.floor(minGrade) } : {}),
    });
  });
  return { ...(text(r.about, 400) ? { about: r.about.trim() } : {}), pools, rounds };
}

export function parseRoutes(raw: unknown): { routes: Routes; problems: string[] } {
  const problems: string[] = [];
  const routes: Routes = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { routes, problems: ['expected one object: job id -> { pools, rounds }'] };
  for (const [job, def] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(job)) { problems.push(`${job}: not a job id`); continue; }
    const route = parseRoute(def, problems, job);
    if (route) routes[job] = route;
  }
  return { routes, problems };
}

/** The pools a round draws its stops from, as a list. */
export const poolsOf = (round: TaskRound): string[] => (Array.isArray(round.pool) ? round.pool : [round.pool]);
