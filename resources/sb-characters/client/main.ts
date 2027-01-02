import { createClientTranslator, createManagedView, describeFocus, getSpellBoxClient, catchErrors } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { createCreator } from './creator.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-characters.
catchErrors('sb-characters');

/*
 * sb-characters client:  full-screen web view for character select and creation. It opens when
 * sb-core sends the character list (on join and on /logout) and closes once a character loads.
 */

const URL = 'fw://resources/sb-characters/dist/ui/index.html';
const core = getSpellBoxClient();
const { t } = createClientTranslator(core, locales);

let open = false;

const view = createManagedView(core, {
  resource: 'sb-characters', name: 'characters', url: URL, zIndex: 10,
  // sb-core took input back because a character loaded: close up like any other close.
  onRevoked: () => leave(),
  // The view had to be rebuilt: a fresh page shows nothing, which is right unless we're open.
  onReset: () => { if (open) core.callbacks.trigger('sb-characters:list').catch(() => {}); },
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);
const handle = (event: string, fn: (payload: any) => void) => view.on(event, fn);

const creator = createCreator(emit);

/* ---- the scene: somewhere nice to stand while you pick or make a character ---- */

interface Scene { floo?: string[]; position?: unknown; hour?: number; minute?: number }
let scene: Scene = {};
/** Asked the server to take us to the scene this time the screen opened. */
let sceneAsked = false;

const light = (on: boolean) => {
  try {
    if (on && typeof scene.hour === 'number') World.setLocalOverride({ hour: scene.hour, minute: scene.minute ?? 0 });
    else if (!on) World.clearLocalOverride();
  } catch (e) { console.error('[sb-characters] light failed', e); }
};

/** No exact spot set: find the first Floo Flame on the list by the name the game shows for it. */
const goToScene = (attempt = 0): void => {
  if (sceneAsked || !open || scene.position || !scene.floo?.length) return;
  try {
    const flames = MapIcons.list('fasttravel');
    for (const want of scene.floo) {
      const w = want.toLowerCase();
      const hit = flames.find((f) => f.id.toLowerCase() === w || (f.title ?? '').toLowerCase().includes(w));
      if (hit) {
        sceneAsked = true;
        core.callbacks.trigger('sb-characters:scene', { id: hit.id }).catch(() => {});
        return;
      }
    }
  } catch (e) { console.error('[sb-characters] could not look up the scene', e); }
  // Right after joining the map is still streaming in and the flames aren't registered yet.
  if (attempt < 10) setTimeout(() => goToScene(attempt + 1), 2000);
};

/* ---- the trip to where they wake up: a loading screen over it, never the scene with no way on ---- */

/** The server says so with the character list (spawns.json, loadingScreen). */
let coverWanted = true;
let covering = false;
let coverTimer: ReturnType<typeof setTimeout> | undefined;
/** When the server last said they're standing where they wake up. */
let awakeAt = 0;
/** Longer than the server waits (75 s), so this only ends a cover whose word got lost. */
const COVER_LIMIT_MS = 90_000;

const uncover = () => {
  clearTimeout(coverTimer);
  if (!covering) return;
  covering = false;
  if (!open) emit('close');
};
const cover = () => {
  covering = true;
  emit('waking', { where: wakingWhere });
  clearTimeout(coverTimer);
  coverTimer = setTimeout(uncover, COVER_LIMIT_MS);
};
core.on('characters:awake', () => { awakeAt = Date.now(); uncover(); });

function setOpen(on: boolean) {
  if (open === on || view.id < 0) return;
  open = on;
  if (on) { view.take('gate', 'character select'); clearTimeout(coverTimer); covering = false; }
  else view.give();
  light(on);
  if (!on) {
    creator.close(true);
    sceneAsked = false;
    // A character loaded and they're on their way: the page stays up as a loading screen (it takes
    // no input) until the server says they've arrived. Already there: straight out.
    if (coverWanted && Date.now() - awakeAt > 3000) cover();
    else emit('close');
  }
}

/** Runs a pre-login callback and shows any refusal on the screen. */
const call = async (name: string, input: unknown) => {
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string } | boolean>(name, input);
    if (r === false) emit('characterError', { message: t('characters.error.cantDelete') });
    if (typeof r === 'object' && r && r.ok === false) emit('characterError', { message: r.reason ?? t('characters.error.didNotWork') });
    return r;
  } catch (e) {
    const why = (e as Error).message ?? '';
    emit('characterError', { message: t(why === 'slow down' ? 'characters.error.slowDown' : / timed out$/.test(why) ? 'characters.error.timeout' : 'characters.error.failed') });
    return undefined;
  }
};

