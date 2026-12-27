import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getGringotts, getJobs } from '@spellbox/sdk';
import { ALL, boot, flush, playable, type World } from './harness.js';
import type { JobsApi } from '../resources/sb-jobs/server/register.js';

/** sb-jobs' export, with what it adds to the SDK's shape. */
const workplace = () => getJobs() as JobsApi;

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
    assert.deepEqual(first, { slot: 1, name: 'butterbeer', label: 'Butterbeer', count: 2, weight: 400, category: 'food', usable: true, consume: true });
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

/* ---------------- the counter and the workplace pages ---------------- */

let cbId = 100;
/** Runs a page callback the way the client does, and returns its answer. */
const call = async (player: number, name: string, input: unknown = {}) => {
  const id = ++cbId;
  await w.host.callClient(player, 'spellbox:cb', { id, name, input });
  await flush();
  const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
  return reply.ok ? reply.result : { ok: false, reason: reply.error };
};
/** Answers the last menu sb-ui put on a player's screen. */
const choose = async (player: number, value: string) => {
  await flush();
  const req = w.host.players.get(player)!.pushed('ui').at(-1);
  await w.host.callClient(player, 'spellbox:uiResult', { id: req.id, value });
  await flush();
};
/** Waits until the staff book has caught up (it writes in the background). */
const settle = async () => { for (let i = 0; i < 5; i++) await flush(); };

describe('Gringotts counter', () => {
  it('opens with both balances and the statement, and keeps them live', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    await w.host.command(1, '/deposit 2g');
    await flush();
    await w.host.command(1, '/gringotts');
    await flush();
    const view = c.pushed('gringotts:open').at(-1);
    assert.equal(view.tab, 'counter');
    assert.equal(view.vault, coins(2));
    assert.equal(view.purse, coins(18));
    assert.equal(view.me.citizenId, p.citizenId);
    assert.match(view.lines[0].reason, /Gringotts deposit/);

    const r = await call(1, 'sb-gringotts:deposit', { amount: coins(3) });
    assert.equal(r.ok, true);
    assert.match(r.message, /Deposited 3 Galleons/);
    const live = c.pushed('gringotts:balance').at(-1);
    assert.equal(live.vault, coins(5), 'the counter hears about the move');
    assert.equal(live.line.delta, coins(3));

    await call(1, 'sb-gringotts:close');
    const before = c.pushed('gringotts:balance').length;
    p.money.add('gringotts', coins(1), 'wages');
    assert.equal(c.pushed('gringotts:balance').length, before, 'a closed counter hears nothing');
  });

  it('refuses amounts that are not whole, positive Knuts', async () => {
    await start();
    await adult(1, 'acc-1');
    const p = w.sb.getPlayer(1)!;
    const g = getGringotts()!;
    assert.equal(g.deposit(p, 0.4).ok, false, 'less than a Knut');
    assert.equal(g.deposit(p, Number.NaN).ok, false);
    assert.equal(g.deposit(p, -5).ok, false);
    assert.ok(g.deposit(p, 10.9).ok, 'fractions are dropped, not rounded up');
    assert.equal(p.money.get('gringotts'), 10);
    assert.equal(p.money.get('purse'), coins(20) - 10);
    const bad = await call(1, 'sb-gringotts:withdraw', { amount: 'lots' });
    assert.equal(bad.ok, false);
    assert.equal(p.money.get('gringotts'), 10);
  });

  it('quotes a transfer before it is sent, then remembers who was paid', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(100), 'test');
    assert.equal((await call(1, 'sb-gringotts:quote', { to: b.citizenId, amount: coins(50) })).ok, false, 'the page only talks while the counter is open');
    await w.host.command(1, '/gringotts');
    await flush();
    const q = await call(1, 'sb-gringotts:quote', { to: b.citizenId.toLowerCase(), amount: coins(50) });
    assert.equal(q.ok, true);
    assert.equal(q.name, 'Ada Pennyfeather');
    assert.equal(q.to, b.citizenId);
    assert.equal(q.total, coins(50) + q.fee);
    assert.equal(a.money.get('gringotts'), coins(100), 'a quote moves nothing');
    assert.equal((await call(1, 'sb-gringotts:quote', { to: a.citizenId, amount: 1 })).ok, false, 'not to yourself');

    const sent = await call(1, 'sb-gringotts:transfer', { to: b.citizenId, amount: coins(50), note: 'for the\nbroom' });
    assert.equal(sent.ok, true);
    assert.equal(b.money.get('gringotts'), coins(50));
    const history = await w.sb.money.history(b.citizenId);
    assert.match(history[0]!.reason, /: for the broom$/, 'the note is one clean line');
    await w.host.command(1, '/gringotts send');
    await flush();
    const view = w.host.players.get(1)!.pushed('gringotts:open').at(-1);
    assert.equal(view.tab, 'send');
    assert.deepEqual(view.payees, [{ id: b.citizenId, name: 'Ada Pennyfeather' }]);
  });

  it('never sends the same transfer twice when it is asked twice at once', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(100), 'test');
    const [one, two] = await Promise.all([getGringotts()!.transfer(a, b.citizenId, coins(10)), getGringotts()!.transfer(a, b.citizenId, coins(10))]);
    assert.deepEqual([one.ok, two.ok].sort(), [false, true]);
    const refused = [one, two].find((r) => !r.ok) as { reason: string };
    assert.match(refused.reason, /still counting/);
    assert.equal(b.money.get('gringotts'), coins(10));
  });

  it('takes a note on /transfer', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(20), 'test');
    await w.host.command(1, `/transfer ${b.citizenId} 5g 3s rent for May`);
    await flush();
    assert.equal(b.money.get('gringotts'), coins(5, 3));
    assert.match((await w.sb.money.history(b.citizenId))[0]!.reason, /rent for May/);
  });
});

