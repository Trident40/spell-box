import { catchErrors, getSpellBoxClient, getSpellBoxUi } from '@spellbox/sdk';
import { spellKey, type VoiceCastState } from '../shared.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-voicecast.
catchErrors('sb-voicecast');

/*
 * sb-voicecast client: asks the game to listen for the incantations this character may say, and
 * when one is heard asks the server before the wand moves. The game does the hearing (on the
 * voice chat microphone, on this PC); all we ever get is the spell's name.
 *
 * Nothing here is trusted by the server: the list we listen for is only there so the game doesn't
 * bother with words that would be refused anyway.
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

/** A client too old to have Speech at all. */
const hasSpeech = () => typeof Speech !== 'undefined';
/** The speech model is installed, voice chat is on and there's a microphone. */
const available = () => hasSpeech() && safe('speech check', () => Speech.isAvailable(), false);
const wanted = () => !!state?.on && inPlay && (state.mode === 'toggle' || held);

/** config `debug`: say what's going on, in English, for whoever is setting the server up. */
const debug = (message: string) => {
  if (!state?.debug) return;
  console.log(`[sb-voicecast] ${message}`);
  safe('debug toast', () => getSpellBoxUi()?.notify(`Voice casting: ${message}`, 'info'), undefined);
};

/* ---------------- listening ---------------- */

/** The game's incantations this character may say right now. */
function allowedIds(): string[] {
  if (!state || !hasSpeech()) return [];
  const known = state.spells ? new Set(state.spells) : null;
  const blocked = new Set(state.blocked);
  return safe('read incantations', () => Speech.incantations(), [] as string[])
    .filter((id) => { const k = spellKey(id); return !blocked.has(k) && (!known || known.has(k)); });
}

let listeningFor = '';
function refresh() {
  const ids = wanted() ? allowedIds() : [];
  const key = ids.join('|');
  if (key !== listeningFor && hasSpeech()) {
    listeningFor = safe('listen', () => { if (ids.length) Speech.listen(ids); else Speech.stop(); return key; }, '');
    if (wanted()) debug(`listening for ${ids.length} of ${safe('count', () => Speech.incantations().length, 0)} words${listeningFor === key ? '' : ' (listen failed)'}, ${available() ? 'the game can hear you' : 'the game can NOT hear you (speech model, voice chat or microphone)'}`);
  }
  if (wanted() && !hasSpeech()) debug('this game client has no speech feature');
  showHud();
}

/* ---------------- the HUD line ---------------- */

let hudShown = '';
let hudTimer: ReturnType<typeof setTimeout> | null = null;
function showHud() {
  const on = !!state && state.hud && wanted();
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

async function heard(id: unknown) {
  if (typeof id === 'string') debug(`heard "${id}"${!wanted() ? ' while not listening' : pending ? ' while still waiting on the last word' : ''}`);
  if (typeof id !== 'string' || !wanted() || pending) return;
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
    const cast = wanted() && fire(id);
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
}

/* ---------------- the server's word ---------------- */

core.on('voicecast:state', (next: VoiceCastState) => {
  if (!next || typeof next !== 'object') return;
  const wasOn = !!state?.on;
  state = {
    on: !!next.on, mode: next.mode === 'hold' ? 'hold' : 'toggle', key: typeof next.key === 'string' ? next.key : '',
    spells: Array.isArray(next.spells) ? next.spells.filter((s) => typeof s === 'string') : null,
    blocked: Array.isArray(next.blocked) ? next.blocked.filter((s) => typeof s === 'string') : [],
    fizzle: next.fizzle !== false, hud: next.hud !== false, debug: next.debug === true,
    labels: { ...{ key: 'Voice casting', listening: 'Wand listening', waiting: "Wand can't hear you", unavailable: '' }, ...next.labels },
  };
  inPlay = true;
  if (state.mode !== 'hold') held = false;
  defineKey(state.key, state.labels.key);
  refresh();
  // Switched on, but the game can't hear them: say why once, instead of leaving them shouting at a deaf wand.
  if (state.on && !wasOn && !available() && state.labels.unavailable) {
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
  }), undefined);
}

Exports.register('voicecast', { isListening: () => wanted() && !!listeningFor, isAvailable: available });
// For sb-menu's Keys list: the key voice casting is on right now.
Exports.register('spellboxKeys', () => ({
  voicecast: keyDefined && typeof Keybinds !== 'undefined' ? safe('read key', () => Keybinds.getKey('voicecast'), null) : null,
}));
