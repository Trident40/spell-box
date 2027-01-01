import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { SpellBoxPlayer, SpellBoxSortingApi } from '@spellbox/sdk';
import { boot, flush, type ResourceName, type World } from './harness.js';
import { schoolConfigSchema } from '../resources/sb-school/server/config.js';
import { defaultSorting, questionsSchema, sortingConfigSchema } from '../resources/sb-sorting/server/config.js';
import { defaultQuestions } from '../resources/sb-sorting/server/questions.js';
import { takeOver } from '../resources/sb-sorting/server/migrate.js';
import { checkSorting, createSortingQuiz, sortingLabels, type SortingPaper } from '../resources/sb-sorting/server/quiz.js';
import type { SittingView } from '../resources/sb-sorting/server/sitting.js';
import { answerForKey } from '../resources/sb-characters/ui/quiz-keys.js';
import en from '../resources/sb-sorting/locales/en.json' with { type: 'json' };

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'] as const;
const shipped = questionsSchema.parse(defaultQuestions);

const quizOf = (over: Partial<Parameters<typeof createSortingQuiz>[0]> = {}) => createSortingQuiz({
  questions: shipped, ask: 0, shuffle: false, houses: HOUSES, random: () => 0, text: (_s, _k, configured) => configured, ...over,
});
/** Answers every question on the paper with the answer leaning towards `house`. */
const leaning = (paper: SortingPaper, house: string) => Object.fromEntries(paper.questions.map((q) => {
  const def = shipped.find((d) => d.id === q.id)!;
  return [q.id, def.answers.findIndex((a) => (a.houses as Record<string, number>)[house])];
}));

