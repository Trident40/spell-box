import type { Host } from '../host.js';
import type { Logger } from './log.js';

/** Server console commands from any resource, through one listener. */
export class ConsoleCommands {
  private readonly handlers = new Map<string, (args: string[]) => void | Promise<void>>();

  constructor(host: Host, private readonly log: Logger) {
    host.onConsoleCommand((command, args) => {
      const handler = this.handlers.get(command.toLowerCase());
      if (!handler) return;
      Promise.resolve().then(() => handler(args)).catch((e) => this.log.error(`console command ${command} failed`, e));
    });
  }

  /** Runs a Spell-Box console command from a line ("sbaccount info 3"). False when no resource registered it. */
  run(line: string): boolean {
    const [command, ...args] = line.trim().split(/\s+/);
    const handler = command ? this.handlers.get(command.toLowerCase()) : undefined;
    if (!handler) return false;
    Promise.resolve().then(() => handler(args)).catch((e) => this.log.error(`console command ${command} failed`, e));
    return true;
  }

  /** The commands resources registered, sorted. */
  list(): string[] { return [...this.handlers.keys()].sort(); }

  register(command: string, handler: (args: string[]) => void | Promise<void>): void {
    this.handlers.set(command.toLowerCase(), handler);
  }
}
