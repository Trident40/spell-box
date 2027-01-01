import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getShops } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { shopsSchema } from '../resources/sb-shops/server/config.js';

const here = { area: 'Overland', x: 0, y: 0, z: 0 };
const SHOPS = [
  { id: 'honeydukes', label: 'Honeydukes', kind: 'ministry', catalogue: 'honeydukes', spot: here },
  { id: 'pippins', label: 'The Three Broomsticks', kind: 'trade', job: 'three_broomsticks', spot: { ...here, x: 2000 } },
  { id: 'high_street_5', label: 'Number Five, High Street', kind: 'deed', deedPrice: '100g', spot: { ...here, x: 4000 } },
];

describe('sb-shops config', () => {
  it('reads prices in coins and refuses broken shops', () => {
    const ok = shopsSchema.safeParse({ shops: SHOPS });
    assert.ok(ok.success);
    assert.equal(ok.data.catalogues.honeydukes!.items.chocolate_frog, coins(0, 7));
    assert.equal(ok.data.shops[2]!.deedPrice, coins(100));
    assert.equal(shopsSchema.safeParse({ levy: 0.9 }).success, false);
    assert.equal(shopsSchema.safeParse({ shops: [{ ...SHOPS[1], job: undefined }] }).success, false);
    assert.equal(shopsSchema.safeParse({ shops: [SHOPS[0], SHOPS[0]] }).success, false);
    assert.equal(shopsSchema.safeParse({ shops: [{ ...SHOPS[0], catalogue: 'nope' }] }).success, false);
  });
});

