import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { connect, startClient, type FakeGame, type FakeView } from './fake-client.js';
import type { FakePlayer } from './fake-host.js';

let w: World;
let clock = Date.parse('2026-12-16T12:00:00Z');
const start = async (accounts: Record<string, unknown> = { login: true }) => {
  clock = Date.parse('2026-12-16T12:00:00Z');
  w = await boot({ core: { accounts }, clock: () => clock });
  return w;
};
afterEach(async () => { await w?.stop(); });

let nextReq = 1;
/** What the login screen sends, and the server's answer (hashing takes real time, so wait for it). */
async function auth(p: FakePlayer, action: string, body: Record<string, unknown> = {}) {
  const id = nextReq++;
  await w.host.callClient(p.id, 'spellbox:auth', { id, action, ...body });
  for (let i = 0; i < 400; i++) {
    const r = p.events.find((e) => e.name === 'spellbox:authr' && e.payload.id === id);
    if (r?.payload.error === 'Slow down a moment.') { await pause(); return auth(p, action, body); }
    if (r) { await flush(); return r.payload as { ok: boolean; error?: string; field?: string }; }
    await new Promise((res) => setTimeout(res, 5));
  }
  throw new Error(`no answer to ${action}`);
}
const screen = (p: FakePlayer) => p.pushed('login').at(-1);
/** Lets the per-second limit on sign-in tries refill. */
const pause = () => new Promise((r) => setTimeout(r, 1050));

async function registered(id = 1, account = 'acc-1', username = 'ada', pin = '2580') {
  const p = w.host.join(id, account);
  await flush();
  const r = await auth(p, 'register', { username, password: 'lumos-maxima', pin });
  assert.ok(r.ok, r.error);
  return p;
}

describe('Spell-Box ids with the login screen off', () => {
  it('gives every player an SB id and keys characters on it', async () => {
    await start({ login: false });
    const p = await playable(w, 1, 'acc-1');
    const player = w.sb.getPlayer(1)!;
    assert.match(player.data.accountId, /^SB-[A-Z2-9]{6}$/);
    assert.deepEqual(p.pushed('login').map((l) => l.screen), ['done'], 'no login screen, straight through');
    await w.host.command(1, '/id');
    assert.match(p.chat.at(-1)!, /^Session 1 \| Spell-Box id SB-/);

    // Same key file next time: same id, same characters.
    const first = player.data.accountId;
    w.host.leave(1);
    await flush();
    w.host.join(4, 'acc-1');
    await flush();
    assert.equal(w.sb.accounts.get(4)!.spellboxId, first);
    assert.equal((await w.sb.characters.list(4)).length, 1);
  });

  it('numbers sessions from 1 and reuses freed numbers', async () => {
    await start({ login: false });
    for (const [id, acc] of [[11, 'a'], [12, 'b'], [13, 'c']] as const) w.host.join(id, acc);
    await flush();
    assert.deepEqual([11, 12, 13].map((s) => w.sb.accounts.get(s)!.sessionId), [1, 2, 3]);
    w.host.leave(12);
    await flush();
    w.host.join(14, 'd');
    await flush();
    assert.equal(w.sb.accounts.get(14)!.sessionId, 2);
    assert.equal(w.sb.accounts.resolve('2'), 14);
    assert.equal(w.sb.accounts.resolve(w.sb.accounts.get(13)!.spellboxId!), 13);
  });

  it('moves characters made before Spell-Box ids onto the new account', async () => {
    await start({ login: false });
    await playable(w, 1, 'acc-1');
    const citizenId = w.sb.getPlayer(1)!.citizenId;
    w.host.leave(1);
    await flush();
    // Pretend that character predates accounts: owned by the raw ArcaneMP id, no link yet.
    await w.core.db.updateTable('sb_characters').set({ account_id: 'acc-old' }).execute();
    await w.core.db.insertInto('sb_account_roles').values({ account_id: 'acc-old', role: 'admin', granted_by: 'console', created_at: 'x' }).execute();
    w.host.join(2, 'acc-old');
    await flush();
    const list = await w.sb.characters.list(2);
    assert.deepEqual(list.map((c) => c.citizenId), [citizenId]);
    assert.ok(w.sb.permissions.has(2, 'admin.money'), 'roles came along too');
  });

  it('lets staff target players by session number', async () => {
    await start({ login: false });
    await playable(w, 7, 'acc-owner');
    await w.host.command(7, '/givemoney 1 purse 5g');
    assert.equal(w.sb.getPlayer(7)!.data.money.purse, coins(25));
  });
});

