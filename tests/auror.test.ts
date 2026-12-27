import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getAuror, type SpellBoxBillboardsApi, type SpellBoxPlayer } from '@spellbox/sdk';
import { ALL, boot, flush, playable, type World } from './harness.js';
import type { AurorWorld } from '../resources/sb-auror/server/register.js';
import { buildDefinitions, ensureBosses } from '../resources/sb-core/server/core/definitions.js';

let w: World;
afterEach(async () => { await w?.stop(); });

type Spot = { x: number; y: number; z: number };

/** A pretend game: where everyone stands, and what sb-auror asked it to do. */
function fakeWorld() {
  const pos = new Map<number, Spot>();
  const did: string[] = [];
  const world: AurorWorld = {
    position: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null),
    area: () => 'Overland',
    hold: (s, owner, at, r) => { did.push(`hold ${s} ${owner} ${Math.round(at.x)} ${r}`); return true; },
    release: (s, owner) => { did.push(`release ${s} ${owner}`); },
    follow: (s, leader) => { did.push(`follow ${s} ${leader}`); return true; },
    stopFollow: (s) => { did.push(`stop ${s}`); },
    teleport: (s, at) => { did.push(`teleport ${s} ${Math.round(at.x)}`); pos.set(s, { ...at }); },
    holster: (s) => { did.push(`holster ${s}`); },
    clip: () => {},
  };
  return { world, did, at: (s: number, x: number) => pos.set(s, { x, y: 0, z: 0 }) };
}

let now = Date.parse('2026-12-17T10:00:00Z');
const start = async (auror: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) => {
  const game = fakeWorld();
  now = Date.parse('2026-12-17T10:00:00Z');
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, auror: { restrain: { castMs: 0 }, ...auror }, aurorWorld: game.world, clock: () => now, resources: [...ALL, 'sb-auror'], ...extra });
  await new Promise((r) => setTimeout(r, 5)); // the 3rd eye options go on once everything is up
  return game;
};
const adult = async (id: number, account: string) => { await playable(w, id, account, 'female mature'); return w.sb.getPlayer(id)!; };
/** Top marks in every N.E.W.T. the Office asks for, then the job, on duty. */
const officer = (p: SpellBoxPlayer, job = 'auror', grade = 1) => {
  p.updateSchool((s) => ({ ...s, newts: { ...s.newts, defence: 'O', charms: 'O', potions: 'O', transfiguration: 'O' } }));
  const r = p.setJob(job, grade);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  p.setDuty(true);
  return p;
};
const auror = () => getAuror()!;

let cbId = 500;
async function call(source: number, name: string, input: unknown = {}) {
  const id = ++cbId;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const reply = w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply.result ?? reply;
}

describe('every workplace has a boss', () => {
  it('gives the top grade the boss menu even when jobs.json forgot', () => {
    const defs = buildDefinitions({
      items: {},
      jobs: {
        unemployed: { label: 'Unemployed', grades: { '0': { label: 'Unemployed', pay: 0 } } },
        bakery: { label: 'Bakery', grades: { '0': { label: 'Baker', pay: 10 }, '1': { label: 'Head Baker', pay: 20 } } },
        shop: { label: 'Shop', grades: { '0': { label: 'Clerk', pay: 10 }, '1': { label: 'Owner', pay: 20, isBoss: true } } },
      },
      gangs: { none: { label: 'None', grades: { '0': { label: 'None' } } }, crew: { label: 'Crew', grades: { '0': { label: 'Lackey' }, '1': { label: 'Boss' } } } },
    } as any);
    assert.deepEqual(ensureBosses(defs, 'unemployed', 'none'), ['job bakery', 'gang crew']);
    assert.equal(defs.jobs.bakery!.grades['1']!.isBoss, true);
    assert.equal(defs.jobs.bakery!.grades['0']!.isBoss, undefined);
    assert.equal(defs.jobs.unemployed!.grades['0']!.isBoss, undefined, 'nobody runs the dole queue');
  });

  it('ships every default job with a boss at the top', async () => {
    await start();
    for (const [name, job] of Object.entries(w.sb.jobs.all())) {
      if (name === w.sb.jobs.default) continue;
      const top = Math.max(...Object.keys(job.grades).map(Number));
      assert.equal(job.grades[String(top)]!.isBoss, true, `${name} has a boss`);
    }
  });
});

describe('sb-auror: powers', () => {
  it('goes by job, grade and duty', async () => {
    await start();
    const a = await adult(1, 'acc-1');
    assert.deepEqual(auror().powers(a), [], 'not law enforcement');
    officer(a, 'auror', 0);
    a.setDuty(false);
    assert.deepEqual(auror().powers(a), [], 'off duty');
    a.setDuty(true);
    assert.ok(auror().can(a, 'restrain'));
    assert.ok(!auror().can(a, 'azkaban'), 'trainees cannot sentence');
    a.setJob('auror', 3);
    a.setDuty(true);
    assert.ok(auror().can(a, 'pardon') && auror().can(a, 'warrant') && auror().can(a, 'azkaban'));
    const patrol = officer(await adult(2, 'acc-2'), 'mlep', 0);
    assert.ok(auror().can(patrol, 'fine'));
    assert.ok(!auror().can(patrol, 'azkaban'), 'the Patrol never sends anyone to Azkaban');
  });
});

