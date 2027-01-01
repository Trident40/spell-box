import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getStMungos, withOwnDatabase, type SpellBoxPlayer } from '@spellbox/sdk';
import { ALL, boot, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { register, type Mungos, type MungosWorld } from '../resources/sb-stmungos/server/register.js';
import { mungosSchema, DEFAULTS } from '../resources/sb-stmungos/server/config.js';
import type { AurorWorld } from '../resources/sb-auror/server/register.js';

let w: World;
let m: Mungos;
afterEach(async () => { await w?.stop(); });

type Spot = { x: number; y: number; z: number };

/** A pretend game: where everyone stands, how hurt they are, and what sb-stmungos asked it to do. */
function fakeGame() {
  const pos = new Map<number, Spot>();
  const hp = new Map<number, number>();
  const dead = new Set<number>();
  const held = new Set<number>();
  const did: string[] = [];
  const world: MungosWorld = {
    position: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null),
    area: () => 'Overland', virtualWorld: () => 0,
    vitals: (s) => ({ hp: hp.get(s) ?? 100, max: 100 }),
    isDead: (s) => dead.has(s),
    holdDeath: (s, on) => { if (on) held.add(s); else held.delete(s); },
    revive: (s, share) => { if (!dead.has(s)) return false; dead.delete(s); hp.set(s, share); did.push(`revive ${s} ${share}`); return true; },
    respawn: (s, at) => { if (!dead.has(s)) return false; dead.delete(s); hp.set(s, 100); if (at) pos.set(s, { ...at }); did.push(`respawn ${s} ${at ? Math.round(at.x) : 'spawn'}`); return true; },
    heal: (s, share) => { const now = hp.get(s) ?? 100; if (now <= 0 || now >= 100) return false; hp.set(s, Math.min(100, now + share)); did.push(`heal ${s} ${share}`); return true; },
    setHealth: (s, share) => { hp.set(s, share); did.push(`health ${s} ${share}`); },
    hold: (s, at, r) => { did.push(`hold ${s} ${Math.round(at.x)} ${r}`); return true; },
    release: (s) => { did.push(`release ${s}`); },
    teleport: (s, at) => { pos.set(s, { ...at }); did.push(`teleport ${s} ${Math.round(at.x)}`); },
  };
  return {
    world, did, hp, dead, held,
    at: (s: number, x: number) => pos.set(s, { x, y: 0, z: 0 }),
    /** The game's side of a fall, then the word to the server. */
    fall: (s: number, cause: 'creature' | 'accident' | 'curse' = 'accident') => { dead.add(s); hp.set(s, 0); return m.died(s, cause); },
  };
}

let now = Date.parse('2027-01-01T10:00:00Z');
/** The shipped remedies, given at once (no client is there to watch a progress bar fill). */
const QUICK = Object.fromEntries(Object.entries(DEFAULTS.remedies).map(([item, r]) => [item, { ...r, castMs: 0 }]));
const start = async (config: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) => {
  const game = fakeGame();
  now = Date.parse('2027-01-01T10:00:00Z');
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, clock: () => now, resources: [...ALL], ...extra });
  // The way a server starts it: sb-core's API as it arrives in another resource, with its own database handle.
  m = await register(withOwnDatabase(acrossResources(w.sb)), { config: { revive: { castMs: 0 }, treat: { castMs: 0 }, remedies: QUICK, ...config }, world: game.world, clock: () => now, settleMs: 0 });
  w.exports['sb-stmungos'] = { stmungos: m.api };
  await new Promise((r) => setTimeout(r, 5)); // the 3rd eye options go on once everything is up
  return game;
};
const adult = async (id: number, account: string) => { await playable(w, id, account, 'female mature'); return w.sb.getPlayer(id)!; };
const student = async (id: number, account: string) => { await playable(w, id, account); return w.sb.getPlayer(id)!; };
const healer = (p: SpellBoxPlayer, grade = 1) => {
  p.updateSchool((s) => ({ ...s, newts: { ...s.newts, potions: 'O', herbology: 'O' } }));
  const r = p.setJob('healer', grade);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  p.setDuty(true);
  return p;
};
const mungos = () => getStMungos()!;
const wait = () => new Promise((r) => setTimeout(r, 5));
const notes = (source: number) => w.host.getPlayer(source)!.events.filter((e) => e.name === 'spellbox:push' && e.payload?.event === 'notify').map((e) => String(e.payload.payload?.message ?? ''));
const pushed = (source: number, event: string) => w.host.getPlayer(source)!.events.filter((e) => e.name === 'spellbox:push' && e.payload?.event === event).map((e) => e.payload.payload);

