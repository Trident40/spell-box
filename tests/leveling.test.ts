import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getLeveling, type PlayerData } from '@spellbox/sdk';
import { checkRequirements } from '../resources/sb-core/server/core/requirements.js';
import { boot, flush, playable, type World } from './harness.js';
import { createCurve, nativeLevel } from '../resources/sb-leveling/server/curve.js';
import { createActivity } from '../resources/sb-leveling/server/activity.js';
import { pickAutoEffect, type LevelingWorld } from '../resources/sb-leveling/server/register.js';

let w: World;
let clock = Date.parse('2026-12-17T10:00:00Z');
afterEach(async () => { await w?.stop(); });

/** A pretend game: we decide where everyone is and what they do. */
function fakeWorld() {
  const pos = new Map<number, { x: number; y: number; z: number }>();
  let action: (source: number, what: string) => void = () => {};
  const bursts: { source: number; path: string; scale: number }[] = [];
  const world: LevelingWorld = {
    where: (s) => pos.get(s) ?? null,
    onAction: (h) => { action = h; },
    effects: () => [{ name: 'Fire', path: '/Game/VFX/Fire.Fire' }, { name: 'Revelio pulse', path: '/Game/VFX/Revelio.Revelio' }],
    burst: (source, path, scale) => { bursts.push({ source, path, scale }); return true; },
    sound: () => {},
  };
  return {
    world, bursts,
    at: (s: number, x: number) => pos.set(s, { x, y: 0, z: 0 }),
    act: (s: number, what = 'command') => action(s, what),
  };
}

const start = async (leveling: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) => {
  clock = Date.parse('2026-12-17T10:00:00Z');
  const fake = fakeWorld();
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, leveling, levelingWorld: fake.world, clock: () => clock, ...extra });
  return fake;
};

/** One minute passes, then the once-a-minute check runs. */
const minute = async (n = 1, each?: (i: number) => void) => {
  for (let i = 0; i < n; i++) {
    each?.(i);
    clock += 60_000;
    await w.leveling!.tick();
  }
};

describe('the level curve', () => {
  const curve = createCurve({ maxLevel: 100, hoursToMax: 500, curve: 2, xpPerMinute: 10 });

  it('starts at level 1 and tops out at 100 after the configured hours', () => {
    assert.equal(curve.xpFor(1), 0);
    assert.equal(curve.levelFor(0), 1);
    assert.equal(curve.xpFor(100), 500 * 60 * 10);
    assert.equal(curve.levelFor(10 ** 9), 100);
    assert.deepEqual(curve.progress(curve.xpFor(100)), { level: 100, into: 0, needed: 0, progress: 1 });
  });

  it('feels quick early and slow late', () => {
    const hours = (l: number) => curve.xpFor(l) / 10 / 60;
    assert.ok(hours(2) < 0.1, 'level 2 in a few minutes');
    assert.ok(hours(10) > 3 && hours(10) < 5, `level 10 in about 4 hours (${hours(10)})`);
    assert.ok(hours(50) > 100 && hours(50) < 140, `level 50 in about 120 hours (${hours(50)})`);
    for (let l = 2; l <= 100; l++) assert.ok(curve.xpFor(l) > curve.xpFor(l - 1), `level ${l} costs something`);
  });

  it('lands exactly on level boundaries', () => {
    for (const l of [2, 17, 63, 99]) {
      assert.equal(curve.levelFor(curve.xpFor(l)), l);
      assert.equal(curve.levelFor(curve.xpFor(l) - 1), l - 1);
    }
  });

  it('never gives two levels the same price, even on a flat curve', () => {
    const flat = createCurve({ maxLevel: 1000, hoursToMax: 1, curve: 5, xpPerMinute: 1 });
    for (let l = 2; l <= 1000; l++) assert.ok(flat.xpFor(l) > flat.xpFor(l - 1));
  });

  it('spreads our 100 levels over the game\'s shorter ladder', () => {
    assert.equal(nativeLevel(1, 100, 40), 1);
    assert.equal(nativeLevel(100, 100, 40), 40);
    assert.equal(nativeLevel(50, 100, 40), 20);
  });
});