describe('the login screen', () => {
  it('holds new players on the welcome screen until they register', async () => {
    await start();
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(screen(p).screen, 'welcome');
    assert.equal(screen(p).sessionId, 1);
    assert.deepEqual(w.sb.getConnected(), [], 'the rest of the framework cannot see them yet');
    assert.equal(p.pushed('characters').length, 0, 'no character screen behind it');
    await w.host.command(1, '/characters');
    assert.match(p.chat.at(-1)!, /Sign in/);

    assert.equal((await auth(p, 'register', { username: 'ada', password: 'lumos-maxima', pin: '1234' })).field, 'pin', 'too simple');
    assert.equal((await auth(p, 'register', { username: 'a', password: 'lumos-maxima', pin: '2580' })).field, 'username');
    await pause();
    assert.equal((await auth(p, 'register', { username: 'ada', password: 'short', pin: '2580' })).field, 'password');
    const ok = await auth(p, 'register', { username: 'Ada', password: 'lumos-maxima', pin: '2580' });
    assert.ok(ok.ok, ok.error);
    assert.equal(screen(p).screen, 'done');
    assert.equal(p.pushed('characters').length, 1, 'character select opens');
    assert.match(w.sb.accounts.get(1)!.spellboxId!, /^SB-/);

    const row = await w.core.db.selectFrom('sb_users').selectAll().executeTakeFirstOrThrow();
    assert.match(row.pin_hash!, /^scrypt\$/);
    assert.ok(!row.password_hash!.includes('lumos'), 'never stored as text');
  });

  it('refuses a taken name, whatever the case', async () => {
    await start();
    await registered(1, 'acc-1', 'Ada');
    const p2 = w.host.join(2, 'acc-2');
    await flush();
    const r = await auth(p2, 'register', { username: 'ADA', password: 'another-pass', pin: '4826' });
    assert.equal(r.field, 'username');
  });

  it('asks only for the PIN on the same PC, and locks after too many wrong ones', async () => {
    await start();
    const sbId = (await registered()).id && w.sb.accounts.get(1)!.spellboxId;
    w.host.leave(1);
    await flush();
    const p = w.host.join(2, 'acc-1');
    await flush();
    assert.equal(screen(p).screen, 'pin');
    assert.equal(screen(p).username, 'ada');

    for (let i = 0; i < 5; i++) {
      if (i && i % 3 === 0) await pause();
      const r = await auth(p, 'pin', { pin: '0001' });
      assert.equal(r.ok, false);
      if (i === 4) assert.match(r.error!, /locked for 15 minutes/);
    }
    await pause();
    assert.match((await auth(p, 'pin', { pin: '2580' })).error!, /locked/, 'right PIN, still locked');
    clock += 16 * 60_000;
    const r = await auth(p, 'pin', { pin: '2580' });
    assert.ok(r.ok, r.error);
    assert.equal(w.sb.accounts.get(2)!.spellboxId, sbId);
  });

  it('signs in from a new PC with name and password, and keeps the characters', async () => {
    await start();
    await registered();
    await w.host.command(1, '/newchar Ada Pennyfeather');
    w.host.leave(1);
    await flush();

    const p = w.host.join(2, 'acc-new-pc');
    await flush();
    assert.equal(screen(p).screen, 'welcome');
    assert.equal((await auth(p, 'signin', { username: 'ada', password: 'wrong-password' })).field, 'password');
    assert.equal((await auth(p, 'signin', { username: 'nobody', password: 'lumos-maxima' })).ok, false);
    const r = await auth(p, 'signin', { username: 'ADA', password: 'lumos-maxima' });
    assert.ok(r.ok, r.error);
    assert.equal((await w.sb.characters.list(2)).length, 1);

    // That PC is linked now: PIN only from here on.
    w.host.leave(2);
    await flush();
    const again = w.host.join(3, 'acc-new-pc');
    await flush();
    assert.equal(screen(again).screen, 'pin');
  });

  it('lets one connection in per account', async () => {
    await start();
    await registered();
    const p = w.host.join(2, 'acc-2');
    await flush();
    const r = await auth(p, 'signin', { username: 'ada', password: 'lumos-maxima' });
    assert.match(r.error!, /already signed in/);
    assert.deepEqual(w.sb.getConnected(), [1]);
  });

  it('sets a new PIN with the password', async () => {
    await start();
    await registered();
    w.host.leave(1);
    await flush();
    const p = w.host.join(2, 'acc-1');
    await flush();
    assert.equal((await auth(p, 'forgot', { password: 'nope-nope-nope', pin: '4826' })).field, 'password');
    assert.ok((await auth(p, 'forgot', { password: 'lumos-maxima', pin: '4826' })).ok);
    w.host.leave(2);
    await flush();
    const p3 = w.host.join(3, 'acc-1');
    await flush();
    assert.ok((await auth(p3, 'pin', { pin: '4826' })).ok);
  });

  it('kicks a player who keeps guessing', async () => {
    await start({ login: true, kickAfter: 3, maxAttempts: 10 });
    const p = w.host.join(1, 'acc-1');
    await flush();
    for (let i = 0; i < 3; i++) await auth(p, 'signin', { username: `x${i}xx`, password: 'whatever-1' });
    await new Promise((r) => setTimeout(r, 1600));
    assert.equal(p.kicked, 'Too many wrong passwords.');
  });

  it('turns on for a server that ran without it: players keep their id and set a password', async () => {
    await start({ login: false });
    await playable(w, 1, 'acc-1');
    const id = w.sb.getPlayer(1)!.data.accountId;
    await w.stop();
    // Same database file isn't kept between boots in tests, so do it in one boot instead:
    w = await boot({ core: { accounts: { login: true } }, clock: () => clock });
    await w.core.db.insertInto('sb_users').values({ spellbox_id: id, username: null, username_key: null, password_hash: null, pin_hash: null, failed_attempts: 0, lock_level: 0, locked_until: null, reset_required: 0, created_at: 'x', last_login: null }).execute();
    await w.core.db.insertInto('sb_user_devices').values({ arcane_id: 'acc-1', spellbox_id: id, linked_at: 'x', last_seen: 'x' }).execute();
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(screen(p).screen, 'setup');
    assert.equal(screen(p).spellboxId, id);
    const r = await auth(p, 'setup', { username: 'ada', password: 'lumos-maxima', pin: '2580' });
    assert.ok(r.ok, r.error);
    assert.equal(w.sb.accounts.get(1)!.spellboxId, id);
  });
});

