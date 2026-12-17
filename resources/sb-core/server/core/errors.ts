import {
  cleanErrorInput, errorFrom, errorKey, errorRef, resourceFromStack, scrubError,
  type ErrorEntry, type ErrorInput, type ErrorSetup,
} from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';
import type { Host, HostPlayer } from '../host.js';
import type { ConsoleCommands } from '../kernel/console.js';
import type { RateLimiter } from '../kernel/ratelimit.js';

/*
 * The server half of the red error box. Errors from server scripts (commands, callbacks, event
 * listeners, anything logged as an error) and from players' clients all come through here:
 *  - each gets a reference (S-XXXXXX / C-XXXXXX) and one line in the server console
 *  - repeats of the same error are counted, not printed again and again
 *  - the player it happened to sees it top-left; with no player, online staff do
 *  - players who aren't staff never see server internals: they get the reference and a plain
 *    message, the full error stays in the console under the same reference
 */

export interface ErrorWho {
  session(source: number): number | undefined;
  spellboxId(source: number): string | null;
  citizenId(source: number): string | null;
  isStaff(player: HostPlayer): boolean;
  /** Text in this player's language. */
  t?(source: number, key: string): string;
}

interface Logged { entry: ErrorEntry; printedAt: number; quiet: number }

const WINDOW_MS = 60_000;

export class ErrorReporter {
  private readonly recentList: ErrorEntry[] = [];
  private readonly byKey = new Map<string, Logged>();
  private readonly seen = new WeakSet<object>();
  private readonly cfg: CoreConfig['errors'];
  private busy = false;

  constructor(
    private readonly host: Host,
    config: CoreConfig,
    private readonly limiter: RateLimiter,
    private readonly print: (line: string) => void,
    private readonly who: ErrorWho,
    private readonly version: string,
    private readonly now: () => number = Date.now,
  ) {
    this.cfg = config.errors;

    host.onClient('spellbox:errors:hello', (hp) => {
      if (!this.limiter.take(`${hp.id}:errors:hello`, 1, 5)) return;
      hp.emit('spellbox:push', { event: 'errors:setup', payload: this.setupFor(hp) });
    });

    host.onClient('spellbox:error', (hp, payload) => {
      if (!this.cfg.enabled || !this.limiter.take(`${hp.id}:errors`, 2, 10)) return;
      let raw: unknown = payload;
      if (typeof payload === 'string') { try { raw = JSON.parse(payload); } catch { return; } }
      const input = cleanErrorInput(raw);
      if (!input) return;
      const count = typeof (raw as { count?: unknown }).count === 'number' ? Math.min(Math.max(1, Math.floor((raw as { count: number }).count)), 100_000) : 1;
      this.fromClient(hp, input, count);
    });
  }

  /** Everything a client needs to draw (or not draw) its red boxes and fill in its copy text. */
  setupFor(hp: HostPlayer): ErrorSetup {
    const staff = this.safeStaff(hp);
    return {
      show: this.cfg.enabled && (this.cfg.show === 'everyone' || (this.cfg.show === 'staff' && staff)),
      staff,
      version: this.version,
      hostVersion: this.host.hostVersion,
      session: this.who.session(hp.id) ?? null,
      spellboxId: this.who.spellboxId(hp.id),
      citizenId: this.who.citizenId(hp.id),
      fadeSeconds: this.cfg.fadeSeconds,
      maxOnScreen: this.cfg.maxOnScreen,
    };
  }

  /** A server-side error. Returns its reference. */
  report(error: unknown, options: { source?: number; resource?: string; context?: string } = {}): string {
    if (error && typeof error === 'object') {
      if (this.seen.has(error)) return '';
      this.seen.add(error);
    }
    if (this.busy) return '';
    this.busy = true;
    try {
      const { message, stack } = errorFrom(error);
      const resource = (options.resource && options.resource !== 'unknown' ? options.resource : undefined) ?? resourceFromStack(stack, 'sb-core');
      const entry = this.remember({ side: 'server', resource, message, stack, context: options.context ?? '' }, 1, 'S');
      if (!this.cfg.enabled) return entry.ref;
      const target = options.source !== undefined ? this.host.getPlayer(options.source) : undefined;
      if (target) this.send(target, entry);
      else if (this.cfg.serverErrorsToStaff) for (const p of this.host.getPlayers()) if (this.safeStaff(p)) this.send(p, entry);
      return entry.ref;
    } finally {
      this.busy = false;
    }
  }

