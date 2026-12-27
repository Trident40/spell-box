import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getBillboards } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { cleanContent, decodeHash, directImageLink, encodeHash, linkAdvice, linkAdviceNames, ratioLabel, shapeFor, toTexture, BOARDS_PAGE } from '../resources/sb-billboards/shared/content.js';
import { pickDrawn } from '../resources/sb-billboards/shared/stream.js';
import { aim, centreOf, checkModel, DEFAULT_AIM, modelFromBounds, poseFor, type BoardModel } from '../resources/sb-billboards/shared/placement.js';
import { billboardsSchema } from '../resources/sb-billboards/server/config.js';
import type { BillboardWorld } from '../resources/sb-billboards/server/register.js';

const SIGN: BoardModel = {
  label: 'Shop sign', mesh: '/Game/Props/SM_Sign.SM_Sign', slot: 0, parameter: 'Diffuse Map',
  size: { width: 200, height: 100, depth: 10 }, pivotUp: 0, faceYaw: 90,
};

describe('billboard content', () => {
  it('takes server images, designs, picture links and web pages, and says why when it will not', () => {
    assert.deepEqual(cleanContent({ kind: 'image', file: 'poster.png' }, { allowUrls: true, images: ['poster.png'] }), { ok: true, content: { kind: 'image', file: 'poster.png' } });
    assert.equal(cleanContent({ kind: 'image', file: '../secret.png' }, { allowUrls: true }).ok, false);
    assert.equal(cleanContent({ kind: 'image', file: 'missing.png' }, { allowUrls: true, images: [] }).ok, false);
    assert.equal(cleanContent({ kind: 'image', file: 'anim.gif' }, { allowUrls: true }).ok, false);

    const t = cleanContent({ kind: 'template', template: 'notice', fields: { title: 'Hi', nonsense: 'x' } }, { allowUrls: false });
    assert.ok(t.ok && t.content.kind === 'template');
    assert.deepEqual(t.ok && t.content.kind === 'template' && t.content.fields, { title: 'Hi' });
    assert.equal(cleanContent({ kind: 'template', template: 'wanted', fields: { picture: 'http://x.com/a.png' } }, { allowUrls: true }).ok, false);

    assert.equal(cleanContent({ kind: 'url', url: 'https://example.com' }, { allowUrls: false }).ok, false);
    assert.equal(cleanContent({ kind: 'url', url: 'javascript:alert(1)' }, { allowUrls: true }).ok, false);
    assert.equal(cleanContent({ kind: 'url', url: 'https://example.com/board' }, { allowUrls: true }).ok, true);
  });

  it('turns Imgur page and gifv links into the picture itself', () => {
    assert.equal(directImageLink('https://imgur.com/AbC123x'), 'https://i.imgur.com/AbC123x.png');
    assert.equal(directImageLink('https://i.imgur.com/AbC123x.gifv'), 'https://i.imgur.com/AbC123x.mp4');
    assert.equal(directImageLink('https://i.imgur.com/AbC123x.gif'), 'https://i.imgur.com/AbC123x.gif');
    const ok = cleanContent({ kind: 'link', url: 'https://imgur.com/AbC123x' }, { allowUrls: false });
    assert.ok(ok.ok && ok.content.kind === 'link' && ok.content.url === 'https://i.imgur.com/AbC123x.png');
    assert.match((cleanContent({ kind: 'link', url: 'https://imgur.com/a/AbC123x' }, { allowUrls: true }) as { reason: string }).reason, /album/);
    assert.equal(cleanContent({ kind: 'link', url: 'https://i.imgur.com/x.gif' }, { allowUrls: true, allowImageLinks: false }).ok, false);
  });

  it('packs a design into the board page address and back, accents and all', () => {
    const data = { t: 'notice', f: { title: 'Café Ollivander’s — 10% off' } };
    assert.deepEqual(decodeHash(encodeHash(data)), data);
    const tex = toTexture({ kind: 'template', template: 'housecup', fields: {} }, { houses: { Gryffindor: 10 } });
    assert.ok('web' in tex && tex.web.url.startsWith(`${BOARDS_PAGE}#`));
    assert.deepEqual((decodeHash(('web' in tex ? tex.web.url : '').split('#')[1]!) as { h: unknown }).h, { Gryffindor: 10 });
    assert.deepEqual(toTexture({ kind: 'image', file: 'a.png' }), { image: 'images/a.png' });
    // A design carries the reader's language so the board's own words can follow it; English stays as it was.
    const en = toTexture({ kind: 'template', template: 'wanted', fields: { name: 'A' } }, {}, 'en') as { web: { url: string } };
    const de = toTexture({ kind: 'template', template: 'wanted', fields: { name: 'A' } }, {}, 'de') as { web: { url: string } };
    assert.deepEqual(en, toTexture({ kind: 'template', template: 'wanted', fields: { name: 'A' } }, {}));
    assert.notEqual(de.web.url, en.web.url);
    assert.equal((decodeHash(de.web.url.split('#')[1]!) as { l?: string }).l, 'de');
  });
});

