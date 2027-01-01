import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { withOwnDatabase } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { register } from '../resources/sb-mirrors/server/register.js';
import { defaults } from '../resources/sb-mirrors/server/config.js';
import { createStore } from '../resources/sb-mirrors/server/store.js';

describe('two-way mirrors', () => {
  let w: World;
  let mirrors: Awaited<ReturnType<typeof register>>;
  let n = 0;
  afterEach(async () => { mirrors?.stop(); await w?.stop(); });
  async function act(source: number, op: string, args = {}) {
    const id = ++n;
    await w.host.callClient(source, 'spellbox:cb', { id, name: 'sb-mirrors:act', input: { op, ...args } });
    await flush();
    const r = w.host.players.get(source)!.events.find(e => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return r.ok ? r.result : { ok: false, reason: r.error };
  }
  async function start(config = {}) {
    w = await boot({ resources: ['sb-characters'] });
    const sb = withOwnDatabase(acrossResources(w.sb));
    const state = { now: Date.now(), world: 0 };
    mirrors = await register(sb, { resourceDir: w.dir, config: { ...defaults, ...config }, now: () => state.now,
      where: source => ({ x: source, y: 0, z: 0, area: 'hall', world: source === 1 ? 0 : state.world }) });
    await playable(w, 1, 'acc-one');
    await playable(w, 2, 'acc-two');
    const a = w.sb.getPlayer(1)!, b = w.sb.getPlayer(2)!;
    for (const p of [a, b]) assert.ok(p.items.add(defaults.item, 1));
    return { a, b, state, sb, to: { peer: b.citizenId }, from: { peer: a.citizenId } };
  }
  it('requires a saved caller, protects names and refuses stale answers', async () => {
    const { a, b, to, from } = await start();
    const refused = await act(1, 'call', to);
    assert.equal(refused.ok, false);
    assert.ok((await act(2, 'add', from)).ok);
    assert.equal((await act(2, 'open')).contacts[0].known, '');
    const attempts = await Promise.all([act(1, 'call', to), act(1, 'call', to)]);
    assert.equal(attempts.filter(r => r.ok).length, 1);
    const call = mirrors.api.current(b)!.id;
    assert.equal((await act(1, 'answer', { call })).ok, false);
    assert.ok((await act(2, 'answer', { call })).ok);
    assert.equal(mirrors.api.current(a)?.phase, 'connected');
    assert.ok((await act(2, 'block', from)).ok);
    assert.equal(mirrors.api.current(a), undefined);
    assert.equal((await act(2, 'answer', { call })).ok, false);
    assert.deepEqual(await act(1, 'call', to), refused);
    assert.deepEqual(await act(1, 'send', { ...to, body: 'Hi', request: 'blocked-1' }), refused);
  });
  it('expires calls, checks inventory and publishes one end per call', async () => {
    const { a, b, to, from, state } = await start();
    const ended: string[] = [];
    w.sb.on('mirrors:ended', (_, reason) => { ended.push(reason); });
    await act(2, 'add', from);
    assert.ok((await act(1, 'call', to)).ok);
    state.now += 26000;
    assert.equal(mirrors.api.current(a), undefined);
    await act(1, 'call', to);
    b.items.remove(defaults.item, 1);
    assert.equal(mirrors.api.current(a), undefined);
    assert.equal((await act(2, 'open')).close, true);
    assert.deepEqual(ended, ['timeout', 'unavailable']);
  });
  it('serialises offline delivery, deduplicates retries and ages only opened pages', async () => {
    const { a, b, to, sb } = await start({ inboxLimit: 1 });
    const store = await createStore(sb);
    w.host.leave(2);
    await flush();
    const line = { ...to, body: 'At dusk.', request: 'request-1' };
    const responses = await Promise.all([act(1, 'send', line), act(1, 'send', line)]);
    assert.ok(responses.every(r => r.ok));
    assert.equal((await act(1, 'send', { ...line, request: 'request-2' })).ok, false);
    await act(1, 'page');
    const future = '2100-01-01T00:00:00.000Z';
    await store.prune(future);
    assert.equal(await store.inboxCount(b.citizenId, true), 1);
    w.host.join(3, 'acc-two');
    await flush();
    await w.host.command(3, '/play 1');
    assert.equal((await act(3, 'open')).unread, 1);
    const page = await act(3, 'page', { peer: a.citizenId });
    assert.equal(page.lines[0].body, line.body);
    assert.equal(page.unread, 0);
    assert.ok((await act(1, 'send', { ...line, request: 'request-2' })).ok);
    assert.equal((await act(3, 'page')).unread, 0);
    await store.prune(future);
    assert.equal(await store.inboxCount(b.citizenId), 0);
  });
  it('checks both worlds again after consent and saves both names together', async () => {
    const { a, b, state } = await start();
    async function accept(world: number) {
      const prompt = w.host.command(1, '/mirror exchange ' + w.sb.accounts.get(2)!.sessionId);
      await flush();
      const ask = w.host.players.get(2)!.pushed('ui').at(-1);
      assert.equal(ask.kind, 'menu');
      state.world = world;
      await w.host.callClient(2, 'spellbox:uiResult', { id: ask.id, value: 'yes' });
      await prompt;
      await flush();
    }
    await accept(1);
    assert.equal((await act(1, 'open')).contacts.length, 0);
    state.world = 0;
    await accept(0);
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const row = (await act(p.source, 'open')).contacts[0];
      assert.equal(row.peer, q.citizenId);
      assert.match(row.known, /Ada/);
    }
  });
  it('rejects forged operations and excess messages', async () => {
    const { to, from } = await start({ messagesPerMinute: 1 });
    assert.equal((await act(1, 'add', from)).ok, false);
    assert.equal((await act(1, 'send', { ...to, body: 'x'.repeat(241), request: 'too-long' })).ok, false);
    assert.ok((await act(1, 'send', { ...to, body: 'Hi', request: 'first-123' })).ok);
    assert.equal((await act(1, 'send', { ...to, body: 'Hi', request: 'second-123' })).ok, false);
    assert.equal((await act(2, 'open')).unread, 1);
  });
});
