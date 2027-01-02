/**
 * One place that asks the game for another resource's exports, and remembers the answer.
 *
 * `Imports.get` copies the other resource's exports across every time it's called, and the server
 * writes a debug line for each copy. Spell-Box resources ask for each other's APIs all the time
 * (every time the eye looks at something, every timer tick), so without this the console fills
 * with "Imported 1 exports from ..." lines. The copy is kept until that resource starts or stops.
 */
declare const Imports: { get(resourceName: string): Record<string, unknown> | undefined } | undefined;
declare const Events: { on(name: string, handler: (...args: any[]) => void): void } | undefined;

/** How long a "not there" answer is trusted. A resource can publish its exports a moment after it starts. */
const MISS_MS = 1000;
/** Without start/stop events to go on, how long a found export is trusted. */
const UNWATCHED_MS = 5000;

let source: unknown;
let watched = false;
const found = new Map<string, { exports: Record<string, unknown>; at: number }>();
const missed = new Map<string, number>();

function forget(resource: unknown): void {
  const name = String(resource);
  found.delete(name);
  for (const key of missed.keys()) if (key.startsWith(`${name}\n`)) missed.delete(key);
}

function watch(): void {
  watched = false;
  try {
    if (typeof Events === 'undefined' || typeof Events?.on !== 'function') return;
    Events.on('resourceStart', forget);
    Events.on('resourceStop', forget);
    watched = true;
  } catch { /* no events here: found exports are re-read every few seconds instead */ }
}

/**
 * Another resource's export, or undefined when that resource isn't running (or doesn't export it).
 * Remembered until the resource starts or stops. Pass `fresh` to ask the game again right now.
 */
export function getExport<T = unknown>(resource: string, name: string, fresh = false): T | undefined {
  if (typeof Imports === 'undefined' || !Imports) return undefined;
  if (Imports !== source) { source = Imports; found.clear(); missed.clear(); watch(); }
  const now = Date.now();
  const miss = `${resource}\n${name}`;
  if (!fresh) {
    const hit = found.get(resource);
    if (hit && (watched || now - hit.at < UNWATCHED_MS)) {
      const value = hit.exports[name];
      if (value !== undefined && value !== null) return value as T;
    }
    const at = missed.get(miss);
    if (at !== undefined && now - at < MISS_MS) return undefined;
  }
  let exports: Record<string, unknown> | undefined;
  try { exports = Imports.get(resource); } catch { exports = undefined; }
  const value = exports?.[name];
  if (exports && value !== undefined && value !== null) {
    found.set(resource, { exports, at: now });
    missed.delete(miss);
    return value as T;
  }
  found.delete(resource);
  missed.set(miss, now);
  return undefined;
}

/** Forgets what's remembered about a resource's exports (or everything), so the next ask is fresh. */
export function forgetExports(resource?: string): void {
  if (resource === undefined) { found.clear(); missed.clear(); } else forget(resource);
}
