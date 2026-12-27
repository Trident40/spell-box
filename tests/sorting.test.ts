import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, type World } from './harness.js';
import { schoolConfigSchema, sortingSchema } from '../resources/sb-school/server/config.js';
import { defaultSorting } from '../resources/sb-school/server/defaults.js';
import { checkSorting, createSortingQuiz, sortingLabels, type SortingPaper } from '../resources/sb-school/server/sorting.js';
import { answerForKey } from '../resources/sb-characters/ui/quiz-keys.js';
import en from '../resources/sb-school/locales/en.json' with { type: 'json' };

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'] as const;
const shipped = sortingSchema.parse(defaultSorting);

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
    assert.equal(schoolConfigSchema.parse({}).sorting, 'random', 'the automatic Hat stays the default');
    assert.equal(schoolConfigSchema.parse({ sorting: 'quiz' }).sortingQuiz.questions, 6);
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
    const two = sortingSchema.parse([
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
    const lopsided = sortingSchema.parse([{ id: 'a', question: 'A?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: {} }] }, { id: 'a', question: 'Again?', answers: [{ text: 'x', houses: { Gryffindor: 1 } }, { text: 'y', houses: { Slytherin: 2 } }] }]);
    const problems = checkSorting(lopsided, HOUSES).join('\n');
    assert.match(problems, /"a" twice/);
    assert.match(problems, /answer 2 doesn't lean/);
    assert.match(problems, /leans towards Hufflepuff/);
    assert.match(checkSorting([], HOUSES).join('\n'), /no questions/);
  });
});

describe('sorting: quiz on a server', () => {
  let w: World | undefined;
  afterEach(async () => { await w?.stop(); w = undefined; });

  let cbId = 500;
  async function call(source: number, name: string, input?: unknown) {
    const id = ++cbId;
    await w!.host.callClient(source, 'spellbox:cb', { id, name, input });
    await flush();
    const reply = w!.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
    assert.ok(reply, `${name} answered`);
    return reply;
  }
  const start = async () => { w = await boot({ school: { sorting: 'quiz', sortingQuiz: { questions: 5 }, day: { enabled: false } } }); };

  it('tells the creator to ask, deals the questions and puts the character where the answers say', async () => {
    await start();
    const p = w!.host.join(1, 'acc-1');
    await flush();
    const screen = p.pushed('characters').at(-1);
    assert.equal(screen.options.sorting, 'quiz');
    assert.deepEqual(screen.options.sortingQuiz, { ask: 'sb-school:sorting:quiz', answer: 'sb-school:sorting:answer' });

    const paper = (await call(1, 'sb-school:sorting:quiz')).result as SortingPaper;
    assert.equal(paper.questions.length, 5);
    await new Promise((r) => setTimeout(r, 600));
    const verdict = (await call(1, 'sb-school:sorting:answer', leaning(paper, 'Hufflepuff'))).result;
    assert.deepEqual(verdict, { ok: true, house: 'Hufflepuff' });

    // The page can ask for any house it likes: only the Hat's verdict counts.
    await call(1, 'sb-characters:create', { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female', house: 'Slytherin' });
    await w!.host.command(1, '/play 1');
    assert.equal(w!.sb.getPlayer(1)!.data.school.house, 'Hufflepuff');
    assert.equal(p.house, 'Hufflepuff');
  });

  it('keeps the house the Hat called when the character is refused and tried again', async () => {
    await start();
    w!.host.join(1, 'acc-1');
    await flush();
    let refusals = 1;
    w!.sb.characters.onCreate(() => (refusals-- > 0 ? 'The owls are on strike.' : undefined));
    const paper = (await call(1, 'sb-school:sorting:quiz')).result as SortingPaper;
    await new Promise((r) => setTimeout(r, 600));
    await call(1, 'sb-school:sorting:answer', leaning(paper, 'Gryffindor'));

    const input = { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female' };
    const refused = (await call(1, 'sb-characters:create', input)).result;
    assert.deepEqual(refused, { ok: false, reason: 'The owls are on strike.' });
    await new Promise((r) => setTimeout(r, 1050));
    const made = (await call(1, 'sb-characters:create', input)).result;
    assert.equal(made.ok, true);
    await w!.host.command(1, '/play 1');
    assert.equal(w!.sb.getPlayer(1)!.data.school.house, 'Gryffindor', 'random here would be Ravenclaw');

    // That sitting is over: a second character made without one doesn't inherit it.
    await w!.host.command(1, '/logout');
    await w!.host.command(1, '/newchar Bea Smith');
    await w!.host.command(1, '/play 2');
    assert.equal(w!.sb.getPlayer(1)!.data.school.house, 'Ravenclaw');
  });

  it('half a quiz gets a reason, and a character made without one is still sorted', async () => {
    await start();
    const p = w!.host.join(1, 'acc-1');
    await flush();
    const paper = (await call(1, 'sb-school:sorting:quiz')).result as SortingPaper;
    await new Promise((r) => setTimeout(r, 600));
    const half = (await call(1, 'sb-school:sorting:answer', { [paper.questions[0]!.id]: 0 })).result;
    assert.equal(half.ok, false);
    assert.match(half.reason, /every question/);

    await w!.host.command(1, '/newchar Ada Pennyfeather');
    await w!.host.command(1, '/play 1');
    assert.notEqual(w!.sb.getPlayer(1)!.data.school.house, 'Unaffiliated');
    await w!.host.command(1, '/sort Slytherin');
    assert.match(p.chat.at(-1)!, /already decided/);
  });
});