describe('billboard placement', () => {
  const camera = { origin: { x: 0, y: 0, z: 200 }, dir: { x: 1, y: 0, z: 0 }, yaw: 0 };

  it('sits flat on a wall, facing out of it', () => {
    const a = aim(SIGN, { ...camera, hit: { point: { x: 500, y: 0, z: 200 }, normal: { x: -1, y: 0, z: 0 } } }, DEFAULT_AIM);
    assert.equal(a.surface, 'wall');
    assert.equal(Math.abs(a.facing), 180);
    assert.ok(a.centre.x < 500 && a.centre.x > 490, 'pushed out of the wall by half its depth');
  });

  it('stands on the floor facing you, hangs from a ceiling, and floats when there is nothing', () => {
    const floor = aim(SIGN, { ...camera, hit: { point: { x: 300, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } } }, { ...DEFAULT_AIM, scale: 2 });
    assert.equal(floor.surface, 'floor');
    assert.equal(floor.centre.z, 100, 'half of a 200 cm tall board above the floor');
    assert.equal(Math.abs(floor.facing), 180);
    const ceiling = aim(SIGN, { ...camera, hit: { point: { x: 300, y: 0, z: 400 }, normal: { x: 0, y: 0, z: -1 } } }, DEFAULT_AIM);
    assert.equal(ceiling.surface, 'ceiling');
    assert.equal(ceiling.centre.z, 350);
    const air = aim(SIGN, { ...camera, hit: null }, { ...DEFAULT_AIM, spin: 15 });
    assert.equal(air.surface, 'free');
    assert.deepEqual(air.centre, { x: 400, y: 0, z: 200 });
    assert.equal(air.facing, -165);
  });

  it('works out where the mesh goes from where the picture goes, and back', () => {
    const pose = poseFor(SIGN, 1.5, { x: 10, y: 20, z: 300 }, 45);
    assert.deepEqual(pose, { x: 10, y: 20, z: 225, yaw: -45 });
    assert.deepEqual(centreOf(SIGN, 1.5, pose), { centre: { x: 10, y: 20, z: 300 }, facing: 45 });
  });

  it('guesses a model from a mesh picked in the world', () => {
    const m = modelFromBounds('Sign', '/Game/A/SM_A.SM_A', { center: { x: 0, y: 0, z: 150 }, extent: { x: 3, y: 60, z: 40 } }, { x: 0, y: 0, z: 110 });
    assert.deepEqual(m.size, { width: 120, height: 80, depth: 6 });
    assert.equal(m.pivotUp, 0);
    assert.equal(m.faceYaw, 0);
    assert.equal(checkModel(m).ok, true);
    assert.equal(checkModel({ ...m, mesh: 'not a path' }).ok, false);
  });

  it('refuses a broken model in the config', () => {
    assert.equal(billboardsSchema.safeParse({ models: { 'Bad Name': SIGN } }).success, false);
    assert.equal(billboardsSchema.safeParse({ models: { sign: { ...SIGN, size: { width: 0, height: 1 } } } }).success, false);
    assert.equal(billboardsSchema.safeParse({ models: { sign: SIGN } }).success, true);
  });
});

