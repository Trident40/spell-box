import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSchool, getSpells } from '@spellbox/sdk';
import { schoolConfigSchema, subjectsSchema } from '../resources/sb-school/server/config.js';
import { createDay } from '../resources/sb-school/server/day.js';
import { defaultSchool, defaultSubjects } from '../resources/sb-school/server/defaults.js';
import type { SchoolWorld } from '../resources/sb-school/server/register.js';
import type { Spot } from '../resources/sb-school/server/places.js';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const MIN = 60_000;
/** Midnight local time: the start of a school day with the default 4 hour cycle. */
const T0 = new Date(2026, 11, 17, 0, 0).getTime();

/** Every subject's classroom 100 m apart along x, plus the hall, library and common rooms. */
function placeConfig() {
  const ids = [...Object.keys(defaultSubjects), 'great_hall', 'library', 'common_gryffindor', 'common_hufflepuff', 'common_ravenclaw', 'common_slytherin'];
  return Object.fromEntries(ids.map((id, i) => [id, { label: `the ${id} room`, position: { x: i * 10_000, y: 0, z: 0 }, radius: 10 }]));
}
const spotOf = (id: string): Spot => ({ ...placeConfig()[id]!.position });

class FakeWorld implements SchoolWorld {
  positions = new Map<number, Spot>();
  hourglasses: Record<string, number>[] = [];
  clock: [number, number][] = [];
  meals: string[] = [];
  table: boolean[] = [];
  banners: string[] = [];
  award?: (source: number, house: string, delta: number) => void;
  where = (source: number) => this.positions.get(source) ?? null;
  setHourglasses = (p: Record<string, number>) => { this.hourglasses.push(p); };
  onGameAward = (h: (source: number, house: string, delta: number) => void) => { this.award = h; };
  setClock = (m: number, s: number) => { this.clock.push([m, s]); };
  setMeal = (m: string) => { this.meals.push(m); };
  setDuelingTable = (up: boolean) => { this.table.push(up); };
  setBanners = (h: string) => { this.banners.push(h); };
}

async function school(options: { school?: Record<string, unknown> } = {}) {
  let now = T0;
  const world = new FakeWorld();
  w = await boot({ now: () => new Date(now), world, places: placeConfig(), school: options.school ?? {} });
  return {
    world,
    at(ms: number) { now = ms; w.school!.tick(); },
    get now() { return now; },
  };
}

describe('the school day', () => {
  const day = createDay(schoolConfigSchema.parse(defaultSchool).day, subjectsSchema.parse(defaultSubjects) as any);

  it('runs a four hour cycle: classes, lunch, classes, free time, curfew', () => {
    const at = (m: number) => day.at(T0 + m * MIN);
    assert.equal(at(0).kind, 'class');
    assert.equal(at(0).gameMinute, 8 * 60, 'the first lesson is at 8 in the morning');
    assert.equal(at(14).classId, at(0).classId, 'a class lasts 15 minutes');
    assert.equal(at(15).classId, at(0).classId! + 1);
    assert.equal(at(75).kind, 'lunch');
    assert.equal(at(75).gameMinute, 12 * 60);
    assert.equal(at(105).kind, 'class');
    assert.equal(at(180).kind, 'free');
    assert.equal(at(210).kind, 'curfew');
    assert.equal(at(210).gameMinute, 21 * 60, 'curfew is at night');
    assert.equal(at(240).kind, 'class', 'and the next day starts');
    assert.equal(at(240).cycle, at(0).cycle + 1);
  });

  it('gives every year its lessons without two years sharing a classroom', () => {
    let taught = 0;
    for (let id = 0; id < 50; id++) {
      const plan = day.plan(id);
      const yearOf = new Map<string, number>();
      for (const [section, subject] of plan) {
        const year = Number(section[0]);
        assert.ok(defaultSubjects[subject as keyof typeof defaultSubjects].years.includes(year), `${subject} is taught in year ${year}`);
        if (yearOf.has(subject)) assert.equal(yearOf.get(subject), year, `${subject} holds one year at a time`);
        yearOf.set(subject, year);
        taught++;
      }
    }
    assert.ok(taught / (50 * day.sections.length) > 0.8, 'most sections have a lesson most of the time');
  });

  it('pairs Gryffindor with Slytherin and Hufflepuff with Ravenclaw', () => {
    assert.equal(day.sections.length, 14);
    assert.equal(day.sectionOf('Slytherin', 3).label, 'Year 3 Gryffindor & Slytherin');
    assert.equal(day.sectionOf('Ravenclaw', 3).key, day.sectionOf('Hufflepuff', 3).key);
  });
});

