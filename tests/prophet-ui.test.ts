import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../resources/sb-prophet/', import.meta.url);
const source = readFileSync(new URL('ui/app.ts', root), 'utf8').replace(/^import .*$/gm, '');
const script = ts.transpile(source + `
  ({ dialog, openProof, openMine, go, current: () => over, hint: () => deskEl.querySelector('.keys').textContent })
`, { target: ts.ScriptTarget.ES2022 });

function page() {
  const events: Record<string, Function> = {};
  const timers = new Set<Function>();
  const noop = () => {};
  const nodes: Record<string, any> = {};
  function el(tag: string, props: any = {}, ...kids: any[]): any {
    const listeners: Record<string, Function> = {};
    return {
      tagName: tag.toUpperCase(), kids, props, dataset: {}, classList: { add: noop, remove: noop, contains: () => false },
      querySelector: (key: string) => nodes[key] ??= el('div'), querySelectorAll: () => [],
      addEventListener: (name: string, fn: Function) => listeners[name] = fn,
      click: () => listeners.click!(), append: (child: any) => kids.push(child),
      replaceChildren: (...children: any[]) => kids.splice(0, kids.length, ...children),
      focus: noop, remove: noop, setAttribute: noop,
    };
  }
  const host = el('div');
  const on = (name: string, fn: Function) => events[name] = fn;
  const api = runInNewContext(script, {
    $: () => host, el, on, window: { addEventListener: on }, glyph: noop, send: noop,
    locales: {}, useLocales: noop, onLanguage: noop, t: (key: string, args: any) => key === 'prophet.ui.keys' ? args?.count : key,
    setTimeout: (fn: Function, ms: number) => { if (ms === 260) timers.add(fn); return fn; }, clearTimeout: (fn: Function) => timers.delete(fn),
  });
  const open = (name = 'A', powers = ['write'], personnel: any = null) => events.open!({ mode: 'newsroom',
    state: { me: { name, powers }, mine: [], approved: [], desk: [], editions: [], limits: {}, personnel } });
  open();
  return { api, host, events, open, tick: () => { for (const fn of [...timers]) { timers.delete(fn); fn(); } },
    reply: (id: number) => events.reply!({ id, result: { ok: true, story: { id } } }) };
}

for (const title of ['dismiss', 'print', 'discard']) for (const key of ['Enter', ' ']) {
  test('Prophet: Cancel keeps native ' + key + ' for ' + title, async () => {
    const { api, host, events } = page();
    const answer = api.dialog({ title, body: [] });
    const cancel = host.kids.at(-1).kids[0].kids.at(-1).kids[0];
    events.keydown!({ key, target: cancel, preventDefault: () => assert.fail('intercepted Cancel') });
    cancel.click();
    assert.equal(await answer, null);
  });
}

for (const immediate of [true, false]) {
  test('Prophet: reopen across characters, immediate=' + immediate, async () => {
    const { api, host, events, open, tick, reply } = page();
    const pending = api.openProof({ id: 1 });
    events.close!();
    if (!immediate) tick();
    open('B');
    reply(1);
    await pending;
    tick();
    assert.equal(host.hidden, false);
    assert.equal(api.current(), null);
  });
}

test('Prophet: switching tabs and selecting another story invalidate earlier reads', async () => {
  const { api, reply } = page();
  const first = api.openMine({ id: 1 });
  const second = api.openProof({ id: 2 });
  reply(1);
  await first;
  assert.equal(api.current(), null);
  await api.go('archive');
  reply(2);
  await second;
  assert.equal(api.current(), null);
});

test('Prophet: shortcut count follows visible tabs in every locale', () => {
  const { api, open } = page();
  assert.equal(api.hint(), 2);
  open('Editor', ['write', 'review', 'publish']);
  assert.equal(api.hint(), 4);
  open('Moderator', ['write', 'review', 'publish', 'manage', 'mod'], {});
  assert.equal(api.hint(), 6);
  const dir = new URL('locales/', root);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
    assert.match(JSON.parse(readFileSync(new URL(file, dir), 'utf8'))['prophet.ui.keys'], /1-\{count\}/, file);
  }
});
