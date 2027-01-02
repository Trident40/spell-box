import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { withOwnDatabase } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { Modules, startupSummary } from '../resources/sb-core/server/core/summary.js';
import { startSpellBox } from '../resources/sb-core/server/app.js';
import { FakeHost } from './fake-host.js';

/* What a resource author sees when they call the core wrong, and what an owner sees at start-up. */

let w: World | undefined;
const lines: string[] = [];
const start = async (options: Parameters<typeof boot>[0] = {}) => {
  lines.length = 0;
  w = await boot({ resources: ['sb-characters'], logSink: (l) => lines.push(l), ...options });
  return w;
};
afterEach(async () => { await w?.stop(); w = undefined; });

describe('core: calling the API wrong', () => {
  it('names the call, what it got and what it wanted', async () => {
    const { sb } = await start();
    const bad = (fn: () => unknown, message: RegExp) => assert.throws(fn, (e: Error) => e instanceof TypeError && message.test(e.message), String(message));
    bad(() => sb.on('player:loaded', undefined as never), /^sb\.on\("player:loaded", handler\): handler must be a function, got undefined$/);
    bad(() => sb.on('' as never, () => {}), /^sb\.on\(event, handler\): event must be a non-empty string, got ""$/);
    bad(() => sb.callbacks.register('shop:buy', 'nope' as never), /^sb\.callbacks\.register\("shop:buy", handler, options\): handler must be a function, got "nope"$/);
    bad(() => sb.callbacks.register('shop:buy', () => 1, { perSecond: 0 }), /options\.perSecond must be a number above 0, got 0$/);
    bad(() => sb.callbacks.register('shop:buy', () => 1, { validate: {} as never }), /options\.validate must be a function, got an object$/);
    bad(() => sb.callbacks.registerPreLogin(undefined as never, () => 1), /name must be a non-empty string, got undefined$/);
    bad(() => sb.commands.register('/wave', { help: 'Wave' }, () => {}), /a command name is letters, numbers, - and _ only \(leave out the slash\)$/);
    bad(() => sb.commands.register('wave', {} as never, () => {}), /options\.help must be a string/);
    bad(() => sb.commands.register('wave', { help: 'Wave' }, null as never), /handler must be a function, got null$/);
    bad(() => sb.console.register('thing', 5 as never), /^sb\.console\.register\("thing", handler\): handler must be a function, got 5$/);
    bad(() => sb.every('soon' as never, () => {}), /^sb\.every\(ms, fn\): ms must be a number above 0, got "soon"$/);
    bad(() => sb.items.useable('chocolate_frog', undefined as never), /^sb\.items\.useable\("chocolate_frog", handler\): handler must be a function/);
    bad(() => sb.characters.onCreate({} as never), /^sb\.characters\.onCreate\(hook\): hook must be a function, got an object$/);
    bad(() => sb.i18n.register('my-thing', 'en' as never), /^sb\.i18n\.register\("my-thing", locales\): locales must be an object, got "en"$/);
    bad(() => sb.subjects.register('runes', { } as never), /subject\.label must be a non-empty string/);
    bad(() => sb.logger('' as never), /^sb\.logger\(name\): name must be a non-empty string/);
    // The right calls still work.
    sb.commands.register('wave', { help: 'Wave' }, () => {});
    sb.callbacks.register('shop:buy', () => 1, { perSecond: 2 });
  });

  it('says what is wrong with a migration before touching the database', async () => {
    const { sb } = await start();
    const db = withOwnDatabase(sb).database;
    await assert.rejects(db.migrate('' as string, {}), /owner is your resource's short name/);
    await assert.rejects(db.migrate('my-shop', [] as never), /migrations must be an object like/);
    await assert.rejects(db.migrate('my-shop', { '0001_first': {} as never }), /"0001_first" has no up\(db\) function/);
    await assert.rejects(
      db.migrate('my_shop', { '0001_first': { up: async (k) => { await k.schema.createTable('sb_users').addColumn('x', 'integer').execute(); } } }),
      /^Error: database update for my_shop failed: .*Nothing after it was applied; fix the cause and restart the resource\.$/s,
    );
    await db.migrate('my_shop2', { '0001_first': { up: async (k) => { await k.schema.createTable('my_shop_stock').addColumn('n', 'integer').execute(); } } });
  });

  it('explains once why a harmless wrong call did nothing', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)!;
    assert.equal(p.money.add('bank', 100, 'wages'), false);
    assert.equal(p.money.add('bank', 100, 'wages'), false);
    assert.equal(p.money.add('purse', 'ten' as never, 'wages'), false);
    assert.equal(p.items.add('golden_snitch', 1), false);
    assert.equal(p.items.add('chocolate_frog', 1.5), false);
    assert.equal(world.sb.getPlayer('1' as never), undefined);
    assert.equal(await world.sb.money.addOffline(p.citizenId.replace(/.$/, 'Z'), 'savings', 5, 'x'), false);
    const hints = lines.filter((l) => l.startsWith('[sb-core:api] WARN'));
    assert.equal(hints.filter((l) => l.includes('there is no account "bank". The accounts are: purse, gringotts.')).length, 1, 'said once, not every time');
    assert.ok(hints.some((l) => l.includes('the amount must be a number of Knuts, got NaN')));
    assert.ok(hints.some((l) => l.includes('player.items.add("golden_snitch"): there is no such item')));
    assert.ok(hints.some((l) => l.includes('count must be a whole number of 1 or more')));
    assert.ok(hints.some((l) => l.includes('sb.getPlayer("1"): expects the game\'s connection number')));
    assert.ok(hints.some((l) => l.includes('sb.money.addOffline(..., "savings", ...): there is no such account')));
    // Ordinary "no" answers stay quiet: not enough money is not a bug.
    const before = hints.length;
    assert.equal(p.money.remove('purse', 10 ** 9, 'too much'), false);
    assert.equal(lines.filter((l) => l.startsWith('[sb-core:api] WARN')).length, before);
  });

  it('uses the real character when another resource hands a player back', async () => {
    const world = await start();
    await playable(world);
    const p = world.sb.getPlayer(1)!;
    p.items.add('chocolate_frog', 1);
    let uses = 0;
    let release!: () => void;
    world.sb.items.useable('chocolate_frog', async () => { uses++; await new Promise<void>((r) => { release = r; }); });
    // Two copies of the same player, the way they arrive from another resource: one use at a time still holds.
    const first = world.sb.items.use({ ...p }, 1);
    const second = await world.sb.items.use({ ...p }, 1);
    assert.equal(second, false, 'the second click waits its turn');
    release();
    assert.equal(await first, true);
    assert.equal(uses, 1);
    assert.equal(p.items.count('chocolate_frog'), 0);
    assert.equal(await world.sb.items.use({ source: 99 } as never, 1), false);
  });

  it('does not write to the database for a language picked over and over', async () => {
    const world = await start();
    await playable(world);
    let changes = 0;
    world.sb.on('player:languageChanged', () => { changes++; });
    // All at once: the limit is by the clock, and a real database makes one-at-a-time slow enough to refill it.
    await Promise.all(Array.from({ length: 40 }, (_, i) => world.host.callClient(1, 'spellbox:lang', { choose: i % 2 ? 'de' : 'fr' })));
    assert.ok(changes >= 1 && changes <= 5, `a burst of 40 picks went through ${changes} time(s)`);
  });
});

