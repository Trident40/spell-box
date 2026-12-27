import type { CharacterSummary, CharInfo, PlayerData } from '@spellbox/sdk';
import { sanitizeLook } from './appearance.js';
import fs from 'node:fs';
import { sql } from 'kysely';
import path from 'node:path';
import { withRetry, type CharactersTable, type DB, type Dialect, type MoneyLogTable } from '../kernel/db.js';
import { Batcher } from '../kernel/batch.js';
import type { Logger } from '../kernel/log.js';

const now = () => new Date().toISOString();

/** The parts of a character row that change while it is played, as they are stored. */
export interface CharacterColumns {
  charinfo: string;
  stage: string;
  school: string;
  job: string;
  gang: string;
  money: string;
  items: string;
  metadata: string;
  appearance: string | null;
}
export const COLUMN_NAMES = ['charinfo', 'stage', 'school', 'job', 'gang', 'money', 'items', 'metadata', 'appearance'] as const;

/** The stored columns of a row, as a starting point for working out what changed since. */
export function rowColumns(row: CharactersTable): CharacterColumns {
  return {
    charinfo: row.charinfo, stage: row.stage, school: row.school, job: row.job, gang: row.gang,
    money: row.money, items: row.items, metadata: row.metadata, appearance: row.appearance ?? null,
  };
}

interface PendingSave { citizenId: string; columns: Partial<CharacterColumns> }

/** Changes the database wouldn't take when their character left: kept, written to disk, and tried again. */
export interface StrandedSave { citizenId: string; at: string; columns: Partial<CharacterColumns> }
interface Journal { version: 1; saves: StrandedSave[] }

export interface RepositoryOptions {
  log?: Logger;
  /** Where unsaved changes are kept across a restart. Left out: memory only (tests). */
  journalFile?: string;
  /** First wait between tries of a failed write (ms). It grows from there. */
  retryWaitMs?: number;
}

/** Saves going out together share a transaction: one commit for the lot instead of one each. */
const SAVE_CHUNK = 50;
/** Money log rows per insert. */
const LOG_CHUNK = 250;

export function rowToData(row: CharactersTable, source: number): PlayerData {
  return {
    source,
    accountId: row.account_id,
    citizenId: row.citizen_id,
    charinfo: JSON.parse(row.charinfo) as CharInfo,
    stage: row.stage as PlayerData['stage'],
    school: JSON.parse(row.school),
    job: JSON.parse(row.job),
    gang: JSON.parse(row.gang),
    money: JSON.parse(row.money),
    items: JSON.parse(row.items),
    metadata: JSON.parse(row.metadata),
    appearance: row.appearance ? sanitizeLook(row.appearance) : null,
  };
}

export class CharacterRepository {
  private readonly saves: Batcher<PendingSave>;
  private readonly moneyLog: Batcher<Omit<MoneyLogTable, 'id'>>;

  private readonly stranded = new Map<string, StrandedSave>();
  private readonly log: Logger | undefined;
  private readonly journalFile: string | undefined;
  private readonly retryWaitMs: number;
  private retries = 0;
  private pruned = 0;

  constructor(private readonly db: DB, private readonly dialect: Dialect, options: RepositoryOptions = {}) {
    this.saves = new Batcher((list) => this.writeSaves(list), { max: SAVE_CHUNK, parallel: 3 });
    this.moneyLog = new Batcher((rows) => this.writeMoneyLog(rows), { max: LOG_CHUNK, parallel: 1 });
    this.log = options.log;
    this.journalFile = options.journalFile;
    this.retryWaitMs = options.retryWaitMs ?? 150;
  }

  /** What the save and money log queues have done so far (for the console). */
  stats() {
    return {
      saves: { ...this.saves.stats, pending: this.saves.pending },
      moneyLog: { ...this.moneyLog.stats, pending: this.moneyLog.pending, pruned: this.pruned },
      retries: this.retries,
      stranded: this.stranded.size,
    };
  }

