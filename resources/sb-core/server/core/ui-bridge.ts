import type { Host } from '../host.js';

/**
 * Lets server code open UI on a player's screen and wait for the answer:
 *   const pick = await player.ui.menu('Ollivanders', [{ label: 'Holly wand', value: 'holly' }]);
 * Answers are matched to the request id and the player who was asked; anything else is ignored.
 */
export class UiBridge {
  private nextId = 1;
  private readonly waiting = new Map<number, { source: number; kind: string; resolve: (v: unknown) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly host: Host) {
    host.onClient('spellbox:uiResult', (hp, payload) => {
      const msg = (typeof payload === 'string' ? safe(payload) : payload) as { id?: unknown; value?: unknown } | undefined;
      if (!msg || typeof msg.id !== 'number') return;
      const w = this.waiting.get(msg.id);
      if (!w || w.source !== hp.id) return;
      this.finish(msg.id, sanitize(w.kind, msg.value));
    });
  }

  ask(source: number, kind: 'menu' | 'input' | 'progress', payload: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const player = this.host.getPlayer(source);
    const fallback = kind === 'progress' ? false : null;
    if (!player) return Promise.resolve(fallback);
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish(id, fallback), timeoutMs);
      this.waiting.set(id, { source, kind, resolve, timer });
      player.emit('spellbox:push', { event: 'ui', payload: { id, kind, ...payload } });
    });
  }

  /** Resolve everything a player was asked when they leave. */
  dropPlayer(source: number): void {
    for (const [id, w] of this.waiting) if (w.source === source) this.finish(id, w.kind === 'progress' ? false : null);
  }

  private finish(id: number, value: unknown) {
    const w = this.waiting.get(id);
    if (!w) return;
    this.waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve(value);
  }
}

function sanitize(kind: string, v: unknown): unknown {
  if (kind === 'progress') return v === true;
  if (typeof v !== 'string') return null;
  return v.slice(0, 256);
}

function safe(s: string): unknown { try { return JSON.parse(s); } catch { return undefined; } }
