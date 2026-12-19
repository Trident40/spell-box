import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanErrorInput, errorFrom, errorKey, formatErrorReport, resourceFromStack, scrubError, type ErrorEntry } from '@spellbox/sdk';
import { createErrorCenter } from '../resources/sb-core/client/errors.js';
import { connect, startClient, type FakeGame } from './fake-client.js';
import { boot, flush } from './harness.js';

/* =====================================================================================
 * The shared bits
 * ===================================================================================== */

test('errors: paths, passwords, connection strings and IPs never reach a player', () => {
  const raw = [
    'Error: connect ECONNREFUSED 10.0.4.12:3306 (mysql://spellbox:hunter2@db.internal/spellbox)',
    '    at Object.<anonymous> (/home/merlin/arcane-server/resources/sb-core/dist/server.js:120:9)',
    '    at C:\\Users\\Owner\\Desktop\\server\\resources\\sb-school\\dist\\server.js:44:2',
    '    at load (/opt/arcane/node/lib/loader.js:9:1)',
    'config {"password":"hunter2","token": "abc123"} pin=4826',
    'stored scrypt$16384$8$1$c2FsdA==$aGFzaA==',
  ].join('\n');
  const clean = scrubError(raw);
  for (const leak of ['hunter2', '10.0.4.12', 'merlin', 'Owner', 'Desktop', 'abc123', '4826', 'c2FsdA', '/opt/arcane']) {
    assert.ok(!clean.includes(leak), `"${leak}" leaked: ${clean}`);
  }
  assert.match(clean, /sb-core\/dist\/server\.js:120:9/, 'resource paths stay readable');
  assert.match(clean, /sb-school\\dist\\server\.js:44:2/);
  assert.match(clean, /<path>\/loader\.js/);
});

test('errors: anything thrown becomes a message and a stack, and repeats share a key', () => {
  const agg = new AggregateError([new TypeError('a is undefined'), 'plain string'], 'Events failed');
  const out = errorFrom(agg);
  assert.match(out.message, /Events failed: TypeError: a is undefined \| plain string/);
  assert.equal(errorFrom('just text').message, 'just text');
  assert.equal(errorFrom({ weird: true }).message, '{"weird":true}');
  const e = new Error('boom');
  assert.ok(!errorFrom(e).stack.startsWith('Error: boom'), 'the stack does not repeat the message');
  assert.equal(errorKey('client', 'sb-ui', 'item 12 missing', ''), errorKey('client', 'sb-ui', 'item 7 missing', ''), 'numbers do not make a new error');
  assert.notEqual(errorKey('client', 'sb-ui', 'x', ''), errorKey('client', 'sb-inventory', 'x', ''));
  assert.equal(resourceFromStack('    at fn (fw://resources/sb-inventory/dist/client.js:3:1)'), 'sb-inventory');
  assert.equal(resourceFromStack('    at fn (/srv/resources/my-shop/dist/server.js:3:1)'), 'my-shop');
});

test('errors: client reports are checked and cut to size', () => {
  assert.equal(cleanErrorInput(null), undefined);
  assert.equal(cleanErrorInput({ message: '' }), undefined);
  assert.equal(cleanErrorInput({ message: 5 }), undefined);
  const c = cleanErrorInput({ message: 'x'.repeat(5000), stack: 'y'.repeat(9000), resource: 'sb-ui<script>', side: 'server', ref: 'nope' })!;
  assert.equal(c.message.length, 500);
  assert.equal(c.stack!.length, 4000);
  assert.equal(c.resource, 'sb-uiscript');
  assert.equal(c.side, 'client', 'a client cannot claim a server error');
  assert.equal(c.ref, undefined);
});

