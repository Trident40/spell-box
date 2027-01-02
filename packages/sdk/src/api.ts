import type {
  CharacterLook, CharacterSummary, CharInfo, ExamGrade, GangDefinition, House, ItemDefinition, ItemSlot, JobDefinition, LifeStage, MenuItem,
  NewCharacterInput, NpcLookChoice, PlayerData, Result, SchoolRecord, SpellBoxAccount, SubjectDefinition, Unsubscribe,
  JoinGate, LogLine, SpellBoxAccountProfile, SpellBoxConnection,
} from './types.js';
import type { SpellBoxFocusApi } from './focus.js';
import type { ErrorEntry, SpellBoxErrorsApi } from './errors.js';
import type { LanguageState, Locales, TranslationVars } from './i18n.js';
import type { Kysely } from 'kysely';

/* =====================================================================================
 * sb-core (server)
 * ===================================================================================== */

/** A live character, as returned by `getPlayer`. Every change is saved and synced to the owning client. */
export interface SpellBoxPlayer {
  readonly data: Readonly<PlayerData>;
  readonly source: number;
  readonly citizenId: string;

  /** Amounts are in Knuts. Use `coins(galleons, sickles, knuts)` to build them. */
  money: {
    get(account: MoneyAccount): number;
    add(account: MoneyAccount, amount: number, reason: string): boolean;
    remove(account: MoneyAccount, amount: number, reason: string): boolean;
    set(account: MoneyAccount, amount: number, reason: string): boolean;
  };

  items: {
    count(name: string): number;
    add(name: string, count: number, metadata?: Record<string, unknown>): boolean;
    remove(name: string, count: number): boolean;
    list(): ItemSlot[];
    /** How many slots a satchel has. */
    size(): number;
    /** What's in one slot, or null. */
    at(slot: number): ItemSlot | null;
    /** Takes `count` (default all) out of one slot and returns what was taken, or null. */
    take(slot: number, count?: number): ItemSlot | null;
    /**
     * Puts items into a slot (or onto a matching stack / the first free slot when `slot` is left
     * out). Returns the slot it went into, or null when it doesn't fit there. Never splits.
     */
    put(item: { name: string; count: number; metadata?: Record<string, unknown> }, slot?: number): number | null;
    /** Moves a slot (or part of a stack) to another slot: into an empty one, onto the same stack, or swapping places. */
    move(from: number, to: number, count?: number): boolean;
  };

  /** `force` skips the job's requirements (staff tools). Grade and job must still exist. */
  setJob(name: string, grade: number, options?: { force?: boolean }): Result;
  setDuty(onDuty: boolean): void;
  setGang(name: string, grade: number, options?: { force?: boolean }): Result;

  /**
   * Changes the character's name, birthdate, nationality or Witch/Wizard pick (staff tools, a
   * Ministry name change). Names follow the same rules as character creation. Fires
   * `player:infoChanged`.
   */
  setInfo(change: Partial<CharInfo>): Result;

  metadata: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
  };

  /** Student or graduate. Fires `player:stageChanged`. The school rules live in sb-school. */
  setStage(stage: LifeStage): void;
  /** Sets the house on the character and on the game's own player. No events: use `getSchool().sort(player, house)`, which also fires `player:sorted`. */
  setHouse(house: House): void;
  /**
   * Change the school record, then return it. Saved and synced afterwards. Always return the
   * record: from another resource you're handed a copy, so changing it in place does nothing.
   */
  updateSchool(change: (school: SchoolRecord) => SchoolRecord): void;

  /**
   * The character's face, hair, skin and voice. `set` cleans the look, puts it on the player and
   * saves it (a barber, a mirror, a Polyjuice wear-off). Their clothes are left alone.
   */
  appearance: {
    get(): CharacterLook | null;
    set(look: CharacterLook): Result;
  };

  /**
   * Their NPC look: the game character they are played as instead of their own body (a goblin, a
   * ghost, Professor Fig), or null. It is saved with the character and put back on every time they
   * load. `set` refuses ids the server doesn't list (`characters.npcLooks` in core.json). While it
   * is on, the game draws the character whole, so worn gear and cosmetics don't show.
   */
  npcLook: {
    get(): string | null;
    set(characterId: string): Result;
    clear(): Result;
  };

  /** A toast on their screen (drawn by sb-ui). Translate it first: `player.notify(player.t('my.key'))`. */
  notify(message: string, kind?: 'info' | 'success' | 'warning' | 'error'): void;

  /** Text in this player's language, from the locales your resource registered with `sb.i18n.register`. */
  t(key: string, vars?: TranslationVars): string;
  /** The language this player sees ("en", "de"...). */
  language(): string;

  /** Open UI on the player's screen and wait for their answer (drawn by sb-ui). */
  ui: {
    /** Resolves with the picked item's value, or null if they closed it (or after 2 minutes). */
    menu(title: string, items: MenuItem[], subtitle?: string): Promise<string | null>;
    input(title: string, label: string, placeholder?: string): Promise<string | null>;
    /** True when the bar fills, false if they cancelled or left. */
    progress(label: string, ms: number): Promise<boolean>;
    /**
     * Keeps something on their HUD under the purse (the lesson that's on, a shift, a countdown)
     * until you replace it with the same key or clear it with null. Doesn't wait for anything.
     */
    track(key: string, entry: HudTrack | null): void;
  };

  /** Send something to this player's client. Read it there with `getSpellBoxClient().on(event, ...)`. */
  push(event: string, payload?: unknown): void;

  save(): Promise<void>;
}

/** Events on the shared bus. The core fires the player/account ones; the rest come from the resource named. */
export interface SpellBoxEvents {
  /** Signed in (past the login screen). accountId is the Spell-Box id. */
  'account:connected': [source: number, accountId: string];
  'account:disconnected': [source: number, accountId: string];
  'character:created': [source: number, citizenId: string];
  'player:loaded': [player: SpellBoxPlayer];
  'player:unloaded': [citizenId: string, source: number];
  'player:moneyChanged': [player: SpellBoxPlayer, account: string, amount: number, delta: number, reason: string];
  'player:jobChanged': [player: SpellBoxPlayer, job: PlayerData['job'], previous: PlayerData['job']];
  'player:gangChanged': [player: SpellBoxPlayer, gang: PlayerData['gang'], previous: PlayerData['gang']];
  'player:dutyChanged': [player: SpellBoxPlayer, onDuty: boolean];
  'player:stageChanged': [player: SpellBoxPlayer, stage: LifeStage, previous: LifeStage];
  /** Name, birthdate, nationality or Witch/Wizard pick changed (`setInfo`). */
  'player:infoChanged': [player: SpellBoxPlayer, info: CharInfo, previous: CharInfo];
  'player:itemUsed': [player: SpellBoxPlayer, item: string];
  /** The saved look changed: through `appearance.set`, or the game (and the change was kept). */
  'player:appearanceChanged': [player: SpellBoxPlayer, look: CharacterLook];
  /** Their NPC look was set, changed or taken off (null). */
  'player:npcLookChanged': [player: SpellBoxPlayer, characterId: string | null];
  /** sb-school */
  'player:sorted': [player: SpellBoxPlayer, house: House];
  /**
   * sb-school: a student who hasn't been sorted yet is in play (fired each time their character
   * loads, until they have a house). sb-sorting listens for it; without sb-sorting this is where
   * your own Sorting ceremony starts. Sort them with `getSchool().sort(player, house)`.
   */
  'player:needsSorting': [player: SpellBoxPlayer];
  /** sb-school */
  'player:lessonPassed': [player: SpellBoxPlayer, subject: string, lessonId: string, practised?: boolean];
  /** sb-school */
  'player:examRecorded': [player: SpellBoxPlayer, kind: 'owl' | 'newt', subject: string, grade: ExamGrade];
  /** sb-school */
  'player:yearAdvanced': [player: SpellBoxPlayer, year: number];
  /** sb-school */
  'player:graduated': [player: SpellBoxPlayer];
  /** sb-school */
  'school:classStarted': [subject: string, lesson: string | null, teacherSource: number];
  /** sb-school: attendees are citizen ids */
  'school:classEnded': [subject: string, lesson: string | null, attendees: string[]];
  /** sb-school: more than one winner means a tie */
  'school:houseCupWon': [winners: string[], standings: Record<string, number>];
  /** sb-spells */
  'player:spellLearned': [player: SpellBoxPlayer, spell: string];
  /** sb-spells */
  'player:spellForgotten': [player: SpellBoxPlayer, spell: string];
  /** sb-voicecast: they said an incantation and the server let the cast through. `spell` is the name their spellbook uses. */
  'player:voiceCast': [player: SpellBoxPlayer, spell: string];
  /** sb-voicecast: they switched voice casting on or off for themselves. */
  'player:voiceCastToggled': [player: SpellBoxPlayer, on: boolean];
  /** sb-leveling: XP landed (active time, or a resource's addXp). `amount` is after multipliers. */
  'player:xpGained': [player: SpellBoxPlayer, amount: number, reason: string, total: number];
  /** sb-leveling: the level went up (or down, when staff set it). Fired once per change, not once per level crossed. */
  'player:levelChanged': [player: SpellBoxPlayer, level: number, previous: number];
  /** sb-leveling: whether they count as at the keyboard changed. Away players earn no time XP. */
  'player:awayChanged': [player: SpellBoxPlayer, away: boolean];
  /** sb-billboards: a board was put up, moved or changed. `by` is the staff source, or 0 for a resource. */
  'billboards:placed': [board: BillboardInfo, by: number];
  /** sb-billboards: a board was taken down. */
  'billboards:removed': [id: string, by: number];
  /** sb-shops: a customer paid at the counter. `total` is what they paid, in Knuts. */
  'shop:purchased': [player: SpellBoxPlayer, shopId: string, lines: { item: string; count: number; price: number }[], total: number];
  /** sb-shops: a player sold something to a shop's "we buy" list. */
  'shop:sold': [player: SpellBoxPlayer, shopId: string, item: string, count: number, total: number];
  /** sb-shops: a deed shop changed hands (bought, handed on, sold back, or staff set it). Citizen ids, null for the Ministry. */
  'shop:deedChanged': [shopId: string, owner: string | null, previous: string | null];
  /** sb-admin: staff did something (kicked, banned, healed, set the weather...). The same line the staff log shows. */
  'admin:action': [activity: AdminActivity];
  /** sb-admin: a player sent a report with /report. */
  'admin:report': [report: AdminReport];
  /** sb-auror: Incarcerous landed. `by` is the officer, or null when a resource did it. */
  'auror:restrained': [target: SpellBoxPlayer, by: SpellBoxPlayer | null];
  /** sb-auror: the ropes came off. `how` says why: an officer, a struggle, custody, staff, or the time on a rope ran out. */
  'auror:released': [target: SpellBoxPlayer, by: SpellBoxPlayer | null, how: 'released' | 'escaped' | 'custody' | 'staff' | 'expired'];
  /** sb-auror: a case file was written. */
  'auror:charged': [record: AurorCase];
  /** sb-auror: someone went into a holding cell or Azkaban. */
  'auror:custody': [custody: AurorCustody];
  /** sb-auror: someone came out of custody. `early` is a pardon or staff. */
  'auror:freed': [citizenId: string, kind: 'cell' | 'azkaban', early: boolean];
  /** sb-auror: a warrant was issued, or closed (`closedAt` set). */
  'auror:warrant': [warrant: AurorWarrant];
  /** sb-auror: a case file was pardoned (the head of the Office, staff, or a court overturning it). */
  'auror:pardoned': [record: AurorCase];
  /** sb-auror: an officer called for backup. */
  'auror:backup': [officer: SpellBoxPlayer, at: { x: number; y: number; z: number }];
  /** sb-owlpost: a letter was stored. A named system sender has no citizen id. */
  'owlpost:sent': [from: string | null, to: string, id: number];
  /** sb-owlpost: the recipient was notified in play or when loading their character. */
  'owlpost:delivered': [to: string, unread: number];
  'ministry:issued': [holder: SpellBoxPlayer, record: Licence];
  'ministry:revoked': [citizenId: string, kind: LicenceKind, recordId: string];
  'ministry:exam': [citizenId: string, passed: boolean];
  'mirrors:ringing': [call: MirrorCall];
  'mirrors:connected': [call: MirrorCall];
  'mirrors:ended': [call: MirrorCall, reason: MirrorEnd];
  'mirrors:delivered': [recipientId: string, id: string];
  /** sb-auror: a crime report was opened (a robbery, a tip-off, anything a resource reported). */
  'auror:reported': [report: AurorReport];
  /** sb-auror: a crime report was closed. `caseRef` is set when it ended in a case file. */
  'auror:reportClosed': [report: AurorReport];
  /** sb-auror: something was seized in a search and went into the evidence locker. */
  'auror:seized': [evidence: AurorEvidence, officer: SpellBoxPlayer | null];
  /** sb-crime: a character was robbed while tied up. `coin` in Knuts. */
  'crime:robbed': [robber: SpellBoxPlayer, victim: SpellBoxPlayer, taken: { coin: number; items: { name: string; count: number }[] }];
  /** sb-crime: a batch came out of the cauldron (or didn't: `ok` false is a ruined brew). */
  'crime:brewed': [player: SpellBoxPlayer, recipe: string, ok: boolean];
  /** sb-crime: a fence bought from, or sold to, a character. `total` in Knuts. */
  'crime:fenced': [player: SpellBoxPlayer, fence: string, side: 'bought' | 'sold', item: string, count: number, total: number];
  /** sb-crime: a smuggling run ended. */
  'crime:smuggled': [player: SpellBoxPlayer, outcome: 'delivered' | 'late' | 'lost', pay: number];
  /** sb-potions: a cauldron was bottled. `count` is how many bottles came out. */
  /** sb-potions has started (or restarted). Define your potions, recipes and plants now; `onPotions` listens for you. */
  'potions:ready': [];
  'potions:brewed': [player: SpellBoxPlayer, recipe: string, item: string, count: number];
  /** sb-potions: a plant was picked. */
  'potions:harvested': [player: SpellBoxPlayer, plant: string, item: string, count: number];
  /** sb-potions: a potion took hold of `player`. `by` is who gave it to them, or null when they drank it themselves. */
  'potions:drunk': [player: SpellBoxPlayer, item: string, by: SpellBoxPlayer | null];
  /** sb-potions: a potion that treats something ("wounds", "poison"...) took hold. A hospital listens for this. */
  'potions:cured': [player: SpellBoxPlayer, tags: string[], item: string, by: SpellBoxPlayer | null];
  /** A connected player's language changed (they picked one, or their browser's was detected). Redo any text you keep on their screen. */
  'player:languageChanged': [source: number, language: string];
}

