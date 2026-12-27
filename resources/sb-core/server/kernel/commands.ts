import type { Host } from '../host.js';
import type { Player } from '../core/player.js';
import type { Logger } from './log.js';
import type { Permissions } from './permissions.js';
import type { CommandOptions } from '@spellbox/sdk';

type Handler = (player: Player | undefined, args: string[], source: number) => void | Promise<void>;

/** Slash commands from chat, with permission and life-stage checks in one place. */
export class Commands {
  private readonly commands = new Map<string, { options: CommandOptions; handler: Handler }>();
  /** When each player was last told to slow down. */
  private readonly told = new Map<number, number>();

  constructor(
    private readonly host: Host,
    private readonly getPlayer: (source: number) => Player | undefined,
    private readonly perms: Permissions,
    private readonly log: Logger,
    /** Shows the error to the player who ran the command (the red box). */
    private readonly reportError: (e: unknown, source: number, context: string) => void = () => {},
    /** Text in a player's language; undefined when the key doesn't exist (a help line written as plain text). */
    private readonly text: (source: number, key: string) => string | undefined = () => undefined,
    /** Whether this player may run another command right now (a rate limit). Only asked for commands typed in chat. */
    private readonly allow: (source: number) => boolean = () => true,
  ) {
    host.onChatCommand((hp, command, args) => {
      // Commands of other frameworks' resources aren't ours to count or to answer.
      if (!this.commands.has(String(command).toLowerCase())) return;
      if (!this.allow(hp.id)) {
        // Said once per burst, so the refusal itself can't be used to flood their chat.
        const t = Date.now();
        if ((this.told.get(hp.id) ?? 0) + 3000 < t) { this.told.set(hp.id, t); hp.sendChat(this.text(hp.id, 'core.accounts.slowDown') ?? 'Slow down a moment.'); }
        return;
      }
      this.run(hp.id, command, Array.isArray(args) ? args.slice(0, 32).map((a) => String(a).slice(0, 512)) : [])
        .catch((e) => this.log.error(`/${command} failed`, e));
    });
    host.onPlayerDisconnected((hp) => { this.told.delete(hp.id); });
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
