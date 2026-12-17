import os from 'node:os';
import type { SpellBoxServerApi } from '@spellbox/sdk';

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
  /** Samples now (it's on a one-minute timer; tests call it by hand). */
  sample(): void;
}

export function createStats(sb: SpellBoxServerApi, clock: () => number = Date.now): Stats {
  const started = clock();
  const chart: { t: string; n: number }[] = [];
  let peak = 0;
  let lastCpu = safe(() => process.cpuUsage(), { user: 0, system: 0 });
  let lastAt = clock();
  let cpuPercent = 0;

  function sample() {
    const n = sb.getConnected().length;
    peak = Math.max(peak, n);
    chart.push({ t: new Date(clock()).toISOString(), n });
    if (chart.length > 24 * 60) chart.splice(0, chart.length - 24 * 60);
    const cpu = safe(() => process.cpuUsage(), lastCpu);
    const ms = Math.max(1, clock() - lastAt);
    cpuPercent = Math.round((((cpu.user - lastCpu.user) + (cpu.system - lastCpu.system)) / 1000 / ms) * 1000) / 10;
    lastCpu = cpu;
    lastAt = clock();
  }
  sb.every(60_000, sample);
  sb.on('account:connected', () => { peak = Math.max(peak, sb.getConnected().length); });

  return {
    sample,
    snapshot() {
      const mem = safe(() => process.memoryUsage(), { rss: 0, heapUsed: 0 } as NodeJS.MemoryUsage);
      return {
        version: sb.version,
        uptimeSeconds: Math.round((clock() - started) / 1000),
        players: sb.getConnected().length,
        peak,
        memoryMb: Math.round(mem.rss / 1048576),
        heapMb: Math.round(mem.heapUsed / 1048576),
        cpuPercent,
        load: safe(() => os.loadavg().map((l) => Math.round(l * 100) / 100), [0, 0, 0]),
        chart: chart.slice(),
      };
    },
  };
}

function safe<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}
