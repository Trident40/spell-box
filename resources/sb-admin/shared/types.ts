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
  kind: 'ban' | 'warn' | 'kick' | 'note';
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

export interface Activity { at: string; by: string; via: 'game' | 'web' | 'console'; action: string; target: string | null; detail: string }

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
  character: {
    name: string; citizenId: string; stage: string; house: string; year: number | null;
    job: { label: string; gradeLabel: string; onDuty: boolean } | null; money: Record<string, string>; birthdate: string; nationality: string;
  } | null;
  account: AccountProfile | null;
  roles: string[];
  history: ActionRecord[];
  ban: ActionRecord | null;
  spot: { area: string; x: number; y: number; z: number; yaw: number } | null;
}

export interface SearchRow { spellboxId: string; username: string | null; lastLogin: string | null; characters: string[]; online: boolean }

export type ActResult = { ok: true; message: string; data?: unknown } | { ok: false; error: string };

/** How a screen talks to the server: callbacks in game, fetch in the browser. */
export interface Backend {
  readonly inGame: boolean;
  players(): Promise<PlayerRow[]>;
  details(q: { source?: number; accountId?: string }): Promise<Details | { ok: false; error: string }>;
  act(action: string, input: Record<string, unknown>): Promise<ActResult>;
  history(q: { kind?: string; search?: string; active?: boolean; offset?: number }): Promise<{ rows: ActionRecord[]; total: number }>;
  reports(all: boolean): Promise<ReportRecord[]>;
  activity(): Promise<Activity[]>;
  search(q: string): Promise<SearchRow[]>;
}

/** What the screens know about the person using them and the server's lists. */
export interface Context {
  backend: Backend;
  perms: Set<string>;
  durations: string[];
  weather: string[];
  items: { name: string; label: string }[];
  jobs: { name: string; label: string; grades: { grade: number; label: string }[] }[];
  /** Your own source in game, to hide actions on yourself. */
  self?: number;
}