describe('staff tools', () => {
  it('unlocks, resets and unlinks from the console', async () => {
    await start({ login: true, maxAttempts: 3 });
    await registered();
    w.host.leave(1);
    await flush();
    let p = w.host.join(2, 'acc-1');
    await flush();
    for (let i = 0; i < 3; i++) await auth(p, 'pin', { pin: '0001' });
    await pause();
    assert.match((await auth(p, 'pin', { pin: '2580' })).error!, /locked/);
    await w.host.consoleCommand('sbaccount unlock ada');
    assert.ok((await auth(p, 'pin', { pin: '2580' })).ok, 'unlocked');

    w.host.leave(2);
    await w.host.consoleCommand('sbaccount reset ada');
    p = w.host.join(3, 'acc-1');
    await flush();
    assert.equal(screen(p).screen, 'setup', 'the linked PC picks a new password and PIN');
    assert.equal(screen(p).username, 'ada');
    assert.ok((await auth(p, 'setup', { password: 'nox-nox-nox', pin: '7391' })).ok);

    await w.host.consoleCommand('sbaccount unlink ada');
    assert.match(p.kicked ?? '', /unlinked/);
    w.host.leave(3);
    const q = w.host.join(4, 'acc-1');
    await flush();
    assert.equal(screen(q).screen, 'welcome', 'that key file is no longer enough');
  });

  it('keeps owners listed by ArcaneMP id, and grants roles by username', async () => {
    await start();
    await registered(1, 'acc-owner', 'boss');
    assert.ok(w.sb.permissions.has(1, 'admin.money'));
    await registered(2, 'acc-2', 'ada');
    await w.host.consoleCommand('sbadmin role add ada admin');
    assert.ok(w.sb.permissions.has(2, 'admin.money'));
  });
});