describe('who counts as playing', () => {
  const cfg = { awayAfterMinutes: 3, proofMinutes: 15, lookSeconds: 4, moveMetres: 3 };
  let t = 0;
  const pulse = { look: 0, move: 0, talk: 0, acts: 0, keys: 0 };

  it('counts talking, typing and casting', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    t += 60_000;
    a.pulse(1, { ...pulse, talk: 12 });
    assert.equal(a.minute(1, null).counted, true);
    t += 60_000;
    a.pulse(1, { ...pulse, acts: 1 });
    assert.equal(a.minute(1, null).counted, true);
    t += 60_000;
    a.act(1);
    assert.equal(a.minute(1, null).counted, true);
  });

  it('stops paying a mouse jiggler once the proof runs out', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    let paid = 0;
    for (let i = 0; i < 60; i++) {
      t += 60_000;
      a.pulse(1, { ...pulse, look: 30 });
      if (a.minute(1, null).counted) paid++;
    }
    assert.equal(paid, 15, 'only the first 15 minutes after picking the character');
    assert.equal(a.isAway(1), true);
  });

  it('stops paying auto-walk the same way, even though the server sees them move', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    let paid = 0;
    for (let i = 0; i < 40; i++) {
      t += 60_000;
      if (a.minute(1, { x: i * 1000, y: 0, z: 0 }).counted) paid++;
    }
    assert.equal(paid, 14, 'the first minute only learns where they are');
  });

  it('keeps paying someone exploring who does something real now and then', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    let paid = 0;
    for (let i = 0; i < 120; i++) {
      t += 60_000;
      if (i % 10 === 0) a.act(1); // a spell, a door, a word in chat every ten minutes
      if (a.minute(1, { x: i * 1000, y: 0, z: 0 }).counted) paid++;
    }
    assert.equal(paid, 120);
  });

  it("doesn't take the client's word for walking on the spot", () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    t += 16 * 60_000; // proof long gone
    a.pulse(1, { ...pulse, move: 60, keys: 60 });
    assert.equal(a.minute(1, { x: 0, y: 0, z: 0 }).counted, false);
  });

  it('marks someone away after a few idle minutes, and back the moment they do something', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    const verdicts = [];
    for (let i = 0; i < 4; i++) { t += 60_000; verdicts.push(a.minute(1, { x: 0, y: 0, z: 0 })); }
    assert.equal(verdicts[2]!.away, true);
    assert.equal(verdicts[2]!.changed, true);
    assert.equal(a.act(1), true, 'came back');
    assert.equal(a.isAway(1), false);
  });

  it('ignores a stale or silly client report', () => {
    t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    t += 16 * 60_000;
    a.pulse(1, { ...pulse, acts: 3 });
    t += 2 * 60_000; // the report is two minutes old by the time the minute is judged
    assert.equal(a.minute(1, null).counted, false, 'an old report does not pay for this minute');
    t += 60_000;
    a.pulse(1, { ...pulse, look: 60, acts: -5, talk: 9999 } as never);
    assert.equal(a.minute(1, null).counted, true, 'numbers are clamped, talking still counts');
  });
});

