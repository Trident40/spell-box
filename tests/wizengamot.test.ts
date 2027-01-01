import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { coins, getAuror, getWizengamot, withOwnDatabase, type SpellBoxPlayer } from '@spellbox/sdk';
import { ALL, boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import type { AurorWorld } from '../resources/sb-auror/server/register.js';
import { register, type Court, type CourtWorld } from '../resources/sb-wizengamot/server/register.js';
import { courtSchema, DEFAULTS } from '../resources/sb-wizengamot/server/config.js';
import en from '../resources/sb-wizengamot/locales/en.json' with { type: 'json' };

let w: World;
let court: Court;
afterEach(async () => { await court?.stop().catch(() => {}); await w?.stop(); });

type Spot = { x: number; y: number; z: number };
let now = Date.parse('2027-01-01T10:00:00Z');

/** A pretend game shared by the Aurors and the court: where everyone stands, and what was asked of it. */
function fakeWorld() {
  const pos = new Map<number, Spot>();
  const did: string[] = [];
  const at = (s: number) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null);
  const auror: AurorWorld = {
    position: at, area: () => 'Overland',
    hold: (s, owner, p, r) => { did.push(`hold ${s} ${owner} ${Math.round(p.x)} ${r}`); return true; },
    release: (s, owner) => { did.push(`release ${s} ${owner}`); },
    follow: () => true, stopFollow: () => {},
    teleport: (s, p) => { did.push(`teleport ${s} ${Math.round(p.x)}`); pos.set(s, { ...p }); },
    holster: () => {}, clip: () => {},
  };
  const world: CourtWorld = { position: at, area: () => 'Overland', hold: auror.hold, release: auror.release, teleport: auror.teleport };
  return { auror, world, did, at: (s: number, x: number) => pos.set(s, { x, y: 0, z: 0 }) };
}

const start = async (config: Record<string, unknown> = {}) => {
  const game = fakeWorld();
  now = Date.parse('2027-01-01T10:00:00Z');
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, auror: { restrain: { castMs: 0 } }, aurorWorld: game.auror, clock: () => now, resources: [...ALL, 'sb-auror'] });
  court = await register(withOwnDatabase(acrossResources(w.sb)), { config, world: game.world, clock: () => now, auror: () => getAuror() });
  w.exports['sb-wizengamot'] = { wizengamot: court.api };
  await new Promise((r) => setTimeout(r, 5));
  return game;
};
const adult = async (id: number, account = `acc-${id}`) => { await playable(w, id, account, 'female mature'); return w.sb.getPlayer(id)!; };
const post = (p: SpellBoxPlayer, job: string, grade: number) => {
  if (job === 'auror') p.updateSchool((s) => ({ ...s, newts: { ...s.newts, defence: 'O', charms: 'O', potions: 'O', transfiguration: 'O' } }));
  const r = p.setJob(job, grade);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  p.setDuty(true);
  return p;
};
const wiz = () => getWizengamot()!;
const auror = () => getAuror()!;
const notes = (id: number) => w.host.getPlayer(id)!.pushed('notify').map((n) => String(n.message));

let cbId = 9000;
/** Asks the server something as the page would, waiting out "slow down" and slow answers. */
async function call(source: number, name: string, input: unknown = {}): Promise<any> {
  const id = ++cbId;
  const player = w.host.getPlayer(source)!;
  void w.host.callClient(source, 'spellbox:cb', { id, name: `sb-wizengamot:${name}`, input });
  for (let i = 0; i < 800; i++) {
    await flush();
    const reply = player.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
    if (reply?.error === 'slow down') { await new Promise((r) => setTimeout(r, 1050)); return call(source, name, input); }
    if (reply) return reply.result ?? reply;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`no answer to ${name}`);
}
/** Answers the menu on someone's screen. */
async function answer(id: number, value: string | ((menu: any) => string)) {
  await flush();
  await new Promise((r) => setTimeout(r, 5));
  const menu = w.host.getPlayer(id)!.pushed('ui').at(-1);
  assert.ok(menu, `player ${id} has a menu open`);
  await w.host.callClient(id, 'spellbox:uiResult', { id: menu.id, value: typeof value === 'function' ? value(menu) : value });
  await flush();
  await new Promise((r) => setTimeout(r, 5));
}

