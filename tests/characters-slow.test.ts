import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, type World } from './harness.js';
import { connect, FakeGame, startClient } from './fake-client.js';

/* The character screen when the server is slow to hand over the list: it says so, and offers a way on. */

let w: World;
afterEach(async () => { await w?.stop(); });

const sent = (game: FakeGame, event: string) => game.view('sb-characters').received.filter((r) => r.event === event);

async function joined(list: () => Promise<unknown>) {
  w = await boot({ resources: ['sb-characters'] });
  const real = w.core.players.repo.list.bind(w.core.players.repo);
  // The roster read is what the screen waits on.
  w.core.players.repo.list = (async (accountId: string) => { await list(); return real(accountId); }) as never;
  const game = await startClient(['sb-core', 'sb-ui', 'sb-characters']);
  game.page(game.view('sb-characters'), 'ready'); // the page has loaded
  const p = w.host.join(1, 'acc-1');
  connect(game, w.host, p);
  await flush();
  return { game, p };
}

describe('sb-characters: a slow or failing list', () => {
  it('opens with a waiting screen instead of leaving the player in the world with nothing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { game } = await joined(() => gate);
    assert.equal(sent(game, 'characters').length, 0, 'the list is still on its way');
    assert.deepEqual(game.captured(), [], 'nothing on screen yet: a quick list should never flash a spinner');
    await game.advance(3000);
    await flush();
    assert.equal(sent(game, 'charactersLoading').length, 1);
    assert.ok(game.captured().some((c) => c.startsWith('sb-characters view')), 'the screen has the mouse while it waits');
    release();
    await flush();
    await flush();
    assert.ok(sent(game, 'characters').length >= 1, 'and the list replaces it when it comes');
    assert.equal(sent(game, 'charactersFailed').length, 0);
  });

  it('says so when the list never comes, and tries again when asked', async () => {
    let broken = true;
    const { game } = await joined(async () => { if (broken) throw new Error('database is gone'); });
    await game.advance(3000);
    await flush();
    // Three tries, a little apart, before it gives up.
    for (let i = 0; i < 6 && !sent(game, 'charactersFailed').length; i++) { await game.advance(3500); await flush(); }
    assert.equal(sent(game, 'charactersFailed').length, 1);
    assert.equal(sent(game, 'characters').length, 0);

    broken = false;
    // (The test runs the three tries in no real time at all, so let the server's rate limit refill first.)
    await new Promise((r) => setTimeout(r, 1100));
    game.page(game.view('sb-characters'), 'retryCharacters');
    await flush();
    await flush();
    assert.equal(sent(game, 'charactersLoading').length, 2);
    assert.ok(sent(game, 'characters').length >= 1);
  });

  it('stays out of the way when the list arrives promptly', async () => {
    const { game } = await joined(async () => {});
    assert.ok(sent(game, 'characters').length >= 1);
    await game.advance(5000);
    await flush();
    assert.equal(sent(game, 'charactersLoading').length, 0);
  });

  it('never takes the login screen\'s cue away from it, whichever script starts first', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const game = new FakeGame();
    await game.start('sb-core');
    await game.start('sb-ui');
    // The server's first word arrives before either screen's script is up.
    game.push('login', { screen: 'pin', username: 'ada', spellboxId: 'SB-7KQ2MX', sessionId: 1, pin: { min: 4, max: 6 }, passwordMin: 8, allowRegistration: true });
    await game.start('sb-characters');
    await game.start('sb-login');
    game.page(game.view('sb-login'), 'ready');
    await flush();
    assert.deepEqual(game.view('sb-login').received.filter((r) => r.event === 'login').map((r) => r.payload.screen), ['pin']);
  });
});
