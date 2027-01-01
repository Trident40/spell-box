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
  /** Bans: what staff wrote down about an appeal (staff only, the player never sees it). */
  appealNote: string | null;
}

/** One line of the audit log: who did what, kept in the database. */
export interface AuditRecord {
  id: number;
  at: string;
  byId: string;
  by: string;
  via: 'game' | 'web' | 'console';
  /** The action's short name ("kicked", "roleGive"): screens show it in the reader's language. */
  code: string | null;
  /** The same in English, for the server log and anything that reads the feed. */
  action: string;
  target: string | null;
  detail: string;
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
    expiresAt: r.expires_at ?? null, revokedAt: r.revoked_at ?? null, revokedBy: r.revoked_by ?? null, revokeReason: r.revoke_reason ?? null, ackedAt: r.acked_at ?? null, appealNote: r.appeal_note ?? null,
  };
}

function toReport(r: Record<string, any>): ReportRecord {
  return {
    id: Number(r.id), ref: r.ref, reporterId: r.reporter_id, reporterName: r.reporter_name, targetId: r.target_id ?? null, targetName: r.target_name ?? null,
    message: r.message, status: r.status, handlerId: r.handler_id ?? null, handlerName: r.handler_name ?? null, note: r.note ?? null,
    createdAt: r.created_at, closedAt: r.closed_at ?? null,
  };
}

const toAudit = (r: Record<string, any>): AuditRecord => ({
  id: Number(r.id), at: r.at, byId: r.by_id, by: r.by_name, via: r.via, code: r.code ?? null, action: r.action, target: r.target ?? null, detail: r.detail ?? '',
});

/** What staff typed in a search box, as a LIKE pattern (their own % and _ don't count). */
const likeOf = (text: string) => `%${text.trim().slice(0, 64).replace(/[%_\\]/g, '')}%`;

export interface HistoryQuery { kind?: ActionKind | 'all'; accountId?: string; search?: string; activeBans?: boolean; limit?: number; offset?: number }

