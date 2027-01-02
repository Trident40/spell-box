import type { JoinCheck, JoinGate, SpellBoxAccount, SpellBoxAccountProfile, SpellBoxConnection, TranslationVars } from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';
import type { Host, HostPlayer } from '../host.js';
import type { I18n } from './i18n.js';
import type { Commands } from '../kernel/commands.js';
import type { ConsoleCommands } from '../kernel/console.js';
import { withRetry, type DB, type Dialect, type UsersTable } from '../kernel/db.js';
import type { Logger } from '../kernel/log.js';
import type { Permissions } from '../kernel/permissions.js';
import type { RateLimiter } from '../kernel/ratelimit.js';
import { hashSecret, isSimplePin, newSpellBoxId, verifySecret } from '../kernel/secrets.js';

/*
 * Spell-Box accounts sit between ArcaneMP and the rest of the core.
 *
 * ArcaneMP proves which key file a player joined with (their accountId). That can't be faked over
 * the network, but it is just a file: copy it and you are that player, lose it and your characters
 * are gone. So every player gets a Spell-Box account of their own, with a permanent id (SB-XXXXXX).
 * Characters, roles and everything else hang off that id. With the login screen on, the account
 * also has a username, a password (to sign in from a new PC) and a PIN (for every join).
 *
 * The rest of the core never sees a player until they are signed in: `accounts.host` is the
 * ArcaneMP host with everyone on the login screen filtered out, and `accountId` on its players is
 * the Spell-Box id.
 */

type Screen = 'welcome' | 'pin' | 'setup' | 'done';

interface Session {
  raw: HostPlayer;
  source: number;
  arcaneId: string;
  /** 1 for the first player online, then 2, 3... Freed numbers are handed out again. */
  sessionId: number;
  /** The Spell-Box account this key file is linked to, if any. */
  linked: string | null;
  spellboxId: string | null;
  username: string | null;
  signedIn: boolean;
  /** The language saved on the account this PC is linked to. */
  savedLanguage: string | null;
  /** Wrong guesses this visit. */
  misses: number;
  /** When they joined (ISO). */
  connectedAt: string;
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
  player?: HostPlayer;
}

interface Request { id?: unknown; action?: unknown; username?: unknown; password?: unknown; pin?: unknown }
/** Text for the player, translated when it's sent: a locale key, and values (which can be text to translate too). */
interface Msg { key: string; vars?: Record<string, string | number | Msg> }
/** `retryAfter`: seconds until trying again can work (a lock, a rate limit), for the screen's countdown. */
type Reply = { ok: true } | { ok: false; error: Msg; field?: 'username' | 'password' | 'pin'; retryAfter?: number };
const msg = (key: string, vars?: Msg['vars']): Msg => (vars ? { key: `core.accounts.${key}`, vars } : { key: `core.accounts.${key}` });

const USERNAME = /^[A-Za-z0-9_.-]{3,20}$/;
const now = () => new Date().toISOString();
const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : '');

export class Accounts {
  /** The host the rest of the core uses: signed-in players only. */
  readonly host: Host;
  private readonly sessions = new Map<number, Session>();
  private readonly online = new Map<string, Session>();
  private readonly joined: ((p: HostPlayer) => void)[] = [];
  private readonly left: ((p: HostPlayer) => void)[] = [];
  /** Checks that can turn a player away before the login screen shows (sb-admin's bans). */
  private readonly gates: JoinGate[] = [];
  /** Wrong guesses per key file, across reconnects, so leaving and rejoining doesn't reset them. */
  private readonly deviceMisses = new Map<string, { count: number; until: number; at: number }>();
  /**
   * Wrong passwords for a name from PCs that aren't linked to it, by lowercased name. Kept apart
   * from the account's own lock on purpose: anyone can type someone else's name, and that must
   * not lock the real owner (who signs in with a PIN on their own PC) out of their account.
   * Counted for names that don't exist too, so the answers never tell which names are real.
   */
  private readonly nameMisses = new Map<string, { count: number; level: number; until: number; at: number }>();
  private readonly cfg: CoreConfig['accounts'];
  private readonly dialect: Dialect;

  constructor(
    private readonly raw: Host,
    private readonly db: DB,
    config: CoreConfig,
    private readonly perms: Permissions,
    private readonly limiter: RateLimiter,
    private readonly log: Logger,
    private readonly i18n: I18n,
    private readonly clock: () => number = Date.now,
  ) {
    this.cfg = config.accounts;
    this.dialect = config.database.driver;
    if (this.cfg.pinLength.min > this.cfg.pinLength.max) this.cfg.pinLength.max = this.cfg.pinLength.min;

    const live = (id: number) => { const s = this.sessions.get(id); return s?.signedIn ? s : undefined; };
    this.host = {
      resourceDir: raw.resourceDir,
      hostVersion: raw.hostVersion,
      onPlayerConnected: (h) => { this.joined.push(h); },
      onPlayerDisconnected: (h) => { this.left.push(h); },
      onAppearanceChanged: (h) => raw.onAppearanceChanged((p, look) => { const s = live(p.id); if (s) h(s.player!, look); }),
      onClient: (name, h) => raw.onClient(name, (p, payload) => { const s = live(p.id); if (s) h(s.player!, payload); }),
      onChatCommand: (h) => raw.onChatCommand((p, command, args) => {
        const s = live(p.id);
        if (s) h(s.player!, command, args);
        else p.sendChat(this.i18n.t(p.id, 'core.accounts.signInFirst'));
      }),
      onConsoleCommand: (h) => raw.onConsoleCommand(h),
      getPlayer: (id) => live(id)?.player,
      getPlayers: () => [...this.sessions.values()].filter((s) => s.signedIn).map((s) => s.player!),
      registerExport: (name, value) => raw.registerExport(name, value),
      setInterval: (h, ms) => raw.setInterval(h, ms),
    };

    raw.onPlayerConnected((p) => { this.join(p).catch((e) => this.log.error(`account check for ${p.accountId} failed`, e)); });
    raw.onPlayerDisconnected((p) => this.leave(p));
    raw.onClient('spellbox:auth', (p, payload) => { void this.request(p, payload); });
    i18n.persist = (source, lang) => this.saveLanguage(source, lang);
  }