describe('sb-billboards', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  function fakeWorld() {
    const spawned = new Map<string, { mesh: string; pose: unknown; scale: number; onlyFor?: number; id: number }>();
    let next = 100;
    const world: BillboardWorld = {
      spawn: (key, model, pose, scale, opts) => { const id = ++next; spawned.set(key, { mesh: model.mesh, pose, scale, ...(opts.onlyFor !== undefined ? { onlyFor: opts.onlyFor } : {}), id }); return id; },
      destroy: (key) => { spawned.delete(key); },
      where: () => ({ area: 'Overland', x: 0, y: 0, z: 0 }),
      name: (s) => `staff${s}`,
      images: () => ['welcome.png'],
    };
    return { world, spawned };
  }

  let cbId = 1;
  const call = async (player: number, name: string, input: unknown) => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name, input });
    await flush();
    const c = w.host.players.get(player)!;
    const reply = c.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return reply.ok ? reply.result : { ok: false, reason: reply.error };
  };

  const start = async (config: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) => {
    const fake = fakeWorld();
    w = await boot({ resources: ['sb-characters', 'sb-billboards'], billboards: { houseCupSeconds: 0, models: { sign: SIGN }, ...config }, billboardWorld: fake.world, ...extra });
    const staff = await playable(w, 1, 'acc-owner');
    const player = await playable(w, 2, 'acc-2');
    return { ...fake, staff, player };
  };

  const notice = { kind: 'template', template: 'notice', fields: { title: 'Duelling Club' } };

  it('keeps the tool to staff', async () => {
    await start();
    const r = await call(2, 'sb-billboards:open', {});
    assert.equal(r.ok, false);
    const ok = await call(1, 'sb-billboards:open', {});
    assert.equal(ok.models[0].name, 'sign');
    assert.deepEqual(ok.images, ['welcome.png']);
  });

  it('puts a board up for everyone, saves it, moves it and takes it down', async () => {
    const { spawned, player } = await start();
    const placed = await call(1, 'sb-billboards:place', { model: 'sign', centre: { x: 100, y: 0, z: 300 }, facing: 90, scale: 1, content: notice, label: 'Club' });
    assert.deepEqual(placed, { ok: true, id: 'b1' });
    assert.equal(spawned.get('sb-billboards:b1')?.mesh, SIGN.mesh);
    const set = player.pushed('sb-billboards:set').at(-1);
    assert.equal(set.board.parameter, 'Diffuse Map');
    assert.equal(set.board.entity, spawned.get('sb-billboards:b1')!.id);
    const row = await w.core.db.selectFrom('sb_billboards' as never).selectAll().executeTakeFirstOrThrow() as Record<string, unknown>;
    assert.equal(row.label, 'Club');

    const before = spawned.get('sb-billboards:b1')!.id;
    assert.deepEqual(await call(1, 'sb-billboards:place', { id: 'b1', centre: { x: 500, y: 0, z: 300 }, facing: 0 }), { ok: true });
    assert.notEqual(spawned.get('sb-billboards:b1')!.id, before);
    assert.equal(getBillboards()!.get('b1')!.centre.x, 500);

    assert.deepEqual(await call(1, 'sb-billboards:edit', { id: 'b1', content: { kind: 'link', url: 'https://imgur.com/Zz9Yy8' } }), { ok: true });
    assert.equal(getBillboards()!.get('b1')!.content.kind, 'link');

    assert.deepEqual(await call(1, 'sb-billboards:remove', { id: 'b1' }), { ok: true });
    assert.equal(spawned.has('sb-billboards:b1'), false);
    assert.equal(player.pushed('sb-billboards:remove').at(-1).id, 'b1');
  });

  it('sends a player every board when they load in', async () => {
    await start();
    await call(1, 'sb-billboards:place', { model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice });
    const late = await playable(w, 3, 'acc-3');
    const all = late.pushed('sb-billboards:all').at(-1);
    assert.equal(all.boards.length, 1);
    assert.equal(all.webRange, 3000);
  });

  it('shows the ghost mesh only to the staff member placing', async () => {
    const { spawned } = await start();
    const r = await call(1, 'sb-billboards:ghost', { model: 'sign', centre: { x: 0, y: 0, z: 100 }, facing: 0, scale: 1 });
    assert.ok(r.entity > 0);
    assert.equal(spawned.get('sb-billboards:ghost:1')?.onlyFor, 1);
    await call(1, 'sb-billboards:ghost', { off: true });
    assert.equal(spawned.has('sb-billboards:ghost:1'), false);
  });

  it('saves models picked in game, and refuses to drop one that boards still use', async () => {
    const { spawned } = await start();
    const picked = { ...SIGN, label: 'Painting', mesh: '/Game/Art/SM_Painting.SM_Painting', parameter: 'Diffuse' };
    assert.deepEqual(await call(1, 'sb-billboards:model', { name: 'painting', model: picked }), { ok: true });
    await call(1, 'sb-billboards:place', { model: 'painting', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice });
    assert.equal(spawned.get('sb-billboards:b1')?.mesh, picked.mesh);
    assert.match((await call(1, 'sb-billboards:modelRemove', { name: 'painting' })).reason, /down first/);
    assert.match((await call(1, 'sb-billboards:model', { name: 'sign', model: picked })).reason, /config/);
    // Fixing a model moves its boards with it.
    await call(1, 'sb-billboards:model', { name: 'painting', model: { ...picked, faceYaw: 180 } });
    assert.equal(Math.abs((spawned.get('sb-billboards:b1')!.pose as { yaw: number }).yaw), 180, 'still faces the same way: 0 - 180');
  });

  it('stops at maxBoards and checks content from resources too', async () => {
    await start({ maxBoards: 1 });
    const api = getBillboards()!;
    assert.equal((await api.create({ model: 'nope', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice as never })).ok, false);
    assert.equal((await api.create({ model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: { kind: 'image', file: 'gone.png' } })).ok, false);
    assert.equal((await api.create({ model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice as never })).ok, true);
    assert.match((await api.create({ model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice as never }) as { reason: string }).reason, /limit of 1/);
  });

  it('keeps House Cup boards up to date', async () => {
    let points = { Gryffindor: 10, Hufflepuff: 0, Ravenclaw: 0, Slytherin: 0 };
    const { player } = await start({}, { houseCup: () => points });
    await call(1, 'sb-billboards:place', { model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: { kind: 'template', template: 'housecup', fields: {} } });
    await w.billboards!.refreshLive();
    assert.equal(player.pushed('sb-billboards:live').at(-1).live.houses.Gryffindor, 10);
    const count = player.pushed('sb-billboards:live').length;
    await w.billboards!.refreshLive();
    assert.equal(player.pushed('sb-billboards:live').length, count, 'no push when nothing changed');
    points = { ...points, Slytherin: 50 };
    await w.billboards!.refreshLive();
    assert.equal(player.pushed('sb-billboards:live').at(-1).live.houses.Slytherin, 50);
  });

  it('opens the panel from /billboard for staff only', async () => {
    const { staff, player } = await start();
    await w.host.command(1, '/billboard');
    await w.host.command(2, '/bb');
    await flush();
    assert.equal(staff.pushed('sb-billboards:panel').length, 1);
    assert.equal(player.pushed('sb-billboards:panel').length, 0);
  });
});

