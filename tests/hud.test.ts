import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hudSchema, DEFAULTS } from '../resources/sb-ui/server/config.js';
import { FakeGame } from './fake-client.js';
import { startVoice } from '../resources/sb-ui/server/voice.js';

/* The HUD's client half: what it reads from the game and hands the page. */

async function hudClient(Voice?: { isTalking(): boolean; getTier?(): number }) {
  const game = new FakeGame();
  if (Voice) game.extra.Voice = Voice;
  const me = { hp: 150, sprinting: false, kneeling: false, reads: 0, map: 'hogwarts', mapReads: 0 };
  const sprint: boolean[] = [];
  Object.assign(game.extra, {
    LocalPlayer: {
      stateInfo: { getHealth: () => { me.reads++; return me.hp; }, getMaxHealth: () => 200, isNearDeathKneeling: () => me.kneeling },
      isSprinting: () => me.sprinting,
      setSprintEnabled: (on: boolean) => { sprint.push(on); },
    },
    Minimap: { state: () => { me.mapReads++; return { map: me.map, floor: 2, texture: null }; } },
  });
  await game.start('sb-core');
  await game.start('sb-ui');
  game.push('data', {
    citizenId: 'C1', charinfo: { firstName: 'Ada', lastName: 'Pennyfeather' }, stage: 'student',
    school: { house: 'Gryffindor', year: 3 }, money: { purse: 600, gringotts: 0 }, job: { label: 'Student', gradeLabel: 'Student', onDuty: false },
  });
  await game.advance(300);
  const got = (event: string) => game.view('sb-ui').received.filter((r) => r.event === event).map((r) => r.payload);
  const card = {
    citizenId: 'C1', charinfo: { firstName: 'Ada', lastName: 'Pennyfeather' }, stage: 'student',
    school: { house: 'Gryffindor', year: 3 }, money: { purse: 600, gringotts: 0 }, job: { label: 'Student', gradeLabel: 'Student', onDuty: false },
  };
  return { game, me, sprint, got, card };
}

test('HUD: speech edges are immediate, tier changes and missed stops are polled', async () => {
  let talking = false, tier = 0;
  const { game, got } = await hudClient({ isTalking: () => talking, getTier: () => tier });
  talking = true;
  game.fromServer('voiceStart', {});
  assert.deepEqual(got('hudVoice').at(-1), { talking: true, tier: 0, names: [] });
  tier = 2;
  await game.advance(200);
  assert.equal(got('hudVoice').at(-1).tier, 2);
  const count = got('hudVoice').length;
  await game.advance(500);
  assert.equal(got('hudVoice').length, count);
  talking = false;
  game.fromServer('voiceStop', {});
  assert.deepEqual(got('hudVoice').at(-1), { talking: false, tier: null, names: [] });
  talking = true;
  await game.advance(550);
  assert.equal(got('hudVoice').at(-1).talking, true);
  talking = false;
  await game.advance(200);
  assert.equal(got('hudVoice').at(-1).talking, false);
});

test('HUD: speech without a tier, privacy switches and character selection', async () => {
  const { game, got } = await hudClient({ isTalking: () => true });
  const state = () => got('hudVoice').at(-1);
  game.push('sb-ui:speakers', { names: ['Iris Reed'] });
  assert.deepEqual(state(), { talking: true, tier: null, names: ['Iris Reed'] });
  game.push('sb-ui:hud', { config: { voice: { nearby: false } } });
  assert.deepEqual(state(), { talking: true, tier: null, names: [] });
  game.push('sb-ui:hud', { config: { voice: { show: false } } });
  game.fromServer('voiceStart', {});
  game.push('sb-ui:speakers', { names: ['Iris Reed'] });
  assert.deepEqual(state(), { talking: false, tier: null, names: [] });
  game.push('sb-ui:hud', { config: {} });
  assert.equal(state().talking, true);
  game.push('characters');
  await game.advance(600);
  assert.deepEqual(state(), { talking: false, tier: null, names: [] });
});

