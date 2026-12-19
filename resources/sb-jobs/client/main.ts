import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-jobs.
catchErrors('sb-jobs');

/*
 * sb-jobs client: the workplace page (your post, the Ministry job board, the boss's office). The
 * server opens it (/job, /jobs, /boss) with a view and sends a fresh one whenever something changes
 * while it's open; everything the player does goes back as a callback. Nothing here decides anything.
 */

const URL = 'fw://resources/sb-jobs/dist/ui/index.html';
const core = getSpellBoxClient();

let open = false;

const view = createManagedView(core, {
  resource: 'sb-jobs', name: 'workplace', url: URL, zIndex: 16,
  onRevoked: () => hide(),
  onReset: () => { open = false; },
});

function show(data: unknown) {
  if (view.id < 0 || !data) return;
  open = true;
  view.emit('open', data);
  view.take('screen', 'workplace');
}

function hide() {
  if (open) void core.callbacks.trigger('sb-jobs:close', {}).catch(() => {});
  open = false;
  view.emit('close');
  view.give();
}

view.on('close', hide);

/** Page events and the server callbacks they become. Every answer carries a fresh view. */
const ACTIONS: Record<string, string> = {
  tab: 'sb-jobs:view', duty: 'sb-jobs:duty', apply: 'sb-jobs:apply', quit: 'sb-jobs:quit',
  hire: 'sb-jobs:hire', grade: 'sb-jobs:grade', fire: 'sb-jobs:fire',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!open) return;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: unknown }>(callback, input);
      view.emit('answer', { action: event, ...r });
    } catch (e) {
      view.emit('answer', { action: event, ok: false, key: (e as Error).message === 'slow down' ? 'jobs.ui.oneAtATime' : 'jobs.ui.wentWrong' });
    }
  });
}

core.on('jobs:open', show);
core.on('jobs:update', (v: unknown) => { if (open) view.emit('update', v); });
// Character select (logout) closes it.
core.on('characters', () => { if (open) hide(); });