describe("the login page's client script", () => {
  /** A player on the login screen with the real sb-login client script in front of them. */
  async function onGate() {
    await start();
    const game = await startClient();
    const player = w.host.join(1, 'acc-1');
    connect(game, w.host, player);
    await game.advance(200);
    return { game, view: game.view('sb-login') };
  }
  const results = (v: FakeView) => v.received.filter((r) => r.event === 'authResult').map((r) => r.payload);
  /** Waits (the server hashes for real) until the page has heard `count` answers. */
  async function answers(game: FakeGame, v: FakeView, count: number) {
    for (let i = 0; i < 200 && results(v).length < count; i++) { await new Promise((r) => setTimeout(r, 15)); await game.advance(5); }
    return results(v);
  }
  const sent = (game: FakeGame) => game.sentToServer.filter((m) => m.name === 'spellbox:auth');

  it('hands each answer back with the number the page gave its request', async () => {
    const { game, view } = await onGate();
    game.page(view, 'auth', { action: 'pin', pin: '2580', rid: 41 });
    const [r] = await answers(game, view, 1);
    assert.equal(r.rid, 41);
    assert.equal(r.ok, false);
    assert.match(r.error, /\S/, 'the reason is spelled out');
  });

  it('turns away a request it does not know without bothering the server', async () => {
    const { game, view } = await onGate();
    game.page(view, 'auth', { action: 'deleteEverything', rid: 2 });
    const [r] = await answers(game, view, 1);
    assert.deepEqual([r.rid, r.ok], [2, false]);
    assert.ok(r.error);
    assert.equal(sent(game).length, 0);
  });

  it('sends one request at a time: a double press is answered quietly and the first one still counts', async () => {
    const { game, view } = await onGate();
    const body = { action: 'register', username: 'ada_p', password: 'a-long-password', pin: '4826' };
    game.page(view, 'auth', { ...body, rid: 1 });
    game.page(view, 'auth', { ...body, rid: 2 });
    const all = await answers(game, view, 2);
    assert.equal(sent(game).length, 1, 'only the first went to the server');
    assert.deepEqual(all.find((r) => r.rid === 2), { ok: false, error: '', rid: 2 });
    assert.equal(all.find((r) => r.rid === 1)?.ok, true);
    assert.ok(view.received.some((r) => r.event === 'unlocked'), 'the gates open');
  });

  it('passes on only what the page uses, and nothing more after the gates open', async () => {
    const { game, view } = await onGate();
    game.page(view, 'auth', { action: 'register', username: 'ada_p', password: 'a-long-password', pin: '4826', rid: 5 });
    const [r] = await answers(game, view, 1);
    assert.deepEqual(Object.keys(r).sort(), ['ok', 'rid']);
    game.page(view, 'finished');
    await game.advance(50);
    assert.equal(game.has('sb-login'), false);
    const before = view.received.length;
    game.fromServer('spellbox:authr', { id: 1, ok: false, error: 'late' });
    await game.advance(20_000);
    assert.equal(view.received.length, before, 'a closed gate hears nothing');
  });
});
