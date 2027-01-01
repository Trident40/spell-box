import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-housing.
catchErrors('sb-housing');

/*
 * sb-housing client: the page for one home (the notice on its door, and its papers for whoever
 * lives there). The server opens it (the 3rd eye, /home, /myhome) with a view; everything the
 * player does goes back as a callback and comes back with a fresh view. Nothing here decides
 * anything.
 */

const URL = 'fw://resources/sb-housing/dist/ui/index.html';
const core = getSpellBoxClient();

let generation = 0;
let home: string | null = null;

const view = createManagedView(core, {
  resource: 'sb-housing', name: 'home', url: URL, zIndex: 16,
  onRevoked: () => hide(),
  onReset: () => { generation++; home = null; },
});

function show(data: { home: { id: string } }) {
  if (view.id < 0 || !data?.home?.id) return;
  generation++;
  home = data.home.id;
  view.emit('open', data);
  view.take('screen', 'home');
}

function hide() {
  generation++;
  if (home) void core.callbacks.trigger('sb-housing:close', { home }).catch(() => {});
  home = null;
  view.emit('close');
  view.give();
}

view.on('close', hide);

const ACTIONS: Record<string, string> = {
  take: 'sb-housing:take', lock: 'sb-housing:lock', key: 'sb-housing:key', pay: 'sb-housing:pay', leave: 'sb-housing:leave',
  transfer: 'sb-housing:transfer', plate: 'sb-housing:plate', go: 'sb-housing:go', view: 'sb-housing:view',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!home) return;
    const session = generation;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: unknown; closed?: boolean }>(callback, { ...input, home });
      if (session !== generation) return;
      // Walking in, out, or over to the chest: the page has done its job.
      if (r.closed) return hide();
      if (r.view) view.emit('update', r.view);
      if (!r.ok) view.emit('refused', r.reason ? { message: r.reason } : { key: 'housing.ui.didntWork' });
      else if (r.message) view.emit('done', { message: r.message });
    } catch (e) {
      if (session !== generation) return;
      view.emit('refused', { key: (e as Error).message === 'slow down' ? 'housing.ui.oneAtATime' : 'housing.ui.wentWrong' });
    }
  });
}

core.on('housing:open', show);
// Someone else locked the door, paid, or moved in while we have this home's page up.
core.on('housing:refresh', (data: { home?: { id?: string } }) => { if (home && data?.home?.id === home) view.emit('refresh', data); });
// Character select (logout) closes it.
core.on('characters', () => { if (home) hide(); });

// Staff: /homeadmin door asks which of the game's doors are close by.
core.on('housing:doors', (data: { home?: string }) => {
  if (!data?.home) return;
  let doors: { name: string; id: string; dist: number }[] = [];
  try {
    doors = (typeof Doors === 'undefined' ? [] : Doors.list(800))
      .filter((d) => !!d.id)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 12)
      .map((d) => ({ name: d.name, id: d.id, dist: d.dist }));
  } catch { doors = []; }
  void core.callbacks.trigger('sb-housing:doors', { home: data.home, doors }).catch(() => {});
});
