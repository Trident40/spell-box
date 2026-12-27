import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';
import { toTexture, type BoardContent, type LiveData } from '../shared/content.js';
import { pickDrawn, type StreamBoard, type StreamOptions } from '../shared/stream.js';
import { aim, DEFAULT_AIM, ghostShapes, modelFromBounds, norm, type AimState, type Aimed, type BoardModel, type Vec3 } from '../shared/placement.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-billboards.
catchErrors('sb-billboards');

/*
 * sb-billboards client. Two halves:
 *  - everyone: paints each board's picture or live page onto its mesh (Billboards.create). Live
 *    pages only run for boards close by (webRange), since each one is a small browser.
 *  - staff: the panel, and the placing tool. Placing works like building in a survival game: a
 *    glowing outline follows where you look, snaps flat to walls and stands up on floors, and you
 *    turn it with the mouse wheel and click to put it up. The server checks every step.
 */

const core = getSpellBoxClient();
declare const console: { warn(...a: unknown[]): void };
const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.warn(`[sb-billboards] ${what}:`, (e as Error)?.message ?? e); return fallback; }
};

/* =====================================================================================
 * Everyone: draw the boards
 * ===================================================================================== */

interface ClientBoard { id: string; entity: number; slot: number; parameter: string; content: BoardContent; centre: Vec3; area: string }

const boards = new Map<string, ClientBoard>();
/** What each drawn board was drawn with, so nothing is redone needlessly. */
const drawn = new Map<string, { tex: string; entity: number; slot: number; parameter: string }>();
/** Each board's texture, worked out once (packing a design into its address isn't free). */
const textures = new Map<string, { tex: ReturnType<typeof toTexture>; sig: string }>();
let live: LiveData = {};
let rev = 0;
let gotBoards = false;
const opts: StreamOptions = { webRange: 3000, imageRange: 20000, budget: 200, maxLive: 24 };
/** New boards painted per pass, so walking into a busy street doesn't hitch. */
const PER_PASS = 6;

/** The player's language: a design's own words (Wanted, Reward, the masthead) are drawn in it. */
const lang = () => safe('language', () => core.language().lang, 'en');
const isLive = (b: ClientBoard) => b.content.kind !== 'image';
const isHouseCup = (b: ClientBoard) => b.content.kind === 'template' && b.content.template === 'housecup';
function textureOf(b: ClientBoard) {
  let t = textures.get(b.id);
  if (!t) {
    const tex = toTexture(b.content, live, lang());
    t = { tex, sig: JSON.stringify(tex) };
    textures.set(b.id, t);
  }
  return t;
}

function undraw(id: string): void {
  if (drawn.delete(id)) safe('remove a board', () => Billboards.destroy(`board:${id}`), false);
}

function here(): Vec3 | null {
  return safe('position', () => LocalPlayer.getPosition(), null);
}

let warnedFull = false;
/** Paints one board, or just points it at a new mesh when only that changed. False if it couldn't. */
function paint(b: ClientBoard): boolean {
  const key = `board:${b.id}`;
  const t = textureOf(b);
  const had = drawn.get(b.id);
  if (had && had.tex === t.sig && had.entity === b.entity && had.slot === b.slot && had.parameter === b.parameter) return true;
  try {
    // A respawned mesh (a turned board) keeps its texture: only the entity changes, nothing reloads.
    const ok = had && had.tex === t.sig
      ? Billboards.update(key, { entity: b.entity, slot: b.slot, parameter: b.parameter }) || Billboards.create(key, { entity: b.entity, slot: b.slot, parameter: b.parameter, ...t.tex })
      : Billboards.create(key, { entity: b.entity, slot: b.slot, parameter: b.parameter, ...t.tex });
    if (ok) drawn.set(b.id, { tex: t.sig, entity: b.entity, slot: b.slot, parameter: b.parameter });
    return ok;
  } catch (e) {
    drawn.delete(b.id);
    const msg = (e as Error)?.message ?? String(e);
    // The game's limit of custom textures is shared with other resources: draw fewer from here on.
    if (/256/.test(msg)) {
      opts.budget = Math.max(1, drawn.size);
      if (!warnedFull) { warnedFull = true; console.warn(`[sb-billboards] this game is at its limit of custom textures; drawing the nearest ${opts.budget} boards`); }
    } else console.warn(`[sb-billboards] draw board ${b.id}:`, msg);
    return false;
  }
}

