import {
  errorKey, errorRef, formatErrorReport, scrubError,
  type ErrorEntry, type ErrorInput, type ErrorSetup,
} from '@spellbox/sdk';

/*
 * The player's side of the red error box. Keeps the error log (newest first), decides which
 * errors sit on screen as red boxes and for how long, counts repeats instead of stacking them, and
 * passes this client's own errors to the server console without flooding it.
 * It draws nothing itself: `draw` hands the state to sb-core's error page.
 */

export interface ErrorViewState {
  show: boolean;
  open: boolean;
  /** Errors on screen as red boxes, newest first. */
  toasts: ErrorEntry[];
  /** The whole log, newest first (only filled while it's open). */
  list: ErrorEntry[];
  total: number;
  /** The key that opens the log, as the player sees it ("F10"). */
  key: string;
  staff: boolean;
  fadeSeconds: number;
}

export interface ErrorCenterDeps {
  now(): number;
  later(fn: () => void, ms: number): void;
  /** Events.emitServer('spellbox:error', ...) */
  toServer(report: ErrorInput & { count: number }): void;
  draw(state: ErrorViewState): void;
  /** Game.setClipboard. False when it couldn't. */
  clipboard(text: string): boolean;
  keyLabel(): string;
  random?: () => number;
  /** The log closed by itself (the server switched errors off while it was open): give input back. */
  closed?(): void;
}

const MAX_LOG = 50;
/** One copy of the same error to the server per this long; repeats ride along as a count. */
const RESEND_MS = 30_000;
/** Reports to the server per minute, all errors together. */
const PER_MINUTE = 20;

