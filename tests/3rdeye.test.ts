import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getSchool, getThirdEye } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { arrange, byOrder, checkTarget, inBox, interestOf, matches, normalize, worthAsking, type WireOption } from '../resources/sb-3rdeye/shared/match.js';
import { Latch, TraceGate, angle, edgeFocus, sight, stepFocus } from '../resources/sb-3rdeye/shared/aim.js';
import type { EyeWorld } from '../resources/sb-3rdeye/server/register.js';

let w: World;
afterEach(async () => { await w?.stop(); });

/** Where everyone stands. Players we don't place stand at the origin. */
function place() {
  const pos = new Map<number, { x: number; y: number; z: number }>();
  const npcs = new Map<number, { x: number; y: number; z: number }>();
  const world: EyeWorld = {
    find: (type, id) => {
      if (type === 'player' && w.host.getPlayer(id)) return { id, position: pos.get(id) ?? { x: 0, y: 0, z: 0 } };
      if (type === 'npc' && npcs.has(id)) return { id, position: npcs.get(id)! };
      return null;
    },
    position: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null),
    areaId: () => 'Overland',
  };
  return { world, at: (s: number, x: number) => pos.set(s, { x, y: 0, z: 0 }), npc: (id: number, x: number) => npcs.set(id, { x, y: 0, z: 0 }) };
}

const start = async (eye: Record<string, unknown> = {}) => {
  const where = place();
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, eye, eyeWorld: where.world });
  return where;
};
const adult = (id: number, account: string) => playable(w, id, account, 'female mature');

let cbId = 100;
/** What a client's callback got back. */
async function call(source: number, name: string, input: unknown) {
  const id = ++cbId;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const find = () => w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  // An async canInteract can keep the answer a few ms; give it up to a second.
  for (let i = 0; i < 100 && !find(); i++) await new Promise((r) => setTimeout(r, 10));
  const reply = find();
  assert.ok(reply, `${name} answered`);
  return reply;
}