let streamTimer = -1;
/** Where the last full pass was worked out from, and whether it showed every board it wanted to. */
let streamedAt: Vec3 | null = null;
let streamSettled = false;
/** A pass is skipped while the player has moved less than this (cm) and nothing else changed. */
const RESTREAM = 150;
/**
 * Works out which boards to draw from here and brings the game in line. Runs on a timer and on
 * changes. The timer's own passes do nothing while the player stands still and the last pass
 * finished, so a server with hundreds of boards costs an idle player one position read a second.
 */
function stream(changed = true): void {
  if (streamTimer >= 0) clearTimeout(streamTimer);
  streamTimer = -1;
  let pending = false;
  const me = boards.size || drawn.size ? here() : null;
  const still = !changed && streamSettled && !!me && !!streamedAt
    && Math.abs(me.x - streamedAt.x) < RESTREAM && Math.abs(me.y - streamedAt.y) < RESTREAM && Math.abs(me.z - streamedAt.z) < RESTREAM;
  if ((boards.size || drawn.size) && !still) {
    const list: StreamBoard[] = [];
    for (const b of boards.values()) list.push({ id: b.id, centre: b.centre, live: isLive(b) });
    const want = pickDrawn(list, me, drawn, opts);
    const keep = new Set(want);
    for (const id of [...drawn.keys()]) if (!keep.has(id)) undraw(id);
    let made = 0;
    for (const id of want) {
      const b = boards.get(id)!;
      const fresh = !drawn.has(id);
      if (fresh && made >= PER_PASS) { pending = true; break; }
      if (paint(b) && fresh) made++;
    }
    streamedAt = me;
    // Settled only when everything wanted is up: a board that failed to paint is tried again next pass.
    streamSettled = !!me && !pending && want.every((id) => drawn.has(id));
  }
  // Quicker while there's still a queue to paint; at rest once a second is plenty.
  streamTimer = setTimeout(() => stream(false), pending ? 200 : 1000) as unknown as number;
}

// A new language redraws the designs, whose own words follow it.
safe('language watch', () => core.onLanguage(() => { textures.clear(); stream(); }), undefined);

core.on('sb-billboards:all', (p: { boards?: ClientBoard[]; live?: LiveData; rev?: number; webRange?: number; imageRange?: number; budget?: number; maxLive?: number }) => {
  if (typeof p?.webRange === 'number') opts.webRange = p.webRange;
  if (typeof p?.imageRange === 'number') opts.imageRange = p.imageRange;
  if (typeof p?.budget === 'number' && !warnedFull) opts.budget = p.budget;
  if (typeof p?.maxLive === 'number') opts.maxLive = p.maxLive;
  if (typeof p?.rev === 'number') rev = p.rev;
  live = p?.live ?? {};
  gotBoards = true;
  const keep = new Set((p?.boards ?? []).map((b) => b.id));
  for (const id of [...boards.keys()]) if (!keep.has(id)) { boards.delete(id); undraw(id); }
  textures.clear();
  for (const b of p?.boards ?? []) boards.set(b.id, b);
  stream();
});
core.on('sb-billboards:set', (p: { board?: ClientBoard; rev?: number }) => {
  if (!p?.board) return;
  if (typeof p.rev === 'number') rev = p.rev;
  const was = boards.get(p.board.id);
  boards.set(p.board.id, p.board);
  if (!was || JSON.stringify(was.content) !== JSON.stringify(p.board.content)) textures.delete(p.board.id);
  stream();
});
core.on('sb-billboards:remove', (p: { id?: string; rev?: number }) => {
  if (typeof p?.id !== 'string') return;
  if (typeof p.rev === 'number') rev = p.rev;
  boards.delete(p.id);
  textures.delete(p.id);
  undraw(p.id);
});
core.on('sb-billboards:live', (p: { live?: LiveData; rev?: number }) => {
  if (typeof p?.rev === 'number') rev = p.rev;
  live = p?.live ?? {};
  // Only House Cup boards show live numbers; the rest keep their textures.
  let any = false;
  for (const b of boards.values()) if (isHouseCup(b)) { textures.delete(b.id); any = true; }
  if (any) stream();
});