describe('sb-auror: Incarcerous and what comes after', () => {
  it('binds, leads, searches, takes the wand and lets go', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    game.at(1, 0); game.at(2, 1000);
    const far = await auror().restrain(s, a);
    assert.equal(far.ok, false, 'out of reach');
    game.at(2, 120);

    assert.ok((await auror().restrain(s, a)).ok);
    assert.ok(auror().isRestrained(s));
    assert.equal(s.metadata.get('restrained'), true, 'the satchel knows');
    assert.ok(game.did.includes('hold 2 sb-auror 120 40'));
    const state = w.host.getPlayer(2)!.pushed('sb-auror:state').at(-1);
    assert.equal(state.restrained, true);
    assert.equal(state.struggle, true);
    assert.equal((await auror().restrain(s, a)).ok, false, 'already bound');

    // A bound player can't hand things over.
    s.items.add('quill', 2);
    const give = await call(2, 'sb-inventory:give', { slot: s.items.list()[0]!.slot, count: 1, to: 1 });
    assert.equal(give.ok, false);

    assert.ok(auror().escort(s, a).ok);
    assert.ok(game.did.includes('follow 2 1'));
    assert.equal(w.host.getPlayer(2)!.pushed('sb-auror:state').at(-1).escorted, true);
    assert.ok(auror().stopEscort(s).ok);

    assert.ok(auror().takeWand(s, a).ok);
    assert.equal(auror().hasWand(s), false);
    assert.ok(game.did.includes('holster 2'));

    assert.ok(auror().release(s, a).ok);
    assert.ok(!auror().isRestrained(s));
    assert.equal(s.metadata.get('restrained'), false);
    assert.equal(auror().hasWand(s), false, 'the wand stays with the Office until it is given back');
    assert.ok(auror().returnWand(s, a).ok);
    assert.ok(auror().hasWand(s));
  });

  it('lets a trainee search and seize contraband only', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-1'), 'auror', 0);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    s.items.add('dark_artefact', 1);
    s.items.add('quill', 3);
    await auror().restrain(s, a);
    const artefact = s.items.list().find((i) => i.name === 'dark_artefact')!;
    const quill = s.items.list().find((i) => i.name === 'quill')!;

    // Pick the quill: not seizable for a trainee.
    let done = w.host.command(1, '/search 2');
    await flush();
    let menu = w.host.getPlayer(1)!.pushed('ui').at(-1);
    await w.host.callClient(1, 'spellbox:uiResult', { id: menu.id, value: String(quill.slot) });
    await done;
    assert.equal(s.items.count('quill'), 3);

    done = w.host.command(1, '/search 2');
    await flush();
    menu = w.host.getPlayer(1)!.pushed('ui').at(-1);
    await w.host.callClient(1, 'spellbox:uiResult', { id: menu.id, value: String(artefact.slot) });
    await done;
    assert.equal(s.items.count('dark_artefact'), 0, 'seized as evidence');
  });

  it('struggles free when luck is with them', async () => {
    const game = await start({ restrain: { castMs: 0, struggleMs: 500 } }, { random: () => 0 });
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    await auror().restrain(s, a);
    await w.host.callClient(2, 'spellbox:cb', { id: 9001, name: 'sb-auror:struggle', input: {} });
    const bar = w.host.getPlayer(2)!.pushed('ui').at(-1);
    assert.equal(bar.kind, 'progress');
    await w.host.callClient(2, 'spellbox:uiResult', { id: bar.id, value: true });
    assert.ok(!auror().isRestrained(s), 'free');
    const again = await call(2, 'sb-auror:struggle');
    assert.equal(again.ok, false);
  });
});

