import type { LogLine } from '@spellbox/sdk';

/**
 * The last few hundred lines every Spell-Box logger printed, for staff tools (sb-admin's live
 * console). Only what goes through Spell-Box loggers lands here; the game's own output doesn't.
 */
export class LogFeed {
  private readonly lines: LogLine[] = [];
  private readonly listeners = new Set<(line: LogLine) => void>();

  constructor(private readonly size = 500, private readonly clock: () => number = Date.now) {}

  push(text: string): void {
    const m = /^\[[^\]]+\] (DEBUG|INFO|WARN|ERROR) /.exec(text);
    const level = (m?.[1]?.toLowerCase() ?? 'info') as LogLine['level'];
    const line: LogLine = { at: new Date(this.clock()).toISOString(), level, text: text.length > 4000 ? `${text.slice(0, 4000)}...` : text };
    this.lines.push(line);
    if (this.lines.length > this.size) this.lines.splice(0, this.lines.length - this.size);
    for (const fn of this.listeners) { try { fn({ ...line }); } catch { /* a listener never breaks logging */ } }
  }

  recent(limit = 200): LogLine[] {
    return this.lines.slice(-Math.max(1, Math.min(limit, this.size))).map((l) => ({ ...l }));
  }

  on(fn: (line: LogLine) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}
