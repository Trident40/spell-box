import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createClientTranslator, formatMessage, matchLanguage, pluralCategory, translate, translateLabel } from '@spellbox/sdk';
import { I18n } from '../resources/sb-core/server/core/i18n.js';
import { FakeHost } from './fake-host.js';
import { boot, flush, playable, type World } from './harness.js';

const root = path.resolve(import.meta.dirname, '..');
const quiet = { debug() {}, info() {}, warn() {}, error() {}, child() { return quiet; } } as any;

let w: World | undefined;
afterEach(async () => { await w?.stop(); w = undefined; });

describe('message formatting', () => {
  it('fills in variables and leaves unknown ones visible', () => {
    assert.equal(formatMessage('en', 'Hello {name}, you have {amount}.', { name: 'Ada', amount: '5 Galleons' }), 'Hello Ada, you have 5 Galleons.');
    assert.equal(formatMessage('en', 'Hello {name}.'), 'Hello {name}.');
  });

  it('picks the right plural for each language', () => {
    const en = '{count, plural, one {# point} other {# points}}';
    assert.equal(formatMessage('en', en, { count: 1 }), '1 point');
    assert.equal(formatMessage('en', en, { count: 7 }), '7 points');

    const pl = '{count, plural, one {# punkt} few {# punkty} many {# punktów} other {# punktu}}';
    assert.equal(formatMessage('pl', pl, { count: 1 }), '1 punkt');
    assert.equal(formatMessage('pl', pl, { count: 3 }), '3 punkty');
    assert.equal(formatMessage('pl', pl, { count: 5 }), '5 punktów');
    assert.equal(formatMessage('pl', pl, { count: 12 }), '12 punktów');
    assert.equal(formatMessage('pl', pl, { count: 22 }), '22 punkty');

    assert.equal(pluralCategory('th', 1), 'other');
    assert.equal(formatMessage('th', '{count, plural, other {# คะแนน}}', { count: 1 }), '1 คะแนน');
    assert.equal(pluralCategory('fr', 0), 'one');
    assert.equal(pluralCategory('de', 0), 'other');
  });

  it('keeps text around a plural and nested variables inside it', () => {
    const t = 'Left: {count, plural, one {# try for {name}} other {# tries for {name}}}!';
    assert.equal(formatMessage('en', t, { count: 2, name: 'Ada' }), 'Left: 2 tries for Ada!');
  });
});

describe('choosing a language', () => {
  const ours = ['en', 'de', 'nl', 'es', 'fr', 'it', 'hu', 'pl', 'pt', 'th', 'tr', 'no'];

  it('matches what a browser asks for', () => {
    assert.equal(matchLanguage('de-AT', ours), 'de');
    assert.equal(matchLanguage('pt-BR', ours), 'pt');
    assert.equal(matchLanguage('nb-NO', ours), 'no');
    assert.equal(matchLanguage(['ja-JP', 'fr-CA', 'en'], ours), 'fr');
    assert.equal(matchLanguage('ja', ours), undefined);
    assert.equal(matchLanguage(undefined, ours), undefined);
  });

  it('falls back to English, then to the key itself', () => {
    const locales = { en: { a: 'Apple', b: 'Banana' }, de: { a: 'Apfel' } };
    assert.equal(translate(locales, 'de', 'a'), 'Apfel');
    assert.equal(translate(locales, 'de', 'b'), 'Banana');
    assert.equal(translate(locales, 'de', 'missing.key'), 'missing.key');
    assert.equal(translate(locales, 'de', 'a', {}, { a: 'Owner apple' }), 'Owner apple');
  });

  it('translates a config name only while it still matches the shipped English', () => {
    const locales = { en: { 'core.item.quill': 'Quill' }, de: { 'core.item.quill': 'Feder' } };
    assert.equal(translateLabel(locales, 'de', 'core.item.quill', 'Quill'), 'Feder');
    assert.equal(translateLabel(locales, 'de', 'core.item.quill', 'Golden Quill'), 'Golden Quill');
  });

  it('client pages follow the language sb-core pushes', () => {
    let state = { lang: 'en', fallback: 'en', available: [], choose: true, overrides: {} as Record<string, string> };
    const tr = createClientTranslator({ language: () => state }, { en: { hi: 'Hello {name}' }, de: { hi: 'Hallo {name}' } });
    assert.equal(tr.t('hi', { name: 'Ada' }), 'Hello Ada');
    state = { ...state, lang: 'de' };
    assert.equal(tr.t('hi', { name: 'Ada' }), 'Hallo Ada');
    state = { ...state, overrides: { hi: 'Servus {name}' } };
    assert.equal(tr.t('hi', { name: 'Ada' }), 'Servus Ada');
  });
});

