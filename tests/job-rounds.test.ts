import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { coins, getJobs, parseCoins, withOwnDatabase, type JobRoundInfo, type SpellBoxPlayer } from '@spellbox/sdk';
import { ALL, boot, flush, playable, type ResourceName, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { register as registerJobs, type JobsApi, type JobsView } from '../resources/sb-jobs/server/register.js';
import { DEFAULT_ROUTES, parseRoutes } from '../resources/sb-jobs/server/routes.js';
import { WORKING_JOBS } from '../resources/sb-jobs/server/default-jobs.js';
import { defaultJobs } from '../resources/sb-core/server/defaults.js';
import en from '../resources/sb-jobs/locales/en.json' with { type: 'json' };
import type { TasksWorld } from '../resources/sb-jobs/server/tasks.js';

/*
 * Rounds of work: the seven working jobs, their task routes, and the rules that keep piece work
 * honest (duty, distance, the bar, the cooldown, the hourly caps).
 */

let w: World;
let jobs: JobsApi;
/** The test's own clock, so cooldowns and bars don't need real waiting. */
let clock = 0;
/** Where everyone stands, by source. */
const at = new Map<number, { area: string; x: number; y: number; z: number }>();
const flags = { restrained: new Set<string>(), away: new Set<string>(), day: null as 'class' | 'lunch' | 'free' | 'curfew' | null };
let shops: { id: string; label: string; closed: boolean; reach: number; spot: { area: string; x: number; y: number; z: number } }[] = [];

afterEach(async () => { await w?.stop(); });

/** Boots everything but sb-jobs the usual way, then starts sb-jobs with a world the test controls. */
async function start(options: { config?: Record<string, unknown>; routes?: unknown; resources?: ResourceName[]; random?: () => number } = {}) {
  clock = Date.UTC(2026, 11, 27, 12, 0, 0);
  at.clear();
  flags.restrained.clear();
  flags.away.clear();
  flags.day = null;
  shops = [];
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, resources: options.resources ?? ALL.filter((r) => r !== 'sb-jobs') });
  const world: TasksWorld = {
    where: (source) => at.get(source) ?? null,
    eye: () => w.exports['sb-3rdeye']?.eye as never,
    shops: () => ({ list: () => shops }) as never,
    restrained: (p) => flags.restrained.has(p.citizenId),
    away: (p) => flags.away.has(p.citizenId),
    schoolDay: () => flags.day,
  };
  const dir = path.join(w.dir, 'sb-jobs');
  fs.mkdirSync(dir, { recursive: true });
  jobs = registerJobs(withOwnDatabase(acrossResources(w.sb)), {
    resourceDir: dir, config: { tasks: { holdSeconds: 2, clip: '' }, ...options.config }, world, now: () => clock,
    // Unless the test says otherwise, always the first of what's left: rounds are the same every run.
    random: options.random ?? (() => 0),
    ...(options.routes !== undefined ? { routes: options.routes } : {}),
  });
  w.exports['sb-jobs'] = { jobs };
  await jobs.ready();
}

const adult = async (id: number, job?: string, grade = 0) => {
  const c = await playable(w, id, `acc-${id}`, 'female mature');
  if (job) {
    assert.ok(w.sb.getPlayer(id)!.setJob(job, grade, { force: true }).ok);
    w.sb.getPlayer(id)!.setDuty(true);
  }
  return c;
};
const player = (id: number) => w.sb.getPlayer(id)!;
const stand = (id: number, p: { x: number; y: number; z: number; area?: string }) => at.set(id, { area: p.area ?? 'Overland', x: p.x, y: p.y, z: p.z });
const tick = (seconds: number) => { clock += seconds * 1000; };

/** Does the task at the current point: walks there, starts the bar, lets it fill. */
async function doStop(id: number, options: { walk?: boolean; seconds?: number; fill?: boolean } = {}) {
  const round = jobs.tasks.active(player(id))!;
  if (options.walk !== false) stand(id, round.point!);
  const before = w.host.players.get(id)!.pushed('ui').length;
  const working = jobs.tasks.work(player(id));
  await flush();
  const asks = w.host.players.get(id)!.pushed('ui');
  if (asks.length > before) {
    tick(options.seconds ?? 10);
    await w.host.callClient(id, 'spellbox:uiResult', { id: asks.at(-1).id, value: options.fill ?? true });
  }
  return working;
}
async function doRound(id: number) {
  for (let i = 0; i < 20 && jobs.tasks.active(player(id)); i++) assert.deepEqual(await doStop(id), { ok: true });
}