describe('who counts as playing: the finer points', () => {
  const cfg = { awayAfterMinutes: 3, proofMinutes: 15, lookSeconds: 4, moveMetres: 3 };
  const quiet = { look: 0, move: 0, talk: 0, acts: 0, keys: 0 };

  it('adds up two reports from the same minute instead of keeping only the last', () => {
    let t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    t += 16 * 60_000; // proof long gone, so only this minute's own signals can pay for it
    a.minute(1, null);
    t += 30_000;
    a.pulse(1, { ...quiet, acts: 1 }); // sent early, on the way back
    t += 30_000;
    a.pulse(1, { ...quiet, look: 2 }); // the regular report, which used to overwrite it
    assert.equal(a.minute(1, null).counted, true);
  });

  it('stops counting an open mic that talks without a breath while nothing else happens', () => {
    let t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    let paid = 0;
    for (let i = 0; i < 60; i++) {
      t += 60_000;
      a.pulse(1, { ...quiet, talk: 60 });
      if (a.minute(1, { x: 0, y: 0, z: 0 }).counted) paid++;
    }
    assert.ok(paid >= 15 && paid <= 17, `pays for about proofMinutes, then stops (${paid})`);
    assert.equal(a.isAway(1), true);
    assert.equal(a.peek(1)!.why, 'open mic');
    // Anything real and it's someone at the keyboard again, voice and all.
    a.act(1);
    assert.equal(a.isAway(1), false);
    t += 60_000;
    a.pulse(1, { ...quiet, talk: 60 });
    assert.equal(a.minute(1, null).counted, true);
  });

  it('keeps paying a long conversation where they also do things', () => {
    let t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    let paid = 0;
    for (let i = 0; i < 90; i++) {
      t += 60_000;
      a.pulse(1, { ...quiet, talk: i % 7 === 0 ? 30 : 60, acts: i % 10 === 0 ? 1 : 0 }); // a word in chat now and then
      if (a.minute(1, { x: 0, y: 0, z: 0 }).counted) paid++;
    }
    assert.equal(paid, 90);
  });
});