describe('the Sorting Hat\'s questions', () => {
  it('ships a quiz every house can come out of, in step with the English text', () => {
    assert.deepEqual(checkSorting(shipped, HOUSES), []);
    for (const [key, text] of Object.entries(sortingLabels(shipped))) assert.equal((en as Record<string, string>)[key], text, key);
    assert.equal(sortingConfigSchema.parse({}).mode, 'random', 'the automatic Hat stays the default');
    assert.equal(sortingConfigSchema.parse({}).when, 'creation');
    assert.equal(sortingConfigSchema.parse({ mode: 'quiz' }).quiz.questions, 6);
    assert.equal(sortingConfigSchema.parse(defaultSorting).supplies.required, false, 'nobody has to shop unless the owner says so');
  });

  it('sorts by the answers and never tells the page which answer leans where', () => {
    const quiz = quizOf();
    const paper = quiz.paper(1);
    assert.equal(paper.questions.length, shipped.length);
    assert.ok(!JSON.stringify(paper).includes('Ravenclaw'), 'no house names on the paper');
    for (const house of HOUSES) {
      assert.deepEqual(quiz.answer(1, leaning(paper, house)), { ok: true, house });
    }
    assert.equal(quiz.called(1), 'Slytherin', 'the last verdict is the one that counts');
    assert.equal(quiz.called(1), 'Slytherin', 'and it stands until the sitting is over');
    quiz.forget(1);
    assert.equal(quiz.called(1), undefined);
  });

  it('asks only as many as the owner set, and wants all of them answered', () => {
    const quiz = quizOf({ ask: 3, shuffle: true, random: (() => { let i = 0; return () => ((i++ * 0.37) % 1); })() });
    assert.deepEqual(quiz.answer(1, {}), { ok: false, reason: 'noPaper' });
    const paper = quiz.paper(1);
    assert.equal(paper.questions.length, 3);
    const answers = leaning(paper, 'Hufflepuff');
    const [first] = Object.keys(answers);
    assert.deepEqual(quiz.answer(1, { ...answers, [first!]: undefined }), { ok: false, reason: 'unfinished' });
    assert.deepEqual(quiz.answer(1, { ...answers, [first!]: 99 }), { ok: false, reason: 'unfinished' });
    assert.deepEqual(quiz.answer(1, 'Slytherin please'), { ok: false, reason: 'unfinished' });
    assert.deepEqual(quiz.answer(1, answers), { ok: true, house: 'Hufflepuff' });
  });

  it('draws at random even with shuffle off, keeping the file\'s order', () => {
    const ids = shipped.map((q) => q.id);
    const seen = new Set<string>();
    let i = 0;
    const quiz = quizOf({ ask: 3, shuffle: false, random: () => ((i++ * 0.37) % 1) });
    for (let n = 0; n < 12; n++) {
      const paper = quiz.paper(1);
      const drawn = paper.questions.map((q) => q.id);
      assert.equal(drawn.length, 3);
      assert.deepEqual(drawn, [...drawn].sort((a, b) => ids.indexOf(a) - ids.indexOf(b)), 'file order');
      assert.deepEqual(paper.questions[0]!.answers.map((a) => a.id), [0, 1, 2, 3], 'answers as written');
      drawn.forEach((id) => seen.add(id));
    }
    assert.ok(seen.size > 3, 'not just the first three every time');
  });

  it('a held number key answers one question, not all of them', () => {
    assert.equal(answerForKey({ key: '1' }, 4), 0);
    assert.equal(answerForKey({ key: '4', repeat: false }, 4), 3);
    assert.equal(answerForKey({ key: '1', repeat: true }, 4), null);
    assert.equal(answerForKey({ key: '5' }, 4), null);
    assert.equal(answerForKey({ key: 'Enter' }, 4), null);
  });

  it('breaks a tie between the houses level at the top', () => {
    const two = questionsSchema.parse([
      { id: 'a', question: 'A?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: { Slytherin: 1 } }] },
      { id: 'b', question: 'B?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: { Slytherin: 1 } }] },
    ]);
    const low = quizOf({ questions: two, random: () => 0 });
    low.paper(1);
    assert.deepEqual(low.answer(1, { a: 0, b: 1 }), { ok: true, house: 'Gryffindor' });
    const high = quizOf({ questions: two, random: () => 0.99 });
    high.paper(1);
    assert.deepEqual(high.answer(1, { a: 0, b: 1 }), { ok: true, house: 'Slytherin' });
    assert.deepEqual(high.tally({ a: 0, b: 1 }), { Gryffindor: 1, Hufflepuff: 0, Ravenclaw: 0, Slytherin: 1 });
  });

  it('spots a quiz nobody could finish in some house', () => {
    const lopsided = questionsSchema.parse([{ id: 'a', question: 'A?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: {} }] }, { id: 'a', question: 'Again?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: { Slytherin: 2 } }] }]);
    const problems = checkSorting(lopsided, HOUSES).join('\n');
    assert.match(problems, /"a" twice/);
    assert.match(problems, /answer 2 doesn't lean/);
    assert.match(problems, /leans towards Hufflepuff/);
    assert.match(checkSorting([], HOUSES).join('\n'), /no questions/);
  });
});

let w: World | undefined;
let cbId = 500;
/** Calls a server callback the way a client does and hands back its reply. */
async function call(source: number, name: string, input?: unknown) {
  const id = ++cbId;
  await w!.host.callClient(source, 'spellbox:cb', { id, name, input });
  await flush();
  const reply = w!.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply;
}
/** The callbacks allow two calls a second. */
const breathe = () => new Promise((r) => setTimeout(r, 600));
/** Joins, makes a character through chat and steps into the world. */
async function arrive(source = 1, name = 'Ada Pennyfeather') {
  const p = w!.host.join(source, `acc-${source}`);
  await flush();
  await w!.host.command(source, `/newchar ${name}`);
  await w!.host.command(source, '/play 1');
  await flush();
  return p;
}
const player = (source = 1) => w!.sb.getPlayer(source)!;
const house = (source = 1) => player(source).data.school.house;

describe('sorting: quiz in the character creator', () => {
  afterEach(async () => { await w?.stop(); w = undefined; });
  const start = async () => { w = await boot({ sorting: { mode: 'quiz', quiz: { questions: 5 } } }); };

  it('tells the creator to ask, deals the questions and puts the character where the answers say', async () => {
    await start();
    const p = w!.host.join(1, 'acc-1');
    await flush();
    const screen = p.pushed('characters').at(-1);
    assert.equal(screen.options.sorting, 'quiz');
    assert.deepEqual(screen.options.sortingQuiz, { ask: 'sb-sorting:quiz', answer: 'sb-sorting:answer' });

    const paper = (await call(1, 'sb-sorting:quiz')).result as SortingPaper;
    assert.equal(paper.questions.length, 5);
    await breathe();
    const verdict = (await call(1, 'sb-sorting:answer', leaning(paper, 'Hufflepuff'))).result;
    assert.deepEqual(verdict, { ok: true, house: 'Hufflepuff' });

    // The page can ask for any house it likes: only the Hat's verdict counts.
    await call(1, 'sb-characters:create', { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female', house: 'Slytherin' });
    await w!.host.command(1, '/play 1');
    assert.equal(house(), 'Hufflepuff');
    assert.equal(p.house, 'Hufflepuff');
  });

  it('keeps the house the Hat called when the character is refused and tried again', async () => {
    await start();
    w!.host.join(1, 'acc-1');
    await flush();
    let refusals = 1;
    w!.sb.characters.onCreate(() => (refusals-- > 0 ? 'The owls are on strike.' : undefined));
    const paper = (await call(1, 'sb-sorting:quiz')).result as SortingPaper;
    await breathe();
    await call(1, 'sb-sorting:answer', leaning(paper, 'Gryffindor'));

    const input = { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female' };
    const refused = (await call(1, 'sb-characters:create', input)).result;
    assert.deepEqual(refused, { ok: false, reason: 'The owls are on strike.' });
    await new Promise((r) => setTimeout(r, 1050));
    const made = (await call(1, 'sb-characters:create', input)).result;
    assert.equal(made.ok, true);
    await w!.host.command(1, '/play 1');
    assert.equal(house(), 'Gryffindor', 'random here would be Ravenclaw');

    // That sitting is over: a second character made without one doesn't inherit it.
    await w!.host.command(1, '/logout');
    await w!.host.command(1, '/newchar Bea Smith');
    await w!.host.command(1, '/play 2');
    assert.equal(house(), 'Ravenclaw');
  });

  it('half a quiz gets a reason, and a character made without one is still sorted', async () => {
    await start();
    const p = w!.host.join(1, 'acc-1');
    await flush();
    const paper = (await call(1, 'sb-sorting:quiz')).result as SortingPaper;
    await breathe();
    const half = (await call(1, 'sb-sorting:answer', { [paper.questions[0]!.id]: 0 })).result;
    assert.equal(half.ok, false);
    assert.match(half.reason, /every question/);

    await w!.host.command(1, '/newchar Ada Pennyfeather');
    await w!.host.command(1, '/play 1');
    assert.notEqual(house(), 'Unaffiliated');
    await w!.host.command(1, '/sort');
    assert.match(p.chat.at(-1)!, /already been sorted/);
    assert.equal(p.pushed('sb-sorting:open').length, 0);
  });
});

describe('the school without the Sorting Hat', () => {
  afterEach(async () => { await w?.stop(); w = undefined; });
  const without: ResourceName[] = ['sb-characters', 'sb-school', 'sb-admin'];

  it('leaves new students unsorted, says so on the bus, and lets staff or another resource sort them', async () => {
    w = await boot({ resources: without });
    const waiting: string[] = [];
    const sorted: string[] = [];
    w.sb.on('player:needsSorting', (p: SpellBoxPlayer) => waiting.push(p.citizenId));
    w.sb.on('player:sorted', (p: SpellBoxPlayer, h: string) => sorted.push(`${p.citizenId}:${h}`));

    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.deepEqual(p.pushed('characters').at(-1).options, { sorting: 'staff', allowMatureStudents: false });
    await w.host.command(1, '/newchar Ada Pennyfeather');
    await w.host.command(1, '/play 1');
    await flush();
    const id = player().citizenId;
    assert.equal(house(), 'Unaffiliated');
    assert.ok(player().data.school.enrolled.includes('charms'), 'still a first year with her core classes');
    assert.deepEqual(waiting, [id]);

    // Nobody registered /sort: that command belongs to the Sorting Hat.
    await w.host.command(1, '/sort Slytherin');
    assert.equal(house(), 'Unaffiliated');

    // An owner's own ceremony: the school's API is the whole of it.
    const school = w.exports['sb-school']!.school as import('@spellbox/sdk').SpellBoxSchoolApi;
    assert.deepEqual(school.sort(player(), 'Hufflepuff'), { ok: true });
    assert.equal(house(), 'Hufflepuff');
    assert.equal(p.house, 'Hufflepuff', 'the game\'s own house follows');
    assert.deepEqual(sorted, [`${id}:Hufflepuff`]);
    assert.equal(school.sort(player(), 'Slytherin').ok, false, 'once, unless forced');

    // Sorted students aren't announced again.
    await w.host.command(1, '/logout');
    await w.host.command(1, '/play 1');
    await flush();
    assert.deepEqual(waiting, [id]);
  });

  it('still loads a school.json from before the split, and tells the owner what to do about it', async () => {
    const lines: string[] = [];
    w = await boot({ resources: without, school: { sorting: 'quiz', sortingQuiz: { questions: 4, shuffle: false }, day: { enabled: false } }, logSink: (l) => lines.push(l) });
    await new Promise((r) => setTimeout(r, 20));
    const warning = lines.find((l) => l.includes('sb-sorting'));
    assert.ok(warning, 'the owner is told');
    assert.match(warning, /"sorting": "quiz"/);
    assert.match(warning, /isn't running/);
    assert.match(warning, /\/sortplayer/);
    await arrive();
    assert.equal(house(), 'Unaffiliated');
  });

  it('says nothing when the Sorting Hat is running, or when the school was already sorting by hand', async () => {
    const lines: string[] = [];
    w = await boot({ school: { sorting: 'random', day: { enabled: false } }, logSink: (l) => lines.push(l) });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!lines.some((l) => l.includes('isn\'t running')));
    await w.stop();
    w = await boot({ resources: without, school: { sorting: 'staff', day: { enabled: false } }, logSink: (l) => lines.push(l) });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!lines.some((l) => l.includes('isn\'t running')));
    assert.equal(schoolConfigSchema.parse({}).sorting, undefined, 'a fresh school.json has no sorting setting at all');
  });
});

describe('sorting: in game, under the Hat', () => {
  afterEach(async () => { await w?.stop(); w = undefined; });

  it('random on arrival: the creator says the Hat is waiting, /sort opens the sitting, and the Hat decides', async () => {
    w = await boot({ sorting: { when: 'arrival' } });
    const sorted: string[] = [];
    w.sb.on('player:sorted', (_p: SpellBoxPlayer, h: string) => sorted.push(h));
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(p.pushed('characters').at(-1).options.sorting, 'arrival');
    assert.equal(p.pushed('characters').at(-1).options.sortingQuiz, undefined);
    await w.host.command(1, '/newchar Ada Pennyfeather');
    await w.host.command(1, '/play 1');
    await flush();
    assert.equal(house(), 'Unaffiliated');
    assert.match(p.pushed('notify').at(-1).message, /Type \/sort/);

    // The page can't decide anything before the Hat has agreed to see them.
    const early = (await call(1, 'sb-sorting:decide', {})).result;
    assert.equal(early.ok, false);
    assert.equal(house(), 'Unaffiliated');

    await w.host.command(1, '/sort');
    assert.deepEqual(p.pushed('sb-sorting:open').at(-1) satisfies SittingView, { mode: 'random', supplies: [], ready: true });
    await breathe();
    assert.equal((await call(1, 'sb-sorting:paper')).result.ok, false, 'no questions outside quiz mode');
    await breathe();
    assert.deepEqual((await call(1, 'sb-sorting:decide', { house: 'Slytherin' })).result, { ok: true, house: 'Ravenclaw' }, 'asking for a house changes nothing');
    assert.equal(house(), 'Ravenclaw');
    assert.equal(p.house, 'Ravenclaw');
    assert.deepEqual(sorted, ['Ravenclaw']);
    assert.equal(p.pushed('sb-sorting:close').length, 0, 'their own verdict doesn\'t shut the screen on them');

    await breathe();
    assert.equal((await call(1, 'sb-sorting:decide', {})).result.ok, false, 'one sitting, one verdict');
    await w.host.command(1, '/sort');
    assert.match(p.chat.at(-1)!, /already been sorted/);
    assert.deepEqual(sorted, ['Ravenclaw']);
  });

  it('choice: only a real house counts, on the screen or typed', async () => {
    w = await boot({ sorting: { mode: 'choice', when: 'arrival' } });
    const p = await arrive();
    await w.host.command(1, '/sort');
    assert.equal(p.pushed('sb-sorting:open').at(-1).mode, 'choice');
    for (const bad of [{}, { house: 'Unaffiliated' }, { house: 'Beauxbatons' }, { house: 7 }]) {
      await breathe();
      const r = (await call(1, 'sb-sorting:decide', bad)).result;
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(r.reason, /Pick one of/);
    }
    assert.equal(house(), 'Unaffiliated');
    await breathe();
    assert.deepEqual((await call(1, 'sb-sorting:decide', { house: 'Slytherin' })).result, { ok: true, house: 'Slytherin' });
    assert.equal(house(), 'Slytherin');

    const q = await arrive(2, 'Bea Smith');
    await w.host.command(2, '/sort hufflepuff');
    assert.equal(house(2), 'Hufflepuff');
    assert.match(q.chat.at(-1)!, /has spoken: Hufflepuff/);
    assert.equal(q.pushed('sb-sorting:open').length, 0);
  });

  it('choice in the creator still works, and typing a house is ignored where the Hat decides', async () => {
    w = await boot({ sorting: { mode: 'choice' } });
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(p.pushed('characters').at(-1).options.sorting, 'choice');
    await w.host.command(1, '/newchar Ada Pennyfeather female slytherin');
    await w.host.command(1, '/play 1');
    assert.equal(house(), 'Slytherin');
    await w.stop();

    w = await boot({ sorting: { when: 'arrival' } });
    const q = await arrive();
    await w.host.command(1, '/sort slytherin');
    assert.equal(house(), 'Unaffiliated', 'a typed house opens the sitting like plain /sort');
    assert.equal(q.pushed('sb-sorting:open').length, 1);
  });

  it('quiz: deals a paper, wants it finished, and sorts by the answers', async () => {
    w = await boot({ sorting: { mode: 'quiz', when: 'arrival', quiz: { questions: 4 } } });
    const p = await arrive();
    await w.host.command(1, '/sort');
    assert.equal(p.pushed('sb-sorting:open').at(-1).mode, 'quiz');
    await breathe();
    assert.match((await call(1, 'sb-sorting:decide', { answers: {} })).result.reason, /hasn't asked/);
    await breathe();
    const paper = (await call(1, 'sb-sorting:paper')).result as SortingPaper;
    assert.equal(paper.questions.length, 4);
    await breathe();
    const half = (await call(1, 'sb-sorting:decide', { answers: { [paper.questions[0]!.id]: 0 } })).result;
    assert.match(half.reason, /every question/);
    assert.equal(house(), 'Unaffiliated');
    await breathe();
    assert.deepEqual((await call(1, 'sb-sorting:decide', { answers: leaning(paper, 'Gryffindor') })).result, { ok: true, house: 'Gryffindor' });
    assert.equal(house(), 'Gryffindor');
  });

  it('closing the screen ends the sitting, and a professor sorting them meanwhile takes it down', async () => {
    w = await boot({ sorting: { when: 'arrival' } });
    const p = await arrive();
    await w.host.command(1, '/sort');
    await call(1, 'sb-sorting:leave');
    await breathe();
    assert.equal((await call(1, 'sb-sorting:decide', {})).result.ok, false);
    assert.equal(house(), 'Unaffiliated');

    await w.host.command(1, '/sort');
    const school = w.exports['sb-school']!.school as import('@spellbox/sdk').SpellBoxSchoolApi;
    school.sort(player(), 'Gryffindor', true);
    await flush();
    assert.equal(p.pushed('sb-sorting:close').length, 1);
    await breathe();
    assert.equal((await call(1, 'sb-sorting:decide', {})).result.ok, false);
    assert.equal(house(), 'Gryffindor');
  });

  it('off: the Hat sorts nobody and leaves the creator\'s note to the school', async () => {
    w = await boot({ sorting: { mode: 'off' } });
    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(p.pushed('characters').at(-1).options.sorting, 'staff');
    await w.host.command(1, '/newchar Ada Pennyfeather');
    await w.host.command(1, '/play 1');
    await flush();
    assert.equal(house(), 'Unaffiliated');
    assert.equal(p.pushed('notify').filter((n: { message: string }) => /sort/i.test(n.message)).length, 0);
    await w.host.command(1, '/sort');
    assert.match(p.chat.at(-1)!, /professor will sort you/);
    assert.equal(p.pushed('sb-sorting:open').length, 0);
  });
});

describe('sorting: school supplies first', () => {
  afterEach(async () => { await w?.stop(); w = undefined; });
  const supplies = { required: true, items: [{ item: 'quill', count: 2 }, { item: 'parchment' }] };

  it('holds the Sorting back until the list is in their satchel', async () => {
    const lines: string[] = [];
    w = await boot({ sorting: { mode: 'random', when: 'creation', supplies }, logSink: (l) => lines.push(l) });
    assert.ok(lines.some((l) => l.includes('sb-sorting') && l.includes('in game with /sort')), 'the owner is told creation became arrival');
    const sorting = w.exports['sb-sorting']!.sorting as SpellBoxSortingApi;
    assert.equal(sorting.when(), 'arrival');
    assert.equal(sorting.mode(), 'random');

    const p = w.host.join(1, 'acc-1');
    await flush();
    assert.equal(p.pushed('characters').at(-1).options.sorting, 'arrival');
    await w.host.command(1, '/newchar Ada Pennyfeather');
    await w.host.command(1, '/play 1');
    await flush();
    assert.equal(house(), 'Unaffiliated', 'a list to buy means nobody is sorted in the creator');
    assert.match(p.pushed('notify').at(-1).message, /Still missing: Quill, Parchment/);
    assert.equal(sorting.hasSupplies(player()), false);

    await w.host.command(1, '/supplies');
    assert.deepEqual(p.chat.slice(-3), ['Your school supplies list:', 'Quill: 0 of 2', 'Parchment: 0 of 1']);

    player().items.add('quill', 1);
    player().items.add('parchment', 3);
    await w.host.command(1, '/sort');
    assert.deepEqual(p.pushed('sb-sorting:open').at(-1), {
      mode: 'random', ready: false,
      supplies: [{ item: 'quill', label: 'Quill', need: 2, have: 1 }, { item: 'parchment', label: 'Parchment', need: 1, have: 3 }],
    });
    await breathe();
    const refused = (await call(1, 'sb-sorting:decide', {})).result;
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /Still missing: Quill\./);
    assert.equal(house(), 'Unaffiliated');

    // They come back with the rest. The same screen is still up; the server checks again.
    player().items.add('quill', 1);
    assert.equal(sorting.hasSupplies(player()), true);
    await w.host.command(1, '/supplies');
    assert.deepEqual(p.chat.slice(-3), ['Quill: 2 of 2', 'Parchment: 1 of 1', 'You have everything on your list. Type /sort when you are ready for the Sorting Hat.']);
    await breathe();
    assert.deepEqual((await call(1, 'sb-sorting:decide', {})).result, { ok: true, house: 'Ravenclaw' });
    assert.equal(house(), 'Ravenclaw');
    assert.equal(player().items.count('quill'), 2, 'the Hat looks, it doesn\'t take');
  });

  it('a list that isn\'t required is no list at all, and a typed house waits for the shopping too', async () => {
    w = await boot({ sorting: { supplies: { ...supplies, required: false } } });
    const p = await arrive();
    assert.equal(house(), 'Ravenclaw', 'sorted in the creator as ever');
    await w.host.command(1, '/supplies');
    assert.match(p.chat.at(-1)!, /no school supplies list/);
    await w.stop();

    w = await boot({ sorting: { mode: 'choice', supplies } });
    const q = await arrive();
    await w.host.command(1, '/sort slytherin');
    assert.match(q.chat.at(-1)!, /Still missing/);
    assert.equal(house(), 'Unaffiliated');
    player().items.add('quill', 2);
    player().items.add('parchment', 1);
    await w.host.command(1, '/sort slytherin');
    assert.equal(house(), 'Slytherin');
  });

  it('warns about supplies that don\'t exist on the server', async () => {
    const lines: string[] = [];
    w = await boot({ sorting: { supplies: { required: true, items: [{ item: 'self_stirring_cauldron' }] } }, logSink: (l) => lines.push(l) });
    assert.ok(lines.some((l) => l.includes('self_stirring_cauldron') && l.includes('aren\'t items')));
  });
});

describe('sorting: taking over from sb-school on the first start', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const folders = (school: Record<string, unknown>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-sorting-'));
    dirs.push(root);
    const schoolDir = path.join(root, 'sb-school', 'config');
    const own = path.join(root, 'sb-sorting');
    fs.mkdirSync(schoolDir, { recursive: true });
    fs.mkdirSync(path.join(own, 'config'), { recursive: true });
    for (const [file, value] of Object.entries(school)) fs.writeFileSync(path.join(schoolDir, file), JSON.stringify(value));
    return { own, schoolDir };
  };
  const custom = [{ id: 'tea', question: 'Tea?', answers: HOUSES.map((h) => ({ text: h, houses: { [h]: 1 } })) }];

  it('carries the old mode, quiz settings and questions over, and says so', () => {
    const { own, schoolDir } = folders({ 'school.json': { sorting: 'quiz', sortingQuiz: { questions: 3, shuffle: false }, school: 'auto' }, 'sorting.json': custom });
    const taken = takeOver(own, schoolDir);
    const said = taken.notes;
    assert.deepEqual(sortingConfigSchema.parse(taken.sorting), { ...sortingConfigSchema.parse({}), mode: 'quiz', quiz: { questions: 3, shuffle: false }, supplies: sortingConfigSchema.parse(defaultSorting).supplies });
    assert.deepEqual(taken.questions, custom);
    assert.equal(said.length, 2);
    assert.match(said[0]!, /took over "sorting": "quiz"/);
    assert.match(said[1]!, /copied your Sorting Hat questions/);
  });

  it('a school that sorted by hand keeps doing so', () => {
    const { own, schoolDir } = folders({ 'school.json': { sorting: 'staff' } });
    const taken = takeOver(own, schoolDir);
    assert.equal(sortingConfigSchema.parse(taken.sorting).mode, 'off');
    assert.equal(taken.questions, undefined);
  });

  it('leaves an existing sb-sorting config alone, and a fresh server gets the shipped defaults', () => {
    const { own, schoolDir } = folders({ 'school.json': { sorting: 'choice' }, 'sorting.json': custom });
    fs.writeFileSync(path.join(own, 'config', 'sorting.json'), '{}');
    fs.writeFileSync(path.join(own, 'config', 'questions.json'), '[]');
    assert.deepEqual(takeOver(own, schoolDir), { notes: [] });

    const fresh = folders({});
    assert.deepEqual(takeOver(fresh.own, fresh.schoolDir), { notes: [] });
    const broken = folders({ 'school.json': { sorting: 'by owl' }, 'sorting.json': [{ id: 'Bad Id' }] });
    const { notes: said, ...nothing } = takeOver(broken.own, broken.schoolDir);
    assert.deepEqual(nothing, {});
    assert.equal(said.length, 1);
    assert.match(said[0]!, /can't read/);
  });

  it('stops rather than replace an old file it cannot read with the shipped defaults', () => {
    const { own, schoolDir } = folders({ 'school.json': { sorting: 'quiz' } });
    fs.writeFileSync(path.join(schoolDir, 'sorting.json'), '{invalid');
    assert.throws(() => takeOver(own, schoolDir), /sorting\.json is not valid JSON.*Fix it/s);
    assert.ok(!fs.existsSync(path.join(own, 'config', 'questions.json')), 'nothing was written in its place');
    // Corrected, the next start takes it over as if nothing had happened.
    fs.writeFileSync(path.join(schoolDir, 'sorting.json'), JSON.stringify(custom));
    assert.deepEqual(takeOver(own, schoolDir).questions, custom);

    const bad = folders({});
    fs.writeFileSync(path.join(bad.schoolDir, 'school.json'), '{ "sorting": ');
    assert.throws(() => takeOver(bad.own, bad.schoolDir), /school\.json is not valid JSON/);
  });

  it('refuses a supplies list that names the same item twice', () => {
    const twice = sortingConfigSchema.safeParse({ supplies: { required: true, items: [{ item: 'quill' }, { item: 'quill', count: 2 }] } });
    assert.equal(twice.success, false);
    assert.match(JSON.stringify(twice.error?.issues), /same item twice/);
    assert.equal(sortingConfigSchema.safeParse({ supplies: { items: [{ item: 'quill', count: 3 }, { item: 'parchment' }] } }).success, true);
  });
});
