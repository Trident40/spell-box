import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, type World } from './harness.js';
import type { FakePlayer } from './fake-host.js';

/* Lockouts and guessing: what a stranger at the login screen can and can't do to someone's account. */

let w: World;
let clock = Date.parse('2026-12-16T12:00:00Z');
const start = async (accounts: Record<string, unknown> = {}) => {
  clock = Date.parse('2026-12-16T12:00:00Z');
  w = await boot({ core: { accounts: { login: true, ...accounts } }, clock: () => clock, resources: ['sb-characters'] });
  return w;
};
afterEach(async () => { await w?.stop(); });

interface Answer { ok: boolean; error?: string; field?: string; retryAfter?: number }
let nextReq = 1;
const pause = () => new Promise((r) => setTimeout(r, 1050));
/** Sends one request and waits for its answer, without retrying. */
async function once(p: FakePlayer, action: string, body: Record<string, unknown> = {}): Promise<Answer> {
  const id = nextReq++;
  void w.host.callClient(p.id, 'spellbox:auth', { id, action, ...body });
  for (let i = 0; i < 600; i++) {
    const r = p.events.find((e) => e.name === 'spellbox:authr' && e.payload.id === id);
    if (r) { await flush(); return r.payload as Answer; }
    await new Promise((res) => setTimeout(res, 5));
  }
  throw new Error(`no answer to ${action}`);
}
/** The same, waiting out "slow down". */
async function auth(p: FakePlayer, action: string, body: Record<string, unknown> = {}): Promise<Answer> {
  const r = await once(p, action, body);
  if (r.error === 'Slow down a moment.') { await pause(); return auth(p, action, body); }
  return r;
}
async function registered(id = 1, account = 'acc-1', username = 'ada', pin = '2580') {
  const p = w.host.join(id, account);
  await flush();
  const r = await auth(p, 'register', { username, password: 'lumos-maxima', pin });
  assert.ok(r.ok, r.error);
  return p;
}
const user = async (name = 'ada') => (await w.core.db.selectFrom('sb_users').selectAll().where('username_key', '=', name).executeTakeFirstOrThrow());

describe('accounts: guessing someone else\'s password', () => {
  it('locks the guesser out, not the owner on their own PC', async () => {
    await start({ maxAttempts: 3, kickAfter: 50 });
    await registered();
    w.host.leave(1);
    await flush();

    const stranger = w.host.join(2, 'acc-stranger');
    await flush();
    const answers: Answer[] = [];
    for (let i = 0; i < 3; i++) answers.push(await auth(stranger, 'signin', { username: 'Ada', password: `wrong-guess-${i}` }));
    assert.equal(answers[0]!.error, 'That name or password is not right. 2 tries left before the account locks.');
    assert.match(answers[2]!.error!, /^Too many wrong tries\. This account is locked for 15 minutes\.$/);
    assert.equal(answers[2]!.retryAfter, 15 * 60, 'the screen can count it down');
    // Even the right password is refused from there now.
    const locked = await auth(stranger, 'signin', { username: 'ada', password: 'lumos-maxima' });
    assert.match(locked.error!, /locked after too many wrong tries/);
    assert.ok(locked.retryAfter! > 0 && locked.retryAfter! <= 15 * 60);

    // Nothing was written against the account itself.
    const u = await user();
    assert.deepEqual([u.failed_attempts, u.lock_level, u.locked_until], [0, 0, null]);

    // The owner joins from their own PC and walks in with their PIN.
    const owner = w.host.join(3, 'acc-1');
    await flush();
    assert.equal((await auth(owner, 'pin', { pin: '2580' })).ok, true);
    assert.equal(w.sb.accounts.get(3)!.signedIn, true);
  });

  it('answers the same for a name that does not exist, so names cannot be fished out', async () => {
    await start({ maxAttempts: 3, kickAfter: 50 });
    await registered();
    w.host.leave(1);
    await flush();
    const a = w.host.join(2, 'acc-a');
    const b = w.host.join(3, 'acc-b');
    await flush();
    const real: (string | undefined)[] = [];
    const made: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      real.push((await auth(a, 'signin', { username: 'ada', password: `nope-nope-${i}` })).error);
      made.push((await auth(b, 'signin', { username: 'nobody', password: `nope-nope-${i}` })).error);
    }
    assert.deepEqual(made, real);
  });

  it('the lock on outside guesses runs out, doubles the next time, and staff can lift it', async () => {
    await start({ maxAttempts: 3, kickAfter: 50, lockMinutes: 10 });
    await registered();
    w.host.leave(1);
    await flush();
    const stranger = w.host.join(2, 'acc-stranger');
    await flush();
    for (let i = 0; i < 3; i++) await auth(stranger, 'signin', { username: 'ada', password: `wrong-guess-${i}` });
    clock += 11 * 60_000;
    // A new PC each time, so the per-PC lock (six misses) stays out of the picture.
    const second = w.host.join(4, 'acc-stranger-2');
    await flush();
    let last: Answer | undefined;
    for (let i = 0; i < 3; i++) last = await auth(second, 'signin', { username: 'ada', password: `wrong-again-${i}` });
    assert.match(last!.error!, /locked for 20 minutes/);

    await w.host.consoleCommand('sbaccount unlock ada');
    const third = w.host.join(5, 'acc-new-pc');
    await flush();
    assert.equal((await auth(third, 'signin', { username: 'ada', password: 'lumos-maxima' })).ok, true);
  });

  it('forgets old wrong-guess counts instead of keeping them for ever', async () => {
    await start({ maxAttempts: 5, kickAfter: 50 });
    const stranger = w.host.join(2, 'acc-stranger');
    await flush();
    await auth(stranger, 'signin', { username: 'someone', password: 'wrong-guess' });
    const held = w.core.accounts as unknown as { deviceMisses: Map<string, unknown>; nameMisses: Map<string, unknown> };
    assert.deepEqual([held.deviceMisses.size, held.nameMisses.size], [1, 1]);
    clock += 60 * 60_000;
    w.core.accounts.sweep();
    assert.deepEqual([held.deviceMisses.size, held.nameMisses.size], [1, 1], 'an hour on: still counted');
    clock += 24 * 60 * 60_000;
    w.core.accounts.sweep();
    assert.deepEqual([held.deviceMisses.size, held.nameMisses.size], [0, 0]);
  });
});

