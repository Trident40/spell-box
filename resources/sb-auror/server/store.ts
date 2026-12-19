import crypto from 'node:crypto';
import type { AurorCase, AurorCustody, AurorWarrant, SpellBoxServerApi } from '@spellbox/sdk';

/*
 * What the Auror Office keeps on file: case files, warrants, who is in custody, the places officers
 * set up in game (holding cells, the Azkaban spot, the release point) and the treasury.
 * Everything else (who's tied up, who's being escorted) lives on the character for as long as it lasts.
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRef(prefix: string): string {
  let out = '';
  for (const b of crypto.randomBytes(6)) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${out}`;
}

const list = (v: unknown): string[] => { try { const a = typeof v === 'string' ? JSON.parse(v) : []; return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };

export interface Place {
  /** "cell", "azkaban" or "release". */
  kind: 'cell' | 'azkaban' | 'release';
  /** Lower case, what commands use: "cell-1". Azkaban and the release point have one each. */
  name: string;
  label: string;
  position: { x: number; y: number; z: number };
  /** The map it's on (player.location().areaId), or null when it wasn't known. */
  area: string | null;
}

const toCase = (r: Record<string, any>): AurorCase => ({
  ref: r.ref, citizenId: r.citizen_id, suspect: r.suspect, officer: r.officer, officerCitizenId: r.officer_citizen ?? null,
  charges: list(r.charges), notes: r.notes ?? '', fine: Number(r.fine), finePaid: Number(r.fine_paid), minutes: Number(r.minutes),
  outcome: r.outcome, createdAt: r.created_at, pardonedAt: r.pardoned_at ?? null, pardonedBy: r.pardoned_by ?? null,
});

const toWarrant = (r: Record<string, any>): AurorWarrant => ({
  ref: r.ref, citizenId: r.citizen_id, suspect: r.suspect, charges: list(r.charges), reason: r.reason ?? '', reward: Number(r.reward),
  issuedBy: r.issued_by, createdAt: r.created_at, closedAt: r.closed_at ?? null, closedBy: r.closed_by ?? null, closedReason: r.closed_reason ?? null,
});

/** What a record adds up to, over every case on file (not just the ones a page shows). */
export interface RecordTotals {
  cases: number;
  pardoned: number;
  azkaban: number;
  /** Knuts fined on cases still standing, what came in, and what's still owed. */
  fined: number;
  paid: number;
  owed: number;
}

/** One person found by a records search. */
export interface RecordHit { citizenId: string; name: string; cases: number; warrants: number; lastAt: string }

/** Someone let out while they were away: sorted out (moved, wand back) when they next arrive. */
export interface PendingRelease { citizenId: string; kind: 'cell' | 'azkaban'; at: string }