  /** A write that sets values (safe to repeat), tried again when the database had a passing problem. */
  private retrying<T>(fn: () => Promise<T>): Promise<T> {
    return withRetry(fn, { tries: 3, waitMs: this.retryWaitMs, onRetry: () => { this.retries++; } });
  }

  /** Waits for every queued save and money log row to be written. */
  async flush(): Promise<void> {
    await Promise.all([this.saves.flush(), this.moneyLog.flush()]);
  }

  /** One upsert, so two joins racing each other can't trip over the primary key. */
  async touchAccount(accountId: string, nickname: string): Promise<void> {
    const t = now();
    const insert = this.db.insertInto('sb_accounts').values({ account_id: accountId, nickname, created_at: t, last_seen: t });
    if (this.dialect === 'mysql') await insert.onDuplicateKeyUpdate({ last_seen: t, nickname }).execute();
    else await insert.onConflict((oc) => oc.column('account_id').doUpdateSet({ last_seen: t, nickname })).execute();
  }

  async list(accountId: string): Promise<CharacterSummary[]> {
    const rows = await this.db.selectFrom('sb_characters').selectAll()
      .where('account_id', '=', accountId).where('deleted_at', 'is', null).orderBy('slot').execute();
    return rows.map((r) => {
      const info = JSON.parse(r.charinfo) as CharInfo;
      const school = JSON.parse(r.school) as PlayerData['school'];
      const job = JSON.parse(r.job) as PlayerData['job'];
      return { citizenId: r.citizen_id, slot: r.slot, name: `${info.firstName} ${info.lastName}`, stage: r.stage as PlayerData['stage'], house: school.house, year: school.year, job: job.label, jobName: job.name };
    });
  }

  async get(citizenId: string): Promise<CharactersTable | undefined> {
    return this.db.selectFrom('sb_characters').selectAll().where('citizen_id', '=', citizenId).where('deleted_at', 'is', null).executeTakeFirst();
  }

  async citizenIdExists(citizenId: string): Promise<boolean> {
    return !!(await this.db.selectFrom('sb_characters').select('citizen_id').where('citizen_id', '=', citizenId).executeTakeFirst());
  }

  async insert(data: PlayerData, slot: number): Promise<void> {
    const t = now();
    await this.db.insertInto('sb_characters').values({ ...this.columns(data), citizen_id: data.citizenId, account_id: data.accountId, slot, created_at: t, updated_at: t, deleted_at: null }).execute();
  }

  /** Writes a whole character now, on its own. */
  async save(data: PlayerData): Promise<void> {
    await this.retrying(() => this.db.updateTable('sb_characters').set({ ...this.columns(data), updated_at: now() }).where('citizen_id', '=', data.citizenId).execute());
  }

  /**
   * Writes the given columns of a character. Saves queued in the same moment are written together
   * in one transaction; the promise settles when this one is in.
   */
  saveColumns(citizenId: string, columns: Partial<CharacterColumns>): Promise<void> {
    return this.saves.add({ citizenId, columns });
  }

  private async writeSaves(list: PendingSave[]): Promise<(Error | undefined)[]> {
    const t = now();
    const one = (db: DB, s: PendingSave) => db.updateTable('sb_characters').set({ ...s.columns, updated_at: t }).where('citizen_id', '=', s.citizenId).execute();
    if (list.length === 1) { await this.retrying(() => one(this.db, list[0]!)); return [undefined]; }
    // Same order every time, so two transactions can never wait on each other's rows.
    const order = list.map((s, i) => ({ s, i })).sort((a, b) => (a.s.citizenId < b.s.citizenId ? -1 : 1));
    try {
      // All or nothing, and the whole transaction again after a deadlock or a dropped connection:
      // every statement sets values, so writing it twice leaves the same rows.
      await this.retrying(() => this.db.transaction().execute(async (trx) => { for (const { s } of order) await one(trx, s); }));
      return list.map(() => undefined);
    } catch {
      // One bad row shouldn't sink everyone else's save: try them one at a time.
      const out: (Error | undefined)[] = [];
      for (const s of list) {
        try { await this.retrying(() => one(this.db, s)); out.push(undefined); } catch (e) { out.push(e instanceof Error ? e : new Error(String(e))); }
      }
      return out;
    }
  }

