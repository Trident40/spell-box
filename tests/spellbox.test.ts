import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { coins, formatCoins, getSchool, getSpells, parseCoins, SPELLBOX_VERSION } from '@spellbox/sdk';
import { boot, flush, playable, type World } from './harness.js';
import { formatSpot } from '../resources/sb-admin/server/register.js';

let w: World;
const start = async (options?: Parameters<typeof boot>[0]) => { w = await boot(options); return w; };
afterEach(async () => { await w?.stop(); });

describe('boot', () => {
  it('writes each resource its own default config on first start', async () => {
    await start();
    for (const f of ['items', 'jobs', 'gangs']) assert.ok(fs.existsSync(path.join(w.dir, 'sb-core', 'config', `${f}.json`)), f);
    assert.ok(fs.existsSync(path.join(w.dir, 'sb-school', 'config', 'subjects.json')), 'subjects live with sb-school');
    assert.ok(!fs.existsSync(path.join(w.dir, 'sb-core', 'config', 'subjects.json')));
  });

  it('registers the core export and the SDK finds the optional resources', async () => {
    await start();
    assert.equal((w.host.exports.get('core') as { version: string }).version, SPELLBOX_VERSION);
    assert.ok(getSchool(), 'sb-school is found');
    assert.ok(getSpells(), 'sb-spells is found');
  });

  it('runs with nothing but sb-core and sb-characters', async () => {
    await start({ resources: ['sb-characters'] });
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    assert.equal(p.data.stage, 'student');
    assert.equal(p.data.school.house, 'Unaffiliated', 'no sb-school, no Sorting');
    assert.deepEqual(p.data.school.enrolled, []);
    assert.equal(getSchool(), undefined);
  });
});

