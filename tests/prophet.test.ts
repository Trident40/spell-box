import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, withOwnDatabase, type ProphetEditionInfo } from '@spellbox/sdk';
import { boot, flush, playable, type ResourceName, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import { prophetSchema } from '../resources/sb-prophet/server/config.js';
import { PAPER_ITEM, register, type Prophet } from '../resources/sb-prophet/server/register.js';
import { bannedWordIn, cleanBody, cleanPictures, fromPlainText, teaser } from '../resources/sb-prophet/shared/article.js';

const here = { area: 'Overland', x: 0, y: 0, z: 0 };
const para = (text: string) => ({ type: 'p', runs: [{ text }] });
const LONG = 'The Ministry confirmed late last night that every cauldron in the building had been found full of custard.';

describe('sb-prophet config', () => {
  it('reads prices in coins and refuses nonsense', () => {
    const ok = prophetSchema.safeParse({ price: '1s', pay: { perArticle: '3g' } });
    assert.ok(ok.success);
    assert.equal(ok.data.price, coins(0, 1));
    assert.equal(ok.data.pay.perArticle, coins(3));
    assert.equal(ok.data.pay.leadBonus, coins(1), 'the rest keeps its default');
    assert.equal(prophetSchema.safeParse({ price: '5g' }).success, false, 'more than maxPrice');
    assert.equal(prophetSchema.safeParse({ newsroom: { key: 'f12' } }).success, false);
    assert.equal(prophetSchema.safeParse({ edition: { minArticles: 5, maxArticles: 2 } }).success, false);
    assert.equal(prophetSchema.safeParse({ pictures: { hosts: ['https://i.imgur.com/x'] } }).success && true, true);
  });
});

describe('sb-prophet stories', () => {
  it('keeps only paragraphs, crossheads, quotes, bold and italic', () => {
    const r = cleanBody([
      { type: 'p', runs: [{ text: 'Hello ', b: true }, { text: 'there', b: true }, { text: ' <script>', i: true, onclick: 'x' }] },
      { type: 'h', runs: [{ text: 'A crosshead', b: true }] },
      { type: 'p', runs: [{ text: '   ' }] },
      { type: 'q', runs: [{ text: 'Quote\nme' }] },
    ]);
    assert.ok(r.ok);
    assert.deepEqual(r.body, [
      { type: 'p', runs: [{ text: 'Hello there', b: true }, { text: ' <script>', i: true }] },
      { type: 'h', runs: [{ text: 'A crosshead' }] },
      { type: 'q', runs: [{ text: 'Quote me' }] },
    ]);
    assert.equal(cleanBody([{ type: 'img', runs: [] }]).ok, false);
    assert.equal(cleanBody('<p>hi</p>').ok, false);
    assert.equal(cleanBody([para('x'.repeat(50))], { chars: 40, blocks: 10 }).ok, false);
  });

  it('turns Imgur pages into pictures and keeps to the allowed sites', () => {
    const opts = { enabled: true, hosts: [], max: 3, caption: 120 };
    const r = cleanPictures([{ url: 'https://imgur.com/AbC1234', caption: 'The scene' }, { url: '  ', caption: 'nothing' }], opts);
    assert.ok(r.ok);
    assert.deepEqual(r.pictures, [{ url: 'https://i.imgur.com/AbC1234.png', caption: 'The scene' }]);
    assert.equal(cleanPictures([{ url: 'http://example.com/a.png' }], opts).ok, false);
    assert.equal(cleanPictures([{ url: 'javascript:alert(1)' }], opts).ok, false);
    assert.equal(cleanPictures([{ url: 'https://imgur.com/a/album1' }], opts).ok, false);
    assert.equal(cleanPictures([{ url: 'https://evil.example/a.png' }], { ...opts, hosts: ['imgur.com'] }).ok, false);
    assert.ok(cleanPictures([{ url: 'https://i.imgur.com/a.gif' }], { ...opts, hosts: ['imgur.com'] }).ok);
    assert.equal(cleanPictures([{ url: 'https://i.imgur.com/a.gif' }], { ...opts, enabled: false }).ok, false);
  });

  it('finds banned words as whole words and cuts a teaser at a word', () => {
    assert.equal(bannedWordIn('What a Mudblood thing to say', ['mudblood']), 'mudblood');
    assert.equal(bannedWordIn('The classic glass', ['ass']), null);
    const t = teaser(fromPlainText(`${LONG} ${LONG}\n\nSecond paragraph.`), 60);
    assert.equal(t.length, 1);
    assert.ok(t[0]!.runs[0]!.text.endsWith('…') && t[0]!.runs[0]!.text.length <= 61);
  });
});

describe('sb-prophet', () => {
  let w: World;
  let prophet: Prophet;
  afterEach(async () => { await prophet?.flush(); await w?.stop(); });

  const spots = new Map<number, typeof here>();
  const start = async (config: Record<string, unknown> = {}, resources: ResourceName[] = ['sb-characters', 'sb-school', 'sb-jobs', 'sb-gringotts', 'sb-3rdeye']) => {
    spots.clear();
    w = await boot({ school: { allowMatureStudents: true }, resources });
    prophet = await register(withOwnDatabase(acrossResources(w.sb)), {
      resourceDir: w.dir, config, world: { where: (s) => spots.get(s) ?? here },
      eye: () => w.exports['sb-3rdeye']?.eye as never, jobs: () => w.jobs, owl: () => undefined,
    });
    w.exports['sb-prophet'] = { prophet: prophet.api };
  };
  const adult = (id: number) => playable(w, id, `acc-${id}`, 'female mature');

  let cbId = 1;
  /** A request as the page would send it. The server allows a few a second each; one turned away for that is sent again. */
  const call = async (player: number, name: string, input: unknown = {}, tries = 4): Promise<any> => {
    const id = ++cbId;
    await w.host.callClient(player, 'spellbox:cb', { id, name: `sb-prophet:${name}`, input });
    await flush();
    await prophet.flush();
    await flush();
    const reply = w.host.players.get(player)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)!.payload;
    if (!reply.ok && reply.error === 'slow down' && tries > 1) {
      await new Promise((r) => setTimeout(r, 550));
      return call(player, name, input, tries - 1);
    }
    return reply.ok ? reply.result : { ok: false, reason: reply.error };
  };
  const story = (headline: string, extra: Record<string, unknown> = {}) => ({ headline, strap: '', section: 'news', body: [para(LONG), para('More follows.')], pictures: [], ...extra });

  /** A reporter (1), an editor (2) and a reader (3); one story written, approved and printed. */
  const printed = async (config: Record<string, unknown> = {}) => {
    await start(config);
    await adult(1); await adult(2); await adult(3);
    assert.ok(w.sb.getPlayer(1)!.setJob('prophet', 0).ok);
    assert.ok(w.sb.getPlayer(2)!.setJob('prophet', 4).ok);
    const saved = await call(1, 'save', { ...story('Custard in the cauldrons'), submit: true });
    assert.ok(saved.ok, saved.reason);
    assert.ok((await call(2, 'review', { id: saved.id, action: 'approve' })).ok);
    const out = await call(2, 'publish', { order: [saved.id] });
    assert.ok(out.ok, out.reason);
    return { id: saved.id as number, edition: out.edition as ProphetEditionInfo };
  };

  it('adds the job with the Editor-in-Chief as its boss, and the paper as an item', async () => {
    await start();
    const job = w.sb.jobs.get('prophet')!;
    assert.equal(job.grades['4']!.label, 'Editor-in-Chief');
    assert.equal(job.grades['4']!.isBoss, true);
    assert.equal(job.grades['0']!.label, 'Cub Reporter');
    assert.equal(w.sb.items.get(PAPER_ITEM)?.usable, true);
  });

  it('takes a story from a draft to the front page, and pays the writer', async () => {
    await start();
    await adult(1); await adult(2); await adult(3);
    const reporter = w.sb.getPlayer(1)!;
    const editor = w.sb.getPlayer(2)!;
    reporter.setJob('prophet', 0);
    editor.setJob('prophet', 3);
    reporter.money.set('gringotts', 0, 'test');

    // Someone off the street has no newsroom.
    assert.equal((await call(3, 'newsroom')).ok, false);
    assert.equal((await call(3, 'save', story('Let me in'))).ok, false);

    const draft = await call(1, 'save', story('Custard in the cauldrons'));
    assert.ok(draft.ok, draft.reason);
    assert.equal(draft.state.mine[0].status, 'draft');
    // Too thin to hand in.
    assert.equal((await call(1, 'save', { id: draft.id, ...story('Custard', { body: [para('Short.')] }), submit: true })).ok, false);
    const handed = await call(1, 'save', { id: draft.id, ...story('Custard in the cauldrons'), submit: true });
    assert.equal(handed.state.mine[0].status, 'submitted');

    // A cub reporter can't approve their own work, or send anything to press.
    assert.equal((await call(1, 'review', { id: draft.id, action: 'approve' })).ok, false);
    assert.equal((await call(1, 'publish', { order: [draft.id] })).ok, false);

    // Sent back needs a note; with one the writer gets it back and can hand it in again.
    assert.equal((await call(2, 'review', { id: draft.id, action: 'return', note: '' })).ok, false);
    assert.ok((await call(2, 'review', { id: draft.id, action: 'return', note: 'Which cauldrons?' })).ok);
    const back = await call(1, 'newsroom');
    assert.equal(back.state.mine[0].status, 'returned');
    assert.equal(back.state.mine[0].note, 'Which cauldrons?');
    assert.ok((await call(1, 'save', { id: draft.id, ...story('Custard in every Ministry cauldron'), submit: true })).ok);

    // Not approved yet: it can't be printed.
    assert.equal((await call(2, 'publish', { order: [draft.id] })).ok, false);
    const approved = await call(2, 'review', { id: draft.id, action: 'approve' });
    assert.equal(approved.state.approved.length, 1);
    // The writer can't change it any more.
    assert.equal((await call(1, 'save', { id: draft.id, ...story('Sneaky edit') })).ok, false);

    const heard: ProphetEditionInfo[] = [];
    w.sb.on('prophet:published', (e) => { heard.push(e); });
    const out = await call(2, 'publish', { order: [draft.id] });
    assert.ok(out.ok, out.reason);
    assert.equal(out.edition.number, 1);
    assert.equal(out.edition.headline, 'Custard in every Ministry cauldron');
    assert.equal(heard[0]?.articles[0]?.byline, 'Ada Pennyfeather');
    assert.equal(out.state.approved.length, 0);
    assert.equal(out.state.editions[0].number, 1);
    // 2 Galleons a story and 1 more for the front page.
    assert.equal(reporter.money.get('gringotts'), coins(3));
    // The same story can't be printed twice.
    assert.equal((await call(2, 'publish', { order: [draft.id] })).ok, false);
    assert.equal((await prophet.api.latest())?.number, 1);
  });

  it('sells copies at a newsstand: the front page is free to look at, the rest is for buyers', async () => {
    const { edition } = await printed();
    const reader = w.sb.getPlayer(3)!;
    reader.money.set('purse', coins(0, 1), 'test');
    await w.host.command(2, '/prophetadmin stand High Street');
    assert.equal(w.sb.getPlayer(2)!.data.job.name, 'prophet');
    assert.equal(prophet.api.stands().length, 0, 'an editor is not server staff');
    w.host.join(9, 'acc-owner');
    await flush();
    await w.host.command(9, '/newchar Sol Keeper male mature');
    await w.host.command(9, '/play 1');
    await w.host.command(9, '/prophetadmin stand High Street');
    const [stand] = prophet.api.stands();
    assert.equal(stand?.label, 'High Street');
    assert.ok(prophet.hookEye());
    assert.equal(w.eye!.api.list().filter((r) => r.resource === 'sb-prophet').length, 1);

    await w.host.command(3, '/prophet');
    await flush();
    const opened = w.host.getPlayer(3)!.pushed('prophet:open').at(-1);
    assert.equal(opened.mode, 'paper');
    assert.equal(opened.view.full, false);
    assert.equal(opened.view.articles[0].headline, 'Custard in the cauldrons');
    assert.equal(opened.view.articles[0].body.length, 1, 'only the opening of the story');
    assert.equal(opened.view.stand.id, stand!.id);

    // Too far away to buy.
    spots.set(3, { ...here, x: 90_000 });
    assert.equal((await call(3, 'buy', { stand: stand!.id, edition: edition.number })).ok, false);
    spots.delete(3);
    const bought = await call(3, 'buy', { stand: stand!.id, edition: edition.number });
    assert.ok(bought.ok, bought.reason);
    assert.equal(bought.view.full, true);
    assert.equal(bought.view.articles[0].body.length, 2);
    assert.equal(reader.money.get('purse'), coins(0, 1) - 5);
    const copy = reader.items.list().find((i) => i.name === PAPER_ITEM)!;
    assert.equal(copy.metadata.edition, 1);
    // One copy each.
    assert.equal((await call(3, 'buy', { stand: stand!.id, edition: edition.number })).ok, false);

    // The copy opens anywhere.
    spots.set(3, { ...here, x: 90_000 });
    assert.ok(await w.sb.items.use(reader, copy.slot));
    await flush();
    assert.equal(w.host.getPlayer(3)!.pushed('prophet:open').at(-1).view.full, true);
    assert.ok((await call(3, 'read', { edition: 1 })).ok);

    // The sale is in the till, and only the Editor-in-Chief can take it out.
    const room = await call(2, 'newsroom');
    assert.equal(room.state.till, 5);
    assert.equal(room.state.editions[0].sold, 1);
    const chief = w.sb.getPlayer(2)!;
    chief.money.set('gringotts', 0, 'test');
    assert.equal((await call(1, 'till', { amount: 5 })).ok, false);
    assert.equal((await call(2, 'till', { amount: 6 })).ok, false);
    { const r = await call(2, 'till', { amount: 5 }); assert.ok(r.ok, r.reason); }
    assert.equal(chief.money.get('gringotts'), 5);
  });

  it('lets the Editor-in-Chief set the price, within the limit', async () => {
    await printed();
    assert.equal((await call(1, 'price', { price: 10 })).ok, false);
    assert.equal((await call(2, 'price', { price: coins(5) })).ok, false);
    assert.ok((await call(2, 'price', { price: '1s' })).ok);
    assert.equal(prophet.api.price(), coins(0, 1));
    // The edition already printed keeps the price on its cover.
    assert.equal((await prophet.api.edition(1))?.price, 5);
  });

  it('withdraws a printed story, then the whole edition, and puts them back', async () => {
    const { id } = await printed();
    const reader = w.sb.getPlayer(3)!;
    assert.ok((await prophet.api.give(reader)).ok);
    const pulled: unknown[][] = [];
    w.sb.on('prophet:pulled', (...a) => { pulled.push(a); });

    // A reporter can't; the Editor-in-Chief can.
    assert.equal((await call(1, 'pull', { edition: 1, id, reason: 'no' })).ok, false);
    assert.ok((await call(2, 'pull', { edition: 1, id, reason: 'Not true' })).ok);
    assert.equal(pulled.length, 1);
    // Its only story is gone, so the edition is off sale and the copy no longer opens.
    assert.equal(await prophet.api.latest(), null);
    const copy = reader.items.list().find((i) => i.name === PAPER_ITEM)!;
    const before = w.host.getPlayer(3)!.pushed('prophet:open').length;
    await w.sb.items.use(reader, copy.slot);
    await flush();
    assert.equal(w.host.getPlayer(3)!.pushed('prophet:open').length, before);

    assert.ok((await call(2, 'pull', { edition: 1, id, back: true })).ok);
    assert.equal((await prophet.api.latest())?.articles.length, 1);
    assert.equal((await call(2, 'pull', { edition: 1, id, back: true })).ok, false);
  });

  it('gives server staff the editors\' powers, a ban list and the stands, but not the till', async () => {
    await start();
    await adult(1);
    w.host.join(9, 'acc-owner');
    await flush();
    await w.host.command(9, '/newchar Sol Keeper male mature');
    await w.host.command(9, '/play 1');
    const reporter = w.sb.getPlayer(1)!;
    reporter.setJob('prophet', 1);
    assert.deepEqual(prophet.api.powers(w.sb.getPlayer(9)!), ['review', 'publish', 'manage', 'mod']);
    assert.deepEqual(prophet.api.powers(reporter), ['write']);

    const saved = await call(1, 'save', { ...story('Staff are tyrants, says reporter'), submit: true });
    assert.ok((await call(9, 'review', { id: saved.id, action: 'spike', note: 'No.' })).ok);
    assert.equal((await call(9, 'till', { amount: 1 })).ok, false);

    await w.host.command(9, '/prophetadmin ban 1 Writes nonsense');
    assert.deepEqual(prophet.api.powers(reporter), []);
    assert.equal((await call(1, 'save', story('Silenced'))).ok, false);
    await w.host.command(9, '/prophetadmin unban 1');
    assert.ok((await call(1, 'save', story('Back at my desk'))).ok);
  });

  it('refuses stories with a banned word, bad pictures, or too many on the go', async () => {
    await start({ bannedWords: ['Mudblood'], article: { maxOpen: 2 }, pictures: { hosts: ['imgur.com'] } });
    await adult(1);
    w.sb.getPlayer(1)!.setJob('prophet', 0);
    assert.equal((await call(1, 'save', { ...story('A mudblood scandal'), submit: true })).ok, false);
    assert.equal((await call(1, 'save', story('Pictures', { pictures: [{ url: 'https://example.com/a.png', caption: '' }] }))).ok, false);
    const ok = await call(1, 'save', story('Pictures', { pictures: [{ url: 'https://imgur.com/AbC1234', caption: 'Look' }] }));
    assert.ok(ok.ok, ok.reason);
    const full = await call(1, 'story', { id: ok.id });
    assert.equal(full.story.picturesList[0].url, 'https://i.imgur.com/AbC1234.png');
    assert.ok((await call(1, 'save', story('Two'))).ok);
    assert.equal((await call(1, 'save', story('Three'))).ok, false);
    // Binning one makes room.
    assert.ok((await call(1, 'discard', { id: ok.id })).ok);
    assert.ok((await call(1, 'save', story('Three'))).ok);
  });

  it('takes stories from other resources, for an editor to decide on', async () => {
    await start();
    await adult(2);
    w.sb.getPlayer(2)!.setJob('prophet', 4);
    const filed = await prophet.api.file({ headline: 'WANTED: the Hogsmeade pie thief', body: `${LONG}\n\nA reward is offered.`, section: 'ministry', byline: 'Auror Office' });
    assert.ok(filed.ok);
    assert.equal((await prophet.api.file({ headline: '', body: 'x' })).ok, false);
    const room = await call(2, 'newsroom');
    assert.equal(room.state.desk[0].byline, 'Auror Office');
    assert.ok((await call(2, 'review', { id: room.state.desk[0].id, action: 'approve' })).ok);
    const out = await call(2, 'publish', { order: [room.state.desk[0].id] });
    assert.ok(out.ok, out.reason);
    assert.equal(out.edition.articles[0].authorId, '');
  });

  it('recovers refused writer pay and a purse refund once on reload', async () => {
    await start({ price: '1s', pay: { perArticle: '3g', leadBonus: '1g' } });
    await adult(1); await adult(2); await adult(3);
    const writer = w.sb.getPlayer(1)!;
    writer.setJob('prophet', 0);
    w.sb.getPlayer(2)!.setJob('prophet', 4);
    const reader = w.sb.getPlayer(3)!;
    reader.money.set('purse', coins(1), 'test');
    reader.money.set('gringotts', 0, 'test');
    await call(3, 'subscribe', { on: true });
    const saved = await call(1, 'save', { ...story('Owls on strike'), submit: true });
    await call(2, 'review', { id: saved.id, action: 'approve' });
    const before = writer.money.get('gringotts');
    const pay = writer.money.add;
    const refund = reader.money.add;
    writer.money.add = () => false;
    reader.money.add = () => false;
    reader.items.add = () => false;
    assert.ok((await call(2, 'publish', { order: [saved.id] })).ok);
    await prophet.flush();
    assert.equal(writer.money.get('gringotts'), before);
    assert.equal(reader.money.get('purse'), coins(1) - coins(0, 1));
    writer.money.add = pay;
    reader.money.add = refund;
    for (const player of [reader, writer, reader, writer]) {
      w.sb.emit('player:loaded', player);
      await prophet.flush();
    }
    assert.equal(writer.money.get('gringotts'), before + coins(4));
    assert.equal(reader.money.get('purse'), coins(1));
    assert.equal(reader.money.get('gringotts'), 0);
    assert.equal(reader.items.count(PAPER_ITEM), 0);
    assert.equal((await call(2, 'newsroom')).state.till, 0);
  });

  it('brings the new edition to readers who asked for it, and charges their vault', async () => {
    await start({ price: '1s' });
    await adult(1); await adult(2); await adult(3);
    w.sb.getPlayer(1)!.setJob('prophet', 0);
    w.sb.getPlayer(2)!.setJob('prophet', 4);
    const reader = w.sb.getPlayer(3)!;
    reader.money.set('gringotts', coins(1), 'test');
    assert.ok((await call(3, 'subscribe', { on: true })).ok);
    const saved = await call(1, 'save', { ...story('Owls on strike'), submit: true });
    await call(2, 'review', { id: saved.id, action: 'approve' });
    assert.ok((await call(2, 'publish', { order: [saved.id] })).ok);
    await prophet.flush();
    assert.equal(reader.items.count(PAPER_ITEM), 1);
    assert.equal(reader.money.get('gringotts'), coins(1) - coins(0, 1));
    const room = await call(2, 'newsroom');
    assert.equal(room.state.till, coins(0, 1));
    assert.equal(room.state.subscribers, 1);
    assert.equal(room.state.editions[0].sold, 1);

    const chief = w.sb.getPlayer(2)!;
    const add = chief.money.add.bind(chief.money);
    const before = chief.money.get('gringotts');
    chief.money.add = (...args) => {
      add(...args);
      throw new Error('lost reply');
    };
    assert.equal((await call(2, 'till', { amount: coins(0, 1) })).ok, false);
    chief.money.add = add;
    w.sb.emit('player:loaded', chief);
    await prophet.flush();
    assert.equal(chief.money.get('gringotts'), before + coins(0, 1));
    assert.equal((await call(2, 'newsroom')).state.till, 0);
    const row = await w.sb.database.db.selectFrom('sb_prophet_operations').selectAll().where('kind', '=', 'till').executeTakeFirstOrThrow();
    assert.equal(row.phase, 'credit');
    assert.match(row.ref, /^till-/);
  });

  it('keeps the minimum and the cooldown between editions', async () => {
    await start({ edition: { minArticles: 2, cooldownMinutes: 30 } });
    await adult(1); await adult(2);
    w.sb.getPlayer(1)!.setJob('prophet', 0);
    w.sb.getPlayer(2)!.setJob('prophet', 4);
    const ids: number[] = [];
    for (const h of ['One story', 'Two stories', 'Three stories']) {
      const s = await call(1, 'save', { ...story(h), submit: true });
      await call(2, 'review', { id: s.id, action: 'approve' });
      ids.push(s.id);
    }
    assert.equal((await call(2, 'publish', { order: [ids[0]] })).ok, false);
    assert.equal((await call(2, 'publish', { order: [ids[0], ids[0]] })).ok, false);
    const out = await call(2, 'publish', { order: [ids[1], ids[0]] });
    assert.ok(out.ok, out.reason);
    assert.equal(out.edition.headline, 'Two stories', 'the first in the order is the front page');
    assert.equal(out.state.approved.length, 1, 'the third waits for the next edition');
    assert.ok(out.state.cooldown > 0);
  });
});
