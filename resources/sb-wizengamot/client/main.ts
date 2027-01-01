import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-wizengamot.
catchErrors('sb-wizengamot');

/*
 * sb-wizengamot client. The server decides everything; this side only draws the court's papers
 * (the list, a case file, the bench) and passes what's clicked to the server.
 */

const URL = 'fw://resources/sb-wizengamot/dist/ui/index.html';
const core = getSpellBoxClient();

declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-wizengamot] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};
const notify = (text: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = safe('sb-ui', () => getSpellBoxUi(), undefined);
  if (ui) safe('notify', () => ui.notify(text, kind), undefined); else safe('notify', () => Game.notify(text), undefined);
};

let generation = 0;
const view = createManagedView(core, {
  resource: 'sb-wizengamot', name: 'court', url: URL, zIndex: 45,
  onRevoked: () => closeCourt(),
  onReset: () => { generation++; },
});

// Only court staff and advocates get a key. Everyone else has /court and the quick menu.
let keyDefined = '';
let courtKeyVisible = false;
core.on('sb-wizengamot:me', (p: { staff?: boolean; key?: string }) => {
  const key = String(p?.key ?? '');
  courtKeyVisible = !!p?.staff && !!key;
  if (!p?.staff || !key || keyDefined === key || typeof Keybinds === 'undefined') return;
  keyDefined = key;
  safe('court key', () => Keybinds.define('court', { label: 'Wizengamot papers (court staff)', category: 'Spell-Box', key }), undefined);
});

async function openCourt(p: { tab?: string; citizenId?: string; name?: string; ref?: string } = {}) {
  const opening = ++generation;
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; state?: unknown }>('sb-wizengamot:state');
    if (opening !== generation) return;
    if (!r?.ok) { if (r?.reason) notify(r.reason, 'error'); return; }
    view.emit('open', { state: r.state, tab: p.tab ?? null, citizenId: p.citizenId ?? null, name: p.name ?? null, ref: p.ref ?? null });
    view.take('screen', 'Wizengamot');
  } catch { /* too quick, or not loaded */ }
}

function closeCourt() {
  generation++;
  view.emit('close');
  view.give();
}

core.on('sb-wizengamot:open', (p: { tab?: string; citizenId?: string; name?: string; ref?: string }) => { void openCourt(p ?? {}); });
// Something changed while the papers were open (an advocate was taken on, say): the page reads it again.
core.on('sb-wizengamot:changed', (p: { ref?: string }) => { if (view.open) view.emit('changed', { ref: p?.ref ?? null }); });
if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'court') return;
    if (view.open) closeCourt(); else void openCourt();
  });
}

const ALLOWED = new Set(['state', 'case', 'file', 'appeal', 'take', 'appoint', 'drop', 'schedule', 'summon', 'exhibit', 'rule', 'withdraw', 'dismiss', 'open', 'stage', 'order', 'chains', 'note', 'object', 'objection', 'vote', 'adjourn', 'contempt', 'remove', 'verdict', 'promote', 'discharge', 'recruit']);
view.on('call', async (p: { id?: number; name?: string; input?: unknown }) => {
  if (typeof p?.id !== 'number' || !ALLOWED.has(String(p.name))) return;
  const session = generation;
  let result: unknown;
  // A vote waits on every member in court, so that one gets longer than the rest.
  try { result = await core.callbacks.trigger(`sb-wizengamot:${p.name}`, p.input ?? {}, p.name === 'vote' ? 130_000 : undefined); } catch (e) { result = { ok: false, reason: String((e as Error)?.message ?? e) }; }
  if (session === generation) view.emit('reply', { id: p.id, result });
});
view.on('close', () => closeCourt());

// Back to character select: nothing of this character stays on.
core.on('characters', () => closeCourt());

// A resource restart (or this script arriving late) asks whether this character gets the key.
core.callbacks.trigger('sb-wizengamot:hello').catch(() => { /* no character yet: it comes when one loads */ });

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  court: courtKeyVisible ? liveKey('court', keyDefined || null) : null,
}));