describe('characters', () => {
  it('shows the character screen on join, with the school settings', async () => {
    await start();
    const p = w.host.join(1, 'acc-1');
    await flush();
    const screen = p.pushed('characters').at(-1);
    assert.deepEqual(screen.characters, []);
    assert.equal(screen.max, 3);
    assert.deepEqual(screen.options, { sorting: 'random', allowMatureStudents: false });
  });

  it('creates a sorted first-year student with core classes and pocket money', async () => {
    await start();
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    assert.equal(player.data.stage, 'student');
    assert.equal(player.data.school.year, 1);
    assert.equal(player.data.school.house, 'Ravenclaw');
    assert.equal(p.house, 'Ravenclaw', 'native house is set');
    assert.ok(player.data.school.enrolled.includes('charms'));
    assert.ok(!player.data.school.enrolled.includes('arithmancy'), 'electives start in year 3');
    assert.equal(player.data.money.gringotts, 0);
    assert.equal(player.data.money.purse, coins(20));
    assert.ok(p.pushed('data').length > 0, 'data synced to the client');
  });

  it('lets players pick their house when the server allows it', async () => {
    await start({ school: { sorting: 'choice' } });
    await playable(w, 1, 'acc-1', 'female slytherin');
    assert.equal(w.sb.getPlayer(1)!.data.school.house, 'Slytherin');
  });

  it('rejects silly names and respects the character limit', async () => {
    await start();
    const p = w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/newchar X1 Y');
    assert.match(p.chat.at(-1)!, /Names need/);
    for (const n of ['Aa', 'Bb', 'Cc']) await w.host.command(1, `/newchar ${n} Smith`);
    await w.host.command(1, '/newchar Dd Smith');
    assert.match(p.chat.at(-1)!, /already have 3/);
  });

  it('runs creation hooks from other resources, which can refuse', async () => {
    await start();
    w.sb.characters.onCreate((draft, input) => {
      if (input.lastName === 'Voldemort') return 'We do not say that name here.';
      draft.metadata.welcomeKit = true;
    });
    const p = w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/newchar Tom Voldemort');
    assert.equal(p.chat.at(-1), 'We do not say that name here.');
    await w.host.command(1, '/newchar Tom Riddle');
    await w.host.command(1, '/play 1');
    assert.equal(w.sb.getPlayer(1)!.metadata.get('welcomeKit'), true);
  });

  it('creates and selects through the character screen callbacks', async () => {
    await start();
    const p = w.host.join(1, 'acc-1');
    await flush();
    await w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'sb-characters:create', input: { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female' } });
    const list = p.pushed('characters').at(-1).characters;
    assert.equal(list.length, 1, 'the screen gets the new list');
    await w.host.callClient(1, 'spellbox:cb', { id: 2, name: 'sb-characters:select', input: list[0].citizenId });
    assert.deepEqual(p.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 2)?.payload, { id: 2, ok: true, result: { ok: true } });
    assert.ok(w.sb.getPlayer(1));
  });

  it("won't load another account's character", async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const id = w.sb.getPlayer(1)!.citizenId;
    w.host.join(2, 'acc-2');
    await flush();
    assert.equal((await w.sb.characters.select(2, id)).ok, false);
  });

  it('saves on disconnect and restores on the next login', async () => {
    await start();
    await playable(w);
    const player = w.sb.getPlayer(1)!;
    player.money.add('purse', coins(15), 'test');
    player.metadata.set('stress', 7);
    w.host.leave(1);
    await flush();
    w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/play 1');
    const back = w.sb.getPlayer(1)!;
    assert.equal(back.data.money.purse, coins(35));
    assert.equal(back.metadata.get('stress'), 7);
  });

  it("doesn't strand a character when the player leaves mid-select", async () => {
    await start();
    w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/newchar Ada Pennyfeather');
    const id = (await w.sb.characters.list(1))[0]!.citizenId;
    const picking = w.sb.characters.select(1, id); // still reading the row...
    w.host.leave(1); // ...when they quit
    assert.equal((await picking).ok, false);
    await flush();
    assert.equal(w.sb.getPlayer(1), undefined);
    assert.equal(w.sb.getPlayerByCitizenId(id), undefined, 'the character is free to play again');
  });

  it('/logout goes back to the character screen', async () => {
    await start();
    const p = await playable(w);
    const before = p.pushed('characters').length;
    await w.host.command(1, '/logout');
    assert.equal(w.sb.getPlayer(1), undefined);
    assert.equal(p.pushed('characters').length, before + 1);
  });
});