describe('core: the start-up summary', () => {
  const base = { version: '0.2.37', hostVersion: '1.18.2', database: 'mysql 127.0.0.1:3306/spellbox (pool of 20)', login: true, language: 'en', counts: { items: 9, jobs: 10, gangs: 1 } };

  it('lists what started, what failed, what is only installed and what is missing', () => {
    const out = startupSummary({
      ...base,
      modules: { tracked: true, started: ['sb-characters', 'sb-core', 'sb-ui'], idle: ['sb-shops'], failed: [{ name: 'sb-school', reason: 'config/school.json is invalid' }], missing: ['sb-login', 'sb-auror'] },
      recovered: { found: 2, left: 0 },
    });
    const text = out.map((l) => l.text.replace(/ {2,}/g, ' '));
    assert.equal(text[0], '---- Spell-Box 0.2.37 on ArcaneMP 1.18.2 ----');
    assert.ok(text.includes(' database mysql 127.0.0.1:3306/spellbox (pool of 20)'));
    assert.ok(text.includes(' started sb-characters, sb-core, sb-ui (3)'));
    assert.ok(text.includes(' FAILED sb-school: config/school.json is invalid'));
    assert.ok(text.some((t) => t.startsWith(' not started sb-shops. It is in the resources folder but didn\'t start')));
    assert.ok(text.includes(' not installed sb-login, sb-auror (optional)'));
    assert.ok(text.includes(" recovered 2 character save(s) the last run couldn't write"));
    assert.equal(out.find((l) => l.text.includes('FAILED'))!.level, 'warn');
  });

  it('shouts when a resource Spell-Box cannot do without is missing', () => {
    const out = startupSummary({ ...base, modules: { tracked: true, started: ['sb-core'], idle: [], failed: [], missing: ['sb-ui', 'sb-shops'] } });
    const missing = out.find((l) => l.text.includes('MISSING'))!;
    assert.equal(missing.level, 'warn');
    assert.match(missing.text, /sb-ui\. Spell-Box needs it: copy the folder from the release/);
    assert.ok(out.some((l) => /not installed +sb-shops \(optional\)/.test(l.text)));
  });

  it('follows resources as the game reports them, and prints the summary on request', async () => {
    const world = await start();
    const parent = path.dirname(world.host.resourceDir);
    for (const name of ['sb-ui', 'sb-school', 'sb-jobs']) {
      fs.mkdirSync(path.join(parent, name), { recursive: true });
      fs.writeFileSync(path.join(parent, name, 'package.json'), JSON.stringify({ name, version: '0.0.0' }));
    }
    const m = new Modules(world.host.resourceDir);
    m.tracked = true;
    m.start('sb-ui'); m.start('sb-school'); m.start('some-other-resource');
    m.fail('sb-school', 'sb-core did not start in time.\n  at somewhere');
    const r = m.report();
    assert.deepEqual(r.started, ['sb-core', 'sb-ui']);
    assert.deepEqual(r.failed, [{ name: 'sb-school', reason: 'sb-core did not start in time.' }]);
    assert.deepEqual(r.idle, ['sb-jobs']);
    assert.ok(r.missing.includes('sb-login') && !r.missing.includes('sb-ui'));
    m.stop('sb-ui');
    assert.deepEqual(m.report().idle, ['sb-jobs', 'sb-ui']);

    lines.length = 0;
    await world.host.consoleCommand('sbmodules');
    assert.ok(lines.some((l) => /---- Spell-Box \d+\.\d+\.\d+ on ArcaneMP test ----/.test(l)));
    assert.ok(lines.some((l) => /database +(sqlite|mysql)/.test(l)));
  });

  it('prints by itself once resources have stopped arriving, and marks one that failed to start', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-dx-'));
    const coreDir = path.join(dir, 'sb-core');
    fs.mkdirSync(coreDir);
    const host = new FakeHost(coreDir);
    let started: ((name: string) => void) | undefined;
    Object.assign(host, { onResourceStarted: (h: (name: string) => void) => { started = h; }, onResourceStopped: () => {} });
    const out: string[] = [];
    const realSetTimeout = globalThis.setTimeout;
    // The summary waits for a quiet moment; here that moment is "now".
    globalThis.setTimeout = ((fn: () => void, _ms?: number) => realSetTimeout(fn, 0)) as never;
    let sb;
    try {
      sb = await startSpellBox(host, { config: { database: { driver: 'sqlite', sqlite: { file: ':memory:' } }, accounts: { login: false }, counter: { enabled: false } }, logSink: (l) => out.push(l), schedule: () => {} });
      started!('sb-school');
      sb.api.errors.report(new Error('config/school.json is invalid'), { resource: 'sb-school', context: 'starting up' });
      await new Promise((r) => realSetTimeout(r, 20));
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.ok(out.some((l) => /WARN +FAILED +sb-school: config\/school.json is invalid/.test(l)), out.join('\n'));
    assert.ok(out.some((l) => /started +sb-core \(1\)/.test(l)));
    await sb.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('core: what a client can send', () => {
  const answers = (p: { events: { name: string; payload: any }[] }) => p.events.filter((e) => e.name === 'spellbox:cbr').map((e) => e.payload);

  it('turns a made-up character away with a message, not a server error', async () => {
    const world = await start();
    const inputs = [{ firstName: 'A'.repeat(200), lastName: 'Pennyfeather' }, { firstName: 'Ada', lastName: 'Pennyfeather', birthdate: 'yesterday' }, 'nonsense'];
    const got: any[] = [];
    // One player each: making characters is limited to one request a second.
    for (const [i, input] of inputs.entries()) {
      const p = world.host.join(i + 1, `acc-${i + 1}`);
      await flush();
      await world.host.callClient(i + 1, 'spellbox:cb', { id: 1, name: 'sb-characters:create', input });
      got.push(answers(p)[0]);
    }
    const [long, date, junk] = got;
    assert.deepEqual(long.result, { ok: false, reason: 'Names need 2 to 20 letters (spaces, hyphens and apostrophes are fine).' });
    assert.match(date.result.reason, /birthdate/);
    assert.equal(junk.result.ok, false);
    assert.equal(world.sb.errors.recent().length, 0, 'nothing for the error log');
  });

  it('holds a player to a handful of slow requests at once', async () => {
    const world = await start();
    await playable(world);
    const p = world.host.getPlayer(1)!;
    let running = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    world.sb.callbacks.register('test:slow', async () => { running++; await gate; return 'done'; }, { perSecond: 1000 });
    for (let i = 1; i <= 40; i++) void world.host.callClient(1, 'spellbox:cb', { id: 100 + i, name: 'test:slow' });
    await flush();
    assert.equal(running, 24, 'the rest were told to slow down');
    assert.equal(answers(p).filter((a) => a.error === 'slow down').length, 16);
    release();
    await flush();
    assert.equal(answers(p).filter((a) => a.result === 'done').length, 24);
    // And they're free to ask again afterwards.
    await world.host.callClient(1, 'spellbox:cb', { id: 999, name: 'test:slow' });
    assert.equal(answers(p).at(-1).result, 'done');
  });

  it('ignores requests it cannot make sense of', async () => {
    const world = await start();
    await playable(world);
    const p = world.host.getPlayer(1)!;
    const before = p.events.length;
    for (const junk of [null, 5, 'not json', { id: 'x', name: 'y' }, { id: 1.5, name: 'spellbox:useItem' }, { id: 1, name: 'x'.repeat(500) }, { id: 1 }]) {
      await world.host.callClient(1, 'spellbox:cb', junk);
    }
    assert.equal(p.events.length, before, 'no answer, no error');
  });

  it('slows down someone spamming chat commands, and says so once', async () => {
    const world = await start();
    const p = await playable(world);
    let ran = 0;
    world.sb.commands.register('ping', { help: 'Ping' }, () => { ran++; });
    p.chat.length = 0;
    await Promise.all(Array.from({ length: 60 }, () => world.host.command(1, '/ping')));
    assert.ok(ran >= 10 && ran <= 16, `ran ${ran} of 60`);
    assert.equal(p.chat.filter((m) => m === 'Slow down a moment.').length, 1);
    // A command nobody registered isn't counted against them (another framework's, or a typo).
    for (let i = 0; i < 30; i++) await world.host.command(1, '/someothercommand');
    assert.equal(p.chat.filter((m) => m === 'Slow down a moment.').length, 1);
  });
});

describe('core: listeners a stopped resource left behind', () => {
  it('drops a listener that only fails since a resource stopped, and keeps one that just has a bug', async () => {
    const { Bus } = await import('../resources/sb-core/server/kernel/bus.js');
    const said: string[] = [];
    const log = { debug() {}, info() {}, warn: (m: string) => said.push(`WARN ${m}`), error: (m: string) => said.push(`ERROR ${m}`), child: () => log };
    const bus = new Bus(log as never);
    let dead = 0, buggy = 0, fine = 0;
    bus.on('tick', () => { dead++; throw new Error('resource is not running'); });
    bus.on('tick', () => { fine++; });
    // No resource has stopped: a failing listener is a bug to keep reporting, not something to drop.
    for (let i = 0; i < 8; i++) bus.emit('tick');
    assert.equal(dead, 8);
    assert.equal(said.filter((l) => l.startsWith('ERROR')).length, 8);

    bus.resourceStopped();
    bus.on('tick', () => { buggy++; if (buggy % 2) throw new Error('sometimes'); }); // added after the stop
    said.length = 0;
    for (let i = 0; i < 10; i++) bus.emit('tick');
    assert.equal(dead, 9, 'let go at the next failure: it had failed every time already');
    assert.equal(buggy, 10, 'a listener that works now and then stays');
    assert.equal(fine, 18);
    assert.equal(said.filter((l) => l.startsWith('WARN dropped a listener for tick')).length, 1);
    assert.equal(bus.size, 2);
  });

  it('drops a listener at once when the game says its resource has stopped', async () => {
    const { Bus } = await import('../resources/sb-core/server/kernel/bus.js');
    const said: string[] = [];
    const log = { debug() {}, info: (m: string) => said.push(`INFO ${m}`), warn: (m: string) => said.push(`WARN ${m}`), error: (m: string) => said.push(`ERROR ${m}`), child: () => log };
    const bus = new Bus(log as never);
    let gone = 0;
    bus.on('tick', () => { gone++; throw new Error('The function belongs to a resource that has stopped'); });
    for (let i = 0; i < 5; i++) bus.emit('tick');
    assert.equal(gone, 1, 'called once, never again');
    assert.equal(bus.size, 0);
    assert.deepEqual(said.map((l) => l.split(' ')[0]), ['INFO'], 'one quiet line, no error');
  });

  it('a resource takes its own timers and listeners back when it stops', async () => {
    const world = await start();
    const g = globalThis as { Events?: unknown };
    const before = g.Events;
    const stops: ((name: unknown) => void)[] = [];
    g.Events = { on: (event: string, h: (name: unknown) => void) => { if (event === 'resourceStop') stops.push(h); } };
    try {
      // As the SDK hands it to a resource. Its name is the folder its code sits in: here, the SDK's own src.
      const sb = withOwnDatabase({ ...world.sb });
      let heard = 0;
      sb.on('test:thing', () => { heard++; });
      sb.every(3_600_000, () => {});
      world.sb.emit('test:thing');
      for (const h of stops) h('sb-someone-else');
      world.sb.emit('test:thing');
      assert.equal(heard, 2, 'another resource stopping changes nothing');
      assert.equal(stops.length, 1, 'it listens for its own stop');
      for (const h of stops) h('src');
      world.sb.emit('test:thing');
      assert.equal(heard, 2, 'its listener went with it');
    } finally { g.Events = before; }
  });

  it('takes its listener off the bus when a resource unsubscribes', async () => {
    const world = await start();
    const bus = (world.core as unknown as { api: { on: (e: string, h: () => void) => () => void } }).api;
    let n = 0;
    const off = bus.on('test:thing', () => { n++; });
    world.sb.emit('test:thing');
    off();
    world.sb.emit('test:thing');
    assert.equal(n, 1);
  });
});
