import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSchool, getSpells } from '@spellbox/sdk';
import { defaultPlaces, defaultSchool } from '../resources/sb-school/server/defaults.js';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
const start = async (options?: Parameters<typeof boot>[0]) => { w = await boot(options); return w; };
afterEach(async () => { await w?.stop(); });
/** No classroom marked, so nobody has to stand anywhere (these tests have no world positions). */
const unplaced = Object.fromEntries(Object.entries(defaultPlaces).map(([id, p]) => [id, { label: p.label, position: null, radius: p.radius, region: '' }]));

describe('spell locking', () => {
  it('sends the spell policy on load, and relocks a revoked spell', async () => {
    await start({ spells: { starterSpells: ['Lumos'] } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    assert.deepEqual(c.pushed('spellPolicy').at(-1), { lock: true, known: ['Lumos'], relock: [] }, 'starter spells are known from day one');
    getSpells()!.grant(p, 'Accio');
    assert.deepEqual(c.pushed('spellPolicy').at(-1).known, ['Lumos', 'Accio']);
    getSpells()!.revoke(p, 'Lumos');
    assert.deepEqual(c.pushed('spellPolicy').at(-1), { lock: true, known: ['Accio'], relock: ['Lumos'] });
  });

  it('can be turned off', async () => {
    await start({ spells: { lockSpells: false } });
    const c = await playable(w);
    assert.equal(c.pushed('spellPolicy').at(-1).lock, false);
  });
});

describe('classes', () => {
  it('runs a class: students attend, get the theory, practise, and earn points', async () => {
    await start({ places: unplaced });
    const student = await playable(w, 1, 'acc-1');
    const prof = w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(1, '/attend');
    assert.match(student.chat.at(-1)!, /None of your classes are running/);

    await w.host.command(2, '/class start charms lumos');
    assert.match(student.pushed('notify').at(-1).message, /Wand-Lighting Charm is starting/);
    await w.host.command(1, '/attend');
    assert.match(student.pushed('notify').at(-1).message, /take your seat in Charms/);
    await w.host.command(1, '/attend');
    assert.match(student.chat.at(-1)!, /already in class/);

    await w.host.command(2, '/class end charms pass');
    assert.match(prof.chat.at(-1)!, /1 attended, 1 passed/);
    const p = w.sb.getPlayer(1)!;
    assert.equal(p.data.school.housePoints, 5, 'attendance points');
    assert.equal(getSpells()!.has(p, 'Lumos'), false, 'theory alone does not teach the spell');
    const practice = student.pushed('sb-school:practice').at(-1);
    assert.equal(practice.spell, 'Lumos', 'the wand lesson is sent to the client');

    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-school:practiced', input: { token: practice.token, status: 'completed' } });
    assert.deepEqual(p.data.school.lessonsPassed.charms, ['lumos']);
    assert.ok(getSpells()!.has(p, 'Lumos'), 'practice taught the spell');
    assert.equal(student.pushed('learnSpell').length, 0, "the game's lesson isn't played a second time");
  });

  it('lets a fumbled practice be tried again with /practice', async () => {
    await start({ school: { day: { enabled: false }, learning: { practiceCooldownSeconds: 0 } }, places: unplaced });
    const student = await playable(w, 1, 'acc-1');
    w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, '/class start defence petrificus');
    await w.host.command(1, '/attend');
    await w.host.command(2, '/class end defence pass');
    const first = student.pushed('sb-school:practice').at(-1);
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-school:practiced', input: { token: first.token, status: 'failed' } });
    assert.match(student.pushed('notify').at(-1).message, /Not quite/);
    assert.equal(getSpells()!.has(w.sb.getPlayer(1)!, 'PetrificusTotalus'), false);

    await w.host.command(1, '/practice');
    const again = student.pushed('sb-school:practice').at(-1);
    assert.notEqual(again.token, first.token);
    await w.host.callClient(1, 'spellbox:cb', { id: 2, name: 'sb-school:practiced', input: { token: first.token, status: 'completed' } });
    assert.equal(getSpells()!.has(w.sb.getPlayer(1)!, 'PetrificusTotalus'), false, 'an old attempt cannot be replayed');
    await w.host.callClient(1, 'spellbox:cb', { id: 3, name: 'sb-school:practiced', input: { token: again.token, status: 'completed' } });
    assert.ok(getSpells()!.has(w.sb.getPlayer(1)!, 'PetrificusTotalus'));
  });

  it('passes a lesson with no spell on the theory alone', async () => {
    await start({ places: unplaced });
    await playable(w, 1, 'acc-1');
    w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, '/class start potions cure_boils');
    await w.host.command(1, '/attend');
    await w.host.command(2, '/class end potions pass');
    assert.deepEqual(w.sb.getPlayer(1)!.data.school.lessonsPassed.potions, ['cure_boils']);
  });

  it("only tells students who take the subject, and won't let others in", async () => {
    await start({ places: unplaced });
    const student = await playable(w, 1, 'acc-1');
    w.host.join(2, 'acc-owner');
    await flush();
    const before = student.pushed('notify').length;
    await w.host.command(2, '/class start arithmancy');
    assert.equal(student.pushed('notify').length, before, 'first years do not take arithmancy');
    assert.equal(getSchool()!.classes.attend(w.sb.getPlayer(1)!, 'arithmancy').ok, false);
  });

  it('closes a class when the professor leaves', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, '/class start potions');
    assert.equal(getSchool()!.classes.running().length, 1);
    w.host.leave(2);
    await flush();
    assert.equal(getSchool()!.classes.running().length, 0);
  });

  it('refuses a subjects.json that teaches one spell in two subjects', async () => {
    const { register } = await import('../resources/sb-school/server/register.js');
    const fs = await import('node:fs');
    const path = await import('node:path');
    await start({ resources: ['sb-characters'] });
    const dir = path.join(w.dir, 'dup');
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'subjects.json'), JSON.stringify({
      charms: { label: 'Charms', years: [1], core: true, lessons: [{ id: 'a', label: 'A', year: 1, grantsSpell: 'Accio' }] },
      defence: { label: 'Defence', years: [1], core: true, lessons: [{ id: 'b', label: 'B', year: 1, grantsSpell: 'Accio' }] },
    }));
    await assert.rejects(register(w.sb, { resourceDir: dir, config: { day: { enabled: false } }, places: {} }), /Accio in both charms\/a and defence\/b/);
  });
});