let cbId = 900;
async function call(source: number, name: string, input: unknown = {}) {
  const id = ++cbId;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const reply = w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply.result ?? reply;
}

describe('sb-stmungos: config', () => {
  it('takes the defaults, and names what is wrong', () => {
    const ok = mungosSchema.safeParse(DEFAULTS);
    assert.ok(ok.success);
    assert.equal(ok.data.fees.ward, coins(10));
    assert.equal(ok.data.dispensary.essence_of_dittany, coins(3));
    const bad = mungosSchema.safeParse({ key: 'f12', staff: { healer: { surgery: 0 } }, remedies: { chocolate: { heal: 0 } }, wounded: { waitSeconds: 900 } });
    assert.ok(!bad.success);
    const paths = bad.error.issues.map((i) => i.path.join('.'));
    assert.deepEqual(paths.sort(), ['key', 'remedies.chocolate', 'staff.healer.surgery', 'wounded.waitSeconds']);
  });
});

describe('sb-stmungos: powers', () => {
  it('goes by job, grade and duty', async () => {
    await start();
    const a = await adult(1, 'acc-1');
    assert.deepEqual(mungos().powers(a), [], 'not a Healer');
    healer(a, 0);
    assert.deepEqual(mungos().powers(a), ['treat', 'revive', 'records', 'dispensary']);
    a.setJob('healer', 1);
    a.setDuty(true);
    assert.ok(mungos().can(a, 'admit') && mungos().can(a, 'discharge') && mungos().can(a, 'report'));
    a.setDuty(false);
    assert.deepEqual(mungos().powers(a), [], 'off duty');
    assert.equal(mungos().healersOnDuty(), 0);
  });

  it('gives the Healer-in-Charge the staff desk: hiring, grades and dismissal', async () => {
    await start({}, { resources: [...ALL] });
    const boss = healer(await adult(1, 'acc-1'), 2);
    const b = await adult(2, 'acc-2');
    b.updateSchool((s) => ({ ...s, newts: { ...s.newts, potions: 'O', herbology: 'O' } }));
    assert.ok(b.setJob('healer', 0).ok);
    const office = await call(1, 'sb-stmungos:office');
    assert.ok(office.ok);
    assert.equal(office.state.personnel.staff.length, 1);
    assert.deepEqual(office.state.personnel.grades.map((g: { grade: number }) => g.grade), [0, 1]);
    const up = await call(1, 'sb-stmungos:promote', { citizenId: b.citizenId, grade: 1 });
    assert.ok(up.ok, up.reason);
    assert.equal(w.sb.getPlayer(2)!.data.job.grade, 1);
    const out = await call(1, 'sb-stmungos:dismiss', { citizenId: b.citizenId });
    assert.ok(out.ok, out.reason);
    assert.notEqual(w.sb.getPlayer(2)!.data.job.name, 'healer');
    // Anyone below the top has no such desk.
    w.sb.getPlayer(2)!.setJob('healer', 1);
    w.sb.getPlayer(2)!.setDuty(true);
    assert.equal((await call(2, 'sb-stmungos:office')).state.personnel, null);
    assert.equal((await call(2, 'sb-stmungos:dismiss', { citizenId: boss.citizenId })).ok, false);
  });
});

