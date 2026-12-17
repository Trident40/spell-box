import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getBillboards } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { cleanContent, decodeHash, directImageLink, encodeHash, toTexture, BOARDS_PAGE } from '../resources/sb-billboards/shared/content.js';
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
    assert.match((await call(1, 'sb-billboards:modelRemove', { name: 'painting' })).reason, /Take it down first/);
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
