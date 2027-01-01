import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-potions.
catchErrors('sb-potions');

/*
 * sb-potions client: the herb plot and the cauldron (one page, two screens). The server opens the
 * page with a view; everything the player does goes back as a callback and comes back with a
 * fresh view. Nothing here decides anything.
 */

const URL = 'fw://resources/sb-potions/dist/ui/index.html';
const core = getSpellBoxClient();

type View = { screen: 'plot' | 'brew'; place: { id: string } };
type Reply = { ok: boolean; reason?: string; message?: string; view?: View };
let open: View | null = null;

const view = createManagedView(core, {
  resource: 'sb-potions', name: 'bench', url: URL, zIndex: 17,
  onRevoked: () => hide(),
  onReset: () => { open = null; },
});

function show(data: View) {
  if (view.id < 0 || !data?.screen || !data.place?.id) return;
  if (!core.getPlayerData()) return;
  open = data;
  view.emit('open', data);
  view.take('screen', data.screen === 'plot' ? 'herb plot' : 'cauldron');
}

function hide() {
  if (!open) return;
  open = null;
  view.emit('close');
  view.give();
}

view.on('close', hide);

view.on('act', async (input: { action?: string; arg?: string; batches?: number }) => {
  const at = open;
  if (!at) return;
  try {
    const r = await core.callbacks.trigger<Reply>('sb-potions:act', { place: at.place.id, action: String(input?.action ?? ''), arg: String(input?.arg ?? ''), batches: Number(input?.batches) || 1 });
    // They closed it, or opened another, while the server was thinking.
    if (open !== at) return;
    if (r.view) { open = r.view; view.emit('update', r.view); }
    if (!r.ok) view.emit('refused', r.reason ? { message: r.reason } : { key: 'potions.ui.didntWork' });
    else if (r.message) view.emit('done', { message: r.message });
  } catch (e) {
    if (open === at) view.emit('refused', { key: (e as Error).message === 'slow down' ? 'potions.ui.oneAtATime' : 'potions.ui.wentWrong' });
  }
});

core.on('potions:open', show);

// Character select (logout) closes it.
core.on('characters', hide);

// The resource stopping (a restart, an update) must never leave the mouse with a dead page.
if (typeof Events !== 'undefined') {
  try {
    Events.on('resourceStop', (name: string) => {
      if (name !== 'sb-potions') return;
      open = null;
      view.destroy();
    });
  } catch { /* an older client without the event */ }
}

Exports.register('potions', { isOpen: () => open !== null });
