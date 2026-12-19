import { createClientTranslator, createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-login.
catchErrors('sb-login');

/*
 * sb-login client: a full-screen, fully opaque web view over the game until the player has signed
 * in to their Spell-Box account. The game behind it gets no input, no HUD, no nametags and no voice.
 * All the checking happens in sb-core; this only carries the player's answers there and back.
 */

const URL = 'fw://resources/sb-login/dist/ui/index.html';
const core = getSpellBoxClient();
const { t } = createClientTranslator(core, locales);

const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.error(`[sb-login] ${what} failed`, e); return fallback; }
};
const parse = (p: unknown): any => {
  if (typeof p !== 'string') return p ?? {};
  try { return JSON.parse(p); } catch { return {}; }
};

let shown = false;
let held = false;
/** Signed in and handed back: the view is gone and this script has nothing left to do. */
let finished = false;
let failsafe: ReturnType<typeof setTimeout> | undefined;

// Above everything else and up from the first frame, so the world never shows before the screen.
// Input goes through sb-core's focus manager like every other screen: it is the only thing that
// focuses a view, and it takes input back the moment a character loads.
const view = createManagedView(core, {
  resource: 'sb-login', name: 'login', url: URL, zIndex: 100,
  // If the page ever has to be rebuilt, it gets its screen back instead of a veil that never lifts.
  replay: ['login'],
  onRevoked: () => finish(),
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);

/* ---- holding the game still behind the screen ---- */

let hudGroups: string[] = [];
let hudHidden = false;
let voice: number | null = null;

function hold() {
  if (held) return;
  held = true;
  // No Game.lockControls anywhere in Spell-Box: a focused view already gets the mouse and keys.
  hudGroups = safe('hud groups', () => Hud.groups(), [] as string[]).filter((g) => safe('hideGroup', () => Hud.hideGroup(g), false));
  hudHidden = safe('hud', () => Hud.setVisible(false), false);
  safe('nametags', () => Nametags.setVisible(false), undefined);
  voice = safe('voice volume', () => Voice.getVolume(), null);
  if (voice !== null) safe('mute voice', () => Voice.setVolume(0), undefined);
}

function release() {
  if (!held) return;
  held = false;
  for (const g of hudGroups.splice(0)) safe('showGroup', () => Hud.showGroup(g), false);
  if (hudHidden) { safe('hud', () => Hud.setVisible(true), false); hudHidden = false; }
  safe('nametags', () => Nametags.setVisible(true), undefined);
  if (voice !== null) { const v = voice; safe('voice volume', () => Voice.setVolume(v), undefined); voice = null; }
}

const show = () => {
  if (finished || view.id < 0) return;
  shown = true;
  view.take('gate', 'signing in');
  hold();
};

/**
 * Signed in (or sb-core never answered): give the game back and throw the view away. A view that
 * no longer exists can't keep the mouse, the keyboard or a text box's focus, and the login screen
 * is never needed twice in one visit.
 */
function finish() {
  if (finished) return;
  finished = true;
  shown = false;
  clearTimeout(failsafe);
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  pending.clear();
  view.give();
  view.destroy();
  release();
}

/* ---- the screen's requests, carried to sb-core and back ---- */

const ACTIONS = new Set(['register', 'signin', 'pin', 'forgot', 'setup']);
/** How long to wait for sb-core before telling the player the castle didn't answer. */
const ANSWER_MS = 15_000;
let nextId = 1;
/** Requests out to sb-core, by our id: the page's own number, to hand back with the answer. */
const pending = new Map<number, number | undefined>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

const reply = (id: number, r: Record<string, unknown>) => {
  if (!pending.has(id)) return;
  const rid = pending.get(id);
  pending.delete(id);
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (!finished) emit('authResult', rid === undefined ? r : { ...r, rid });
};

show();

// If sb-core never answers (missing, or crashed), don't leave the player staring at a veil forever.
let heard = false;
failsafe = setTimeout(() => { if (!heard) finish(); }, 30_000);

if (view.id >= 0) {
  Events.on('spellbox:authr', (raw: unknown) => {
    const msg = parse(raw) as { id?: unknown; ok?: unknown; error?: unknown; field?: unknown; retryAfter?: unknown };
    if (typeof msg.id !== 'number') return;
    // Only what the page uses goes through.
    const r: Record<string, unknown> = { ok: msg.ok === true };
    if (typeof msg.error === 'string') r.error = msg.error;
    if (msg.field === 'username' || msg.field === 'password' || msg.field === 'pin') r.field = msg.field;
    if (typeof msg.retryAfter === 'number' && msg.retryAfter > 0) r.retryAfter = Math.ceil(msg.retryAfter);
    reply(msg.id, r);
  });

  view.on('auth', (req: Record<string, unknown>) => {
    if (finished) return;
    const rid = typeof req.rid === 'number' && Number.isSafeInteger(req.rid) ? req.rid : undefined;
    const action = String(req.action ?? '');
    const id = nextId++;
    pending.set(id, rid);
    if (!ACTIONS.has(action)) return reply(id, { ok: false, error: t('login.didNotWork') });
    // One request at a time: sb-core would only say "busy" to a second one anyway.
    if (pending.size > 1) return reply(id, { ok: false, error: '' });
    timers.set(id, setTimeout(() => reply(id, { ok: false, error: t('login.noAnswer') }), ANSWER_MS));
    Events.emitServer('spellbox:auth', {
      id,
      action,
      username: typeof req.username === 'string' ? req.username.slice(0, 32) : undefined,
      password: typeof req.password === 'string' ? req.password.slice(0, 128) : undefined,
      pin: typeof req.pin === 'string' ? req.pin.slice(0, 12) : undefined,
    });
  });

  // The page finished its "gates open" moment: hand the game back.
  view.on('finished', () => finish());
  view.on('quit', () => safe('quit', () => Game.quit(), undefined));
}

// A character loaded: whatever happened to the page, the gate is certainly done.
core.on('data', () => finish());

core.on('login', (p: { screen?: string }) => {
  heard = true;
  clearTimeout(failsafe);
  if (p.screen === 'done') {
    if (!shown) return;
    emit('unlocked', p); // the page plays its exit and calls back with 'finished'
    view.give(); // the gates are opening: the screen underneath can have the mouse already
    setTimeout(finish, 4000); // in case the page never does
    return;
  }
  show();
  emit('login', p);
});