describe('Hogwarts life', () => {
  it('teaches the lesson spell through sb-spells and tells the client to play it', async () => {
    await start();
    const p = await playable(w);
    const player = w.sb.getPlayer(1)!;
    const school = getSchool()!;
    const spells = getSpells()!;
    assert.deepEqual(school.passLesson(player, 'charms', 'lumos'), { ok: true });
    assert.ok(spells.has(player, 'Lumos'));
    assert.deepEqual(p.pushed('learnSpell').at(-1), { spell: 'Lumos' });
    assert.equal(school.passLesson(player, 'charms', 'lumos').ok, false, 'no double pass');
    assert.equal(school.passLesson(player, 'charms', 'accio').ok, false, 'year 4 lesson in year 1');
    assert.equal(spells.grant(player, 'Lumos'), false, 'already known');
    assert.ok(spells.revoke(player, 'Lumos'));
  });

  it('only lets staff award points, and tracks the House Cup', async () => {
    await start();
    await playable(w, 1, 'acc-1');
    const student = w.sb.getPlayer(1)!;
    const prof = w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(1, '/points 1 50 cheating');
    assert.equal(student.data.school.housePoints, 0);
    await w.host.command(2, '/points 1 10 brilliant answer');
    assert.equal(student.data.school.housePoints, 10);
    await flush();
    const cup = await getSchool()!.housePoints();
    assert.equal(cup[student.data.school.house], 10);
    assert.match(prof.chat.at(-1)!, /\+10/);
  });

  it('runs a full school career: years, exams, graduation, then a career', async () => {
    await start();
    await playable(w);
    const s = w.sb.getPlayer(1)!;
    const school = getSchool()!;
    assert.equal(s.setJob('auror', 0).ok, false, 'students cannot take adult jobs');
    for (let y = 1; y < 5; y++) assert.ok(school.advanceYear(s).ok);
    assert.ok(school.recordExam(s, 'owl', 'defence', 'O').ok);
    assert.equal(school.recordExam(s, 'newt', 'defence', 'O').ok, false, 'N.E.W.T.s are year 7');
    assert.equal(school.graduate(s).ok, false, 'too early');
    school.advanceYear(s); school.advanceYear(s);
    for (const subj of ['defence', 'charms', 'potions']) school.recordExam(s, 'newt', subj, 'E');
    school.recordExam(s, 'newt', 'transfiguration', 'P');
    let graduated = 0;
    w.sb.on('player:graduated', () => { graduated++; });
    assert.deepEqual(school.graduate(s), { ok: true });
    assert.equal(s.data.stage, 'graduate');
    assert.equal(graduated, 1);

    const refused = s.setJob('auror', 0);
    assert.equal(refused.ok, false);
    assert.match((refused as { reason: string }).reason, /Transfiguration N\.E\.W\.T\./, 'subject labels come from sb-school');
    assert.ok(s.setJob('healer', 0).ok === false, 'healer needs herbology');
    assert.ok(s.setJob('ministry', 1).ok);
    assert.equal(s.data.job.gradeLabel, 'Ministry Official');
  });

  it('can let mature students skip school when the server allows it', async () => {
    await start({ school: { allowMatureStudents: true } });
    await playable(w, 1, 'acc-1', 'female mature');
    assert.equal(w.sb.getPlayer(1)!.data.stage, 'graduate');
  });
});

describe('wizarding money', () => {
  it('converts Galleons, Sickles and Knuts', () => {
    assert.equal(coins(1), 493);
    assert.equal(coins(0, 1), 29);
    assert.equal(formatCoins(coins(5, 1, 6)), '5 Galleons, 1 Sickle, 6 Knuts');
    assert.equal(formatCoins(coins(5, 1, 6), 'short'), '5G 1S 6K');
    assert.equal(formatCoins(0), '0 Knuts');
    assert.equal(parseCoins('5g 3s 2k'), coins(5, 3, 2));
    assert.equal(parseCoins('2 galleons, 4 sickles'), coins(2, 4));
    assert.equal(parseCoins('12'), coins(12));
    assert.equal(parseCoins('lots'), null);
    assert.equal(parseCoins('5g and a bit'), null);
  });
});

describe('economy', () => {
  it('gives students pocket money (sb-school)', async () => {
    await start();
    const c = await playable(w, 1, 'acc-1', 'male mature');
    assert.ok(c.chat.some((m) => /every character start at Hogwarts/.test(m)), 'mature students are off by default');
    await w.host.command(1, '/newchar Ada Pennyfeather');
    await w.host.command(1, '/play 1');
    const student = w.sb.getPlayer(1)!;
    assert.equal(student.data.stage, 'student');
    w.school!.allowance();
    assert.equal(student.data.money.purse, coins(20, 5), 'five Sickles of pocket money');
    w.jobs!.payday();
    assert.equal(student.data.money.purse, coins(20, 5), 'no wages for students');
  });

  it('pays on-duty graduates into Gringotts (sb-jobs)', async () => {
    await start({ school: { allowMatureStudents: true } });
    await playable(w, 1, 'acc-1', 'male mature');
    const g = w.sb.getPlayer(1)!;
    g.setJob('ministry', 0);
    w.jobs!.payday();
    assert.equal(g.data.money.gringotts, 0, 'off duty, no pay');
    await w.host.command(1, '/duty');
    w.jobs!.payday();
    assert.equal(g.data.money.gringotts, coins(18));
  });

  it('never lets money go negative and logs every change', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    assert.equal(p.money.remove('purse', coins(100), 'too much'), false);
    assert.equal(p.money.remove('purse', coins(0, 3), 'chocolate frog'), true);
    assert.equal(p.money.add('dragots', 5, 'fake account'), false);
    assert.equal(p.money.get('purse'), coins(19, 14), 'whole Knuts, no rounding');
    await flush();
    const rows = await w.core.db.selectFrom('sb_money_log').selectAll().execute();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.reason, 'chocolate frog');
  });
});