export function createErrorCenter(deps: ErrorCenterDeps) {
  const log: ErrorEntry[] = [];
  const toasts = new Map<string, number>(); // key -> fades at (ms), Infinity = until the log opens
  let setup: ErrorSetup | undefined;
  let open = false;
  const sent = new Map<string, { at: number; unsent: number; waiting: boolean }>();
  let minuteStart = 0;
  let minuteCount = 0;

  const show = () => setup?.show === true;
  const fade = () => setup?.fadeSeconds ?? 12;
  const max = () => setup?.maxOnScreen ?? 3;

  const state = (): ErrorViewState => ({
    show: show(),
    open,
    toasts: [...toasts.keys()].reverse().map((k) => log.find((e) => e.key === k)).filter((e): e is ErrorEntry => !!e),
    list: open ? log.slice() : [],
    total: log.length,
    key: deps.keyLabel(),
    staff: setup?.staff === true,
    fadeSeconds: fade(),
  });
  const redraw = () => deps.draw(state());

  // One timer for the next box due to fade, not one per report: an error thrown every frame
  // would otherwise leave thousands of timers queued behind it.
  let sweepAt = Infinity;
  const plan = () => {
    let next = Infinity;
    for (const at of toasts.values()) if (at < next) next = at;
    if (next === Infinity || next >= sweepAt) return;
    sweepAt = next;
    deps.later(sweep, Math.max(0, next - deps.now()) + 50);
  };
  function sweep() {
    sweepAt = Infinity;
    const now = deps.now();
    let changed = false;
    for (const [k, at] of toasts) if (at <= now) { toasts.delete(k); changed = true; }
    plan();
    if (changed) redraw();
  }

  const toast = (key: string) => {
    if (!show() || open) return;
    // The map runs oldest to newest; past the limit the oldest box goes (it's still in the log).
    toasts.delete(key);
    const seconds = fade();
    toasts.set(key, seconds > 0 ? deps.now() + seconds * 1000 : Infinity);
    while (toasts.size > max()) toasts.delete(toasts.keys().next().value!);
    plan();
  };

  const add = (e: ErrorEntry): ErrorEntry => {
    const i = log.findIndex((x) => x.key === e.key);
    if (i >= 0) log.splice(i, 1);
    log.unshift(e);
    if (log.length > MAX_LOG) {
      const gone = log.pop()!;
      toasts.delete(gone.key);
    }
    return e;
  };

  const forward = (e: ErrorEntry) => {
    const now = deps.now();
    let s = sent.get(e.key);
    if (!s) {
      // Errors with ever-changing text (an id in the message) each get an entry; old quiet ones go.
      if (sent.size >= 200) for (const [k, v] of sent) if (!v.waiting && v.unsent === 0 && now - v.at >= RESEND_MS) sent.delete(k);
      sent.set(e.key, (s = { at: 0, unsent: 0, waiting: false }));
    }
    s.unsent++;
    const go = () => {
      const t = deps.now();
      if (t - minuteStart >= 60_000) { minuteStart = t; minuteCount = 0; }
      if (minuteCount >= PER_MINUTE) return; // over budget: these stay in the player's log only
      minuteCount++;
      const entry = log.find((x) => x.key === e.key) ?? e;
      deps.toServer({ ref: entry.ref, side: entry.side, resource: entry.resource, message: entry.message, stack: entry.stack, context: entry.context, count: s!.unsent });
      s!.unsent = 0;
      s!.at = t;
    };
    if (now - s.at >= RESEND_MS) { go(); return; }
    if (s.waiting) return;
    s.waiting = true;
    deps.later(() => { s!.waiting = false; if (s!.unsent > 0) go(); }, RESEND_MS - (now - s.at));
  };

  return {
    /** An error from a script or page on this client. */
    report(input: ErrorInput): void {
      const side = input.side ?? 'client';
      const resource = input.resource ?? 'unknown';
      const message = scrubError(String(input.message ?? 'Error')).slice(0, 500);
      const stack = scrubError(String(input.stack ?? '')).slice(0, 4000);
      const key = `c${errorKey(side, resource, message, stack)}`;
      const now = deps.now();
      const known = log.find((e) => e.key === key);
      const entry = known
        ? add({ ...known, count: known.count + 1, last: now })
        : add({ key, ref: input.ref ?? errorRef('C', deps.random), side, resource, message, stack, context: String(input.context ?? '').slice(0, 120), count: 1, first: now, last: now });
      forward(entry);
      toast(entry.key);
      redraw();
    },

    /** An error the server sent (a server script failing for this player, or for staff). */
    fromServer(raw: unknown): void {
      const e = raw as Partial<ErrorEntry> | undefined;
      if (!e || typeof e.message !== 'string' || typeof e.ref !== 'string') return;
      const key = `s${e.ref}`;
      const known = log.find((x) => x.key === key);
      const now = deps.now();
      add({
        key, ref: e.ref, side: 'server', resource: String(e.resource ?? 'server'), message: e.message, stack: String(e.stack ?? ''),
        context: String(e.context ?? ''), count: Math.max(Number(e.count) || 1, (known?.count ?? 0) + 1), first: known?.first ?? now, last: now,
      });
      toast(key);
      redraw();
    },

    setup(raw: unknown): void {
      const s = raw as ErrorSetup | undefined;
      if (!s || typeof s.show !== 'boolean') return;
      const first = !setup;
      setup = s;
      // Errors from before we knew (loading in) get their boxes now, if they're recent.
      if (first && s.show) for (const e of log.slice(0, max()).reverse()) if (deps.now() - e.last < 20_000) toast(e.key);
      let closedNow = false;
      if (!s.show) { toasts.clear(); if (open) { open = false; closedNow = true; } }
      redraw();
      // The log was open and holding the mouse: it can't be seen any more, so it must let go.
      if (closedNow) deps.closed?.();
    },

    /** Returns false when the log can't open for this player (switched off, or staff only). */
    open(): boolean {
      if (!show()) return false;
      open = true;
      toasts.clear(); // they're all in the log now
      redraw();
      return true;
    },
    close(): void {
      if (!open) return;
      open = false;
      redraw();
    },
    get isOpen() { return open; },

    copy(key: string): { ok: boolean; ref?: string } {
      const e = log.find((x) => x.key === key);
      if (!e) return { ok: false };
      return { ok: deps.clipboard(formatErrorReport(e, setup ?? {})), ref: e.ref };
    },
    copyAll(): { ok: boolean; count: number } {
      if (!log.length) return { ok: false, count: 0 };
      return { ok: deps.clipboard(log.map((e) => formatErrorReport(e, setup ?? {})).join('\n\n')), count: log.length };
    },
    clear(): void {
      log.length = 0;
      toasts.clear();
      redraw();
    },
    dismiss(key: string): void {
      if (toasts.delete(key)) redraw();
    },
    list: (): ErrorEntry[] => log.map((e) => ({ ...e })),
    setupNow: () => setup,
    redraw,
  };
}

export type ErrorCenter = ReturnType<typeof createErrorCenter>;
