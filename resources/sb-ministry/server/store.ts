import type { Licence, SpellBoxServerApi } from '@spellbox/sdk';

const history = 'sb_ministry_licences';
const current = 'sb_ministry_current';
const exams = 'sb_ministry_tests';
type Test = { citizenId: string; lastAttempt: number; passedUntil: number; examinerId: string };
export async function createStore(sb: SpellBoxServerApi) {
  const db = sb.database.db;
  await sb.database.migrate('ministry', {
    '0001_register': {
      async up(d: any) {
        const required = (c: any) => c.notNull();
        const primary = (c: any) => c.primaryKey();
        await d.schema.createTable(history)
          .addColumn('id', 'varchar(36)', primary)
          .addColumn('citizenId', 'varchar(16)', required)
          .addColumn('kind', 'varchar(16)', required)
          .addColumn('issuerId', 'varchar(16)', required)
          .addColumn('issuedAt', 'bigint', required)
          .addColumn('expiresAt', 'bigint', required)
          .addColumn('feeKnuts', 'integer', required)
          .addColumn('revokedAt', 'bigint').addColumn('revokedBy', 'varchar(16)').addColumn('reason', 'text').execute();
        await d.schema.createIndex('ministry_holder').on(history).columns(['citizenId', 'kind']).execute();
        await d.schema.createTable(current)
          .addColumn('citizenId', 'varchar(16)', required).addColumn('kind', 'varchar(16)', required)
          .addColumn('licenceId', 'varchar(36)', required)
          .addPrimaryKeyConstraint('ministry_one_paper', ['citizenId', 'kind']).execute();
        await d.schema.createTable(exams)
          .addColumn('citizenId', 'varchar(16)', primary).addColumn('examinerId', 'varchar(16)', required)
          .addColumn('lastAttempt', 'bigint', required).addColumn('passedUntil', 'bigint', required).execute();
      },
    },
  });
  return {
    async load(id: string): Promise<Licence[]> {
      const rows = await db.selectFrom(history).select(['id', 'citizenId', 'kind', 'issuerId', 'issuedAt', 'expiresAt', 'revokedAt'])
        .where('id', 'in', db.selectFrom(current).select('licenceId').where('citizenId', '=', id)).execute();
      return rows.map((r: Licence) => ({ ...r, issuedAt: Number(r.issuedAt), expiresAt: Number(r.expiresAt),
        revokedAt: r.revokedAt === null ? null : Number(r.revokedAt) }));
    },
    async test(id: string): Promise<Test | undefined> {
      const r = await db.selectFrom(exams).selectAll().where('citizenId', '=', id).executeTakeFirst();
      return r && { ...r, lastAttempt: Number(r.lastAttempt), passedUntil: Number(r.passedUntil) };
    },
    async score(row: Test) {
      await db.transaction().execute(async (tx: any) => {
        await tx.deleteFrom(exams).where('citizenId', '=', row.citizenId).execute();
        await tx.insertInto(exams).values(row).execute();
      });
    },
    async issue(row: Licence, feeKnuts: number) {
      await db.transaction().execute(async (tx: any) => {
        const { citizenId, kind } = row;
        await tx.insertInto(history).values({ ...row, feeKnuts }).execute();
        await tx.deleteFrom(current).where('citizenId', '=', citizenId).where('kind', '=', kind).execute();
        await tx.insertInto(current).values({ citizenId, kind, licenceId: row.id }).execute();
        if (kind === 'apparition') await tx.deleteFrom(exams).where('citizenId', '=', citizenId).execute();
      });
    },
    async revoke(row: Licence, revokedBy: string, reason: string) {
      const result = await db.updateTable(history).set({ revokedAt: row.revokedAt, revokedBy, reason })
        .where('id', '=', row.id).where('revokedAt', 'is', null).executeTakeFirst();
      if (Number(result.numUpdatedRows) !== 1) throw new Error('Licence changed');
    },
  };
}
export type Store = Awaited<ReturnType<typeof createStore>>;
