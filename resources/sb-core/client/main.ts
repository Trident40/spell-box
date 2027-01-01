import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, focusProblems, SOURCE_LANGUAGE, type ErrorInput, type LanguageState, type PlayerData, type SpellBoxClientApi, type Unsubscribe } from '@spellbox/sdk';
import { createErrorCenter, type ErrorCenter, type ErrorViewState } from './errors.js';
import { createFocusManager } from './focus.js';

// First thing: errors in this script from here on land in the red error box.
let errorCenter: ErrorCenter | undefined;
const earlyErrors: ErrorInput[] = [];
catchErrors('sb-core', (input) => { if (errorCenter) errorCenter.report(input); else if (earlyErrors.length < 20) earlyErrors.push(input); });

/*
 * Client half of sb-core. It draws nothing: it keeps the local copy of the character, runs
 * callbacks, and hands everything the server pushes to whichever resources are listening.
 * sb-ui, sb-characters and sb-spells all hang off this.
 */

let playerData: PlayerData | undefined;
const dataListeners = new Set<(d: PlayerData) => void>();
const listeners = new Map<string, Set<(payload: any) => void>>();
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
let nextId = 1;

const parse = (payload: unknown): any => {
  if (typeof payload !== 'string') return payload;
  try { return JSON.parse(payload); } catch { return undefined; }
};

const safely = (what: string, fn: () => void) => {
  try { fn(); } catch (e) { console.error(`[sb-core] ${what} failed`, e); }
};

// Anything a push arrives for before someone listens is kept (last one per event) and replayed
// on subscribe, so resource start order on the client doesn't matter.
const unheard = new Map<string, unknown>();
/** Set further down: the error reporter asks the server who we are when the screen changes. */
let helloOnPush: (event: string, payload: unknown) => void = () => {};

/* ---- language: the server decides, everything on this side follows ---- */

let language: LanguageState = { lang: SOURCE_LANGUAGE, fallback: SOURCE_LANGUAGE, available: [], choose: false, overrides: {} };
const languageListeners = new Set<(s: LanguageState) => void>();
let detected = false;

/* ---- who has the mouse and keyboard ---- */

const read = <T>(fn: () => T): T | string => { try { return fn(); } catch (e) { return `error: ${(e as Error)?.message ?? e}`; } };

// A key bound with Key.bind only fires while the game (not a page) has input, so a movement key
// arriving here is proof the player can move.
let gameKeysAt: number | null = null;
for (const key of ['w', 'a', 's', 'd']) {
  try { Key.bind(key, 'down', () => { gameKeysAt = Date.now(); }); } catch { /* not a key name this build knows */ }
}

let reportedAt = 0;
const sendReport = (requested: boolean) => {
  const now = Date.now();
  if (!requested && now - reportedAt < 5000) return;
  reportedAt = now;
  safely('focus report', () => Events.emitServer('spellbox:focus', { requested, report: focus.report() }));
};

const focus = createFocusManager({
  now: () => Date.now(),
  later: (fn, ms) => { setTimeout(fn, ms); },
  log: (line) => console.log(`[sb-focus] ${line}`),
  controlsLocked: () => read(() => Game.areControlsLocked()),
  chatOpen: () => read(() => Chat.isOpen()),
  gameKeysAt: () => gameKeysAt,
  trouble: () => setTimeout(() => sendReport(false), 0),
});

/** A while after a character loads: if anything still holds input, the server hears about it. */
const checkAfterLoad = () => {
  for (const ms of [3000, 10_000]) {
    setTimeout(() => {
      if (!playerData) return;
      const report = focus.report();
      console.log(`[sb-focus] after load: ${JSON.stringify(report)}`);
      if (focusProblems(report).length) sendReport(false);
    }, ms);
  }
};

Events.on('spellbox:push', (raw: unknown) => {
  const msg = parse(raw) as { event?: string; payload?: unknown } | undefined;
  if (!msg || typeof msg.event !== 'string') return;
  if (msg.event === 'sbcheck') { sendReport(true); return; }
  if (msg.event === 'lang') {
    const next = msg.payload as LanguageState | undefined;
    if (next && typeof next.lang === 'string') {
      language = next;
      for (const l of languageListeners) safely('onLanguage listener', () => l(language));
    }
    return;
  }
  safely('error reporter', () => helloOnPush(msg.event!, msg.payload));
  // Back at a pre-game screen (first join, or /logout).
  if (msg.event === 'login' || msg.event === 'characters') { playerData = undefined; focus.setInPlay(false); }
  if (msg.event === 'data') {
    // A character is in play: no login or character screen may hold input from here on, and a
    // screen push nobody has read yet is stale.
    unheard.delete('login');
    unheard.delete('signedIn');
    unheard.delete('characters');
    if (!playerData) checkAfterLoad();
    safely('focus manager', () => focus.setInPlay(true));
    playerData = msg.payload as PlayerData;
    for (const l of dataListeners) safely('onPlayerData listener', () => l(playerData!));
  }
  deliver(msg.event, msg.payload);
  // Past the login screen (or there is none). Its own event, so a resource that wants to know
  // doesn't have to listen to 'login': a push nobody has heard yet goes to the first listener
  // only, and that one belongs to the login screen.
  if (msg.event === 'login' && (msg.payload as { screen?: unknown } | null)?.screen === 'done') deliver('signedIn', {});
});

