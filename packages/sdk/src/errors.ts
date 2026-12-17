/*
 * Script errors, caught and shown to the player as a red box in the top-left corner (sb-core draws
 * it). These are the shapes everything talks in, plus the bits every side shares: turning anything
 * thrown into text, scrubbing paths and secrets out of it, and the text a player copies.
 */

/** Where it broke: a client script, a server script, or a web page (a UI screen). */
export type ErrorSide = 'client' | 'server' | 'page';

/** What you hand the reporter. Only `message` is needed. */
export interface ErrorInput {
  message: string;
  stack?: string;
  /** The resource it came from: "sb-inventory". */
  resource?: string;
  side?: ErrorSide;
  /** What was running: "/teachspell", "satchel", "listener for player:loaded". */
  context?: string;
  /** A reference the server console uses for the same error (S-XXXXXX server, C-XXXXXX client). */
  ref?: string;
}

/** One error as the player's error log keeps it. Repeats of the same error bump `count`. */
export interface ErrorEntry {
  key: string;
  ref: string;
  side: ErrorSide;
  resource: string;
  message: string;
  stack: string;
  context: string;
  count: number;
  /** ms since epoch */
  first: number;
  last: number;
}

/** What the server tells a client about its error reporting. */
export interface ErrorSetup {
  /** Draw the red boxes for this player at all. */
  show: boolean;
  /** This player is staff (sees full server errors). */
  staff: boolean;
  version: string;
  hostVersion: string;
  session: number | null;
  spellboxId: string | null;
  citizenId: string | null;
  /** Seconds a box stays before it fades. 0 = until the log is opened. */
  fadeSeconds: number;
  /** Boxes on screen at once. */
  maxOnScreen: number;
}

export const ERROR_LIMITS = { message: 500, stack: 4000, resource: 64, context: 120 } as const;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Anything thrown (an Error, a string, an object, an AggregateError) as message + stack. */
export function errorFrom(e: unknown): { message: string; stack: string } {
  if (e instanceof Error || (e && typeof e === 'object' && typeof (e as Error).message === 'string')) {
    const err = e as Error & { errors?: unknown[] };
    let message = String(err.message || err.name || 'Error');
    if (err.name && err.name !== 'Error' && !message.startsWith(err.name)) message = `${err.name}: ${message}`;
    let stack = typeof err.stack === 'string' ? err.stack : '';
    // An AggregateError (Events.emit with several failing handlers) carries the real ones inside.
    if (Array.isArray(err.errors) && err.errors.length) {
      const inner = err.errors.slice(0, 3).map((x) => errorFrom(x));
      message = `${message}: ${inner.map((x) => x.message).join(' | ')}`;
      stack = [stack, ...inner.map((x) => x.stack)].filter(Boolean).join('\n--\n');
    }
    // The stack starts with the message again; keep only the "at ..." part.
    const at = stack.indexOf('\n    at ');
    if (at >= 0 && stack.slice(0, at).includes(err.message)) stack = stack.slice(at + 1);
    return { message, stack };
  }
  if (typeof e === 'string') return { message: e, stack: '' };
  try { return { message: JSON.stringify(e) ?? String(e), stack: '' }; } catch { return { message: String(e), stack: '' }; }
}

/**
 * Takes out what a player must never see: absolute paths on the server (folder names, user names),
 * passwords and keys, connection strings and IP addresses. Resource paths are kept short and
 * readable ("sb-core/dist/server.js:120:9") because that's what a developer needs.
 */