  /** Something logged with log.error(msg, err?). Already-reported errors are skipped. */
  logged(scope: string, msg: string, rest: unknown[]): void {
    const err = rest.find((r) => r instanceof Error || (r && typeof r === 'object' && typeof (r as Error).message === 'string'));
    if (err && this.seen.has(err as object)) return;
    // sb-core logs on behalf of others too (timers, listeners): then the stack says whose code it was.
    const root = scope.split(':')[0] ?? scope;
    const opts = root === 'sb-core' ? {} : { resource: root };
    if (err) this.report(err, { ...opts, context: msg });
    else this.report(new Error([msg, ...rest.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))].join(' ')), opts);
  }

  recent(limit = 20): ErrorEntry[] {
    return this.recentList.slice(0, Math.min(Math.max(1, limit), 100)).map((e) => ({ ...e }));
  }

  registerConsole(consoleCmds: ConsoleCommands): void {
    consoleCmds.register('sberrors', (args) => {
      const ref = args[0]?.toUpperCase();
      if (ref) {
        const e = this.recentList.find((x) => x.ref === ref);
        if (!e) { this.print(`[sb-core:errors] no recent error ${ref} (only the last 100 are kept)`); return; }
        this.print(`[sb-core:errors] ${e.ref} ${e.side} ${e.resource}${e.context ? ` (${e.context})` : ''}, seen ${e.count}x: ${e.message}`);
        if (e.stack) for (const l of e.stack.split('\n')) this.print(`    ${l.trim()}`);
        return;
      }
      if (!this.recentList.length) { this.print('[sb-core:errors] no errors since the server started'); return; }
      this.print(`[sb-core:errors] last ${Math.min(15, this.recentList.length)} errors (sberrors <ref> for one in full):`);
      for (const e of this.recentList.slice(0, 15)) {
        this.print(`  ${e.ref} ${new Date(e.last).toISOString().slice(11, 19)} ${e.side.padEnd(6)} ${e.resource}: ${e.message.slice(0, 120)}${e.count > 1 ? ` (x${e.count})` : ''}`);
      }
    });
  }

  /* ---------------- inside ---------------- */

  private fromClient(hp: HostPlayer, input: ErrorInput, count: number) {
    const who = `[${this.who.session(hp.id) ?? `#${hp.id}`}] ${hp.nickname}`;
    if (!this.cfg.logClientErrors) return;
    this.remember({
      side: input.side ?? 'client', resource: input.resource ?? 'unknown', message: input.message, stack: input.stack ?? '', context: input.context ?? '',
    }, count, 'C', input.ref, who);
  }

  private remember(e: Omit<ErrorEntry, 'key' | 'ref' | 'count' | 'first' | 'last'>, count: number, prefix: 'C' | 'S', ref?: string, who?: string): ErrorEntry {
    const now = this.now();
    const key = errorKey(e.side, e.resource, e.message, e.stack) + (who ?? '');
    const known = this.byKey.get(key);
    if (known && now - known.printedAt < WINDOW_MS) {
      // A repeat: count it, say so later instead of printing the same error again.
      known.entry.count += count;
      known.entry.last = now;
      known.quiet += count;
      return known.entry;
    }
    const entry: ErrorEntry = {
      ...e, key: key.slice(0, 40), ref: ref ?? known?.entry.ref ?? errorRef(prefix), count: (known?.entry.count ?? 0) + count, first: known?.entry.first ?? now, last: now,
    };
    const again = known?.quiet ? ` (and ${known.quiet} more time${known.quiet === 1 ? '' : 's'} in the last minute)` : '';
    this.byKey.set(key, { entry, printedAt: now, quiet: 0 });
    if (this.byKey.size > 500) this.byKey.delete(this.byKey.keys().next().value!);
    const i = this.recentList.findIndex((x) => x.ref === entry.ref);
    if (i >= 0) this.recentList.splice(i, 1);
    this.recentList.unshift(entry);
    if (this.recentList.length > 100) this.recentList.pop();

    const where = `${e.side === 'server' ? '' : `${who ?? 'a player'} `}${e.side} ${e.resource}${e.context ? ` (${e.context})` : ''}`;
    this.print(`[sb-core:errors] ERROR ${entry.ref} ${where}: ${e.message}${again}`);
    if (e.stack) for (const l of e.stack.split('\n').slice(0, 12)) this.print(`    ${l.trim()}`);
    return entry;
  }

  private send(p: HostPlayer, entry: ErrorEntry) {
    if (!this.limiter.take(`${p.id}:errors:push`, 4, 12)) return;
    const setup = this.setupFor(p);
    if (!setup.show) return;
    const full = setup.staff || this.cfg.serverDetail === 'everyone';
    const shown: ErrorEntry = full
      ? { ...entry, message: scrubError(entry.message), stack: scrubError(entry.stack), context: scrubError(entry.context) }
      : { ...entry, message: this.who.t?.(p.id, 'core.errors.serverError') ?? 'Something went wrong on the server. Give the server owner this report.', stack: '', context: entry.context.startsWith('/') ? entry.context : '' };
    p.emit('spellbox:push', { event: 'error', payload: shown });
  }

  private safeStaff(p: HostPlayer): boolean {
    try { return this.who.isStaff(p); } catch { return false; }
  }
}