let cbId = 9000;
const call = async (id: number, name: string, input: unknown = {}) => {
  const n = ++cbId;
  await w.host.callClient(id, 'spellbox:cb', { id: n, name, input });
  for (let i = 0; i < 4; i++) await flush();
  const reply = w.host.players.get(id)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === n)!.payload;
  return reply.ok ? reply.result : { ok: false, reason: reply.error };
};
const viewOf = async (id: number, tab: string): Promise<JobsView> => (await call(id, 'sb-jobs:view', { tab })).view;

describe('the working jobs', () => {
  it('ships seven of them, the same in sb-core and in the paste-in file, each with a boss at the top', async () => {
    await start();
    assert.deepEqual(Object.keys(WORKING_JOBS).sort(), Object.keys(DEFAULT_ROUTES).sort(), 'every working job has a route, and the other way round');
    for (const [id, def] of Object.entries(WORKING_JOBS)) {
      assert.deepEqual((defaultJobs as Record<string, unknown>)[id], def, `${id}: sb-core's default is the same job`);
      const live = w.sb.jobs.get(id)!;
      assert.ok(live.open && live.dutyRequired, `${id}: on the job board, paid on duty`);
      const grades = Object.keys(live.grades).map(Number).sort((a, b) => a - b);
      assert.deepEqual(grades, [0, 1, 2]);
      assert.equal(live.grades['2']!.isBoss, true, `${id}: the top grade is the boss`);
      assert.ok(live.grades['0']!.pay > 0 && live.grades['0']!.pay < live.grades['1']!.pay && live.grades['1']!.pay < live.grades['2']!.pay, `${id}: pay climbs with the grades`);
    }
  });

  it('gives the top grade of each one the boss menu: hire, promote, demote and fire', async () => {
    await start();
    await adult(1);
    const recruit = await adult(2);
    for (const id of Object.keys(WORKING_JOBS)) {
      assert.ok(player(1).setJob(id, 2, { force: true }).ok);
      assert.equal(jobs.isBoss(player(1)), true, `${id}: the top grade runs it`);
      assert.ok(player(1).setJob(id, 1, { force: true }).ok);
      assert.equal(jobs.isBoss(player(1)), false, `${id}: the grade below doesn't`);
      player(1).setJob(id, 2, { force: true });

      const view = await viewOf(1, 'staff');
      assert.equal(view.tab, 'staff', `${id}: the boss gets the staff page`);
      assert.deepEqual(view.staff!.grades.map((g) => g.grade), [0, 1]);

      const offer = jobs.hire(player(1), player(2));
      await flush();
      await w.host.callClient(2, 'spellbox:uiResult', { id: recruit.pushed('ui').at(-1).id, value: 'yes' });
      assert.deepEqual(await offer, { ok: true }, `${id}: hired`);
      assert.equal(player(2).data.job.name, id);
      assert.ok(jobs.setGrade(player(1), player(2), 1).ok, `${id}: promoted`);
      assert.equal(player(2).data.job.grade, 1);
      assert.ok(jobs.setGrade(player(1), player(2), 0).ok, `${id}: demoted`);
      assert.equal(jobs.setGrade(player(1), player(2), 2).ok, false, `${id}: never up to the boss's own grade`);
      assert.ok(jobs.fire(player(1), player(2)).ok, `${id}: fired`);
      assert.equal(player(2).data.job.name, w.sb.jobs.default);
    }
  });

  it('has a translation behind every shipped name, so other languages never fall back to English', async () => {
    const text = en as Record<string, string>;
    const { routes, problems } = parseRoutes(DEFAULT_ROUTES);
    assert.deepEqual(problems, []);
    for (const [job, def] of Object.entries(WORKING_JOBS)) {
      assert.equal(text[`core.job.${job}`], def.label);
      for (const [g, grade] of Object.entries(def.grades)) assert.equal(text[`core.job.${job}.${g}`], grade.label);
    }
    for (const [job, route] of Object.entries(routes)) {
      assert.equal(text[`jobs.about.${job}`], route.about, `${job}: about`);
      for (const r of route.rounds) {
        assert.equal(text[`jobs.round.${job}.${r.id}`], r.label, `${job}/${r.id}: label`);
        assert.equal(text[`jobs.action.${job}.${r.id}`], r.action, `${job}/${r.id}: action`);
        if (r.pickup) assert.equal(text[`jobs.pickup.${job}.${r.id}`], r.pickupAction, `${job}/${r.id}: pick-up`);
      }
      for (const [pool, points] of Object.entries(route.pools)) for (const p of points) assert.equal(text[`jobs.place.${p.id}`], p.label, `${job}/${pool}/${p.id}`);
    }
  });

  it('accepts a config file from before rounds existed', async () => {
    await start({ config: { paycheckMinutes: 10 } });
    await adult(1, 'hogwarts_caretaker');
    assert.equal((await viewOf(1, 'job')).paycheckMinutes, 10);
    assert.ok(jobs.tasks.start(player(1), 'classrooms').ok);
  });
});

