import type { SpellBoxServerApi } from '@spellbox/sdk';

const book = 'sb_mirrors_contacts';
const lines = 'sb_mirrors_lines';
export type Contact = { owner: string; peer: string; alias: string; known: string; blocked: number; saved: number };
export type Line = { id: number; sender: string; recipient: string; body: string; sent: string; opened: string | null; author: string; request: string };

export async function createStore(sb: SpellBoxServerApi) {
  const { db } = sb.database;
  await sb.database.migrate('mirrors', {
    '0001_glass': {
      async up(d: any) {
        await d.schema.createTable(book)
          .addColumn('owner', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('peer', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('alias', 'varchar(160)').addColumn('known', 'varchar(160)')
          .addColumn('blocked', 'integer').addColumn('saved', 'integer')
          .addPrimaryKeyConstraint('mirror_pair', ['owner', 'peer']).execute();
        await d.schema.createTable(lines)
          .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
          .addColumn('sender', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('recipient', 'varchar(16)', (c: any) => c.notNull())
          .addColumn('author', 'varchar(160)').addColumn('body', 'text')
          .addColumn('sent', 'varchar(32)').addColumn('opened', 'varchar(32)')
          .addColumn('request', 'varchar(60)', (c: any) => c.notNull())
          .addUniqueConstraint('mirror_request', ['sender', 'request']).execute();
        for (const key of ['recipient', 'sender']) {
          await d.schema.createIndex('mirror_' + key).on(lines).columns([key, 'id']).execute();
        }
      },
    },
  });
  const contacts = (owner: string) => db.selectFrom(book).selectAll().where('owner', '=', owner);
  const inbox = (owner: string) => db.selectFrom(lines).where('recipient', '=', owner);
  return {
    contacts: (owner: string): Promise<Contact[]> => contacts(owner).execute(),
    async save(changes: Contact[]) {
      await db.transaction().execute(async (tx: any) => {
        for (const row of changes) {
          await tx.deleteFrom(book).where('owner', '=', row.owner).where('peer', '=', row.peer).execute();
          if (row.saved || row.blocked) await tx.insertInto(book).values(row).execute();
        }
      });
    },
    async inboxCount(owner: string, unread = false) {
      let q = inbox(owner);
      if (unread) q = q.where('opened', 'is', null);
      return Number((await q.select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirst()).n);
    },
    async page(owner: string, before: number, peer = ''): Promise<Line[]> {
      let q = db.selectFrom(lines).selectAll().where((eb: any) => eb.or([eb('recipient', '=', owner), eb('sender', '=', owner)]));
      if (peer) q = q.where((eb: any) => eb.or([eb('recipient', '=', peer), eb('sender', '=', peer)]));
      if (before) q = q.where('id', '<', before);
      return q.orderBy('id', 'desc').limit(25).execute();
    },
    async read(owner: string, ids: number[], at: string) {
      if (ids.length) await db.updateTable(lines).set({ opened: at }).where('recipient', '=', owner)
        .where('opened', 'is', null).where('id', 'in', ids).execute();
    },
    async learned(owner: string, peer: string): Promise<string> {
      const row = await inbox(owner).select('author').where('sender', '=', peer).orderBy('id', 'desc').executeTakeFirst();
      return row?.author ?? '';
    },
    previous: (sender: string, request: string): Promise<Line | undefined> =>
      db.selectFrom(lines).selectAll().where('sender', '=', sender).where('request', '=', request).executeTakeFirst(),
    async insert(row: Omit<Line, 'id'>) {
      const r = await db.insertInto(lines).values(row).executeTakeFirst();
      return String(r.insertId);
    },
    prune: (cutoff: string) => db.deleteFrom(lines).where('opened', 'is not', null).where('opened', '<', cutoff).execute(),
  };
}