export class AdminStore {
  private readonly db: any;
  /**
   * Bans still in force, for the join check. Kept by id with two lookups beside them (account and
   * identifier), so a join costs a couple of map reads however many bans the server has collected.
   */
  private bans = new Map<number, ActionRecord>();
  private bansByAccount = new Map<string, Set<number>>();
  private bansByIdent = new Map<string, Set<number>>();
  /** Open + taken reports: the menu asks every few seconds, the table only changes through here. */
  private openReports: ReportRecord[] | null = null;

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
      // Everything staff do, kept across restarts (the Log tab reads it back, searchable).
      '003_audit': {
        async up(d: any) {
          await d.schema.createTable('sb_admin_audit')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('by_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('by_name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('via', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('code', 'varchar(40)')
            .addColumn('action', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('target', 'varchar(120)')
            .addColumn('detail', 'varchar(500)', (c: any) => c.notNull())
            .execute();
          await d.schema.createIndex('sb_admin_audit_at').on('sb_admin_audit').column('at').execute();
        },
      },
      '004_ban_appeal': {
        async up(d: any) {
          await d.schema.alterTable('sb_admin_actions').addColumn('appeal_note', 'varchar(500)').execute();
        },
      },
      // The game's doors and area locks staff hold open or shut for everyone (/door).
      '005_doors': {
        async up(d: any) {
          await d.schema.createTable('sb_admin_doors')
            .addColumn('selector', 'varchar(190)', (c: any) => c.primaryKey())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('name', 'varchar(120)', (c: any) => c.notNull())
            .addColumn('unlocked', 'integer', (c: any) => c.notNull())
            .addColumn('by_name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
            .execute();
        },
      },
    });
  }

  private now(): string { return new Date(this.clock()).toISOString(); }

  async load(): Promise<void> {
    const rows = await this.db.selectFrom('sb_admin_actions').selectAll().where('kind', '=', 'ban').where('revoked_at', 'is', null)
      .where((eb: any) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', this.now())])).execute();
    this.bans.clear(); this.bansByAccount.clear(); this.bansByIdent.clear();
    for (const r of rows) { const b = toAction(r); if (this.inForce(b)) this.index(b); }
  }

  private static link(map: Map<string, Set<number>>, key: string, id: number) {
    let set = map.get(key);
    if (!set) map.set(key, (set = new Set()));
    set.add(id);
  }

  private static unlink(map: Map<string, Set<number>>, key: string, id: number) {
    const set = map.get(key);
    if (!set) return;
    set.delete(id);
    if (!set.size) map.delete(key);
  }

  private index(b: ActionRecord) {
    this.bans.set(b.id, b);
    if (b.accountId) AdminStore.link(this.bansByAccount, b.accountId, b.id);
    for (const i of b.ids) AdminStore.link(this.bansByIdent, i, b.id);
  }

  private drop(id: number) {
    const b = this.bans.get(id);
    if (!b) return;
    this.bans.delete(id);
    if (b.accountId) AdminStore.unlink(this.bansByAccount, b.accountId, id);
    for (const i of b.ids) AdminStore.unlink(this.bansByIdent, i, id);
  }

  /** The live ban with this id, if it's still in force (an expired one is let go on the way). */
  private live(id: number): ActionRecord | undefined {
    const b = this.bans.get(id);
    if (b && !this.inForce(b)) { this.drop(id); return undefined; }
    return b;
  }

  inForce(b: ActionRecord): boolean {
    return b.kind === 'ban' && !b.revokedAt && (!b.expiresAt || Date.parse(b.expiresAt) > this.clock());
  }

  /** The ban (if any) that matches any of these: a Spell-Box id or identifiers like "arcane:<id>". */
  findBan(accountId: string | null, ids: string[]): ActionRecord | undefined {
    // Oldest ban first, the same answer the old list scan gave when two bans match.
    let best: ActionRecord | undefined;
    const consider = (set: Set<number> | undefined) => {
      if (!set) return;
      for (const id of [...set]) {
        const b = this.live(id);
        if (b && (!best || b.id < best.id)) best = b;
      }
    };
    if (accountId) consider(this.bansByAccount.get(accountId));
    for (const i of ids) if (i) consider(this.bansByIdent.get(i));
    return best;
  }

  /** Does this one ban cover a player with this account and these identifiers? */
  covers(ban: ActionRecord, accountId: string | null, ids: string[]): boolean {
    if (!this.live(ban.id)) return false;
    return (!!accountId && ban.accountId === accountId) || ids.some((i) => !!i && ban.ids.includes(i));
  }

  activeBans(): ActionRecord[] {
    for (const id of [...this.bans.keys()]) this.live(id);
    return [...this.bans.values()].sort((a, b) => a.id - b.id).map((b) => ({ ...b, ids: [...b.ids] }));
  }

  async add(a: Omit<ActionRecord, 'id' | 'ref' | 'createdAt' | 'revokedAt' | 'revokedBy' | 'revokeReason' | 'ackedAt' | 'appealNote'> & { ackedAt?: string | null; appealNote?: string | null }): Promise<ActionRecord> {
    const prefix = { ban: 'B', warn: 'W', kick: 'K', note: 'N', edit: 'E' }[a.kind];
    const row = {
      ref: newRef(prefix), kind: a.kind, account_id: a.accountId, target_name: a.targetName.slice(0, 80), citizen_id: a.citizenId,
      ids: JSON.stringify(a.ids.slice(0, 50)), reason: a.reason.slice(0, 500), author_id: a.authorId.slice(0, 32), author_name: a.authorName.slice(0, 80),
      created_at: this.now(), expires_at: a.expiresAt, revoked_at: null, revoked_by: null, revoke_reason: null, acked_at: a.ackedAt ?? null,
    };
    const res = await this.db.insertInto('sb_admin_actions').values(row).executeTakeFirst();
    // The new row's id comes back with the insert on MySQL and SQLite; only read it back if it didn't.
    const id = Number(res?.insertId ?? NaN);
    const saved = Number.isFinite(id) && id > 0 ? toAction({ ...row, id }) : (await this.byRef(row.ref))!;
    if (saved.kind === 'ban' && this.inForce(saved)) this.index(saved);
    return saved;
  }

  async byRef(ref: string): Promise<ActionRecord | undefined> {
    const r = await this.db.selectFrom('sb_admin_actions').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toAction(r) : undefined;
  }

  /** Lifts a ban, takes back a warn or strikes a note. Undefined if there's no such action or it's already revoked. */
  async revoke(ref: string, by: string, reason: string, kinds: ActionKind[] = ['ban', 'warn']): Promise<ActionRecord | undefined> {
    const a = await this.byRef(ref);
    if (!a || a.revokedAt || !kinds.includes(a.kind)) return undefined;
    const change = { revoked_at: this.now(), revoked_by: by.slice(0, 80), revoke_reason: reason.slice(0, 500) };
    // "revoked_at is null" too, so two staff lifting the same ban at once can't both win.
    const r = await this.db.updateTable('sb_admin_actions').set(change).where('id', '=', a.id).where('revoked_at', 'is', null).executeTakeFirst();
    if (r && r.numUpdatedRows !== undefined && Number(r.numUpdatedRows) === 0) return undefined;
    this.drop(a.id);
    return { ...a, revokedAt: change.revoked_at, revokedBy: change.revoked_by, revokeReason: change.revoke_reason };
  }

  /**
   * Changes when a ban ends (null for never, undefined to leave it) and/or its appeal note. The
   * ban keeps its id and history; one that now ends in the past simply stops being in force.
   */
  async editBan(ref: string, change: { expiresAt?: string | null; appealNote?: string }): Promise<ActionRecord | undefined> {
    const a = await this.byRef(ref);
    if (!a || a.kind !== 'ban' || a.revokedAt) return undefined;
    const set: Record<string, unknown> = {};
    if (change.expiresAt !== undefined) set.expires_at = change.expiresAt;
    if (change.appealNote !== undefined) set.appeal_note = change.appealNote.slice(0, 500) || null;
    if (!Object.keys(set).length) return a;
    await this.db.updateTable('sb_admin_actions').set(set).where('id', '=', a.id).where('revoked_at', 'is', null).execute();
    const next: ActionRecord = {
      ...a,
      ...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
      ...(change.appealNote !== undefined ? { appealNote: change.appealNote.slice(0, 500) || null } : {}),
    };
    this.drop(a.id);
    if (this.inForce(next)) this.index(next);
    return next;
  }

  /** A banned player came back on another PC: remember it on the ban too. */
  async addBanIds(ban: ActionRecord, ids: string[]): Promise<void> {
    const merged = [...new Set([...ban.ids, ...ids.filter(Boolean)])].slice(0, 50);
    if (merged.length === ban.ids.length) return;
    await this.db.updateTable('sb_admin_actions').set({ ids: JSON.stringify(merged) }).where('id', '=', ban.id).execute();
    const live = this.bans.get(ban.id);
    if (live) {
      for (const i of live.ids) AdminStore.unlink(this.bansByIdent, i, live.id);
      live.ids = merged;
      for (const i of merged) AdminStore.link(this.bansByIdent, i, live.id);
    }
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
        const like = likeOf(q.search);
        x = x.where((eb: any) => eb.or([eb('target_name', 'like', like), eb('reason', 'like', like), eb('ref', 'like', like.toUpperCase()),
          eb('account_id', 'like', like.toUpperCase()), eb('author_name', 'like', like)]));
      }
      return x;
    };
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
    const rows = (await filter(this.db.selectFrom('sb_admin_actions').selectAll()).orderBy('id', 'desc').limit(limit).offset(offset).execute()).map(toAction);
    // A first page that isn't full already says how many there are: no need to count them again.
    if (offset === 0 && rows.length < limit) return { rows, total: rows.length };
    const count = await filter(this.db.selectFrom('sb_admin_actions').select((eb: any) => eb.fn.countAll().as('n'))).executeTakeFirst();
    return { rows, total: Number(count?.n ?? 0) };
  }