describe('sb-shops', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  /** Everyone stands at the counter unless a test moves them. */
  const spots = new Map<number, typeof here>();
  const start = async (extra: Parameters<typeof boot>[0] = {}) => {
    spots.clear();
    w = await boot({
      school: { allowMatureStudents: true },
      resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-shops'],
      shops: { shops: SHOPS, levy: 0.1 },
      shopsWorld: { where: (s) => spots.get(s) ?? here },
      ...extra,
    });
  };
  const adult = (id: number) => playable(w, id, `acc-${id}`, 'female mature');
  /** Walks a player to a shop's counter and runs /shop there. */
  const visit = async (id: number, shop: 'honeydukes' | 'pippins' | 'high_street_5') => {
    spots.set(id, { ...here, x: { honeydukes: 0, pippins: 2000, high_street_5: 4000 }[shop] });
    await w.host.command(id, '/shop');
  };

  it('knows every piece of clothing on its price lists from the start, before anyone has looked at a shelf', async () => {
    await start();
    // Someone who bought a fedora yesterday is wearing it when they log in after the restart.
    const fedora = w.sb.items.get('gear_head_009');
    assert.equal(fedora?.gear?.id, 'Head_009');
    assert.equal(fedora?.label, 'Smart Fedora');
  });

  let cbId = 1;
  const call = async (player: number, name: string, input: unknown) => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name, input });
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
  const opened = (id: number) => w.host.players.get(id)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'shops:open').map((e) => e.payload.payload);

  it('sells from a Ministry shop that never runs out, at the counter only', async () => {
    await start();
    const c = await adult(1);
    const p = w.sb.getPlayer(1)!;
    p.money.set('purse', coins(1), 'test');

    // Not opened yet: no buying from across the map.
    const early = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'chocolate_frog', count: 1 }], total: coins(0, 7), pay: 'purse' });
    assert.equal(early.ok, false);

    await visit(1, 'honeydukes');
    const view = opened(1).at(-1);
    assert.equal(view.shop.id, 'honeydukes');
    assert.ok(view.shelves.some((s: { item: string; count: null }) => s.item === 'chocolate_frog' && s.count === null));
    void c;

    const wrong = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'chocolate_frog', count: 2 }], total: 1, pay: 'purse' });
    assert.equal(wrong.ok, false, 'the page and the server disagree on the price');

    const r = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'chocolate_frog', count: 2 }], total: coins(0, 14), pay: 'purse' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(p.items.count('chocolate_frog'), 2);
    assert.equal(p.money.get('purse'), coins(1) - coins(0, 14));
    assert.equal(getShops()!.get('honeydukes')!.till, 0, 'Ministry coin leaves the economy');

    // Walk away and the counter shuts.
    spots.set(1, { area: 'Overland', x: 9000, y: 0, z: 0 });
    const far = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'chocolate_frog', count: 1 }], total: coins(0, 7), pay: 'purse' });
    assert.equal(far.ok, false);
  });

  it('lets a trade stock its shelves, takes the levy, and only the boss empties the till', async () => {
    await start();
    await adult(1);
    await adult(2);
    await adult(3);
    const boss = w.sb.getPlayer(1)!;
    const clerk = w.sb.getPlayer(2)!;
    const customer = w.sb.getPlayer(3)!;
    assert.ok(boss.setJob('three_broomsticks', 2).ok);
    assert.ok(clerk.setJob('three_broomsticks', 0).ok);
    clerk.items.add('wiggenweld_potion', 5);
    customer.money.set('purse', coins(10), 'test');

    await visit(2, 'pippins');
    const slot = clerk.items.list().find((i) => i.name === 'wiggenweld_potion')!.slot;
    const shelved = await call(2, 'sb-shops:stock', { shop: 'pippins', slot, count: 5, price: coins(1) });
    assert.equal(shelved.ok, true, shelved.reason);
    assert.equal(clerk.items.count('wiggenweld_potion'), 0);
    // A Shop Assistant (grade 0) can stock but not set prices: it went to the back.
    assert.deepEqual(getShops()!.get('pippins')!.stock, [{ item: 'wiggenweld_potion', count: 5, price: 0 }]);
    assert.equal((await call(2, 'sb-shops:price', { shop: 'pippins', item: 'wiggenweld_potion', price: coins(1) })).ok, false);

    await visit(1, 'pippins');
    assert.equal((await call(1, 'sb-shops:price', { shop: 'pippins', item: 'wiggenweld_potion', price: coins(1) })).ok, true);

    await visit(3, 'pippins');
    assert.equal((await call(3, 'sb-shops:buy', { shop: 'pippins', basket: [{ item: 'wiggenweld_potion', count: 6 }], total: coins(6), pay: 'purse' })).ok, false, 'only five');
    const bought = await call(3, 'sb-shops:buy', { shop: 'pippins', basket: [{ item: 'wiggenweld_potion', count: 3 }], total: coins(3), pay: 'purse' });
    assert.equal(bought.ok, true, bought.reason);
    assert.equal(customer.items.count('wiggenweld_potion'), 3);
    const shop = getShops()!.get('pippins')!;
    assert.equal(shop.stock[0]!.count, 2);
    assert.equal(shop.till, coins(3) - Math.round(coins(3) * 0.1), 'less the 10% levy');

    assert.equal((await call(2, 'sb-shops:till', { shop: 'pippins', action: 'withdraw', amount: 1 })).ok, false, 'clerks cannot');
    const vault = boss.money.get('gringotts');
    assert.equal((await call(1, 'sb-shops:till', { shop: 'pippins', action: 'withdraw', amount: shop.till })).ok, true);
    assert.equal(boss.money.get('gringotts'), vault + shop.till);
    assert.equal(getShops()!.get('pippins')!.till, 0);

    await w.shops!.flush();
    const lines = await w.core.db.selectFrom('sb_shop_ledger' as never).selectAll().execute() as { kind: string }[];
    assert.deepEqual(lines.map((l) => l.kind), ['sale', 'levy', 'withdraw']);
  });

  it('buys things in through the "we buy" list and pays from the till', async () => {
    await start();
    await adult(1);
    await adult(2);
    const boss = w.sb.getPlayer(1)!;
    const brewer = w.sb.getPlayer(2)!;
    boss.setJob('three_broomsticks', 2);
    boss.money.set('purse', coins(5), 'test');
    brewer.items.add('edurus_potion', 4);
    await visit(1, 'pippins');
    assert.equal((await call(1, 'sb-shops:want', { shop: 'pippins', item: 'edurus_potion', price: coins(1), wanted: 3 })).ok, true);

    await visit(2, 'pippins');
    assert.equal((await call(2, 'sb-shops:sell', { shop: 'pippins', item: 'edurus_potion', count: 2, price: coins(1) })).ok, false, 'the till is empty');
    assert.equal((await call(1, 'sb-shops:till', { shop: 'pippins', action: 'deposit', amount: coins(5) })).ok, true);
    assert.equal((await call(2, 'sb-shops:sell', { shop: 'pippins', item: 'edurus_potion', count: 4, price: coins(1) })).ok, false, 'only wants three');
    const sold = await call(2, 'sb-shops:sell', { shop: 'pippins', item: 'edurus_potion', count: 3, price: coins(1) });
    assert.equal(sold.ok, true, sold.reason);
    assert.equal(brewer.items.count('edurus_potion'), 1);
    assert.equal(brewer.money.get('purse') >= coins(3), true);
    const shop = getShops()!.get('pippins')!;
    assert.equal(shop.till, coins(2));
    assert.deepEqual(shop.stock, [{ item: 'edurus_potion', count: 3, price: 0 }], 'in the back, waiting for a price');
    assert.equal(shop.buys[0]!.wanted, 0);
  });

  const payoutFixture = async () => {
    const logs: string[] = [];
    await start({ logSink: (line) => logs.push(line) });
    await adult(1);
    await adult(2);
    const boss = w.sb.getPlayer(1)!;
    const seller = w.sb.getPlayer(2)!;
    const item = 'edurus_potion';
    boss.setJob('three_broomsticks', 2);
    boss.money.set('purse', coins(5), 'test');
    await visit(1, 'pippins');
    assert.ok((await call(1, 'sb-shops:want', { shop: 'pippins', item, price: coins(1), wanted: 3 })).ok);
    assert.ok((await call(1, 'sb-shops:till', { shop: 'pippins', action: 'deposit', amount: coins(5) })).ok);
    await visit(2, 'pippins');
    assert.ok(seller.items.add(item, 2, { batch: 'first' }));
    assert.ok(seller.items.add(item, 2, { batch: 'last' }));
    const sell = () => call(2, 'sb-shops:sell', { shop: 'pippins', item, count: 3, price: coins(1) });
    return { seller, sell, logs, balance: seller.money.get('purse'), shop: () => getShops()!.get('pippins')! };
  };

  it('restores the original stacks when seller payout is refused', async () => {
    const { seller, sell, shop } = await payoutFixture();
    const before = seller.items.list();
    seller.money.add = () => false;
    assert.equal((await sell()).ok, false);
    assert.deepEqual(seller.items.list(), before);
    assert.equal(shop().till, coins(5));
    assert.equal(shop().buys[0]!.wanted, 3);
    assert.deepEqual(shop().stock, []);
  });

  it('recovers a refused seller payout only for stacks that could not be returned', async () => {
    const { seller, sell, shop, balance } = await payoutFixture();
    const { put } = seller.items;
    seller.items.put = (stack, slot) => stack.metadata?.batch === 'last' ? null : put(stack, slot);
    const { add } = seller.money;
    const attempts: number[] = [];
    seller.money.add = (account, amount, reason) => {
      attempts.push(amount);
      return attempts.length > 1 && add(account, amount, reason);
    };
    assert.equal((await sell()).ok, true);
    assert.deepEqual(attempts, [coins(3), coins(2)]);
    assert.equal(seller.money.get('purse'), balance + coins(2));
    assert.equal(seller.items.count('edurus_potion'), 2);
    assert.equal(shop().till, coins(3));
    assert.equal(shop().buys[0]!.wanted, 1);
    assert.deepEqual(shop().stock, [{ item: 'edurus_potion', count: 2, price: 0 }]);
  });

  it('logs a reference and exact debt when both restoration and seller payout fail', async () => {
    const { seller, sell, logs, shop } = await payoutFixture();
    seller.items.put = () => null;
    seller.money.add = () => false;
    assert.equal((await sell()).ok, false);
    const debt = logs.find((line) => line.includes('owed=' + coins(3)));
    assert.ok(debt && debt.includes(seller.citizenId) && debt.includes('pippins') && debt.includes('edurus_potion'));
    assert.match(debt, /ref=\S+/);
    assert.equal(shop().till, coins(5));
    assert.deepEqual(shop().stock, []);
  });

  it('does not repeat a seller payout or return goods after a credit throws post-commit', async () => {
    const { seller, sell, shop, balance } = await payoutFixture();
    const { add } = seller.money;
    seller.money.add = (...args) => { add(...args); throw new Error('lost reply'); };
    assert.equal((await sell()).ok, true);
    assert.equal(seller.money.get('purse'), balance + coins(3));
    assert.equal(seller.items.count('edurus_potion'), 1);
    assert.equal(shop().till, coins(2));
  });

  it('flags an ambiguous seller payout for review without another credit', async () => {
    const { seller, sell, logs, shop, balance } = await payoutFixture();
    const { add } = seller.money;
    let attempts = 0;
    seller.money.add = (account, _amount, reason) => {
      attempts++;
      add(account, coins(1), reason);
      return false;
    };
    assert.equal((await sell()).ok, false);
    assert.equal(attempts, 1);
    assert.equal(seller.money.get('purse'), balance + coins(1));
    assert.equal(seller.items.count('edurus_potion'), 1);
    assert.equal(shop().till, coins(5));
    assert.ok(logs.some((line) => line.includes('ref=') && line.includes('purseChange=' + coins(1))));
  });

  it('sells a deed, lets the Proprietor hire, grade and fire, and buys it back', async () => {
    await start();
    await adult(1);
    await adult(2);
    await adult(3);
    const owner = w.sb.getPlayer(1)!;
    owner.money.set('gringotts', coins(150), 'test');

    await visit(1, 'high_street_5');
    assert.equal(opened(1).at(-1).tab, 'deed', 'empty premises open on the deed');
    assert.equal((await call(1, 'sb-shops:buy', { shop: 'high_street_5', basket: [{ item: 'quill', count: 1 }], total: 1, pay: 'purse' })).ok, false);
    const bought = await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' });
    assert.equal(bought.ok, true, bought.reason);
    assert.equal(owner.money.get('gringotts'), coins(50));
    assert.equal(getShops()!.get('high_street_5')!.owner!.citizenId, owner.citizenId);
    assert.equal((await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' })).ok, false, 'already held');

    // Taking someone on: they have to be in the shop, and say yes.
    const far = await call(1, 'sb-shops:staff', { shop: 'high_street_5', action: 'hire', target: 2 });
    assert.equal(far.ok, false, 'not from across town');
    spots.set(2, { ...here, x: 4000 });
    spots.set(3, { ...here, x: 4100 });
    const hire = call(1, 'sb-shops:staff', { shop: 'high_street_5', action: 'hire', target: 2 });
    await answer(2, 'yes');
    assert.equal((await hire).ok, true);
    const two = w.sb.getPlayer(2)!;
    assert.equal(getShops()!.rankOf(two, 'high_street_5'), 0);
    assert.equal((await call(1, 'sb-shops:staff', { shop: 'high_street_5', action: 'grade', citizenId: two.citizenId, grade: 2 })).ok, true);

    // A Manager can hire and manage below them, but not make another Manager.
    await visit(2, 'high_street_5');
    const hire3 = call(2, 'sb-shops:staff', { shop: 'high_street_5', action: 'hire', target: 3 });
    await answer(3, 'yes');
    assert.equal((await hire3).ok, true);
    const three = w.sb.getPlayer(3)!;
    assert.equal((await call(2, 'sb-shops:staff', { shop: 'high_street_5', action: 'grade', citizenId: three.citizenId, grade: 2 })).ok, false);
    assert.equal((await call(2, 'sb-shops:staff', { shop: 'high_street_5', action: 'grade', citizenId: three.citizenId, grade: 1 })).ok, true);
    assert.equal((await call(2, 'sb-shops:till', { shop: 'high_street_5', action: 'withdraw', amount: 1 })).ok, false, 'only the Proprietor empties the till');
    assert.equal((await call(2, 'sb-shops:staff', { shop: 'high_street_5', action: 'fire', citizenId: three.citizenId })).ok, true);
    assert.equal(getShops()!.rankOf(three, 'high_street_5'), -1);

    // Selling up needs bare shelves.
    owner.items.add('quill', 2);
    const slot = owner.items.list().find((i) => i.name === 'quill')!.slot;
    assert.equal((await call(1, 'sb-shops:stock', { shop: 'high_street_5', slot, count: 2, price: coins(0, 4) })).ok, true);
    assert.equal((await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'sell' })).ok, false);
    assert.equal((await call(1, 'sb-shops:unstock', { shop: 'high_street_5', item: 'quill', count: 2 })).ok, true);
    const sold = await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'sell' });
    assert.equal(sold.ok, true, sold.reason);
    assert.equal(owner.money.get('gringotts'), coins(100), 'half the deed price back');
    const after = getShops()!.get('high_street_5')!;
    assert.equal(after.owner, null);
    assert.deepEqual(after.staff, []);
  });

  it('hands a deed on for a price the buyer agrees to', async () => {
    await start();
    await adult(1);
    await adult(2);
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.set('gringotts', coins(100), 'test');
    b.money.set('gringotts', coins(60), 'test');
    await visit(1, 'high_street_5');
    await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' });
    getShops()!.payTill('high_street_5', coins(7), 'test takings');
    spots.set(2, { ...here, x: 4000 });
    const handing = call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'transfer', target: 2, price: coins(50) });
    await answer(2, 'yes');
    const r = await handing;
    assert.equal(r.ok, true, r.reason);
    assert.equal(getShops()!.get('high_street_5')!.owner!.citizenId, b.citizenId);
    assert.equal(b.money.get('gringotts'), coins(10));
    assert.equal(a.money.get('gringotts'), coins(50) + coins(7), 'the price and the old till');
  });

  it('lets other resources refuse a sale and change prices', async () => {
    await start();
    await adult(1);
    const p = w.sb.getPlayer(1)!;
    p.money.set('purse', coins(1), 'test');
    const shops = getShops()!;
    shops.canBuy((_p, shop, item) => (shop.id === 'honeydukes' && item === 'acid_pop' ? 'Not for you.' : undefined));
    shops.priceModifier((_p, _s, _i, price) => Math.round(price / 2));
    await visit(1, 'honeydukes');
    const r = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'acid_pop', count: 1 }], total: coins(0, 2, 10), pay: 'purse' });
    assert.deepEqual([r.ok, r.reason], [false, 'Not for you.']);
    const half = Math.round(coins(0, 7) / 2);
    assert.equal(opened(1).at(-1).shelves.find((s: { item: string }) => s.item === 'chocolate_frog').yours, half);
    const ok = await call(1, 'sb-shops:buy', { shop: 'honeydukes', basket: [{ item: 'chocolate_frog', count: 1 }], total: half, pay: 'purse' });
    assert.equal(ok.ok, true, ok.reason);
    assert.equal(p.money.get('purse'), coins(1) - half);
  });

  it('puts every counter on the 3rd eye', async () => {
    await start({ resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-3rdeye', 'sb-shops'] });
    const zones = w.eye!.api.list().filter((r) => r.resource === 'sb-shops');
    assert.equal(zones.length, 3);
    assert.deepEqual(zones[0]!.options, ['browse', 'sell', 'backroom', 'deed']);
  });

  it('keeps everything across a restart', async () => {
    await start();
    await adult(1);
    const p = w.sb.getPlayer(1)!;
    p.money.set('gringotts', coins(100), 'test');
    await visit(1, 'high_street_5');
    await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' });
    await call(1, 'sb-shops:sign', { shop: 'high_street_5', closed: true });
    await w.shops!.flush();
    const states = await w.core.db.selectFrom('sb_shop_state' as never).selectAll().execute() as { shop_id: string; owner: string; closed: number }[];
    const row = states.find((s) => s.shop_id === 'high_street_5')!;
    assert.equal(row.owner, p.citizenId);
    assert.equal(Number(row.closed), 1);
  });

  it('never pays a deed out twice, even when the Proprietor clicks twice', async () => {
    await start();
    await adult(1);
    await adult(2);
    await adult(3);
    const owner = w.sb.getPlayer(1)!;
    owner.money.set('gringotts', coins(100), 'test');
    await visit(1, 'high_street_5');
    assert.equal((await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' })).ok, true);
    getShops()!.payTill('high_street_5', coins(4), 'takings');

    // An offer that's turned down changes nothing for anyone.
    spots.set(2, { ...here, x: 4000 });
    w.sb.getPlayer(2)!.money.set('gringotts', coins(30), 'test');
    const offer = call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'transfer', target: 2, price: coins(10) });
    await answer(2, 'no');
    assert.equal((await offer).ok, false);
    assert.equal(w.sb.getPlayer(2)!.money.get('gringotts'), coins(30));

    // Selling up twice in the same breath: one refund, one payout of the till.
    const [a, b] = await Promise.all([
      call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'sell' }),
      call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'sell' }),
    ]);
    assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
    await w.shops!.flush();
    await flush();
    assert.equal(owner.money.get('gringotts'), coins(50) + coins(4), 'half the deed price back and the till, once');
    assert.equal(getShops()!.get('high_street_5')!.till, 0);
  });

  it('gives a trade boss a staff tab to hire, promote and let people go', async () => {
    await start();
    await adult(1);
    await adult(2);
    await adult(3);
    const boss = w.sb.getPlayer(1)!;
    const clerk = w.sb.getPlayer(2)!;
    assert.ok(boss.setJob('three_broomsticks', 2).ok);
    assert.ok(clerk.setJob('three_broomsticks', 0).ok);
    spots.set(3, { ...here, x: 2000 });
    await visit(1, 'pippins');
    const view = opened(1).at(-1);
    assert.equal(view.can.staff, true, 'the boss runs the staff');
    assert.equal(view.staff.kind, 'trade');
    assert.deepEqual(view.staff.members.map((m: { citizenId: string }) => m.citizenId), [clerk.citizenId]);
    assert.deepEqual(view.staff.grades.map((g: { grade: number }) => g.grade), [0, 1]);
    assert.ok(view.staff.nearby.some((n: { id: number }) => n.id === 3));

    await visit(2, 'pippins');
    assert.equal(opened(2).at(-1).staff, null, 'a clerk sees no staff tab');
    assert.equal((await call(2, 'sb-shops:staff', { shop: 'pippins', action: 'fire', citizenId: boss.citizenId })).ok, false);

    const up = await call(1, 'sb-shops:staff', { shop: 'pippins', action: 'grade', citizenId: clerk.citizenId, grade: 1 });
    assert.equal(up.ok, true, up.reason);
    assert.equal(clerk.data.job.grade, 1);
    assert.equal((await call(1, 'sb-shops:staff', { shop: 'pippins', action: 'grade', citizenId: clerk.citizenId, grade: 2 })).ok, false, 'not up to the boss grade');

    const hiring = call(1, 'sb-shops:staff', { shop: 'pippins', action: 'hire', target: 3 });
    await answer(3, 'yes');
    const hired = await hiring;
    assert.equal(hired.ok, true, hired.reason);
    assert.equal(w.sb.getPlayer(3)!.data.job.name, 'three_broomsticks');

    const fired = await call(1, 'sb-shops:staff', { shop: 'pippins', action: 'fire', citizenId: clerk.citizenId });
    assert.equal(fired.ok, true, fired.reason);
    assert.notEqual(clerk.data.job.name, 'three_broomsticks');
  });

  it('lets a Shop Assistant see the staff list and hand in their notice', async () => {
    await start();
    await adult(1);
    await adult(2);
    w.sb.getPlayer(1)!.money.set('gringotts', coins(100), 'test');
    await visit(1, 'high_street_5');
    await call(1, 'sb-shops:deed', { shop: 'high_street_5', action: 'buy' });
    spots.set(2, { ...here, x: 4000 });
    const hire = call(1, 'sb-shops:staff', { shop: 'high_street_5', action: 'hire', target: 2 });
    await answer(2, 'yes');
    assert.equal((await hire).ok, true);
    await visit(2, 'high_street_5');
    const view = opened(2).at(-1);
    assert.equal(view.staff.manage, false);
    assert.equal(view.can.staff, false);
    assert.equal((await call(2, 'sb-shops:staff', { shop: 'high_street_5', action: 'quit' })).ok, true);
    assert.deepEqual(getShops()!.get('high_street_5')!.staff, []);
  });

  it('shows everyone at the counter the shelves as they are, and keeps the till and ledger in step', async () => {
    await start();
    await adult(1);
    await adult(2);
    await adult(3);
    const boss = w.sb.getPlayer(1)!;
    boss.setJob('three_broomsticks', 2);
    boss.items.add('butterbeer', 3);
    w.sb.getPlayer(2)!.money.set('purse', coins(5), 'test');
    await visit(1, 'pippins');
    await visit(3, 'pippins');
    const slot = boss.items.list().find((i) => i.name === 'butterbeer')!.slot;
    assert.equal((await call(1, 'sb-shops:stock', { shop: 'pippins', slot, count: 3, price: coins(0, 2) })).ok, true);
    await visit(2, 'pippins');

    const pushes = () => w.host.players.get(3)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'shops:refresh').map((e) => e.payload.payload);
    const before = pushes().length;
    const mine = () => w.host.players.get(2)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'shops:refresh').length;
    const minesBefore = mine();
    // Several quick sales go to the database as one write per burst, with their ledger lines.
    for (let i = 0; i < 3; i++) assert.equal((await call(2, 'sb-shops:buy', { shop: 'pippins', basket: [{ item: 'butterbeer', count: 1 }], total: coins(0, 2), pay: 'purse' })).ok, true);
    await new Promise((r) => setTimeout(r, 5));
    await flush();
    assert.ok(pushes().length > before, 'the other customer saw the shelves change');
    assert.equal(pushes().at(-1).shelves.some((s: { item: string }) => s.item === 'butterbeer'), false, 'sold out, so off the shelves');
    assert.equal(mine(), minesBefore, 'the buyer gets their view in the answer, not twice');

    const till = getShops()!.get('pippins')!.till;
    const view = (await call(1, 'sb-shops:view', { shop: 'pippins', tab: 'till' })).view;
    assert.equal(view.till.balance, till);
    assert.equal(view.till.ledger.length, 6, 'three sales and three levies, newest first');
    assert.equal(view.till.ledger[0].kind, 'levy');
    await w.shops!.flush();
    const lines = await w.core.db.selectFrom('sb_shop_ledger' as never).selectAll().execute() as { kind: string; balance: number }[];
    assert.equal(lines.length, 6);
    assert.equal(Number(lines.at(-1)!.balance), till, 'the last ledger line matches the till');
    const row = (await w.core.db.selectFrom('sb_shop_state' as never).selectAll().execute() as { shop_id: string; till: number; stock: string }[]).find((r) => r.shop_id === 'pippins')!;
    assert.equal(Number(row.till), till);
    assert.equal(JSON.parse(row.stock)[0].count, 0);
  });
});