describe('sb-stmungos: falling', () => {
  it('keeps the fallen where they lie, tells the Healers and marks their map', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    game.at(2, 5000);
    const seen: string[] = [];
    w.sb.on('stmungos:wounded', (who: SpellBoxPlayer, cause: string) => seen.push(`${who.citizenId} ${cause}`));
    assert.equal(game.fall(2, 'creature'), true);
    assert.ok(game.held.has(2), 'the game does not respawn them');
    assert.ok(mungos().isWounded(p));
    assert.deepEqual(seen, [`${p.citizenId} creature`]);
    assert.equal(p.metadata.get<{ down: boolean }>('mungos')!.down, true);
    const state = pushed(2, 'sb-stmungos:state').at(-1);
    assert.equal(state.wounded.cause, 'creature');
    assert.equal(state.wounded.secondsLeft, 300);
    assert.equal(state.wounded.waitLeft, 120, 'a Healer is on duty, so the wait is the long one');
    const alert = pushed(1, 'sb-stmungos:alert').at(-1);
    assert.equal(alert.x, 5000);
    assert.ok(notes(1).some((t) => t.includes('needs a Healer')));
    assert.equal(mungos().casualties()[0]!.name, 'Ada Pennyfeather');
    void h;
  });

  it('puts a fall right after a duel hit down to a curse', async () => {
    const game = await start();
    const p = await adult(1, 'acc-1');
    m.struck(1);
    game.fall(1, 'accident');
    assert.equal(mungos().casualties()[0]!.cause, 'curse');
    void p;
  });

  it('leaves the exempt, and students when the owner says so, to the game', async () => {
    const game = await start({ wounded: { students: false } });
    const s = await student(1, 'acc-1');
    assert.equal(game.fall(1), false);
    assert.ok(!mungos().isWounded(s));
    const a = await adult(2, 'acc-2');
    mungos().exempt(a, true);
    assert.ok(!game.held.has(2));
    assert.equal(game.fall(2), false);
    mungos().exempt(a, false);
    assert.equal(game.fall(2), true);
  });

  it('shortens the wait when no Healer is on duty, and refuses the ward before it is up', async () => {
    const game = await start();
    await adult(1, 'acc-1');
    game.fall(1);
    assert.equal(pushed(1, 'sb-stmungos:state').at(-1).wounded.waitLeft, 20);
    const early = await call(1, 'sb-stmungos:giveUp');
    assert.equal(early.ok, false);
    now += 21_000;
    const ok = await call(1, 'sb-stmungos:giveUp');
    assert.ok(ok.ok, ok.reason);
    assert.ok(!mungos().isWounded(w.sb.getPlayer(1)!));
  });
});