/** sb-housing */
export interface SpellBoxEvents {
  /** sb-housing: a character bought, mortgaged or rented a home (or was handed its deed). */
  'housing:movedIn': [homeId: string, citizenId: string, tenure: HomeTenure];
  /** sb-housing: a home's resident left. `sold` is back to the Ministry, `transferred` is the deed handed to another character (a `housing:movedIn` follows). */
  'housing:vacated': [homeId: string, citizenId: string, reason: 'sold' | 'transferred' | 'ended' | 'evicted' | 'repossessed' | 'staff'];
  /** sb-housing: the last of a mortgage was paid (an instalment, or all at once). The home is `owned` from here. */
  'housing:paidOff': [homeId: string, citizenId: string];
  /** sb-housing: a rent or mortgage payment came due. `ok` false is a missed one. Knuts. */
  'housing:payment': [homeId: string, citizenId: string, amount: number, ok: boolean];
  /** sb-housing: a key was handed out (`given` true) or taken back. */
  'housing:keyChanged': [homeId: string, citizenId: string, given: boolean];
  /** sb-housing: the front door was locked or unlocked. `by` is null for a resource; `how` is 'forced' for Alohomora or the Ministry. */
  'housing:locked': [homeId: string, locked: boolean, by: SpellBoxPlayer | null, how: 'key' | 'forced' | 'system'];
  /** sb-housing: someone walked in through "Go inside", or back out. */
  'housing:entered': [player: SpellBoxPlayer, homeId: string];
  'housing:left': [player: SpellBoxPlayer, homeId: string];
}

/**
 * A money account on a character: the purse they carry and their Gringotts vault, plus any extra
 * ones the server lists under economy.accounts in sb-core's config/core.json.
 */
export type MoneyAccount = 'purse' | 'gringotts' | (string & {});

export type CallbackHandler<I = unknown, O = unknown> = (player: SpellBoxPlayer, input: I) => O | Promise<O>;

export interface CommandOptions {
  /** What /help says about it. A locale key works too (registered with sb.i18n), so it shows in each player's language. */
  help: string;
  /** Only accounts holding this permission can run it. Staff commands don't need a loaded character. */
  permission?: string;
  studentsOnly?: boolean;
  graduatesOnly?: boolean;
  /** Usable before a character is picked (the player argument is undefined then). */
  preLogin?: boolean;
}

export type CommandHandler = (player: SpellBoxPlayer | undefined, args: string[], source: number) => void | Promise<void>;

/**
 * Runs before a new character is saved. Change `draft` however you like (house, stage, starting kit).
 * Return a string to refuse the character with that message.
 */
/**
 * Runs before a new character is saved. Return a string to refuse it, or return the (changed)
 * draft. From another resource the hook gets a copy, so changes only count if you return it.
 * `source` is the connection making the character (they have no character in play yet).
 */
export type CharacterHook = (draft: PlayerData, input: NewCharacterInput, source: number) => string | PlayerData | void | Promise<string | PlayerData | void>;

/** One step of your resource's database schema. `db` is a Kysely instance (inside a transaction on MySQL-safe statements). */
export interface Migration {
  up(db: Kysely<any>): Promise<void>;
  down?(db: Kysely<any>): Promise<void>;
}

export interface SpellBoxLogger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string, err?: unknown): void;
}

/** What `getSpellBox()` returns: the `core` export of sb-core. */
export interface SpellBoxServerApi {
  readonly version: string;
  getPlayer(source: number): SpellBoxPlayer | undefined;
  getPlayerByCitizenId(citizenId: string): SpellBoxPlayer | undefined;
  /**
   * The character in play that staff mean when they type an id in a command: a session number
   * from /id ("3"), a Spell-Box id ("SB-7KQ2MX") or a citizen id. Use this for every `<id>`
   * argument. `getPlayer` wants the game's own connection number, which nobody ever sees.
   */
  findPlayer(target: string | number | undefined): SpellBoxPlayer | undefined;
  getPlayers(): SpellBoxPlayer[];
  /** Everyone signed in, by source, whether or not they've picked a character yet. */
  getConnected(): number[];

  /** Spell-Box accounts. Every player has one; the login screen (config `accounts.login`) guards it. */
  accounts: {
    /** The account of a connected player, including one still on the login screen. */
    get(source: number): SpellBoxAccount | undefined;
    /** A connected player's source from what staff type: session number ("3") or Spell-Box id ("SB-7KQ2MX"). */
    resolve(target: string | number): number | undefined;
    /** The Spell-Box id for a session number, Spell-Box id, username or ArcaneMP account id, online or not. */
    find(query: string): Promise<string | undefined>;
    readonly loginEnabled: boolean;
    /** Disconnects a connected player (signed in or still on the login screen). The reason is what they see. */
    kick(source: number, reason: string): boolean;
    /** Everything the server knows about a connection: ids, ping, when they joined. For staff tools. */
    details(source: number): SpellBoxConnection | undefined;
    /**
     * Adds a check that runs on every join, before the login screen shows. Return a reason to turn
     * the player away (it's their kick message). sb-admin's bans use this.
     */
    gate(check: JoinGate): void;
    /** One account, online or not: login facts, linked PCs, characters. */
    profile(spellboxId: string): Promise<SpellBoxAccountProfile | undefined>;
    /** Accounts matching an id, username, linked PC or character name. */
    search(query: string, limit?: number): Promise<{ spellboxId: string; username: string | null; lastLogin: string | null; characters: string[]; online: boolean }[]>;
  };

  on<K extends keyof SpellBoxEvents>(event: K, handler: (...args: SpellBoxEvents[K]) => void): Unsubscribe;
  on(event: string, handler: (...args: any[]) => void): Unsubscribe;
  /** Fire an event on the shared bus. Name your own ones `yourresource:thing`. */
  emit<K extends keyof SpellBoxEvents>(event: K, ...args: SpellBoxEvents[K]): void;
  emit(event: string, ...args: unknown[]): void;

  /** Send something to a player's client, with or without a character loaded. */
  push(source: number, event: string, payload?: unknown): void;
  sendChat(source: number, message: string): void;

  callbacks: {
    /** Register a handler clients call with `callbacks.trigger`. Input is checked with `validate` when given. */
    register<I, O>(name: string, handler: CallbackHandler<I, O>, options?: { validate?: (input: unknown) => I; perSecond?: number }): void;
    /** Same, but usable before a character is loaded (character select and friends). */
    registerPreLogin<O>(name: string, handler: (source: number, input: unknown) => O | Promise<O>, options?: { perSecond?: number }): void;
  };

  /** The character lifecycle. sb-characters draws the screens; this is the logic underneath. */
  characters: {
    list(source: number): Promise<CharacterSummary[]>;
    create(source: number, input: NewCharacterInput): Promise<{ ok: true; citizenId: string } | { ok: false; reason: string }>;
    select(source: number, citizenId: string): Promise<Result>;
    remove(source: number, citizenId: string): Promise<boolean>;
    /** Saves and unloads their character, back to character select. */
    logout(source: number): Promise<void>;
    /** How many characters an account may have. */
    readonly max: number;
    /** Hooks run in order before a new character is saved. */
    onCreate(hook: CharacterHook): void;
    /** Settings the character creator should know about (sb-school sets `allowMatureStudents` and `sorting`; sb-sorting sets `sorting` and `sortingQuiz`). */
    setOption(key: string, value: unknown): void;
    options(): Record<string, unknown>;
    /** Who a citizen id belongs to, in play or not. */
    lookup(citizenId: string): Promise<{ citizenId: string; name: string; stage: LifeStage } | undefined>;
    /**
     * Characters by name, in play or not: "Ada Lovegood", or just a first or last name. Case doesn't
     * matter. Exact full-name matches come first; at most 20 come back. Names aren't unique, so
     * show the list and let the player pick when there is more than one.
     */
    findByName(name: string): Promise<{ citizenId: string; name: string; stage: LifeStage }[]>;
  };

  /** NPC looks: playing a character in the body of one of the game's own characters. Set one with `player.npcLook.set(id)`. */
  npcLooks: {
    /** Whether the server has them switched on. */
    readonly enabled: boolean;
    /** The game characters this server hands out. */
    list(): NpcLookChoice[];
    /** The ones players may pick for themselves while making a character. */
    creator(): NpcLookChoice[];
    isAllowed(characterId: string): boolean;
    /**
     * Shows a player one of the creator's choices on their own body before they have a character,
     * so they see what they are picking. "" puts their own body back.
     */
    preview(source: number, characterId: string): boolean;
  };

  money: {
    /** Recent entries from the money log, in Knuts. Newest first, at most 100. Name an `account` ("gringotts", "purse") to get only its lines. */
    history(citizenId: string, limit?: number, account?: string): Promise<{ account: string; delta: number; balance: number; reason: string; at: string }[]>;
    /**
     * Adds (or with a negative amount, takes) money whether or not the character is in play.
     * Use it for things like bank transfers and owl-post payments. False if it can't (unknown
     * character or account, or not enough money).
     */
    addOffline(citizenId: string, account: MoneyAccount, amount: number, reason: string): Promise<boolean>;
  };

  items: {
    get(name: string): ItemDefinition | undefined;
    all(): Record<string, ItemDefinition>;
    /**
     * Adds an item from your resource, so you don't have to ask server owners to edit items.json.
     * Items already in items.json win (owners can override yours); returns false if the name was taken.
     */
    define(name: string, item: Omit<ItemDefinition, 'name'>): boolean;
    /** Uses the item in one of the player's slots, as if they'd used it themselves. */
    use(player: SpellBoxPlayer, slot: number): Promise<boolean>;
    useable(name: string, handler: (player: SpellBoxPlayer, slot: ItemSlot) => boolean | void | Promise<boolean | void>): void;
  };

  jobs: {
    get(name: string): JobDefinition | undefined;
    all(): Record<string, JobDefinition>;
    /**
     * Adds a job that isn't in jobs.json (a resource shipping its own workplace). False when the
     * name is taken or the definition is wrong: what the owner wrote in jobs.json always wins.
     * The top grade becomes the boss if none is marked.
     */
    define(name: string, job: JobDefinition): boolean;
    /** The job everyone starts with (and goes back to when they quit or get fired). */
    readonly default: string;
  };
  gangs: {
    get(name: string): GangDefinition | undefined;
    all(): Record<string, GangDefinition>;
    /** The gang everyone starts in (config `jobs.defaultGang`, "none" out of the box). */
    readonly default: string;
  };
  /** Filled by sb-school. Jobs use it to name subjects in their exam requirements. */
  subjects: {
    get(id: string): SubjectDefinition | undefined;
    all(): Record<string, SubjectDefinition>;
    register(id: string, subject: SubjectDefinition): void;
  };