// Ask for the boards until the server answers (it might still be starting). It skips the list
// when we already have the latest.
const ask = (tries: number) => {
  if (gotBoards || tries <= 0) return;
  core.callbacks.trigger('sb-billboards:all', { rev }).then(() => { gotBoards = true; }).catch(() => setTimeout(() => ask(tries - 1), 3000));
};
ask(20);
stream();

/* =====================================================================================
 * Staff: the panel
 * ===================================================================================== */

const view = createManagedView(core, {
  resource: 'sb-billboards', name: 'billboards', url: 'fw://resources/sb-billboards/dist/ui/index.html', zIndex: 45,
  onRevoked: () => { stopTool(false); },
  onReset: () => { panelOpen = false; },
});
let panelOpen = false;

interface PanelData { boards: { id: string; model: string; content: BoardContent; scale: number; label: string; centre: Vec3 }[]; models: ({ name: string } & BoardModel)[]; [k: string]: unknown }
let lastPanel: PanelData | null = null;

/** What the crosshair is on: a trace along the middle of the view. */
function lookRay(range = 3000, ignore: number[] = []) {
  const ray = safe('camera ray', () => Camera.screenToRay(0.5, 0.5), null);
  if (!ray) return null;
  const end = { x: ray.origin.x + ray.dir.x * range, y: ray.origin.y + ray.dir.y * range, z: ray.origin.z + ray.dir.z * range };
  const hit = safe('trace', () => World.lineTrace({ x: ray.origin.x, y: ray.origin.y, z: ray.origin.z }, end, { ignore, complex: true }), null);
  return { origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z }, dir: { x: ray.dir.x, y: ray.dir.y, z: ray.dir.z }, hit };
}

async function openPanel(said?: Note): Promise<void> {
  const look = lookRay();
  const lookingAt = look?.hit?.entity?.type === 'worldObject' ? look.hit.entity.id : undefined;
  try {
    const data = await core.callbacks.trigger<PanelData & { ok?: false; reason?: string }>('sb-billboards:open', { lookingAt });
    if (data?.ok === false) return;
    lastPanel = data;
    view.emit('open', { data, note: said ?? null });
    view.take('screen', 'billboards');
    panelOpen = true;
  } catch { /* not staff, or the server is busy */ }
}

function closePanel(): void {
  if (!panelOpen) return;
  panelOpen = false;
  view.emit('close', {});
  view.give();
}

core.on('sb-billboards:panel', () => { if (!tool) void openPanel(); });
view.on('close', () => closePanel());
view.on('refresh', () => { void openPanel(); });

/**
 * What the panel says after a change. The page holds the words: this sends the name of the line
 * (billboards.r.<done>), or the server's own reason, which already comes in the player's language.
 */
interface Note { ok: boolean; message?: string; key?: string; vars?: Record<string, string | number> }
const note = (r: { ok: boolean; reason?: string }, done: string, vars?: Record<string, string | number>): Note =>
  r.ok ? { ok: true, key: `billboards.r.${done}`, ...(vars ? { vars } : {}) } : r.reason ? { ok: false, message: r.reason } : { ok: false, key: 'billboards.e.noAnswer' };

const call = async (name: string, input: unknown): Promise<{ ok: boolean; reason?: string; [k: string]: unknown }> => {
  try { return await core.callbacks.trigger(name, input); } catch (e) { return { ok: false }; }
};

