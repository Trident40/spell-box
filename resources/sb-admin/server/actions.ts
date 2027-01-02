import { type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';
import { characterDetails, editLists, registerCharacterActions } from './character.js';
import { formatDuration, parseDuration, type AdminConfig } from './config.js';
import { registerMounts, type MountWorld } from './mounts.js';
import type { ActionRecord, AdminStore, AuditRecord, ReportRecord } from './store.js';

/*
 * Every staff action in one place. The in-game menu, chat commands, the server console and the
 * web panel all come through here, so a permission is checked the same way whichever door it
 * came in by, and everything lands in the same history.
 */

/** A spot in the world: which map, where, which way. */
export interface Spot { area: string; x: number; y: number; z: number; yaw: number }

/** What sb-admin needs from the game itself. main.ts wires it to ArcaneMP; tests pass a fake. */
export interface AdminWorld {
  where(source: number): Spot | null;
  name(source: number): string;
  /** Noclip's server half: hidden from everyone else, no player collision, no damage. */
  setGhost(source: number, on: boolean): void;
  setVisible(source: number, visible: boolean): void;
  setInvulnerable(source: number, on: boolean): void;
  /** Put them down on the floor under where they are, so leaving noclip mid-air isn't a fatal fall. */
  land(source: number): void;
  /** Same map: a teleport. Another map: a map load to that spot. */
  teleport(source: number, spot: Spot, snap?: boolean): boolean;
  /** Full health, and back on their feet if they were down. */
  heal(source: number): boolean;
  /** The staff member pressed their noclip key (a client claim: the permission is checked here). */
  onNoclipKey(handler: (source: number) => void): void;
  clock(): { hour: number; minute: number; weather: string; timeScale: number } | null;
  setTime(hour: number, minute: number): boolean;
  setWeather(name: string): boolean;
  setTimeScale(minutesPerSecond: number): boolean;
  /** Stop the server process (the host restarts it). */
  exit(): void;
  /** Brooms and the game's other mounts. Left out (an older server), giving one says it can't. */
  mounts?: MountWorld;
}

/** Who did it. `console` is the server console (and web logins made from it): it can do anything. */
export interface Actor {
  accountId: string;
  name: string;
  /** Online in game, when they are. */
  source?: number;
  via: 'game' | 'web' | 'console';
  /** The language to answer in (the web panel's picker). In game it's the player's own. */
  lang?: string;
}

export type ActResult = { ok: true; message: string; data?: unknown } | { ok: false; error: string };
const ok = (message: string, data?: unknown): ActResult => (data === undefined ? { ok: true, message } : { ok: true, message, data });
const no = (error: string): ActResult => ({ ok: false, error });

/** Every permission sb-admin uses, with what it unlocks. The web panel and docs list them from here. */
export const PERMISSIONS: Record<string, string> = {
  'admin.panel': 'Open the staff menu (F7 / /admin)',
  'admin.players': 'See the player list and player details',
  'admin.kick': 'Kick players',
  'admin.warn': 'Warn players (and take warns back)',
  'admin.ban': 'Ban and unban',
  'admin.notes': 'Leave staff notes on players',
  'admin.history': 'Read the action history',
  'admin.dm': 'Send a player a private staff message',
  'admin.announce': 'Announce to the whole server',
  'admin.teleport': 'Go to, bring, and teleport to a spot or map marker',
  'admin.spectate': 'Spectate players',
  'admin.freeze': 'Freeze players in place',
  'admin.heal': 'Heal and revive',
  'admin.noclip': 'Noclip',
  'admin.ghost': 'Go invisible and god mode (yourself)',
  'admin.ids': 'Show session numbers over heads',
  'admin.money': 'Give, take and set money',
  'admin.items': 'Give and take items, brooms and mounts',
  'admin.jobs': 'Set any job at any grade (requirements skipped), remove jobs, duty and groups',
  'admin.character': "Change a character's name, birthdate, nationality and Witch/Wizard pick, and send them to character select",
  'admin.school': 'Change school records: year, house, student or graduate, O.W.L.s and N.E.W.T.s, house points, school roles',
  'admin.spells': 'Teach and take away spells',
  'admin.level': 'Set levels and give or take XP',
  'admin.reports': 'Read and handle player reports',
  'admin.world': 'Change the time of day and the weather',
  'admin.server': 'Restarts and kicking everyone',
  'admin.web': 'Sign in to the web panel',
  'admin.console': 'Use the live console in the web panel',
  'admin.roles': 'Give and take staff roles',
  'admin.getloc': 'Copy your position in config format',
  'admin.doors': "Unlock and lock the game's own doors for everyone",
};

/**
 * A line in the audit log: everything staff did, newest first. The last few hundred are kept in
 * memory for the live feeds; all of it goes in the database (the Log tab reads it from there).
 * `code` names the action so screens can show it in the reader's language; `action` is English.
 */
export interface Activity { id?: number; at: string; by: string; via: Actor['via']; code?: string | null; action: string; target: string | null; detail: string }

/** A page of the player list. */
export interface PlayerPage { rows: PlayerRow[]; total: number; online: number; rev: number }

/** Who is looking at a player's details: decides what's left out. */
export type Viewer = 'all' | Iterable<string>;

type Vars = Record<string, string | number>;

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

const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export interface Admin {
  readonly config: AdminConfig;
  readonly store: AdminStore;
  can(actor: Actor, permission: string): Promise<boolean>;
  allowed(actor: Actor): Promise<string[]>;
  /** Runs an action by name with a plain payload (what the menu and the web panel send). */
  run(actor: Actor, action: string, input: Record<string, unknown>): Promise<ActResult>;
  players(): PlayerRow[];
  /** One page of the player list, searched on the server, so 300 players never travel at once. */
  playerPage(q: { search?: string; offset?: number; limit?: number }): PlayerPage;
  /** Goes up whenever the player list changed (someone joined, left, picked a character, was frozen). */
  readonly playersRev: number;
  /** The audit log from the database, searchable. */
  audit(q: { search?: string; via?: string; offset?: number; limit?: number }): Promise<{ rows: Activity[]; total: number }>;
  player(source: number): PlayerRow | undefined;
  /** What the staff screens fill their pickers from (items, jobs, groups, subjects, spells), for someone with these permissions. */
  lists(perms: string[]): StaffLists;
  /** Details for the player window: live info, account, characters, history. */
  details(query: { source?: number; accountId?: string }, viewer?: Viewer): Promise<unknown>;
  activity(limit?: number): Activity[];
  /** Adds a line to the audit log for something done outside sb-admin (sb-auror's arrests). */
  record(actor: Actor, action: string, target: string | null, detail: string): void;
  /** Adds one of sb-admin's own lines by its code (admin.log.<code> in the locales). */
  recordCode(actor: Actor, code: string, target: string | null, detail: string): void;
  /** Text for this actor: their language in game, the picked one in the browser, English on the console. */
  text(actor: Actor, key: string, vars?: Vars): string;
  onActivity(fn: (a: Activity) => void): () => void;
  isFrozen(source: number): boolean;
  /** For the menu: what a spectator is watching. */
  spectating(source: number): number | undefined;
  restart: { at: number | null; reason: string };
  actor(source: number): Actor;
  onReport(fn: (r: ReportRecord) => void): () => void;
  toggleNoclip(source: number): void;
  /** The staff member's own switches, for the menu. */
  selfState(source: number): { noclip: boolean; invisible: boolean; god: boolean; ids: boolean; spectating: number | null };
}

export type StaffLists = ReturnType<typeof editLists> & {
  items: { name: string; label: string; category: string }[];
  mounts: { id: string; label: string; broom: boolean }[];
  jobs: { name: string; label: string; grades: { grade: number; label: string }[] }[];
};

export function createAdmin(sb: SpellBoxServerApi, store: AdminStore, config: AdminConfig, world: AdminWorld | undefined, clock: () => number): Admin {
  const log = sb.logger('sb-admin');
  const feed: Activity[] = [];
  const listeners = new Set<(a: Activity) => void>();
  const frozen = new Set<number>();
  const ghosts = { invisible: new Set<number>(), god: new Set<number>() };
  const spectators = new Map<number, { target: number; back: Spot | null; area?: string; last?: Spot; label: string }>();
  const restart = { at: null as number | null, reason: '' };

  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const tr = (source: number, key: string, vars?: Vars) => sb.i18n.t(source, key, vars);
  /** Text for whoever did it: the browser's picked language, else their own in game, else English (the console). */
  const text = (actor: Actor, key: string, vars?: Vars): string =>
    sb.i18n.t(actor.lang ?? (actor.via !== 'console' && actor.source !== undefined && sb.accounts.details(actor.source) ? actor.source : 'en'), key, vars);
  const yes = (actor: Actor, key: string, vars?: Vars, data?: unknown): ActResult => ok(text(actor, `admin.r.${key}`, vars), data);
  const nope = (actor: Actor, key: string, vars?: Vars): ActResult => no(text(actor, `admin.e.${key}`, vars));

  const write = (actor: Actor, code: string | null, action: string, target: string | null, detail: string) => {
    const a: Activity = { at: new Date(clock()).toISOString(), by: actor.name, via: actor.via, code, action, target, detail };
    feed.unshift(a);
    if (feed.length > 300) feed.length = 300;
    log.info(`${actor.name} (${actor.via}) ${action}${target ? ` ${target}` : ''}${detail ? `: ${detail}` : ''}`);
    for (const fn of listeners) { try { fn({ ...a }); } catch { /* a listener never stops an action */ } }
    sb.emit('admin:action', { ...a });
    // Kept for good in the database; the in-memory feed is only for the live views.
    const row: Omit<AuditRecord, 'id'> = { at: a.at, byId: actor.accountId, by: actor.name, via: actor.via, code, action, target, detail };
    store.addAudit(row).then((id) => { if (id) a.id = id; }).catch((e) => log.warn(`couldn't save an audit line: ${(e as Error).message}`));
  };
  /** One of sb-admin's own lines: `code` is its name in the locales (admin.log.<code>), English goes in the log. */
  const record = (actor: Actor, code: string, target: string | null, detail: string) => {
    const key = `admin.log.${code}`;
    const english = sb.i18n.t('en', key);
    write(actor, code, english === key ? code : english, target, detail);
  };

  /* ---------------- the player list: a counter that says when it changed ---------------- */

  let playersRev = 1;
  const touch = () => { playersRev++; };
  for (const ev of ['account:connected', 'account:disconnected', 'player:loaded', 'player:unloaded'] as const) sb.on(ev as 'account:connected', touch);

  async function can(actor: Actor, permission: string): Promise<boolean> {
    if (actor.via === 'console' || actor.accountId === 'console') return true;
    if (actor.source !== undefined && sb.accounts.get(actor.source)?.spellboxId === actor.accountId) return sb.permissions.has(actor.source, permission);
    return sb.permissions.hasAccount(actor.accountId, permission);
  }

  async function allowed(actor: Actor): Promise<string[]> {
    const out: string[] = [];
    for (const p of Object.keys(PERMISSIONS)) if (await can(actor, p)) out.push(p);
    return out;
  }

  const actorFor = (source: number): Actor => {
    const acc = sb.accounts.get(source);
    return { accountId: acc?.spellboxId ?? `player-${source}`, name: acc?.username ?? world?.name(source) ?? sb.accounts.details(source)?.nickname ?? `player ${source}`, source, via: 'game' };
  };

  /* ---------------- who's who ---------------- */

  function row(source: number): PlayerRow | undefined {
    const d = sb.accounts.details(source);
    if (!d) return undefined;
    const p = sb.getPlayer(source);
    const data = p?.data;
    return {
      source, session: d.sessionId, nickname: d.nickname, username: d.username, spellboxId: d.spellboxId, signedIn: d.signedIn,
      character: data ? {
        name: `${data.charinfo.firstName} ${data.charinfo.lastName}`.trim(), citizenId: data.citizenId,
        job: data.job?.label ? `${data.job.label}${data.job.gradeLabel && data.job.gradeLabel !== data.job.label ? ` · ${data.job.gradeLabel}` : ''}` : '', stage: data.stage, house: data.school?.house ?? 'Unaffiliated',
      } : null,
      ping: d.ping, connectedAt: d.connectedAt, map: world?.where(source)?.area ?? null, frozen: frozen.has(source),
      staff: d.signedIn ? sb.permissions.has(source, 'admin.panel') : false,
    };
  }

  function players(): PlayerRow[] {
    return sb.getConnected().map(row).filter((r): r is PlayerRow => !!r).sort((a, b) => a.session - b.session);
  }

  /**
   * A page of the list. The search runs over a light index (names and ids only), and the full
   * rows (position, permissions) are only built for the page that's shown.
   */
  function playerPage(q: { search?: string; offset?: number; limit?: number }): PlayerPage {
    const needle = clean(q.search, 64).toLowerCase();
    const limit = Math.max(1, Math.min(Math.floor(Number(q.limit) || config.players.pageSize), 200));
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
    const hits: { source: number; session: number }[] = [];
    let online = 0;
    for (const source of sb.getConnected()) {
      const d = sb.accounts.details(source);
      if (!d) continue;
      online++;
      if (needle) {
        const data = sb.getPlayer(source)?.data;
        const hay = [String(d.sessionId), d.nickname, d.username, d.spellboxId, data ? `${data.charinfo.firstName} ${data.charinfo.lastName}` : '', data?.job?.label, data?.citizenId, data?.school?.house];
        if (!hay.some((v) => v && String(v).toLowerCase().includes(needle))) continue;
      }
      hits.push({ source, session: d.sessionId });
    }
    hits.sort((a, b) => a.session - b.session);
    const rows = hits.slice(offset, offset + limit).map((h) => row(h.source)).filter((r): r is PlayerRow => !!r);
    return { rows, total: hits.length, online, rev: playersRev };
  }

  /** An online player from what staff typed: session number, Spell-Box id, citizen id, or a source. */
  function online(target: unknown): number | undefined {
    if (typeof target === 'number' && sb.accounts.details(target)) return target;
    const t = clean(target, 40);
    if (!t) return undefined;
    const bySession = sb.accounts.resolve(t);
    if (bySession !== undefined) return bySession;
    return sb.findPlayer(t)?.source;
  }

  const label = (source: number) => {
    const r = row(source);
    if (!r) return `#${source}`;
    return `[${r.session}] ${r.character?.name ?? r.nickname}${r.spellboxId ? ` (${r.spellboxId})` : ''}`;
  };

  /** Identifiers to put on a ban, from a connected player. */
  async function banIds(source: number | undefined, accountId: string | null): Promise<string[]> {
    const ids = new Set<string>();
    if (source !== undefined) {
      const d = sb.accounts.details(source);
      if (d) {
        if (d.arcaneId) ids.add(`arcane:${d.arcaneId}`);
        if (d.hardwareId) ids.add(`hwid:${d.hardwareId}`);
        if (d.ip) ids.add(`ip:${d.ip}`);
      }
    }
    if (accountId) {
      const prof = await sb.accounts.profile(accountId);
      for (const dev of prof?.devices ?? []) ids.add(`arcane:${dev.arcaneId}`);
    }
    return [...ids];
  }

  const banScreen = (source: number, ban: ActionRecord) => {
    const lines = [tr(source, 'admin.ban.title'), tr(source, 'admin.ban.reason', { reason: ban.reason })];
    lines.push(ban.expiresAt ? tr(source, 'admin.ban.until', { date: ban.expiresAt.replace('T', ' ').slice(0, 16) + ' UTC' }) : tr(source, 'admin.ban.permanent'));
    lines.push(tr(source, 'admin.ban.ref', { ref: ban.ref }));
    if (config.bans.appeal) lines.push(tr(source, 'admin.ban.appeal', { url: config.bans.appeal }));
    return lines.join('\n');
  };

  /** Which identifiers to match a joining player on, per config. */
  const matchIds = (w: { arcaneId: string; hardwareId: string; ip: string }) => [
    `arcane:${w.arcaneId}`,
    config.bans.matchHardware && w.hardwareId ? `hwid:${w.hardwareId}` : '',
    config.bans.matchIp && w.ip ? `ip:${w.ip}` : '',
  ].filter(Boolean);

  // Bans: turned away before the login screen...
  sb.accounts.gate((w) => {
    const ban = store.findBan(w.spellboxId, matchIds(w));
    return ban ? banScreen(w.source, ban) : undefined;
  });
  // ...and again once signed in, for a banned account on a PC nobody had linked yet.
  sb.on('account:connected', (source: number, accountId: string) => {
    void (async () => {
      const d = sb.accounts.details(source);
      if (!d) return;
      const ban = store.findBan(accountId, matchIds(d));
      if (ban) {
        await store.addBanIds(ban, [`arcane:${d.arcaneId}`]);
        log.info(`[${d.sessionId}] ${d.nickname} (${accountId}) is banned (${ban.ref}), sending them away`);
        sb.accounts.kick(source, banScreen(source, ban));
        return;
      }
      // Warnings they missed while offline.
      for (const w of await store.unackedWarns(accountId)) pushWarn(source, w);
    })().catch((e) => log.error('join check failed', e));
  });

  sb.on('account:disconnected', (source: number) => {
    frozen.delete(source);
    ghosts.invisible.delete(source);
    ghosts.god.delete(source);
    spectators.delete(source);
    // The next player to get this source number shouldn't be "sent back" to someone else's spot.
    lastSpot.delete(source);
    for (const [who, st] of spectators) if (st.target === source) stopSpectate(who, true);
  });

  const pushWarn = (source: number, w: ActionRecord) => {
    sb.push(source, 'sb-admin:warn', { ref: w.ref, reason: w.reason, by: w.authorName, at: w.createdAt, hold: config.warns.holdSeconds });
  };

  /* ---------------- spectating ---------------- */

  function stopSpectate(source: number, targetLeft = false) {
    const s = spectators.get(source);
    if (!s) return;
    spectators.delete(source);
    sb.push(source, 'sb-admin:spectate', { on: false });
    world?.setGhost(source, false);
    if (s.back) setTimeout(() => world?.teleport(source, s.back!, true), 200);
    if (targetLeft) say(source, tr(source, 'admin.spectate.left'));
  }

  sb.every(250, () => {
    if (!spectators.size) return;
    // Several staff can watch the same player: read each target once per tick.
    const seen = new Map<number, Spot | null>();
    for (const [source, s] of spectators) {
      if (!seen.has(s.target)) seen.set(s.target, world?.where(s.target) ?? null);
      const at = seen.get(s.target);
      if (!at) continue;
      // They took a floo or a portkey to another map: follow them there, the camera can't cross maps.
      if (s.area && at.area !== s.area) {
        world?.teleport(source, at, false);
        s.label = label(s.target);
      }
      s.area = at.area;
      // Standing still: nothing new to send.
      if (s.last && s.last.x === at.x && s.last.y === at.y && s.last.z === at.z && s.last.yaw === at.yaw) continue;
      s.last = at;
      sb.push(source, 'sb-admin:spectate', { on: true, target: s.target, at, label: s.label });
    }
  });

  /* ---------------- restarts ---------------- */

  let warned = new Set<number>();
  sb.every(5_000, () => {
    const now = clock();
    if (restart.at === null) {
      // The next daily restart, if one is due within the longest warning.
      const lead = (config.restarts.warnAt[0] ?? 1) * 60_000;
      for (const hm of config.restarts.times) {
        const [h, m] = hm.split(':').map(Number);
        const d = new Date(now);
        d.setHours(h!, m!, 0, 0);
        if (d.getTime() <= now) d.setDate(d.getDate() + 1);
        if (d.getTime() - now <= lead + 5_000) { restart.at = d.getTime(); restart.reason = `daily restart (${hm})`; warned = new Set(); break; }
      }
    }
    if (restart.at === null) return;
    const left = restart.at - now;
    for (const m of config.restarts.warnAt) {
      if (left <= m * 60_000 && left > (m * 60_000) - 60_000 && !warned.has(m)) {
        warned.add(m);
        for (const s of sb.getConnected()) {
          const text = tr(s, 'admin.restart.warn', { minutes: m });
          sb.push(s, 'sb-admin:notice', { kind: 'restart', title: tr(s, 'admin.restart.title'), text, seconds: config.announce.seconds });
          say(s, text);
        }
        log.info(`restart in ${m} min (${restart.reason})`);
      }
    }
    if (left <= 0) {
      restart.at = null;
      void doRestart();
    }
  });

  async function doRestart() {
    log.info('restarting: saving everyone');
    await Promise.allSettled(sb.getPlayers().map((p) => p.save()));
    for (const s of [...sb.getConnected()]) sb.accounts.kick(s, tr(s, 'admin.restart.now'));
    if (config.restarts.exit) setTimeout(() => { log.info('stopping the server process for the restart'); world?.exit(); }, 3_000);
  }

  /* ---------------- the actions ---------------- */

  type Handler = (actor: Actor, input: Record<string, unknown>) => Promise<ActResult> | ActResult;
  const actions: Record<string, { perm: string; run: Handler }> = {};
  const action = (name: string, perm: string, run: Handler) => { actions[name] = { perm, run }; };

  const needOnline = (actor: Actor, input: Record<string, unknown>): number | ActResult => {
    const s = online(input.target);
    return s === undefined ? nope(actor, 'nobodyOnline', { who: clean(input.target, 40) || '?' }) : s;
  };
  const needCharacter = (actor: Actor, input: Record<string, unknown>): SpellBoxPlayer | ActResult => {
    const s = online(input.target);
    const p = s !== undefined ? sb.getPlayer(s) : undefined;
    return p ?? nope(actor, 'nobodyInPlay', { who: clean(input.target, 40) || '?' });
  };
  const isResult = (x: unknown): x is ActResult => typeof x === 'object' && x !== null && 'ok' in x;
  const self = (actor: Actor): number | ActResult => (actor.source !== undefined && sb.accounts.details(actor.source) ? actor.source : nope(actor, 'needInGame'));

  /** Permissions that mark a rung on the staff ladder, highest first. */
  const LADDER = ['admin.roles', 'admin.server', 'admin.ban'];
  /**
   * Is this target above the actor? Nobody but an owner acts on an owner, and staff can't kick,
   * ban, warn or freeze someone who holds a rung of the ladder they don't (a moderator can't
   * freeze an admin). 'owner' or 'rank' says why; false means go ahead.
   */
  async function outranked(actor: Actor, accountId: string | null): Promise<'owner' | 'rank' | false> {
    if (!accountId || actor.via === 'console' || actor.accountId === accountId) return false;
    const [theirs, mine] = await Promise.all([sb.permissions.rolesOf(accountId), sb.permissions.rolesOf(actor.accountId)]);
    if (mine.includes('owner')) return false;
    if (theirs.includes('owner')) return 'owner';
    if (!theirs.length) return false;
    for (const p of LADDER) {
      if ((await sb.permissions.hasAccount(accountId, p)) && !(await can(actor, p))) return 'rank';
    }
    return false;
  }

  action('kick', 'admin.kick', async (actor, input) => {
    const s = needOnline(actor, input); if (isResult(s)) return s;
    const given = clean(input.reason, 300);
    const reason = given || 'No reason given';
    const d = sb.accounts.details(s)!;
    const rank = await outranked(actor, d.spellboxId);
    if (rank) return nope(actor, rank === 'owner' ? 'ownerKick' : 'outranked');
    const who = label(s);
    await store.add({ kind: 'kick', accountId: d.spellboxId, targetName: row(s)?.character?.name ?? d.nickname, citizenId: sb.getPlayer(s)?.citizenId ?? null, ids: [], reason, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    sb.accounts.kick(s, tr(s, 'admin.kick.message', { staff: actor.name, reason: given || tr(s, 'admin.reason.none') }));
    record(actor, 'kicked', who, reason);
    return yes(actor, 'kicked', { who });
  });

  /** A target for warns, bans and notes: someone online, or an account by id/username. */
  async function anyone(actor: Actor, input: Record<string, unknown>): Promise<{ source?: number; accountId: string | null; name: string; citizenId: string | null } | ActResult> {
    const s = online(input.target);
    if (s !== undefined) {
      const d = sb.accounts.details(s)!;
      const p = sb.getPlayer(s);
      return { source: s, accountId: d.spellboxId, name: p ? `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}` : (d.username ?? d.nickname), citizenId: p?.citizenId ?? null };
    }
    const q = clean(input.target ?? input.account, 64);
    const id = q ? await sb.accounts.find(q) : undefined;
    if (!id) return nope(actor, 'noAccount', { who: q || '?' });
    const prof = await sb.accounts.profile(id);
    if (prof?.online) return { source: prof.online.source, accountId: id, name: prof.username ?? id, citizenId: sb.getPlayer(prof.online.source)?.citizenId ?? null };
    return { accountId: id, name: prof?.username ?? prof?.characters[0]?.name ?? id, citizenId: null };
  }

  action('warn', 'admin.warn', async (actor, input) => {
    const t = await anyone(actor, input); if (isResult(t)) return t;
    const reason = clean(input.reason, 400);
    if (!reason) return nope(actor, 'warnReason');
    if (await outranked(actor, t.accountId)) return nope(actor, 'outranked');
    const w = await store.add({ kind: 'warn', accountId: t.accountId, targetName: t.name, citizenId: t.citizenId, ids: [], reason, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    if (t.source !== undefined) pushWarn(t.source, w);
    record(actor, 'warned', `${t.name}${t.accountId ? ` (${t.accountId})` : ''}`, `${reason} [${w.ref}]`);
    return yes(actor, t.source !== undefined ? 'warned' : 'warnedOffline', { name: t.name, ref: w.ref }, w);
  });

  action('ban', 'admin.ban', async (actor, input) => {
    const t = await anyone(actor, input); if (isResult(t)) return t;
    const reason = clean(input.reason, 400);
    if (!reason) return nope(actor, 'banReason');
    const ms = parseDuration(String(input.duration ?? ''));
    if (ms === null) return nope(actor, 'duration');
    if (actor.accountId === t.accountId) return nope(actor, 'banSelf');
    const rank = await outranked(actor, t.accountId);
    if (rank) return nope(actor, rank === 'owner' ? 'ownerBan' : 'outranked');
    const ids = await banIds(t.source, t.accountId);
    const ban = await store.add({
      kind: 'ban', accountId: t.accountId, targetName: t.name, citizenId: t.citizenId, ids, reason,
      authorId: actor.accountId, authorName: actor.name, expiresAt: ms > 0 ? new Date(clock() + ms).toISOString() : null,
    });
    if (t.source !== undefined) sb.accounts.kick(t.source, banScreen(t.source, ban));
    // Anyone else online on the same PC or account goes too.
    for (const s of [...sb.getConnected()]) {
      if (s === t.source) continue;
      const d = sb.accounts.details(s);
      if (d && store.covers(ban, d.spellboxId, matchIds(d))) sb.accounts.kick(s, banScreen(s, ban));
    }
    record(actor, 'banned', `${t.name}${t.accountId ? ` (${t.accountId})` : ''}`, `${formatDuration(ms)}: ${reason} [${ban.ref}]`);
    return ms > 0 ? yes(actor, 'banned', { name: t.name, time: formatDuration(ms), ref: ban.ref }, ban) : yes(actor, 'bannedPerm', { name: t.name, ref: ban.ref }, ban);
  });

  action('unban', 'admin.ban', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'ban') return nope(actor, 'noBan', { ref: ref || '?' });
    const r = await store.revoke(ref, actor.name, clean(input.reason, 300) || 'Lifted');
    if (!r) return nope(actor, 'alreadyLifted', { ref: a.ref });
    record(actor, 'unbanned', `${a.targetName}${a.accountId ? ` (${a.accountId})` : ''}`, `${a.ref}${input.reason ? `: ${clean(input.reason, 300)}` : ''}`);
    return yes(actor, 'unbanned', { ref: a.ref, name: a.targetName }, r);
  });

  // A ban that's in force: move its end (from now), and/or keep a staff note about the appeal.
  action('banEdit', 'admin.ban', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'ban') return nope(actor, 'noBan', { ref: ref || '?' });
    if (a.revokedAt) return nope(actor, 'alreadyLifted', { ref: a.ref });
    if (await outranked(actor, a.accountId)) return nope(actor, 'outranked');
    const change: { expiresAt?: string | null; appealNote?: string } = {};
    const parts: string[] = [];
    const duration = clean(input.duration, 16);
    if (duration && duration !== 'keep') {
      const ms = parseDuration(duration);
      if (ms === null) return nope(actor, 'duration');
      change.expiresAt = ms > 0 ? new Date(clock() + ms).toISOString() : null;
      parts.push(`ends ${ms > 0 ? `in ${formatDuration(ms)}` : 'never'}`);
    }
    if (input.appeal !== undefined) {
      const note = clean(input.appeal, 500);
      if (note !== (a.appealNote ?? '')) { change.appealNote = note; parts.push(note ? `appeal: ${note}` : 'appeal note cleared'); }
    }
    if (!parts.length) return nope(actor, 'noChange');
    const r = await store.editBan(a.ref, change);
    if (!r) return nope(actor, 'alreadyLifted', { ref: a.ref });
    record(actor, 'banEdited', `${a.targetName}${a.accountId ? ` (${a.accountId})` : ''}`, `${a.ref}: ${parts.join(', ')}`.slice(0, 300));
    return yes(actor, 'banEdited', { ref: a.ref }, r);
  });

  action('revokeWarn', 'admin.warn', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'warn') return nope(actor, 'noWarn', { ref: ref || '?' });
    const r = await store.revoke(ref, actor.name, clean(input.reason, 300) || 'Taken back');
    if (!r) return nope(actor, 'alreadyRevoked', { ref: a.ref });
    record(actor, 'warnRevoked', a.targetName, a.ref);
    return yes(actor, 'warnRevoked', { ref: a.ref }, r);
  });

  action('note', 'admin.notes', async (actor, input) => {
    const t = await anyone(actor, input); if (isResult(t)) return t;
    if (!t.accountId) return nope(actor, 'noteAccount');
    const body = clean(input.text ?? input.reason, 500);
    if (!body) return nope(actor, 'noteEmpty');
    const n = await store.add({ kind: 'note', accountId: t.accountId, targetName: t.name, citizenId: t.citizenId, ids: [], reason: body, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    record(actor, 'noted', `${t.name} (${t.accountId})`, body);
    return yes(actor, 'noted', {}, n);
  });

  // Notes aren't deleted, they're struck through: who removed it and when stays on the record.
  action('removeNote', 'admin.notes', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'note') return nope(actor, 'noNote', { ref: ref || '?' });
    const r = await store.revoke(ref, actor.name, clean(input.reason, 300) || 'Removed', ['note']);
    if (!r) return nope(actor, 'alreadyRevoked', { ref: a.ref });
    record(actor, 'noteRemoved', a.targetName, a.ref);
    return yes(actor, 'noteRemoved', { ref: a.ref }, r);
  });

  action('dm', 'admin.dm', (actor, input) => {
    const s = needOnline(actor, input); if (isResult(s)) return s;
    const body = clean(input.text, 400);
    if (!body) return nope(actor, 'msgEmpty');
    sb.push(s, 'sb-admin:notice', { kind: 'dm', title: tr(s, 'admin.dm.title'), text: body, by: actor.name, seconds: Math.max(config.announce.seconds, 10) });
    say(s, `${tr(s, 'admin.dm.title')} (${actor.name}): ${body}`);
    record(actor, 'messaged', label(s), body);
    return yes(actor, 'dm', { who: label(s) });
  });

  action('announce', 'admin.announce', (actor, input) => {
    const body = clean(input.text, 400);
    if (!body) return nope(actor, 'announceEmpty');
    for (const s of sb.getConnected()) {
      sb.push(s, 'sb-admin:notice', { kind: 'announce', title: tr(s, 'admin.announce.title'), text: body, by: actor.name, seconds: config.announce.seconds });
      say(s, `${tr(s, 'admin.announce.title')}: ${body}`);
    }
    record(actor, 'announced', null, body);
    return yes(actor, 'announced', { count: sb.getConnected().length });
  });

  action('heal', 'admin.heal', (actor, input) => {
    const s = input.target === undefined || input.target === 'me' ? self(actor) : needOnline(actor, input); if (isResult(s)) return s;
    if (!world?.heal(s)) return nope(actor, 'heal');
    if (s !== actor.source) sb.push(s, 'sb-admin:notice', { kind: 'info', text: tr(s, 'admin.heal.done'), seconds: 4 });
    record(actor, 'healed', s === actor.source ? 'themself' : label(s), '');
    return s === actor.source ? yes(actor, 'healedSelf') : yes(actor, 'healed', { who: label(s) });
  });

  action('goto', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const s = needOnline(actor, input); if (isResult(s)) return s;
    const at = world?.where(s);
    if (!at) return nope(actor, 'noSpot');
    stopSpectate(me);
    world!.teleport(me, { ...at, x: at.x - 150 * Math.cos((at.yaw * Math.PI) / 180), y: at.y - 150 * Math.sin((at.yaw * Math.PI) / 180) }, false);
    record(actor, 'goto', label(s), at.area);
    return yes(actor, 'goto', { who: label(s) });
  });

  action('bring', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const s = needOnline(actor, input); if (isResult(s)) return s;
    if (s === me) return nope(actor, 'specSelf');
    const at = world?.where(me);
    if (!at) return nope(actor, 'noOwnSpot');
    world!.teleport(s, { ...at, x: at.x + 150 * Math.cos((at.yaw * Math.PI) / 180), y: at.y + 150 * Math.sin((at.yaw * Math.PI) / 180), yaw: at.yaw + 180 }, false);
    sb.push(s, 'sb-admin:notice', { kind: 'info', text: tr(s, 'admin.bring.done'), seconds: 4 });
    record(actor, 'brought', label(s), at.area);
    return yes(actor, 'bring', { who: label(s) });
  });

  action('sendback', 'admin.teleport', (actor, input) => {
    const s = needOnline(actor, input); if (isResult(s)) return s;
    const back = lastSpot.get(s);
    if (!back) return nope(actor, 'noBack');
    world?.teleport(s, back, true);
    record(actor, 'sentBack', label(s), '');
    return yes(actor, 'sendback', { who: label(s) });
  });

  // The staff member's own way back: to where they stood before their last goto, teleport or spectate.
  action('return', 'admin.teleport', (actor) => {
    const me = self(actor); if (isResult(me)) return me;
    const back = lastSpot.get(me);
    if (!back) return nope(actor, 'noReturn');
    stopSpectate(me);
    world?.teleport(me, back, true);
    record(actor, 'returned', null, back.area);
    return yes(actor, 'returned');
  });

  action('tp', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const here = world?.where(me);
    const [x, y, z] = [Number(input.x), Number(input.y), Number(input.z)];
    if (![x, y, z].every(Number.isFinite) || [x, y, z].some((n) => Math.abs(n) > 5e7)) return nope(actor, 'coords');
    const area = clean(input.area, 64) || here?.area;
    if (!area) return nope(actor, 'noOwnSpot');
    stopSpectate(me);
    world!.teleport(me, { area, x, y, z, yaw: Number(input.yaw) || here?.yaw || 0 }, input.snap === true);
    record(actor, 'teleported', null, `${Math.round(x)} ${Math.round(y)} ${Math.round(z)} (${area})`);
    return yes(actor, 'tp');
  });

  action('freeze', 'admin.freeze', async (actor, input) => {
    const s = needOnline(actor, input); if (isResult(s)) return s;
    const rank = await outranked(actor, sb.accounts.details(s)?.spellboxId ?? null);
    if (rank) return nope(actor, rank === 'owner' ? 'ownerFreeze' : 'outranked');
    const on = typeof input.on === 'boolean' ? input.on : !frozen.has(s);
    if (on) frozen.add(s); else frozen.delete(s);
    touch();
    sb.push(s, 'sb-admin:freeze', { on, text: tr(s, on ? 'admin.freeze.on' : 'admin.freeze.off') });
    record(actor, on ? 'froze' : 'unfroze', label(s), '');
    return yes(actor, on ? 'froze' : 'unfroze', { who: label(s) }, { frozen: on });
  });

  action('spectate', 'admin.spectate', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    if (input.target === null || input.target === undefined || input.target === '' || input.target === 'stop') {
      if (!spectators.has(me)) return nope(actor, 'notSpectating');
      stopSpectate(me);
      record(actor, 'specStopped', null, '');
      return yes(actor, 'specStopped');
    }
    const s = needOnline(actor, input); if (isResult(s)) return s;
    if (s === me) return nope(actor, 'specSelf');
    const at = world?.where(s);
    if (!at) return nope(actor, 'noSpot');
    const mine = world?.where(me);
    // Spectating takes over the body from noclip (the client stops flying on its own).
    noclip.delete(me);
    if (mine && mine.area !== at.area) world?.teleport(me, at, false);
    const back = spectators.get(me)?.back ?? mine ?? null;
    const name = label(s);
    spectators.set(me, { target: s, back, area: at.area, last: at, label: name });
    world?.setGhost(me, true);
    sb.push(me, 'sb-admin:spectate', { on: true, target: s, at, label: name });
    record(actor, 'spectating', label(s), '');
    return yes(actor, 'spectating', { who: label(s) });
  });

  /** Where people were before staff moved them, for "send back". */
  const lastSpot = new Map<number, Spot>();
  const realTeleport = world?.teleport.bind(world);
  if (world && realTeleport) {
    world.teleport = (source, spot, snap) => {
      const was = world.where(source);
      if (was) lastSpot.set(source, was);
      return realTeleport(source, spot, snap);
    };
  }

  action('noclip', 'admin.noclip', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    if (!world) return nope(actor, 'noGame');
    const on = typeof input.on === 'boolean' ? input.on : !noclip.has(me);
    setNoclip(me, on);
    return yes(actor, on ? 'noclipOn' : 'noclipOff', {}, { on });
  });

  action('invisible', 'admin.ghost', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !ghosts.invisible.has(me);
    if (on) ghosts.invisible.add(me); else ghosts.invisible.delete(me);
    world?.setVisible(me, !on);
    record(actor, on ? 'invisibleOn' : 'invisibleOff', null, '');
    return yes(actor, on ? 'invisibleOn' : 'invisibleOff', {}, { on });
  });

  action('god', 'admin.ghost', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !ghosts.god.has(me);
    if (on) ghosts.god.add(me); else ghosts.god.delete(me);
    world?.setInvulnerable(me, on);
    record(actor, on ? 'godOn' : 'godOff', null, '');
    return yes(actor, on ? 'godOn' : 'godOff', {}, { on });
  });

  action('ids', 'admin.ids', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !showingIds.has(me);
    if (on) showingIds.add(me); else showingIds.delete(me);
    if (!on) sb.push(me, 'sb-admin:ids', { on: false, list: [] });
    else pushIds(me);
    return yes(actor, on ? 'idsOn' : 'idsOff', {}, { on });
  });

  // Everything that changes a character (school, spells, level, job, money, items, name) lives in
  // character.ts, and is logged there as an edit on the player's record too.
  const { edited } = registerCharacterActions({ sb, store, action, needCharacter, record, label, yes, nope });
  // Brooms and mounts live in the game's own inventory: mounts.ts gives them and puts them back at each login.
  const mounts = registerMounts({ sb, world: world?.mounts, action, needCharacter, edited, label, yes, nope, warn: (m) => log.warn(m) });

  action('time', 'admin.world', (actor, input) => {
    const h = Number(input.hour), m = Number(input.minute ?? 0);
    if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59) return nope(actor, 'time');
    if (!world?.setTime(h, m)) return nope(actor, 'gameRefused');
    const hhmm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    record(actor, 'time', null, hhmm);
    return yes(actor, 'time', { time: hhmm });
  });

  action('weather', 'admin.world', (actor, input) => {
    const name = clean(input.weather, 64);
    if (!name) return nope(actor, 'weatherWhich');
    if (!world?.setWeather(name)) return nope(actor, 'gameRefused');
    record(actor, 'weather', null, name);
    return yes(actor, 'weather', { name });
  });

  action('timescale', 'admin.world', (actor, input) => {
    const v = Number(input.value);
    if (!Number.isFinite(v) || v < 0 || v > 60) return nope(actor, 'timescale');
    if (!world?.setTimeScale(v)) return nope(actor, 'gameRefused');
    record(actor, 'timescale', null, `${v} min/s`);
    return yes(actor, 'timescale', { value: v });
  });

  action('restart', 'admin.server', (actor, input) => {
    const minutes = Math.round(Number(input.minutes));
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 240) return nope(actor, 'restartMinutes');
    restart.at = clock() + minutes * 60_000;
    restart.reason = clean(input.reason, 120) || `requested by ${actor.name}`;
    warned = new Set(config.restarts.warnAt.filter((m) => m > minutes));
    record(actor, 'restart', null, minutes ? `in ${minutes} min` : 'now');
    if (minutes === 0) { restart.at = null; void doRestart(); return yes(actor, 'restartNow'); }
    return yes(actor, 'restart', { minutes, warn: config.restarts.warnAt.filter((m) => m <= minutes).join(', ') || '-' });
  });

  action('cancelRestart', 'admin.server', (actor) => {
    if (restart.at === null) return nope(actor, 'noRestart');
    restart.at = null;
    for (const s of sb.getConnected()) sb.push(s, 'sb-admin:notice', { kind: 'restart', title: tr(s, 'admin.restart.title'), text: tr(s, 'admin.restart.cancelled'), seconds: 6 });
    record(actor, 'restartCancelled', null, '');
    return yes(actor, 'restartCancelled');
  });

  action('kickall', 'admin.server', (actor, input) => {
    const given = clean(input.reason, 300);
    const list = [...sb.getConnected()].filter((s) => s !== actor.source);
    for (const s of list) sb.accounts.kick(s, tr(s, 'admin.kick.message', { staff: actor.name, reason: given || tr(s, 'admin.reason.maintenance') }));
    record(actor, 'kickall', null, `${list.length} player(s): ${given || 'Server maintenance'}`);
    return yes(actor, 'kickall', { count: list.length });
  });

  action('report', 'admin.reports', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const status = input.status === 'closed' || input.status === 'claimed' || input.status === 'open' ? input.status : 'claimed';
    const before = await store.report(ref);
    if (!before) return nope(actor, 'noReport', { ref: ref || '?' });
    // Closing twice would tell the player twice; taking your own report again changes nothing.
    if (status === 'closed' && before.status === 'closed') return nope(actor, 'reportClosed', { ref: before.ref, name: before.handlerName || '?' });
    if (status === 'claimed' && before.status === 'claimed' && before.handlerId === actor.accountId) return yes(actor, 'reportMine', { ref: before.ref }, before);
    const r = await store.updateReport(ref, { status, handlerId: actor.accountId, handlerName: actor.name, ...(input.note !== undefined ? { note: clean(input.note, 500) } : {}) });
    if (!r) return nope(actor, 'noReport', { ref: ref || '?' });
    const who = sb.accounts.resolve(r.reporterId);
    if (who !== undefined && status === 'closed') sb.push(who, 'sb-admin:notice', { kind: 'info', text: tr(who, 'admin.report.closed', { ref: r.ref, note: r.note || '-' }), seconds: 10 });
    // The first time someone picks it up, the player hears their report is being looked at.
    if (who !== undefined && status === 'claimed' && before.status === 'open') sb.push(who, 'sb-admin:notice', { kind: 'info', text: tr(who, 'admin.report.claimed', { ref: r.ref }), seconds: 6 });
    record(actor, status === 'closed' ? 'reportClosed' : status === 'claimed' ? 'reportTaken' : 'reportReopened', r.ref, r.note ?? '');
    notifyReports(r);
    if (status === 'claimed' && before.status === 'claimed' && before.handlerName) return yes(actor, 'reportTakenOver', { ref: r.ref, name: before.handlerName }, r);
    return yes(actor, status === 'closed' ? 'reportClosed' : status === 'claimed' ? 'reportTaken' : 'reportReopened', { ref: r.ref }, r);
  });

  action('role', 'admin.roles', async (actor, input) => {
    const id = await sb.accounts.find(clean(input.account ?? input.target, 64));
    if (!id) return nope(actor, 'noAccountRole');
    const role = clean(input.role, 32);
    if (!sb.permissions.roles()[role]) return nope(actor, 'noRole', { role: role || '?' });
    // Only the owner hands out owner, and nobody hands out more than they have.
    if (actor.via !== 'console') {
      const mine = await sb.permissions.rolesOf(actor.accountId);
      if (role === 'owner' && !mine.includes('owner')) return nope(actor, 'ownerOnly');
      if (!mine.includes('owner') && (sb.permissions.roles()[role] ?? []).some((p) => p === '*' || p === 'admin.*' || p === 'admin.roles')) return nope(actor, 'ownerRole');
    }
    if (input.remove === true) {
      await sb.permissions.revoke(id, role);
      record(actor, 'roleTaken', id, role);
      return yes(actor, 'roleTaken', { role, who: id });
    }
    if (!(await sb.permissions.grant(id, role, actor.name))) return nope(actor, 'roleGrant', { role });
    record(actor, 'roleGiven', id, role);
    return yes(actor, 'roleGiven', { role, who: id });
  });

  /* ---------------- noclip (also its own command and key) ---------------- */

  const noclip = new Set<number>();
  function setNoclip(source: number, on: boolean) {
    if (on === noclip.has(source)) return;
    if (on) { stopSpectate(source); noclip.add(source); } else noclip.delete(source);
    world?.setGhost(source, on);
    sb.push(source, 'sb-admin:noclip', { on });
    if (!on) setTimeout(() => world?.land(source), 150);
    const a = actorFor(source);
    record(a, on ? 'noclipOn' : 'noclipOff', null, '');
  }
  sb.on('account:disconnected', (source: number) => { noclip.delete(source); showingIds.delete(source); sentIds.delete(source); });

  /* ---------------- session numbers over heads ---------------- */

  const showingIds = new Set<number>();
  /** What each staff member was last sent, so a quiet server doesn't re-send the same labels every few seconds. */
  const sentIds = new Map<number, string>();
  const idLabels = () => sb.getConnected().map((s) => {
    const d = sb.accounts.details(s);
    if (!d) return null;
    const data = sb.getPlayer(s)?.data;
    const name = data ? `${data.charinfo.firstName} ${data.charinfo.lastName}`.trim() : d.nickname;
    return { id: s, text: `[${d.sessionId}] ${name}` };
  }).filter((x): x is { id: number; text: string } => !!x);
  function pushIds(source: number, all = idLabels(), force = true) {
    const list = all.filter((r) => r.id !== source);
    const sig = JSON.stringify(list);
    // The client keeps a label 20 seconds, so an unchanged list is still sent again every 12 or so.
    const key = `${sig}|${Math.floor(clock() / 12_000)}`;
    if (!force && sentIds.get(source) === key) return;
    sentIds.set(source, key);
    sb.push(source, 'sb-admin:ids', { on: true, list });
  }
  sb.every(4_000, () => {
    if (!showingIds.size) return;
    const all = idLabels();
    for (const s of showingIds) pushIds(s, all, false);
  });

  /* ---------------- reports from players ---------------- */

  const reportListeners = new Set<(r: ReportRecord) => void>();
  function notifyReports(r: ReportRecord) {
    for (const fn of reportListeners) { try { fn({ ...r }); } catch { /* ignore */ } }
  }
  const lastReport = new Map<string, number>();
  if (config.reports.enabled) {
    sb.commands.register('report', { help: 'admin.cmd.report', preLogin: true }, async (p, args, source) => {
      const acc = sb.accounts.get(source);
      if (!acc?.spellboxId) return;
      let text = args.join(' ').trim();
      if (text.length < 3) return say(source, tr(source, 'admin.report.usage'));
      const prev = lastReport.get(acc.spellboxId) ?? 0;
      if (clock() - prev < config.reports.cooldownSeconds * 1000) return say(source, tr(source, 'admin.report.cooldown'));
      lastReport.set(acc.spellboxId, clock());
      // "/report 4 he keeps blocking the door": a session number first names who it's about.
      let target: { id: string | null; name: string | null } = { id: null, name: null };
      const first = args[0] ?? '';
      if (/^\d{1,4}$/.test(first) && args.length > 1) {
        const s = sb.accounts.resolve(first);
        if (s !== undefined) {
          const r = row(s);
          target = { id: r?.spellboxId ?? null, name: r ? (r.character?.name ?? r.nickname) : null };
          text = args.slice(1).join(' ');
        }
      }
      const name = p ? `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}` : (acc.username ?? world?.name(source) ?? 'player');
      const r = await store.addReport({ reporterId: acc.spellboxId, reporterName: name, targetId: target.id, targetName: target.name, message: clean(text, 1000) });
      const staff = sb.getConnected().filter((s) => s !== source && sb.permissions.has(s, 'admin.reports'));
      for (const s of staff) {
        const line = target.name ? tr(s, 'admin.report.aboutLine', { name, target: target.name, message: r.message }) : `${name}: ${r.message}`;
        sb.push(s, 'sb-admin:notice', { kind: 'report', title: tr(s, 'admin.report.title', { ref: r.ref }), text: line, seconds: 10 });
        say(s, `[${tr(s, 'admin.report.title', { ref: r.ref })}] ${line}  (F7)`);
      }
      say(source, tr(source, staff.length ? 'admin.report.sent' : 'admin.report.saved', { ref: r.ref }));
      log.info(`report ${r.ref} from ${name} (${acc.spellboxId})${target.name ? ` about ${target.name}` : ''}: ${r.message}`);
      notifyReports(r);
      sb.emit('admin:report', { ...r });
    });
  }

  /* ---------------- the warn screen's answer ---------------- */

  sb.callbacks.registerPreLogin('sb-admin:ack', async (source, input) => {
    const ref = clean((input as { ref?: unknown })?.ref, 16);
    const acc = sb.accounts.get(source);
    if (!ref || !acc?.spellboxId) return false;
    return store.ack(ref, acc.spellboxId);
  }, { perSecond: 2 });

  /* ---------------- the public face ---------------- */

  async function details(q: { source?: number; accountId?: string }, viewer: Viewer = 'all'): Promise<unknown> {
    const sees = viewer === 'all' ? () => true : ((set) => (p: string) => set.has(p))(new Set(viewer));
    let source = q.source;
    let accountId = q.accountId ?? null;
    if (source !== undefined) accountId = sb.accounts.details(source)?.spellboxId ?? accountId;
    // The profile, the record and the roles don't depend on each other: ask for all three at once
    // (and the profile only once, it also says whether they're online).
    const [profile, history, roles] = accountId
      ? await Promise.all([
        sb.accounts.profile(accountId),
        // The record is for people who may read history; with notes alone, the notes.
        sees('admin.history') ? store.history({ accountId, limit: 100 }).then((h) => h.rows)
          : sees('admin.notes') ? store.history({ accountId, kind: 'note', limit: 100 }).then((h) => h.rows) : Promise.resolve([] as ActionRecord[]),
        sb.permissions.rolesOf(accountId),
      ])
      : [undefined, [] as ActionRecord[], [] as string[]];
    if (source === undefined) source = profile?.online?.source;
    const live = source !== undefined ? row(source) : undefined;
    const conn = source !== undefined ? sb.accounts.details(source) : undefined;
    const p = source !== undefined ? sb.getPlayer(source) : undefined;
    // IPs, hardware ids and the PCs an account has used are for people who can ban.
    const ids = sees('admin.ban');
    return {
      live: live ?? null,
      connection: conn ? { ping: conn.ping, connectedAt: conn.connectedAt, discord: conn.discordName || conn.discordId || '', steam: conn.steamId, epic: conn.epicId, arcaneId: ids ? conn.arcaneId : '', ip: ids ? conn.ip : '', hardwareId: ids ? conn.hardwareId : '' } : null,
      character: p ? { ...characterDetails(sb, p), mounts: world?.mounts ? mounts.of(p).map((id) => mounts.find(id)?.label ?? id) : null } : null,
      account: profile ? (ids ? profile : { ...profile, devices: [] }) : null,
      roles,
      history,
      ban: accountId ? store.findBan(accountId, []) ?? null : null,
      spot: source !== undefined ? world?.where(source) ?? null : null,
    };
  }

  const admin: Admin = {
    config, store, can, allowed, players, playerPage, restart, text,
    get playersRev() { return playersRev; },
    async audit(q) {
      const r = await store.audit(q);
      return { rows: r.rows.map((a) => ({ id: a.id, at: a.at, by: a.by, via: a.via, code: a.code, action: a.action, target: a.target, detail: a.detail })), total: r.total };
    },
    recordCode: record,
    onReport: (fn) => { reportListeners.add(fn); return () => { reportListeners.delete(fn); }; },
    toggleNoclip: (s) => setNoclip(s, !noclip.has(s)),
    selfState: (s) => ({ noclip: noclip.has(s), invisible: ghosts.invisible.has(s), god: ghosts.god.has(s), ids: showingIds.has(s), spectating: spectators.get(s)?.target ?? null }),
    player: row,
    details,
    lists(perms) {
      const has = new Set(perms);
      return {
        items: has.has('admin.items')
          ? Object.entries(sb.items.all()).map(([name, d]) => ({ name, label: sb.i18n.label('en', `items.${name}`, d.label), category: d.gear ? (d.gear.slot === 'wand' ? 'wand' : 'clothing') : d.category ?? 'misc' }))
            .sort((a, b) => a.label.localeCompare(b.label))
          : [],
        mounts: has.has('admin.items') ? mounts.all().map((m) => ({ id: m.id, label: m.label, broom: m.broom })) : [],
        jobs: has.has('admin.jobs') ? Object.entries(sb.jobs.all()).map(([name, d]) => ({ name, label: d.label, grades: Object.entries(d.grades ?? {}).map(([g, v]) => ({ grade: Number(g), label: (v as { label?: string }).label ?? g })) })) : [],
        ...editLists(sb, has),
      };
    },
    actor: actorFor,
    isFrozen: (s) => frozen.has(s),
    spectating: (s) => spectators.get(s)?.target,
    activity: (limit = 100) => feed.slice(0, limit).map((a) => ({ ...a })),
    record: (actor, action, target, detail) => write(actor, null, clean(action, 32), target === null ? null : clean(target, 80), clean(detail, 300)),
    onActivity: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async run(actor, name, input) {
      const a = actions[name];
      if (!a) return nope(actor, 'unknownAction', { name: clean(name, 32) });
      if (!(await can(actor, a.perm))) return nope(actor, 'needPerm', { perm: a.perm });
      try {
        return await a.run(actor, input && typeof input === 'object' ? input : {});
      } catch (e) {
        log.error(`${name} failed`, e);
        return nope(actor, 'failed', { error: String((e as Error)?.message ?? e).slice(0, 200) });
      }
    },
  };
  return admin;
}