let seq = 0;
/** Player `from` looks at player `to`; returns the options and the seq to pick with. */
async function look(from: number, to: { type: string; id: number } | null, location = { x: 50, y: 0, z: 0 }) {
  const s = ++seq;
  const r = await call(from, 'sb-3rdeye:resolve', { seq: s, hit: { entity: to, levelObject: null, location } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result.seq, s);
  return { seq: s, options: r.result.options as { key: string; label: string; icon: string | null }[] };
}
const labels = (o: { label: string }[]) => o.map((x) => x.label);
async function pick(from: number, seen: { seq: number; options: { key: string; label: string }[] }, label: string) {
  const opt = seen.options.find((o) => o.label === label);
  assert.ok(opt, `"${label}" was offered (got ${labels(seen.options).join(', ')})`);
  const r = await call(from, 'sb-3rdeye:select', { seq: seen.seq, key: opt.key });
  await flush();
  return r.result as { ok: boolean; reason?: string };
}
/** Answers the last menu or input that popped up on a player's screen. */
async function answer(source: number, value: unknown) {
  const req = w.host.getPlayer(source)!.pushed('ui').at(-1);
  assert.ok(req, 'something popped up');
  await w.host.callClient(source, 'spellbox:uiResult', { id: req.id, value });
  return req;
}

describe('3rd eye: targets', () => {
  it('matches each kind of target', () => {
    const hit = { entity: { type: 'npc' as const, id: 7 }, levelObject: null, location: { x: 10, y: 0, z: 0 } };
    assert.ok(matches({ type: 'global', entityType: 'npc' }, hit));
    assert.ok(matches({ type: 'global', entityType: 'any' }, hit));
    assert.ok(!matches({ type: 'global', entityType: 'player' }, hit));
    assert.ok(matches({ type: 'entity', ids: [7] }, hit));
    assert.ok(matches({ type: 'sphere', center: { x: 0, y: 0, z: 0 }, radius: 20 }, hit));
    assert.ok(!matches({ type: 'sphere', center: { x: 0, y: 0, z: 0 }, radius: 20, areaId: 'Azkaban' }, { ...hit, areaId: 'Overland' }));
    assert.ok(matches({ type: 'model', models: ['barrel'], match: 'contains' }, { entity: { type: 'worldObject', id: 1 }, levelObject: null, location: hit.location, modelPath: '/Game/Props/SM_Barrel_01' }));
    assert.ok(inBox({ x: 0, y: 45, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 100, y: 10, z: 10 }, 90), 'boxes turn');
  });

  it('refuses nonsense at the moment it is added', () => {
    assert.throws(() => checkTarget({ type: 'sphere', center: { x: 0, y: 0, z: 0 }, radius: 0 }, true), /sb-3rdeye: a sphere/);
    assert.throws(() => checkTarget({ type: 'model', models: ['x'] }, false), /only work on the server/);
    assert.throws(() => normalize([{ name: 'a', label: 'A' }, { name: 'a', label: 'B' }], 300), /two options are called "a"/);
    assert.throws(() => normalize([], 300), /at least one/);
  });
});

describe('3rd eye: looking and picking', () => {
  it('offers what a resource added, checks canInteract, and runs it on the server', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(40, 250);
    const ran: string[] = [];
    getThirdEye()!.addEntity(40, [
      { name: 'talk', label: 'Talk', icon: 'chat', onSelect: (ctx) => { ran.push(`${ctx.player.citizenId} -> ${ctx.entity?.type} ${ctx.entity?.id}`); } },
      { name: 'secret', label: 'Secret', canInteract: ({ player }) => player.data.stage === 'student' },
      { name: 'far', label: 'Far away', distance: 50 },
    ], { resource: 'my-npcs' });

    const seen = await look(1, { type: 'npc', id: 40 });
    assert.deepEqual(labels(seen.options), ['Talk', 'Far away'], 'graduates do not see the secret');
    assert.deepEqual(await pick(1, seen, 'Talk'), { ok: true });
    assert.equal(ran.length, 1);
    assert.match(ran[0]!, / -> npc 40$/);

    assert.deepEqual(await pick(1, seen, 'Talk'), { ok: false, reason: 'stale' }, 'one pick per look');
    const again = await look(1, { type: 'npc', id: 40 });
    assert.deepEqual(await pick(1, again, 'Far away'), { ok: false, reason: 'tooFar' }, 'the server measures the distance itself');
  });

  it("won't pick a key it never offered, or look at things that aren't there", async () => {
    await start();
    await adult(1, 'acc-1');
    const seen = await look(1, { type: 'npc', id: 999 });
    assert.deepEqual(seen.options, []);
    const r = await call(1, 'sb-3rdeye:select', { seq: seen.seq, key: 'sb-3rdeye:players\u0001coin' });
    assert.equal(r.result.reason, 'stale');
    const self = await look(1, { type: 'player', id: 1 });
    assert.deepEqual(self.options, [], 'not at yourself');
    const miles = await look(1, null, { x: 99_999, y: 0, z: 0 });
    assert.deepEqual(miles.options, [], 'not further than the eye reaches');
  });

  it('goes quiet for one player when a resource says so', async () => {
    await start();
    const a = await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    getThirdEye()!.setPlayerEnabled(w.sb.getPlayer(1)!, false);
    assert.deepEqual(a.pushed('sb-3rdeye:enabled').at(-1), { enabled: false });
    assert.deepEqual((await look(1, { type: 'player', id: 2 })).options, []);
  });

  it('tells the client its settings when the character loads', async () => {
    await start({ key: 'g', mode: 'toggle' });
    const a = await adult(1, 'acc-1');
    const cfg = a.pushed('sb-3rdeye:config').at(-1);
    assert.equal(cfg.config.key, 'g');
    assert.equal(cfg.config.mode, 'toggle');
    assert.equal(cfg.config.resolvePerSecond, undefined, 'server-only settings stay on the server');
  });

  it('drops a stopped resource\'s options', async () => {
    await start();
    const eye = getThirdEye()!;
    eye.addGlobalNpc({ name: 'a', label: 'A' }, { resource: 'gone-soon' });
    assert.equal(eye.list().filter((r) => r.resource === 'gone-soon').length, 1);
    assert.equal(eye.removeResource('gone-soon'), 1);
  });
});