describe('sb-stmungos: the ward', () => {
  const beds = async (game: ReturnType<typeof fakeGame>) => {
    w.host.join(9, 'acc-owner');
    await playable(w, 9, 'acc-owner', 'female mature');
    game.at(9, 111_000); await w.host.command(9, '/mungoplace bed bed-1 Spell Damage ward, bed 1');
    game.at(9, 222_000); await w.host.command(9, '/mungoplace wing wing-1 Hospital wing, bed 1');
    game.at(9, 333_000); await w.host.command(9, '/mungoplace exit');
  };

  it('carries them to a bed, bills them, rests them and lets them out by the door', async () => {
    const game = await start();
    await beds(game);
    const p = await adult(1, 'acc-1');
    p.money.set('purse', coins(4), 'test');
    p.money.set('gringotts', coins(50), 'test');
    game.fall(1);
    now += 301_000;
    await m.tick();
    assert.ok(game.did.includes('respawn 1 111000'), game.did.join(' | '));
    assert.equal(p.money.get('purse'), 0, 'the purse first');
    assert.equal(p.money.get('gringotts'), coins(44), 'then the vault');
    assert.equal(mungos().patients()[0]!.bed, 'bed-1');
    // The game says they're standing: a respawn starts at full health, the ward sends them off weaker.
    m.stoodUp(1);
    assert.equal(game.hp.get(1), 60);
    await wait();
    assert.ok(game.did.includes('hold 1 111000 250'));
    const rec = await mungos().records(p.citizenId);
    assert.equal(rec[0]!.kind, 'admitted');
    assert.equal(rec[0]!.fee, coins(10));
    now += 30_000; await m.tick();
    assert.equal(mungos().patients().length, 1, 'still resting');
    now += 30_000; await m.tick();
    assert.equal(mungos().patients().length, 0);
    assert.ok(game.did.includes('teleport 1 333000'), 'out by the way out');
    assert.equal(p.metadata.get<{ rest: unknown }>('mungos')!.rest, null);
  });

  it('wakes students in the hospital wing, for free', async () => {
    const game = await start();
    await beds(game);
    const s = await student(1, 'acc-1');
    s.money.set('purse', coins(30), 'test');
    game.fall(1);
    now += 301_000;
    await m.tick();
    assert.ok(game.did.includes('respawn 1 222000'), game.did.join(' | '));
    assert.equal(s.money.get('purse'), coins(30));
    now += 60_000; await m.tick();
    assert.ok(!game.did.includes('teleport 1 333000'), "a student isn't put out on St Mungo's doorstep");
  });

  it('works with no beds at all: they wake at their usual spawn', async () => {
    const game = await start({ ward: { restSeconds: 0 } });
    await adult(1, 'acc-1');
    game.fall(1);
    now += 301_000;
    await m.tick();
    assert.ok(game.did.includes('respawn 1 spawn'));
    assert.equal(mungos().patients().length, 0, 'no rest when restSeconds is 0');
  });

  it('a Healer lets a patient out early, in full health', async () => {
    const game = await start();
    await beds(game);
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    game.fall(2);
    game.at(1, 0); game.at(2, 0);
    const sent = await mungos().admit(p, h);
    assert.ok(sent.ok, sent.ok ? '' : sent.reason);
    const out = await call(1, 'sb-stmungos:discharge', { citizenId: p.citizenId });
    assert.ok(out.ok, out.reason);
    assert.equal(game.hp.get(2), 100);
    assert.equal(out.state.patients.length, 0);
    assert.deepEqual((await mungos().records(p.citizenId)).map((r) => r.kind), ['discharged', 'admitted']);
  });

  it('keeps a rest across a logout, and puts someone who logged out wounded in the ward', async () => {
    const game = await start();
    await beds(game);
    const p = await adult(1, 'acc-1');
    p.money.set('purse', coins(40), 'test');
    game.fall(1);
    assert.equal(p.metadata.get<{ down: boolean }>('mungos')!.down, true);
    await w.host.command(1, '/logout');
    assert.equal(mungos().casualties().length, 0);
    game.dead.delete(1); // a fresh body
    await w.host.command(1, '/play 1');
    await wait();
    const back = w.sb.getPlayer(1)!;
    assert.equal(mungos().patients()[0]?.bed, 'bed-1');
    assert.ok(game.did.includes('teleport 1 111000'));
    assert.equal(back.money.get('purse'), coins(30), 'billed like any stay');
    now += 20_000; await m.tick();
    m.flush();
    await w.host.command(1, '/logout');
    await w.host.command(1, '/play 1');
    await wait();
    const left = mungos().patients()[0]!.secondsLeft;
    assert.ok(left > 0 && left <= 25, `rest carries on where it stopped (${left})`);
  });
});

