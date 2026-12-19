import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManagedView, type SpellBoxClientApi } from '@spellbox/sdk';

/*
 * The SDK's managed view on its own, against a bare-bones Web and Events: what it queues for a page
 * that isn't ready yet, and what it leaves behind when it's destroyed.
 */

type Fn = (p: unknown) => void;

function game() {
  const emitted: { view: number; event: string; payload: unknown }[] = [];
  const pageHandlers = new Map<string, Fn>();
  const events = new Map<string, Set<Fn>>();
  let nextView = 1;
  const g = globalThis as Record<string, unknown>;
  g.Web = {
    createView: () => nextView++,
    destroyView: () => true,
    focusView: () => true,
    hideView: () => true,
    isViewVisible: () => true,
    on: (view: number, name: string, fn: Fn) => { pageHandlers.set(`${view}:${name}`, fn); },
    emit: (view: number, event: string, payload: unknown) => { emitted.push({ view, event, payload }); return true; },
    getScreenSize: () => ({ width: 1920, height: 1080 }),
  };
  g.Events = {
    on: (name: string, fn: Fn) => { if (!events.has(name)) events.set(name, new Set()); events.get(name)!.add(fn); },
    off: (name: string, fn: Fn) => { events.get(name)?.delete(fn); },
  };
  const languageListeners = new Set<(s: unknown) => void>();
  const core = {
    language: () => ({ lang: 'en', fallback: 'en', available: [], choose: false, overrides: {} }),
    onLanguage: (fn: (s: unknown) => void) => { languageListeners.add(fn); return () => { languageListeners.delete(fn); }; },
  } as unknown as SpellBoxClientApi;
  const page = (view: number, name: string, payload: unknown = {}) => pageHandlers.get(`${view}:${name}`)?.(JSON.stringify(payload));
  return { emitted, events, languageListeners, core, page };
}

test('managed view: a HUD pushed many times before its page is ready sends only the latest', () => {
  const g = game();
  const v = createManagedView(g.core, { resource: 'sb-test', name: 'hud', url: 'x', zIndex: 10, replay: ['hud'] });
  for (let i = 0; i < 50; i++) v.emit('hud', { n: i });
  v.emit('toast', { message: 'one' });
  v.emit('toast', { message: 'two' });
  g.page(v.id, 'ready');
  const got = g.emitted.filter((e) => e.event !== 'sb:lang');
  assert.deepEqual(got.map((e) => e.event), ['hud', 'toast', 'toast'], 'one hud, and every toast in order');
  assert.deepEqual(got[0]!.payload, { n: 49 });
});

test('managed view: a page that never gets ready cannot pile up messages forever', () => {
  const g = game();
  const v = createManagedView(g.core, { resource: 'sb-test', name: 'stuck', url: 'x', zIndex: 10 });
  for (let i = 0; i < 5000; i++) v.emit('tick', { i });
  g.page(v.id, 'ready');
  const ticks = g.emitted.filter((e) => e.event === 'tick');
  assert.ok(ticks.length <= 500, `${ticks.length} held`);
  assert.deepEqual(ticks.at(-1)!.payload, { i: 4999 }, 'the newest are the ones kept');
});

test('managed view: destroying it leaves no listeners behind', () => {
  const g = game();
  const v = createManagedView(g.core, { resource: 'sb-test', name: 'shop', url: 'x', zIndex: 10 });
  assert.equal(g.languageListeners.size, 1);
  assert.equal(g.events.get('browserInputFocusChange')?.size, 1);
  v.destroy();
  assert.equal(g.languageListeners.size, 0, 'no language listener left in sb-core');
  assert.equal(g.events.get('browserInputFocusChange')?.size, 0, 'no game event listener left');
  v.emit('anything', {});
  assert.equal(g.emitted.filter((e) => e.event === 'anything').length, 0);
});
