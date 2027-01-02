import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const creatorLook = {
  format: 'arcanemp-look', version: 3, gender: 'male',
  presets: { hairStyle: 'HairMale012', hairColour: '#8e6a4e', skin: 'Skin004', 'bad key!': 'x', eyeColour: 'not a "colour"' },
  gear: ['GA_Outfit_999_Legendary'], hood: true, house: 'Slytherin', scale: 0.2, wandStyle: 'Elder',
  facialHair: 'M_Facial_zBase_FullBeard', facialHairColor: 'hair', faceGear: 'GA_Face_004',
  boneScales: { Head: 3, Hands: 0.9, Spine: 2 }, voice: { tone: 1, pitch: 9 },
};

async function create(look: unknown = creatorLook) {
  const p = w.host.join(1, 'acc-1');
  await flush();
  await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-characters:create', input: { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female', appearance: look } });
  const id = p.pushed('characters').at(-1).characters[0].citizenId as string;
  return { p, id };
}

describe('appearance', () => {
  it('keeps the body from the creator and drops clothes, scale and junk', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const { id } = await create();
    await w.sb.characters.select(1, id);
    const look = w.sb.getPlayer(1)!.appearance.get()!;
    assert.equal(look.gender, 'male', 'the body can differ from the Witch/Wizard pick');
    assert.equal(look.pronoun, 'witch');
    assert.deepEqual(look.name, { first: 'Ada', last: 'Pennyfeather' });
    assert.deepEqual(look.presets, { hairStyle: 'HairMale012', hairColour: '#8e6a4e', skin: 'Skin004' });
    assert.deepEqual(look.boneScales, { Head: 1.25, Hands: 0.9 });
    assert.deepEqual(look.voice, { tone: 1, pitch: 2 });
    assert.equal(look.facialHair, 'M_Facial_zBase_FullBeard');
    for (const k of ['gear', 'hood', 'house', 'scale', 'wandStyle']) assert.ok(!(k in look), `${k} is dropped`);
  });

  it('puts the saved look on when the character is played, keeping their clothes', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const { p, id } = await create();
    await w.sb.characters.select(1, id);
    const worn = p.looksSet.at(-1);
    assert.deepEqual(worn.gear, ['GA_Outfit_002', 'GA_Hat_010'], 'clothes come from what they wear');
    assert.equal(worn.presets.hairStyle, 'HairMale012');
    assert.equal(worn.scale, undefined);
  });

  it('survives a restart', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const { id } = await create();
    const row = await w.core.players.repo.get(id);
    assert.equal(JSON.parse(row!.appearance!).presets.skin, 'Skin004');
  });

  it('gives an old character the look they have on, once', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    assert.equal(player.appearance.get()!.presets.hairStyle, 'HairFemale001');
    assert.equal(p.looksSet.length, 0, 'nothing to put on yet');
  });

  it('ignores looks the game reports unless the server keeps them', async () => {
    w = await boot({ resources: ['sb-characters'] });
    await playable(w);
    await w.host.changeLook(1, { ...creatorLook });
    assert.equal(w.sb.getPlayer(1)!.appearance.get()!.presets.hairStyle, 'HairFemale001');
    await w.stop();

    w = await boot({ resources: ['sb-characters'], core: { characters: { keepGameLookChanges: true } } });
    await playable(w);
    let fired = 0;
    w.sb.on('player:appearanceChanged', () => { fired++; });
    await w.host.changeLook(1, { ...creatorLook });
    assert.equal(w.sb.getPlayer(1)!.appearance.get()!.presets.hairStyle, 'HairMale012');
    await w.host.changeLook(1, { ...creatorLook, gear: ['GA_Outfit_003'] });
    assert.equal(fired, 1, 'changing clothes is not a new look');
  });

  it('lets resources change a look (a barber)', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    assert.deepEqual(player.appearance.set({ format: 'nope' } as never), { ok: false, reason: 'That look is not valid.' });
    const look = { ...player.appearance.get()!, presets: { hairStyle: 'HairFemale040' } };
    assert.deepEqual(player.appearance.set(look), { ok: true });
    assert.equal(p.looksSet.at(-1).presets.hairStyle, 'HairFemale040');
    assert.equal(player.appearance.get()!.presets.hairStyle, 'HairFemale040');
  });

  it('sends the mirror camera to the creator', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const p = w.host.join(1, 'acc-1');
    await flush();
    const camera = p.pushed('characters').at(-1).creator.camera;
    assert.equal(camera.body.shift, 0, 'the mirror is centred, so the camera is too');
    assert.ok(camera.face.height > camera.body.height);
  });

  it('takes people to the scene while they choose, and back after', async () => {
    const calls: string[] = [];
    const at = new Map<number, { area: string; x: number; y: number; z: number; yaw: number }>([[1, { area: 'Overland', x: 1, y: 2, z: 3, yaw: 90 }]]);
    const world = {
      where: (s: number) => at.get(s) ?? null,
      teleport: (s: number, p: { x: number; y: number; z: number }, yaw: number) => { calls.push(`tp ${p.x},${p.y},${p.z} ${yaw}`); at.set(s, { area: 'Overland', ...p, yaw }); },
      floo: (_s: number, id: string) => { calls.push(`floo ${id}`); return true; },
      home: () => { calls.push('home'); },
    };
    w = await boot({ resources: ['sb-characters'], characters: { world, config: { scene: { position: { x: 500, y: 600, z: 70 }, yaw: 45 } } } });
    const p = await playable(w);
    assert.equal(p.pushed('characters').at(-1).creator.scene.hour, 17);
    assert.deepEqual(calls, ['tp 500,600,70 45', 'tp 1,2,3 90'], 'there, then back where they stood');
  });

  it('out of the box, the character screens are at the default spot in the open world', async () => {
    const moves: { spot: unknown; yaw: number }[] = [];
    const floo: string[] = [];
    const world = { where: () => ({ area: 'Overland', x: 0, y: 0, z: 0, yaw: 0 }), teleport: (_s: number, spot: unknown, yaw: number) => { moves.push({ spot, yaw }); }, floo: (_s: number, id: string) => { floo.push(id); return true; }, home: () => {} };
    w = await boot({ resources: ['sb-characters'], characters: { world } });
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.deepEqual(moves[0], { spot: { x: 292487, y: -225892, z: -95599 }, yaw: -38 });
    assert.deepEqual(p.pushed('characters').at(-1).creator.scene.position, { x: 292487, y: -225892, z: -95599 });
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-characters:scene', input: { id: 'FT_HW_Boathouse' } });
    assert.deepEqual(floo, [], 'an exact spot means no Floo');
  });

  it('only goes by Floo when no exact spot is set, and only before a character is in play', async () => {
    const calls: string[] = [];
    const world = { where: () => ({ area: 'Overland', x: 0, y: 0, z: 0, yaw: 0 }), teleport: () => {}, floo: (_s: number, id: string) => { calls.push(id); return true; }, home: () => {} };
    w = await boot({ resources: ['sb-characters'], characters: { world, config: { scene: { position: null } } } });
    w.host.join(1, 'acc-1');
    await flush();
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-characters:scene', input: { id: 'FT_HW_Boathouse' } });
    await w.host.callClient(1, 'spellbox:cb', { id: 2, name: 'sb-characters:scene', input: { id: '../../etc' } });
    assert.deepEqual(calls, ['FT_HW_Boathouse']);
  });

  it('a broken look does not stop the character being made', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const { id } = await create('{not json');
    await w.sb.characters.select(1, id);
    assert.ok(w.sb.getPlayer(1));
  });
});

