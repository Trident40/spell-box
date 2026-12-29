import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it, test } from 'node:test';
import { getCreatures, withOwnDatabase, type SpellBoxPlayer } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { connect, FakeGame } from './fake-client.js';
import { register, type WildAnimal } from '../resources/sb-creatures/server/register.js';
import { defaults, levelFor, settings } from '../resources/sb-creatures/server/config.js';
import { GAP_MS, LEAD_MS, longest, score, shuffle, type Press, type Run } from '../resources/sb-creatures/shared/run.js';

/** The presses that win a run: every key right, `after` ms into its prompt. */
function perfect(run: Run, after = 200): Press[] {
  const presses: Press[] = [];
  let at = LEAD_MS;
  for (const k of run.seq) { presses.push({ k, t: at + after }); at += after + GAP_MS; }
  return presses;
}

describe('the key game rules', () => {
  const run: Run = { seq: [0, 1, 2, 3], ms: 1000, misses: 1 };

  it('wins on every key right and stays undecided until the last one', () => {
    const presses = perfect(run);
    assert.equal(score(run, presses.slice(0, 3), presses[2]!.t).over, false);
    const s = score(run, presses, Infinity);
    assert.deepEqual([s.won, s.over, s.misses, s.marks.length], [true, true, 0, 4]);
    assert.equal(s.endedAt, presses[3]!.t);
  });

  it('counts a wrong key and a prompt left to run out as misses, and ends once there are too many', () => {
    // Wrong key on the first prompt, nothing at all on the second.
    const s = score(run, [{ k: 3, t: LEAD_MS + 100 }], Infinity);
    assert.deepEqual([s.won, s.over, s.misses], [false, true, 2]);
    assert.deepEqual(s.marks, ['miss', 'miss']);
    // One slip is forgiven.
    const forgiven = perfect(run);
    forgiven[1] = { k: 0, t: forgiven[1]!.t };
    assert.equal(score(run, forgiven, Infinity).won, true);
  });

  it('ignores keys pressed before a prompt is up, so mashing ahead gains nothing', () => {
    const early = [{ k: 0, t: 10 }, { k: 0, t: 500 }, ...perfect(run)];
    assert.equal(score(run, early, Infinity).won, true);
    // A press in the gap after the first hit is not taken as the second prompt's answer.
    const first = perfect(run)[0]!;
    const s = score(run, [first, { k: 1, t: first.t + GAP_MS - 5 }], first.t + GAP_MS + 10);
    assert.equal(s.marks.length, 1);
  });

  it('never asks for the same key three times running, whatever the dice say', () => {
    assert.deepEqual(shuffle(6, 4, () => 0).slice(0, 3).every((k, _, a) => k === a[0]), false);
    for (let n = 0; n < 50; n++) {
      const seq = shuffle(30, 4, Math.random);
      assert.ok(seq.every(k => k >= 0 && k < 4));
      assert.ok(!seq.some((k, i) => i >= 2 && k === seq[i - 1] && k === seq[i - 2]));
    }
    assert.equal(longest(run), LEAD_MS + 4 * (1000 + GAP_MS));
  });
});

