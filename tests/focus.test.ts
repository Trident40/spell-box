import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { describeFocus, focusProblems, type FocusWhy } from '@spellbox/sdk';
import { createFocusManager } from '../resources/sb-core/client/focus.js';
import { connect, FakeGame, startClient, type FakeView } from './fake-client.js';
import { boot, flush } from './harness.js';

/* =====================================================================================
 * The manager on its own
 * ===================================================================================== */

function manager() {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const calls: string[] = [];
  let troubles = 0;
  const m = createFocusManager({
    now: () => now,
    later: (fn, ms) => { timers.push({ at: now + ms, fn }); },
    log: () => {},
    controlsLocked: () => false,
    chatOpen: () => false,
    gameKeysAt: () => null,
    trouble: () => { troubles++; },
  });
  /** A view the way createManagedView behaves: it acts on the manager's answer itself. */
  const view = (name: string, priority: number) => {
    let inOwnCall = false;
    const act = (focused: boolean, why: FocusWhy) => { state.focused = focused; calls.push(`${name}:${focused ? 'on' : 'off'}:${why}`); };
    const own = (order: { focused?: boolean; why?: FocusWhy }) => { if (typeof order.focused === 'boolean') act(order.focused, order.why ?? 'claim'); };
    const state = {
      focused: false,
      id: 0,
      take(kind: 'gate' | 'screen', reason?: string) { inOwnCall = true; try { own(m.claim(state.id, kind, reason)); } finally { inOwnCall = false; } },
      give() { inOwnCall = true; try { own(m.release(state.id)); } finally { inOwnCall = false; } },
      stray() { const a = m.stray(state.id, 'a key'); if (a === 'unfocus') act(false, 'stray'); return a; },
    };
    state.id = m.register({ resource: 'test', name, priority }, (focused: boolean, why: FocusWhy) => {
      assert.equal(inOwnCall, false, `${name} was called back from inside its own request`);
      act(focused, why);
    });
    return state;
  };
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) { if (t.at <= now) t.fn(); else timers.push(t); }
  };
  return { m, view, calls, advance, troubles: () => troubles };
}

test('focus manager: only one view ever has input, the higher one wins, and the lower gets it back', () => {
  const { m, view } = manager();
  const select = view('select', 10);
  const login = view('login', 100);
  select.take('gate');
  assert.equal(select.focused, true);
  login.take('gate');
  assert.deepEqual([select.focused, login.focused], [false, true], 'the lower view is unfocused before the higher one is focused');
  login.give();
  assert.deepEqual([select.focused, login.focused], [true, false]);
  select.give();
  select.give(); // twice is fine
  assert.deepEqual([select.focused, login.focused], [false, false]);
  assert.equal(m.report().owner, null);
});

test('focus manager: when the last screen closes every view is unfocused, then again a few times', () => {
  const { m, view, calls, advance } = manager();
  const a = view('a', 1);
  view('b', 2);
  a.take('screen');
  calls.length = 0;
  a.give();
  assert.deepEqual([...calls].sort(), ['a:off:release', 'b:off:sweep'], 'the one that never had input is unfocused too');
  calls.length = 0;
  advance(5000);
  assert.equal(calls.filter((c) => c === 'a:off:sweep').length, 3);
  assert.equal(calls.filter((c) => c === 'b:off:sweep').length, 3);
});

test('focus manager: the repeat unfocus stops the moment something opens again', () => {
  const { m, view, calls, advance } = manager();
  const a = view('a', 1);
  a.take('screen');
  a.give();
  a.take('screen');
  calls.length = 0;
  advance(5000);
  assert.deepEqual(calls, [], 'an open screen is never unfocused behind its back');
  assert.equal(a.focused, true);
});

test('focus manager: a character in play takes input back from login and character screens that forgot to close', () => {
  const { m, view, calls } = manager();
  const select = view('select', 10);
  const login = view('login', 100);
  select.take('gate');
  login.take('gate');
  m.setInPlay(true);
  assert.deepEqual([select.focused, login.focused], [false, false]);
  assert.ok(calls.includes('login:off:revoked') && calls.includes('select:off:revoked'), 'both are told to close');
  assert.equal(m.report().owner, null);
  assert.deepEqual(focusProblems(m.report()), []);

  // And one can't open over a character in play.
  login.take('gate');
  assert.equal(login.focused, false);
  assert.equal(m.report().views.find((v) => v.name === 'login')!.wants, false);

  // Back at character select (logout): allowed again.
  m.setInPlay(false);
  select.take('gate');
  assert.equal(select.focused, true);
});

