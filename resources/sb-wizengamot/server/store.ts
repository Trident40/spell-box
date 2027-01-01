import crypto from 'node:crypto';
import type { CourtCase, CourtEntry, CourtExhibit, CourtParty, CourtStage, CourtVerdict, SpellBoxServerApi } from '@spellbox/sdk';
import type { Point } from './config.js';

/*
 * What the Wizengamot keeps on file: the cases, what was put before the court in each, the court
 * record, and where staff set the courtrooms up. A hearing in progress lives in memory; if the
 * server stops mid-hearing the case simply goes back on the list.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRef(prefix: string): string {
  let out = '';
  for (const b of crypto.randomBytes(6)) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${out}`;
}

const list = (v: unknown): string[] => { try { const a = typeof v === 'string' ? JSON.parse(v) : []; return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
const bag = (v: unknown): Record<string, string | number> => { try { const o = typeof v === 'string' ? JSON.parse(v) : null; return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const party = (id: unknown, name: unknown): CourtParty | null => (id ? { citizenId: String(id), name: String(name ?? '') } : null);

export interface CourtPlace {
  room: string;
  point: Point;
  /** The courtroom's name. Only the bench's one is shown. */
  label: string;
  position: { x: number; y: number; z: number };
  area: string | null;
}

const toCase = (r: Record<string, any>): CourtCase => ({
  ref: r.ref, kind: r.kind === 'appeal' ? 'appeal' : 'trial', citizenId: r.citizen_id, accused: r.accused, charges: list(r.charges), summary: r.summary ?? '',
  filedBy: r.filed_by, filedByCitizenId: r.filed_by_citizen ?? null, sourceCaseRef: r.source_case ?? null,
  prosecutor: party(r.prosecutor_citizen, r.prosecutor_name), defender: party(r.defender_citizen, r.defender_name), judge: r.judge ?? null,
  plea: r.plea === 'guilty' || r.plea === 'not_guilty' ? r.plea : null,
  status: r.status === 'session' || r.status === 'closed' ? r.status : 'filed', stage: (r.stage ?? null) as CourtStage | null, room: r.room ?? null,
  hearingAt: r.hearing_at ?? null, summonedAt: r.summoned_at ?? null, verdict: (r.verdict ?? null) as CourtVerdict | null, convicted: list(r.convicted),
  sentence: r.sentence_outcome ? { outcome: r.sentence_outcome, fine: Number(r.sentence_fine ?? 0), minutes: Number(r.sentence_minutes ?? 0) } : null,
  aurorCaseRef: r.auror_case ?? null, judgment: r.judgment ?? '', createdAt: r.created_at, closedAt: r.closed_at ?? null,
});

const toExhibit = (r: Record<string, any>): CourtExhibit => ({
  ref: r.ref, caseRef: r.case_ref, side: r.side === 'defence' ? 'defence' : 'prosecution', title: r.title, body: r.body ?? '', lockerRef: r.locker_ref ?? null,
  addedBy: r.added_by, at: r.at, ruling: r.ruling === 'admitted' || r.ruling === 'struck' ? r.ruling : null,
});

/** The columns a change can touch, by the name the rest of the code uses. */
export interface CasePatch {
  prosecutor?: CourtParty | null; defender?: CourtParty | null; judge?: string | null; plea?: 'guilty' | 'not_guilty' | null;
  status?: CourtCase['status']; stage?: CourtStage | null; room?: string | null; hearingAt?: string | null; summonedAt?: string | null;
  verdict?: CourtVerdict | null; convicted?: string[]; sentence?: CourtCase['sentence']; aurorCaseRef?: string | null; judgment?: string; closedAt?: string | null;
}

export class CourtStore {
  private readonly db: any;
  constructor(sb: SpellBoxServerApi, private readonly clock: () => number) { this.db = sb.database.db; }
  now() { return new Date(this.clock()).toISOString(); }