  /* ---------------- changes the database wouldn't take ---------------- */

  /**
   * Keeps the unsaved columns of a character that left while the database was refusing writes.
   * They are written to disk straight away (so a restart doesn't lose them), tried again every
   * minute, and the character can't be loaded or paid until they are in.
   */
  strand(citizenId: string, columns: Partial<CharacterColumns>): void {
    const had = this.stranded.get(citizenId);
    this.stranded.set(citizenId, { citizenId, at: now(), columns: { ...had?.columns, ...columns } });
    this.writeJournal();
  }

  /** Characters with changes still waiting for the database. */
  strandedIds(): string[] { return [...this.stranded.keys()]; }

  /** Writes what's waiting for one character. True when nothing is left waiting for it. */
  async settle(citizenId: string): Promise<boolean> {
    const s = this.stranded.get(citizenId);
    if (!s) return true;
    try {
      await this.retrying(() => this.db.updateTable('sb_characters').set({ ...s.columns, updated_at: now() }).where('citizen_id', '=', citizenId).execute());
    } catch (e) {
      this.log?.warn(`the unsaved changes of character ${citizenId} still can't be written (${(e as Error).message}); trying again in a minute`);
      return false;
    }
    // Stranded again while we wrote (it can't be loaded meanwhile, but be exact): keep the newer one.
    if (this.stranded.get(citizenId) === s) { this.stranded.delete(citizenId); this.writeJournal(); }
    this.log?.info(`the unsaved changes of character ${citizenId} are in the database now`);
    return true;
  }

  /** Tries everything that's waiting. Returns how many characters are still waiting afterwards. */
  async settleAll(): Promise<number> {
    for (const id of this.strandedIds()) await this.settle(id);
    return this.stranded.size;
  }

  /** Picks up changes a previous run couldn't write (see `strand`) and writes them. Call once at start. */
  async recover(): Promise<{ found: number; left: number }> {
    if (!this.journalFile || !fs.existsSync(this.journalFile)) return { found: 0, left: 0 };
    let journal: Journal;
    try {
      journal = JSON.parse(fs.readFileSync(this.journalFile, 'utf8')) as Journal;
      if (journal?.version !== 1 || !Array.isArray(journal.saves)) throw new Error('not a Spell-Box save journal');
    } catch (e) {
      // Never throw it away: someone may want to read it by hand.
      const aside = `${this.journalFile}.unreadable-${Date.now()}`;
      try { fs.renameSync(this.journalFile, aside); } catch { /* leave it where it is */ }
      this.log?.error(`could not read ${path.basename(this.journalFile)} (${(e as Error).message}); kept as ${path.basename(aside)}`);
      return { found: 0, left: 0 };
    }
    let found = 0;
    for (const s of journal.saves) {
      if (!s || typeof s.citizenId !== 'string' || typeof s.at !== 'string' || !s.columns || typeof s.columns !== 'object') continue;
      const columns: Partial<CharacterColumns> = {};
      for (const key of COLUMN_NAMES) {
        const v = (s.columns as Record<string, unknown>)[key];
        if (typeof v === 'string' || (key === 'appearance' && v === null)) (columns as Record<string, unknown>)[key] = v;
      }
      if (!Object.keys(columns).length) continue;
      found++;
      // Only over a row that hasn't been written since: anything saved later is newer than the journal.
      const row = await this.db.selectFrom('sb_characters').select('updated_at').where('citizen_id', '=', s.citizenId).executeTakeFirst();
      if (!row) continue;
      if (row.updated_at > s.at) { this.log?.warn(`unsaved changes of character ${s.citizenId} from ${s.at} were dropped: the character was saved again after that`); continue; }
      this.stranded.set(s.citizenId, { citizenId: s.citizenId, at: s.at, columns });
    }
    const left = await this.settleAll();
    this.writeJournal();
    return { found, left };
  }

