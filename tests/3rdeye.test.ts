import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getSchool, getThirdEye } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { checkTarget, inBox, matches, normalize } from '../resources/sb-3rdeye/shared/match.js';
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
  const reply = w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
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
