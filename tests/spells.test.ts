import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSpells } from '@spellbox/sdk';
import type { SpellbookView } from '../resources/sb-spells/server/register.js';
import { connect, FakeGame, type FakeView } from './fake-client.js';
import { boot, flush, playable, type World } from './harness.js';

let w: World;
afterEach(async () => { await w?.stop(); });

const start = async (spells: Record<string, unknown> = {}) => {
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, spells });
  return w;
};

describe('sb-spells', () => {
  it('relocks a forgotten spell and tells the player', async () => {
    await start();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    const spells = getSpells()!;
    spells.grant(p, 'Accio', { lesson: false });
    await flush();
    assert.ok(spells.revoke(p, 'Accio'));
    await flush();
    assert.deepEqual(c.pushed('spellPolicy').at(-1), { lock: true, known: [], relock: ['Accio'] });
    assert.match(c.pushed('notify').at(-1).message, /Accio has slipped from your memory/);
  });

  it('never learns the same spell twice in different capitals', async () => {
    await start();
    await playable(w);
    const p = w.sb.getPlayer(1)!;
    const spells = getSpells()!;
    assert.equal(spells.grant(p, 'Lumos', { lesson: false }), true);
    assert.equal(spells.grant(p, 'lumos', { lesson: false }), false);
    assert.deepEqual(spells.list(p), ['Lumos']);
  });

  it('staff can teach every spell the lessons teach in one go', async () => {
    await start({ starterSpells: ['Lumos'] });
    const c = await playable(w, 1, 'acc-owner');
    const p = w.sb.getPlayer(1)!;
    const spells = getSpells()!;
    const before = c.pushed('learnSpell').length;
    await w.host.command(1, '/teachspell 1 all');
    const known = spells.list(p);
    assert.ok(known.includes('Stupefy') && known.includes('Incendio') && known.includes('Lumos'));
    assert.equal(new Set(known.map((s) => s.toLowerCase())).size, known.length);
    assert.equal(c.pushed('learnSpell').length, before);
    assert.match(c.pushed('notify').at(-1).message, /You learned \d+ spells/);
    await w.host.command(1, '/teachspell 1 all');
    assert.deepEqual(spells.list(p), known);
  });

  it('staff can type spell names in any case', async () => {
    await start();
    const c = await playable(w, 1, 'acc-owner');
    await w.host.command(1, '/teachspell 1 lumos');
    assert.deepEqual(getSpells()!.list(w.sb.getPlayer(1)!), ['Lumos'], 'the name the lessons use');
    assert.match(c.chat.at(-1)!, /Taught Lumos/);
    await w.host.command(1, '/forgetspell 1 LUMOS');
    assert.deepEqual(getSpells()!.list(w.sb.getPlayer(1)!), []);
    assert.match(c.chat.at(-1)!, /Lumos is gone/);
  });

  it('lists what you know in order', async () => {
    await start();
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    for (const s of ['Revelio', 'Accio', 'Lumos']) getSpells()!.grant(p, s, { lesson: false });
    await w.host.command(1, '/spells');
    assert.match(c.chat.at(-1)!, /Accio, Lumos, Revelio/);
  });

  it('/spells opens the spellbook: chapters by subject, what is known and what each lesson still teaches', async () => {
    await start({ starterSpells: ['Alohomora'] });
    const c = await playable(w);
    const p = w.sb.getPlayer(1)!;
    getSpells()!.grant(p, 'lumos', { lesson: false });
    await flush();
    await w.host.command(1, '/spells');
    assert.match(c.chat.at(-1)!, /Alohomora, lumos/, 'the chat line is still there');
    const { view, key } = c.pushed('spells:open').at(-1) as { view: SpellbookView; key: string };
    assert.equal(key, 'b');
    assert.equal(view.me.name, 'Ada Pennyfeather');
    assert.equal(view.lock, true);
    const charms = view.chapters.find((x) => x.id === 'charms')!;
    assert.equal(charms.label, 'Charms');
    const line = (spell: string) => view.chapters.flatMap((x) => x.spells).find((s) => s.spell === spell)!;
    assert.deepEqual(line('Lumos'), { spell: 'Lumos', known: true, year: 1, lesson: 'Wand-Lighting Charm', state: 'known' }, 'known whatever capitals it was taught in');
    assert.equal(line('Levioso').state, 'open', 'a first-year lesson a first year can go to');
    assert.equal(line('Accio').state, 'later');
    assert.equal(line('Accio').year, 4);
    assert.ok(charms.spells.every((s, i, all) => i === 0 || (all[i - 1]!.year ?? 0) <= (s.year ?? 0)), 'in the order the years teach them');
    // Spells no lesson teaches get their own chapter.
    assert.deepEqual(view.chapters.at(-1), { id: 'elsewhere', label: 'Learned elsewhere', spells: [{ spell: 'Alohomora', known: true, state: 'known' }] });
    assert.equal(view.known, 2);
    assert.equal(view.total, view.chapters.reduce((n, x) => n + x.spells.length, 0));
  });

  it('tells a graduate where the spells they never learned are taught', async () => {
    await start();
    const c = await playable(w, 1, 'acc-1', 'female mature');
    getSpells()!.open(w.sb.getPlayer(1)!);
    const { view } = c.pushed('spells:open').at(-1) as { view: SpellbookView };
    assert.equal(view.me.student, false);
    assert.ok(view.chapters.flatMap((x) => x.spells).every((s) => s.state === 'missed'));
    assert.equal(view.chapters.some((x) => x.id === 'elsewhere'), false);
  });

  it('works without sb-school: only what you picked up elsewhere', async () => {
    w = await boot({ resources: ['sb-characters', 'sb-spells'], spells: { starterSpells: ['Lumos'] } });
    const c = await playable(w);
    await w.host.command(1, '/spells');
    const { view } = c.pushed('spells:open').at(-1) as { view: SpellbookView };
    assert.deepEqual(view.chapters.map((x) => x.id), ['elsewhere']);
    assert.equal(view.total, 1);
  });

  it('refuses a spellbook key the game keeps', async () => {
    await assert.rejects(start({ key: 'f12' }), /key/);
    await assert.rejects(start({ key: 'Not A Key' }), /key/);
    const c = await (async () => { await start({ key: 'k' }); return playable(w); })();
    assert.deepEqual(c.pushed('spells:key').at(-1), { key: 'k' });
  });
});

