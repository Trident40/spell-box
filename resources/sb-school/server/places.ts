import fs from 'node:fs';
import path from 'node:path';
import type { Place, Places } from './config.js';

/** Where a player stands, as the game reports it. Positions are in centimetres. */
export interface Spot { x: number; y: number; z: number; yaw?: number; region?: string }

/**
 * Classrooms and the other places the school day sends students to, from config/places.json.
 * Staff fill them in standing in the room (/place set), and the file is written back for them.
 */
export function createPlaces(resourceDir: string | null, initial: Places) {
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

    /** Is this spot inside the place: within its radius, or in the game's own room of that name. */
    inside(id: string, at: Spot | null): boolean {
      const p = places[id];
      if (!p || !at) return false;
      if (p.region && at.region && p.region.toLowerCase() === at.region.toLowerCase()) return true;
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

    clear(id: string) {
      const p = places[id];
      if (!p) return false;
      places[id] = { label: p.label, position: null, radius: p.radius, region: '' };
      save();
      return true;
    },
  };
  return api;
}

export type PlacesApi = ReturnType<typeof createPlaces>;