test('focus manager: going back to character select closes a screen left open from play', () => {
  const { m, view, calls } = manager();
  const select = view('select', 10);
  const satchel = view('satchel', 50);
  m.setInPlay(true);
  satchel.take('screen', 'satchel');
  assert.equal(satchel.focused, true);
  m.setInPlay(false);
  assert.equal(satchel.focused, false, 'the satchel lets go on the way out');
  assert.ok(calls.includes('satchel:off:revoked'), 'and is told to close');
  assert.equal(m.report().owner, null);
  // Character select opens under where the satchel was, and gets the mouse despite its lower rank.
  select.take('gate');
  assert.equal(select.focused, true);
  // A screen opened at character select (the error log, say) is still allowed.
  satchel.take('screen', 'error log');
  assert.equal(satchel.focused, true);
});

test('focus manager: leaving play with nothing open changes nothing', () => {
  const { m, view, calls } = manager();
  const select = view('select', 10);
  m.setInPlay(true);
  calls.length = 0;
  m.setInPlay(false);
  assert.deepEqual(calls, [], 'no needless unfocus sweep before character select claims');
  select.take('gate');
  assert.equal(select.focused, true);
});

test('focus manager: a menu opened while playing survives the character data refreshing', () => {
  const { m, view } = manager();
  const hud = view('hud', 20);
  m.setInPlay(true);
  hud.take('screen', 'menu');
  m.setInPlay(true);
  assert.equal(hud.focused, true);
  assert.match(focusProblems(m.report())[0]!, /test\/hud holds the mouse and keyboard \(screen: menu\)/);
});

test('focus manager: a closed page that still gets keys is unfocused again, then rebuilt, and the server is told', () => {
  const { m, view, calls, advance, troubles } = manager();
  const a = view('a', 1);
  m.setInPlay(true);
  a.take('screen');
  assert.equal(a.stray(), 'ok', 'input while open is what open means');
  a.give();
  assert.equal(a.stray(), 'ok', 'the key that closed it may arrive a moment late');
  advance(1000);
  calls.length = 0;
  assert.equal(a.stray(), 'unfocus');
  assert.deepEqual(calls, ['a:off:stray']);
  assert.equal(a.stray(), 'unfocus');
  assert.equal(a.stray(), 'reset', 'third time: throw the view away');
  assert.equal(troubles(), 3);
  const report = m.report();
  assert.equal(report.views[0]!.strays, 3);
  assert.match(focusProblems(report).join('\n'), /test\/a is closed but its page got a key or click/);
  assert.match(describeFocus(report)[0]!, /^Input: HELD/);
});

test('focus manager: a view that throws when asked to let go does not stop the others', () => {
  const { m, view } = manager();
  const bad = m.register({ resource: 'test', name: 'bad', priority: 5 }, () => { throw new Error('view is gone'); });
  const good = view('good', 1);
  good.take('screen');
  m.claim(bad, 'screen');
  m.release(bad);
  assert.equal(good.focused, true);
  good.give();
  assert.equal(good.focused, false);
  assert.ok(m.report().log.some((l) => l.includes('view is gone')));
});

/* =====================================================================================
 * The real client scripts on a pretend game (see fake-client.ts for how strict it is)
 * ===================================================================================== */

const lastPayload = (v: FakeView, event: string) => v.received.filter((r) => r.event === event).at(-1)?.payload;

/** Server with the login screen on, a client running every Spell-Box client script, one player joined. */
async function world(options: { login?: boolean } = {}) {
  const lines: string[] = [];
  const w = await boot({ core: { accounts: { login: options.login !== false } }, logSink: (l) => lines.push(l) });
  const game = await startClient();
  const player = w.host.join(1, 'acc-1');
  connect(game, w.host, player);
  await game.advance(200);
  return { w, game, player, lines };
}