describe('sb-auror: case files, fines and custody', () => {
  it('fines from the purse first, then the vault', async () => {
    await start();
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    s.money.set('purse', coins(10), 'test');
    s.money.set('gringotts', coins(100), 'test');
    const r = await auror().charge({ citizenId: s.citizenId, charges: ['hexing'], outcome: 'fine', by: a });
    assert.ok(r.ok, !r.ok ? r.reason : '');
    assert.equal(r.record.fine, coins(25));
    assert.equal(r.record.finePaid, coins(25));
    assert.equal(s.money.get('purse'), 0);
    assert.equal(s.money.get('gringotts'), coins(85));
    assert.match(r.record.ref, /^C-[A-Z0-9]{6}$/);
    const rec = await auror().record(s.citizenId);
    assert.equal(rec.cases.length, 1);
  });

  it('keeps fines in the treasury when told to, and records what they could not pay', async () => {
    await start({ restrain: { castMs: 0 }, fines: { mode: 'treasury', fromVault: false } });
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    s.money.set('purse', coins(5), 'test');
    const r = await auror().charge({ citizenId: s.citizenId, charges: ['hexing'], outcome: 'fine', by: a });
    assert.ok(r.ok);
    assert.equal(r.record.finePaid, coins(5));
    assert.equal(await auror().treasury(), coins(5));
  });

  it('sends a bound suspect to Azkaban, counts only time in town, and lets them out', async () => {
    const game = await start();
    const head = officer(await adult(1, 'acc-owner'), 'auror', 3);
    const s = await adult(2, 'acc-2');
    game.at(1, 5000);
    await w.host.command(1, '/aurorplace azkaban');
    game.at(1, 9000);
    await w.host.command(1, '/aurorplace release');
    game.at(1, 0); game.at(2, 100);

    const unbound = await auror().charge({ citizenId: s.citizenId, charges: ['assault'], outcome: 'azkaban', by: head });
    assert.equal(unbound.ok, false, 'has to be restrained first');
    await auror().restrain(s, head);
    const harsher = await auror().charge({ citizenId: s.citizenId, charges: ['assault'], outcome: 'azkaban', minutes: 99, by: head });
    assert.ok(harsher.ok);
    assert.equal(harsher.record.minutes, 10, 'an officer cannot go past what the charges carry');
    assert.ok(!auror().isRestrained(s), 'the ropes come off in the cell');
    assert.ok(game.did.includes('teleport 2 5000'));
    assert.ok(game.did.includes(`hold 2 sb-auror:custody 5000 ${1500}`));
    assert.equal(auror().hasWand(s), false, 'no wands in Azkaban');
    assert.equal(auror().custody(s.citizenId)?.secondsLeft, 600);

    await w.auror!.tick();
    now += 60_000 * 0.5;
    await w.auror!.tick();
    assert.equal(auror().custody(s.citizenId)?.secondsLeft, 570);

    // Logged off: the clock stops, and starts again where it was when they come back.
    w.host.leave(2);
    await flush();
    now += 3_600_000;
    await w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, '/play 1');
    await new Promise((r) => setTimeout(r, 5));
    const back = w.sb.getPlayer(2)!;
    assert.equal(auror().custody(back.citizenId)?.secondsLeft, 570, 'time offline does not count');

    now += 571_000;
    await w.auror!.tick(); // first tick back only sets the clock running
    now += 20_000;
    await w.auror!.tick();
    now += 40_000;
    for (let i = 0; i < 12; i++) { now += 50_000; await w.auror!.tick(); }
    assert.equal(auror().custody(back.citizenId), null, 'served');
    assert.ok(game.did.includes('teleport 2 9000'), 'out at the release point');
    assert.equal(auror().hasWand(back), true, 'wand back on the way out');
  });

  it('refuses Azkaban and cells until staff set them up', async () => {
    const game = await start();
    const head = officer(await adult(1, 'acc-1'), 'auror', 3);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    await auror().restrain(s, head);
    const r = await auror().charge({ citizenId: s.citizenId, charges: ['assault'], outcome: 'azkaban', by: head });
    assert.equal(r.ok, false);
    const c = await auror().charge({ citizenId: s.citizenId, charges: ['hexing'], outcome: 'cell', by: head });
    assert.equal(c.ok, false);
    assert.equal((await auror().record(s.citizenId)).cases.length, 0, 'nothing filed when it could not be carried out');
  });

  it('puts people in the emptiest holding cell', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-owner'), 'auror', 1);
    game.at(1, 2000);
    await w.host.command(1, '/aurorplace cell cell-1 Cell one');
    game.at(1, 3000);
    await w.host.command(1, '/aurorplace cell cell-2 Cell two');
    game.at(1, 0);
    for (const id of [2, 3]) {
      const s = await adult(id, `acc-${id}`);
      game.at(id, 100);
      await auror().restrain(s, a);
      const r = await auror().charge({ citizenId: s.citizenId, charges: ['disturbance'], outcome: 'cell', by: a });
      assert.ok(r.ok, !r.ok ? r.reason : '');
      assert.equal(r.record.minutes, 5, 'the default cell time');
    }
    assert.equal(auror().custody(w.sb.getPlayer(2)!.citizenId)?.place, 'cell-1');
    assert.equal(auror().custody(w.sb.getPlayer(3)!.citizenId)?.place, 'cell-2');
    assert.equal((await auror().prisoners()).length, 2);
  });
});

