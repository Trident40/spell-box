import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyDelta, learnIcons, type DeltaView } from '../resources/sb-inventory/server/delta.js';
import { connect, startClient, type FakeGame, type FakeView } from './fake-client.js';
import { boot } from './harness.js';

/*
 * The satchel's own client script, between a real server and a pretend page: what the page is
 * sent after each action (changes only, which it merges itself), how a "no" arrives, and the
 * staff questions.
 */

const last = (v: FakeView, event: string) => v.received.filter((r) => r.event === event).at(-1)?.payload;
const count = (v: FakeView, event: string) => v.received.filter((r) => r.event === event).length;

async function world(account = 'acc-1') {
  const w = await boot({ core: { accounts: { login: false } }, school: { allowMatureStudents: true, day: { enabled: false } } });
  const game = await startClient();
  const player = w.host.join(1, account);
  connect(game, w.host, player);
  await game.advance(5200);
  const select = game.view('sb-characters');
  game.page(select, 'createCharacter', { firstName: 'Ada', lastName: 'Pennyfeather', gender: 'female' });
  await game.advance(100);
  game.page(select, 'selectCharacter', { citizenId: last(select, 'characters').characters[0].citizenId });
  await game.advance(100);
  return { w, game, player };
}

/** A page that does what ui/app.ts does with what it's sent: keeps the view and merges changes into it. */
function pretendPage(game: FakeGame) {
  const satchel = game.view('sb-inventory');
  const icons = new Map<string, string[]>();
  let seen = 0;
  let view: DeltaView | null = null;
  const catchUp = () => {
    for (const r of satchel.received.slice(seen)) {
      if (r.event === 'open' || r.event === 'update') { view = r.payload; learnIcons(view!, icons); }
      if (r.event === 'delta' && view) { const next = applyDelta(view, r.payload, icons); assert.ok(next, 'every change follows on from the last'); view = next; }
    }
    seen = satchel.received.length;
    return view!;
  };
  return { satchel, view: catchUp };
}

test('satchel screen: the page gets changes only, and they add up to what the server holds', async () => {
  const { w, game } = await world();
  try {
    const p = w.sb.getPlayer(1)!;
    p.items.add('quill', 12);
    p.items.add('butterbeer', 3);
    game.pressKeybind('satchel');
    await game.advance(100);
    const page = pretendPage(game);
    const opened = page.view();
    assert.equal(opened.satchel.items.length, 2);
    assert.ok(typeof opened.rev === 'number', 'the screen opted in to changes');
    const before = JSON.stringify(last(page.satchel, 'open')).length;

    game.page(page.satchel, 'move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 9 }, count: 5 });
    await game.advance(100);
    assert.equal(count(page.satchel, 'update'), 0, 'no whole view for a move');
    const d = last(page.satchel, 'delta');
    assert.deepEqual(d.items.set.map((i: any) => [i.slot, i.count]), [[1, 7], [9, 5]]);
    assert.equal(d.items.set[0].icons, undefined, 'pictures the page already has are not sent again');
    assert.ok(JSON.stringify(d).length < before / 3, `a change is a fraction of a view (${JSON.stringify(d).length} vs ${before} bytes)`);

    // Something another resource does while it's open arrives the same way.
    p.items.add('parchment', 2);
    (w.exports['sb-inventory']!.inventory as any).refresh(p);
    await new Promise((r) => setTimeout(r, 120));
    await game.advance(50);
    game.page(page.satchel, 'drop', { from: { in: 'satchel', slot: 2 }, count: 1 });
    await game.advance(100);

    const mine = page.view();
    const truth = await (w.exports['sb-inventory']!.inventory as any).view(p);
    const strip = (v: any) => JSON.parse(JSON.stringify({ satchel: v.satchel, equipment: v.equipment, side: v.side, purse: v.purse, nearby: v.nearby }));
    assert.deepEqual(strip(mine), strip(truth));
  } finally { await w.stop(); }
});

test('satchel screen: a "no" arrives as refused (never as the page\'s own error event), and a lost change is asked for again', async () => {
  const { w, game } = await world();
  try {
    w.sb.getPlayer(1)!.items.add('quill', 2);
    game.pressKeybind('satchel');
    await game.advance(100);
    const satchel = game.view('sb-inventory');
    game.page(satchel, 'move', { from: { in: 'satchel', slot: 1 }, to: { in: 'gear', slot: 'head' } });
    await game.advance(100);
    assert.equal(count(satchel, 'error'), 0);
    assert.match(last(satchel, 'refused').message, /can't wear/);

    // Too fast: still told, with a line the page can translate.
    for (let i = 0; i < 12; i++) game.page(satchel, 'move', { from: { in: 'satchel', slot: 1 }, to: { in: 'satchel', slot: 2 + i } });
    await game.advance(100);
    assert.ok(satchel.received.some((r) => r.event === 'refused' && r.payload.key === 'inventory.ui.oneAtATime'));

    await new Promise((r) => setTimeout(r, 1100));
    const updates = count(satchel, 'update');
    game.page(satchel, 'resync');
    await game.advance(100);
    assert.equal(count(satchel, 'update'), updates + 1, 'a whole view on request');
    assert.equal(last(satchel, 'update').satchel.items.reduce((n: number, i: any) => n + i.count, 0), 2);
  } finally { await w.stop(); }
});

test('satchel screen: staff questions are answered under their number, and only the ones on the list', async () => {
  const { w, game } = await world('acc-owner');
  try {
    game.pressKeybind('satchel');
    await game.advance(100);
    const satchel = game.view('sb-inventory');
    assert.deepEqual(last(satchel, 'open').can, { stashes: true, wardrobe: true });
    game.page(satchel, 'ask', { id: 7, name: 'stashes' });
    await game.advance(100);
    const listed = satchel.received.find((r) => r.event === 'answer' && r.payload.id === 7)!.payload.result;
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.stashes, []);
    assert.ok(listed.houses.includes('Hufflepuff'));

    const answers = count(satchel, 'answer');
    game.page(satchel, 'ask', { id: 8, name: 'destroy', input: { slot: 1, count: 1 } });
    game.page(satchel, 'ask', { id: 9, name: '../open' });
    await game.advance(100);
    assert.equal(count(satchel, 'answer'), answers, 'anything else is not passed on');
  } finally { await w.stop(); }
});
