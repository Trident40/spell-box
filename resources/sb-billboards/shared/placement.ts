/*
 * The maths of putting a board somewhere: where it goes when you aim at a wall or a floor, which
 * way it faces, and where the mesh's own pivot has to be for its middle to land there.
 * Shared by the client (the ghost), the server (saving) and the tests. No game globals.
 *
 * Words used below:
 *  - centre: the middle of the picture, in world cm.
 *  - facing: the compass direction the picture faces, in degrees (Unreal yaw: 0 = +X, 90 = +Y).
 *  - pose:   where the mesh itself sits (its pivot) and its yaw. That's what the server spawns.
 */

export interface Vec3 { x: number; y: number; z: number }

/** A mesh that can be a board, and which bit of its material shows the picture. */
export interface BoardModel {
  label: string;
  /** Static mesh path, e.g. "/Game/Environment/.../SM_Sign_A.SM_Sign_A". */
  mesh: string;
  /** Material slot the picture goes on, 0 to 255. */
  slot: number;
  /** The texture parameter of that slot's material, e.g. "Diffuse Map" on a sign, "Diffuse" on a painting. */
  parameter: string;
  /** Size at scale 1, in cm: width and height of the face, depth front to back. */
  size: { width: number; height: number; depth: number };
  /** How far the mesh's pivot sits above its bottom edge, in cm at scale 1. */
  pivotUp: number;
  /** Which way the front faces when the mesh has yaw 0. 0 = +X. Fixing a back-to-front model is +180. */
  faceYaw: number;
  /** Optional material for that slot, for a mesh whose own material has no picture parameter. */
  material?: string;
}

export interface Pose { x: number; y: number; z: number; yaw: number }

export type Surface = 'wall' | 'floor' | 'ceiling' | 'free';

/** Everything the placing player has dialled in on top of where they aim. */
export interface AimState {
  /** Extra turn, degrees. */
  spin: number;
  /** Raise (+) or lower (-) from where it would sit, cm. */
  lift: number;
  /** Scale on top of the model's size. */
  scale: number;
  /** Ignore surfaces and hold it in the air in front of the camera. */
  free: boolean;
  /** How far in front of the camera it floats in free mode, cm. */
  distance: number;
}

export const DEFAULT_AIM: AimState = { spin: 0, lift: 0, scale: 1, free: false, distance: 400 };

export const norm = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return Math.round((d > 180 ? d - 360 : d) * 100) / 100;
};
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The pose the server spawns so the picture's middle lands on `centre`, facing `facing`. */
export function poseFor(model: BoardModel, scale: number, centre: Vec3, facing: number): Pose {
  const drop = (model.size.height / 2 - model.pivotUp) * scale;
  return { x: centre.x, y: centre.y, z: centre.z - drop, yaw: norm(facing - model.faceYaw) };
}

/** Back from a saved pose to the picture's middle and facing (moving a board starts from here). */
export function centreOf(model: BoardModel, scale: number, pose: Pose): { centre: Vec3; facing: number } {
  const lift = (model.size.height / 2 - model.pivotUp) * scale;
  return { centre: { x: pose.x, y: pose.y, z: pose.z + lift }, facing: norm(pose.yaw + model.faceYaw) };
}

/** What the camera sees: where it is, where it looks, and what the look ray hit (if anything). */
export interface AimInput {
  origin: Vec3;
  dir: Vec3;
  /** Camera yaw in degrees. */
  yaw: number;
  hit: { point: Vec3; normal: Vec3 } | null;
}

export interface Aimed { centre: Vec3; facing: number; surface: Surface }

/**
 * Where the board goes for this aim. Walls: flat against them, facing out. Floors: standing on
 * them, facing you. Ceilings: hanging from them. Nothing hit (or free mode): floating ahead.
 */
export function aim(model: BoardModel, input: AimInput, state: AimState): Aimed {
  const s = state.scale;
  const h = model.size.height * s;
  const d = Math.max(model.size.depth, 0.5) * s;
  const towardsMe = input.yaw + 180;
  const hit = state.free ? null : input.hit;
  if (!hit) {
    const at = { x: input.origin.x + input.dir.x * state.distance, y: input.origin.y + input.dir.y * state.distance, z: input.origin.z + input.dir.z * state.distance + state.lift };
    return { centre: at, facing: norm(towardsMe + state.spin), surface: 'free' };
  }
  const n = hit.normal;
  const p = hit.point;
  if (n.z >= 0.6) {
    return { centre: { x: p.x, y: p.y, z: p.z + h / 2 + state.lift }, facing: norm(towardsMe + state.spin), surface: 'floor' };
  }
  if (n.z <= -0.6) {
    return { centre: { x: p.x, y: p.y, z: p.z - h / 2 + state.lift }, facing: norm(towardsMe + state.spin), surface: 'ceiling' };
  }
  // A wall: out along its normal by half the board's depth plus a hair, so it never sinks in.
  const len = Math.hypot(n.x, n.y) || 1;
  const out = d / 2 + 0.6;
  return {
    centre: { x: p.x + (n.x / len) * out, y: p.y + (n.y / len) * out, z: p.z + state.lift },
    facing: norm((Math.atan2(n.y, n.x) * 180) / Math.PI + state.spin),
    surface: 'wall',
  };
}