test('HUD: older and partial settings inherit voice defaults', () => {
  for (const raw of [{}, { voice: { nearby: false } }]) {
    const result = hudSchema.safeParse(raw);
    assert.ok(result.success);
    assert.deepEqual(result.data.voice, { show: true, nearby: raw.voice?.nearby ?? true });
  }
  assert.equal(hudSchema.safeParse({ voice: { show: 'no' } }).success, false);
});

test('HUD: server sends only the closest audible names and clears them on changes', (t) => {
  const sent: string[][] = [];
  const players = Array.from({ length: 12 }, (_, source) => ({
    source, data: { charinfo: { firstName: 'Student', lastName: String(source) } },
    push: (event: string, payload: { names: string[] }) => {
      if (source === 0 && event === 'sb-ui:speakers') sent.push(payload.names);
    },
  }));
  const handles = players.map(({ source }) => ({
    source, virtualWorld: source === 1 ? 2 : 1,
    location: () => ({ areaId: source === 2 ? 'other' : 'castle', x: 0, y: 0, z: source === 6 ? 301 : source * 10 }),
  }));
  let deaf = false, range = 3;
  const globals = globalThis as Record<string, unknown>;
  const { PlayerManager, Voice } = globals;
  t.after(() => {
    if (PlayerManager === undefined) delete globals.PlayerManager; else globals.PlayerManager = PlayerManager;
    if (Voice === undefined) delete globals.Voice; else globals.Voice = Voice;
  });
  type Handle = typeof handles[number];
  globals.PlayerManager = { getById: (id: number) => handles[id] };
  globals.Voice = {
    isPlayerVoiceEnabled: (p: Handle) => p.source !== 3,
    isPlayerTalking: () => true,
    isPlayerMuted: (p: Handle) => p.source === 4,
    isLocallyMuted: (listener: Handle, target: Handle) => listener.source === 0 && target.source === 5,
    isPlayerDeaf: (p: Handle) => p.source === 0 && deaf,
    getPlayerRange: () => range,
  };
  let tick!: () => void;
  startVoice({
    every: (_ms: number, fn: () => void) => { tick = fn; },
    on: () => {}, getPlayers: () => players,
  } as unknown as Parameters<typeof startVoice>[0]);
  tick();
  tick();
  assert.deepEqual(sent, [['Student 7', 'Student 8', 'Student 9', 'Student 10']]);
  deaf = true;
  tick();
  assert.deepEqual(sent.at(-1), []);
  deaf = false;
  range = 0.7;
  tick();
  assert.deepEqual(sent.at(-1), ['Student 7']);
  handles[7]!.virtualWorld = 2;
  tick();
  assert.deepEqual(sent.at(-1), []);
});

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

test('HUD: reads the game less often while nothing is happening, and quickly again once something does', async () => {
  const { game, me } = await hudClient();
  await game.advance(3000); // breath full, health steady: calm
  me.reads = 0;
  await game.advance(2000);
  const calm = me.reads;
  assert.ok(calm >= 8 && calm <= 11, `about five reads a second when calm (${calm})`);
  me.sprinting = true;
  me.reads = 0;
  await game.advance(2000);
  assert.ok(me.reads >= 18, `about ten a second while sprinting (${me.reads})`);
});

test('HUD: breath follows real time, however often the game is read', async () => {
  const { game, me, got } = await hudClient();
  me.sprinting = true;
  await game.advance(5000);
  const s = got('vitals').at(-1).stamina;
  // 12 a second for about five seconds, out of 100 (the first read after the start may only see part of it).
  assert.ok(s >= 0.38 && s <= 0.44, `about 0.4 left after five seconds of sprinting (${s})`);
});

test('HUD: player data that changes nothing on the card sends nothing', async () => {
  const { game, got, card } = await hudClient();
  const before = got('hud').length;
  game.push('data', { ...card, inventory: [{ name: 'quill', amount: 1 }] });
  game.push('data', { ...card, metadata: { hunger: 50 } });
  await game.advance(200);
  assert.equal(got('hud').length, before, 'the satchel or a stat changing leaves the card alone');
  game.push('data', { ...card, money: { purse: 650, gringotts: 0 } });
  await game.advance(200);
  assert.equal(got('hud').length, before + 1);
  assert.equal(got('hud').at(-1).purse, 650);
});