  /** Text in this player's language. */
  private say(source: number, m: Msg): string {
    const vars: TranslationVars = {};
    for (const [k, v] of Object.entries(m.vars ?? {})) vars[k] = typeof v === 'object' ? this.say(source, v) : v;
    return this.i18n.t(source, m.key, vars);
  }

  /** A language the player picked: kept on their account once they're signed in. */
  private saveLanguage(source: number, lang: string): void {
    const s = this.sessions.get(source);
    if (!s?.signedIn || !s.spellboxId) return;
    s.savedLanguage = lang;
    this.db.updateTable('sb_users').set({ language: lang }).where('spellbox_id', '=', s.spellboxId).execute()
      .catch((e) => this.log.error('could not save the language', e));
  }

  get loginEnabled(): boolean { return this.cfg.login; }

  /** Forgets wrong-guess counts nobody needs any more. Called on a timer, so the maps can't grow for ever. */
  sweep(): void {
    const t = this.clock();
    // A count that hasn't moved for a day (the longest lock there is) starts over anyway.
    const stale = t - 24 * 60 * 60_000;
    for (const [k, v] of this.deviceMisses) if (v.until <= t && v.at < stale) this.deviceMisses.delete(k);
    for (const [k, v] of this.nameMisses) if (v.until <= t && v.at < stale) this.nameMisses.delete(k);
  }

  /** Picks up players who were online before a restart. Call once everything is wired. */
  start(): void {
    for (const p of this.raw.getPlayers()) this.join(p).catch((e) => this.log.error(`account check for ${p.accountId} failed`, e));
  }

  /* ---------------- what other code asks ---------------- */

  /** Adds a check run on every join, before the login screen. Return a reason (shown to them) to turn them away. */
  gate(check: JoinGate): void { this.gates.push(check); }

  /** Disconnects a connected player, signed in or not. */
  kick(source: number, reason: string): boolean {
    const s = this.sessions.get(source);
    if (!s) return false;
    try { s.raw.kick(reason); } catch (e) { this.log.error(`could not kick ${source}`, e); return false; }
    return true;
  }

  /** Everything the server knows about a connection, for staff tools. */
  details(source: number): SpellBoxConnection | undefined {
    const s = this.sessions.get(source);
    if (!s) return undefined;
    let ids = { ip: '', hardwareId: '', discordId: '', discordName: '', steamId: '', epicId: '' };
    try { ids = s.raw.identifiers(); } catch { /* left mid-read */ }
    let ping = -1;
    try { ping = s.raw.ping; } catch { /* same */ }
    return {
      source, sessionId: s.sessionId, spellboxId: s.spellboxId ?? s.linked, username: s.username, signedIn: s.signedIn,
      arcaneId: s.arcaneId, nickname: s.raw.nickname, ping, connectedAt: s.connectedAt, ...ids,
    };
  }

  get(source: number): SpellBoxAccount | undefined {
    const s = this.sessions.get(source);
    if (!s) return undefined;
    return { spellboxId: s.spellboxId, username: s.username, sessionId: s.sessionId, signedIn: s.signedIn };
  }

  /** A connected player's source from their session number, Spell-Box id or ArcaneMP player id. */
  resolve(target: string | number): number | undefined {
    const t = String(target).trim();
    if (/^\d+$/.test(t)) {
      for (const s of this.sessions.values()) if (s.sessionId === Number(t)) return s.source;
      return undefined;
    }
    return this.online.get(t.toUpperCase())?.source;
  }

  /** Finds an account by Spell-Box id, username, ArcaneMP account id, or session number of someone online. */
  async find(query: string): Promise<UsersTable | undefined> {
    const q = query.trim();
    if (!q) return undefined;
    if (/^\d+$/.test(q)) {
      const id = [...this.sessions.values()].find((s) => s.sessionId === Number(q))?.linked;
      return id ? this.user(id) : undefined;
    }
    if (/^SB-/i.test(q)) return this.user(q.toUpperCase());
    const byName = await this.db.selectFrom('sb_users').selectAll().where('username_key', '=', q.toLowerCase()).executeTakeFirst();
    if (byName) return byName;
    const device = await this.db.selectFrom('sb_user_devices').select('spellbox_id').where('arcane_id', '=', q).executeTakeFirst();
    return device ? this.user(device.spellbox_id) : undefined;
  }

