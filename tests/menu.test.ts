import assert from 'node:assert/strict';
import { afterEach, describe, it, test } from 'node:test';
import { getMenu, onMenu, type MenuEntryView, type SpellBoxMenuApi } from '@spellbox/sdk';
import { register as registerMenu, type Menu, type MenuView } from '../resources/sb-menu/server/register.js';
import { acrossResources } from './boundary.js';
import { connect, FakeGame, type FakeView } from './fake-client.js';
import { ALL, boot, flush, playable, type ResourceName, type World } from './harness.js';

let w: World;
let menu: Menu;
afterEach(async () => { await w?.stop(); });

/** Boots a server and starts sb-menu on it the way a real server does: last, with sb-core's API handed across. */
const start = async (options: { config?: Record<string, unknown>; resources?: ResourceName[]; auror?: boolean } = {}) => {
  const resources = options.resources ?? (options.auror ? [...ALL, 'sb-auror' as const] : ALL);
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, resources });
  menu = registerMenu(acrossResources(w.sb), { resourceDir: w.dir, config: options.config ?? {} });
  w.exports['sb-menu'] = { menu: menu.api };
  menu.ready();
  return w;
};

let cbId = 0;
const call = async (player: number, name: string, input: unknown = {}) => {
  const id = ++cbId;
  await w.host.callClient(player, 'spellbox:cb', { id, name, input });
  await flush();
  const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
  return reply.ok ? reply.result : { ok: false, reason: reply.error };
};
const ids = (v: MenuView) => v.sections.flatMap((s) => s.entries.map((e) => e.id));
const student = (id = 1, account = 'acc-1') => playable(w, id, account);
const adult = (id = 1, account = 'acc-1') => playable(w, id, account, 'female mature');

