import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hudSchema, DEFAULTS } from '../resources/sb-ui/server/config.js';
import { FakeGame } from './fake-client.js';

/* The HUD's client half: what it reads from the game and hands the page. */

async function hudClient() {
  const game = new FakeGame();
  const me = { hp: 150, sprinting: false, kneeling: false };
  const sprint: boolean[] = [];
  Object.assign(game.extra, {
    LocalPlayer: {
      stateInfo: { getHealth: () => me.hp, getMaxHealth: () => 200, isNearDeathKneeling: () => me.kneeling },
      isSprinting: () => me.sprinting,
      setSprintEnabled: (on: boolean) => { sprint.push(on); },
    },
    Minimap: { state: () => ({ map: 'hogwarts', floor: 2, texture: null }) },
  });
  await game.start('sb-core');
  await game.start('sb-ui');
  game.push('data', {
    citizenId: 'C1', charinfo: { firstName: 'Ada', lastName: 'Pennyfeather' }, stage: 'student',
    school: { house: 'Gryffindor', year: 3 }, money: { purse: 600, gringotts: 0 }, job: { label: 'Student', gradeLabel: 'Student', onDuty: false },
  });
  await game.advance(300);
  const got = (event: string) => game.view('sb-ui').received.filter((r) => r.event === event).map((r) => r.payload);
  return { game, me, sprint, got };
}

test('HUD: health and where you are come from the game', async () => {
  const { game, me, got } = await hudClient();
  assert.deepEqual(got('vitals').at(-1), { hp: 150, maxHp: 200, stamina: 1, winded: false, boost: null, mount: null, downed: false });
  assert.deepEqual(got('where').at(-1), { map: 'hogwarts', floor: 2 });
  const sent = got('vitals').length;
  await game.advance(1000);
  assert.equal(got('vitals').length, sent, 'nothing changed, nothing sent');
  me.hp = 40;
  await game.advance(200);
  assert.equal(got('vitals').at(-1).hp, 40, 'a hit shows up within a couple of ticks');
  me.kneeling = true;
  await game.advance(200);
  assert.equal(got('vitals').at(-1).downed, true);
});

test('HUD: sprinting spends breath, running out holds the sprint until it is back', async () => {
  const { game, me, sprint, got } = await hudClient();
  me.sprinting = true;
  await game.advance(4000);
  const mid = got('vitals').at(-1).stamina;
  assert.ok(mid > 0.4 && mid < 0.6, `about half gone after 4 s (${mid})`);
  await game.advance(5000);
  assert.equal(got('vitals').at(-1).winded, true, 'out of breath');
  assert.deepEqual(sprint, [false], 'the sprint is held');
  me.sprinting = false;
  await game.advance(1000);
  assert.deepEqual(sprint, [false], 'still winded while they catch their breath');
  await game.advance(3000);
  assert.deepEqual(sprint, [false, true], 'back above the line, the sprint is given back');
  assert.equal(got('vitals').at(-1).winded, false);
});

test('HUD: the server config turns breath off, and the session number shows', async () => {
  const { game, me, sprint, got } = await hudClient();
  game.push('sb-ui:hud', { config: { ...DEFAULTS, stamina: { ...DEFAULTS.stamina, enabled: false } }, session: 7 });
  await game.advance(300);
  assert.equal(got('hudConfig').at(-1).stamina.show, false);
  assert.equal(got('hud').at(-1).session, 7);
  assert.equal(got('vitals').at(-1).stamina, null);
  me.sprinting = true;
  await game.advance(15_000);
  assert.deepEqual(sprint, [], 'sprinting is the game\'s own again');
});

test('HUD: tracker lines from the server count down on the client\'s clock', async () => {
  const { game, got } = await hudClient();
  const now = Date.now(); void now;
  game.push('hud:track', { key: 'sb-school:day', title: 'Charms', detail: 'The charms room', icon: 'book', startsInMs: 60_000, endsInMs: 900_000 });
  game.push('hud:clock', { minute: 480, perSecond: 0.05 });
  await game.advance(10);
  const t = got('track').at(-1);
  assert.equal(t.title, 'Charms');
  assert.equal(t.endsAt - t.startsAt, 840_000, 'start and end are turned into this client\'s own times');
  assert.deepEqual(got('clock').at(-1), { minute: 480, perSecond: 0.05 });
  game.push('hud:track', { key: 'sb-school:day', off: true });
  await game.advance(10);
  assert.deepEqual(got('track').at(-1), { key: 'sb-school:day', off: true });
});

test('HUD: logging out hides it and gives back a held sprint', async () => {
  const { game, me, sprint, got } = await hudClient();
  me.sprinting = true;
  await game.advance(10_000);
  assert.deepEqual(sprint, [false]);
  game.push('characters', {});
  await game.advance(300);
  assert.deepEqual(got('hud').at(-1), { hidden: true });
  assert.deepEqual(sprint, [false, true]);
});

test('HUD config: defaults are valid, nonsense is named', () => {
  assert.equal(hudSchema.safeParse(DEFAULTS).success, true);
  assert.equal(hudSchema.safeParse({}).success, true, 'an empty file is all defaults');
  const bad = hudSchema.safeParse({ scale: 5, stamina: { max: 'lots' }, brand: { text: 42 } });
  assert.equal(bad.success, false);
  if (!bad.success) assert.deepEqual(bad.error.issues.map((i) => i.path.join('.')).sort(), ['brand.text', 'scale', 'stamina.max']);
});

test('HUD: steps aside while another resource has a screen open, and comes back when it closes', async () => {
  const { game, got } = await hudClient();
  const core = (game.exports['sb-core'] as any);
  const focus = (Object.values(core).find((e: any) => e && typeof e === 'object' && 'focus' in e) as any)?.focus;
  assert.ok(focus, 'sb-core shares its focus manager');
  const id = focus.register({ resource: 'sb-inventory', name: 'satchel', priority: 30 }, () => {});
  focus.claim(id, 'screen', 'satchel');
  await game.advance(400);
  assert.deepEqual(got('covered').at(-1), { on: true });
  focus.release(id);
  await game.advance(400);
  assert.deepEqual(got('covered').at(-1), { on: false });
});