  permissions: {
    has(source: number, permission: string): boolean;
    /** Grant a role from config/core.json to an account. False if the role doesn't exist. */
    grant(accountId: string, role: string, grantedBy: string): Promise<boolean>;
    revoke(accountId: string, role: string): Promise<void>;
    /** `has` for an account id, online or not (staff tools outside the game use it). */
    hasAccount(accountId: string, permission: string): Promise<boolean>;
    /** The roles an account holds, online or not. */
    rolesOf(accountId: string): Promise<string[]>;
    /** Roles as config defines them: role -> permission patterns. */
    roles(): Record<string, string[]>;
    /** Every role granted in the database, newest first. Owners from config aren't listed. */
    holders(): Promise<{ accountId: string; role: string; grantedBy: string; at: string }[]>;
  };

  commands: {
    register(name: string, options: CommandOptions, handler: CommandHandler): void;
    /** Commands this player can use, for help screens. */
    list(source: number): { name: string; help: string }[];
  };

  /**
   * Translations. Register your resource's locales once at start; then `player.t(key)` (or
   * `sb.i18n.t(source, key)` for someone without a character yet) gives text in their language.
   */
  i18n: {
    /** Add your resource's text (every language you ship). Keys should start with your resource's own prefix. */
    register(resource: string, locales: Locales): void;
    /** Text for a connected player (by source) or in a language (by code). Falls back to English, then to the key. */
    t(target: number | string, key: string, vars?: TranslationVars): string;
    /**
     * A name from config that has a shipped translation (`items.chocolate_frog`, `jobs.auror.grade.1`).
     * If the server owner renamed it in their config, their name is used as written.
     */
    label(target: number | string, key: string, configured?: string): string;
    /**
     * Names from your own config that you ship translations for: key -> the name as configured.
     * `label()` and every page then show them translated, unless the owner renamed them.
     */
    registerLabels(labels: Record<string, string>): void;
    /** The language a connected player sees. */
    language(source: number): string;
    /** Changes a connected player's language (and saves it on their account). False if that language isn't offered. */
    set(source: number, language: string): boolean;
    /** The languages players can pick, with their names in that language. */
    languages(): { code: string; name: string; native: string }[];
    /** The server's default language. */
    readonly default: string;
  };

  /** Server console commands: `<command> args...`. */
  console: {
    register(command: string, handler: (args: string[]) => void | Promise<void>): void;
    /** Runs a registered command from a line, as if typed in the console. False when nothing registered it. */
    run(line: string): boolean;
    /** The commands registered so far. */
    list(): string[];
  };

  /** What Spell-Box loggers printed lately (the last 500 lines), and new lines as they come. */
  logs: {
    recent(limit?: number): LogLine[];
    on(handler: (line: LogLine) => void): Unsubscribe;
  };

  /**
   * The shared database. `db` is a Kysely instance that belongs to your resource (the SDK builds it
   * when you call `getSpellBox()` / `waitForSpellBox()`); make your own tables with `migrate`.
   * `execute`, `reserve` and `release` are the raw calls underneath, you shouldn't need them.
   */
  database: {
    /** Typed `any` so your own row types can be assigned from it. For checked queries: `const db = sb.database.db as Kysely<MyTables>`. */
    readonly db: any;
    readonly dialect: 'mysql' | 'sqlite';
    /** Runs your migrations once each, tracked per owner. Never edit one that has shipped; add a new one. */
    migrate(owner: string, migrations: Record<string, Migration>): Promise<void>;
    execute(sql: string, parameters?: readonly unknown[], connection?: number): Promise<{ rows: Record<string, unknown>[]; numAffectedRows?: number; insertId?: number }>;
    reserve(): Promise<number>;
    release(connection: number): void;
  };

  /** A logger that prints `[name]` and respects the core log level. */
  logger(name: string): SpellBoxLogger;
  /** A repeating timer that stops when sb-core stops. */
  every(ms: number, fn: () => void): Unsubscribe;

  /**
   * Script errors. Errors in commands, callbacks, event listeners and anything logged with
   * `logger(...).error(msg, err)` are reported for you; use `report` for the ones you catch yourself.
   * With `source` the player sees it in their red box; without, staff who are online do.
   */
  errors: {
    /** Logs it to the server console with a reference (S-XXXXXX) and returns the reference. */
    report(error: unknown, options?: { source?: number; resource?: string; context?: string }): string;
    /** The latest errors on the server, newest first (the `sberrors` console command). */
    recent(limit?: number): ErrorEntry[];
  };
}

/* =====================================================================================
 * sb-core (client)
 * ===================================================================================== */

/** What `getSpellBoxClient()` returns: the `client` export of sb-core. */
/** What sb-core itself pushes to a client, by event name. Your own `player.push(event, payload)` events are untyped. */
export interface SpellBoxClientEvents {
  /** The character in play, every time it changes. */
  data: PlayerData;
  /** `player.notify(message, kind)`. */
  notify: { message: string; kind: 'info' | 'success' | 'warning' | 'error' };
  /** The player is past the login screen (or the server has none). Their character list follows. */
  signedIn: Record<string, never>;
}

export interface SpellBoxClientApi {
  getPlayerData(): PlayerData | undefined;
  onPlayerData(handler: (data: PlayerData) => void): Unsubscribe;
  /** Things the server sent with `push`. The core's own events are typed (SpellBoxClientEvents). */
  on<K extends keyof SpellBoxClientEvents>(event: K, handler: (payload: SpellBoxClientEvents[K]) => void): Unsubscribe;
  on(event: string, handler: (payload: any) => void): Unsubscribe;
  callbacks: { trigger<O = unknown>(name: string, input?: unknown, timeoutMs?: number): Promise<O> };
  /** Answer a server-side `player.ui.*` request. Only sb-ui (or your replacement for it) needs this. */
  respond(requestId: number, value: unknown): void;
  /** Who has the mouse and keyboard. Web views go through this (see `createManagedView`), never Web.focusView. */
  focus: SpellBoxFocusApi;
  /** The red error box and the error log (see `catchErrors`). */
  errors: SpellBoxErrorsApi;
  /** The language this player sees, what they can pick, and the server owner's own wording. */
  language(): LanguageState;
  /** Runs now and whenever the language changes. */
  onLanguage(handler: (state: LanguageState) => void): Unsubscribe;
  /** Ask the server for another language (it checks the server offers it). */
  setLanguage(code: string): void;
  /** The languages the player's own system prefers, best first. sb-core uses them until they pick one. */
  detectLanguage(languages: string[]): void;
}

/* =====================================================================================
 * sb-ui (client)
 * ===================================================================================== */

/** What `getSpellBoxUi()` returns: the `ui` export of sb-ui. Swap sb-ui for your own and keep this shape. */
export interface SpellBoxUiApi {
  /** Shows a toast. Text is shown as given: translate it first. */
  notify(message: string, kind?: 'info' | 'success' | 'warning' | 'error'): void;
  /** Shows a menu and resolves with the picked item's value, or null if closed. */
  menu(title: string, items: MenuItem[], subtitle?: string): Promise<string | null>;
  /** Asks for a line of text; null if cancelled. */
  input(title: string, label: string, placeholder?: string): Promise<string | null>;
  /** Shows a progress bar; resolves true when it fills, false if cancelled. */
  progress(label: string, ms: number): Promise<boolean>;
  cancelProgress(): void;
  /** Keeps something on the HUD under the purse until replaced (same key) or cleared (null). */
  track(key: string, entry: HudTrack | null): void;
}

/** One line on the HUD's tracker: the lesson that's on, a shift, a countdown. */
export interface HudTrack {
  title: string;
  /** A second line, e.g. where it is. */
  detail?: string;
  /** Any Spell-Box glyph by name: bell, book, goblet, hourglass, case, potion... (see Glyphs & badges in the docs). */
  icon?: string;
  /** Not started yet: the HUD counts down to the start, then to the end. */
  startsInMs?: number;
  /** When it's over. The HUD counts down to it and drops the line shortly after. */
  endsInMs?: number;
}

/* =====================================================================================
 * sb-school (server)
 * ===================================================================================== */

/** What `getSchool()` returns: the `school` export of sb-school. */
export interface SpellBoxSchoolApi {
  /**
   * Puts a student in a house and fires `player:sorted`. Works once, unless `force` (staff
   * re-sort). This is the whole Sorting as far as the school is concerned: sb-sorting calls it, and
   * so can your own ceremony when you leave sb-sorting out.
   */
  sort(player: SpellBoxPlayer, house: Exclude<House, 'Unaffiliated'>, force?: boolean): Result;
  enroll(player: SpellBoxPlayer, subject: string): Result;
  /**
   * Passes a lesson (and sb-spells teaches its spell). `practised` says the student already did the
   * game's wand lesson for it, so it isn't played again.
   */
  passLesson(player: SpellBoxPlayer, subject: string, lessonId: string, options?: { practised?: boolean }): Result;
  recordExam(player: SpellBoxPlayer, kind: 'owl' | 'newt', subject: string, grade: ExamGrade): Result;
  awardPoints(player: SpellBoxPlayer, points: number, reason: string): Result;
  advanceYear(player: SpellBoxPlayer): { ok: true; year: number } | { ok: false; reason: string };
  graduate(player: SpellBoxPlayer): Result;
  addRole(player: SpellBoxPlayer, role: string): void;
  removeRole(player: SpellBoxPlayer, role: string): void;
  /** The House Cup standings this term. */
  housePoints(): Promise<Record<string, number>>;
  /** Whether this student holds a prefect role (from school.json). */
  isPrefect(player: SpellBoxPlayer): boolean;

  classes: {
    /** Starts a live class (taking over the self-run one, if that subject is on). Students who take the subject are told and guided there. */
    start(teacherSource: number, subject: string, lesson?: string): Result;
    attend(player: SpellBoxPlayer, subject?: string): Result;
    /**
     * Ends it: attendance points for everyone who stayed. With `pass` they've had the lesson's
     * theory: a lesson with a spell goes on to practice, one without is passed.
     */
    end(subject: string, pass?: boolean): { ok: true; present: number; passed: number } | { ok: false; reason: string };
    /** `auto` classes are the timetable's self-run ones, `live` ones a professor runs. */
    running(): { subject: string; lesson?: string; teacher: string; attendees: number; kind: 'auto' | 'live' }[];
  };

  /** Fixed timetable extras (school.json `timetable`), soonest first. `at` is an ISO time. */
  timetable(year?: number): { day: string; time: string; subject: string; room: string; at: string }[];

  /** Where the school day is now: the block, the in-game time ("14:20") and when this part ends (ISO). */
  day(): { kind: 'class' | 'lunch' | 'free' | 'curfew'; gameTime: string; endsAt: string; enabled: boolean };
  /** This student's next class: on now (bell gone, not seated yet) or coming up. `at` is ISO. */
  nextClass(player: SpellBoxPlayer): { subject: string; label: string; place: string; at: string; now: boolean } | null;
  /** Shows the gold route on the map, minimap and compass to a place (a subject's classroom, "library", "great_hall"...), or "next" for their next class. */
  guide(player: SpellBoxPlayer, place: string): Result;
  /** Takes the route away again. */
  clearGuide(player: SpellBoxPlayer): void;
  /** Starts the practice (the game's wand lesson) for a spell they've had the theory for. */
  practise(player: SpellBoxPlayer, which?: string): Result;

  /**
   * A character's Hogwarts record (house, O.W.L.s, N.E.W.T.s, spells, classes attended), in play
   * or not. What /transcript shows. Null for a citizen id nobody has.
   */
  transcript(citizenId: string): Promise<{
    citizenId: string; name: string; house: string; stage: string; year: number; graduatedAt: string | null;
    owls: Record<string, ExamGrade>; newts: Record<string, ExamGrade>; spells: string[]; classes: number; updatedAt: string;
  } | null>;

  /** Classrooms and other places (config/places.json). Positions in cm, radius in metres. */
  places: {
    get(id: string): { label: string; position: { x: number; y: number; z: number } | null; radius: number; region: string } | undefined;
    /** True when this player is standing in that place. */
    isIn(player: SpellBoxPlayer, id: string): boolean;
  };

  houseCup: {
    /** Ends the term: crowns the winner, keeps the result and resets every house to zero. */
    end(endedBy: string): Promise<{ winners: string[]; standings: Record<string, number>; endedAt: string }>;
    history(limit?: number): Promise<{ winners: string[]; standings: Record<string, number>; endedAt: string }[]>;
  };

  /* ---------------------------------------------------------------------------------
   * The school planner (0.2.37)
   * --------------------------------------------------------------------------------- */

