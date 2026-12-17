import type { Host } from '../host.js';
import type { Player } from '../core/player.js';
import type { Logger } from './log.js';
import type { Permissions } from './permissions.js';
import type { CommandOptions } from '@spellbox/sdk';

type Handler = (player: Player | undefined, args: string[], source: number) => void | Promise<void>;

/** Slash commands from chat, with permission and life-stage checks in one place. */
export class Commands {
  private readonly commands = new Map<string, { options: CommandOptions; handler: Handler }>();

  constructor(
    private readonly host: Host,
    private readonly getPlayer: (source: number) => Player | undefined,
    private readonly perms: Permissions,
    private readonly log: Logger,
    /** Shows the error to the player who ran the command (the red box). */
    private readonly reportError: (e: unknown, source: number, context: string) => void = () => {},
    /** Text in a player's language; undefined when the key doesn't exist (a help line written as plain text). */
    private readonly text: (source: number, key: string) => string | undefined = () => undefined,
  ) {
    host.onChatCommand((hp, command, args) => { void this.run(hp.id, command, args); });
  }

  register(name: string, options: CommandOptions, handler: Handler): void {
    if (this.commands.has(name.toLowerCase())) this.log.warn(`/${name} registered twice; the newest wins`);
    this.commands.set(name.toLowerCase(), { options, handler });
  }

  list(source: number): { name: string; help: string }[] {
    const hp = this.host.getPlayer(source);
    return [...this.commands.entries()]
      .filter(([, c]) => !c.options.permission || (hp && this.perms.has(hp.accountId, c.options.permission)))
      .map(([name, c]) => ({ name, help: this.text(source, c.options.help) ?? c.options.help }));
  }

  async run(source: number, command: string, args: string[]): Promise<boolean> {
    const entry = this.commands.get(command.toLowerCase());
    if (!entry) return false;
    const hp = this.host.getPlayer(source);
    if (!hp) return true;
    const { options, handler } = entry;
    const player = this.getPlayer(source);
    const say = (key: string) => hp.sendChat(this.text(source, `core.commands.${key}`) ?? key);
    if (options.permission && !this.perms.has(hp.accountId, options.permission)) { say('noPermission'); return true; }
    if (!options.preLogin && !options.permission && !player) { say('pickCharacter'); return true; }
    if (options.studentsOnly && player?.data.stage !== 'student') { say('studentsOnly'); return true; }
    if (options.graduatesOnly && player?.data.stage !== 'graduate') { say('graduatesOnly'); return true; }
    try {
      await handler(player, args, source);
    } catch (e) {
      this.reportError(e, source, `/${command.toLowerCase()}`);
      this.log.error(`/${command} failed`, e);
      say('failed');
    }
    return true;
  }
}