  /** One account for staff tools: login facts, linked PCs and characters. Nothing secret. */
  async profile(spellboxId: string): Promise<SpellBoxAccountProfile | undefined> {
    const u = await this.user(spellboxId.trim().toUpperCase());
    if (!u) return undefined;
    const [devices, chars] = await Promise.all([
      this.db.selectFrom('sb_user_devices').selectAll().where('spellbox_id', '=', u.spellbox_id).execute(),
      this.db.selectFrom('sb_characters').select(['citizen_id', 'charinfo', 'stage', 'job', 'created_at', 'updated_at', 'deleted_at'])
        .where('account_id', '=', u.spellbox_id).execute(),
    ]);
    const online = this.online.get(u.spellbox_id);
    return {
      spellboxId: u.spellbox_id, username: u.username, createdAt: u.created_at, lastLogin: u.last_login,
      lockedUntil: u.locked_until, resetRequired: !!u.reset_required, language: u.language,
      online: online ? { source: online.source, sessionId: online.sessionId } : null,
      devices: devices.map((d) => ({ arcaneId: d.arcane_id, linkedAt: d.linked_at, lastSeen: d.last_seen })),
      characters: chars.map((c) => {
        let name = c.citizen_id;
        try { const i = JSON.parse(c.charinfo) as { firstName?: string; lastName?: string }; name = `${i.firstName ?? ''} ${i.lastName ?? ''}`.trim() || name; } catch { /* keep the id */ }
        let job = '';
        try { job = (JSON.parse(c.job) as { name?: string }).name ?? ''; } catch { /* none */ }
        return { citizenId: c.citizen_id, name, stage: c.stage, job, createdAt: c.created_at, updatedAt: c.updated_at, deleted: !!c.deleted_at };
      }),
    };
  }

  /** Accounts whose id, username, linked PC or character name matches, newest sign-in first. */
  async search(query: string, limit = 25): Promise<{ spellboxId: string; username: string | null; lastLogin: string | null; characters: string[]; online: boolean }[]> {
    const q = query.trim().slice(0, 64);
    if (q.length < 2) return [];
    const like = `%${q.replace(/[%_\\]/g, '')}%`;
    const ids = new Set<string>();
    const [byUser, byDevice, byChar] = await Promise.all([
      this.db.selectFrom('sb_users').select('spellbox_id')
        .where((eb) => eb.or([eb('spellbox_id', 'like', like.toUpperCase()), eb('username_key', 'like', like.toLowerCase())])).limit(limit).execute(),
      this.db.selectFrom('sb_user_devices').select('spellbox_id').where('arcane_id', '=', q).execute(),
      this.db.selectFrom('sb_characters').select(['account_id', 'citizen_id'])
        .where((eb) => eb.or([eb('charinfo', 'like', like), eb('citizen_id', '=', q.toUpperCase())])).limit(limit).execute(),
    ]);
    for (const r of byUser) ids.add(r.spellbox_id);
    for (const r of byDevice) ids.add(r.spellbox_id);
    for (const r of byChar) ids.add(r.account_id);
    // Two queries for the whole page of results, not three per account.
    const wanted = [...ids].slice(0, limit);
    if (!wanted.length) return [];
    const [users, chars] = await Promise.all([
      this.db.selectFrom('sb_users').select(['spellbox_id', 'username', 'last_login']).where('spellbox_id', 'in', wanted).execute(),
      this.db.selectFrom('sb_characters').select(['account_id', 'citizen_id', 'charinfo']).where('account_id', 'in', wanted).where('deleted_at', 'is', null).orderBy('slot').execute(),
    ]);
    const names = new Map<string, string[]>();
    for (const c of chars) {
      let name = c.citizen_id;
      try { const i = JSON.parse(c.charinfo) as { firstName?: string; lastName?: string }; name = `${i.firstName ?? ''} ${i.lastName ?? ''}`.trim() || name; } catch { /* keep the id */ }
      const list = names.get(c.account_id);
      if (list) list.push(name); else names.set(c.account_id, [name]);
    }
    const out = users.map((u) => ({
      spellboxId: u.spellbox_id, username: u.username, lastLogin: u.last_login, characters: names.get(u.spellbox_id) ?? [], online: this.online.has(u.spellbox_id),
    }));
    return out.sort((a, b) => (b.lastLogin ?? '').localeCompare(a.lastLogin ?? ''));
  }

  /* ---------------- joining and leaving ---------------- */

  private nextSessionId(): number {
    const used = new Set([...this.sessions.values()].map((s) => s.sessionId));
    let n = 1;
    while (used.has(n)) n++;
    return n;
  }

  private async join(raw: HostPlayer): Promise<void> {
    if (this.sessions.has(raw.id)) return;
    const s: Session = {
      raw, source: raw.id, arcaneId: raw.accountId, sessionId: this.nextSessionId(),
      linked: null, spellboxId: null, username: null, savedLanguage: null, signedIn: false, misses: 0, busy: false,
      connectedAt: now(),
    };
    this.sessions.set(raw.id, s);
    try {
      await this.admit(s, raw);
    } catch (e) {
      // The database didn't answer. Without this they would sit behind the veil for ever with no screen at all.
      this.log.error(`could not look up the account of ${raw.nickname} (${s.arcaneId}); they were asked to join again`, e);
      if (this.sessions.get(raw.id) === s && !s.signedIn) {
        try { raw.kick(this.say(raw.id, msg('kickDatabase'))); } catch { /* gone already */ }
      }
    }
  }

