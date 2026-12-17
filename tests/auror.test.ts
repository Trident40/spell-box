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
