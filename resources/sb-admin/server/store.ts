import crypto from 'node:crypto';
import type { SpellBoxServerApi } from '@spellbox/sdk';

/*
 * Everything sb-admin remembers: one table of staff actions (bans, warns, kicks, notes, character
 * edits) and one of player reports. Bans are also kept in memory, because every join checks them.
 */

export type ActionKind = 'ban' | 'warn' | 'kick' | 'note' | 'edit';

export interface ActionRecord {
  id: number;
  /** What staff and players quote: B-7KQ2MX for a ban, W-... for a warn, K-... kick, N-... note, E-... a character edit. */
  ref: string;
  kind: ActionKind;
  /** The Spell-Box id it's about (null only for a ban on a PC nobody has signed in from). */
  accountId: string | null;
  targetName: string;
  citizenId: string | null;
  /** For bans: what else to turn away, like "arcane:<id>", "hwid:<id>", "ip:<addr>". */
  ids: string[];
  reason: string;
  authorId: string;
  authorName: string;
  createdAt: string;
  /** Bans only. Null is permanent. */
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  /** Warns: when the player clicked "I understand". */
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

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRef(prefix: string): string {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${out}`;
}

const json = (v: unknown, fallback: unknown) => { try { return typeof v === 'string' ? JSON.parse(v) : fallback; } catch { return fallback; } };

function toAction(r: Record<string, any>): ActionRecord {
  return {
    id: Number(r.id), ref: r.ref, kind: r.kind, accountId: r.account_id ?? null, targetName: r.target_name, citizenId: r.citizen_id ?? null,
    ids: json(r.ids, []) as string[], reason: r.reason, authorId: r.author_id, authorName: r.author_name, createdAt: r.created_at,
    expiresAt: r.expires_at ?? null, revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null, revokeReason: r.revoke_reason ?? null, ackedAt: r.acked_at ?? null,
  };
}

function toReport(r: Record<string, any>): ReportRecord {
  return {
    id: Number(r.id), ref: r.ref, reporterId: r.reporter_id, reporterName: r.reporter_name, targetId: r.target_id ?? null, targetName: r.target_name ?? null,
    message: r.message, status: r.status, handlerId: r.handler_id ?? null, handlerName: r.handler_name ?? null, note: r.note ?? null,
    createdAt: r.created_at, closedAt: r.closed_at ?? null,
  };
}

export interface HistoryQuery { kind?: ActionKind | 'all'; accountId?: string; search?: string; activeBans?: boolean; limit?: number; offset?: number }

export class AdminStore {
  private readonly db: any;
  /** Bans still in force, for the join check. */
  private bans: ActionRecord[] = [];

  constructor(sb: SpellBoxServerApi, private readonly clock: () => number) {
    this.db = sb.database.db;
  }

  static async migrate(sb: SpellBoxServerApi): Promise<void> {
    await sb.database.migrate('sb-admin', {
      '001_actions': {
        async up(d: any) {
          await d.schema.createTable('sb_admin_actions')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('account_id', 'varchar(16)')
            .addColumn('target_name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('citizen_id', 'varchar(32)')
            .addColumn('ids', 'text', (c: any) => c.notNull())
            .addColumn('reason', 'varchar(500)', (c: any) => c.notNull())
            .addColumn('author_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('author_name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('expires_at', 'varchar(32)')
            .addColumn('revoked_at', 'varchar(32)')
            .addColumn('revoked_by', 'varchar(80)')
            .addColumn('revoke_reason', 'varchar(500)')
            .addColumn('acked_at', 'varchar(32)')
            .execute();
          await d.schema.createIndex('sb_admin_actions_account').on('sb_admin_actions').column('account_id').execute();
          await d.schema.createIndex('sb_admin_actions_kind').on('sb_admin_actions').columns(['kind', 'created_at']).execute();
        },
      },
      '002_reports': {
        async up(d: any) {
          await d.schema.createTable('sb_admin_reports')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('reporter_id', 'varchar(16)', (c: any) => c.notNull())
            .addColumn('reporter_name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('target_id', 'varchar(16)')
            .addColumn('target_name', 'varchar(80)')
            .addColumn('message', 'varchar(1000)', (c: any) => c.notNull())
            .addColumn('status', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('handler_id', 'varchar(32)')
            .addColumn('handler_name', 'varchar(80)')
            .addColumn('note', 'varchar(500)')
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('closed_at', 'varchar(32)')
            .execute();
          await d.schema.createIndex('sb_admin_reports_status').on('sb_admin_reports').columns(['status', 'created_at']).execute();
        },
      },
    });
  }

  private now(): string { return new Date(this.clock()).toISOString(); }

  async load(): Promise<void> {
    const rows = await this.db.selectFrom('sb_admin_actions').selectAll().where('kind', '=', 'ban').where('revoked_at', 'is', null).execute();
    this.bans = rows.map(toAction).filter((b: ActionRecord) => this.inForce(b));
  }

  inForce(b: ActionRecord): boolean {
    return b.kind === 'ban' && !b.revokedAt && (!b.expiresAt || Date.parse(b.expiresAt) > this.clock());
  }

  /** The ban (if any) that matches any of these: a Spell-Box id or identifiers like "arcane:<id>". */
  findBan(accountId: string | null, ids: string[]): ActionRecord | undefined {
    this.bans = this.bans.filter((b) => this.inForce(b));
    const want = new Set(ids.filter(Boolean));
    return this.bans.find((b) => (accountId && b.accountId === accountId) || b.ids.some((i) => want.has(i)));
  }

  activeBans(): ActionRecord[] {
    this.bans = this.bans.filter((b) => this.inForce(b));
    return this.bans.map((b) => ({ ...b, ids: [...b.ids] }));
  }

  async add(a: Omit<ActionRecord, 'id' | 'ref' | 'createdAt' | 'revokedAt' | 'revokedBy' | 'revokeReason' | 'ackedAt'> & { ackedAt?: string | null }): Promise<ActionRecord> {
    const prefix = { ban: 'B', warn: 'W', kick: 'K', note: 'N', edit: 'E' }[a.kind];
    const row = {
      ref: newRef(prefix), kind: a.kind, account_id: a.accountId, target_name: a.targetName.slice(0, 80), citizen_id: a.citizenId,
      ids: JSON.stringify(a.ids.slice(0, 50)), reason: a.reason.slice(0, 500), author_id: a.authorId.slice(0, 32), author_name: a.authorName.slice(0, 80),
      created_at: this.now(), expires_at: a.expiresAt, revoked_at: null, revoked_by: null, revoke_reason: null, acked_at: a.ackedAt ?? null,
    };
    await this.db.insertInto('sb_admin_actions').values(row).execute();
    const saved = await this.byRef(row.ref);
    if (saved?.kind === 'ban' && this.inForce(saved)) this.bans.push(saved);
    return saved!;
  }

  async byRef(ref: string): Promise<ActionRecord | undefined> {
    const r = await this.db.selectFrom('sb_admin_actions').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toAction(r) : undefined;
  }

  /** Lifts a ban or takes back a warn. False if there's no such action or it's already revoked. */
  async revoke(ref: string, by: string, reason: string): Promise<ActionRecord | undefined> {
    const a = await this.byRef(ref);
    if (!a || a.revokedAt || (a.kind !== 'ban' && a.kind !== 'warn')) return undefined;
    await this.db.updateTable('sb_admin_actions').set({ revoked_at: this.now(), revoked_by: by.slice(0, 80), revoke_reason: reason.slice(0, 500) }).where('id', '=', a.id).execute();
    this.bans = this.bans.filter((b) => b.id !== a.id);
    return this.byRef(a.ref);
  }

  /** A banned player came back on another PC: remember it on the ban too. */
  async addBanIds(ban: ActionRecord, ids: string[]): Promise<void> {
    const merged = [...new Set([...ban.ids, ...ids.filter(Boolean)])].slice(0, 50);
    if (merged.length === ban.ids.length) return;
    await this.db.updateTable('sb_admin_actions').set({ ids: JSON.stringify(merged) }).where('id', '=', ban.id).execute();
    const live = this.bans.find((b) => b.id === ban.id);
    if (live) live.ids = merged;
  }

  async ack(ref: string, accountId: string): Promise<boolean> {
    const r = await this.db.updateTable('sb_admin_actions').set({ acked_at: this.now() })
      .where('ref', '=', ref).where('account_id', '=', accountId).where('kind', '=', 'warn').where('acked_at', 'is', null).executeTakeFirst();
    return Number(r?.numUpdatedRows ?? 0) > 0;
  }

  async unackedWarns(accountId: string): Promise<ActionRecord[]> {
    const rows = await this.db.selectFrom('sb_admin_actions').selectAll()
      .where('account_id', '=', accountId).where('kind', '=', 'warn').where('acked_at', 'is', null).where('revoked_at', 'is', null)
      .orderBy('id', 'asc').execute();
    return rows.map(toAction);
  }

  async history(q: HistoryQuery = {}): Promise<{ rows: ActionRecord[]; total: number }> {
    const limit = Math.max(1, Math.min(q.limit ?? 50, 200));
    const filter = (b: any) => {
      let x = b;
      if (q.kind && q.kind !== 'all') x = x.where('kind', '=', q.kind);
      if (q.accountId) x = x.where('account_id', '=', q.accountId);
      if (q.activeBans) {
        x = x.where('kind', '=', 'ban').where('revoked_at', 'is', null)
          .where((eb: any) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', this.now())]));
      }
      if (q.search) {
        const like = `%${q.search.trim().slice(0, 64).replace(/[%_\\]/g, '')}%`;
        x = x.where((eb: any) => eb.or([eb('target_name', 'like', like), eb('reason', 'like', like), eb('ref', 'like', like.toUpperCase()),
          eb('account_id', 'like', like.toUpperCase()), eb('author_name', 'like', like)]));
      }
      return x;
    };
    const rows = await filter(this.db.selectFrom('sb_admin_actions').selectAll()).orderBy('id', 'desc').limit(limit).offset(Math.max(0, q.offset ?? 0)).execute();
    const count = await filter(this.db.selectFrom('sb_admin_actions').select((eb: any) => eb.fn.countAll().as('n'))).executeTakeFirst();
    return { rows: rows.map(toAction), total: Number(count?.n ?? 0) };
  }

  /** How many of each kind an account has (revoked ones left out). */
  async counts(accountId: string): Promise<Record<ActionKind, number>> {
    const rows = await this.db.selectFrom('sb_admin_actions').select(['kind']).where('account_id', '=', accountId).where('revoked_at', 'is', null).execute();
    const out: Record<ActionKind, number> = { ban: 0, warn: 0, kick: 0, note: 0, edit: 0 };
    for (const r of rows) out[r.kind as ActionKind] = (out[r.kind as ActionKind] ?? 0) + 1;
    return out;
  }

  /* ---------------- reports ---------------- */

  async addReport(r: { reporterId: string; reporterName: string; targetId: string | null; targetName: string | null; message: string }): Promise<ReportRecord> {
    const row = {
      ref: newRef('R'), reporter_id: r.reporterId, reporter_name: r.reporterName.slice(0, 80), target_id: r.targetId, target_name: r.targetName?.slice(0, 80) ?? null,
      message: r.message.slice(0, 1000), status: 'open', handler_id: null, handler_name: null, note: null, created_at: this.now(), closed_at: null,
    };
    await this.db.insertInto('sb_admin_reports').values(row).execute();
    return (await this.report(row.ref))!;
  }

  async report(ref: string): Promise<ReportRecord | undefined> {
    const r = await this.db.selectFrom('sb_admin_reports').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toReport(r) : undefined;
  }

  async reports(status: 'open' | 'all' = 'open', limit = 100): Promise<ReportRecord[]> {
    let q = this.db.selectFrom('sb_admin_reports').selectAll();
    if (status === 'open') q = q.where('status', '!=', 'closed');
    const rows = await q.orderBy('id', 'desc').limit(Math.min(limit, 200)).execute();
    return rows.map(toReport);
  }

  async openReportCount(): Promise<number> {
    const r = await this.db.selectFrom('sb_admin_reports').select((eb: any) => eb.fn.countAll().as('n')).where('status', '!=', 'closed').executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  async updateReport(ref: string, change: { status: 'claimed' | 'closed' | 'open'; handlerId: string; handlerName: string; note?: string }): Promise<ReportRecord | undefined> {
    const r = await this.report(ref);
    if (!r) return undefined;
    await this.db.updateTable('sb_admin_reports').set({
      status: change.status, handler_id: change.handlerId.slice(0, 32), handler_name: change.handlerName.slice(0, 80),
      note: change.note !== undefined ? change.note.slice(0, 500) : r.note, closed_at: change.status === 'closed' ? this.now() : null,
    }).where('id', '=', r.id).execute();
    return this.report(ref);
  }
}
