import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getHousing, withOwnDatabase, type OwlLetter, type SpellBoxPlayer } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { housingSchema } from '../resources/sb-housing/server/config.js';
import { mortgageTerms, register, type ChestKeeper, type Housing, type HousingWorld, type Where } from '../resources/sb-housing/server/register.js';

const DOOR = { area: 'Overland', x: 1000, y: 0, z: 0 };
const INSIDE = { area: 'Overland', x: 90_000, y: 0, z: 0 };
const HOMES = [
  { id: 'rose', label: 'Rose Cottage', spot: DOOR, price: '400g', rent: '12g', door: 'BP_Door_Rose:1234' },
  { id: 'flat', label: 'The Flat over Dogweed', spot: { ...DOOR, x: 5000 }, price: '200g', rent: 0, inside: INSIDE, world: 77 },
  { id: 'attic', label: 'The Attic Room', spot: { ...DOOR, x: 9000 }, price: 0, rent: '5g', inside: { ...INSIDE, y: 500 } },
];
const HOUR = 3_600_000;
const WEEK = 168 * HOUR;

describe('sb-housing config', () => {
  it('reads prices in coins and refuses broken homes', () => {
    const ok = housingSchema.safeParse({ homes: HOMES });
    assert.ok(ok.success);
    assert.equal(ok.data.homes[0]!.price, coins(400));
    assert.equal(ok.data.homes[0]!.rent, coins(12));
    assert.equal(ok.data.homes[2]!.price, 0);
    assert.equal(housingSchema.safeParse({ homes: [HOMES[0], HOMES[0]] }).success, false);
    assert.equal(housingSchema.safeParse({ homes: [{ ...HOMES[0], price: 0, rent: 0 }] }).success, false);
    assert.equal(housingSchema.safeParse({ homes: [{ ...HOMES[0], world: 5 }] }).success, false, 'a world needs an inside');
    assert.equal(housingSchema.safeParse({ homes: [{ ...HOMES[0], spot: { x: 1 } }] }).success, false);
    assert.equal(housingSchema.safeParse({ mortgage: { deposit: 2 } }).success, false);
    assert.equal(housingSchema.safeParse({ warnings: -1 }).success, false);
  });

  it('works out a mortgage: a deposit today, the rest with interest in equal instalments', () => {
    const t = mortgageTerms(coins(400), { enabled: true, deposit: 0.2, interest: 0.1, instalments: 8 });
    assert.equal(t.deposit, coins(80));
    assert.equal(t.total, coins(352));
    assert.equal(t.instalment, coins(44));
  });
});

