/**
 * How ArcaneMP hands values between resources, as far as we've seen on a real server:
 *
 * - Objects are COPIED, own enumerable properties only. Class methods and getters on the
 *   prototype don't make it (sb-school's migration once got a Kysely transaction with no
 *   `schema`), and changing the copy doesn't change the original.
 * - Functions cross as callable bridges: their arguments and results are copied the same way.
 * - A function may return a promise, but a promise INSIDE a copied value is refused with
 *   "Argument 0: Cannot copy value.saving: a promise cannot be copied" (a player once carried
 *   its save queue around).
 *
 * The test harness hands every resource sb-core's API through this, and Imports.get goes
 * through it too, so anything that only works inside one resource fails here first.
 */
const bridges = new WeakMap<object, unknown>();

export class CopyError extends Error {}

function copy(value: unknown, path: string, seen: Map<object, unknown>): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (typeof value === 'function') return bridge(value as (...args: unknown[]) => unknown);
  if (value instanceof Promise) throw new CopyError(`Cannot copy ${path}: a promise cannot be copied`);
  const done = seen.get(value);
  if (done) return done;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof Error) return Object.assign(new Error(value.message), { name: value.name });
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    value.forEach((v, i) => { out[i] = copy(v, `${path}[${i}]`, seen); });
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = copy((value as Record<string, unknown>)[key], `${path}.${key}`, seen);
  return out;
}

function bridge(fn: (...args: unknown[]) => unknown): unknown {
  const known = bridges.get(fn);
  if (known) return known;
  const wrapped = (...args: unknown[]) => {
    const copied = args.map((a, i) => {
      try { return copy(a, 'value', new Map()); } catch (e) { throw new CopyError(`Argument ${i}: ${(e as Error).message}`); }
    });
    return result(fn(...copied));
  };
  bridges.set(fn, wrapped);
  bridges.set(wrapped, wrapped);
  return wrapped;
}

/** A function's result: a promise is fine here (its value is copied when it settles). */
function result(value: unknown): unknown {
  if (value instanceof Promise) return value.then((v) => copy(v, 'value', new Map()));
  return copy(value, 'value', new Map());
}

export function acrossResources<T>(value: T): T {
  return result(value) as T;
}
