import fs from 'node:fs';
import path from 'node:path';
import type { Place, Places } from './config.js';
import type { GameLocation } from './hogwarts.js';

/** Where a player stands, as the game reports it. Positions are in centimetres. */
export interface Spot { x: number; y: number; z: number; yaw?: number; region?: string }

/** Slack around a room's box, in centimetres, so standing in the doorway or on a desk still counts. */
const VOLUME_SLACK = 150;

type Volume = NonNullable<Place['volume']>;

/** A box's turn, worked out once: every student is checked against their room every few seconds. */
const turns = new WeakMap<Volume, { cos: number; sin: number; reach: number }>();
const turnOf = (v: Volume) => {
  let t = turns.get(v);
  if (!t) {
    const a = (-v.yaw * Math.PI) / 180;
    // Nothing further than this from the centre (on the floor plan) can be inside, however it's turned.
    t = { cos: Math.cos(a), sin: Math.sin(a), reach: Math.hypot(v.extent.x, v.extent.y) };
    turns.set(v, t);
  }
  return t;
};

/** Is a spot inside a turned box (centre, half-size, yaw in degrees)? */
export function inVolume(v: Volume, at: Spot, slack = VOLUME_SLACK): boolean {
  const dz = at.z - v.center.z;
  if (Math.abs(dz) > v.extent.z + slack) return false;
  const dx = at.x - v.center.x, dy = at.y - v.center.y;
  const t = turnOf(v);
  const reach = t.reach + slack * 1.5;
  if (dx * dx + dy * dy > reach * reach) return false; // nowhere near: skip the turn
  const lx = dx * t.cos - dy * t.sin;
  const ly = dx * t.sin + dy * t.cos;
  return Math.abs(lx) <= v.extent.x + slack && Math.abs(ly) <= v.extent.y + slack;
}

/**
 * Fills in places that nobody has set from the shipped defaults (the game's own rooms), and adds
 * any default place the file doesn't have yet. Places staff have set are left alone. Returns the ids
 * it filled, so a server that booted before the game data shipped picks it up without a reset.
 */
export function fillFromDefaults(places: Places, defaults: Places): string[] {
  const filled: string[] = [];
  for (const [id, d] of Object.entries(defaults)) {
    const p = places[id];
    if (!d.position) { if (!p) places[id] = structuredClone(d); continue; }
    if (!p) { places[id] = structuredClone(d); filled.push(id); continue; }
    if (!p.position && !p.region && !p.volume) {
      places[id] = { ...structuredClone(d), label: p.label, radius: p.radius };
      filled.push(id);
    }
  }
  return filled;
}

/**
 * Classrooms and the other places the school day sends students to, from config/places.json.
 * Staff fill them in standing in the room (/place set), and the file is written back for them.
 */
export function createPlaces(resourceDir: string | null, initial: Places, defaults: Places = {}) {
  const places: Places = structuredClone(initial);
  const file = resourceDir ? path.join(resourceDir, 'config', 'places.json') : null;

  const save = () => {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(places, null, 2) + '\n');
  };

  const api = {
    get: (id: string): Place | undefined => places[id],
    all: () => places,
    /** True once someone has set where it is. */
    known: (id: string) => !!places[id]?.position,
    label: (id: string) => places[id]?.label ?? id,

    /** Is this spot inside the place: in the game's own room of that name, in its box, or within its radius. */
    inside(id: string, at: Spot | null): boolean {
      const p = places[id];
      if (!p || !at) return false;
      if (p.region && at.region && p.region.toLowerCase() === at.region.toLowerCase()) return true;
      if (p.volume) return inVolume(p.volume, at);
      if (!p.position) return false;
      return Math.hypot(at.x - p.position.x, at.y - p.position.y, at.z - p.position.z) <= p.radius * 100;
    },

    /** Metres between a spot and the place, or null when it isn't set. */
    distance(id: string, at: Spot): number | null {
      const p = places[id]?.position;
      return p ? Math.hypot(at.x - p.x, at.y - p.y, at.z - p.z) / 100 : null;
    },

    /**
     * Sets a place to where someone is standing. The game's room name is kept too when it's a
     * specific one (HOG_Class_Potions), never a broad area like "Hogwarts".
     */
    set(id: string, at: Spot, radius?: number, label?: string) {
      const old = places[id];
      const region = at.region && at.region.includes('_') ? at.region : '';
      places[id] = {
        label: label ?? old?.label ?? id,
        position: { x: Math.round(at.x), y: Math.round(at.y), z: Math.round(at.z) },
        ...(at.yaw !== undefined ? { yaw: Math.round(at.yaw) } : {}),
        radius: radius ?? old?.radius ?? 12,
        region,
      };
      save();
      return places[id]!;
    },

    /** Points a place at one of the game's own rooms (see hogwarts.ts). */
    use(id: string, gameId: string, g: GameLocation, label?: string) {
      const old = places[id];
      places[id] = {
        label: label ?? old?.label ?? id,
        position: { ...g.position },
        radius: old?.radius ?? 12,
        region: gameId,
        volume: structuredClone(g.volume),
      };
      save();
      return places[id]!;
    },

    /** Forgets what staff set. Places the game knows go back to the game's own room; the rest are unset. */
    clear(id: string) {
      const p = places[id];
      if (!p) return false;
      const d = defaults[id];
      places[id] = d?.position ? { ...structuredClone(d), label: p.label } : { label: p.label, position: null, radius: p.radius, region: '' };
      save();
      return true;
    },
  };
  return api;
}

export type PlacesApi = ReturnType<typeof createPlaces>;