describe('sb-housing', () => {
  let w: World;
  let housing: Housing;
  let now = 0;
  const pos = new Map<number, Where>();
  const doors = new Map<string, boolean | null>();
  const picks: string[] = [];
  const letters: OwlLetter[] = [];
  const events: unknown[][] = [];
  afterEach(async () => { await housing?.flush(); await w?.stop(); });

  const at = (id: number, home: 'rose' | 'flat' | 'attic' | 'away') => pos.set(id, { ...DOOR, x: { rose: 1000, flat: 5000, attic: 9000, away: 500_000 }[home], world: 0 });

  let failWrite = '';
  async function start(config: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) {
    failWrite = '';
    now = Date.parse('2027-01-01T10:00:00Z');
    pos.clear(); doors.clear(); picks.length = 0; letters.length = 0; events.length = 0;
    w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-inventory', 'sb-3rdeye'], ...extra });
    await open(config);
  }
  /** Starts sb-housing on the running server (again, for "after a restart" tests). */
  async function open(config: Record<string, unknown> = {}) {
    const world: HousingWorld = {
      where: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { ...DOOR, world: 0 } : null),
      move: (s, spot, world) => { pos.set(s, { ...spot, world }); return true; },
      setWorld: (s, world) => { const p = pos.get(s); if (p) p.world = world; },
      door: (selector, locked) => { doors.set(selector, locked); return true; },
      allowUnlock: (_s, selector) => { picks.push(selector); return true; },
    };
    const sb = withOwnDatabase(acrossResources(w.sb));
    const db = new Proxy(sb.database.db as object, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key === 'insertInto' || key === 'updateTable') return (table: string) => {
          if (table === 'sb_home_state' && failWrite === key) throw new Error('simulated housing write failure');
          return value.call(target, table);
        };
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    housing = await register({ ...sb, database: { ...sb.database, db } } as typeof sb, {
      resourceDir: w.dir, config: { homes: HOMES, ...config }, world, now: () => new Date(now),
      eye: () => w.exports['sb-3rdeye']?.eye as never,
      inventory: () => w.exports['sb-inventory']?.inventory as unknown as ChestKeeper,
      owlPost: () => ({ send: async (l) => { letters.push(l); return { ok: true }; }, unread: async () => 0 }),
    });
    w.exports['sb-housing'] = { housing: housing.api };
    for (const e of ['housing:movedIn', 'housing:vacated', 'housing:payment', 'housing:paidOff', 'housing:keyChanged', 'housing:locked']) w.sb.on(e, (...a: unknown[]) => { events.push([e, ...a]); });
  }

  const adult = async (id: number, vault = 1000): Promise<SpellBoxPlayer> => {
    await playable(w, id, `acc-${id}`, 'female mature');
    const p = w.sb.getPlayer(id)!;
    p.money.set('gringotts', coins(vault), 'test');
    p.money.set('purse', 0, 'test');
    return p;
  };
  let cbId = 1;
  const call = async (player: number, name: string, input: Record<string, unknown>) => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name: `sb-housing:${name}`, input });
    await flush();
    const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return reply.ok ? reply.result : { ok: false, reason: reply.error };
  };
  const answer = async (id: number, value: string) => {
    await flush();
    const req = w.host.players.get(id)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'ui').at(-1)!.payload.payload;
    await w.host.callClient(id, 'spellbox:uiResult', { id: req.id, value });
    await flush();
  };
  const notices = (id: number): string[] => w.host.players.get(id)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'notify').map((e) => e.payload.payload.message);
  const home = (id: string) => getHousing()!.get(id)!;
  const fired = (name: string) => events.filter((e) => e[0] === name);
  const week = async (n = 1) => { for (let i = 0; i < n; i++) { now += WEEK + 1000; await housing.tick(); await flush(); } };

  it('never collects more than the last mortgage instalment after repeated misses', async () => {
    await start({ warnings: 4 });
    const p = await adult(1, 80);
    at(1, 'rose');
    const home = 'rose';
    await call(1, 'take', { home, how: 'mortgage', amount: coins(80) });
    p.money.set('gringotts', coins(308), 'test');
    await week(7);
    await week(2);
    const { tenancy } = (await call(1, 'view', { home })).view;
    assert.equal(tenancy.owed, coins(44));
    p.money.set('gringotts', coins(100), 'test');
    assert.ok((await call(1, 'pay', { home, what: 'arrears' })).ok);
    assert.equal(p.money.get('gringotts'), coins(56));
    assert.equal(tenancy.arrears, tenancy.owed);
  });

  it('keeps the deed when the buyback credit is refused', async () => {
    await start();
    const p = await adult(1);
    at(1, 'rose');
    const home = 'rose';
    await call(1, 'take', { home, how: 'outright', amount: coins(400) });
    p.money.add = () => false;
    assert.equal((await call(1, 'leave', { home })).ok, false);
    assert.ok((await call(1, 'view', { home })).view.tenancy);
  });

  it('keeps both former residents’ chest claims after consecutive departures', async () => {
    await start();
    const home = 'rose';
    for (const id of [1, 2]) {
      await adult(id);
      at(id, home);
      assert.ok((await call(id, 'take', { home, how: 'rent', amount: coins(12) })).ok);
      assert.ok((await call(id, 'leave', { home })).ok);
    }
    await housing.flush();
    await open();
    for (const id of [1, 2]) assert.ok((await call(id, 'view', { home })).view.you.belongings);
  });

  it('sells a home outright, once, to someone who has left Hogwarts', async () => {
    await start();
    const a = await adult(1);
    const b = await adult(2);
    await playable(w, 3, 'acc-3');
    at(1, 'rose'); at(2, 'rose'); at(3, 'rose');

    // The door of an empty home stands unlocked, so buyers can look around.
    assert.equal(doors.get('BP_Door_Rose:1234'), false);

    const student = await call(3, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    assert.equal(student.ok, false);
    assert.match(student.reason, /left Hogwarts/);

    const stale = await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(300) });
    assert.equal(stale.ok, false, 'the price on the page has to be the price');

    const r = await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('gringotts'), coins(600));
    assert.equal(home('rose').tenure, 'owned');
    assert.equal(home('rose').resident!.citizenId, a.citizenId);
    assert.equal(r.view.you.role, 'resident');
    assert.equal(r.view.tenancy.nextDue, null);
    // Moving in locks the door behind you.
    assert.equal(doors.get('BP_Door_Rose:1234'), true);
    assert.deepEqual(fired('housing:movedIn').at(-1)!.slice(1), ['rose', a.citizenId, 'owned']);

    const late = await call(2, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    assert.equal(late.ok, false);
    assert.equal(b.money.get('gringotts'), coins(1000));

    // One home each, out of the box.
    at(1, 'flat');
    const greedy = await call(1, 'take', { home: 'flat', how: 'outright', amount: coins(200) });
    assert.equal(greedy.ok, false);
    assert.match(greedy.reason, /already hold/);
  });

  it('needs you at the door, and falls back to the purse when the vault is short', async () => {
    await start();
    const a = await adult(1, 0);
    at(1, 'away');
    assert.equal((await call(1, 'take', { home: 'attic', how: 'rent', amount: coins(5) })).ok, false);
    at(1, 'attic');
    const poor = await call(1, 'take', { home: 'attic', how: 'rent', amount: coins(5) });
    assert.equal(poor.ok, false);
    assert.match(poor.reason, /5G/);
    a.money.set('purse', coins(6), 'test');
    const r = await call(1, 'take', { home: 'attic', how: 'rent', amount: coins(5) });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('purse'), coins(1));
    assert.equal(home('attic').tenure, 'rent');
    assert.equal((await call(1, 'take', { home: 'attic', how: 'outright', amount: 0 })).ok, false, "it isn't for sale");
  });

  it('collects mortgage instalments from the vault, in play or not, until the deed is theirs', async () => {
    await start();
    const a = await adult(1, 500);
    at(1, 'rose');
    const r = await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('gringotts'), coins(420));
    assert.equal(home('rose').tenure, 'mortgage');
    assert.equal(home('rose').owed, coins(352));

    // Nothing is due yet.
    await housing.tick();
    assert.equal(a.money.get('gringotts'), coins(420));

    await week();
    assert.equal(a.money.get('gringotts'), coins(376));
    assert.equal(home('rose').owed, coins(308));
    assert.deepEqual(fired('housing:payment').at(-1)!.slice(1), ['rose', a.citizenId, coins(44), true]);

    // Gone to bed: the goblins collect all the same.
    const citizenId = a.citizenId;
    w.host.leave(1);
    await flush();
    await week(3);
    assert.equal(home('rose').owed, coins(176));
    assert.equal(home('rose').missed, 0);

    await week(4);
    assert.equal(home('rose').tenure, 'owned');
    assert.equal(home('rose').owed, 0);
    assert.equal(home('rose').nextDue, null);
    assert.equal(fired('housing:paidOff').length, 1);
    assert.ok(letters.some((l) => l.to === citizenId && /deed is yours outright/.test(l.body)));
    const money = await w.sb.money.history(citizenId, 50, 'gringotts');
    assert.equal(money.filter((l) => l.reason === 'Mortgage instalment for Rose Cottage').length, 8);

    // Paid for: nothing more ever comes out.
    await week(2);
    assert.equal(fired('housing:payment').length, 8);
  });

  it('pays a mortgage off early in one go', async () => {
    await start();
    const a = await adult(1, 1000);
    at(1, 'rose');
    await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    const r = await call(1, 'pay', { home: 'rose', what: 'mortgage' });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('gringotts'), coins(1000 - 80 - 352));
    assert.equal(home('rose').tenure, 'owned');
    assert.equal(r.view.tenancy.history[0].kind, 'paidOff');
    assert.equal(r.view.tenancy.history[0].amount, coins(352));
  });

  it('warns about missed rent by owl, then evicts, and keeps the chest for the old tenant for a while', async () => {
    await start();
    const a = await adult(1, 12);
    at(1, 'rose');
    assert.ok((await call(1, 'take', { home: 'rose', how: 'rent', amount: coins(12) })).ok);
    assert.equal(a.money.get('gringotts'), 0);
    await call(1, 'key', { home: 'rose', action: 'give', target: (await adult(2)).source });
    at(2, 'rose');

    // Something goes in the chest.
    a.items.add('parchment', 3);
    const chest = await call(1, 'go', { home: 'rose', where: 'chest' });
    assert.ok(chest.ok, chest.reason);
    assert.equal(chest.closed, true);

    await week();
    assert.equal(home('rose').missed, 1);
    assert.equal(home('rose').arrears, coins(12));
    assert.match(letters.at(-1)!.body, /One more miss is allowed/);
    assert.equal(letters.at(-1)!.to, a.citizenId);
    assert.deepEqual(letters.at(-1)!.from, { name: 'Gringotts Wizarding Bank' });
    assert.ok(notices(1).some((m) => /payment on Rose Cottage was missed/.test(m)));

    await week();
    assert.equal(home('rose').missed, 2);
    assert.match(letters.at(-1)!.subject!, /Final notice/);
    assert.equal(home('rose').tenure, 'rent');

    await week();
    assert.equal(home('rose').tenure, null);
    assert.equal(home('rose').resident, null);
    assert.deepEqual(home('rose').keys, []);
    assert.match(letters.at(-1)!.body, /tenancy is at an end/);
    assert.deepEqual(fired('housing:vacated').at(-1)!.slice(1), ['rose', a.citizenId, 'evicted']);
    assert.ok(notices(2).some((m) => /key no longer works/.test(m)));
    // Back on the market, open for viewings.
    assert.equal(doors.get('BP_Door_Rose:1234'), false);

    // The old tenant can come back for their things; nobody else can.
    const back = await call(1, 'go', { home: 'rose', where: 'belongings' });
    assert.ok(back.ok, back.reason);
    assert.equal((await call(2, 'go', { home: 'rose', where: 'belongings' })).ok, false);
    assert.equal((await call(1, 'view', { home: 'rose' })).view.you.belongings, true);

    // The next resident starts with an empty chest of their own.
    const b = w.sb.getPlayer(2)!;
    assert.ok((await call(2, 'take', { home: 'rose', how: 'rent', amount: coins(12) })).ok);
    assert.equal(b.money.get('gringotts'), coins(988));

    // A week on, what was left is gone for good.
    await week();
    assert.equal((await call(1, 'go', { home: 'rose', where: 'belongings' })).ok, false);
  });

  it('wipes the warnings when what is owed is paid', async () => {
    await start();
    const a = await adult(1, 12);
    at(1, 'rose');
    await call(1, 'take', { home: 'rose', how: 'rent', amount: coins(12) });
    await week(2);
    assert.equal(home('rose').missed, 2);
    assert.equal((await call(1, 'pay', { home: 'rose', what: 'arrears' })).ok, false, 'still broke');
    a.money.set('gringotts', coins(100), 'test');
    // From anywhere: /myhome opens the papers.
    at(1, 'away');
    assert.equal((await call(1, 'pay', { home: 'rose', what: 'arrears' })).ok, false);
    await w.host.command(1, '/myhome');
    await flush();
    const r = await call(1, 'pay', { home: 'rose', what: 'arrears' });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('gringotts'), coins(76));
    assert.equal(home('rose').missed, 0);
    assert.equal(home('rose').arrears, 0);
    await week();
    assert.equal(home('rose').tenure, 'rent');
    assert.equal(a.money.get('gringotts'), coins(64));
  });

  it('repossesses a mortgaged home and does not punish a server that was switched off', async () => {
    await start({ warnings: 0 });
    const a = await adult(1, 80);
    at(1, 'rose');
    await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    a.money.set('gringotts', coins(50), 'test');
    // A month goes by with the server off: one payment is collected, not four.
    now += 4 * WEEK;
    await housing.tick();
    assert.equal(home('rose').tenure, 'mortgage');
    assert.equal(home('rose').owed, coins(308));
    assert.ok(Date.parse(home('rose').nextDue!) > now);
    await week();
    assert.equal(home('rose').tenure, null);
    assert.deepEqual(fired('housing:vacated').at(-1)!.slice(1), ['rose', a.citizenId, 'repossessed']);
    assert.match(letters.at(-1)!.body, /Gringotts has taken the house back/);
  });

  it('hands out keys, takes them back, and locks the real door', async () => {
    await start({ maxKeys: 1 });
    const a = await adult(1);
    const b = await adult(2);
    const c = await adult(3);
    at(1, 'rose'); at(2, 'rose'); at(3, 'away');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });

    assert.equal((await call(2, 'lock', { home: 'rose', locked: false })).ok, false, 'no key');
    assert.equal((await call(2, 'key', { home: 'rose', action: 'give', target: 3 })).ok, false, 'not theirs to give');
    assert.equal((await call(1, 'key', { home: 'rose', action: 'give', target: 3 })).ok, false, 'they have to be here');

    const given = await call(1, 'key', { home: 'rose', action: 'give', target: 2 });
    assert.ok(given.ok, given.reason);
    assert.ok(getHousing()!.hasKey(b.citizenId, 'rose'));
    assert.ok(notices(2).some((m) => /gave you a key to Rose Cottage/.test(m)));
    at(3, 'rose');
    assert.match((await call(1, 'key', { home: 'rose', action: 'give', target: 3 })).reason, /already 1 key out/);

    // The friend lets themselves in.
    assert.ok((await call(2, 'lock', { home: 'rose', locked: false })).ok);
    assert.equal(doors.get('BP_Door_Rose:1234'), false);
    assert.equal(home('rose').locked, false);
    assert.ok((await call(2, 'lock', { home: 'rose', locked: true })).ok);
    assert.equal(doors.get('BP_Door_Rose:1234'), true);

    // The game says someone tried the handle: a key opens it, anyone else gets nowhere.
    housing.doorTried(3, 'BP_Door_Rose:1234');
    assert.equal(home('rose').locked, true);
    assert.ok(notices(3).some((m) => /lock holds fast/.test(m)));
    assert.equal(picks.length, 0, 'Alohomora is off out of the box');
    housing.doorTried(2, 'BP_Door_Rose:1234');
    assert.equal(home('rose').locked, false);

    // A name on the door.
    assert.equal((await call(2, 'plate', { home: 'rose', text: 'Mine' })).ok, false);
    assert.equal((await call(1, 'plate', { home: 'rose', text: '<b>' })).ok, false);
    assert.ok((await call(1, 'plate', { home: 'rose', text: "  Ada's   Rest " })).ok);
    assert.equal(home('rose').plate, "Ada's Rest");

    const gone = await call(1, 'key', { home: 'rose', action: 'changeLocks' });
    assert.ok(gone.ok, gone.reason);
    assert.equal(getHousing()!.hasKey(b.citizenId, 'rose'), false);
    assert.equal((await call(2, 'lock', { home: 'rose', locked: true })).ok, false);
    assert.equal(getHousing()!.hasKey(c.citizenId, 'rose'), false);
    assert.ok(getHousing()!.hasKey(a.citizenId, 'rose'));
    assert.equal(fired('housing:keyChanged').length, 2);
  });

  it('lets Alohomora at a front door when the server allows it, and tells the owner', async () => {
    await start({ alohomora: true });
    const a = await adult(1);
    await adult(2);
    at(1, 'rose'); at(2, 'rose');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    housing.doorTried(2, 'BP_Door_Rose:1234');
    assert.deepEqual(picks, ['BP_Door_Rose:1234']);
    assert.equal(home('rose').locked, true, 'they still have to pick it');
    housing.doorOpened(2, { name: 'BP_Door_Rose', id: 'BP_Door_Rose:1234', path: '' });
    assert.equal(home('rose').locked, false);
    assert.equal(fired('housing:locked').at(-1)![4], 'forced');
    assert.ok(letters.some((l) => l.to === a.citizenId && /forced the lock/.test(l.body)));
  });

  it('takes people inside a private set of rooms and back out, and keeps strangers out of a locked home', async () => {
    await start();
    await adult(1);
    await adult(2);
    at(1, 'flat'); at(2, 'flat');

    // Empty: anyone can look around.
    const look = await call(2, 'go', { home: 'flat', where: 'in' });
    assert.ok(look.ok, look.reason);
    assert.deepEqual(pos.get(2), { ...INSIDE, world: 77 });
    assert.equal(getHousing()!.inside(w.sb.getPlayer(2)!), 'flat');
    assert.ok((await call(2, 'go', { home: 'flat', where: 'out' })).ok);
    assert.equal(pos.get(2)!.world, 0);
    assert.equal(pos.get(2)!.x, 5000);
    assert.equal(getHousing()!.inside(w.sb.getPlayer(2)!), null);

    await call(1, 'take', { home: 'flat', how: 'outright', amount: coins(200) });
    const shut = await call(2, 'go', { home: 'flat', where: 'in' });
    assert.equal(shut.ok, false);
    assert.match(shut.reason, /locked/);
    assert.ok((await call(1, 'go', { home: 'flat', where: 'in' })).ok);

    // A knock is heard indoors.
    const knock = await call(2, 'go', { home: 'flat', where: 'knock' });
    assert.ok(knock.ok);
    assert.match(knock.message, /heard you/);
    assert.ok(notices(1).some((m) => /knocking at the door/.test(m)));

    // The chest is indoors: the owner reaches it, a visitor at the door doesn't.
    assert.ok((await call(1, 'go', { home: 'flat', where: 'chest' })).ok);
    assert.equal((await call(2, 'go', { home: 'flat', where: 'chest' })).ok, false);

    // Unlocked from inside, the visitor can come in.
    assert.ok((await call(1, 'lock', { home: 'flat', locked: false })).ok);
    assert.ok((await call(2, 'go', { home: 'flat', where: 'in' })).ok);

    // Sold from under them: everyone indoors is shown to the street.
    const sold = await call(1, 'leave', { home: 'flat' });
    assert.ok(sold.ok, sold.reason);
    assert.equal(pos.get(1)!.x, 5000);
    assert.equal(pos.get(2)!.x, 5000);
    assert.equal(pos.get(2)!.world, 0);
  });

  it('buys a home back for a share of what was paid, and ends a tenancy for nothing', async () => {
    await start();
    const a = await adult(1);
    at(1, 'rose');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    const sold = await call(1, 'leave', { home: 'rose' });
    assert.ok(sold.ok, sold.reason);
    assert.equal(a.money.get('gringotts'), coins(800));
    assert.deepEqual(fired('housing:vacated').at(-1)!.slice(1), ['rose', a.citizenId, 'sold']);

    // On a mortgage, half of what has gone in so far.
    await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    await week();
    assert.equal((await call(1, 'view', { home: 'rose' })).view.tenancy.refund, coins(62));
    await call(1, 'leave', { home: 'rose' });
    assert.equal(a.money.get('gringotts'), coins(800 - 80 - 44 + 62));

    await call(1, 'take', { home: 'rose', how: 'rent', amount: coins(12) });
    const before = a.money.get('gringotts');
    assert.ok((await call(1, 'leave', { home: 'rose' })).ok);
    assert.equal(a.money.get('gringotts'), before);
    assert.equal(fired('housing:vacated').at(-1)![3], 'ended');
  });

  for (const operation of ['insertInto', 'updateTable']) {
    it(`never replays a purchase after a failed ${operation}`, async () => {
      await start();
      const p = await adult(1);
      at(1, 'rose');
      const buy = () => call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
      failWrite = operation;
      assert.equal((await buy()).ok, false);
      assert.equal(p.money.get('gringotts'), coins(operation === 'insertInto' ? 1000 : 600));
      failWrite = '';
      await housing.flush();
      await open();
      assert.equal((await buy()).ok, operation === 'insertInto');
      assert.equal(p.money.get('gringotts'), coins(600));
    });
  }

  for (const outcome of ['paid', 'unpaid']) {
    it(`lets only housing staff resolve a paused purchase as ${outcome}, once, without touching a wallet`, async () => {
      await start();
      const owner = await playable(w, 9, 'acc-owner', 'female mature');
      const buyer = await adult(1);
      at(1, 'rose');
      const remove = buyer.money.remove;
      buyer.money.remove = (...args) => {
        if (outcome === 'paid') remove(...args);
        throw new Error('wallet reply lost');
      };
      assert.equal((await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) })).ok, false);
      await housing.flush();
      await open();
      const balance = buyer.money.get('gringotts');
      await w.host.command(9, '/homeadmin settlements');
      const line = owner.chat.at(-1)!;
      assert.match(line, /rose.*mortgage/);
      assert.ok(line.includes(buyer.citizenId) && line.includes('gringotts') && line.includes('80G'));
      const ref = line.match(/rose\/[^ ]+/)![0];
      const command = `/homeadmin settle rose ${ref} ${outcome}`;
      await w.host.command(1, command);
      await w.host.command(9, command.replace(ref, 'wrong'));
      await w.host.command(9, command.replace(outcome, 'maybe'));
      assert.equal(home('rose').resident, null);
      failWrite = 'updateTable';
      await w.host.command(9, command);
      assert.equal(home('rose').resident, null);
      failWrite = '';
      await w.host.command(9, command);
      await w.host.command(9, command);
      await housing.flush();
      await open();
      assert.equal(home('rose').resident?.citizenId ?? null, outcome === 'paid' ? buyer.citizenId : null);
      assert.equal(buyer.money.get('gringotts'), balance);
      await w.host.command(9, '/homeadmin settlements');
      assert.match(owner.chat.at(-1)!, /No paused/);
      if (outcome === 'paid') assert.equal((await call(1, 'view', { home: 'rose' })).view.tenancy.owed, coins(352));
    });
  }

  it('recovers a transfer after both wallets moved, retaining the former owner’s chest claim', async () => {
    await start();
    const owner = await playable(w, 9, 'acc-owner', 'female mature');
    const a = await adult(1);
    const b = await adult(2, 300);
    at(1, 'rose'); at(2, 'rose');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    const add = a.money.add;
    a.money.add = (...args) => { add(...args); throw new Error('lost receipt'); };
    const offer = call(1, 'transfer', { home: 'rose', target: 2, price: coins(250) });
    await answer(2, 'yes');
    assert.equal((await offer).ok, false);
    await housing.flush();
    await open();
    await w.host.command(9, '/homeadmin settlements');
    const line = owner.chat.at(-1)!;
    assert.ok(line.includes(a.citizenId) && line.includes(b.citizenId));
    const ref = line.match(/rose\/[^ ]+/)![0];
    await w.host.command(9, `/homeadmin settle rose ${ref} paid`);
    assert.equal(home('rose').resident!.citizenId, b.citizenId);
    assert.equal(a.money.get('gringotts'), coins(850));
    assert.equal(b.money.get('gringotts'), coins(50));
    assert.ok((await call(1, 'view', { home: 'rose' })).view.you.belongings);
  });

  it('applies a paid instalment only once even if the last save failed without a restart', async () => {
    await start();
    const owner = await playable(w, 9, 'acc-owner', 'female mature');
    const buyer = await adult(1);
    at(1, 'rose');
    await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    w.sb.on('housing:payment', () => { failWrite = 'updateTable'; });
    await week();
    failWrite = '';
    await w.host.command(9, '/homeadmin settlements');
    const ref = owner.chat.at(-1)!.match(/rose\/[^ ]+/)![0];
    await w.host.command(9, `/homeadmin settle rose ${ref} paid`);
    await housing.tick();
    const { tenancy } = (await call(1, 'view', { home: 'rose' })).view;
    assert.equal(tenancy.owed, coins(308));
    assert.equal(buyer.money.get('gringotts'), coins(876));
  });

  it('rechecks the door after a purchase check', async () => {
    await start();
    const p = await adult(1);
    at(1, 'rose');
    getHousing()!.canBuy(() => { at(1, 'away'); return undefined; });
    assert.equal((await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) })).ok, false);
    assert.equal(p.money.get('gringotts'), coins(1000));
  });

  for (const failure of ['walk away', 'credit refused', 'credit uncertain']) {
    it(`protects the deed when transfer fails: ${failure}`, async () => {
      await start();
      const a = await adult(1);
      const b = await adult(2, 0);
      b.money.set('purse', coins(250), 'test');
      at(1, 'rose'); at(2, 'rose');
      await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
      if (failure === 'credit refused') a.money.add = () => false;
      if (failure === 'credit uncertain') a.money.add = () => { throw new Error('lost reply'); };
      const pending = call(1, 'transfer', { home: 'rose', target: 2, price: coins(250) });
      if (failure === 'walk away') at(2, 'away');
      await answer(2, 'yes');
      assert.equal((await pending).ok, false);
      assert.equal(home('rose').resident!.citizenId, a.citizenId);
      if (failure !== 'credit uncertain') assert.equal(b.money.get('purse'), coins(250));
      else {
        await housing.flush();
        await open();
        assert.equal((await call(1, 'leave', { home: 'rose' })).ok, false);
      }
    });
  }

  it('hands the deed on for an agreed price, only with a yes', async () => {
    await start();
    const a = await adult(1);
    const b = await adult(2, 300);
    at(1, 'rose'); at(2, 'rose');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });

    let pending = call(1, 'transfer', { home: 'rose', target: 2, price: coins(250) });
    await answer(2, 'no');
    assert.equal((await pending).ok, false);
    assert.equal(home('rose').resident!.citizenId, a.citizenId);

    pending = call(1, 'transfer', { home: 'rose', target: 2, price: coins(250) });
    await answer(2, 'yes');
    const r = await pending;
    assert.ok(r.ok, r.reason);
    assert.equal(home('rose').resident!.citizenId, b.citizenId);
    assert.equal(home('rose').tenure, 'owned');
    assert.equal(a.money.get('gringotts'), coins(850));
    assert.equal(b.money.get('gringotts'), coins(50));
    assert.equal(fired('housing:vacated').at(-1)![3], 'transferred');
    assert.equal(r.view.you.role, 'visitor');

    // A mortgaged home can't be passed along.
    at(1, 'flat');
    assert.ok((await call(1, 'take', { home: 'flat', how: 'mortgage', amount: coins(40) })).ok);
    at(2, 'flat');
    assert.match((await call(1, 'transfer', { home: 'flat', target: 2, price: 1 })).reason, /paid for in full/);
  });

  it('lets another resource stop a sale', async () => {
    await start();
    await adult(1);
    at(1, 'rose');
    getHousing()!.canBuy((_p, h, how) => (h.id === 'rose' && how === 'outright' ? 'You need a Ministry permit.' : undefined));
    const r = await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'You need a Ministry permit.');
    assert.ok((await call(1, 'take', { home: 'rose', how: 'rent', amount: coins(12) })).ok);
  });

  it('lets the Ministry force a locked door while on duty', async () => {
    await start({ forceEntry: { jobs: ['unemployed'], minGrade: 0 } });
    const a = await adult(1);
    const b = await adult(2);
    at(1, 'rose'); at(2, 'rose');
    await call(1, 'take', { home: 'rose', how: 'outright', amount: coins(400) });
    housing.hookEye();
    const options = w.eye!.api.list().find((r) => r.id === 'home:rose:door')!.options;
    assert.ok(options.includes('force') && options.includes('knock') && options.includes('unlock'));
    assert.equal(b.data.job.name, 'unemployed');
    b.setDuty(true);
    housing.doorTried(2, 'BP_Door_Rose:1234');
    assert.equal(home('rose').locked, true, 'a badge is not a key');
    // The 3rd eye option runs the same code as this.
    getHousing()!.setLocked('rose', false);
    assert.equal(home('rose').locked, false);
    assert.equal(doors.get('BP_Door_Rose:1234'), false);
    assert.equal(fired('housing:locked').at(-1)![4], 'system');
    assert.ok(a.citizenId);
  });

  it('puts homes up in game with /homeadmin and remembers them, and who lives where, over a restart', async () => {
    await start({ homes: [] });
    const owner = w.host.join(9, 'acc-owner');
    await flush();
    await w.host.command(9, '/newchar Orla Quirke female mature');
    await w.host.command(9, '/play 1');
    await flush();
    pos.set(9, { area: 'Overland', x: 42, y: 7, z: 3, world: 0 });
    await w.host.command(9, '/homeadmin create 300g 9g Number Four, High Street');
    await flush();
    const made = getHousing()!.list();
    assert.equal(made.length, 1);
    assert.equal(made[0]!.id, 'number_four_high_street');
    assert.equal(made[0]!.price, coins(300));
    assert.equal(made[0]!.rent, coins(9));
    assert.equal(made[0]!.spot.x, 42);

    pos.set(9, { area: 'Overland', x: 70_000, y: 0, z: 0, world: 0 });
    await w.host.command(9, '/homeadmin inside number_four_high_street private');
    await w.host.command(9, '/homeadmin door number_four_high_street BP_Door_4');
    await w.host.command(9, '/homeadmin price number_four_high_street 350g');
    await flush();
    assert.equal(home('number_four_high_street').hasInside, true);
    assert.equal(home('number_four_high_street').door, 'BP_Door_4');
    assert.equal(home('number_four_high_street').price, coins(350));
    assert.equal(doors.get('BP_Door_4'), false);

    // A player without the permission gets nowhere.
    const a = await adult(1);
    pos.set(1, { area: 'Overland', x: 42, y: 7, z: 3, world: 0 });
    await w.host.command(1, '/homeadmin remove number_four_high_street');
    await flush();
    assert.equal(getHousing()!.list().length, 1);

    assert.ok((await call(1, 'take', { home: 'number_four_high_street', how: 'rent', amount: coins(9) })).ok);
    assert.ok((await call(1, 'go', { home: 'number_four_high_street', where: 'in' })).ok);
    assert.equal(pos.get(1)!.world, 5201);

    // The server restarts.
    await housing.flush();
    doors.clear();
    await open({ homes: [] });
    const h = home('number_four_high_street');
    assert.equal(h.tenure, 'rent');
    assert.equal(h.resident!.citizenId, a.citizenId);
    assert.equal(h.price, coins(350));
    assert.equal(doors.get('BP_Door_4'), true, 'the door is held locked again');

    // Staff can't take down a home someone lives in; evicting first works.
    await w.host.command(9, '/homeadmin remove number_four_high_street');
    await flush();
    assert.equal(getHousing()!.list().length, 1);
    await w.host.command(9, '/homeadmin evict number_four_high_street');
    await flush();
    assert.equal(home('number_four_high_street').tenure, null);
    assert.equal(pos.get(1)!.x, 42, 'shown out to the street');
    assert.match(letters.at(-1)!.body, /by order of the Ministry/);
    await w.host.command(9, '/homeadmin remove number_four_high_street');
    await flush();
    assert.equal(getHousing()!.list().length, 0);
    assert.equal(doors.get('BP_Door_4'), null, 'the door is the game\'s again');
  });

  it('shows a visitor the notice and the resident their papers', async () => {
    await start({ showResident: false });
    await adult(1);
    await adult(2);
    at(1, 'rose'); at(2, 'rose');
    await w.host.command(2, '/home');
    await flush();
    const opened = w.host.players.get(2)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'housing:open').at(-1)!.payload.payload;
    assert.equal(opened.home.status, 'vacant');
    assert.equal(opened.terms.mortgage.deposit, coins(80));
    assert.equal(opened.you.cannot, null);
    assert.equal(opened.tenancy, null);

    await call(1, 'take', { home: 'rose', how: 'mortgage', amount: coins(80) });
    const visitor = (await call(2, 'view', { home: 'rose' })).view;
    assert.equal(visitor.home.status, 'mortgage');
    assert.equal(visitor.home.resident, null, 'the server keeps who lives where private');
    assert.equal(visitor.tenancy, null);
    assert.equal(visitor.you.canLock, false);
    // The page the other player has open follows along.
    const refreshed = w.host.players.get(2)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'housing:refresh');
    assert.ok(refreshed.length > 0);

    const mine = (await call(1, 'view', { home: 'rose' })).view;
    assert.equal(mine.you.role, 'resident');
    assert.equal(mine.tenancy.left, 8);
    assert.equal(mine.tenancy.instalment, coins(44));
    assert.equal(mine.tenancy.nearby.length, 1);
    assert.equal(mine.tenancy.history[0].kind, 'deposit');
  });
});

it('binds deed consent to the displayed terms and ignores old page replies', () => {
  const source = (file: string) => readFileSync(new URL('../resources/sb-housing/' + file, import.meta.url), 'utf8');
  const page = source('ui/app.ts');
  assert.match(page, /target: chosen.id, price: amount/);
  assert.match(page, /price.addEventListener\('input', disarm\)/);
  assert.match(page, /amount > funds/);
  assert.match(source('client/main.ts'), /if \(session !== generation\) return;/);
});