/** Registers an account on the login page, the way the page does it. */
async function signIn(game: FakeGame) {
  const login = game.view('sb-login');
  assert.ok(login.focus > 0, 'the login screen has the mouse');
  assert.equal(login.createHold, false, 'input is never taken at createView');
  assert.ok(game.typeInto(login), 'the player can click into the PIN box');
  game.page(login, 'auth', { action: 'register', username: 'ada_p', password: 'a-long-password', pin: '4826' });
  // Hashing the password and PIN takes real time on the server.
  for (let i = 0; i < 100 && !lastPayload(login, 'unlocked'); i++) { await new Promise((r) => setTimeout(r, 30)); await game.advance(10); }
  assert.ok(lastPayload(login, 'unlocked'), 'the page was told to open the gates');
  return login;
}

/** Makes a character on the character screen and plays it. */
async function createAndPlay(game: FakeGame) {
  const select = game.view('sb-characters');
  assert.ok(game.typeInto(select), 'the player can type a name');
  game.page(select, 'createCharacter', { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female' });
  await game.advance(100);
  const list = lastPayload(select, 'characters');
  assert.equal(list.characters.length, 1);
  game.page(select, 'selectCharacter', { citizenId: list.characters[0].citizenId });
  await game.advance(100);
}

test('client: sign in, make a character, spawn, and the game has the mouse and keyboard back', async () => {
  const { w, game } = await world();
  try {
    const login = await signIn(game);
    // The gates are opening: character select underneath may be used already.
    assert.equal(login.focus, 0);
    assert.ok(game.view('sb-characters').focus > 0);
    game.page(login, 'finished');
    await game.advance(50);
    assert.equal(game.has('sb-login'), false, 'the login view is gone for good once signed in');

    await createAndPlay(game);
    assert.deepEqual(game.captured(), [], 'nothing holds input the moment the character loads');
    await game.advance(12_000);
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey('w'), 'game', 'W moves the character');
    assert.equal(game.sentToServer.filter((m) => m.name === 'spellbox:focus').length, 0, 'nothing to report');
    assert.ok(game.logs.some((l) => l.includes('[sb-focus] after load')), 'the state after loading is in the client log');
    assert.ok(game.swallowed.has('i'), "the satchel's I is taken from the game, whose own inventory is blocked");
    assert.equal(game.pressKey('i'), 'game');
    await game.advance(200);
    assert.ok(game.view('sb-inventory').focus > 0, 'I opens the satchel even with the key taken from the game');
  } finally { await w.stop(); }
});

test('client: the same when the login page never says it finished', async () => {
  const { w, game } = await world();
  try {
    await signIn(game);
    await createAndPlay(game); // faster than the page's own exit
    assert.deepEqual(game.captured(), []);
    assert.equal(game.has('sb-login'), false);
    await game.advance(12_000);
    assert.deepEqual(game.captured(), []);
  } finally { await w.stop(); }
});

test('client: with the login screen switched off the veil still lets go', async () => {
  const { w, game } = await world({ login: false });
  try {
    await game.advance(5000);
    assert.equal(game.has('sb-login'), false);
    await createAndPlay(game);
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey(), 'game');
  } finally { await w.stop(); }
});

test('client: if sb-core never answers, the login veil gives up and lets go', async () => {
  const game = await startClient();
  assert.ok(game.view('sb-login').focus > 0);
  await game.advance(31_000);
  assert.deepEqual(game.captured(), []);
  assert.equal(game.has('sb-login'), false);
});

test('client: logout brings character select back with the mouse, and playing again gives it back', async () => {
  const { w, game } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);
    await w.host.command(1, '/logout');
    await game.advance(100);
    const select = game.view('sb-characters');
    assert.ok(select.focus > 0, 'character select has the mouse after /logout');
    assert.equal(game.captured().length, 1);
    await new Promise((r) => setTimeout(r, 1100)); // the server allows one pick a second
    game.page(select, 'selectCharacter', { citizenId: lastPayload(select, 'characters').characters[0].citizenId });
    await game.advance(6000);
    assert.deepEqual(game.captured(), []);
  } finally { await w.stop(); }
});

test('client: a satchel left open at /logout lets go, and character select gets the mouse', async () => {
  const { w, game } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);
    game.pressKeybind('satchel');
    await game.advance(100);
    const satchel = game.view('sb-inventory');
    assert.equal(satchel.focus, 1);
    await w.host.command(1, '/logout');
    await game.advance(100);
    assert.equal(satchel.focus, 0, 'the satchel no longer holds the mouse');
    assert.ok(game.view('sb-characters').focus > 0, 'character select has it');
    assert.equal(game.captured().length, 1);
  } finally { await w.stop(); }
});