describe('sb-stmungos: Healers at work', () => {
  it('brings the wounded round with a wand, pays the Healer once and writes it down', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    const before = h.money.get('gringotts');
    game.fall(2, 'creature');
    game.at(1, 9000);
    assert.equal((await mungos().revive(p, h)).ok, false, 'too far');
    game.at(1, 100);
    const r = await mungos().revive(p, h);
    assert.ok(r.ok, r.ok ? '' : r.reason);
    assert.ok(game.did.includes('revive 2 25'));
    assert.ok(!mungos().isWounded(p));
    assert.equal(h.money.get('gringotts'), before + coins(6));
    assert.ok(pushed(1, 'sb-stmungos:alertOff').length > 0, 'the marker comes off the map');
    const rec = (await mungos().records(p.citizenId))[0]!;
    assert.equal(rec.kind, 'revived'); assert.equal(rec.remedy, 'rennervate'); assert.equal(rec.cause, 'creature');
    // The same patient again straight away earns nothing more.
    game.fall(2);
    assert.ok((await mungos().revive(p, h)).ok);
    assert.equal(h.money.get('gringotts'), before + coins(6));
  });

  it('uses the best potion in the satchel, and hands it back when it does not take', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    h.items.add('essence_of_dittany', 2);
    game.fall(2);
    assert.ok((await mungos().revive(p, h)).ok);
    assert.ok(game.did.includes('revive 2 50'));
    assert.equal(h.items.count('essence_of_dittany'), 1);
    // The game got there first and stood them up: nothing is spent.
    game.fall(2);
    game.dead.delete(2);
    assert.equal((await mungos().revive(p, h)).ok, false);
    assert.equal(h.items.count('essence_of_dittany'), 1);
    assert.ok(!mungos().isWounded(p), 'no use waiting for a Healer any more');
  });

  it('treats the injured: Episkey with a wait, potions without', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    assert.equal((await mungos().treat(p, h)).ok, false, 'nothing to treat');
    game.hp.set(2, 20);
    assert.ok((await mungos().treat(p, h)).ok);
    assert.equal(game.hp.get(2), 50);
    assert.equal((await mungos().treat(p, h)).ok, false, 'Episkey needs a moment');
    h.items.add('wiggenweld_potion', 1);
    assert.ok((await mungos().treat(p, h, { remedy: 'wiggenweld_potion' })).ok);
    assert.equal(game.hp.get(2), 90);
    assert.equal(h.items.count('wiggenweld_potion'), 0);
    assert.equal((await mungos().treat(h, h)).ok, false, 'not on yourself');
    const o = await adult(3, 'acc-3');
    assert.equal((await mungos().treat(p, o)).ok, false, 'not a Healer');
  });

  it('lets anyone with the right potion give first aid, but only while no Healer is on duty', async () => {
    const game = await start();
    const friend = await adult(1, 'acc-1');
    const p = await adult(2, 'acc-2');
    game.fall(2);
    assert.equal((await mungos().revive(p, friend)).ok, false, 'empty handed');
    friend.items.add('wiggenweld_potion', 1);
    assert.equal((await mungos().revive(p, friend)).ok, false, "Wiggenweld can't bring anyone round");
    friend.items.add('blood_replenishing_potion', 1);
    const before = friend.money.get('gringotts');
    assert.ok((await mungos().revive(p, friend)).ok);
    assert.ok(game.did.includes('revive 2 80'));
    assert.equal(friend.money.get('gringotts'), before, 'first aid is not a paid job');
    assert.match((await mungos().records(p.citizenId))[0]!.healer, /^First aid: /);
    healer(await adult(3, 'acc-3'));
    friend.items.add('blood_replenishing_potion', 1);
    game.fall(2);
    assert.equal((await mungos().revive(p, friend)).ok, false, 'a Healer is on duty now');
  });

  it('takes potions other resources register, and forgets nothing the owner listed', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    assert.equal(mungos().remedies.register('wiggenweld_potion', { heal: 5 }), false, 'config wins');
    w.sb.items.define('skele_gro', { label: 'Skele-Gro', weight: 200, stack: true, usable: false, consume: false, category: 'potion' });
    assert.equal(mungos().remedies.register('skele_gro', { heal: 55, revive: 65, castMs: 0, source: 'sb-potions' }), true);
    assert.equal(mungos().remedies.get('skele_gro')!.source, 'sb-potions');
    h.items.add('skele_gro', 1);
    game.fall(2);
    assert.ok((await mungos().revive(p, h)).ok);
    assert.ok(game.did.includes('revive 2 65'));
    assert.equal(mungos().remedies.unregister('wiggenweld_potion'), false);
    assert.equal(mungos().remedies.unregister('skele_gro'), true);
  });

  it('says a Healer is on the way, and the wounded hear it', async () => {
    const game = await start();
    healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    game.fall(2);
    const r = await call(1, 'sb-stmungos:claim', { citizenId: p.citizenId });
    assert.ok(r.ok, r.reason);
    assert.equal(r.state.casualties[0].claimedBy, 'Ada Pennyfeather');
    assert.equal(pushed(2, 'sb-stmungos:state').at(-1).wounded.claimedBy, 'Ada Pennyfeather');
  });

  it('draws potions from the stores up to the limit, for coin', async () => {
    await start({ dispensaryLimit: 2 });
    const h = healer(await adult(1, 'acc-1'));
    h.money.set('purse', coins(5), 'test');
    const a = await call(1, 'sb-stmungos:draw', { item: 'essence_of_dittany' });
    assert.ok(a.ok, a.reason);
    assert.equal(h.items.count('essence_of_dittany'), 1);
    assert.equal(h.money.get('purse'), coins(2));
    assert.equal((await call(1, 'sb-stmungos:draw', { item: 'essence_of_dittany' })).ok, false, "can't afford a second from the purse or vault");
    h.money.set('gringotts', coins(20), 'test');
    assert.ok((await call(1, 'sb-stmungos:draw', { item: 'essence_of_dittany' })).ok);
    assert.equal((await call(1, 'sb-stmungos:draw', { item: 'essence_of_dittany' })).ok, false, 'the limit');
    assert.equal((await call(1, 'sb-stmungos:draw', { item: 'dark_artefact' })).ok, false);
  });

  it('keeps patient notes: search, write, and a fund when the owner wants one', async () => {
    const game = await start({ fees: { mode: 'fund', revive: '2g' } });
    const h = healer(await adult(1, 'acc-1'), 2);
    const p = await adult(2, 'acc-2');
    p.money.set('purse', coins(5), 'test');
    game.fall(2);
    assert.ok((await mungos().revive(p, h)).ok);
    assert.equal(p.money.get('purse'), coins(3));
    assert.equal(await mungos().fund(), coins(2));
    const found = await call(1, 'sb-stmungos:search', { query: 'Penny' });
    assert.equal(found.hits[0].citizenId, p.citizenId);
    const file = await call(1, 'sb-stmungos:notes', { citizenId: p.citizenId });
    assert.equal(file.records.length, 1);
    const wrote = await call(1, 'sb-stmungos:write', { ref: file.records[0].ref, notes: 'Deep gash to the left arm.\u0007' });
    assert.equal(wrote.record.notes, 'Deep gash to the left arm.');
    assert.equal((await call(1, 'sb-stmungos:office')).state.fund, coins(2));
    assert.equal((await call(2, 'sb-stmungos:notes', { citizenId: p.citizenId })).ok, false, 'notes are for Healers');
  });
});