describe('items', () => {
  it('stacks, removes and consumes usable items through the callback', async () => {
    await start();
    const client = await playable(w);
    const p = w.sb.getPlayer(1)!;
    assert.ok(p.items.add('chocolate_frog', 3));
    assert.ok(p.items.add('chocolate_frog', 2));
    assert.equal(p.data.items.length, 1);
    assert.equal(p.items.count('chocolate_frog'), 5);
    assert.equal(p.items.add('dragon_egg', 1), false);

    let eaten = 0;
    w.sb.items.useable('chocolate_frog', () => { eaten++; });
    await w.host.callClient(1, 'spellbox:cb', { id: 7, name: 'spellbox:useItem', input: p.data.items[0]!.slot });
    assert.equal(eaten, 1);
    assert.equal(p.items.count('chocolate_frog'), 4);
    const reply = client.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === 7);
    assert.deepEqual(reply?.payload, { id: 7, ok: true, result: true });
  });

  it("can't use the last item twice with a quick double click", async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    p.items.add('wiggenweld_potion', 1);
    let healed = 0;
    w.sb.items.useable('wiggenweld_potion', async () => { await flush(); healed++; });
    const slot = p.data.items[0]!.slot;
    const results = await Promise.all([w.sb.items.use(p, slot), w.sb.items.use(p, slot)]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.equal(healed, 1);
    assert.equal(p.items.count('wiggenweld_potion'), 0);
  });
});

describe('callbacks', () => {
  it('validates input and rate limits spam', async () => {
    await start();
    const client = await playable(w);
    w.sb.callbacks.register('test:double', (_p, n: number) => n * 2, { validate: (i) => { if (typeof i !== 'number') throw new Error('nan'); return i; }, perSecond: 2 });
    // Fired together, like a spammy client would.
    await Promise.all([
      w.host.callClient(1, 'spellbox:cb', { id: 1, name: 'test:double', input: 21 }),
      w.host.callClient(1, 'spellbox:cb', { id: 2, name: 'test:double', input: 'x' }),
      w.host.callClient(1, 'spellbox:cb', { id: 3, name: 'test:double', input: 1 }),
    ]);
    const reply = (id: number) => client.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
    assert.deepEqual(reply(1), { id: 1, ok: true, result: 42 });
    assert.deepEqual(reply(2), { id: 2, ok: false, error: 'request rejected' });
    assert.deepEqual(reply(3), { id: 3, ok: false, error: 'slow down' });
  });
});

describe('permissions', () => {
  it('grants roles from the console (sb-admin)', async () => {
    await start();
    const p = await playable(w, 1, 'acc-1');
    await w.host.command(1, '/givemoney 1 purse 100g');
    assert.match(p.chat.at(-1)!, /permission/);
    await w.host.consoleCommand('sbadmin role add acc-1 admin');
    await w.host.command(1, '/givemoney 1 purse 100g 3s');
    // admin role has admin.* -> admin.money
    assert.equal(w.sb.getPlayer(1)!.data.money.purse, coins(120, 3));
  });

  it('keeps /getloc and /noclip for staff', async () => {
    await start();
    const p = await playable(w, 1, 'acc-1');
    await w.host.command(1, '/getloc');
    assert.match(p.chat.at(-1)!, /permission/);
    await w.host.command(1, '/noclip');
    assert.match(p.chat.at(-1)!, /permission/);
  });

  it('writes /getloc spots the way creator.json takes them', () => {
    const text = formatSpot({ x: 1200.4, y: -340.6, z: 85, yaw: 89.7 });
    assert.equal(text, '"position": { "x": 1200, "y": -341, "z": 85 }, "yaw": 90');
    const parsed = JSON.parse(`{${text}}`);
    assert.deepEqual(parsed, { position: { x: 1200, y: -341, z: 85 }, yaw: 90 });
  });
});

