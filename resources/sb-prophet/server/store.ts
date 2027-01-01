import type { Migration } from '@spellbox/sdk';
import type { Block, Picture, Section } from '../shared/article.js';
import type { Spot } from './config.js';

/**
 * Where a story is on its way to print.
 * draft: the writer is still on it. submitted: on the editors' desk. returned: sent back with a note.
 * approved: waiting for the next edition. published: in print. spiked: turned down for good.
 * pulled: was in print, taken out again (by the Editor-in-Chief or server staff).
 */
export type ArticleStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'published' | 'spiked' | 'pulled';

export interface Article {
  id: number;
  ref: string;
  headline: string;
  strap: string;
  section: Section;
  body: Block[];
  pictures: Picture[];
  /** Citizen id of the writer. Empty for a story another resource filed. */
  authorId: string;
  byline: string;
  status: ArticleStatus;
  /** The editor's note when it was sent back, spiked or pulled. */
  note: string;
  reviewedBy: string;
  edition: number | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Edition {
  number: number;
  headline: string;
  publishedAt: string;
  publishedBy: string;
  /** What a copy cost when it went to press, in Knuts. */
  price: number;
  sold: number;
  pulled: boolean;
  pulledReason: string;
}

export interface Stand { id: string; label: string; spot: Spot; reach: number }
export interface Ban { citizenId: string; name: string; reason: string; by: string; at: string }
export interface Subscriber { citizenId: string; name: string; since: string }

export const prophetMigrations: Record<string, Migration> = {
  '0001_prophet': {
    async up(d: any) {
      await d.schema.createTable('sb_prophet_articles')
        .addColumn('id', 'integer', (c: any) => c.primaryKey().autoIncrement())
        .addColumn('ref', 'varchar(12)', (c: any) => c.notNull().unique())
        .addColumn('headline', 'varchar(160)', (c: any) => c.notNull())
        .addColumn('strap', 'varchar(255)', (c: any) => c.notNull())
        .addColumn('section', 'varchar(24)', (c: any) => c.notNull())
        .addColumn('body', 'text', (c: any) => c.notNull())
        .addColumn('pictures', 'text', (c: any) => c.notNull())
        .addColumn('author_id', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('byline', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('status', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('note', 'varchar(255)', (c: any) => c.notNull())
        .addColumn('reviewed_by', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('edition', 'integer')
        .addColumn('position', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createIndex('sb_prophet_articles_status').on('sb_prophet_articles').column('status').execute();
      await d.schema.createIndex('sb_prophet_articles_author').on('sb_prophet_articles').column('author_id').execute();
      await d.schema.createIndex('sb_prophet_articles_edition').on('sb_prophet_articles').column('edition').execute();
      await d.schema.createTable('sb_prophet_editions')
        .addColumn('number', 'integer', (c: any) => c.primaryKey())
        .addColumn('headline', 'varchar(160)', (c: any) => c.notNull())
        .addColumn('published_at', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('published_by', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('price', 'bigint', (c: any) => c.notNull())
        .addColumn('sold', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('pulled', 'integer', (c: any) => c.notNull().defaultTo(0))
        .addColumn('pulled_reason', 'varchar(255)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_prophet_stands')
        .addColumn('id', 'varchar(40)', (c: any) => c.primaryKey())
        .addColumn('label', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('area', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('reach', 'double precision', (c: any) => c.notNull())
        .addColumn('created_by', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('created_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_prophet_state')
        .addColumn('id', 'integer', (c: any) => c.primaryKey())
        .addColumn('till', 'bigint', (c: any) => c.notNull().defaultTo(0))
        .addColumn('price', 'bigint')
        .execute();
      await d.schema.createTable('sb_prophet_subscribers')
        .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
        .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('since', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createTable('sb_prophet_bans')
        .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
        .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('reason', 'varchar(255)', (c: any) => c.notNull())
        .addColumn('by_name', 'varchar(80)', (c: any) => c.notNull())
        .addColumn('at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
    },
  },
  '0002_prophet_operations': {
    async up(d: any) {
      await d.schema.createTable('sb_prophet_operations')
        .addColumn('ref', 'varchar(96)', (c: any) => c.primaryKey())
        .addColumn('kind', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('phase', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('citizen_id', 'varchar(32)', (c: any) => c.notNull())
        .addColumn('account', 'varchar(16)', (c: any) => c.notNull())
        .addColumn('amount', 'bigint', (c: any) => c.notNull())
        .addColumn('edition', 'integer', (c: any) => c.notNull())
        .addColumn('article', 'integer', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
      await d.schema.createIndex('sb_prophet_phase').on('sb_prophet_operations').column('phase').execute();
    },
  },
};

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A short reference a person can read out: P-7KQ2M. */
export function newRef(random: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 5; i++) s += LETTERS[Math.floor(random() * LETTERS.length)];
  return `P-${s}`;
}

const parse = <T>(text: unknown, fallback: T): T => {
  try { return typeof text === 'string' ? JSON.parse(text) as T : fallback; } catch { return fallback; }
};

const toArticle = (r: any): Article => ({
  id: Number(r.id), ref: r.ref, headline: r.headline, strap: r.strap, section: r.section, body: parse<Block[]>(r.body, []), pictures: parse<Picture[]>(r.pictures, []),
  authorId: r.author_id, byline: r.byline, status: r.status, note: r.note, reviewedBy: r.reviewed_by,
  edition: r.edition === null || r.edition === undefined ? null : Number(r.edition), position: Number(r.position), createdAt: r.created_at, updatedAt: r.updated_at,
});
const toEdition = (r: any): Edition => ({
  number: Number(r.number), headline: r.headline, publishedAt: r.published_at, publishedBy: r.published_by, price: Number(r.price),
  sold: Number(r.sold), pulled: !!Number(r.pulled), pulledReason: r.pulled_reason,
});

export type ArticleDraft = Pick<Article, 'headline' | 'strap' | 'section' | 'body' | 'pictures' | 'authorId' | 'byline' | 'status'>;

export interface Operation {
  ref: string;
  kind: 'writer' | 'stand' | 'owl' | 'till';
  phase: 'owed' | 'credit' | 'debit' | 'fallback' | 'delivery' | 'sold' | 'release' | 'done';
  citizen_id: string;
  account: 'gringotts' | 'purse';
  amount: number;
  edition: number;
  article: number;
}

export function createStore(db: any, now: () => Date, random: () => number = Math.random) {
  const stamp = () => now().toISOString();
  const articleRow = (a: Partial<Article>) => ({
    ...(a.headline !== undefined ? { headline: a.headline } : {}),
    ...(a.strap !== undefined ? { strap: a.strap } : {}),
    ...(a.section !== undefined ? { section: a.section } : {}),
    ...(a.body !== undefined ? { body: JSON.stringify(a.body) } : {}),
    ...(a.pictures !== undefined ? { pictures: JSON.stringify(a.pictures) } : {}),
    ...(a.status !== undefined ? { status: a.status } : {}),
    ...(a.note !== undefined ? { note: a.note.slice(0, 255) } : {}),
    ...(a.reviewedBy !== undefined ? { reviewed_by: a.reviewedBy.slice(0, 80) } : {}),
    ...(a.edition !== undefined ? { edition: a.edition } : {}),
    ...(a.position !== undefined ? { position: a.position } : {}),
  });

  const check = (result: any, ref: string) => {
    if (Number(result.numUpdatedRows) !== 1) throw new Error('Prophet operation changed: ' + ref);
  };
  const insert = async (d: any, op: Operation) => {
    if (!Number.isSafeInteger(op.amount) || op.amount < 0) throw new Error('Invalid amount: ' + op.ref);
    await d.insertInto('sb_prophet_operations').values({ ...op, updated_at: stamp() }).execute();
  };
  const move = async (d: any, op: Operation, phase: Operation['phase']) => {
    check(await d.updateTable('sb_prophet_operations').set({ phase, updated_at: stamp(), account: op.account })
      .where('ref', '=', op.ref).where('phase', '=', op.phase).executeTakeFirst(), op.ref);
  };

  return {
    /* ---- the paper's own state: the till and the cover price ---- */
    async state(): Promise<{ till: number; price: number | null }> {
      const r = await db.selectFrom('sb_prophet_state').selectAll().where('id', '=', 1).executeTakeFirst();
      if (r) return { till: Number(r.till), price: r.price === null || r.price === undefined ? null : Number(r.price) };
      await db.insertInto('sb_prophet_state').values({ id: 1, till: 0, price: null }).execute();
      return { till: 0, price: null };
    },
    async savePrice(price: number) {
      await db.updateTable('sb_prophet_state').set({ price }).where('id', '=', 1).execute();
    },
    async pending(citizenId?: string): Promise<Operation[]> {
      let q = db.selectFrom('sb_prophet_operations').selectAll().where('phase', '!=', 'done');
      if (citizenId) q = q.where('citizen_id', '=', citizenId);
      return (await q.execute()).map((r: any) => ({ ...r, amount: Number(r.amount) }));
    },
    async begin(op: Operation) {
      if (op.kind !== 'till') return insert(db, op);
      await db.transaction().execute(async (trx: any) => {
        await insert(trx, op);
        check(await trx.updateTable('sb_prophet_state').set((eb: any) => ({ till: eb('till', '-', op.amount) }))
          .where('id', '=', 1).where('till', '>=', op.amount).executeTakeFirst(), op.ref);
      });
    },
    async advance(op: Operation, phase: Operation['phase']) {
      await move(db, op, phase);
      op.phase = phase;
    },
    // Only local writes remain. Claim and post both counters in the same transaction.
    async post(op: Operation) {
      if (op.phase !== 'sold' && op.phase !== 'release') throw new Error(op.ref);
      await db.transaction().execute(async (trx: any) => {
        await move(trx, op, 'done');
        if (op.amount) check(await trx.updateTable('sb_prophet_state').set((eb: any) => ({ till: eb('till', '+', op.amount) }))
          .where('id', '=', 1).where('till', '<=', Number.MAX_SAFE_INTEGER - op.amount).executeTakeFirst(), op.ref);
        if (op.phase === 'sold') check(await trx.updateTable('sb_prophet_editions').set((eb: any) => ({ sold: eb('sold', '+', 1) }))
          .where('number', '=', op.edition).executeTakeFirst(), op.ref);
      });
      op.phase = 'done';
    },

    /* ---- stories ---- */
    async createArticle(a: ArticleDraft): Promise<Article> {
      const at = stamp();
      let ref = newRef(random);
      for (let tries = 0; tries < 5 && await db.selectFrom('sb_prophet_articles').select('id').where('ref', '=', ref).executeTakeFirst(); tries++) ref = newRef(Math.random);
      await db.insertInto('sb_prophet_articles').values({
        ref, headline: a.headline, strap: a.strap, section: a.section, body: JSON.stringify(a.body), pictures: JSON.stringify(a.pictures),
        author_id: a.authorId, byline: a.byline.slice(0, 80), status: a.status, note: '', reviewed_by: '', edition: null, position: 0, created_at: at, updated_at: at,
      }).execute();
      return toArticle(await db.selectFrom('sb_prophet_articles').selectAll().where('ref', '=', ref).executeTakeFirstOrThrow());
    },
    async updateArticle(id: number, change: Partial<Article>): Promise<void> {
      await db.updateTable('sb_prophet_articles').set({ ...articleRow(change), updated_at: stamp() }).where('id', '=', id).execute();
    },
    async deleteArticle(id: number): Promise<void> {
      await db.deleteFrom('sb_prophet_articles').where('id', '=', id).execute();
    },
    async article(id: number): Promise<Article | null> {
      const r = await db.selectFrom('sb_prophet_articles').selectAll().where('id', '=', id).executeTakeFirst();
      return r ? toArticle(r) : null;
    },
    async articleByRef(ref: string): Promise<Article | null> {
      const r = await db.selectFrom('sb_prophet_articles').selectAll().where('ref', '=', ref.trim().toUpperCase()).executeTakeFirst();
      return r ? toArticle(r) : null;
    },
    async articlesBy(authorId: string, limit = 40): Promise<Article[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_articles').selectAll().where('author_id', '=', authorId).orderBy('updated_at', 'desc').limit(limit).execute();
      return rows.map(toArticle);
    },
    async openCount(authorId: string): Promise<number> {
      const r = await db.selectFrom('sb_prophet_articles').select((eb: any) => eb.fn.countAll().as('n'))
        .where('author_id', '=', authorId).where('status', 'in', ['draft', 'submitted', 'returned', 'approved']).executeTakeFirst();
      return Number(r?.n ?? 0);
    },
    async withStatus(status: ArticleStatus, limit = 60): Promise<Article[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_articles').selectAll().where('status', '=', status).orderBy('updated_at', 'asc').limit(limit).execute();
      return rows.map(toArticle);
    },
    /** Every story of an edition in page order, the ones taken out again included. */
    async articlesOf(edition: number): Promise<Article[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_articles').selectAll().where('edition', '=', edition).orderBy('position', 'asc').execute();
      return rows.map(toArticle);
    },

    /* ---- editions ---- */
    async editions(limit = 20): Promise<Edition[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_editions').selectAll().orderBy('number', 'desc').limit(limit).execute();
      return rows.map(toEdition);
    },
    async edition(number: number): Promise<Edition | null> {
      const r = await db.selectFrom('sb_prophet_editions').selectAll().where('number', '=', number).executeTakeFirst();
      return r ? toEdition(r) : null;
    },
    /** Sends an edition to press: its row and every story's place in it, or nothing at all. */
    async publish(e: { headline: string; publishedBy: string; price: number }, stories: Article[], pay: { perArticle: number; leadBonus: number }): Promise<Edition> {
      const at = stamp();
      let number = 0;
      await db.transaction().execute(async (trx: any) => {
        const last = await trx.selectFrom('sb_prophet_editions').select((eb: any) => eb.fn.max('number').as('n')).executeTakeFirst();
        number = Number(last?.n ?? 0) + 1;
        await trx.insertInto('sb_prophet_editions').values({
          number, headline: e.headline, published_at: at, published_by: e.publishedBy.slice(0, 80), price: e.price, sold: 0, pulled: 0, pulled_reason: '',
        }).execute();
        for (const [position, { id, authorId }] of stories.entries()) {
          const amount = pay.perArticle + (position === 0 ? pay.leadBonus : 0);
          if (authorId && amount > 0) await insert(trx, {
            ref: `writer-${number}-${id}`, kind: 'writer', phase: 'owed', citizen_id: authorId,
            account: 'gringotts', amount, edition: number, article: id,
          });
          await trx.updateTable('sb_prophet_articles').set({ status: 'published', edition: number, position, updated_at: at }).where('id', '=', id).execute();
        }
      });
      return { number, headline: e.headline, publishedAt: at, publishedBy: e.publishedBy, price: e.price, sold: 0, pulled: false, pulledReason: '' };
    },
    async setPulled(number: number, pulled: boolean, reason: string): Promise<void> {
      await db.updateTable('sb_prophet_editions').set({ pulled: pulled ? 1 : 0, pulled_reason: reason.slice(0, 255) }).where('number', '=', number).execute();
    },
    async setHeadline(number: number, headline: string): Promise<void> {
      await db.updateTable('sb_prophet_editions').set({ headline }).where('number', '=', number).execute();
    },

    /* ---- newsstands ---- */
    async stands(): Promise<Stand[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_stands').selectAll().execute();
      return rows.map((r) => ({ id: r.id, label: r.label, spot: { area: r.area, x: Number(r.x), y: Number(r.y), z: Number(r.z) }, reach: Number(r.reach) }));
    },
    async saveStand(s: Stand, by: string): Promise<void> {
      const row = { label: s.label.slice(0, 64), area: s.spot.area, x: s.spot.x, y: s.spot.y, z: s.spot.z, reach: s.reach };
      const had = await db.selectFrom('sb_prophet_stands').select('id').where('id', '=', s.id).executeTakeFirst();
      if (had) await db.updateTable('sb_prophet_stands').set(row).where('id', '=', s.id).execute();
      else await db.insertInto('sb_prophet_stands').values({ id: s.id, ...row, created_by: by.slice(0, 80), created_at: stamp() }).execute();
    },
    async removeStand(id: string): Promise<void> {
      await db.deleteFrom('sb_prophet_stands').where('id', '=', id).execute();
    },

    /* ---- delivery by owl ---- */
    async subscribers(): Promise<Subscriber[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_subscribers').selectAll().execute();
      return rows.map((r) => ({ citizenId: r.citizen_id, name: r.name, since: r.since }));
    },
    async subscribe(citizenId: string, name: string): Promise<void> {
      const had = await db.selectFrom('sb_prophet_subscribers').select('citizen_id').where('citizen_id', '=', citizenId).executeTakeFirst();
      if (!had) await db.insertInto('sb_prophet_subscribers').values({ citizen_id: citizenId, name: name.slice(0, 80), since: stamp() }).execute();
    },
    async unsubscribe(citizenId: string): Promise<void> {
      await db.deleteFrom('sb_prophet_subscribers').where('citizen_id', '=', citizenId).execute();
    },

    /* ---- people barred from writing ---- */
    async bans(): Promise<Ban[]> {
      const rows: any[] = await db.selectFrom('sb_prophet_bans').selectAll().execute();
      return rows.map((r) => ({ citizenId: r.citizen_id, name: r.name, reason: r.reason, by: r.by_name, at: r.at }));
    },
    async ban(b: Omit<Ban, 'at'>): Promise<Ban> {
      const at = stamp();
      await db.deleteFrom('sb_prophet_bans').where('citizen_id', '=', b.citizenId).execute();
      await db.insertInto('sb_prophet_bans').values({ citizen_id: b.citizenId, name: b.name.slice(0, 80), reason: b.reason.slice(0, 255), by_name: b.by.slice(0, 80), at }).execute();
      return { ...b, at };
    },
    async unban(citizenId: string): Promise<void> {
      await db.deleteFrom('sb_prophet_bans').where('citizen_id', '=', citizenId).execute();
    },
  };
}
export type Store = ReturnType<typeof createStore>;