test('client: the satchel and menus take the mouse and always give it back', async () => {
  const { w, game } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);

    game.pressKeybind('satchel');
    await game.advance(100);
    const satchel = game.view('sb-inventory');
    assert.equal(satchel.focus, 1);
    game.page(satchel, 'close');
    assert.deepEqual(game.captured(), []);

    // Two menus in a row: the page only shows the second, so the first must not keep the mouse.
    const ui = game.exports['sb-ui']!.ui as import('@spellbox/sdk').SpellBoxUiApi;
    const first = ui.menu('First', [{ label: 'A', value: 'a' }]);
    const second = ui.menu('Second', [{ label: 'B', value: 'b' }]);
    const hud = game.view('sb-ui');
    assert.equal(hud.focus, 1);
    assert.equal(await first, null);
    game.page(hud, 'menuResult', { id: lastPayload(hud, 'menu').id, value: 'b' });
    assert.equal(await second, 'b');
    assert.deepEqual(game.captured(), []);

    // BUG-107: a text box answered without its number (the page lost track of which question it
    // was) still ends the question, so the mouse and keyboard come back instead of staying stuck.
    const coin = ui.input('Give coin', 'How many Galleons?');
    assert.equal(hud.focus, 1);
    game.page(hud, 'inputResult', { value: '5' });
    assert.equal(await coin, null);
    assert.equal(hud.focus, 0);
    assert.deepEqual(game.captured(), []);

    // A menu left open when the player logs out is closed, and the character screen gets the mouse.
    const third = ui.menu('Third', [{ label: 'C', value: 'c' }]);
    await w.host.command(1, '/logout');
    await game.advance(100);
    assert.equal(await third, null);
    assert.equal(hud.focus, 0);
    assert.equal(game.view('sb-characters').focus, 1);
  } finally { await w.stop(); }
});

test('client: a view the game left focused after spawning is caught on the first key press and released', async () => {
  const { w, game, lines } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);
    await game.advance(12_000);

    // The game "forgot" an unfocus: the character screen still has the keyboard.
    const select = game.view('sb-characters');
    select.focus = 1;
    assert.equal(game.pressKey('w'), select, 'the first key lands on the stuck page');
    await game.advance(50);
    assert.deepEqual(game.captured(), [], 'and that is enough for the manager to take input back');
    assert.equal(game.pressKey('w'), 'game');

    await flush();
    const told = lines.filter((l) => l.includes('focus'));
    assert.ok(told.some((l) => /has something holding their input/.test(l)), 'the server console says so');
    assert.ok(told.some((l) => /sb-characters\/characters .*1 stray/.test(l)), 'and names the view');
  } finally { await w.stop(); }
});

test('client: a page that will not let go at all is thrown away and rebuilt', async () => {
  const { w, game } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);
    await game.advance(12_000);

    const hud = game.view('sb-ui');
    const before = lastPayload(hud, 'hud');
    assert.ok(before?.name, 'the HUD is showing the character');
    for (let i = 0; i < 3; i++) {
      hud.createHold = true; // nothing short of destroying the view lets go of this
      assert.equal(game.pressKey('w'), hud);
      await game.advance(6000);
    }
    assert.equal(hud.destroyed, true);
    assert.deepEqual(game.captured(), []);
    const fresh = game.view('sb-ui');
    assert.notEqual(fresh.id, hud.id);
    await game.advance(100);
    assert.deepEqual(lastPayload(fresh, 'hud'), before, 'the new HUD shows the same character');
    assert.equal(game.pressKey('w'), 'game');
  } finally { await w.stop(); }
});

