import type { SpellBoxEvents, Unsubscribe } from '@spellbox/sdk';
import type { Logger } from './log.js';

type Handler = (...args: any[]) => void;

/** Typed in-process event bus. A throwing listener is logged and never breaks the others. */
export class Bus {
  private readonly listeners = new Map<string, Set<Handler>>();
  /** Set by sb-core once the error reporter is up. A listener's first argument, if it's a player, says who sees the error. */
  reportError: (e: unknown, source: number | undefined, context: string) => void = () => {};
  constructor(private readonly log: Logger) {}

  on<K extends keyof SpellBoxEvents>(event: K, handler: (...args: SpellBoxEvents[K]) => void): Unsubscribe;
  on(event: string, handler: Handler): Unsubscribe;
  on(event: string, handler: Handler): Unsubscribe {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(handler as Handler);
    return () => { set!.delete(handler as Handler); };
  }

  emit<K extends keyof SpellBoxEvents>(event: K, ...args: SpellBoxEvents[K]): void;
  emit(event: string, ...args: unknown[]): void;
  emit(event: string, ...args: unknown[]): void {
    const first = args[0] as { source?: unknown } | undefined;
    const source = first && typeof first === 'object' && typeof first.source === 'number' ? first.source : undefined;
    const fail = (e: unknown) => {
      this.reportError(e, source, `listener for ${event}`);
      this.log.error(`listener for ${event} failed`, e);
    };
    for (const h of this.listeners.get(event) ?? []) {
      try {
        const r = h(...args) as unknown;
        if (r instanceof Promise) r.catch(fail);
      } catch (e) {
        fail(e);
      }
    }
  }
}
