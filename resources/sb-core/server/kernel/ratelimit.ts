interface Bucket { tokens: number; at: number; perSecond: number; burst: number }

/**
 * Token bucket per key. `take` returns false when the key is over its rate.
 *
 * Keys look like `<source>:<what>`, so buckets are kept per source: forgetting a player who left
 * touches only their own handful instead of scanning everyone's. A bucket that has refilled is the
 * same as no bucket at all, so `sweep` drops those and memory stays flat however many players come
 * and go.
 */
export class RateLimiter {
  private readonly groups = new Map<string, Map<string, Bucket>>();
  constructor(private readonly now: () => number = Date.now) {}

  take(key: string, perSecond: number, burst = perSecond): boolean {
    const t = this.now();
    const g = group(key);
    let buckets = this.groups.get(g);
    if (!buckets) this.groups.set(g, (buckets = new Map()));
    let b = buckets.get(key);
    if (!b) {
      b = { tokens: burst, at: t, perSecond, burst };
      buckets.set(key, b);
    } else {
      b.tokens = Math.min(burst, b.tokens + ((t - b.at) / 1000) * perSecond);
      b.at = t;
      b.perSecond = perSecond;
      b.burst = burst;
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  forget(prefix: string): void {
    const g = group(prefix);
    // "12:" (everything of source 12) or "12" alone: drop the whole group in one go.
    if (prefix === g || prefix === `${g}:`) { this.groups.delete(g); return; }
    const buckets = this.groups.get(g);
    if (!buckets) return;
    for (const k of buckets.keys()) if (k.startsWith(prefix)) buckets.delete(k);
    if (!buckets.size) this.groups.delete(g);
  }

  /** Drops buckets that have filled up again. Returns how many are left. */
  sweep(): number {
    const t = this.now();
    let left = 0;
    for (const [g, buckets] of this.groups) {
      for (const [k, b] of buckets) {
        if (b.tokens + ((t - b.at) / 1000) * b.perSecond >= b.burst) buckets.delete(k);
      }
      if (!buckets.size) this.groups.delete(g);
      else left += buckets.size;
    }
    return left;
  }

  /** Buckets held right now. */
  get size(): number {
    let n = 0;
    for (const buckets of this.groups.values()) n += buckets.size;
    return n;
  }
}

function group(key: string): string {
  const i = key.indexOf(':');
  return i === -1 ? key : key.slice(0, i);
}