export function scrubError(text: string): string {
  return String(text)
    // scheme://user:pass@host (first, before the path rules see it)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1***@')
    // file:///C:/srv/arcane/resources/sb-core/dist/server.js -> sb-core/dist/server.js
    .replace(/(?:file:\/\/\/?)?(?:(?<![A-Za-z0-9])[A-Za-z]:)?[\\/][^\s:()'"]*?[\\/]resources[\\/]/g, '')
    // fw://resources/sb-ui/dist/ui/app.js -> sb-ui/dist/ui/app.js
    .replace(/fw:\/\/resources\//g, '')
    // Any other absolute path keeps only its file name.
    .replace(/(?:file:\/\/\/?)?(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]|\/(?:home|root|srv|opt|var|usr|etc|mnt|tmp|Users|data|app)[\\/])[^\s:()'"]*[\\/]([^\s\\/:()'"]+)/g, '<path>/$1')
    // password=..., "token": "...", api_key: ...
    .replace(/((?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|auth|pin|salt|hash)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1***')
    // scrypt$... stored hashes
    .replace(/scrypt\$[^\s"']+/g, 'scrypt$***')
    // IPv4 (with or without a port)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>');
}

/** Same error, same key: how repeats are counted instead of stacking up. */
export function errorKey(side: string, resource: string, message: string, stack: string): string {
  const firstFrame = stack.split('\n').find((l) => l.trim().startsWith('at ')) ?? '';
  // Numbers in a message (ids, counts) shouldn't make every repeat look new.
  const text = `${side}|${resource}|${message.replace(/\d+/g, '#')}|${firstFrame.trim()}`;
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Which Spell-Box (or other) resource a stack points at, when nobody said. */
export function resourceFromStack(stack: string, fallback = 'unknown'): string {
  const m = /(?:resources[\\/]|fw:\/\/resources\/|^|\s|\()((?:sb-)[a-z0-9_-]+)[\\/](?:dist|client|server|ui)/m.exec(stack)
    ?? /resources[\\/]([a-z0-9_-]+)[\\/]/i.exec(stack);
  return m?.[1] ?? fallback;
}

const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A short reference like C-7K2M9Q, to find the same error in the server console. */
export function errorRef(prefix: 'C' | 'S', random: () => number = Math.random): string {
  let r = `${prefix}-`;
  for (let i = 0; i < 6; i++) r += REF_CHARS[Math.floor(random() * REF_CHARS.length)];
  return r;
}

/** An error report from a client, checked and cut to size. Anything that isn't one is undefined. */
export function cleanErrorInput(raw: unknown): ErrorInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.message !== 'string' || !r.message.trim()) return undefined;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? cut(v.replace(/[\u0000-\u0008\u000b-\u001f]/g, ''), n) : undefined);
  const side = r.side === 'page' || r.side === 'client' ? r.side : 'client';
  const ref = typeof r.ref === 'string' && /^[CS]-[A-Z2-9]{6}$/.test(r.ref) ? r.ref : undefined;
  const resource = str(r.resource, ERROR_LIMITS.resource)?.replace(/[^\w.-]/g, '');
  return {
    message: str(r.message, ERROR_LIMITS.message)!,
    side,
    ...(r.stack !== undefined ? { stack: str(r.stack, ERROR_LIMITS.stack) ?? '' } : {}),
    ...(resource ? { resource } : {}),
    ...(r.context !== undefined ? { context: str(r.context, ERROR_LIMITS.context) ?? '' } : {}),
    ...(ref ? { ref } : {}),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 2026-12-17 00:58:12 in the player's own clock. */
export function formatErrorTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const SIDE_LABEL: Record<ErrorSide, string> = { client: 'client script', server: 'server script', page: 'UI page' };

/** The text a player copies and sends to the server owner. */
export function formatErrorReport(e: ErrorEntry, who: Partial<ErrorSetup> = {}): string {
  const lines = [
    '```',
    `Spell-Box error report (${e.ref})`,
    `Where:   ${e.resource}, ${SIDE_LABEL[e.side]}${e.context ? ` (${e.context})` : ''}`,
    `Error:   ${e.message}`,
    `Seen:    ${e.count === 1 ? 'once' : `${e.count} times`}, ${e.count === 1 ? 'at' : 'first'} ${formatErrorTime(e.first)}${e.count > 1 ? `, last ${formatErrorTime(e.last)}` : ''}`,
    `Player:  session ${who.session ?? '?'}, ${who.spellboxId ?? 'no Spell-Box id yet'}${who.citizenId ? `, character ${who.citizenId}` : ''}`,
    `Version: Spell-Box ${who.version ?? '?'}, ArcaneMP ${who.hostVersion ?? '?'}`,
  ];
  if (e.stack) lines.push('Stack:', ...e.stack.split('\n').slice(0, 25).map((l) => `  ${l.trim()}`));
  lines.push('```');
  return lines.join('\n');
}

/* ---------------- catching errors in a client resource ---------------- */

declare const Imports: { get(resourceName: string): Record<string, unknown> | undefined } | undefined;
declare const globalThis: Record<string, any>;

/** The `errors` part of sb-core's client API. */
export interface SpellBoxErrorsApi {
  /** Show an error in the red box (and send it to the server console). */
  report(input: ErrorInput): void;
  /** Open the error log, the same as the keybind. */
  open(): void;
  /** What this player's error log holds, newest first. */
  list(): ErrorEntry[];
}

type Reporter = (input: ErrorInput) => void;

/**
 * Hooks a client resource up to the error reporter. Call it first thing in your client script:
 *
 *   catchErrors('my-resource');
 *
 * From then on these show up in the red box, labelled with your resource:
 *  - anything you `console.error` (with an Error in it, its stack too)
 *  - an Events.on / Events.once handler that throws or rejects
 *  - a setTimeout / setInterval callback that throws
 * Nothing changes about how your code runs: errors are still thrown on as before.
 * Returns the report function, for errors you catch yourself.
 */
export function catchErrors(resource: string, direct?: Reporter): Reporter {
  const g = (typeof globalThis !== 'undefined' ? globalThis : {}) as Record<string, any>;
  const seen = new WeakSet<object>();
  const queue: ErrorInput[] = [];
  let sink: Reporter | undefined = direct;
  let busy = false;

  const find = (): Reporter | undefined => {
    if (sink) return sink;
    try {
      const api = (typeof Imports !== 'undefined' ? Imports?.get('sb-core')?.client : undefined) as { errors?: SpellBoxErrorsApi } | undefined;
      const fn = api?.errors?.report;
      if (typeof fn === 'function') sink = (i) => fn(i);
    } catch { /* sb-core isn't up yet */ }
    return sink;
  };

  const report: Reporter = (input) => {
    if (busy) return; // an error while reporting an error stops here
    busy = true;
    try {
      const out = find();
      const item = { side: 'client' as const, resource, ...input };
      if (!out) { if (queue.length < 20) queue.push(item); return; }
      for (const q of queue.splice(0)) out(q);
      out(item);
    } catch { /* never let the reporter be the problem */ } finally { busy = false; }
  };

  const fromThrown = (e: unknown, context: string) => {
    if (e && typeof e === 'object') { if (seen.has(e)) return; seen.add(e); }
    const { message, stack } = errorFrom(e);
    report({ message, stack, context });
  };

  // console.error: the place every Spell-Box script puts the errors it catches.
  const con = typeof console !== 'undefined' ? console : g.console;
  if (con && typeof con.error === 'function') {
    const original = con.error;
    try {
      con.error = (...args: unknown[]) => {
        try { original.apply(con, args); } catch { /* keep going */ }
        const err = args.find((a) => a instanceof Error || (a && typeof a === 'object' && typeof (a as Error).stack === 'string')) as Error | undefined;
        if (err && seen.has(err)) return;
        if (err) seen.add(err);
        const text = args.filter((a) => a !== err).map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ').trim();
        const parts = err ? errorFrom(err) : { message: '', stack: '' };
        const message = [text, parts.message].filter(Boolean).join(': ') || 'console.error';
        report({ message, stack: parts.stack });
      };
    } catch { /* console is read-only here */ }
  }

  // Event handlers: report, then throw on exactly as before.
  const wrapHandler = (name: string, fn: (...a: any[]) => any) => function (this: unknown, ...args: any[]) {
    try {
      const r = fn.apply(this, args);
      if (r && typeof r.then === 'function') {
        return r.then(undefined, (e: unknown) => { fromThrown(e, `event ${name}`); throw e; });
      }
      return r;
    } catch (e) {
      fromThrown(e, `event ${name}`);
      throw e;
    }
  };
  const events = typeof Events !== 'undefined' ? Events : g.Events;
  if (events && typeof events.on === 'function') {
    const wrapped = new WeakMap<object, (...a: any[]) => any>();
    const wrap = (name: string, fn: unknown) => {
      if (typeof fn !== 'function') return fn;
      let w = wrapped.get(fn);
      if (!w) { w = wrapHandler(name, fn as (...a: any[]) => any); wrapped.set(fn, w); }
      return w;
    };
    for (const method of ['on', 'once', 'onLocal']) {
      const original = events[method];
      if (typeof original !== 'function') continue;
      try { events[method] = (name: string, fn: unknown, ...rest: unknown[]) => original.call(events, name, wrap(name, fn), ...rest); } catch { /* read-only */ }
    }
    if (typeof events.off === 'function') {
      const off = events.off;
      try { events.off = (name: string, fn: object, ...rest: unknown[]) => off.call(events, name, (fn && wrapped.get(fn)) ?? fn, ...rest); } catch { /* read-only */ }
    }
  }

  // Timers. Only where the game's globals really live on globalThis (not in a test sandbox).
  if (g.Events) for (const name of ['setTimeout', 'setInterval']) {
    const original = g[name];
    if (typeof original !== 'function') continue;
    try {
      g[name] = (fn: unknown, ...rest: unknown[]) => original(typeof fn === 'function'
        ? (...a: unknown[]) => { try { return (fn as (...x: unknown[]) => unknown)(...a); } catch (e) { fromThrown(e, name); throw e; } }
        : fn, ...rest);
    } catch { /* read-only */ }
  }

  return (input) => report(input);
}

declare const Events: Record<string, any> | undefined;
declare const console: Record<string, any> | undefined;