describe('3rd eye: other players', () => {
  it('introduces you and shows your papers', async () => {
    await start();
    await adult(1, 'acc-1');
    const b = await adult(2, 'acc-2');
    const seen = await look(1, { type: 'player', id: 2 });
    assert.deepEqual(labels(seen.options).slice(0, 3), ['Introduce yourself', 'Show your papers', 'Give coin']);

    await pick(1, seen, 'Introduce yourself');
    assert.match(b.pushed('notify').at(-1).message, /introduces themselves/);

    await pick(1, await look(1, { type: 'player', id: 2 }), 'Show your papers');
    const card = b.pushed('ui').at(-1);
    assert.equal(card.title, 'Identity papers');
    assert.match(card.items[0].label, /Ada Pennyfeather/);
    await answer(2, 'ok');

    await pick(1, await look(1, { type: 'player', id: 2 }), 'Introduce yourself');
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1).message, /Give it a moment/, 'no spamming');
  });

  it('hands over coin, purse to purse, and never more than you have', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!, b = w.sb.getPlayer(2)!;
    const before = b.money.get('purse');

    await pick(1, await look(1, { type: 'player', id: 2 }), 'Give coin');
    await answer(1, '2g 5s');
    await flush();
    assert.equal(a.money.get('purse'), coins(20) - coins(2, 5));
    assert.equal(b.money.get('purse'), before + coins(2, 5));

    await pick(1, await look(1, { type: 'player', id: 2 }), 'Give coin');
    await answer(1, '500g');
    await flush();
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1).message, /at most 100 Galleons/);
    assert.equal(b.money.get('purse'), before + coins(2, 5));
  });

  it("won't hand coin to someone who walked off while you counted it out", async () => {
    const where = await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Give coin');
    where.at(2, 5000);
    await answer(1, '1g');
    await flush();
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1).message, /too far away/);
    assert.equal(w.sb.getPlayer(1)!.money.get('purse'), coins(20));
  });

  it('hands over items through the satchel', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const a = w.sb.getPlayer(1)!, b = w.sb.getPlayer(2)!;
    a.items.add('butterbeer', 4);
    const slot = a.items.list().find((s) => s.name === 'butterbeer')!.slot;
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Hand something over');
    await answer(1, String(slot));
    await flush();
    await answer(1, '3');
    await flush();
    assert.equal(a.items.count('butterbeer'), 1);
    assert.equal(b.items.count('butterbeer'), 3);
  });

  it('lets a boss offer a job, and only a boss', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const boss = w.sb.getPlayer(1)!, worker = w.sb.getPlayer(2)!;
    assert.ok(!labels((await look(1, { type: 'player', id: 2 })).options).includes('Offer them a job'));
    boss.setJob('three_broomsticks', 2);
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Offer them a job');
    await answer(2, 'yes');
    await flush();
    assert.equal(worker.data.job.name, 'three_broomsticks');
    const now = labels((await look(1, { type: 'player', id: 2 })).options);
    assert.ok(now.includes('Manage employee') && !now.includes('Offer them a job'));
  });

  it('lets prefects and staff give house points, within their limit', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    await playable(w, 2, 'acc-2');
    const school = getSchool()!;
    const student = w.sb.getPlayer(2)!;
    school.sort(student, 'Hufflepuff');
    school.sort(w.sb.getPlayer(1)!, 'Ravenclaw');
    assert.ok(!labels((await look(1, { type: 'player', id: 2 })).options).includes('Award house points'), 'not for everyone');

    school.addRole(w.sb.getPlayer(1)!, 'prefect');
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Take house points');
    const menu = await answer(1, '5');
    assert.deepEqual(menu.items.map((i: { value: string }) => i.value), ['1', '2', '5'], 'prefects stop at 5');
    await flush();
    await answer(1, 'Duelling in the corridor');
    await flush();
    assert.equal(student.data.school.housePoints, -5);
  });

  it('shows staff who someone is', async () => {
    await start();
    await adult(1, 'acc-owner');
    await adult(2, 'acc-2');
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Who is this? (staff)');
    const card = w.host.getPlayer(1)!.pushed('ui').at(-1);
    assert.match(card.items[0].label, /^Session \d+/);
    await answer(1, 'ok');
    assert.ok(!labels((await look(2, { type: 'player', id: 1 })).options).includes('Who is this? (staff)'));
  });

  it('can be switched off in config', async () => {
    await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    assert.deepEqual((await look(1, { type: 'player', id: 2 })).options, []);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wire = (key: string, label: string, distance = 300, order = 0, disabled?: string): WireOption => ({ key, label, icon: null, distance, order, ...(disabled ? { disabled } : {}) });

describe('3rd eye: aiming (client logic)', () => {
  it('only traces again when the camera moves, turns, or has been still a while', () => {
    const g = new TraceGate(250);
    const pose = { position: { x: 0, y: 0, z: 0 }, rotation: { pitch: 0, yaw: 10 } };
    assert.ok(g.due(pose, 0), 'the first look always traces');
    g.traced(pose, 0);
    assert.ok(!g.due(pose, 50), 'a still camera is not traced again at once');
    assert.ok(!g.due({ ...pose, position: { x: 1, y: 0, z: 0 } }, 50), 'a centimetre of sway is nothing');
    assert.ok(g.due({ ...pose, position: { x: 10, y: 0, z: 0 } }, 50), 'walking is something');
    assert.ok(g.due({ ...pose, rotation: { pitch: 0, yaw: 11 } }, 50), 'turning is something');
    assert.ok(g.due(pose, 250), 'still, but long enough for someone to walk into view');
    g.traced({ position: pose.position, rotation: { pitch: 0, yaw: 359.95 } }, 300);
    assert.ok(!g.due({ position: pose.position, rotation: { pitch: 0, yaw: 0.02 } }, 320), '359.95 and 0.02 degrees are next to each other');
    assert.equal(angle(359, 1), 2);
    g.reset();
    assert.ok(g.due(pose, 330));
  });

  it('shows what is in reach in menu order, and says how much closer for the rest', () => {
    const all = [wire('b', 'Beta', 300, 1), wire('a', 'Alpha', 300, 1), wire('z', 'First', 300, 0), wire('far', 'Far', 100), wire('a', 'Alpha again', 300, 1)];
    const near = sight(all, 200);
    assert.deepEqual(near.options.map((o) => o.label), ['First', 'Alpha', 'Beta'], 'order, then label; a repeated key shows once');
    assert.equal(near.far, false);
    const away = sight([wire('x', 'X', 200), wire('y', 'Y', 400)], 1000);
    assert.deepEqual(away.options, []);
    assert.equal(away.far, true);
    assert.equal(away.closer, 1000 - 450, 'measured to the option you can reach soonest (plus the slack)');
    assert.deepEqual(sight([], 10), { options: [], far: false, closer: 0 }, 'nothing at all is not "far"');
    assert.ok(byOrder(wire('k1', 'Same'), wire('k2', 'Same')) < 0, 'equal labels never swap places');
  });

  it('moves the keyboard round greyed-out rows and wraps', () => {
    const rows = [{ disabled: 'no' }, {}, { disabled: 'no' }, {}];
    assert.equal(edgeFocus(rows, 'first'), 1);
    assert.equal(edgeFocus(rows, 'last'), 3);
    assert.equal(stepFocus(rows, 1, 1), 3);
    assert.equal(stepFocus(rows, 3, 1), 1, 'wraps from the bottom');
    assert.equal(stepFocus(rows, 1, -1), 3, 'wraps from the top');
    assert.equal(stepFocus([{ disabled: 'x' }], 0, 1), -1, 'nothing to land on');
    assert.equal(edgeFocus([], 'first'), -1);
  });

  it("doesn't ask the server about things it has nothing for", () => {
    const spot = { entity: null, levelObject: null, location: { x: 0, y: 0, z: 0 } };
    const npc = { ...spot, entity: { type: 'npc' as const, id: 4 } };
    const wall = { ...spot, levelObject: 'Overland:Wall_12' };
    const players = interestOf([{ type: 'global', entityType: 'player' }]);
    assert.ok(!worthAsking(players, spot), 'bare floor');
    assert.ok(!worthAsking(players, npc), 'an npc, when only players have options');
    assert.ok(!worthAsking(players, wall));
    assert.ok(worthAsking(players, { ...spot, entity: { type: 'player', id: 2 } }));
    assert.ok(worthAsking(interestOf([{ type: 'global', entityType: 'any' }]), npc));
    assert.ok(worthAsking(interestOf([{ type: 'levelObject', keys: ['x'] }]), wall));
    assert.ok(worthAsking(interestOf([{ type: 'sphere', center: spot.location, radius: 5 }]), spot), 'zones cover any surface');
    assert.ok(worthAsking(null, spot), 'before the server has said, ask');
  });
});

describe('3rd eye: greyed-out options and the API', () => {
  it('shows a disabled option with its reason, and refuses to run it', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(40, 100);
    const ran: string[] = [];
    getThirdEye()!.addEntity(40, [
      { name: 'shop', label: 'Browse wares', onSelect: () => { ran.push('shop'); }, disabled: () => 'The shutters are down.' },
      { name: 'key', label: 'Ask about the key', onSelect: () => { ran.push('key'); }, disabled: 'eye.tooSoon' },
      { name: 'talk', label: 'Talk', onSelect: () => { ran.push('talk'); }, disabled: () => false },
    ] as never, { resource: 'my-shop' });

    const seen = await look(1, { type: 'npc', id: 40 });
    const shop = seen.options.find((o) => o.label === 'Browse wares') as { disabled?: string };
    assert.equal(shop.disabled, 'The shutters are down.');
    assert.match((seen.options.find((o) => o.label === 'Ask about the key') as { disabled?: string }).disabled!, /Give it a moment/, 'a locale key is translated');
    assert.equal((seen.options.find((o) => o.label === 'Talk') as { disabled?: string }).disabled, undefined);

    assert.deepEqual(await pick(1, seen, 'Browse wares'), { ok: false, reason: 'unavailable' });
    assert.equal(w.host.getPlayer(1)!.pushed('notify').at(-1).message, 'The shutters are down.', 'the server says why');
    assert.deepEqual(await pick(1, seen, 'Talk'), { ok: true });
    assert.deepEqual(ran, ['talk']);
  });

  it('greys out a slow disabled check rather than letting it through, and hides a slow canInteract', async () => {
    const where = await start({ interactions: { enabled: false }, canInteractTimeoutMs: 20 });
    await adult(1, 'acc-1');
    where.npc(41, 100);
    getThirdEye()!.addEntity(41, [
      { name: 'slow', label: 'Slow', disabled: () => new Promise((r) => setTimeout(() => r(false), 200)) },
      { name: 'hidden', label: 'Hidden', canInteract: () => new Promise<boolean>((r) => setTimeout(() => r(true), 200)) },
      { name: 'quick', label: 'Quick', canInteract: async () => true },
    ] as never, { resource: 'slowpoke' });
    const seen = await look(1, { type: 'npc', id: 41 });
    assert.deepEqual(labels(seen.options), ['Slow', 'Quick']);
    assert.ok((seen.options[0] as { disabled?: string }).disabled, 'greyed out');
    await sleep(220); // let the slow ones finish so nothing outlives the test
  });

  it('keeps options in registration order however long each canInteract takes', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(42, 100);
    getThirdEye()!.addEntity(42, [
      { name: 'a', label: 'A', canInteract: () => new Promise<boolean>((r) => setTimeout(() => r(true), 30)) },
      { name: 'b', label: 'B', canInteract: () => true },
      { name: 'c', label: 'C', canInteract: async () => true },
    ], { resource: 'order' });
    for (let i = 0; i < 3; i++) assert.deepEqual(labels((await look(1, { type: 'npc', id: 42 })).options), ['A', 'B', 'C']);
  });

  it('greys out introducing yourself while it cools down', async () => {
    await start();
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    const first = await look(1, { type: 'player', id: 2 });
    assert.equal((first.options.find((o) => o.label === 'Introduce yourself') as { disabled?: string }).disabled, undefined);
    await pick(1, first, 'Introduce yourself');
    const again = await look(1, { type: 'player', id: 2 });
    assert.match((again.options.find((o) => o.label === 'Introduce yourself') as { disabled?: string }).disabled!, /Give it a moment/);
    assert.equal((again.options.find((o) => o.label === 'Show your papers') as { disabled?: string }).disabled, undefined, 'each on its own clock');
    const other = await look(2, { type: 'player', id: 1 });
    assert.equal((other.options.find((o) => o.label === 'Introduce yourself') as { disabled?: string }).disabled, undefined, 'and per pair');
  });

  it('tells only players who are using the eye that options changed, and everyone what kinds exist', async () => {
    await start({ interactions: { enabled: false } });
    const a = await adult(1, 'acc-1');
    const b = await adult(2, 'acc-2');
    assert.deepEqual(a.pushed('sb-3rdeye:config').at(-1).interest.globals, [], 'nothing registered yet');
    await look(1, null);
    const eye = getThirdEye()!;
    eye.addGlobalNpc({ name: 'wave', label: 'Wave' }, { resource: 'greeter' });
    await sleep(150);
    assert.equal(a.pushed('sb-3rdeye:invalidate').length, 1, 'the one looking hears it');
    assert.equal(b.pushed('sb-3rdeye:invalidate').length, 0, 'the one not looking is left alone');
    assert.deepEqual(a.pushed('sb-3rdeye:interest').at(-1).globals, ['npc']);
    assert.deepEqual(b.pushed('sb-3rdeye:interest').at(-1).globals, ['npc'], 'everyone learns the new kind');

    eye.addGlobalNpc({ name: 'bow', label: 'Bow' }, { resource: 'greeter' });
    await sleep(150);
    assert.equal(b.pushed('sb-3rdeye:interest').length, 1, 'no news when the kinds are the same');
    const hello = await call(2, 'sb-3rdeye:hello', {});
    assert.deepEqual(hello.result.interest.globals, ['npc']);
    assert.equal(hello.result.config.idleTraceMs, 250);
  });

  it('removeOption and remove take options away straight off', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(43, 100);
    const eye = getThirdEye()!;
    const id = eye.addEntity(43, [{ name: 'a', label: 'A' }, { name: 'b', label: 'B' }], { resource: 'tidy' });
    assert.ok(eye.removeOption(id, 'a'));
    assert.deepEqual(labels((await look(1, { type: 'npc', id: 43 })).options), ['B']);
    assert.ok(eye.remove(id));
    assert.deepEqual((await look(1, { type: 'npc', id: 43 })).options, []);
  });
});

