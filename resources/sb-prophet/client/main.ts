import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-prophet.
catchErrors('sb-prophet');

/*
 * sb-prophet client: one page that is either the paper (a newsstand, or a copy from the satchel)
 * or the newsroom (staff). The server decides everything; this side opens the page and passes its
 * requests on.
 */

const URL = 'fw://resources/sb-prophet/dist/ui/index.html';
const core = getSpellBoxClient();

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-prophet] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined); else safe('notify', () => Game.notify(text), undefined);
};

const view = createManagedView(core, {
  resource: 'sb-prophet', name: 'paper', url: URL, zIndex: 17,
  onRevoked: () => close(),
  onReset: () => { /* the page is fresh: it opens closed */ },
});

function close() {
  view.emit('close');
  view.give();
}

/* ---------------- the paper ---------------- */

core.on('prophet:open', (p: { mode?: string; view?: unknown }) => {
  if (view.id < 0 || !p?.view) return;
  view.emit('open', { mode: 'paper', view: p.view });
  view.take('screen', 'Daily Prophet');
});

/* ---------------- the newsroom ---------------- */

async function openNewsroom() {
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; state?: unknown }>('sb-prophet:newsroom');
    if (!r?.ok) { if (r?.reason) notify(r.reason, 'error'); return; }
    view.emit('open', { mode: 'newsroom', state: r.state });
    view.take('screen', 'Daily Prophet newsroom');
  } catch { /* too quick, or not loaded */ }
}
core.on('prophet:newsroom', () => { void openNewsroom(); });

let staff = false;
let keyDefined = '';
core.on('prophet:state', (p: { staff?: boolean; key?: string }) => {
  staff = p?.staff === true;
  const key = String(p?.key ?? '');
  if (!staff || !key || keyDefined === key || typeof Keybinds === 'undefined') return;
  keyDefined = key;
  safe('newsroom key', () => Keybinds.define('prophet', { label: 'Daily Prophet newsroom (staff)', category: 'Spell-Box', key }), undefined);
});
if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'prophet' || !staff) return;
    if (view.open) close(); else void openNewsroom();
  });
}

const ALLOWED = new Set(['newsroom', 'save', 'story', 'discard', 'review', 'publish', 'price', 'till', 'edition', 'pull', 'read', 'buy', 'subscribe', 'promote', 'dismiss', 'recruit']);
view.on('call', async (p: { id?: number; name?: string; input?: unknown }) => {
  if (typeof p?.id !== 'number' || !ALLOWED.has(String(p.name))) return;
  let result: unknown;
  try { result = await core.callbacks.trigger(`sb-prophet:${p.name}`, p.input ?? {}); } catch (e) { result = { ok: false, slow: (e as Error)?.message === 'slow down' }; }
  view.emit('reply', { id: p.id, result });
});
view.on('close', () => close());

// Back to character select: nothing of this character stays open.
core.on('characters', () => { staff = false; if (view.open) close(); });

// A resource restart (or this script arriving late) asks for the state itself.
core.callbacks.trigger('sb-prophet:hello').catch(() => { /* no character yet: it comes when one loads */ });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  prophet: staff ? liveKey('prophet', keyDefined || null) : null,
}));