describe('sb-shops config: what ships with it', () => {
  it('keeps new price lists and ready-made shops under an owner\'s own file', () => {
    // A file from before clothiers and pubs: four price lists, nothing else.
    const old = { levy: 0.05, catalogues: { honeydukes: { label: 'Sweets by Flume', items: { chocolate_frog: '9s' } } }, shops: [] };
    const merged = shopsSchema.safeParse(old);
    assert.ok(merged.success);
    assert.equal(merged.data.catalogues.honeydukes!.label, 'Sweets by Flume', 'theirs wins by name');
    assert.deepEqual(Object.keys(merged.data.catalogues.honeydukes!.items), ['chocolate_frog']);
    assert.equal(merged.data.catalogues.gladrags!.items.Head_020, coins(5), 'the clothiers arrive anyway');
    assert.equal(merged.data.templates.gladrags!.type, 'clothing');
    assert.equal(merged.data.consumables.items.butterbeer!.heal, 8);

    const own = shopsSchema.safeParse({ ...old, shipped: false });
    assert.ok(own.success);
    assert.deepEqual(Object.keys(own.data.catalogues), ['honeydukes']);
    assert.deepEqual(Object.keys(own.data.templates), ['honeydukes'], 'ready-made shops without their price list are not offered');

    const tuned = shopsSchema.safeParse({ consumables: { items: { butterbeer: { kind: 'drink', heal: 50 }, pumpkin_juice: false } }, templates: { hogs_head: false } });
    assert.ok(tuned.success);
    assert.equal(tuned.data.consumables.items.butterbeer!.heal, 50);
    assert.equal(tuned.data.consumables.items.pumpkin_juice, undefined);
    assert.equal(tuned.data.consumables.items.tea!.kind, 'drink');
    assert.equal(tuned.data.templates.hogs_head, undefined);

    assert.equal(shopsSchema.safeParse({ wholesale: 2 }).success, false);
    assert.equal(shopsSchema.safeParse({ shops: [{ ...SHOPS[0], type: 'weapons' }] }).success, false);
    assert.equal(shopsSchema.safeParse({ consumables: { items: { tea: { heal: 500 } } } }).success, false);
  });
});