describe('Gringotts: limits, the statement and the tellers', () => {
  type Bank = import('../resources/sb-gringotts/server/register.js').GringottsApi;
  const bank = () => getGringotts() as unknown as Bank;

  it('holds a character to the daily limit, and makes them wait between transfers', async () => {
    let clock = Date.parse('2026-03-01T10:00:00Z');
    await start({ gringotts: { dailyLimit: '30g', transferCooldownSeconds: 5, transferFee: 0 } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(100), 'test');
    const real = Date.now;
    Date.now = () => clock;
    try {
      // The bank reads the time through Date.now unless it's handed a clock.
      assert.equal((await bank().transfer(a, b.citizenId, coins(20))).ok, true);
      const soon = await bank().transfer(a, b.citizenId, coins(5));
      assert.equal(soon.ok, false, 'five seconds between transfers');
      clock += 6000;
      const over = await bank().transfer(a, b.citizenId, coins(15)) as { ok: false; reason: string };
      assert.equal(over.ok, false);
      assert.match(over.reason, /10 Galleons more today/);
      assert.equal((await bank().transfer(a, b.citizenId, coins(10))).ok, true);
      assert.equal(bank().sentToday(a), coins(30));
      clock += 6000;
      assert.match(((await bank().transfer(a, b.citizenId, coins(1))) as { reason: string }).reason, /Come back tomorrow/);
      clock += 24 * 3600 * 1000;
      assert.equal(bank().sentToday(a), 0, 'a new day, a new allowance');
      assert.equal((await bank().transfer(a, b.citizenId, coins(1))).ok, true);
      assert.equal(b.money.get('gringotts'), coins(31));
      assert.equal(a.money.get('gringotts'), coins(69));
    } finally { Date.now = real; }
  });

  it('never lets two racing actions spend the same coin, or a vault go below nothing', async () => {
    await start({ gringotts: { transferFee: 0, transferCooldownSeconds: 0 } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    await adult(3, 'acc-3');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    const c = w.sb.getPlayer(3)!;
    a.money.add('gringotts', coins(10), 'test');
    const purse = a.money.get('purse');
    // A transfer of everything, and a withdrawal of everything while the goblins are still counting.
    const sending = bank().transfer(a, b.citizenId, coins(10));
    const out = bank().withdraw(a, coins(10));
    const sent = await sending;
    assert.deepEqual([sent.ok, out.ok].sort(), [false, true], 'one of them, never both');
    assert.equal(a.money.get('gringotts'), 0);
    assert.equal(a.money.get('purse') + b.money.get('gringotts'), purse + coins(10), 'ten Galleons left the vault once');

    // Two people paying the same vault at once both land.
    b.money.add('gringotts', coins(10), 'test');
    c.money.add('gringotts', coins(10), 'test');
    const before = a.money.get('gringotts');
    const both = await Promise.all([bank().transfer(b, a.citizenId, coins(3)), bank().transfer(c, a.citizenId, coins(4))]);
    assert.deepEqual(both.map((r) => r.ok), [true, true]);
    assert.equal(a.money.get('gringotts'), before + coins(7));
    for (const p of [a, b, c]) assert.ok(p.money.get('gringotts') >= 0 && p.money.get('purse') >= 0);
  });

  it('keeps the coin when the sender logs out halfway through a transfer', async () => {
    await start({ gringotts: { transferFee: 0 } });
    await adult(2, 'acc-2');
    const to = w.sb.getPlayer(2)!.citizenId;
    w.host.leave(2);
    await flush();
    await adult(1, 'acc-1');
    const a = w.sb.getPlayer(1)!;
    const from = a.citizenId;
    a.money.add('gringotts', coins(10), 'test');
    const sending = bank().transfer(a, to, coins(6));
    w.host.leave(1);
    await sending;
    for (let i = 0; i < 6; i++) await flush();
    w.host.join(1, 'acc-1'); w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(1, '/play 1');
    await w.host.command(2, '/play 1');
    const total = w.sb.getPlayerByCitizenId(from)!.money.get('gringotts') + w.sb.getPlayerByCitizenId(to)!.money.get('gringotts');
    assert.equal(total, coins(10), 'ten Galleons before, ten after: sent or not, never both or neither');
  });

  it('says what each statement line is, in any language it was written in', async () => {
    await start({ resources: [...ALL, 'sb-auror'] });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.add('gringotts', coins(40), a.t('jobs.wages', { job: 'Auror' }));
    a.money.add('gringotts', coins(40), w.sb.i18n.t('de', 'jobs.wages', { job: 'Auror' }));
    a.money.remove('gringotts', coins(2), a.t('auror.case.ledger'));
    a.money.remove('gringotts', coins(1), 'Honeydukes');
    bank().withdraw(a, coins(5));
    await bank().transfer(a, b.citizenId, coins(3), 'rent');
    await flush();
    const mine = (await bank().statement(a, 20)).map((l) => l.kind);
    assert.deepEqual(mine, ['transferOut', 'withdrawal', 'other', 'fine', 'wage', 'wage']);
    assert.equal((await bank().statement(b, 5))[0]!.kind, 'transferIn');

    await w.host.command(1, '/gringotts statement');
    await flush();
    const view = w.host.players.get(1)!.pushed('gringotts:open').at(-1);
    assert.equal(view.tab, 'statement');
    assert.equal(view.lines[0].kind, 'transferOut');
    assert.equal(view.confirmAbove, coins(500));
    a.money.add('gringotts', coins(40), a.t('jobs.wages', { job: 'Auror' }));
    assert.equal(w.host.players.get(1)!.pushed('gringotts:balance').at(-1).line.kind, 'wage', 'a live line is marked too');
  });

  it('puts tellers on the 3rd eye, offers people standing nearby, and can insist on a counter', async () => {
    const at = new Map<number, { x: number; y: number; z: number }>();
    await start({ gringotts: { counters: [{ x: 1000, y: 0, z: 0, radius: 200 }], requireCounter: true, nearbyRadius: 500 } });
    bank().useWorld({ position: (s) => at.get(s) ?? { x: 0, y: 0, z: 0 } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    await adult(3, 'acc-3');
    const a = w.sb.getPlayer(1)!;
    a.money.add('gringotts', coins(10), 'test');
    assert.equal(bank().attachEye(), 1);
    assert.equal(bank().attachEye(), 1, 'attaching again replaces, never doubles');
    assert.equal(w.eye!.api.list().filter((r) => r.resource === 'sb-gringotts').length, 1);

    at.set(1, { x: 9000, y: 0, z: 0 });
    const away = bank().deposit(a, coins(1)) as { ok: false; reason: string };
    assert.match(away.reason, /Visit a Gringotts counter/);
    await w.host.command(1, '/gringotts');
    await flush();
    assert.equal(w.host.players.get(1)!.pushed('gringotts:open').length, 0, 'no counter from the far side of the map');

    at.set(1, { x: 1100, y: 0, z: 0 }); at.set(2, { x: 1300, y: 0, z: 0 }); at.set(3, { x: 5000, y: 0, z: 0 });
    assert.equal(bank().deposit(a, coins(1)).ok, true);
    await w.host.command(1, '/gringotts send');
    await flush();
    const view = w.host.players.get(1)!.pushed('gringotts:open').at(-1);
    assert.deepEqual(view.nearby, [{ id: w.sb.getPlayer(2)!.citizenId, name: 'Ada Pennyfeather' }], 'only the one within reach');
  });

  it('reads the new settings, and says which one is wrong', async () => {
    await assert.rejects(() => start({ gringotts: { dailyLimit: 'plenty' } }), /dailyLimit|amount like/);
    await w?.stop();
    await assert.rejects(() => start({ gringotts: { counters: [{ x: 1 }] } }), /counter/);
  });
});

describe('the workplace', () => {
  it('gives the top grade of every job a boss office to hire, promote, demote and fire', async () => {
    await start();
    await adult(1, 'acc-1');
    const recruit = await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!;
    const worker = () => w.sb.getPlayer(2)!;
    // Hogwarts-trained recruits who could take any post.
    w.sb.getPlayer(2)!.updateSchool((s) => ({ ...s, owls: Object.fromEntries(Object.keys(w.sb.subjects.all()).map((k) => [k, 'O'])), newts: Object.fromEntries(Object.keys(w.sb.subjects.all()).map((k) => [k, 'O'])) }));
    for (const [job, def] of Object.entries(w.sb.jobs.all())) {
      if (job === w.sb.jobs.default) continue;
      const grades = Object.keys(def.grades).map(Number).sort((x, y) => x - y);
      const top = grades.at(-1)!;
      assert.ok(boss.setJob(job, top, { force: true }).ok);
      assert.equal(workplace().isBoss(w.sb.getPlayer(1)!), true, `${job}: the top grade runs it`);
      await w.host.command(1, '/boss');
      await flush();
      const view = w.host.players.get(1)!.pushed('jobs:open').at(-1);
      assert.equal(view.tab, 'staff', `${job}: /boss opens the office`);
      assert.deepEqual(view.staff.grades.map((g: { grade: number }) => g.grade), grades.slice(0, -1), `${job}: every grade below the boss`);
      assert.ok(view.staff.candidates.some((c: { citizenId: string }) => c.citizenId === worker().citizenId));

      const offered = await call(1, 'sb-jobs:hire', { citizenId: worker().citizenId });
      assert.equal(offered.ok, true, `${job}: ${offered.reason}`);
      await choose(2, 'yes');
      assert.equal(worker().data.job.name, job, `${job}: hired`);
      assert.equal(worker().data.job.grade, 0);
      if (top > 1) {
        assert.equal((await call(1, 'sb-jobs:grade', { citizenId: worker().citizenId, grade: top - 1 })).ok, true, `${job}: promoted`);
        assert.equal(worker().data.job.grade, top - 1);
        assert.equal((await call(1, 'sb-jobs:grade', { citizenId: worker().citizenId, grade: 0 })).ok, true, `${job}: demoted`);
        assert.equal(worker().data.job.grade, 0);
      }
      assert.equal((await call(1, 'sb-jobs:grade', { citizenId: worker().citizenId, grade: top })).ok, false, `${job}: never up to the boss`);
      const fired = await call(1, 'sb-jobs:fire', { citizenId: worker().citizenId });
      assert.equal(fired.ok, true, `${job}: fired`);
      assert.equal(worker().data.job.name, w.sb.jobs.default);
      await new Promise((r) => setTimeout(r, 400)); // a boss clicking through every workplace still has to mind the rate limit
    }
    assert.ok(recruit.pushed('notify').some((n: { message: string }) => /no longer required/.test(n.message)));
  });

  it('keeps the boss office even when jobs.json marks no grade as the boss', async () => {
    await start();
    await adult(1, 'acc-1');
    // As if sb-core had not filled the gap in the definitions.
    delete w.sb.jobs.get('three_broomsticks')!.grades['2']!.isBoss;
    const landlord = w.sb.getPlayer(1)!;
    landlord.setJob('three_broomsticks', 2);
    assert.equal(landlord.data.job.isBoss, false, 'the core does not say so');
    assert.equal(workplace().isBoss(landlord), true, 'sb-jobs still makes them the boss');
    await w.host.command(1, '/boss');
    await flush();
    assert.equal(w.host.players.get(1)!.pushed('jobs:open').at(-1).tab, 'staff');
  });

  it('names the new grade in the promotion owl, and keeps them on duty', async () => {
    await start();
    await adult(1, 'acc-1');
    const c = await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!;
    boss.setJob('three_broomsticks', 2);
    w.sb.getPlayer(2)!.setJob('three_broomsticks', 0);
    w.sb.getPlayer(2)!.setDuty(true);
    assert.ok(getJobs()!.setGrade(boss, w.sb.getPlayer(2)!, 1).ok);
    assert.match(c.pushed('notify').at(-1).message, /promoted to Cook/);
    assert.equal(w.sb.getPlayer(2)!.data.job.onDuty, true, 'a promotion does not send anyone home');
    assert.equal(getJobs()!.setGrade(boss, w.sb.getPlayer(2)!, 1).ok, false, 'already a cook');
  });

  it('lets a boss manage staff who are away; the change lands when they come back', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    await adult(3, 'acc-3');
    const boss = w.sb.getPlayer(1)!;
    boss.setJob('three_broomsticks', 2);
    const cook = w.sb.getPlayer(2)!;
    const barman = w.sb.getPlayer(3)!;
    const cookId = cook.citizenId;
    const barmanId = barman.citizenId;
    cook.setJob('three_broomsticks', 1);
    barman.setJob('three_broomsticks', 0);
    await settle();
    w.host.leave(2);
    w.host.leave(3);
    await settle();

    await w.host.command(1, '/boss');
    await settle();
    const team = w.host.players.get(1)!.pushed('jobs:open').at(-1).staff.members;
    const away = team.filter((m: { online: boolean }) => !m.online).map((m: { citizenId: string }) => m.citizenId).sort();
    assert.deepEqual(away, [cookId, barmanId].sort(), 'the staff book lists who is away');

    const fired = await call(1, 'sb-jobs:fire', { citizenId: cookId });
    assert.equal(fired.ok, true, fired.reason);
    assert.match(fired.message, /next time they're in town/);
    assert.equal((await call(1, 'sb-jobs:grade', { citizenId: barmanId, grade: 1 })).ok, true);
    assert.equal((await call(1, 'sb-jobs:grade', { citizenId: barmanId, grade: 2 })).ok, false, 'not up to the boss');
    assert.equal((await call(1, 'sb-jobs:fire', { citizenId: 'NOBODY12' })).ok, false);

    const c2 = w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, '/play 1');
    await settle();
    assert.equal(w.sb.getPlayer(2)!.data.job.name, 'unemployed');
    assert.ok(c2.pushed('notify').some((n: { message: string }) => /let you go while you were away/.test(n.message)));

    w.host.join(3, 'acc-3');
    await flush();
    await w.host.command(3, '/play 1');
    await settle();
    assert.equal(w.sb.getPlayer(3)!.data.job.grade, 1, 'promoted on arrival');

    // Done with: nothing lands twice.
    w.host.leave(3);
    await settle();
    w.host.join(3, 'acc-3');
    await flush();
    await w.host.command(3, '/play 1');
    await settle();
    assert.equal(w.sb.getPlayer(3)!.data.job.grade, 1);
  });

  it('checks a recruit before the offer, and sends one offer at a time', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!;
    boss.setJob('auror', 3, { force: true });
    const nope = await getJobs()!.hire(boss, w.sb.getPlayer(2)!);
    assert.equal(nope.ok, false);
    assert.match((nope as { reason: string }).reason, /doesn't meet the requirements/);

    boss.setJob('three_broomsticks', 2);
    const first = getJobs()!.hire(boss, w.sb.getPlayer(2)!);
    await flush();
    const second = await getJobs()!.hire(boss, w.sb.getPlayer(2)!);
    assert.equal(second.ok, false, 'one offer at a time');
    await choose(2, 'no');
    assert.equal((await first).ok, false);
  });

  it('shows the job board with what is missing, and signs up from it', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    await w.host.command(1, '/jobs');
    await flush();
    const view = c.pushed('jobs:open').at(-1);
    assert.equal(view.tab, 'board');
    const apothecary = view.board.find((b: { id: string }) => b.id === 'apothecary');
    assert.match(apothecary.missing.join(' '), /O\.W\.L\./, 'the potions O.W.L. is missing');
    const pub = view.board.find((b: { id: string }) => b.id === 'three_broomsticks');
    assert.deepEqual(pub.missing, []);
    const r = await call(1, 'sb-jobs:apply', { job: 'three_broomsticks' });
    assert.equal(r.ok, true);
    assert.equal(r.view.job.id, 'three_broomsticks');
    assert.equal(r.view.tab, 'job');
    assert.match(c.pushed('notify').at(-1).message, /You start as Barmaid/);
  });

  it('puts the duty on the HUD with a countdown to the wages', async () => {
    await start();
    const c = await adult(1, 'acc-1');
    w.sb.getPlayer(1)!.setJob('ministry', 0);
    const r = await call(1, 'sb-jobs:duty');
    assert.equal(r.ok, true);
    assert.equal(r.view.job.onDuty, true);
    assert.equal(r.view.job.paid, true);
    const line = c.pushed('hud:track').filter((t: { key: string }) => t.key === 'sb-jobs:duty').at(-1);
    assert.match(line.title, /On duty/);
    assert.ok(line.endsInMs > 0);
    await w.host.command(1, '/duty');
    assert.equal(c.pushed('hud:track').filter((t: { key: string }) => t.key === 'sb-jobs:duty').at(-1).off, true);
  });
});