describe('NPC looks', () => {
  const on = { characters: { npcLooks: { enabled: true, allowed: ['EleazarFig', 'GerboldOllivander'], creator: ['GoblinBanker'] } } };

  it('are off until the owner turns them on', async () => {
    w = await boot({ resources: ['sb-characters'] });
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    assert.equal(w.sb.npcLooks.enabled, false);
    assert.deepEqual(w.sb.npcLooks.list(), []);
    assert.deepEqual(player.npcLook.set('EleazarFig'), { ok: false, reason: 'NPC looks are switched off on this server.' });
    assert.equal(p.transmog, '');
  });

  it('dresses a character as a game character, and only as ones the server lists', async () => {
    w = await boot({ resources: ['sb-characters'], core: on });
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    const seen: (string | null)[] = [];
    w.sb.on('player:npcLookChanged', (_p, id) => { seen.push(id); });
    assert.deepEqual(w.sb.npcLooks.list().map((c) => c.label), ['Eleazar Fig', 'Gerbold Ollivander', 'Goblin Banker']);
    assert.deepEqual(player.npcLook.set('Voldemort'), { ok: false, reason: "This server doesn't offer that look." });
    assert.deepEqual(player.npcLook.set('EleazarFig'), { ok: true });
    assert.equal(p.transmog, 'EleazarFig');
    assert.equal(player.npcLook.get(), 'EleazarFig');
    assert.deepEqual(player.npcLook.clear(), { ok: true });
    assert.equal(p.transmog, '');
    assert.equal(player.npcLook.get(), null);
    assert.deepEqual(seen, ['EleazarFig', null]);
  });

  it('comes back after the game redraws them and when they next play', async () => {
    w = await boot({ resources: ['sb-characters'], core: on });
    const p = await playable(w);
    const id = w.sb.getPlayer(1)!.citizenId;
    w.sb.getPlayer(1)!.npcLook.set('GerboldOllivander');
    // A barber: the new look takes the disguise off, and it goes straight back on.
    const player = w.sb.getPlayer(1)!;
    player.appearance.set({ ...player.appearance.get()!, presets: { hairStyle: 'HairFemale040' } });
    assert.equal(p.transmog, 'GerboldOllivander');
    // Changing clothes does the same in the game.
    p.transmog = '';
    await w.host.changeLook(1, { ...p.look, gear: ['GA_Outfit_003'] });
    assert.equal(p.transmog, 'GerboldOllivander');
    await w.sb.characters.logout(1);
    p.transmog = '';
    await w.sb.characters.select(1, id);
    assert.equal(p.transmog, 'GerboldOllivander');
  });

  it('leaves a disguise from another resource alone mid-play, and takes a stale one off on load', async () => {
    w = await boot({ resources: ['sb-characters'], core: on });
    const p = await playable(w);
    const id = w.sb.getPlayer(1)!.citizenId;
    p.transmog = 'PolyjuiceSomeone';
    await w.host.changeLook(1, { ...p.look, gear: ['GA_Outfit_003'] });
    assert.equal(p.transmog, 'PolyjuiceSomeone');
    await w.sb.characters.logout(1);
    await w.sb.characters.select(1, id);
    assert.equal(p.transmog, '');
  });

  it('lets players pick in the creator only what the owner opened to everyone', async () => {
    w = await boot({ resources: ['sb-characters'], core: on });
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.deepEqual(p.pushed('characters').at(-1).options.npcLooks, [{ id: 'GoblinBanker', label: 'Goblin Banker' }]);
    assert.equal(w.sb.npcLooks.preview(1, 'EleazarFig'), false, 'staff-only looks are not for the creator');
    assert.equal(w.sb.npcLooks.preview(1, 'GoblinBanker'), true);
    assert.equal(p.transmog, 'GoblinBanker');
    const refused = await w.sb.characters.create(1, { firstName: 'Ada', lastName: 'Pennyfeather', npcLook: 'EleazarFig' });
    assert.deepEqual(refused, { ok: false, reason: "This server doesn't offer that look." });
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-characters:create', input: { firstName: 'Griphook', lastName: 'Pennyfeather', npcLook: 'GoblinBanker' } });
    const id = p.pushed('characters').at(-1).characters[0].citizenId as string;
    p.transmog = '';
    await w.sb.characters.select(1, id);
    assert.equal(p.transmog, 'GoblinBanker');
    assert.equal(w.sb.npcLooks.preview(1, ''), false, 'no previews once a character is in play');
  });
});
