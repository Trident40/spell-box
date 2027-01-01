import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';

catchErrors('sb-sorting');
const core = getSpellBoxClient();
let active = false;
let session = 0;
let pending = false;
const view = createManagedView(core, {
  resource: 'sb-sorting', name: 'sorting', url: 'fw://resources/sb-sorting/dist/ui/index.html',
  zIndex: 17, onRevoked: closeSitting, onReset: closeSitting,
});

function closeSitting() {
  if (!active) return;
  active = false;
  session++;
  view.give();
  view.emit('sortingClosed');
  void core.callbacks.trigger('sb-sorting:leave').catch(() => {});
}

core.on('sb-sorting:open', (data: unknown) => {
  session++;
  active = true;
  pending = false;
  if (view.id < 0) return closeSitting();
  view.emit('sortingOpen', data);
  view.take('screen', 'sorting');
});
core.on('sb-sorting:close', closeSitting);
core.on('characters', closeSitting);
view.on('sortingLeave', closeSitting);

for (const action of ['paper', 'decide']) {
  view.on('sorting-' + action, async (input: unknown) => {
    if (!active || pending) return;
    const token = session;
    pending = true;
    let result: unknown;
    try {
      result = await core.callbacks.trigger('sb-sorting:' + action, action === 'paper' ? undefined : input);
    } catch {
      result = { ok: false }; // The page supplies a translated retry message.
    }
    if (!active || token !== session) return;
    pending = false;
    view.emit('sortingReply', { action, result });
  });
}

Events.on('resourceStop', (name: string) => {
  if (name !== 'sb-sorting') return;
  closeSitting();
  view.destroy();
});
