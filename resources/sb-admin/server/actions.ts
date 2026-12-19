import { type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';
import { characterDetails, editLists, registerCharacterActions } from './character.js';
import { formatDuration, parseDuration, type AdminConfig } from './config.js';
import type { ActionRecord, AdminStore, ReportRecord } from './store.js';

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
}

/** Who did it. `console` is the server console (and web logins made from it): it can do anything. */
export interface Actor {
  accountId: string;
  name: string;
  /** Online in game, when they are. */
  source?: number;
  via: 'game' | 'web' | 'console';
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
  'admin.items': 'Give and take items',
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
};

/** A line in the activity feed: everything staff did, newest first, kept in memory. */
export interface Activity { at: string; by: string; via: Actor['via']; action: string; target: string | null; detail: string }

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
  player(source: number): PlayerRow | undefined;
  /** What the staff screens fill their pickers from (items, jobs, groups, subjects, spells), for someone with these permissions. */
  lists(perms: string[]): StaffLists;
  /** Details for the player window: live info, account, characters, history. */
  details(query: { source?: number; accountId?: string }): Promise<unknown>;
  activity(limit?: number): Activity[];
  /** Adds a line to the activity feed for something done outside sb-admin (sb-auror's arrests). */
  record(actor: Actor, action: string, target: string | null, detail: string): void;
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
  items: { name: string; label: string }[];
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
  const tr = (source: number, key: string, vars?: Record<string, string | number>) => sb.i18n.t(source, key, vars);

  const record = (actor: Actor, action: string, target: string | null, detail: string) => {
    const a: Activity = { at: new Date(clock()).toISOString(), by: actor.name, via: actor.via, action, target, detail };
    feed.unshift(a);
    if (feed.length > 300) feed.length = 300;
    log.info(`${actor.name} (${actor.via}) ${action}${target ? ` ${target}` : ''}${detail ? `: ${detail}` : ''}`);
    for (const fn of listeners) { try { fn({ ...a }); } catch { /* a listener never stops an action */ } }
    sb.emit('admin:action', { ...a });
  };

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
    if (targetLeft) say(source, 'The player you were spectating left.');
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

  const needOnline = (input: Record<string, unknown>): number | ActResult => {
    const s = online(input.target);
    return s === undefined ? no(`Nobody online matches ${clean(input.target, 40) || '?'}.`) : s;
  };
  const needCharacter = (input: Record<string, unknown>): SpellBoxPlayer | ActResult => {
    const s = online(input.target);
    const p = s !== undefined ? sb.getPlayer(s) : undefined;
    return p ?? no(`Nobody with a character in play matches ${clean(input.target, 40) || '?'}.`);
  };
  const isResult = (x: unknown): x is ActResult => typeof x === 'object' && x !== null && 'ok' in x;
  const self = (actor: Actor): number | ActResult => (actor.source !== undefined && sb.accounts.details(actor.source) ? actor.source : no('That needs you in game.'));

  /** Is this target above the actor? Staff can't act on the owner role unless they hold it. */
  async function outranked(actor: Actor, accountId: string | null): Promise<boolean> {
    if (!accountId || actor.via === 'console' || actor.accountId === accountId) return false;
    const theirs = await sb.permissions.rolesOf(accountId);
    if (!theirs.includes('owner')) return false;
    return !(await sb.permissions.rolesOf(actor.accountId)).includes('owner');
  }

  action('kick', 'admin.kick', async (actor, input) => {
    const s = needOnline(input); if (isResult(s)) return s;
    const reason = clean(input.reason, 300) || 'No reason given';
    const d = sb.accounts.details(s)!;
    if (await outranked(actor, d.spellboxId)) return no("You can't kick the server owner.");
    const who = label(s);
    await store.add({ kind: 'kick', accountId: d.spellboxId, targetName: row(s)?.character?.name ?? d.nickname, citizenId: sb.getPlayer(s)?.citizenId ?? null, ids: [], reason, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    sb.accounts.kick(s, tr(s, 'admin.kick.message', { staff: actor.name, reason }));
    record(actor, 'kicked', who, reason);
    return ok(`Kicked ${who}.`);
  });

  /** A target for warns, bans and notes: someone online, or an account by id/username. */
  async function anyone(input: Record<string, unknown>): Promise<{ source?: number; accountId: string | null; name: string; citizenId: string | null } | ActResult> {
    const s = online(input.target);
    if (s !== undefined) {
      const d = sb.accounts.details(s)!;
      const p = sb.getPlayer(s);
      return { source: s, accountId: d.spellboxId, name: p ? `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}` : (d.username ?? d.nickname), citizenId: p?.citizenId ?? null };
    }
    const q = clean(input.target ?? input.account, 64);
    const id = q ? await sb.accounts.find(q) : undefined;
    if (!id) return no(`No player or account matches ${q || '?'}.`);
    const prof = await sb.accounts.profile(id);
    if (prof?.online) return { source: prof.online.source, accountId: id, name: prof.username ?? id, citizenId: sb.getPlayer(prof.online.source)?.citizenId ?? null };
    return { accountId: id, name: prof?.username ?? prof?.characters[0]?.name ?? id, citizenId: null };
  }

  action('warn', 'admin.warn', async (actor, input) => {
    const t = await anyone(input); if (isResult(t)) return t;
    const reason = clean(input.reason, 400);
    if (!reason) return no('A warning needs a reason.');
    const w = await store.add({ kind: 'warn', accountId: t.accountId, targetName: t.name, citizenId: t.citizenId, ids: [], reason, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    if (t.source !== undefined) pushWarn(t.source, w);
    record(actor, 'warned', `${t.name}${t.accountId ? ` (${t.accountId})` : ''}`, `${reason} [${w.ref}]`);
    return ok(t.source !== undefined ? `Warned ${t.name} (${w.ref}).` : `Warned ${t.name} (${w.ref}). They'll see it next time they join.`, w);
  });

  action('ban', 'admin.ban', async (actor, input) => {
    const t = await anyone(input); if (isResult(t)) return t;
    const reason = clean(input.reason, 400);
    if (!reason) return no('A ban needs a reason.');
    const ms = parseDuration(String(input.duration ?? ''));
    if (ms === null) return no('Durations look like 30m, 6h, 3d, 2w, 1mo or perm.');
    if (actor.accountId === t.accountId) return no("You can't ban yourself.");
    if (await outranked(actor, t.accountId)) return no("You can't ban the server owner.");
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
    return ok(`Banned ${t.name} ${ms > 0 ? `for ${formatDuration(ms)}` : 'permanently'} (${ban.ref}).`, ban);
  });

  action('unban', 'admin.ban', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'ban') return no(`No ban ${ref || '?'}.`);
    const r = await store.revoke(ref, actor.name, clean(input.reason, 300) || 'Lifted');
    if (!r) return no(`${ref} was already lifted.`);
    record(actor, 'unbanned', `${a.targetName}${a.accountId ? ` (${a.accountId})` : ''}`, `${a.ref}${input.reason ? `: ${clean(input.reason, 300)}` : ''}`);
    return ok(`Lifted ${a.ref} on ${a.targetName}.`, r);
  });

  action('revokeWarn', 'admin.warn', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const a = await store.byRef(ref);
    if (!a || a.kind !== 'warn') return no(`No warning ${ref || '?'}.`);
    const r = await store.revoke(ref, actor.name, clean(input.reason, 300) || 'Taken back');
    if (!r) return no(`${ref} was already taken back.`);
    record(actor, 'took back a warning on', a.targetName, a.ref);
    return ok(`Took back ${a.ref}.`, r);
  });

  action('note', 'admin.notes', async (actor, input) => {
    const t = await anyone(input); if (isResult(t)) return t;
    if (!t.accountId) return no('Notes go on an account.');
    const text = clean(input.text ?? input.reason, 500);
    if (!text) return no('The note is empty.');
    const n = await store.add({ kind: 'note', accountId: t.accountId, targetName: t.name, citizenId: t.citizenId, ids: [], reason: text, authorId: actor.accountId, authorName: actor.name, expiresAt: null });
    record(actor, 'noted on', t.name, text);
    return ok('Note saved.', n);
  });

  action('dm', 'admin.dm', (actor, input) => {
    const s = needOnline(input); if (isResult(s)) return s;
    const text = clean(input.text, 400);
    if (!text) return no('The message is empty.');
    sb.push(s, 'sb-admin:notice', { kind: 'dm', title: tr(s, 'admin.dm.title'), text, by: actor.name, seconds: Math.max(config.announce.seconds, 10) });
    say(s, `${tr(s, 'admin.dm.title')} (${actor.name}): ${text}`);
    record(actor, 'messaged', label(s), text);
    return ok(`Sent to ${label(s)}.`);
  });

  action('announce', 'admin.announce', (actor, input) => {
    const text = clean(input.text, 400);
    if (!text) return no('The announcement is empty.');
    for (const s of sb.getConnected()) {
      sb.push(s, 'sb-admin:notice', { kind: 'announce', title: tr(s, 'admin.announce.title'), text, by: actor.name, seconds: config.announce.seconds });
      say(s, `${tr(s, 'admin.announce.title')}: ${text}`);
    }
    record(actor, 'announced', null, text);
    return ok(`Announced to ${sb.getConnected().length} player(s).`);
  });

  action('heal', 'admin.heal', (actor, input) => {
    const s = input.target === undefined || input.target === 'me' ? self(actor) : needOnline(input); if (isResult(s)) return s;
    if (!world?.heal(s)) return no("Couldn't heal them (still loading in?).");
    if (s !== actor.source) sb.push(s, 'sb-admin:notice', { kind: 'info', text: tr(s, 'admin.heal.done'), seconds: 4 });
    record(actor, 'healed', s === actor.source ? 'themself' : label(s), '');
    return ok(s === actor.source ? 'Healed.' : `Healed ${label(s)}.`);
  });

  action('goto', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const s = needOnline(input); if (isResult(s)) return s;
    const at = world?.where(s);
    if (!at) return no("Can't see where they are.");
    stopSpectate(me);
    world!.teleport(me, { ...at, x: at.x - 150 * Math.cos((at.yaw * Math.PI) / 180), y: at.y - 150 * Math.sin((at.yaw * Math.PI) / 180) }, false);
    record(actor, 'went to', label(s), at.area);
    return ok(`Went to ${label(s)}.`);
  });

  action('bring', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const s = needOnline(input); if (isResult(s)) return s;
    const at = world?.where(me);
    if (!at) return no("Can't read your position.");
    world!.teleport(s, { ...at, x: at.x + 150 * Math.cos((at.yaw * Math.PI) / 180), y: at.y + 150 * Math.sin((at.yaw * Math.PI) / 180), yaw: at.yaw + 180 }, false);
    sb.push(s, 'sb-admin:notice', { kind: 'info', text: tr(s, 'admin.bring.done'), seconds: 4 });
    record(actor, 'brought', label(s), at.area);
    return ok(`Brought ${label(s)}.`);
  });

  action('sendback', 'admin.teleport', (actor, input) => {
    const s = needOnline(input); if (isResult(s)) return s;
    const back = lastSpot.get(s);
    if (!back) return no('Nowhere to send them back to.');
    world?.teleport(s, back, true);
    record(actor, 'sent back', label(s), '');
    return ok(`Sent ${label(s)} back.`);
  });

  action('tp', 'admin.teleport', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const here = world?.where(me);
    const [x, y, z] = [Number(input.x), Number(input.y), Number(input.z)];
    if (![x, y, z].every(Number.isFinite) || [x, y, z].some((n) => Math.abs(n) > 5e7)) return no('Coordinates are three numbers: x y z.');
    const area = clean(input.area, 64) || here?.area;
    if (!area) return no("Can't read your position.");
    stopSpectate(me);
    world!.teleport(me, { area, x, y, z, yaw: Number(input.yaw) || here?.yaw || 0 }, input.snap === true);
    record(actor, 'teleported to', null, `${Math.round(x)} ${Math.round(y)} ${Math.round(z)} (${area})`);
    return ok('Teleported.');
  });

  action('freeze', 'admin.freeze', async (actor, input) => {
    const s = needOnline(input); if (isResult(s)) return s;
    if (await outranked(actor, sb.accounts.details(s)?.spellboxId ?? null)) return no("You can't freeze the server owner.");
    const on = typeof input.on === 'boolean' ? input.on : !frozen.has(s);
    if (on) frozen.add(s); else frozen.delete(s);
    sb.push(s, 'sb-admin:freeze', { on, text: tr(s, on ? 'admin.freeze.on' : 'admin.freeze.off') });
    record(actor, on ? 'froze' : 'unfroze', label(s), '');
    return ok(`${on ? 'Froze' : 'Unfroze'} ${label(s)}.`, { frozen: on });
  });

  action('spectate', 'admin.spectate', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    if (input.target === null || input.target === undefined || input.target === '' || input.target === 'stop') {
      if (!spectators.has(me)) return no("You're not spectating anyone.");
      stopSpectate(me);
      record(actor, 'stopped spectating', null, '');
      return ok('Stopped spectating.');
    }
    const s = needOnline(input); if (isResult(s)) return s;
    if (s === me) return no("You can't spectate yourself.");
    const at = world?.where(s);
    if (!at) return no("Can't see where they are.");
    const mine = world?.where(me);
    // Spectating takes over the body from noclip (the client stops flying on its own).
    noclip.delete(me);
    if (mine && mine.area !== at.area) world?.teleport(me, at, false);
    const back = spectators.get(me)?.back ?? mine ?? null;
    const name = label(s);
    spectators.set(me, { target: s, back, area: at.area, last: at, label: name });
    world?.setGhost(me, true);
    sb.push(me, 'sb-admin:spectate', { on: true, target: s, at, label: name });
    record(actor, 'is spectating', label(s), '');
    return ok(`Spectating ${label(s)}. Press Backspace (or /spectate) to stop.`);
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
    if (!world) return no('Noclip needs the game.');
    const on = typeof input.on === 'boolean' ? input.on : !noclip.has(me);
    setNoclip(me, on);
    return ok(on ? 'Noclip on. WASD to fly, Space up, Ctrl down, Shift fast, Alt slow.' : 'Noclip off.', { on });
  });

  action('invisible', 'admin.ghost', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !ghosts.invisible.has(me);
    if (on) ghosts.invisible.add(me); else ghosts.invisible.delete(me);
    world?.setVisible(me, !on);
    record(actor, on ? 'went invisible' : 'became visible again', null, '');
    return ok(on ? "You're invisible to everyone else." : "You're visible again.", { on });
  });

  action('god', 'admin.ghost', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !ghosts.god.has(me);
    if (on) ghosts.god.add(me); else ghosts.god.delete(me);
    world?.setInvulnerable(me, on);
    record(actor, on ? 'turned god mode on' : 'turned god mode off', null, '');
    return ok(on ? 'God mode on: nothing can hurt you.' : 'God mode off.', { on });
  });

  action('ids', 'admin.ids', (actor, input) => {
    const me = self(actor); if (isResult(me)) return me;
    const on = typeof input.on === 'boolean' ? input.on : !showingIds.has(me);
    if (on) showingIds.add(me); else showingIds.delete(me);
    if (!on) sb.push(me, 'sb-admin:ids', { on: false, list: [] });
    else pushIds(me);
    return ok(on ? 'Session numbers shown over heads.' : 'Session numbers hidden.', { on });
  });

  // Everything that changes a character (school, spells, level, job, money, items, name) lives in
  // character.ts, and is logged there as an edit on the player's record too.
  registerCharacterActions({ sb, store, action, needCharacter, record, label });

  action('time', 'admin.world', (actor, input) => {
    const h = Number(input.hour), m = Number(input.minute ?? 0);
    if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59) return no('Time is an hour 0-23 and a minute 0-59.');
    if (!world?.setTime(h, m)) return no("The game didn't take that time.");
    record(actor, 'set the time to', null, `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    return ok(`Time set to ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}. (If sb-school's school day is on, its clock takes over again at the next tick.)`);
  });

  action('weather', 'admin.world', (actor, input) => {
    const name = clean(input.weather, 64);
    if (!name) return no('Which weather?');
    if (!world?.setWeather(name)) return no("The game didn't take that weather.");
    record(actor, 'set the weather to', null, name);
    return ok(`Weather set to ${name}.`);
  });

  action('timescale', 'admin.world', (actor, input) => {
    const v = Number(input.value);
    if (!Number.isFinite(v) || v < 0 || v > 60) return no('Game minutes per real second, 0 to 60.');
    if (!world?.setTimeScale(v)) return no("The game didn't take that.");
    record(actor, 'set the time speed to', null, `${v} min/s`);
    return ok(`Time runs at ${v} game minutes per second.`);
  });

  action('restart', 'admin.server', (actor, input) => {
    const minutes = Math.round(Number(input.minutes));
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 240) return no('Minutes from now, 0 to 240.');
    restart.at = clock() + minutes * 60_000;
    restart.reason = clean(input.reason, 120) || `requested by ${actor.name}`;
    warned = new Set(config.restarts.warnAt.filter((m) => m > minutes));
    record(actor, 'scheduled a restart', null, minutes ? `in ${minutes} min` : 'now');
    if (minutes === 0) { restart.at = null; void doRestart(); return ok('Restarting now.'); }
    return ok(`Restart in ${minutes} min. Players get warned at ${config.restarts.warnAt.filter((m) => m <= minutes).join(', ') || 'no'} min.`);
  });

  action('cancelRestart', 'admin.server', (actor) => {
    if (restart.at === null) return no('No restart is scheduled.');
    restart.at = null;
    for (const s of sb.getConnected()) sb.push(s, 'sb-admin:notice', { kind: 'restart', title: tr(s, 'admin.restart.title'), text: tr(s, 'admin.restart.cancelled'), seconds: 6 });
    record(actor, 'cancelled the restart', null, '');
    return ok('Restart cancelled.');
  });

  action('kickall', 'admin.server', (actor, input) => {
    const reason = clean(input.reason, 300) || 'Server maintenance';
    const list = [...sb.getConnected()].filter((s) => s !== actor.source);
    for (const s of list) sb.accounts.kick(s, tr(s, 'admin.kick.message', { staff: actor.name, reason }));
    record(actor, 'kicked everyone', null, `${list.length} player(s): ${reason}`);
    return ok(`Kicked ${list.length} player(s).`);
  });

  action('report', 'admin.reports', async (actor, input) => {
    const ref = clean(input.ref, 16);
    const status = input.status === 'closed' || input.status === 'claimed' || input.status === 'open' ? input.status : 'claimed';
    const before = await store.report(ref);
    if (!before) return no(`No report ${ref || '?'}.`);
    // Closing twice would tell the player twice; taking your own report again changes nothing.
    if (status === 'closed' && before.status === 'closed') return no(`${before.ref} is already closed${before.handlerName ? ` (by ${before.handlerName})` : ''}.`);
    if (status === 'claimed' && before.status === 'claimed' && before.handlerId === actor.accountId) return ok(`You already have ${before.ref}.`, before);
    const r = await store.updateReport(ref, { status, handlerId: actor.accountId, handlerName: actor.name, ...(input.note !== undefined ? { note: clean(input.note, 500) } : {}) });
    if (!r) return no(`No report ${ref || '?'}.`);
    const who = sb.accounts.resolve(r.reporterId);
    if (who !== undefined && status === 'closed') sb.push(who, 'sb-admin:notice', { kind: 'info', text: tr(who, 'admin.report.closed', { ref: r.ref, note: r.note || '-' }), seconds: 10 });
    // The first time someone picks it up, the player hears their report is being looked at.
    if (who !== undefined && status === 'claimed' && before.status === 'open') sb.push(who, 'sb-admin:notice', { kind: 'info', text: tr(who, 'admin.report.claimed', { ref: r.ref }), seconds: 6 });
    record(actor, `${status === 'closed' ? 'closed' : status === 'claimed' ? 'took' : 'reopened'} report`, r.ref, r.note ?? '');
    notifyReports(r);
    const from = status === 'claimed' && before.status === 'claimed' && before.handlerName ? ` (taken over from ${before.handlerName})` : '';
    return ok(`Report ${r.ref} ${status}${from}.`, r);
  });

  action('role', 'admin.roles', async (actor, input) => {
    const id = await sb.accounts.find(clean(input.account ?? input.target, 64));
    if (!id) return no('No account matches that.');
    const role = clean(input.role, 32);
    if (!sb.permissions.roles()[role]) return no(`No role called ${role || '?'}. Roles come from sb-core's config.`);
    // Only the owner hands out owner, and nobody hands out more than they have.
    if (actor.via !== 'console') {
      const mine = await sb.permissions.rolesOf(actor.accountId);
      if (role === 'owner' && !mine.includes('owner')) return no('Only the owner can make an owner.');
      if (!mine.includes('owner') && (sb.permissions.roles()[role] ?? []).some((p) => p === '*' || p === 'admin.*' || p === 'admin.roles')) return no('Only the owner can hand out that role.');
    }
    if (input.remove === true) {
      await sb.permissions.revoke(id, role);
      record(actor, `took the ${role} role from`, id, '');
      return ok(`Took ${role} from ${id}.`);
    }
    if (!(await sb.permissions.grant(id, role, actor.name))) return no(`Couldn't grant ${role}.`);
    record(actor, `gave the ${role} role to`, id, '');
    return ok(`Gave ${role} to ${id}.`);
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
    record(a, on ? 'noclip on' : 'noclip off', null, '');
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
        sb.push(s, 'sb-admin:notice', { kind: 'report', title: `Report ${r.ref}`, text: `${name}${target.name ? ` about ${target.name}` : ''}: ${r.message}`, seconds: 10 });
        say(s, `[Report ${r.ref}] ${name}${target.name ? ` about ${target.name}` : ''}: ${r.message}  (F7 → Reports)`);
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

  async function details(q: { source?: number; accountId?: string }): Promise<unknown> {
    let source = q.source;
    let accountId = q.accountId ?? null;
    if (source !== undefined) accountId = sb.accounts.details(source)?.spellboxId ?? accountId;
    // The profile, the record and the roles don't depend on each other: ask for all three at once
    // (and the profile only once, it also says whether they're online).
    const [profile, history, roles] = accountId
      ? await Promise.all([sb.accounts.profile(accountId), store.history({ accountId, limit: 100 }).then((h) => h.rows), sb.permissions.rolesOf(accountId)])
      : [undefined, [] as ActionRecord[], [] as string[]];
    if (source === undefined) source = profile?.online?.source;
    const live = source !== undefined ? row(source) : undefined;
    const conn = source !== undefined ? sb.accounts.details(source) : undefined;
    const p = source !== undefined ? sb.getPlayer(source) : undefined;
    return {
      live: live ?? null,
      connection: conn ? { ping: conn.ping, connectedAt: conn.connectedAt, discord: conn.discordName || conn.discordId || '', steam: conn.steamId, epic: conn.epicId, arcaneId: conn.arcaneId, ip: conn.ip, hardwareId: conn.hardwareId } : null,
      character: p ? characterDetails(sb, p) : null,
      account: profile ?? null,
      roles,
      history,
      ban: accountId ? store.findBan(accountId, []) ?? null : null,
      spot: source !== undefined ? world?.where(source) ?? null : null,
    };
  }

  const admin: Admin = {
    config, store, can, allowed, players, restart,
    onReport: (fn) => { reportListeners.add(fn); return () => { reportListeners.delete(fn); }; },
    toggleNoclip: (s) => setNoclip(s, !noclip.has(s)),
    selfState: (s) => ({ noclip: noclip.has(s), invisible: ghosts.invisible.has(s), god: ghosts.god.has(s), ids: showingIds.has(s), spectating: spectators.get(s)?.target ?? null }),
    player: row,
    details,
    lists(perms) {
      const has = new Set(perms);
      return {
        items: has.has('admin.items') ? Object.entries(sb.items.all()).map(([name, d]) => ({ name, label: sb.i18n.label('en', `items.${name}`, d.label) })).sort((a, b) => a.label.localeCompare(b.label)) : [],
        jobs: has.has('admin.jobs') ? Object.entries(sb.jobs.all()).map(([name, d]) => ({ name, label: d.label, grades: Object.entries(d.grades ?? {}).map(([g, v]) => ({ grade: Number(g), label: (v as { label?: string }).label ?? g })) })) : [],
        ...editLists(sb, has),
      };
    },
    actor: actorFor,
    isFrozen: (s) => frozen.has(s),
    spectating: (s) => spectators.get(s)?.target,
    activity: (limit = 100) => feed.slice(0, limit).map((a) => ({ ...a })),
    record: (actor, action, target, detail) => record(actor, clean(action, 32), target === null ? null : clean(target, 80), clean(detail, 300)),
    onActivity: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async run(actor, name, input) {
      const a = actions[name];
      if (!a) return no(`Unknown action ${clean(name, 32)}.`);
      if (!(await can(actor, a.perm))) return no(`You need ${a.perm} for that.`);
      try {
        return await a.run(actor, input ?? {});
      } catch (e) {
        log.error(`${name} failed`, e);
        return no(`That failed: ${(e as Error)?.message ?? e}`);
      }
    },
  };
  return admin;
}