describe('sb-stmungos: with the Aurors', () => {
  it('serialises curse reports independently of editable notes', async () => {
    const game = await law();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    healer(await adult(3, 'acc-3'));
    healer(await adult(4, 'acc-4'));
    game.fall(2, 'curse');
    assert.ok((await mungos().revive(p, h)).ok);
    const { ref } = (await mungos().records(p.citizenId))[0]!;
    const notes = '[R-TEST]'.padEnd(500, 'x');
    await call(1, 'sb-stmungos:write', { ref, notes });
    const sent = await Promise.all([1, 3].map((id) => call(id, 'sb-stmungos:report', { ref })));
    assert.equal(sent.filter((r) => r.ok).length, 1);
    assert.equal((await m.store.recordByRef(ref))!.notes, notes);
    await call(1, 'sb-stmungos:write', { ref, notes: '' });
    assert.equal((await call(4, 'sb-stmungos:report', { ref })).ok, false);
  });

  it('rejects a direct report of an accident', async () => {
    const game = await law();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    game.fall(2);
    await mungos().revive(p, h);
    const { ref } = (await mungos().records(p.citizenId))[0]!;
    assert.equal((await call(1, 'sb-stmungos:report', { ref })).ok, false);
  });

  it('keeps a durable reservation when the Aurors file but linking fails', async () => {
    const game = await law();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    healer(await adult(3, 'acc-3'));
    game.fall(2, 'curse');
    await mungos().revive(p, h);
    const { ref } = (await mungos().records(p.citizenId))[0]!;
    m.store.linkReport = async () => { throw Error('link failed'); };
    assert.ok((await call(1, 'sb-stmungos:report', { ref })).ok);
    assert.equal((await call(3, 'sb-stmungos:report', { ref })).ok, false);
    const file = await call(3, 'sb-stmungos:notes', { citizenId: p.citizenId });
    assert.equal(file.records[0].reported, true);
    const { getAuror } = await import('@spellbox/sdk');
    assert.equal((await getAuror()!.reports()).length, 1);
  });

  const law = async () => {
    const pos = new Map<number, Spot>();
    const aurorWorld: AurorWorld = {
      position: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null), area: () => 'Overland', hold: () => true, release: () => {},
      follow: () => true, stopFollow: () => {}, teleport: () => {}, holster: () => {}, clip: () => {},
    };
    return start({}, { resources: [...ALL, 'sb-auror'], auror: { restrain: { castMs: 0 } }, aurorWorld });
  };

  it('never lets a fall be the way out of the ropes', async () => {
    const game = await law();
    const p = await adult(1, 'acc-1');
    const { getAuror } = await import('@spellbox/sdk');
    assert.ok((await getAuror()!.restrain(p)).ok);
    game.fall(1);
    now += 301_000;
    await m.tick();
    assert.ok(game.did.includes('revive 1 60'), game.did.join(' | '));
    assert.ok(!game.did.some((d) => d.startsWith('respawn 1')));
    assert.ok(getAuror()!.isRestrained(p));
    assert.equal(mungos().patients().length, 0);
  });

  it('sends curse wounds to the Auror Office once, naming the patient and never a culprit', async () => {
    const game = await law();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    m.struck(2);
    game.fall(2);
    assert.ok((await mungos().revive(p, h)).ok);
    const ref = (await mungos().records(p.citizenId))[0]!.ref;
    const { getAuror } = await import('@spellbox/sdk');
    const sent = await call(1, 'sb-stmungos:report', { ref, notes: 'Burns from a Blasting Curse.' });
    assert.ok(sent.ok, sent.reason);
    const reports = await getAuror()!.reports();
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.kind, 'wounding');
    assert.match(reports[0]!.summary, /Ada Pennyfeather was treated at St Mungo's for curse wounds/);
    assert.equal(reports[0]!.suspectCitizenId, null);
    assert.equal((await call(1, 'sb-stmungos:report', { ref })).ok, false, 'only once');
  });
});