describe('sb-menu', () => {
  it('lists what a student can open, in sections, and nothing meant for adults or staff', async () => {
    await start();
    await student();
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.deepEqual(v.sections.map((s) => s.id), ['you', 'school', 'work', 'help']);
    assert.deepEqual(ids(v), ['satchel', 'spellbook', 'level', 'planner', 'timetable', 'housecup', 'job', 'jobs', 'report', 'language', 'characters']);
    assert.equal(v.sections[0]!.label, 'Yourself');
    assert.equal(v.sections[0]!.entries[0]!.label, 'Satchel');
    assert.match(v.me.line, /Year 1/);
    assert.equal(v.me.name, 'Ada Pennyfeather');
    // Keys: the staff ones stay out, the satchel hint points at a key that is listed.
    assert.deepEqual(v.keys.map((k) => k.id), ['menu', 'satchel', 'hotbar', 'spellbook', 'eye', 'errors', 'level', 'planner', 'jobs', 'jobwork']);
    assert.equal(v.sections[0]!.entries[0]!.key, 'satchel');
    assert.equal(v.keys.find((k) => k.id === 'eye')!.hold, true);
  });

  it('shows adults Gringotts and hides the school planner', async () => {
    await start();
    await adult();
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.ok(ids(v).includes('gringotts'));
    assert.ok(!ids(v).includes('planner'), 'the planner is for students');
    assert.ok(!ids(v).includes('boss'), 'not a boss');
    assert.ok(!ids(v).includes('auror'), 'sb-auror is not running');
    assert.ok(!ids(v).includes('staff'));
  });

  it('keeps a previously valid owner file bootable and warns on an excluded key', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    await start({ config: { key: 'F19' } });
    await student();
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.equal(v.key, 'f6');
    assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('f19')));
    assert.equal(new Set(v.keys.map((k) => k.id)).size, v.keys.length);
    assert.equal(v.keys.find((k) => k.id === 'satchel')?.resource, 'sb-inventory');
  });

  it('only lists a resource that is installed', async () => {
    await start({ resources: ['sb-characters', 'sb-school', 'sb-jobs'] });
    await adult();
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.deepEqual(ids(v), ['timetable', 'housecup', 'job', 'jobs', 'language', 'characters']);
    assert.deepEqual(v.keys.map((k) => k.id), ['menu', 'errors', 'jobs', 'jobwork']);
  });

  it('shows staff their menu, bosses their staff and officers the Auror Office', async () => {
    await start({ auror: true });
    await adult(1, 'acc-owner');
    const p = w.sb.getPlayer(1)!;
    let v = await call(1, 'sb-menu:open') as MenuView;
    assert.ok(ids(v).includes('staff'), 'owners hold admin.panel');
    assert.ok(v.keys.some((k) => k.id === 'staff') && v.keys.some((k) => k.id === 'noclip'));
    assert.ok(!ids(v).includes('auror'));

    const top = Math.max(...Object.keys(w.sb.jobs.get('auror')!.grades).map(Number));
    assert.equal(p.setJob('auror', top, { force: true }).ok, true);
    p.setDuty(true);
    await flush();
    await new Promise((r) => setTimeout(r, 300)); // callbacks are rate limited per player
    v = await call(1, 'sb-menu:open') as MenuView;
    assert.ok(ids(v).includes('auror'), 'an officer on duty');
    assert.ok(ids(v).includes('boss'), 'the top grade runs the place');
    assert.equal(v.sections.find((s) => s.id === 'work')!.entries.find((e) => e.id === 'auror')!.key, 'auror');
    assert.match(v.me.line, /Auror/);
  });

  it('runs a command entry on the player\'s own client, and nothing they cannot see', async () => {
    await start();
    const c = await student();
    assert.deepEqual(await call(1, 'sb-menu:run', { id: 'job' }), { ok: true });
    await flush();
    assert.deepEqual(c.pushed('menu:run').at(-1), { command: 'job' });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await call(1, 'sb-menu:run', { id: 'gringotts' }), { ok: false }, 'a student cannot run the adults\' entry');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await call(1, 'sb-menu:run', { id: '../nope' })).ok, false);
    assert.equal(c.pushed('menu:run').length, 1);
  });

  it('asks what happened before sending a report', async () => {
    await start();
    const c = await student();
    await call(1, 'sb-menu:run', { id: 'report' });
    const req = c.pushed('ui').at(-1);
    assert.equal(req.kind, 'input');
    assert.equal(req.title, 'Report to staff');
    await w.host.callClient(1, 'spellbox:uiResult', { id: req.id, value: 'someone is\nblocking the door' });
    await flush();
    assert.deepEqual(c.pushed('menu:run').at(-1), { command: 'report someone is blocking the door' });
  });

  it('closing the question runs nothing', async () => {
    await start();
    const c = await student();
    await call(1, 'sb-menu:run', { id: 'report' });
    await w.host.callClient(1, 'spellbox:uiResult', { id: c.pushed('ui').at(-1).id, value: null });
    await flush();
    assert.equal(c.pushed('menu:run').length, 0);
  });

  it('/menu opens it from the server', async () => {
    await start();
    const c = await student();
    await w.host.command(1, '/menu');
    const v = c.pushed('menu:open').at(-1) as MenuView;
    assert.ok(ids(v).includes('satchel'));
    assert.deepEqual(c.pushed('menu:key').at(-1), { key: 'f6' });
  });

  it('takes entries from other resources: visible(), events, onSelect, replace and remove', async () => {
    await start();
    const c = await student();
    const p = w.sb.getPlayer(1)!;
    const api = getMenu()!;
    assert.ok(api, 'getMenu() finds the export');
    const picked: string[] = [];
    let open = true;
    w.sb.on('honeydukes:orders', (player: { citizenId: string }, text?: string) => { picked.push(`event ${player.citizenId} ${text ?? ''}`.trim()); });
    api.registerEntry({ id: 'honeydukes:orders', label: 'Sweet orders', glyph: 'food', section: 'work', order: 5, event: 'honeydukes:orders', visible: (player) => open && player.data.stage === 'student' });
    api.registerEntry({ id: 'honeydukes:till', label: 'Count the till', section: 'Honeydukes', onSelect: (player) => { picked.push(`till ${player.citizenId}`); } });
    api.registerEntry({ id: 'honeydukes:map', label: 'Shop map', clientEvent: 'honeydukes:map' });
    api.registerEntry({ id: 'honeydukes:ghost', label: 'A command nobody registered', command: 'nosuchcommand' });
    api.registerEntry({ id: 'honeydukes:nothing', label: 'Does nothing' } as never);

    let shown = api.entries(p);
    assert.deepEqual(shown.filter((e) => e.id.startsWith('honeydukes')).map((e) => e.id), ['honeydukes:orders', 'honeydukes:till', 'honeydukes:map']);
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.deepEqual(v.sections.map((s) => s.id), ['you', 'school', 'work', 'Honeydukes', 'help', 'more'], 'own sections sit before help');
    assert.equal(v.sections.find((s) => s.id === 'work')!.entries[0]!.id, 'honeydukes:orders', 'order 5 comes first');
    assert.equal(v.sections.find((s) => s.id === 'Honeydukes')!.label, 'Honeydukes');

    for (const id of ['honeydukes:orders', 'honeydukes:till', 'honeydukes:map']) {
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(await call(1, 'sb-menu:run', { id }), { ok: true });
    }
    await flush();
    assert.deepEqual(picked, [`event ${p.citizenId}`, `till ${p.citizenId}`]);
    assert.deepEqual(c.pushed('honeydukes:map').at(-1), { entry: 'honeydukes:map' });

    open = false;
    assert.ok(!api.entries(p).some((e) => e.id === 'honeydukes:orders'), 'visible() is asked every time');
    // The same id again replaces the entry; a built-in one can be taken out.
    api.registerEntry({ id: 'honeydukes:map', label: 'The way to the shop', clientEvent: 'honeydukes:map' });
    assert.equal(api.removeEntry('housecup'), true);
    assert.equal(api.removeEntry('housecup'), false);
    shown = api.entries(p);
    assert.equal(shown.find((e: MenuEntryView) => e.id === 'honeydukes:map')!.label, 'The way to the shop');
    assert.ok(!shown.some((e) => e.id === 'housecup'));
  });

  it('a visible() that throws hides its entry instead of breaking the menu', async () => {
    await start();
    await student();
    getMenu()!.registerEntry({ id: 'broken', label: 'Broken', command: 'job', visible: () => { throw new Error('boom'); } });
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.ok(!ids(v).includes('broken'));
    assert.ok(ids(v).includes('satchel'));
  });

  it('lets a resource list its keys', async () => {
    await start();
    await student();
    const api = getMenu()!;
    api.registerKey({ id: 'honeydukes:till', label: 'Open the till', key: 'k', resource: 'honeydukes', order: 15 });
    api.registerEntry({ id: 'honeydukes:till', label: 'Till', command: 'job', key: 'honeydukes:till' });
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.deepEqual(v.keys[1], { id: 'honeydukes:till', label: 'Open the till', key: 'k', hold: false, resource: 'honeydukes', bind: 'honeydukes:till' });
    assert.equal(v.sections.flatMap((s) => s.entries).find((e) => e.id === 'honeydukes:till')!.key, 'honeydukes:till');
    assert.equal(api.removeKey('honeydukes:till'), true);
  });

  it('onMenu covers a menu that starts after the resource', async () => {
    w = await boot({ school: { day: { enabled: false } }, resources: ['sb-characters', 'sb-jobs'] });
    let added = 0;
    const add = (m: SpellBoxMenuApi) => { added++; m.registerEntry({ id: 'late', label: 'Late', command: 'job' }); };
    onMenu(w.sb, add); // sb-menu isn't up yet
    assert.equal(added, 0);
    menu = registerMenu(acrossResources(w.sb), { resourceDir: w.dir, config: {} });
    w.exports['sb-menu'] = { menu: menu.api };
    menu.ready();
    assert.equal(added, 1);
    await student();
    assert.ok(menu.api.entries(w.sb.getPlayer(1)!).some((e) => e.id === 'late'));
  });

  it('config: hide entries, add the server\'s own, switch the keys off', async () => {
    await start({ config: { key: 'm', showKeys: false, hide: ['housecup', 'jobs'], entries: [{ id: 'rules', label: 'Server rules', command: '/help', section: 'help', order: 1, glyph: 'scroll' }] } });
    const c = await student();
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.ok(!ids(v).includes('housecup') && !ids(v).includes('jobs'));
    assert.equal(v.sections.find((s) => s.id === 'help')!.entries[0]!.id, 'rules');
    assert.deepEqual(v.keys, []);
    assert.equal(v.sections[0]!.entries[0]!.key, null, 'no key hints without the list');
    assert.equal(v.key, 'm');
    await new Promise((r) => setTimeout(r, 300));
    await call(1, 'sb-menu:run', { id: 'rules' });
    assert.deepEqual(c.pushed('menu:run').at(-1), { command: 'help' });
  });

  it('config: says what is wrong', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const bad = (config: unknown, why: RegExp) => assert.throws(() => registerMenu(acrossResources(w.sb), { resourceDir: w.dir, config }), why);
    bad({ key: 'f12' }, /f9, f12 and escape/);
    bad({ key: 'not a key' }, /key name/);
    bad({ entries: [{ id: 'x', label: 'X' }] }, /entries\.0\.command/);
    bad({ entries: [{ id: 'x', label: 'X', command: 'say hi\n/kick 1' }] }, /entries\.0\.command/);
    bad({ hide: 'housecup' }, /hide/);
  });

  it('speaks the player\'s language', async () => {
    await start();
    await student();
    assert.equal(w.sb.i18n.set(1, 'de'), true);
    const v = await call(1, 'sb-menu:open') as MenuView;
    assert.equal(v.sections[0]!.label, 'Du selbst');
    assert.equal(v.sections[0]!.entries[0]!.label, 'Ranzen');
    assert.equal(v.keys[0]!.label, 'Schnellmenü');
  });
});

