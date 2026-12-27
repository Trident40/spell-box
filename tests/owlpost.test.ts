import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getOwlPost, withOwnDatabase } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { bundle, startClient } from './fake-client.js';
import { register } from '../resources/sb-owlpost/server/register.js';
import { createStore } from '../resources/sb-owlpost/server/store.js';

const here = { area: 'Overland', x: 0, y: 0, z: 0 };
const office = { ...here, id: 'tower', label: 'Tower' };
describe('Owl Post', () => {
  let w: World;
  let request = 0;
  afterEach(async () => { await w?.stop(); });
  async function call(source: number, action: string, input: unknown = {}) {
    const id = ++request;
    await w.host.callClient(source, 'spellbox:cb', { id, name: 'sb-owlpost:' + action, input });
    await flush();
    const r = w.host.players.get(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return r.ok ? r.result : { ok: false, reason: r.error };
  }
  async function start(config: unknown = {}, same = false) {
    w = await boot({ resources: ['sb-characters', 'sb-inventory'] });
    const sb = withOwnDatabase(acrossResources(w.sb));
    const store = await createStore(sb);
    const options = { resourceDir: w.dir, store, config, inventory: () => true, where: () => here };
    w.exports['sb-owlpost'] = { owlPost: await register(sb, options) };
    const api = getOwlPost()!;
    await playable(w, 1, 'acc-owner');
    const client = w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, same ? '/newchar Ada Pennyfeather' : '/newchar Ben Finch');
    await w.host.command(2, '/play 1');
    await flush();
    const a = w.sb.getPlayer(1)!;
    const b = w.sb.getPlayer(2)!;
    a.money.set('purse', coins(3), 'test');
    const to = b.citizenId;
    const send = (extra = {}) => call(1, 'send', { to, body: 'A letter', ...extra });
    return { sb, store, api, a, b, client, to, send, options };
  }

  it('delivers by unique full name, logs postage, updates unread and allows deletion', async () => {
    const { a, to, api, client, send } = await start();
    const r = await send({ to: '  bEN   finch ', body: '  Hello   there ' });
    assert.ok(r.ok, r.reason);
    assert.equal(a.money.get('purse'), coins(3, -3));
    assert.ok((await w.sb.money.history(a.citizenId)).some((l) => l.reason === 'Owl Post: letter to Ben Finch'));
    assert.match(client.pushed('notify').at(-1).message, /An owl lands.*Ada/);
    assert.equal(client.pushed('owlpost:changed').at(-1).unread, 1);
    assert.equal(await api.unread(to), 1);
    const [letter] = (await call(2, 'open')).letters;
    assert.equal(letter.body, 'Hello there');
    assert.equal((await call(1, 'delete', letter)).ok, false);
    assert.ok((await call(2, 'read', letter)).ok);
    assert.equal(await api.unread(to), 0);
    assert.ok((await call(2, 'delete', letter)).ok);
    assert.deepEqual((await call(2, 'open')).letters, []);
  });

  it('keeps strangers out of suggestions but resolves a typed full name', async () => {
    const { send, to } = await start();
    const before = await call(1, 'open');
    assert.deepEqual(before.people, []);
    assert.ok(!JSON.stringify(before).includes(to));
    assert.ok(!JSON.stringify(before).includes('Ben Finch'));
    assert.ok((await send({ to: 'Ben Finch' })).ok);
    assert.deepEqual((await call(1, 'open')).people, [{ id: to, name: 'Ben Finch' }]);
  });

  it('rejects oversized raw fields before whitespace normalization', async () => {
    const { send } = await start({ limits: { body: 5000, subject: 10 } });
    for (const extra of [{ to: ' '.repeat(161) }, { body: ' '.repeat(16000) + 'a' },
      { subject: ' '.repeat(41) }, { items: [{ name: 'x'.repeat(161), slot: 1, count: 1 }] }]) {
      assert.equal((await send(extra)).reason, 'request rejected');
    }
  });

  it('finds offline correspondents and gives just one count on return', async () => {
    const { send, client } = await start();
    await w.sb.characters.logout(2);
    assert.ok((await send()).ok);
    assert.ok((await send({ to: 'Ben Finch' })).ok);
    await w.host.command(2, '/play 1');
    await flush();
    assert.deepEqual(client.pushed('notify').map((r) => r.message).filter((m) => /owl/i.test(m)), ['Unread letters in your owlery: 2.']);
  });

  it('refuses ambiguous and unknown names and self', async () => {
    const { a, send } = await start({}, true);
    assert.match((await send({ to: 'Ada Pennyfeather' })).reason, /More than one/);
    assert.match((await send({ to: 'Nobody Here' })).reason, /citizen ID/);
    assert.match((await send({ to: a.citizenId })).reason, /yourself/);
  });

  it('refuses bad text and insufficient funds', async () => {
    const { a, send, api, to } = await start({ limits: { body: 10, subject: 3 } });
    for (const d of [{ body: '  ' }, { body: 'x'.repeat(11) }, { subject: 'abcd' }]) assert.equal((await send(d)).ok, false);
    assert.equal(a.money.get('purse'), coins(3));
    a.money.set('purse', 0, 'test');
    assert.match((await send()).reason, /purse/);
    assert.equal(await api.unread(to), 0);
  });

  it('serializes sends, drops only opened letters and limits successful sends', async () => {
    const { send, a, api, to } = await start({ limits: { inbox: 1, perMinute: 2 } });
    const replies = await Promise.all([send(), send()]);
    assert.equal(replies.filter((r) => r.ok).length, 1);
    assert.match(replies.find((r) => !r.ok).reason, /full/);
    assert.equal(a.money.get('purse'), coins(3, -3));
    await call(2, 'read', (await call(2, 'open')).letters[0]);
    assert.ok((await send({ body: 'Second' })).ok);
    const letters = (await call(2, 'open')).letters;
    assert.equal(letters.length, 1);
    assert.equal(letters[0].body, 'Second');
    await call(2, 'read', letters[0]);
    assert.match((await send()).reason, /moment/);
    assert.ok((await api.send({ to, from: { name: 'Ministry' }, body: 'One' })).ok);
    assert.ok((await api.send({ to, body: 'Two' })).ok);
    assert.equal(await api.unread(to), 2);
  });

  it('requires an office, holds the exact stack, protects parcels and claims once', async () => {
    const { a, b, send, options } = await start({ offices: [office], limits: { inbox: 1 } });
    const name = 'chocolate_frog';
    const slot = a.items.put({ name, count: 2, metadata: { card: 7 } })!;
    const items = [{ name, count: 2, slot }];
    options.where = () => ({ ...here, x: 500 });
    assert.match((await send({ items })).reason, /Office/);
    options.where = () => here;
    options.inventory = () => false;
    assert.match((await send({ items })).reason, /unavailable/);
    options.inventory = () => true;
    assert.equal((await send({ items: [...items, ...items] })).ok, false);
    assert.ok((await send({ items })).ok);
    assert.equal(a.money.get('purse'), coins(3, -12));
    assert.equal(a.items.at(slot), null);
    const letter = (await call(2, 'open')).letters[0];
    await call(2, 'read', letter);
    assert.match((await send()).reason, /full/);
    assert.equal((await call(2, 'delete', letter)).ok, false);
    options.where = () => ({ ...here, x: 500 });
    const claims = await Promise.all([call(2, 'collect', letter), call(2, 'collect', letter)]);
    assert.equal(claims.filter((c) => c.ok).length, 1);
    assert.equal(b.items.count(name), 2);
    assert.equal(b.items.list().find((s) => s.name === name)!.metadata.card, 7);
    assert.ok((await call(2, 'delete', letter)).ok);
  });

  it('sends the configured key to each player and refuses keys the game keeps', async () => {
    const { client } = await start({ key: 'K' });
    assert.deepEqual(client.pushed('owlpost:key').at(-1), { key: 'k' });
    await w.stop();
    const fresh = await start();
    assert.deepEqual(fresh.client.pushed('owlpost:key').at(-1), { key: 'p' });
    for (const key of ['f12', 'escape', '', 'two keys', 7]) {
      await w.stop();
      await assert.rejects(start({ key }), /owlpost\.json: key/);
    }
  });

  it('accepts zero postage and rejects grants that could never fit a slot', async () => {
    const { a, api, to, send } = await start({ postage: { letter: 0 } });
    a.money.set('purse', 0, 'test');
    assert.ok((await send()).ok);
    assert.equal((await api.send({ to, body: 'Gift', items: [{ name: 'cloak_school', count: 2 }] })).ok, false);
    assert.equal(await api.unread(to), 1);
  });

  it('undoes partial collection and keeps the grant until it fits', async () => {
    const { b, api, to } = await start();
    const items = ['chocolate_frog', 'butterbeer'].map((name) => ({ name, count: 1 }));
    assert.ok((await api.send({ to, items, body: 'Gift' })).ok);
    for (let i = 1; i < b.items.size(); i++) b.items.put({ name: 'pumpkin_juice', count: 1 }, i);
    const letter = (await call(2, 'open')).letters[0];
    assert.match((await call(2, 'collect', letter)).reason, /room/);
    assert.equal(b.items.count('chocolate_frog'), 0);
    b.items.take(1);
    assert.ok((await call(2, 'collect', letter)).ok);
    assert.equal(b.items.count('chocolate_frog'), 1);
  });

  it('refunds a failed take and restores removed stacks on storage failure', async () => {
    const { a, send, store, to } = await start({ offices: [office] });
    const items = ['chocolate_frog', 'butterbeer'].map((name) => ({ name, count: 1, slot: a.items.put({ name, count: 1 })! }));
    const original = a.items.take;
    a.items.take = (slot, count) => slot === items[1]!.slot ? null : original(slot, count);
    assert.equal((await send({ items })).ok, false);
    a.items.take = original;
    store.deliver = async () => { throw new Error('simulated write failure'); };
    assert.equal((await send({ items })).ok, false);
    assert.equal(a.money.get('purse'), coins(3));
    for (const i of items) assert.equal(a.items.at(i.slot)?.count, 1);
    assert.deepEqual(await store.list(to), []);
    assert.equal((await w.sb.money.history(a.citizenId)).filter((r) => r.reason === 'Owl Post: refund').length, 2);
  });

  it('checks office permissions and reloads staff spots separately from config', async () => {
    const { sb, store } = await start({ offices: [office] });
    await w.host.command(2, '/owlpost add Garden');
    assert.deepEqual(await store.placed(), []);
    await w.host.command(1, '/owlpost add West Wing');
    const restarted = await createStore(sb);
    const [spot] = await restarted.placed();
    assert.equal(spot?.label, 'West Wing');
    await w.host.command(1, '/owlpost remove ' + spot!.id);
    assert.deepEqual(await restarted.placed(), []);
  });

  it('releases the keyboard even when composing', async () => {
    const game = await startClient(['sb-core', 'sb-ui']);
    game.startSource('sb-owlpost', await bundle('resources/sb-owlpost/client/main.ts'));
    await game.advance(200);
    game.push('owlpost:open', {});
    const v = game.view('sb-owlpost');
    assert.ok(game.typeInto(v));
    game.page(v, 'owlClose');
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey(), 'game');
  });
});
