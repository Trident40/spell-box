import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getGringotts, getJobs } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
const start = async (options?: Parameters<typeof boot>[0]) => { w = await boot({ school: { allowMatureStudents: true }, ...options }); return w; };
afterEach(async () => { await w?.stop(); });

/** A grown-up: skips Hogwarts with 20 Galleons in their purse. */
const adult = (id: number, account: string) => playable(w, id, account, 'female mature');

describe('Gringotts', () => {
  it('deposits and withdraws between purse and vault', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    await w.host.command(1, '/deposit 15g');
    assert.equal(p.money.get('purse'), coins(5));
    assert.equal(p.money.get('gringotts'), coins(15));
    await w.host.command(1, '/withdraw 20g');
    assert.match(c.chat.at(-1)!, /only holds 15 Galleons/);
    await w.host.command(1, '/withdraw 2g 5s');
    assert.equal(p.money.get('purse'), coins(7, 5));
  });

  it('keeps students out of the vault', async () => {
    await start();
    await playable(w);
    const r = getGringotts()!.deposit(w.sb.getPlayer(1)!, coins(1));
    assert.equal(r.ok, false);
  });

  it('sends money to someone in town, minus the goblins cut', async () => {
    await start();
    await adult(1, 'acc-1');
    const bob = await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(100), 'test');
    const r = await getGringotts()!.transfer(a, b.citizenId, coins(50), 'for the broom');
    assert.equal(r.ok, true);
    assert.equal(b.money.get('gringotts'), coins(50));
    assert.equal(a.money.get('gringotts'), coins(50) - getGringotts()!.fee(coins(50)));
    assert.match(bob.pushed('notify').at(-1).message, /sent you 50 Galleons: for the broom/);
  });

  it('sends money to someone who is offline, and it is there when they log in', async () => {
    await start();
    await adult(2, 'acc-2');
    const id = w.sb.getPlayer(2)!.citizenId;
    w.host.leave(2);
    await flush();
    await adult(1, 'acc-1');
    const a = w.sb.getPlayer(1)!;
    a.money.add('gringotts', coins(10), 'test');
    assert.equal((await getGringotts()!.transfer(a, id, coins(4))).ok, true);
    assert.equal((await getGringotts()!.transfer(a, 'NOBODY12', coins(1))).ok, false);
    assert.equal((await getGringotts()!.transfer(a, id, coins(100))).ok, false, 'not enough in the vault');

    w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, '/play 1');
    assert.equal(w.sb.getPlayer(2)!.money.get('gringotts'), coins(4));
    const history = await w.sb.money.history(id);
    assert.match(history[0]!.reason, /transfer from Ada Pennyfeather/);
  });

  it('shows a statement', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    await w.host.command(1, '/deposit 3g');
    await flush();
    await w.host.command(1, '/statement');
    assert.match(c.chat.at(-1)!, /\+3G\s+Gringotts deposit/);
  });
});

describe('inventory', () => {
  it('opens the satchel with labels, weight and purse', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.add('butterbeer', 2);
    await w.host.command(1, '/inventory');
    const view = c.pushed('inventory').at(-1);
    const { icons, ...first } = view.satchel.items[0];
    assert.deepEqual(first, { slot: 1, name: 'butterbeer', label: 'Butterbeer', count: 2, weight: 400, category: 'food', usable: true });
    assert.deepEqual(icons, ['images/butterbeer.png', 'https://cdn.tools.deniz.cyou/icons/items/drinks/wy_bottle_of_butterbeer.webp']);
    assert.equal(view.satchel.weight, 800);
    assert.equal(view.purse, coins(20));
  });

  it('gives items without duplicating them, and respects carry weight', async () => {
    await start({ inventory: { maxWeight: 1000 } });
    const c = await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.items.add('butterbeer', 5);
    await w.host.callClient(1, 'spellbox:cb', { id: 9, name: 'sb-inventory:give', input: { slot: 1, count: 2, to: 2 } });
    assert.equal(a.items.count('butterbeer'), 3);
    assert.equal(b.items.count('butterbeer'), 2);
    const reply = c.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 9)!.payload;
    assert.equal(reply.result.ok, true);
    assert.equal(reply.result.view.satchel.items[0].count, 3, 'the reply carries the fresh view');

    await w.host.callClient(1, 'spellbox:cb', { id: 10, name: 'sb-inventory:give', input: { slot: 1, count: 3, to: 2 } });
    const heavy = c.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 10)!.payload;
    assert.match(heavy.result.reason, /can't carry any more/);
    assert.equal(a.items.count('butterbeer'), 3);
  });

  it('uses and destroys items from the screen', async () => {
    await start();
    await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    p.items.add('chocolate_frog', 3);
    let eaten = 0;
    w.sb.items.useable('chocolate_frog', () => { eaten++; });
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-inventory:use', input: 1 });
    assert.equal(eaten, 1);
    assert.equal(p.items.count('chocolate_frog'), 2);
    await w.host.callClient(1, 'spellbox:cb', { id: 2, name: 'sb-inventory:destroy', input: { slot: 1, count: 2 } });
    assert.equal(p.items.count('chocolate_frog'), 0);
  });
});

describe('job management', () => {
  it('signs up from the job board and quits', async () => {
    await start();
    await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    assert.equal(getJobs()!.apply(p, 'auror').ok, false, 'the Auror Office does not hire off the board');
    await w.host.command(1, '/applyjob three_broomsticks');
    assert.equal(p.data.job.name, 'three_broomsticks');
    assert.equal(p.data.job.grade, 0);
    await w.host.command(1, '/quitjob');
    assert.equal(p.data.job.name, 'unemployed');
  });

  it('lets a boss hire (with consent), promote and fire', async () => {
    await start();
    await adult(1, 'acc-1');
    const recruit = await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!;
    const worker = w.sb.getPlayer(2)!;
    assert.ok(boss.setJob('three_broomsticks', 2).ok, 'the landlord');

    const offer = getJobs()!.hire(boss, worker);
    await flush();
    const req = recruit.pushed('ui').at(-1);
    assert.match(req.title, /job offer from The Three Broomsticks/);
    await w.host.callClient(2, 'spellbox:uiResult', { id: req.id, value: 'yes' });
    assert.deepEqual(await offer, { ok: true });
    assert.equal(worker.data.job.gradeLabel, 'Barmaid / Barman');

    assert.equal(getJobs()!.setGrade(boss, worker, 2).ok, false, 'not up to your own grade');
    assert.ok(getJobs()!.setGrade(boss, worker, 1).ok);
    assert.equal(worker.data.job.gradeLabel, 'Cook');
    assert.equal(getJobs()!.setGrade(worker, boss, 0).ok, false, 'cooks cannot demote the landlord');
    assert.ok(getJobs()!.fire(boss, worker).ok);
    assert.equal(worker.data.job.name, 'unemployed');
  });

  it('respects a turned-down offer', async () => {
    await start();
    await adult(1, 'acc-1');
    const recruit = await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!;
    boss.setJob('three_broomsticks', 2);
    const offer = getJobs()!.hire(boss, w.sb.getPlayer(2)!);
    await flush();
    await w.host.callClient(2, 'spellbox:uiResult', { id: recruit.pushed('ui').at(-1).id, value: 'no' });
    assert.equal((await offer).ok, false);
    assert.equal(w.sb.getPlayer(2)!.data.job.name, 'unemployed');
  });
});
