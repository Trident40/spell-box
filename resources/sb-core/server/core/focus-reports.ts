import { cleanFocusReport, describeFocus } from '@spellbox/sdk';
import type { Host } from '../host.js';
import type { ConsoleCommands } from '../kernel/console.js';
import type { Logger } from '../kernel/log.js';
import type { RateLimiter } from '../kernel/ratelimit.js';

/**
 * "My cursor is stuck" in plain words, on the server console. A client tells us on its own when
 * something still holds its mouse or keyboard after a character loaded; `sbcheck` asks any client
 * (or all of them) right now, which works even when the player can't open chat.
 */
export function registerFocusReports(host: Host, consoleCmds: ConsoleCommands, limiter: RateLimiter, log: Logger,
  who: { session(source: number): number | undefined; resolve(target: string): number | undefined }): void {
  host.onClient('spellbox:focus', (hp, payload) => {
    if (!limiter.take(`${hp.id}:focus`, 0.5, 3)) return;
    let msg: { requested?: unknown; report?: unknown } | undefined;
    try { msg = (typeof payload === 'string' ? JSON.parse(payload) : payload) as typeof msg; } catch { return; }
    const report = cleanFocusReport(msg?.report);
    if (!report) return;
    const name = `[${who.session(hp.id) ?? `#${hp.id}`}] ${hp.nickname}`;
    const say = msg?.requested === true ? (l: string) => log.info(l) : (l: string) => log.warn(l);
    say(`${name} ${msg?.requested === true ? 'input check' : 'has something holding their input'}:`);
    for (const line of describeFocus(report)) say(`  ${line}`);
  });

  consoleCmds.register('sbcheck', (args) => {
    const targets = args[0]
      ? [who.resolve(args[0]) ?? Number(args[0])].map((s) => host.getPlayer(s)).filter((p) => !!p)
      : host.getPlayers();
    if (!targets.length) { log.info(args[0] ? `sbcheck: nobody online matches "${args[0]}"` : 'sbcheck: nobody is online'); return; }
    for (const p of targets) p!.emit('spellbox:push', { event: 'sbcheck', payload: {} });
    log.info(`sbcheck: asked ${targets.length} player(s); their answers follow`);
  });
}