describe('a round of work', () => {
  it('sends a caretaker to four classrooms, then pays the piece rate into the vault', async () => {
    await start();
    const c = await adult(1, 'hogwarts_caretaker');
    const seen: string[] = [];
    w.sb.on('jobs:roundStarted', (_p: SpellBoxPlayer, r: JobRoundInfo) => seen.push(`started ${r.round} ${r.total}`));
    w.sb.on('jobs:pointDone', (_p: SpellBoxPlayer, _r: JobRoundInfo, done: number) => seen.push(`point ${done}`));
    w.sb.on('jobs:roundFinished', (_p: SpellBoxPlayer, r: JobRoundInfo, pay: number) => seen.push(`finished ${r.round} ${pay}`));
    const before = player(1).money.get('gringotts');

    assert.deepEqual(jobs.tasks.start(player(1), 'classrooms'), { ok: true });
    const round = jobs.tasks.active(player(1))!;
    assert.equal(round.total, 4);
    assert.equal(new Set(round.stops.map((s) => s.label)).size, 4, 'four different rooms');
    assert.equal(round.pay, coins(6));
    assert.equal(round.point!.action, 'Scrub the floor');
    const line = c.pushed('hud:track').filter((t) => t.key === 'sb-jobs:round').at(-1);
    assert.match(line.title, /Classroom rounds · 0\/4/);
    assert.match(line.detail, /Scrub the floor: /);
    assert.equal(c.pushed('jobs:point').at(-1).on, true, 'the first room is marked on the map');

    // Not there yet: nothing happens, however often they ask.
    stand(1, { x: 0, y: 0, z: 0 });
    const far = await doStop(1, { walk: false });
    assert.equal(far.ok, false);
    assert.match((far as { reason: string }).reason, /need to be at/);
    assert.equal(jobs.tasks.active(player(1))!.done, 0);

    await doRound(1);
    assert.equal(jobs.tasks.active(player(1)), null);
    assert.equal(player(1).money.get('gringotts'), before + coins(6));
    assert.match((await w.sb.money.history(player(1).citizenId))[0]!.reason, /piece work: Classroom rounds/);
    assert.deepEqual(seen, ['started classrooms 4', 'point 1', 'point 2', 'point 3', 'point 4', `finished classrooms ${coins(6)}`]);
    assert.equal(c.pushed('jobs:point').at(-1).on, false, 'the marker is gone');

    const view = await viewOf(1, 'work');
    assert.equal(view.tab, 'work');
    assert.deepEqual(view.today, { wages: 0, bonus: coins(6), rounds: 1 });
    assert.equal(view.work!.hour.rounds, 1);
    assert.ok(view.work!.cooldownMs > 0);
    assert.deepEqual(view.work!.rounds.map((r) => [r.id, r.ready, r.pay]), [['classrooms', true, coins(6)], ['corridors', true, coins(4)]]);
  });

  it('picks the rooms at random from the pool, so it is not the same loop every time', async () => {
    // A picker that walks through the pool, the way a real shuffle would land differently each time.
    let n = 0;
    await start({ random: () => ((n++ * 0.37) % 1) });
    await adult(1, 'hogwarts_caretaker');
    const pool = jobs.tasks.routes().hogwarts_caretaker!.pools.classrooms!;
    assert.equal(pool.length, 13);
    const rounds: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      assert.ok(jobs.tasks.start(player(1), 'classrooms').ok);
      const stops = jobs.tasks.active(player(1))!.stops.map((s) => s.label);
      assert.equal(new Set(stops).size, 4, 'never the same room twice in one round');
      rounds.push(stops.join(' > '));
      for (const s of stops) seen.add(s);
      jobs.tasks.cancel(player(1));
      tick(60);
    }
    assert.ok(new Set(rounds).size > 1, 'rounds differ');
    assert.ok(seen.size > 4, 'and between them they reach more of the castle than one round does');
  });

  it('refuses work off duty, bound, away, or without the job', async () => {
    await start();
    await adult(1, 'hogwarts_caretaker');
    const p = () => player(1);
    p().setDuty(false);
    assert.match((jobs.tasks.start(p(), 'classrooms') as { reason: string }).reason, /on duty first/);
    p().setDuty(true);
    flags.restrained.add(p().citizenId);
    assert.match((jobs.tasks.start(p(), 'classrooms') as { reason: string }).reason, /bound or locked up/);
    flags.restrained.clear();
    flags.away.add(p().citizenId);
    assert.match((jobs.tasks.start(p(), 'classrooms') as { reason: string }).reason, /away/);
    flags.away.clear();
    assert.match((jobs.tasks.start(p(), 'watering', 'greenhouse') as { reason: string }).reason, /isn't your job/);
    assert.match((jobs.tasks.start(p(), 'nonsense') as { reason: string }).reason, /no round by that name/);

    // Mid-round: bound or away at the point, the bar never starts.
    assert.ok(jobs.tasks.start(p(), 'classrooms').ok);
    flags.restrained.add(p().citizenId);
    assert.equal((await doStop(1)).ok, false);
    flags.restrained.clear();
    flags.away.add(p().citizenId);
    assert.equal((await doStop(1)).ok, false);
    flags.away.clear();
    assert.equal(jobs.tasks.active(p())!.done, 0);

    // Going off duty drops the round, unpaid.
    const before = p().money.get('gringotts');
    p().setDuty(false);
    assert.equal(jobs.tasks.active(p()), null);
    assert.equal(p().money.get('gringotts'), before);

    // An unemployed graduate has nothing to start.
    await adult(2);
    assert.match((jobs.tasks.start(player(2)) as { reason: string }).reason, /no rounds of work/);
  });

  it('does not take the client\'s word for the bar: too quick, cancelled or walked off does not count', async () => {
    await start();
    await adult(1, 'hogwarts_caretaker');
    assert.ok(jobs.tasks.start(player(1), 'corridors').ok);

    const quick = await doStop(1, { seconds: 0.2 });
    assert.match((quick as { reason: string }).reason, /too quick/);
    const cancelled = await doStop(1, { fill: false });
    assert.match((cancelled as { reason: string }).reason, /stopped before/);
    assert.equal(jobs.tasks.active(player(1))!.done, 0);

    // The bar fills, but they've wandered off meanwhile.
    const round = jobs.tasks.active(player(1))!;
    stand(1, round.point!);
    const working = jobs.tasks.work(player(1));
    await flush();
    assert.match((await jobs.tasks.work(player(1)) as { reason: string }).reason, /already at it/, 'one bar at a time');
    stand(1, { x: round.point!.x + 5000, y: round.point!.y, z: round.point!.z });
    tick(2);
    await w.host.callClient(1, 'spellbox:uiResult', { id: w.host.players.get(1)!.pushed('ui').at(-1).id, value: true });
    assert.equal((await working).ok, false);
    assert.equal(jobs.tasks.active(player(1))!.done, 0);

    // Just inside the reach counts; another map at the same numbers doesn't.
    stand(1, { ...round.point!, area: 'Hogsmeade_Interior' });
    assert.equal((await doStop(1, { walk: false })).ok, false);
    stand(1, { x: round.point!.x + 500, y: round.point!.y, z: round.point!.z });
    assert.deepEqual(await doStop(1, { walk: false }), { ok: true });
  });

  it('makes them wait between rounds and caps what an hour can pay', async () => {
    await start({ config: { tasks: { holdSeconds: 0, clip: '', cooldownSeconds: 30, maxRoundsPerHour: 3, maxBonusPerHour: '10g' } } });
    await adult(1, 'hogwarts_caretaker');
    const p = () => player(1);
    const vault = () => p().money.get('gringotts');
    const base = vault();

    assert.ok(jobs.tasks.start(p(), 'classrooms').ok);
    await doRound(1);
    assert.equal(vault(), base + coins(6));
    assert.match((jobs.tasks.start(p(), 'classrooms') as { reason: string }).reason, /next round can start in 30s/);
    tick(31);

    // The second round would take the hour past 10 Galleons: it pays what's left.
    assert.ok(jobs.tasks.start(p(), 'classrooms').ok);
    await doRound(1);
    assert.equal(vault(), base + coins(10));
    assert.match(w.host.players.get(1)!.pushed('notify').at(-1).message, /reached this hour's limit/);
    tick(31);
    assert.match((jobs.tasks.start(p(), 'classrooms') as { reason: string }).reason, /enough piece work for this hour/);

    // Abandoning a round starts the wait too, so nobody rerolls for the nearest rooms.
    tick(3600);
    assert.ok(jobs.tasks.start(p(), 'corridors').ok);
    assert.equal(jobs.tasks.cancel(p()), true);
    assert.match((jobs.tasks.start(p(), 'corridors') as { reason: string }).reason, /next round can start/);
    tick(31);
    for (let i = 0; i < 3; i++) {
      assert.ok(jobs.tasks.start(p(), 'corridors').ok, `round ${i + 1} of the hour`);
      await doRound(1);
      tick(31);
    }
    assert.match((jobs.tasks.start(p(), 'corridors') as { reason: string }).reason, /enough piece work for this hour/, 'three rounds an hour');
  });

  it('drops a round nobody finishes', async () => {
    await start();
    const c = await adult(1, 'hogwarts_caretaker');
    assert.ok(jobs.tasks.start(player(1), 'corridors').ok);
    tick(21 * 60);
    assert.equal(jobs.tasks.active(player(1)), null);
    assert.match(c.pushed('notify').at(-1).message, /took too long/);
  });
});

describe('routes and points', () => {
  it('says a job has no route yet instead of breaking, until staff place the points', async () => {
    await start();
    await adult(1, 'hogsmeade_sweeper');
    assert.match((jobs.tasks.start(player(1), 'sweeping') as { reason: string }).reason, /No route has been laid out/);
    assert.match((jobs.tasks.start(player(1)) as { reason: string }).reason, /No route has been laid out/);
    let view = await viewOf(1, 'work');
    assert.deepEqual(view.work!.rounds.map((r) => [r.id, r.ready]), [['sweeping', false], ['litter', false]]);
    const notice = (v: JobsView, id: string) => v.board.find((b) => b.id === id)!;
    assert.equal(notice(view, 'hogsmeade_sweeper').route, 'empty');
    assert.equal(notice(view, 'hogwarts_caretaker').route, 'ready');
    assert.equal(notice(view, 'three_broomsticks').route, 'none');
    assert.match(notice(view, 'hogsmeade_sweeper').about, /sweep the cobbles/);
    assert.match(notice(view, 'three_broomsticks').about, /Butterbeer/);
    assert.equal(notice(view, 'hogwarts_caretaker').bonus, coins(6));
    assert.equal(notice(view, 'hogwarts_caretaker').topPay, coins(20));

    // Staff stand where the point should be.
    const staff = w.host.join(9, 'acc-owner');
    await flush();
    await w.host.command(9, '/newchar Argus Filch male mature');
    await w.host.command(9, '/play 1');
    stand(9, { x: 1000, y: 2000, z: 30 });
    await w.host.command(9, '/jobpoint add hogsmeade_sweeper streets The fountain');
    await flush();
    assert.match(staff.chat.at(-1)!, /Added streets-1 to hogsmeade_sweeper\/streets \(1 in the pool now\)/);
    stand(9, { x: 4000, y: 2000, z: 30 });
    await w.host.command(9, '/jobpoint add hogsmeade_sweeper streets');
    await flush();
    await w.host.command(9, '/jobpoint add hogsmeade_sweeper nowhere');
    await flush();
    assert.match(staff.chat.at(-1)!, /has no pool "nowhere"/);

    view = await viewOf(1, 'work');
    assert.equal(view.work!.rounds[0]!.ready, true);
    // Two points for a five-stop round: it visits both and pays two fifths.
    assert.equal(view.work!.rounds[0]!.stops, 2);
    assert.equal(view.work!.rounds[0]!.pay, coins(2));
    assert.ok(jobs.tasks.start(player(1), 'sweeping').ok);
    assert.deepEqual(jobs.tasks.active(player(1))!.stops.map((s) => s.label), ['The fountain', 'streets-2']);
    const before = player(1).money.get('gringotts');
    await doRound(1);
    assert.equal(player(1).money.get('gringotts'), before + coins(2));

    // Ordinary players can't place points.
    await w.host.command(1, '/jobpoint add hogsmeade_sweeper streets');
    assert.equal(jobs.tasks.routes().hogsmeade_sweeper!.pools.streets!.length, 2);

    await w.host.command(9, '/jobpoint remove hogsmeade_sweeper streets streets-2');
    await flush();
    assert.deepEqual(jobs.tasks.routes().hogsmeade_sweeper!.pools.streets!.map((p) => p.id), ['streets-1']);
    await w.host.command(9, '/jobpoint remove hogwarts_caretaker classrooms charms');
    await flush();
    assert.match(staff.chat.at(-1)!, /comes from config\/routes.json/);
  });

  it('runs a delivery against the clock: pick up first, less for being late', async () => {
    await start({ config: { tasks: { holdSeconds: 0, clip: '', cooldownSeconds: 0 } } });
    const c = await adult(1, 'owl_post');
    assert.ok((await jobs.tasks.addPoint('owl_post', 'office', { label: 'Owl Post counter', x: 0, y: 0, z: 0 })).ok);
    for (let i = 1; i <= 3; i++) assert.ok((await jobs.tasks.addPoint('owl_post', 'doors', { label: `Door ${i}`, x: i * 3000, y: 0, z: 0 })).ok);
    // A shop counter from sb-shops is somewhere to deliver to as well; a closed one isn't.
    shops = [
      { id: 'honeydukes', label: 'Honeydukes', closed: false, reach: 300, spot: { area: 'Overland', x: 9000, y: 9000, z: 0 } },
      { id: 'shut', label: 'Shut', closed: true, reach: 300, spot: { area: 'Overland', x: 1, y: 1, z: 0 } },
    ];
    assert.deepEqual((await viewOf(1, 'work')).work!.rounds.map((r) => [r.id, r.stops, r.timeLimitSeconds]), [['parcels', 4, 360], ['express', 2, 150]]);

    assert.ok(jobs.tasks.start(player(1), 'parcels').ok);
    let round = jobs.tasks.active(player(1))!;
    assert.deepEqual(round.stops.map((s) => s.label), ['Owl Post counter', 'Door 1', 'Door 2', 'Door 3']);
    assert.equal(round.point!.action, 'Collect the parcels');
    assert.equal(round.endsInMs, 360_000);
    assert.equal(c.pushed('hud:track').filter((t) => t.key === 'sb-jobs:round').at(-1).endsInMs, 360_000);
    const base = player(1).money.get('gringotts');
    await doRound(1);
    assert.equal(player(1).money.get('gringotts'), base + coins(8), 'on time: the full bonus');

    assert.ok(jobs.tasks.start(player(1), 'parcels').ok);
    assert.deepEqual(await doStop(1), { ok: true });
    round = jobs.tasks.active(player(1))!;
    assert.equal(round.point!.action, 'Hand over the parcel');
    tick(400);
    await doRound(1);
    assert.equal(player(1).money.get('gringotts'), base + coins(8) + coins(4), 'late: half');
    assert.match(c.pushed('notify').at(-1).message, /finished late/);

    // The shop assistant's restocking round goes to the shop counters themselves.
    assert.ok(player(1).setJob('shop_assistant', 0, { force: true }).ok);
    player(1).setDuty(true);
    assert.ok(jobs.tasks.start(player(1), 'restock').ok);
    assert.deepEqual(jobs.tasks.active(player(1))!.stops.map((s) => s.label), ['Honeydukes']);
  });

  it('puts a round\'s points on the 3rd eye for as long as it lasts', async () => {
    await start({ resources: [...ALL.filter((r) => r !== 'sb-jobs')] });
    await adult(1, 'creature_keeper');
    await adult(2, 'creature_keeper');
    const zones = () => w.eye!.api.list().filter((r) => r.resource === 'sb-jobs');
    assert.equal(zones().length, 0, 'nothing on the eye while nobody works');
    assert.ok(jobs.tasks.start(player(1), 'feeding').ok);
    assert.equal(zones().length, 3);
    assert.ok(zones().every((z) => z.target.type === 'sphere' && z.options.includes('work')));
    await doRound(1);
    assert.equal(zones().length, 0, 'and taken off again when the round is over');

    // A job's desk offers "Start a round" to its own staff.
    assert.ok((await jobs.tasks.addPoint('creature_keeper', 'desk', { label: "The keeper's hut", x: 50, y: 50, z: 0 })).ok);
    assert.deepEqual(zones().map((z) => z.options), [['start', 'ledger']]);
  });

  it('lets another resource register a job\'s work as plain data and hear how rounds go', async () => {
    await start({ config: { tasks: { holdSeconds: 0, clip: '' } } });
    await adult(1, 'three_broomsticks');
    assert.equal((await viewOf(1, 'work')).tab, 'job', 'no rounds for the inn yet');
    const api = getJobs()!;
    assert.equal(api.tasks.register('nobody_works_here', { pools: {}, rounds: [] }).ok, false);
    assert.equal(api.tasks.register('hogwarts_caretaker', { pools: {}, rounds: [] }).ok, false, 'config routes win');
    assert.equal(api.tasks.register('three_broomsticks', { pools: {}, rounds: [{ id: 'x', label: 'X', action: 'Y', pool: 'tables', stops: 99, bonus: 1 }] }).ok, false, 'bad data is refused');
    const r = api.tasks.register('three_broomsticks', {
      about: 'Collect the empties.',
      pools: { tables: [{ id: 't1', label: 'Table by the fire', x: 10, y: 10, z: 0 }, { id: 't2', label: 'Snug', x: 900, y: 10, z: 0 }] },
      rounds: [{ id: 'glasses', label: 'Collecting glasses', action: 'Clear the table', icon: 'goblet', pool: 'tables', stops: 2, bonus: coins(3) }],
    }, 'my-inn');
    assert.deepEqual(r, { ok: true });
    const heard: [string, number][] = [];
    w.sb.on('jobs:roundFinished', (_p: SpellBoxPlayer, round: JobRoundInfo, pay: number) => heard.push([`${round.job}/${round.round}`, pay]));

    const view = await viewOf(1, 'work');
    assert.deepEqual(view.work!.rounds.map((o) => [o.label, o.action, o.pay]), [['Collecting glasses', 'Clear the table', coins(3)]]);
    assert.equal(view.board.find((b) => b.id === 'three_broomsticks')!.about, 'Collect the empties.');
    assert.ok(api.tasks.start(player(1)).ok);
    await doRound(1);
    assert.deepEqual(heard, [['three_broomsticks/glasses', coins(3)]]);
    assert.equal(api.tasks.unregister('three_broomsticks'), true);
    assert.equal(api.tasks.unregister('hogwarts_caretaker'), false);
    assert.equal((await viewOf(1, 'work')).work, null);
  });

  it('refuses a routes.json that makes no sense, naming the place', () => {
    const { problems } = parseRoutes({ greenhouse: { pools: { beds: [{ id: 'a', x: 'east', y: 0, z: 0 }] }, rounds: [{ id: 'water', pool: 'beds', stops: 40, bonus: '5g' }, { id: 'w2', pool: 'beds', bonus: 'lots' }] } });
    assert.equal(problems.length, 3);
    assert.match(problems[0]!, /greenhouse\.pools\.beds\.0/);
    assert.match(problems[1]!, /greenhouse\.rounds\.0\.stops/);
    assert.match(problems[2]!, /greenhouse\.rounds\.1\.bonus/);
    assert.equal(parseCoins('5g'), coins(5));
  });
});

describe('students and chores', () => {
  it('lets students do the caretaker\'s and greenhouse rounds after class, for half pay in coin', async () => {
    await start({ config: { tasks: { holdSeconds: 0, clip: '', cooldownSeconds: 0 } } });
    await playable(w, 1, 'acc-1');
    const p = () => player(1);
    assert.equal(p().data.stage, 'student');
    const view = await viewOf(1, 'work');
    assert.equal(view.work!.chores, true);
    assert.deepEqual([...new Set(view.work!.rounds.map((r) => r.job))], ['hogwarts_caretaker', 'greenhouse']);
    assert.ok(view.work!.rounds.every((r) => r.chore));
    assert.equal(view.work!.rounds.find((r) => r.id === 'classrooms')!.pay, coins(3));

    flags.day = 'class';
    assert.match((jobs.tasks.start(p(), 'watering') as { reason: string }).reason, /until class is over/);
    flags.day = 'curfew';
    assert.match((jobs.tasks.start(p(), 'watering') as { reason: string }).reason, /past curfew/);
    flags.day = 'free';
    assert.match((jobs.tasks.start(p(), 'castle', 'window_cleaner') as { reason: string }).reason, /isn't your job/);

    const purse = p().money.get('purse');
    const vault = p().money.get('gringotts');
    assert.ok(jobs.tasks.start(p(), 'watering').ok);
    assert.equal(jobs.tasks.active(p())!.chore, true);
    await doRound(1);
    assert.equal(p().money.get('purse'), purse + coins(2), 'half of 4 Galleons, in coin');
    assert.equal(p().money.get('gringotts'), vault);
    assert.match((await w.sb.money.history(p().citizenId))[0]!.reason, /chore: Watering round/);
    assert.equal(p().data.job.name, w.sb.jobs.default, 'no job needed, and none given');
  });

  it('keeps chores off when the owner says so', async () => {
    await start({ config: { students: { chores: false } } });
    await playable(w, 1, 'acc-1');
    assert.equal((await viewOf(1, 'work')).work, null);
    assert.match((jobs.tasks.start(player(1)) as { reason: string }).reason, /no chores/);
  });
});

describe('the boss and the ledger', () => {
  it('shows who did how many rounds, and counts wages into today', async () => {
    await start({ config: { tasks: { holdSeconds: 0, clip: '', cooldownSeconds: 0 } } });
    await adult(1, 'greenhouse', 2);
    await adult(2, 'greenhouse', 0);
    for (let i = 0; i < 2; i++) { assert.ok(jobs.tasks.start(player(2), 'watering').ok); await doRound(2); }
    assert.ok(jobs.tasks.start(player(1), 'pruning').ok);
    await doRound(1);
    jobs.payday();
    await flush();

    const boss = await viewOf(1, 'staff');
    assert.deepEqual(boss.staff!.rounds.map((r) => [r.name === `${player(2).data.charinfo.firstName} ${player(2).data.charinfo.lastName}`, r.today, r.week, r.bonus]), [[true, 2, 2, coins(8)], [true, 1, 1, coins(5)]]);
    assert.deepEqual(boss.today, { wages: coins(20), bonus: coins(5), rounds: 1 });
    const hand = await viewOf(2, 'work');
    assert.deepEqual(hand.today, { wages: coins(8), bonus: coins(8), rounds: 2 });
    assert.equal(hand.staff, null, 'the ledger is the boss\'s to read');

    // A week on, last week's rounds have dropped off the page.
    tick(8 * 86_400);
    assert.deepEqual((await viewOf(1, 'staff')).staff!.rounds, []);
    assert.deepEqual((await viewOf(1, 'work')).today, { wages: 0, bonus: 0, rounds: 0 });
  });

  it('starts and abandons rounds from the page, and from chat', async () => {
    await start();
    const c = await adult(1, 'hogwarts_caretaker');
    const started = await call(1, 'sb-jobs:start', { job: 'hogwarts_caretaker', round: 'corridors' });
    assert.equal(started.ok, true);
    assert.equal(started.view.work.active.round, 'corridors');
    assert.equal(started.view.work.active.stops.length, 3);
    const again = await call(1, 'sb-jobs:start', { job: 'hogwarts_caretaker', round: 'classrooms' });
    assert.equal(again.ok, false);
    assert.match(again.reason, /already on a round/);
    await w.host.command(1, '/round');
    assert.match(c.chat.at(-1)!, /Corridor rounds: 0\/3 done/);
    const dropped = await call(1, 'sb-jobs:abandon');
    assert.equal(dropped.ok, true);
    assert.equal(dropped.view.work.active, null);
    tick(60);
    await w.host.command(1, '/round classrooms');
    assert.equal(jobs.tasks.active(player(1))!.round, 'classrooms');
    await w.host.command(1, '/work');
    assert.match(c.chat.at(-1)!, /Can't tell where/, 'the game has to say where they are');
    stand(1, { x: 0, y: 0, z: 0 });
    await w.host.command(1, '/work');
    assert.match(c.chat.at(-1)!, /need to be at/);
    await w.host.command(1, '/round stop');
    assert.match(c.chat.at(-1)!, /Round abandoned/);
    assert.deepEqual(await call(1, 'sb-jobs:keys'), { page: 'j', work: 'h' });
  });
});
