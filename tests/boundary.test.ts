import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { sql } from 'kysely';
import { withOwnDatabase } from '@spellbox/sdk';
import { acrossResources } from './boundary.js';
import { boot, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

/** sb-core's API the way another resource sees it on a real server. */
const fromAnotherResource = () => withOwnDatabase(acrossResources(w.sb));

describe('between resources', () => {
  it('loses prototype methods, which is why the core Kysely can not be shared', async () => {
    w = await boot({ resources: [] });
    // This is what broke sb-school's first migration on a live server.
    assert.equal(acrossResources(w.sb).database.db.schema, undefined);
  });

  it('starts sb-school, tables and all', async () => {
    w = await boot({ resources: ['sb-characters', 'sb-school'] });
    const rows = await w.core.db.selectFrom('sb_house_points' as never).selectAll().execute();
    assert.equal(rows.length, 4);
  });

  it('runs a resource migration once, and its queries', async () => {
    w = await boot({ resources: [] });
    const sb = fromAnotherResource();
    let runs = 0;
    const migrations = {
      '0001_owls': {
        async up(d: any) {
          runs++;
          await d.schema.createTable('test_owls').addColumn('name', 'varchar(32)', (c: any) => c.primaryKey())
            .addColumn('deliveries', 'integer', (c: any) => c.notNull().defaultTo(0)).execute();
        },
      },
    };
    await sb.database.migrate('test', migrations);
    await sb.database.migrate('test', migrations);
    assert.equal(runs, 1);

    const db = sb.database.db;
    await db.insertInto('test_owls').values({ name: 'Hedwig' }).execute();
    await db.updateTable('test_owls').set((eb: any) => ({ deliveries: eb('deliveries', '+', 3) })).where('name', '=', 'Hedwig').execute();
    const owl = await db.selectFrom('test_owls').selectAll().where('name', '=', 'Hedwig').executeTakeFirst();
    assert.equal(Number(owl.deliveries), 3);
    const n = await sql<{ n: number }>`select count(*) as n from test_owls`.execute(db);
    assert.equal(Number(n.rows[0]!.n), 1);
  });

  it('rolls a transaction back', async () => {
    w = await boot({ resources: [] });
    const sb = fromAnotherResource();
    await sb.database.migrate('test', {
      '0001_owls': { async up(d: any) { await d.schema.createTable('test_owls').addColumn('name', 'varchar(32)').execute(); } },
    });
    await assert.rejects(sb.database.db.transaction().execute(async (trx: any) => {
      await trx.insertInto('test_owls').values({ name: 'Errol' }).execute();
      throw new Error('crash landing');
    }), /crash landing/);
    assert.equal((await sb.database.db.selectFrom('test_owls').selectAll().execute()).length, 0);
    // And the connection went back: the core can still use the database.
    assert.equal((await w.core.db.selectFrom('sb_accounts').selectAll().execute()).length, 0);
  });

  it('hands other resources a player with working methods and data', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const real = await playable(w, 1, 'acc-1');
    const p = fromAnotherResource().getPlayer(1)!;
    assert.equal(p.source, 1);
    assert.equal(typeof p.data.citizenId, 'string');
    assert.equal(p.citizenId, p.data.citizenId);
    p.notify('An owl has arrived.');
    assert.match(real.pushed('notify').at(-1).message, /owl/);
  });
});