describe('self-run classes', () => {
  it('guides a student to class, seats them on arrival, and teaches the lesson', async () => {
    const s = await school({ school: { learning: { practice: false } } });
    assert.deepEqual(s.world.clock[0], [8 * 60, 240 / (75 * 60)], 'the game clock follows the school day');
    assert.equal(s.world.meals[0], 'breakfast');
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const next = getSchool()!.nextClass(p)!;
    assert.ok(next.now, 'a class is on');
    assert.equal(c.pushed('sb-school:guide').at(-1).on, true, 'the gold route goes up on arrival');

    s.world.positions.set(1, spotOf(next.place));
    s.at(T0 + 1 * MIN);
    assert.match(c.pushed('notify').map((n) => n.message).join('\n'), /take your seat/);
    assert.equal(c.pushed('sb-school:guide').at(-1).on, false, 'and comes down once they are there');

    for (let m = 3; m < 15; m++) s.at(T0 + m * MIN);
    assert.ok(c.pushed('notify').some((n) => n.message.startsWith('📜')), 'the professor talks them through it');
    s.at(T0 + 15 * MIN);
    await flush();
    assert.equal(p.data.school.housePoints, 5);
    const passed = Object.values(p.data.school.lessonsPassed).flat();
    assert.equal(passed.length, 1, 'they learned their next lesson');
  });

  it("doesn't count a student who walks out", async () => {
    const s = await school();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const next = getSchool()!.nextClass(p)!;
    s.world.positions.set(1, spotOf(next.place));
    s.at(T0 + 1 * MIN);
    s.world.positions.set(1, spotOf('library'));
    for (let m = 3; m <= 15; m++) s.at(T0 + m * MIN);
    await flush();
    assert.equal(p.data.school.housePoints, 0);
  });

  it('marks a latecomer late, with no attendance points', async () => {
    const s = await school({ school: { learning: { practice: false } } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const next = getSchool()!.nextClass(p)!;
    s.at(T0 + 6 * MIN);
    s.world.positions.set(1, spotOf(next.place));
    s.at(T0 + 7 * MIN);
    assert.match(c.pushed('notify').map((n) => n.message).join('\n'), /slip into .* late/);
    for (let m = 8; m <= 15; m++) s.at(T0 + m * MIN);
    await flush();
    assert.equal(p.data.school.housePoints, 0);
  });

  it('moves a student up a year, and on to graduation', async () => {
    const s = await school({ school: { learning: { practice: false }, progression: { classesPerYear: 1 } } });
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    let t = T0;
    for (let guard = 0; guard < 400 && p.data.stage === 'student'; guard++) {
      const next = getSchool()!.nextClass(p);
      if (next?.now) s.world.positions.set(1, spotOf(next.place));
      t += 1 * MIN;
      s.at(t);
      await new Promise((r) => setImmediate(r));
    }
    await flush();
    assert.equal(p.data.stage, 'graduate', 'seven classes later they have left Hogwarts');
    assert.ok(Object.keys(p.data.school.owls).length > 0, 'O.W.L.s were sat in year 5');
    assert.ok(Object.keys(p.data.school.newts).length > 0, 'N.E.W.T.s in year 7');
  });

  it('lets a professor take over a self-run class', async () => {
    const s = await school({ school: { learning: { practice: false } } });
    const c = await playable(w);
    w.host.join(2, 'acc-owner');
    await flush();
    const p = w.sb.getPlayer(1)!;
    const next = getSchool()!.nextClass(p)!;
    s.world.positions.set(1, spotOf(next.place));
    s.at(T0 + 1 * MIN);
    await w.host.command(2, `/class start ${next.subject}`);
    assert.match(c.pushed('notify').at(-1).message, /takes over/);
    assert.deepEqual(getSchool()!.classes.running().filter((r) => r.subject === next.subject).map((r) => [r.kind, r.attendees]), [['live', 1]]);
  });
});

describe('lunch and curfew', () => {
  it('sends students to the Great Hall at lunch', async () => {
    const s = await school();
    const c = await playable(w);
    s.world.positions.set(1, spotOf('library'));
    s.at(T0 + 75 * MIN);
    assert.match(c.pushed('notify').at(-1).message, /Lunch is served/);
    assert.equal(c.pushed('sb-school:guide').at(-1).label, 'The great_hall room');
    assert.equal(s.world.meals.at(-1), 'lunch');
  });

  it('catches students out of bed after curfew', async () => {
    const s = await school({ school: { curfew: { graceMinutes: 5, autoPoints: 10 } } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const day = createDay(schoolConfigSchema.parse(defaultSchool).day, subjectsSchema.parse(defaultSubjects) as any);
    const night = day.nightPlan(day.at(T0 + 210 * MIN).cycle)!;
    p.updateSchool((x) => { x.year = (night.year % 7) + 1; return x; });
    w.host.join(2, 'acc-owner');
    await flush();
    s.world.positions.set(1, spotOf('library'));
    s.at(T0 + 210 * MIN);
    assert.match(c.pushed('notify').map((n) => n.message).join('\n'), /Curfew/);
    s.at(T0 + 216 * MIN);
    s.at(T0 + 217 * MIN);
    await w.host.command(2, '/outofbed');
    assert.match(w.host.players.get(2)!.chat.at(-1)!, /Out of bed: Ada Pennyfeather/);
    assert.equal(p.data.school.housePoints, -10, 'fined once, not every tick');

    s.world.positions.set(1, spotOf(`common_${p.data.school.house.toLowerCase()}`));
    s.at(T0 + 218 * MIN);
    await w.host.command(2, '/outofbed');
    assert.match(w.host.players.get(2)!.chat.at(-1)!, /tucked up/);
  });
});

describe('the hourglasses', () => {
  it('fill to the server points, and the game cannot award its own', async () => {
    const s = await school();
    await playable(w);
    w.host.join(2, 'acc-owner');
    await flush();
    const house = w.sb.getPlayer(1)!.data.school.house;
    await w.host.command(2, '/points 1 30 brilliant');
    assert.equal(s.world.hourglasses.at(-1)![house], 30);
    s.world.award!(1, house, 50);
    assert.equal((await getSchool()!.housePoints())[house], 30, 'refused by default');
  });
});

describe('finding your way', () => {
  it('lets staff set a classroom where they stand', async () => {
    const s = await school();
    w.host.join(2, 'acc-owner');
    await flush();
    s.world.positions.set(2, { x: 5, y: 6, z: 7, yaw: 90, region: 'HOG_Class_Charms' });
    await w.host.command(2, '/place set charms 8');
    assert.match(w.host.players.get(2)!.chat.at(-1)!, /HOG_Class_Charms/);
    assert.deepEqual(getSchool()!.places.get('charms')!.position, { x: 5, y: 6, z: 7 });
    assert.equal(getSchool()!.places.get('charms')!.radius, 8);
  });

  it('casts Point Me, and turns routes off on request', async () => {
    await school();
    const c = await playable(w);
    await w.host.command(1, '/pointme');
    assert.ok(c.pushed('sb-school:pointme').length === 1);
    await w.host.command(1, '/nextclass off');
    assert.equal(c.pushed('sb-school:guide').at(-1).on, false);
  });

  it('lets a fifth year leave school early', async () => {
    await school();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    await w.host.command(1, '/leaveschool confirm');
    assert.match(c.chat.at(-1)!, /from year 5/);
    p.updateSchool((x) => { x.year = 5; return x; });
    await w.host.command(1, '/leaveschool confirm');
    assert.equal(p.data.stage, 'graduate');
  });
});

describe('studying in the library', () => {
  it('catches up on a missed lesson', async () => {
    const s = await school({ school: { day: { enabled: false }, learning: { studyMinutes: 0.25 } } });
    const c = await playable(w);
    await w.host.command(1, '/study charms');
    assert.match(c.chat.at(-1)!, /Books stay in/);
    s.world.positions.set(1, spotOf('library'));
    const done = w.host.command(1, '/study charms');
    await flush();
    const req = c.pushed('ui').at(-1);
    assert.equal(req?.kind, 'progress', 'a reading bar is shown');
    await w.host.callClient(1, 'spellbox:uiResult', { id: req.id, value: true });
    await done;
    assert.match(c.chat.at(-1)!, /You finish the chapter/);
    assert.ok(getSpells(), 'sb-spells is up');
  });
});

describe('Hogwarts records', () => {
  it('lets employers pull up a record, even when the character is offline', async () => {
    await school();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    p.updateSchool((x) => { x.year = 5; return x; });
    getSchool()!.recordExam(p, 'owl', 'charms', 'O');
    const citizenId = p.citizenId;
    await w.host.command(1, `/transcript ${citizenId}`);
    assert.match(c.chat.at(-1)!, /employers, the Auror Office and staff/);

    const staff = w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, `/transcript 1`);
    assert.ok(staff.chat.some((l) => /O\.W\.L\.s \(1 passed\): Charms O/.test(l)));

    w.host.leave(1);
    await flush();
    await w.host.command(2, `/transcript ${citizenId}`);
    assert.match(staff.chat.filter((l) => l.startsWith('📜')).at(-1)!, /Ada Pennyfeather/);
    const t = await getSchool()!.transcript(citizenId);
    assert.equal(t!.owls.charms, 'O');
  });
});

describe('the school day on the HUD', () => {
  it('shows a student their lesson with a countdown, the castle clock, and moves on at the bell', async () => {
    const s = await school();
    const c = await playable(w);
    const line = c.pushed('hud:track').at(-1);
    assert.equal(line.key, 'sb-school:day');
    assert.equal(line.icon, 'pin', 'a class is on, and they are not there yet');
    assert.match(line.detail, /^Head to /);
    assert.ok(line.endsInMs > 0 && line.endsInMs <= 15 * MIN);
    const clock = c.pushed('hud:clock').at(-1);
    assert.equal(clock.minute, 8 * 60, 'the clock they see is the school day\'s');

    s.world.positions.set(1, spotOf(getSchool()!.nextClass(w.sb.getPlayer(1)!)!.place));
    s.at(T0 + 1 * MIN);
    const seated = c.pushed('hud:track').at(-1);
    assert.equal(seated.icon, 'book', 'seated: the card shows the lesson');
    assert.match(seated.detail, /^In your seat · /);

    s.at(T0 + 75 * MIN);
    const lunch = c.pushed('hud:track').at(-1);
    assert.equal(lunch.title, 'Lunch');
    assert.equal(lunch.endsInMs, 30 * MIN);
    assert.equal(c.pushed('hud:clock').at(-1).minute, 12 * 60);
  });

  it('takes the school day off a graduate\'s HUD', async () => {
    await school();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    p.setStage('graduate');
    await flush();
    assert.deepEqual(c.pushed('hud:track').at(-1), { key: 'sb-school:day', off: true });
  });
});

describe('what comes next', () => {
  it('tells a student between lessons what is next, in castle time', async () => {
    const s = await school();
    const c = await playable(w);
    s.at(T0 + 180 * MIN); // free time after the last lesson
    const line = c.pushed('hud:track').at(-1);
    assert.equal(line.title, 'Free time');
    assert.match(line.detail, /^Next: .+ at \d\d:\d\d$/, 'their next class, at the time the castle clock will show');
  });

  it('marks the slot that is on now in /timetable', async () => {
    await school();
    const c = await playable(w);
    await w.host.command(1, '/timetable');
    const lines = c.chat.filter((l) => /^(» )?\d\d:\d\d /.test(l));
    assert.equal(lines.length, 6);
    assert.match(lines[0]!, /^» 08:00 /);
    assert.ok(lines.slice(1).every((l) => !l.startsWith('»')));
  });

  it('counts classes towards the end of the year', async () => {
    const s = await school({ school: { learning: { practice: false } } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    s.world.positions.set(1, spotOf(getSchool()!.nextClass(p)!.place));
    for (let m = 1; m <= 15; m++) s.at(T0 + m * MIN);
    await flush();
    // Attendance schedules year progress on a zero-delay timer. flush() can finish before timers run.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.ok(c.pushed('notify').some((n) => n.message === '1 of 4 classes done in year 1.'));
    await w.host.command(1, '/school');
    assert.ok(c.chat.includes('1 of 4 classes done in year 1.'), '/school shows it too');
    assert.ok(c.chat.includes('Classes attended: 1'));
  });

  it('lets night class students walk back to bed before they count as out of it', async () => {
    const s = await school({ school: { curfew: { graceMinutes: 5, autoPoints: 10 } } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const day = createDay(schoolConfigSchema.parse(defaultSchool).day, subjectsSchema.parse(defaultSubjects) as any);
    const night = day.nightPlan(day.at(T0 + 210 * MIN).cycle)!;
    p.updateSchool((x) => { x.year = night.year; if (!x.enrolled.includes(night.subject)) x.enrolled.push(night.subject); return x; });
    s.at(T0 + 210 * MIN);
    s.world.positions.set(1, spotOf(night.subject));
    for (let m = 211; m <= 225; m++) s.at(T0 + m * MIN);
    assert.match(c.pushed('notify').map((n) => n.message).join('\n'), /Straight back to/);
    assert.equal(c.pushed('sb-school:guide').at(-1).on, true, 'routed home');
    s.at(T0 + 227 * MIN);
    assert.equal(p.data.school.housePoints, 5, 'still walking home: attendance points, no fine');
    s.at(T0 + 231 * MIN);
    assert.equal(p.data.school.housePoints, -5, 'dawdling after that is out of bed');
  });

  it('clears a route for someone who is not a student once they arrive', async () => {
    const s = await school();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    p.setStage('graduate');
    await flush();
    assert.equal(getSchool()!.guide(p, 'library').ok, true);
    s.world.positions.set(1, spotOf('library'));
    s.at(T0 + 1 * MIN);
    assert.equal(c.pushed('sb-school:guide').at(-1).on, false);
    assert.match(c.pushed('notify').at(-1).message, /arrived/);
  });
});

describe('house points in bulk', () => {
  it('turns the hourglasses once and writes each house once', async () => {
    const s = await school();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const house = p.data.school.house;
    const turns = s.world.hourglasses.length;
    for (let i = 0; i < 10; i++) getSchool()!.awardPoints(p, 3, 'quick answers');
    assert.equal((await getSchool()!.housePoints())[house], 30);
    assert.equal(s.world.hourglasses.length - turns, 1, 'one turn for ten awards');
    assert.equal(s.world.hourglasses.at(-1)![house], 30);
    const rows = await w.sb.database.db.selectFrom('sb_house_points').selectAll().where('house', '=', house).execute() as { points: number }[];
    assert.equal(Number(rows[0]!.points), 30, 'the database caught up');
  });
});

describe('the timetable, quickly', () => {
  const day = createDay(schoolConfigSchema.parse(defaultSchool).day, subjectsSchema.parse(defaultSubjects) as any);

  it('remembers plans, and finds anyone a section', () => {
    assert.equal(day.plan(12), day.plan(12), 'the same plan, not worked out twice');
    assert.equal(day.sectionOf('Unaffiliated', 2).key, '2A', 'unsorted students join the first group');
    assert.equal(day.sectionOf('Hufflepuff', 7).key, '7B');
  });
});