/** The usual cast: 1 an Elder, 2 an Interrogator, 3 an advocate, 4 an Auror, 5 the accused. */
async function cast() {
  const elder = post(await adult(1), 'wizengamot', 2);
  const interrogator = post(await adult(2), 'wizengamot', 1);
  const advocate = post(await adult(3), 'advocate', 1);
  const officer = post(await adult(4), 'auror', 1);
  const accused = await adult(5);
  return { elder, interrogator, advocate, officer, accused };
}

describe('sb-wizengamot: who sits where', () => {
  it('adds both jobs with a boss at the top, and gives powers by rank and duty', async () => {
    await start();
    const jobs = w.sb.jobs.all();
    assert.equal(jobs.wizengamot!.grades['3']!.isBoss, true, 'the Chief Warlock runs the bench');
    assert.equal(jobs.advocate!.grades['2']!.isBoss, true, 'the Head of Chambers runs the advocates');
    const { elder, interrogator, advocate, officer, accused } = await cast();
    assert.deepEqual(wiz().powers(elder), ['record', 'prosecute', 'preside']);
    assert.deepEqual(wiz().powers(interrogator), ['record', 'prosecute']);
    assert.deepEqual(wiz().powers(advocate), ['defend']);
    assert.deepEqual(wiz().powers(officer), ['refer'], 'an Auror who can write a case can send it up');
    assert.deepEqual(wiz().powers(accused), []);
    elder.setDuty(false);
    assert.deepEqual(wiz().powers(elder), [], 'off duty');
    const chief = post(await adult(6), 'wizengamot', 3);
    assert.ok(wiz().can(chief, 'overturn'));
    assert.ok(auror().charges().some((c) => c.id === 'contempt'), 'the court brings its own charges to the Auror Office');
  });

  it('turns down a bad config and names the setting', () => {
    const bad = courtSchema.safeParse({ ...DEFAULTS, verdict: { mode: 'coin toss' }, defence: { job: 'wizengamot' } });
    assert.equal(bad.success, false);
    const paths = bad.success ? [] : bad.error.issues.map((i) => i.path.join('.'));
    assert.ok(paths.includes('verdict.mode') && paths.includes('defence.job'));
    assert.ok(courtSchema.safeParse({}).success, 'an empty file is all defaults');
  });
});