/* ---- where do you want to wake up? ---- */

interface SpawnOption { id: string; label: string; icon: string; detail: string; floo?: string; house?: string }
/** Floo Flame ids for the choices on screen, found on this client's own map. */
let flooIds = new Map<string, string>();

/** The game's id for a Floo Flame, by its id or (part of) the name the map shows. */
const findFlame = (want: string): string | null => {
  try {
    const w = want.toLowerCase();
    const flames = MapIcons.list('fasttravel');
    return (flames.find((f) => f.id.toLowerCase() === w) ?? flames.find((f) => (f.title ?? '').toLowerCase().includes(w)))?.id ?? null;
  } catch { return null; }
};

/** The name of the place they picked, for the loading screen. */
let wakingWhere = '';
let offered: SpawnOption[] = [];
const play = (citizenId: string, spawn?: { id: string; flooId?: string }) => {
  wakingWhere = (spawn && offered.find((o) => o.id === spawn.id)?.label) || '';
  void call('sb-characters:select', spawn ? { citizenId, spawn } : citizenId);
};

handle('selectCharacter', async ({ citizenId }) => {
  let options: SpawnOption[] = [];
  try {
    const r = await core.callbacks.trigger<{ options?: SpawnOption[] }>('sb-characters:spawns', citizenId);
    options = Array.isArray(r?.options) ? r.options : [];
  } catch { /* an older server, or slow down: just play */ }
  // A Floo spot this client can't find on its map isn't offered.
  flooIds = new Map();
  options = options.filter((o) => {
    if (!o.floo) return true;
    const id = findFlame(o.floo);
    if (id) flooIds.set(o.id, id);
    return !!id;
  });
  offered = options;
  if (options.length === 0) return play(citizenId);
  if (options.length === 1) return play(citizenId, spawnOf(options[0]!.id));
  emit('spawns', { citizenId, options: options.map(({ floo: _f, ...o }) => o) });
});
const spawnOf = (id: string) => (flooIds.has(id) ? { id, flooId: flooIds.get(id)! } : { id });
handle('chooseSpawn', ({ citizenId, id }) => { if (typeof id === 'string') play(citizenId, spawnOf(id)); });
handle('createCharacter', async (input) => {
  const appearance = creator.look();
  const r = await call('sb-characters:create', appearance ? { ...input, appearance } : input);
  // Made: keep the look on. sb-core puts the saved one back on whenever the character is played.
  if (typeof r === 'object' && r && r.ok) { creator.close(true); previewed = ''; }
});

/* ---- the looking glass: live edits on the player's own body ---- */
handle('creatorOpen', ({ body }) => creator.open(body === 'female' ? 'female' : 'male'));
handle('creatorClose', () => { creator.close(false); npcPreview(''); });
/** Shows one of the server's NPC looks on them while they choose ("" is their own body again). */
let previewed = '';
function npcPreview(id: string) {
  if (id === previewed) return;
  previewed = id;
  core.callbacks.trigger('sb-characters:npcPreview', id).catch(() => {});
}
handle('npcPreview', ({ id }) => npcPreview(typeof id === 'string' ? id.slice(0, 64) : ''));
handle('creatorPatch', ({ patch }) => creator.patch(patch));
handle('creatorUndo', () => creator.undo());
/* ---- the Sorting Hat's questions (when the school asks them) ---- */

/** The callbacks the school answers on. It names them in the creator's options. */
let sortingQuiz: { ask: string; answer: string } | null = null;
const askHat = async (name: string | undefined, input: unknown, reply: string) => {
  try {
    if (!name) throw new Error('no quiz');
    emit(reply, await core.callbacks.trigger(name, input));
  } catch (e) {
    emit(reply, { ok: false, reason: t((e as Error).message === 'slow down' ? 'characters.error.slowDown' : 'characters.create.quizFailed') });
  }
};
handle('sortingQuiz', () => { void askHat(sortingQuiz?.ask, undefined, 'sortingQuiz'); });
handle('sortingAnswers', ({ answers }) => { void askHat(sortingQuiz?.answer, answers, 'sortingVerdict'); });

