import type { CharacterSummary, CharInfo, PlayerData } from '@spellbox/sdk';
import { sanitizeLook } from './appearance.js';
import type { CharactersTable, DB, Dialect, MoneyLogTable } from '../kernel/db.js';
import { Batcher } from '../kernel/batch.js';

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

  constructor(private readonly db: DB, private readonly dialect: Dialect) {
    this.saves = new Batcher((list) => this.writeSaves(list), { max: SAVE_CHUNK, parallel: 3 });
    this.moneyLog = new Batcher((rows) => this.writeMoneyLog(rows), { max: LOG_CHUNK, parallel: 1 });
  }

  /** What the save and money log queues have done so far (for the console). */
  stats() {
    return { saves: { ...this.saves.stats, pending: this.saves.pending }, moneyLog: { ...this.moneyLog.stats, pending: this.moneyLog.pending } };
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
    await this.db.updateTable('sb_characters').set({ ...this.columns(data), updated_at: now() }).where('citizen_id', '=', data.citizenId).execute();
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
    if (list.length === 1) { await one(this.db, list[0]!); return [undefined]; }
    // Same order every time, so two transactions can never wait on each other's rows.
    const order = list.map((s, i) => ({ s, i })).sort((a, b) => (a.s.citizenId < b.s.citizenId ? -1 : 1));
    try {
      await this.db.transaction().execute(async (trx) => { for (const { s } of order) await one(trx, s); });
      return list.map(() => undefined);
    } catch {
      // One bad row shouldn't sink everyone else's save: try them one at a time.
      const out: (Error | undefined)[] = [];
      for (const s of list) {
        try { await one(this.db, s); out.push(undefined); } catch (e) { out.push(e instanceof Error ? e : new Error(String(e))); }
      }
      return out;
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
    try {
      await this.db.insertInto('sb_money_log').values(rows).execute();
      return rows.map(() => undefined);
    } catch {
      const out: (Error | undefined)[] = [];
      for (const r of rows) {
        try { await this.db.insertInto('sb_money_log').values(r).execute(); out.push(undefined); } catch (e) { out.push(e instanceof Error ? e : new Error(String(e))); }
      }
      return out;
    }
  }

  async moneyHistory(citizenId: string, limit: number): Promise<{ account: string; delta: number; balance: number; reason: string; at: string }[]> {
    // Anything still queued belongs in the answer.
    await this.moneyLog.flush();
    const rows = await this.db.selectFrom('sb_money_log').selectAll().where('citizen_id', '=', citizenId)
      .orderBy('id', 'desc').limit(limit).execute();
    return rows.map((r) => ({ account: r.account, delta: Number(r.delta), balance: Number(r.balance), reason: r.reason, at: r.created_at }));
  }

  /** Who a citizen id belongs to, without loading them. */
  async lookup(citizenId: string): Promise<{ citizenId: string; name: string; stage: PlayerData['stage'] } | undefined> {
    const row = await this.get(citizenId);
    if (!row) return undefined;
    const info = JSON.parse(row.charinfo) as CharInfo;
    return { citizenId, name: `${info.firstName} ${info.lastName}`, stage: row.stage as PlayerData['stage'] };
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
