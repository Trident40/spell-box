import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-spells.
catchErrors('sb-spells');

/*
 * sb-spells client: applies the spell locks the server sends, plays the game's own spell lesson
 * when a spell is learned, keeps the list of known spells handy for other client scripts, and
 * shows the spellbook (the spellbook key, or /spells).
 */

const core = getSpellBoxClient();
let known: string[] = [];

/** The game names a spell's lock Spell_<name>, e.g. Spell_Stupefy. */
const lockId = (spell: string) => `Spell_${spell}`;

/* ---------------- locks ---------------- */

/**
 * What this client has unlocked so far. Taking a spell out of the unlock list doesn't lock it
 * again on its own, so anything unlocked before and missing now (a revoke, or switching to a
 * character who never learned it) is relocked explicitly.
 */
const unlocked = new Set<string>();
let retry: ReturnType<typeof setTimeout> | null = null;
let tries = 0;

function applyPolicy(relock: string[]) {
  if (retry) { clearTimeout(retry); retry = null; }
  const gone = new Set(relock);
  for (const s of unlocked) if (!known.includes(s)) gone.add(s);
  if (typeof Spells === 'undefined') return;
  try {
    Spells.setPolicy(known.map(lockId), undefined, [...gone].map(lockId));
    unlocked.clear();
    for (const s of known) unlocked.add(s);
    tries = 0;
  } catch (e) {
    // Usually the game isn't ready for it yet (still loading in): try again shortly, for a while.
    if (++tries <= 15) retry = setTimeout(() => applyPolicy([...gone]), 2000);
    else console.warn('[sb-spells] could not apply the spell policy', e);
  }
}

core.on('spellPolicy', ({ lock, known: list, relock }: { lock?: boolean; known?: string[]; relock?: string[] }) => {
  known = Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  if (!lock) return;
  applyPolicy(Array.isArray(relock) ? relock : []);
});

/* ---------------- lessons ---------------- */

/*
 * The game runs one lesson at a time and only in a quiet moment (no menu open, world loaded).
 * Several spells learned together, or one learned during a cutscene, wait their turn instead of
 * being dropped.
 */
const lessons: string[] = [];
let lessonTimer: ReturnType<typeof setTimeout> | null = null;
let attempts = 0;

/** The lesson's exact name as the game lists it ("revelio" finds "Revelio"), or null if it has none. */
function lessonFor(spell: string): string | null {
  if (typeof SpellLearning === 'undefined') return null;
  try {
    const lower = spell.toLowerCase();
    return SpellLearning.supportedSpells().find((s) => s.toLowerCase() === lower) ?? null;
  } catch { return null; }
}

function nextLesson(delay = 0) {
  if (lessonTimer || !lessons.length) return;
  lessonTimer = setTimeout(() => {
    lessonTimer = null;
    const spell = lessons[0];
    if (!spell || typeof SpellLearning === 'undefined') return;
    try {
      // Ours is still running: spellLearningFinished brings us back, and this check covers a missed one.
      if (SpellLearning.state()) { nextLesson(5000); return; }
      const r = SpellLearning.start(spell);
      if (r.started) { lessons.shift(); attempts = 0; return; }
      // Busy (a menu, a cutscene, still loading): try again in a few seconds, for about two minutes.
      if (++attempts > 40) { console.warn(`[sb-spells] gave up on the lesson for ${spell}: ${r.reason ?? 'refused'}`); lessons.shift(); attempts = 0; }
      nextLesson(3000);
    } catch (e) {
      console.warn(`[sb-spells] couldn't play the lesson for ${spell}`, e);
      lessons.shift();
      attempts = 0;
      nextLesson(1000);
    }
  }, delay);
}

core.on('learnSpell', ({ spell }: { spell?: string }) => {
  if (!spell) return;
  const lesson = lessonFor(spell);
  if (!lesson || lessons.includes(lesson)) return;
  lessons.push(lesson);
  nextLesson(lessons.length === 1 ? 0 : 1500);
});