test('errors: the copied report has everything a server owner needs', () => {
  const e: ErrorEntry = { key: 'k', ref: 'C-7K2M9Q', side: 'client', resource: 'sb-inventory', message: 'slot is undefined', stack: '    at use (sb-inventory/dist/client.js:4:2)', context: 'satchel', count: 3, first: Date.UTC(2026, 11, 16, 13, 0, 0), last: Date.UTC(2026, 11, 16, 13, 1, 0) };
  const text = formatErrorReport(e, { session: 4, spellboxId: 'SB-7KQ2MX', citizenId: 'CIT123', version: '0.2.0', hostVersion: '1.18.2' });
  for (const part of ['C-7K2M9Q', 'sb-inventory', 'client script (satchel)', 'slot is undefined', '3 times', 'session 4', 'SB-7KQ2MX', 'CIT123', 'Spell-Box 0.2.0', 'ArcaneMP 1.18.2', 'at use (sb-inventory/dist/client.js:4:2)']) {
    assert.ok(text.includes(part), `missing "${part}" in:\n${text}`);
  }
});

/* =====================================================================================
 * The client's error log on its own
 * ===================================================================================== */

function center(setup: Record<string, unknown> = {}) {
  let now = 1_000_000;
  const timers: { at: number; fn: () => void }[] = [];
  const sent: any[] = [];
  const drawn: any[] = [];
  let clip = '';
  let closed = 0;
  const c = createErrorCenter({
    closed: () => { closed++; },
    now: () => now,
    later: (fn, ms) => { timers.push({ at: now + ms, fn }); },
    toServer: (r) => sent.push(r),
    draw: (s) => drawn.push(s),
    clipboard: (t) => { clip = t; return true; },
    keyLabel: () => 'F10',
    random: () => 0.5,
  });
  c.setup({ show: true, staff: false, version: '0.2.0', hostVersion: 'test', session: 2, spellboxId: 'SB-AAAAAA', citizenId: null, fadeSeconds: 10, maxOnScreen: 3, ...setup });
  const advance = (ms: number) => { now += ms; for (const t of timers.splice(0)) { if (t.at <= now) t.fn(); else timers.push(t); } };
  return { c, sent, last: () => drawn.at(-1), advance, clip: () => clip, timers, closed: () => closed };
}

test('error log: repeats are counted, boxes fade, and the server hears once per 30 seconds', () => {
  const { c, sent, last, advance } = center();
  for (let i = 0; i < 50; i++) c.report({ resource: 'sb-ui', message: 'hud broke' });
  assert.equal(last().toasts.length, 1, 'fifty of the same error is one box');
  assert.equal(last().toasts[0].count, 50);
  assert.equal(sent.length, 1, 'the server heard about it once');
  advance(31_000);
  assert.equal(sent.length, 2, 'then once more, with the repeats counted');
  assert.equal(sent[1].count, 49);
  assert.equal(last().toasts.length, 0, 'the box faded after 10 seconds');
  assert.equal(c.list()[0]!.count, 50, 'and the log still has it');
});

test('error log: only a few boxes at once, newest on top; opening the log clears them and copying works', () => {
  const { c, last, clip } = center();
  for (const r of ['sb-a', 'sb-b', 'sb-c', 'sb-d', 'sb-e']) c.report({ resource: r, message: `${r} broke` });
  assert.deepEqual(last().toasts.map((t: ErrorEntry) => t.resource), ['sb-e', 'sb-d', 'sb-c']);
  assert.equal(c.open(), true);
  assert.equal(last().toasts.length, 0);
  assert.equal(last().list.length, 5);
  const key = last().list[2].key;
  assert.equal(c.copy(key).ok, true);
  assert.match(clip(), /sb-c broke/);
  assert.match(clip(), /SB-AAAAAA/);
  c.copyAll();
  assert.match(clip(), /sb-a broke[\s\S]*sb-e broke|sb-e broke[\s\S]*sb-a broke/);
});

test('error log: an error every frame leaves one fade timer waiting, not thousands', () => {
  const { c, timers, last, advance } = center();
  for (let i = 0; i < 2000; i++) { c.report({ resource: 'sb-ui', message: `hud broke in ${['north', 'east', 'west'][i % 3]} wing` }); advance(16); }
  assert.ok(timers.length <= 6, `${timers.length} timers queued`);
  assert.equal(last().toasts.length, 3);
  advance(11_000);
  assert.equal(last().toasts.length, 0, 'and the boxes still fade on time');
});

