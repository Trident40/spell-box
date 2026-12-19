/*
 * Which boards a player's game paints right now. The game takes 256 custom textures per player
 * across every resource, and every live board (a design, a picture link, a web page) is a small
 * browser running in the background, so boards are streamed in by distance: nearest first, up to
 * a budget, live ones only close by and only so many at once. A board already drawn gets a little
 * extra range before it's dropped, so walking along the edge doesn't make it flicker in and out.
 * Shared by the client and the tests. No game globals.
 */

import type { Vec3 } from './placement.js';

export interface StreamBoard { id: string; centre: Vec3; live: boolean }

export interface StreamOptions {
  /** Server images are drawn this close (cm). */
  imageRange: number;
  /** Live boards are drawn this close (cm). */
  webRange: number;
  /** Most boards drawn at once. */
  budget: number;
  /** Most live boards drawn at once. */
  maxLive: number;
  /** Range multiplier for boards already drawn. */
  slack?: number;
}

/** The ids to draw, nearest first. With no position yet, keeps whatever is drawn. */
export function pickDrawn(boards: Iterable<StreamBoard>, me: Vec3 | null, drawn: { has(id: string): boolean }, o: StreamOptions): string[] {
  const all = [...boards];
  if (!me) return all.filter((b) => drawn.has(b.id)).map((b) => b.id);
  const slack = o.slack ?? 1.1;
  const near: { id: string; d: number; live: boolean }[] = [];
  for (const b of all) {
    const dx = b.centre.x - me.x, dy = b.centre.y - me.y, dz = b.centre.z - me.z;
    const d = dx * dx + dy * dy + dz * dz;
    const range = (b.live ? o.webRange : o.imageRange) * (drawn.has(b.id) ? slack : 1);
    if (d <= range * range) near.push({ id: b.id, d, live: b.live });
  }
  near.sort((a, b) => a.d - b.d);
  const out: string[] = [];
  let live = 0;
  for (const b of near) {
    if (out.length >= o.budget) break;
    if (b.live) { if (live >= o.maxLive) continue; live++; }
    out.push(b.id);
  }
  return out;
}
