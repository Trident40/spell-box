import type {
  CharacterLook, CharInfo, GangState, House, HudTrack, ItemSlot, JobState, LifeStage, MenuItem, PlayerData, SchoolRecord, SpellBoxPlayer, TranslationVars,
} from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';
import type { HostPlayer } from '../host.js';
import type { Bus } from '../kernel/bus.js';
import type { Logger } from '../kernel/log.js';
import type { Definitions } from './definitions.js';
import { checkRequirements } from './requirements.js';
import { lookForGame, sameLook, sanitizeLook } from './appearance.js';
import { NPC_LOOK_KEY, isNpcLookId, npcLookAllowed } from './npc-looks.js';
import { exposeOwn } from '../kernel/own-surface.js';
import { COLUMN_NAMES, type CharacterColumns } from './repository.js';

type Result = { ok: true } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

export interface PlayerContext {
  bus: Bus;
  defs: Definitions;
  config: CoreConfig;
  log: Logger;
  /** Writes the columns of a character that changed. Called debounced after changes and when they leave. */
  persist(citizenId: string, columns: Partial<CharacterColumns>): Promise<void>;
  /** The character as it is stored, to compare with what was saved last. */
  columns(data: PlayerData): CharacterColumns;
  logMoney(citizenId: string, account: string, delta: number, balance: number, reason: string): void;
  schedule(fn: () => void, ms: number): void;
  /** Tells a resource author, once, why a call did nothing. */
  hint?(message: string): void;
  /** Resolves after `ms`: the pause between tries of a save that failed. */
  wait(ms: number): Promise<void>;
  ask(source: number, kind: 'menu' | 'input' | 'progress', payload: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  /** Text in a player's language, and which language that is. */
  t(source: number, key: string, vars?: TranslationVars): string;
  label(source: number, key: string, configured: string): string;
  language(source: number): string;
}

const MAX_SLOTS = 40;
/** The same name rule character creation uses. */
const NAME = /^[\p{L}][\p{L}' -]*$/u;

/** Two stacks only merge when their metadata matches. */
const sameMeta = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a) === JSON.stringify(b);
/** Money is whole Knuts. */
const clampMoney = (n: number) => Math.round(n);

export function jobState(defs: Definitions, name: string, grade: number, onDuty = false): JobState | null {
  const job = defs.jobs[name];
  const g = job?.grades[String(grade)];
  if (!job || !g) return null;
  return { name, label: job.label, grade, gradeLabel: g.label, pay: g.pay, onDuty, isBoss: !!g.isBoss };
}

export function gangState(defs: Definitions, name: string, grade: number): GangState | null {
  const gang = defs.gangs[name];
  const g = gang?.grades[String(grade)];
  if (!gang || !g) return null;
  return { name, label: gang.label, grade, gradeLabel: g.label, isBoss: !!g.isBoss };
}

export class Player implements SpellBoxPlayer {
  // Internal state lives in #private fields. ArcaneMP copies a player's own properties when it
  // hands one to another resource, and it refuses to copy a promise (or anything heavy like the
  // host), so only the public surface may be visible.
  #dirty = false;
  #syncQueued = false;
  #saveQueued = false;
  #unloaded = false;
  #retryQueued = false;
  /** Saves that failed in a row. */
  #failures = 0;
  /** Saves run one after another, so an older snapshot can never land after a newer one. */
  #saving: Promise<void> = Promise.resolve();
  readonly #host: HostPlayer;
  readonly #d: PlayerData;
  readonly #ctx: PlayerContext;
  /** The columns as the database has them, so a save only sends what changed (and nothing at all when nothing did). */
  #stored: Partial<CharacterColumns>;

  constructor(host: HostPlayer, d: PlayerData, ctx: PlayerContext, stored: Partial<CharacterColumns> = {}) {
    this.#host = host;
    this.#d = d;
    this.#ctx = ctx;
    this.#stored = { ...stored };
    // So other resources see the methods and getters too. Keep in step with SpellBoxPlayer.
    exposeOwn(this, ['data', 'source', 'citizenId', 'setJob', 'setDuty', 'setGang', 'setInfo', 'setStage', 'setHouse', 'updateSchool', 'notify', 't', 'language', 'push', 'save']);
  }

