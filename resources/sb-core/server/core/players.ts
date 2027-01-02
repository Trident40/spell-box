import type { CharacterHook, CharacterSummary, CharInfo, NewCharacterInput, PlayerData } from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';
import type { HostPlayer } from '../host.js';
import type { Bus } from '../kernel/bus.js';
import type { Logger } from '../kernel/log.js';
import type { Permissions } from '../kernel/permissions.js';
import type { Definitions } from './definitions.js';
import { gangState, jobState, Player, type PlayerContext } from './player.js';
import { sanitizeLook } from './appearance.js';
import { NPC_LOOK_KEY, npcLookAllowed } from './npc-looks.js';
import { CharacterRepository, rowColumns, rowToData } from './repository.js';

const NAME = /^[\p{L}][\p{L}' -]*$/u;
const defaultWait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const CITIZEN_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Tracks connected players, their characters, and the character create/select/logout flow. */
/** What an onCreate hook may change on a new character. */
const DRAFT_KEYS = ['stage', 'school', 'job', 'gang', 'money', 'items', 'metadata'] as const;

export class Players {
  private readonly bySource = new Map<number, Player>();
  private readonly byCitizen = new Map<string, Player>();
  private readonly busy = new Set<number>();
  /**
   * Connections that left while a request of theirs was still running. By connection, not by id:
   * the game hands a freed id to the next player who joins, and they mustn't inherit the flag (or lose it).
   */
  private readonly gone = new WeakSet<HostPlayer>();
  /** Disconnects still being finished (the last save), by source, so a reused id waits for the one before it. */
  private readonly leaving = new Map<number, Promise<void>>();
  private readonly hooks: CharacterHook[] = [];
  /**
   * One thing at a time per character: loading it, its last save on the way out, and money paid
   * to it while it's offline. Without this a quick rejoin could read the row before the final save
   * of the session before landed, and play on with stale money and items.
   */
  private readonly locks = new Map<string, Promise<unknown>>();
  readonly repo: CharacterRepository;

  constructor(
    repo: CharacterRepository,
    private readonly config: CoreConfig,
    private readonly defs: Definitions,
    private readonly bus: Bus,
    private readonly perms: Permissions,
    private readonly log: Logger,
    private readonly ctx: Omit<PlayerContext, 'bus' | 'defs' | 'config' | 'log' | 'persist' | 'columns' | 'wait'> & { dropPlayer?(source: number): void; wait?(ms: number): Promise<void> },
    private readonly random: () => number = Math.random,
  ) { this.repo = repo; }

  get(source: number) { return this.bySource.get(source); }
  getByCitizenId(id: string) { return this.byCitizen.get(id); }
  all() { return [...this.bySource.values()]; }

  /** Runs before every new character is saved, in the order added. */
  onCreate(hook: CharacterHook): void { this.hooks.push(hook); }

  async connected(host: HostPlayer): Promise<void> {
    // The game reuses ids: whoever had this one before is put away first, so nobody hears
    // "disconnected" for an id after its next owner has already connected.
    const before = this.leaving.get(host.id);
    if (before) await before;
    // Independent of each other, so both go out at once: one round trip of waiting instead of two.
    // Neither may keep a player out: without them the nickname on file is a visit old, or they
    // have no staff roles until they rejoin, which beats a screen that never shows.
    const [touched, roles] = await Promise.allSettled([this.repo.touchAccount(host.accountId, host.nickname), this.loadRoles(host.accountId)]);
    if (touched.status === 'rejected') this.log.warn(`could not record the visit of ${host.accountId}: ${(touched.reason as Error)?.message ?? touched.reason}`);
    if (roles.status === 'rejected') this.log.error(`could not read the roles of ${host.accountId}; they have none until they rejoin`, roles.reason);
    if (this.gone.has(host)) return; // left while we were reading
    this.bus.emit('account:connected', host.id, host.accountId);
  }

  /** Roles are what makes staff staff: worth a second and third try when the database hiccups. */
  private async loadRoles(accountId: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try { return await this.perms.load(accountId); } catch (e) {
        if (attempt >= 3) throw e;
        await (this.ctx.wait ?? defaultWait)(200 * attempt);
      }
    }
  }

  /** Runs `fn` while nothing else loads, unloads or pays this character. */
  withCharacter<T>(citizenId: string, fn: () => Promise<T> | T): Promise<T> {
    const before = this.locks.get(citizenId) ?? Promise.resolve();
    const run = before.then(() => fn());
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(citizenId, tail);
    void tail.then(() => { if (this.locks.get(citizenId) === tail) this.locks.delete(citizenId); });
    return run;
  }

  /** Resolves once every character load, unload and offline payment under way has finished. */
  async settle(): Promise<void> {
    while (this.locks.size) await Promise.all([...this.locks.values()]);
  }

  async disconnected(host: HostPlayer): Promise<void> {
    this.gone.add(host);
    this.ctx.dropPlayer?.(host.id);
    // Now, not after the save: the same account can be back (and have its roles read again) before
    // a slow save finishes, and forgetting then would take the roles off the new visit.
    this.perms.forget(host.accountId);
    const done = (async () => {
      try { await this.unload(host.id); } finally { this.bus.emit('account:disconnected', host.id, host.accountId); }
    })();
    const tracked = done.then(() => undefined, () => undefined);
    this.leaving.set(host.id, tracked);
    void tracked.then(() => { if (this.leaving.get(host.id) === tracked) this.leaving.delete(host.id); });
    await done;
  }

  async list(host: HostPlayer): Promise<CharacterSummary[]> {
    const list = await this.repo.list(host.accountId);
    return list.map((c) => (c.jobName ? { ...c, job: this.ctx.label(host.id, `core.job.${c.jobName}`, c.job) } : c));
  }

  /** Creates a character on the player's account. Does not select it. */
  async create(host: HostPlayer, input: NewCharacterInput): Promise<{ ok: true; citizenId: string } | { ok: false; reason: string }> {
    return this.exclusive(host.id, async () => {
      const cfg = this.config.characters;
      const first = (input.firstName ?? '').trim();
      const last = (input.lastName ?? '').trim();
      for (const n of [first, last]) {
        if (n.length < cfg.nameMinLength || n.length > cfg.nameMaxLength || !NAME.test(n)) {
          return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.nameRules', { min: cfg.nameMinLength, max: cfg.nameMaxLength }) };
        }
      }
      const existing = await this.repo.list(host.accountId);
      if (existing.length >= cfg.maxCharacters) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.full', { count: cfg.maxCharacters }) };
      const slot = [...Array(cfg.maxCharacters).keys()].map((i) => i + 1).find((s) => !existing.some((c) => c.slot === s))!;

      const citizenId = await this.newCitizenId();
      const stage = cfg.startingStage;

      const charinfo: CharInfo = {
        firstName: first, lastName: last,
        birthdate: input.birthdate ?? '1880-09-01',
        gender: input.gender === 'female' ? 'female' : 'male',
        nationality: (input.nationality ?? 'British').slice(0, 40),
      };
      const start = cfg.startingMoney;
      const data: PlayerData = {
        source: host.id, accountId: host.accountId, citizenId, charinfo, stage,
        school: {
          house: 'Unaffiliated', year: stage === 'student' ? 1 : 7, enrolled: [], lessonsPassed: {}, owls: {}, newts: {},
          housePoints: 0, roles: [], graduatedAt: stage === 'graduate' ? new Date().toISOString() : null,
        },
        job: jobState(this.defs, this.config.jobs.default, 0)!,
        gang: gangState(this.defs, this.config.jobs.defaultGang, 0)!,
        money: { purse: start.purse, gringotts: start.gringotts },
        items: [],
        metadata: {},
        appearance: null,
      };
      const look = input.appearance === undefined ? null : sanitizeLook(input.appearance);
      if (look) {
        look.name = { first, last };
        look.pronoun = charinfo.gender === 'female' ? 'witch' : 'wizard';
        data.appearance = look;
      }
      if (input.npcLook !== undefined && input.npcLook !== '') {
        if (!npcLookAllowed(cfg.npcLooks, input.npcLook, 'creator')) return { ok: false as const, reason: this.ctx.t(host.id, 'core.npcLook.notAllowed') };
        data.metadata[NPC_LOOK_KEY] = input.npcLook;
      }
      for (const hook of this.hooks) {
        const result = await hook(data, { ...input, firstName: first, lastName: last }, host.id);
        if (typeof result === 'string') return { ok: false as const, reason: result };
        // Hooks in other resources work on a copy and hand it back. Only the parts a hook may shape.
        if (result && typeof result === 'object') {
          for (const key of DRAFT_KEYS) if (result[key] !== undefined) (data as any)[key] = result[key];
        }
      }
      // Students don't have a vault yet, so anything meant for Gringotts goes in their purse.
      if (data.stage === 'student' && data.money.gringotts > 0) {
        data.money.purse += data.money.gringotts;
        data.money.gringotts = 0;
      }
      await this.repo.insert(data, slot);
      this.log.info(`character ${citizenId} (${first} ${last}) created on ${host.accountId}`);
      this.bus.emit('character:created', host.id, citizenId);
      return { ok: true as const, citizenId };
    });
  }

  async select(host: HostPlayer, citizenId: string): Promise<{ ok: true; player: Player } | { ok: false; reason: string }> {
    return this.exclusive(host.id, () => this.withCharacter(citizenId, async () => {
      // Changes from their last visit that the database wouldn't take: they go in first, or the
      // character would come back older than they left it.
      if (!(await this.repo.settle(citizenId))) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.savePending') };
      let row = await this.repo.get(citizenId);
      if (!row || row.account_id !== host.accountId) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.notYours') };
      const elsewhere = this.byCitizen.get(citizenId);
      if (elsewhere && elsewhere.source !== host.id) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.inPlay') };
      const current = this.bySource.get(host.id);
      if (current?.citizenId === citizenId) {
        // Picking the one they already play: we hold its lock, so put it away here and read it fresh.
        await this.release(current);
        if (!(await this.repo.settle(citizenId))) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.savePending') };
        row = await this.repo.get(citizenId);
        if (!row) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.notYours') };
      } else {
        await this.unload(host.id);
      }
      // They left while we were reading: loading now would strand the character "in play" until a restart.
      if (this.gone.has(host)) return { ok: false as const, reason: this.ctx.t(host.id, 'core.characters.left') };

      const data = rowToData(row, host.id);
      // Definitions can change between sessions: refresh labels and pay, falling back to the default if a job was removed.
      data.job = jobState(this.defs, data.job.name, data.job.grade, false) ?? jobState(this.defs, this.config.jobs.default, 0)!;
      data.gang = gangState(this.defs, data.gang.name, data.gang.grade) ?? gangState(this.defs, this.config.jobs.defaultGang, 0)!;
      for (const acc of this.config.economy.accounts) data.money[acc] ??= 0;

      const player = new Player(host, data, {
        ...this.ctx, wait: this.ctx.wait ?? defaultWait, bus: this.bus, defs: this.defs, config: this.config, log: this.log,
        persist: (id, columns) => this.repo.saveColumns(id, columns),
        columns: (d) => this.repo.columns(d),
      }, rowColumns(row));
      this.bySource.set(host.id, player);
      this.byCitizen.set(citizenId, player);
      if (data.school.house !== 'Unaffiliated') host.house = data.school.house;
      player.sync();
      player.wearLook();
      this.log.info(`[${host.id}] ${host.nickname} is playing ${data.charinfo.firstName} ${data.charinfo.lastName} (${citizenId})`);
      this.bus.emit('player:loaded', player);
      return { ok: true as const, player };
    }));
  }

  /** The game says a player's look changed. Kept if a character is in play. */
  appearanceChanged(source: number, look: unknown): void {
    const player = this.bySource.get(source);
    if (!player) return;
    if (this.config.characters.keepGameLookChanges) player.lookChangedInGame(look);
    // A change of clothes or a new face redraws the body, which drops a disguise.
    player.wearNpcLook();
  }

  async delete(host: HostPlayer, citizenId: string): Promise<boolean> {
    // Not while a select is running, or the character could be loaded after it was deleted.
    if (this.busy.has(host.id) || this.byCitizen.has(citizenId)) return false;
    return this.withCharacter(citizenId, () => (this.byCitizen.has(citizenId) ? false : this.repo.softDelete(host.accountId, citizenId)));
  }

  async unload(source: number): Promise<void> {
    const player = this.bySource.get(source);
    if (!player) return;
    // Out of the lists straight away (nobody should find them now), saved under the character's lock.
    this.bySource.delete(source);
    this.byCitizen.delete(player.citizenId);
    await this.withCharacter(player.citizenId, () => this.putAway(player));
    this.bus.emit('player:unloaded', player.citizenId, source);
  }

  /** The last save of a character. What the database won't take is kept (memory and disk) and tried again. */
  private async putAway(player: Player): Promise<void> {
    const unsaved = await player.unload();
    if (!unsaved) return;
    this.repo.strand(player.citizenId, unsaved);
    this.log.error(`character ${player.citizenId} left with changes the database didn't take (${Object.keys(unsaved).join(', ')}). `
      + 'They are kept in unsaved-characters.json and written as soon as the database answers; the character can\'t be played until then.');
  }

  /** Unload for a caller that already holds this character's lock. */
  private async release(player: Player): Promise<void> {
    this.bySource.delete(player.source);
    this.byCitizen.delete(player.citizenId);
    await this.putAway(player);
    this.bus.emit('player:unloaded', player.citizenId, player.source);
  }

  /**
   * Saves every loaded character that changed. They all queue at once and the repository writes
   * them in a few transactions, so a full server costs a handful of commits, not hundreds.
   */
  async saveAll(): Promise<{ saved: number; failed: number; ms: number }> {
    const started = Date.now();
    const list = this.all().filter((p) => p.unsaved);
    await Promise.all(list.map((p) => p.save()));
    return { saved: list.length, failed: list.filter((p) => p.unsaved).length, ms: Date.now() - started };
  }

  /**
   * The save on the way down: everything in play, with a few more tries for a database that is
   * slow to answer. What still won't go in is kept on disk and written at the next start.
   */
  async saveForShutdown(): Promise<{ saved: number; stranded: number; ms: number }> {
    const started = Date.now();
    let saved = 0;
    let stranded = 0;
    await Promise.all(this.all().map(async (p) => {
      const had = p.unsaved;
      const unsaved = await p.unload();
      if (unsaved) { this.repo.strand(p.citizenId, unsaved); stranded++; } else if (had) saved++;
    }));
    return { saved, stranded, ms: Date.now() - started };
  }

  private async newCitizenId(): Promise<string> {
    for (;;) {
      let id = '';
      for (let i = 0; i < 8; i++) id += CITIZEN_CHARS[Math.floor(this.random() * CITIZEN_CHARS.length)];
      if (!(await this.repo.citizenIdExists(id))) return id;
    }
  }

  /** One create/select at a time per player, so double-clicks can't make two characters. */
  private async exclusive<T>(source: number, fn: () => Promise<T>): Promise<T | { ok: false; reason: string }> {
    if (this.busy.has(source)) return { ok: false, reason: this.ctx.t(source, 'core.characters.busy') };
    this.busy.add(source);
    try { return await fn(); } finally { this.busy.delete(source); }
  }
}
