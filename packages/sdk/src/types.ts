/** The four Hogwarts houses, plus Unaffiliated before the Sorting. Matches the host's `player.house`. */
export type House = 'Gryffindor' | 'Hufflepuff' | 'Ravenclaw' | 'Slytherin' | 'Unaffiliated';

/** Where a character is in life. Students are at Hogwarts; graduates have left and live adult life. */
export type LifeStage = 'student' | 'graduate';

/** Exam grades, best to worst. O, E and A are passes. */
export type ExamGrade = 'O' | 'E' | 'A' | 'P' | 'D' | 'T';
export const PASSING_GRADES: readonly ExamGrade[] = ['O', 'E', 'A'];
export const GRADE_ORDER: readonly ExamGrade[] = ['O', 'E', 'A', 'P', 'D', 'T'];

export interface CharInfo {
  firstName: string;
  lastName: string;
  /** ISO date, in-world. */
  birthdate: string;
  gender: 'male' | 'female';
  nationality: string;
}

export interface SchoolRecord {
  house: House;
  /** 1 to 7 while a student; the last year reached once graduated. */
  year: number;
  /** Subject ids the character is enrolled in this year. */
  enrolled: string[];
  /** Lessons passed, by subject id: lesson ids in the order passed. */
  lessonsPassed: Record<string, string[]>;
  /** O.W.L. results by subject id (taken in year 5). */
  owls: Record<string, ExamGrade>;
  /** N.E.W.T. results by subject id (taken in year 7). */
  newts: Record<string, ExamGrade>;
  /** House points this character has earned or lost, lifetime. */
  housePoints: number;
  /** School roles such as prefect, head_student, quidditch_captain. */
  roles: string[];
  graduatedAt: string | null;
}

export interface JobState {
  name: string;
  label: string;
  grade: number;
  gradeLabel: string;
  pay: number;
  onDuty: boolean;
  isBoss: boolean;
}

export interface GangState {
  name: string;
  label: string;
  grade: number;
  gradeLabel: string;
  isBoss: boolean;
}

/**
 * Money accounts, in Knuts (see money.ts). `purse` is the coin a character carries;
 * `gringotts` is their vault, which opens when they leave Hogwarts. Servers can add more.
 */
export type MoneyAccounts = Record<string, number> & { purse: number; gringotts: number };

export interface ItemSlot {
  slot: number;
  name: string;
  count: number;
  metadata: Record<string, unknown>;
}

/** Everything a resource can read about the active character. */
export interface PlayerData {
  /** Host network id of the connected player. */
  source: number;
  /** The Spell-Box account (SB-XXXXXX) the character belongs to. */
  accountId: string;
  /** Stable character id, used everywhere a character is referenced. */
  citizenId: string;
  charinfo: CharInfo;
  stage: LifeStage;
  school: SchoolRecord;
  job: JobState;
  gang: GangState;
  money: MoneyAccounts;
  items: ItemSlot[];
  metadata: Record<string, unknown>;
  /** How the character looks: face, hair, skin, voice. Null for characters made before looks were saved. */
  appearance: CharacterLook | null;
}

/**
 * The body half of an ArcaneMP look (the game's `LookJson`): everything the character creator
 * decides. Clothes are left out on purpose. Those come from the inventory and the game's gear,
 * so a look can't hand anyone free robes. sb-core cleans every look before storing it.
 */
export interface CharacterLook {
  format: 'arcanemp-look';
  version: number;
  /** The body. Separate from `charinfo.gender`, which is the Witch/Wizard pick. */
  gender: 'male' | 'female';
  /** Creator category -> preset id, e.g. `{ hairStyle: "HairFemale040", hairColour: "#8e6a4e" }`. */
  presets: Record<string, string>;
  /** The creator's glasses, e.g. `GA_Face_004`. */
  faceGear?: string;
  /** Beard piece, or "" for clean-shaven. */
  facialHair?: string;
  /** "hair", a "#rrggbb" colour, or "" for the piece's own. */
  facialHairColor?: string;
  /** Head, Hands and Feet, 0.75 to 1.25. */
  boneScales?: Record<string, number>;
  /** tone 0/1 (voice one or two), pitch -2 to 2. */
  voice?: { tone: number; pitch: number };
  pronoun?: 'witch' | 'wizard';
  name?: { first: string; last: string };
}

/* ---------- Shared definitions (edited by server owners in config) ---------- */

export interface ItemDefinition {
  name: string;
  label: string;
  /** Grams. */
  weight: number;
  stack: boolean;
  usable: boolean;
  /** Remove one after a successful use. */
  consume: boolean;
  description?: string;
  image?: string;
  /** Groups items for the satchel's filters: food, potion, ingredient, book, document, tool, clothing, wand, valuable, misc. */
  category?: ItemCategory;
  /** Makes the item something you wear. Wearables never stack. */
  gear?: ItemGear;
}

export type ItemCategory = 'food' | 'potion' | 'ingredient' | 'book' | 'document' | 'tool' | 'clothing' | 'wand' | 'valuable' | 'misc';

/**
 * Where a wearable goes. The first six are the game's own gear slots (boots and trousers are part
 * of `outfit`); `wand` sets the wand's style.
 */
export type GearSlot = 'head' | 'face' | 'neck' | 'hands' | 'back' | 'outfit' | 'wand';
export const GEAR_SLOTS: readonly GearSlot[] = ['head', 'face', 'neck', 'hands', 'back', 'outfit', 'wand'];

export interface ItemGear {
  slot: GearSlot;
  /** The game's GearID for clothing (find them with /gearids), or a wand style id for wands. */
  id: string;
}

