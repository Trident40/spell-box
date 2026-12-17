export type Level = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(msg: string, ...rest: unknown[]): void;
  info(msg: string, ...rest: unknown[]): void;
  warn(msg: string, ...rest: unknown[]): void;
  error(msg: string, ...rest: unknown[]): void;
  child(scope: string): Logger;
}

const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** Sees every error logged through any logger made with it (the error reporter listens here). */
export type ErrorTap = (scope: string, msg: string, rest: unknown[]) => void;

export function createLogger(scope = 'spellbox', min: Level = 'info', sink: (line: string) => void = console.log, tap?: { onError?: ErrorTap }): Logger {
  const out = (level: Level, msg: string, rest: unknown[]) => {
    if (level === 'error' && tap?.onError) { try { tap.onError(scope, msg, rest); } catch { /* never let the tap break logging */ } }
    if (ORDER[level] < ORDER[min]) return;
    const extra = rest.length ? ' ' + rest.map((r) => (r instanceof Error ? r.stack ?? r.message : typeof r === 'string' ? r : JSON.stringify(r))).join(' ') : '';
    sink(`[${scope}] ${level.toUpperCase()} ${msg}${extra}`);
  };
  return {
    debug: (m, ...r) => out('debug', m, r),
    info: (m, ...r) => out('info', m, r),
    warn: (m, ...r) => out('warn', m, r),
    error: (m, ...r) => out('error', m, r),
    child: (s) => createLogger(`${scope}:${s}`, min, sink, tap),
  };
}
