import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, it } from 'node:test';
import { createStats } from '../resources/sb-admin/server/stats.js';
import { createStaticFiles } from '../resources/sb-admin/server/web.js';
import type { AdminWorld } from '../resources/sb-admin/server/register.js';
import { boot, playable, type World } from './harness.js';

/*
 * sb-admin's web panel, the browser side of it: the doors it keeps shut (other websites, oversized
 * bodies, guessing codes), the live stream (who gets what, and that it's cut off when someone
 * loses access), static files served from memory, and the dashboard's numbers.
 */

let w: World;
afterEach(async () => { await w?.stop(); });

const world: AdminWorld = {
  where: () => ({ area: 'Overland', x: 0, y: 0, z: 0, yaw: 0 }), name: (s) => `nick${s}`,
  setGhost: () => {}, setVisible: () => {}, setInvulnerable: () => {}, land: () => {},
  teleport: () => true, heal: () => true, onNoclipKey: () => {},
  clock: () => ({ hour: 12, minute: 0, weather: 'Clear', timeScale: 1 }),
  setTime: () => true, setWeather: () => true, setTimeScale: () => true, exit: () => {},
};

async function serve() {
  const server = http.createServer((req, res) => w.admin!.web!.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let cookie = '';
  const req = async (p: string, body?: unknown, headers: Record<string, string> = { 'X-Spellbox': '1', 'content-type': 'application/json' }) => {
    const r = await fetch(base + p, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? headers : {}) },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) as any };
  };
  /** Opens /api/stream and collects its events. */
  const stream = () => new Promise<{ status: number; events: { event: string; data: any }[]; ended: () => boolean; close: () => void; until: (event: string, ms?: number) => Promise<any> }>((resolve) => {
    const events: { event: string; data: any }[] = [];
    let ended = false;
    let buf = '';
    const r = http.get(`${base}/api/stream`, { headers: { cookie } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event) events.push({ event, data: data ? JSON.parse(data) : null });
        }
      });
      res.on('end', () => { ended = true; });
      res.on('close', () => { ended = true; });
      resolve({
        status: res.statusCode!, events, ended: () => ended, close: () => r.destroy(),
        async until(event, ms = 3000) {
          const t = Date.now() + ms;
          while (Date.now() < t) {
            const hit = events.find((e) => e.event === event);
            if (hit) return hit.data;
            await new Promise((x) => setTimeout(x, 20));
          }
          throw new Error(`no ${event} event; got ${events.map((e) => e.event).join(', ')}`);
        },
      });
    });
    r.on('error', () => { ended = true; });
  });
  return { base, req, stream, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

/** The one-time code /panel just gave this player. */
let lastChat: (source: number) => string[] = () => [];
function code(source: number): string {
  const line = lastChat(source).at(-1) ?? '';
  const c = /#code=([A-Z0-9-]+)/.exec(line)?.[1];
  assert.ok(c, `a code in "${line}"`);
  return c;
}

async function setup(extra: Parameters<typeof boot>[0] = {}) {
  w = await boot({ adminWorld: world, ...extra });
  const players = [await playable(w, 1, 'acc-owner'), await playable(w, 2, 'acc-2')];
  lastChat = (s) => (s === 1 ? players[0]! : s === 2 ? players[1]! : extraPlayers.get(s)!).chat;
  return players;
}
const extraPlayers = new Map<number, { chat: string[] }>();

describe('sb-admin web panel: doors', () => {
  it('sends security headers, and turns away other websites, non-JSON and oversized bodies', async () => {
    await setup();
    const web = await serve();
    try {
      const r = await fetch(`${web.base}/api/me`);
      assert.equal(r.status, 401);
      assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
      assert.match(r.headers.get('content-security-policy')!, /object-src 'none'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(r.headers.get('cache-control'), 'no-store');

      await w.host.command(1, '/panel');
      const c = code(1);
      // From another site: refused even with the header, so the code isn't spent.
      assert.equal((await web.req('/api/login', { code: c }, { 'X-Spellbox': '1', 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
      assert.equal((await web.req('/api/login', { code: c }, { 'X-Spellbox': '1', 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403);
      assert.equal((await web.req('/api/login', { code: c }, { 'X-Spellbox': '1', 'content-type': 'text/plain' })).status, 415);
      assert.equal((await web.req('/api/login', { code: c }, { 'X-Spellbox': '1', 'content-type': 'application/json', origin: web.base })).status, 200);

      const big = await web.req('/api/act', JSON.stringify({ action: 'note', text: 'x'.repeat(70 * 1024) }));
      assert.equal(big.status, 413);
      // The server is still fine afterwards.
      assert.equal((await web.req('/api/me')).status, 200);
      // And a path that can't be decoded is a bad request, not a crash.
      const bad = await fetch(`${web.base}/%E0%A4%A`);
      assert.equal(bad.status, 400);
      assert.equal((await web.req('/api/me')).status, 200);
    } finally { await web.close(); }
  });

  it('stops guessing at login codes after ten tries', async () => {
    await setup();
    const web = await serve();
    try {
      for (let i = 0; i < 10; i++) assert.equal((await web.req('/api/login', { code: 'AAAA-AAAA-AAAA' })).status, 401);
      const r = await web.req('/api/login', { code: 'AAAA-AAAA-AAAA' });
      assert.equal(r.status, 429);
      assert.ok(Number(r.headers.get('retry-after')) > 0);
      // Even the right code waits now.
      await w.host.command(1, '/panel');
      assert.equal((await web.req('/api/login', { code: code(1) })).status, 429);
    } finally { await web.close(); }
  });

  it('limits how many changes one session can send in a minute', async () => {
    let now = Date.now();
    await setup({ clock: () => now });
    const web = await serve();
    try {
      await w.host.command(1, '/panel');
      assert.equal((await web.req('/api/login', { code: code(1) })).status, 200);
      let last = 0;
      for (let i = 0; i < 121; i++) last = (await web.req('/api/act', { action: 'nothing' })).status;
      assert.equal(last, 429);
      now += 61_000;
      assert.notEqual((await web.req('/api/act', { action: 'nothing' })).status, 429);
    } finally { await web.close(); }
  });
});

describe('sb-admin web panel: live stream', () => {
  it('sends log lines in batches and staff activity as it happens', async () => {
    await setup();
    const web = await serve();
    try {
      await w.host.command(1, '/panel');
      assert.equal((await web.req('/api/login', { code: code(1) })).status, 200);
      const s = await web.stream();
      assert.equal(s.status, 200);
      await s.until('hello');
      await web.req('/api/console', { line: 'sbadmin bans' });
      const lines = await s.until('logs');
      assert.ok(Array.isArray(lines) && lines.length >= 1, 'a batch of lines');
      await web.req('/api/act', { action: 'warn', target: 2, reason: 'Live' });
      const a = await s.until('activity');
      assert.equal(a.via, 'web');
      // The player list and dashboard numbers go out on timers.
      w.admin!.web!.pulse();
      const players = await s.until('players');
      const stats = await s.until('stats');
      assert.equal(stats.players, 2);
      assert.equal(typeof stats.activeBans, 'number');
      assert.equal(players.online, 2, 'the stream only says the list changed; pages are fetched');
      assert.equal(typeof players.rev, 'number');
      assert.equal(players.rows, undefined);
      const counts = await web.req('/api/counts');
      assert.equal(typeof counts.body.openReports, 'number');
      s.close();
    } finally { await web.close(); }
  });

  it('cuts off the stream of someone who loses their role, and on sign out', async () => {
    let now = Date.now();
    await setup({ clock: () => now });
    const mod = await playable(w, 3, 'acc-3');
    extraPlayers.set(3, mod);
    await w.host.consoleCommand('sbadmin role add 3 admin');
    const web = await serve();
    try {
      await w.host.command(3, '/panel');
      assert.equal((await web.req('/api/login', { code: code(3) })).status, 200);
      const s = await web.stream();
      await s.until('hello');
      assert.equal(w.admin!.web!.streams, 1);
      await w.host.consoleCommand('sbadmin role remove 3 admin');
      now += 16_000;
      await w.admin!.web!.sweep();
      for (let i = 0; i < 50 && !s.ended(); i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(s.ended(), true, 'the stream was closed');
      assert.equal(w.admin!.web!.streams, 0);
      assert.equal((await web.req('/api/me')).status, 401);

      // The owner signs in, opens a stream, signs out: the stream goes with the session.
      await w.host.command(1, '/panel');
      assert.equal((await web.req('/api/login', { code: code(1) })).status, 200);
      const o = await web.stream();
      await o.until('hello');
      await web.req('/api/logout', {});
      for (let i = 0; i < 50 && !o.ended(); i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(o.ended(), true);
    } finally { await web.close(); }
  });

  it('only sends the player list to staff who may see players', async () => {
    await setup({ core: { permissions: { owners: ['acc-owner'], roles: { owner: ['*'], greeter: ['admin.web', 'admin.panel'] } } } });
    const helper = await playable(w, 3, 'acc-3');
    extraPlayers.set(3, helper);
    await w.host.consoleCommand('sbadmin role add 3 greeter');
    const web = await serve();
    try {
      await w.host.command(3, '/panel');
      assert.equal((await web.req('/api/login', { code: code(3) })).status, 200);
      assert.equal((await web.req('/api/players')).status, 403);
      const s = await web.stream();
      await s.until('hello');
      w.admin!.web!.pulse();
      await s.until('stats');
      assert.equal(s.events.some((e) => e.event === 'players'), false);
      s.close();
    } finally { await web.close(); }
  });
});

describe('sb-admin web panel: files and numbers', () => {
  it('serves static files from memory with an ETag, compressed, and nothing outside its folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbweb-'));
    const files = createStaticFiles(path.join(dir, 'web'));
    fs.mkdirSync(path.join(dir, 'web'));
    fs.writeFileSync(path.join(dir, 'web', 'app.js'), `console.log(${JSON.stringify('spell '.repeat(400))});`);
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'nope');
    const server = http.createServer((req, res) => files.serve(req, res, decodeURIComponent(new URL(req.url!, 'http://x').pathname.slice(1)), { 'X-Test': '1' }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const raw = (p: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve) => {
      http.get(base + p, { headers }, (res) => { const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(c) })); });
    });
    try {
      const a = await raw('/app.js', { 'accept-encoding': 'gzip, deflate, br' });
      assert.equal(a.status, 200);
      assert.equal(a.headers['content-encoding'], 'br');
      assert.match(zlib.brotliDecompressSync(a.body).toString(), /spell spell/);
      assert.ok(a.headers.etag);
      assert.equal(a.headers['x-test'], '1');
      const g = await raw('/app.js', { 'accept-encoding': 'gzip' });
      assert.equal(g.headers['content-encoding'], 'gzip');
      const again = await raw('/app.js', { 'if-none-match': a.headers.etag! });
      assert.equal(again.status, 304);
      assert.equal(again.body.length, 0);
      // A new build is picked up (the file changed on disk).
      fs.writeFileSync(path.join(dir, 'web', 'app.js'), 'console.log("new build");');
      const fresh = await raw('/app.js', { 'if-none-match': a.headers.etag! });
      assert.equal(fresh.status, 200);
      assert.equal(fresh.body.toString(), 'console.log("new build");');
      assert.equal((await raw('/../secret.txt')).status, 404);
      assert.equal((await raw('/%2e%2e/secret.txt')).status, 404);
      assert.equal((await raw('/missing.js')).status, 404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('squeezes the day chart down and keeps the busiest minute of each stretch', () => {
    let now = 0;
    let online = 0;
    const sb = { version: 'test', getConnected: () => new Array(online), every: () => () => {}, on: () => () => {} } as any;
    const stats = createStats(sb, () => now);
    for (let i = 0; i < 1440; i++) { online = i === 700 ? 42 : i % 5; now += 60_000; stats.sample(); }
    assert.equal(stats.snapshot().chart.length, 1440);
    const small = stats.chart(360);
    assert.equal(small.length, 360);
    assert.equal(Math.max(...small.map((p) => p.n)), 42, 'the rush is still there');
    assert.ok(Date.parse(small.at(-1)!.t) === now, 'ends at the newest point');
    const live = stats.live();
    assert.equal(live.last!.n, online);
    assert.equal(live.peak, 42);
    // Past a day the oldest minutes drop off.
    stats.sample();
    assert.equal(stats.snapshot().chart.length, 1440);
  });

  it('the dashboard can ask for a smaller chart', async () => {
    await setup();
    const web = await serve();
    try {
      await w.host.command(1, '/panel');
      assert.equal((await web.req('/api/login', { code: code(1) })).status, 200);
      for (let i = 0; i < 10; i++) w.admin!.stats.sample();
      const d = await web.req('/api/dashboard?points=4');
      assert.equal(d.status, 200);
      assert.equal(d.body.chart.length, 4);
      assert.equal(d.body.players, 2);
    } finally { await web.close(); }
  });
});
