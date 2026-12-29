import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-creatures.
catchErrors('sb-creatures');

/*
 * sb-creatures client: the key game. The server sends a run (`creatures:game`), the page plays it
 * with the keyboard held (so W, A, S and D don't walk the character about), and hands back every
 * key press. The server marks the run again from those; nothing is decided here.
 */

const URL = 'fw://resources/sb-creatures/dist/ui/index.html';
const core = getSpellBoxClient();

interface Game { id: string; [more: string]: unknown }

let playing: string | null = null;
const view = createManagedView(core, {
  resource: 'sb-creatures', name: 'creature game', url: URL, zIndex: 17,
  // Input was taken away, or the page had to be rebuilt mid-run: the run is off.
  onRevoked: () => abandon(),
  onReset: () => abandon(),
});

function hide() {
  if (!playing) return;
  playing = null;
  view.emit('stop');
  view.give();
}

function report(id: string, result: { quit: boolean; presses: unknown[] }) {
  void core.callbacks.trigger('sb-creatures:game', { id, ...result }).catch(() => { /* the server times the run out */ });
}

/** Stop a run the player didn't finish, and tell the server so the creature isn't left waiting. */
function abandon() {
  const id = playing;
  if (!id) return;
  hide();
  report(id, { quit: true, presses: [] });
}

core.on('creatures:game', (game: Game) => {
  if (view.id < 0 || !game || typeof game.id !== 'string') return;
  if (!core.getPlayerData()) return;
  if (playing) hide();
  playing = game.id;
  view.emit('start', game);
  view.take('screen', 'creature game');
});

// The server ended it (decided, timed out, or the creature is gone).
core.on('creatures:stop', ({ id }: { id?: string }) => { if (!id || id === playing) hide(); });

view.on('done', ({ id, quit, presses }: { id?: string; quit?: boolean; presses?: unknown[] }) => {
  if (!playing || id !== playing) return;
  hide();
  report(id, { quit: quit === true, presses: Array.isArray(presses) ? presses : [] });
});

// Character select (logout) ends it.
core.on('characters', abandon);

// The resource stopping (a restart, an update) must never leave the keyboard with a dead page.
if (typeof Events !== 'undefined') {
  try {
    Events.on('resourceStop', (name: string) => {
      if (name !== 'sb-creatures') return;
      playing = null;
      view.destroy();
    });
  } catch { /* an older client without the event */ }
}

Exports.register('creatures', { isPlaying: () => playing !== null });