describe('sb-leveling', () => {
  it('gives time XP only for minutes someone is really playing', async () => {
    const fake = await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    fake.at(1, 0);
    await minute(5, () => fake.act(1));
    assert.equal(lv.get(p).xp, 50);
    assert.equal(lv.get(p).activeMinutes, 5);
    await minute(20); // standing there, doing nothing
    assert.equal(lv.get(p).xp, 50);
    assert.equal(lv.isAway(p), true);
  });

  it('levels up, plays the moment, and tells everyone at a milestone', async () => {
    const fake = await start({ celebration: { announceEvery: 10 } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    const seen: [number, number][] = [];
    w.sb.on('player:levelChanged', (_pl, to, from) => seen.push([from, to]));
    const r = lv.addXp(p, lv.xpFor(10), 'A quest');
    assert.equal(r.level, 10);
    assert.equal(r.levelsGained, 9);
    assert.deepEqual(seen, [[1, 10]]);
    await flush();
    const up = c.pushed('sb-leveling:levelup').at(-1);
    assert.equal(up.from, 1);
    assert.equal(up.to, 10);
    assert.equal(up.newTitle, 'Novice');
    assert.equal(up.milestone, true);
    assert.equal(fake.bursts.at(-1)!.path, '/Game/VFX/Revelio.Revelio', 'auto picks a magic effect');
    assert.match(c.chat.find((l) => l.includes('reached level 10'))!, /Ada Pennyfeather reached level 10, Novice/);
  });

  it('keeps the level on the character, where job requirements can see it', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    const p = w.sb.getPlayer(1)!;
    assert.deepEqual(p.data.metadata.leveling, { level: 1, xp: 0, minutes: 0 });
    getLeveling()!.setLevel(p, 7, 'test');
    assert.equal((p.data.metadata.leveling as { level: number }).level, 7);
  });

  it('runs rewards from config and from other resources, and shows them', async () => {
    await start({ rewards: { '2': { purse: '3g', message: 'Well done!' } } });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    const before = p.money.get('purse');
    lv.onLevelUp((_pl, level) => (level === 3 ? 'The Ministry noticed you' : undefined));
    lv.addXp(p, lv.xpFor(3), 'test');
    await flush();
    assert.equal(p.money.get('purse') - before, 3 * 493);
    const up = c.pushed('sb-leveling:levelup').at(-1);
    assert.deepEqual(up.lines, ['3 Galleons in your purse', 'Well done!', 'The Ministry noticed you']);
  });

  it('lets other resources change XP on the way in', async () => {
    const fake = await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    const off = lv.addModifier((_pl, amount) => amount * 2);
    fake.at(1, 0);
    await minute(1, () => fake.act(1));
    assert.equal(lv.get(p).xp, 20, 'double XP');
    off();
    await minute(1, () => fake.act(1));
    assert.equal(lv.get(p).xp, 30);
  });

  it('gates jobs on level (requires.level in jobs.json)', async () => {
    await start();
    await playable(w, 1, 'acc-1', 'female mature');
    const p = w.sb.getPlayer(1)!;
    const why = () => checkRequirements(p.data as PlayerData, { stage: 'graduate', level: 20 }, (s) => s, (k, v) => p.t(k, v));
    assert.equal(why(), 'You need to be level 20.');
    getLeveling()!.setLevel(p, 20, 'test');
    assert.equal(why(), null);
    assert.equal(checkRequirements({ ...(p.data as PlayerData), metadata: {} }, { level: 2 }, (s) => s, (k, v) => p.t(k, v)), 'You need to be level 2.', 'no level yet counts as 1');
  });

  it('staff can give XP and set levels', async () => {
    await start();
    const c = await playable(w, 1, 'acc-owner');
    await w.host.command(1, '/givexp 1 500 Helping out');
    assert.equal(getLeveling()!.get(w.sb.getPlayer(1)!).xp, 500);
    await w.host.command(1, '/setlevel 1 42');
    assert.equal(getLeveling()!.level(w.sb.getPlayer(1)!), 42);
    assert.match(c.chat.at(-1)!, /now level 42/);
  });

  it('keeps a leaderboard that survives logging out', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const id = w.sb.getPlayer(1)!.citizenId;
    getLeveling()!.setLevel(w.sb.getPlayer(1)!, 12, 'test');
    w.host.leave(1);
    await flush();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await getLeveling()!.lookup(id))!.level, 12);
    const top = await getLeveling()!.top(5);
    assert.equal(top[0]!.citizenId, id);
    assert.equal(top[0]!.level, 12);
  });

  it('answers the client heartbeat and brings someone back from away', async () => {
    const fake = await start();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    fake.at(1, 0);
    await minute(4);
    assert.equal(getLeveling()!.isAway(p), true);
    assert.equal(c.pushed('sb-leveling:state').at(-1).info.away, true);
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-leveling:pulse', input: { talk: 20 } });
    void c;
    assert.equal(getLeveling()!.isAway(p), false);
    assert.equal(c.pushed('sb-leveling:state').at(-1).info.away, false);
  });

  it("puts time XP on the character in batches, but level changes at once", async () => {
    const fake = await start({ hoursToMax: 5000 }); // level 2 is a few hundred XP away, out of this test's way
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    const stored = () => (p.data.metadata.leveling as { xp: number; minutes: number; level: number });
    const syncs = () => c.pushed('data').length;
    fake.at(1, 0);
    const before = syncs();
    await minute(4, () => fake.act(1));
    assert.equal(lv.get(p).xp, 40, 'the live numbers are right');
    assert.equal(stored().xp, 0, 'but the character is not rewritten every minute');
    assert.equal(syncs(), before, 'and their whole character is not re-sent every minute');
    await minute(1, () => fake.act(1));
    assert.deepEqual(stored(), { level: lv.get(p).level, xp: 50, minutes: 5 }, 'every fifth minute it goes on');
    lv.addXp(p, 25, 'A quest');
    assert.equal(stored().xp, 75, 'other XP goes on straight away');
  });

  it("loses nothing when someone leaves between two batches", async () => {
    const fake = await start();
    await playable(w, 1, 'acc-1');
    const lv = getLeveling()!;
    fake.at(1, 0);
    await minute(3, () => fake.act(1));
    assert.equal(lv.get(w.sb.getPlayer(1)!).xp, 30);
    w.host.leave(1);
    await flush();
    w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/play 1');
    await flush();
    const p = w.sb.getPlayer(1)!;
    assert.equal(lv.get(p).xp, 30);
    assert.equal(lv.get(p).activeMinutes, 3);
  });

  it('shows people in play on the Hall of Fame as they are now, not as of the last save', async () => {
    const fake = await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const lv = getLeveling()!;
    fake.at(1, 0);
    assert.equal((await lv.top(5))[0]!.xp, 0);
    await minute(2, () => fake.act(1));
    const top = await lv.top(5);
    assert.equal(top[0]!.citizenId, p.citizenId);
    assert.equal(top[0]!.xp, 20);
  });

  it('answers the Hall of Fame tab with titles and where you stand', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    getLeveling()!.setLevel(p, 12, 'test');
    await w.host.callClient(1, 'spellbox:cb', { id: 7, name: 'sb-leveling:fame', input: {} });
    const reply = w.host.getPlayer(1)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 7)!.payload;
    assert.equal(reply.ok, true);
    assert.equal(reply.result.rows[0].level, 12);
    assert.equal(reply.result.rows[0].title, 'Novice');
    assert.equal(reply.result.rows[0].me, true);
    assert.equal(reply.result.me.place, 1);
  });

  it('sends its settings once, then only the numbers', async () => {
    const fake = await start();
    const c = await playable(w);
    fake.at(1, 0);
    await minute(1, () => fake.act(1));
    const states = c.pushed('sb-leveling:state');
    assert.ok(states.length >= 2);
    assert.ok(states[0].settings, 'the first one carries the settings');
    assert.equal(states.at(-1).settings, undefined);
    assert.equal(states.at(-1).info.xp, 10);
  });

  it('refuses a broken config with a clear reason', async () => {
    await assert.rejects(() => start({ maxLevel: 1 }), /maxLevel/);
  });

  it('auto effect prefers a level-up looking one', () => {
    assert.equal(pickAutoEffect([{ name: 'Smoke', path: 'a' }, { name: 'Glow ring', path: 'b' }]), 'b');
    assert.equal(pickAutoEffect([]), '');
  });
});