/** A LIKE pattern for what was typed. Wildcards are dropped (SQLite and MySQL escape them differently). */
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, '')}%`;

const toCustody = (r: Record<string, any>): AurorCustody => ({
  citizenId: r.citizen_id, name: r.name, kind: r.kind, place: r.place, secondsLeft: Number(r.seconds_left), caseRef: r.case_ref ?? null, since: r.since,
});

export class AurorStore {
  private readonly db: any;
  constructor(sb: SpellBoxServerApi, private readonly clock: () => number) { this.db = sb.database.db; }
  private now() { return new Date(this.clock()).toISOString(); }

  static async migrate(sb: SpellBoxServerApi): Promise<void> {
    await sb.database.migrate('sb-auror', {
      '001_cases': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_cases')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('suspect', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('officer', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('officer_citizen', 'varchar(32)')
            .addColumn('charges', 'text', (c: any) => c.notNull())
            .addColumn('notes', 'varchar(1000)', (c: any) => c.notNull())
            .addColumn('fine', 'bigint', (c: any) => c.notNull())
            .addColumn('fine_paid', 'bigint', (c: any) => c.notNull())
            .addColumn('minutes', 'integer', (c: any) => c.notNull())
            .addColumn('outcome', 'varchar(12)', (c: any) => c.notNull())
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('pardoned_at', 'varchar(32)')
            .addColumn('pardoned_by', 'varchar(80)')
            .execute();
          await d.schema.createIndex('sb_auror_cases_citizen').on('sb_auror_cases').column('citizen_id').execute();
        },
      },
      '002_warrants': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_warrants')
            .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
            .addColumn('ref', 'varchar(16)', (c: any) => c.notNull().unique())
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('suspect', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('charges', 'text', (c: any) => c.notNull())
            .addColumn('reason', 'varchar(500)', (c: any) => c.notNull())
            .addColumn('reward', 'bigint', (c: any) => c.notNull())
            .addColumn('issued_by', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
            .addColumn('closed_at', 'varchar(32)')
            .addColumn('closed_by', 'varchar(80)')
            .addColumn('closed_reason', 'varchar(200)')
            .execute();
          await d.schema.createIndex('sb_auror_warrants_citizen').on('sb_auror_warrants').column('citizen_id').execute();
        },
      },
      '003_custody': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_custody')
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
            .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('place', 'varchar(40)', (c: any) => c.notNull())
            .addColumn('seconds_left', 'integer', (c: any) => c.notNull())
            .addColumn('case_ref', 'varchar(16)')
            .addColumn('since', 'varchar(32)', (c: any) => c.notNull())
            .execute();
        },
      },
      '004_places': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_places')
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
      '005_treasury': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_treasury')
            .addColumn('id', 'integer', (c: any) => c.primaryKey())
            .addColumn('balance', 'bigint', (c: any) => c.notNull())
            .execute();
          await d.insertInto('sb_auror_treasury').values({ id: 1, balance: 0 }).execute();
        },
      },
      // Records open newest first per person, and the wanted list is only ever the open ones.
      '006_lookups': {
        async up(d: any) {
          await d.schema.createIndex('sb_auror_cases_citizen_id').on('sb_auror_cases').columns(['citizen_id', 'id']).execute();
          await d.schema.createIndex('sb_auror_warrants_open').on('sb_auror_warrants').columns(['closed_at', 'id']).execute();
          await d.schema.createIndex('sb_auror_warrants_citizen_id').on('sb_auror_warrants').columns(['citizen_id', 'id']).execute();
        },
      },
      '007_pending': {
        async up(d: any) {
          await d.schema.createTable('sb_auror_pending')
            .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
            .addColumn('kind', 'varchar(8)', (c: any) => c.notNull())
            .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
            .execute();
        },
      },
    });
  }

  /* ---------------- cases ---------------- */

  async addCase(c: Omit<AurorCase, 'ref' | 'createdAt' | 'pardonedAt' | 'pardonedBy'>): Promise<AurorCase> {
    const ref = newRef('C');
    await this.db.insertInto('sb_auror_cases').values({
      ref, citizen_id: c.citizenId, suspect: c.suspect.slice(0, 80), officer: c.officer.slice(0, 80), officer_citizen: c.officerCitizenId,
      charges: JSON.stringify(c.charges.slice(0, 30)), notes: c.notes.slice(0, 1000), fine: c.fine, fine_paid: c.finePaid, minutes: c.minutes,
      outcome: c.outcome, created_at: this.now(), pardoned_at: null, pardoned_by: null,
    }).execute();
    return (await this.caseByRef(ref))!;
  }

  async caseByRef(ref: string): Promise<AurorCase | undefined> {
    const r = await this.db.selectFrom('sb_auror_cases').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toCase(r) : undefined;
  }

  async cases(citizenId: string, limit = 50): Promise<AurorCase[]> {
    const rows = await this.db.selectFrom('sb_auror_cases').selectAll().where('citizen_id', '=', citizenId).orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toCase);
  }

  /** The whole record in two indexed queries, so the summary is right however long the record gets. */
  async totals(citizenId: string): Promise<RecordTotals> {
    const [all, standing] = await Promise.all([
      this.db.selectFrom('sb_auror_cases').select((eb: any) => [eb.fn.countAll().as('n'), eb.fn.count('pardoned_at').as('p')]).where('citizen_id', '=', citizenId).executeTakeFirst(),
      this.db.selectFrom('sb_auror_cases')
        .select((eb: any) => ['outcome', eb.fn.countAll().as('n'), eb.fn.sum('fine').as('fine'), eb.fn.sum('fine_paid').as('paid')])
        .where('citizen_id', '=', citizenId).where('pardoned_at', 'is', null).groupBy('outcome').execute(),
    ]);
    let fined = 0, paid = 0, azkaban = 0;
    for (const r of standing as Record<string, unknown>[]) {
      fined += Number(r.fine ?? 0); paid += Number(r.paid ?? 0);
      if (r.outcome === 'azkaban') azkaban += Number(r.n ?? 0);
    }
    return { cases: Number(all?.n ?? 0), pardoned: Number(all?.p ?? 0), azkaban, fined, paid, owed: Math.max(0, fined - paid) };
  }

  /**
   * Everyone on file whose name, citizen id or case / warrant reference matches, most recent first.
   * Works for people who aren't in town, which is the point of it.
   */
  async search(query: string, limit = 20): Promise<RecordHit[]> {
    const q = query.trim().slice(0, 60);
    if (q.length < 2) return [];
    const like = likeOf(q);
    const ref = q.toUpperCase();
    const match = (eb: any) => eb.or([eb('suspect', 'like', like), eb('citizen_id', '=', q), eb('ref', '=', ref)]);
    const [cases, warrants] = await Promise.all([
      this.db.selectFrom('sb_auror_cases').select((eb: any) => ['citizen_id', eb.fn.max('suspect').as('name'), eb.fn.countAll().as('n'), eb.fn.max('created_at').as('last')])
        .where(match).groupBy('citizen_id').orderBy('last', 'desc').limit(limit).execute(),
      this.db.selectFrom('sb_auror_warrants').select((eb: any) => ['citizen_id', eb.fn.max('suspect').as('name'), eb.fn.countAll().as('n'), eb.fn.max('created_at').as('last')])
        .where(match).groupBy('citizen_id').orderBy('last', 'desc').limit(limit).execute(),
    ]);
    const hits = new Map<string, RecordHit>();
    for (const r of cases as Record<string, any>[]) hits.set(r.citizen_id, { citizenId: r.citizen_id, name: r.name, cases: Number(r.n), warrants: 0, lastAt: String(r.last) });
    for (const r of warrants as Record<string, any>[]) {
      const h = hits.get(r.citizen_id);
      if (h) { h.warrants = Number(r.n); if (String(r.last) > h.lastAt) h.lastAt = String(r.last); }
      else hits.set(r.citizen_id, { citizenId: r.citizen_id, name: r.name, cases: 0, warrants: Number(r.n), lastAt: String(r.last) });
    }
    return [...hits.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
  }

  async recentCases(limit = 30): Promise<AurorCase[]> {
    const rows = await this.db.selectFrom('sb_auror_cases').selectAll().orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toCase);
  }

  async pardon(ref: string, by: string): Promise<AurorCase | undefined> {
    const c = await this.caseByRef(ref);
    if (!c || c.pardonedAt) return undefined;
    await this.db.updateTable('sb_auror_cases').set({ pardoned_at: this.now(), pardoned_by: by.slice(0, 80) }).where('ref', '=', c.ref).execute();
    return this.caseByRef(c.ref);
  }

  /** Staff wiping a record clean: every case on it is pardoned. */
  async pardonAll(citizenId: string, by: string): Promise<number> {
    const r = await this.db.updateTable('sb_auror_cases').set({ pardoned_at: this.now(), pardoned_by: by.slice(0, 80) })
      .where('citizen_id', '=', citizenId).where('pardoned_at', 'is', null).executeTakeFirst();
    return Number(r?.numUpdatedRows ?? 0);
  }

  /* ---------------- warrants ---------------- */

  /*
   * The open warrants are read on every office refresh, every arrival and every poster repaint, and
   * there are only ever a handful: they're kept in memory and only read again after a change.
   */
  private open: AurorWarrant[] | null = null;
  private loadingOpen: Promise<AurorWarrant[]> | null = null;
  private dirty() { this.open = null; this.loadingOpen = null; }

  async addWarrant(w: Omit<AurorWarrant, 'ref' | 'createdAt' | 'closedAt' | 'closedBy' | 'closedReason'>): Promise<AurorWarrant> {
    const ref = newRef('W');
    await this.db.insertInto('sb_auror_warrants').values({
      ref, citizen_id: w.citizenId, suspect: w.suspect.slice(0, 80), charges: JSON.stringify(w.charges.slice(0, 30)), reason: w.reason.slice(0, 500),
      reward: w.reward, issued_by: w.issuedBy.slice(0, 80), created_at: this.now(), closed_at: null, closed_by: null, closed_reason: null,
    }).execute();
    this.dirty();
    return (await this.warrantByRef(ref))!;
  }

  async warrantByRef(ref: string): Promise<AurorWarrant | undefined> {
    const r = await this.db.selectFrom('sb_auror_warrants').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
    return r ? toWarrant(r) : undefined;
  }

  async openWarrants(): Promise<AurorWarrant[]> {
    if (this.open) return this.open.map((w) => ({ ...w, charges: [...w.charges] }));
    if (!this.loadingOpen) {
      const load = this.db.selectFrom('sb_auror_warrants').selectAll().where('closed_at', 'is', null).orderBy('id', 'desc').execute()
        .then((rows: Record<string, any>[]) => rows.map(toWarrant));
      this.loadingOpen = load;
      // A change while this was loading leaves `open` empty, so the next read goes to the database.
      load.then((list: AurorWarrant[]) => { if (this.loadingOpen === load) this.open = list; }, () => {}).finally(() => { if (this.loadingOpen === load) this.loadingOpen = null; });
    }
    const list = await this.loadingOpen!;
    return list.map((w) => ({ ...w, charges: [...w.charges] }));
  }

  /** Their open warrant, if there is one (there's only ever one at a time). */
  async openWarrantFor(citizenId: string): Promise<AurorWarrant | undefined> {
    return (await this.openWarrants()).find((w) => w.citizenId === citizenId);
  }

  /** Closes every open warrant for this person. Returns the ones it closed. */
  async closeWarrantsFor(citizenId: string, by: string, reason: string): Promise<AurorWarrant[]> {
    const mine = (await this.openWarrants()).filter((w) => w.citizenId === citizenId);
    const out: AurorWarrant[] = [];
    for (const w of mine) { const c = await this.closeWarrant(w.ref, by, reason); if (c) out.push(c); }
    return out;
  }

  async warrantsFor(citizenId: string, limit = 50): Promise<AurorWarrant[]> {
    const rows = await this.db.selectFrom('sb_auror_warrants').selectAll().where('citizen_id', '=', citizenId).orderBy('id', 'desc').limit(limit).execute();
    return rows.map(toWarrant);
  }

  async closeWarrant(ref: string, by: string, reason: string): Promise<AurorWarrant | undefined> {
    const w = await this.warrantByRef(ref);
    if (!w || w.closedAt) return undefined;
    await this.db.updateTable('sb_auror_warrants').set({ closed_at: this.now(), closed_by: by.slice(0, 80), closed_reason: reason.slice(0, 200) }).where('ref', '=', w.ref).where('closed_at', 'is', null).execute();
    this.dirty();
    return this.warrantByRef(w.ref);
  }

  /* ---------------- custody ---------------- */

  async putCustody(c: AurorCustody): Promise<void> {
    await this.db.deleteFrom('sb_auror_custody').where('citizen_id', '=', c.citizenId).execute();
    await this.db.insertInto('sb_auror_custody').values({
      citizen_id: c.citizenId, name: c.name.slice(0, 80), kind: c.kind, place: c.place.slice(0, 40), seconds_left: Math.max(0, Math.round(c.secondsLeft)), case_ref: c.caseRef, since: c.since,
    }).execute();
  }

  async setSecondsLeft(citizenId: string, seconds: number): Promise<void> {
    await this.db.updateTable('sb_auror_custody').set({ seconds_left: Math.max(0, Math.round(seconds)) }).where('citizen_id', '=', citizenId).execute();
  }

  async custodyOf(citizenId: string): Promise<AurorCustody | undefined> {
    const r = await this.db.selectFrom('sb_auror_custody').selectAll().where('citizen_id', '=', citizenId).executeTakeFirst();
    return r ? toCustody(r) : undefined;
  }

  async allCustody(): Promise<AurorCustody[]> {
    const rows = await this.db.selectFrom('sb_auror_custody').selectAll().orderBy('since', 'desc').execute();
    return rows.map(toCustody);
  }

  async endCustody(citizenId: string): Promise<boolean> {
    const r = await this.db.deleteFrom('sb_auror_custody').where('citizen_id', '=', citizenId).executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0) > 0;
  }

  /* ---------------- let out while away ---------------- */

  async addPending(citizenId: string, kind: 'cell' | 'azkaban'): Promise<void> {
    await this.db.deleteFrom('sb_auror_pending').where('citizen_id', '=', citizenId).execute();
    await this.db.insertInto('sb_auror_pending').values({ citizen_id: citizenId, kind, at: this.now() }).execute();
  }

  /** Takes (and clears) a pending release, if they have one. */
  async takePending(citizenId: string): Promise<PendingRelease | undefined> {
    const r = await this.db.selectFrom('sb_auror_pending').selectAll().where('citizen_id', '=', citizenId).executeTakeFirst();
    if (!r) return undefined;
    await this.db.deleteFrom('sb_auror_pending').where('citizen_id', '=', citizenId).execute();
    return { citizenId: r.citizen_id, kind: r.kind === 'azkaban' ? 'azkaban' : 'cell', at: r.at };
  }

  /* ---------------- places ---------------- */

  async places(): Promise<Place[]> {
    const rows = await this.db.selectFrom('sb_auror_places').selectAll().orderBy('name').execute();
    return rows.map((r: any) => ({ kind: r.kind, name: r.name, label: r.label, position: { x: Number(r.x), y: Number(r.y), z: Number(r.z) }, area: r.area ?? null }));
  }

  async setPlace(p: Place): Promise<void> {
    await this.db.deleteFrom('sb_auror_places').where('name', '=', p.name).execute();
    await this.db.insertInto('sb_auror_places').values({ name: p.name, kind: p.kind, label: p.label.slice(0, 80), x: p.position.x, y: p.position.y, z: p.position.z, area: p.area }).execute();
  }

  async removePlace(name: string): Promise<boolean> {
    const r = await this.db.deleteFrom('sb_auror_places').where('name', '=', name).executeTakeFirst();
    return Number(r?.numDeletedRows ?? 0) > 0;
  }

  /* ---------------- treasury ---------------- */

  async treasury(): Promise<number> {
    const r = await this.db.selectFrom('sb_auror_treasury').select('balance').where('id', '=', 1).executeTakeFirst();
    return Number(r?.balance ?? 0);
  }

  async addTreasury(amount: number): Promise<void> {
    await this.db.updateTable('sb_auror_treasury').set((eb: any) => ({ balance: eb('balance', '+', Math.round(amount)) })).where('id', '=', 1).execute();
  }
}