view.on('edit', async (p: { id: string; content?: unknown; label?: string; scale?: number; turn?: number; lift?: number }) => {
  const r = await call('sb-billboards:edit', p);
  const nudge = p.turn !== undefined || p.lift !== undefined;
  void openPanel(note(r, nudge ? 'adjusted' : 'updated'));
});
view.on('undo', async () => {
  const r = await call('sb-billboards:undo', {});
  void openPanel(r.ok && typeof r.message === 'string' ? { ok: true, message: r.message } : note(r, 'undone'));
});
view.on('remove', async (p: { id: string }) => {
  const r = await call('sb-billboards:remove', p);
  void openPanel(note(r, 'takenDown'));
});
view.on('saveModel', async (p: { name: string; model: unknown }) => {
  const r = await call('sb-billboards:model', p);
  void openPanel(note(r, 'modelSaved', { name: p.name }));
});
view.on('removeModel', async (p: { name: string }) => {
  const r = await call('sb-billboards:modelRemove', p);
  void openPanel(note(r, 'modelRemoved', { name: p.name }));
});
view.on('place', (p: { model: string; content: BoardContent; label?: string; scale?: number }) => {
  const m = lastPanel?.models.find((x) => x.name === p.model);
  if (!m) return;
  startPlacing({ model: p.model, data: m, content: p.content, label: p.label ?? '', scale: p.scale ?? 1 });
});
view.on('copy', (p: { id: string }) => {
  // Another board just like this one: same model, picture, size and name, placed afresh.
  const b = lastPanel?.boards.find((x) => x.id === p.id);
  const m = b && lastPanel?.models.find((x) => x.name === b.model);
  if (!b || !m) return;
  startPlacing({ model: b.model, data: m, content: b.content, label: b.label, scale: b.scale });
});
view.on('move', (p: { id: string }) => {
  const b = lastPanel?.boards.find((x) => x.id === p.id);
  const m = b && lastPanel?.models.find((x) => x.name === b.model);
  if (!b || !m) return;
  startPlacing({ model: b.model, data: m, content: b.content, label: b.label, scale: b.scale, editing: b.id, from: b.centre });
});
view.on('pick', () => startPicking());

/* =====================================================================================
 * Staff: placing (the ghost) and picking a mesh from the world
 * ===================================================================================== */

interface Placing { model: string; data: BoardModel; content: BoardContent; label: string; scale: number; editing?: string; from?: Vec3 }

let tool: 'place' | 'pick' | null = null;
let placing: Placing | null = null;
let state: AimState = { ...DEFAULT_AIM };
let aimed: Aimed | null = null;
let tick = -1;
let ghostEntity = 0;
let ghostPainted = false;
let ghostSent = { at: 0, sig: '' };
/** What was last sent to the shapes and the strip, so an unchanged frame costs nothing. */
let shapesSig = '';
let hudSent = { at: 0, sig: '' };
let busy = false;
let picked: { mesh: string; bounds: { center: Vec3; extent: Vec3 }; position: Vec3 | null; key: string } | null = null;

const GOLD_LINE = { r: 2.4, g: 1.7, b: 0.45 };
const GOLD_FILL = { r: 1, g: 0.72, b: 0.2, a: 0.16 };
const RED_LINE = { r: 2.2, g: 0.35, b: 0.3 };
const RED_FILL = { r: 1, g: 0.2, b: 0.15, a: 0.14 };
const BLUE_LINE = { r: 0.5, g: 1.4, b: 2.4 };
const BLUE_FILL = { r: 0.3, g: 0.6, b: 1, a: 0.12 };
/** Held in the air on purpose (snap off): a soft violet, so it reads differently from a bad spot. */
const VIOLET_LINE = { r: 1.5, g: 0.9, b: 2.4 };
const VIOLET_FILL = { r: 0.6, g: 0.4, b: 1, a: 0.12 };
const FAINT_LINE = { r: 0.9, g: 0.8, b: 0.6 };

/* ---- keys ---- */