describe('sb-auror: warrants and the wanted posters', () => {
  it('issues, posts, and serves a warrant', async () => {
    const game = await start();
    const senior = officer(await adult(1, 'acc-1'), 'auror', 2);
    const s = await adult(2, 'acc-2');
    const updates: { id: string; content: any }[] = [];
    const boards: SpellBoxBillboardsApi = {
      list: () => [{ id: 'b1', model: 'm', label: 'Wanted board, Hogsmeade', area: 'Overland', centre: { x: 0, y: 0, z: 0 }, facing: 0, scale: 1, content: { kind: 'image', file: 'x.png' }, entity: 0 },
        { id: 'b2', model: 'm', label: 'Shop sign', area: 'Overland', centre: { x: 0, y: 0, z: 0 }, facing: 0, scale: 1, content: { kind: 'image', file: 'x.png' }, entity: 0 }],
      get: () => undefined,
      create: async () => ({ ok: false, reason: 'no' }),
      update: async (id, ch) => { updates.push({ id, content: ch.content }); return { ok: true }; },
      move: async () => ({ ok: true }), remove: async () => true, models: () => ({}),
    };
    w.exports['sb-billboards'] = { billboards: boards };

    const trainee = officer(await adult(3, 'acc-3'), 'auror', 0);
    assert.equal((await auror().warrant({ citizenId: s.citizenId, charges: ['theft'], by: trainee })).ok, false, 'trainees cannot issue warrants');
    const r = await auror().warrant({ citizenId: s.citizenId, charges: ['theft', 'resisting'], reason: 'Last seen near Gladrags', reward: coins(50), by: senior });
    assert.ok(r.ok, !r.ok ? r.reason : '');
    await w.auror!.paintBoards();
    const poster = updates.filter((u) => u.id === 'b1').at(-1)!;
    assert.equal(poster.content.template, 'wanted');
    assert.equal(poster.content.fields.name, 'Ada Pennyfeather');
    assert.match(poster.content.fields.crime, /Theft · Resisting arrest · Last seen near Gladrags/);
    assert.ok(!updates.some((u) => u.id === 'b2'), 'only boards named wanted');
    assert.equal((await auror().warrant({ citizenId: s.citizenId, charges: ['theft'], by: senior })).ok, false, 'one warrant at a time');

    // Brought in: the warrant is served and the boards go back to "nobody is wanted".
    game.at(2, 100);
    await auror().charge({ citizenId: s.citizenId, charges: ['theft'], outcome: 'fine', by: senior });
    assert.equal((await auror().wanted()).length, 0);
    await w.auror!.paintBoards();
    assert.equal(updates.filter((u) => u.id === 'b1').at(-1)!.content.template, 'notice');
    const rec = await auror().record(s.citizenId);
    assert.equal(rec.warrants[0]!.closedReason, 'served');
  });
});

describe('sb-auror: the office and the 3rd eye', () => {
  it('opens the office for officers on duty only', async () => {
    await start();
    await adult(1, 'acc-1');
    const closed = await call(1, 'sb-auror:office');
    assert.equal(closed.ok, false);
    officer(w.sb.getPlayer(1)!, 'auror', 2);
    await adult(2, 'acc-2');
    const open = await call(1, 'sb-auror:office');
    assert.equal(open.ok, true);
    assert.equal(open.state.people.length, 1);
    assert.ok(open.state.charges.some((c: { id: string }) => c.id === 'unforgivable'));
    const filed = await call(1, 'sb-auror:charge', { citizenId: w.sb.getPlayer(2)!.citizenId, charges: ['disturbance'], outcome: 'caution' });
    assert.equal(filed.ok, true);
    assert.equal(filed.state.recent.length, 1);
  });

  it('puts officer options on the 3rd eye', async () => {
    await start();
    const list = w.eye!.api.list().find((r) => r.id === 'sb-auror:officer');
    assert.ok(list, 'registered');
    assert.ok(list!.options.includes('restrain') && list!.options.includes('caseFile'));
  });

  it('logs arrests in the staff activity log', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    await auror().restrain(s, a);
    const line = w.admin!.admin.activity(5).find((x) => x.action === 'incarcerous');
    assert.ok(line);
    assert.equal(line!.target, 'Ada Pennyfeather');
  });
});

