import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import type { LogLine, SpellBoxServerApi } from '@spellbox/sdk';
import { PERMISSIONS, type Actor, type Admin } from './actions.js';
import type { Stats } from './stats.js';

/*
 * The web panel: a small HTTP server inside sb-admin that serves the panel page (dist/web) and a
 * JSON API behind it. Nobody has a password for it. Staff get a one-time login code in game
 * (/panel) or from the server console (sbadmin web), and the code turns into a browser session.
 * Every request checks the account's permissions again, so taking a role away locks them out,
 * and open live streams are checked on a timer too, so they get cut off as well.
 */

export interface WebPanel {
  /** A one-time login code for this actor, good for five minutes. */
  issue(actor: Actor): string;
  /** The address staff open, with the code in it. */
  link(code: string): string;
  /** The port it ended up on (0 until it's listening). */
  readonly port: number;
  close(): Promise<void>;
  /** Handles one request. Exposed so tests can drive it without a socket. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): void;
  /** Tidies up: old codes and sessions go, and live streams of people who lost access are closed. On a timer; tests call it by hand. */
  sweep(): Promise<void>;
  /** Sends the timed live updates (player list, dashboard numbers) now. On timers; tests call it by hand. */
  pulse(): void;
  /** How many live streams are open right now. */
  readonly streams: number;
}

interface Session { token: string; actor: Actor; expires: number; checked: number; allowed: string[]; posts: number; postsFrom: number }
interface Stream { res: http.ServerResponse; session: Session }

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_TTL = 5 * 60_000;
/** Permissions are looked up again this often per session. */
const RECHECK_MS = 15_000;
/** Writes (actions, console commands) one session may send per minute. */
const POSTS_PER_MINUTE = 120;
/** Live streams per session (tabs) and in total. */
const STREAMS_PER_SESSION = 4;
const STREAMS_TOTAL = 100;
/** A stream whose browser stopped reading and has this much waiting gets closed instead of piling up. */
const STREAM_BACKLOG = 1 << 20;
const BODY_LIMIT = 64 * 1024;
const LOGIN_TRIES = 10;
const LOGIN_WINDOW = 5 * 60_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.txt', '.json']);

function newCode(): string {
  const b = crypto.randomBytes(12);
  let s = '';
  for (const x of b) s += CODE_ALPHABET[x % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

const cookie = (req: http.IncomingMessage, name: string) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) { try { return decodeURIComponent(v.join('=')); } catch { return undefined; } }
  }
  return undefined;
};

/** Which compressed form of a response this browser takes, best first. */
export function encodingFor(req: http.IncomingMessage | undefined): 'br' | 'gzip' | null {
  const accept = String(req?.headers['accept-encoding'] ?? '');
  if (/\bbr\b/.test(accept)) return 'br';
  if (/\bgzip\b/.test(accept)) return 'gzip';
  return null;
}

/* =====================================================================================
 * Static files: read once, compressed once, then served from memory with an ETag
 * ===================================================================================== */

interface CachedFile { mtime: number; size: number; type: string; etag: string; body: Buffer; br?: Buffer; gzip?: Buffer }

export interface StaticFiles {
  serve(req: http.IncomingMessage, res: http.ServerResponse, rel: string, headers: Record<string, string>): void;
}