  /** How many of each kind an account has (revoked ones left out). */
  async counts(accountId: string): Promise<Record<ActionKind, number>> {
    const rows = await this.db.selectFrom('sb_admin_actions').select((eb: any) => ['kind', eb.fn.countAll().as('n')])
      .where('account_id', '=', accountId).where('revoked_at', 'is', null).groupBy('kind').execute();
    const out: Record<ActionKind, number> = { ban: 0, warn: 0, kick: 0, note: 0, edit: 0 };
    for (const r of rows) out[r.kind as ActionKind] = (out[r.kind as ActionKind] ?? 0) + Number(r.n);
    return out;
  }

  /* ---------------- reports ---------------- */

  async addReport(r: { reporterId: string; reporterName: string; targetId: string | null; targetName: string | null; message: string }): Promise<ReportRecord> {
    const row = {
      ref: newRef('R'), reporter_id: r.reporterId, reporter_name: r.reporterName.slice(0, 80), target_id: r.targetId, target_name: r.targetName?.slice(0, 80) ?? null,
      message: r.message.slice(0, 1000), status: 'open', handler_id: null, handler_name: null, note: null, created_at: this.now(), closed_at: null,
    };
    const res = await this.db.insertInto('sb_admin_reports').values(row).executeTakeFirst();
    this.openReports = null;
    const id = Number(res?.insertId ?? NaN);
    return Number.isFinite(id) && id > 0 ? toReport({ ...row, id }) : (await this.report(row.ref))!;
  }