describe('sb-wizengamot: a trial from arrest to sentence', () => {
  it('runs the whole hearing and hands the sentence to the Auror Office', async () => {
    await start();
    const { elder, interrogator, advocate, officer, accused } = await cast();
    accused.money.add('purse', coins(200), 'test');
    const purse = accused.money.get('purse');

    const sent = await call(4, 'file', { citizenId: accused.citizenId, charges: ['theft', 'assault'], summary: 'Caught with the goblet.' });
    assert.ok(sent.ok, sent.reason);
    const ref = sent.ref as string;
    assert.match(ref, /^T-[A-Z0-9]{6}$/);
    assert.ok(notes(5).some((m) => m.includes(ref)), 'the accused is told');
    assert.equal((await call(5, 'file', { citizenId: officer.citizenId, charges: ['theft'] })).ok, false, 'not anyone can send people up');

    // No prosecutor, no hearing.
    assert.equal((await call(1, 'open', { ref })).ok, false);
    assert.ok((await call(2, 'take', { ref, side: 'prosecution' })).ok);
    assert.equal((await call(2, 'open', { ref })).ok, false, 'an Interrogator does not preside');

    // The advocate offers, the accused says yes.
    const offer = await call(3, 'take', { ref, side: 'defence' });
    assert.ok(offer.ok && offer.pending);
    await answer(5, 'yes');
    assert.equal((await wiz().get(ref))!.defender?.citizenId, advocate.citizenId);

    assert.ok((await call(2, 'exhibit', { ref, title: 'The goblet', body: 'Found in the satchel.' })).ok);
    assert.ok((await call(3, 'exhibit', { ref, title: 'A letter from the owner' })).ok);
    assert.equal((await call(4, 'exhibit', { ref, title: 'Not mine to add' })).ok, false, 'only the two sides put things before the court');

    const opened = await call(1, 'open', { ref });
    assert.ok(opened.ok, opened.reason);
    assert.equal(wiz().sessions().length, 1);
    assert.ok(notes(5).some((m) => m.includes('in session')), 'everyone in court hears it open');
    assert.equal(w.host.getPlayer(5)!.pushed('ui').at(-1)?.payload?.key ?? 'court', 'court', 'the hearing is on their HUD');

    // The plea: the accused answers on their own screen.
    assert.ok((await call(1, 'stage', { stage: 'plea' })).ok);
    await answer(5, 'not_guilty');
    assert.equal((await wiz().get(ref))!.plea, 'not_guilty');

    // An objection waits for the bench.
    assert.ok((await call(3, 'object', { ref, grounds: 'Hearsay' })).ok);
    assert.equal((await call(2, 'object', { ref })).ok, false, 'one at a time');
    assert.ok((await call(1, 'objection', { ruling: 'sustained' })).ok);

    const x = (await wiz().exhibits(ref))[0]!;
    assert.ok((await call(1, 'rule', { exhibit: x.ref, ruling: 'admitted' })).ok);
    assert.equal((await wiz().exhibits(ref))[0]!.ruling, 'admitted');
    assert.ok((await call(2, 'note', { ref, text: 'The accused laughed.' })).ok, 'a member with the record power writes it down');

    // Guilty of theft only, with a fine the bench set itself.
    const vaultBefore = advocate.money.get('gringotts');
    const v = await call(1, 'verdict', { convicted: ['theft'], outcome: 'fine', fine: coins(120), judgment: 'Let this be a lesson.' });
    assert.ok(v.ok, v.reason);
    const done = (await wiz().get(ref))!;
    assert.equal(done.status, 'closed');
    assert.equal(done.verdict, 'guilty');
    assert.deepEqual(done.convicted, ['theft']);
    assert.equal(done.sentence?.fine, coins(120));
    assert.equal(purse - accused.money.get('purse'), coins(120), 'the fine came out');
    const record = (await auror().record(accused.citizenId)).cases[0]!;
    assert.equal(record.ref, done.aurorCaseRef);
    assert.ok(record.officer.startsWith('the Wizengamot ('), 'the file is signed by the court');
    assert.deepEqual(record.charges, ['theft']);
    assert.equal(wiz().sessions().length, 0);
    assert.equal(advocate.money.get('gringotts') - vaultBefore, coins(15), 'legal aid for the defence');
    assert.equal(elder.citizenId.length > 0 && interrogator.citizenId.length > 0, true);
    const kinds = (await wiz().transcript(ref)).map((e) => e.kind);
    for (const k of ['filed', 'prosecutor', 'defender', 'exhibit', 'opened', 'stage', 'plea.not_guilty', 'objection', 'objection.sustained', 'ruling.admitted', 'note', 'verdict.guilty']) assert.ok(kinds.includes(k), `the record has ${k}`);
    assert.equal((await call(1, 'verdict', { convicted: [] })).ok, false, 'a closed case stays closed');
  });

  it('clears the accused: ropes off, wand back', async () => {
    const game = await start();
    const { officer, accused } = await cast();
    game.at(4, 0); game.at(5, 100);
    assert.ok((await auror().restrain(accused, officer)).ok);
    assert.ok(auror().takeWand(accused, officer).ok);
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['hexing'] })).ref as string;
    assert.equal((await wiz().get(ref))!.prosecutor?.name, 'Ada Pennyfeather', 'an Interrogator who files it prosecutes it');
    assert.ok((await call(1, 'open', { ref })).ok);
    assert.ok((await call(1, 'chains', { on: true })).ok);
    assert.ok(game.did.includes('hold 5 sb-wizengamot 100 150'), 'the chair holds them');
    const v = await call(1, 'verdict', { convicted: [], judgment: 'No case to answer.' });
    assert.ok(v.ok, v.reason);
    assert.equal((await wiz().get(ref))!.verdict, 'not_guilty');
    assert.ok(game.did.includes('release 5 sb-wizengamot'));
    assert.ok(!auror().isRestrained(accused) && auror().hasWand(accused));
    assert.equal((await auror().record(accused.citizenId)).cases.length, 0, 'nothing goes on their record');
  });

  it('sends the convicted to Azkaban for longer than an officer could, letting go of the chair first', async () => {
    const game = await start();
    const { accused } = await cast();
    const owner = await adult(9, 'acc-owner');
    game.at(9, 5000);
    await w.host.command(9, '/aurorplace azkaban');
    game.at(9, 0);
    assert.ok(owner);
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['assault'] })).ref as string;
    assert.ok((await call(1, 'open', { ref })).ok);
    assert.ok((await call(1, 'chains', { on: true })).ok);
    const v = await call(1, 'verdict', { convicted: ['assault'], outcome: 'azkaban', minutes: 99 });
    assert.ok(v.ok, v.reason);
    assert.equal((await wiz().get(ref))!.sentence?.minutes, 20, 'twice what the charge carries, and no more');
    assert.equal(auror().custody(accused.citizenId)?.kind, 'azkaban');
    assert.ok(game.did.indexOf('release 5 sb-wizengamot') < game.did.indexOf('teleport 5 5000'), 'the chains come off before they are taken away');
  });
});

