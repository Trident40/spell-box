import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGame } from './fake-client.js';

const resource = 'sb-sorting';
const question = { id: 'door', text: 'Which door?', answers: [{ id: 0, text: 'Blue' }] };
async function start() {
  const game = new FakeGame();
  const requests: { id: number; name: string; input: unknown }[] = [];
  await game.start('sb-core');
  await game.start(resource, 'resources/sb-sorting/client/main.ts');
  await game.advance(200);
  const view = game.view(resource);
  game.toServer = (name, payload) => {
    if (name === 'spellbox:cb') requests.push(payload as typeof requests[number]);
  };
  function open(mode: string, ready = true) {
    const data = { mode, ready, supplies: ready ? [] : [{ item: 'quill', label: 'Quill', have: 0, need: 1 }] };
    game.push('sb-sorting:open', data);
    assert.ok(view.focus > 0);
    assert.deepEqual(view.received.filter(m => m.event === 'sortingOpen').at(-1)?.payload, data);
  }
  async function reply(result: unknown, ok = true) {
    game.fromServer('spellbox:cbr', { id: requests.at(-1)!.id, result, ok, error: ok ? undefined : 'slow down' });
    await game.advance(10);
    return view.received.filter(m => m.event === 'sortingReply').at(-1)?.payload.result;
  }
  function released() {
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey('w'), 'game');
    assert.equal(requests.filter(r => r.name === 'sb-sorting:leave').length, 1);
  }
  return { game, view, requests, open, reply, released };
}

for (const mode of ['random', 'choice', 'quiz']) {
  test('sorting: ' + mode + ' sends the decision and releases the screen after the verdict', async () => {
    const { game, view, requests, open, reply, released } = await start();
    open(mode);
    if (mode === 'quiz') {
      game.page(view, 'sorting-paper');
      assert.equal(requests.at(-1)?.name, 'sb-sorting:paper');
      const paper = { questions: [question] };
      assert.deepEqual(await reply(paper), paper);
    }
    const input = mode === 'choice' ? { house: 'Ravenclaw' } : mode === 'quiz' ? { answers: { door: 0 } } : {};
    game.page(view, 'sorting-decide', input);
    assert.equal(requests.at(-1)?.name, 'sb-sorting:decide');
    assert.deepEqual(requests.at(-1)?.input, input);
    const result = { ok: true, house: 'Ravenclaw' };
    assert.deepEqual(await reply(result), result);
    game.page(view, 'sortingLeave');
    released();
  });
}

test('sorting: refused and throttled requests can be retried', async () => {
  const { game, view, open, reply, released } = await start();
  open('quiz');
  game.page(view, 'sorting-paper');
  assert.deepEqual(await reply(null, false), { ok: false });
  game.page(view, 'sorting-paper');
  await reply({ questions: [question] });
  game.page(view, 'sorting-decide', { answers: {} });
  const refusal = { ok: false, reason: 'Answer every question first.' };
  assert.deepEqual(await reply(refusal), refusal);
  assert.ok(view.focus > 0);
  game.page(view, 'sorting-decide', { answers: { door: 0 } });
  assert.equal((await reply({ ok: true, house: 'Ravenclaw' })).ok, true);
  game.page(view, 'sortingLeave');
  released();
});

for (const exit of ['Escape', 'sb-sorting:close', 'characters', 'resourceStop']) {
  test('sorting: supplies release all input on ' + exit, async () => {
    const { game, view, open, released } = await start();
    open('choice', false);
    if (exit === 'Escape') game.page(view, 'sortingLeave');
    else if (exit === 'resourceStop') game['fire'](exit, null, resource);
    else game.push(exit);
    await game.advance(100);
    released();
  });
}
