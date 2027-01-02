import { catchErrors, createManagedView, getSpellBoxClient, getSpellBoxUi, type ManagedView } from '@spellbox/sdk';
import { spellKey, type VoiceCastState } from '../shared.js';
import { WORDS } from '../words.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-voicecast.
catchErrors('sb-voicecast');

/*
 * sb-voicecast client: listens for the incantations this character may say, and when one is heard
 * asks the server before the wand moves.
 *
 * Who listens is the server's choice (config `engine`):
 *  - spellbox: our own page (ui/app.ts) hears the microphone, only while the player is talking in
 *    voice chat (push to talk held) or, in hold mode, while the voice casting key is down. The
 *    speech model runs on this PC; all that leaves the page is the spell's name.
 *  - game: the game's own speech feature does the hearing and hands us the spell's name.
 *
 * Nothing here is trusted by the server: the list we listen for is only there so nobody bothers
 * with words that would be refused anyway.
 */

const core = getSpellBoxClient();
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-voicecast] ${what} failed`, e); return fallback; }
};

let state: VoiceCastState | null = null;
/** A character is in play (the server sends the state when one loads). */
let inPlay = false;
/** Hold mode: the key is down. */
let held = false;
/** Waiting for the server's answer on a word. One at a time. */
let pending = false;

/** Our own recogniser does the listening (the default), not the game's. */
const own = () => !!state && state.engine !== 'game';
/** A client too old to have Speech at all. */
const hasSpeech = () => typeof Speech !== 'undefined';
/** What our page last said about the microphone and the speech engine. */
let page = { mic: 'off', engine: 'off', detail: '' };
/** It can hear them: our microphone and engine are up, or the game's speech feature is. */
const available = () => (own()
  ? page.mic === 'ok' && page.engine === 'ready'
  : hasSpeech() && safe('speech check', () => Speech.isAvailable(), false));
/** Voice casting is switched on for a character in play. */
const armed = () => !!state?.on && inPlay;
const wanted = () => armed() && (state!.mode === 'toggle' || held);
/** A word heard now may be cast. Ours arrives a moment after they stop talking, key already up. */
const open = () => (own() ? armed() : wanted());

/** config `debug`: say what's going on, in English, for whoever is setting the server up. */
const debug = (message: string) => {
  if (!state?.debug) return;
  console.log(`[sb-voicecast] ${message}`);
  safe('debug toast', () => getSpellBoxUi()?.notify(`Voice casting: ${message}`, 'info'), undefined);
};

/* ---------------- listening ---------------- */

/** Every incantation there is to hear: ours and the owner's, or the game's. */
function everyWord(): string[] {
  if (!state) return [];
  if (own()) return [...new Set([...Object.keys(WORDS), ...Object.keys(state.words)])];
  return hasSpeech() ? safe('read incantations', () => Speech.incantations(), [] as string[]) : [];
}

/** The ones this character may say right now. */
function allowedIds(): string[] {
  if (!state) return [];
  const known = state.spells ? new Set(state.spells) : null;
  const blocked = new Set(state.blocked);
  return everyWord().filter((id) => { const k = spellKey(id); return !blocked.has(k) && (!known || known.has(k)); });
}

/* Our own recogniser: a page nobody sees, made the first time voice casting is switched on. */

const URL = 'fw://resources/sb-voicecast/dist/ui/index.html';
let view: ManagedView | null = null;
let pageSetup = '';
/** They've been told what the game's microphone prompt is for (or never needed telling). */
let explained = false;
let explainTimer: ReturnType<typeof setTimeout> | null = null;
let talking = false;
let sentTalk = false;

function ensureView(): ManagedView {
  if (view) return view;
  view = createManagedView(core, { resource: 'sb-voicecast', name: 'listener', url: URL, zIndex: 1, onReset: () => { pageSetup = ''; sentTalk = false; page = { mic: 'off', engine: 'off', detail: '' }; refresh(); } });
  view.on('vc:status', (s: { mic?: unknown; engine?: unknown; detail?: unknown }) => {
    const next = { mic: String(s.mic ?? 'off'), engine: String(s.engine ?? 'off'), detail: String(s.detail ?? '') };
    const changed = next.mic !== page.mic || next.engine !== page.engine;
    const failed = (next.mic === 'failed' && page.mic !== 'failed') || (next.engine === 'failed' && page.engine !== 'failed');
    page = next;
    // The first ask of a session is the game's own "Allow?" prompt. Say what it's for, unless it's over at once.
    if (next.mic === 'asking' && !explained && !explainTimer) {
      explainTimer = setTimeout(() => {
        explainTimer = null;
        if (page.mic !== 'asking' || explained || !armed()) return;
        explained = true;
        if (state!.labels.allow) safe('notify', () => getSpellBoxUi()?.notify(state!.labels.allow, 'info'), undefined);
      }, 1200);
    }
    if (next.mic === 'ok') explained = true;
    if (changed) debug(`microphone ${page.mic}, speech engine ${page.engine}${page.detail ? ` (${page.detail})` : ''}`);
    // Switched on, but we can't hear them: say why once, instead of leaving them shouting at a deaf wand.
    if (failed && armed() && state!.labels.unavailable) safe('notify', () => getSpellBoxUi()?.notify(state!.labels.unavailable, 'warning'), undefined);
    showHud();
  });
  view.on('vc:mic', (e: { ms?: unknown }) => debug(`the microphone took ${Number(e.ms) || 0} ms to open`));
  view.on('vc:heard', (e: { id?: unknown; text?: unknown; score?: unknown; ms?: unknown }) => {
    debug(`heard "${String(e.text ?? '')}", that's ${String(e.id)} (${Math.round(Number(e.score) * 100)}% sure, ${Number(e.ms) || 0} ms)`);
    void heard(e.id, true);
  });
  view.on('vc:missed', (e: { text?: unknown; closest?: unknown; score?: unknown; why?: unknown }) => {
    if (e.text) debug(`heard "${String(e.text)}", not a spell you can say (closest: ${String(e.closest ?? 'none')}, ${Math.round(Number(e.score) * 100)}% sure)`);
    else debug(e.why === 'long' ? 'that was too long to be an incantation' : e.why === 'silent' ? 'heard nothing but silence from the microphone' : e.why === 'engine' ? 'the speech engine is not ready yet' : 'heard no words');
  });
  return view;
}

