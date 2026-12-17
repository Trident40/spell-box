import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';
import { toTexture, type BoardContent, type LiveData } from '../shared/content.js';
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
/** What's actually drawn right now, by board id, so nothing is redone needlessly. */
const drawn = new Map<string, string>();
let live: LiveData = {};
let webRange = 3000;

const isWeb = (b: ClientBoard) => b.content.kind !== 'image';
const textureOf = (b: ClientBoard) => toTexture(b.content, live);

function draw(b: ClientBoard, near: boolean): void {
  const key = `board:${b.id}`;
  if (isWeb(b) && !near) {
    if (drawn.delete(b.id)) safe('hide a far board', () => Billboards.destroy(key), false);
    return;
  }
  const tex = textureOf(b);
  const sig = JSON.stringify([b.entity, b.slot, b.parameter, tex]);
  if (drawn.get(b.id) === sig) return;
  const ok = safe(`draw board ${b.id}`, () => Billboards.create(key, { entity: b.entity, slot: b.slot, parameter: b.parameter, ...tex }), false);
  if (ok) drawn.set(b.id, sig); else drawn.delete(b.id);
}

function undraw(id: string): void {
  if (drawn.delete(id)) safe('remove a board', () => Billboards.destroy(`board:${id}`), false);
}

function here(): Vec3 | null {
  return safe('position', () => LocalPlayer.getPosition(), null);
}

function redrawAll(): void {
  const me = here();
  for (const b of boards.values()) {
    const near = !!me && Math.hypot(b.centre.x - me.x, b.centre.y - me.y, b.centre.z - me.z) <= webRange;
    draw(b, near);
  }
}

core.on('sb-billboards:all', (p: { boards?: ClientBoard[]; live?: LiveData; webRange?: number }) => {
  if (typeof p?.webRange === 'number') webRange = p.webRange;
  live = p?.live ?? {};
  const keep = new Set((p?.boards ?? []).map((b) => b.id));
  for (const id of [...boards.keys()]) if (!keep.has(id)) { boards.delete(id); undraw(id); }
  for (const b of p?.boards ?? []) boards.set(b.id, b);
  redrawAll();
});
core.on('sb-billboards:set', (p: { board?: ClientBoard }) => {
  if (!p?.board) return;
  boards.set(p.board.id, p.board);
  redrawAll();
});
core.on('sb-billboards:remove', (p: { id?: string }) => {
  if (typeof p?.id !== 'string') return;
  boards.delete(p.id);
  undraw(p.id);
});
core.on('sb-billboards:live', (p: { live?: LiveData }) => {
  live = p?.live ?? {};
  redrawAll();
});

// Ask for the boards until the server answers (it might still be starting).
let gotBoards = false;
const ask = (tries: number) => {
  if (gotBoards || tries <= 0) return;
  core.callbacks.trigger('sb-billboards:all').then(() => { gotBoards = true; }).catch(() => setTimeout(() => ask(tries - 1), 3000));
};
ask(20);
// Live pages come and go with distance.
setInterval(() => { if (boards.size) redrawAll(); }, 1500);

/* =====================================================================================
 * Staff: the panel
 * ===================================================================================== */

const view = createManagedView(core, {
  resource: 'sb-billboards', name: 'billboards', url: 'fw://resources/sb-billboards/dist/ui/index.html', zIndex: 45,
  onRevoked: () => { stopTool(false); },
  onReset: () => { panelOpen = false; },
});
let panelOpen = false;

interface PanelData { boards: { id: string; model: string; content: BoardContent; scale: number; label: string }[]; models: ({ name: string } & BoardModel)[]; [k: string]: unknown }
let lastPanel: PanelData | null = null;

/** What the crosshair is on: a trace along the middle of the view. */
function lookRay(range = 3000, ignore: number[] = []) {
  const ray = safe('camera ray', () => Camera.screenToRay(0.5, 0.5), null);
  if (!ray) return null;
  const end = { x: ray.origin.x + ray.dir.x * range, y: ray.origin.y + ray.dir.y * range, z: ray.origin.z + ray.dir.z * range };
  const hit = safe('trace', () => World.lineTrace({ x: ray.origin.x, y: ray.origin.y, z: ray.origin.z }, end, { ignore, complex: true }), null);
  return { origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z }, dir: { x: ray.dir.x, y: ray.dir.y, z: ray.dir.z }, hit };
}