  planner: {
    /**
     * Opens the school planner on this player's screen: "timetable", "cup", "record" or "staff"
     * (staff falls back to the timetable for anyone who isn't). Resolves false when they have no
     * planner (it's switched off, or their page hasn't loaded), so you can say it in chat instead.
     */
    open(player: SpellBoxPlayer, tab?: 'timetable' | 'cup' | 'record' | 'staff'): Promise<boolean>;
  };
  /** This term's latest awards and deductions, newest first (what the House Cup page lists). `points` is negative for points taken. */
  pointsLog(limit?: number): { house: string; citizenId: string; name: string; points: number; reason: string; at: string }[];
}

/* =====================================================================================
 * sb-sorting (server)
 * ===================================================================================== */

/** One line of the school supplies list, as one player sees it. */
export interface SortingSupply {
  item: string;
  /** The item's name in their language. */
  label: string;
  need: number;
  have: number;
}

/** What `getSorting()` returns: the `sorting` export of sb-sorting. */
export interface SpellBoxSortingApi {
  /** How this server sorts: `off` leaves it to staff or another resource. */
  mode(): 'random' | 'quiz' | 'choice' | 'off';
  /** Where it happens: in the character creator, or in game with /sort. */
  when(): 'creation' | 'arrival';
  /** The whole supplies list with what they carry. Empty when the server doesn't ask for supplies. */
  supplies(player: SpellBoxPlayer): SortingSupply[];
  /** True when nothing on the supplies list is missing (always true without a list). */
  hasSupplies(player: SpellBoxPlayer): boolean;
  /** Opens the Sorting Hat's screen for an unsorted student, as /sort does. */
  open(player: SpellBoxPlayer): Result;
}

/* =====================================================================================
 * sb-spells (server)
 * ===================================================================================== */

/** What `getSpells()` returns: the `spells` export of sb-spells. */
export interface SpellBoxSpellsApi {
  list(player: SpellBoxPlayer): string[];
  has(player: SpellBoxPlayer, spell: string): boolean;
  /** Teaches a spell (and plays the game's lesson when it has one). False if they already knew it. */
  /** `quiet` skips the "you learned" toast, for when you teach a batch and say so once yourself. */
  grant(player: SpellBoxPlayer, spell: string, options?: { lesson?: boolean; quiet?: boolean }): boolean;
  revoke(player: SpellBoxPlayer, spell: string): boolean;
  /** Opens the spellbook on their screen, the same as /spells or the spellbook key. */
  open(player: SpellBoxPlayer): void;
  /** Whether unlearned spells are locked (`lockSpells` in spells.json). False: everyone can cast everything. */
  locked(): boolean;
}

/* =====================================================================================
 * sb-voicecast (server)
 * ===================================================================================== */

/**
 * A rule of your own for spoken casts. Return false to refuse with the stock message, or a line of
 * text to refuse and show that instead. Anything else lets the cast through.
 */
export type VoiceCastCheck = (player: SpellBoxPlayer, spell: string) => boolean | string | void | Promise<boolean | string | void>;

/** What `getVoiceCast()` returns: the `voicecast` export of sb-voicecast. */
export interface SpellBoxVoiceCastApi {
  /** Whether this player's wand is listening for incantations: the server's switch and their own. */
  isOn(player: SpellBoxPlayer): boolean;
  /** Switches it on or off for them, without the toast /voicecast shows. */
  setOn(player: SpellBoxPlayer, on: boolean): void;
  /** Adds a rule every spoken cast has to pass: no magic in the Great Hall, a duel that allows three spells. */
  canCast(check: VoiceCastCheck): void;
}

/* =====================================================================================
 * sb-jobs (server)
 * ===================================================================================== */