describe('the shipped translations', () => {
  it('every language has every line, with the same placeholders and plurals', () => {
    const out = execFileSync(process.execPath, [path.join(root, 'scripts', 'i18n.mjs'), 'check', '--strict'], { encoding: 'utf8' });
    assert.match(out, /translations ok/);
  });

  it('every resource ships all twelve languages', () => {
    const dirs = fs.readdirSync(path.join(root, 'resources')).filter((d) => fs.existsSync(path.join(root, 'resources', d, 'locales', 'en.json')));
    assert.ok(dirs.length >= 11, `found ${dirs.join(', ')}`);
    for (const d of dirs) {
      const files = fs.readdirSync(path.join(root, 'resources', d, 'locales')).filter((f) => f.endsWith('.json')).sort();
      assert.deepEqual(files, ['de', 'en', 'es', 'fr', 'hu', 'it', 'nl', 'no', 'pl', 'pt', 'th', 'tr'].map((c) => `${c}.json`), d);
    }
  });
});

describe('server owners can rewrite lines', () => {
  it('config/locales/<code>.json wins over the shipped text, and can add a language', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-i18n-'));
    fs.mkdirSync(path.join(dir, 'config', 'locales'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'locales', 'de.json'), JSON.stringify({ 'x.hello': 'Moin!' }));
    fs.writeFileSync(path.join(dir, 'config', 'locales', 'cy.json'), JSON.stringify({ 'core.language.name': 'Cymraeg', 'x.hello': 'Shwmae!' }));
    const i18n = new I18n(new FakeHost(dir), { default: 'de', available: ['en', 'de', 'cy'], detect: true, choose: true }, quiet);
    i18n.register('test', { en: { 'x.hello': 'Hello!', 'x.bye': 'Bye!' }, de: { 'x.hello': 'Hallo!', 'x.bye': 'Tschüss!' } });
    assert.equal(i18n.t('de', 'x.hello'), 'Moin!');
    assert.equal(i18n.t('de', 'x.bye'), 'Tschüss!');
    assert.equal(i18n.t('cy', 'x.hello'), 'Shwmae!');
    assert.equal(i18n.t('cy', 'x.bye'), 'Bye!');
    assert.equal(i18n.languages().find((l) => l.code === 'cy')?.native, 'Cymraeg');
    assert.equal(i18n.fallback, 'de');
  });
});

describe('a player\'s language', () => {
  it('starts as the server default', async () => {
    w = await boot({ core: { language: { default: 'de', available: [], detect: true, choose: true } } });
    const p = await playable(w);
    assert.equal(w.core.i18n.language(p.id), 'de');
    assert.ok(p.chat.some((l) => l.includes('Willkommen')), p.chat.join('\n'));
  });

  it('follows the browser when detect is on, and /language overrides it', async () => {
    w = await boot();
    const p = w.host.join(1, 'acc-1');
    await flush();
    await w.host.callClient(1, 'spellbox:lang', { detect: ['fr-FR', 'fr'] });
    assert.equal(w.core.i18n.language(1), 'fr');
    assert.equal(p.pushed('lang').at(-1)?.lang, 'fr');

    await w.host.command(1, '/language es');
    assert.equal(w.core.i18n.language(1), 'es');
    assert.ok(p.chat.at(-1)?.includes('Español'), p.chat.at(-1));
  });

  it('is saved on the account and comes back next time', async () => {
    w = await boot();
    w.host.join(1, 'acc-1');
    await flush();
    await w.host.command(1, '/language pl');
    assert.equal(w.core.i18n.language(1), 'pl');
    await flush();
    w.host.leave(1);
    await flush();

    w.host.join(2, 'acc-1');
    await flush();
    await w.host.callClient(2, 'spellbox:lang', { detect: ['tr-TR'] });
    assert.equal(w.core.i18n.language(2), 'pl', 'their pick beats the browser');
  });

  it('can be locked to one language by the server', async () => {
    w = await boot({ core: { language: { default: 'it', available: [], detect: true, choose: false } } });
    const p = w.host.join(1, 'acc-1');
    await flush();
    await w.host.callClient(1, 'spellbox:lang', { choose: 'de' });
    await w.host.command(1, '/language de');
    assert.equal(w.core.i18n.language(1), 'it');
    assert.ok(p.chat.at(-1)?.length, 'told them why');
  });

  it('reaches other resources: school chat comes out in their language', async () => {
    w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } } });
    const p = await playable(w);
    await w.host.command(1, '/language de');
    p.chat.length = 0;
    await w.host.command(1, '/subjects');
    assert.ok(p.chat.join('\n').match(/Zauberkunst|Zaubertränke|Verwandlung/), p.chat.join('\n'));
  });
});