test('sbcheck: the server console and chat both say which view holds input', async () => {
  const { w, game, player, lines } = await world({ login: false });
  try {
    await game.advance(5000);
    await createAndPlay(game);
    game.pressKey('w');

    lines.length = 0;
    await w.host.consoleCommand('sbcheck 1');
    await game.advance(50);
    await flush();
    const clean = lines.join('\n');
    assert.match(clean, /input check:/);
    assert.match(clean, /Input: Spell-Box holds nothing/);
    assert.match(clean, /Movement keys last reached the game: just now/);
    assert.match(clean, /sb-ui\/hud \(view \d+\): closed, visible/);

    game.pressKeybind('satchel');
    await game.advance(6000);
    lines.length = 0;
    await w.host.consoleCommand('sbcheck');
    await game.advance(50);
    await flush();
    assert.match(lines.join('\n'), /Input: HELD\. sb-inventory\/satchel holds the mouse and keyboard \(screen: satchel\)/);
    assert.match(lines.join('\n'), /sb-inventory\/satchel \(view \d+\): HAS INPUT/);

    // /sbcheck typed in chat: the client sends what it sees, the server says it back.
    const core = game.exports['sb-core']!.client as import('@spellbox/sdk').SpellBoxClientApi;
    player.chat.length = 0;
    await w.host.callClient(1, 'spellbox:cb', { id: 99, name: 'sb-characters:check', input: { focus: core.focus.report() } });
    assert.ok(player.chat.some((l) => /Input: HELD\. sb-inventory\/satchel/.test(l)), player.chat.join('\n'));
  } finally { await w.stop(); }
});

test('sbcheck: rubbish from a client is ignored, and a client can not flood the console', async () => {
  const { w, lines } = await world({ login: false });
  try {
    lines.length = 0;
    await w.host.callClient(1, 'spellbox:focus', 'not json');
    await w.host.callClient(1, 'spellbox:focus', { report: { views: 'no' } });
    assert.equal(lines.filter((l) => l.includes('input')).length, 0);
    const report = { inPlay: true, owner: 'x/y\nfake log line', controlsLocked: true, chatOpen: false, gameKeysMsAgo: null, views: [], log: [] };
    for (let i = 0; i < 20; i++) await w.host.callClient(1, 'spellbox:focus', { report });
    const headers = lines.filter((l) => l.includes('has something holding their input'));
    assert.ok(headers.length >= 1 && headers.length <= 3, `${headers.length} reports got through`);
    assert.ok(lines.some((l) => l.includes('a control lock is held')));
    assert.ok(lines.every((l) => !l.includes('\nfake log line')));
  } finally { await w.stop(); }
});

/* =====================================================================================
 * Does the pretend game actually notice a leak? And does nobody bypass the manager?
 * ===================================================================================== */

test('the pretend game catches a screen that takes input at createView and leaves a text box focused', async () => {
  const game = new FakeGame();
  game.startSource('leaky', fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'leaky-login.js'), 'utf8'));
  const v = game.view('leaky');
  assert.ok(game.typeInto(v));
  game.push('data', {});
  assert.equal(v.visible, false, 'the screen is hidden, so the player sees nothing wrong...');
  assert.deepEqual(game.captured(), [`leaky view ${v.id} was created with focus: true`, `leaky view ${v.id} has a text box holding the keyboard`]);
  assert.equal(game.pressKey('w'), v, '...but W goes to the hidden page, not the character');
});

test('no client script focuses a view or locks controls on its own', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!/[\\/]client[\\/].*\.ts$/.test(full)) continue;
      const code = fs.readFileSync(full, 'utf8');
      if (/Web\s*\.\s*(createView|focusView)\s*\(|Game\s*\.\s*lockControls\s*\(|focus\s*:\s*true/.test(code)) offenders.push(path.relative(root, full));
    }
  };
  walk(path.join(root, 'resources'));
  assert.deepEqual(offenders, [], 'use createManagedView from @spellbox/sdk: it is the only code that may focus a view');
});

test('every page a managed view opens says it is ready (or nothing sent to it ever arrives)', () => {
  const root = path.resolve(import.meta.dirname, '..', 'resources');
  const missing: string[] = [];
  for (const name of fs.readdirSync(root)) {
    const client = path.join(root, name, 'client', 'main.ts');
    const page = path.join(root, name, 'ui', 'app.ts');
    if (!fs.existsSync(client) || !/createManagedView\s*\(/.test(fs.readFileSync(client, 'utf8'))) continue;
    if (!fs.existsSync(page) || !/send\(\s*['"]ready['"]\s*\)/.test(fs.readFileSync(page, 'utf8'))) missing.push(name);
  }
  assert.deepEqual(missing, []);
});
