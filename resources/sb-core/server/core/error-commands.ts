import type { Host } from '../host.js';
import type { Commands } from '../kernel/commands.js';

/**
 * /errors opens the player's error log (the same as the keybind, F10 by default).
 * /testerror makes a harmless error on purpose, so you can see the red box working:
 *   /testerror          one of each (server, client script, UI page)
 *   /testerror server   an error in a server command (players see it the way they'd see a real one)
 *   /testerror client   an error in a client script
 *   /testerror page     an error inside a UI page
 */
export function registerErrorCommands(host: Host, cmds: Commands): void {
  cmds.register('errors', { help: 'core.help.errors', preLogin: true }, (_p, _a, source) => {
    host.getPlayer(source)?.emit('spellbox:push', { event: 'errors:open', payload: {} });
  });

  cmds.register('testerror', { help: 'Make a test error to check the red error box: server, client, page or all', permission: 'admin.errors', preLogin: true }, (_p, args, source) => {
    const kind = (args[0] ?? 'all').toLowerCase();
    if (!['server', 'client', 'page', 'all'].includes(kind)) {
      host.getPlayer(source)?.sendChat('Usage: /testerror [server|client|page|all]');
      return;
    }
    if (kind === 'client' || kind === 'page' || kind === 'all') {
      host.getPlayer(source)?.emit('spellbox:push', { event: 'errors:test', payload: { kind } });
    }
    if (kind === 'server' || kind === 'all') {
      // Thrown for real, so it takes the same road as any broken command.
      throw new Error('This is a test error from /testerror (server side). Nothing is broken.');
    }
  });

}
