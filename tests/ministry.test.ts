import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getMinistry, withOwnDatabase, type EyeOption, type SpellBoxPlayer } from '@spellbox/sdk';
import { FakeGame } from './fake-client.js';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { register } from '../resources/sb-ministry/server/register.js';
import { defaults, schema } from '../resources/sb-ministry/server/config.js';
import { createStore } from '../resources/sb-ministry/server/store.js';
import en from '../resources/sb-ministry/locales/en.json' with { type: 'json' };

describe('Ministry register', () => {
  let w: World;
  let m: Awaited<ReturnType<typeof register>>;
  afterEach(async () => { m?.stop(); await w?.stop(); });
  const prompts = (id: number) => w.host.players.get(id)!.pushed('ui');
  async function answer(id: number, value: string | null) {
    const req = prompts(id).at(-1);
    assert.ok(req, 'missing prompt for ' + id);
    await w.host.callClient(id, 'spellbox:uiResult', { id: req.id, value });
    await flush();
  }
  async function start(grade = 1, override = {}) {
    w = await boot({ resources: ['sb-characters'] });
    const sb = withOwnDatabase(acrossResources(w.sb));
    const store = await createStore(sb);
    const state = { time: Date.now(), world: 0, x: 5 };
    m = await register(sb, { store, resourceDir: w.dir, config: { ...defaults, ...override }, now: () => state.time,
      where: s => ({ area: 'hall', world: s === 2 ? state.world : 0, x: s === 2 ? state.x : 0, y: 0, z: 0 }) });
    w.exports['sb-ministry'] = { ministry: m.api };
    await playable(w, 1, 'clerk');
    await playable(w, 2, 'applicant');
    const a = w.sb.getPlayer(1)!, b = w.sb.getPlayer(2)!;
    a.setStage('graduate');
    assert.ok(a.setJob('ministry', grade).ok);
    a.setDuty(true);
    b.setStage('student');
    b.money.set('purse', coins(5), 'test');
    await flush();
    async function choose(kind: string, source = 1) {
      const done = w.host.command(source, '/ministry');
      await flush();
      await answer(source, b.citizenId);
      await answer(source, kind);
      return { done };
    }
    return { a, b, store, state, choose, api: getMinistry()!, balance: () => b.money.get('purse') };
  }
  it('validates nested overrides and coin strings', () => {
    assert.ok(schema.safeParse({ types: { broom: { fee: '2s' } } }).success);
    for (const bad of [{ types: { fake: {} } }, { account: 'other' }, { exam: { pass: 4 } },
      { types: { trade: { days: 0 } } }, { types: { broom: { fee: '-1s' } } }]) {
      assert.equal(schema.safeParse(bad).success, false);
    }
  });
  it('charges once, returns synchronous copies, expires at the boundary and keeps history on renewal', async () => {
    const { b, choose, api, balance, state } = await start();
    const before = balance();
    const { done } = await choose('broom');
    const offer = prompts(2).at(-1);
    await answer(2, 'yes');
    await done;
    await w.host.callClient(2, 'spellbox:uiResult', { id: offer.id, value: 'yes' });
    assert.equal(balance(), before - coins(0, 5));
    assert.match(w.host.players.get(2)!.pushed('notify').at(-1).message, /Broom licence.*issued/);
    assert.equal(api.has(b, 'broom'), true);
    const first = api.list(b)[0]!;
    state.time = first.expiresAt;
    first.expiresAt++;
    assert.equal(api.has(b, 'broom'), false);
    const renewal = await choose('broom');
    await answer(2, 'yes');
    await renewal.done;
    assert.notEqual(api.list(b)[0]!.id, first.id);
    const history = await w.sb.database.db.selectFrom('sb_ministry_licences').selectAll().execute();
    assert.equal(history.length, 2);
  });
  it('checks stage, duty, area, offer deadline and cancellation at payment', async () => {
    const { a, b, choose, api, state, balance } = await start();
    await (await choose('trade')).done;
    assert.equal(prompts(2).length, 0);
    for (const change of ['duty', 'world', 'distance', 'time', 'cancel']) {
      a.setDuty(true);
      state.world = 0;
      state.x = 1;
      const { done } = await choose('broom');
      if (change === 'duty') a.setDuty(false);
      if (change === 'world') state.world = 1;
      if (change === 'distance') state.x = 301;
      if (change === 'time') state.time += 60000;
      await answer(2, change === 'cancel' ? null : 'yes');
      await done;
      assert.deepEqual(api.list(b), []);
      assert.equal(balance(), coins(5));
    }
  });
  it('locks out a competing clerk and rejects a changed life stage', async () => {
    const { b, choose, api, balance } = await start();
    await playable(w, 3, 'other');
    const other = w.sb.getPlayer(3)!;
    other.setStage('graduate');
    other.setJob('ministry', 1);
    other.setDuty(true);
    b.setStage('graduate');
    const first = await choose('trade');
    const count = prompts(2).length;
    await (await choose('trade', 3)).done;
    assert.equal(prompts(2).length, count);
    b.setStage('student');
    await answer(2, 'yes');
    await first.done;
    assert.equal(balance(), coins(5));
    assert.deepEqual(api.list(b), []);
  });
  it('the shared payment menu returns focus and a dismissal never charges', async () => {
    const { choose, balance } = await start();
    const { done } = await choose('broom');
    const game = new FakeGame();
    await game.start('sb-core');
    await game.start('sb-ui');
    await game.advance(200);
    const hud = game.view('sb-ui');
    const offer = prompts(2).at(-1);
    const replies: any[] = [];
    game.toServer = (event, payload) => { if (event === 'spellbox:uiResult') replies.push(payload); };
    game.push('ui', offer);
    await game.advance(10);
    assert.ok(hud.focus > 0);
    const menu = hud.received.filter(x => x.event === 'menu').at(-1)!.payload;
    assert.equal(menu.title, en['ministry.broom']);
    game.page(hud, 'menuResult', { id: menu.id, value: null });
    await game.advance(20);
    assert.deepEqual(game.captured(), []);
    assert.equal(replies[0].id, offer.id);
    await answer(2, replies[0].value);
    await done;
    assert.equal(balance(), coins(5));
  });
  it('refunds failed writes and rejects insufficient funds', async () => {
    const { b, store, choose, balance, api } = await start();
    let writes = 0;
    store.issue = async () => { writes++; throw new Error('simulated failure'); };
    for (const funds of [0, coins(2)]) {
      b.money.set('purse', funds, 'test');
      const { done } = await choose('broom');
      await answer(2, 'yes');
      await done;
      assert.equal(balance(), funds);
      assert.deepEqual(api.list(b), []);
    }
    assert.equal(writes, 1);
  });
  it('lets the department head revoke with a reason and restores the status on reconnect', async () => {
    const { b, choose, api } = await start(3, { issueGrade: 9, revokeGrade: 9 });
    for (const value of ['yes', '  ', 'Expired training']) {
      const { done } = await choose('broom');
      await answer(value === 'yes' ? 2 : 1, value);
      await done;
      assert.equal(api.has(b, 'broom'), value !== 'Expired training');
    }
    assert.match(w.host.players.get(2)!.pushed('notify').at(-1).message, /Broom licence.*Expired training/);
    w.host.leave(2);
    await flush();
    assert.deepEqual(api.list(b), []);
    w.host.join(4, 'applicant');
    await flush();
    await w.host.command(4, '/play 1');
    await flush();
    assert.ok(api.list(w.sb.getPlayer(4)!)[0]?.revokedAt);
  });
  it('scores shuffled written answers, applies cooldown and consumes a pass only on purchase', async () => {
    const { b, store, choose, api, balance, state } = await start();
    b.setStage('graduate');
    const correct = new Set(Object.entries(en).filter(([key]) => key.endsWith('.a')).map(([, v]) => v));
    for (const pass of [false, true]) {
      const { done } = await choose('apparition');
      await answer(2, 'yes');
      const seen = new Set();
      for (let i = 0; i < 3; i++) {
        const req = prompts(2).at(-1);
        seen.add(req.subtitle);
        assert.equal(req.items.length, 3);
        assert.equal(new Set(req.items.map((item: any) => item.label)).size, 3);
        assert.equal(req.items.filter((item: any) => correct.has(item.label)).length, 1);
        assert.deepEqual(req.items.map((item: any) => item.value), ['0', '1', '2']);
        await answer(2, req.items.find((x: any) => correct.has(x.label) === pass).value);
      }
      assert.equal(seen.size, 3);
      if (pass) await answer(2, 'no');
      await done;
      assert.match(w.host.players.get(2)!.pushed('notify').at(-1).message, pass ? /3 of 3/ : /0 of 3/);
      if (!pass) {
        const count = prompts(2).length;
        await (await choose('apparition')).done;
        assert.equal(prompts(2).length, count);
        state.time += 120000;
      }
      assert.equal(balance(), coins(5));
    }
    const retry = await choose('apparition');
    await answer(2, 'yes');
    await retry.done;
    assert.equal(api.has(b, 'apparition'), true);
    assert.equal(await store.test(b.citizenId), undefined);
    assert.equal(balance(), coins(4));
  });
  it('restricts officer access, rechecks third eye selection and notifies without asking consent', async () => {
    const { a, b, choose, state } = await start();
    const { done } = await choose('broom');
    await answer(2, 'yes');
    await done;
    const id = w.sb.accounts.get(2)!.sessionId;
    const check = () => w.host.command(1, '/checklicences ' + id);
    const count = prompts(1).length;
    await check();
    assert.equal(prompts(1).length, count);
    let option!: EyeOption;
    w.exports['sb-3rdeye'] = { eye: { addGlobalPlayer(o: EyeOption) { option = o; }, remove() {} } };
    w.exports['sb-auror'] = { auror: { can(p: SpellBoxPlayer, action: string) { return p.source === 1 && action === 'records'; } } };
    m.attachEye();
    const ctx = { player: a, target: b } as Parameters<NonNullable<EyeOption['canInteract']>>[0];
    assert.ok(option.canInteract!(ctx));
    state.world = 1;
    await option.onSelect!(ctx);
    assert.equal(prompts(1).length, count);
    state.world = 0;
    a.setDuty(false);
    await check();
    assert.equal(prompts(1).length, count);
    a.setDuty(true);
    const read = check();
    await flush();
    const result = prompts(1).at(-1);
    assert.equal(result.items[0].description, 'Expires ' + new Date(state.time + 90 * 86400000).toISOString().slice(0, 10));
    assert.equal(prompts(2).length, 1);
    assert.match(w.host.players.get(2)!.pushed('notify').at(-1).message, /checked/);
    await answer(1, null);
    await read;
  });
});