/** Each key goes by a few names; bind the first one the game takes. */
const bound: [string, ReturnType<typeof makeHandler>][] = [];
function makeHandler(fn: () => void) { return (_k: string, st: 'down' | 'up') => { if (st === 'down') safe('key', fn, undefined); }; }
function bindAny(names: string[], fn: () => void): void {
  const h = makeHandler(fn);
  for (const n of names) {
    if (safe(`bind ${n}`, () => Key.bind(n, 'down', h), false)) { bound.push([n, h]); return; }
  }
}
function unbindAll(): void {
  for (const [n, h] of bound.splice(0)) safe(`unbind ${n}`, () => Key.unbind(n, undefined, h), false);
}
const held = (...keys: string[]) => keys.some((k) => safe('key state', () => Key.isDown(k), false));
const SHIFT = ['leftshift', 'lshift', 'shift'];
const ALT = ['leftalt', 'lalt', 'alt'];
const LEFT_MOUSE = ['leftmousebutton', 'mouse1', 'lmb', 'leftmouse'];
const RIGHT_MOUSE = ['rightmousebutton', 'mouse2', 'rmb', 'rightmouse'];
const fine = () => held(...SHIFT);

/* ---- input hold: look about freely, but the character doesn't move or cast while placing ---- */

let frozen = false;
const freeze = (on: boolean) => {
  if (on === frozen) return;
  frozen = on;
  safe(on ? 'stop input' : 'restore input', () => (on ? LocalPlayer.stopPlayerInput() : LocalPlayer.restorePlayerInput()), false);
};

function hud(event: string, payload: unknown): void { view.emit(event, payload); }

function startTool(kind: 'place' | 'pick'): void {
  stopTool(false);
  closePanel();
  tool = kind;
  state = { ...DEFAULT_AIM, scale: placing?.scale ?? 1 };
  freeze(true);
  // Hold Alt to walk about without leaving the tool.
  const walk = (_k: string, st: 'down' | 'up') => freeze(st === 'up');
  for (const n of ALT) {
    if (safe(`bind ${n}`, () => Key.bind(n, 'both', walk), false)) { bound.push([n, walk]); break; }
  }
  bindAny(['backspace'], () => stopTool(true));
  bindAny(RIGHT_MOUSE, () => stopTool(true));
  if (kind === 'place') {
    bindAny(LEFT_MOUSE, () => { void confirm(); });
    bindAny(['enter', 'return'], () => { void confirm(); });
    const turn = (dir: number) => { state.spin = norm(state.spin + dir * (fine() ? 1 : 15)); };
    bindAny(['wheelup', 'mousewheelup'], () => turn(1));
    bindAny(['wheeldown', 'mousewheeldown'], () => turn(-1));
    bindAny(['e'], () => turn(1));
    bindAny(['q'], () => turn(-1));
    bindAny(['r'], () => { state.lift += fine() ? 1 : 10; });
    bindAny(['f'], () => { state.lift -= fine() ? 1 : 10; });
    bindAny(['x'], () => { state.scale = Math.min(50, Math.round(state.scale * (fine() ? 1.01 : 1.1) * 1000) / 1000); });
    bindAny(['z'], () => { state.scale = Math.max(0.05, Math.round(state.scale / (fine() ? 1.01 : 1.1) * 1000) / 1000); });
    bindAny(['g'], () => { state.free = !state.free; });
    bindAny(['t'], () => { state.spin = 0; state.lift = 0; });
  } else {
    bindAny(LEFT_MOUSE, () => takePick());
    bindAny(['enter', 'return'], () => takePick());
  }
  tick = setInterval(() => safe('tool tick', () => (tool === 'place' ? placeTick() : pickTick()), undefined), 16) as unknown as number;
  hud(kind === 'place' ? 'placing' : 'picking', kind === 'place'
    ? { model: placing!.data.label, editing: placing!.editing ?? null, keys: keyLabels() }
    : { keys: keyLabels() });
}

function stopTool(reopen: boolean): void {
  if (!tool) return;
  const was = tool;
  tool = null;
  if (tick >= 0) clearInterval(tick);
  tick = -1;
  unbindAll();
  freeze(false);
  safe('clear shapes', () => Shapes.destroyAll(), 0);
  safe('clear ghost picture', () => Billboards.destroy('ghost'), false);
  if (ghostEntity) { ghostEntity = 0; void call('sb-billboards:ghost', { off: true }); }
  ghostPainted = false;
  ghostSent = { at: 0, sig: '' };
  shapesSig = '';
  hudSent = { at: 0, sig: '' };
  pickSig = '';
  hud('toolOff', {});
  if (was === 'place') placing = null;
  if (reopen) void openPanel();
}