describe('saving', () => {
  it('debounces saves and writes them when the timer fires', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    p.money.add('purse', coins(0, 0, 7), 'tip');
    while (w.later.length) w.later.shift()!();
    await flush();
    const row = await w.core.players.repo.get(p.citizenId);
    assert.equal(JSON.parse(row!.money).purse, coins(20, 0, 7));
  });

  it('writes overlapping saves in order, so the newest data wins', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)! as import('../resources/sb-core/server/core/player.js').Player;
    p.money.add('purse', coins(1), 'a');
    const first = p.save();
    p.money.add('purse', coins(1), 'b');
    await Promise.all([first, p.save()]);
    const row = await w.core.players.repo.get(p.citizenId);
    assert.equal(JSON.parse(row!.money).purse, coins(22));
  });
});

describe('server-driven UI', () => {
  it('opens a menu on the player and only accepts an offered answer', async () => {
    await start();
    const client = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const pick = p.ui.menu('Ollivanders', [{ label: 'Holly, phoenix feather', value: 'holly' }, { label: 'Yew, dragon heartstring', value: 'yew' }]);
    await flush();
    const req = client.pushed('ui').at(-1);
    assert.equal(req.kind, 'menu');
    await w.host.callClient(1, 'spellbox:uiResult', { id: req.id, value: 'elder' });
    assert.equal(await pick, null, 'values that were not offered come back as null');

    const again = p.ui.menu('Ollivanders', [{ label: 'Yew', value: 'yew' }]);
    await flush();
    await w.host.callClient(1, 'spellbox:uiResult', { id: client.pushed('ui').at(-1).id, value: 'yew' });
    assert.equal(await again, 'yew');
  });

  it("ignores answers from someone who wasn't asked", async () => {
    await start();
    const client = await playable(w, 1, 'acc-1');
    w.host.join(2, 'acc-2');
    await flush();
    const answer = w.sb.getPlayer(1)!.ui.input('Name your owl', 'Name');
    await flush();
    await w.host.callClient(2, 'spellbox:uiResult', { id: client.pushed('ui').at(-1).id, value: 'Hacked' });
    w.host.leave(1);
    await flush();
    assert.equal(await answer, null);
  });
});

describe('third-party resources', () => {
  it('runs the Ollivanders example end to end', async () => {
    await start();
    const log = console.log; console.log = () => {};
    // Fresh copy each time so it registers against this test's Spell-Box.
    const entry = require.resolve('../examples/ollivanders/server/main.ts');
    delete require.cache[entry];
    require(entry);
    await new Promise((r) => setTimeout(r, 10)); // waitForSpellBox resolves
    console.log = log;

    assert.equal(w.sb.items.get('wand_holly')?.label, 'Holly wand', 'the example defined its own items');
    assert.equal(w.sb.items.define('wand_holly', { label: 'Fake', weight: 1, stack: true, usable: false, consume: false }), false, 'no hijacking item names');

    const client = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const answer = async (value: unknown) => {
      await w.host.callClient(1, 'spellbox:uiResult', { id: client.pushed('ui').at(-1).id, value });
    };

    await w.host.command(1, '/ollivanders');
    await answer('wand_holly');            // pick from the menu
    await answer(true);                     // let the progress bar finish
    assert.equal(p.items.count('wand_holly'), 1);
    assert.equal(p.money.get('purse'), coins(13), '20 Galleons minus a 7 Galleon wand');
    assert.equal(p.metadata.get('ollivanders:wand'), 'wand_holly');

    await w.host.command(1, '/ollivanders');
    assert.ok(client.pushed('notify').at(-1).message.includes('already have yours'));
  });
});