describe('billboard streaming and link checks', () => {
  const at = (x: number) => ({ x, y: 0, z: 0 });
  const opts = { imageRange: 1000, webRange: 300, budget: 3, maxLive: 1 };

  it('draws the nearest boards first, within range and budget, and only so many live ones', () => {
    const list = [
      { id: 'far', centre: at(5000), live: false },
      { id: 'img3', centre: at(400), live: false },
      { id: 'web1', centre: at(100), live: true },
      { id: 'web2', centre: at(200), live: true },
      { id: 'img1', centre: at(50), live: false },
      { id: 'img2', centre: at(250), live: false },
    ];
    assert.deepEqual(pickDrawn(list, at(0), new Set(), opts), ['img1', 'web1', 'img2'], 'web2 is over maxLive, img3 is over budget, far is out of range');
    assert.deepEqual(pickDrawn(list, null, new Set(['img3']), opts), ['img3'], 'no position yet: keep what is drawn');
  });

  it('keeps a drawn board a little past its range so it does not flicker at the edge', () => {
    const list = [{ id: 'a', centre: at(1050), live: false }];
    assert.deepEqual(pickDrawn(list, at(0), new Set(), opts), []);
    assert.deepEqual(pickDrawn(list, at(0), new Set(['a']), opts), ['a']);
  });

  it('warns about links that expire or are pages around the picture, and guesses the shape', () => {
    assert.match(linkAdvice('https://cdn.discordapp.com/attachments/1/2/a.png?ex=abc&is=def')[0]!, /Discord/);
    assert.match(linkAdvice('https://www.google.com/imgres?imgurl=x')[0]!, /Google/);
    assert.deepEqual(linkAdvice('https://i.imgur.com/AbC123.png'), []);
    assert.deepEqual(linkAdviceNames('https://cdn.discordapp.com/attachments/1/2/a.png?ex=abc&is=def'), ['discord'], 'names the panel can translate');
    assert.deepEqual(linkAdviceNames('https://i.imgur.com/AbC123.png'), []);
    assert.deepEqual(linkAdvice('https://imgur.com/AbC123x'), [], 'Imgur page links become the picture');
    assert.equal(shapeFor(1200, 600).name, 'landscape');
    assert.equal(shapeFor(1920, 1080).name, 'wide');
    assert.equal(shapeFor(600, 800).name, 'portrait');
    assert.equal(ratioLabel(1600, 1200), '4:3');
    assert.equal(ratioLabel(1000, 333), '3:1');
  });
});