function keyLabels() {
  const label = (names: string[], fallback: string) => {
    for (const n of names) { const l = safe('key label', () => Key.getLabel(n), ''); if (l) return l; }
    return fallback;
  };
  return { place: label(LEFT_MOUSE, 'Mouse 1'), cancel: label(RIGHT_MOUSE, 'Mouse 2') };
}

function startPlacing(p: Placing): void {
  stopTool(false);
  placing = p;
  startTool('place');
}

function startPicking(): void {
  picked = null;
  startTool('pick');
}

/* ---- the placing tick ---- */

function setShape(key: string, shape: Record<string, unknown>): void {
  if (!safe(key, () => Shapes.update(key, shape as never), false)) safe(key, () => Shapes.create(key, shape as never), false);
}

function placeTick(): void {
  if (!placing) return;
  const editingEntity = placing.editing ? boards.get(placing.editing)?.entity ?? 0 : 0;
  const look = lookRay(2500, [ghostEntity, editingEntity].filter(Boolean));
  if (!look) return;
  const rot = safe('look', () => LocalPlayer.getControlRotation(), null);
  const hit = look.hit ? { point: look.hit.impactPoint, normal: look.hit.impactNormal } : null;
  aimed = aim(placing.data, { origin: look.origin, dir: look.dir, yaw: rot?.yaw ?? 0, hit }, state);
  const mode = aimed.surface === 'free' ? (state.free ? 'air' : 'bad') : 'good';
  const line = mode === 'good' ? GOLD_LINE : mode === 'air' ? VIOLET_LINE : RED_LINE;
  const fill = mode === 'good' ? GOLD_FILL : mode === 'air' ? VIOLET_FILL : RED_FILL;
  // The shapes only change when the aim does (to the millimetre and a tenth of a degree).
  const r1 = (n: number) => Math.round(n * 10);
  const sig = [mode, r1(aimed.centre.x), r1(aimed.centre.y), r1(aimed.centre.z), r1(aimed.facing), state.scale].join('|');
  if (sig !== shapesSig) {
    shapesSig = sig;
    const g = ghostShapes(placing.data, state.scale, aimed.centre, aimed.facing);
    setShape('ghost', { ...g.box, color: line, fill, thickness: 2.5 });
    setShape('ghost:front', { ...g.arrow, color: line, thickness: 3 });
    setShape('ghost:head1', { ...g.head[0], color: line, thickness: 3 });
    setShape('ghost:head2', { ...g.head[1], color: line, thickness: 3 });
    // Moving a board: a faint line back to where it hangs now, so you can see how far it's going.
    if (placing.from) setShape('ghost:tether', { type: 'line', from: placing.from, to: aimed.centre, color: FAINT_LINE, thickness: 1.5 });
  }
  syncGhostMesh();
  const me = here();
  const aimInfo = {
    surface: aimed.surface, free: state.free, scale: state.scale, spin: state.spin, lift: state.lift,
    width: Math.round(placing.data.size.width * state.scale), height: Math.round(placing.data.size.height * state.scale),
    distance: me ? Math.round(Math.hypot(aimed.centre.x - me.x, aimed.centre.y - me.y, aimed.centre.z - me.z) / 100) : null,
  };
  // The strip is a web page: tell it only what changed, and not more than about ten times a second.
  const hs = JSON.stringify(aimInfo);
  const now = Date.now();
  if (hs !== hudSent.sig && now - hudSent.at >= 90) { hudSent = { at: now, sig: hs }; hud('aim', aimInfo); }
}