describe('fixed timetable extras', () => {
  // Monday 18:55 local time, five minutes before Charms.
  const monday = () => new Date(2026, 11, 14, 18, 55);
  const timetable = [
    { day: 'monday', time: '19:00', subject: 'charms', room: 'Charms Classroom' },
    { day: 'saturday', time: '18:00', subject: 'flying', room: 'the Quidditch pitch', years: [1] },
    { day: 'sunday', time: '21:00', subject: 'astronomy', room: 'the Astronomy Tower' },
  ];

  it('lists the next classes and reminds students five minutes before', async () => {
    await start({ now: monday, school: { day: { enabled: false }, timetable } });
    const c = await playable(w);
    assert.match(c.pushed('notify').at(-1).message, /Next class: Charms, in 5 min/);
    const t = getSchool()!.timetable(1);
    assert.equal(t[0]!.subject, 'charms');
    assert.ok(!getSchool()!.timetable(2).some((e) => e.subject === 'flying'), 'flying is first years only');

    w.school!.remind();
    assert.match(c.pushed('notify').at(-1).message, /Charms starts in 5 minutes in Charms Classroom/);
    await w.host.command(1, '/timetable');
    assert.ok(c.chat.some((l) => /Special: Sunday 21:00: Astronomy/.test(l)) || c.chat.some((l) => /Special: Saturday/.test(l)));
  });

  it('refuses a timetable slot for a subject that does not exist', async () => {
    await assert.rejects(boot({ school: { timetable: [{ day: 'monday', time: '10:00', subject: 'muggle_studies' }] } }), /muggle_studies/);
  });
});

describe('the House Cup', () => {
  it('crowns the winner, keeps the result and starts a new term', async () => {
    await start();
    const c = await playable(w, 1, 'acc-1');
    const head = w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, '/points 1 30 top marks');
    await flush();
    await w.host.command(1, '/housecup end');
    assert.match(c.chat.at(-1)!, /permission/, 'students cannot end the term');

    let won: string[] = [];
    w.sb.on('school:houseCupWon', (winners) => { won = winners; });
    await w.host.command(2, '/housecup end');
    assert.deepEqual(won, ['Ravenclaw']);
    assert.match(c.pushed('notify').at(-1).message, /Ravenclaw wins the House Cup with 30 points! Well done!/);
    assert.match(head.chat.at(-1)!, /Winner: Ravenclaw/);
    assert.equal((await getSchool()!.housePoints()).Ravenclaw, 0, 'new term, fresh points');
    const history = await getSchool()!.houseCup.history();
    assert.equal(history.length, 1);
    assert.equal(history[0]!.standings.Ravenclaw, 30);
    await w.host.command(1, '/housecup');
    assert.match(c.chat.at(-1)!, /Past winners: Ravenclaw/);
  });

  it('shares the cup on a tie', async () => {
    await start();
    w.host.join(2, 'acc-owner');
    await flush();
    const r = await getSchool()!.houseCup.end('test');
    assert.deepEqual(r.winners, ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin']);
  });
});

describe('prefects', () => {
  it('lets prefects give a few points, but not to themselves', async () => {
    await start();
    const prefect = await playable(w, 1, 'acc-1');
    await playable(w, 2, 'acc-2');
    const staff = w.host.join(3, 'acc-owner');
    await flush();

    await w.host.command(1, '/prefect 2 5 helping a first year');
    assert.match(prefect.chat.at(-1)!, /Only prefects/);
    await w.host.command(3, '/schoolrole 1 add prefect');
    assert.match(staff.chat.at(-1)!, /Done/);

    await w.host.command(1, '/prefect 2 20 bribery');
    assert.match(prefect.chat.at(-1)!, /at most 5/);
    await w.host.command(1, '/prefect 1 5 being brilliant');
    assert.match(prefect.chat.at(-1)!, /themselves/);
    await w.host.command(1, '/prefect 2 -3 running in the corridor');
    assert.equal(w.sb.getPlayer(2)!.data.school.housePoints, -3);
  });

  it('hands out detention, and only staff clear it', async () => {
    await start();
    const prefect = await playable(w, 1, 'acc-1');
    const victim = await playable(w, 2, 'acc-2');
    w.host.join(3, 'acc-owner');
    await flush();
    await w.host.command(3, '/schoolrole 1 add prefect');

    await w.host.command(1, '/detention 2 out after curfew');
    assert.match(victim.pushed('notify').at(-1).message, /Detention! out after curfew/);
    assert.equal(w.sb.getPlayer(2)!.metadata.get<{ reason: string }>('school:detention')?.reason, 'out after curfew');
    await w.host.command(1, '/detention clear 2');
    assert.match(prefect.chat.at(-1)!, /Only staff/);
    await w.host.command(3, '/detention clear 2');
    assert.equal(w.sb.getPlayer(2)!.metadata.get('school:detention'), undefined);
  });
});
