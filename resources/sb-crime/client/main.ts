import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-crime.
catchErrors('sb-crime');

/*
 * sb-crime client: the fence's counter and the hidden cauldron (one page, two screens), the map
 * marker for a smuggling run, and the key that puts your hands up. The server opens the page with
 * a view; everything the player does goes back as a callback and comes back with a fresh view.
 * Nothing here decides anything.
 */

const URL = 'fw://resources/sb-crime/dist/ui/index.html';
const core = getSpellBoxClient();

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-crime] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined);
};

type View = { screen: 'fence' | 'brew'; fence?: { id: string }; still?: { id: string } };
let open: View | null = null;

const view = createManagedView(core, {
  resource: 'sb-crime', name: 'counter', url: URL, zIndex: 17,
  onRevoked: () => hide(),
  onReset: () => { open = null; },
});

function show(data: View) {
  if (view.id < 0 || !data?.screen) return;
  open = data;
  view.emit('open', data);
  view.take('screen', data.screen === 'fence' ? 'fence' : 'cauldron');
}

function hide() {
  // Walking away from the cauldron spoils nothing: the batch just isn't made.
  if (open?.screen === 'brew') void core.callbacks.trigger('sb-crime:brewCancel').catch(() => {});
  open = null;
  view.emit('close');
  view.give();
}

view.on('close', hide);

const ACTIONS: Record<string, string> = { sell: 'sb-crime:fenceSell', buy: 'sb-crime:fenceBuy', brew: 'sb-crime:brew', cancel: 'sb-crime:brewCancel', refresh: '' };
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!open) return;
    const where = open.screen === 'fence' ? { fence: open.fence?.id } : { still: open.still?.id };
    const name = callback || (open.screen === 'fence' ? 'sb-crime:fence' : 'sb-crime:still');
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: View }>(name, { ...input, ...where });
      if (r.view) { open = r.view; view.emit('update', r.view); }
      if (!r.ok) view.emit('error', r.reason ? { message: r.reason } : { key: 'crime.ui.didntWork' });
      else if (r.message) view.emit('done', { message: r.message });
    } catch (e) {
      view.emit('error', { key: (e as Error).message === 'slow down' ? 'crime.ui.oneAtATime' : 'crime.ui.wentWrong' });
    }
  });
}

core.on('crime:open', show);
// The cauldron finished (or didn't) while the page was open.
core.on('crime:brewed', (p: { ok?: boolean; message?: string; view?: View }) => {
  if (open?.screen === 'brew' && p?.view) { open = p.view; view.emit('brewed', p); } else if (p?.message) notify(p.message, p.ok ? 'success' : 'error');
});

/* ---------------- the smuggling run on the map ---------------- */

let markerTimer: ReturnType<typeof setTimeout> | undefined;
core.on('crime:marker', (p: { key?: string; clear?: boolean; x?: number; y?: number; z?: number; label?: string; seconds?: number }) => {
  if (!p?.key || typeof Blips === 'undefined') return;
  const key = String(p.key);
  clearTimeout(markerTimer);
  if (p.clear || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') { safe('marker off', () => Blips.remove(key), false); return; }
  if (!safe('marker', () => Blips.setMarker(key, p.x!, p.y!, p.z!, undefined, String(p.label ?? ''), true, true), false)) return;
  markerTimer = setTimeout(() => safe('marker off', () => Blips.remove(key), false), Math.max(10, Number(p.seconds) || 600) * 1000);
});

/* ---------------- hands up ---------------- */

let keyDefined = '';
let yieldKeyVisible: boolean | undefined;
function defineKey(key: string) {
  if (!key || keyDefined === key || typeof Keybinds === 'undefined') return;
  keyDefined = key;
  safe('yield key', () => Keybinds.define('crime_yield', { label: 'Hands up (yield)', category: 'Spell-Box', key }), undefined);
}
if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'crime_yield' || open) return;
    if (typeof Chat !== 'undefined' && safe('chat', () => Chat.isOpen(), false)) return;
    core.callbacks.trigger<{ ok: boolean; reason?: string }>('sb-crime:yield').then((r) => { if (r && !r.ok && r.reason) notify(r.reason, 'error'); }).catch(() => { /* too quick */ });
  });
}
const hello = () => core.callbacks.trigger<{ ok: boolean; key?: string }>('sb-crime:hello').then((r) => { yieldKeyVisible = !!r?.key; if (r?.key) defineKey(r.key); }).catch(() => { /* no character yet */ });
core.onPlayerData(() => { if (!keyDefined || yieldKeyVisible === undefined) void hello(); });
void hello();

// Character select (logout) closes it.
core.on('characters', () => { yieldKeyVisible = undefined; if (open) hide(); safe('marker off', () => Blips.remove('sb-crime:run'), false); });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  crime_yield: yieldKeyVisible ? liveKey('crime_yield', keyDefined) : null,
}));
