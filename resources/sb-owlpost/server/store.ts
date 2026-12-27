import type { SpellBoxServerApi } from '@spellbox/sdk';
import type { Office } from './config.js';

export type Letter = {
  id: number; sender: string | null; sender_name: string; recipient: string; recipient_name: string;
  subject: string; body: string; sent_at: string; opened: number; parcel: string | null;
};

const letters = 'sb_owlpost_letters';
const offices = 'sb_owlpost_offices';

export async function createStore(sb: SpellBoxServerApi) {
  const { db } = sb.database;
  await sb.database.migrate('owlpost', {
    '0001_letters': {
      async up(d: any) {
        await d.schema.createTable(letters)
          .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
          .addColumn('sender', 'varchar(16)')
          .addColumn('sender_name', 'varchar(160)', (c: any) => c.notNull())
          .addColumn('recipient', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('recipient_name', 'varchar(160)', (c: any) => c.notNull())
          .addColumn('subject', 'text', (c: any) => c.notNull())
          .addColumn('body', 'text', (c: any) => c.notNull())
          .addColumn('sent_at', 'varchar(32)', (c: any) => c.notNull())
          .addColumn('opened', 'integer', (c: any) => c.notNull())
          .addColumn('parcel', 'text').execute();
        await d.schema.createIndex('sb_owl_recipient').on(letters).columns(['recipient', 'id']).execute();
        await d.schema.createIndex('sb_owl_sender').on(letters).columns(['sender', 'id']).execute();
        await d.schema.createTable(offices)
          .addColumn('id', 'varchar(48)', (c: any) => c.primaryKey())
          .addColumn('spot', 'text', (c: any) => c.notNull()).execute();
      },
    },
  });

  const inbox = (to: string) => db.selectFrom(letters).where('recipient', '=', to);
  return {
    async placed(): Promise<Office[]> {
      const rows = await db.selectFrom(offices).select('spot').execute();
      return rows.map((r: { spot: string }) => JSON.parse(r.spot));
    },
    async place(spot: Office) {
      await db.insertInto(offices).values({ id: spot.id, spot: JSON.stringify(spot) }).execute();
    },
    async removeOffice(id: string) {
      await db.deleteFrom(offices).where('id', '=', id).execute();
    },
    async unread(to: string) {
      const row = await inbox(to).where('opened', '=', 0).select(db.fn.countAll().as('n')).executeTakeFirstOrThrow();
      return Number(row.n);
    },
    async list(to: string): Promise<Letter[]> {
      return inbox(to).selectAll().orderBy('id', 'desc').execute();
    },
    async contacts(id: string): Promise<Pick<Letter, 'recipient' | 'recipient_name' | 'sender' | 'sender_name'>[]> {
      return db.selectFrom(letters).select(['recipient', 'recipient_name', 'sender', 'sender_name'])
        .where((eb: any) => eb.or([eb('recipient', '=', id), eb('sender', '=', id)])).distinct().execute();
    },
    // The sender and recipient queues stay locked until delivery or refund is complete.
    async room(to: string, limit: number): Promise<number | null | undefined> {
      const row = await inbox(to).select(db.fn.countAll().as('n')).executeTakeFirstOrThrow();
      if (Number(row.n) < limit) return null;
      const oldest = await inbox(to).where('opened', '=', 1).where('parcel', 'is', null)
        .select('id').orderBy('id').executeTakeFirst();
      return oldest?.id;
    },
    async deliver(letter: Omit<Letter, 'id'>, drop?: number | null): Promise<number> {
      return db.transaction().execute(async (trx: any) => {
        if (drop != null) {
          await trx.deleteFrom(letters).where('recipient', '=', letter.recipient).where('id', '=', drop)
            .where('opened', '=', 1).where('parcel', 'is', null).execute();
        }
        const row = await trx.insertInto(letters).values(letter).executeTakeFirstOrThrow();
        return Number(row.insertId);
      });
    },
    async find(to: string, id: number): Promise<Letter | undefined> {
      return inbox(to).selectAll().where('id', '=', id).executeTakeFirst();
    },
    async read(to: string, id: number) {
      await db.updateTable(letters).set({ opened: 1 }).where('recipient', '=', to).where('id', '=', id).execute();
    },
    async remove(to: string, id: number) {
      await db.deleteFrom(letters).where('recipient', '=', to).where('id', '=', id).where('parcel', 'is', null).execute();
    },
    async claim(to: string, id: number, put: () => void): Promise<boolean> {
      return db.transaction().execute(async (trx: any) => {
        const result = await trx.updateTable(letters).set({ parcel: null, opened: 1 })
          .where('recipient', '=', to).where('id', '=', id).where('parcel', 'is not', null).executeTakeFirstOrThrow();
        if (Number(result.numUpdatedRows) !== 1) return false;
        put();
        return true;
      });
    },
  };
}
