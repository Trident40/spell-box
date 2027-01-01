import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, type World } from './harness.js';

let w: World | undefined;
afterEach(async () => { await w?.stop(); w = undefined; });

type Place = { area: string; x: number; y: number; z: number; yaw: number };

/** A pretend game: where each player stands, and a log of every move sb-characters made. */
function fakeWorld() {
  const at = new Map<number, Place>();
  const moves: string[] = [];
  return {
    at, moves,
    where: (s: number) => at.get(s) ?? null,
    teleport: (s: number, p: { x: number; y: number; z: number }, yaw: number) => { moves.push(`tp ${p.x},${p.y},${p.z}`); at.set(s, { area: 'Overland', ...p, yaw }); },
    place: (s: number, p: Place) => { moves.push(`place ${p.x},${p.y},${p.z} ${p.yaw}`); at.set(s, { ...p }); },
    floo: (_s: number, id: string) => { moves.push(`floo ${id}`); return true; },
    home: () => { moves.push('home'); },
  };
}

/** Boots sb-characters with a hand-wound clock and timers. */
async function start(spawns?: unknown, extra: { resourceDir?: string } = {}) {
  const game = fakeWorld();
  const ticks: (() => void)[] = [];
  let clock = 1_000_000;
  w = await boot({
    resources: ['sb-characters'],
    characters: { world: game, every: (fn) => { ticks.push(fn); return () => {}; }, now: () => clock, ...(spawns !== undefined ? { spawns } : {}), ...extra, config: { scene: { position: { x: 1, y: 1, z: 1 }, yaw: 0 } } },
  });
  const tick = async (ms = 20_000) => { clock += ms; for (const fn of ticks) fn(); await flush(); await flush(); };
  return { game, tick };
}

/** sb-characters:select takes one call a second per player. */
const breathe = () => new Promise((r) => setTimeout(r, 1050));

let cbId = 100;
async function call(source: number, name: string, input: unknown) {
  const id = ++cbId;
  await w!.host.callClient(source, 'spellbox:cb', { id, name, input });
  await flush();
  const reply = w!.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply;
}

async function newCharacter(source = 1, account = 'acc-1', extra = '') {
  const p = w!.host.join(source, account);
  await flush();
  await w!.host.command(source, `/newchar Ada Pennyfeather ${extra}`.trim());
  await w!.host.command(source, '/characters');
  const id = p.pushed('characters').at(-1).characters[0].citizenId as string;
  return { p, id };
}

