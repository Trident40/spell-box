import type { SubjectDefinition } from '@spellbox/sdk';
import type { SchoolConfig } from './config.js';

/*
 * The school day: a cycle of blocks (classes, lunch, free time, curfew) that repeats around the
 * clock. Everything here is a pure function of the time, so every part of sb-school (and every
 * player) agrees on what's on now and what's next.
 */

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'] as const;
const MIN = 60_000;
const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number) as [number, number]; return h * 60 + m; };

export type SlotKind = 'class' | 'lunch' | 'free' | 'curfew';

export interface Slot {
  kind: SlotKind;
  /** Which run of the cycle this is. Counts up forever. */
  cycle: number;
  /** Index into day.blocks. */
  block: number;
  /** For a class: a number unique to this lesson slot, counting up forever. */
  classId?: number;
  start: number;
  end: number;
  /** For a class: when the lesson itself begins (after walking time). */
  lessonStart?: number;
  /** A key that changes whenever a new slot starts. */
  key: string;
  /** The in-game time of day right now, in minutes after midnight, and how fast it should run. */
  gameMinute: number;
  minutesPerSecond: number;
  meal?: string;
}

export interface Section {
  key: string;
  year: number;
  /** Index into the house groups. */
  group: number;
  /** The houses in it. */
  houses: string[];
  label: string;
}

export type Day = ReturnType<typeof createDay>;