/** Tell the page whether they're talking: in voice chat, or (hold mode) with the key down. */
function sendTalk() {
  const on = own() && armed() && (state!.mode === 'hold' ? held : talking);
  if (on === sentTalk || !view) return;
  sentTalk = on;
  view.emit('vc:talk', { on });
}

function refreshOwn() {
  const on = own() && armed();
  // Nothing to switch off if it was never switched on.
  if (!on && !view) return;
  const ids = on ? allowedIds() : [];
  const setup = { on, allowed: ids, words: state?.words ?? {}, strictness: state?.strictness ?? 0.7, keepOpen: state?.microphone === 'open', label: state?.labels.listening ?? '', plaque: state?.hud !== false };
  const key = JSON.stringify(setup);
  if (key !== pageSetup) {
    pageSetup = key;
    ensureView().emit('vc:setup', setup);
    if (on) debug(`listening for ${ids.length} of ${everyWord().length} words while you ${state!.mode === 'hold' ? 'hold the voice casting key' : 'talk in voice chat'}`);
  }
  if (on && typeof Voice !== 'undefined') talking = safe('voice check', () => Voice.isTalking(), talking);
  sendTalk();
}

let listeningFor = '';
function refreshGame() {
  if (!hasSpeech()) {
    if (!own() && wanted()) debug('this game client has no speech feature');
    return;
  }
  const ids = !own() && wanted() ? allowedIds() : [];
  const key = ids.join('|');
  if (key === listeningFor) return;
  listeningFor = safe('listen', () => { if (ids.length) Speech.listen(ids); else Speech.stop(); return key; }, '');
  if (!own() && wanted()) debug(`listening for ${ids.length} of ${everyWord().length} words${listeningFor === key ? '' : ' (listen failed)'}, ${available() ? 'the game can hear you' : 'the game can NOT hear you (speech model, voice chat or microphone)'}`);
}

