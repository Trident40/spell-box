/**
 * Gathers work that turns up around the same moment and hands it over in chunks.
 *
 * A wage tick pays two hundred players in one loop, the minute save touches everyone at once.
 * Sent one by one that is hundreds of round trips (and, on MySQL, hundreds of commits). Through a
 * batcher it is a handful: everything added before the event loop moves on goes out together.
 *
 * `run` gets a chunk and answers per item: an Error for an item that failed, anything else for one
 * that went through. A throw from `run` fails the whole chunk.
 */
const soon: (fn: () => void) => void = typeof setImmediate === 'function' ? (fn) => { setImmediate(fn); } : (fn) => { setTimeout(fn, 0); };

interface Entry<T> { item: T; resolve: () => void; reject: (e: unknown) => void }

export interface BatchStats { batches: number; items: number; failed: number; slowestMs: number }

export class Batcher<T> {
  private queue: Entry<T>[] = [];
  private scheduled = false;
  private running = 0;
  private idle: (() => void)[] = [];
  readonly stats: BatchStats = { batches: 0, items: 0, failed: 0, slowestMs: 0 };

  constructor(
    private readonly run: (items: T[]) => Promise<(Error | unknown)[]>,
    private readonly options: { max: number; parallel: number },
  ) {}

  /** How many items wait to be written (not counting chunks already on their way). */
  get pending(): number { return this.queue.length; }

  add(item: T): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ item, resolve, reject });
      if (!this.scheduled) {
        this.scheduled = true;
        soon(() => { this.scheduled = false; this.drain(); });
      }
    });
  }

  /** Sends whatever is waiting now and resolves once every chunk in flight has landed. */
  flush(): Promise<void> {
    this.drain();
    if (!this.queue.length && this.running === 0) return Promise.resolve();
    return new Promise((r) => this.idle.push(r));
  }

  private drain(): void {
    while (this.queue.length && this.running < this.options.parallel) {
      const chunk = this.queue.splice(0, this.options.max);
      this.running++;
      const started = Date.now();
      this.run(chunk.map((e) => e.item)).then(
        (results) => chunk.forEach((e, i) => {
          const r = results[i];
          if (r instanceof Error) { this.stats.failed++; e.reject(r); } else e.resolve();
        }),
        (err) => { this.stats.failed += chunk.length; for (const e of chunk) e.reject(err); },
      ).finally(() => {
        this.running--;
        this.stats.batches++;
        this.stats.items += chunk.length;
        this.stats.slowestMs = Math.max(this.stats.slowestMs, Date.now() - started);
        if (this.queue.length) this.drain();
        else if (this.running === 0) for (const r of this.idle.splice(0)) r();
      });
    }
  }
}