export function createStaticFiles(dir: string): StaticFiles {
  const root = path.resolve(dir);
  const cache = new Map<string, CachedFile>();

  function load(file: string): CachedFile | undefined {
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { return undefined; }
    if (!st.isFile()) return undefined;
    const hit = cache.get(file);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit;
    const body = fs.readFileSync(file);
    const ext = path.extname(file);
    const entry: CachedFile = {
      mtime: st.mtimeMs, size: st.size, body,
      type: TYPES[ext] ?? 'application/octet-stream',
      etag: `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`,
    };
    if (COMPRESSIBLE.has(ext) && body.length > 512) {
      entry.br = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 10, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } });
      entry.gzip = zlib.gzipSync(body, { level: 9 });
    }
    cache.set(file, entry);
    return entry;
  }

  return {
    serve(req, res, rel, headers) {
      const file = path.resolve(root, rel);
      const f = file.startsWith(root + path.sep) ? load(file) : undefined;
      if (!f) { res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
      const out: Record<string, string> = {
        ...headers, 'Content-Type': f.type, ETag: f.etag,
        // Fonts never change between builds; the rest is checked again each time (cheap with the ETag).
        'Cache-Control': rel.startsWith('fonts/') ? 'public, max-age=604800' : 'no-cache',
      };
      if (f.br || f.gzip) out.Vary = 'Accept-Encoding';
      const match = String(req.headers['if-none-match'] ?? '');
      if (match && match.split(',').some((t) => t.trim().replace(/^W\//, '') === f.etag)) { res.writeHead(304, out); res.end(); return; }
      const enc = encodingFor(req);
      const body = enc === 'br' && f.br ? f.br : enc && f.gzip ? f.gzip : f.body;
      if (body !== f.body) out['Content-Encoding'] = body === f.br ? 'br' : 'gzip';
      out['Content-Length'] = String(body.length);
      res.writeHead(200, out);
      res.end(req.method === 'HEAD' ? undefined : body);
    },
  };
}

/* =====================================================================================
 * The panel
 * ===================================================================================== */

export function createWebPanel(sb: SpellBoxServerApi, admin: Admin, stats: Stats, options: { dir: string; clock?: () => number; listen?: boolean; game?: () => unknown }): WebPanel {
  const log = sb.logger('sb-admin:web');
  const cfg = admin.config.web;
  const clock = options.clock ?? Date.now;
  const codes = new Map<string, { actor: Actor; expires: number }>();
  const sessions = new Map<string, Session>();
  const tries = new Map<string, { n: number; until: number }>();
  const streams = new Set<Stream>();
  const files = createStaticFiles(options.dir);
  const secure = /^https:\/\//i.test(cfg.publicUrl);
  const publicOrigin = (() => { try { return cfg.publicUrl ? new URL(cfg.publicUrl).origin : ''; } catch { return ''; } })();
  let port = 0;

  /* ---------------- sessions ---------------- */

  function issue(actor: Actor): string {
    for (const [c, v] of codes) if (v.expires < clock()) codes.delete(c);
    const code = newCode();
    codes.set(code, { actor: { ...actor, via: actor.via === 'console' ? 'console' : 'web' }, expires: clock() + CODE_TTL });
    return code;
  }

  const link = (code: string) => `${cfg.publicUrl || `http://<server-address>:${port || cfg.port}`}/#code=${code}`;

  /** Ends a session and every live stream it has open. */
  function drop(s: Session) {
    sessions.delete(s.token);
    for (const st of streams) if (st.session === s) { st.res.end(); streams.delete(st); }
  }

  /** Brings a session's actor up to date (online in game or not, still staff or not). False once it's no good. */
  async function refresh(s: Session, force = false): Promise<boolean> {
    if (sessions.get(s.token) !== s) return false;
    if (s.expires < clock()) { drop(s); return false; }
    if (s.actor.via === 'console') return true;
    const prof = await sb.accounts.profile(s.actor.accountId);
    if (prof?.online) s.actor.source = prof.online.source; else delete s.actor.source;
    if (force || clock() - s.checked > RECHECK_MS) {
      s.allowed = await admin.allowed(s.actor);
      s.checked = clock();
    }
    if (!s.allowed.includes('admin.web')) { log.info(`${s.actor.name} lost web panel access; signed them out`); drop(s); return false; }
    return true;
  }

  async function sessionOf(req: http.IncomingMessage): Promise<Session | undefined> {
    const token = cookie(req, 'sbadmin');
    const s = token ? sessions.get(token) : undefined;
    return s && (await refresh(s)) ? s : undefined;
  }

  async function sweep() {
    const now = clock();
    for (const [c, v] of codes) if (v.expires < now) codes.delete(c);
    for (const [ip, t] of tries) if (t.until < now) tries.delete(ip);
    for (const s of sessions.values()) if (s.expires < now) drop(s);
    // Live streams don't make requests, so their sessions are checked here instead.
    const live = new Set([...streams].map((st) => st.session));
    for (const s of live) await refresh(s).catch(() => { /* checked again next time */ });
  }

  /* ---------------- plumbing ---------------- */

  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cache-Control': 'no-store',
    ...(secure ? { 'Strict-Transport-Security': 'max-age=15552000' } : {}),
  };
  const cookieFlags = `HttpOnly; SameSite=Strict; Path=/${secure ? '; Secure' : ''}`;

  const send = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    const out: Record<string, string> = { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra };
    // Bigger answers (player lists, history, the console backlog) go gzipped; small ones aren't worth it.
    if (text.length > 1400 && encodingFor(res.req)) {
      const z = zlib.gzipSync(text, { level: 5 });
      res.writeHead(status, { ...out, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': String(z.length) });
      res.end(z);
      return;
    }
    res.writeHead(status, out);
    res.end(text);
  };

  class TooBig extends Error {}

  const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    let size = Number(req.headers['content-length'] ?? 0);
    if (size > BODY_LIMIT) { reject(new TooBig()); return; }
    size = 0;
    const chunks: Buffer[] = [];
    let failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > BODY_LIMIT) { failed = true; chunks.length = 0; reject(new TooBig()); } else chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { resolve({}); }
    });
    req.on('error', () => { if (!failed) resolve({}); });
  });

  const LOCAL = /^(127\.|::1$|::ffff:127\.)/;
  /** The browser's address. Behind a reverse proxy on the same box (web.publicUrl set), the proxy's X-Forwarded-For says who it is. */
  const ipOf = (req: http.IncomingMessage) => {
    const ip = req.socket?.remoteAddress ?? 'unknown';
    const fwd = req.headers['x-forwarded-for'];
    if (cfg.publicUrl && typeof fwd === 'string' && LOCAL.test(ip)) {
      const last = fwd.split(',').map((x) => x.trim()).filter(Boolean).at(-1);
      if (last) return last;
    }
    return ip;
  };

  /** Requests from another website are turned away, whatever cookies they carry. */
  function sameOrigin(req: http.IncomingMessage): boolean {
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site' || site === 'same-site') return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const o = new URL(origin);
      return o.host === req.headers.host || o.host === req.headers['x-forwarded-host'] || (!!publicOrigin && o.origin === publicOrigin);
    } catch { return false; }
  }

  /* ---------------- live updates ---------------- */

  const write = (st: Stream, chunk: string) => {
    if (st.res.writableLength > STREAM_BACKLOG) { st.res.end(); streams.delete(st); return; }
    st.res.write(chunk);
  };
  const push = (event: string, data: unknown, who?: (s: Session) => boolean) => {
    if (!streams.size) return;
    let line: string | undefined;
    for (const st of streams) {
      if (st.session.expires < clock() || !sessions.has(st.session.token)) { st.res.end(); streams.delete(st); continue; }
      if (who && !who(st.session)) continue;
      line ??= `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      write(st, line);
    }
  };
  const may = (s: Session, perm: string) => s.actor.via === 'console' || s.allowed.includes(perm);
  const wants = (perm: string) => { for (const st of streams) if (may(st.session, perm)) return true; return false; };

  // Log lines come in bursts; they go out a few times a second as one event, not one write per line.
  let logBuffer: LogLine[] = [];
  let logTimer: ReturnType<typeof setTimeout> | null = null;
  const flushLogs = () => {
    logTimer = null;
    const lines = logBuffer;
    logBuffer = [];
    if (lines.length) push('logs', lines, (s) => may(s, 'admin.console'));
  };
  const stopLogs = sb.logs.on((l: LogLine) => {
    if (!streams.size) return;
    logBuffer.push(l);
    if (logBuffer.length > 500) logBuffer.splice(0, logBuffer.length - 500);
    logTimer ??= setTimeout(flushLogs, 200);
  });
  const stopActivity = admin.onActivity((a) => push('activity', a));
  const pushCounts = async () => {
    if (!wants('admin.reports')) return;
    const openReports = await admin.store.openReportCount();
    push('counts', { openReports }, (s) => may(s, 'admin.reports'));
  };
  const stopReports = admin.onReport((r) => {
    push('report', r, (s) => may(s, 'admin.reports'));
    pushCounts().catch((e) => log.warn(`couldn't count open reports: ${(e as Error).message}`));
  });
  // Players: sent when something changed. Pings wobble all the time, so small wobbles don't count as a change.
  let lastPlayers = '';
  const pushPlayers = () => {
    if (!wants('admin.players')) return;
    const list = admin.players();
    const key = JSON.stringify(list, (k, v) => (k === 'ping' && typeof v === 'number' ? Math.round(v / 25) : v));
    if (key !== lastPlayers) { lastPlayers = key; push('players', list, (s) => may(s, 'admin.players')); }
  };
  // The dashboard tiles: a small packet every ten seconds instead of the page polling for the whole dashboard.
  const pushStats = () => {
    if (!streams.size) return;
    push('stats', { ...stats.live(), activeBans: admin.store.activeBans().length });
  };
  const stopPlayers = sb.every(3_000, pushPlayers);
  const stopStats = sb.every(10_000, pushStats);
  const keepAlive = sb.every(20_000, () => { for (const st of streams) write(st, ': still here\n\n'); });
  const stopSweep = sb.every(RECHECK_MS, () => { sweep().catch((e) => log.warn(`web panel sweep failed: ${(e as Error).message}`)); });

  /* ---------------- the API ---------------- */

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const route = url.pathname.slice('/api/'.length);
    const post = req.method === 'POST';
    if (!sameOrigin(req)) return send(res, 403, { error: 'Requests from other websites are not accepted.' });
    // Cookies are SameSite=Strict, and every write also needs this header, which a form on another site can't send.
    if (post && req.headers['x-spellbox'] !== '1') return send(res, 403, { error: 'Missing request header.' });
    if (post && !/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return send(res, 415, { error: 'Send JSON.' });

    if (route === 'login' && post) {
      const ip = ipOf(req);
      const t = tries.get(ip);
      if (t && t.until > clock() && t.n >= LOGIN_TRIES) {
        return send(res, 429, { error: 'Too many tries. Wait a few minutes.' }, { 'Retry-After': String(Math.ceil((t.until - clock()) / 1000)) });
      }
      const body = await readBody(req);
      const code = String(body.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.{4})(.{4})$/, '$1-$2-$3');
      const entry = codes.get(code);
      if (!entry || entry.expires < clock()) {
        tries.set(ip, { n: (t && t.until > clock() ? t.n : 0) + 1, until: clock() + LOGIN_WINDOW });
        return send(res, 401, { error: "That code didn't work. Codes work once, for five minutes. Get a new one with /panel in game." });
      }
      codes.delete(code);
      tries.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      const session: Session = { token, actor: { ...entry.actor }, expires: clock() + cfg.sessionHours * 3_600_000, checked: clock(), allowed: await admin.allowed(entry.actor), posts: 0, postsFrom: clock() };
      if (session.actor.via !== 'console' && !session.allowed.includes('admin.web')) return send(res, 403, { error: 'Your account no longer has web panel access.' });
      sessions.set(token, session);
      log.info(`${session.actor.name} signed in to the web panel from ${ip}`);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `sbadmin=${token}; ${cookieFlags}; Max-Age=${cfg.sessionHours * 3600}` });
    }

    const s = await sessionOf(req);
    if (!s) return send(res, 401, { error: 'Signed out.' });

    if (post) {
      if (clock() - s.postsFrom > 60_000) { s.postsFrom = clock(); s.posts = 0; }
      if (++s.posts > POSTS_PER_MINUTE) return send(res, 429, { ok: false, error: 'Slow down a little: too many changes in a minute.' }, { 'Retry-After': String(Math.max(1, Math.ceil((s.postsFrom + 60_000 - clock()) / 1000))) });
    }

    if (route === 'logout' && post) {
      drop(s);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `sbadmin=; ${cookieFlags}; Max-Age=0` });
    }

    if (route === 'me') {
      const perms = s.actor.via === 'console' ? Object.keys(PERMISSIONS) : s.allowed;
      return send(res, 200, {
        name: s.actor.name, accountId: s.actor.accountId, console: s.actor.via === 'console', online: s.actor.source !== undefined,
        perms, expires: new Date(s.expires).toISOString(),
        server: { version: sb.version, durations: admin.config.bans.durations, weather: admin.config.world.weather },
        ...admin.lists(perms),
      });
    }

    if (route === 'stream') {
      if (streams.size >= STREAMS_TOTAL) return send(res, 503, { error: 'Too many open panels.' }, { 'Retry-After': '30' });
      const mine = [...streams].filter((st) => st.session === s);
      // A fifth tab closes the oldest one's stream (it reconnects if it's still open, and closes another).
      for (const old of mine.slice(0, Math.max(0, mine.length - STREAMS_PER_SESSION + 1))) { old.res.end(); streams.delete(old); }
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 4000\n\n');
      const entry: Stream = { res, session: s };
      streams.add(entry);
      lastPlayers = ''; // so the next round sends the list to the newcomer too
      write(entry, `event: hello\ndata: ${JSON.stringify({ at: new Date(clock()).toISOString() })}\n\n`);
      req.on('close', () => streams.delete(entry));
      return;
    }

    if (route === 'dashboard') {
      const points = Number(url.searchParams.get('points') ?? 0);
      return send(res, 200, {
        ...stats.snapshot(),
        ...(points > 0 ? { chart: stats.chart(points) } : {}),
        openReports: may(s, 'admin.reports') ? await admin.store.openReportCount() : null,
        activeBans: admin.store.activeBans().length,
        activity: admin.activity(15),
        restart: admin.restart.at ? { at: new Date(admin.restart.at).toISOString(), in: Math.max(0, Math.round((admin.restart.at - clock()) / 1000)), reason: admin.restart.reason } : null,
        game: options.game?.() ?? null,
      });
    }

    if (route === 'counts') {
      return send(res, 200, { openReports: may(s, 'admin.reports') ? await admin.store.openReportCount() : null });
    }

    if (route === 'players') {
      if (!may(s, 'admin.players')) return send(res, 403, { error: 'You need admin.players.' });
      return send(res, 200, admin.players());
    }

    if (route === 'player') {
      if (!may(s, 'admin.players')) return send(res, 403, { error: 'You need admin.players.' });
      const source = url.searchParams.get('source');
      const account = url.searchParams.get('account');
      const d = await admin.details(source !== null ? { source: Number(source) } : { accountId: String(account ?? '') });
      const conn = (d as { connection: Record<string, unknown> | null }).connection;
      // IPs and hardware ids are for people who can ban.
      if (conn && !may(s, 'admin.ban')) { conn.ip = ''; conn.hardwareId = ''; }
      return send(res, 200, d);
    }

    if (route === 'search') {
      if (!may(s, 'admin.players')) return send(res, 403, { error: 'You need admin.players.' });
      return send(res, 200, await sb.accounts.search((url.searchParams.get('q') ?? '').slice(0, 64), 30));
    }

    if (route === 'history') {
      if (!may(s, 'admin.history')) return send(res, 403, { error: 'You need admin.history.' });
      const kind = url.searchParams.get('kind') ?? 'all';
      return send(res, 200, await admin.store.history({
        kind: (['ban', 'warn', 'kick', 'note', 'edit'].includes(kind) ? kind : 'all') as 'all',
        search: (url.searchParams.get('q') ?? '').slice(0, 100), activeBans: url.searchParams.get('active') === '1',
        limit: 50, offset: Math.max(0, Math.floor(Number(url.searchParams.get('offset') ?? 0) || 0)),
      }));
    }

    if (route === 'activity') return send(res, 200, admin.activity(200));

    if (route === 'reports') {
      if (!may(s, 'admin.reports')) return send(res, 403, { error: 'You need admin.reports.' });
      return send(res, 200, await admin.store.reports(url.searchParams.get('all') === '1' ? 'all' : 'open'));
    }

    if (route === 'console') {
      if (!may(s, 'admin.console')) return send(res, 403, { error: 'You need admin.console.' });
      if (!post) return send(res, 200, { lines: sb.logs.recent(400), commands: sb.console.list() });
      const line = String((await readBody(req)).line ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
      if (!line) return send(res, 400, { error: 'Empty command.' });
      log.info(`${s.actor.name} ran: ${line}`);
      return send(res, 200, sb.console.run(line) ? { ok: true } : { ok: false, error: `No Spell-Box console command "${line.split(/\s+/)[0]}". Commands: ${sb.console.list().join(', ')}` });
    }

    if (route === 'staff') {
      if (!may(s, 'admin.roles')) return send(res, 403, { error: 'You need admin.roles.' });
      const holders = await sb.permissions.holders();
      const named = await Promise.all(holders.map(async (h) => ({ ...h, username: (await sb.accounts.profile(h.accountId))?.username ?? null })));
      return send(res, 200, { roles: sb.permissions.roles(), holders: named, permissions: PERMISSIONS });
    }

    if (route === 'act' && post) {
      const body = await readBody(req);
      const name = String(body.action ?? '');
      const r = await admin.run(s.actor, name, body);
      return send(res, r.ok ? 200 : 400, r);
    }

    return send(res, 404, { error: 'Unknown API route.' });
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    let url: URL;
    let rel: string;
    try {
      url = new URL(req.url ?? '/', 'http://panel');
      rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    } catch { res.writeHead(400, headers); res.end(); return; }
    if (url.pathname.startsWith('/api/')) {
      api(req, res, url).catch((e) => {
        if (e instanceof TooBig) { if (!res.headersSent) send(res, 413, { error: 'That request is too big.' }, { Connection: 'close' }); return; }
        log.error(`web panel ${url.pathname} failed`, e);
        if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the server.' });
        else res.end();
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }); res.end(); return; }
    if (rel.includes('\0')) { res.writeHead(400, headers); res.end(); return; }
    try { files.serve(req, res, rel, headers); } catch (e) {
      log.warn(`web panel couldn't serve ${rel}: ${(e as Error).message}`);
      if (!res.headersSent) { res.writeHead(500, headers); res.end(); }
    }
  }

  let server: http.Server | undefined;
  if (options.listen !== false) {
    try {
      server = http.createServer(handle);
      // Slow or half-open connections don't get to hold a socket forever (the live stream isn't affected: its request is already in).
      server.headersTimeout = 15_000;
      server.requestTimeout = 30_000;
      server.on('error', (e: NodeJS.ErrnoException) => {
        log.warn(e.code === 'EADDRINUSE'
          ? `web panel: port ${cfg.port} is taken. Pick another web.port in sb-admin's config/admin.json.`
          : `web panel couldn't start: ${e.message}`);
      });
      server.listen(cfg.port, cfg.host, () => {
        const a = server!.address();
        port = typeof a === 'object' && a ? a.port : cfg.port;
        log.info(`web panel on port ${port}${cfg.publicUrl ? ` (${cfg.publicUrl})` : ''}. Staff get a login link with /panel, the console with "sbadmin web".`);
      });
    } catch (e) {
      log.warn(`web panel couldn't start: ${(e as Error).message}`);
    }
  }

  return {
    issue, link, handle, sweep,
    pulse() { pushPlayers(); pushStats(); },
    get port() { return port; },
    get streams() { return streams.size; },
    async close() {
      stopLogs(); stopActivity(); stopReports(); stopPlayers(); stopStats(); keepAlive(); stopSweep();
      if (logTimer) clearTimeout(logTimer);
      logTimer = null;
      for (const st of streams) st.res.end();
      streams.clear();
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((r) => server!.close(() => r()));
      }
    },
  };
}