function refresh() {
  refreshOwn();
  refreshGame();
  showHud();
}

/* ---------------- the HUD line ---------------- */

let hudShown = '';
let hudTimer: ReturnType<typeof setTimeout> | null = null;
function showHud() {
  const on = !!state && state.hud && (own() ? armed() : wanted());
  const entry = on ? { title: available() ? state!.labels.listening : state!.labels.waiting, icon: 'wand' } : null;
  const key = entry ? entry.title : '';
  if (key !== hudShown) {
    hudShown = key;
    safe('hud line', () => getSpellBoxUi()?.track('voicecast', entry), undefined);
  }
  // A microphone plugged in, voice chat switched on in settings: the line catches up on its own.
  if (hudTimer) { clearTimeout(hudTimer); hudTimer = null; }
  if (on) hudTimer = setTimeout(showHud, 3000);
}

/* ---------------- casting ---------------- */

const fizzle = () => { if (state?.fizzle && typeof Spells !== 'undefined') safe('fizzle', () => Spells.fizzle(), false); };

/** Still cooling down in the game's own book: no need to ask the server. */
function cooling(key: string): boolean {
  if (typeof Spells === 'undefined') return false;
  return safe('read cooldowns', () => Spells.cooldowns().some((c) => spellKey(c.spell) === key && c.remaining > 0.25), false);
}

function fire(id: string): boolean {
  if (typeof Spells === 'undefined') return false;
  // By name, with the cast gesture, whatever is on the spell diamond.
  if (safe('cast', () => Spells.castRecord(id), null)?.accepted) return true;
  // Not a name the wand takes: if it's on the diamond, tap its slot instead.
  const key = spellKey(id);
  const slot = safe('read loadout', () => Spells.loadout(), null)?.slots.findIndex((s) => !!s && spellKey(s) === key) ?? -1;
  return slot >= 0 && !!safe('cast slot', () => Spells.cast(slot), null)?.accepted;
}

async function heard(id: unknown, quiet = false) {
  if (typeof id === 'string' && (!quiet || !open() || pending)) debug(`heard "${id}"${!open() ? ' while not listening' : pending ? ' while still waiting on the last word' : ''}`);
  if (typeof id !== 'string' || !open() || pending) return;
  // A Spell-Box screen has the keyboard (the satchel, a shop): they're talking, not duelling.
  if (safe('focus report', () => core.focus?.report().owner ?? null, null)) return debug('ignored, a screen is open');
  if (cooling(spellKey(id))) { debug(`${id} is still cooling down`); return fizzle(); }
  pending = true;
  let answer: { ok?: boolean; reason?: string } | null = null;
  try { answer = await core.callbacks.trigger<{ ok?: boolean; reason?: string }>('sb-voicecast:cast', { id }, 3000); }
  catch { /* too quick, or the server didn't answer in time: the word is dropped */ }
  finally { pending = false; }
  if (!answer) return debug('the server did not answer');
  if (answer.ok) {
    const cast = open() && fire(id);
    debug(cast ? `cast ${id}` : `the server said yes, but the wand would not cast ${id}`);
    if (!cast) fizzle();
    return;
  }
  debug(`the server refused ${id}: ${answer.reason ?? 'no reason'}`);
  if (answer.reason !== 'off' && answer.reason !== 'tooSoon') fizzle();
}

if (typeof Events !== 'undefined') {
  // The game hands the event over as an object, or as the same thing in a JSON string.
  safe('listen for incantations', () => Events.on('incantation', (e: unknown) => {
    let word: unknown = e;
    if (typeof word === 'string') { try { word = JSON.parse(word); } catch { word = { id: word }; } }
    const id = (word as { id?: unknown } | null)?.id;
    if (own()) return;
    if (typeof id !== 'string') debug(`the game reported a word we couldn't read: ${safe('show', () => JSON.stringify(e), '?')}`);
    void heard(id);
  }), undefined);
}

/* ---------------- the key ---------------- */