describe('accounts: wrong PINs', () => {
  it('counts every wrong PIN, also when they arrive side by side from two PCs', async () => {
    await start({ maxAttempts: 10, kickAfter: 50 });
    await registered(1, 'pc-a');
    w.host.leave(1);
    await flush();
    // A second PC linked to the same account.
    const b = w.host.join(2, 'pc-b');
    await flush();
    assert.ok((await auth(b, 'signin', { username: 'ada', password: 'lumos-maxima' })).ok);
    w.host.leave(2);
    await flush();

    const pa = w.host.join(3, 'pc-a');
    const pb = w.host.join(4, 'pc-b');
    await flush();
    for (let round = 0; round < 2; round++) {
      const [ra, rb] = await Promise.all([once(pa, 'pin', { pin: '1357' }), once(pb, 'pin', { pin: '1358' })]);
      assert.equal(ra.field, 'pin');
      assert.equal(rb.field, 'pin');
      await pause();
    }
    assert.equal((await user()).failed_attempts, 4, 'four wrong PINs, four counted');
  });

  it('tells the screen how long a locked account has to wait', async () => {
    await start({ maxAttempts: 3, kickAfter: 50 });
    await registered();
    w.host.leave(1);
    await flush();
    const p = w.host.join(2, 'acc-1');
    await flush();
    let last: Answer | undefined;
    for (let i = 0; i < 3; i++) last = await auth(p, 'pin', { pin: `13${i}7` });
    assert.match(last!.error!, /locked for 15 minutes/);
    assert.equal(last!.retryAfter, 900);
    clock += 5 * 60_000;
    const again = await auth(p, 'pin', { pin: '2580' });
    assert.equal(again.ok, false);
    assert.equal(again.retryAfter, 600, 'ten minutes to go');
    clock += 11 * 60_000;
    assert.equal((await auth(p, 'pin', { pin: '2580' })).ok, true);
  });

  it('says how long to wait when requests come too fast', async () => {
    await start();
    const p = w.host.join(1, 'acc-1');
    await flush();
    const answers: Answer[] = [];
    for (let i = 0; i < 5; i++) answers.push(await once(p, 'pin', { pin: '0000' }));
    const slow = answers.find((a) => a.error === 'Slow down a moment.');
    assert.ok(slow, 'the fourth or fifth in a row is told to slow down');
    assert.equal(slow.retryAfter, 2);
  });
});
