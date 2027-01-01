import { liveKey } from '@spellbox/sdk';
import { catchErrors, createClientTranslator, createManagedView, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-auror.
catchErrors('sb-auror');

/*
 * sb-auror client. The server decides everything; this side only:
 *  - keeps a bound (or wandless) player from casting or walking off
 *  - sends a struggle when they press Space
 *  - draws the Auror Office and passes its requests to the server
 *  - puts calls for backup on the map
 */

const URL = 'fw://resources/sb-auror/dist/ui/index.html';
const core = getSpellBoxClient();
const { t } = createClientTranslator(core, locales);

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-auror] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined); else safe('notify', () => Game.notify(text), undefined);
};

interface State {
  restrained: boolean; escorted: boolean; wand: boolean; struggle: boolean;
  custody: { kind: 'cell' | 'azkaban'; label: string; secondsLeft: number } | null;
  officer: boolean; powers: string[]; key: string;
}
let state: State | null = null;

/* ---------------- the ropes and the wand ---------------- */

let inputHeld = false;
let castingOff = false;
function apply() {
  const s = state;
  // Walking is held while bound, except while an officer leads them (the server walks them then).
  const hold = !!s?.restrained && !s.escorted;
  if (hold !== inputHeld) {
    inputHeld = hold;
    safe('movement', () => (hold ? LocalPlayer.stopPlayerInput() : LocalPlayer.restorePlayerInput()), undefined);
  }
  const noCast = !!s && (s.restrained || !s.wand || !!s.custody);
  // Other screens (the 3rd eye) switch casting back on when they close, so this is put back every second.
  if (noCast || castingOff) safe('casting', () => LocalPlayer.setCastingEnabled(!noCast), undefined);
  castingOff = noCast;
}
setInterval(apply, 1000);

let hinted = false;
core.on('sb-auror:state', (p: State) => {
  if (!p || typeof p !== 'object') return;
  const was = state;
  state = p;
  apply();
  if (p.restrained && p.struggle && !was?.restrained && !hinted) { hinted = true; notify(t('auror.client.struggleHint')); }
  if (!p.restrained) hinted = false;
  if (p.officer) defineOfficeKey(p.key);
  if (view.open && !p.powers.length) closeOffice();
});

/* ---------------- struggling ---------------- */

let lastStruggle = 0;
const onSpace = () => {
  if (!state?.struggle || Date.now() - lastStruggle < 1500) return;
  if (typeof Chat !== 'undefined' && safe('chat', () => Chat.isOpen(), false)) return;
  lastStruggle = Date.now();
  core.callbacks.trigger<{ ok: boolean; reason?: string }>('sb-auror:struggle').then((r) => { if (r && !r.ok && r.reason) notify(r.reason, 'error'); }).catch(() => { /* too quick */ });
};
if (typeof Key !== 'undefined') {
  for (const k of ['space', 'spacebar']) if (safe(`bind ${k}`, () => Key.bind(k, 'down', onSpace), false)) break;
}

/* ---------------- the Auror Office ---------------- */

const view = createManagedView(core, {
  resource: 'sb-auror', name: 'office', url: URL, zIndex: 45,
  onRevoked: () => closeOffice(),
  onReset: () => { /* the page is fresh: it opens closed */ },
});

let keyDefined = '';
function defineOfficeKey(key: string) {
  if (keyDefined === key || typeof Keybinds === 'undefined') return;
  keyDefined = key;
  safe('office key', () => Keybinds.define('auror', { label: 'Auror Office (officers)', category: 'Spell-Box', key }), undefined);
}

async function openOffice(p: { tab?: string; citizenId?: string } = {}) {
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; state?: unknown }>('sb-auror:office');
    if (!r?.ok) { if (r?.reason) notify(r.reason, 'error'); return; }
    view.emit('open', { state: r.state, tab: p.tab ?? null, citizenId: p.citizenId ?? null });
    view.take('screen', 'Auror Office');
  } catch { /* too quick, or not loaded */ }
}

function closeOffice() {
  view.emit('close');
  view.give();
}

core.on('sb-auror:open', (p: { tab?: string; citizenId?: string }) => { void openOffice(p ?? {}); });
if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'auror') return;
    if (view.open) closeOffice(); else void openOffice();
  });
}

const ALLOWED = new Set(['office', 'reportSuspect', 'reportClose', 'reportOpen', 'reportFile', 'evidenceAttach', 'evidenceSettle', 'charge', 'warrant', 'closeWarrant', 'record', 'lookup', 'search', 'free', 'pardon', 'backup', 'promote', 'dismiss', 'recruit']);
view.on('call', async (p: { id?: number; name?: string; input?: unknown }) => {
  if (typeof p?.id !== 'number' || !ALLOWED.has(String(p.name))) return;
  let result: unknown;
  try { result = await core.callbacks.trigger(`sb-auror:${p.name}`, p.input ?? {}); } catch (e) { result = { ok: false, reason: String((e as Error)?.message ?? e) }; }
  view.emit('reply', { id: p.id, result });
});
view.on('close', () => closeOffice());

/* ---------------- calls for backup ---------------- */

core.on('sb-auror:backup', (p: { key?: string; x?: number; y?: number; z?: number; label?: string; seconds?: number }) => {
  if (!p?.key || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return;
  const key = String(p.key);
  if (!safe('backup marker', () => Blips.setMarker(key, p.x!, p.y!, p.z!, undefined, String(p.label ?? ''), true, true), false)) return;
  setTimeout(() => safe('backup marker off', () => Blips.remove(key), false), Math.max(10, Number(p.seconds) || 180) * 1000);
});

// Back to character select: nothing of this character stays on.
core.on('characters', () => {
  state = null;
  apply();
  closeOffice();
});

// A resource restart (or this script arriving late) asks for the state itself.
core.callbacks.trigger('sb-auror:hello').catch(() => { /* no character yet: it comes when one loads */ });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  auror: liveKey('auror', keyDefined || null),
}));