test('HUD: where you are is sent once per move, from the event or the poll', async () => {
  const { game, me, got } = await hudClient();
  const before = got('where').length;
  await game.advance(3000);
  assert.equal(got('where').length, before, 'standing still sends nothing');
  assert.ok(me.mapReads <= 5, `the minimap is asked about once a second (${me.mapReads})`);
  me.map = 'hogsmeade';
  (game as any).fire('minimapChanged', null, { map: 'hogsmeade', floor: 2 }); // the game's own event
  await game.advance(2500);
  const moves = got('where').slice(before);
  assert.deepEqual(moves, [{ map: 'hogsmeade', floor: 2 }], 'the event and the next poll agree: one message');
});

test('HUD: a rebuilt page gets its meters, settings and tracker back', async () => {
  const { game, got } = await hudClient();
  game.push('sb-ui:hud', { config: DEFAULTS, session: 3 });
  game.push('hud:track', { key: 'sb-school:day', title: 'Potions', endsInMs: 600_000 });
  await game.advance(1500);
  const old = game.view('sb-ui');
  // A page that keeps getting keys while closed is thrown away and built again.
  for (let i = 0; i < 3; i++) game.page(old, 'sb:input', { t: 'a key' });
  await game.advance(500);
  const fresh = game.view('sb-ui');
  assert.notEqual(fresh, old, 'a new page');
  const events = fresh.received.map((r) => r.event);
  for (const e of ['hudConfig', 'hud', 'vitals', 'where', 'track']) assert.ok(events.includes(e), `${e} sent again (${events.join(', ')})`);
  assert.equal(got('track').at(-1).title, 'Potions');
});

test('HUD config: fadeWhenIdle has a default and a range', () => {
  assert.equal(DEFAULTS.fadeWhenIdle, 12);
  const old = hudSchema.safeParse({ health: { show: true, numbers: true, lowAt: 25 } });
  assert.equal(old.success && old.data.fadeWhenIdle, 12, 'a config written before the setting existed gets the default');
  assert.equal(hudSchema.safeParse({ fadeWhenIdle: 0 }).success, true, '0 turns it off');
  assert.equal(hudSchema.safeParse({ fadeWhenIdle: -1 }).success, false);
});

/* ---- the game's own HUD, the spell strip, and the house line ---- */

/** A client whose game has HUD groups, spell slots and HUD options to play with. */
async function gameHudClient(groups: string[], config: Record<string, unknown> = {}) {
  const game = new FakeGame();
  const hud = { hidden: [] as string[], calls: [] as string[] };
  const spell = { current: 0, slots: ['Lumos', 'Accio', null, null] as (string | null)[], cooldowns: [] as { spell: string; remaining: number; total: number; paused: boolean }[], reads: 0 };
  const options: Record<string, unknown> = { spell: true, meters: true, map: true };
  Object.assign(game.extra, {
    LocalPlayer: { stateInfo: { getHealth: () => 100, getMaxHealth: () => 100, isNearDeathKneeling: () => false }, isSprinting: () => false, setSprintEnabled: () => {} },
    Hud: {
      groups: () => groups,
      hideGroup: (g: string) => { hud.calls.push(`hide ${g}`); if (!groups.includes(g)) return false; hud.hidden.push(g); return true; },
      showGroup: (g: string) => { hud.calls.push(`show ${g}`); const i = hud.hidden.indexOf(g); if (i >= 0) hud.hidden.splice(i, 1); return true; },
    },
    Spells: {
      loadout: () => { spell.reads++; return { index: spell.current, current: spell.current, source: 'quick-actions', slots: spell.slots }; },
      cooldowns: () => spell.cooldowns,
    },
    Settings: { getHud: () => ({ ...options }), setHud: (patch: Record<string, unknown>) => { Object.assign(options, patch); return Object.keys(patch).length; } },
  });
  await game.start('sb-core');
  await game.start('sb-ui');
  const parsed = hudSchema.safeParse(config);
  assert.ok(parsed.success);
  game.push('sb-ui:hud', { config: parsed.data, session: 1 });
  game.push('data', { citizenId: 'C1', charinfo: { firstName: 'Ada', lastName: 'Pennyfeather' }, stage: 'student', school: { house: 'Ravenclaw', year: 3 }, money: { purse: 0, gringotts: 0 }, job: { label: 'Student', gradeLabel: 'Student', onDuty: false } });
  await game.advance(300);
  const got = (event: string) => game.view('sb-ui').received.filter((r) => r.event === event).map((r) => r.payload);
  return { game, hud, spell, options, got, fire: (name: string, ...args: unknown[]) => (game as any).fire(name, null, ...args) };
}