describe('waking up (spawn picker)', () => {
  it('remembers where a character was and offers it first next time', async () => {
    const { game, tick } = await start();
    const { id } = await newCharacter();
    const first = await call(1, 'sb-characters:spawns', id);
    assert.deepEqual(first.result.options.map((o: any) => o.id), ['hogsmeade', 'great_hall'], 'a new character has nowhere to go back to yet');

    await call(1, 'sb-characters:select', id);
    await flush();
    game.at.set(1, { area: 'Overland', x: 10_000, y: 20_000, z: 300, yaw: 90 });
    await tick(5_000);
    await w!.host.command(1, '/logout');
    await flush();

    const back = await call(1, 'sb-characters:spawns', id);
    assert.equal(back.result.options[0].id, 'last');
    game.moves.length = 0;
    await breathe();
    const r = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'last' } });
    assert.equal(r.result.ok, true);
    await flush();
    assert.deepEqual(game.moves, ['place 10000,20000,300 90']);
  });

  it('does not remember the character screen scene, other maps or a just-arrived spot', async () => {
    const { game, tick } = await start();
    const { id } = await newCharacter();
    await call(1, 'sb-characters:select', id);
    // Straight after arriving they're still at the scene: nothing is noted yet.
    await tick(1_000);
    game.at.set(1, { area: 'Azkaban_Dungeon', x: 5, y: 5, z: 5, yaw: 0 });
    await tick(30_000);
    w!.host.leave(1);
    await flush(); await flush();
    w!.host.join(1, 'acc-1');
    await flush();
    const r = await call(1, 'sb-characters:spawns', id);
    assert.ok(!r.result.options.some((o: any) => o.id === 'last'));
  });

  it('writes the spot down when they leave, and goes there by default without a pick', async () => {
    const { game, tick } = await start();
    const { id } = await newCharacter();
    await call(1, 'sb-characters:select', id);
    game.at.set(1, { area: 'Overland', x: 7, y: 8, z: 9, yaw: 10 });
    await tick();
    w!.host.leave(1);
    await flush(); await flush();
    const rows = await w!.sb.database.execute('select * from sb_character_spawns where citizen_id = ?', [id]);
    assert.equal(Number(rows.rows[0]?.x), 7);

    w!.host.join(1, 'acc-1');
    await flush();
    game.moves.length = 0;
    await w!.host.command(1, '/play 1');
    await flush();
    assert.deepEqual(game.moves, ['place 7,8,9 10'], '/play with nothing picked wakes them where they left off');
  });

  it('offers students their own common room, and only the spots meant for them', async () => {
    const { game } = await start({
      spots: [
        { id: 'ministry', label: 'Ministry Atrium', position: { x: 1, y: 2, z: 3 }, for: 'graduates' },
        { id: 'quad', label: 'The Quad', position: { x: 4, y: 5, z: 6 }, yaw: 45, for: 'students' },
        { id: 'office', label: 'Auror Office', position: { x: 7, y: 8, z: 9 }, jobs: ['auror'] },
        { id: 'staff', label: 'Staff room', position: { x: 1, y: 1, z: 1 }, permission: 'admin.spawns' },
      ],
    });
    const { id } = await newCharacter();
    await call(1, 'sb-characters:select', id);
    w!.sb.getPlayer(1)!.setHouse('Ravenclaw');
    await flush();
    await w!.host.command(1, '/logout');
    await flush();
    const r = await call(1, 'sb-characters:spawns', id);
    const ids = r.result.options.map((o: any) => o.id);
    assert.ok(ids.includes('common_room'));
    assert.ok(ids.includes('quad'));
    assert.ok(!ids.includes('ministry') && !ids.includes('office') && !ids.includes('staff'));
    assert.equal(r.result.options.find((o: any) => o.id === 'common_room').house, 'Ravenclaw');

    game.moves.length = 0;
    await breathe();
    await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'common_room' } });
    await flush();
    assert.deepEqual(game.moves, ['place 356963,-457631,-78100 0']);
  });

  it('refuses a spot that is not one of theirs, and a Floo pick without the flame', async () => {
    const { game } = await start();
    const { id } = await newCharacter();
    const bad = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'ministry' } });
    assert.equal(bad.result.ok, false);
    assert.equal(w!.sb.getPlayer(1), undefined);
    await breathe();
    const noFlame = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'hogsmeade' } });
    assert.equal(noFlame.result.ok, false);
    await breathe();
    const junk = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'hogsmeade', flooId: '../x' } });
    assert.equal(junk.result.ok, false);

    game.moves.length = 0;
    await breathe();
    const ok = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'hogsmeade', flooId: 'FT_Hogsmeade_South' } });
    assert.equal(ok.result.ok, true);
    await flush();
    assert.deepEqual(game.moves, ['floo FT_Hogsmeade_South']);
  });

  it('skips the choice for someone in custody (sb-auror takes them back to their cell)', async () => {
    await start();
    const { id } = await newCharacter();
    const before = (globalThis as any).Imports;
    (globalThis as any).Imports = { get: (name: string) => (name === 'sb-auror' ? { auror: { custody: () => null, prisoners: async () => [{ citizenId: id, secondsLeft: 600 }] } } : before.get(name)) };
    try {
      const r = await call(1, 'sb-characters:spawns', id);
      assert.deepEqual(r.result, { options: [], held: true });
    } finally { (globalThis as any).Imports = before; }
  });

  it('with the step switched off there is nothing to pick', async () => {
    await start({ enabled: false });
    const { id } = await newCharacter();
    const r = await call(1, 'sb-characters:spawns', id);
    assert.deepEqual(r.result.options, []);
  });

  it('owners add and remove spots in game, saved to config/spawns.json', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spawns-'));
    try {
      const { game } = await start(undefined, { resourceDir: dir });
      const { id } = await newCharacter(1, 'acc-owner');
      await call(1, 'sb-characters:select', id);
      game.at.set(1, { area: 'Overland', x: 111.4, y: 222, z: 333, yaw: 12 });
      await w!.host.command(1, '/spawnspot add leaky_cauldron The Leaky Cauldron');
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'spawns.json'), 'utf8'));
      const spot = saved.spots.find((s: any) => s.id === 'leaky_cauldron');
      assert.deepEqual([spot.label, spot.position, spot.yaw], ['The Leaky Cauldron', { x: 111, y: 222, z: 333 }, 12]);
      await w!.host.command(1, '/spawnspot remove hogsmeade');
      const after = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'spawns.json'), 'utf8'));
      assert.ok(!after.spots.some((s: any) => s.id === 'hogsmeade'));

      // Someone without the permission can't.
      const other = await newCharacter(2, 'acc-2');
      await call(2, 'sb-characters:select', other.id);
      await w!.host.command(2, '/spawnspot add nope Nope');
      assert.ok(!JSON.parse(fs.readFileSync(path.join(dir, 'config', 'spawns.json'), 'utf8')).spots.some((s: any) => s.id === 'nope'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('reads the character list once per visit to the screen, not on every click', async () => {
    await start();
    const { id } = await newCharacter();
    const players = w!.core.players;
    const real = players.list.bind(players);
    let reads = 0;
    players.list = (async (host: Parameters<typeof real>[0]) => { reads++; return real(host); }) as typeof players.list;
    await call(1, 'sb-characters:spawns', id);
    const r = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'hogsmeade', flooId: 'FT_Hogsmeade' } });
    assert.equal(r.result.ok, true);
    assert.equal(reads, 0, 'the list the screen was opened with is reused');

    // Back on the screen the list is read fresh (things change in play).
    await w!.host.command(1, '/logout');
    await flush();
    assert.equal(reads, 1);
  });

  it('a deleted character is never offered a wake-up spot from a stale list', async () => {
    await start();
    const { id } = await newCharacter();
    await call(1, 'sb-characters:spawns', id);
    await breathe();
    const del = await call(1, 'sb-characters:delete', id);
    assert.equal(del.result, true);
    const r = await call(1, 'sb-characters:spawns', id);
    assert.deepEqual(r.result.options, []);
  });

  it('remembers the last spot without asking the table again right after logging out', async () => {
    const { game, tick } = await start();
    const { id } = await newCharacter();
    await call(1, 'sb-characters:select', id);
    game.at.set(1, { area: 'Overland', x: 40, y: 50, z: 60, yaw: 0 });
    await tick();
    await w!.host.command(1, '/logout');
    await flush(); await flush();
    // Even with the table gone the spot is still known for the screen and the arrival.
    await w!.sb.database.execute('delete from sb_character_spawns', []);
    const r = await call(1, 'sb-characters:spawns', id);
    assert.equal(r.result.options[0].id, 'last');
    game.moves.length = 0;
    await breathe();
    await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'last' } });
    await flush();
    assert.deepEqual(game.moves, ['place 40,50,60 0']);
  });

  it('turns away a broken config with the field named', async () => {
    await assert.rejects(start({ spots: [{ id: 'Bad Id!', label: 'x', position: { x: 1, y: 2, z: 3 } }] }), /spots\.0\.id/);
    await assert.rejects(start({ spots: [{ id: 'nowhere', label: 'Nowhere' }] }), /position or a floo/);
  });
});