describe('sb-wizengamot: the vote', () => {
  it('makes the bench put it to the members when enough are in court, and holds it to the result', async () => {
    await start({ verdict: { mode: 'auto', quorum: 3, voteSeconds: 10 } });
    const { accused } = await cast();
    post(await adult(6), 'wizengamot', 1);
    post(await adult(7), 'wizengamot', 2);
    post(await adult(8), 'wizengamot', 1);
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref as string;
    assert.ok((await call(1, 'open', { ref })).ok);
    assert.equal((await call(1, 'verdict', { convicted: ['theft'], outcome: 'caution' })).ok, false, 'not without a vote');

    // The prosecutor (2) gets no ballot. 1 convicts, 6, 7 and 8 clear.
    const voting = call(1, 'vote');
    await answer(1, 'convict');
    for (const id of [6, 7, 8]) await answer(id, 'clear');
    const r = await voting;
    assert.ok(r.ok, r.reason);
    assert.deepEqual(r.file.live.vote, { convict: 1, clear: 3, result: 'clear' });
    assert.equal(w.host.getPlayer(2)!.pushed('ui').filter((u) => u.kind === 'menu').length, 0, 'the prosecutor does not vote');
    assert.equal((await call(1, 'verdict', { convicted: ['theft'], outcome: 'caution' })).ok, false, 'the bench cannot convict against the vote');
    assert.ok((await call(1, 'verdict', { convicted: [] })).ok);
    assert.equal((await wiz().get(ref))!.verdict, 'not_guilty');
  });
});