test('error log: errors switched off while the log is open close it and hand the mouse back', () => {
  const { c, last, closed } = center();
  c.report({ resource: 'sb-ui', message: 'hud broke' });
  assert.equal(c.open(), true);
  c.setup({ show: false, staff: false, fadeSeconds: 10, maxOnScreen: 3 });
  assert.equal(c.isOpen, false);
  assert.equal(last().open, false);
  assert.equal(closed(), 1, 'sb-core is told, so it gives input back');
  c.setup({ show: false, staff: false, fadeSeconds: 10, maxOnScreen: 3 });
  assert.equal(closed(), 1, 'only once');
});

test('error log: switched off (or staff only) means no boxes and no log', () => {
  const { c, last, sent } = center({ show: false });
  c.report({ resource: 'sb-ui', message: 'hud broke' });
  assert.equal(last().toasts.length, 0);
  assert.equal(c.open(), false);
  assert.equal(sent.length, 1, 'the server console still hears about it');
});

/* =====================================================================================
 * Server side, through the real core
 * ===================================================================================== */

async function server(core: Record<string, unknown> = {}) {
  const lines: string[] = [];
  const w = await boot({ core, logSink: (l) => lines.push(l), resources: ['sb-characters'] });
  return { w, lines };
}

test('server errors: a broken command shows the player a reference, and staff the error itself', async () => {
  const { w, lines } = await server();
  const owner = w.host.join(1, 'acc-owner');
  const player = w.host.join(2, 'acc-2');
  await flush();
  w.sb.commands.register('broken', { help: 'x', preLogin: true }, () => { throw new Error('db password=hunter2 at /home/me/srv/resources/sb-jobs/dist/server.js:1:1'); });

  await w.host.command(2, '/broken');
  const seen = player.pushed('error');
  assert.equal(seen.length, 1, 'the player who ran it gets a red box');
  assert.match(seen[0].ref, /^S-[A-Z2-9]{6}$/);
  assert.equal(seen[0].stack, '', 'no server stack for players');
  assert.ok(!JSON.stringify(seen[0]).includes('hunter2'));
  assert.equal(seen[0].context, '/broken');
  assert.ok(lines.some((l) => l.includes(`ERROR ${seen[0].ref}`) && l.includes('hunter2')), 'the full error is in the console under the same reference');
  assert.equal(owner.pushed('error').length, 0, 'it was that player\'s error, not everyone\'s');

  await w.host.command(1, '/broken');
  const staffView = owner.pushed('error')[0];
  assert.match(staffView.message, /password=\*\*\*/, 'staff see the error, scrubbed');
  assert.ok(!staffView.stack.includes('/home/me'), 'and never a server path');
  await w.stop();
});

test('server errors: /testerror, logged errors go to staff, repeats are counted, and sberrors lists them', async () => {
  const { w, lines } = await server();
  const owner = w.host.join(1, 'acc-owner');
  const player = w.host.join(2, 'acc-2');
  await flush();

  await w.host.command(2, '/testerror');
  assert.ok(player.chat.some((m) => m.includes('permission')), 'only staff can make test errors');
  await w.host.command(1, '/testerror');
  assert.equal(owner.pushed('error').length, 1, 'a server test error');
  assert.deepEqual(owner.pushed('errors:test'), [{ kind: 'all' }], 'and the client is asked for its own');

  const log = w.sb.logger('sb-school');
  for (let i = 0; i < 5; i++) log.error('lesson timer failed', new Error('cannot read lesson'));
  assert.equal(player.pushed('error').length, 0, 'errors that belong to nobody are not shown to players');
  assert.ok(owner.pushed('error').some((e: ErrorEntry) => e.resource === 'sb-school' && e.context === 'lesson timer failed'), 'staff see them');
  assert.equal(lines.filter((l) => l.includes('ERROR S-') && l.includes('cannot read lesson')).length, 1, 'five repeats, one console line');
  assert.equal(w.sb.errors.recent()[0]!.count, 5);

  lines.length = 0;
  await w.host.consoleCommand('sberrors');
  assert.ok(lines.some((l) => l.includes('sb-school') && l.includes('(x5)')));
  const ref = w.sb.errors.recent()[0]!.ref;
  lines.length = 0;
  await w.host.consoleCommand(`sberrors ${ref.toLowerCase()}`);
  assert.ok(lines.some((l) => l.includes(ref) && l.includes('seen 5x')));
  await w.stop();
});