describe('3rd eye: sub-menus, questions, cooldowns and headings', () => {
  /** Picks are limited to four a second per player; a test that makes more waits it out. */
  const breathe = () => new Promise((r) => setTimeout(r, 1050));
  type Wire = { key: string; label: string; icon: string | null; disabled?: string; group?: string; retryIn?: number; children?: Wire[] };
  const find = (o: Wire[], label: string) => o.find((x) => x.label === label)!;

  it('opens a sub-menu, hides an empty one, and runs a child with the server checks', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(50, 300);
    const ran: string[] = [];
    const eye = getThirdEye()!;
    const id = eye.addEntity(50, [
      { name: 'manage', label: 'Manage', icon: 'key', distance: 400, children: [
        { name: 'promote', label: 'Promote', onSelect: (ctx) => { ran.push(ctx.option); } },
        { name: 'fire', label: 'Let go', canInteract: () => false },
        { name: 'close', label: 'Whisper', distance: 50, onSelect: () => { ran.push('whisper'); } },
      ] },
      { name: 'nothing', label: 'Empty', children: [{ name: 'x', label: 'X', canInteract: () => false }] },
      { name: 'locked', label: 'Locked', disabled: 'Not today.', children: [{ name: 'y', label: 'Y', onSelect: () => { ran.push('y'); } }] },
    ], { resource: 'my-staff' });

    const seen = await look(1, { type: 'npc', id: 50 });
    const top = seen.options as Wire[];
    assert.deepEqual(labels(top), ['Manage', 'Locked'], 'a sub-menu with nothing to show is hidden');
    assert.deepEqual(labels(find(top, 'Manage').children!), ['Promote', 'Whisper']);
    assert.equal(find(top, 'Locked').children, undefined, 'a greyed-out sub-menu sends no children');
    assert.deepEqual(eye.list().find((r) => r.id === id)!.options.slice(0, 4), ['manage', 'manage/promote', 'manage/fire', 'manage/close']);

    // The parent isn't something you can run, and a child keeps its own distance.
    assert.deepEqual((await call(1, 'sb-3rdeye:select', { seq: seen.seq, key: find(top, 'Manage').key })).result, { ok: false, reason: 'stale' });
    const whisper = find(find(top, 'Manage').children!, 'Whisper');
    assert.deepEqual((await call(1, 'sb-3rdeye:select', { seq: seen.seq, key: whisper.key })).result, { ok: false, reason: 'tooFar' });
    const promote = find(find(top, 'Manage').children!, 'Promote');
    assert.deepEqual((await call(1, 'sb-3rdeye:select', { seq: seen.seq, key: promote.key })).result, { ok: true });
    await flush();
    assert.deepEqual(ran, ['manage/promote']);

    assert.ok(eye.removeOption(id, 'manage/promote'));
    assert.deepEqual(labels(find((await look(1, { type: 'npc', id: 50 })).options as Wire[], 'Manage').children!), ['Whisper']);
    assert.throws(() => eye.addEntity(50, [{ name: 'a/b', label: 'A' }]), /can't have a "\/"/);
    assert.throws(() => eye.addEntity(50, [{ name: 'a', label: 'A', children: [] }]), /at least one option/);
  });

  it('asks for coin, a number and a yes before it runs, and checks the answers', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(51, 100);
    const got: unknown[] = [];
    getThirdEye()!.addEntity(51, [
      { name: 'tip', label: 'Leave a tip', prompt: { type: 'coins', label: 'How much?', max: () => coins(2) }, onSelect: (ctx) => { got.push(ctx.input); } },
      { name: 'order', label: 'Order', prompt: [{ type: 'number', label: 'How many?', max: 5 }, { type: 'text', label: 'Any note?', optional: true, maxLength: 10 }, { type: 'confirm', text: 'Sure?' }],
        onSelect: (ctx) => { got.push(ctx.inputs); } },
      { name: 'dish', label: 'Pick a dish', prompt: { type: 'choice', choices: () => [{ value: 'pie', label: 'Pumpkin pie' }, { value: 'stew', label: 'Stew' }] }, onSelect: (ctx) => { got.push(ctx.input); } },
    ], { resource: 'my-inn' });
    const say = () => w.host.getPlayer(1)!.pushed('notify').at(-1)?.message;

    assert.deepEqual(await pick(1, await look(1, { type: 'npc', id: 51 }), 'Leave a tip'), { ok: true });
    const asked = await answer(1, '1g 3s');
    assert.equal(asked.title, 'Leave a tip', 'the title is the option unless the prompt names one');
    await flush();
    assert.deepEqual(got, [coins(1, 3)], 'coin comes back in Knuts');

    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Leave a tip');
    await answer(1, '5g'); await flush();
    assert.match(say(), /too much/i);
    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Leave a tip');
    await answer(1, 'lots'); await flush();
    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Leave a tip');
    await answer(1, null); await flush();
    assert.equal(got.length, 1, 'too much, nonsense and closing it all run nothing');
    await breathe();

    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Order');
    await answer(1, '3'); await flush();
    await answer(1, '  extra gravy please  '); await flush();
    await answer(1, 'yes'); await flush();
    assert.deepEqual(got[1], [3, 'extra grav', true]);

    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Order');
    await answer(1, '9'); await flush();
    assert.match(say(), /from 1 to 5/);
    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Order');
    await answer(1, '2'); await flush();
    await answer(1, ''); await flush();
    await answer(1, 'no'); await flush();
    assert.equal(got.length, 2, 'saying no at the end runs nothing');
    await breathe();

    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Pick a dish');
    const menu = await answer(1, 'stew'); await flush();
    assert.deepEqual(menu.items.map((i: { label: string }) => i.label), ['Pumpkin pie', 'Stew']);
    await pick(1, await look(1, { type: 'npc', id: 51 }), 'Pick a dish');
    await answer(1, 'dragon'); await flush();
    assert.deepEqual(got.slice(2), ['stew'], 'only something that was on the list counts');
  });

  it("checks the target again after a question, and won't run when they walked off", async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    where.at(2, 100);
    const ran: string[] = [];
    getThirdEye()!.addGlobalPlayer([{ name: 'note', label: 'Slip a note', distance: 200, prompt: { type: 'text', label: 'What does it say?' }, onSelect: (ctx) => { ran.push(String(ctx.input)); } }], { resource: 'notes' });

    await pick(1, await look(1, { type: 'player', id: 2 }), 'Slip a note');
    where.at(2, 2000);
    await answer(1, 'Meet me by the lake'); await flush();
    assert.deepEqual(ran, []);
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1).message, /too far/i);

    where.at(2, 100);
    await pick(1, await look(1, { type: 'player', id: 2 }), 'Slip a note');
    await answer(1, 'Meet me by the lake'); await flush();
    assert.deepEqual(ran, ['Meet me by the lake']);
  });

  it('lets you pick someone standing nearby, and only someone who is', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    await adult(3, 'acc-3');
    await adult(4, 'acc-4');
    where.npc(52, 100);
    where.at(2, 300); where.at(3, 450); where.at(4, 5000);
    const chosen: string[] = [];
    getThirdEye()!.addEntity(52, [{ name: 'vouch', label: 'Vouch for someone', prompt: { type: 'player', radius: 600 }, onSelect: (ctx) => { chosen.push((ctx.input as { citizenId: string }).citizenId); } }], { resource: 'inn' });

    await pick(1, await look(1, { type: 'npc', id: 52 }), 'Vouch for someone');
    const menu = await answer(1, w.sb.getPlayer(3)!.citizenId); await flush();
    assert.equal(menu.items.length, 2, 'nearest first, and nobody from across the map');
    assert.equal(menu.items[0].value, w.sb.getPlayer(2)!.citizenId);
    assert.deepEqual(chosen, [w.sb.getPlayer(3)!.citizenId]);

    await pick(1, await look(1, { type: 'npc', id: 52 }), 'Vouch for someone');
    where.at(2, 9000);
    await answer(1, w.sb.getPlayer(2)!.citizenId); await flush();
    assert.equal(chosen.length, 1, 'they walked off while the list was up');
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1).message, /walked off/);
  });

  it('holds an option off for its cooldown: per player, per pair or for everyone', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    await adult(2, 'acc-2');
    where.npc(53, 100); where.npc(54, 100);
    let ran = 0;
    const eye = getThirdEye()!;
    const id = eye.addGlobalNpc([
      { name: 'forage', label: 'Forage', cooldown: 30, onSelect: () => { ran++; } },
      { name: 'search', label: 'Search', cooldown: { seconds: 120, per: 'target', reason: 'Picked clean. Back in {time}.' }, onSelect: () => { ran++; } },
      { name: 'pet', label: 'Pet', cooldown: { seconds: 30, per: 'pair' }, onSelect: () => { ran++; } },
      { name: 'miss', label: 'Try the lock', cooldown: 30, onSelect: () => false },
    ], { resource: 'woods' });
    const me = w.sb.getPlayer(1)!;

    assert.deepEqual(await pick(1, await look(1, { type: 'npc', id: 53 }), 'Forage'), { ok: true });
    const other = (await look(1, { type: 'npc', id: 54 })).options as Wire[];
    assert.match(find(other, 'Forage').disabled!, /Ready again in 30 seconds/, 'a per-player cooldown follows you to the next one');
    assert.ok(find(other, 'Forage').retryIn! > 25_000);
    assert.equal(find((await look(2, { type: 'npc', id: 53 })).options as Wire[], 'Forage').disabled, undefined, 'and is nobody else\'s business');
    assert.deepEqual(await pick(1, await look(1, { type: 'npc', id: 54 }), 'Forage'), { ok: false, reason: 'unavailable' });
    assert.ok(eye.cooldownLeft(me, id, 'forage') >= 20 && eye.cooldownLeft(me, id, 'forage') <= 30);
    await breathe();

    await pick(1, await look(1, { type: 'npc', id: 53 }), 'Search');
    assert.equal(find((await look(2, { type: 'npc', id: 53 })).options as Wire[], 'Search').disabled, 'Picked clean. Back in 2 minutes.', 'per target: everyone waits');
    assert.equal(find((await look(2, { type: 'npc', id: 54 })).options as Wire[], 'Search').disabled, undefined, 'the other one is untouched');

    await pick(1, await look(1, { type: 'npc', id: 53 }), 'Pet');
    assert.ok(find((await look(1, { type: 'npc', id: 53 })).options as Wire[], 'Pet').disabled);
    assert.equal(find((await look(1, { type: 'npc', id: 54 })).options as Wire[], 'Pet').disabled, undefined, 'per pair: only this one');
    assert.ok(eye.cooldownLeft(me, id, 'pet', 'npc:53') >= 20);

    await pick(1, await look(1, { type: 'npc', id: 53 }), 'Try the lock');
    assert.equal(find((await look(1, { type: 'npc', id: 53 })).options as Wire[], 'Try the lock').disabled, undefined, 'onSelect returning false starts no cooldown');

    eye.clearCooldown(id, 'forage', me);
    assert.equal(find((await look(1, { type: 'npc', id: 54 })).options as Wire[], 'Forage').disabled, undefined);
    assert.equal(ran, 3);
  });

  it('keeps headings together and lets a registration move all its options', async () => {
    const where = await start({ interactions: { enabled: false } });
    await adult(1, 'acc-1');
    where.npc(55, 100);
    const eye = getThirdEye()!;
    eye.addEntity(55, [{ name: 'a', label: 'Detention', order: 5 }, { name: 'b', label: 'Award points' }], { resource: 'school', group: 'School staff', order: 100 });
    eye.addEntity(55, [{ name: 'c', label: 'Talk' }, { name: 'd', label: 'Bind', group: 'Patrol', order: 50 }], { resource: 'other' });
    eye.addEntity(55, [{ name: 'e', label: 'Search', group: 'Patrol', order: 200 }], { resource: 'third' });
    const got = arrange((await look(1, { type: 'npc', id: 55 })).options as WireOption[]);
    assert.deepEqual(got.map((o) => `${o.group ?? '-'}:${o.label}`), ['-:Talk', 'Patrol:Bind', 'Patrol:Search', 'School staff:Award points', 'School staff:Detention']);
  });

  it('latches the eye open on a double tap, and lets go on the next press', () => {
    const l = new Latch();
    assert.equal(l.feed(true, 0), true);
    assert.equal(l.feed(false, 100), false, 'one tap is just a tap');
    assert.equal(l.feed(true, 250), true);
    assert.equal(l.feed(false, 330), true, 'the second tap keeps it open');
    assert.equal(l.feed(false, 5000), true);
    assert.equal(l.feed(true, 6000), true);
    assert.equal(l.feed(false, 6100), false, 'the next press shuts it');
    assert.equal(l.feed(true, 7000), true);
    assert.equal(l.feed(false, 8000), false, 'a long hold is not a tap');
    assert.equal(l.feed(true, 8100), true);
    assert.equal(l.feed(false, 8200), false);
    assert.equal(l.latched, false);
  });
});