describe('the trip to where they wake up', () => {
  it('says they are awake straight away when the game cannot tell us', async () => {
    await start();
    const { p, id } = await newCharacter();
    await call(1, 'sb-characters:select', id);
    await flush();
    assert.equal(p.pushed('characters:awake').length, 1);
    assert.equal(p.pushed('characters').at(-1).creator.cover, true, 'the loading screen is on unless spawns.json turns it off');
  });

  it('keeps the loading screen up until the game says they arrived, and lands a failed move the sure way', async () => {
    const game = fakeWorld();
    const handlers: ((source: number, how: { ok: boolean; floor?: boolean }) => void)[] = [];
    const placed: string[] = [];
    const world = {
      ...game,
      place: (s: number, at: Place, reload?: boolean) => { placed.push(reload ? 'reload' : 'teleport'); game.place(s, at); },
      onArrived: (h: (source: number, how: { ok: boolean; floor?: boolean }) => void) => { handlers.push(h); },
    };
    w = await boot({
      resources: ['sb-characters'],
      characters: { world, every: () => () => {}, spawns: { spots: [{ id: 'quad', label: 'The Quad', position: { x: 4, y: 5, z: 6 } }] }, config: { scene: { position: { x: 1, y: 1, z: 1 }, yaw: 0 } } },
    });
    const { p, id } = await newCharacter();
    const r = await call(1, 'sb-characters:select', { citizenId: id, spawn: { id: 'quad' } });
    assert.equal(r.result.ok, true);
    await flush();
    assert.deepEqual(placed, ['teleport']);
    assert.equal(p.pushed('characters:awake').length, 0, 'still on their way');

    // The teleport across the map didn't land: the open world is loaded with them standing there.
    for (const h of handlers) h(1, { ok: false });
    assert.deepEqual(placed, ['teleport', 'reload']);
    assert.equal(p.pushed('characters:awake').length, 0);

    for (const h of handlers) h(1, { ok: true });
    assert.equal(p.pushed('characters:awake').length, 1);
    // A late answer from the game changes nothing.
    for (const h of handlers) h(1, { ok: true });
    assert.equal(p.pushed('characters:awake').length, 1);
  });

  it('lets an owner turn the loading screen off', async () => {
    await start({ loadingScreen: false });
    const { p } = await newCharacter();
    assert.equal(p.pushed('characters').at(-1).creator.cover, false);
  });
});
