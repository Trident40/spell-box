/*
 * The level curve. Everything is measured in XP, and by default XP is just active minutes times
 * `xpPerMinute`, so the numbers in config read as hours of real play:
 *
 *   XP to reach level L = hoursToMax * 60 * xpPerMinute * ((L - 1) / (maxLevel - 1)) ^ curve
 *
 * With the defaults (100 levels, 500 hours, curve 2) that's level 10 after about 4 hours,
 * 25 after a day and a bit, 50 after about 120 hours and 100 after 500. Early levels come
 * quickly so new players feel it straight away; the top end is for the people who live here.
 */

export interface CurveConfig {
  maxLevel: number;
  hoursToMax: number;
  curve: number;
  xpPerMinute: number;
}

export interface Curve {
  readonly maxLevel: number;
  /** Total XP needed to reach a level. Level 1 is 0. */
  xpFor(level: number): number;
  /** The level a total XP lands on. */
  levelFor(xp: number): number;
  /** How far into their level someone with this much XP is. */
  progress(xp: number): { level: number; into: number; needed: number; progress: number };
}

export function createCurve(c: CurveConfig): Curve {
  const total = c.hoursToMax * 60 * c.xpPerMinute;
  // Worked out once. Every level costs at least one active minute more than the last, so a very
  // flat curve can't make two levels land on the same XP.
  const table: number[] = [0, 0];
  for (let level = 2; level <= c.maxLevel; level++) {
    const raw = Math.round(total * Math.pow((level - 1) / (c.maxLevel - 1), c.curve));
    table[level] = Math.max(raw, table[level - 1]! + Math.max(1, c.xpPerMinute));
  }

  const xpFor = (level: number) => table[Math.min(c.maxLevel, Math.max(1, Math.floor(level)))]!;

  const levelFor = (xp: number) => {
    // Binary search: the highest level whose threshold is at or below xp.
    let lo = 1;
    let hi = c.maxLevel;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (table[mid]! <= xp) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  return {
    maxLevel: c.maxLevel,
    xpFor,
    levelFor,
    progress(xp) {
      const level = levelFor(xp);
      if (level >= c.maxLevel) return { level, into: 0, needed: 0, progress: 1 };
      const into = xp - table[level]!;
      const needed = table[level + 1]! - table[level]!;
      return { level, into, needed, progress: needed > 0 ? into / needed : 1 };
    },
  };
}

/**
 * Our level on the game's own ladder. The game's ladder is shorter than ours (it tops out well
 * before 100), so it's spread evenly: level 1 is its 1, our top level is its top level.
 */
export function nativeLevel(level: number, maxLevel: number, nativeMax: number): number {
  if (nativeMax <= 1 || maxLevel <= 1) return 1;
  return 1 + Math.floor(((Math.max(1, level) - 1) * (nativeMax - 1)) / (maxLevel - 1));
}
