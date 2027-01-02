/* What the staff screens (the in-game menu and the web panel) get from the server. Plain data only. */

export interface PlayerRow {
  source: number;
  session: number;
  nickname: string;
  username: string | null;
  spellboxId: string | null;
  signedIn: boolean;
  character: { name: string; citizenId: string; job: string; stage: string; house: string } | null;
  ping: number;
  connectedAt: string;
  map: string | null;
  frozen: boolean;
  staff: boolean;
}

export interface ActionRecord {
  id: number;
  ref: string;
  kind: 'ban' | 'warn' | 'kick' | 'note' | 'edit';
  accountId: string | null;
  targetName: string;
  citizenId: string | null;
  ids: string[];
  reason: string;
  authorId: string;
  authorName: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  ackedAt: string | null;
  /** Bans: the staff's note about an appeal. */
  appealNote?: string | null;
}

export interface ReportRecord {
  id: number;
  ref: string;
  reporterId: string;
  reporterName: string;
  targetId: string | null;
  targetName: string | null;
  message: string;
  status: 'open' | 'claimed' | 'closed';
  handlerId: string | null;
  handlerName: string | null;
  note: string | null;
  createdAt: string;
  closedAt: string | null;
}

/** `code` names the action (admin.log.<code> in the locales); `action` is the same in English. */
export interface Activity { id?: number; at: string; by: string; via: 'game' | 'web' | 'console'; code?: string | null; action: string; target: string | null; detail: string }

/** A page of the player list, searched on the server. */
export interface PlayerPage { rows: PlayerRow[]; total: number; online: number; rev: number }

export interface AccountProfile {
  spellboxId: string;
  username: string | null;
  createdAt: string;
  lastLogin: string | null;
  lockedUntil: string | null;
  resetRequired: boolean;
  language: string | null;
  online: { source: number; sessionId: number } | null;
  devices: { arcaneId: string; linkedAt: string; lastSeen: string }[];
  characters: { citizenId: string; name: string; stage: string; job: string; createdAt: string; updatedAt: string; deleted: boolean }[];
}

export interface Details {
  live: PlayerRow | null;
  connection: { ping: number; connectedAt: string; discord: string; steam: string; epic: string; arcaneId: string; ip: string; hardwareId: string } | null;
  character: CharacterDetails | null;
  account: AccountProfile | null;
  roles: string[];
  history: ActionRecord[];
  ban: ActionRecord | null;
  spot: { area: string; x: number; y: number; z: number; yaw: number } | null;
}

/** A character in play, as the player card shows it (and staff can edit it). */
export interface CharacterDetails {
  name: string; firstName: string; lastName: string; citizenId: string;
  stage: string; house: string; year: number | null;
  birthdate: string; nationality: string; gender: string;
  job: { name: string; label: string; grade: number; gradeLabel: string; onDuty: boolean; isBoss: boolean } | null;
  gang: { name: string; label: string; grade: number; gradeLabel: string } | null;
  money: Record<string, string>;
  school: { owls: Record<string, string>; newts: Record<string, string>; housePoints: number; roles: string[]; enrolled: string[]; graduatedAt: string | null };
  /** Null when the server doesn't run sb-leveling. */
  level: { level: number; xp: number; title: string; maxLevel: number } | null;
  /** Null when the server doesn't run sb-spells. */
  spells: string[] | null;
  /** The game character they are played as (an NPC look), or null for their own body. */
  npcLook?: string | null;
  /** What's in their satchel, one line per kind of item. */
  items?: { name: string; label: string; count: number }[];
  /** The brooms and mounts staff gave them, by name. Null when this server's game can't hand them out. */
  mounts?: string[] | null;
}

/** Jobs and groups with their grades, for the pickers. */
export interface Ranked { name: string; label: string; grades: { grade: number; label: string }[] }

/** What the pickers on the player card are filled from. */
export interface Lists {
  /** Every item the server has, from every resource. `category` is the satchel's: food, potion, clothing, wand... */
  items: { name: string; label: string; category?: string }[];
  /** Every broom and mount the game knows. Empty when the game can't list them. */
  mounts: { id: string; label: string; broom: boolean }[];
  jobs: Ranked[];
  gangs: Ranked[];
  subjects: { id: string; label: string }[];
  /** Spells the school's lessons teach (any other spell name can be typed). */
  spells: string[];
  schoolRoles: string[];
  /** The game characters staff can dress a player as. Empty when the server has NPC looks off. */
  npcLooks: { id: string; label: string }[];
  defaultJob: string;
  defaultGang: string;
  /** Which optional resources the server runs. */
  features: { school: boolean; spells: boolean; leveling: boolean };
}

export interface SearchRow { spellboxId: string; username: string | null; lastLogin: string | null; characters: string[]; online: boolean }

export type ActResult = { ok: true; message: string; data?: unknown } | { ok: false; error: string };

/** How a screen talks to the server: callbacks in game, fetch in the browser. */
export interface Backend {
  readonly inGame: boolean;
  players(q: { search?: string; offset?: number; limit?: number }): Promise<PlayerPage>;
  details(q: { source?: number; accountId?: string }): Promise<Details | { ok: false; error: string }>;
  act(action: string, input: Record<string, unknown>): Promise<ActResult>;
  history(q: { kind?: string; search?: string; active?: boolean; offset?: number }): Promise<{ rows: ActionRecord[]; total: number }>;
  reports(all: boolean): Promise<ReportRecord[]>;
  activity(q: { search?: string; via?: string; offset?: number }): Promise<{ rows: Activity[]; total: number }>;
  search(q: string): Promise<SearchRow[]>;
}

/** What the screens know about the person using them and the server's lists. */
export interface Context extends Lists {
  backend: Backend;
  perms: Set<string>;
  durations: string[];
  weather: string[];
  /** Your own source in game, to hide actions on yourself. */
  self?: number;
  /** Players per page. */
  pageSize: number;
}
