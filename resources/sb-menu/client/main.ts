import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-menu.
catchErrors('sb-menu');

/*
 * sb-menu client: the quick menu. Its key (or /menu) asks the server what this character can open,
 * the page lists it, and picking an entry closes the menu and tells the server, which runs it.
 * Entries that are chat commands come back as `menu:run` and are sent from here, exactly as if the
 * player had typed them, so every check the command makes still happens.
 */

const URL = 'fw://resources/sb-menu/dist/ui/index.html';
const core = getSpellBoxClient();
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-menu] ${what} failed`, e); return fallback; }
};
/** Quietly: for things that are allowed to be missing (another resource, an older client). */
const maybe = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };

interface KeyLine { id: string; label: string; key: string; hold: boolean; resource: string | null; bind: string }
interface View { keys?: KeyLine[]; key?: string; [more: string]: unknown }

let open = false;
const view = createManagedView(core, {
  resource: 'sb-menu', name: 'quick menu', url: URL, zIndex: 18,
  onRevoked: () => hide(),
  onReset: () => { open = false; },
});

/* ---------------- keys ---------------- */

/* A proper keybind, so it sits in Controls and players can move it. F6 is only the default (the
   server's menu.json can pick another). F1 to F4 are the game's spell sets and M is its map, so
   those are out; F5, F7, F8 and F10 are other Spell-Box keys; F9 and F12 can't be bound at all. */
let keyDefined = '';
function defineKey(key: string) {
  if (keyDefined === key || typeof Keybinds === 'undefined') return;
  if (safe('menu key', () => { Keybinds.define('menu', { label: 'Quick menu', category: 'Spell-Box', key }); return true; }, false)) keyDefined = key;
}
const menuKey = (): string | null => (keyDefined && typeof Keybinds !== 'undefined' ? maybe(() => Keybinds.getKey('menu'), keyDefined) : null);

const NAMES: Record<string, string> = { lalt: 'Left Alt', ralt: 'Right Alt', lctrl: 'Left Ctrl', rctrl: 'Right Ctrl', lshift: 'Left Shift', rshift: 'Right Shift', space: 'Space', tab: 'Tab', backspace: 'Backspace' };
/** A key as the player's keyboard names it. */
function keyText(key: string): string {
  const label = typeof Key !== 'undefined' ? maybe(() => Key.getLabel(key), '') : '';
  if (label) return label;
  return NAMES[key.toLowerCase()] ?? (key.length <= 3 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1));
}

/**
 * The key a line is on right now. The game only tells a resource about its own keybinds, so this
 * asks the resource that owns the key (its client's `spellboxKeys` export) and falls back to the
 * default the server sent when it doesn't offer one.
 */
function currentKey(k: KeyLine): string | null {
  if (k.id === 'menu') return keyDefined ? menuKey() : k.key;
  if (!k.resource) return k.key;
  const theirs = maybe(() => (Imports.get(k.resource!) as { spellboxKeys?: () => Record<string, string | null> } | undefined)?.spellboxKeys?.(), undefined);
  const live = theirs?.[k.bind];
  if (live === null) return null;
  return typeof live === 'string' ? live : k.key;
}

/* ---------------- the menu ---------------- */

function show(data: View | undefined) {
  if (view.id < 0 || !data || !Array.isArray(data.sections)) return;
  if (typeof data.key === 'string' && data.key) defineKey(data.key);
  const keys = (data.keys ?? []).flatMap((k) => {
    const value = currentKey(k);
    if (!value) return [];
    const key = k.id === 'hotbar' ? value.split(' · ').map(keyText).join(' · ') : keyText(value);
    return [{ id: k.id, label: k.label, hold: k.hold, key }];
  });
  view.emit('open', { ...data, keys });
  if (!open) { open = true; view.take('screen', 'quick menu'); }
}

function hide() {
  if (!open) return;
  open = false;
  view.emit('close');
  view.give();
}

let lastToggle = 0;
async function toggle() {
  const now = Date.now();
  if (now - lastToggle < 250) return;
  lastToggle = now;
  if (open) return hide();
  if (!core.getPlayerData()) return;
  // Another Spell-Box screen has the keyboard (the satchel, a shop, the staff menu): leave it alone.
  if (maybe(() => core.focus?.report().owner ?? null, null)) return;
  try { show(await core.callbacks.trigger<View>('sb-menu:open')); } catch { /* too quick, or no character yet */ }
}

view.on('close', hide);
view.on('run', ({ id }: { id?: string }) => {
  if (!open || typeof id !== 'string') return;
  // Close first: whatever the entry opens wants the mouse and keyboard for itself.
  hide();
  void core.callbacks.trigger('sb-menu:run', { id }).catch(() => { /* too quick: nothing ran */ });
});

// /menu, or another resource (getMenu().open) opens it from the server.
core.on('menu:open', (data: View) => show(data));
core.on('menu:key', ({ key }: { key?: string }) => { if (typeof key === 'string' && key) defineKey(key); });

// An entry that is a chat command: send it as the player would have typed it.
core.on('menu:run', ({ command }: { command?: string }) => {
  if (typeof command !== 'string' || !command || /[\r\n]/.test(command) || typeof Chat === 'undefined') return;
  safe(`/${command.split(' ')[0]}`, () => Chat.send(`/${command.replace(/^\/+/, '')}`), undefined);
});

defineKey('f6');
if (typeof Events !== 'undefined') {
  safe('listen for the key', () => Events.on('keybindPressed', (id: string) => { if (id === 'menu') void toggle(); }), undefined);
}

// Character select (logout) closes it.
core.on('characters', hide);

Exports.register('menu', { isOpen: () => open, close: hide });
