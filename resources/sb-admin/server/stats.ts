import os from 'node:os';
import type { SpellBoxServerApi } from '@spellbox/sdk';

/** The small, cheap part of the dashboard that is pushed to open panels every few seconds. */
export interface LiveStats {
  uptimeSeconds: number;
  players: number;
  peak: number;
  memoryMb: number;
  heapMb: number;
  cpuPercent: number;
  load: number[];
  /** The newest chart point, so open panels can grow their chart without fetching all of it. */
  last: { t: string; n: number } | null;
}

/** Server health for the dashboard: players over the last day, memory, CPU, uptime. */
export interface Stats {
  snapshot(): {
    version: string;
    uptimeSeconds: number;
    players: number;
    peak: number;
    memoryMb: number;
    heapMb: number;
    cpuPercent: number;
    load: number[];
    chart: { t: string; n: number }[];
  };
  /** The same numbers without the chart, with CPU measured since the last call (at least a couple of seconds apart). */
  live(): LiveStats;
  /** The chart squeezed down to at most `points` points, keeping the busiest minute of each stretch. */
  chart(points?: number): { t: string; n: number }[];
  /** Samples now (it's on a one-minute timer; tests call it by hand). */
  sample(): void;
}

const DAY_OF_MINUTES = 24 * 60;

export function createStats(sb: SpellBoxServerApi, clock: () => number = Date.now): Stats {
  const started = clock();
  // Kept as numbers; turned into ISO strings only when someone asks.
  const times: number[] = [];
  const counts: number[] = [];
  let peak = 0;

  // Two CPU meters: the minute one the chart uses, and a short one for the live tiles.
  const meter = () => {
    let last = safe(() => process.cpuUsage(), { user: 0, system: 0 });
    let at = clock();
    let percent = 0;
    return (minMs: number) => {
      const ms = clock() - at;
      if (ms < minMs) return percent;
      const cpu = safe(() => process.cpuUsage(), last);
      percent = Math.round((((cpu.user - last.user) + (cpu.system - last.system)) / 1000 / Math.max(1, ms)) * 1000) / 10;
      last = cpu;
      at = clock();
      return percent;
    };
  };
  const minuteCpu = meter();
  const liveCpu = meter();
  let cpuPercent = 0;

  function sample() {
    const n = sb.getConnected().length;
    peak = Math.max(peak, n);
    times.push(clock());
    counts.push(n);
    if (times.length > DAY_OF_MINUTES) { times.splice(0, times.length - DAY_OF_MINUTES); counts.splice(0, counts.length - DAY_OF_MINUTES); }
    cpuPercent = minuteCpu(0);
  }
  sb.every(60_000, sample);
  sb.on('account:connected', () => { peak = Math.max(peak, sb.getConnected().length); });

  const memory = () => safe(() => process.memoryUsage(), { rss: 0, heapUsed: 0 } as NodeJS.MemoryUsage);
  const load = () => safe(() => os.loadavg().map((l) => Math.round(l * 100) / 100), [0, 0, 0]);
  const point = (i: number) => ({ t: new Date(times[i]!).toISOString(), n: counts[i]! });

  function chart(points = DAY_OF_MINUTES) {
    const len = times.length;
    const max = Math.max(2, Math.floor(points));
    if (len <= max) return times.map((_, i) => point(i));
    // Bucket by index and keep each bucket's highest count, so a short rush still shows.
    const out: { t: string; n: number }[] = [];
    const size = len / max;
    for (let b = 0; b < max; b++) {
      const from = Math.floor(b * size);
      const to = b === max - 1 ? len : Math.floor((b + 1) * size);
      let best = from;
      for (let i = from + 1; i < to; i++) if (counts[i]! > counts[best]!) best = i;
      out.push({ t: new Date(times[to - 1]!).toISOString(), n: counts[best]! });
    }
    return out;
  }

  return {
    sample,
    chart,
    live() {
      const mem = memory();
      return {
        uptimeSeconds: Math.round((clock() - started) / 1000),
        players: sb.getConnected().length,
        peak,
        memoryMb: Math.round(mem.rss / 1048576),
        heapMb: Math.round(mem.heapUsed / 1048576),
        cpuPercent: liveCpu(2_000),
        load: load(),
        last: times.length ? point(times.length - 1) : null,
      };
    },
    snapshot() {
      const mem = memory();
      return {
        version: sb.version,
        uptimeSeconds: Math.round((clock() - started) / 1000),
        players: sb.getConnected().length,
        peak,
        memoryMb: Math.round(mem.rss / 1048576),
        heapMb: Math.round(mem.heapUsed / 1048576),
        cpuPercent,
        load: load(),
        chart: chart(),
      };
    },
  };
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}