describe('sb-stmungos: the 3rd eye and the quick shutdown', () => {
  it('offers Healers the right options for the wounded and the injured', async () => {
    const game = await start();
    healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    const reg = w.eye!.api.list().find((r) => r.id === 'sb-stmungos:healer');
    assert.deepEqual(reg?.options, ['revive', 'admit', 'treat', 'examine', 'notes']);
    void game; void p;
  });

  it('hands every fall back to the game when it stops, and bills nobody for it', async () => {
    const game = await start();
    const p = await adult(1, 'acc-1');
    game.fall(1);
    m.flush();
    assert.ok(!game.held.has(1));
    assert.equal(p.metadata.get<{ down: boolean }>('mungos')!.down, false);
  });
});

describe('sb-stmungos: Office safeguards', () => {
  for (const location of ['area', 'world', 'unknown', 'reach']) {
    it('refuses care outside the same known location: ' + location, async () => {
      const game = await start();
      const h = healer(await adult(1, 'acc-1'));
      const p = await adult(2, 'acc-2');
      game.fall(2);
      if (location === 'area') game.world.area = String;
      if (location === 'world') game.world.virtualWorld = Number;
      if (location === 'unknown') game.world.virtualWorld = () => null;
      if (location === 'reach') game.at(2, 301);
      assert.equal((await mungos().revive(p, h)).ok, false);
    });
  }

  for (const kind of ['revive', 'treat'] as const) {
    it('rechecks live duty after casting ' + kind, async () => {
      const game = await start({ [kind]: { castMs: 1000 } });
      const h = healer(await adult(1, 'acc-1'));
      const p = await adult(2, 'acc-2');
      if (kind === 'revive') game.fall(2); else game.hp.set(2, 10);
      const pending = mungos()[kind](p, h);
      await wait();
      h.setDuty(false);
      await w.host.callClient(1, 'spellbox:uiResult', { id: pushed(1, 'ui').at(-1).id, value: true });
      assert.equal((await pending).ok, false);
      assert.equal(game.did.length, 0);
    });
  }

  it('excludes incapacitated responders and drops claims on duty loss', async () => {
    const game = await start();
    const p = healer(await adult(1, 'acc-1'));
    game.fall(1);
    const screen = () => pushed(1, 'sb-stmungos:state').at(-1).wounded;
    assert.equal(screen().healers, 0);
    assert.equal(screen().waitLeft, 20);
    const h = healer(await adult(2, 'acc-2'));
    assert.ok((await call(2, 'sb-stmungos:claim', { citizenId: p.citizenId })).ok);
    assert.ok(screen().claimedBy);
    h.setDuty(false);
    assert.equal(screen().claimedBy, null);
  });

  it('rejects malformed actions before coercion', async () => {
    await start();
    healer(await adult(1, 'acc-1'));
    for (const [name, input] of Object.entries({
      office: [], search: { query: {} }, draw: { item: 'essence_of_dittany', count: -1 },
      notes: { citizenId: 2 }, write: { ref: 'M-1', notes: 'x'.repeat(501) }, promote: { citizenId: 'X', grade: '1' },
    })) assert.equal((await call(1, 'sb-stmungos:' + name, input)).ok, false, name);
  });

  it('restores the original fee split when the fund cannot be credited', async () => {
    const game = await start({ fees: { mode: 'fund', treat: '10g' } });
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    p.money.set('purse', coins(4), 'test');
    p.money.set('gringotts', coins(20), 'test');
    m.store.addFund = async () => { throw Error('offline'); };
    game.hp.set(2, 10);
    await mungos().treat(p, h);
    assert.equal(p.money.get('purse'), coins(4));
    assert.equal(p.money.get('gringotts'), coins(20));
    assert.equal((await mungos().records(p.citizenId))[0]!.fee, 0);
  });

  it('rechecks proximity after the menu even without a casting delay', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    game.hp.set(2, 10);
    h.items.add('wiggenweld_potion', 1);
    const pending = w.host.command(1, '/episkey ' + p.citizenId);
    await wait();
    const menu = pushed(1, 'ui').at(-1);
    assert.ok(menu);
    game.at(2, 900);
    await w.host.callClient(1, 'spellbox:uiResult', { id: menu.id, value: 'wiggenweld_potion' });
    await pending;
    assert.equal(h.items.count('wiggenweld_potion'), 1);
    assert.equal(game.hp.get(2), 10);
  });

  it('checks duty again when a fee credit completes', async () => {
    const game = await start({ fees: { mode: 'fund', treat: '1g' } });
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    p.money.set('purse', coins(2), 'test');
    const before = h.money.get('gringotts');
    m.store.addFund = async () => { h.setDuty(false); };
    game.hp.set(2, 10);
    await mungos().treat(p, h);
    assert.equal(h.money.get('gringotts'), before);
  });

  it('logs a reconciliation reference when the stores refund is refused', async () => {
    const lines: string[] = [];
    await start({}, { logSink: (line) => lines.push(line) });
    const h = healer(await adult(1, 'acc-1'));
    h.money.set('purse', coins(5), 'test');
    h.items.add = () => false;
    h.money.add = () => false;
    assert.equal((await call(1, 'sb-stmungos:draw', { item: 'essence_of_dittany' })).ok, false);
    assert.ok(lines.some((line) => /F-[A-Z0-9]+ refund/.test(line) && line.includes(h.citizenId)));
  });

  it('a refused bonus does not start the cooldown', async () => {
    const game = await start();
    const h = healer(await adult(1, 'acc-1'));
    const p = await adult(2, 'acc-2');
    const before = h.money.get('gringotts');
    const add = h.money.add;
    h.money.add = () => false;
    game.fall(2);
    await mungos().revive(p, h);
    h.money.add = add;
    game.fall(2);
    await mungos().revive(p, h);
    assert.ok(h.money.get('gringotts') > before);
  });
});
