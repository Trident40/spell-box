import type { CharacterSummary, CharInfo, PlayerData } from '@spellbox/sdk';
import { sanitizeLook } from './appearance.js';
import type { CharactersTable, DB, Dialect } from '../kernel/db.js';

const now = () => new Date().toISOString();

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
  constructor(private readonly db: DB, private readonly dialect: Dialect) {}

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

  async save(data: PlayerData): Promise<void> {
    await this.db.updateTable('sb_characters').set({ ...this.columns(data), updated_at: now() }).where('citizen_id', '=', data.citizenId).execute();
  }

  async softDelete(accountId: string, citizenId: string): Promise<boolean> {
    const r = await this.db.updateTable('sb_characters').set({ deleted_at: now() })
      .where('citizen_id', '=', citizenId).where('account_id', '=', accountId).where('deleted_at', 'is', null).executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  }

  logMoney(citizenId: string, account: string, delta: number, balance: number, reason: string): Promise<unknown> {
    return this.db.insertInto('sb_money_log').values({ citizen_id: citizenId, account, delta, balance, reason: reason.slice(0, 255), created_at: now() }).execute();
  }

  async moneyHistory(citizenId: string, limit: number): Promise<{ account: string; delta: number; balance: number; reason: string; at: string }[]> {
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

  private columns(d: PlayerData) {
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