/** The real mesh, seen only by this staff member, with the picture on it. A few times a second. */
function syncGhostMesh(): void {
  if (!placing || !aimed || busy) return;
  const now = Date.now();
  const r = (n: number) => Math.round(n / 3) * 3;
  const sig = JSON.stringify([placing.model, r(aimed.centre.x), r(aimed.centre.y), r(aimed.centre.z), Math.round(aimed.facing), state.scale]);
  if (sig === ghostSent.sig || now - ghostSent.at < 120) return;
  ghostSent = { at: now, sig };
  busy = true;
  call('sb-billboards:ghost', { model: placing.model, centre: aimed.centre, facing: aimed.facing, scale: state.scale })
    .then((res) => {
      const entity = typeof res?.entity === 'number' ? res.entity : 0;
      if (!tool || !placing) return;
      if (entity && entity !== ghostEntity) {
        ghostEntity = entity;
        // The picture is made once per placing; a new ghost mesh just takes it over, so a live
        // page doesn't reload every time the ghost turns.
        const p = placing;
        if (ghostPainted && safe('ghost picture', () => Billboards.update('ghost', { entity }), false)) return;
        const tex = toTexture(p.content, live, lang());
        ghostPainted = safe('ghost picture', () => Billboards.create('ghost', { entity, slot: p.data.slot, parameter: p.data.parameter, ...tex }), false);
      }
    })
    .finally(() => { busy = false; });
}

async function confirm(): Promise<void> {
  if (!placing || !aimed || busy) return;
  if (aimed.surface === 'free' && !state.free) {
    hud('aimNote', { ok: false, key: 'billboards.tool.needSurface' });
    return;
  }
  const keepGoing = fine() && !placing.editing;
  busy = true;
  // A move sends only where the board goes. Sending what it shows again would make the server
  // check it afresh, and refuse to move a board whose picture link or image has since been
  // switched off or deleted.
  const r = await call('sb-billboards:place', placing.editing
    ? { id: placing.editing, centre: aimed.centre, facing: aimed.facing, scale: state.scale }
    : { model: placing.model, centre: aimed.centre, facing: aimed.facing, scale: state.scale, content: placing.content, label: placing.label });
  busy = false;
  if (!r.ok) { hud('aimNote', note(r, 'up')); return; }
  ghostEntity = 0;
  ghostPainted = false;
  safe('clear ghost picture', () => Billboards.destroy('ghost'), false);
  if (keepGoing) { hud('aimNote', { ok: true, key: 'billboards.tool.another' }); ghostSent = { at: 0, sig: '' }; return; }
  const editing = !!placing.editing;
  stopTool(false);
  void openPanel({ ok: true, key: editing ? 'billboards.r.moved' : 'billboards.r.up' });
}

/* ---- picking a mesh from the world ---- */

/** The last thing the pick ray rested on, so the game is only asked to describe something new. */
let pickSig = '';

function pickTick(): void {
  const look = lookRay(4000);
  const hit = look?.hit ?? null;
  const key = hit?.levelObject ?? null;
  const sig = `${key ?? ''}|${hit?.entity?.type ?? ''}`;
  if (sig === pickSig) return;
  pickSig = sig;
  const obj = key ? safe('describe', () => LevelObjects.describe(key), null) : null;
  if (obj?.mesh && obj.bounds) {
    picked = { mesh: obj.mesh, bounds: obj.bounds, position: obj.position ?? null, key: key ?? '' };
    const b = obj.bounds;
    setShape('pick', { type: 'box', center: b.center, size: { x: b.extent.x * 2, y: b.extent.y * 2, z: b.extent.z * 2 }, yaw: 0, color: BLUE_LINE, fill: BLUE_FILL, thickness: 2, visible: true });
    hud('pickAim', { mesh: obj.mesh, actor: obj.actor, size: { w: Math.round(Math.max(b.extent.x, b.extent.y) * 2), h: Math.round(b.extent.z * 2) } });
  } else {
    picked = null;
    safe('pick box', () => Shapes.setVisible('pick', false), false);
    hud('pickAim', { mesh: null, entity: hit?.entity?.type ?? null });
  }
}

function takePick(): void {
  if (!picked) { hud('aimNote', { ok: false, key: 'billboards.tool.needMesh' }); return; }
  const p = picked;
  stopTool(false);
  const base = p.mesh.split('/').pop()!.split('.')[0]!.replace(/^SM_/i, '');
  const name = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'board';
  const model = modelFromBounds(base.replace(/_/g, ' '), p.mesh, p.bounds, p.position);
  void openPanel().then(() => view.emit('picked', { name, model }));
}
