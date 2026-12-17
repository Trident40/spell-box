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
export class Callbacks {
  private readonly handlers = new Map<string, Registered>();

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
    const reply = (body: { ok: true; result: unknown } | { ok: false; error: string }) => hp.emit('spellbox:cbr', { id: req.id, ...body });

    const entry = this.handlers.get(req.name);
    if (!entry) return reply({ ok: false, error: 'unknown callback' });
    if (!this.limiter.take(`${hp.id}:${req.name}`, entry.perSecond)) return reply({ ok: false, error: 'slow down' });

    try {
      if (entry.preLogin) return reply({ ok: true, result: await entry.preLogin(hp.id, req.input) });
      const player = this.getPlayer(hp.id);
      if (!player) return reply({ ok: false, error: 'no character loaded' });
      const input = entry.validate ? entry.validate(req.input) : req.input;
      reply({ ok: true, result: await entry.handler(player, input) });
    } catch (e) {
      this.reportError(e, hp.id, `callback ${req.name}`);
      this.log.warn(`callback ${req.name} from ${hp.accountId} failed: ${(e as Error).message}`);
      reply({ ok: false, error: 'request rejected' });
    }
  }
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return undefined; }
}