if (typeof Events !== 'undefined') {
  try { Events.on('spellLearningFinished', () => nextLesson(1500)); } catch { /* older client: the retry timer covers it */ }
}

// Back to character select: the next character's lessons are their own.
core.on('characters', () => {
  lessons.length = 0;
  attempts = 0;
  if (lessonTimer) { clearTimeout(lessonTimer); lessonTimer = null; }
});

/* ---------------- the spellbook ---------------- */

const URL = 'fw://resources/sb-spells/dist/ui/index.html';
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-spells] ${what} failed`, e); return fallback; }
};

let bookOpen = false;
const view = createManagedView(core, {
  resource: 'sb-spells', name: 'spellbook', url: URL, zIndex: 17,
  onRevoked: () => closeBook(),
  onReset: () => { bookOpen = false; },
});

function showBook(data: { view?: unknown } | undefined) {
  if (view.id < 0 || !data?.view) return;
  view.emit(bookOpen ? 'update' : 'open', data.view);
  if (!bookOpen) { bookOpen = true; view.take('screen', 'spellbook'); }
}

function closeBook() {
  if (!bookOpen) return;
  bookOpen = false;
  view.emit('close');
  view.give();
}

const fetchBook = async () => {
  try { showBook(await core.callbacks.trigger<{ view?: unknown }>('sb-spells:book')); } catch { /* too quick, or no character yet */ }
};

/* The key is a proper keybind: it sits in Controls and players can move it. B is only the default
   (the server's spells.json can pick another); F8, the obvious one, is the staff noclip key. */
let keyDefined = '';
function defineKey(key: string) {
  if (keyDefined === key || typeof Keybinds === 'undefined') return;
  if (safe('spellbook key', () => { Keybinds.define('spellbook', { label: 'Open spellbook', category: 'Spell-Box', key }); return true; }, false)) keyDefined = key;
}
/** The key the spellbook is on right now, or null when there isn't one. */
const bookKey = (): string | null => (keyDefined && typeof Keybinds !== 'undefined' ? safe('read spellbook key', () => Keybinds.getKey('spellbook'), keyDefined) : null);

let lastToggle = 0;
function toggleBook() {
  // B dismounts. Broom includes transitions but does not cover creature mounts.
  if (!bookOpen && typeof Broom !== 'undefined' && safe('broom', () => Broom.isMounted(), false)) return;
  const now = Date.now();
  if (now - lastToggle < 250) return;
  lastToggle = now;
  if (bookOpen) return closeBook();
  if (!core.getPlayerData()) return;
  // Another Spell-Box screen has the keyboard (the satchel, a shop): leave it alone.
  if (safe('focus report', () => core.focus?.report().owner ?? null, null)) return;
  void fetchBook();
}

defineKey('b');
core.on('spells:key', ({ key }: { key?: string }) => { if (typeof key === 'string' && key) defineKey(key); });
if (typeof Events !== 'undefined') {
  safe('listen for the key', () => Events.on('keybindPressed', (id: string) => { if (id === 'spellbook') toggleBook(); }), undefined);
}

// /spells, the quick menu, or another resource (getSpells().open) opens it from the server.
core.on('spells:open', (data: { view?: unknown; key?: string }) => {
  if (typeof data?.key === 'string' && data.key) defineKey(data.key);
  showBook(data);
});
view.on('close', closeBook);

// A spell learned or forgotten while the book is open: turn to a fresh page.
core.on('spellPolicy', () => { if (bookOpen) void fetchBook(); });
// Character select (logout) closes it.
core.on('characters', closeBook);

Exports.register('spells', { known: () => [...known], isBookOpen: () => bookOpen });
// For sb-menu's Keys list (any resource can offer this): the keys this resource is on right now.
Exports.register('spellboxKeys', () => ({ spellbook: bookKey() }));
