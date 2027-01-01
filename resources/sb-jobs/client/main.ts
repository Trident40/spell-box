import { liveKey } from '@spellbox/sdk';
import { createManagedView, getSpellBoxClient, getSpellBoxUi, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-jobs.
catchErrors('sb-jobs');

/*
 * sb-jobs client: the workplace page (your post, rounds of work, the Ministry job board, the boss's
 * office). The server opens it (the job key, /job, /jobs, /boss) with a view and sends a fresh one
 * whenever something changes while it's open; everything the player does goes back as a callback.
 * A round's current point is marked on the map from here. Nothing here decides anything.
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
  start: 'sb-jobs:start', abandon: 'sb-jobs:abandon',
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

/* ---------------- the keys ---------------- */

const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-jobs] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined); else safe('notify', () => Game.notify(text), undefined);
};

// Both keys are the server's defaults (config/jobs.json); players rebind them in the game's controls.
const defined: Record<string, string> = {};
function defineKey(id: string, label: string, key: string | undefined) {
  if (!key || defined[id] === key || typeof Keybinds === 'undefined') return;
  defined[id] = key;
  safe(`${id} key`, () => Keybinds.define(id, { label, category: 'Spell-Box', key }), undefined);
}
function defineKeys(k: { page?: string; work?: string } | null | undefined) {
  defineKey('jobs', 'Job page (post, rounds, job board)', k?.page);
  defineKey('jobwork', 'Work at your task point', k?.work);
}
core.on('jobs:keys', defineKeys);
// This script starting with a character already in play (a restart): ask for them.
core.callbacks.trigger<{ page?: string; work?: string }>('sb-jobs:keys').then(defineKeys).catch(() => { /* no character yet: the server sends them on load */ });

let working = false;
/** The task at the point they're standing at. The server answers once the bar is done. */
function workHere() {
  if (working || open) return;
  if (typeof Chat !== 'undefined' && safe('chat', () => Chat.isOpen(), false)) return;
  working = true;
  core.callbacks.trigger<{ ok: boolean; reason?: string }>('sb-jobs:work', {}, 90_000)
    .then((r) => { if (r && !r.ok && r.reason) notify(r.reason, 'error'); })
    .catch(() => { /* too quick, or not loaded */ })
    .finally(() => { working = false; });
}
if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id === 'jobwork') return workHere();
    if (id !== 'jobs') return;
    if (open) { hide(); return; }
    void core.callbacks.trigger('sb-jobs:open', {}).catch(() => { /* too quick, or not loaded */ });
  });
}

/* ---------------- where the round goes next ---------------- */

const MARK = 'sb-jobs:point';
function unmark() {
  safe('clear the route', () => { if (Blips.route() === MARK) Blips.clearRoute(); }, undefined);
  safe('clear the marker', () => Blips.remove(MARK), false);
}
core.on('jobs:point', (p: { on?: boolean; x?: number; y?: number; z?: number; label?: string; route?: string }) => {
  if (typeof Blips === 'undefined') return;
  if (!p?.on || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') { unmark(); return; }
  // A marker on the map and compass, with the distance, and the game's gold route to it.
  const marked = safe('marker', () => Blips.setMarker(MARK, p.x!, p.y!, p.z!, undefined, String(p.label ?? ''), true, true), false);
  if (marked) safe('route', () => Blips.setRoute(MARK, String(p.route ?? p.label ?? '')), false);
});

// Character select (logout) closes it, and nothing of the round stays on the map.
core.on('characters', () => { if (open) hide(); unmark(); });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  jobs: liveKey('jobs', defined.jobs || null), jobwork: liveKey('jobwork', defined.jobwork || null),
}));