describe('calming and taming', () => {
  let w: World;
  let instance: Awaited<ReturnType<typeof register>>;
  afterEach(async () => { instance?.stop(); await w?.stop(); });

  type Beast = WildAnimal & { held: boolean; following: number | null; fled: boolean; destroyed: boolean };

  async function start(config?: Record<string, unknown>) {
    w = await boot({ resources: ['sb-characters'] });
    const sb = withOwnDatabase(acrossResources(w.sb));
    if (config) {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(join(w.dir, 'config'), { recursive: true });
      writeFileSync(join(w.dir, 'config', 'creatures.json'), JSON.stringify(config));
    }
    const state = { now: 1_000_000, xp: [] as [number, string][], reactions: [] as string[], beasts: [] as Beast[],
      pos: { x: 0, y: 0, z: 0, area: 'Overland', world: 0 } };
    let dice = 0;
    instance = await register(sb, {
      resourceDir: w.dir, available: true,
      now: () => state.now,
      where: () => state.pos,
      species: () => ['Puffskein', 'Graphorn'],
      random: () => ((dice++ * 0.37) % 1),
      spawn: () => ({ destroy() {}, react(name) { state.reactions.push(name); } }),
      spawnWild(wild) {
        const beast: Beast = {
          held: false, following: null, fled: false, destroyed: false,
          destroy() { beast.destroyed = true; },
          react(name) { state.reactions.push(name); },
          where: () => ({ x: wild.x + 100, y: wild.y, z: wild.z }),
          hold(on) { beast.held = on; },
          follow(source) { beast.following = source; return true; },
          flee() { beast.fled = true; },
        };
        state.beasts.push(beast);
        return beast;
      },
      leveling: () => ({
        addXp(_p, amount, _reason, opts) { state.xp.push([amount, String(opts?.source)]); return { gained: amount, level: 1, levelsGained: 0 }; },
      }),
    });
    w.exports['sb-creatures'] = { creatures: instance.api };
    const owner = await playable(w, 1, 'acc-owner');
    const player = w.sb.getPlayer(1)!;
    const asked = () => owner.pushed('creatures:game').at(-1) as Run & { id: string; title: string; species: string; keys: { key: string; label: string }[] };
    let cb = 0;
    /** The page hands its result in, `took` ms after the run began. */
    const answer = async (input: Record<string, unknown>, took: number) => {
      state.now += took;
      await new Promise(r => setTimeout(r, 260)); // callbacks are rate limited per player
      await w.host.callClient(1, 'spellbox:cb', { id: ++cb, name: 'sb-creatures:game', input });
      await flush();
    };
    const win = async () => { const g = asked(); const presses = perfect(g); await answer({ id: g.id, presses }, presses.at(-1)!.t + 50); };
    const lose = async () => { const g = asked(); await answer({ id: g.id, presses: [] }, longest(g)); };
    const command = async (text: string) => { await w.host.command(1, text); await flush(); };
    const toasts = () => owner.pushed('notify').map((n: { message: string }) => n.message);
    return { sb, state, owner, player, asked, answer, win, lose, command, toasts };
  }

  it('calms a pen creature through the game: a fresh random run, marked again on the server, with XP', async () => {
    const { state, asked, win, command, toasts, owner, sb } = await start();
    const calmed: unknown[] = [];
    sb.on('creatures:calmed', (_p: SpellBoxPlayer, info: unknown) => calmed.push(info));
    await command('/creatureplace pen puffskein');
    await command('/creature calm');
    assert.match(toasts().at(-1)!, /already calm/);
    assert.equal(owner.pushed('creatures:game').length, 0);

    state.now += 3 * 3600000;
    assert.equal(getCreatures()!.pens()[0]!.calm, 50);
    await command('/creature calm');
    const first = asked();
    // Puffskeins are gentle: five prompts on W, A, S and D.
    assert.deepEqual([first.seq.length, first.ms, first.misses], [5, 1700, 2]);
    assert.deepEqual(first.keys.map(k => k.label), ['W', 'A', 'S', 'D']);
    assert.equal(first.title, 'Calm the creature');
    await win();
    assert.equal(getCreatures()!.pens()[0]!.calm, 100);
    assert.match(toasts().at(-1)!, /settles down/);
    assert.deepEqual(state.xp, [[4, 'sb-creatures:calm']]);
    assert.deepEqual(state.reactions, ['groom']);
    assert.equal(calmed.length, 1);
    assert.equal(owner.pushed('creatures:stop').at(-1).id, first.id);

    state.now += 3600000;
    await command('/creature calm');
    assert.notDeepEqual(asked().seq, first.seq, 'the order is new every time');
    assert.notEqual(asked().id, first.id);
  });

  it('a lost run unsettles the creature for a while, and backing away costs nothing', async () => {
    const { state, asked, lose, answer, command, toasts, owner } = await start();
    await command('/creatureplace pen Puffskein');
    state.now += 3600000;
    await command('/creature calm');
    await answer({ id: asked().id, quit: true, presses: [] }, 500);
    assert.deepEqual(state.reactions, []);
    await command('/creature calm');
    assert.equal(owner.pushed('creatures:game').length, 2, 'they can walk straight back up to it');
    await lose();
    assert.match(toasts().at(-1)!, /shies away/);
    assert.deepEqual(state.reactions, ['upset']);
    assert.ok(getCreatures()!.pens()[0]!.calm < 100);
    await command('/creature calm');
    assert.match(toasts().at(-1)!, /still unsettled/);
    assert.equal(owner.pushed('creatures:game').length, 2);
    assert.deepEqual(state.xp, []);
  });

  it('does not take a page’s word for it: wrong ids, junk and impossibly fast wins all fail', async () => {
    const { state, asked, answer, command, owner } = await start();
    await command('/creatureplace pen Puffskein');
    state.now += 3600000;
    await command('/creature calm');
    const g = asked();
    await answer({ id: 'nope', presses: perfect(g) }, 10);
    await answer({ id: g.id, presses: [{ k: 99, t: 5 }] }, 10);
    await answer({ id: g.id, presses: 'all of them' }, 10);
    assert.equal(owner.pushed('creatures:stop').length, 0, 'still waiting for a real result');
    // Every key "right", handed in a moment after the run began.
    await answer({ id: g.id, presses: perfect(g) }, 100);
    assert.equal(owner.pushed('creatures:stop').length, 1);
    assert.deepEqual(state.reactions, ['upset']);
    assert.deepEqual(state.xp, []);
  });

  it('tames a wild creature: it holds still for the game, then walks with its tamer and goes home', async () => {
    const { state, asked, win, command, toasts, player, sb } = await start();
    const tamed: { species: string; count: number }[] = [];
    sb.on('creatures:tamed', (_p: SpellBoxPlayer, info: { species: string; count: number }) => tamed.push(info));
    await command('/creature tame');
    assert.match(toasts().at(-1)!, /no wild creature/);
    await command('/creatureplace wild graphorn');
    const wilds = () => getCreatures()!.wilds();
    assert.equal(wilds()[0]!.species, 'Graphorn');
    assert.equal(getCreatures()!.pens().length, 0);
    await command('/creatureplace list');
    const [beast] = state.beasts;
    assert.ok(beast, 'it appears once somebody is near');

    await command('/creature tame');
    // Graphorns are fierce.
    assert.deepEqual([asked().seq.length, asked().ms, asked().misses], [12, 900, 1]);
    assert.equal(beast.held, true);
    await win();
    assert.equal(beast.held, false);
    assert.equal(beast.following, 1);
    assert.equal(wilds()[0]!.state, 'following');
    assert.match(toasts().at(-1)!, /Graphorn trusts you.*10 min/);
    assert.deepEqual(state.xp, [[10, 'sb-creatures:tame']]);
    assert.equal(player.metadata.get('creaturesTamed'), 1);
    assert.deepEqual(tamed, [{ id: wilds()[0]!.id, species: 'Graphorn', count: 1 }]);

    // One at a time, and it isn't there for anybody else meanwhile.
    await command('/creature tame');
    assert.match(toasts().at(-1)!, /no wild creature/);

    state.now += 10 * 60000;
    instance.tick();
    assert.equal(beast.destroyed, true);
    assert.equal(wilds()[0]!.state, 'away');
    assert.match(toasts().at(-1)!, /wanders off home/);
    instance.tick();
    assert.equal(state.beasts.length, 1);
    state.now += 5 * 60000;
    instance.tick();
    assert.equal(state.beasts.length, 2, 'a new one roams after the wait');
    assert.equal(wilds()[0]!.state, 'roaming');
  });

  it('a failed taming sends it bolting, and it stays away for a while', async () => {
    const { state, lose, command, toasts } = await start();
    await command('/creatureplace wild Puffskein');
    const [beast] = state.beasts;
    await command('/creature tame');
    await lose();
    assert.equal(beast!.fled, true);
    assert.equal(beast!.held, false);
    assert.match(toasts().at(-1)!, /bolts/);
    assert.equal(getCreatures()!.wilds()[0]!.state, 'away');
    assert.equal(beast!.destroyed, false, 'you get to watch it run');
    state.now += 6000;
    instance.tick();
    assert.equal(beast!.destroyed, true);
    assert.deepEqual(state.xp, []);
    // Out of reach is out of reach.
    state.now += 5 * 60000;
    instance.tick();
    state.pos.x = 2000;
    await command('/creature tame');
    assert.match(toasts().at(-1)!, /no wild creature/);
  });

  it('walking away mid-run changes nothing, win or lose, and the creature is let go', async () => {
    const { state, win, lose, command, player, toasts } = await start();
    await command('/creatureplace wild Puffskein');
    const [beast] = state.beasts;
    await command('/creature tame');
    state.pos.x = 5000;
    await win();
    assert.deepEqual([beast!.held, beast!.following, beast!.fled], [false, null, false]);
    assert.equal(player.metadata.get('creaturesTamed'), undefined);
    assert.deepEqual(state.xp, []);
    assert.equal(getCreatures()!.wilds()[0]!.state, 'roaming');
    state.pos.x = 0;
    await command('/creature tame');
    state.pos.x = 5000;
    await lose();
    assert.equal(beast!.fled, false);
    assert.equal(getCreatures()!.wilds()[0]!.state, 'roaming');
    // The same at a pen: no "unsettled" wait for somebody who left.
    state.pos.x = 0;
    await command('/creatureplace pen Puffskein');
    state.now += 3600000;
    await command('/creature calm');
    state.pos.x = 5000;
    await lose();
    state.pos.x = 0;
    assert.deepEqual(state.reactions, []);
    const before = toasts().length;
    await command('/creature calm');
    assert.equal(toasts().length, before, 'straight back into a run, no refusal');
  });

  it('caps how many wild creatures are out at once, and a made-up level name falls back to the species', async () => {
    const { state, command, asked, player } = await start({ wild: { maxAlive: 1 } });
    await command('/creatureplace wild Puffskein');
    await command('/creatureplace wild Graphorn');
    instance.tick();
    assert.equal(state.beasts.length, 1);
    void getCreatures()!.play(player, { title: 'Odd', species: 'Graphorn', level: 'constructor' });
    await flush();
    assert.equal(asked().seq.length, 12);
  });

  it('removes a wild ground with its creature, and keeps grounds across a restart', async () => {
    const { state, command, owner, sb } = await start();
    await command('/creatureplace wild Puffskein');
    const id = getCreatures()!.wilds()[0]!.id;
    assert.match(owner.chat.at(-1)!, new RegExp('wild ground ' + id));
    instance.stop();
    instance = await register(sb, { resourceDir: w.dir, available: true, now: () => state.now, where: () => state.pos,
      species: () => ['Puffskein'], spawn: () => ({ destroy() {} }), spawnWild: () => { throw new Error('no'); } });
    assert.equal(instance.api.wilds()[0]!.id, id);
    assert.equal(instance.api.pens().length, 0);
    await command('/creatureplace remove ' + id);
    assert.equal(instance.api.wilds().length, 0);
  });

  it('with the game switched off, the plain bar does the job; other resources can run the game too', async () => {
    const { state, command, owner, player } = await start({ minigame: { enabled: false } });
    await command('/creatureplace pen Puffskein');
    state.now += 3600000;
    await command('/creature calm');
    assert.equal(owner.pushed('creatures:game').length, 0);
    const ask = owner.pushed('ui').at(-1);
    assert.equal(ask.kind, 'progress');
    state.now += 4000;
    await w.host.callClient(1, 'spellbox:uiResult', { id: ask.id, value: true });
    await flush();
    assert.equal(getCreatures()!.pens()[0]!.calm, 100);
    const outcome = getCreatures()!.play(player, { title: 'Shear the Graphorn', species: 'Graphorn' });
    await flush();
    const bar = owner.pushed('ui').at(-1);
    assert.equal(bar.label, 'Shear the Graphorn');
    await w.host.callClient(1, 'spellbox:uiResult', { id: bar.id, value: false });
    assert.equal(await outcome, 'cancelled');
  });

  it('lets another resource run a round at a named level', async () => {
    const { asked, win, player } = await start();
    const outcome = getCreatures()!.play(player, { title: 'Milk the Mooncalf', level: 'wary' });
    await flush();
    assert.deepEqual([asked().title, asked().seq.length], ['Milk the Mooncalf', 9]);
    // A second round while one is up is turned away.
    assert.equal(await getCreatures()!.play(player, { title: 'Again' }), 'cancelled');
    await win();
    assert.equal(await outcome, 'won');
  });

  it('reads owner settings: their own keys, levels and species, and says what is wrong', async () => {
    await start();
    const file = join(w.dir, 'config', 'creatures.json');
    const load = () => settings(w.dir, () => {});
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).minigame.keys, ['w', 'a', 's', 'd']);
    writeFileSync(file, JSON.stringify({ minigame: { keys: ['up', 'down', 'left', 'right'], levels: { nightmare: { prompts: 20, ms: 500, misses: 0 } }, species: { Puffskein: 'nightmare' } } }));
    const cfg = load();
    assert.deepEqual(levelFor(cfg, 'Puffskein'), { prompts: 20, ms: 500, misses: 0 });
    assert.deepEqual(levelFor(cfg, 'GraphornOffspring'), defaults.minigame.levels.fierce, 'young take after their parents');
    assert.deepEqual(levelFor(cfg, 'Cow'), defaults.minigame.levels.steady);
    assert.equal(cfg.minigame.enabled, true);
    writeFileSync(file, JSON.stringify({ minigame: { levels: { steady: { prompts: 3, ms: 1000, misses: 2 } } } }));
    assert.equal(load().minigame.levels.steady!.misses, 2, 'one fewer than the prompts is the most a level forgives');
    for (const bad of [{ minigame: { keys: ['w'] } }, { minigame: { keys: ['w', 'w'] } }, { minigame: { keys: ['w', 'F1'] } },
      { minigame: { default: 'missing' } }, { minigame: { species: { Cow: 'missing' } } }, { minigame: { enabled: 'yes' } },
      { minigame: { levels: { steady: { prompts: 0, ms: 1000, misses: 1 } } } }, { wild: { reach: 1 } }, { calm: { hours: 0 } }, { minigame: [] },
      { minigame: { levels: { steady: { prompts: 3, ms: 1000, misses: 3 } } } }, { minigame: { default: 'constructor' } },
      { minigame: { species: { Cow: 'toString' } } }, { wild: { roam: 5001 } }, { wild: { maxAlive: 0 } }]) {
      writeFileSync(file, JSON.stringify(bad));
      assert.throws(load, /creatures.json is invalid/, JSON.stringify(bad));
    }
  });

  test('client: the game takes the keyboard while it is up and always gives it back', async () => {
    const { command, state, asked, owner } = await start();
    const game = new FakeGame();
    await game.start('sb-core');
    await game.start('sb-creatures', 'resources/sb-creatures/client/main.ts');
    connect(game, w.host, owner);
    await game.advance(200);
    await command('/creatureplace pen Puffskein');
    state.now += 3600000;
    await command('/creature calm');
    await game.advance(100);
    const view = game.view('sb-creatures');
    assert.ok(view.focus > 0, 'W, A, S and D go to the page, not the character');
    assert.notEqual(game.pressKey('w'), 'game');
    assert.equal(view.received.filter(r => r.event === 'start').at(-1)!.payload.id, asked().id);

    // The page finishes a winning run.
    const presses = perfect(asked());
    state.now += presses.at(-1)!.t + 50;
    game.page(view, 'done', { id: asked().id, quit: false, presses });
    await game.advance(100);
    await flush();
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey('w'), 'game');
    assert.equal(getCreatures()!.pens()[0]!.calm, 100);

    // Logging out mid-run lets go too, and the server hears the run is off.
    state.now += 3600000;
    await command('/creature calm');
    await game.advance(100);
    assert.ok(view.focus > 0);
    await command('/logout');
    await game.advance(300);
    assert.deepEqual(game.captured(), []);
  });
});