describe('sb-shops: clothiers, food and drink', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  const PREMISES = [
    { id: 'gladrags', label: 'Gladrags Wizardwear', kind: 'ministry', type: 'clothing', catalogue: 'gladrags', spot: here },
    { id: 'broomsticks', label: 'The Three Broomsticks', kind: 'ministry', type: 'food', catalogue: 'three_broomsticks', spot: { ...here, x: 2000 } },
    { id: 'tailor', label: 'Twilfitt and Tatting\'s', kind: 'deed', type: 'clothing', catalogue: 'malkins', deedPrice: '10g', spot: { ...here, x: 4000 } },
  ];
  const X: Record<string, number> = { gladrags: 0, broomsticks: 2000, tailor: 4000 };
  const spots = new Map<number, typeof here>();
  /** What the pretend game was asked to do. */
  const drawn: { source: number; slot: string; gear: string | null }[] = [];
  const healed: { source: number; percent: number }[] = [];
  const put: string[] = [];
  const start = async (shops: Record<string, unknown> = {}) => {
    spots.clear(); drawn.length = 0; healed.length = 0; put.length = 0;
    w = await boot({
      school: { allowMatureStudents: true },
      resources: ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-shops'],
      shops: { shops: PREMISES, ...shops },
      shopsWorld: {
        where: (s) => spots.get(s) ?? here,
        tryOn: (source, slot, gear) => { drawn.push({ source, slot, gear }); return true; },
        heal: (source, percent) => { healed.push({ source, percent }); return true; },
        wear: (_p, item) => { put.push(item); return true; },
      },
    });
  };
  const visit = async (id: number, shop: string) => {
    spots.set(id, { ...here, x: X[shop]! });
    await w.host.command(id, '/shop');
  };
  let cbId = 1000;
  const call = async (player: number, name: string, input: unknown) => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name, input });
    await flush();
    const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return reply.ok ? reply.result : { ok: false, reason: reply.error };
  };
  const ask = (id: number) => w.host.players.get(id)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'ui').at(-1)?.payload.payload;
  const answer = async (id: number, value: unknown) => {
    await flush();
    await w.host.callClient(id, 'spellbox:uiResult', { id: ask(id).id, value });
    await flush();
  };
  const opened = (id: number) => w.host.players.get(id)!.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === 'shops:open').map((e) => e.payload.payload);
  const said = (id: number) => w.host.players.get(id)!.chat.join('\n');

  it('fills a clothier from GearIDs, sorted by where things are worn', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    await visit(1, 'gladrags');
    const view = opened(1).at(-1);
    assert.equal(view.shop.type, 'clothing');
    assert.equal(view.fitting, true);
    assert.equal(view.shelves.length, 67);
    const hat = view.shelves.find((s: { item: string }) => s.item === 'hat_top');
    assert.ok(hat, 'the Stylish Top Hat is the wardrobe\'s own hat_top');
    assert.deepEqual([hat.label, hat.group, hat.wear, hat.price], ['Stylish Top Hat', 'head', 'head', coins(5)]);
    assert.deepEqual(w.sb.items.get('gear_head_055')?.gear, { slot: 'head', id: 'Head_055' });
    assert.deepEqual([...new Set(view.shelves.map((s: { group: string }) => s.group))].sort(), ['back', 'face', 'hands', 'head', 'neck', 'outfit']);
    assert.equal(getShops()!.get('gladrags')!.type, 'clothing');
  });

  it('draws what you try on, and takes it off when you leave without buying', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    await visit(1, 'gladrags');
    const on = await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'hat_top' });
    assert.equal(on.ok, true, on.reason);
    assert.deepEqual(on.view.trying, { head: 'hat_top' });
    assert.deepEqual(drawn.at(-1), { source: 1, slot: 'head', gear: 'Head_020' });
    // Another hat takes its place; a scarf goes on as well.
    await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'gear_head_055' });
    const two = await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'scarf_wool' });
    assert.deepEqual(two.view.trying, { head: 'gear_head_055', neck: 'scarf_wool' });
    // The same piece again takes it off.
    const off = await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'scarf_wool' });
    assert.deepEqual(off.view.trying, { head: 'gear_head_055' });
    assert.deepEqual(drawn.at(-1), { source: 1, slot: 'neck', gear: null });
    assert.equal((await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'chocolate_frog' })).ok, false, 'only what is on these shelves, and only clothes');

    assert.equal(w.sb.getPlayer(1)!.items.count('gear_head_055'), 0, 'trying on gives nothing');
    await call(1, 'sb-shops:close', { shop: 'gladrags' });
    assert.deepEqual(drawn.at(-1), { source: 1, slot: 'head', gear: null }, 'it comes off at the door');
    assert.equal((await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'hat_top' })).ok, false, 'not from the street');
  });

  it('puts bought clothes in the satchel, and on you if you had them on', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    const p = w.sb.getPlayer(1)!;
    p.money.set('purse', coins(10), 'test');
    await visit(1, 'gladrags');
    await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'hat_top' });
    await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'scarf_wool' });
    const r = await call(1, 'sb-shops:buy', { shop: 'gladrags', basket: [{ item: 'hat_top', count: 1 }, { item: 'gloves_leather_black', count: 1 }], total: coins(5) + coins(1, 6), pay: 'purse' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(p.items.count('hat_top'), 1);
    assert.equal(p.items.count('gloves_leather_black'), 1);
    assert.deepEqual(put, ['hat_top'], 'only the piece that was on is worn out of the shop');
    assert.deepEqual(r.view.trying, { neck: 'scarf_wool' }, 'the scarf they did not buy is still only tried on');
    assert.equal(p.money.get('purse'), coins(10) - coins(6, 6));
  });

  it('leaves the looking glass out when try-on is off', async () => {
    await start({ clothing: { tryOn: false } });
    await playable(w, 1, 'acc-1', 'female mature');
    await visit(1, 'gladrags');
    assert.equal(opened(1).at(-1).fitting, false);
    assert.equal((await call(1, 'sb-shops:tryon', { shop: 'gladrags', item: 'hat_top' })).ok, false);
    assert.equal(drawn.length, 0);
  });

  it('makes food and drink usable: a moment to have it, a little health back', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    const p = w.sb.getPlayer(1)!;
    p.money.set('purse', coins(1), 'test');
    await visit(1, 'broomsticks');
    const view = opened(1).at(-1);
    assert.equal(view.fitting, false, 'no looking glass in a pub');
    const beer = view.shelves.find((s: { item: string }) => s.item === 'butterbeer');
    assert.deepEqual([beer.group, beer.heal], ['drink', 8]);
    assert.equal(view.shelves.find((s: { item: string }) => s.item === 'beef_stew').group, 'food');
    const r = await call(1, 'sb-shops:buy', { shop: 'broomsticks', basket: [{ item: 'butterbeer', count: 2 }], total: coins(0, 4), pay: 'purse' });
    assert.equal(r.ok, true, r.reason);

    const slot = p.items.list().find((i) => i.name === 'butterbeer')!.slot;
    // Walking off before it's finished: nothing is drunk.
    const spilt = w.sb.items.use(p, slot);
    await flush();
    assert.equal(ask(1).kind, 'progress');
    await answer(1, false);
    assert.equal(await spilt, false);
    assert.equal(p.items.count('butterbeer'), 2);
    assert.equal(healed.length, 0);

    const drunk = w.sb.items.use(p, slot);
    await answer(1, true);
    assert.equal(await drunk, true);
    assert.equal(p.items.count('butterbeer'), 1);
    assert.deepEqual(healed, [{ source: 1, percent: 8 }]);
  });

  it('keeps firewhisky from students', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female');
    const p = w.sb.getPlayer(1)!;
    assert.equal(p.data.stage, 'student');
    p.money.set('purse', coins(2), 'test');
    await visit(1, 'broomsticks');
    assert.equal(opened(1).at(-1).me.ofAge, false);
    const no = await call(1, 'sb-shops:buy', { shop: 'broomsticks', basket: [{ item: 'firewhisky', count: 1 }], total: coins(0, 7), pay: 'purse' });
    assert.equal(no.ok, false);
    assert.equal(p.items.count('firewhisky'), 0);
    // One slipped to them by an older student stays corked too.
    p.items.add('firewhisky', 1);
    assert.equal(await w.sb.items.use(p, p.items.list().find((i) => i.name === 'firewhisky')!.slot), false);
    assert.equal(p.items.count('firewhisky'), 1);
  });

  it('leaves food alone when consumables are off', async () => {
    await start({ consumables: { enabled: false } });
    await playable(w, 1, 'acc-1', 'female mature');
    const p = w.sb.getPlayer(1)!;
    p.items.add('butterbeer', 1);
    assert.equal(await w.sb.items.use(p, p.items.list().find((i) => i.name === 'butterbeer')!.slot), false);
    assert.equal(p.items.count('butterbeer'), 1);
  });

  it('lets a Proprietor order stock from the supplier out of the till', async () => {
    await start({ wholesale: 0.5, levy: 0 });
    await playable(w, 1, 'acc-1', 'female mature');
    await playable(w, 2, 'acc-2', 'female mature');
    const owner = w.sb.getPlayer(1)!;
    owner.money.set('gringotts', coins(10), 'test');
    owner.money.set('purse', coins(10), 'test');
    await visit(1, 'tailor');
    assert.equal((await call(1, 'sb-shops:deed', { shop: 'tailor', action: 'buy' })).ok, true);
    const view = (await call(1, 'sb-shops:view', { shop: 'tailor', tab: 'stock' })).view;
    assert.equal(view.can.order, true);
    const robe = view.supply.find((x: { item: string }) => x.item === 'robe_traditional');
    assert.deepEqual([robe.list, robe.cost], [coins(3), Math.round(coins(3) / 2)]);

    const broke = await call(1, 'sb-shops:order', { shop: 'tailor', item: 'robe_traditional', count: 2, price: robe.cost });
    assert.equal(broke.ok, false, 'an empty till orders nothing');
    await call(1, 'sb-shops:till', { shop: 'tailor', action: 'deposit', amount: coins(5) });
    assert.equal((await call(1, 'sb-shops:order', { shop: 'tailor', item: 'robe_traditional', count: 2, price: 1 })).ok, false, 'at the price on the page only');
    assert.equal((await call(1, 'sb-shops:order', { shop: 'tailor', item: 'butterbeer', count: 1, price: 1 })).ok, false, 'only what the supplier carries');
    const ok = await call(1, 'sb-shops:order', { shop: 'tailor', item: 'robe_traditional', count: 2, price: robe.cost });
    assert.equal(ok.ok, true, ok.reason);
    const shop = getShops()!.get('tailor')!;
    assert.equal(shop.till, coins(5) - 2 * robe.cost);
    assert.deepEqual(shop.stock, [{ item: 'robe_traditional', count: 2, price: coins(3) }]);
    assert.equal(ok.view.till.ledger[0].kind, 'supply');

    // A customer buys one, tries it on first, and the takings land in the till.
    const buyer = w.sb.getPlayer(2)!;
    buyer.money.set('purse', coins(5), 'test');
    await visit(2, 'tailor');
    assert.equal(opened(2).at(-1).can.order, false);
    assert.equal(opened(2).at(-1).supply, null);
    assert.equal((await call(2, 'sb-shops:order', { shop: 'tailor', item: 'robe_traditional', count: 1, price: robe.cost })).ok, false);
    assert.equal((await call(2, 'sb-shops:tryon', { shop: 'tailor', item: 'robe_traditional' })).ok, true);
    assert.equal((await call(2, 'sb-shops:buy', { shop: 'tailor', basket: [{ item: 'robe_traditional', count: 1 }], total: coins(3), pay: 'purse' })).ok, true);
    assert.equal(getShops()!.get('tailor')!.till, coins(8) - 2 * robe.cost);
    assert.deepEqual(put, ['robe_traditional']);
  });

  it('puts up a ready-made shop, remembers what it is for, and restocks it from a list', async () => {
    await start({ shops: [] });
    await playable(w, 1, 'acc-owner', 'female mature');
    const making = w.host.command(1, '/shopadmin create');
    await flush();
    assert.ok(ask(1).items.some((i: { value: string }) => i.value === 'hogs_head'), 'the ready-made shops are offered first');
    await answer(1, 'hogs_head');
    await answer(1, '');
    await making;
    const pub = getShops()!.get('the_hog_s_head')!;
    assert.deepEqual([pub.label, pub.kind, pub.type, pub.catalogue], ["The Hog's Head", 'ministry', 'food', 'hogs_head']);
    assert.equal(pub.stock.length, 6);

    await w.host.command(1, '/shopadmin restock the_hog_s_head honeydukes');
    assert.equal(getShops()!.get('the_hog_s_head')!.stock.length, 18);
    await w.host.command(1, '/shopadmin type the_hog_s_head general');
    assert.equal(getShops()!.get('the_hog_s_head')!.type, 'general');
    await w.shops!.flush();
    const row = (await w.core.db.selectFrom('sb_shops' as never).selectAll().execute() as { id: string; type: string; catalogue: string }[]).find((r) => r.id === 'the_hog_s_head')!;
    assert.deepEqual([row.type, row.catalogue], ['general', 'honeydukes']);
    assert.match(said(1), /Added 12 lines from Honeydukes/);
  });
});
