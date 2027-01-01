import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-stmungos.
catchErrors('sb-stmungos');

/*
 * sb-stmungos client. The server decides everything; this side only:
 *  - draws the "gravely wounded" screen while the player waits for a Healer, and sends their
 *    wish to be carried to the ward when they hold the key
 *  - draws the Healer's Office and passes its requests to the server
 *  - puts the wounded on a Healer's map
 */

const URL = 'fw://resources/sb-stmungos/dist/ui/index.html';
const core = getSpellBoxClient();

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-stmungos] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined); else safe('notify', () => Game.notify(text), undefined);
};

interface State {
  wounded: { secondsLeft: number; waitLeft: number; healers: number; cause: string; claimedBy: string | null } | null;
  rest: { label: string; secondsLeft: number } | null;
  healer: boolean; powers: string[]; key: string;
}
let generation = 0;
let state: State | null = null;

const view = createManagedView(core, {
  resource: 'sb-stmungos', name: 'office', url: URL, zIndex: 44,
  replay: ['wounded'],
  onRevoked: () => closeOffice(),
  onReset: () => { generation++; /* the page is fresh: the office opens closed, and the wounded screen is replayed */ },
});

/* ---------------- lying wounded ---------------- */

const WARD_KEY = 'e';
core.on('sb-stmungos:state', (p: State) => {
  if (!p || typeof p !== 'object') return;
  if (state && (state.healer !== p.healer || state.powers.some((power) => !p.powers.includes(power)))) closeOffice();
  state = p;
  // The screen is only looked at, never clicked: it takes no mouse or keyboard, so chat still works.
  view.emit('wounded', p.wounded ? { ...p.wounded, key: WARD_KEY.toUpperCase() } : null);
  if (p.healer) defineOfficeKey(p.key);
  if (view.open && !p.powers.length) closeOffice();
});

let lastAsk = 0;
const askForWard = () => {
  if (!state?.wounded || Date.now() - lastAsk < 1500) return;
  if (typeof Chat !== 'undefined' && safe('chat', () => Chat.isOpen(), false)) return;
  lastAsk = Date.now();
  core.callbacks.trigger<{ ok: boolean; reason?: string }>('sb-stmungos:giveUp').then((r) => { if (r && !r.ok && r.reason) notify(r.reason, 'error'); }).catch(() => { /* too quick */ });
};
if (typeof Key !== 'undefined') safe('bind the ward key', () => Key.bind(WARD_KEY, 'down', askForWard), false);

/* ---------------- the Healer's Office ---------------- */

let keyDefined = '';
function defineOfficeKey(key: string) {
  if (keyDefined === key || typeof Keybinds === 'undefined') return;
  keyDefined = key;
  safe('office key', () => Keybinds.define('mungos', { label: "Healer's Office (Healers)", category: 'Spell-Box', key }), undefined);
}

async function openOffice(p: { tab?: string; citizenId?: string } = {}) {
  const ticket = ++generation;
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; state?: unknown }>('sb-stmungos:office');
    if (ticket !== generation) return;
    if (!r?.ok) { if (r?.reason) notify(r.reason, 'error'); return; }
    view.emit('open', { state: r.state, tab: p.tab ?? null, citizenId: p.citizenId ?? null });
    view.take('screen', "Healer's Office");
  } catch { /* too quick, or not loaded */ }
}

function closeOffice() {
  generation++;
  view.emit('close');
  view.give();
}

core.on('sb-stmungos:open', (p: { tab?: string; citizenId?: string }) => { void openOffice(p ?? {}); });
if (typeof Events !== 'undefined') {
  Events.on('resourceStop', (name: string) => {
    if (name !== 'sb-stmungos') return;
    generation++;
    for (const key of [...markers.keys()]) markerOff(key);
    view.destroy();
  });
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'mungos') return;
    if (view.open) closeOffice(); else void openOffice();
  });
}

const ALLOWED = new Set(['office', 'claim', 'admit', 'discharge', 'notes', 'search', 'write', 'draw', 'report', 'promote', 'dismiss', 'recruit']);
view.on('call', async (p: { id?: number; name?: string; input?: unknown }) => {
  if (typeof p?.id !== 'number' || !ALLOWED.has(String(p.name))) return;
  if (!view.open) return;
  const ticket = generation;
  let result: unknown;
  try { result = await core.callbacks.trigger(`sb-stmungos:${p.name}`, p.input ?? {}); } catch (e) { result = { ok: false, reason: String((e as Error)?.message ?? e) }; }
  if (ticket === generation) view.emit('reply', { id: p.id, result });
});
view.on('close', () => closeOffice());

/* ---------------- the wounded, on a Healer's map ---------------- */

const markers = new Map<string, ReturnType<typeof setTimeout>>();
const markerOff = (key: string) => {
  const timer = markers.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  markers.delete(key);
  safe('marker off', () => Blips.remove(key), false);
};
core.on('sb-stmungos:alert', (p: { key?: string; x?: number; y?: number; z?: number; label?: string; seconds?: number }) => {
  if (!p?.key || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return;
  const key = String(p.key);
  markerOff(key);
  if (!safe('marker', () => Blips.setMarker(key, p.x!, p.y!, p.z!, undefined, String(p.label ?? ''), true, true), false)) return;
  markers.set(key, setTimeout(() => markerOff(key), Math.max(10, Number(p.seconds) || 300) * 1000));
});
core.on('sb-stmungos:alertOff', (p: { key?: string }) => { if (p?.key) markerOff(String(p.key)); });

// Back to character select: nothing of this character stays on.
core.on('characters', () => {
  state = null;
  view.emit('wounded', null);
  for (const key of [...markers.keys()]) markerOff(key);
  closeOffice();
});

// A resource restart (or this script arriving late) asks for the state itself.
core.callbacks.trigger('sb-stmungos:hello').catch(() => { /* no character yet: it comes when one loads */ });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  mungos: state?.healer ? liveKey('mungos', state.key) : null,
}));