/** The ghost outline: a box the size of the board, and a short line out of its front. */
export function ghostShapes(model: BoardModel, scale: number, centre: Vec3, facing: number) {
  const w = model.size.width * scale, h = model.size.height * scale, d = Math.max(model.size.depth, 2) * scale;
  const f = { x: Math.cos(rad(facing)), y: Math.sin(rad(facing)) };
  const front = { x: centre.x + f.x * (d / 2), y: centre.y + f.y * (d / 2), z: centre.z };
  const len = Math.min(80, w / 2 + 20);
  const tip = { x: front.x + f.x * len, y: front.y + f.y * len, z: front.z };
  // Two short barbs at the tip, so it reads as an arrow from any side.
  const barb = Math.min(18, len * 0.35);
  const side = (deg: number) => ({ x: tip.x + Math.cos(rad(facing + deg)) * barb, y: tip.y + Math.sin(rad(facing + deg)) * barb, z: tip.z });
  return {
    box: { type: 'box' as const, center: centre, size: { x: d, y: w, z: h }, yaw: facing },
    arrow: { type: 'line' as const, from: front, to: tip },
    head: [{ type: 'line' as const, from: tip, to: side(150) }, { type: 'line' as const, from: tip, to: side(-150) }] as const,
  };
}

/**
 * Makes a model from a mesh the staff member aimed at in the world. The game gives its box in
 * world space and the actor's position, not its rotation, so this guesses: the thin side is the
 * depth, and the front faces along that thin axis. "Flip" in the panel fixes a wrong guess.
 */
export function modelFromBounds(label: string, mesh: string, bounds: { center: Vec3; extent: Vec3 }, position: Vec3 | null, parameter = 'Diffuse Map'): BoardModel {
  const ex = Math.abs(bounds.extent.x), ey = Math.abs(bounds.extent.y), ez = Math.abs(bounds.extent.z);
  const thinX = ex <= ey;
  const bottom = bounds.center.z - ez;
  const pivotUp = position ? Math.max(0, Math.min(ez * 2, position.z - bottom)) : ez;
  const r = (n: number) => Math.round(n * 10) / 10;
  return {
    label: label.slice(0, 40),
    mesh,
    slot: 0,
    parameter,
    size: { width: r(2 * Math.max(ex, ey)), height: r(2 * ez), depth: r(Math.max(1, 2 * Math.min(ex, ey))) },
    pivotUp: r(pivotUp),
    faceYaw: thinX ? 0 : 90,
  };
}

/** Is this a usable model? Returns a reason when it isn't. Used on config, the database and the panel. */
export function checkModel(raw: unknown): { ok: true; model: BoardModel } | { ok: false; reason: string; key: string; vars: { field: string } } {
  const m = (raw ?? {}) as Record<string, any>;
  const num = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  if (typeof m.mesh !== 'string' || !/^\/[\w/.\- ]{3,300}$/.test(m.mesh)) return { ok: false, reason: 'mesh should be an asset path like /Game/.../SM_Sign.SM_Sign', key: 'billboards.e.modelField', vars: { field: 'mesh' } };
  if (!num(m.slot ?? 0, 0, 255) || !Number.isInteger(m.slot ?? 0)) return { ok: false, reason: 'slot should be a whole number from 0 to 255', key: 'billboards.e.modelField', vars: { field: 'slot' } };
  if (typeof (m.parameter ?? 'Diffuse Map') !== 'string' || !(m.parameter ?? 'Diffuse Map').trim() || (m.parameter ?? '').length > 64) return { ok: false, reason: 'parameter should be the texture parameter name, like "Diffuse Map"', key: 'billboards.e.modelField', vars: { field: 'parameter' } };
  const size = m.size ?? {};
  if (!num(size.width, 1, 100000) || !num(size.height, 1, 100000) || !num(size.depth ?? 2, 0, 100000)) return { ok: false, reason: 'size should be { "width", "height", "depth" } in cm', key: 'billboards.e.modelField', vars: { field: 'size' } };
  if (!num(m.pivotUp ?? 0, -100000, 100000)) return { ok: false, reason: 'pivotUp should be a number of cm', key: 'billboards.e.modelField', vars: { field: 'pivotUp' } };
  if (!num(m.faceYaw ?? 0, -360, 360)) return { ok: false, reason: 'faceYaw should be degrees, -360 to 360', key: 'billboards.e.modelField', vars: { field: 'faceYaw' } };
  if (m.material !== undefined && m.material !== null && m.material !== '' && (typeof m.material !== 'string' || !/^\/[\w/.\- ]{3,300}$/.test(m.material))) return { ok: false, reason: 'material should be an asset path, or left out', key: 'billboards.e.modelField', vars: { field: 'material' } };
  return {
    ok: true,
    model: {
      label: typeof m.label === 'string' && m.label.trim() ? m.label.trim().slice(0, 40) : m.mesh.split('/').pop()!.split('.')[0]!,
      mesh: m.mesh,
      slot: m.slot ?? 0,
      parameter: (m.parameter ?? 'Diffuse Map').trim(),
      size: { width: size.width, height: size.height, depth: size.depth ?? 2 },
      pivotUp: m.pivotUp ?? size.height / 2,
      faceYaw: m.faceYaw ?? 0,
      ...(typeof m.material === 'string' && m.material ? { material: m.material } : {}),
    },
  };
}