describe('sb-wizengamot: appeals', () => {
  it('reserves a courtroom and its participants across concurrent openings', async () => {
    await start();
    const { interrogator, accused } = await cast();
    post(await adult(6), 'wizengamot', 3);
    await adult(9, 'acc-owner');
    await w.host.command(9, '/courtplace bench ten Ten');
    await w.host.command(9, '/courtplace bench eleven Eleven');
    const refs: string[] = [];
    for (let n = 0; n < 2; n++) {
      const filed = await wiz().file({ citizenId: accused.citizenId, charges: ['theft'], by: interrogator });
      assert.ok(filed.ok);
      refs.push(filed.case.ref);
    }
    const answers = await Promise.all([call(1, 'open', { ref: refs[0], room: 'ten' }), call(6, 'open', { ref: refs[1], room: 'ten' })]);
    assert.equal(answers.filter((r) => r.ok).length, 1);
    const winner = answers[0].ok ? 0 : 1;
    assert.deepEqual(wiz().sessions().map((s) => s.caseRef), [refs[winner]]);
    assert.equal((await wiz().get(refs[winner]!))?.status, 'session');
    assert.equal((await call(winner ? 1 : 6, 'open', { ref: refs[1 - winner], room: 'eleven' })).ok, false);
    assert.equal((await wiz().get(refs[1 - winner]!))?.status, 'filed');
  });

  it('charges once for concurrent appeals and rejects a repeat after restart', async () => {
    const game = await start();
    const { officer, accused } = await cast();
    accused.money.add('purse', coins(100), 'test');
    const street = await auror().charge({ citizenId: accused.citizenId, charges: ['hexing'], outcome: 'fine', by: officer });
    assert.ok(street.ok);
    const before = accused.money.get('purse');
    const ask = () => court.api.appeal({ caseRef: street.record.ref.toLowerCase(), grounds: 'I was not there.', by: accused });
    assert.equal((await Promise.all([ask(), ask()])).filter((r) => r.ok).length, 1);
    await court.stop();
    court = await register(withOwnDatabase(acrossResources(w.sb)), { world: game.world, clock: () => now, auror: () => getAuror() });
    assert.equal((await ask()).ok, false);
    assert.equal(before - accused.money.get('purse'), coins(10));
  });

  it('takes no fee on insert failure and never repeats an interrupted debit', async () => {
    await start();
    const { officer, accused } = await cast();
    accused.money.remove('purse', accused.money.get('purse'), 'test');
    accused.money.add('gringotts', coins(100), 'test');
    const street = await auror().charge({ citizenId: accused.citizenId, charges: ['hexing'], outcome: 'caution', by: officer });
    assert.ok(street.ok);
    const ask = () => court.api.appeal({ caseRef: street.record.ref, grounds: 'I was not there.', by: accused });
    const before = accused.money.get('gringotts');
    const insert = court.store.addCase;
    court.store.addCase = async () => { throw new Error('insert rejected'); };
    assert.equal((await ask()).ok, false);
    assert.equal(accused.money.get('gringotts'), before);
    court.store.addCase = insert;
    court.store.transition = async () => { throw new Error('lost after debit'); };
    assert.equal((await ask()).ok, false);
    assert.equal((await ask()).ok, false);
    assert.equal(before - accused.money.get('gringotts'), coins(10));
    assert.equal(JSON.parse((await court.store.reviews())[0].fee).account, 'gringotts');
  });

  for (const effect of ['charge', 'pardon', 'refund', 'warrant']) {
    it(`quarantines interruption after ${effect} and releases the room`, async () => {
      const game = await start({ verdict: { mode: 'judge' }, session: { absentAfterMinutes: 0 } });
      const { officer, accused } = await cast();
      post(await adult(6), 'wizengamot', 3);
      accused.money.add('purse', coins(100), 'test');
      const appeal = effect === 'pardon' || effect === 'refund';
      let ref: string;
      if (appeal) {
        const street = await auror().charge({ citizenId: accused.citizenId, charges: ['hexing'], outcome: 'fine', by: officer });
        assert.ok(street.ok);
        ref = (await call(5, 'appeal', { caseRef: street.record.ref, grounds: 'I was not there.' })).ref;
      } else {
        ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref;
      }
      if (effect === 'warrant') {
        game.at(5, 90000);
        assert.ok((await call(6, 'summon', { ref })).ok);
      }
      assert.ok((await call(6, 'open', { ref, absent: true })).ok);
      const transition = court.store.transition.bind(court.store);
      court.store.transition = async (key, from, status, audit: any) => {
        if (!audit.pending && Object.keys(audit.results).some((k) => k.startsWith(effect))) throw new Error('interrupted');
        await transition(key, from, status, audit);
      };
      const result = await call(6, 'verdict', { overturn: true, convicted: ['theft'], outcome: 'fine', warrant: true });
      assert.equal(result.ok, false);
      assert.equal(wiz().sessions().length, 0);
      await court.store.resetSessions();
      assert.equal(await court.store.caseByRef(ref), undefined);
      assert.ok(JSON.parse((await court.store.reviews())[0].audit).pending.startsWith(effect));
    });
  }

  it('takes the fee, waits for the Chief Warlock, and an overturned conviction is pardoned and refunded', async () => {
    await start({ verdict: { mode: 'judge' } });
    const { officer, accused } = await cast();
    const chief = post(await adult(6), 'wizengamot', 3);
    accused.money.add('purse', coins(100), 'test');
    const purse = accused.money.get('purse');
    const vault = accused.money.get('gringotts');
    const street = await auror().charge({ citizenId: accused.citizenId, charges: ['hexing'], outcome: 'fine', by: officer });
    assert.ok(street.ok);
    assert.equal(purse - accused.money.get('purse'), coins(25));

    const state = (await call(5, 'state')).state;
    assert.deepEqual(state.appealable.map((a: any) => a.ref), [street.record.ref]);
    assert.equal((await call(5, 'appeal', { caseRef: street.record.ref, grounds: 'no' })).ok, false, 'needs real grounds');
    const lodged = await call(5, 'appeal', { caseRef: street.record.ref, grounds: 'I was in the Three Broomsticks all night.' });
    assert.ok(lodged.ok, lodged.reason);
    assert.equal(purse - accused.money.get('purse'), coins(35), 'the fee');
    assert.equal((await call(5, 'appeal', { caseRef: street.record.ref, grounds: 'Once more, with feeling.' })).ok, false, 'only once');
    const ref = lodged.ref as string;
    assert.equal((await wiz().get(ref))!.kind, 'appeal');

    assert.equal((await call(1, 'open', { ref })).ok, false, 'an Elder does not hear appeals');
    assert.ok((await call(6, 'open', { ref })).ok);
    const v = await call(6, 'verdict', { overturn: true, judgment: 'The landlord vouches for them.' });
    assert.ok(v.ok, v.reason);
    assert.equal((await wiz().get(ref))!.verdict, 'overturned');
    assert.ok((await auror().record(accused.citizenId)).cases[0]!.pardonedAt, 'pardoned on the Auror record');
    assert.equal(accused.money.get('gringotts') - vault, coins(25), 'the fine comes back to the vault');
    assert.ok(chief);
  });
});

