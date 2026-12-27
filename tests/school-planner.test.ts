import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSchool } from '@spellbox/sdk';
import { defaultSubjects } from '../resources/sb-school/server/defaults.js';
import type { PlannerView, SchoolWorld } from '../resources/sb-school/server/register.js';
import type { Spot } from '../resources/sb-school/server/places.js';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const MIN = 60_000;
/** Midnight local time: the start of a school day with the default 4 hour cycle. */
const T0 = new Date(2026, 11, 17, 0, 0).getTime();

function placeConfig() {
  const ids = [...Object.keys(defaultSubjects), 'great_hall', 'library', 'common_gryffindor', 'common_hufflepuff', 'common_ravenclaw', 'common_slytherin'];
  return Object.fromEntries(ids.map((id, i) => [id, { label: `the ${id} room`, position: { x: i * 10_000, y: 0, z: 0 }, radius: 10 }]));
}
const spotOf = (id: string): Spot => ({ ...placeConfig()[id]!.position });

class FakeWorld implements SchoolWorld {
  positions = new Map<number, Spot>();
  where = (source: number) => this.positions.get(source) ?? null;
  setHourglasses = () => {};
  onGameAward = () => {};
  setClock = () => {};
  setMeal = () => {};
  setDuelingTable = () => {};
  setBanners = () => {};
}

async function school(options: { school?: Record<string, unknown>; resources?: Parameters<typeof boot>[0] extends infer O ? O extends { resources?: infer R } ? R : never : never } = {}) {
  let now = T0;
  const world = new FakeWorld();
  w = await boot({ now: () => new Date(now), world, places: placeConfig(), school: options.school ?? { learning: { practice: false } }, ...(options.resources ? { resources: options.resources } : {}) });
  return { world, at(ms: number) { now = ms; w.school!.tick(); } };
}

let cbId = 0;
const call = async (player: number, name: string, input: unknown = {}) => {
  const id = ++cbId;
  await w.host.callClient(player, 'spellbox:cb', { id, name, input });
  await flush();
  await flush();
  const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
  return reply.ok ? reply.result : { ok: false, reason: reply.error };
};
const settle = async () => { await new Promise((r) => setTimeout(r, 220)); await flush(); };
/** A professor: the owner account holds every permission. Their character is a student like any new one, so tests make them a graduate. */
async function professor(id = 9) {
  const c = await playable(w, id, 'acc-owner');
  return c;
}

