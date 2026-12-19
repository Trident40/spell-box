// What the server and the client both need: matching a hit against a target, checking what other
// resources register, and the wire format. No game globals in here, so it runs (and tests) anywhere.
import type { EyeEntityType, EyeHit, EyeTarget, EyeVec3 } from '@spellbox/sdk';

export const ENTITY_TYPES: readonly EyeEntityType[] = ['player', 'npc', 'worldObject', 'beast', 'character'];

export interface HitForMatch extends EyeHit {
  /** Server only: mesh path of the world object under the eye. */
  modelPath?: string | null;
  /** Server only: the map the player is on, for zones that name one. */
  areaId?: string | null;
}

export function isVec3(v: unknown): v is EyeVec3 {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return [o.x, o.y, o.z].every((n) => typeof n === 'number' && Number.isFinite(n));
}

export const pick = (v: EyeVec3): EyeVec3 => ({ x: v.x, y: v.y, z: v.z });

export function dist(a: EyeVec3, b: EyeVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** A box centred on `center`, `size` is the full size, turned `heading` degrees around Z. */
export function inBox(p: EyeVec3, center: EyeVec3, size: EyeVec3, heading = 0): boolean {
  const rad = (-heading * Math.PI) / 180;
  const dx = p.x - center.x, dy = p.y - center.y;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= size.x / 2 && Math.abs(ly) <= size.y / 2 && Math.abs(p.z - center.z) <= size.z / 2;
}

/** True when this target covers the hit. */
export function matches(spec: EyeTarget, hit: HitForMatch): boolean {
  switch (spec.type) {
    case 'global':
      return !!hit.entity && (spec.entityType === 'any' || spec.entityType === hit.entity.type);
    case 'entity':
      return !!hit.entity && spec.ids.includes(hit.entity.id);
    case 'model': {
      if (!hit.entity || hit.entity.type !== 'worldObject' || !hit.modelPath) return false;
      const m = hit.modelPath.toLowerCase();
      return spec.models.some((x) => (spec.match === 'contains' ? m.includes(x.toLowerCase()) : m === x.toLowerCase()));
    }
    case 'levelObject':
      return !!hit.levelObject && spec.keys.includes(hit.levelObject);
    case 'sphere':
      if (spec.areaId && hit.areaId !== undefined && hit.areaId !== spec.areaId) return false;
      return dist(hit.location, spec.center) <= spec.radius;
    case 'box':
      if (spec.areaId && hit.areaId !== undefined && hit.areaId !== spec.areaId) return false;
      return inBox(hit.location, spec.center, spec.size, spec.heading ?? 0);
  }
}

const bad = (msg: string) => new TypeError(`sb-3rdeye: ${msg}`);

/** Throws a readable error for a target that makes no sense, so the resource that added it finds out at start-up. */
export function checkTarget(spec: unknown, allowModel: boolean): EyeTarget {
  if (!spec || typeof spec !== 'object') throw bad('a target must be an object');
  const s = spec as Record<string, any>;
  const list = (v: unknown, what: string): unknown[] => {
    if (!Array.isArray(v) || v.length === 0) throw bad(`${what} must be a list with something in it`);
    return v;
  };
  switch (s.type) {
    case 'global':
      if (s.entityType !== 'any' && !ENTITY_TYPES.includes(s.entityType)) throw bad(`unknown entityType "${s.entityType}"`);
      return { type: 'global', entityType: s.entityType };
    case 'entity':
      return { type: 'entity', ids: list(s.ids, 'ids').map((n) => { if (!Number.isInteger(n)) throw bad('ids must be whole numbers'); return n as number; }) };
    case 'model':
      if (!allowModel) throw bad('model targets only work on the server');
      return { type: 'model', models: list(s.models, 'models').map(String), match: s.match === 'contains' ? 'contains' : 'exact' };
    case 'levelObject':
      return { type: 'levelObject', keys: list(s.keys, 'keys').map(String) };
    case 'sphere':
      if (!isVec3(s.center) || !(s.radius > 0)) throw bad('a sphere needs center {x,y,z} and a radius above 0');
      return { type: 'sphere', center: pick(s.center), radius: s.radius, ...(s.areaId ? { areaId: String(s.areaId) } : {}) };
    case 'box':
      if (!isVec3(s.center) || !isVec3(s.size)) throw bad('a box needs center and size {x,y,z}');
      return { type: 'box', center: pick(s.center), size: pick(s.size), heading: Number(s.heading) || 0, ...(s.areaId ? { areaId: String(s.areaId) } : {}) };
    default:
      throw bad(`unknown target type "${s.type}"`);
  }
}

export interface Normalized<O> {
  name: string;
  label: string;
  icon: string | null;
  distance: number;
  order: number;
  raw: O;
}

export function normalize<O extends { name: string; label: string; icon?: string; distance?: number; order?: number }>(
  options: O | O[],
  defaultDistance: number,
): Normalized<O>[] {
  const list = Array.isArray(options) ? options : [options];
  if (list.length === 0) throw bad('add at least one option');
  const seen = new Set<string>();
  return list.map((o) => {
    if (!o || typeof o.name !== 'string' || !o.name) throw bad('every option needs a name');
    if (typeof o.label !== 'string' || !o.label) throw bad(`option "${o.name}" needs a label`);
    if (seen.has(o.name)) throw bad(`two options are called "${o.name}"`);
    seen.add(o.name);
    return {
      name: o.name,
      label: o.label.slice(0, 80),
      icon: typeof o.icon === 'string' ? o.icon : null,
      distance: typeof o.distance === 'number' && o.distance > 0 ? o.distance : defaultDistance,
      order: typeof o.order === 'number' ? o.order : 0,
      raw: o,
    };
  });
}

/** One option as it travels to the client. `key` is "<registration>\u0001<option>". */
export interface WireOption {
  key: string;
  label: string;
  icon: string | null;
  distance: number;
  order: number;
  local?: boolean;
  /** Shown but greyed out, with this reason (already in the player's language). */
  disabled?: string;
}

const SEP = '\u0001';
export const optionKey = (regId: string, name: string) => regId + SEP + name;
export function splitKey(key: string): [string, string] | null {
  const i = key.indexOf(SEP);
  return i <= 0 ? null : [key.slice(0, i), key.slice(i + 1)];
}

/** Lower `order` first, then alphabetical, then by key so two equal labels never swap places between looks. */
export const byOrder = (a: WireOption, b: WireOption) =>
  a.order - b.order || a.label.localeCompare(b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** What the server tells each client about the eye (config/3rdeye.json, minus the server-only bits). */
export interface EyeClientConfig {
  key: string;
  mode: 'hold' | 'toggle';
  selectKey: string;
  rayLength: number;
  defaultDistance: number;
  traceIntervalMs: number;
  traceCharacters: boolean;
  freezeMovement: boolean;
  zoneGridCm: number;
  debug: boolean;
  /** With a still camera, how often the eye looks again anyway (someone may walk into view), in ms. */
  idleTraceMs?: number;
}

/** Names on the sb-core push channel and callbacks. */
export const EV = {
  config: 'sb-3rdeye:config',
  enabled: 'sb-3rdeye:enabled',
  invalidate: 'sb-3rdeye:invalidate',
  resolve: 'sb-3rdeye:resolve',
  select: 'sb-3rdeye:select',
  hello: 'sb-3rdeye:hello',
  /** The Interest summary changed (a resource added or took away options). */
  interest: 'sb-3rdeye:interest',
} as const;

/**
 * A short summary of what the server has options for, so the client only asks about things that
 * could have any. Looking across bare floor with no zones registered costs the server nothing.
 */
export interface Interest {
  /** Entity types with a global registration ('any' for all of them). */
  globals: (EyeEntityType | 'any')[];
  /** Some registration names entities by id. */
  entities: boolean;
  /** Some registration names world objects by mesh. */
  models: boolean;
  levelObjects: boolean;
  /** Spheres or boxes: any surface can have options. */
  zones: boolean;
}

export function interestOf(specs: Iterable<EyeTarget>): Interest {
  const globals = new Set<EyeEntityType | 'any'>();
  const i: Interest = { globals: [], entities: false, models: false, levelObjects: false, zones: false };
  for (const s of specs) {
    if (s.type === 'global') globals.add(s.entityType);
    else if (s.type === 'entity') i.entities = true;
    else if (s.type === 'model') i.models = true;
    else if (s.type === 'levelObject') i.levelObjects = true;
    else i.zones = true;
  }
  i.globals = [...globals].sort();
  return i;
}

/** Could anything the server knows about match this hit? With no summary yet, assume so. */
export function worthAsking(i: Interest | null | undefined, hit: EyeHit): boolean {
  if (!i) return true;
  if (i.zones) return true;
  if (hit.levelObject && i.levelObjects) return true;
  const e = hit.entity;
  if (!e) return false;
  if (i.entities) return true;
  if (e.type === 'worldObject' && i.models) return true;
  return i.globals.includes('any') || i.globals.includes(e.type);
}
