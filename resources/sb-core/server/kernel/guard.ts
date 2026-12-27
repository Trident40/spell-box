import type { Logger } from './log.js';

/*
 * Checks on what other resources hand the core. A wrong call used to fail quietly (a listener
 * that never fires, a payment that returns false) or deep inside the core with a message about
 * the core's own code. These say which call it was, what it got and what it wanted.
 */

const show = (v: unknown): string => {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'string') return v.length > 40 ? `"${v.slice(0, 40)}..."` : `"${v}"`;
  if (typeof v === 'function') return 'a function';
  if (Array.isArray(v)) return 'an array';
  if (typeof v === 'object') return 'an object';
  return String(v);
};

/** An error that names the call: `sb.callbacks.register("shop:buy", handler): handler must be a function, got undefined`. */
export function badCall(call: string, problem: string): TypeError {
  return new TypeError(`${call}: ${problem}`);
}

export const need = {
  fn(call: string, name: string, v: unknown): void {
    if (typeof v !== 'function') throw badCall(call, `${name} must be a function, got ${show(v)}`);
  },
  text(call: string, name: string, v: unknown, max = 128): void {
    if (typeof v !== 'string' || !v.trim()) throw badCall(call, `${name} must be a non-empty string, got ${show(v)}`);
    if (v.length > max) throw badCall(call, `${name} is too long (${v.length} characters, at most ${max})`);
  },
  object(call: string, name: string, v: unknown): void {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw badCall(call, `${name} must be an object, got ${show(v)}`);
  },
  positive(call: string, name: string, v: unknown): void {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw badCall(call, `${name} must be a number above 0, got ${show(v)}`);
  },
};

/**
 * Says something once. For calls that are wrong but harmless to answer (false, undefined): the
 * resource keeps running, and its author sees why nothing happened without the console filling up.
 */
export class Hints {
  private readonly said = new Set<string>();
  constructor(private readonly log: Logger, private readonly max = 300) {}

  once(message: string): void {
    if (this.said.has(message) || this.said.size >= this.max) return;
    this.said.add(message);
    this.log.warn(message);
  }
}

export { show as showValue };
