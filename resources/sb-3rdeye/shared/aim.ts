// The client's decisions about aiming, kept free of game globals so they can be tested on their own:
// when the eye needs to look again, and what the eye and its list should show for what it found.
import type { EyeVec3 } from '@spellbox/sdk';
import { arrange, type WireOption } from './match.js';

export interface Pose { position: EyeVec3; rotation: { pitch: number; yaw: number; roll?: number } }

/**
 * Decides whether a fresh line trace is worth it. Two traces every 50 ms add up, and most of the
 * time the camera hasn't moved at all. A still camera still traces now and then (`idleMs`), so
 * someone walking into the eye's path is noticed.
 */
export class TraceGate {
  private last: Pose | null = null;
  private at = -Infinity;
  constructor(
    public idleMs = 250,
    /** cm the camera must move before it counts. */
    private moveCm = 2,
    /** Degrees the camera must turn before it counts. */
    private turnDeg = 0.15,
  ) {}

  /** True when the camera moved or turned enough, or the last trace is older than `idleMs`. */
  due(pose: Pose, now: number): boolean {
    const l = this.last;
    if (!l || now - this.at >= this.idleMs) return true;
    const dx = pose.position.x - l.position.x, dy = pose.position.y - l.position.y, dz = pose.position.z - l.position.z;
    if (dx * dx + dy * dy + dz * dz > this.moveCm * this.moveCm) return true;
    return angle(pose.rotation.pitch, l.rotation.pitch) > this.turnDeg || angle(pose.rotation.yaw, l.rotation.yaw) > this.turnDeg;
  }

  /** Call after each trace that was actually made. */
  traced(pose: Pose, now: number) {
    this.last = { position: { ...pose.position }, rotation: { pitch: pose.rotation.pitch, yaw: pose.rotation.yaw } };
    this.at = now;
  }

  /** Forget the last pose: the next call to `due` says yes. */
  reset() { this.last = null; this.at = -Infinity; }
}

/** Smallest difference between two angles in degrees (359 and 1 are 2 apart). */
export const angle = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/** Slack on the client's own reach check, in cm (the server has its own, stricter one). */
export const CLIENT_SLACK_CM = 50;

/** One row of the list, as the page draws it. */
export interface UiOption { key: string; label: string; icon: string | null; disabled?: string; group?: string; children?: UiOption[] }

export interface Sight {
  /** In reach, in menu order. Disabled ones are included, with their reason. */
  options: WireOption[];
  /** There are options here, but you need to be closer for every one of them. */
  far: boolean;
  /** How much closer, in cm, for the nearest-reaching option (0 when something is in reach). */
  closer: number;
}

/**
 * What the eye shows for a hit: the options in reach, in order, server and local together.
 * The same key twice (a local option shadowing nothing, a stale duplicate) shows once.
 */
export function sight(all: readonly WireOption[], distance: number): Sight {
  const seen = new Set<string>();
  const inReach: WireOption[] = [];
  let closer = Infinity;
  for (const o of all) {
    if (seen.has(o.key)) continue;
    seen.add(o.key);
    const over = distance - (o.distance + CLIENT_SLACK_CM);
    if (over <= 0) inReach.push(o);
    else if (over < closer) closer = over;
  }
  return { options: arrange(inReach), far: inReach.length === 0 && seen.size > 0, closer: inReach.length ? 0 : (Number.isFinite(closer) ? Math.ceil(closer) : 0) };
}

/**
 * The eye key, for hold mode with the double-tap latch: two quick taps keep the eye open until the
 * next press, so nobody has to hold a key down to use it. Feed it the key's state every tick.
 */
export class Latch {
  latched = false;
  private downAt = -Infinity;
  private lastTapAt = -Infinity;
  private was = false;
  constructor(
    /** A press shorter than this is a tap, in ms. */
    private tapMs = 220,
    /** Two taps this close together latch, in ms. */
    private gapMs = 380,
  ) {}

  /** True while the eye should be open: the key is down, or it's latched. */
  feed(down: boolean, now: number): boolean {
    if (down && !this.was) {
      if (this.latched) { this.latched = false; this.lastTapAt = -Infinity; this.downAt = -Infinity; this.was = down; return true; }
      this.downAt = now;
    } else if (!down && this.was && this.downAt > -Infinity) {
      if (now - this.downAt <= this.tapMs) {
        if (now - this.lastTapAt <= this.gapMs) { this.latched = true; this.lastTapAt = -Infinity; }
        else this.lastTapAt = now;
      } else this.lastTapAt = -Infinity;
    }
    this.was = down;
    return down || this.latched;
  }

  reset() { this.latched = false; this.downAt = this.lastTapAt = -Infinity; this.was = false; }
}

/** True when an option can be picked (it's there and not greyed out). */
export const pickable = (o: { disabled?: string } | undefined | null): boolean => !!o && !o.disabled;

/**
 * Keyboard movement through a list where some rows are greyed out: steps `dir` from `from`, wrapping
 * round, and skips what can't be picked. -1 when nothing can.
 */
export function stepFocus(rows: readonly { disabled?: string }[], from: number, dir: 1 | -1): number {
  const n = rows.length;
  if (!n) return -1;
  let i = from;
  for (let k = 0; k < n; k++) {
    i = (((i + dir) % n) + n) % n;
    if (pickable(rows[i])) return i;
  }
  return -1;
}

/** First (or last) row that can be picked, or -1. */
export const edgeFocus = (rows: readonly { disabled?: string }[], end: 'first' | 'last') =>
  stepFocus(rows, end === 'first' ? -1 : rows.length, end === 'first' ? 1 : -1);