handle('creatorReset', () => creator.reset());
handle('creatorBody', ({ gender }) => creator.body(gender === 'female' ? 'female' : 'male'));
handle('creatorRotate', ({ degrees }) => creator.rotate(Number(degrees)));
handle('creatorFrame', ({ framing }) => creator.frame(framing === 'face' ? 'face' : 'body'));
handle('creatorTune', ({ framing, frame }) => creator.tune(framing === 'face' ? 'face' : 'body', frame ?? {}));
handle('creatorFrames', () => creator.frames());
handle('copyText', ({ text }) => { if (typeof text === 'string') Game.setClipboard(text.slice(0, 4000)); });
handle('creatorVoice', ({ tone, pitch }) => creator.voice({ tone: Number(tone) ? 1 : 0, pitch: Math.round(Number(pitch) || 0) }));
handle('deleteCharacter', ({ citizenId }) => { void call('sb-characters:delete', citizenId); });

core.on('characters', (p: { characters: unknown[]; max: number; options?: Record<string, unknown>; creator?: { camera?: any; scene?: Scene | null; cover?: boolean } }) => {
  const options = p.options ?? {};
  listed = true;
  clearTimeout(listTimer);
  creator.setFrames(p.creator?.camera);
  scene = p.creator?.scene ?? {};
  coverWanted = p.creator?.cover !== false;
  const names = options.sortingQuiz as { ask?: unknown; answer?: unknown } | undefined;
  sortingQuiz = names && typeof names.ask === 'string' && typeof names.answer === 'string' ? { ask: names.ask, answer: names.answer } : null;
  emit('characters', {
    characters: p.characters,
    max: p.max,
    sorting: typeof options.sorting === 'string' ? options.sorting : 'none',
    allowMatureStudents: options.allowMatureStudents === true,
    npcLooks: Array.isArray(options.npcLooks) ? options.npcLooks : [],
  });
  setOpen(true);
  goToScene();
});

/* ---- when the list is slow to come: a screen that says so, never a bare world with no way on ---- */

let listed = false;
let listTimer: ReturnType<typeof setTimeout> | undefined;
let fetching = false;
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/** Asks for the list (the answer arrives as the 'characters' push), a few times before giving up. */
async function fetchList() {
  if (fetching) return;
  fetching = true;
  try {
    emit('charactersLoading');
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { await core.callbacks.trigger('sb-characters:list', undefined, 12_000); return; } catch { /* slow or failing: wait, ask again */ }
      if (!open || listed || core.getPlayerData()) return;
      if (attempt < 3) await pause(1500 * attempt);
    }
    if (open && !listed && !core.getPlayerData()) emit('charactersFailed');
  } finally {
    fetching = false;
  }
}

// Signed in: the list normally follows within a moment. If it hasn't, open up and go and get it.
core.on('signedIn', () => {
  listed = false;
  clearTimeout(listTimer);
  listTimer = setTimeout(() => {
    if (listed || open || view.id < 0 || core.getPlayerData()) return;
    setOpen(true);
    void fetchList();
  }, 2500);
});
handle('retryCharacters', () => { listed = false; void fetchList(); });

// A character loaded: get out of the way, and leave nothing of the creator behind. This runs once
// whether sb-core's focus manager closed us first or the 'data' push got here first.
function leave() {
  clearTimeout(listTimer);
  if (!open) return;
  setOpen(false);
  creator.release();
  setTimeout(() => {
    const state = controlState();
    console.log(`[sb-characters] after load: ${JSON.stringify(state)}`);
    if (typeof state.focus === 'object') for (const line of describeFocus(state.focus)) console.log(`[sb-characters] ${line}`);
  }, 3000);
}
core.on('data', leave);

/* ---- /sbcheck: what's holding the player's controls, said back in chat ---- */

const controlState = () => {
  const read = <T>(fn: () => T): T | string => { try { return fn(); } catch (e) { return `error: ${(e as Error).message}`; } };
  return {
    jump: read(() => LocalPlayer.jumpState()),
    sprint: read(() => LocalPlayer.sprintState()),
    dodge: read(() => LocalPlayer.dodgeState()),
    controlsLocked: read(() => Game.areControlsLocked()),
    inAir: read(() => LocalPlayer.isInAir()),
    creator: read(() => ({ active: Creator.isActive(), holder: Creator.getCapabilities().sessionHolder })),
    camera: read(() => Camera.state.active),
    focus: read(() => core.focus.report()),
  };
};
Events.on('chatSend', (text) => {
  if (text.trim().toLowerCase() !== '/sbcheck') return;
  core.callbacks.trigger('sb-characters:check', controlState()).catch(() => {});
  return false;
});
