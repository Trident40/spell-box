import crypto from 'node:crypto';
import type { MungosRecord, SpellBoxServerApi, WoundCause } from '@spellbox/sdk';

/*
 * What St Mungo's keeps on file: patient notes, the places staff set up in game (ward beds, the
 * hospital wing, the way out) and the hospital fund. Who's wounded and who's resting lives on the
 * character for as long as it lasts.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRef(prefix: string): string {
  let out = '';
  for (const b of crypto.randomBytes(6)) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${out}`;
}

export interface Place {
  /** "bed" is a St Mungo's ward bed, "wing" a bed in the Hogwarts hospital wing (students), "exit" where patients are let out. */
  kind: 'bed' | 'wing' | 'exit';
  /** Lower case, what commands use: "bed-1". There's one exit. */
  name: string;
  label: string;
  position: { x: number; y: number; z: number };
  /** The map it's on (player.location().areaId), or null when it wasn't known. */
  area: string | null;
}

/** One person found by a notes search. */
export interface PatientHit { citizenId: string; name: string; visits: number; lastAt: string }

const KINDS = ['revived', 'treated', 'admitted', 'discharged'] as const;
const CAUSES = ['creature', 'curse', 'accident'] as const;

const toRecord = (r: Record<string, any>): MungosRecord => ({
  ref: r.ref, citizenId: r.citizen_id, patient: r.patient, healer: r.healer, healerCitizenId: r.healer_citizen ?? null,
  kind: (KINDS as readonly string[]).includes(r.kind) ? r.kind : 'treated',
  cause: (CAUSES as readonly string[]).includes(r.cause) ? (r.cause as WoundCause) : null,
  remedy: r.remedy ?? null, notes: r.notes ?? '', fee: Number(r.fee), createdAt: r.created_at,
});