  async report(ref: string): Promise<ReportRecord | undefined> {
    const r = await this.db.selectFrom('sb_admin_reports').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toReport(r) : undefined;
  }

  async reports(status: 'open' | 'all' = 'open', limit = 100): Promise<ReportRecord[]> {
    const max = Math.max(1, Math.min(limit, 200));
    if (status === 'open') return (await this.open()).slice(0, max).map((r) => ({ ...r }));
    const rows = await this.db.selectFrom('sb_admin_reports').selectAll().orderBy('id', 'desc').limit(max).execute();
    return rows.map(toReport);
  }

  /** Reports nobody has closed yet, newest first. Read once, then kept until one changes. */
  private async open(): Promise<ReportRecord[]> {
    if (this.openReports) return this.openReports;
    // "in" rather than "!=" so the (status, created_at) index does the work.
    const rows = await this.db.selectFrom('sb_admin_reports').selectAll().where('status', 'in', ['open', 'claimed']).orderBy('id', 'desc').limit(200).execute();
    this.openReports = rows.map(toReport);
    return this.openReports!;
  }

  async openReportCount(): Promise<number> {
    const open = await this.open();
    if (open.length < 200) return open.length;
    const r = await this.db.selectFrom('sb_admin_reports').select((eb: any) => eb.fn.countAll().as('n')).where('status', 'in', ['open', 'claimed']).executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  /** The newest few reports nobody has closed, for the menu's front page. */
  async latestOpenReports(n = 3): Promise<ReportRecord[]> {
    return (await this.open()).slice(0, Math.max(0, n)).map((r) => ({ ...r }));
  }

  async updateReport(ref: string, change: { status: 'claimed' | 'closed' | 'open'; handlerId: string; handlerName: string; note?: string }): Promise<ReportRecord | undefined> {
    const r = await this.report(ref);
    if (!r) return undefined;
    await this.db.updateTable('sb_admin_reports').set({
      status: change.status, handler_id: change.handlerId.slice(0, 32), handler_name: change.handlerName.slice(0, 80),
      note: change.note !== undefined ? change.note.slice(0, 500) : r.note, closed_at: change.status === 'closed' ? this.now() : null,
    }).where('id', '=', r.id).execute();
    this.openReports = null;
    return this.report(ref);
  }

  /* ---------------- the audit log ---------------- */

  async addAudit(a: Omit<AuditRecord, 'id'>): Promise<number> {
    const res = await this.db.insertInto('sb_admin_audit').values({
      at: a.at, by_id: a.byId.slice(0, 32), by_name: a.by.slice(0, 80), via: a.via, code: a.code?.slice(0, 40) ?? null,
      action: a.action.slice(0, 80), target: a.target?.slice(0, 120) ?? null, detail: a.detail.slice(0, 500),
    }).executeTakeFirst();
    return Number(res?.insertId ?? 0) || 0;
  }

  /** The audit log, newest first. `search` looks in who, what, whom and the detail. */
  async audit(q: { search?: string; via?: string; offset?: number; limit?: number } = {}): Promise<{ rows: AuditRecord[]; total: number }> {
    const limit = Math.max(1, Math.min(q.limit ?? 50, 200));
    const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
    const filter = (b: any) => {
      let x = b;
      if (q.via === 'game' || q.via === 'web' || q.via === 'console') x = x.where('via', '=', q.via);
      if (q.search?.trim()) {
        const like = likeOf(q.search);
        x = x.where((eb: any) => eb.or([eb('by_name', 'like', like), eb('action', 'like', like), eb('target', 'like', like), eb('detail', 'like', like), eb('by_id', 'like', like.toUpperCase())]));
      }
      return x;
    };
    const rows = (await filter(this.db.selectFrom('sb_admin_audit').selectAll()).orderBy('id', 'desc').limit(limit).offset(offset).execute()).map(toAudit);
    if (offset === 0 && rows.length < limit) return { rows, total: rows.length };
    const count = await filter(this.db.selectFrom('sb_admin_audit').select((eb: any) => eb.fn.countAll().as('n'))).executeTakeFirst();
    return { rows, total: Number(count?.n ?? 0) };
  }

  /** Forgets audit lines older than this. Returns how many went. */
  async pruneAudit(before: string): Promise<number> {
    const r = await this.db.deleteFrom('sb_admin_audit').where('at', '<', before).executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0);
  }
}