test('server errors: client reports are logged with the player and rate limited; config switches work', async () => {
  const { w, lines } = await server({ errors: { show: 'staff' } });
  const owner = w.host.join(1, 'acc-owner');
  const player = w.host.join(2, 'acc-2');
  await flush();
  await w.host.callClient(2, 'spellbox:errors:hello', {});
  assert.equal(player.pushed('errors:setup')[0].show, false, 'staff-only: players see nothing');
  await w.host.callClient(1, 'spellbox:errors:hello', {});
  assert.equal(owner.pushed('errors:setup')[0].show, true);
  assert.equal(owner.pushed('errors:setup')[0].staff, true);

  await w.host.callClient(2, 'spellbox:error', { ref: 'C-ABCDEF', side: 'page', resource: 'sb-inventory', message: 'satchel page broke', stack: '    at x (app.js:1:1)', context: 'satchel', count: 3 });
  assert.ok(lines.some((l) => l.includes('ERROR C-ABCDEF') && l.includes('nick2') && l.includes('page sb-inventory (satchel)')));
  for (let i = 0; i < 40; i++) await w.host.callClient(2, 'spellbox:error', { message: `spam ${i} ${'z'.repeat(i)}`, resource: `r${i}` });
  assert.ok(lines.filter((l) => l.includes('spam')).length <= 11, 'a client can not flood the console');
  await w.stop();

  const off = await server({ errors: { enabled: false } });
  const p = off.w.host.join(3, 'acc-owner');
  await flush();
  await off.w.host.command(3, '/testerror server');
  assert.equal(p.pushed('error').length, 0, 'switched off: nothing on screen');
  await off.w.stop();
});

/* =====================================================================================
 * The whole thing on a pretend game client
 * ===================================================================================== */

async function client() {
  const w = await boot({ core: { accounts: { login: false } } });
  const game = await startClient();
  const player = w.host.join(1, 'acc-owner');
  connect(game, w.host, player);
  await game.advance(200);
  await w.host.command(1, '/newchar Ada Pennyfeather');
  await w.host.command(1, '/play 1');
  await game.advance(500);
  return { w, game, player };
}

const state = (game: FakeGame) => game.view('sb-core').received.filter((r) => r.event === 'state').at(-1)?.payload;