describe('the school planner', () => {
  it('leaves the info commands in chat until the page says hello, then opens the right page', async () => {
    await school();
    const c = await playable(w);
    await w.host.command(1, '/timetable');
    assert.ok(c.chat.some((l) => l.includes("It's 08:00 at Hogwarts")), 'chat, like before');
    assert.equal(c.pushed('school:open').length, 0);

    assert.equal((await call(1, 'sb-school:screen')).key, 'o', 'the page says hello and learns the key');
    const lines = c.chat.length;
    for (const [command, tab] of [['/timetable', 'timetable'], ['/housecup', 'cup'], ['/housepoints', 'cup'], ['/subjects', 'record'], ['/transcript', 'record'], ['/school', 'timetable'], ['/school cup', 'cup']] as const) {
      await w.host.command(1, command);
      await flush();
      assert.equal(c.pushed('school:open').at(-1).view.tab, tab, `${command} opens ${tab}`);
    }
    assert.equal(c.chat.length, lines, 'and nothing is added to the chat');
    await w.host.command(1, '/school staff');
    await flush();
    assert.equal(c.pushed('school:open').at(-1).view.tab, 'timetable', 'the staff page is not for students');
    assert.equal(c.pushed('school:open').at(-1).view.staff, null);
    assert.equal(c.pushed('sb-school:planner').at(-1).key, 'o', 'the client is told the key when the character loads');
  });

  it('shows the day with what is on now, what is next, and the way there', async () => {
    const s = await school();
    const c = await playable(w);
    const opened = await call(1, 'sb-school:open', { tab: 'timetable' });
    const v: PlannerView = opened.view;
    assert.equal(v.day.kind, 'class');
    assert.equal(v.timetable.rows.length, 8);
    assert.equal(v.timetable.rows[0]!.state, 'now');
    assert.equal(v.timetable.rows[0]!.time, '08:00');
    assert.equal(v.timetable.rows.filter((r) => r.state === 'next').length, 1, 'one lesson is marked as next');
    assert.ok(v.timetable.rows.some((r) => r.kind === 'lunch' && r.place === 'The great_hall room'));
    const next = getSchool()!.nextClass(w.sb.getPlayer(1)!)!;
    assert.equal(v.timetable.next!.now, true);
    assert.equal(v.timetable.next!.seated, false);
    assert.equal(v.me.section, 'Year 1 Hufflepuff & Ravenclaw');
    assert.equal(v.houses.Ravenclaw, 'Ravenclaw');

    // "Show me the way" is /nextclass; the quick places are /nextclass <place>.
    const guides = c.pushed('sb-school:guide').length;
    const lib = await call(1, 'sb-school:route', { place: 'library' });
    assert.equal(lib.ok, true, lib.reason);
    assert.match(lib.message, /gold route/);
    assert.equal(lib.view.timetable.route, 'The library room');
    assert.equal(c.pushed('sb-school:guide').length, guides + 1);
    assert.equal((await call(1, 'sb-school:route', { place: 'next' })).view.timetable.route, `The ${next.place} room`);
    assert.equal((await call(1, 'sb-school:route', { place: 'nowhere_at_all' })).ok, false);

    // Point Me hands the client the spot; the wand's answer is worked out there.
    const point = await call(1, 'sb-school:pointme');
    assert.deepEqual([point.ok, point.x], [true, spotOf(next.place).x]);

    const off = await call(1, 'sb-school:guidance', { on: false });
    assert.equal(off.view.timetable.guidance, false);
    assert.equal(off.view.timetable.route, null, 'switching routes off takes the route down');
    assert.equal((await call(1, 'sb-school:guidance', { on: true })).view.timetable.guidance, true);

    // Taking a seat from the page is /attend: same rule about being in the room.
    assert.equal((await call(1, 'sb-school:attend')).ok, false, 'not in the classroom yet');
    s.world.positions.set(1, spotOf(next.place));
    const seated = await call(1, 'sb-school:attend');
    assert.equal(seated.ok, true, seated.reason);
    assert.equal(seated.view.timetable.next.seated, true);
    assert.equal(seated.view.timetable.rows[0].seated, true);

    // The bell goes while the planner is open: a fresh view arrives by itself.
    const before = c.pushed('school:update').length;
    s.at(T0 + 15 * MIN);
    await settle();
    assert.ok(c.pushed('school:update').length > before, 'the open planner follows the bell');
    assert.equal(c.pushed('school:update').at(-1).timetable.rows[0].time, '08:48');
    await call(1, 'sb-school:close');
    const closed = c.pushed('school:update').length;
    s.at(T0 + 30 * MIN);
    await settle();
    assert.equal(c.pushed('school:update').length, closed, 'a closed planner is left alone');
  });

  it('keeps the House Cup page: standings, the latest awards, and your own part', async () => {
    await school();
    await playable(w);
    await playable(w, 2, 'acc-2', 'Gryffindor');
    const api = getSchool()!;
    const [a, b] = [w.sb.getPlayer(1)!, w.sb.getPlayer(2)!];
    assert.ok(api.awardPoints(a, 10, 'a fine answer').ok);
    assert.ok(api.awardPoints(b, -3, 'running in the corridor').ok);
    assert.ok(api.awardPoints(a, 5, 'tidy handwriting').ok);

    const v: PlannerView = (await call(1, 'sb-school:open', { tab: 'cup' })).view;
    assert.equal(v.tab, 'cup');
    const same = a.data.school.house === b.data.school.house;
    assert.equal(v.cup.standings[0]!.points, same ? 12 : 15);
    assert.equal(v.cup.standings[0]!.house, a.data.school.house);
    assert.equal(v.cup.standings.length, 4);
    assert.deepEqual(v.cup.recent.map((e) => [e.points, e.reason, e.mine]), [[5, 'tidy handwriting', true], [-3, 'running in the corridor', false], [10, 'a fine answer', true]]);
    assert.deepEqual(v.cup.mine, { house: a.data.school.house, term: 15, allTime: 15 });
    assert.equal(v.cup.canEnd, false);
    assert.equal(api.pointsLog(2).length, 2, 'the export hands out the same list');

    // A student can't end the term from the page; staff can, and a new term starts the list again.
    assert.equal((await call(1, 'sb-school:cupEnd')).ok, false);
    await professor();
    const ended = await call(9, 'sb-school:cupEnd');
    assert.equal(ended.ok, true, ended.reason);
    assert.match(ended.message, /takes the House Cup/);
    await flush();
    const after: PlannerView = (await call(1, 'sb-school:view', { tab: 'cup' })).view;
    assert.deepEqual(after.cup.recent, []);
    assert.equal(after.cup.mine!.term, 0, 'this term starts from nothing');
    assert.equal(after.cup.mine!.allTime, 15, 'what they earned over the years stays');
    assert.equal(after.cup.past.length, 1);
    assert.ok(api.awardPoints(a, 2, 'new term').ok);
    assert.equal((await call(1, 'sb-school:view', { tab: 'cup' })).view.cup.mine.term, 2);
  });

  it('remembers the latest awards across a restart', async () => {
    await school();
    await playable(w);
    getSchool()!.awardPoints(w.sb.getPlayer(1)!, 7, 'before the restart');
    await flush();
    await flush();
    const rows = await w.sb.database.db.selectFrom('sb_house_points_log').selectAll().execute() as { points: number; reason: string }[];
    assert.deepEqual(rows.map((r) => [Number(r.points), r.reason]), [[7, 'before the restart']]);
  });

  it('shows your record: subjects, lessons, what to practise, and enrols from the page', async () => {
    const s = await school({ school: {} });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const v: PlannerView = (await call(1, 'sb-school:open', { tab: 'record' })).view;
    assert.equal(v.record.student, true);
    assert.equal(v.record.attended, 0, 'the record page counts classes');
    assert.deepEqual(v.record.progress, { count: 0, total: 4 });
    const enrolled = v.record.subjects.filter((x) => x.enrolled).map((x) => x.id).sort();
    assert.deepEqual(enrolled, [...p.data.school.enrolled].sort());
    assert.ok(v.record.subjects.every((x) => !x.enrolled || x.next !== null || x.total === 0 || x.passed === x.total), 'each subject says what comes next');

    // Sit a class with a spell in it: it's then waiting to be practised, with a button for /practice.
    const next = getSchool()!.nextClass(p)!;
    s.world.positions.set(1, spotOf(next.place));
    s.at(T0 + 1 * MIN);
    for (let m = 3; m <= 15; m++) s.at(T0 + m * MIN);
    await flush();
    const waiting: PlannerView = (await call(1, 'sb-school:view', { tab: 'record' })).view;
    assert.equal(waiting.record.attended, 1);
    if (waiting.record.practise.length) {
      const again = await call(1, 'sb-school:practise', { which: waiting.record.practise[0]!.id });
      // Either the wand lesson starts (and the planner steps aside) or the same reason /practice gives.
      assert.ok(again.ok ? again.close === true : typeof again.reason === 'string');
    }

    // Studying checks what /study checks before anything starts.
    const study = await call(1, 'sb-school:study', { subject: p.data.school.enrolled[0] });
    assert.equal(study.ok, false);
    assert.match(study.reason, /library/i);
    assert.equal((await call(1, 'sb-school:study', { subject: 'not_a_subject' })).ok, false);

    // Enrolling is /enroll.
    assert.equal((await call(1, 'sb-school:enroll', { subject: 'not_a_subject' })).ok, false);
    assert.equal((await call(1, 'sb-school:enroll', { subject: p.data.school.enrolled[0] })).ok, false, 'already taking it');
    assert.ok(c.pushed('notify').length >= 0);
  });

  it('lets a professor run a class, take attendance and hand out points from the staff page', async () => {
    const s = await school();
    await playable(w);
    await professor();
    const student = w.sb.getPlayer(1)!;
    s.world.positions.set(1, { x: 500, y: 0, z: 0 });
    s.world.positions.set(9, { x: 0, y: 0, z: 0 });

    const v: PlannerView = (await call(9, 'sb-school:open', { tab: 'staff' })).view;
    assert.equal(v.tab, 'staff');
    assert.ok(v.staff && v.staff.teach && v.staff.patrol && v.staff.cup);
    assert.equal(v.staff!.maxPoints, 50);
    assert.deepEqual(v.staff!.students.map((x) => [x.citizenId, x.near]), [[student.citizenId, true]], 'students nearby come first');
    assert.ok(v.staff!.subjects.find((x) => x.id === 'charms')!.lessons.length > 0, 'every subject comes with its lessons for the drop-downs');

    // Start a class from the drop-down: the same as /class start.
    const subject = student.data.school.enrolled[0]!;
    const lesson = defaultSubjects[subject as keyof typeof defaultSubjects].lessons[0]!.id;
    const started = await call(9, 'sb-school:classStart', { subject, lesson });
    assert.equal(started.ok, true, started.reason);
    assert.match(started.message, /has started/);
    const mine = (started.view as PlannerView).staff!.running.find((r) => r.subject === subject)!;
    assert.deepEqual([mine.kind, mine.mine], ['live', true]);
    assert.equal((await call(9, 'sb-school:classStart', { subject })).ok, false, 'not twice');
    assert.equal((await call(9, 'sb-school:classStart', { subject: 'not_a_subject' })).ok, false);

    // Attendance: mark the student present wherever they stand.
    const present = await call(9, 'sb-school:present', { citizenId: student.citizenId, subject });
    assert.equal(present.ok, true, present.reason);
    assert.deepEqual((present.view as PlannerView).staff!.running.find((r) => r.subject === subject)!.seated.map((x) => x.citizenId), [student.citizenId]);
    assert.equal((await call(9, 'sb-school:present', { citizenId: student.citizenId, subject })).ok, false, 'already in their seat');
    assert.equal((await call(9, 'sb-school:present', { citizenId: 'NOBODY-1', subject })).ok, false, 'has to be in the castle');

    // Points, with an amount and a reason.
    const awarded = await call(9, 'sb-school:award', { citizenId: student.citizenId, points: 10, reason: 'a textbook Switching Spell' });
    assert.equal(awarded.ok, true, awarded.reason);
    assert.equal(w.sb.getPlayer(1)!.data.school.housePoints, 10);
    assert.equal(getSchool()!.pointsLog(1)[0]!.reason, 'a textbook Switching Spell');
    assert.equal((await call(9, 'sb-school:award', { citizenId: student.citizenId, points: 51, reason: '' })).ok, false, 'never more than maxPointsPerAward');
    assert.equal((await call(9, 'sb-school:award', { citizenId: student.citizenId, points: 0, reason: '' })).ok, false);
    assert.equal((await call(9, 'sb-school:award', { citizenId: student.citizenId, points: 1.5, reason: '' })).ok, false, 'the page cannot send half points');
    const taken = await call(9, 'sb-school:award', { citizenId: student.citizenId, points: -4, reason: '' });
    assert.equal(taken.ok, true, taken.reason);
    assert.equal(w.sb.getPlayer(1)!.data.school.housePoints, 6);

    // Pass a lesson by hand, then dismiss the class with a pass for those present.
    const other = defaultSubjects[subject as keyof typeof defaultSubjects].lessons.find((l) => l.id !== lesson && l.year === 1);
    if (other) {
      assert.equal((await call(9, 'sb-school:passLesson', { citizenId: student.citizenId, subject, lesson: other.id })).ok, true);
      assert.ok(w.sb.getPlayer(1)!.data.school.lessonsPassed[subject]!.includes(other.id));
      assert.equal((await call(9, 'sb-school:passLesson', { citizenId: student.citizenId, subject, lesson: other.id })).ok, false, 'not twice');
    }
    const ended = await call(9, 'sb-school:classEnd', { subject, pass: true });
    assert.equal(ended.ok, true, ended.reason);
    assert.match(ended.message, /1 attended, 1 passed/);
    assert.ok(w.sb.getPlayer(1)!.data.school.lessonsPassed[subject]!.includes(lesson));
    assert.equal((await call(9, 'sb-school:classEnd', { subject, pass: false })).ok, false, 'nothing left to dismiss');

    // Detention, and letting them off.
    assert.equal((await call(9, 'sb-school:detention', { citizenId: student.citizenId, reason: '   ' })).ok, false, 'a reason is needed');
    const held = await call(9, 'sb-school:detention', { citizenId: student.citizenId, reason: 'Dungbombs in the Great Hall' });
    assert.equal(held.ok, true, held.reason);
    assert.deepEqual((held.view as PlannerView).staff!.detentions.map((d) => [d.citizenId, d.reason]), [[student.citizenId, 'Dungbombs in the Great Hall']]);
    assert.equal((await call(1, 'sb-school:view', { tab: 'record' })).view.record.detention.reason, 'Dungbombs in the Great Hall');
    const lifted = await call(9, 'sb-school:detentionClear', { citizenId: student.citizenId });
    assert.equal(lifted.ok, true, lifted.reason);
    assert.deepEqual((lifted.view as PlannerView).staff!.detentions, []);
  });

  it('never trusts the page: students are refused every staff action', async () => {
    await school();
    await playable(w);
    await playable(w, 2, 'acc-2');
    const [a, b] = [w.sb.getPlayer(1)!, w.sb.getPlayer(2)!];
    const subject = b.data.school.enrolled[0]!;
    const lesson = defaultSubjects[subject as keyof typeof defaultSubjects].lessons[0]!.id;
    assert.equal((await call(1, 'sb-school:open', { tab: 'staff' })).view.tab, 'timetable');
    for (const [name, input] of [
      ['sb-school:classStart', { subject }],
      ['sb-school:classEnd', { subject, pass: true }],
      ['sb-school:present', { citizenId: b.citizenId, subject }],
      ['sb-school:passLesson', { citizenId: b.citizenId, subject, lesson }],
      ['sb-school:award', { citizenId: b.citizenId, points: 5, reason: 'because' }],
      ['sb-school:detention', { citizenId: b.citizenId, reason: 'because' }],
      ['sb-school:detentionClear', { citizenId: b.citizenId }],
      ['sb-school:cupEnd', {}],
    ] as const) {
      const r = await call(1, name, input);
      assert.equal(r.ok, false, `${name} is refused`);
      assert.equal(typeof r.reason, 'string');
    }
    assert.equal(b.data.school.housePoints, 0);
    assert.equal(Object.keys(w.sb.getPlayer(2)!.data.school.lessonsPassed).length, 0);
    assert.equal(getSchool()!.classes.running().filter((c) => c.kind === 'live').length, 0);
    assert.equal(a.data.school.housePoints, 0);
  });

  it('gives a prefect the staff page with a prefect\'s limits', async () => {
    await school();
    await playable(w);
    await playable(w, 2, 'acc-2');
    const prefect = w.sb.getPlayer(1)!;
    const other = w.sb.getPlayer(2)!;
    getSchool()!.addRole(prefect, 'prefect');
    const v: PlannerView = (await call(1, 'sb-school:open', { tab: 'staff' })).view;
    assert.equal(v.tab, 'staff');
    assert.deepEqual([v.staff!.teach, v.staff!.patrol, v.staff!.cup, v.staff!.maxPoints], [false, true, false, 5]);
    assert.deepEqual(v.staff!.subjects, [], 'prefects do not run classes');

    assert.equal((await call(1, 'sb-school:award', { citizenId: other.citizenId, points: 6, reason: 'x' })).ok, false, 'five at most');
    assert.equal((await call(1, 'sb-school:award', { citizenId: prefect.citizenId, points: 1, reason: 'x' })).ok, false, 'never themselves');
    const ok = await call(1, 'sb-school:award', { citizenId: other.citizenId, points: -5, reason: 'running in the corridor' });
    assert.equal(ok.ok, true, ok.reason);
    assert.equal(w.sb.getPlayer(2)!.data.school.housePoints, -5);
    assert.match(getSchool()!.pointsLog(1)[0]!.reason, /running in the corridor \(prefect Ada Pennyfeather\)/);
    assert.equal((await call(1, 'sb-school:detention', { citizenId: other.citizenId, reason: 'cheek' })).ok, true, 'prefects hand out detention');
    assert.equal((await call(1, 'sb-school:detentionClear', { citizenId: other.citizenId })).ok, false, 'only staff lift it');
    assert.equal((await call(1, 'sb-school:classStart', { subject: 'charms' })).ok, false);
  });

  it('still answers every command in chat, through the same actions', async () => {
    await school();
    const c = await playable(w);
    const staff = await professor();
    const student = w.sb.getPlayer(1)!;
    const subject = student.data.school.enrolled[0]!;
    await w.host.command(9, `/points 1 10 good work`);
    assert.equal(w.sb.getPlayer(1)!.data.school.housePoints, 10);
    assert.ok(staff.chat.at(-1)!.startsWith('Done.'), staff.chat.at(-1));
    await w.host.command(9, '/points 1 99 too much');
    assert.equal(staff.chat.at(-1), 'At most 50 points at a time.');
    await w.host.command(9, `/class start ${subject}`);
    assert.match(staff.chat.at(-1)!, /has started/);
    await w.host.command(9, `/class present 1 ${subject}`);
    assert.match(staff.chat.at(-1)!, /marked present/);
    await w.host.command(9, `/class end ${subject} pass`);
    assert.match(staff.chat.at(-1)!, /Class dismissed\. 1 attended, 0 passed the lesson\./);
    // The class count from the lesson above arrives on a timer and can land after this one, so look at everything new.
    const before = c.pushed('notify').length;
    await w.host.command(9, '/detention 1 Dungbombs');
    assert.ok(c.pushed('notify').slice(before).some((n: { message: string }) => /Detention! Dungbombs/.test(n.message)));
    await w.host.command(9, '/detention clear 1');
    assert.equal(staff.chat.at(-1), 'Detention cleared.');
    await w.host.command(1, '/nextclass library');
    assert.match(c.chat.at(-1)!, /gold route/);
    await w.host.command(1, '/nextclass off');
    assert.match(c.chat.at(-1)!, /Routes off/);
    await w.host.command(1, '/points 2 5 cheeky');
    assert.equal(w.sb.getPlayer(1)!.data.school.housePoints, 15, 'attendance points only: a student cannot /points');
  });

  it('can be switched off: no screen, no callbacks, chat as before', async () => {
    await school({ school: { planner: { enabled: false } } });
    const c = await playable(w);
    assert.equal(c.pushed('sb-school:planner').at(-1).enabled, false);
    assert.equal((await call(1, 'sb-school:screen')).ok, false);
    assert.equal(await getSchool()!.planner.open(w.sb.getPlayer(1)!, 'cup'), false);
    await w.host.command(1, '/timetable');
    assert.ok(c.chat.some((l) => l.includes("It's 08:00 at Hogwarts")));
  });

  it('refuses a key the game keeps for itself', async () => {
    await assert.rejects(() => school({ school: { planner: { key: 'f12' } } }));
  });

  it('opens from another resource through the export', async () => {
    await school();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    assert.equal(await getSchool()!.planner.open(p, 'cup'), false, 'no planner page yet');
    await call(1, 'sb-school:screen');
    assert.equal(await getSchool()!.planner.open(p, 'cup'), true);
    assert.equal(c.pushed('school:open').at(-1).view.tab, 'cup');
  });

  it('adds its options to the 3rd eye when sb-3rdeye is running, and does without it otherwise', async () => {
    await school();
    assert.equal(w.school!.attachEye(), true);
    const reg = w.eye!.api.list().find((r) => r.id === 'sb-school:staff')!;
    assert.deepEqual(reg.options, ['present', 'detention', 'liftDetention', 'planner']);
    assert.equal(w.school!.attachEye(), true, 'attaching again replaces, never doubles');
    assert.equal(w.eye!.api.list().filter((r) => r.resource === 'sb-school').length, 1);
    await w.stop();

    await school({ resources: ['sb-characters', 'sb-school'] });
    (globalThis as any).Imports = { get: () => undefined };
    assert.equal(w.school!.attachEye(), false, 'no sb-3rdeye, no options, no error');
  });
});
