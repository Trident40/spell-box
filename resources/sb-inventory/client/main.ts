import { liveKey } from '@spellbox/sdk';
import { createManagedView, getSpellBoxClient, getSpellBoxUi, catchErrors } from '@spellbox/sdk';
import type { DeltaView, ViewDelta } from '../server/delta.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-inventory.
catchErrors('sb-inventory');

/*
 * sb-inventory client: the satchel screen. I by default (or /inventory) opens it, Escape closes it.
 * Every action goes to the server as a callback and comes back with what changed, which is handed
 * on to the page as it is: the page holds the view and merges changes into it, so a drag costs a
 * few hundred bytes end to end instead of the whole satchel twice. While it's open
 * a live figure of the character stands in the middle of the page (AvatarPreview), and the game's
 * own Inventory and Gear pages stay greyed out so the satchel is the one way to dress.
 */

const URL = 'fw://resources/sb-inventory/dist/ui/index.html';
const core = getSpellBoxClient();
// The game switches spell sets on both 5–8 and F1–F4. Keep 5–9 for the hotbar.
// Digit names vary by build, so try each known spelling until one is accepted.
const HOTBAR_KEYS = [['5', 'five', 'digit5'], ['6', 'six', 'digit6'], ['7', 'seven', 'digit7'], ['8', 'eight', 'digit8'], ['9', 'nine', 'digit9']];

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-inventory] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};

let open = false;
let preview = 0;
let yaw = -15;
let framing: 'full' | 'body' | 'head' = 'full';
let light = 1.8;