export interface GradeDefinition {
  label: string;
  /** Wages per paycheck, in Knuts. */
  pay: number;
  isBoss?: boolean;
}

/** What a character must have to take a job or join a group. */
export interface Requirements {
  stage?: LifeStage;
  /** Minimum N.E.W.T. grade per subject, for example `{ defence: "E" }`. */
  newts?: Record<string, ExamGrade>;
  /** Minimum O.W.L. grade per subject. */
  owls?: Record<string, ExamGrade>;
  /** Minimum school year (students only). */
  minYear?: number;
  house?: House[];
  /** Minimum character level (sb-leveling). Characters with no level yet count as level 1. */
  level?: number;
}

export interface JobDefinition {
  label: string;
  /** Grades keyed by level, starting at 0. */
  grades: Record<string, GradeDefinition>;
  requires?: Requirements;
  /** Whether going on duty is needed to be paid. */
  dutyRequired?: boolean;
  /** Listed on the job board: anyone who meets the requirements can sign up at grade 0. */
  open?: boolean;
}

export interface GangDefinition {
  label: string;
  grades: Record<string, Omit<GradeDefinition, 'pay'>>;
  requires?: Requirements;
}

export interface LessonDefinition {
  id: string;
  label: string;
  year: number;
  /** Spell granted on passing, by host spell name. */
  grantsSpell?: string;
  /** What the professor tells the class during the lesson, one line at a time. */
  theory?: string[];
}

export interface SubjectDefinition {
  label: string;
  /** Years in which the subject is taught. */
  years: number[];
  core: boolean;
  /** Only taught at night, during curfew (Astronomy). */
  night?: boolean;
  lessons: LessonDefinition[];
}

export type MoneyReason = string;

/** One line on the character select screen. */
export interface CharacterSummary {
  citizenId: string;
  slot: number;
  name: string;
  stage: LifeStage;
  house: House;
  year: number;
  /** The job's name, in the player's language. */
  job: string;
  /** The job's id in jobs.json. */
  jobName?: string;
}

/** What the character creator sends. Resources can read anything extra they need from `extra`. */
export interface NewCharacterInput {
  firstName: string;
  lastName: string;
  birthdate?: string;
  gender?: 'male' | 'female';
  nationality?: string;
  /** Skip Hogwarts and start as a graduate (sb-school decides whether that's allowed). */
  matureStudent?: boolean;
  /** For servers where players pick their own house. */
  house?: House;
  /** The look from the creator (Creator.exportLook on the client). Cleaned before it's stored. */
  appearance?: CharacterLook;
  /** Play as one of the game's own characters. Only ids the server lists under `npcLooks.creator` are taken. */
  npcLook?: string;
  extra?: Record<string, unknown>;
}

/** A game character a player can be dressed as: its id in the game ("EleazarFig") and a name to show. */
export interface NpcLookChoice { id: string; label: string }

/** A connected player's Spell-Box account. */
export interface SpellBoxAccount {
  /** Permanent account id, like SB-7KQ2MX. Null only for a brand-new player still on the login screen. */
  spellboxId: string | null;
  /** Their login name, when the login screen is on. */
  username: string | null;
  /** Short number for this visit: 1 for the first player online, 2 for the next. Freed numbers get reused. */
  sessionId: number;
  /** Past the login screen (always true soon after joining when it's off). */
  signedIn: boolean;
}

/** A connection as staff tools see it (`sb.accounts.details`). Only `arcaneId` is proven by the game. */
export interface SpellBoxConnection {
  source: number;
  sessionId: number;
  /** Their Spell-Box id, once known (null for a brand-new player on the login screen). */
  spellboxId: string | null;
  username: string | null;
  signedIn: boolean;
  /** The ArcaneMP account (key file) they joined with. */
  arcaneId: string;
  nickname: string;
  /** Round trip in ms, -1 when unknown. */
  ping: number;
  /** When they joined (ISO). */
  connectedAt: string;
  /** Reported by their client, not proven. Fine to show and to ban on as a second line. */
  ip: string;
  hardwareId: string;
  discordId: string;
  discordName: string;
  steamId: string;
  epicId: string;
}

/** An account as staff tools see it (`sb.accounts.profile`). Hashes never leave sb-core. */
export interface SpellBoxAccountProfile {
  spellboxId: string;
  username: string | null;
  createdAt: string;
  lastLogin: string | null;
  lockedUntil: string | null;
  resetRequired: boolean;
  language: string | null;
  online: { source: number; sessionId: number } | null;
  /** ArcaneMP accounts (PCs) linked to it. */
  devices: { arcaneId: string; linkedAt: string; lastSeen: string }[];
  characters: { citizenId: string; name: string; stage: string; job: string; createdAt: string; updatedAt: string; deleted: boolean }[];
}

/** Who is joining, as a join gate sees them. `spellboxId` is the account their PC is linked to, if any. */
export interface JoinCheck {
  source: number;
  arcaneId: string;
  spellboxId: string | null;
  nickname: string;
  ip: string;
  hardwareId: string;
  discordId: string;
  discordName: string;
  steamId: string;
  epicId: string;
}

/** Return a reason to turn the player away (they see it as the kick message), or nothing to let them in. */
export type JoinGate = (who: JoinCheck) => string | void | undefined | Promise<string | void | undefined>;

export type Result = { ok: true } | { ok: false; reason: string };

export interface MenuItem { label: string; description?: string; value: string }

export type Unsubscribe = () => void;

/** One line from a Spell-Box logger (`sb.logs`). */
export interface LogLine {
  /** ISO time. */
  at: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  text: string;
}