describe('sb-auror: records, search and the offline edge cases', () => {
  it('adds up the whole record, and finds people on file by name or reference', async () => {
    await start();
    const a = officer(await adult(1, 'acc-1'), 'auror', 2);
    const s = await adult(2, 'acc-2');
    s.money.set('purse', coins(1000), 'test');
    const first = await auror().charge({ citizenId: s.citizenId, charges: ['hexing'], outcome: 'fine', by: a });
    assert.ok(first.ok);
    await auror().charge({ citizenId: s.citizenId, charges: ['disturbance'], outcome: 'caution', by: a });
    const totals = await w.auror!.store.totals(s.citizenId);
    assert.deepEqual(totals, { cases: 2, pardoned: 0, azkaban: 0, fined: coins(25), paid: coins(25), owed: 0 });

    const byName = await call(1, 'sb-auror:search', { query: 'penny' });
    assert.ok(byName.ok);
    assert.equal(byName.hits.length, 1);
    assert.equal(byName.hits[0].citizenId, s.citizenId);
    assert.equal(byName.hits[0].cases, 2);
    assert.equal(byName.hits[0].online, true);
    const byRef = await call(1, 'sb-auror:search', { query: first.ok ? first.record.ref.toLowerCase() : '' });
    assert.equal(byRef.hits[0]?.citizenId, s.citizenId, 'a case reference finds its suspect');
    const looked = await call(1, 'sb-auror:lookup', { query: first.ok ? first.record.ref : '' });
    assert.equal(looked.citizenId, s.citizenId);
    assert.equal((await call(1, 'sb-auror:search', { query: 'nobody-like-this' })).hits.length, 0);

    const rec = await call(1, 'sb-auror:record', { citizenId: s.citizenId });
    assert.equal(rec.totals.cases, 2);
    assert.equal(rec.online, true);

    const patrol = officer(await adult(3, 'acc-3'), 'mlep', 0);
    patrol.setJob('unemployed', 0);
    assert.equal((await call(3, 'sb-auror:search', { query: 'penny' })).ok, false, 'only officers search the files');
  });

  it('keeps the wanted list right as warrants come and go', async () => {
    await start();
    const senior = officer(await adult(1, 'acc-1'), 'auror', 2);
    const s = await adult(2, 'acc-2');
    assert.equal((await auror().wanted()).length, 0);
    const r = await auror().warrant({ citizenId: s.citizenId, charges: ['theft'], by: senior });
    assert.ok(r.ok);
    assert.equal((await auror().wanted()).length, 1);
    assert.ok((await auror().closeWarrant(r.ok ? r.warrant.ref : '', 'mistake', senior)).ok);
    assert.equal((await auror().wanted()).length, 0, 'closed warrants drop off at once');
    assert.ok((await auror().warrant({ citizenId: s.citizenId, charges: ['theft'], by: senior })).ok, 'and a new one can go out');
    const listed = await auror().wanted();
    listed[0]!.charges.push('tampered');
    assert.deepEqual((await auror().wanted())[0]!.charges, ['theft'], 'callers get their own copy');
  });

  it('splits a fine across purse and vault for someone who is away', async () => {
    await start();
    const a = officer(await adult(1, 'acc-1'));
    const s = await adult(2, 'acc-2');
    s.money.set('purse', coins(10), 'test');
    s.money.set('gringotts', coins(10), 'test');
    const cid = s.citizenId;
    w.host.leave(2);
    await flush();
    const r = await auror().charge({ citizenId: cid, charges: ['hexing'], outcome: 'fine', by: a });
    assert.ok(r.ok, !r.ok ? r.reason : '');
    assert.equal(r.record.fine, coins(25));
    assert.equal(r.record.finePaid, coins(20), 'everything they had, the rest owed');
    assert.equal((await w.auror!.store.totals(cid)).owed, coins(5));
    const locked = await auror().charge({ citizenId: cid, charges: ['assault'], outcome: 'azkaban', by: a });
    assert.equal(locked.ok, false, 'nobody is locked up in their absence');
  });

  it('lets someone out while they are away, and sorts them out when they come back', async () => {
    const game = await start();
    const head = officer(await adult(1, 'acc-owner'), 'auror', 3);
    const s = await adult(2, 'acc-2');
    game.at(1, 5000);
    await w.host.command(1, '/aurorplace azkaban');
    game.at(1, 9000);
    await w.host.command(1, '/aurorplace release');
    game.at(1, 0); game.at(2, 100);
    await auror().restrain(s, head);
    assert.ok((await auror().charge({ citizenId: s.citizenId, charges: ['assault'], outcome: 'azkaban', by: head })).ok);
    const cid = s.citizenId;
    w.host.leave(2);
    await flush();
    assert.ok((await auror().free(cid, head)).ok);
    assert.equal((await auror().prisoners()).length, 0);

    game.did.length = 0;
    await w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, '/play 1');
    await new Promise((r) => setTimeout(r, 5));
    const back = w.sb.getPlayer(2)!;
    assert.equal(auror().custody(back.citizenId), null);
    assert.ok(game.did.includes('teleport 2 9000'), 'walked out to the release point');
    assert.equal(auror().hasWand(back), true, 'wand handed back');
    assert.match(w.host.getPlayer(2)!.pushed('notify').map((n) => n.message).join('\n'), /let out of custody while you were away/);
    assert.equal(await w.auror!.store.takePending(cid), undefined, 'only once');
  });

  it('pulls a wandering prisoner back and tells them, without nagging', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-owner'), 'auror', 1);
    game.at(1, 2000);
    await w.host.command(1, '/aurorplace cell cell-1 Cell one');
    game.at(1, 0);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    await auror().restrain(s, a);
    assert.ok((await auror().charge({ citizenId: s.citizenId, charges: ['disturbance'], outcome: 'cell', by: a })).ok);
    const told = () => w.host.getPlayer(2)!.pushed('notify').filter((n) => /wards pull you back/.test(n.message)).length;
    game.at(2, 90_000);
    game.did.length = 0;
    await w.auror!.tick();
    assert.ok(game.did.includes('teleport 2 2000'), 'back in the cell');
    assert.equal(told(), 1);
    game.at(2, 90_000);
    now += 5000;
    await w.auror!.tick();
    assert.equal(told(), 1, 'once is enough for a while');
  });
});