test('in game: errors from any Spell-Box resource land in one red box, and F10 opens the log without leaving the cursor behind', async () => {
  const { w, game } = await client();
  await w.host.command(1, '/testerror');
  await game.advance(100);
  let s = state(game);
  assert.ok(s.show, 'the server said to show errors');
  const sides = s.toasts.map((t: ErrorEntry) => t.side).sort();
  assert.ok(sides.includes('server') && sides.includes('client'), `server and client test errors are on screen: ${sides}`);
  assert.ok(game.sentToServer.some((m) => m.name === 'spellbox:error' && /client side/.test(m.payload.message)), 'the client error went to the server console');

  // A page in another resource (sb-ui's HUD) throws: ui-kit reports it, sb-core shows it.
  game.page(game.view('sb-ui'), 'sb:error', { message: 'hud exploded', stack: '    at draw (app.js:9:9)' });
  await game.advance(10);
  s = state(game);
  assert.equal(s.toasts.length, 3);
  assert.ok(s.toasts.some((t: ErrorEntry) => t.resource === 'sb-ui' && t.side === 'page' && t.context === 'hud'));

  // Another resource's own client script logs an error.
  (game.exports['sb-core']!.client as any).errors.report({ resource: 'sb-inventory', message: 'satchel broke' });
  await game.advance(10);
  assert.equal(state(game).toasts[0].resource, 'sb-inventory', 'newest on top');

  assert.equal(game.view('sb-core').focus, 0, 'boxes never take the mouse');
  assert.deepEqual(game.captured(), [], 'the player can still play');
  game.pressKeybind('errors');
  await game.advance(10);
  assert.ok(game.view('sb-core').focus > 0, 'F10: the log takes the mouse to be clicked');
  assert.ok(game.pauseHolds.has('sb-core'), "the game's pause menu is held shut while the log is open");
  s = state(game);
  assert.equal(s.open, true);
  assert.equal(s.toasts.length, 0);
  assert.ok(s.list.length >= 4);

  game.page(game.view('sb-core'), 'copy', { key: s.list[0].key });
  await game.advance(10);
  assert.match(game.clipboard, /Spell-Box error report/);
  assert.match(game.clipboard, /satchel broke/);
  assert.ok(game.view('sb-core').received.some((r) => r.event === 'copied' && r.payload.ok));

  game.page(game.view('sb-core'), 'close');
  await game.advance(10);
  assert.deepEqual(game.captured(), [], 'closing gives the mouse back');
  assert.ok(game.pauseHolds.has('sb-core'), 'still held for a moment, while the game handles the Esc that closed it');
  await game.advance(500);
  assert.equal(game.pauseHolds.size, 0, "then the pause menu works again");
  assert.equal(game.pressKey('w'), 'game');
  await w.stop();
});

test('in game: F10 caught by both the page and the game closes the log once, and it stays closed', async () => {
  const { w, game } = await client();
  await w.host.command(1, '/testerror');
  await game.advance(100);
  game.pressKeybind('errors');
  await game.advance(500);
  assert.equal(state(game).open, true);
  // The page sees F10 and closes; the game reports the same press as a keybind a moment later.
  game.page(game.view('sb-core'), 'close');
  game.pressKeybind('errors');
  await game.advance(10);
  assert.equal(state(game).open, false, 'the second report of the same key does not reopen it');
  assert.deepEqual(game.captured(), []);
  // A real press later opens it again.
  await game.advance(500);
  game.pressKeybind('errors');
  await game.advance(10);
  assert.equal(state(game).open, true);
  await w.stop();
});

test('in game: a burst of errors reaches the page as a handful of redraws, not one per error', async () => {
  const { w, game } = await client();
  await game.advance(100);
  const before = game.view('sb-core').received.filter((r) => r.event === 'state').length;
  const core = game.exports['sb-core']!.client as any;
  for (let i = 0; i < 200; i++) core.errors.report({ resource: 'sb-inventory', message: 'satchel broke' });
  await game.advance(50);
  const draws = game.view('sb-core').received.filter((r) => r.event === 'state').length - before;
  assert.ok(draws >= 1 && draws <= 3, `${draws} redraws`);
  assert.equal(state(game).toasts[0].count, 200, 'the last one has every repeat counted');
  await w.stop();
});

test('in game: a page error from the error page itself (/testerror page) is asked for', async () => {
  const { w, game } = await client();
  await w.host.command(1, '/testerror page');
  await game.advance(10);
  assert.ok(game.view('sb-core').received.some((r) => r.event === 'test'), 'the page is told to throw');
  await w.stop();
});

test('in game: the HUD is told to hide (not handed an empty object) at character select', async () => {
  const { w, game } = await client();
  await w.host.command(1, '/logout');
  await game.advance(50);
  const huds = game.view('sb-ui').received.filter((r) => r.event === 'hud');
  assert.deepEqual(huds.at(-1)!.payload, { hidden: true });
  assert.ok(huds.every((r) => r.payload && (r.payload.hidden === true || typeof r.payload.name === 'string')), 'every hud message either hides it or has a name');
  await w.stop();
});