const GROUPS = ['Minimap', 'PlayerHealth', 'SpellLoadout', 'EnemyHealth', 'SpellLearning', 'ToolWheel', 'Mission'];

test('HUD config: hiding the game\'s health and spells is the default, and an old hud.json gets it', () => {
  const on = { health: true, spells: true, groups: [], useGameSettings: false };
  assert.deepEqual(DEFAULTS.hideGameHud, on);
  const parse = (raw: unknown) => { const r = hudSchema.safeParse(raw); assert.ok(r.success); return r.data; };
  assert.deepEqual(parse({}).hideGameHud, on, 'a file that never had the key');
  assert.deepEqual(parse({ hideGameHud: [] }).hideGameHud, on, 'the empty list every hud.json was written with');
  assert.deepEqual(parse({ hideGameHud: ['Mission'] }).hideGameHud, { health: false, spells: false, groups: ['Mission'], useGameSettings: false }, 'an owner\'s own list stays exactly that');
  assert.deepEqual(parse({ hideGameHud: { spells: false } }).hideGameHud, { ...on, spells: false }, 'health and spells are separate switches');
  assert.equal(hudSchema.safeParse({ hideGameHud: { health: 'yes' } }).success, false);
  assert.equal(hudSchema.safeParse({ hideGameHud: 'all' }).success, false);
  assert.equal(parse({}).house.style, 'text', 'the house is a quiet line by default');
  assert.equal(parse({ house: { style: 'crest' } }).house.style, 'crest');
  assert.equal(hudSchema.safeParse({ house: { style: 'huge' } }).success, false);
  assert.equal(parse({}).spells, 'auto');
  assert.equal(hudSchema.safeParse({ spells: 'sometimes' }).success, false);
});

test('HUD: the game\'s own health bar and spell diamond are hidden by default, and nothing else', async () => {
  const { hud, game } = await gameHudClient(GROUPS);
  assert.deepEqual([...hud.hidden].sort(), ['PlayerHealth', 'SpellLoadout'], 'not the enemy\'s bar, the spell lesson or the tool wheel');
  assert.equal(hud.calls.filter((c) => c.startsWith('hide')).length, 2, 'each group is held once');
  assert.ok(game.logs.some((l) => l.includes('PlayerHealth') && l.includes('ToolWheel')), 'the console says what the game calls its HUD groups');
  // The settings arriving again (another character loads) takes no second hold.
  game.push('sb-ui:hud', { config: DEFAULTS, session: 1 });
  await game.advance(100);
  assert.equal(hud.calls.filter((c) => c.startsWith('hide')).length, 2);
});

test('HUD: health and spells can be hidden separately, and a group can be named outright', async () => {
  const { hud, game, got } = await gameHudClient(GROUPS, { hideGameHud: { spells: false, groups: ['Mission'] } });
  assert.deepEqual([...hud.hidden].sort(), ['Mission', 'PlayerHealth']);
  assert.equal(got('hudConfig').at(-1).spells, false, 'the game still draws its spells, so ours stays away');
  assert.equal(got('spells').length, 0);
  const parsed = hudSchema.safeParse({ hideGameHud: { health: false, spells: true } });
  assert.ok(parsed.success);
  game.push('sb-ui:hud', { config: parsed.data, session: 1 });
  await game.advance(3500);
  assert.deepEqual(hud.hidden, ['SpellLoadout'], 'the ones no longer wanted are given back');
  assert.equal(got('hudConfig').at(-1).spells, true);
  assert.equal(got('spells').length, 1);
});

