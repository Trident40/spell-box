import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-gringotts.
catchErrors('sb-gringotts');

/*
 * sb-gringotts client: the bank counter page. The server opens it (/gringotts) with a view and keeps
 * the balances on it live while it's open; everything the player does goes back as a callback.
 * Nothing here decides anything.
 */

const URL = 'fw://resources/sb-gringotts/dist/ui/index.html';
const core = getSpellBoxClient();

let open = false;

const view = createManagedView(core, {
  resource: 'sb-gringotts', name: 'counter', url: URL, zIndex: 16,
  onRevoked: () => hide(),
  onReset: () => { open = false; },
});

function show(data: unknown) {
  if (view.id < 0 || !data) return;
  open = true;
  view.emit('open', data);
  view.take('screen', 'gringotts');
}

function hide() {
  if (open) void core.callbacks.trigger('sb-gringotts:close', {}).catch(() => {});
  open = false;
  view.emit('close');
  view.give();
}

view.on('close', hide);

/** Page events and the server callbacks they become. The answer goes back to the page as 'answer'. */
const ACTIONS: Record<string, string> = {
  deposit: 'sb-gringotts:deposit', withdraw: 'sb-gringotts:withdraw', quote: 'sb-gringotts:quote',
  transfer: 'sb-gringotts:transfer', statement: 'sb-gringotts:statement',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!open) return;
    try {
      const r = await core.callbacks.trigger<Record<string, unknown>>(callback, input);
      view.emit('answer', { action: event, ...r });
    } catch (e) {
      view.emit('answer', { action: event, ok: false, key: (e as Error).message === 'slow down' ? 'gringotts.ui.oneAtATime' : 'gringotts.ui.wentWrong' });
    }
  });
}

core.on('gringotts:open', show);
core.on('gringotts:balance', (b: unknown) => { if (open) view.emit('balance', b); });
// Character select (logout) closes it.
core.on('characters', () => { if (open) hide(); });
