import type { SpellBoxEvents, Unsubscribe } from '@spellbox/sdk';
import type { Logger } from './log.js';

type Handler = (...args: any[]) => void;

/** Failures in a row before a listener that outlived its resource is let go. */
const DEAD_AFTER = 5;

interface Entry { handler: Handler; epoch: number; failures: number }

/**
 * Typed in-process event bus. A throwing listener is logged and never breaks the others.
 *
 * Listeners belong to the resource that added them, but the bus can't see which one that was. So
 * when a resource is stopped or restarted without sb-core, its listeners stay behind and fail on
 * every event. Those are spotted the only safe way there is: a listener added before some resource
 * stopped, failing every single time since, is dropped after a few goes (and the console says so).
 * A listener that merely has a bug keeps running: without a resource stopping, nothing is dropped.
 */
export class Bus {
  private readonly listeners = new Map<string, Set<Entry>>();
  /** Counts resources stopping. A listener remembers the count from when it was added. */
  private epoch = 0;
  /** Set by sb-core once the error reporter is up. A listener's first argument, if it's a player, says who sees the error. */
  reportError: (e: unknown, source: number | undefined, context: string) => void = () => {};
  constructor(private readonly log: Logger) {}

  /** Another resource stopped: listeners it added may be dead from here on. */
  resourceStopped(): void { this.epoch++; }

  /** Listeners held right now, over all events. */
  get size(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }

  on<K extends keyof SpellBoxEvents>(event: K, handler: (...args: SpellBoxEvents[K]) => void): Unsubscribe;
  on(event: string, handler: Handler): Unsubscribe;
  on(event: string, handler: Handler): Unsubscribe {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    const entry: Entry = { handler: handler as Handler, epoch: this.epoch, failures: 0 };
    set.add(entry);
    return () => { set!.delete(entry); if (!set!.size && this.listeners.get(event) === set) this.listeners.delete(event); };
  }

  emit<K extends keyof SpellBoxEvents>(event: K, ...args: SpellBoxEvents[K]): void;
  emit(event: string, ...args: unknown[]): void;
  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    const first = args[0] as { source?: unknown } | undefined;
    const source = first && typeof first === 'object' && typeof first.source === 'number' ? first.source : undefined;
    for (const entry of [...set]) {
      const fail = (e: unknown) => {
        entry.failures++;
        // The game says so itself when the listener's resource is gone: drop it now, quietly.
        if (/resource that has stopped/i.test(String((e as Error)?.message ?? e))) {
          set.delete(entry);
          this.log.info(`dropped a listener for ${event} left behind by a resource that was stopped or restarted`);
          return;
        }
        if (entry.epoch < this.epoch && entry.failures >= DEAD_AFTER) {
          set.delete(entry);
          this.log.warn(`dropped a listener for ${event}: it failed ${entry.failures} times in a row since a resource stopped (${(e as Error)?.message ?? e}). `
            + 'Its resource was stopped or restarted without sb-core; the restarted resource has added its own again.');
          return;
        }
        this.reportError(e, source, `listener for ${event}`);
        this.log.error(`listener for ${event} failed`, e);
      };
      try {
        const r = entry.handler(...args) as unknown;
        if (r instanceof Promise) r.then(() => { entry.failures = 0; }, fail);
        else entry.failures = 0;
      } catch (e) {
        fail(e);
      }
    }
  }
}