test('HUD: the slotted spells and their cooldowns reach the page only when they change', async () => {
  const { game, spell, got, fire } = await gameHudClient(GROUPS);
  assert.equal(got('hudConfig').at(-1).spells, true, 'our strip stands in for the hidden diamond');
  assert.deepEqual(got('spells').at(-1), { set: 0, slots: ['Lumos', 'Accio', null, null], cooldowns: {} });
  await game.advance(10_000);
  assert.equal(got('spells').length, 1, 'nothing changed, nothing sent');
  assert.ok(spell.reads <= 6, `the slots are only checked every few seconds (${spell.reads})`);

  spell.slots = ['Lumos', 'Accio', 'Stupefy', null];
  spell.cooldowns = [{ spell: 'Accio', remaining: 4, total: 8, paused: false }];
  fire('spellAssignment', { source: 'native-menu' });
  fire('spellAssignment', { source: 'native-menu' });
  await game.advance(100);
  assert.equal(got('spells').length, 2, 'two writes, one message');
  assert.deepEqual(got('spells').at(-1), { set: 0, slots: ['Lumos', 'Accio', 'Stupefy', null], cooldowns: { Accio: { remaining: 4, total: 8, paused: false } } });

  spell.current = 1; spell.slots = ['Protego', null, null, null];
  fire('spellLoadoutChanged', 1, 0);
  await game.advance(100);
  assert.equal(got('spells').at(-1).set, 1);

  fire('spellCooldownChanged', 'Protego', { spell: 'Protego', remaining: 2.5, total: 5, paused: false });
  fire('spellCooldownChanged', 'Protego', null);
  await game.advance(10);
  assert.deepEqual(got('spellCooldown'), [{ spell: 'Protego', cooldown: { remaining: 2.5, total: 5, paused: false } }, { spell: 'Protego', cooldown: null }]);

  // Back at character select nothing more is read; the next character gets a fresh strip.
  game.push('characters', {});
  await game.advance(100);
  const before = spell.reads;
  fire('spellAssignment', { source: 'native-menu' });
  await game.advance(5000);
  assert.equal(spell.reads, before);
});

test('HUD: a game with no spell group keeps its own spell display, unless the owner allows the HUD options', async () => {
  const bare = ['Minimap', 'Mission'];
  const plain = await gameHudClient(bare);
  assert.deepEqual(plain.hud.hidden, []);
  assert.equal(plain.got('hudConfig').at(-1).spells, false, 'never two spell displays, never none');
  assert.deepEqual(plain.options, { spell: true, meters: true, map: true }, 'the player\'s own options are left alone');
  assert.ok(plain.game.logs.some((l) => l.includes('hideGameHud.groups')), 'and the console says what to do about it');

  const allowed = await gameHudClient(bare, { hideGameHud: { useGameSettings: true } });
  assert.deepEqual(allowed.options, { spell: false, meters: false, map: true });
  assert.equal(allowed.got('hudConfig').at(-1).spells, true);
  allowed.game.push('characters', {});
  await allowed.game.advance(100);
  assert.deepEqual(allowed.options, { spell: true, meters: true, map: true }, 'put back as they were when the character leaves');
});

test('HUD: "spells": true or false overrides the automatic choice', async () => {
  const always = await gameHudClient(GROUPS, { spells: true, hideGameHud: { spells: false } });
  assert.equal(always.got('hudConfig').at(-1).spells, true);
  assert.equal(always.got('spells').length, 1);
  const never = await gameHudClient(GROUPS, { spells: false });
  assert.equal(never.got('hudConfig').at(-1).spells, false);
  assert.equal(never.got('spells').length, 0);
  assert.deepEqual([...never.hud.hidden].sort(), ['PlayerHealth', 'SpellLoadout']);
});
