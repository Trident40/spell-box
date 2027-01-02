import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { forgetExports, getExport, getThirdEye } from '@spellbox/sdk';

/** The SDK remembers another resource's exports, so the server console isn't filled with import lines. */
describe('sdk: remembered exports', () => {
  const g = globalThis as Record<string, unknown>;
  const before = { Imports: g.Imports, Events: g.Events };
  afterEach(() => { g.Imports = before.Imports; g.Events = before.Events; forgetExports(); });

  function world(table: Record<string, Record<string, unknown> | undefined>) {
    const asked: string[] = [];
    const handlers: Record<string, Array<(name: string) => void>> = {};
    g.Events = { on(name: string, h: (n: string) => void) { (handlers[name] ??= []).push(h); } };
    g.Imports = { get(name: string) { asked.push(name); return table[name]; } };
    return { asked, fire: (event: string, name: string) => handlers[event]?.forEach((h) => h(name)) };
  }

  it('asks the game once, however often an API is fetched', () => {
    const eye = { add() {} };
    const w = world({ 'sb-3rdeye': { eye } });
    for (let i = 0; i < 50; i++) assert.equal(getThirdEye(), eye);
    assert.deepEqual(w.asked, ['sb-3rdeye']);
  });

  it('asks again after the resource stops or starts', () => {
    const table: Record<string, Record<string, unknown> | undefined> = { 'sb-3rdeye': { eye: { v: 1 } } };
    const w = world(table);
    assert.deepEqual(getThirdEye(), { v: 1 });
    table['sb-3rdeye'] = undefined;
    w.fire('resourceStop', 'sb-3rdeye');
    assert.equal(getThirdEye(), undefined);
    table['sb-3rdeye'] = { eye: { v: 2 } };
    w.fire('resourceStart', 'sb-3rdeye');
    assert.deepEqual(getThirdEye(), { v: 2 });
    assert.equal(w.asked.length, 3);
  });

  it("doesn't keep asking for a resource that isn't there, but notices it within a second", (t) => {
    t.mock.timers.enable({ apis: ['Date'] });
    const table: Record<string, Record<string, unknown> | undefined> = {};
    const w = world(table);
    for (let i = 0; i < 20; i++) assert.equal(getExport('sb-auror', 'auror'), undefined);
    assert.equal(w.asked.length, 1);
    table['sb-auror'] = { auror: { ok: true } }; // published late, with no event
    t.mock.timers.tick(1001);
    assert.deepEqual(getExport('sb-auror', 'auror'), { ok: true });
    assert.equal(w.asked.length, 2);
  });

  it('asks straight away when told to', () => {
    const w = world({});
    getExport('sb-core', 'core', true);
    getExport('sb-core', 'core', true);
    assert.equal(w.asked.length, 2);
  });
});