/** What `getJobs()` returns: the `jobs` export of sb-jobs. */
export interface SpellBoxJobsApi {
  /** Runs one round of wages now. Normally on a timer. */
  payday(): void;
  /** Signs up for an open job (on the job board) at its lowest grade. */
  apply(player: SpellBoxPlayer, job: string): Result;
  /** Quits back to the default job. */
  quit(player: SpellBoxPlayer): Result;
  /** A boss offers someone a job at grade 0 in their own job. Resolves once the other player answers. */
  hire(boss: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result>;
  /** A boss moves an employee to another grade below their own. */
  setGrade(boss: SpellBoxPlayer, target: SpellBoxPlayer, grade: number): Result;
  fire(boss: SpellBoxPlayer, target: SpellBoxPlayer): Result;
  /** True for the top grade of their job (and any grade marked isBoss): they get the staff page. */
  isBoss(player: SpellBoxPlayer): boolean;
  /** Opens the jobs page on their screen ('job', 'work', 'board' or 'staff'). */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
  /** A boss promotes, demotes or fires someone by citizen id, in town or away (queued until they next play). */
  manage(boss: SpellBoxPlayer, citizenId: string, action: { fire: true } | { grade: number }): Promise<Result & { queued?: boolean }>;
  /** Milliseconds until the next round of wages. */
  nextPayday(): number;
}

/** sb-creatures: a snapshot of a pen. The meters run from 0 (needs care) to 100. */
export interface CreaturePen {
  id: string;
  species: string;
  x: number;
  y: number;
  z: number;
  area: string;
  world: number;
  hunger: number;
  grooming: number;
  /** How settled the creature is, 0 (restless) to 100. Calming it is the key game. */
  calm: number;
}

/** sb-creatures: a wild ground, where one wild creature roams until somebody tames it. */
export interface CreatureWild {
  id: string;
  species: string;
  x: number;
  y: number;
  z: number;
  area: string;
  world: number;
  /** roaming: there to be tamed. following: walking with its tamer. away: bolted or gone home, back later. */
  state: 'roaming' | 'following' | 'away';
}

/** How a round of the key game ended. cancelled: they backed away, left, or the game is switched off. */
export type CreatureGameOutcome = 'won' | 'lost' | 'cancelled';

export interface SpellBoxCreaturesApi {
  pens(): CreaturePen[];
  wilds(): CreatureWild[];
  /**
   * Runs the key game (press the key shown before the ring closes) on a player's screen, for your
   * own resource: shearing, milking, a lesson. `level` is a level name from creatures.json;
   * leave it out and `species` picks one. Resolves once the run is decided.
   */
  play(player: SpellBoxPlayer, options: { title: string; species?: string; level?: string }): Promise<CreatureGameOutcome>;
}

/* =====================================================================================
 * sb-jobs: rounds of work (task routes)
 * ===================================================================================== */

/** A point a round can send a worker to. World cm (what /getloc prints). */
export interface JobTaskPoint {
  id: string;
  /** Where it is, in words: "Charms classroom". */
  label: string;
  x: number;
  y: number;
  z: number;
  /** The map it's on, when that isn't the open world. */
  area?: string;
  /** How close they have to stand, in cm. Left out: sb-jobs' `tasks.reach`. */
  radius?: number;
}

/** One kind of round a job offers. */
export interface JobTaskRound {
  id: string;
  label: string;
  /** What's done at each point: the progress bar's text. */
  action: string;
  /** A Spell-Box glyph by name. */
  icon?: string;
  /** The pool (or pools) the stops are picked from at random. "@shops" is every counter sb-shops knows. */
  pool: string | string[];
  /** How many points a round visits (1 to 12). */
  stops: number;
  /** Paid when the round is finished, on top of the wage. Knuts, or a string like "5g". */
  bonus: number | string;
  /** How long the bar takes at each point. Left out: sb-jobs' `tasks.holdSeconds`. */
  holdSeconds?: number;
  /** A delivery: the round starts with one stop from this pool. */
  pickup?: string;
  pickupAction?: string;
  /** A round against the clock; late pays less. */
  timeLimitSeconds?: number;
  /** The lowest grade that may start it. */
  minGrade?: number;
}

/** A job's work, as plain data: pools of points and the rounds that draw from them. */
export interface JobTaskRoute {
  /** What the job involves, for the job board. */
  about?: string;
  pools: Record<string, JobTaskPoint[]>;
  rounds: JobTaskRound[];
}

/** A round under way (or just finished), as events and `tasks.active` hand it out. Knuts. */
export interface JobRoundInfo {
  job: string;
  round: string;
  label: string;
  icon: string;
  /** A student doing it as a chore, without holding the job. */
  chore: boolean;
  total: number;
  done: number;
  pay: number;
  startedAt: string;
  /** Milliseconds left on the clock, or null when the round has none. */
  endsInMs: number | null;
  /** Where they're headed now; null once the round is over. */
  point: (JobTaskPoint & { action: string }) | null;
  stops: { label: string; done: boolean }[];
}

export interface SpellBoxJobTasksApi {
  /**
   * Gives a job its work. The job must exist in jobs.json, and a route from sb-jobs' own
   * config/routes.json wins. Pass your resource's name so the route is easy to trace.
   */
  register(job: string, route: JobTaskRoute, resource?: string): Result;
  /** Takes a registered route away again (rounds under way are dropped). False for config routes. */
  unregister(job: string): boolean;
  /** Every route, with the points staff placed in game merged in. */
  routes(): Record<string, { about?: string; pools: Record<string, JobTaskPoint[]>; rounds: (Omit<JobTaskRound, 'bonus'> & { bonus: number })[] }>;
  /** Starts a round for this player: the one named, or any of theirs that has somewhere to go. Same checks as the job page. */
  start(player: SpellBoxPlayer, round?: string, job?: string): Result;
  /** Does the task at the point they're standing at. Resolves when the bar is done. */
  work(player: SpellBoxPlayer): Promise<Result>;
  /** Drops their round, unpaid. False when there is none. */
  cancel(player: SpellBoxPlayer): boolean;
  active(player: SpellBoxPlayer): JobRoundInfo | null;
  /** Adds a point to a pool, as /jobpoint add does. Saved in the database. */
  addPoint(job: string, pool: string, point: Omit<JobTaskPoint, 'id'> & { id?: string }): Promise<Result & { id?: string }>;
  removePoint(job: string, pool: string, id: string): Promise<Result>;
}

export interface SpellBoxJobsApi {
  /** Rounds of work: task routes, and the rounds players are on. */
  tasks: SpellBoxJobTasksApi;
}

export interface SpellBoxEvents {
  /** sb-jobs: a worker set off on a round. */
  'jobs:roundStarted': [player: SpellBoxPlayer, round: JobRoundInfo];
  /** sb-jobs: a point was done. `done` counts from 1. */
  'jobs:pointDone': [player: SpellBoxPlayer, round: JobRoundInfo, done: number];
  /** sb-jobs: the last point was done and the piece-work paid. `pay` is what landed, in Knuts (after the hourly cap). */
  'jobs:roundFinished': [player: SpellBoxPlayer, round: JobRoundInfo, pay: number];
  /** sb-jobs: a round ended unpaid (abandoned, off duty, timed out, hauled off by the Patrol). */
  'jobs:roundAbandoned': [player: SpellBoxPlayer, round: JobRoundInfo];
}

/* =====================================================================================
 * sb-gringotts (server)
 * ===================================================================================== */

export type BankResult = { ok: true; message: string } | { ok: false; reason: string };

/** A letter sent by a trusted server resource through sb-owlpost. */
export interface OwlLetter {
  /** Citizen id for replies, or a display name. Defaults to the Owl Post Office. */
  from?: string | { name: string };
  /** The recipient's citizen id, even when away. */
  to: string;
  /** Optional heading shown in the list of letters. */
  subject?: string;
  /** The letter itself. Blank letters are refused. */
  body: string;
  /** New items granted by the resource. Nothing is taken from a sender's satchel. */
  items?: {
    /** Registered item name. */
    name: string;
    /** Quantity in this stack. */
    count: number;
    /** Item properties to preserve when collected. */
    metadata?: Record<string, unknown>;
  }[];
}

/** What `getOwlPost()` returns, the `owlPost` export of sb-owlpost. */
export interface SpellBoxOwlPostApi {
  /** Deliver a system letter without charging postage. */
  send(letter: OwlLetter): Promise<Result>;
  /** Number of unopened letters for this character. */
  unread(citizenId: string): Promise<number>;
}

/** What `getGringotts()` returns: the `gringotts` export of sb-gringotts. Amounts in Knuts. */
export interface SpellBoxGringottsApi {
  deposit(player: SpellBoxPlayer, amount: number): BankResult;
  withdraw(player: SpellBoxPlayer, amount: number): BankResult;
  /** Sends money from the player's vault to another character's, in play or not. */
  transfer(player: SpellBoxPlayer, toCitizenId: string, amount: number, note?: string): Promise<BankResult>;
  /** The goblins' cut on a transfer of this size. */
  fee(amount: number): number;
  /** What a transfer would cost and who it would reach, without moving anything. */
  quote(player: SpellBoxPlayer, toCitizenId: string, amount: number): Promise<GringottsQuote>;
  /** The latest vault lines, newest first (at most 50). */
  statement(player: SpellBoxPlayer, limit?: number): Promise<GringottsStatementLine[]>;
  /** Opens the counter on the player's screen ('counter', 'send' or 'statement'). */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
  /** How much of today's transfer allowance (`dailyLimit` in config) this character has used, in Knuts. */
  sentToday(player: SpellBoxPlayer): number;
  /** Puts the teller spots from config on the 3rd eye again. sb-gringotts does this itself; only needed after a restart of your own making. */
  attachEye(): number;
}

/** What a statement line is. Wages (sb-jobs) and fines (sb-auror) are recognised in every shipped language. */
export type GringottsLineKind = 'wage' | 'fine' | 'transferIn' | 'transferOut' | 'deposit' | 'withdrawal' | 'refund' | 'other';
/** One line of a vault statement. Amounts in Knuts. */
export interface GringottsStatementLine { at: string; delta: number; balance: number; reason: string; kind: GringottsLineKind }
export type GringottsQuote = { ok: true; to: string; name: string; amount: number; fee: number; total: number; after: number } | { ok: false; reason: string };

/* =====================================================================================
 * sb-leveling (server)
 * ===================================================================================== */

/** Where a character is on the ladder. XP is total XP earned, never reset by a level-up. */
export interface LevelInfo {
  level: number;
  /** Total XP. */
  xp: number;
  /** XP earned since this level started, and how much this level takes. Both 0 at the top. */
  into: number;
  needed: number;
  /** 0 to 1 through this level (1 at the top). */
  progress: number;
  maxLevel: number;
  /** The title for this level ("Apprentice"), from config `titles`. */
  title: string;
  /** The next title up and the level it comes at, or null when there is none left. */
  next: { level: number; title: string } | null;
  /** Minutes of active play this character has, lifetime. */
  activeMinutes: number;
  /** True while they're not counted as at the keyboard (no time XP). */
  away: boolean;
}

/** Options for `addXp`. */
export interface XpOptions {
  /** Skip the little "+XP" note on their screen. */
  silent?: boolean;
  /** Give exactly this much: no double-XP weekend, no house bonus. Staff tools. */
  skipModifiers?: boolean;
  /** Who is giving it, like "sb-jobs:rounds" or "my-quests:daily". Needed for a cap. */
  source?: string;
  /** Most XP an hour one character gets from `source`. 0 or left out: no cap (unless the server's config sets one). */
  hourlyCap?: number;
}

/** What `addXp` did. */
export interface XpResult {
  /** XP that landed, after the cap and the modifiers. */
  gained: number;
  level: number;
  levelsGained: number;
  /** True when a cap held some or all of it back. */
  capped?: boolean;
  /** What's left under the source's cap this hour, after this. Left out when nothing caps it. */
  capLeft?: number;
}

/** A multiplier or bonus: gets the XP about to land and returns what should land instead. */
export type XpModifier = (player: SpellBoxPlayer, amount: number, reason: string) => number;

/**
 * Runs when a character reaches a new level (once for every level crossed). Return a line (or
 * lines) to show on their level-up screen, like "The Ministry sends 10 Galleons".
 */
export type LevelUpHandler = (player: SpellBoxPlayer, level: number) => string | string[] | void | Promise<string | string[] | void>;

/** What `getLeveling()` returns: the `leveling` export of sb-leveling. */
export interface SpellBoxLevelingApi {
  get(player: SpellBoxPlayer): LevelInfo;
  level(player: SpellBoxPlayer): number;
  /**
   * Gives XP (quests, events, a job well done). Goes through modifiers first. Plays the level-up
   * for every level crossed. `reason` is what the player reads next to "+XP", so hand it over in
   * their language (`player.t(...)`).
   *
   * Anything a player can repeat (a job round, a lesson, a mini-game) should name its `source` and an
   * `hourlyCap`: the most XP one character gets from that source in any 60 minutes. What's over the
   * cap isn't given (`capped` is true, `gained` is what did land, possibly 0). The cap counts the
   * amount you asked for, before modifiers, so a double-XP weekend still doubles what gets through.
   * It follows the character through a relog, and server owners can override it per source in
   * config/leveling.json (`xpCaps.sources`).
   */
  addXp(player: SpellBoxPlayer, amount: number, reason: string, options?: XpOptions): XpResult;
  /**
   * How much XP this character can still get from a source this hour. `hourlyCap` is the cap you
   * would pass to `addXp`. Infinity when nothing caps it. For "you've learned all you can for now".
   */
  xpLeft(player: SpellBoxPlayer, source: string, hourlyCap?: number): number;
  /**
   * Vouches for a player being at the keyboard right now: they're in your lesson, on your job round,
   * in your mini-game. Counts like a chat line or a spell cast for time XP, and brings them back
   * from away. Call it when they do something, not on a timer.
   */
  touch(player: SpellBoxPlayer): void;
  /** Takes XP away (never below 0). Can lower the level. */
  removeXp(player: SpellBoxPlayer, amount: number, reason: string): { level: number };
  /** Puts them at the start of a level. Staff tools; no level-up rewards run. */
  setLevel(player: SpellBoxPlayer, level: number, reason: string): { level: number };
  /** Total XP needed to reach a level (level 1 is 0). */
  xpFor(level: number): number;
  /** The level that a total XP lands on. */
  levelFor(xp: number): number;
  title(level: number): string;
  /** Change the XP before it lands: double-XP weekends, a house bonus. Returns a function that removes it. */
  addModifier(modifier: XpModifier): () => void;
  /** Hook a level-up (rewards, unlocks, an announcement). Returns a function that removes it. */
  onLevelUp(handler: LevelUpHandler): () => void;
  /** Whether time XP is counting for them right now. */
  isAway(player: SpellBoxPlayer): boolean;
  /** A character's level, in play or not. Null for a citizen id nobody has. */
  lookup(citizenId: string): Promise<{ level: number; xp: number; activeMinutes: number } | null>;
  /** The top characters by XP. */
  top(limit?: number): Promise<{ citizenId: string; name: string; level: number; xp: number }[]>;
  /** Plays the level-up screen and effects for this player without changing anything (testing, a cutscene). */
  celebrate(player: SpellBoxPlayer, from: number, to: number, lines?: string[]): void;
}

/* =====================================================================================
 * sb-billboards (server)
 * ===================================================================================== */

/** What a board shows. Images come from sb-billboards/images/; designs are the built-in pages. */
export type BillboardContent =
  | { kind: 'image'; file: string }
  | { kind: 'template'; template: 'notice' | 'wanted' | 'sign' | 'prophet' | 'housecup'; fields: Record<string, string>; animated?: boolean; width?: number; height?: number }
  | { kind: 'link'; url: string; fit?: 'cover' | 'contain'; width?: number; height?: number }
  | { kind: 'url'; url: string; width?: number; height?: number };

export interface BillboardInfo {
  /** Short id, like "b7k2qm". Staff see it in the panel. */
  id: string;
  /** The board model's name (config/billboards.json `models`, or one picked in game). */
  model: string;
  /** A name staff gave it, for lists. */
  label: string;
  /** The map it's on, as player.location().areaId names it ("Overland" for the open world). */
  area: string;
  /** The middle of the picture, world cm. */
  centre: { x: number; y: number; z: number };
  /** Compass direction the picture faces, degrees (0 = +X). */
  facing: number;
  scale: number;
  content: BillboardContent;
  /** Network id of the board's mesh right now (changes when it's moved), or 0 while it isn't spawned. */
  entity: number;
}

export interface BillboardModelInfo {
  label: string;
  mesh: string;
  slot: number;
  parameter: string;
  size: { width: number; height: number; depth: number };
  pivotUp: number;
  faceYaw: number;
  material?: string;
}

/** What `getBillboards()` returns: the `billboards` export of sb-billboards. */
export interface SpellBoxBillboardsApi {
  list(): BillboardInfo[];
  get(id: string): BillboardInfo | undefined;
  /** Puts up a board. Same checks as staff get (model exists, content is fine, under maxBoards). */
  create(board: { model: string; centre: { x: number; y: number; z: number }; facing: number; scale?: number; content: BillboardContent; label?: string; area?: string }): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  /** Changes what's on it, its name or its size. Leaves the rest alone. */
  update(id: string, changes: { content?: BillboardContent; label?: string; scale?: number }): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Moves it. */
  move(id: string, to: { centre: { x: number; y: number; z: number }; facing: number; area?: string }): Promise<{ ok: true } | { ok: false; reason: string }>;
  remove(id: string): Promise<boolean>;
  models(): Record<string, BillboardModelInfo>;
}

/* =====================================================================================
 * sb-3rdeye (server and client)
 * ===================================================================================== */

export interface EyeVec3 { x: number; y: number; z: number }

/** What the 3rd eye can be pointed at. `character` is a scripted character (not a player). */
export type EyeEntityType = 'player' | 'npc' | 'worldObject' | 'beast' | 'character';

/** Which things a set of options goes on. The `add*` shortcuts build these for you. */
export type EyeTarget =
  | { type: 'global'; entityType: EyeEntityType | 'any' }
  | { type: 'entity'; ids: number[] }
  /** Server only: world objects whose mesh path matches. */
  | { type: 'model'; models: string[]; match?: 'exact' | 'contains' }
  /** The map's own placed objects, by their LevelObjects key (`/3rdeye debug` shows it). */
  | { type: 'levelObject'; keys: string[] }
  | { type: 'sphere'; center: EyeVec3; radius: number; areaId?: string }
  | { type: 'box'; center: EyeVec3; size: EyeVec3; heading?: number; areaId?: string };

/** What the eye landed on. */
export interface EyeHit {
  entity: { type: EyeEntityType; id: number } | null;
  levelObject: string | null;
  location: EyeVec3;
}

/** Handed to every server `canInteract` and `onSelect`. */
export interface EyeContext {
  /** The one looking. */
  player: SpellBoxPlayer;
  /** When the eye is on another player: their character. Null for everything else. */
  target: SpellBoxPlayer | null;
  /**
   * What's under the eye, or null for zones and level objects. A plain copy: look the live game
   * object up by `id` if you need it (`NPCManager.getAll().find(n => n.id === ctx.entity.id)`).
   */
  entity: { type: EyeEntityType; id: number; position: EyeVec3; modelPath: string | null } | null;
  hit: EyeHit;
  /** Player to target, in cm, measured on the server. */
  distance: number;
  registrationId: string;
  /** The option's name. For an option inside a sub-menu: the names from the top down, joined with "/". */
  option: string;
  args: unknown;
  /**
   * What the player answered to the option's `prompt`, in `onSelect` and `serverEvent` only. With one
   * prompt it is that answer; with a list of prompts it is the list of answers, in order.
   * A `coins` answer is in Knuts, a `player` answer is that Spell-Box player, `confirm` is `true`.
   */
  input?: unknown;
  /** The same answers, always as a list (empty without a prompt). */
  inputs?: unknown[];
}

/** One choice of a `choice` prompt. `label` and `description` can be locale keys. */
export interface EyeChoice { value: string; label: string; description?: string }

/**
 * A question sb-3rdeye asks the player after they pick an option and before `onSelect` runs.
 * `title` defaults to the option's label; `title`, `label` and `placeholder` can be locale keys.
 * Closing the question cancels the pick: nothing runs and no cooldown starts. After the last answer
 * the server checks the target, the distance, `canInteract` and `disabled` once more.
 */
export type EyePrompt =
  /** A line of text. Trimmed, cut to `maxLength` (200 by default). Empty cancels unless `optional`. */
  | { type: 'text'; title?: string; label: string; placeholder?: string; maxLength?: number; optional?: boolean }
  /** A whole number between `min` (1 by default) and `max`. A function gets the same context as `canInteract`. */
  | { type: 'number'; title?: string; label: string; placeholder?: string; min?: number; max?: number | ((ctx: EyeContext) => number) }
  /** An amount of coin as players type it ("2g 5s"), handed to you in Knuts. `min` and `max` are in Knuts. */
  | { type: 'coins'; title?: string; label: string; placeholder?: string; min?: number; max?: number | ((ctx: EyeContext) => number) }
  /** Pick one from a list. A function builds the list for this player and target when they pick. */
  | { type: 'choice'; title?: string; label?: string; choices: EyeChoice[] | ((ctx: EyeContext) => EyeChoice[] | Promise<EyeChoice[]>) }
  /**
   * Pick a player standing within `radius` cm (500 by default) of the one looking. Never themselves, and
   * not the player under the eye unless `includeTarget`. `filter` narrows it down (same house, on duty...).
   */
  | { type: 'player'; title?: string; label?: string; radius?: number; includeTarget?: boolean; filter?: (candidate: SpellBoxPlayer, ctx: EyeContext) => boolean }
  /** "Are you sure?" with a yes and a no. Anything but yes cancels. */
  | { type: 'confirm'; title?: string; text: string; yes?: string; no?: string };

/**
 * How long before an option can be picked again, in seconds. While it runs the option stays on the
 * menu, greyed out, with the time left. `per` says who shares it: `'player'` (the default) is the
 * picking player on anything, `'pair'` is this player on this one target, `'target'` is everybody on
 * this target (a crate that has just been searched).
 */
export type EyeCooldown = number | { seconds: number; per?: 'player' | 'pair' | 'target'; reason?: string };

export interface EyeOption {
  /** Unique within its registration. */
  name: string;
  /** The text on the menu. */
  label: string;
  /** A Spell-Box glyph by name (see Glyphs & badges in the docs), an emoji, or an image URL. */
  icon?: string;
  /** How close they have to be, in cm. Defaults to `defaultDistance` in config. */
  distance?: number;
  /** Lower comes first, then alphabetical. Use it as a priority when many resources add options to the same thing. */
  order?: number;
  /**
   * A heading the option sits under ("School staff", "Patrol"), a locale key or plain text. Options
   * with the same heading are kept together, whichever resource added them. Without one the option
   * goes in the unnamed group at its `order`.
   */
  group?: string;
  /**
   * A sub-menu: picking this option opens these instead of running anything (its own `onSelect`,
   * events and `prompt` are ignored). The parent's `canInteract` and `disabled` cover the whole
   * sub-menu, each child has its own as well, and a parent with nothing to show is hidden. A child
   * without a `distance` takes its parent's.
   */
  children?: EyeOption[];
  /** Ask for an amount, some text, a choice, a nearby player or a yes before `onSelect`. See EyePrompt. */
  prompt?: EyePrompt | EyePrompt[];
  /** Seconds before it can be picked again, or `{ seconds, per }`. Starts when `onSelect` runs; return `false` from `onSelect` to not start it. */
  cooldown?: EyeCooldown;
  args?: unknown;
  /** Hide the option unless this says yes. Runs when they look, and again when they pick. Keep it quick. */
  canInteract?: (ctx: EyeContext) => boolean | Promise<boolean>;
  /**
   * Keep the option on the menu but greyed out. `true` greys it with a generic reason, a string is the
   * reason shown under it, and a function decides each look (return a falsy value to leave it usable).
   * The server refuses a greyed-out pick and tells the player why.
   */
  disabled?: boolean | string | ((ctx: EyeContext) => boolean | string | null | undefined | Promise<boolean | string | null | undefined>);
  /** Runs on the server when they pick it. Return `false` when nothing happened, so the option's cooldown doesn't start. */
  onSelect?: (ctx: EyeContext) => void | boolean | Promise<void | boolean>;
  /** Fired on the Spell-Box bus with the context: `sb.on(serverEvent, (ctx) => ...)`. */
  serverEvent?: string;
  /** Pushed to the picking player's client: `getSpellBoxClient().on(clientEvent, ({ option, args, hit }) => ...)`. */
  clientEvent?: string;
}

/** `resource` is your resource's name: your options go away by themselves when it stops. Same `id` again replaces. */
export interface EyeMeta {
  resource?: string;
  id?: string;
  match?: 'exact' | 'contains';
  /** A heading for every option in this call that doesn't name its own `group`. */
  group?: string;
  /** Added to the `order` of every option in this call: one number to move a whole resource's options up or down. */
  order?: number;
}

/** What `getThirdEye()` returns: the `eye` export of sb-3rdeye on the server. */
export interface SpellBoxThirdEyeApi {
  add(target: EyeTarget, options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  /** Every other player (never yourself). `ctx.target` is their character. */
  addGlobalPlayer(options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addGlobalNpc(options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addGlobalBeast(options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addGlobalObject(options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addGlobalCharacter(options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  /** Specific entities by network id. */
  addEntity(ids: number | number[], options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  /** World objects by mesh path (`meta.match`: 'exact' by default, or 'contains'). */
  addModel(models: string | string[], options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addLevelObject(keys: string | string[], options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addSphereZone(zone: { center: EyeVec3; radius: number; areaId?: string }, options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  addBoxZone(zone: { center: EyeVec3; size: EyeVec3; heading?: number; areaId?: string }, options: EyeOption | EyeOption[], meta?: EyeMeta): string;
  remove(id: string): boolean;
  removeOption(id: string, names: string | string[]): boolean;
  removeResource(resource: string): number;
  /** Switch the eye off (or back on) for one player: cuffed, in a cutscene, mid-duel. */
  setPlayerEnabled(player: SpellBoxPlayer, enabled: boolean): void;
  /** Every registration, for debugging. */
  list(): { id: string; resource: string | null; target: EyeTarget; options: string[] }[];
  /**
   * Seconds left on an option's cooldown for this player (0 when it can be picked). `targetKey` is
   * only needed for `per: 'pair'` and `'target'` cooldowns: the other player's citizen id,
   * `"<type>:<id>"` for an entity, the level object key, or the registration id for a zone.
   */
  cooldownLeft(player: SpellBoxPlayer, registrationId: string, option: string, targetKey?: string): number;
  /** Ends an option's cooldowns early: for one player, or for everybody when `player` is left out. */
  clearCooldown(registrationId: string, option: string, player?: SpellBoxPlayer): void;
}

/** Handed to a client-only option. */
export interface EyeLocalContext {
  hit: EyeHit;
  distance: number;
  registrationId: string;
  option: string;
  args: unknown;
}

export interface EyeLocalOption {
  name: string;
  label: string;
  icon?: string;
  distance?: number;
  order?: number;
  /** A heading the option sits under. Plain text (translate it yourself on the client). */
  group?: string;
  args?: unknown;
  canInteract?: (ctx: EyeLocalContext) => boolean | Promise<boolean>;
  /** Keep it on the menu, greyed out: `true`, or the reason as text. A function decides each look. */
  disabled?: boolean | string | ((ctx: EyeLocalContext) => boolean | string | null | undefined);
  onSelect?: (ctx: EyeLocalContext) => void | Promise<void>;
  /** Fired on this client's own bus: Events.emit(event, ctx). */
  event?: string;
  /** Sent to the server with Events.emitServer(serverEvent, { option, args, hit }). Check it there like any client message. */
  serverEvent?: string;
}

/** What `Imports.get('sb-3rdeye').eye` is in a client script. */
export interface SpellBoxThirdEyeClientApi {
  /** Options only this client sees, for things that need no server (a sound, a look). Not for `model` targets. */
  addLocal(target: Exclude<EyeTarget, { type: 'model' }>, options: EyeLocalOption | EyeLocalOption[], meta?: EyeMeta): string;
  removeLocal(id: string): boolean;
  /** Hold the eye off from your resource (your own screen is open). Each holder counts separately. */
  setEnabled(enabled: boolean, holder?: string): void;
  isActive(): boolean;
  close(): void;
}

/* =====================================================================================
 * sb-admin (server)
 * ===================================================================================== */

/** One thing staff did, as the staff log shows it. `via` is where they did it from. */
export interface AdminActivity { at: string; by: string; via: 'game' | 'web' | 'console'; action: string; target: string | null; detail: string }

/**
 * A ban, warn, kick, staff note or character edit. `ref` is what staff and players quote
 * (B-7KQ2MX). Edits (E-...) are staff changing a character: school year, house, job, name...
 */
export interface AdminRecord {
  ref: string;
  kind: 'ban' | 'warn' | 'kick' | 'note' | 'edit';
  accountId: string | null;
  targetName: string;
  reason: string;
  authorName: string;
  createdAt: string;
  /** Bans: null is permanent. */
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface AdminReport {
  ref: string;
  reporterId: string;
  reporterName: string;
  targetId: string | null;
  targetName: string | null;
  message: string;
  status: 'open' | 'claimed' | 'closed';
  createdAt: string;
}

export type AdminResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * What `getAdmin()` returns: sb-admin's `admin` export. For resources that need staff powers
 * without a staff member, like an anticheat or a Discord bot. `by` is the name in the history
 * (defaults to "Server"). These skip permission checks: your resource is trusted.
 */
export interface SpellBoxAdminApi {
  /** Target: a session number, Spell-Box id, username or citizen id. Duration: "30m", "6h", "3d", "2w", "1mo" or "perm". */
  ban(target: string | number, duration: string, reason: string, by?: string): Promise<AdminResult>;
  unban(ref: string, reason?: string, by?: string): Promise<AdminResult>;
  kick(target: string | number, reason: string, by?: string): Promise<AdminResult>;
  /** They get the warning screen now, or the next time they join. */
  warn(target: string | number, reason: string, by?: string): Promise<AdminResult>;
  note(target: string | number, text: string, by?: string): Promise<AdminResult>;
  announce(text: string, by?: string): Promise<AdminResult>;
  /** The ban in force on this Spell-Box id, or null. */
  banOf(accountId: string): AdminRecord | null;
  /** Bans, warns, kicks, notes and character edits on an account, newest first. */
  history(accountId: string): Promise<AdminRecord[]>;
  /** Restart the server in this many minutes (players get warned). */
  restart(minutes: number, reason?: string): Promise<AdminResult>;
  /**
   * Adds a line to the staff activity log (and fires `admin:action`), for things done outside the
   * staff menu that staff should see, like an arrest or a pardon. `by` is who did it.
   */
  log(action: string, target: string | null, detail: string, by?: string): void;
}

/* =====================================================================================
 * sb-auror (server)
 * ===================================================================================== */

/** What an officer can be allowed to do. config/auror.json unlocks each one at a grade per job. */
export type AurorPower = 'restrain' | 'escort' | 'search' | 'wand' | 'cell' | 'fine' | 'azkaban' | 'warrant' | 'records' | 'pardon';

/** A case file. Money in Knuts. */
export interface AurorCase {
  /** What everyone quotes: C-7KQ2MX. */
  ref: string;
  citizenId: string;
  suspect: string;
  officer: string;
  officerCitizenId: string | null;
  /** Charge ids from config `charges`. */
  charges: string[];
  notes: string;
  fine: number;
  /** What actually came out of their purse and vault. Less than `fine` when they couldn't pay it all. */
  finePaid: number;
  /** Azkaban (or holding cell) minutes handed out. */
  minutes: number;
  outcome: 'caution' | 'fine' | 'cell' | 'azkaban';
  createdAt: string;
  pardonedAt: string | null;
  pardonedBy: string | null;
}

export interface AurorWarrant {
  /** W-7KQ2MX */
  ref: string;
  citizenId: string;
  suspect: string;
  charges: string[];
  reason: string;
  /** Knuts, shown on the poster. Paying it out is up to the Office. */
  reward: number;
  issuedBy: string;
  createdAt: string;
  closedAt: string | null;
  closedBy: string | null;
  /** "served" when they were brought in, otherwise what was typed. */
  closedReason: string | null;
}

/** Someone in a holding cell or Azkaban. Only time online counts down. */
export interface AurorCustody {
  citizenId: string;
  name: string;
  kind: 'cell' | 'azkaban';
  /** The cell's name, or "azkaban". */
  place: string;
  secondsLeft: number;
  caseRef: string | null;
  since: string;
}

/** How bad a piece of contraband is, the way the Ministry files it: 1 is Class C (a fine), 2 Class B, 3 Class A (the dark stuff). */
export type ContrabandSeverity = 1 | 2 | 3;

/** An item the Ministry doesn't want anyone carrying. */
export interface AurorContraband {
  item: string;
  severity: ContrabandSeverity;
  /** The charge (from config `charges`) an officer would usually pick for it. */
  charge: string | null;
  /** Who flagged it: "config" for auror.json, otherwise the resource. */
  source: string;
}

/** How someone is tied up right now. */
export interface AurorRestraint {
  /** Incarcerous (an officer or the Ministry), or a binding rope someone else's resource used. */
  kind: 'incarcerous' | 'rope';
  /** Who did it, as the logs name them. Null for the Ministry. */
  by: string | null;
  since: string;
  escorted: boolean;
  /** When the ropes come off by themselves, or null when they don't. */
  secondsLeft: number | null;
}

export interface AurorRestrainOptions {
  /** "rope" is an ordinary binding: no cast, and anyone can cut it. Default "incarcerous". */
  kind?: AurorRestraint['kind'];
  /** The ropes fall away by themselves after this long. */
  maxSeconds?: number;
  /** Who did it, for the staff log and `restraint().by`, when there's no officer. */
  label?: string;
  /** Don't tell the target (your resource has its own words for it). */
  quiet?: boolean;
}

/** A crime report: something happened, and the Office may want to look into it. */
export interface AurorReport {
  /** R-7KQ2MX */
  ref: string;
  /** What sort of thing: "robbery", "smuggling", "contraband"... Free text, lower case. */
  kind: string;
  /** One line on what happened. */
  summary: string;
  /** Where, in words. */
  where: string;
  position: { x: number; y: number; z: number } | null;
  /** What a witness could say about who did it. Never a name. */
  description: string;
  /** The suspect an officer linked to it. */
  suspectCitizenId: string | null;
  suspectName: string | null;
  /** The resource that reported it, or the officer who wrote it up. */
  source: string;
  status: 'open' | 'closed';
  /** "charged", "cold", or what the officer wrote when closing it. */
  outcome: string | null;
  /** The case file it ended in. */
  caseRef: string | null;
  createdAt: string;
  closedAt: string | null;
  closedBy: string | null;
}

/** Something in the evidence locker. Seized goods are kept, not destroyed. */
export interface AurorEvidence {
  /** E-7KQ2MX */
  ref: string;
  /** The report it's attached to. */
  reportRef: string | null;
  item: string;
  count: number;
  metadata: Record<string, unknown>;
  severity: ContrabandSeverity | null;
  fromCitizenId: string;
  fromName: string;
  seizedBy: string;
  seizedAt: string;
  status: 'held' | 'disposed' | 'returned';
}

export type AurorCaseResult = { ok: true; record: AurorCase } | { ok: false; reason: string };
export type AurorWarrantResult = { ok: true; warrant: AurorWarrant } | { ok: false; reason: string };

/**
 * What `getAuror()` returns: the `auror` export of sb-auror. Calls that take `by` check that
 * officer's powers, reach and duty, exactly as the game does. Leave `by` out and your resource is
 * trusted (a quest, an anticheat): no checks, and the history says "the Ministry".
 */
export interface SpellBoxAurorApi {
  /** What this player can do right now (nothing when they're off duty or not law enforcement). */
  powers(player: SpellBoxPlayer): AurorPower[];
  can(player: SpellBoxPlayer, power: AurorPower): boolean;
  isRestrained(player: SpellBoxPlayer): boolean;
  /**
   * Incarcerous: they can't walk, cast, use the 3rd eye or their satchel. Without `by`, `options`
   * lets a resource tie someone its own way (a binding rope with a time limit, say).
   */
  restrain(target: SpellBoxPlayer, by?: SpellBoxPlayer, options?: AurorRestrainOptions): Promise<Result>;
  /** `how` is what `auror:released` says when a resource unties them (default "staff"). */
  release(target: SpellBoxPlayer, by?: SpellBoxPlayer, how?: 'released' | 'staff'): Result;
  /** How they're tied up, or null. */
  restraint(player: SpellBoxPlayer): AurorRestraint | null;
  /** The restrained target walks along behind the officer until stopped. */
  escort(target: SpellBoxPlayer, by: SpellBoxPlayer): Result;
  stopEscort(target: SpellBoxPlayer): Result;
  hasWand(player: SpellBoxPlayer): boolean;
  takeWand(target: SpellBoxPlayer, by?: SpellBoxPlayer): Result;
  returnWand(target: SpellBoxPlayer, by?: SpellBoxPlayer): Result;
  /**
   * Writes a case file and carries it out: takes the fine, and for `cell` or `azkaban` puts them
   * away (they must be in play for that). `minutes` defaults to what the charges add up to.
   */
  /**
   * Without `by`, a trusted resource (a court) can also set the fine itself in Knuts (`fine`, not
   * held to config fines.max) and sign the file with its own name (`as`) instead of "the Ministry".
   */
  charge(input: { citizenId: string; charges: string[]; outcome: AurorCase['outcome']; notes?: string; minutes?: number; cell?: string; by?: SpellBoxPlayer; fine?: number; as?: string }): Promise<AurorCaseResult>;
  /** Every charge an officer can pick (config `charges` plus what resources added), with the label as configured. Fines in Knuts. */
  charges(): { id: string; label: string; fine: number; minutes: number }[];
  /**
   * Pardons one case file. It stays on the record, marked as pardoned, and they're let out if that
   * case is what's holding them. With `by` the officer needs the pardon power; without, `as` is the
   * name on the file (default "the Ministry").
   */
  pardon(ref: string, by?: SpellBoxPlayer, as?: string): Promise<AurorCaseResult>;
  /** Where they're held, or null. */
  custody(citizenId: string): AurorCustody | null;
  /** Everyone in custody, in play or not. */
  prisoners(): Promise<AurorCustody[]>;
  /** Lets them out now (a pardon, staff). */
  free(citizenId: string, by?: SpellBoxPlayer): Promise<Result>;
  /** Without `by`, `as` is who issued it (default "the Ministry"). */
  warrant(input: { citizenId: string; charges: string[]; reason?: string; reward?: number; by?: SpellBoxPlayer; as?: string }): Promise<AurorWarrantResult>;
  closeWarrant(ref: string, reason: string, by?: SpellBoxPlayer): Promise<Result>;
  /** Open warrants, newest first. */
  wanted(): Promise<AurorWarrant[]>;
  /** A character's criminal record, newest first. */
  record(citizenId: string): Promise<{ cases: AurorCase[]; warrants: AurorWarrant[] }>;
  /** What the Ministry treasury holds from fines (config fines.mode "treasury"), in Knuts. */
  treasury(): Promise<number>;

  /**
   * Contraband. Flag your own items and every officer's search picks them out, can seize them into
   * the evidence locker, and pays the seizure bounty. Flags last until sb-auror restarts: flag
   * again when it comes back (the `resourceStart` event).
   */
  contraband: {
    flag(item: string, severity: ContrabandSeverity, options?: { charge?: string; source?: string }): boolean;
    unflag(item: string): boolean;
    get(item: string): AurorContraband | null;
    list(): AurorContraband[];
  };
  /** Adds a charge officers can pick. A charge the owner already has in config/auror.json wins: false then. Fine in Knuts. */
  addCharge(id: string, charge: { label: string; fine: number; minutes: number }): boolean;
  /**
   * Opens a crime report for the Office to look into. `notify` tells officers on duty now;
   * `marker` also puts it on their map for a while. Never put the culprit's name in it.
   */
  report(input: { kind: string; summary: string; where?: string; position?: { x: number; y: number; z: number } | null; description?: string; source?: string; notify?: boolean; marker?: boolean }): Promise<AurorReport | null>;
  /** Reports, newest first. Open ones unless you ask for "closed" or "all". */
  reports(status?: 'open' | 'closed' | 'all'): Promise<AurorReport[]>;
  closeReport(ref: string, outcome: string, by?: SpellBoxPlayer): Promise<Result>;
  /** What's in the evidence locker (everything still held, or what's attached to one report). */
  evidence(reportRef?: string): Promise<AurorEvidence[]>;
}

/* =====================================================================================
 * sb-shops (server)
 * ===================================================================================== */

/** Ministry-stocked (never runs out, the coin leaves the economy), run by a job, or bought with a deed. */
export type ShopKind = 'ministry' | 'trade' | 'deed';

/** One line on a shop's shelves. `count` null never runs out; `price` 0 is in the back room, not for sale. Knuts. */
export interface ShopListing { item: string; count: number | null; price: number }
/** One line on a shop's "we buy" list. `wanted` null takes any amount. Knuts. */
export interface ShopWant { item: string; price: number; wanted: number | null }

/** A shop as `getShops()` hands it out: a plain copy, changing it does nothing. */
export interface ShopInfo {
  id: string;
  label: string;
  kind: ShopKind;
  /** What it's for: 'general', 'clothing' (a clothier with a looking glass) or 'food' (a pub, a sweet shop). */
  type: 'general' | 'clothing' | 'food';
  /** The price list (config `catalogues`) a Ministry shop was filled from, or a trade or deed shop orders from. */
  catalogue: string | null;
  /** Trade shops: the job that runs it. */
  job: string | null;
  /** Deed shops: what the deed costs, in Knuts. */
  deedPrice: number;
  spot: { area: string; x: number; y: number; z: number };
  reach: number;
  /** Written into config/shops.json (so it can't be moved or taken down in game). */
  fromConfig: boolean;
  /** Deed shops: the Proprietor, or null while it's for sale. */
  owner: { citizenId: string; name: string } | null;
  staff: { citizenId: string; name: string; grade: number }[];
  closed: boolean;
  /** Knuts in the till. Always 0 in Ministry shops. */
  till: number;
  stock: ShopListing[];
  buys: ShopWant[];
}

/** Return a reason to stop the sale (shown to the customer), or nothing to let it through. */
export type ShopBuyCheck = (player: SpellBoxPlayer, shop: ShopInfo, item: string, count: number) => string | void | Promise<string | void>;
/** Return the price (Knuts, each) this customer pays. Runs in the order they were added. */
export type ShopPriceModifier = (player: SpellBoxPlayer, shop: ShopInfo, item: string, price: number) => number | Promise<number>;

/** What `getShops()` returns: the `shops` export of sb-shops. Amounts in Knuts. */
export interface SpellBoxShopsApi {
  list(): ShopInfo[];
  get(id: string): ShopInfo | undefined;
  /**
   * Where the player stands in this shop: -1 nobody, 0 Shop Assistant, 1 Shopkeeper, 2 Manager,
   * 3 Proprietor (or the job's boss, in a trade shop).
   */
  rankOf(player: SpellBoxPlayer, id: string): number;
  /** Opens the counter on their screen, wherever they are. `tab`: shelves, sell, stock, till, staff, deed. */
  open(player: SpellBoxPlayer, id: string, tab?: string): Promise<Result>;
  /** Puts things on the shelves (a crafting bench filling its shop). A new line needs a price. False if it can't. */
  addStock(id: string, item: string, count: number, price?: number): boolean;
  /** Takes up to `count` off the shelves and says how many it took. They're gone, not handed to anyone. */
  removeStock(id: string, item: string, count: number): number;
  /** 0 takes it off sale (it stays in the back). */
  setPrice(id: string, item: string, price: number): boolean;
  /** Pays into (or with a negative amount, takes from) a shop's till. False if there isn't enough in it. */
  payTill(id: string, amount: number, reason: string): boolean;
  /** Lets another resource stop a sale: age checks, Auror-only goods, a curfew. */
  canBuy(check: ShopBuyCheck): void;
  /** Changes what a customer pays: discounts, haggling, a house's favourite shop. */
  priceModifier(modifier: ShopPriceModifier): void;
  /**
   * Adds a price list (or more lines to one that exists) from another resource, so a Ministry shop
   * can sell what that resource makes and a trade or deed shop can order it. Prices are Knuts or
   * "1g 5s" text. What the owner wrote in config/shops.json wins, line by line. With `template` the
   * list also becomes a ready-made shop for `/shopadmin create`. Shops already open get the new
   * lines with `/shopadmin restock`. Says how many lines it added.
   */
  addCatalogue(id: string, catalogue: { label: string; items: Record<string, number | string>; template?: { label: string; kind?: ShopKind; type?: 'general' | 'clothing' | 'food' } }): number;
}

/* =====================================================================================
 * sb-potions (server)
 * ===================================================================================== */

/** One thing a potion does: `{ type: 'heal', percent: 60 }`, `{ type: 'cure', tags: ['wounds'] }`... */
export interface PotionEffect { type: string; [option: string]: unknown }

/** A potion as `getPotions()` describes it. A plain copy. */
export interface PotionInfo {
  item: string;
  label: string;
  effects: PotionEffect[];
  /** Everything its `cure` effects treat ("wounds", "poison"...). Empty for a potion that treats nothing. */
  cures: string[];
  /** The recipe that makes it, when there is one. */
  recipe: string | null;
}

export interface PotionRecipeInfo { id: string; makes: string; count: number; inputs: Record<string, number>; seconds: number; level: number }
export interface PotionPlantInfo { id: string; label: string; seed: string; gives: string; yield: number; minutes: number; size: 'small' | 'medium' | 'large'; level: number }

/** What giving somebody a potion did. */
export type PotionResult =
  | { ok: true; item: string; healed: boolean; cured: string[] }
  | { ok: false; reason: string };

/** Where a character stands in a craft. `rank` 0 (Novice) to 4 (Master); `next` is the points the next rank starts at, or null at the top. */
export interface PotionSkill { points: number; rank: number; title: string; next: number | null }

/** Handed to an effect handler. `seconds` is the effect's own, when it has any. */
export interface PotionEffectContext { player: SpellBoxPlayer; item: string; effect: PotionEffect; by: SpellBoxPlayer | null }

/** What `getPotions()` returns: the `potions` export of sb-potions. */
export interface SpellBoxPotionsApi {
  /** Every potion that does something. */
  list(): PotionInfo[];
  get(item: string): PotionInfo | undefined;
  /** Potions whose `cure` effects name this tag: `treats('wounds')`. */
  treats(tag: string): PotionInfo[];
  recipes(): PotionRecipeInfo[];
  plants(): PotionPlantInfo[];
  /**
   * Gives a potion's effects to a player without touching anyone's satchel: a healer's treatment,
   * a quest reward, a trap. `by` is who gave it (they get the credit in the events).
   */
  apply(target: SpellBoxPlayer, item: string, options?: { by?: SpellBoxPlayer }): Promise<PotionResult>;
  /**
   * Takes one `item` out of `from`'s satchel and gives its effects to `target`. Nothing is taken
   * when it can't take hold. It doesn't check how far apart they stand or ask the target: do that first.
   */
  administer(from: SpellBoxPlayer, target: SpellBoxPlayer, item: string): Promise<PotionResult>;
  /**
   * Drinking, as it goes from the satchel: the moment it takes, then the effects. The bottle isn't
   * taken (the item's own use does that). False when they stopped, or it couldn't take hold.
   */
  drink(player: SpellBoxPlayer, item: string): Promise<boolean>;
  /** The timed potions at work on a player. `endsAt` is a timestamp in ms. */
  active(player: SpellBoxPlayer): { item: string; endsAt: number }[];
  /** Ends a timed potion early (or all of them), putting everything back. Says how many it ended. */
  clear(player: SpellBoxPlayer, item?: string): number;
  skill(player: SpellBoxPlayer, craft: 'potions' | 'herbology'): PotionSkill;
  /** Adds skill points (a lesson, a quest). Returns the skill afterwards. */
  addSkill(player: SpellBoxPlayer, craft: 'potions' | 'herbology', points: number): PotionSkill;
  /**
   * Makes an item a potion (or changes what one does). The item has to exist. Use it for a potion
   * your resource adds: `definePotion('bruise_paste', { effects: [{ type: 'heal', percent: 10 }] })`.
   */
  definePotion(item: string, potion: { effects: PotionEffect[]; seconds?: number }): boolean;
  /** Adds a recipe to every cauldron. False when the id is taken or an item in it doesn't exist. */
  defineRecipe(id: string, recipe: Omit<PotionRecipeInfo, 'id'>): boolean;
  /** Adds a plant to every plot. False when the id is taken or an item in it doesn't exist. */
  definePlant(id: string, plant: Omit<PotionPlantInfo, 'id'>): boolean;
  /**
   * Teaches sb-potions a new kind of effect. Your handler runs when a potion with an effect of
   * that `type` takes hold. Return a function and it runs when the effect's `seconds` are up (or
   * the player leaves). Return `false` to say it did nothing.
   */
  registerEffect(type: string, handler: (ctx: PotionEffectContext) => void | boolean | (() => void)): void;
}

/* =====================================================================================
 * sb-menu (server)
 * ===================================================================================== */

/**
 * One line in the quick menu. Register it with `getMenu()?.registerEntry(...)` (or `onMenu`, which
 * also covers sb-menu starting after you). Give it exactly one thing to do: `command`,
 * `clientEvent`, `event` or `onSelect`.
 */
export interface MenuEntry {
  /** Unique. Prefix it with your resource: `honeydukes:orders`. Registering the same id again replaces the entry. */
  id: string;
  /** A locale key you registered with `sb.i18n.register`, or plain text. */
  label: string;
  /** A second, smaller line. A locale key or plain text. */
  description?: string;
  /** Any Spell-Box glyph by name (satchel, book, coins, briefcase...). Defaults to a sparkle. */
  glyph?: string;
  /** Where it sits: `you`, `school`, `work`, `help` or `staff`, or your own heading (a locale key or text). Default `more`. */
  section?: string;
  /** Lower comes first inside its section. Default 100. */
  order?: number;
  /** Only for students, or only for graduates. */
  stage?: LifeStage;
  /** Only for accounts holding this permission. */
  permission?: string;
  /** Anything else that decides who sees it. Runs each time the menu opens, so keep it quick. */
  visible?: (player: SpellBoxPlayer) => boolean;
  /**
   * A chat command to run as the player, without the slash: `job`, `gringotts send`. The entry is
   * hidden from anyone who can't use that command, and when nothing has registered it.
   */
  command?: string;
  /** Sent to the player's own client: read it with `getSpellBoxClient().on(clientEvent, ...)`. */
  clientEvent?: string;
  /** Fired on the server bus with the player: `sb.on(event, (player) => ...)`. */
  event?: string;
  /** Runs on the server when they pick it. `text` is their answer when the entry has `ask`. */
  onSelect?: (player: SpellBoxPlayer, text?: string) => void | Promise<void>;
  /**
   * Ask for a line of text first (a report, a name). With `command` the answer is added to the end
   * of the command. Title, label and placeholder are locale keys or plain text.
   */
  ask?: { title: string; label: string; placeholder?: string };
  /** Make them press it twice (for things that are a nuisance to undo, like going back to character select). */
  confirm?: boolean;
  /** The id of a key from `registerKey`, shown on the entry as a hint. */
  key?: string;
}

/** One line in the quick menu's Keys list. */
export interface MenuKey {
  /** Unique. Prefix it with your resource. */
  id: string;
  /** What the key does. A locale key or plain text. */
  label: string;
  /** The default key, named as `Keybinds.define` names keys: `f6`, `lalt`, `b`. */
  key: string;
  /** The key has to be held rather than pressed. */
  hold?: boolean;
  /**
   * Your resource's name, when its client script exports `spellboxKeys` (a function returning
   * `{ [bind]: currentKeyName }`). The menu then shows the key the player moved it to.
   */
  resource?: string;
  /** The name of this key in your `spellboxKeys()` answer. Defaults to `id`. */
  bind?: string;
  order?: number;
  stage?: LifeStage;
  permission?: string;
  visible?: (player: SpellBoxPlayer) => boolean;
}

/** An entry as one player sees it: text already in their language. */
export interface MenuEntryView {
  id: string;
  label: string;
  description: string;
  glyph: string;
  section: string;
  confirm: boolean;
  /** The id of the key shown as a hint, if any. */
  key: string | null;
}

/** What `getMenu()` returns: the `menu` export of sb-menu. */
export interface SpellBoxMenuApi {
  /** Adds an entry to the quick menu, or replaces the one with the same id. */
  registerEntry(entry: MenuEntry): void;
  /** Takes an entry out (yours, or one of the built-in ones: `satchel`, `gringotts`...). False if there was none. */
  removeEntry(id: string): boolean;
  /** Adds a line to the Keys list, or replaces the one with the same id. */
  registerKey(key: MenuKey): void;
  removeKey(id: string): boolean;
  /** The entries this player would see right now, in menu order. */
  entries(player: SpellBoxPlayer): MenuEntryView[];
  /** Opens the quick menu on their screen. */
  open(player: SpellBoxPlayer): void;
}

/* =====================================================================================
 * sb-crime (server)
 * ===================================================================================== */

/** An illicit item as sb-crime knows it. `value` is what a fence pays before the market has its say, in Knuts. */
export interface CrimeGood { item: string; severity: ContrabandSeverity; value: number }

/** One fence, as `getCrime().fences()` hands it out. */
export interface CrimeFence {
  id: string;
  label: string;
  spot: { area: string; x: number; y: number; z: number };
  /** Dealing right now (the hours, and whose turn it is when they take turns). */
  open: boolean;
}

/** What `getCrime()` returns: the `crime` export of sb-crime. Amounts in Knuts. */
export interface SpellBoxCrimeApi {
  /** Whether this character can take part at all (adults only, unless config says otherwise). */
  allowed(player: SpellBoxPlayer): boolean;
  /** Whether they're standing somewhere tying up and robbing is off (Hogwarts, by default). */
  inSafeZone(player: SpellBoxPlayer): boolean;
  /**
   * Flags an item as contraband (and tells sb-auror, now and whenever it restarts). `value` puts it
   * on what fences will pay for. False when there's no such item.
   */
  flag(item: string, severity: ContrabandSeverity, options?: { value?: number; charge?: string }): boolean;
  isContraband(item: string): boolean;
  goods(): CrimeGood[];
  /** What a fence would pay for one of these right now (it drops as more are sold), or 0. */
  priceOf(item: string): number;
  fences(): CrimeFence[];
  /** Ties `target` up with `by`'s binding rope, with every check the 3rd eye option makes. */
  tie(by: SpellBoxPlayer, target: SpellBoxPlayer): Promise<Result>;
  /** Whether this character is on a smuggling run. */
  smuggling(player: SpellBoxPlayer): boolean;
}

/* =====================================================================================
 * sb-housing (server)
 * ===================================================================================== */

/** How a home is held: bought outright, being paid off to Gringotts, or rented. */
export type HomeTenure = 'owned' | 'mortgage' | 'rent';

/** A home as `getHousing()` hands it out: a plain copy, changing it does nothing. Amounts in Knuts. */
export interface HomeInfo {
  id: string;
  label: string;
  /** What its resident calls it, if they've put a name on the door. */
  plate: string | null;
  spot: { area: string; x: number; y: number; z: number };
  reach: number;
  /** 0: not for sale. */
  price: number;
  /** One payment of rent. 0: not to let. */
  rent: number;
  /** The game's own door it locks, if it has one. */
  door: string | null;
  /** Whether "Go inside" takes you somewhere. */
  hasInside: boolean;
  /** Written into config/housing.json (so it can't be moved or taken down in game). */
  fromConfig: boolean;
  /** null while nobody lives there. */
  tenure: HomeTenure | null;
  resident: { citizenId: string; name: string } | null;
  keys: { citizenId: string; name: string }[];
  locked: boolean;
  /** When the next rent or instalment is due (ISO), and how many were missed and are still unpaid. */
  nextDue: string | null;
  missed: number;
  /** Knuts owed from missed payments. */
  arrears: number;
  /** Mortgage: Knuts still owed to Gringotts. */
  owed: number;
}

/** Return a reason to stop someone taking a home (shown to them), or nothing to let it through. */
export type HomeBuyCheck = (player: SpellBoxPlayer, home: HomeInfo, how: 'outright' | 'mortgage' | 'rent') => string | void | Promise<string | void>;

/** What `getHousing()` returns: the `housing` export of sb-housing. */
export interface SpellBoxHousingApi {
  list(): HomeInfo[];
  get(id: string): HomeInfo | undefined;
  /** The homes a character lives in (owned, mortgaged or rented), in play or not. */
  homesOf(citizenId: string): HomeInfo[];
  /** Whether this character lives there or holds one of its keys. */
  hasKey(citizenId: string, id: string): boolean;
  /** The home a player walked into with "Go inside", or null. */
  inside(player: SpellBoxPlayer): string | null;
  /** Opens the home's page on their screen, wherever they are. */
  open(player: SpellBoxPlayer, id: string): Promise<Result>;
  /** Locks or unlocks the front door (a warrant, a story event). False when there's no such home, or nobody lives there. */
  setLocked(id: string, locked: boolean): boolean;
  /** Puts the resident out and the home back on the market. False when nobody lives there. */
  evict(id: string): Promise<boolean>;
  /** Lets another resource stop a sale or a let: a Ministry permit, a quest, a level. */
  canBuy(check: HomeBuyCheck): void;
}

export type MirrorEnd = 'decline' | 'timeout' | 'hangup' | 'unavailable' | 'stop';
export interface MirrorCall {
  id: string;
  caller: string;
  callee: string;
  phase: 'ringing' | 'connected';
  expiresAt: number;
}
export interface SpellBoxMirrorsApi {
  open(player: SpellBoxPlayer): Result;
  current(player: SpellBoxPlayer): MirrorCall | undefined;
  end(player: SpellBoxPlayer): Result;
}

export type LicenceKind = 'apparition' | 'broom' | 'trade';
export interface Licence {
  id: string;
  citizenId: string;
  kind: LicenceKind;
  issuedAt: number;
  expiresAt: number;
  issuerId: string;
  revokedAt: number | null;
}
export interface SpellBoxMinistryApi {
  /** Synchronous, false until the character's register has loaded. */
  has(player: SpellBoxPlayer, kind: LicenceKind): boolean;
  /** Latest paper of each kind, including expired or revoked papers. */
  list(player: SpellBoxPlayer): Licence[];
  open(player: SpellBoxPlayer): void;
}