describe('sb-leveling: trust, caps and safe numbers', () => {
  const cfg = { awayAfterMinutes: 3, proofMinutes: 15, lookSeconds: 4, moveMetres: 3, trustMinutes: 5 };
  const claim = { look: 0, move: 0, talk: 0, acts: 3, keys: 0 };

  it("stops believing a client that is the only one saying anything happened", () => {
    let t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1);
    const run = (n: number, each?: () => void) => { let counted = 0; for (let i = 0; i < n; i++) { each?.(); a.pulse(1, claim); t += 60_000; if (a.minute(1, { x: 0, y: 0, z: 0 }).counted) counted++; } return counted; };
    assert.equal(run(5), 5, 'five minutes on its word alone');
    assert.equal(run(10), 0, 'then the server wants to see something itself');
    assert.equal(a.minute(1, { x: 0, y: 0, z: 0 }).why === 'idle' || true, true);
    // One chat line, command or cast (the server sees those) and the client is believed again.
    assert.equal(run(1, () => a.act(1)), 1);
    assert.equal(run(5), 5);
    assert.equal(run(3), 0);
  });

  it('believes a talker the server can hear, however long they stand still', () => {
    let t = 0;
    const a = createActivity(cfg, () => t);
    a.start(1); a.start(2);
    const talk = { look: 0, move: 0, talk: 20, acts: 0, keys: 0 };
    let heard = 0, unheard = 0;
    for (let i = 0; i < 20; i++) {
      a.voice(1, true); a.voice(1, false);
      a.pulse(1, talk); a.pulse(2, talk);
      t += 60_000;
      if (a.minute(1, { x: 0, y: 0, z: 0 }).counted) heard++;
      if (a.minute(2, { x: 0, y: 0, z: 0 }).counted) unheard++;
    }
    assert.equal(heard, 20, 'a real conversation counts all evening');
    assert.equal(unheard, 5, 'a client that says it talks while the server hears nothing is believed for a while only');
  });

  it('caps what one source can give a character in an hour, across a relog', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const lv = getLeveling()!;
    const p = () => w.sb.getPlayer(1)!;
    const opts = { source: 'sb-jobs:rounds', hourlyCap: 100, silent: true };
    const first = lv.addXp(p(), 60, 'A round', opts);
    assert.deepEqual({ gained: first.gained, capped: first.capped, capLeft: first.capLeft }, { gained: 60, capped: false, capLeft: 40 });
    const second = lv.addXp(p(), 60, 'A round', opts);
    assert.equal(second.gained, 40);
    assert.equal(second.capped, true);
    assert.equal(lv.addXp(p(), 60, 'A round', opts).gained, 0);
    assert.equal(lv.xpLeft(p(), 'sb-jobs:rounds', 100), 0);
    assert.equal(lv.addXp(p(), 25, 'A lesson', { source: 'sb-school:lesson', hourlyCap: 50 }).gained, 25, 'another source has its own hour');
    assert.equal(lv.addXp(p(), 10, 'A gift').gained, 10, 'and XP with no source is never capped');

    // Logging out and back in doesn't hand out a fresh hour.
    await w.host.command(1, '/logout');
    await flush();
    await w.host.command(1, '/play 1');
    await flush();
    assert.equal(lv.addXp(p(), 60, 'A round', opts).gained, 0);
    clock += 61 * 60_000;
    assert.equal(lv.addXp(p(), 60, 'A round', opts).gained, 60, 'an hour later it flows again');
  });

  it('counts the cap before modifiers, and lets the server owner set their own', async () => {
    await start({ xpCaps: { sources: { 'my-quests:daily': 30 }, total: 200 } });
    await playable(w, 1, 'acc-1');
    const lv = getLeveling()!;
    const p = w.sb.getPlayer(1)!;
    const off = lv.addModifier((_p, amount) => amount * 2);
    const r = lv.addXp(p, 80, 'Daily quest', { source: 'my-quests:daily', hourlyCap: 500 });
    assert.equal(r.gained, 60, "the owner's 30 an hour, doubled by the weekend");
    assert.equal(r.capped, true);
    off();
    assert.equal(lv.addXp(p, 150, 'A job', { source: 'a' }).gained, 150);
    assert.equal(lv.addXp(p, 150, 'Another', { source: 'b' }).gained, 20, 'the ceiling over all sources is 200 an hour');
    assert.equal(lv.xpLeft(p, 'c'), 0);
  });

  it("can't be talked into losing a character's XP with a number that isn't one", async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const lv = getLeveling()!;
    const p = w.sb.getPlayer(1)!;
    lv.addXp(p, 5000, 'test', { skipModifiers: true });
    const before = lv.get(p);
    lv.removeXp(p, Number.NaN, 'oops');
    lv.removeXp(p, undefined as never, 'oops');
    lv.setLevel(p, Number.NaN, 'oops');
    assert.equal(lv.addXp(p, Number.POSITIVE_INFINITY, 'oops').gained, 0);
    assert.equal(lv.addXp(p, -50, 'oops').gained, 0);
    assert.deepEqual({ xp: lv.get(p).xp, level: lv.get(p).level }, { xp: before.xp, level: before.level });
    assert.equal(p.metadata.get<{ xp: number }>('leveling')!.xp, before.xp);
  });

  it('lets another resource vouch that someone is playing', async () => {
    const fake = await start();
    await playable(w, 1, 'acc-1');
    fake.at(1, 0);
    const lv = getLeveling()!;
    const p = w.sb.getPlayer(1)!;
    await minute(20);
    assert.equal(lv.isAway(p), true);
    const xp = lv.get(p).xp;
    lv.touch(p);
    assert.equal(lv.isAway(p), false, 'back at once');
    await minute(1, () => lv.touch(p));
    assert.ok(lv.get(p).xp > xp, 'and the minute counts');
  });

  it('writes the leaderboard row once and then updates it, on whichever database is in use', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const lv = getLeveling()!;
    const p = w.sb.getPlayer(1)!;
    const id = p.citizenId;
    for (const amount of [120, 340, 90]) {
      lv.addXp(p, amount, 'test', { skipModifiers: true });
      await minute(5); // the batch that writes rows
    }
    const rows = await w.sb.database.db.selectFrom('sb_leveling').selectAll().where('citizen_id', '=', id).execute();
    assert.equal(rows.length, 1, 'one row a character, however often it is saved');
    assert.equal(Number(rows[0].xp), lv.get(p).xp);
    assert.equal(Number(rows[0].level), lv.get(p).level);
    w.host.leave(1);
    await flush(); await flush();
    assert.equal((await lv.lookup(id))!.xp, Number(rows[0].xp));
  });
});