async function openPanel(note?: { ok: boolean; message: string }): Promise<void> {
  const look = lookRay();
  const lookingAt = look?.hit?.entity?.type === 'worldObject' ? look.hit.entity.id : undefined;
  try {
    const data = await core.callbacks.trigger<PanelData & { ok?: false; reason?: string }>('sb-billboards:open', { lookingAt });
    if (data?.ok === false) return;
    lastPanel = data;
    view.emit('open', { data, note: note ?? null });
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

const call = async (name: string, input: unknown): Promise<{ ok: boolean; reason?: string; [k: string]: unknown }> => {
  try { return await core.callbacks.trigger(name, input); } catch (e) { return { ok: false, reason: (e as Error)?.message ?? 'No answer from the server.' }; }
};

view.on('edit', async (p: { id: string; content?: unknown; label?: string; scale?: number }) => {
  const r = await call('sb-billboards:edit', p);
  void openPanel({ ok: r.ok, message: r.ok ? 'Board updated.' : r.reason ?? "Couldn't change it." });
});
view.on('remove', async (p: { id: string }) => {
  const r = await call('sb-billboards:remove', p);
  void openPanel({ ok: r.ok, message: r.ok ? 'Board taken down.' : r.reason ?? "Couldn't take it down." });
});
view.on('saveModel', async (p: { name: string; model: unknown }) => {
  const r = await call('sb-billboards:model', p);
  void openPanel({ ok: r.ok, message: r.ok ? `Model "${p.name}" saved.` : r.reason ?? "Couldn't save the model." });
});
view.on('removeModel', async (p: { name: string }) => {
  const r = await call('sb-billboards:modelRemove', p);
  void openPanel({ ok: r.ok, message: r.ok ? `Model "${p.name}" removed.` : r.reason ?? "Couldn't remove it." });
});
view.on('place', (p: { model: string; content: BoardContent; label?: string; scale?: number }) => {
  const m = lastPanel?.models.find((x) => x.name === p.model);
  if (!m) return;
  startPlacing({ model: p.model, data: m, content: p.content, label: p.label ?? '', scale: p.scale ?? 1 });
});
view.on('move', (p: { id: string }) => {
  const b = lastPanel?.boards.find((x) => x.id === p.id);
  const m = b && lastPanel?.models.find((x) => x.name === b.model);
  if (!b || !m) return;
  startPlacing({ model: b.model, data: m, content: b.content, label: b.label, scale: b.scale, editing: b.id });
});
view.on('pick', () => startPicking());

/* =====================================================================================
 * Staff: placing (the ghost) and picking a mesh from the world
 * ===================================================================================== */

interface Placing { model: string; data: BoardModel; content: BoardContent; label: string; scale: number; editing?: string }

let tool: 'place' | 'pick' | null = null;
let placing: Placing | null = null;
let state: AimState = { ...DEFAULT_AIM };
let aimed: Aimed | null = null;
let tick = -1;
let ghostEntity = 0;
let ghostSent = { at: 0, sig: '' };
let busy = false;
let picked: { mesh: string; bounds: { center: Vec3; extent: Vec3 }; position: Vec3 | null; key: string } | null = null;

const GOLD_LINE = { r: 2.4, g: 1.7, b: 0.45 };
const GOLD_FILL = { r: 1, g: 0.72, b: 0.2, a: 0.16 };
const RED_LINE = { r: 2.2, g: 0.35, b: 0.3 };
const RED_FILL = { r: 1, g: 0.2, b: 0.15, a: 0.14 };
const BLUE_LINE = { r: 0.5, g: 1.4, b: 2.4 };
const BLUE_FILL = { r: 0.3, g: 0.6, b: 1, a: 0.12 };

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
  ghostSent = { at: 0, sig: '' };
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

function placeTick(): void {
  if (!placing) return;
  const editingEntity = placing.editing ? boards.get(placing.editing)?.entity ?? 0 : 0;
  const look = lookRay(2500, [ghostEntity, editingEntity].filter(Boolean));
  if (!look) return;
  const rot = safe('look', () => LocalPlayer.getControlRotation(), null);
  const hit = look.hit ? { point: look.hit.impactPoint, normal: look.hit.impactNormal } : null;
  aimed = aim(placing.data, { origin: look.origin, dir: look.dir, yaw: rot?.yaw ?? 0, hit }, state);
  const g = ghostShapes(placing.data, state.scale, aimed.centre, aimed.facing);
  const good = aimed.surface !== 'free' || state.free;
  const box = { ...g.box, color: good ? GOLD_LINE : RED_LINE, fill: good ? GOLD_FILL : RED_FILL, thickness: 2.5 };
  if (!safe('ghost box', () => Shapes.update('ghost', box), false)) safe('ghost box', () => Shapes.create('ghost', box), false);
  const arrow = { ...g.arrow, color: good ? GOLD_LINE : RED_LINE, thickness: 3 };
  if (!safe('ghost arrow', () => Shapes.update('ghost:front', arrow), false)) safe('ghost arrow', () => Shapes.create('ghost:front', arrow), false);
  syncGhostMesh();
  const me = here();
  hud('aim', {
    surface: aimed.surface, free: state.free, scale: state.scale, spin: state.spin, lift: state.lift,
    width: Math.round(placing.data.size.width * state.scale), height: Math.round(placing.data.size.height * state.scale),
    distance: me ? Math.round(Math.hypot(aimed.centre.x - me.x, aimed.centre.y - me.y, aimed.centre.z - me.z) / 100) : null,
  });
}

/** The real mesh, seen only by this staff member, with the picture on it. A few times a second. */
function syncGhostMesh(): void {
  if (!placing || !aimed || busy) return;
  const now = Date.now();
  const r = (n: number) => Math.round(n / 3) * 3;
  const sig = JSON.stringify([placing.model, r(aimed.centre.x), r(aimed.centre.y), r(aimed.centre.z), Math.round(aimed.facing), state.scale]);
  if (sig === ghostSent.sig || now - ghostSent.at < 160) return;
  ghostSent = { at: now, sig };
  busy = true;
  call('sb-billboards:ghost', { model: placing.model, centre: aimed.centre, facing: aimed.facing, scale: state.scale })
    .then((res) => {
      const entity = typeof res?.entity === 'number' ? res.entity : 0;
      if (!tool || !placing) return;
      if (entity && entity !== ghostEntity) {
        ghostEntity = entity;
        const tex = toTexture(placing.content, live);
        safe('ghost picture', () => Billboards.create('ghost', { entity, slot: placing!.data.slot, parameter: placing!.data.parameter, ...tex }), false);
      }
    })
    .finally(() => { busy = false; });
}

async function confirm(): Promise<void> {
  if (!placing || !aimed || busy) return;
  if (aimed.surface === 'free' && !state.free) {
    hud('aimNote', { ok: false, message: 'Aim at a wall or the floor (or press G to place it in the air).' });
    return;
  }
  const keepGoing = fine() && !placing.editing;
  busy = true;
  const r = await call('sb-billboards:place', {
    id: placing.editing, model: placing.model, centre: aimed.centre, facing: aimed.facing, scale: state.scale,
    content: placing.content, label: placing.label,
  });
  busy = false;
  if (!r.ok) { hud('aimNote', { ok: false, message: r.reason ?? "Couldn't put it up." }); return; }
  ghostEntity = 0;
  safe('clear ghost picture', () => Billboards.destroy('ghost'), false);
  if (keepGoing) { hud('aimNote', { ok: true, message: 'Up! Placing another.' }); ghostSent = { at: 0, sig: '' }; return; }
  const editing = !!placing.editing;
  stopTool(false);
  void openPanel({ ok: true, message: editing ? 'Board moved.' : 'Board up.' });
}

/* ---- picking a mesh from the world ---- */

function pickTick(): void {
  const look = lookRay(4000);
  const hit = look?.hit ?? null;
  const key = hit?.levelObject ?? null;
  const obj = key ? safe('describe', () => LevelObjects.describe(key), null) : null;
  if (obj?.mesh && obj.bounds) {
    picked = { mesh: obj.mesh, bounds: obj.bounds, position: obj.position ?? null, key: key ?? "" };
    const b = obj.bounds;
    const box = { type: 'box' as const, center: b.center, size: { x: b.extent.x * 2, y: b.extent.y * 2, z: b.extent.z * 2 }, yaw: 0, color: BLUE_LINE, fill: BLUE_FILL, thickness: 2, visible: true };
    if (!safe('pick box', () => Shapes.update('pick', box), false)) safe('pick box', () => Shapes.create('pick', box), false);
    hud('pickAim', { mesh: obj.mesh, actor: obj.actor, size: { w: Math.round(Math.max(b.extent.x, b.extent.y) * 2), h: Math.round(b.extent.z * 2) } });
  } else {
    picked = null;
    safe('pick box', () => Shapes.setVisible('pick', false), false);
    hud('pickAim', { mesh: null, entity: hit?.entity?.type ?? null });
  }
}

function takePick(): void {
  if (!picked) { hud('aimNote', { ok: false, message: "Aim at a sign, a painting or a poster that's part of the world." }); return; }
  const p = picked;
  stopTool(false);
  const base = p.mesh.split('/').pop()!.split('.')[0]!.replace(/^SM_/i, '');
  const name = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'board';
  const model = modelFromBounds(base.replace(/_/g, ' '), p.mesh, p.bounds, p.position);
  void openPanel().then(() => view.emit('picked', { name, model }));
}