  /** Looks the connection up and shows the right screen (or lets them straight in with the login off). */
  private async admit(s: Session, raw: HostPlayer): Promise<void> {
    // The PC and its account in one query: this runs for every join. A read, so safe to try again.
    const user = await withRetry(() => this.db.selectFrom('sb_user_devices as d').innerJoin('sb_users as u', 'u.spellbox_id', 'd.spellbox_id')
      .selectAll('u').where('d.arcane_id', '=', s.arcaneId).executeTakeFirst(), { waitMs: 250 }) as UsersTable | undefined;
    if (this.sessions.get(raw.id) !== s) return; // left already
    s.linked = user?.spellbox_id ?? null;
    s.username = user?.username ?? null;
    s.savedLanguage = user?.language ?? null;
    // Before any screen shows: the language they picked last time, or their system's.
    this.i18n.connect(raw.id, s.savedLanguage);

    // Bans and the like: a reason from any gate turns them away before they see anything.
    if (this.gates.length) {
      let ids = { ip: '', hardwareId: '', discordId: '', discordName: '', steamId: '', epicId: '' };
      try { ids = raw.identifiers(); } catch { /* keep the blanks */ }
      const who: JoinCheck = { source: raw.id, arcaneId: s.arcaneId, spellboxId: s.linked, nickname: raw.nickname, ...ids };
      for (const check of this.gates) {
        let reason: string | void = undefined;
        try { reason = await check({ ...who }); } catch (e) { this.log.error('a join check failed (letting them in)', e); }
        if (this.sessions.get(raw.id) !== s) return;
        if (typeof reason === 'string' && reason) {
          this.log.info(`[${s.sessionId}] ${raw.nickname} turned away: ${reason.split('\n')[0]}`);
          raw.kick(reason);
          return;
        }
      }
    }

    if (!this.cfg.login) {
      const id = s.linked ?? await this.createUser(s, null);
      if (this.sessions.get(raw.id) !== s) return;
      const r = this.signIn(s, id, user?.username ?? null, s.savedLanguage);
      if (!r.ok) raw.kick(this.say(raw.id, r.error));
      return;
    }

    if (this.cfg.loginTimeoutSeconds > 0) {
      s.timer = setTimeout(() => {
        if (this.sessions.get(raw.id) === s && !s.signedIn) raw.kick(this.say(raw.id, msg('kickTimeout')));
      }, this.cfg.loginTimeoutSeconds * 1000);
      s.timer.unref?.();
    }
    this.show(s, !user ? 'welcome' : this.needsSetup(user) ? 'setup' : 'pin');
  }

  private leave(raw: HostPlayer): void {
    const s = this.sessions.get(raw.id);
    if (!s) return;
    this.sessions.delete(raw.id);
    this.i18n.drop(raw.id);
    if (s.timer) clearTimeout(s.timer);
    // Everything this connection was rate limited on (sign-in, error reports, focus checks), not just sign-in:
    // players who leave from the login screen used to leave their buckets behind.
    this.limiter.forget(`${raw.id}:`);
    const minutes = Math.round((Date.now() - Date.parse(s.connectedAt)) / 60_000);
    this.log.info(`[${s.sessionId}] ${raw.nickname} left${s.signedIn ? ` (${s.spellboxId})` : ' from the login screen'} after ${minutes < 1 ? 'under a minute' : `${minutes} min`}`);
    if (!s.signedIn) return;
    if (this.online.get(s.spellboxId!) === s) this.online.delete(s.spellboxId!);
    for (const h of this.left) {
      try { h(s.player!); } catch (e) { this.log.error('disconnect handler failed', e); }
    }
  }

  private needsSetup(u: UsersTable): boolean {
    return !u.password_hash || !u.pin_hash || !!u.reset_required;
  }

  private show(s: Session, screen: Screen, extra: Record<string, unknown> = {}): void {
    s.raw.emit('spellbox:push', {
      event: 'login',
      payload: {
        screen,
        username: s.username,
        spellboxId: s.linked,
        sessionId: s.sessionId,
        pin: { ...this.cfg.pinLength },
        passwordMin: this.cfg.passwordMinLength,
        allowRegistration: this.cfg.allowRegistration,
        ...extra,
      },
    });
  }

