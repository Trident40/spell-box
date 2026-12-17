import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { LogLine, SpellBoxServerApi } from '@spellbox/sdk';
import { PERMISSIONS, type Actor, type Admin } from './actions.js';
import type { Stats } from './stats.js';

/*
 * The web panel: a small HTTP server inside sb-admin that serves the panel page (dist/web) and a
 * JSON API behind it. Nobody has a password for it. Staff get a one-time login code in game
 * (/panel) or from the server console (sbadmin web), and the code turns into a browser session.
 * Every request checks the account's permissions again, so taking a role away locks them out.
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
}

interface Session { token: string; actor: Actor; expires: number; checked: number; allowed: string[] }

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_TTL = 5 * 60_000;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8',
};

function newCode(): string {
  const b = crypto.randomBytes(12);
  let s = '';
  for (const x of b) s += CODE_ALPHABET[x % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

const cookie = (req: http.IncomingMessage, name: string) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
};

export function createWebPanel(sb: SpellBoxServerApi, admin: Admin, stats: Stats, options: { dir: string; clock?: () => number; listen?: boolean; game?: () => unknown }): WebPanel {
  const log = sb.logger('sb-admin:web');
  const cfg = admin.config.web;
  const clock = options.clock ?? Date.now;
  const codes = new Map<string, { actor: Actor; expires: number }>();
  const sessions = new Map<string, Session>();
  const tries = new Map<string, { n: number; until: number }>();
  const streams = new Set<{ res: http.ServerResponse; session: Session }>();
  let port = 0;

  /* ---------------- sessions ---------------- */

  function issue(actor: Actor): string {
    for (const [c, v] of codes) if (v.expires < clock()) codes.delete(c);
    const code = newCode();
    codes.set(code, { actor: { ...actor, via: actor.via === 'console' ? 'console' : 'web' }, expires: clock() + CODE_TTL });
    return code;
  }

  const link = (code: string) => `${cfg.publicUrl || `http://<server-address>:${port || cfg.port}`}/#code=${code}`;

  /** The session behind a request, with its actor brought up to date (online in game or not, still staff or not). */
  async function sessionOf(req: http.IncomingMessage): Promise<Session | undefined> {
    const token = cookie(req, 'sbadmin');
    const s = token ? sessions.get(token) : undefined;
    if (!s) return undefined;
    if (s.expires < clock()) { sessions.delete(s.token); return undefined; }
    if (s.actor.via !== 'console') {
      const prof = await sb.accounts.profile(s.actor.accountId);
      if (prof?.online) s.actor.source = prof.online.source; else delete s.actor.source;
      if (clock() - s.checked > 15_000) {
        s.allowed = await admin.allowed(s.actor);
        s.checked = clock();
      }
      if (!s.allowed.includes('admin.web')) { sessions.delete(s.token); return undefined; }
    }
    return s;
  }

  /* ---------------- plumbing ---------------- */

  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Cache-Control': 'no-store',
  };

  const send = (res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra });
    res.end(text);
  };

  const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> => new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > 64 * 1024) { req.destroy(); resolve({}); } else chunks.push(c); });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });

  function serveFile(res: http.ServerResponse, rel: string) {
    const file = path.resolve(options.dir, rel);
    if (!file.startsWith(path.resolve(options.dir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, headers);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': rel.startsWith('fonts/') ? 'max-age=86400' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  const ipOf = (req: http.IncomingMessage) => req.socket?.remoteAddress ?? 'unknown';

  /* ---------------- live updates ---------------- */

  const push = (event: string, data: unknown, who?: (s: Session) => boolean) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const st of streams) {
      if (st.session.expires < clock()) { st.res.end(); streams.delete(st); continue; }
      if (who && !who(st.session)) continue;
      st.res.write(line);
    }
  };
  const stopLogs = sb.logs.on((l: LogLine) => push('log', l, (s) => s.actor.via === 'console' || s.allowed.includes('admin.console')));
  const stopActivity = admin.onActivity((a) => push('activity', a));
  const stopReports = admin.onReport((r) => push('report', r, (s) => s.actor.via === 'console' || s.allowed.includes('admin.reports')));
  let lastPlayers = '';
  const stopPlayers = sb.every(3_000, () => {
    if (!streams.size) return;
    const list = admin.players();
    const text = JSON.stringify(list);
    if (text !== lastPlayers) { lastPlayers = text; push('players', list); }
  });
  const keepAlive = sb.every(20_000, () => { for (const st of streams) st.res.write(': still here\n\n'); });

  /* ---------------- the API ---------------- */

  const may = (s: Session, perm: string) => s.actor.via === 'console' || s.allowed.includes(perm);

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const route = url.pathname.slice('/api/'.length);
    const post = req.method === 'POST';
    // Cookies are SameSite=Strict, and every write also needs this header, which a form on another site can't send.
    if (post && req.headers['x-spellbox'] !== '1') return send(res, 403, { error: 'Missing request header.' });

    if (route === 'login' && post) {
      const ip = ipOf(req);
      const t = tries.get(ip);
      if (t && t.until > clock() && t.n >= 10) return send(res, 429, { error: 'Too many tries. Wait a few minutes.' });
      const body = await readBody(req);
      const code = String(body.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.{4})(.{4})$/, '$1-$2-$3');
      const entry = codes.get(code);
      if (!entry || entry.expires < clock()) {
        tries.set(ip, { n: (t && t.until > clock() ? t.n : 0) + 1, until: clock() + 5 * 60_000 });
        return send(res, 401, { error: "That code didn't work. Codes work once, for five minutes. Get a new one with /panel in game." });
      }
      codes.delete(code);
      tries.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      const session: Session = { token, actor: { ...entry.actor }, expires: clock() + cfg.sessionHours * 3_600_000, checked: clock(), allowed: await admin.allowed(entry.actor) };
      if (session.actor.via !== 'console' && !session.allowed.includes('admin.web')) return send(res, 403, { error: 'Your account no longer has web panel access.' });
      sessions.set(token, session);
      log.info(`${session.actor.name} signed in to the web panel from ${ip}`);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `sbadmin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${cfg.sessionHours * 3600}` });
    }

    const s = await sessionOf(req);
    if (!s) return send(res, 401, { error: 'Signed out.' });

    if (route === 'logout' && post) {
      sessions.delete(s.token);
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'sbadmin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }

    if (route === 'me') {
      return send(res, 200, {
        name: s.actor.name, accountId: s.actor.accountId, console: s.actor.via === 'console', online: s.actor.source !== undefined,
        perms: s.actor.via === 'console' ? Object.keys(PERMISSIONS) : s.allowed,
        server: { version: sb.version, durations: admin.config.bans.durations, weather: admin.config.world.weather },
        items: may(s, 'admin.items') ? Object.entries(sb.items.all()).map(([name, d]) => ({ name, label: d.label })).sort((a, b) => a.label.localeCompare(b.label)) : [],
        jobs: may(s, 'admin.jobs') ? Object.entries(sb.jobs.all()).map(([name, d]) => ({ name, label: d.label, grades: Object.entries(d.grades ?? {}).map(([g, v]) => ({ grade: Number(g), label: (v as { label?: string }).label ?? g })) })) : [],
      });
    }

    if (route === 'stream') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(': hello\n\n');
      const entry = { res, session: s };
      streams.add(entry);
      req.on('close', () => streams.delete(entry));
      return;
    }

    if (route === 'dashboard') {
      return send(res, 200, {
        ...stats.snapshot(),
        openReports: may(s, 'admin.reports') ? await admin.store.openReportCount() : null,
        activeBans: admin.store.activeBans().length,
        activity: admin.activity(15),
        restart: admin.restart.at ? { at: new Date(admin.restart.at).toISOString(), in: Math.max(0, Math.round((admin.restart.at - clock()) / 1000)), reason: admin.restart.reason } : null,
        game: options.game?.() ?? null,
      });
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
      return send(res, 200, await sb.accounts.search(url.searchParams.get('q') ?? '', 30));
    }

    if (route === 'history') {
      if (!may(s, 'admin.history')) return send(res, 403, { error: 'You need admin.history.' });
      const kind = url.searchParams.get('kind') ?? 'all';
      return send(res, 200, await admin.store.history({
        kind: (['ban', 'warn', 'kick', 'note'].includes(kind) ? kind : 'all') as 'all',
        search: url.searchParams.get('q') ?? '', activeBans: url.searchParams.get('active') === '1',
        limit: 50, offset: Number(url.searchParams.get('offset') ?? 0) || 0,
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
      const line = String((await readBody(req)).line ?? '').trim().slice(0, 300);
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
    try { url = new URL(req.url ?? '/', 'http://panel'); } catch { res.writeHead(400, headers); res.end(); return; }
    if (url.pathname.startsWith('/api/')) {
      api(req, res, url).catch((e) => {
        log.error(`web panel ${url.pathname} failed`, e);
        if (!res.headersSent) send(res, 500, { error: 'Something went wrong on the server.' });
        else res.end();
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, headers); res.end(); return; }
    serveFile(res, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
  }

  let server: http.Server | undefined;
  if (options.listen !== false) {
    try {
      server = http.createServer(handle);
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
    issue, link, handle,
    get port() { return port; },
    async close() {
      stopLogs(); stopActivity(); stopReports(); stopPlayers(); keepAlive();
      for (const st of streams) st.res.end();
      streams.clear();
      if (server) await new Promise<void>((r) => server!.close(() => r()));
    },
  };
}