describe('sb-auror: the head of the force runs personnel from the office', () => {
  it('promotes, dismisses and recruits, and only for the boss', async () => {
    await start();
    const head = officer(await adult(1, 'acc-1'), 'auror', 3);
    const trainee = officer(await adult(2, 'acc-2'), 'auror', 0);
    const civvy = await adult(3, 'acc-3');
    const state = (await call(1, 'sb-auror:office')).state;
    assert.ok(state.personnel, 'the boss gets the personnel desk');
    assert.deepEqual(state.personnel.staff.map((x: { citizenId: string }) => x.citizenId), [trainee.citizenId]);
    assert.ok(state.personnel.grades.every((g: { grade: number }) => g.grade < 3), 'only ranks below their own');

    const sub = (await call(2, 'sb-auror:office')).state;
    assert.equal(sub.personnel, null, 'nobody else does');
    assert.equal((await call(2, 'sb-auror:promote', { citizenId: head.citizenId, grade: 0 })).ok, false);

    const up = await call(1, 'sb-auror:promote', { citizenId: trainee.citizenId, grade: 1 });
    assert.ok(up.ok, up.reason);
    assert.equal(trainee.data.job.grade, 1);
    assert.equal(up.state.personnel.staff[0].grade, 1);

    const recruit = async (offered = true) => {
      const before = w.host.getPlayer(3)!.pushed('ui').length;
      const offer = await call(1, 'sb-auror:recruit', { citizenId: civvy.citizenId });
      assert.ok(offer.ok);
      await flush();
      const menus = w.host.getPlayer(3)!.pushed('ui');
      if (!offered) { assert.equal(menus.length, before, 'no offer goes out to someone who does not qualify'); return; }
      await w.host.callClient(3, 'spellbox:uiResult', { id: menus.at(-1).id, value: 'yes' });
      await flush();
    };
    await recruit(false);
    assert.notEqual(civvy.data.job.name, 'auror', 'the Office still wants its N.E.W.T.s');
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1)?.message ?? '', /N\.E\.W\.T/, 'and the boss hears why');
    civvy.updateSchool((x) => ({ ...x, newts: { ...x.newts, defence: 'O', charms: 'O', potions: 'O', transfiguration: 'O' } }));
    await recruit();
    assert.equal(civvy.data.job.name, 'auror');
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1)?.message ?? '', /joined the force/);
    assert.equal(civvy.data.job.grade, 0);

    const out = await call(1, 'sb-auror:dismiss', { citizenId: trainee.citizenId });
    assert.ok(out.ok, out.reason);
    assert.notEqual(trainee.data.job.name, 'auror');
    assert.equal((await call(1, 'sb-auror:dismiss', { citizenId: head.citizenId })).ok, false, 'not themselves');
  });
});