describe('sb-wizengamot: hearing a case without the accused', () => {
  it('needs a summons and a wait, cannot lock them up, and can put out a warrant', async () => {
    const game = await start();
    const { accused } = await cast();
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref as string;
    game.at(5, 90_000); // nowhere near the courtroom
    assert.equal((await call(1, 'open', { ref })).ok, false, 'not summoned yet');
    assert.ok((await call(1, 'summon', { ref })).ok);
    assert.equal((await call(1, 'open', { ref })).ok, false, 'give them time');
    now += 6 * 60_000;
    const ask = await call(1, 'open', { ref });
    assert.equal(ask.ok, false);
    assert.equal(ask.confirmAbsent, true, 'the bench is asked first');
    assert.ok((await call(1, 'open', { ref, absent: true })).ok);
    assert.equal(wiz().sessions()[0]!.absent, true);
    assert.equal((await call(1, 'verdict', { convicted: ['theft'], outcome: 'azkaban' })).ok, false, 'nobody to take away');
    const v = await call(1, 'verdict', { convicted: ['theft'], outcome: 'fine', warrant: true });
    assert.ok(v.ok, v.reason);
    assert.equal((await auror().wanted()).filter((x) => x.citizenId === accused.citizenId).length, 1, 'a warrant is out');
  });

  it('takes someone who answers a summons to the dock', async () => {
    const game = await start();
    const { accused } = await cast();
    await adult(9, 'acc-owner');
    game.at(9, 700);
    await w.host.command(9, '/courtplace dock');
    game.at(9, 0);
    await w.host.command(9, '/courtplace bench ten Courtroom Ten');
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref as string;
    game.at(5, 90_000);
    assert.ok((await call(1, 'summon', { ref })).ok);
    await answer(5, 'go');
    assert.ok(game.did.includes('teleport 5 700'));
    assert.ok((await call(1, 'open', { ref })).ok, 'they are in court now');
  });
});