/** A LIKE pattern for what was typed. Wildcards are dropped (SQLite and MySQL escape them differently). */
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, '')}%`;

export class MungosStore {
  private readonly db: any;
  constructor(sb: SpellBoxServerApi, private readonly clock: () => number) { this.db = sb.database.db; }
  private now() { return new Date(this.clock()).toISOString(); }

  static async migrate(sb: SpellBoxServerApi): Promise<void> {
    await sb.database.migrate('sb-stmungos', {
      '001_records': {
        async up(d: any) {
          await d.schema.createTable('sb_mungos_records')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('patient', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('healer', 'varchar(100)', (c: any) => c.notNull())
            .addColumn('healer_citizen', 'varchar(32)')
            .addColumn('kind', 'varchar(12)', (c: any) => c.notNull())
            .addColumn('cause', 'varchar(12)')
            .addColumn('remedy', 'varchar(64)')
            .addColumn('notes', 'varchar(500)', (c: any) => c.notNull())
            .addColumn('fee', 'bigint', (c: any) => c.notNull())
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .execute();
          await d.schema.createIndex('sb_mungos_records_citizen').on('sb_mungos_records').columns(['citizen_id', 'id']).execute();
        },
      },
      '002_places': {
        async up(d: any) {
          await d.schema.createTable('sb_mungos_places')
            .addColumn('name', 'varchar(40)', (c: any) => c.primaryKey())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('label', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('x', 'double precision', (c: any) => c.notNull())
            .addColumn('y', 'double precision', (c: any) => c.notNull())
            .addColumn('z', 'double precision', (c: any) => c.notNull())
            .addColumn('area', 'varchar(80)')
            .execute();
        },
      },
      '003_fund': {
        async up(d: any) {
          await d.schema.createTable('sb_mungos_fund')
            .addColumn('id', 'integer', (c: any) => c.primaryKey())
            .addColumn('balance', 'bigint', (c: any) => c.notNull())
            .execute();
          await d.insertInto('sb_mungos_fund').values({ id: 1, balance: 0 }).execute();
        },
      },
      '004_reports': {
        async up(d: any) {
          await d.schema.createTable('sb_mungos_reports')
            .addColumn('record_ref', 'varchar(16)', (c: any) => c.primaryKey())
            .addColumn('report_ref', 'varchar(32)')
            .execute();
          // Import the old suffix once. Future edits never change filing status.
          const rows = await d.selectFrom('sb_mungos_records').select(['ref', 'notes'])
            .where('cause', '=', 'curse').where('notes', 'like', '%[R-%]').execute();
          for (const row of rows) {
            const match = /(?:^| )\[(R-[A-Z0-9]{6})\]$/.exec(row.notes);
            if (match) await d.insertInto('sb_mungos_reports').values({ record_ref: row.ref, report_ref: match[1] }).execute();
          }
        },
      },
    });
  }

  /** Reserve before calling the Aurors. An uncertain outcome must survive restarts. */
  async reserveReport(ref: string): Promise<boolean> {
    try {
      await this.db.insertInto('sb_mungos_reports').values({ record_ref: ref, report_ref: null }).execute();
      return true;
    } catch (e) {
      if (await this.db.selectFrom('sb_mungos_reports').select('record_ref').where('record_ref', '=', ref).executeTakeFirst()) return false;
      throw e;
    }
  }

  async releaseReport(ref: string): Promise<void> {
    await this.db.deleteFrom('sb_mungos_reports').where('record_ref', '=', ref).where('report_ref', 'is', null).execute();
  }

  async linkReport(ref: string, report: string): Promise<void> {
    const result = await this.db.updateTable('sb_mungos_reports').set({ report_ref: report }).where('record_ref', '=', ref).executeTakeFirst();
    if (!Number(result.numUpdatedRows)) throw new Error('Missing reservation ' + ref);
  }

  /** Office-only status. The public records API still returns the original notes. */
  async forOffice(records: MungosRecord[]) {
    if (!records.length) return [];
    const rows = await this.db.selectFrom('sb_mungos_reports').select('record_ref')
      .where('record_ref', 'in', records.map((r) => r.ref)).execute();
    const linked = new Set(rows.map((row: { record_ref: string }) => row.record_ref));
    return records.map((r) => ({ ...r, reported: linked.has(r.ref) }));
  }

  /* ---------------- patient notes ---------------- */

  async addRecord(r: Omit<MungosRecord, 'ref' | 'createdAt'>): Promise<MungosRecord> {
    const ref = newRef('T');
    await this.db.insertInto('sb_mungos_records').values({
      ref, citizen_id: r.citizenId, patient: r.patient.slice(0, 80), healer: r.healer.slice(0, 100), healer_citizen: r.healerCitizenId,
      kind: r.kind, cause: r.cause, remedy: r.remedy ? r.remedy.slice(0, 64) : null, notes: r.notes.slice(0, 500), fee: Math.max(0, Math.round(r.fee)), created_at: this.now(),
    }).execute();
    return (await this.recordByRef(ref))!;
  }

  async recordByRef(ref: string): Promise<MungosRecord | undefined> {
    const r = await this.db.selectFrom('sb_mungos_records').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toRecord(r) : undefined;
  }

  async records(citizenId: string, limit = 50): Promise<MungosRecord[]> {
    const rows = await this.db.selectFrom('sb_mungos_records').selectAll().where('citizen_id', '=', citizenId).orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toRecord);
  }

  async recent(limit = 30): Promise<MungosRecord[]> {
    const rows = await this.db.selectFrom('sb_mungos_records').selectAll().orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toRecord);
  }

  /** A Healer adds to (or rewrites) the notes on one line. */
  async setNotes(ref: string, notes: string, allowed = () => true): Promise<MungosRecord | undefined> {
    const r = await this.recordByRef(ref);
    if (!r) return undefined;
    if (!allowed()) return undefined;
    await this.db.updateTable('sb_mungos_records').set({ notes: notes.slice(0, 500) }).where('ref', '=', r.ref).execute();
    return this.recordByRef(r.ref);
  }

  /** Everyone with notes whose name, citizen id or reference matches, most recent first. */
  async search(query: string, limit = 20): Promise<PatientHit[]> {
    const q = query.trim().slice(0, 60);
    if (q.length < 2) return [];
    const rows = await this.db.selectFrom('sb_mungos_records')
      .select((eb: any) => ['citizen_id', eb.fn.max('patient').as('name'), eb.fn.countAll().as('n'), eb.fn.max('created_at').as('last')])
      .where((eb: any) => eb.or([eb('patient', 'like', likeOf(q)), eb('citizen_id', '=', q), eb('ref', '=', q.toUpperCase())]))
      .groupBy('citizen_id').orderBy('last', 'desc').limit(limit).execute();
    return (rows as Record<string, any>[]).map((r) => ({ citizenId: r.citizen_id, name: r.name, visits: Number(r.n), lastAt: String(r.last) }));
  }

  /* ---------------- places ---------------- */

  async places(): Promise<Place[]> {
    const rows = await this.db.selectFrom('sb_mungos_places').selectAll().orderBy('name').execute();
    return rows.map((r: any) => ({ kind: r.kind === 'wing' || r.kind === 'exit' ? r.kind : 'bed', name: r.name, label: r.label, position: { x: Number(r.x), y: Number(r.y), z: Number(r.z) }, area: r.area ?? null }));
  }

  async setPlace(p: Place): Promise<void> {
    await this.db.deleteFrom('sb_mungos_places').where('name', '=', p.name).execute();
    await this.db.insertInto('sb_mungos_places').values({ name: p.name, kind: p.kind, label: p.label.slice(0, 80), x: p.position.x, y: p.position.y, z: p.position.z, area: p.area }).execute();
  }

  async removePlace(name: string): Promise<boolean> {
    const r = await this.db.deleteFrom('sb_mungos_places').where('name', '=', name).executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0) > 0;
  }

  /* ---------------- the hospital fund ---------------- */

  async fund(): Promise<number> {
    const r = await this.db.selectFrom('sb_mungos_fund').select('balance').where('id', '=', 1).executeTakeFirst();
    return Number(r?.balance ?? 0);
  }

  async addFund(amount: number): Promise<void> {
    const result = await this.db.updateTable('sb_mungos_fund').set((eb: any) => ({ balance: eb('balance', '+', Math.round(amount)) })).where('id', '=', 1).executeTakeFirst();
    if (!Number(result.numUpdatedRows)) throw new Error('Hospital fund missing');
  }
}