describe('sb-auror: investigations, the evidence locker and ropes', () => {
  /** Runs /search and answers each menu the officer is shown, in order. */
  const searchAnd = async (officerId: number, targetId: number, answers: (string | ((menu: any) => string))[]) => {
    const done = w.host.command(officerId, `/search ${targetId}`);
    for (const a of answers) {
      await flush();
      await new Promise((r) => setTimeout(r, 5));
      const menu = w.host.getPlayer(officerId)!.pushed('ui').at(-1);
      await w.host.callClient(officerId, 'spellbox:uiResult', { id: menu.id, value: typeof a === 'function' ? a(menu) : a });
    }
    await done;
  };

  it('lets any resource flag contraband, and shows the worst first in a search', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-1'), 'auror', 0);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    assert.equal(auror().contraband.flag('no_such_item', 2), false, 'only real items');
    assert.equal(auror().contraband.flag('quill', 1, { source: 'test' }), true);
    assert.equal(auror().contraband.get('quill')?.severity, 1);
    assert.equal(auror().contraband.get('dark_artefact')?.severity, 3);
    assert.ok(auror().contraband.list().some((c) => c.item === 'quill'));
    s.items.add('parchment', 1);
    s.items.add('quill', 2);
    s.items.add('dark_artefact', 1);
    await auror().restrain(s, a);

    const done = w.host.command(1, '/search 2');
    await flush();
    const menu = w.host.getPlayer(1)!.pushed('ui').at(-1);
    const labels = menu.items.map((i: any) => i.label);
    assert.match(labels[0], /Seize all/i, 'one row takes the lot');
    assert.match(labels[1], /⚠ Cursed Artefact/, 'Class A at the top');
    assert.match(labels[2], /⚠ Quill/);
    assert.match(menu.items[1].description, /Class A/);
    await w.host.callClient(1, 'spellbox:uiResult', { id: menu.id, value: 'all' });
    await done;
    assert.equal(s.items.count('dark_artefact') + s.items.count('quill'), 0);
    assert.equal(s.items.count('parchment'), 1, 'a trainee leaves the rest');

    const locker = await auror().evidence();
    assert.equal(locker.length, 2, 'kept in the locker, not destroyed');
    assert.ok(locker.every((e) => e.status === 'held' && e.fromCitizenId === s.citizenId && /^E-/.test(e.ref)));
    assert.equal(auror().contraband.unflag('quill'), true);
    assert.equal(auror().contraband.get('quill'), null);
  });

  it('pays the officer a bounty once per suspect, or the treasury when told to', async () => {
    const game = await start();
    const a = officer(await adult(1, 'acc-1'), 'auror', 0);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    s.items.add('dark_artefact', 1);
    await auror().restrain(s, a);
    const vault = a.money.get('gringotts');
    const artefact = () => String(s.items.list().find((i) => i.name === 'dark_artefact')!.slot);
    await searchAnd(1, 2, [artefact()]);
    assert.equal(a.money.get('gringotts'), vault + coins(8), 'Class A pays 8 Galleons');
    // The same pair again straight away: no second bounty.
    s.items.add('dark_artefact', 1);
    await searchAnd(1, 2, [artefact()]);
    assert.equal(a.money.get('gringotts'), vault + coins(8));
    now += 31 * 60_000;
    s.items.add('dark_artefact', 1);
    await searchAnd(1, 2, [artefact()]);
    assert.equal(a.money.get('gringotts'), vault + coins(16), 'after the cooldown it pays again');
    await w.stop();

    const second = await start({ search: { bounty: { payTo: 'treasury' } } });
    const b = officer(await adult(1, 'acc-1'), 'auror', 0);
    const t = await adult(2, 'acc-2');
    second.at(2, 100);
    t.items.add('dark_artefact', 1);
    await auror().restrain(t, b);
    const before = b.money.get('gringotts');
    await searchAnd(1, 2, [String(t.items.list().find((i) => i.name === 'dark_artefact')!.slot)]);
    assert.equal(b.money.get('gringotts'), before);
    assert.equal(await auror().treasury(), coins(8));
  });

  it('takes a crime report, hangs evidence and a suspect on it, and closes it into a case', async () => {
    const game = await start();
    const head = officer(await adult(1, 'acc-1'), 'auror', 3);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    const heard: string[] = [];
    w.sb.on('auror:reported', (r: any) => heard.push(`new ${r.kind}`));
    w.sb.on('auror:reportClosed', (r: any) => heard.push(`closed ${r.outcome}`));

    const r = await auror().report({ kind: 'Robbery', summary: 'A witch was tied up and robbed.', where: 'Hogsmeade', description: 'A wizard with red hair', source: 'test', notify: true, position: { x: 5, y: 6, z: 7 } });
    assert.ok(r && /^R-/.test(r.ref));
    assert.equal(r!.kind, 'robbery');
    assert.equal(r!.suspectCitizenId, null, 'a report never names anyone by itself');
    assert.match(w.host.getPlayer(1)!.pushed('notify').at(-1)?.message ?? '', /tied up and robbed/, 'officers on duty hear');
    assert.equal((await auror().reports()).length, 1);

    // Found on the suspect, and attached straight from the search.
    s.items.add('dark_artefact', 1);
    await auror().restrain(s, head);
    await searchAnd(1, 2, [String(s.items.list().find((i) => i.name === 'dark_artefact')!.slot), r!.ref]);
    const file = await call(1, 'sb-auror:reportFile', { ref: r!.ref });
    assert.ok(file.ok, file.reason);
    assert.equal(file.evidence.length, 1);
    assert.equal(file.evidence[0].label, 'Cursed Artefact');
    assert.equal(file.report.suspectCitizenId, s.citizenId, 'whoever it was found on becomes the suspect');

    const office = await call(1, 'sb-auror:office');
    assert.equal(office.state.investigations.reports.length, 1);
    assert.equal(office.state.investigations.evidence.length, 1);

    // Contraband never goes back, and getting rid of it is a senior call.
    const eref = file.evidence[0].ref;
    assert.equal((await call(1, 'sb-auror:evidenceSettle', { ref: eref, how: 'returned' })).ok, false);

    const charged = await call(1, 'sb-auror:charge', { citizenId: s.citizenId, charges: ['robbery', 'dark_artefact'], outcome: 'fine', report: r!.ref });
    assert.ok(charged.ok, charged.reason);
    const closed = (await auror().reports('closed'))[0]!;
    assert.equal(closed.outcome, 'charged');
    assert.equal(closed.caseRef, charged.ref);
    assert.equal((await auror().reports()).length, 0);
    assert.deepEqual(heard, ['new robbery', 'closed charged']);

    assert.ok((await call(1, 'sb-auror:evidenceSettle', { ref: eref })).ok);
    assert.equal((await auror().evidence()).length, 0, 'destroyed evidence leaves the locker');
  });

  it('keeps reports and the locker to officers, and hands ordinary things back', async () => {
    const game = await start();
    const head = officer(await adult(1, 'acc-1'), 'auror', 3);
    const s = await adult(2, 'acc-2');
    game.at(2, 100);
    assert.equal((await call(2, 'sb-auror:reportOpen', { summary: 'I saw something' })).ok, false, 'not an officer');
    const opened = await call(1, 'sb-auror:reportOpen', { summary: 'Shouting behind the Hog\'s Head', where: 'Hogsmeade' });
    assert.ok(opened.ok, opened.reason);
    assert.equal((await call(1, 'sb-auror:reportOpen', { summary: 'no' })).ok, false, 'needs a few words');

    s.items.add('quill', 2);
    await auror().restrain(s, head);
    await searchAnd(1, 2, [String(s.items.list().find((i) => i.name === 'quill')!.slot), '-']);
    const [e] = await auror().evidence();
    assert.equal(e!.reportRef, null, 'not attached: it waits in the locker');
    assert.ok((await call(1, 'sb-auror:evidenceAttach', { ref: e!.ref, report: opened.ref })).ok);
    assert.equal((await auror().evidence(opened.ref)).length, 1);
    assert.ok((await call(1, 'sb-auror:reportSuspect', { ref: opened.ref, citizenId: s.citizenId })).ok);
    assert.equal((await auror().reports())[0]!.suspectName, 'Ada Pennyfeather');

    const back = await call(1, 'sb-auror:evidenceSettle', { ref: e!.ref, how: 'returned' });
    assert.ok(back.ok, back.reason);
    assert.equal(s.items.count('quill'), 2, 'handed back');
    assert.equal((await call(1, 'sb-auror:evidenceSettle', { ref: e!.ref, how: 'returned' })).ok, false, 'only once');
    assert.equal(s.items.count('quill'), 2);

    assert.ok((await call(1, 'sb-auror:reportClose', { ref: opened.ref, outcome: 'Nothing in it' })).ok);
    assert.equal((await auror().reports('closed'))[0]!.outcome, 'Nothing in it');
  });

  it('lets the oldest reports go cold rather than pile up', async () => {
    await start({ investigations: { maxOpen: 3 } });
    for (let i = 0; i < 5; i++) { now += 1000; await auror().report({ kind: 'noise', summary: `Report number ${i}` }); }
    const open = await auror().reports();
    assert.equal(open.length, 3);
    assert.ok((await auror().reports('closed')).every((r) => r.outcome === 'cold'));
    await w.stop();
    await start({ investigations: { enabled: false } });
    assert.equal(await auror().report({ kind: 'noise', summary: 'Nobody is listening' }), null);
  });

  it('ties with a rope for another resource, and the rope gives out by itself', async () => {
    const game = await start();
    const s = await adult(2, 'acc-2');
    const freed: string[] = [];
    w.sb.on('auror:released', (_p: unknown, _by: unknown, how: string) => freed.push(how));
    assert.ok((await auror().restrain(s, undefined, { kind: 'rope', maxSeconds: 60, label: 'A stranger', quiet: true })).ok);
    assert.equal(auror().restraint(s)?.kind, 'rope');
    assert.equal(auror().isRestrained(s), true);
    assert.ok(game.did.some((d) => d.startsWith('hold 2')));
    now += 30_000;
    await w.auror!.tick();
    assert.equal(auror().isRestrained(s), true);
    now += 31_000;
    await w.auror!.tick();
    assert.equal(auror().isRestrained(s), false, 'ropes don\'t last for ever');
    assert.equal(auror().restraint(s), null);
    assert.deepEqual(freed, ['expired']);

    // An officer's Incarcerous is still an officer's: no time limit.
    const a = officer(await adult(1, 'acc-1'), 'auror', 0);
    game.at(2, 100);
    await auror().restrain(s, a);
    assert.equal(auror().restraint(s)?.kind, 'incarcerous');
    now += 3_600_000;
    await w.auror!.tick();
    assert.equal(auror().isRestrained(s), true);
  });

  it('takes new charges from other resources without touching the owner\'s own', async () => {
    await start({ charges: { hexing: { label: 'Hexing', fine: '9g', minutes: 0 } } });
    assert.equal(auror().addCharge('poaching', { label: 'Poaching', fine: coins(4), minutes: 5 }), true);
    assert.equal(auror().addCharge('hexing', { label: 'Something else', fine: 1, minutes: 1 }), false, 'the owner\'s stays');
    const s = await adult(2, 'acc-2');
    const r = await auror().charge({ citizenId: s.citizenId, charges: ['poaching'], outcome: 'fine' });
    assert.ok(r.ok, r.ok ? '' : r.reason);
  });
});