describe('sb-wizengamot: when things go wrong mid-hearing', () => {
  it('adjourns when the bench leaves, and the case goes back on the list', async () => {
    await start();
    const { accused } = await cast();
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref as string;
    assert.ok((await call(1, 'open', { ref })).ok);
    assert.equal((await wiz().get(ref))!.status, 'session');
    w.host.leave(1);
    await flush();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(wiz().sessions().length, 0);
    assert.equal((await wiz().get(ref))!.status, 'filed');
    assert.ok((await wiz().docket()).some((c) => c.ref === ref));
  });

  it('fines for contempt through the Auror Office, and lets the prosecution withdraw', async () => {
    await start();
    const { accused } = await cast();
    const heckler = await adult(6);
    heckler.money.add('purse', coins(50), 'test');
    const purse = heckler.money.get('purse');
    const ref = (await call(2, 'file', { citizenId: accused.citizenId, charges: ['theft'] })).ref as string;
    assert.ok((await call(1, 'open', { ref })).ok);
    const c = await call(1, 'contempt', { citizenId: heckler.citizenId });
    assert.ok(c.ok, c.reason);
    assert.equal(purse - heckler.money.get('purse'), coins(25));
    assert.equal((await call(1, 'contempt', { citizenId: heckler.citizenId })).ok, false, 'not twice in a minute');
    assert.ok((await call(2, 'withdraw', { ref, reason: 'The witness has vanished.' })).ok);
    assert.equal((await wiz().get(ref))!.verdict, 'withdrawn');
    assert.equal(wiz().sessions().length, 0);
  });
});

describe('sb-wizengamot: its words', () => {
  const server = fs.readFileSync(path.resolve(import.meta.dirname, '../resources/sb-wizengamot/server/register.ts'), 'utf8');
  const page = fs.readFileSync(path.resolve(import.meta.dirname, '../resources/sb-wizengamot/ui/app.ts'), 'utf8');
  const has = (key: string) => Object.prototype.hasOwnProperty.call(en, key);

  it('has English for every line the server and the page can say', () => {
    const missing = new Set<string>();
    // tr(p, 'a.b') and tr(p, cond ? 'a.b' : 'c.d') on the server; t('court...') anywhere.
    for (const m of server.matchAll(/\btr\((?:[^()']|\([^()]*\))*?((?:'[A-Za-z_.]+'(?:\s*:\s*)?)+)/g)) for (const k of m[1]!.matchAll(/'([A-Za-z_.]+)'/g)) if (!m[0].includes(`=== '${k[1]}'`) && !has(`court.${k[1]}`)) missing.add(`court.${k[1]}`);
    for (const src of [server, page]) for (const m of src.matchAll(/'(court\.[A-Za-z_.]+)'/g)) if (!has(m[1]!)) missing.add(m[1]!);
    assert.deepEqual([...missing], []);
  });

  it('has every family of lines that is put together at run time', () => {
    const stages = ['opening', 'plea', 'prosecution', 'defence', 'closing', 'deliberation'];
    const verdicts = ['guilty', 'not_guilty', 'dismissed', 'withdrawn', 'upheld', 'overturned'];
    const want = [
      ...stages.flatMap((s) => [`court.stage.${s}`, `court.stage.announce.${s}`]),
      ...verdicts.flatMap((v) => [`court.closed.${v}`, `court.log.verdict.${v}`, `court.ui.verdict.${v}`]),
      ...['caution', 'fine', 'cell', 'azkaban'].map((o) => `court.ui.outcome.${o}`),
      ...['owl', 'held', 'told', 'asked'].map((s) => `court.ui.summoned.${s}`),
      ...['trial', 'appeal'].flatMap((k) => [`court.ui.voteResult.${k}.convict`, `court.ui.voteResult.${k}.clear`]),
      'court.vote.result.convict', 'court.vote.result.clear', 'court.vote.result.appeal.convict', 'court.vote.result.appeal.clear',
      'court.plea.guilty', 'court.plea.not_guilty', 'court.plea.mute', 'court.exhibit.admitted', 'court.exhibit.struck',
      'court.objection.sustained', 'court.objection.overruled', 'court.session.adjourned', 'court.session.adjournedLeft',
    ];
    // Every kind of line the record is written with has words for the page.
    for (const m of server.matchAll(/store\.write\([^,]+,[^,]+, '([a-z_.]+)'/g)) want.push(`court.log.${m[1]}`);
    for (const k of ['plea.guilty', 'plea.not_guilty', 'ruling.admitted', 'ruling.struck', 'objection.sustained', 'objection.overruled', 'unprosecutor', 'undefender']) want.push(`court.log.${k}`);
    assert.deepEqual(want.filter((k) => !has(k)), []);
  });
});
