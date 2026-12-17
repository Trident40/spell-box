import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ServerCounter, playerBucket } from '../resources/sb-core/server/core/server-counter.js';
import { coreConfigSchema } from '../resources/sb-core/server/config-schema.js';
import { createLogger } from '../resources/sb-core/server/kernel/log.js';

const log = createLogger('test', 'error', () => {});

function counter(over: { enabled?: boolean; url?: string; players?: number; fail?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-counter-'));
  let clock = 1_000_000;
  const sent: { url: string; body: any }[] = [];
  const c = new ServerCounter({
    enabled: over.enabled ?? true,
    url: over.url ?? 'https://counter.example/',
    resourceDir: dir,
    version: '0.2.13',
    playerCount: () => over.players ?? 7,
    log,
    now: () => clock,
    random: () => 0,
    fetch: (async (url: string, init: RequestInit) => {
      if (over.fail) throw new Error('offline');
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response('{"ok":true}');
    }) as typeof fetch,
  });
  return { c, dir, sent, advance: (ms: number) => { clock += ms; } };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('server counter', () => {
  it('buckets player counts', () => {
    assert.deepEqual([0, 1, 10, 11, 50, 51, 100, 101, 250, 251, 900].map(playerBucket),
      ['0', '1-10', '1-10', '11-50', '11-50', '51-100', '51-100', '101-250', '101-250', '250+', '250+']);
  });

  it('sends only the id, version and player bucket, two minutes after boot then every 12 hours', async () => {
    const { c, sent, advance } = counter();
    c.tick(); await settle();
    assert.equal(sent.length, 0, 'not straight away');
    advance(2 * 60_000); c.tick(); await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.url, 'https://counter.example/ping');
    assert.deepEqual(Object.keys(sent[0]!.body).sort(), ['id', 'p', 'v']);
    assert.match(sent[0]!.body.id, /^[a-f0-9]{32}$/);
    assert.equal(sent[0]!.body.v, '0.2.13');
    assert.equal(sent[0]!.body.p, '1-10');
    advance(11 * 60 * 60_000); c.tick(); await settle();
    assert.equal(sent.length, 1, 'not again before 12 hours');
    advance(60 * 60_000); c.tick(); await settle();
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.body.id, sent[0]!.body.id, 'same install, same id');
  });

  it('keeps the install id across restarts', () => {
    const a = counter();
    const id = a.c.installId();
    assert.equal(fs.readFileSync(path.join(a.dir, 'data', 'install-id'), 'utf8').trim(), id);
    const b = new ServerCounter({ enabled: true, url: 'https://x', resourceDir: a.dir, version: '1.0.0', playerCount: () => 0, log });
    assert.equal(b.installId(), id);
  });

  it('does nothing when opted out or with no counter url', async () => {
    for (const o of [{ enabled: false }, { url: '' }, { url: 'http://insecure.example' }]) {
      const { c, sent, advance } = counter(o);
      assert.equal(c.active, false);
      advance(3 * 60_000); c.tick(); await settle();
      assert.equal(await c.send(), false);
      assert.equal(sent.length, 0);
    }
  });

  it('shrugs off a counter that is down', async () => {
    const { c } = counter({ fail: true });
    assert.equal(await c.send(), false);
  });

  it('is on by default and one line turns it off', () => {
    assert.equal(coreConfigSchema.parse({}).counter.enabled, true);
    assert.equal(coreConfigSchema.parse({ counter: { enabled: false } }).counter.enabled, false);
  });
});