describe('sb-billboards workflow', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  let cbId = 1000;
  const call = async (player: number, name: string, input: unknown) => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name, input });
    await flush();
    const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    return reply.ok ? reply.result : { ok: false, reason: reply.error };
  };

  /** A fake game that can also slide meshes about, like the real one. */
  const start = async (config: Record<string, unknown> = {}) => {
    const spawned = new Map<string, { mesh: string; pose: { x: number; y: number; z: number; yaw: number }; scale: number; id: number }>();
    const counts = { spawn: 0, move: 0 };
    let next = 500;
    const world: BillboardWorld = {
      spawn: (key, model, pose, scale) => { counts.spawn++; const id = ++next; spawned.set(key, { mesh: model.mesh, pose, scale, id }); return id; },
      destroy: (key) => { spawned.delete(key); },
      // Like the real one: a slide or resize moves the mesh, a turn asks for a respawn.
      move: (key, pose, scale) => { const s = spawned.get(key); if (!s || Math.abs(s.pose.yaw - pose.yaw) > 0.01) return false; counts.move++; s.pose = pose; s.scale = scale; return true; },
      where: () => ({ area: 'Overland', x: 0, y: 0, z: 0 }),
      name: (s) => `staff${s}`,
      images: () => ['welcome.png'],
    };
    w = await boot({ resources: ['sb-characters', 'sb-billboards'], billboards: { houseCupSeconds: 0, models: { sign: SIGN }, ...config }, billboardWorld: world });
    const staff = await playable(w, 1, 'acc-owner');
    const player = await playable(w, 2, 'acc-2');
    return { spawned, counts, staff, player };
  };
  const notice = { kind: 'template', template: 'notice', fields: { title: 'Duelling Club' } };
  const place = (extra: Record<string, unknown> = {}) => call(1, 'sb-billboards:place', { model: 'sign', centre: { x: 100, y: 0, z: 300 }, facing: 90, scale: 1, content: notice, label: 'Club', ...extra });

  it('undoes putting up, changing, moving and taking down, newest first', async () => {
    const { spawned } = await start();
    assert.deepEqual(await place(), { ok: true, id: 'b1' });
    assert.equal((await call(1, 'sb-billboards:open', {})).undo, 'put up "Club"');
    await call(1, 'sb-billboards:edit', { id: 'b1', label: 'Charms Club', content: { kind: 'link', url: 'https://i.imgur.com/AbC123.png' } });
    await call(1, 'sb-billboards:place', { id: 'b1', centre: { x: 900, y: 0, z: 300 }, facing: 0 });
    await call(1, 'sb-billboards:remove', { id: 'b1' });
    assert.equal(spawned.has('sb-billboards:b1'), false);

    const api = getBillboards()!;
    let r = await call(1, 'sb-billboards:undo', {});
    assert.equal(r.ok, true);
    assert.match(r.message, /took down "Charms Club"/);
    assert.equal(api.get('b1')!.centre.x, 900, 'back up where it was, same id');
    assert.ok(spawned.has('sb-billboards:b1'));
    const row = await w.core.db.selectFrom('sb_billboards' as never).selectAll().executeTakeFirstOrThrow() as Record<string, unknown>;
    assert.equal(row.id, 'b1');

    r = await call(1, 'sb-billboards:undo', {});
    assert.match(r.message, /moved/);
    assert.equal(api.get('b1')!.centre.x, 100);
    r = await call(1, 'sb-billboards:undo', {});
    assert.equal(api.get('b1')!.label, 'Club');
    assert.equal(api.get('b1')!.content.kind, 'template');
    r = await call(1, 'sb-billboards:undo', {});
    assert.match(r.message, /put up "Club"/);
    assert.equal(api.get('b1'), undefined);
    assert.equal(r.undo, null);
    assert.match((await call(1, 'sb-billboards:undo', {})).reason, /Nothing to undo/);
    assert.equal((await call(2, 'sb-billboards:undo', {})).ok, false, 'staff only');
  });

  it("keeps each staff member's undo to their own changes, and none for resources", async () => {
    await start();
    await getBillboards()!.create({ model: 'sign', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice as never });
    assert.equal((await call(1, 'sb-billboards:open', {})).undo, null);
  });

  it('turns and raises a board from the panel without picking it up', async () => {
    const { spawned, counts } = await start();
    await place();
    const api = getBillboards()!;
    const entity = spawned.get('sb-billboards:b1')!.id;
    assert.deepEqual(await call(1, 'sb-billboards:edit', { id: 'b1', lift: 10 }), { ok: true });
    assert.equal(api.get('b1')!.centre.z, 310);
    assert.equal(spawned.get('sb-billboards:b1')!.id, entity, 'slid, not respawned');
    assert.equal(counts.move, 1);
    const spawns = counts.spawn;
    await call(1, 'sb-billboards:edit', { id: 'b1', turn: 15 });
    assert.equal(api.get('b1')!.facing, 105);
    assert.equal(counts.spawn, spawns + 1, 'a turn respawns the mesh so the facing stays exact');
    assert.equal(counts.move, 1);
    assert.notEqual(spawned.get('sb-billboards:b1')!.id, entity);
    assert.equal(api.get('b1')!.entity, spawned.get('sb-billboards:b1')!.id, 'everyone is told the new mesh');
    await call(1, 'sb-billboards:edit', { id: 'b1', turn: 180 });
    assert.equal(api.get('b1')!.facing, -75);
  });

  it('picks a board up and hangs it elsewhere without sending its content again', async () => {
    // The tool sends only where the board goes: what it shows is not sent, so it is not judged again.
    const again = await start();
    await place({ content: { kind: 'link', url: 'https://i.imgur.com/AbC123.png' } });
    const api = getBillboards()!;
    const entity = again.spawned.get('sb-billboards:b1')!.id;

    // Same facing: the mesh slides.
    assert.deepEqual(await call(1, 'sb-billboards:place', { id: 'b1', centre: { x: 400, y: 50, z: 320 }, facing: 90, scale: 1 }), { ok: true });
    assert.equal(api.get('b1')!.centre.x, 400);
    assert.equal(again.spawned.get('sb-billboards:b1')!.id, entity);
    assert.equal(again.counts.move, 1);
    assert.equal(api.get('b1')!.content.kind, 'link', 'what it shows is untouched');
    assert.equal(api.get('b1')!.label, 'Club');

    // New facing and size: respawned, and the new mesh is the one players are told about.
    await call(1, 'sb-billboards:place', { id: 'b1', centre: { x: 400, y: 50, z: 320 }, facing: 0, scale: 2 });
    assert.equal(api.get('b1')!.facing, 0);
    assert.equal(api.get('b1')!.scale, 2);
    assert.notEqual(again.spawned.get('sb-billboards:b1')!.id, entity);
    assert.equal(api.get('b1')!.entity, again.spawned.get('sb-billboards:b1')!.id);
    assert.equal((await call(1, 'sb-billboards:open', {})).undo, 'moved "Club"');

    // A board that is gone can't be moved, and the answer says so in the staff member's language.
    const gone = await call(1, 'sb-billboards:place', { id: 'b9', centre: { x: 0, y: 0, z: 0 }, facing: 0, scale: 1 });
    assert.equal(gone.ok, false);
    assert.equal(gone.key, 'billboards.e.noBoard');
  });

  it('answers refusals with a key and the words in the staff language', async () => {
    await start({ allowImageLinks: false });
    const r = await place({ content: { kind: 'link', url: 'https://i.imgur.com/AbC123.png' } });
    assert.equal(r.ok, false);
    assert.equal(r.key, 'billboards.e.linksOff');
    assert.match(r.reason, /allowImageLinks/);
    const m = await call(1, 'sb-billboards:model', { name: 'oak', model: { mesh: 'nope' } });
    assert.equal(m.key, 'billboards.e.modelField');
    assert.deepEqual(m.vars, { field: 'mesh' });
  });

  it("slides the ghost about instead of spawning a new one every time", async () => {
    const { counts } = await start();
    const a = await call(1, 'sb-billboards:ghost', { model: 'sign', centre: { x: 0, y: 0, z: 100 }, facing: 0, scale: 1 });
    const b = await call(1, 'sb-billboards:ghost', { model: 'sign', centre: { x: 50, y: 0, z: 100 }, facing: 0, scale: 1 });
    assert.equal(a.entity, b.entity);
    assert.equal(counts.spawn, 1);
    assert.equal(counts.move, 1);
  });

  it('sends the board list once per load, and only changes after that', async () => {
    const { player } = await start();
    await place();
    const late = await playable(w, 3, 'acc-3');
    assert.equal(late.pushed('sb-billboards:all').length, 1);
    const rev = late.pushed('sb-billboards:all')[0].rev;
    // The game asking with the revision it already has gets nothing new.
    assert.equal(await call(3, 'sb-billboards:all', { rev }), true);
    assert.equal(late.pushed('sb-billboards:all').length, 1);
    await new Promise((r) => setTimeout(r, 1050)); // it's limited to once a second
    await call(3, 'sb-billboards:all', { rev: 0 });
    assert.equal(late.pushed('sb-billboards:all').length, 2);
    assert.equal(late.pushed('sb-billboards:all')[1].budget, 200);

    // A new name alone changes nothing anyone draws: no push.
    const sets = player.pushed('sb-billboards:set').length;
    await call(1, 'sb-billboards:edit', { id: 'b1', label: 'Renamed' });
    assert.equal(player.pushed('sb-billboards:set').length, sets);
    await call(1, 'sb-billboards:edit', { id: 'b1', content: { kind: 'link', url: 'https://i.imgur.com/AbC123.png' } });
    assert.equal(player.pushed('sb-billboards:set').length, sets + 1);
    assert.ok(player.pushed('sb-billboards:set').at(-1).rev > rev);
  });

  it('only respawns boards when a model fix changes the mesh', async () => {
    const { counts } = await start();
    const painting = { ...SIGN, label: 'Painting', mesh: '/Game/Art/SM_Painting.SM_Painting', parameter: 'Diffuse' };
    await call(1, 'sb-billboards:model', { name: 'painting', model: painting });
    await call(1, 'sb-billboards:place', { model: 'painting', centre: { x: 0, y: 0, z: 0 }, facing: 0, content: notice });
    const spawns = counts.spawn;
    await call(1, 'sb-billboards:model', { name: 'painting', model: { ...painting, parameter: 'Diffuse Map', pivotUp: 10 } });
    assert.equal(counts.spawn, spawns, 'same mesh: moved, not respawned');
    await call(1, 'sb-billboards:model', { name: 'painting', model: { ...painting, mesh: '/Game/Art/SM_Other.SM_Other' } });
    assert.equal(counts.spawn, spawns + 1);
  });
});