  static async migrate(sb: SpellBoxServerApi): Promise<void> {
    await sb.database.migrate('sb-wizengamot', {
      '001_cases': {
        async up(d: any) {
          await d.schema.createTable('sb_wizengamot_cases')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('accused', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('charges', 'text', (c: any) => c.notNull())
            .addColumn('summary', 'varchar(1000)', (c: any) => c.notNull())
            .addColumn('filed_by', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('filed_by_citizen', 'varchar(32)')
            .addColumn('source_case', 'varchar(16)')
            .addColumn('prosecutor_citizen', 'varchar(32)')
            .addColumn('prosecutor_name', 'varchar(80)')
            .addColumn('defender_citizen', 'varchar(32)')
            .addColumn('defender_name', 'varchar(80)')
            .addColumn('judge', 'varchar(80)')
            .addColumn('plea', 'varchar(12)')
            .addColumn('status', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('stage', 'varchar(16)')
            .addColumn('room', 'varchar(40)')
            .addColumn('hearing_at', 'varchar(32)')
            .addColumn('summoned_at', 'varchar(32)')
            .addColumn('verdict', 'varchar(12)')
            .addColumn('convicted', 'text', (c: any) => c.notNull())
            .addColumn('sentence_outcome', 'varchar(12)')
            .addColumn('sentence_fine', 'bigint')
            .addColumn('sentence_minutes', 'integer')
            .addColumn('auror_case', 'varchar(16)')
            .addColumn('judgment', 'varchar(1000)', (c: any) => c.notNull())
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('closed_at', 'varchar(32)')
            .execute();
          await d.schema.createIndex('sb_wizengamot_cases_citizen').on('sb_wizengamot_cases').columns(['citizen_id', 'id']).execute();
          await d.schema.createIndex('sb_wizengamot_cases_status').on('sb_wizengamot_cases').columns(['status', 'id']).execute();
        },
      },
      '002_exhibits': {
        async up(d: any) {
          await d.schema.createTable('sb_wizengamot_exhibits')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('case_ref', 'varchar(16)', (c: any) => c.notNull())
            .addColumn('side', 'varchar(12)', (c: any) => c.notNull())
            .addColumn('title', 'varchar(120)', (c: any) => c.notNull())
            .addColumn('body', 'varchar(1000)', (c: any) => c.notNull())
            .addColumn('locker_ref', 'varchar(16)')
            .addColumn('added_by', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('ruling', 'varchar(10)')
            .execute();
          await d.schema.createIndex('sb_wizengamot_exhibits_case').on('sb_wizengamot_exhibits').columns(['case_ref', 'id']).execute();
        },
      },
      '003_record': {
        async up(d: any) {
          await d.schema.createTable('sb_wizengamot_record')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('case_ref', 'varchar(16)', (c: any) => c.notNull())
            .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('speaker', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('kind', 'varchar(24)', (c: any) => c.notNull())
            .addColumn('body', 'varchar(600)', (c: any) => c.notNull())
            .addColumn('vars', 'varchar(600)', (c: any) => c.notNull())
            .execute();
          await d.schema.createIndex('sb_wizengamot_record_case').on('sb_wizengamot_record').columns(['case_ref', 'id']).execute();
        },
      },
      '004_places': {
        async up(d: any) {
          await d.schema.createTable('sb_wizengamot_places')
            .addColumn('name', 'varchar(64)', (c: any) => c.primaryKey())
            .addColumn('room', 'varchar(40)', (c: any) => c.notNull())
            .addColumn('point', 'varchar(16)', (c: any) => c.notNull())
            .addColumn('label', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('x', 'double precision', (c: any) => c.notNull())
            .addColumn('y', 'double precision', (c: any) => c.notNull())
            .addColumn('z', 'double precision', (c: any) => c.notNull())
            .addColumn('area', 'varchar(80)')
            .execute();
        },
      },
      '005_decisions': {
        async up(d: any) {
          await d.schema.alterTable('sb_wizengamot_cases').addColumn('audit', 'text').execute();
          await d.schema.alterTable('sb_wizengamot_cases').addColumn('fee', 'text').execute();
          // Preserve historical judgments. A decided appeal takes precedence over a pending one.
          const rows = await d.selectFrom('sb_wizengamot_cases').selectAll().where('kind', '=', 'appeal').orderBy('id').execute();
          const seen = new Map<string, string>();
          for (const row of rows.sort((a: any, b: any) => Number(b.status === 'closed') - Number(a.status === 'closed'))) {
            const source = row.source_case?.trim().toUpperCase();
            if (!source) continue;
            const original = seen.get(source);
            if (!original) seen.set(source, row.ref);
            const changes = original ? {
              source_case: null, audit: JSON.stringify({ duplicate: source, original, reviewFee: true }),
              ...(row.status === 'closed' ? {} : { status: 'closed', stage: null, verdict: 'dismissed', closed_at: new Date().toISOString(), judgment: 'Duplicate of ' + original }),
            } : { source_case: source };
            await d.updateTable('sb_wizengamot_cases').set(changes).where('id', '=', row.id).execute();
          }
          await d.schema.createIndex('sb_wizengamot_source').unique().on('sb_wizengamot_cases').column('source_case').execute();
        },
      },
    });
  }

  async reviews() {
    return this.db.selectFrom('sb_wizengamot_cases').select(['ref', 'audit', 'fee'])
      .where((eb: any) => eb.or([eb('status', 'in', ['pending', 'review']), eb('audit', 'like', '%"reviewFee":true%'), eb('audit', 'like', '%"failed":true%'), eb('audit', 'like', '%"pending":"aid %')])).execute();
  }

  async transition(ref: string, from: string, status: string, audit: unknown) {
    const result = await this.db.updateTable('sb_wizengamot_cases').set({ status, audit: JSON.stringify(audit) })
      .where('ref', '=', ref).where('status', '=', from).executeTakeFirst();
    if (!Number(result.numUpdatedRows)) throw new Error('Court transition rejected: ' + ref);
  }

  async cancelFee(ref: string) {
    await this.db.deleteFrom('sb_wizengamot_cases').where('ref', '=', ref).where('status', '=', 'pending').execute();
  }

  /* ---------------- cases ---------------- */

  async addCase(c: { kind: CourtCase['kind']; citizenId: string; accused: string; charges: string[]; summary: string; filedBy: string; filedByCitizenId: string | null; sourceCaseRef: string | null }, ref = newRef('T'), fee?: unknown): Promise<CourtCase> {
    await this.db.insertInto('sb_wizengamot_cases').values({
      ref, kind: c.kind, citizen_id: c.citizenId, accused: c.accused.slice(0, 80), charges: JSON.stringify(c.charges.slice(0, 30)), summary: c.summary.slice(0, 1000),
      filed_by: c.filedBy.slice(0, 80), filed_by_citizen: c.filedByCitizenId, source_case: c.sourceCaseRef?.trim().toUpperCase() ?? null, status: fee ? 'pending' : 'filed', fee: fee ? JSON.stringify(fee) : null, convicted: '[]', judgment: '', created_at: this.now(),
    }).execute();
    return (await this.caseByRef(ref, true))!;
  }

  async caseByRef(ref: string, internal = false): Promise<CourtCase | undefined> {
    const r = await this.db.selectFrom('sb_wizengamot_cases').selectAll().where('ref', '=', String(ref ?? '').trim().toUpperCase()).executeTakeFirst();
    return r && (internal || !['pending', 'review'].includes(r.status)) ? toCase(r) : undefined;
  }

  /** Everything not closed, oldest first: that's the order the court hears them in. */
  async open(limit = 200): Promise<CourtCase[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_cases').selectAll().where('status', 'in', ['session', 'filed']).orderBy('id', 'asc').limit(limit).execute();
    return rows.map(toCase);
  }

  async closed(limit = 40): Promise<CourtCase[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_cases').selectAll().where('status', '=', 'closed').orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toCase);
  }

  async casesFor(citizenId: string, limit = 50): Promise<CourtCase[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_cases').selectAll().where('citizen_id', '=', citizenId).where('status', 'not in', ['pending', 'review']).orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toCase);
  }

  /** The appeal already lodged against an sb-auror case, if there is one (a case is only appealed once). */
  async appealOf(sourceCaseRef: string): Promise<CourtCase | undefined> {
    const r = await this.db.selectFrom('sb_wizengamot_cases').selectAll().where('source_case', '=', sourceCaseRef).executeTakeFirst();
    return r ? toCase(r) : undefined;
  }

  /** Changes a case that `from` says is still where the caller thinks it is. Undefined when someone got there first. */
  async patch(ref: string, p: CasePatch, from?: CourtCase['status'] | 'review'): Promise<CourtCase | undefined> {
    const set: Record<string, unknown> = {};
    if ('prosecutor' in p) { set.prosecutor_citizen = p.prosecutor?.citizenId ?? null; set.prosecutor_name = p.prosecutor?.name.slice(0, 80) ?? null; }
    if ('defender' in p) { set.defender_citizen = p.defender?.citizenId ?? null; set.defender_name = p.defender?.name.slice(0, 80) ?? null; }
    if ('judge' in p) set.judge = p.judge?.slice(0, 80) ?? null;
    if ('plea' in p) set.plea = p.plea ?? null;
    if ('status' in p) set.status = p.status;
    if ('stage' in p) set.stage = p.stage ?? null;
    if ('room' in p) set.room = p.room ?? null;
    if ('hearingAt' in p) set.hearing_at = p.hearingAt ?? null;
    if ('summonedAt' in p) set.summoned_at = p.summonedAt ?? null;
    if ('verdict' in p) set.verdict = p.verdict ?? null;
    if ('convicted' in p) set.convicted = JSON.stringify(p.convicted ?? []);
    if ('sentence' in p) { set.sentence_outcome = p.sentence?.outcome ?? null; set.sentence_fine = p.sentence?.fine ?? null; set.sentence_minutes = p.sentence?.minutes ?? null; }
    if ('aurorCaseRef' in p) set.auror_case = p.aurorCaseRef ?? null;
    if ('judgment' in p) set.judgment = (p.judgment ?? '').slice(0, 1000);
    if ('closedAt' in p) set.closed_at = p.closedAt ?? null;
    const key = String(ref ?? '').trim().toUpperCase();
    let q = this.db.updateTable('sb_wizengamot_cases').set(set).where('ref', '=', key);
    if (from) q = q.where('status', '=', from);
    else q = q.where('status', 'in', ['filed', 'session']);
    const r = await q.executeTakeFirst();
    if (from && Number(r?.numUpdatedRows ?? 0) < 1) return undefined;
    return this.caseByRef(key);
  }

  /** The server stopped mid-hearing: those cases go back on the list. Returns how many. */
  async resetSessions(): Promise<number> {
    const r = await this.db.updateTable('sb_wizengamot_cases').set({ status: 'filed', stage: null }).where('status', '=', 'session').executeTakeFirst();
    return Number(r?.numUpdatedRows ?? 0);
  }

  /* ---------------- exhibits ---------------- */

  async addExhibit(e: Omit<CourtExhibit, 'ref' | 'at' | 'ruling'>): Promise<CourtExhibit> {
    const ref = newRef('X');
    await this.db.insertInto('sb_wizengamot_exhibits').values({
      ref, case_ref: e.caseRef, side: e.side, title: e.title.slice(0, 120), body: e.body.slice(0, 1000), locker_ref: e.lockerRef, added_by: e.addedBy.slice(0, 80), at: this.now(), ruling: null,
    }).execute();
    return (await this.exhibitByRef(ref))!;
  }

  async exhibitByRef(ref: string): Promise<CourtExhibit | undefined> {
    const r = await this.db.selectFrom('sb_wizengamot_exhibits').selectAll().where('ref', '=', String(ref ?? '').trim().toUpperCase()).executeTakeFirst();
    return r ? toExhibit(r) : undefined;
  }

  async exhibits(caseRef: string): Promise<CourtExhibit[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_exhibits').selectAll().where('case_ref', '=', caseRef).orderBy('id', 'asc').limit(60).execute();
    return rows.map(toExhibit);
  }

  async ruleExhibit(ref: string, ruling: 'admitted' | 'struck'): Promise<CourtExhibit | undefined> {
    const e = await this.exhibitByRef(ref);
    if (!e) return undefined;
    await this.db.updateTable('sb_wizengamot_exhibits').set({ ruling }).where('ref', '=', e.ref).execute();
    return { ...e, ruling };
  }

  /* ---------------- the court record ---------------- */

  async write(caseRef: string, speaker: string, kind: string, text = '', vars: Record<string, string | number> = {}): Promise<CourtEntry> {
    const entry: CourtEntry = { caseRef, at: this.now(), speaker: speaker.slice(0, 80), kind: kind.slice(0, 24), text: text.slice(0, 600), vars };
    let packed = '{}';
    try { packed = JSON.stringify(vars); if (packed.length > 600) packed = '{}'; } catch { packed = '{}'; }
    await this.db.insertInto('sb_wizengamot_record').values({ case_ref: caseRef, at: entry.at, speaker: entry.speaker, kind: entry.kind, body: entry.text, vars: packed }).execute();
    return entry;
  }

  async record(caseRef: string, limit = 300): Promise<CourtEntry[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_record').selectAll().where('case_ref', '=', caseRef).orderBy('id', 'asc').limit(limit).execute();
    return rows.map((r: Record<string, any>) => ({ caseRef: r.case_ref, at: r.at, speaker: r.speaker, kind: r.kind, text: r.body ?? '', vars: bag(r.vars) }));
  }

  /* ---------------- courtrooms ---------------- */

  async places(): Promise<CourtPlace[]> {
    const rows = await this.db.selectFrom('sb_wizengamot_places').selectAll().orderBy('name').execute();
    return rows.map((r: any) => ({ room: r.room, point: r.point, label: r.label, position: { x: Number(r.x), y: Number(r.y), z: Number(r.z) }, area: r.area ?? null }));
  }

  async setPlace(p: CourtPlace): Promise<void> {
    const name = `${p.room}:${p.point}`;
    await this.db.deleteFrom('sb_wizengamot_places').where('name', '=', name).execute();
    await this.db.insertInto('sb_wizengamot_places').values({ name, room: p.room, point: p.point, label: p.label.slice(0, 80), x: p.position.x, y: p.position.y, z: p.position.z, area: p.area }).execute();
  }

  async removePlace(room: string, point?: string): Promise<number> {
    let q = this.db.deleteFrom('sb_wizengamot_places').where('room', '=', room);
    if (point) q = q.where('point', '=', point);
    const r = await q.executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0);
  }
}