function deliver(event: string, payload: unknown): void {
  const set = listeners.get(event);
  if (!set?.size) { unheard.set(event, payload); return; }
  for (const l of set) safely(`listener for ${event}`, () => l(payload));
}

Events.on('spellbox:cbr', (raw: unknown) => {
  const msg = parse(raw) as { id: number; ok: boolean; result?: unknown; error?: string } | undefined;
  const p = msg && pending.get(msg.id);
  if (!msg || !p) return;
  pending.delete(msg.id);
  clearTimeout(p.timer);
  if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error ?? 'request failed'));
});

function trigger<O>(name: string, input?: unknown, timeoutMs = 10_000): Promise<O> {
  const id = nextId++;
  return new Promise<O>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${name} timed out`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    Events.emitServer('spellbox:cb', { id, name, input });
  });
}

const api: SpellBoxClientApi = {
  getPlayerData: () => playerData,
  onPlayerData(handler): Unsubscribe {
    dataListeners.add(handler);
    if (playerData) handler(playerData);
    return () => { dataListeners.delete(handler); };
  },
  on(event: string, handler: (payload: any) => void): Unsubscribe {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(handler);
    if (unheard.has(event)) {
      const payload = unheard.get(event);
      unheard.delete(event);
      safely(`listener for ${event}`, () => handler(payload));
    }
    return () => { set!.delete(handler); };
  },
  callbacks: { trigger },
  respond(requestId, value) {
    Events.emitServer('spellbox:uiResult', { id: requestId, value });
  },
  focus: {
    register: (info, apply, describe) => focus.register(info, apply, describe),
    unregister: (id) => focus.unregister(id),
    claim: (id, kind, reason) => focus.claim(id, kind, reason),
    release: (id) => focus.release(id),
    stray: (id, what) => focus.stray(id, what),
    report: () => focus.report(),
  },
  language: () => language,
  onLanguage(handler): Unsubscribe {
    languageListeners.add(handler);
    safely('onLanguage listener', () => handler(language));
    return () => { languageListeners.delete(handler); };
  },
  setLanguage(code) {
    if (typeof code === 'string') Events.emitServer('spellbox:lang', { choose: code.slice(0, 16) });
  },
  detectLanguage(languages) {
    // Once per connection is plenty: it's the same browser behind every page.
    if (detected || !Array.isArray(languages)) return;
    detected = true;
    Events.emitServer('spellbox:lang', { detect: languages.filter((l) => typeof l === 'string').slice(0, 8).map((l) => l.slice(0, 16)) });
  },
  errors: {
    report: (input) => {
      if (!input || typeof input.message !== 'string') return;
      if (errorCenter) errorCenter.report(input); else if (earlyErrors.length < 20) earlyErrors.push(input);
    },
    open: () => { openErrorLog(); },
    list: () => errorCenter?.list() ?? [],
  },
};

/* ---- the red error box and the error log ---- */

const ERRORS_URL = 'fw://resources/sb-core/dist/ui/index.html';
const errorView = createManagedView(api, {
  resource: 'sb-core', name: 'error log', url: ERRORS_URL, zIndex: 200,
  onRevoked: () => { errorCenter?.close(); holdPauseMenu(false); },
  onReset: () => { errorCenter?.redraw(); },
});

const keyLabel = () => {
  try {
    const k = typeof Keybinds !== 'undefined' ? Keybinds.getKey('errors') : null;
    return k ? k.toUpperCase() : 'F10';
  } catch { return 'F10'; }
};

// The page gets the newest state at most once a frame. A script throwing on every tick would
// otherwise send the whole log (stacks and all, while it's open) to the page hundreds of times a second.
// The first change goes straight through, and so does the log opening or closing (that's the
// player pressing a key); the rest within the same frame are folded into one.
const DRAW_GAP_MS = 16;
let drawPending: ErrorViewState | null = null;
let drawTimer: ReturnType<typeof setTimeout> | null = null;
let drawnAt = -Infinity;
let drawnOpen = false;
const drawNow = (state: ErrorViewState) => {
  if (drawTimer !== null) { clearTimeout(drawTimer); drawTimer = null; }
  drawPending = null;
  drawnAt = Date.now();
  drawnOpen = state.open;
  errorView.emit('state', state);
};
const drawSoon = (state: ErrorViewState) => {
  const wait = drawnAt + DRAW_GAP_MS - Date.now();
  if (wait <= 0 || state.open !== drawnOpen) { drawNow(state); return; }
  drawPending = state;
  if (drawTimer !== null) return;
  drawTimer = setTimeout(() => { drawTimer = null; if (drawPending) drawNow(drawPending); }, wait);
};

errorCenter = createErrorCenter({
  now: () => Date.now(),
  later: (fn, ms) => { setTimeout(fn, ms); },
  toServer: (report) => { try { Events.emitServer('spellbox:error', report); } catch { /* not connected */ } },
  draw: drawSoon,
  closed: () => { errorView.give(); holdPauseMenu(false); },
  clipboard: (text) => { try { return Game.setClipboard(text) !== false; } catch { return false; } },
  keyLabel,
});
for (const e of earlyErrors.splice(0)) errorCenter.report(e);

// While the log is open the game's pause menu (the Field Guide) is held shut, so the key that
// opens the log, or Esc to close it, can't also pop the game's menu up underneath.
let pauseHeld = false;
let pauseRelease = 0;
const holdPauseMenu = (hold: boolean) => {
  if (hold) {
    pauseRelease++;
    if (pauseHeld) return;
    pauseHeld = true;
    try { Game.setPauseMenuEnabled(false); } catch { /* older server */ }
    return;
  }
  // Let go a moment later: the Esc that closed the log is still being handled by the game.
  const mine = ++pauseRelease;
  setTimeout(() => {
    if (mine !== pauseRelease || !pauseHeld || errorCenter?.isOpen) return;
    pauseHeld = false;
    try { Game.setPauseMenuEnabled(true); } catch { /* older server */ }
  }, 400);
};

// The page closes itself on the same key that opens it, and the game may also report that key
// as a keybind press. Whichever arrives second must not undo the first.
let toggledAt = -Infinity;
const TOGGLE_GAP_MS = 250;

function openErrorLog() {
  if (!errorCenter || errorCenter.isOpen) return;
  if (!errorCenter.open()) return;
  toggledAt = Date.now();
  holdPauseMenu(true);
  errorView.take('screen', 'error log');
}
function closeErrorLog() {
  if (errorCenter?.isOpen) toggledAt = Date.now();
  errorCenter?.close();
  errorView.give();
  holdPauseMenu(false);
}

errorView.on('close', closeErrorLog);
errorView.on('copy', ({ key }) => {
  const r = errorCenter!.copy(String(key));
  errorView.emit('copied', { key, ok: r.ok, ref: r.ref });
});
errorView.on('copyAll', () => { const r = errorCenter!.copyAll(); errorView.emit('copied', { key: '*', ok: r.ok, count: r.count }); });
errorView.on('clear', () => errorCenter!.clear());
errorView.on('dismiss', ({ key }) => errorCenter!.dismiss(String(key)));

api.on('error', (payload) => errorCenter!.fromServer(payload));
api.on('errors:setup', (payload) => errorCenter!.setup(payload));
api.on('errors:open', () => openErrorLog());
api.on('errors:test', ({ kind }: { kind?: string }) => {
  if (kind === 'page' || kind === 'all') errorView.emit('test', {});
  // Thrown inside a listener, the way a real bug in a script would be.
  if (kind === 'client' || kind === 'all') throw new Error('This is a test error from /testerror (client side). Nothing is broken.');
});

// The server tells us who we are (for the copied report) and whether to show anything at all.
const hello = () => { try { Events.emitServer('spellbox:errors:hello', {}); } catch { /* not connected */ } };
hello();
// Watched straight off the push channel: listening with api.on would count as "heard" and the
// login and character screens, which start after us, would miss their replay.
let lastHello = '';
helloOnPush = (event, payload) => {
  if (event !== 'data' && event !== 'login' && event !== 'characters') return;
  // `data` comes again on every change; only a different character needs a new hello.
  const id = event === 'data' ? `data:${String((payload as { citizenId?: string } | undefined)?.citizenId ?? '')}` : event;
  if (id === lastHello) return;
  lastHello = id;
  hello();
};

if (typeof Keybinds !== 'undefined') {
  try {
    Keybinds.define('errors', { label: 'Open error log', category: 'Spell-Box', key: 'f10' });
    Events.on('keybindPressed', (id: string) => {
      if (id !== 'errors') return;
      if (Date.now() - toggledAt < TOGGLE_GAP_MS) return;
      if (errorCenter?.isOpen) closeErrorLog(); else openErrorLog();
    });
  } catch (e) { console.warn('[sb-core] could not set up the error log key', e); }
}

Exports.register('client', api);

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  errors: liveKey('errors', 'f10'),
}));
