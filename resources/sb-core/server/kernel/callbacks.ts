import type { CallbackHandler } from '@spellbox/sdk';
import type { Host, HostPlayer } from '../host.js';
import type { Player } from '../core/player.js';
import type { Logger } from './log.js';
import type { RateLimiter } from './ratelimit.js';

interface Registered {
  handler: CallbackHandler<any, any>;
  validate?: (input: unknown) => unknown;
  perSecond: number;
  /** Callbacks used before a character is picked (character select) get the player's source. */
  preLogin?: (source: number, input: unknown) => unknown;
}

interface Request { id: number; name: string; input?: unknown }

/**
 * Client -> server request/response. Every request is rate limited per player and callback,
 * validated when a validator is given, and needs a loaded character unless registered pre-login.
 * Errors go back to the client as a plain message; details stay in the server log.
 */
const MAX_IN_FLIGHT = 24;

export class Callbacks {
  private readonly handlers = new Map<string, Registered>();
  /** Requests still being answered, per player. */
  private readonly inFlight = new Map<number, number>();

  constructor(
    host: Host,
    private readonly getPlayer: (source: number) => Player | undefined,
    private readonly limiter: RateLimiter,
    private readonly log: Logger,
    private readonly reportError: (e: unknown, source: number, context: string) => void = () => {},
  ) {
    host.onClient('spellbox:cb', (hp, payload) => { void this.dispatch(hp, payload); });
  }

  register<I, O>(name: string, handler: CallbackHandler<I, O>, options: { validate?: (input: unknown) => I; perSecond?: number } = {}): void {
    if (this.handlers.has(name)) this.log.warn(`callback ${name} registered twice; the newest wins`);
    this.handlers.set(name, { handler, validate: options.validate, perSecond: options.perSecond ?? 5 });
  }

  registerPreLogin(name: string, handler: (source: number, input: unknown) => unknown, perSecond = 2): void {
    if (this.handlers.has(name)) this.log.warn(`callback ${name} registered twice; the newest wins`);
    this.handlers.set(name, { handler: () => undefined, preLogin: handler, perSecond });
  }

  async dispatch(hp: HostPlayer, payload: unknown): Promise<void> {
    const req = (typeof payload === 'string' ? safeJson(payload) : payload) as Request | undefined;
    if (!req || typeof req.id !== 'number' || typeof req.name !== 'string') return;
    if (!Number.isSafeInteger(req.id) || req.name.length > 96) return;
    const reply = (body: { ok: true; result: unknown } | { ok: false; error: string }) => {
      // They may have left while the handler ran, or the result may not survive the trip: neither is worth an error.
      try { hp.emit('spellbox:cbr', { id: req.id, ...body }); } catch (e) {
        if (body.ok) this.log.debug(`could not send the answer of ${req.name} to ${hp.accountId}: ${(e as Error).message}`);
      }
    };

    const entry = this.handlers.get(req.name);
    if (!entry) return reply({ ok: false, error: 'unknown callback' });
    if (!this.limiter.take(`${hp.id}:${req.name}`, entry.perSecond)) return reply({ ok: false, error: 'slow down' });
    // One player can't keep more than a handful of slow requests running at once (a stuck database
    // would otherwise let a spamming client pile them up without end).
    const running = this.inFlight.get(hp.id) ?? 0;
    if (running >= MAX_IN_FLIGHT) return reply({ ok: false, error: 'slow down' });
    this.inFlight.set(hp.id, running + 1);

    try {
      await this.handle(hp, req, entry, reply);
    } finally {
      const left = (this.inFlight.get(hp.id) ?? 1) - 1;
      if (left > 0) this.inFlight.set(hp.id, left); else this.inFlight.delete(hp.id);
    }
  }

  private async handle(hp: HostPlayer, req: Request, entry: Registered, reply: (body: { ok: true; result: unknown } | { ok: false; error: string }) => void): Promise<void> {
    try {
      if (entry.preLogin) return reply({ ok: true, result: await entry.preLogin(hp.id, req.input) });
      const player = this.getPlayer(hp.id);
      if (!player) return reply({ ok: false, error: 'no character loaded' });
      let input = req.input;
      if (entry.validate) {
        try {
          input = entry.validate(req.input);
        } catch (e) {
          // Bad input is the client's doing, not a bug on the server: no error box, and a short line only.
          if (this.limiter.take(`${hp.id}:cb-invalid`, 0.2, 3)) this.log.warn(`callback ${req.name} from ${hp.accountId}: input refused (${firstLine(e)})`);
          return reply({ ok: false, error: 'request rejected' });
        }
      }
      reply({ ok: true, result: await entry.handler(player, input) });
    } catch (e) {
      this.reportError(e, hp.id, `callback ${req.name}`);
      this.log.warn(`callback ${req.name} from ${hp.accountId} failed: ${(e as Error).message}`);
      reply({ ok: false, error: 'request rejected' });
    }
  }
}

function firstLine(e: unknown): string {
  const issues = (e as { issues?: { path?: unknown[]; message?: string }[] })?.issues;
  if (Array.isArray(issues) && issues[0]) return `${issues[0].path?.join('.') || 'input'}: ${issues[0].message ?? 'invalid'}`;
  return String((e as Error)?.message ?? e).split('\n')[0]!.slice(0, 200);
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return undefined; }
}