  /** The connection behind this player. Only for sb-core itself. */
  get host(): HostPlayer { return this.#host; }

  get data(): Readonly<PlayerData> { return this.#d; }
  get source() { return this.#d.source; }
  get citizenId() { return this.#d.citizenId; }

  /* ---------------- sync & save ---------------- */

  /** Push the current data to the owning client and queue a save. */
  changed(): void {
    if (this.#unloaded) return;
    this.#dirty = true;
    if (!this.#syncQueued) {
      this.#syncQueued = true;
      queueMicrotask(() => { this.#syncQueued = false; this.sync(); });
    }
    if (!this.#saveQueued) {
      this.#saveQueued = true;
      this.#ctx.schedule(() => { this.#saveQueued = false; void this.save(); }, 2000);
    }
  }

  sync(): void {
    this.push('data', this.#d);
  }

  push(event: string, payload?: unknown): void {
    if (!this.#unloaded) this.#host.emit('spellbox:push', { event, payload: payload ?? null });
  }

  /** The columns that differ from what the database has. */
  #changes(): Partial<CharacterColumns> | null {
    const now = this.#ctx.columns(this.#d);
    const changed: Partial<CharacterColumns> = {};
    let any = false;
    for (const key of COLUMN_NAMES) {
      if (now[key] !== this.#stored[key]) { (changed as Record<string, unknown>)[key] = now[key]; any = true; }
    }
    return any ? changed : null;
  }

  save(): Promise<void> {
    this.#saving = this.#saving.then(async () => {
      if (!this.#dirty) return;
      this.#dirty = false;
      // The snapshot is taken here, when the write actually starts, so it is always the newest data.
      const changed = this.#changes();
      if (!changed) return;
      try {
        await this.#ctx.persist(this.#d.citizenId, changed);
        Object.assign(this.#stored, changed);
        this.#failures = 0;
      } catch (e) {
        this.#dirty = true;
        this.#failures++;
        // The first failure says why; after that one line per try is enough until it works again.
        if (this.#failures === 1) this.#ctx.log.error(`saving character ${this.#d.citizenId} failed (kept in memory, tried again shortly)`, e);
        else this.#ctx.log.warn(`saving character ${this.#d.citizenId} failed again (${this.#failures} times now): ${(e as Error)?.message ?? e}`);
        // Sooner than the minute save, but not hammering a database that is struggling.
        if (!this.#unloaded && !this.#retryQueued) {
          this.#retryQueued = true;
          this.#ctx.schedule(() => { this.#retryQueued = false; if (this.#dirty && !this.#unloaded) void this.save(); }, Math.min(30_000, 5_000 * this.#failures));
        }
      }
    });
    return this.#saving;
  }

  /** Whether there are changes the database doesn't have yet. */
  get unsaved(): boolean { return this.#dirty; }

  /**
   * Saves and puts the character away. Returns the columns the database still wouldn't take after
   * a few tries (null when everything is in), so the caller can keep them safe.
   */
  async unload(): Promise<Partial<CharacterColumns> | null> {
    await this.save();
    // Something may have changed the character while a save was in flight, or the database hiccuped: a few more goes, spaced out.
    for (let i = 0; i < 3 && this.#dirty; i++) {
      if (this.#failures) await this.#ctx.wait(250 * 3 ** i);
      await this.save();
    }
    this.#unloaded = true;
    if (!this.#dirty) return null;
    return this.#changes();
  }

  /* ---------------- appearance ---------------- */

  appearance = {
    get: (): CharacterLook | null => (this.#d.appearance ? structuredClone(this.#d.appearance) : null),
    set: (look: CharacterLook): Result => {
      const clean = sanitizeLook(look);
      if (!clean) return fail(this.t('core.player.badLook'));
      clean.name = { first: this.#d.charinfo.firstName, last: this.#d.charinfo.lastName };
      clean.pronoun ??= this.#d.appearance?.pronoun;
      this.#d.appearance = clean;
      this.wearLook();
      this.changed();
      this.#ctx.bus.emit('player:appearanceChanged', this, structuredClone(clean));
      return { ok: true };
    },
  };

  /**
   * Puts the saved look on the player, keeping whatever they wear. A character from before looks
   * were saved takes the one they have on now, so it stays theirs from here on.
   */
  wearLook(): void {
    if (this.#unloaded) return;
    this.#wearBody();
    // Putting a look on takes a disguise off, so the NPC look always goes on last.
    this.wearNpcLook(true);
  }

  #wearBody(): void {
    const current = this.#host.getLook();
    if (!this.#d.appearance) {
      const taken = sanitizeLook(current);
      if (!taken) return;
      taken.name = { first: this.#d.charinfo.firstName, last: this.#d.charinfo.lastName };
      this.#d.appearance = taken;
      this.changed();
      return;
    }
    if (!current) {
      this.#ctx.log.warn(`no live appearance for ${this.#d.citizenId} yet, their look waits for the next change`);
      return;
    }
    try {
      this.#host.setLook(lookForGame(this.#d.appearance, current));
    } catch (e) {
      this.#ctx.log.error(`could not put ${this.#d.citizenId}'s look on them`, e);
    }
  }

  /* ---------------- NPC look ---------------- */

  /** The game character they chose or were given, whether or not this server still offers it. */
  #npcLookStored(): string | null {
    const id = this.#d.metadata[NPC_LOOK_KEY];
    return isNpcLookId(id) ? id : null;
  }

  npcLook = {
    get: (): string | null => {
      const id = this.#npcLookStored();
      return id && npcLookAllowed(this.#ctx.config.characters.npcLooks, id) ? id : null;
    },
    set: (characterId: string): Result => {
      const cfg = this.#ctx.config.characters.npcLooks;
      if (!cfg.enabled) return fail(this.t('core.npcLook.off'));
      if (!npcLookAllowed(cfg, characterId)) return fail(this.t('core.npcLook.notAllowed'));
      if (this.#npcLookStored() === characterId) { this.wearNpcLook(); return { ok: true }; }
      this.metadata.set(NPC_LOOK_KEY, characterId);
      this.wearNpcLook();
      this.#ctx.bus.emit('player:npcLookChanged', this, characterId);
      return { ok: true };
    },
    clear: (): Result => {
      if (!this.#npcLookStored()) return { ok: true };
      this.metadata.set(NPC_LOOK_KEY, undefined);
      this.wearNpcLook(true);
      this.#ctx.bus.emit('player:npcLookChanged', this, null);
      return { ok: true };
    },
  };

  /**
   * Puts their NPC look on if the game dropped it (it does whenever the body underneath is
   * redrawn). `takeOff`: also remove a disguise they shouldn't have. Only when the character loads
   * or the look is cleared, so a disguise another resource put on mid-play is left alone.
   */
  wearNpcLook(takeOff = false): void {
    if (this.#unloaded) return;
    const want = this.npcLook.get() ?? '';
    try {
      const worn = this.#host.getTransmog();
      if (want ? worn !== want : takeOff && worn !== '') this.#host.setTransmog(want);
    } catch (e) {
      this.#ctx.log.error(`could not put ${this.#d.citizenId}'s NPC look on them`, e);
    }
  }

  /** The game reports a new look (their own gear, another resource's setLook). Keep the body part. */
  lookChangedInGame(look: unknown): void {
    if (this.#unloaded) return;
    const clean = sanitizeLook(look);
    if (!clean) return;
    clean.name = { first: this.#d.charinfo.firstName, last: this.#d.charinfo.lastName };
    clean.pronoun ??= this.#d.appearance?.pronoun;
    if (sameLook(clean, this.#d.appearance)) return;
    this.#d.appearance = clean;
    this.changed();
    this.#ctx.bus.emit('player:appearanceChanged', this, structuredClone(clean));
  }

  notify(message: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info'): void {
    this.push('notify', { message, kind });
  }

  t(key: string, vars?: TranslationVars): string { return this.#ctx.t(this.source, key, vars); }

  language(): string { return this.#ctx.language(this.source); }

  ui = {
    menu: (title: string, items: MenuItem[], subtitle?: string): Promise<string | null> => {
      const allowed = new Set(items.map((i) => i.value));
      return this.#ctx.ask(this.source, 'menu', { title, items, subtitle }, 120_000)
        .then((v) => (typeof v === 'string' && allowed.has(v) ? v : null));
    },
    input: (title: string, label: string, placeholder?: string): Promise<string | null> =>
      this.#ctx.ask(this.source, 'input', { title, label, placeholder }, 120_000) as Promise<string | null>,
    progress: (label: string, ms: number): Promise<boolean> =>
      this.#ctx.ask(this.source, 'progress', { label, ms }, ms + 5_000) as Promise<boolean>,
    track: (key: string, entry: HudTrack | null): void => {
      if (typeof key !== 'string' || !key) return;
      this.push('hud:track', entry ? { ...entry, key } : { key, off: true });
    },
  };

  /* ---------------- money ---------------- */

  money = {
    get: (account: string): number => this.#d.money[account] ?? 0,
    add: (account: string, amount: number, reason: string): boolean => this.moveMoney(account, Math.abs(amount), reason),
    remove: (account: string, amount: number, reason: string): boolean => this.moveMoney(account, -Math.abs(amount), reason),
    set: (account: string, amount: number, reason: string): boolean => {
      if (!Number.isFinite(amount) || amount < 0) return false;
      return this.moveMoney(account, amount - (this.#d.money[account] ?? 0), reason, true);
    },
  };

  private moveMoney(account: string, delta: number, reason: string, allowZero = false): boolean {
    if (!this.#ctx.config.economy.accounts.includes(account)) {
      this.#ctx.hint?.(`player.money: there is no account ${typeof account === 'string' ? `"${account}"` : String(account)}. The accounts are: ${this.#ctx.config.economy.accounts.join(', ')}.`);
      return false;
    }
    if (typeof delta !== 'number' || !Number.isFinite(delta)) {
      this.#ctx.hint?.(`player.money (${account}, "${String(reason).slice(0, 40)}"): the amount must be a number of Knuts, got ${typeof delta === 'number' ? String(delta) : typeof delta}. Use coins(galleons, sickles, knuts) or parseCoins("5g 3s") to build one.`);
      return false;
    }
    delta = Math.round(delta);
    if (!allowZero && delta === 0) return false;
    if (account === 'gringotts' && this.#d.stage === 'student' && delta > 0) {
      // Students only have a purse; their Gringotts vault opens when they leave Hogwarts.
      account = 'purse';
    }
    const before = this.#d.money[account] ?? 0;
    const after = clampMoney(before + delta);
    if (after < 0) return false;
    this.#d.money[account] = after;
    const applied = clampMoney(after - before);
    this.#ctx.logMoney(this.#d.citizenId, account, applied, after, reason);
    this.changed();
    this.#ctx.bus.emit('player:moneyChanged', this, account, after, applied, reason);
    return true;
  }

  /* ---------------- items ---------------- */

  items = {
    count: (name: string): number => {
      let n = 0;
      for (const s of this.#d.items) if (s.name === name) n += s.count;
      return n;
    },
    list: (): ItemSlot[] => this.#d.items.map((s) => ({ ...s, metadata: { ...s.metadata } })),
    add: (name: string, count: number, metadata: Record<string, unknown> = {}): boolean => {
      const def = this.#ctx.defs.items[name];
      if (!def) {
        this.#ctx.hint?.(`player.items.add("${String(name).slice(0, 48)}"): there is no such item. Add it to sb-core's config/items.json, or define it from your resource with sb.items.define().`);
        return false;
      }
      if (!Number.isInteger(count) || count < 1) {
        this.#ctx.hint?.(`player.items.add("${name}", ${String(count)}): count must be a whole number of 1 or more.`);
        return false;
      }
      if (def.stack && Object.keys(metadata).length === 0) {
        const slot = this.#d.items.find((s) => s.name === name && Object.keys(s.metadata).length === 0);
        if (slot) { slot.count += count; this.changed(); return true; }
        const free = this.freeSlot();
        if (free === null) return false;
        this.#d.items.push({ slot: free, name, count, metadata: {} });
      } else {
        const needed = def.stack ? 1 : count;
        const free: number[] = [];
        for (let i = 0; i < needed; i++) {
          const s = this.freeSlot(free);
          if (s === null) return false;
          free.push(s);
        }
        for (const s of free) this.#d.items.push({ slot: s, name, count: def.stack ? count : 1, metadata: { ...metadata } });
      }
      this.#d.items.sort((a, b) => a.slot - b.slot);
      this.changed();
      return true;
    },
    remove: (name: string, count: number): boolean => {
      if (!Number.isInteger(count) || count < 1 || this.items.count(name) < count) return false;
      let left = count;
      for (const s of [...this.#d.items].reverse()) {
        if (s.name !== name || left === 0) continue;
        const take = Math.min(s.count, left);
        s.count -= take;
        left -= take;
      }
      this.#d.items = this.#d.items.filter((s) => s.count > 0);
      this.changed();
      return true;
    },
    size: (): number => MAX_SLOTS,
    at: (slot: number): ItemSlot | null => {
      const s = this.#d.items.find((x) => x.slot === slot);
      return s ? { ...s, metadata: { ...s.metadata } } : null;
    },
    take: (slot: number, count?: number): ItemSlot | null => {
      const s = this.#d.items.find((x) => x.slot === slot);
      const n = count ?? s?.count ?? 0;
      if (!s || !Number.isInteger(n) || n < 1 || n > s.count) return null;
      s.count -= n;
      if (s.count === 0) this.#d.items = this.#d.items.filter((x) => x !== s);
      this.changed();
      return { slot, name: s.name, count: n, metadata: { ...s.metadata } };
    },
    put: (item: { name: string; count: number; metadata?: Record<string, unknown> }, slot?: number): number | null => {
      const def = this.#ctx.defs.items[item.name];
      const metadata = { ...(item.metadata ?? {}) };
      if (!def || !Number.isInteger(item.count) || item.count < 1) return null;
      if (!def.stack && item.count !== 1) return null;
      const target = slot ?? this.stackFor(item.name, metadata) ?? this.freeSlot();
      if (target === null || !Number.isInteger(target) || target < 1 || target > MAX_SLOTS) return null;
      const there = this.#d.items.find((x) => x.slot === target);
      if (there) {
        if (!def.stack || there.name !== item.name || !sameMeta(there.metadata, metadata)) return null;
        there.count += item.count;
      } else {
        this.#d.items.push({ slot: target, name: item.name, count: item.count, metadata });
        this.#d.items.sort((a, b) => a.slot - b.slot);
      }
      this.changed();
      return target;
    },
    move: (from: number, to: number, count?: number): boolean => {
      if (from === to || !Number.isInteger(to) || to < 1 || to > MAX_SLOTS) return false;
      const a = this.#d.items.find((x) => x.slot === from);
      if (!a) return false;
      const n = count ?? a.count;
      if (!Number.isInteger(n) || n < 1 || n > a.count) return false;
      const b = this.#d.items.find((x) => x.slot === to);
      const def = this.#ctx.defs.items[a.name];
      if (!b) {
        if (n === a.count) a.slot = to;
        else { a.count -= n; this.#d.items.push({ slot: to, name: a.name, count: n, metadata: { ...a.metadata } }); }
      } else if (b.name === a.name && def?.stack && sameMeta(a.metadata, b.metadata)) {
        b.count += n;
        a.count -= n;
        if (a.count === 0) this.#d.items = this.#d.items.filter((x) => x !== a);
      } else {
        if (n !== a.count) return false; // half a stack can't swap places with something else
        b.slot = from;
        a.slot = to;
      }
      this.#d.items.sort((x, y) => x.slot - y.slot);
      this.changed();
      return true;
    },
  };

  private stackFor(name: string, metadata: Record<string, unknown>): number | null {
    if (!this.#ctx.defs.items[name]?.stack) return null;
    return this.#d.items.find((s) => s.name === name && sameMeta(s.metadata, metadata))?.slot ?? null;
  }

  private freeSlot(taken: readonly number[] = []): number | null {
    const used = new Uint8Array(MAX_SLOTS + 1);
    for (const s of this.#d.items) if (s.slot >= 1 && s.slot <= MAX_SLOTS) used[s.slot] = 1;
    for (const s of taken) if (s >= 1 && s <= MAX_SLOTS) used[s] = 1;
    for (let i = 1; i <= MAX_SLOTS; i++) if (!used[i]) return i;
    return null;
  }

  /* ---------------- job & gang ---------------- */

  setJob(name: string, grade: number, options: { force?: boolean } = {}): Result {
    const def = this.#ctx.defs.jobs[name];
    if (!def) return fail(this.t('core.player.noJob', { name }));
    const next = jobState(this.#ctx.defs, name, grade);
    if (!next) return fail(this.t('core.player.noGrade', { name: this.#ctx.label(this.source, `core.job.${name}`, def.label), grade }));
    const why = options.force ? null : checkRequirements(this.#d, def.requires, (s) => this.subjectLabel(s), (k, v) => this.t(k, v));
    if (why) return fail(why);
    const previous = this.#d.job;
    this.#d.job = next;
    this.changed();
    this.#ctx.bus.emit('player:jobChanged', this, next, previous);
    return { ok: true };
  }

  setDuty(onDuty: boolean): void {
    if (this.#d.job.onDuty === onDuty) return;
    this.#d.job = { ...this.#d.job, onDuty };
    this.changed();
    this.#ctx.bus.emit('player:dutyChanged', this, onDuty);
  }

  setGang(name: string, grade: number, options: { force?: boolean } = {}): Result {
    const def = this.#ctx.defs.gangs[name];
    if (!def) return fail(this.t('core.player.noGang', { name }));
    const next = gangState(this.#ctx.defs, name, grade);
    if (!next) return fail(this.t('core.player.noGrade', { name: this.#ctx.label(this.source, `core.gang.${name}`, def.label), grade }));
    const why = options.force ? null : checkRequirements(this.#d, def.requires, (s) => this.subjectLabel(s), (k, v) => this.t(k, v));
    if (why) return fail(why);
    const previous = this.#d.gang;
    this.#d.gang = next;
    this.changed();
    this.#ctx.bus.emit('player:gangChanged', this, next, previous);
    return { ok: true };
  }

  /* ---------------- who they are ---------------- */

  setInfo(change: Partial<CharInfo>): Result {
    const cfg = this.#ctx.config.characters;
    const next: CharInfo = { ...this.#d.charinfo };
    for (const key of ['firstName', 'lastName'] as const) {
      if (change[key] === undefined) continue;
      const n = String(change[key]).trim().replace(/\s+/g, ' ');
      if (n.length < cfg.nameMinLength || n.length > cfg.nameMaxLength || !NAME.test(n)) {
        return fail(this.t('core.characters.nameRules', { min: cfg.nameMinLength, max: cfg.nameMaxLength }));
      }
      next[key] = n;
    }
    if (change.birthdate !== undefined) {
      const b = String(change.birthdate).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b) || Number.isNaN(Date.parse(`${b}T00:00:00Z`))) return fail(this.t('core.characters.badDetails'));
      next.birthdate = b;
    }
    if (change.nationality !== undefined) {
      const n = String(change.nationality).replace(/[\u0000-\u001f\u007f]/g, '').trim();
      if (!n || n.length > 40) return fail(this.t('core.characters.badDetails'));
      next.nationality = n;
    }
    if (change.gender !== undefined) {
      if (change.gender !== 'male' && change.gender !== 'female') return fail(this.t('core.characters.badDetails'));
      next.gender = change.gender;
    }
    const previous = this.#d.charinfo;
    if (JSON.stringify(previous) === JSON.stringify(next)) return { ok: true };
    this.#d.charinfo = next;
    // The saved look carries the name the game shows on it.
    if (this.#d.appearance?.name) this.#d.appearance = { ...this.#d.appearance, name: { first: next.firstName, last: next.lastName } };
    this.changed();
    this.#ctx.bus.emit('player:infoChanged', this, { ...next }, { ...previous });
    return { ok: true };
  }

  /* ---------------- metadata ---------------- */

  metadata = {
    get: <T = unknown>(key: string): T | undefined => this.#d.metadata[key] as T | undefined,
    set: (key: string, value: unknown): void => {
      // Needs and timers often write the value that's already there: no push, no save.
      const unchanged = value === undefined
        ? !(key in this.#d.metadata)
        : value === this.#d.metadata[key] && (value === null || typeof value !== 'object');
      if (unchanged) return;
      if (value === undefined) delete this.#d.metadata[key];
      else this.#d.metadata[key] = value;
      this.changed();
    },
  };

  /* ---------------- life stage & school record ---------------- */

  private subjectLabel(id: string): string {
    const label = this.#ctx.defs.subjects[id]?.label;
    return label ? this.#ctx.label(this.source, `school.subject.${id}`, label) : id;
  }

  setStage(stage: LifeStage): void {
    const previous = this.#d.stage;
    if (previous === stage) return;
    this.#d.stage = stage;
    this.changed();
    this.#ctx.bus.emit('player:stageChanged', this, stage, previous);
  }

  setHouse(house: House): void {
    if (this.#d.school.house === house) { this.#host.house = house; return; }
    this.#d.school.house = house;
    this.#host.house = house;
    this.changed();
  }

  updateSchool(change: (school: SchoolRecord) => SchoolRecord | void): void {
    // From another resource `change` gets a copy, so what it returns is what counts.
    const next = change(this.#d.school);
    if (next && typeof next === 'object') this.#d.school = next;
    this.changed();
  }
}