export function createDay(cfg: SchoolConfig['day'], subjects: Record<string, SubjectDefinition>) {
  const blocks = cfg.blocks.map((b) => ({
    ...b,
    realMinutes: b.type === 'classes' ? b.count * cfg.classMinutes : b.minutes,
    gameFrom: toMinutes(b.from),
  }));
  const cycleMinutes = blocks.reduce((n, b) => n + b.realMinutes, 0);
  const classesPerCycle = blocks.reduce((n, b) => n + (b.type === 'classes' ? b.count : 0), 0);
  const anchor = toMinutes(cfg.startsAt);

  /** Houses that learn together. Every house is in exactly one group. */
  const groups: string[][] = [];
  for (const pair of cfg.pairings) {
    const g = pair.filter((h) => !groups.flat().includes(h));
    if (g.length) groups.push(g);
  }
  for (const h of HOUSES) if (!groups.flat().includes(h)) groups.push([h]);

  const sections: Section[] = [];
  for (let year = 1; year <= 7; year++) {
    groups.forEach((g, group) => sections.push({ key: `${year}${String.fromCharCode(65 + group)}`, year, group, houses: [...g], label: `Year ${year} ${g.join(' & ')}` }));
  }

  /** Daytime subjects for each year, in a stable order. Electives are in the rotation too: only those who take them turn up. */
  const optionsFor = (night: boolean) => [0, 1, 2, 3, 4, 5, 6, 7].map((year) => Object.keys(subjects).filter((id) => !!subjects[id]!.night === night && subjects[id]!.years.includes(year)).sort());
  const dayOptions = optionsFor(false);
  const nightOptions = optionsFor(true);

  /** house + year -> section, so finding a student's section is one lookup. */
  const sectionIndex = new Map<string, Section>();
  for (const s of sections) for (const h of s.houses) sectionIndex.set(`${h}:${s.year}`, s);
  const firstGroup = new Map(sections.filter((s) => s.group === 0).map((s) => [s.year, s]));

  /*
   * A slot's plan never changes, and the same few are asked for over and over (every student's
   * "what's next", the timetable, the bell), so the recent ones are kept. Callers get a read-only view.
   */
  const planCache = new Map<number, ReadonlyMap<string, string>>();
  const PLAN_CACHE = 96;

  const api = {
    blocks,
    sections,
    groups,
    classesPerCycle,

    /** Which slot of the day `now` falls in. */
    at(now: number): Slot {
      const local = now / MIN - new Date(now).getTimezoneOffset(); // minutes, in the server's local time
      const t = local - anchor;
      const cycle = Math.floor(t / cycleMinutes);
      const within = t - cycle * cycleMinutes;
      const cycleStart = now - within * MIN;
      let acc = 0;
      let classBase = 0;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]!;
        if (within < acc + b.realMinutes || i === blocks.length - 1) {
          const blockStart = cycleStart + acc * MIN;
          const next = blocks[(i + 1) % blocks.length]!;
          const span = ((next.gameFrom - b.gameFrom + 1440) % 1440) || 1440;
          const into = Math.min(within - acc, b.realMinutes);
          const gameMinute = (b.gameFrom + (into / b.realMinutes) * span) % 1440;
          const minutesPerSecond = span / (b.realMinutes * 60);
          const common = { cycle, block: i, gameMinute, minutesPerSecond, ...(b.meal ? { meal: b.meal } : {}) };
          if (b.type === 'classes') {
            const k = Math.min(Math.floor(into / cfg.classMinutes), b.count - 1);
            const start = blockStart + k * cfg.classMinutes * MIN;
            const classId = cycle * classesPerCycle + classBase + k;
            return { kind: 'class', classId, start, end: start + cfg.classMinutes * MIN, lessonStart: start + Math.min(cfg.walkMinutes, cfg.classMinutes - 1) * MIN, key: `c${classId}`, ...common };
          }
          return { kind: b.type, start: blockStart, end: blockStart + b.realMinutes * MIN, key: `${b.type}${cycle}.${i}`, ...common };
        }
        acc += b.realMinutes;
        if (b.type === 'classes') classBase += b.count;
      }
      throw new Error('unreachable');
    },

    /** The slots from now on, current one first. */
    *upcoming(now: number, max = 64): Generator<Slot> {
      let s = api.at(now);
      for (let i = 0; i < max; i++) {
        yield s;
        s = api.at(s.end + 1);
      }
    },

    /** The section a student belongs to. Unsorted students tag along with the first group. */
    sectionOf(house: string, year: number): Section {
      return sectionIndex.get(`${house}:${year}`) ?? firstGroup.get(year) ?? firstGroup.get(Math.min(7, Math.max(1, Math.round(year) || 1)))!;
    },

    /**
     * Who has what in one class slot: section key -> subject id (a section left out has a free
     * period). Each year rotates through its subjects; a room takes `sectionsPerRoom` sections,
     * always of the same year, so both halves of a year usually share a lesson.
     */
    plan(classId: number): ReadonlyMap<string, string> {
      const hit = planCache.get(classId);
      if (hit) return hit;
      const out = buildPlan(classId);
      if (planCache.size >= PLAN_CACHE) planCache.delete(planCache.keys().next().value!);
      planCache.set(classId, out);
      return out;
    },

    /** The night class at the start of curfew: one year a night, in turn. */
    nightPlan(cycle: number): { year: number; subject: string } | null {
      for (let i = 0; i < 7; i++) {
        const year = ((cycle + i) % 7) + 1;
        const options = nightOptions[year]!;
        if (options.length) return { year, subject: options[cycle % options.length]! };
      }
      return null;
    },
  };

  function buildPlan(classId: number): Map<string, string> {
    const out = new Map<string, string>();
    const roomYear = new Map<string, number>();
    const roomUse = new Map<string, number>();
    for (let i = 0; i < 7; i++) {
      const year = ((classId + i) % 7) + 1;
      const options = dayOptions[year]!;
      if (!options.length) continue;
      const left = sections.filter((s) => s.year === year);
      for (let k = 0; k < options.length && left.length; k++) {
        const subject = options[(classId + year * 2 + k) % options.length]!;
        if (roomYear.has(subject) && roomYear.get(subject) !== year) continue;
        const used = roomUse.get(subject) ?? 0;
        if (used >= cfg.sectionsPerRoom) continue;
        const taken = left.splice(0, cfg.sectionsPerRoom - used);
        for (const s of taken) out.set(s.key, subject);
        roomYear.set(subject, year);
        roomUse.set(subject, used + taken.length);
      }
    }
    return out;
  }
  return api;
}

/** "08:30" from minutes after midnight. */
export const clockText = (minute: number) => {
  const m = Math.floor(minute) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
