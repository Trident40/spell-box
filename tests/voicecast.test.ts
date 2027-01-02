import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSpells, withOwnDatabase, type SpellBoxVoiceCastApi } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { FakeGame } from './fake-client.js';
import { register } from '../resources/sb-voicecast/server/register.js';
import { defaults, fromValue } from '../resources/sb-voicecast/server/config.js';
import { spellKey } from '../resources/sb-voicecast/shared.js';
import { createMatcher, soundKey } from '../resources/sb-voicecast/match.js';
import { WORDS } from '../resources/sb-voicecast/words.js';

describe('voice casting: the server decides', () => {
  let w: World;
  let voice: SpellBoxVoiceCastApi;
  let clock = 1_000_000;
  let n = 0;
  afterEach(async () => { await w?.stop(); });

  async function call(source: number, name: string, input: unknown = {}) {
    const id = ++n + 5000;
    await w.host.callClient(source, 'spellbox:cb', { id, name, input });
    await flush();
    const r = w.host.players.get(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return r.ok ? r.result : { ok: false, error: r.error };
  }
  const say = (id: string, source = 1) => call(source, 'sb-voicecast:cast', { id });

  async function start(config: Record<string, unknown> = {}, spells: Record<string, unknown> = {}) {
    w = await boot({ resources: ['sb-characters', 'sb-spells'], spells });
    voice = register(withOwnDatabase(acrossResources(w.sb)), { resourceDir: w.dir, config: { ...defaults, ...config }, now: () => clock });
    const client = await playable(w);
    const p = w.sb.getPlayer(1)!;
    return { client, p, spells: getSpells()! };
  }

  it('is off until the player switches it on, and remembers their choice', async () => {
    const { client, p } = await start();
    assert.equal(client.pushed('voicecast:state').at(-1).on, false);
    assert.deepEqual(await say('Lumos'), { ok: false, reason: 'off' });
    await w.host.command(1, '/voicecast');
    assert.equal(voice.isOn(p), true);
    assert.equal(client.pushed('voicecast:state').at(-1).on, true);
    assert.match(client.pushed('notify').at(-1).message, /wand is listening/);
    await w.sb.characters.logout(1);
    await w.host.command(1, '/play 1');
    assert.equal(voice.isOn(w.sb.getPlayer(1)!), true);
    await w.host.command(1, '/voicecast off');
    assert.equal(voice.isOn(w.sb.getPlayer(1)!), false);
  });

  it('only casts spells the character has learned, whatever the client claims', async () => {
    const { client, p, spells } = await start({ onByDefault: true });
    assert.deepEqual(client.pushed('voicecast:state').at(-1).spells, []);
    assert.deepEqual(await say('Stupefy'), { ok: false, reason: 'unknown' });
    assert.match(client.pushed('notify').at(-1).message, /haven't learned/);
    spells.grant(p, 'Stupefy', { lesson: false });
    await flush();
    assert.deepEqual(client.pushed('voicecast:state').at(-1).spells, ['stupefy']);
    const cast: string[] = [];
    w.sb.on('player:voiceCast', (_p, spell) => { cast.push(spell); });
    assert.deepEqual(await say('stupefy'), { ok: true, spell: 'Stupefy' });
    assert.deepEqual(cast, ['Stupefy']);
    spells.revoke(p, 'Stupefy');
    clock += 5000;
    assert.deepEqual(await say('Stupefy'), { ok: false, reason: 'unknown' });
    assert.deepEqual(await say({ nonsense: true } as never), { ok: false, reason: 'unknown' });
  });

  it('matches the names the game says to the names the spellbook writes', async () => {
    const { p, spells } = await start({ onByDefault: true });
    spells.grant(p, 'Wingardium Leviosa', { lesson: false });
    assert.deepEqual(await say('Wingardium'), { ok: true, spell: 'Wingardium Leviosa' });
    assert.equal(spellKey('Spell_Expulso'), spellKey('Bombarda'));
  });

  it('lets everything through when the server does not lock spells', async () => {
    const { client } = await start({ onByDefault: true }, { lockSpells: false });
    assert.equal(client.pushed('voicecast:state').at(-1).spells, null);
    assert.deepEqual(await say('Accio'), { ok: true, spell: 'Accio' });
  });

  it('keeps a gap between casts and stays quiet about it', async () => {
    const { client } = await start({ onByDefault: true, cooldownSeconds: 2 }, { lockSpells: false });
    assert.equal((await say('Accio')).ok, true);
    const notices = client.pushed('notify').length;
    clock += 1500;
    assert.deepEqual(await say('Lumos'), { ok: false, reason: 'tooSoon' });
    assert.equal(client.pushed('notify').length, notices);
    clock += 600;
    assert.equal((await say('Lumos')).ok, true);
  });

  it('refuses blocked spells and the server switch wins over the player', async () => {
    const { p } = await start({ onByDefault: true, blocked: ['Avada Kedavra'] }, { lockSpells: false });
    assert.deepEqual(await say('AvadaKedavra'), { ok: false, reason: 'blocked' });
    await w.stop();
    const off = await start({ enabled: false, onByDefault: true }, { lockSpells: false });
    assert.equal(voice.isOn(off.p), false);
    assert.deepEqual(await say('Lumos'), { ok: false, reason: 'off' });
    await w.host.command(1, '/voicecast on');
    assert.match(off.client.pushed('notify').at(-1).message, /switched off on this server/);
    assert.equal(voice.isOn(off.p), false);
    void p;
  });

  it('runs rules from other resources, and a rule that throws refuses', async () => {
    const { client } = await start({ onByDefault: true }, { lockSpells: false });
    const remote = acrossResources({ voice }).voice;
    remote.canCast((_p, spell) => (spell === 'Incendio' ? 'No fire in the library.' : undefined));
    assert.deepEqual(await say('Incendio'), { ok: false, reason: 'refused' });
    assert.equal(client.pushed('notify').at(-1).message, 'No fire in the library.');
    clock += 5000;
    assert.equal((await say('Lumos')).ok, true);
    remote.canCast(() => { throw new Error('broken rule'); });
    clock += 5000;
    assert.deepEqual(await say('Lumos'), { ok: false, reason: 'refused' });
  });

  it('checks the config file', () => {
    assert.throws(() => fromValue({ mode: 'always' }), /mode/);
    assert.throws(() => fromValue({ cooldownSeconds: 0 }), /cooldownSeconds/);
    assert.throws(() => fromValue({ blocked: 'Crucio' }), /blocked/);
    assert.equal(fromValue({ key: '' }).key, '');
    assert.throws(() => fromValue({ engine: 'cloud' }), /engine/);
    assert.throws(() => fromValue({ strictness: 2 }), /strictness/);
    assert.throws(() => fromValue({ words: { Stupefy: 'stupefy' } }), /words/);
    assert.throws(() => fromValue({ words: { 'Not A Name!': ['x y z'] } }), /words/);
    assert.deepEqual(fromValue({ words: { Stupefy: ['stupefy', 'stupify'] } }).words, { Stupefy: ['stupefy', 'stupify'] });
    assert.throws(() => fromValue({ microphone: 'always' }), /microphone/);
    assert.equal(defaults.microphone, 'talking');
    assert.equal(defaults.engine, 'spellbox');
    assert.deepEqual(fromValue(null), defaults);
  });
});

describe('voice casting: the client, with the game listening', () => {
  const STATE = {
    on: true, engine: 'game', mode: 'toggle', key: 'n', spells: ['lumos', 'wingardium'], blocked: ['lumos'], fizzle: true, hud: true,
    labels: { key: 'Voice casting', listening: 'Wand listening', waiting: "Wand can't hear you", unavailable: 'No microphone.' },
  };

  async function client(over: Record<string, unknown> = {}, answer: (input: any) => unknown = () => ({ ok: true })) {
    const game = new FakeGame();
    const speech = { listening: [] as string[], available: true };
    const casts: string[] = [];
    let fizzles = 0;
    const tracked: unknown[] = [];
    const asked: any[] = [];
    Object.assign(game.extra, {
      Speech: {
        incantations: () => ['Lumos', 'Wingardium', 'Stupefy', 'Expulso'],
        listen: (ids: string[]) => { speech.listening = [...ids]; },
        stop: () => { speech.listening = []; },
        isAvailable: () => speech.available,
      },
      Spells: {
        castRecord: (id: string) => { casts.push(id); return { accepted: id !== 'Wingardium' }; },
        loadout: () => ({ slots: [null, 'Wingardium', null, null] }),
        cast: (slot: number) => { casts.push(`slot ${slot}`); return { accepted: true }; },
        cooldowns: () => [],
        fizzle: () => { fizzles++; return true; },
      },
    });
    await game.start('sb-core');
    game.exports['sb-ui'] = { ui: { track: (key: string, entry: unknown) => { tracked.push([key, entry]); }, notify: (m: string) => { tracked.push(['notify', m]); } } };
    game.toServer = (name, payload: any) => {
      if (name !== 'spellbox:cb') return;
      asked.push(payload);
      setImmediate(() => game.fromServer('spellbox:cbr', { id: payload.id, ok: true, result: answer(payload.input) }));
    };
    await game.start('sb-voicecast', 'resources/sb-voicecast/client/main.ts');
    game.push('voicecast:state', { ...STATE, ...over });
    await game.advance(10);
    const hear = async (id: string) => { (game as any).fire('incantation', null, { id }); await game.advance(50); };
    return { game, speech, casts, tracked, asked, hear, fizzles: () => fizzles };
  }

  it('listens only for spells the character may say and shows the HUD line', async () => {
    const c = await client();
    assert.deepEqual(c.speech.listening, ['Wingardium']);
    assert.deepEqual(c.tracked.at(-1), ['voicecast', { title: 'Wand listening', icon: 'wand' }]);
    c.game.push('voicecast:state', { ...STATE, spells: null, blocked: [] });
    await c.game.advance(10);
    assert.deepEqual(c.speech.listening, ['Lumos', 'Wingardium', 'Stupefy', 'Expulso']);
    c.game.push('voicecast:state', { ...STATE, on: false });
    await c.game.advance(10);
    assert.deepEqual(c.speech.listening, []);
    assert.deepEqual(c.tracked.at(-1), ['voicecast', null]);
  });

  it('asks the server, then casts by name or from the diamond', async () => {
    const c = await client({ spells: null, blocked: [] });
    await c.hear('Lumos');
    assert.deepEqual(c.asked.at(-1).input, { id: 'Lumos' });
    assert.deepEqual(c.casts, ['Lumos']);
    await c.hear('Wingardium');
    assert.deepEqual(c.casts, ['Lumos', 'Wingardium', 'slot 1']);
    assert.equal(c.fizzles(), 0);
  });

  it('reads the word whether the game sends an object or a JSON string', async () => {
    const c = await client({ spells: null, blocked: [] });
    (c.game as any).fire('incantation', null, JSON.stringify({ id: 'Lumos' }));
    await c.game.advance(50);
    assert.deepEqual(c.casts, ['Lumos']);
  });

  it('fizzles when the server says no, and never casts', async () => {
    const c = await client({ spells: null, blocked: [] }, () => ({ ok: false, reason: 'unknown' }));
    await c.hear('Stupefy');
    assert.deepEqual(c.casts, []);
    assert.equal(c.fizzles(), 1);
  });

  it('hold mode listens only while the key is down', async () => {
    const c = await client({ mode: 'hold', spells: null, blocked: [] });
    assert.deepEqual(c.speech.listening, []);
    await c.hear('Lumos');
    assert.deepEqual(c.asked, []);
    c.game.pressKeybind('voicecast');
    await c.game.advance(10);
    assert.equal(c.speech.listening.length, 4);
    (c.game as any).fire('keybindReleased', null, 'voicecast');
    await c.game.advance(10);
    assert.deepEqual(c.speech.listening, []);
  });

  it('says so when the game cannot hear them, and stops at character select', async () => {
    const c = await client({ on: false });
    c.speech.available = false;
    c.game.push('voicecast:state', STATE);
    await c.game.advance(10);
    assert.deepEqual(c.tracked.filter((t: any) => t[0] === 'notify'), [['notify', 'No microphone.']]);
    assert.deepEqual(c.tracked.at(-1), ['notify', 'No microphone.']);
    c.game.push('characters', {});
    await c.game.advance(10);
    assert.deepEqual(c.speech.listening, []);
  });
});

describe('voice casting: the client, with our own recogniser', () => {
  const STATE = {
    on: true, engine: 'spellbox', strictness: 0.7, words: { Stupefy: ['stupefy'] }, mode: 'toggle', key: 'f11',
    spells: null, blocked: ['crucio'], fizzle: true, hud: true,
    labels: { key: 'Voice casting', listening: 'Wand listening', waiting: "Wand can't hear you", unavailable: 'No microphone.' },
  };

  async function client(over: Record<string, unknown> = {}) {
    const game = new FakeGame();
    const casts: string[] = [];
    const tracked: unknown[] = [];
    const asked: any[] = [];
    const listened: string[][] = [];
    Object.assign(game.extra, {
      Speech: { incantations: () => ['Lumos'], listen: (ids: string[]) => { listened.push(ids); }, stop: () => {}, isAvailable: () => true },
      Voice: { isTalking: () => false },
      Spells: { castRecord: (id: string) => { casts.push(id); return { accepted: true }; }, loadout: () => ({ slots: [] }), cooldowns: () => [], fizzle: () => true },
    });
    await game.start('sb-core');
    game.exports['sb-ui'] = { ui: { track: (key: string, entry: unknown) => { tracked.push([key, entry]); }, notify: (m: string) => { tracked.push(['notify', m]); } } };
    game.toServer = (name, payload: any) => {
      if (name !== 'spellbox:cb') return;
      asked.push(payload);
      setImmediate(() => game.fromServer('spellbox:cbr', { id: payload.id, ok: true, result: { ok: true } }));
    };
    await game.start('sb-voicecast', 'resources/sb-voicecast/client/main.ts');
    game.push('voicecast:state', { ...STATE, ...over });
    await game.advance(10);
    const view = () => game.view('sb-voicecast');
    const ready = async () => { game.page(view(), 'ready'); game.page(view(), 'vc:status', { mic: 'ok', engine: 'ready', detail: '' }); await game.advance(10); };
    const got = (event: string) => view().received.filter((r) => r.event === event).map((r) => r.payload);
    const fire = async (event: string, arg?: unknown) => { (game as any).fire(event, null, arg); await game.advance(10); };
    return { game, casts, tracked, asked, listened, view, ready, got, fire };
  }

  it('opens its own page, never asks the game to listen, and shows the HUD line once it can hear', async () => {
    const c = await client();
    assert.deepEqual(c.listened, []);
    assert.deepEqual(c.tracked.at(-1), ['voicecast', { title: "Wand can't hear you", icon: 'wand' }]);
    await c.ready();
    const setup = c.got('vc:setup').at(-1);
    assert.equal(setup.on, true);
    assert.equal(setup.strictness, 0.7);
    assert.equal(setup.keepOpen, false);
    assert.ok(setup.allowed.includes('Lumos') && setup.allowed.includes('Stupefy'), 'ours and the owner\'s words');
    assert.ok(!setup.allowed.includes('Crucio'), 'blocked spells are not listened for');
    assert.deepEqual(c.tracked.at(-1), ['voicecast', { title: 'Wand listening', icon: 'wand' }]);
  });

  it('records only while they talk in voice chat, and casts what the page heard', async () => {
    const c = await client();
    await c.ready();
    assert.deepEqual(c.got('vc:talk'), []);
    await c.fire('voiceStart');
    await c.fire('voiceStop');
    assert.deepEqual(c.got('vc:talk'), [{ on: true }, { on: false }]);
    c.game.page(c.view(), 'vc:heard', { id: 'Lumos', text: 'LOW MOS', score: 0.9, ms: 120 });
    await c.game.advance(50);
    assert.deepEqual(c.asked.at(-1).input, { id: 'Lumos' });
    assert.deepEqual(c.casts, ['Lumos']);
    // The game's own event is ignored while ours is the one listening.
    await c.fire('incantation', { id: 'Accio' });
    await c.game.advance(50);
    assert.deepEqual(c.casts, ['Lumos']);
  });

  it('only listens for spells the character knows', async () => {
    const c = await client({ spells: ['lumos', 'wingardium'] });
    await c.ready();
    assert.deepEqual(c.got('vc:setup').at(-1).allowed.sort(), ['Lumos', 'Wingardium']);
  });

  it('hold mode records while the key is down, talking or not, and still casts after it is let go', async () => {
    const c = await client({ mode: 'hold' });
    await c.ready();
    await c.fire('voiceStart');
    assert.deepEqual(c.got('vc:talk'), []);
    c.game.pressKeybind('voicecast');
    await c.game.advance(10);
    await c.fire('keybindReleased', 'voicecast');
    assert.deepEqual(c.got('vc:talk'), [{ on: true }, { on: false }]);
    c.game.page(c.view(), 'vc:heard', { id: 'Accio', text: 'ACHIO', score: 0.9 });
    await c.game.advance(50);
    assert.deepEqual(c.casts, ['Accio']);
  });

  it('explains the game\'s microphone prompt once, and only if it is still up after a moment', async () => {
    const labels = { ...STATE.labels, allow: 'Press Allow.' };
    const c = await client({ labels });
    c.game.page(c.view(), 'ready');
    c.game.page(c.view(), 'vc:status', { mic: 'asking', engine: 'loading', detail: '' });
    await c.game.advance(1300);
    assert.deepEqual(c.tracked.filter((t: any) => t[0] === 'notify'), [['notify', 'Press Allow.']]);
    c.game.page(c.view(), 'vc:status', { mic: 'ok', engine: 'ready', detail: '' });
    c.game.page(c.view(), 'vc:status', { mic: 'asking', engine: 'ready', detail: '' });
    await c.game.advance(1300);
    assert.equal(c.tracked.filter((t: any) => t[0] === 'notify').length, 1);
  });

  it('lets the microphone go when switched off, says so when there is none, and ignores late words', async () => {
    const c = await client();
    await c.ready();
    c.game.page(c.view(), 'vc:status', { mic: 'failed', engine: 'ready', detail: 'microphone: NotFoundError' });
    await c.game.advance(10);
    assert.deepEqual(c.tracked.filter((t: any) => t[0] === 'notify'), [['notify', 'No microphone.']]);
    c.game.push('voicecast:state', { ...STATE, on: false });
    await c.game.advance(10);
    assert.equal(c.got('vc:setup').at(-1).on, false);
    assert.deepEqual(c.tracked.at(-1), ['voicecast', null]);
    c.game.page(c.view(), 'vc:heard', { id: 'Lumos', text: 'LUMOS', score: 1 });
    await c.game.advance(50);
    assert.deepEqual(c.casts, []);
  });
});

describe('voice casting: which spell was that', () => {
  const match = createMatcher(WORDS);

  it('knows an incantation however the speech model spells it', () => {
    for (const [heard, id] of [
      ['LUMOS', 'Lumos'], ['LOW MOS', 'Lumos'], ['PROTIGO', 'Protego'], ['ACHIO', 'Accio'], ['INCENDIO', 'Incendio'],
      ['EXPEL I AMUS', 'Expelliarmus'], ['EXPELIERMIUS', 'Expelliarmus'], ['REVELLIO', 'Revelio'], ['BOMBARDA', 'Expulso'],
      ['IMPERIO', 'Imperius'], ['DESCENDO', 'Descendo'], ['FLYPENDO', 'Flipendo'], ['A VADA KADAVORA', 'AvadaKedavra'],
      ['ARRESTO MOMENTUM', 'ArrestoMomentum'], ['LEVIOSO', 'Levioso'],
    ] as const) assert.equal(match(heard).id, id, heard);
  });

  it('does not mind a stray word around it', () => {
    assert.equal(match('AND LOMOS').id, 'Lumos');
    assert.equal(match('UH PROTIGO').id, 'Protego');
  });

  it('tells Wingardium Leviosa from Levioso', () => {
    assert.equal(match('WING GUARDIUM LEVIOSA').id, 'Wingardium');
    assert.equal(match('WHEN GUARDIUM LEVAYASA').id, 'Wingardium');
    assert.equal(match('LEVIOSO').id, 'Levioso');
  });

  it('leaves ordinary talk alone', () => {
    for (const heard of ['HELLO THERE', 'FOLLOW ME', 'THANK YOU', 'OKAY', 'WHERE ARE YOU GOING', 'SLYTHERIN', '', 'UH',
      'CAN YOU PASS ME THE POTION PLEASE I LEFT MY WAND IN THE COMMON ROOM']) assert.equal(match(heard).id, null, heard);
    // A sentence never casts, even with an incantation in it.
    assert.equal(match('I THINK YOU SHOULD TRY CASTING LUMOS IN THE DARK ROOM').id, null);
  });

  it('hears the owner\'s own words and gets stricter when told to', () => {
    const own = createMatcher({ ...WORDS, Stupefy: ['stupefy', 'stupify'] });
    assert.equal(own('STUPEFY').id, 'Stupefy');
    assert.equal(createMatcher(WORDS, 0.95)('LOW MOSE').id, null);
    assert.equal(soundKey('Expelliarmus'), soundKey('ekspeliarmus'));
  });
});