const lastPayload = (v: FakeView, event: string) => v.received.filter((r) => r.event === event).at(-1)?.payload;

describe('sb-spells client', () => {
  it('the spellbook key opens the book, a new spell turns the page, and closing gives the game back', async () => {
    await start();
    const player = await playable(w);
    const game = new FakeGame();
    await game.start('sb-core');
    await game.start('sb-spells', 'resources/sb-spells/client/main.ts');
    connect(game, w.host, player);
    await game.advance(200);
    assert.deepEqual(game.captured(), []);

    game.pressKeybind('spellbook');
    await game.advance(100);
    const book = game.view('sb-spells');
    assert.ok(book.focus > 0, 'the book has the mouse and keyboard');
    assert.equal(lastPayload(book, 'open').known, 0);
    assert.deepEqual((game.exports['sb-spells']!.spellboxKeys as () => unknown)(), { spellbook: 'b' });

    // Learned while the book is open: the page is refreshed, not reopened.
    getSpells()!.grant(w.sb.getPlayer(1)!, 'Lumos', { lesson: false });
    await game.advance(500);
    assert.equal(lastPayload(book, 'update').known, 1);
    assert.equal(book.received.filter((r) => r.event === 'open').length, 1);

    game.page(book, 'close');
    await game.advance(100);
    assert.deepEqual(game.captured(), []);
    assert.equal(game.pressKey(), 'game');

    // /spells opens it too, and the key shuts it again.
    await w.host.command(1, '/spells');
    await game.advance(100);
    assert.ok(book.focus > 0);
    await game.advance(1000);
    game.page(book, 'close');
    await game.advance(100);
    assert.deepEqual(game.captured(), []);
  });
});