  /** Lets them in: from here on the rest of the core sees them, under their Spell-Box id. */
  private signIn(s: Session, spellboxId: string, username: string | null, language: string | null | undefined): Reply {
    const other = this.online.get(spellboxId);
    if (other && other !== s) return { ok: false, error: msg('alreadyOnline') };
    s.signedIn = true;
    s.spellboxId = s.linked = spellboxId;
    s.username = username;
    this.online.set(spellboxId, s);
    s.savedLanguage = language ?? null;
    this.i18n.signedIn(s.source, s.savedLanguage);
    if (s.timer) clearTimeout(s.timer);
    this.deviceMisses.delete(s.arcaneId);
    const raw = s.raw;
    s.player = {
      get id() { return raw.id; },
      get accountId() { return spellboxId; },
      get nickname() { return raw.nickname; },
      get ping() { return raw.ping; },
      identifiers: () => raw.identifiers(),
      get house() { return raw.house; },
      set house(h) { raw.house = h; },
      emit: (e, p) => raw.emit(e, p),
      sendChat: (m) => raw.sendChat(m),
      kick: (r) => raw.kick(r),
      getLook: () => raw.getLook(),
      setLook: (l) => raw.setLook(l),
      getTransmog: () => raw.getTransmog(),
      setTransmog: (id) => raw.setTransmog(id),
    };
    this.perms.alias(spellboxId, s.arcaneId);
    const t = now();
    Promise.all([
      this.db.updateTable('sb_users').set({ last_login: t, failed_attempts: 0, lock_level: 0, locked_until: null }).where('spellbox_id', '=', spellboxId).execute(),
      this.db.updateTable('sb_user_devices').set({ last_seen: t }).where('arcane_id', '=', s.arcaneId).execute(),
    ]).catch((e) => this.log.error('could not record the sign-in', e));
    // Sent with the login screen off too: sb-login veils the game while the join settles.
    this.show(s, 'done');
    this.log.info(`[${s.sessionId}] ${raw.nickname} signed in as ${spellboxId}${username ? ` (${username})` : ''}`);
    for (const h of this.joined) {
      try { h(s.player); } catch (e) { this.log.error('connect handler failed', e); }
    }
    return { ok: true };
  }

  /* ---------------- the login screen's requests ---------------- */