  private writeJournal(): void {
    if (!this.journalFile) return;
    try {
      if (!this.stranded.size) { fs.rmSync(this.journalFile, { force: true }); return; }
      const journal: Journal = { version: 1, saves: [...this.stranded.values()] };
      // Written next to it and moved into place, so a crash mid-write can't leave half a file.
      const tmp = `${this.journalFile}.tmp`;
      fs.mkdirSync(path.dirname(this.journalFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(journal));
      fs.renameSync(tmp, this.journalFile);
    } catch (e) {
      this.log?.error(`could not write ${path.basename(this.journalFile)}; unsaved changes are only in memory until the database takes them`, e);
    }
  }

  async softDelete(accountId: string, citizenId: string): Promise<boolean> {
    const r = await this.db.updateTable('sb_characters').set({ deleted_at: now() })
      .where('citizen_id', '=', citizenId).where('account_id', '=', accountId).where('deleted_at', 'is', null).executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  /** Queues a money log row. Rows from the same moment go out as one insert. */
  logMoney(citizenId: string, account: string, delta: number, balance: number, reason: string): Promise<void> {
    return this.moneyLog.add({ citizen_id: citizenId, account, delta, balance, reason: String(reason ?? '').slice(0, 255), created_at: now() });
  }

  private async writeMoneyLog(rows: Omit<MoneyLogTable, 'id'>[]): Promise<(Error | undefined)[]> {
    // Tried again after a deadlock or a dropped connection. If the connection died after the rows
    // were in but before the answer came back, a row can land twice: for an audit trail that beats
    // a missing one, and each row carries the balance, so a repeat is easy to tell.
    const insert = (list: Omit<MoneyLogTable, 'id'>[]) => this.retrying(() => this.db.insertInto('sb_money_log').values(list).execute());
    try {
      await insert(rows);
      return rows.map(() => undefined);
    } catch {
      const out: (Error | undefined)[] = [];
      for (const r of rows) {
        try { await insert([r]); out.push(undefined); } catch (e) { out.push(e instanceof Error ? e : new Error(String(e))); }
      }
      return out;
    }
  }

  /**
   * Deletes money log rows older than `days`, oldest first, a slice at a time so the table is never
   * locked for long. Ids and dates both only ever grow, so it walks the primary key: no extra index
   * to keep up to date on a table that is written to all day. Returns how many rows went.
   */
  async pruneMoneyLog(days: number, options: { slice?: number; maxSlices?: number; now?: number } = {}): Promise<number> {
    if (!(days > 0)) return 0;
    const slice = options.slice ?? 5000;
    const cutoff = new Date((options.now ?? Date.now()) - days * 86_400_000).toISOString();
    let removed = 0;
    for (let i = 0; i < (options.maxSlices ?? 20); i++) {
      // The last row of the oldest slice. Older than the cutoff: the whole slice goes by id alone.
      const edge = await this.db.selectFrom('sb_money_log').select(['id', 'created_at']).orderBy('id', 'asc').limit(1).offset(slice - 1).executeTakeFirst();
      let q = this.db.deleteFrom('sb_money_log');
      if (edge && edge.created_at < cutoff) {
        q = q.where('id', '<=', Number(edge.id));
      } else {
        // The cutoff falls inside this slice (or the table is smaller than one): check the dates, within the slice only.
        if (edge) q = q.where('id', '<=', Number(edge.id));
        q = q.where('created_at', '<', cutoff);
      }
      const r = await q.executeTakeFirst();
      const n = Number(r.numDeletedRows);
      removed += n;
      if (!edge || edge.created_at >= cutoff || n === 0) break;
    }
    this.pruned += removed;
    return removed;
  }

  async moneyHistory(citizenId: string, limit: number, account?: string): Promise<{ account: string; delta: number; balance: number; reason: string; at: string }[]> {
    // Anything still queued belongs in the answer.
    await this.moneyLog.flush();
    let query = this.db.selectFrom('sb_money_log').selectAll().where('citizen_id', '=', citizenId);
    // One account's lines are picked out before the limit, so a busy purse can't crowd out the vault.
    if (account) query = query.where('account', '=', account);
    const rows = await query.orderBy('id', 'desc').limit(limit).execute();
    return rows.map((r) => ({ account: r.account, delta: Number(r.delta), balance: Number(r.balance), reason: r.reason, at: r.created_at }));
  }

  /** Who a citizen id belongs to, without loading them. */
  async lookup(citizenId: string): Promise<{ citizenId: string; name: string; stage: PlayerData['stage'] } | undefined> {
    const row = await this.get(citizenId);
    if (!row) return undefined;
    const info = JSON.parse(row.charinfo) as CharInfo;
    return { citizenId, name: `${info.firstName} ${info.lastName}`, stage: row.stage as PlayerData['stage'] };
  }

  /** Characters whose name holds every word of `name`, exact full-name matches first. */
  async findByName(name: string, limit = 20): Promise<{ citizenId: string; name: string; stage: PlayerData['stage'] }[]> {
    const words = name.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
    if (!words.length || words.some((w) => w.length > 48)) return [];
    // charinfo is JSON text: narrow by the first word in SQL, then match properly here.
    const like = `%${words[0]!.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.db.selectFrom('sb_characters').select(['citizen_id', 'charinfo', 'stage'])
      .where('deleted_at', 'is', null).where(sql<boolean>`lower(charinfo) like ${like}`).limit(400).execute();
    const wanted = words.join(' ');
    const out: { citizenId: string; name: string; stage: PlayerData['stage']; exact: boolean }[] = [];
    for (const r of rows) {
      let info: CharInfo;
      try { info = JSON.parse(r.charinfo) as CharInfo; } catch { continue; }
      const full = `${info.firstName} ${info.lastName}`;
      const lower = full.toLowerCase();
      const parts = lower.split(/\s+/);
      if (!words.every((w) => parts.some((p) => p.startsWith(w)))) continue;
      out.push({ citizenId: r.citizen_id, name: full, stage: r.stage as PlayerData['stage'], exact: lower === wanted });
    }
    out.sort((a, b) => Number(b.exact) - Number(a.exact) || a.name.localeCompare(b.name));
    return out.slice(0, limit).map(({ exact: _exact, ...c }) => c);
  }

  /**
   * Changes the money of a character who isn't in play. The update only goes through if the money
   * column still holds what was read, so it can't clobber a save that slipped in between.
   */
  async adjustOfflineMoney(citizenId: string, account: string, delta: number): Promise<{ account: string; balance: number } | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await this.get(citizenId);
      if (!row) return null;
      const money = JSON.parse(row.money) as Record<string, number>;
      // Students don't have a vault yet: same rule as for players in play.
      const target = account === 'gringotts' && row.stage === 'student' && delta > 0 ? 'purse' : account;
      const balance = (money[target] ?? 0) + delta;
      if (balance < 0) return null;
      money[target] = balance;
      const r = await this.db.updateTable('sb_characters').set({ money: JSON.stringify(money), updated_at: now() })
        .where('citizen_id', '=', citizenId).where('money', '=', row.money).executeTakeFirst();
      if (Number(r.numUpdatedRows) > 0) return { account: target, balance };
    }
    return null;
  }

  /** A character as it is stored. */
  columns(d: PlayerData): CharacterColumns {
    return {
      charinfo: JSON.stringify(d.charinfo),
      stage: d.stage,
      school: JSON.stringify(d.school),
      job: JSON.stringify(d.job),
      gang: JSON.stringify(d.gang),
      money: JSON.stringify(d.money),
      items: JSON.stringify(d.items),
      metadata: JSON.stringify(d.metadata),
      appearance: d.appearance ? JSON.stringify(d.appearance) : null,
    };
  }
}