let keyDefined = '';
function defineKey(key: string, label: string) {
  if (typeof Keybinds === 'undefined') return;
  if (!key) {
    if (keyDefined) { safe('remove key', () => Keybinds.undefine('voicecast'), undefined); keyDefined = ''; }
    return;
  }
  const id = `${key}|${label}`;
  if (keyDefined === id) return;
  if (safe('voice casting key', () => { Keybinds.define('voicecast', { label, category: 'Spell-Box', key }); return true; }, false)) keyDefined = id;
}

let lastPress = 0;
function pressed() {
  if (!state || !inPlay) return;
  if (state.mode === 'hold') { held = true; refresh(); return; }
  const now = Date.now();
  if (now - lastPress < 400) return;
  lastPress = now;
  void core.callbacks.trigger('sb-voicecast:toggle').catch(() => { /* too quick */ });
}
function released() {
  if (!held) return;
  held = false;
  refresh();
}

if (typeof Events !== 'undefined') {
  safe('listen for the key', () => Events.on('keybindPressed', (id: string) => { if (id === 'voicecast') pressed(); }), undefined);
  safe('listen for the key going up', () => Events.on('keybindReleased', (id: string) => { if (id === 'voicecast') released(); }), undefined);
  // Push to talk going down and up (or, on voice activation, them starting and stopping).
  safe('listen for talking', () => Events.on('voiceStart', () => { talking = true; sendTalk(); }), undefined);
  safe('listen for talking to stop', () => Events.on('voiceStop', () => { talking = false; sendTalk(); }), undefined);
}

/* ---------------- the server's word ---------------- */

core.on('voicecast:state', (next: VoiceCastState) => {
  if (!next || typeof next !== 'object') return;
  const wasOn = !!state?.on;
  state = {
    on: !!next.on, engine: next.engine === 'game' ? 'game' : 'spellbox',
    strictness: typeof next.strictness === 'number' ? next.strictness : 0.7,
    words: next.words && typeof next.words === 'object' ? next.words : {},
    microphone: next.microphone === 'open' ? 'open' : 'talking',
    mode: next.mode === 'hold' ? 'hold' : 'toggle', key: typeof next.key === 'string' ? next.key : '',
    spells: Array.isArray(next.spells) ? next.spells.filter((s) => typeof s === 'string') : null,
    blocked: Array.isArray(next.blocked) ? next.blocked.filter((s) => typeof s === 'string') : [],
    fizzle: next.fizzle !== false, hud: next.hud !== false, debug: next.debug === true,
    labels: { ...{ key: 'Voice casting', listening: 'Wand listening', waiting: "Wand can't hear you", unavailable: '', allow: '' }, ...next.labels },
  };
  inPlay = true;
  if (state.mode !== 'hold') held = false;
  defineKey(state.key, state.labels.key);
  refresh();
  // Switched on, but the game can't hear them: say why once, instead of leaving them shouting at a deaf wand.
  // (Our own page says so itself once it knows; the microphone takes a moment to open.)
  if (!own() && state.on && !wasOn && !available() && state.labels.unavailable) {
    safe('notify', () => getSpellBoxUi()?.notify(state!.labels.unavailable, 'warning'), undefined);
  }
});

// Back to character select: the next character has their own spells and their own switch.
core.on('characters', () => {
  inPlay = false;
  held = false;
  state = state ? { ...state, on: false } : null;
  refresh();
});

if (typeof Events !== 'undefined') {
  safe('listen for stop', () => Events.on('resourceStop', (name: string) => {
    if (name !== 'sb-voicecast') return;
    inPlay = false;
    refresh();
    view?.destroy();
    view = null;
  }), undefined);
}

Exports.register('voicecast', { isListening: () => (own() ? armed() && available() : wanted() && !!listeningFor), isAvailable: available });
// For sb-menu's Keys list: the key voice casting is on right now.
Exports.register('spellboxKeys', () => ({
  voicecast: keyDefined && typeof Keybinds !== 'undefined' ? safe('read key', () => Keybinds.getKey('voicecast'), null) : null,
}));