  private async request(raw: HostPlayer, payload: unknown): Promise<void> {
    let req: Request;
    try { req = (typeof payload === 'string' ? JSON.parse(payload) : payload) as Request; } catch { return; }
    if (!req || typeof req.id !== 'number') return;
    const reply = (r: Reply) => {
      try {
        raw.emit('spellbox:authr', r.ok ? { id: req.id, ok: true }
          : { id: req.id, ok: false, error: this.say(raw.id, r.error), ...(r.field ? { field: r.field } : {}), ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}) });
      } catch { /* they left while we were checking */ }
    };
    const s = this.sessions.get(raw.id);
    if (!s || !this.cfg.login) return reply({ ok: false, error: msg('nothingToSignIn') });
    if (s.signedIn) return reply({ ok: true });
    if (!this.limiter.take(`${raw.id}:auth`, 1, 3)) return reply({ ok: false, error: msg('slowDown'), retryAfter: 2 });
    if (s.busy) return reply({ ok: false, error: msg('busy') });
    s.busy = true;
    try {
      reply(await this.act(s, req));
    } catch (e) {
      this.log.error(`sign-in request (${String(req.action)}) failed`, e);
      reply({ ok: false, error: msg('serverError') });
    } finally {
      s.busy = false;
    }
  }

  private async act(s: Session, req: Request): Promise<Reply> {
    switch (req.action) {
      case 'pin': return this.withPin(s, str(req.pin, 12));
      case 'signin': return this.withPassword(s, str(req.username, 32), str(req.password, 128));
      case 'register': return this.register(s, str(req.username, 32), str(req.password, 128), str(req.pin, 12));
      case 'setup': return this.setup(s, str(req.username, 32), str(req.password, 128), str(req.pin, 12));
      case 'forgot': return this.forgotPin(s, str(req.password, 128), str(req.pin, 12));
      default: return { ok: false, error: msg('unknownRequest') };
    }
  }

  private async withPin(s: Session, pin: string): Promise<Reply> {
    const user = s.linked ? await this.user(s.linked) : undefined;
    if (!user || this.needsSetup(user)) return { ok: false, error: msg('noPinYet') };
    const locked = this.lockedFor(s, user);
    if (locked) return locked;
    if (!(await verifySecret(pin, user.pin_hash))) return this.miss(s, user, 'pin');
    return this.signIn(s, user.spellbox_id, user.username, user.language);
  }

  private async withPassword(s: Session, username: string, password: string): Promise<Reply> {
    const key = username.trim().toLowerCase();
    const user = await this.db.selectFrom('sb_users').selectAll().where('username_key', '=', key).executeTakeFirst();
    // From their own PC a wrong password counts against the account, like a wrong PIN. From any
    // other PC it counts against the name as typed there (see nameMisses).
    const own = !!user && s.linked === user.spellbox_id;
    const locked = own ? this.lockedFor(s, user) : this.lockedFor(s, undefined) ?? this.nameLocked(key);
    if (locked) return locked;
    // Same work whether the name exists or not, so nobody can time their way to a list of names.
    if (!(await verifySecret(password, user?.password_hash))) return own ? this.miss(s, user, 'password') : this.missByName(s, key);
    if (!user || user.reset_required) return { ok: false, error: msg('wasReset') };
    this.nameMisses.delete(key);
    await this.link(s.arcaneId, user.spellbox_id);
    s.linked = user.spellbox_id;
    return this.signIn(s, user.spellbox_id, user.username, user.language);
  }

  private async register(s: Session, username: string, password: string, pin: string): Promise<Reply> {
    if (!this.cfg.allowRegistration) return { ok: false, error: msg('closed') };
    const linked = s.linked ? await this.user(s.linked) : undefined;
    // An account made while the login screen was off: claim it, so its characters come along.
    if (linked && this.needsSetup(linked) && !linked.username) return this.setup(s, username, password, pin);
    const bad = this.checkUsername(username) ?? this.checkPassword(password, username) ?? this.checkPin(pin);
    if (bad) return bad;
    if (await this.nameTaken(username)) return { ok: false, field: 'username', error: msg('nameTaken') };
    const [passwordHash, pinHash] = await Promise.all([hashSecret(password), hashSecret(pin)]);
    let id: string;
    try {
      id = await this.createUser(s, { username: username.trim(), passwordHash, pinHash });
    } catch (e) {
      if (await this.nameTaken(username)) return { ok: false, field: 'username', error: msg('nameTaken') };
      throw e;
    }
    s.linked = id;
    this.log.info(`new Spell-Box account ${id} (${username.trim()}) from ${s.arcaneId}`);
    return this.signIn(s, id, username.trim(), null);
  }

  /** First password and PIN for an account that has none (made with the login off, or reset by staff). */
  private async setup(s: Session, username: string, password: string, pin: string): Promise<Reply> {
    const user = s.linked ? await this.user(s.linked) : undefined;
    if (!user || !this.needsSetup(user)) return { ok: false, error: msg('alreadySetUp') };
    const name = user.username ?? username.trim();
    const bad = (user.username ? undefined : this.checkUsername(name)) ?? this.checkPassword(password, name) ?? this.checkPin(pin);
    if (bad) return bad;
    if (!user.username && await this.nameTaken(name)) return { ok: false, field: 'username', error: msg('nameTaken') };
    const [passwordHash, pinHash] = await Promise.all([hashSecret(password), hashSecret(pin)]);
    await this.db.updateTable('sb_users').set({
      username: name, username_key: name.toLowerCase(), password_hash: passwordHash, pin_hash: pinHash, reset_required: 0,
    }).where('spellbox_id', '=', user.spellbox_id).execute();
    return this.signIn(s, user.spellbox_id, name, user.language);
  }

  private async forgotPin(s: Session, password: string, pin: string): Promise<Reply> {
    const user = s.linked ? await this.user(s.linked) : undefined;
    if (!user || this.needsSetup(user)) return { ok: false, error: msg('noPasswordYet') };
    const locked = this.lockedFor(s, user);
    if (locked) return locked;
    const bad = this.checkPin(pin);
    if (bad) return bad;
    if (!(await verifySecret(password, user.password_hash))) return this.miss(s, user, 'password');
    await this.db.updateTable('sb_users').set({ pin_hash: await hashSecret(pin) }).where('spellbox_id', '=', user.spellbox_id).execute();
    this.log.info(`${user.spellbox_id} set a new PIN with their password`);
    return this.signIn(s, user.spellbox_id, user.username, user.language);
  }

  /* ---------------- guesses and lockouts ---------------- */

  private lockedFor(s: Session, user: UsersTable | undefined): Reply | undefined {
    const t = this.clock();
    const device = this.deviceMisses.get(s.arcaneId);
    if (device && device.until > t) return { ok: false, error: msg('deviceLocked', { time: duration(device.until - t) }), retryAfter: seconds(device.until - t) };
    if (user?.locked_until && Date.parse(user.locked_until) > t) {
      const left = Date.parse(user.locked_until) - t;
      return { ok: false, error: msg('accountLocked', { time: duration(left) }), retryAfter: seconds(left) };
    }
    return undefined;
  }

  private nameLocked(key: string): Reply | undefined {
    const t = this.clock();
    const n = this.nameMisses.get(key);
    if (n && n.until > t) return { ok: false, error: msg('accountLocked', { time: duration(n.until - t) }), retryAfter: seconds(n.until - t) };
    return undefined;
  }

  /** One wrong guess from this PC, whatever it was at. Too many locks the PC out for a while. */
  private countDevice(s: Session): void {
    const t = this.clock();
    s.misses++;
    const device = this.deviceMisses.get(s.arcaneId) ?? { count: 0, until: 0, at: t };
    device.count++;
    device.at = t;
    // A single PC guessing at many different names gets locked out too.
    if (device.count >= this.cfg.maxAttempts * 2) { device.until = t + this.cfg.lockMinutes * 60_000; device.count = 0; }
    this.deviceMisses.set(s.arcaneId, device);
    if (s.misses >= this.cfg.kickAfter) {
      const raw = s.raw;
      setTimeout(() => { if (this.sessions.get(raw.id) === s) { try { raw.kick(this.say(raw.id, msg('kickWrong'))); } catch { /* gone */ } } }, 1500).unref?.();
    }
  }

  /** A wrong password for a name, typed on a PC that isn't linked to it. The same answers whether the name exists or not. */
  private missByName(s: Session, key: string): Reply {
    const t = this.clock();
    this.countDevice(s);
    const max = this.cfg.maxAttempts;
    const n = this.nameMisses.get(key) ?? { count: 0, level: 0, until: 0, at: t };
    n.count++;
    n.at = t;
    this.nameMisses.set(key, n);
    if (n.count >= max) {
      const mins = Math.min(1440, this.cfg.lockMinutes * 2 ** n.level);
      n.count = 0;
      n.level++;
      n.until = t + mins * 60_000;
      this.log.warn(`sign-in with a password as "${key}" from other PCs is locked for ${mins} min after ${max} wrong passwords (last from ${s.arcaneId}); their own PC and PIN still work`);
      return { ok: false, field: 'password', error: msg('lockedNow', { time: duration(mins * 60_000) }), retryAfter: mins * 60 };
    }
    const left = max - n.count;
    return { ok: false, field: 'password', error: left <= 2 ? msg('wrongPasswordLeft', { count: left }) : msg('wrongPassword') };
  }

  private async miss(s: Session, user: UsersTable | undefined, field: 'pin' | 'password'): Promise<Reply> {
    const t = this.clock();
    this.countDevice(s);
    const max = this.cfg.maxAttempts;
    let error = msg(field === 'pin' ? 'wrongPin' : 'wrongPassword');
    let retryAfter: number | undefined;
    if (user) {
      // Counted in the database itself (+1 there, not "what I read, plus one"): guesses arriving
      // side by side from several connections each count, instead of all writing the same number.
      await this.db.updateTable('sb_users').set((eb) => ({ failed_attempts: eb('failed_attempts', '+', 1) })).where('spellbox_id', '=', user.spellbox_id).execute();
      const fresh = await this.user(user.spellbox_id) ?? user;
      if (fresh.failed_attempts >= max) {
        const mins = Math.min(1440, this.cfg.lockMinutes * 2 ** fresh.lock_level);
        await this.db.updateTable('sb_users').set({ failed_attempts: 0, lock_level: fresh.lock_level + 1, locked_until: new Date(t + mins * 60_000).toISOString() })
          .where('spellbox_id', '=', user.spellbox_id).where('failed_attempts', '>=', max).execute();
        this.log.warn(`${user.spellbox_id} locked for ${mins} min after ${max} wrong ${field === 'pin' ? 'PINs' : 'passwords'} (last from ${s.arcaneId})`);
        error = msg('lockedNow', { time: duration(mins * 60_000) });
        retryAfter = mins * 60;
      } else {
        const left = max - fresh.failed_attempts;
        if (left <= 2) error = msg(field === 'pin' ? 'wrongPinLeft' : 'wrongPasswordLeft', { count: left });
      }
    }
    return { ok: false, field, error, ...(retryAfter ? { retryAfter } : {}) };
  }

  private checkUsername(name: string): Reply | undefined {
    if (!USERNAME.test(name.trim())) return { ok: false, field: 'username', error: msg('nameRules') };
    if (/^SB-/i.test(name.trim())) return { ok: false, field: 'username', error: msg('nameSb') };
    return undefined;
  }

  private checkPassword(password: string, username: string): Reply | undefined {
    if (password.length < this.cfg.passwordMinLength) return { ok: false, field: 'password', error: msg('passwordShort', { count: this.cfg.passwordMinLength }) };
    if (password.toLowerCase() === username.trim().toLowerCase()) return { ok: false, field: 'password', error: msg('passwordIsName') };
    return undefined;
  }

  private checkPin(pin: string): Reply | undefined {
    const { min, max } = this.cfg.pinLength;
    if (!/^\d+$/.test(pin) || pin.length < min || pin.length > max) {
      return { ok: false, field: 'pin', error: min === max ? msg('pinExact', { count: min }) : msg('pinRange', { min, max }) };
    }
    if (this.cfg.rejectSimplePins && isSimplePin(pin)) return { ok: false, field: 'pin', error: msg('pinSimple') };
    return undefined;
  }

  /* ---------------- storage ---------------- */

  private user(id: string): Promise<UsersTable | undefined> {
    return this.db.selectFrom('sb_users').selectAll().where('spellbox_id', '=', id).executeTakeFirst();
  }

  private async nameTaken(name: string): Promise<boolean> {
    return !!(await this.db.selectFrom('sb_users').select('spellbox_id').where('username_key', '=', name.trim().toLowerCase()).executeTakeFirst());
  }

  private async link(arcaneId: string, spellboxId: string, trx: DB = this.db): Promise<void> {
    const t = now();
    // One statement. Delete-then-insert made MySQL lock the gap where the row would go, and two
    // new players joining in the same moment could each end up waiting on the other (a deadlock).
    const insert = trx.insertInto('sb_user_devices').values({ arcane_id: arcaneId, spellbox_id: spellboxId, linked_at: t, last_seen: t });
    const change = { spellbox_id: spellboxId, linked_at: t, last_seen: t };
    if (this.dialect === 'mysql') await insert.onDuplicateKeyUpdate(change).execute();
    else await insert.onConflict((oc) => oc.column('arcane_id').doUpdateSet(change)).execute();
  }

  /**
   * A new account, linked to the key file the player joined with. A key file that was never linked
   * may own characters and roles from before Spell-Box ids existed: they move to the new account.
   */
  private async createUser(s: Session, creds: { username: string; passwordHash: string; pinHash: string } | null): Promise<string> {
    let id = newSpellBoxId();
    while (await this.user(id)) id = newSpellBoxId();
    const fresh = !s.linked;
    // The whole transaction again if MySQL picks it as the loser of a deadlock: nothing of it was kept.
    await withRetry(() => this.db.transaction().execute(async (trx) => {
      await trx.insertInto('sb_users').values({
        spellbox_id: id,
        username: creds?.username ?? null,
        username_key: creds?.username.toLowerCase() ?? null,
        password_hash: creds?.passwordHash ?? null,
        pin_hash: creds?.pinHash ?? null,
        failed_attempts: 0, lock_level: 0, locked_until: null, reset_required: 0,
        created_at: now(), last_login: null, language: null,
      }).execute();
      await this.link(s.arcaneId, id, trx);
      if (fresh) {
        const moved = await trx.updateTable('sb_characters').set({ account_id: id }).where('account_id', '=', s.arcaneId).executeTakeFirst();
        await trx.updateTable('sb_account_roles').set({ account_id: id }).where('account_id', '=', s.arcaneId).execute();
        if (Number(moved.numUpdatedRows) > 0) this.log.info(`moved ${moved.numUpdatedRows} older character(s) from ${s.arcaneId} to ${id}`);
      }
    }), { tries: 4 });
    return id;
  }

  /* ---------------- commands ---------------- */

  registerCommands(cmds: Commands, consoleCmds: ConsoleCommands): void {
    cmds.register('id', { help: 'core.help.id', preLogin: true }, (_p, _a, source) => {
      const a = this.get(source);
      if (!a) return;
      const line = this.i18n.t(source, 'core.accounts.idLine', { session: a.sessionId, id: a.spellboxId ?? '' });
      this.raw.getPlayer(source)?.sendChat(`${line}${a.username ? ` | ${a.username}` : ''}`);
    });

    const staff = async (args: string[], say: (m: string) => void, by: string, source?: number) => {
      const [action, ...rest] = args;
      const who = rest.join(' ');
      if (!action || !who || !['info', 'unlock', 'reset', 'unlink'].includes(action)) {
        say(source === undefined ? 'Usage: sbaccount info|unlock|reset|unlink <SB-id, username, ArcaneMP id or session number>' : this.i18n.t(source, 'core.usage.sbaccount'));
        return;
      }
      const user = await this.find(who);
      if (!user) return say(`No Spell-Box account matches "${who}".`);
      const id = user.spellbox_id;
      const label = `${id}${user.username ? ` (${user.username})` : ''}`;
      const on = this.online.get(id);
      if (action === 'info') {
        const devices = await this.db.selectFrom('sb_user_devices').selectAll().where('spellbox_id', '=', id).execute();
        const locked = user.locked_until && Date.parse(user.locked_until) > this.clock() ? `locked until ${user.locked_until}` : 'not locked';
        say(`${label}: ${on ? `online as session ${on.sessionId}` : 'offline'}, ${locked}, ${user.password_hash ? 'has a password' : 'no password'}${user.reset_required ? ', reset pending' : ''}`);
        say(`Made ${user.created_at}, last sign-in ${user.last_login ?? 'never'}. Linked game accounts: ${devices.map((d) => d.arcane_id).join(', ') || 'none'}`);
        return;
      }
      if (action === 'unlock') {
        await this.db.updateTable('sb_users').set({ failed_attempts: 0, lock_level: 0, locked_until: null }).where('spellbox_id', '=', id).execute();
        for (const s of this.sessions.values()) if (s.linked === id) this.deviceMisses.delete(s.arcaneId);
        if (user.username_key) this.nameMisses.delete(user.username_key);
        this.log.info(`${label} unlocked by ${by}`);
        return say(`${label} is unlocked.`);
      }
      if (action === 'reset') {
        await this.db.updateTable('sb_users').set({ password_hash: null, pin_hash: null, reset_required: 1, failed_attempts: 0, lock_level: 0, locked_until: null })
          .where('spellbox_id', '=', id).execute();
        this.log.info(`${label} reset by ${by}`);
        return say(`${label} was reset. Next time they join from a linked PC they choose a new password and PIN. If someone else has their key file, run unlink first.`);
      }
      await this.db.deleteFrom('sb_user_devices').where('spellbox_id', '=', id).execute();
      for (const s of this.sessions.values()) if (s.linked === id) s.raw.kick(this.say(s.source, msg('kickUnlinked')));
      this.log.info(`${label} unlinked from every game account by ${by}`);
      say(`${label} is unlinked from every PC. They sign in with name and password next time.`);
    };

    consoleCmds.register('sbaccount', (args) => staff(args, (m) => this.log.info(m), 'console'));
    cmds.register('sbaccount', { help: '/sbaccount info|unlock|reset|unlink <who>', permission: 'admin.accounts' }, async (_p, args, source) => {
      const p = this.raw.getPlayer(source);
      await staff(args, (m) => p?.sendChat(m), this.get(source)?.spellboxId ?? `player ${source}`, source);
    });
  }
}

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

function duration(ms: number): Msg {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  if (m < 60) return { key: 'core.time.minutes', vars: { count: m } };
  return { key: 'core.time.hours', vars: { count: Math.round(m / 60) } };
}