const view = createManagedView(core, {
  resource: 'sb-inventory', name: 'satchel', url: URL, zIndex: 15,
  onRevoked: () => hide(),
  onReset: () => { open = false; dropPreview(); },
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);
const handle = (event: string, fn: (payload: any) => void) => view.on(event, fn);

/* ---------------- the game's own menus ---------------- */

let menusHeld = false;
let swallowed: string | null = null;
let keybindOk = false;
/** The key the satchel is on right now (players can move it under Controls). I if the keybind couldn't be made. */
const satchelKey = (): string | null => (keybindOk && typeof Keybinds !== 'undefined' ? safe('satchel key', () => Keybinds.getKey('satchel'), 'i') : 'i');

/* One way in, however the key arrives (the keybind, or our own direct bind on the key). A press
   can come through both, so the second one within a moment is ignored. */
let lastToggle = 0;
async function toggleSatchel() {
  const now = Date.now();
  if (now - lastToggle < 250) return;
  lastToggle = now;
  if (open) return hide();
  if (!core.getPlayerData()) return;
  try { show(await core.callbacks.trigger('sb-inventory:open', { diff: true })); } catch { /* not loaded yet */ }
}
const onSatchelKey = () => { void toggleSatchel(); };

function holdGameMenus(on: boolean) {
  if (typeof Game === 'undefined') return;
  // The satchel sits on I, which is the game's own inventory key. While the game's pages are
  // blocked we take whatever key the satchel is on away from the game, so pressing it opens ours
  // and nothing else. Checked every time, because the player may have moved it.
  // Taking a key from the game can also hide it from the keybind, so we listen to the key
  // ourselves as well (Key.bind still sees swallowed keys).
  const key = on ? satchelKey() : null;
  if (key !== swallowed) {
    if (swallowed) {
      const k = swallowed;
      safe('give key back', () => Game.setKeySwallowed(k, false), undefined);
      if (typeof Key !== 'undefined') safe('unbind key', () => Key.unbind(k, 'down', onSatchelKey), false);
    }
    if (key) {
      safe('take key', () => Game.setKeySwallowed(key, true), undefined);
      if (typeof Key !== 'undefined') safe('bind key', () => Key.bind(key, 'down', onSatchelKey), false);
    }
    swallowed = key;
  }
  if (on === menusHeld) return;
  menusHeld = on;
  safe('inventory page', () => Game.setMenuPageEnabled('inventory', !on), undefined);
  safe('gear page', () => Game.setMenuPageEnabled('gear', !on), undefined);
}

/* ---------------- the live figure ---------------- */

type Rect = { x: number; y: number; w: number; h: number };
function showPreview(rect: Rect) {
  if (typeof AvatarPreview === 'undefined' || view.id < 0) return;
  const anchor = { view: view.id, rect: { ...rect, visible: true } };
  const camera = { framing, yaw };
  if (preview && AvatarPreview.update(preview, { anchor, camera })) return;
  preview = safe('preview', () => AvatarPreview.create({
    subject: 'self', anchor, camera,
    // Bright enough to see the clothes properly; the backdrop is a touch lighter than the page so
    // the figure doesn't look like it's standing in the dark.
    light: { rig: 'studio', scale: light },
    backdrop: { color: '#232a52', gradient: '#0e1128', match: true },
    // The backdrop exactly fills the glass (no overhang past the frame).
    world: { margin: 0 },
  }), 0);
  if (!preview) emit('preview-off', { why: safe('preview state', () => AvatarPreview.state(0).status, '') });
}
function dropPreview() {
  if (preview && typeof AvatarPreview !== 'undefined') safe('preview', () => AvatarPreview.destroy(preview), false);
  preview = 0;
}

handle('preview', ({ rect }: { rect: Rect }) => { if (open && rect?.w > 0) showPreview(rect); });
handle('rotate', ({ by }: { by: number }) => {
  yaw = ((yaw + Number(by || 0) + 540) % 360) - 180;
  if (preview && typeof AvatarPreview !== 'undefined') safe('rotate', () => AvatarPreview.update(preview, { camera: { framing, yaw } }), false);
});
handle('framing', ({ to }: { to: 'full' | 'body' | 'head' }) => {
  framing = to === 'head' || to === 'body' ? to : 'full';
  if (preview && typeof AvatarPreview !== 'undefined') safe('framing', () => AvatarPreview.update(preview, { camera: { framing, yaw } }), false);
});

/* ---------------- open and close ---------------- */

const show = (data: DeltaView & { blockGameMenus?: boolean; mirrorLight?: number }) => {
  if (view.id < 0) return;
  // Opened by the server (a command, a stash) before we'd asked for changes-only replies: ask now.
  if (data.rev === undefined) void resync();
  if (typeof data?.mirrorLight === 'number') light = data.mirrorLight;
  holdGameMenus(data?.blockGameMenus !== false);
  // What's printed on the key ("5", not "five"), for the little badges on the hotbar slots.
  const label = (k: string | null) => (k && typeof Key !== 'undefined' ? safe('key label', () => Key.getLabel(k), k) : k);
  const keys = HOTBAR_KEYS.map((_, i) => (typeof Keybinds !== 'undefined' ? label(safe('hotbar key', () => Keybinds.getKey(`hotbar${i + 1}`), null)) : null));
  emit('open', { ...data, keys, satchelKey: satchelKey() });
  open = true;
  view.take('screen', 'satchel');
};
function hide() {
  emit('close');
  if (open) void core.callbacks.trigger('sb-inventory:close').catch(() => undefined);
  open = false;
  dropPreview();
  view.give();
}

handle('close', hide);

/** Asks for a whole view again (a change went missing, or we've only just opted in). */
let resyncing = false;
async function resync() {
  if (resyncing) return;
  resyncing = true;
  try {
    const v = await core.callbacks.trigger<DeltaView>('sb-inventory:open', { diff: true });
    if (open) emit('update', v);
  } catch { /* too quick; the next action brings it */ } finally { resyncing = false; }
}
// The page couldn't fit a change onto what it holds: send it everything again.
handle('resync', () => { void resync(); });

type Reply = { ok: boolean; reason?: string; view?: DeltaView; delta?: ViewDelta; moved?: number };
/** Passes on whatever a reply carries for the screen: a change, or a whole view. */
function forward(r: Reply) {
  if (!open) return;
  if (r.delta) emit('delta', r.delta);
  else if (r.view) emit('update', r.view);
}

const act = async (name: string, input: unknown) => {
  try {
    const r = await core.callbacks.trigger<Reply>(name, input);
    forward(r);
    if (r.moved) emit('moved', { n: r.moved, what: name });
    // Named 'refused', not 'error': a page hears the browser's own `error` on the same window, and
    // ui-kit reports every one of those as a script error.
    if (!r.ok) emit('refused', r.reason ? { message: r.reason } : { key: 'inventory.ui.didntWork' });
  } catch (e) {
    emit('refused', { key: (e as Error).message === 'slow down' ? 'inventory.ui.oneAtATime' : 'inventory.ui.wentWrong' });
  }
};
for (const [event, callback] of [
  ['move', 'sb-inventory:move'], ['quick', 'sb-inventory:quick'], ['use', 'sb-inventory:use'], ['unequip', 'sb-inventory:unequip'],
  ['give', 'sb-inventory:give'], ['drop', 'sb-inventory:drop'], ['destroy', 'sb-inventory:destroy'], ['side', 'sb-inventory:side'],
  ['sort', 'sb-inventory:sort'], ['takeAll', 'sb-inventory:takeAll'], ['stow', 'sb-inventory:stow'],
] as const) {
  handle(event, (input) => { void act(callback, event === 'use' ? input.slot : event === 'unequip' ? input.slot : event === 'side' ? input.key : input); });
}

// The server can open it too (the /inventory command, a stash a resource opened).
core.on('inventory', show);
// Something changed while it was open (someone took from the same chest, a gift arrived).
core.on('inventory:delta', (d: ViewDelta) => { if (open) emit('delta', d); });

/*
 * Staff tools on the screen (placing trunks, the wardrobe list): the page asks a question with a
 * number on it and gets the server's answer back under the same number. Only these names go
 * through, and the server checks the permission on every one of them.
 */
const STAFF = ['stashes', 'stashPlace', 'stashRemove', 'wardrobe', 'wardrobeAdd', 'wardrobeCheck'];
handle('ask', async ({ id, name, input }: { id: number; name: string; input?: unknown }) => {
  if (!STAFF.includes(name)) return;
  try {
    const r = await core.callbacks.trigger<Reply & Record<string, unknown>>(`sb-inventory:${name}`, input);
    forward(r);
    const { view: _view, delta: _delta, ...rest } = r;
    emit('answer', { id, result: rest });
  } catch (e) {
    emit('answer', { id, result: { ok: false, key: (e as Error).message === 'slow down' ? 'inventory.ui.oneAtATime' : 'inventory.ui.wentWrong' } });
  }
});

// When a character loads, the game's own inventory and gear pages go grey straight away.
core.onPlayerData(() => holdGameMenus(true));

/* ---------------- keys ---------------- */

// The hotbar bindings last for this resource, across character changes. Install all four
// replacements before taking the game's set keys. Key.bind respects chat and game screens.
const setKeys = new Map<string, () => void>();
let held = false;
let stopped = false;
function releaseSetKeys() {
  if (held) safe('restore set keys', () => Spells.setLoadoutKeysEnabled(true), undefined);
  held = false;
  for (const [key, select] of setKeys) safe('remove set key', () => Key.unbind(key, 'down', select), false);
  setKeys.clear();
}

function protectHotbar(on: boolean) {
  if (stopped || on === held) return;
  if (!on) return releaseSetKeys();
  if (typeof Spells === 'undefined' || typeof Spells.setLoadoutKeysEnabled !== 'function'
    || typeof Spells.setCurrentLoadout !== 'function' || typeof Key === 'undefined') return;
  for (let i = 0; i < 4; i++) {
    const key = 'f' + (i + 1);
    const select = () => {
      if (!held || open || !core.getPlayerData() || core.focus?.report().owner) return;
      safe('select spell set', () => Spells.setCurrentLoadout(i), false);
    };
    if (!safe('bind ' + key, () => Key.bind(key, 'down', select), false)) return releaseSetKeys();
    setKeys.set(key, select);
  }
  held = safe('hold set keys', () => { Spells.setLoadoutKeysEnabled(false); return true; }, false);
  if (!held) releaseSetKeys();
}

if (typeof Keybinds !== 'undefined') {
  // A proper keybind, so it shows up under Controls and players can move it. I is just the
  // default: it's the key everyone already reaches for, and the game's own page is blocked anyway.
  keybindOk = safe('satchel key define', () => { Keybinds.define('satchel', { label: 'Open satchel', category: 'Spell-Box', key: 'i' }); return true; }, false);
  let hasHotbar = false;
  HOTBAR_KEYS.forEach((names, i) => {
    for (const key of names) {
      try { Keybinds.define(`hotbar${i + 1}`, { label: `Satchel hotbar ${i + 1}`, category: 'Spell-Box', key }); hasHotbar = true; return; } catch { /* not a name this build knows */ }
    }
    console.warn(`[sb-inventory] hotbar ${i + 1}: no default key; set one under Controls`);
  });

  if (hasHotbar) {
    core.on('inventory:loadoutKeys', protectHotbar);
    // A resource restarted while playing missed the initial server push.
    if (core.getPlayerData()) void core.callbacks.trigger<boolean>('sb-inventory:loadoutKeys').then(protectHotbar).catch(() => {});
    Events.on('resourceStop', (name: string) => {
      if (name !== 'sb-inventory') return;
      stopped = true;
      releaseSetKeys();
    });
  }

  Events.on('keybindPressed', async (id: string) => {
    if (id === 'satchel') return toggleSatchel();
    const n = /^hotbar(\d+)$/.exec(id)?.[1];
    if (!n || open || !core.getPlayerData()) return;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; label?: string }>('sb-inventory:hotbar', Number(n));
      if (!r.ok && r.reason) safe('notify', () => getSpellBoxUi()?.notify(r.reason!, 'error'), undefined);
    } catch { /* not that many hotbar slots, or too quick */ }
  });
}

// Character select (logout) closes it.
core.on('characters', hide);

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  satchel: satchelKey(),
  hotbar: HOTBAR_KEYS.map(([digit], i) => liveKey('hotbar' + (i + 1), digit!) ?? '—').join(' · '),
}));