/* =====================================================================================
 * The client script, on the pretend game
 * ===================================================================================== */

const lastPayload = (v: FakeView, event: string) => v.received.filter((r) => r.event === event).at(-1)?.payload;

test('sb-menu client: the key opens it, picking an entry closes it and types the command', async () => {
  await start();
  const player = await student();
  const game = new FakeGame();
  const sent: string[] = [];
  game.extra.Chat = { isOpen: () => false, send: (text: string) => { sent.push(text); } };
  await game.start('sb-core');
  await game.start('sb-spells', 'resources/sb-spells/client/main.ts');
  await game.start('sb-menu', 'resources/sb-menu/client/main.ts');
  connect(game, w.host, player);
  await game.advance(200);
  assert.deepEqual(game.captured(), []);

  game.pressKeybind('menu');
  await game.advance(100);
  const hub = game.view('sb-menu');
  assert.ok(hub.focus > 0, 'the menu has the mouse and keyboard');
  const shown = lastPayload(hub, 'open');
  assert.ok(shown.sections[0].entries.some((e: { id: string }) => e.id === 'satchel'));
  // Keys arrive as text for a key cap, and the spellbook's comes from sb-spells itself.
  assert.deepEqual(shown.keys.find((k: { id: string }) => k.id === 'menu'), { id: 'menu', label: 'Quick menu', hold: false, key: 'F6' });
  assert.equal(shown.keys.find((k: { id: string }) => k.id === 'spellbook').key, 'B');
  assert.equal(shown.keys.find((k: { id: string }) => k.id === 'eye').key, 'Left Alt');

  game.page(hub, 'run', { id: 'job' });
  await game.advance(100);
  assert.deepEqual(game.captured(), [], 'the menu let go before the entry ran');
  assert.deepEqual(sent, ['/job']);
  assert.equal(lastPayload(hub, 'close') !== undefined || hub.received.some((r) => r.event === 'close'), true);

  // Open, then the key again: closed, nothing ran.
  await game.advance(1000);
  game.pressKeybind('menu');
  await game.advance(100);
  assert.ok(hub.focus > 0);
  game.page(hub, 'close');
  await game.advance(100);
  assert.deepEqual(game.captured(), []);
  assert.equal(game.pressKey(), 'game');
  assert.deepEqual(sent, ['/job']);
});

test('sb-menu client: /menu opens it, and going back to character select closes it', async () => {
  await start();
  const player = await student();
  const game = new FakeGame();
  await game.start('sb-core');
  await game.start('sb-menu', 'resources/sb-menu/client/main.ts');
  connect(game, w.host, player);
  await game.advance(200);
  await w.host.command(1, '/menu');
  await game.advance(100);
  const hub = game.view('sb-menu');
  assert.ok(hub.focus > 0);
  await w.host.command(1, '/logout');
  await game.advance(200);
  assert.equal(hub.focus, 0);
  assert.deepEqual(game.captured().filter((c) => c.startsWith('sb-menu')), []);
});
