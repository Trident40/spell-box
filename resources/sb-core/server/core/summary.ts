import { installedVersions } from './versions.js';

/** Every resource Spell-Box ships. The core and the UI are needed; the rest are modules an owner can leave out. */
export const SHIPPED = [
  'sb-core', 'sb-ui', 'sb-login', 'sb-characters', 'sb-school', 'sb-spells', 'sb-jobs', 'sb-gringotts', 'sb-inventory',
  'sb-leveling', 'sb-3rdeye', 'sb-billboards', 'sb-auror', 'sb-shops', 'sb-prophet', 'sb-admin',
  'sb-creatures', 'sb-crime', 'sb-housing', 'sb-menu', 'sb-ministry', 'sb-mirrors', 'sb-owlpost', 'sb-potions',
  'sb-sorting', 'sb-stmungos', 'sb-voicecast', 'sb-wizengamot',
] as const;
const NEEDED = new Set(['sb-core', 'sb-ui']);

export interface ModuleReport {
  /** Told us they started (the game's resourceStart). */
  started: string[];
  /** In the resources folder, but never started. */
  idle: string[];
  /** Started, then said they couldn't finish starting: name and why. */
  failed: { name: string; reason: string }[];
  /** Shipped with Spell-Box and not in the resources folder. */
  missing: string[];
  /** Whether the game tells us which resources start. Without it only the folder is known. */
  tracked: boolean;
}

/** Follows which sb-* resources start, stop and fail, for the start-up summary and `spellbox modules`. */
export class Modules {
  private readonly started = new Set<string>(['sb-core']);
  private readonly failed = new Map<string, string>();
  tracked = false;

  constructor(private readonly resourceDir: string) {}

  start(name: string): void { if (name.startsWith('sb-')) { this.started.add(name); } }
  stop(name: string): void { this.started.delete(name); this.failed.delete(name); }
  fail(name: string, reason: string): void { if (name.startsWith('sb-') && name !== 'sb-core') this.failed.set(name, reason.split('\n')[0]!.slice(0, 200)); }

  report(): ModuleReport {
    const installed = installedVersions(this.resourceDir).map((r) => r.name);
    const known = new Set([...installed, ...this.started]);
    const failed = [...this.failed].map(([name, reason]) => ({ name, reason }));
    return {
      started: [...this.started].filter((n) => !this.failed.has(n)).sort(),
      idle: installed.filter((n) => !this.started.has(n) && !this.failed.has(n)),
      failed,
      missing: SHIPPED.filter((n) => !known.has(n)),
      tracked: this.tracked,
    };
  }
}

export interface SummaryInput {
  version: string;
  hostVersion: string;
  database: string;
  login: boolean;
  language: string;
  counts: { items: number; jobs: number; gangs: number };
  modules: ModuleReport;
  /** Unsaved changes from the last run that were written at start, and how many still wait. */
  recovered?: { found: number; left: number };
}

/** The lines printed once everything has had a moment to start: what is running, on what, and what isn't. */
export function startupSummary(i: SummaryInput): { level: 'info' | 'warn'; text: string }[] {
  const out: { level: 'info' | 'warn'; text: string }[] = [];
  const row = (label: string, value: string, level: 'info' | 'warn' = 'info') => out.push({ level, text: `  ${label.padEnd(15)}${value}` });
  const m = i.modules;
  out.push({ level: 'info', text: `---- Spell-Box ${i.version} on ArcaneMP ${i.hostVersion} ----` });
  row('database', i.database);
  row('sign-in', i.login ? 'login screen (username, password and PIN)' : 'off: players go straight to their characters');
  row('language', i.language);
  row('loaded', `${i.counts.items} item(s), ${i.counts.jobs} job(s), ${i.counts.gangs} gang(s)`);
  if (m.tracked) {
    row('started', `${m.started.join(', ')} (${m.started.length})`);
    for (const f of m.failed) row('FAILED', `${f.name}: ${f.reason}`, 'warn');
    if (m.idle.length) {
      row('not started', `${m.idle.join(', ')}. ${m.idle.length === 1 ? 'It is' : 'They are'} in the resources folder but didn't start: add ${m.idle.length === 1 ? 'it' : 'them'} to the server's resource list, or look for an error above.`,
        m.idle.some((n) => NEEDED.has(n)) ? 'warn' : 'info');
    }
  } else {
    const installed = [...m.started, ...m.idle].sort();
    row('installed', `${installed.join(', ')} (${installed.length})`);
    for (const f of m.failed) row('FAILED', `${f.name}: ${f.reason}`, 'warn');
  }
  const needed = m.missing.filter((n) => NEEDED.has(n));
  const optional = m.missing.filter((n) => !NEEDED.has(n));
  if (needed.length) row('MISSING', `${needed.join(', ')}. Spell-Box needs ${needed.length === 1 ? 'it' : 'them'}: copy ${needed.length === 1 ? 'the folder' : 'the folders'} from the release into your resources folder.`, 'warn');
  if (optional.length) row('not installed', `${optional.join(', ')} (optional)`);
  if (i.recovered?.found) {
    row('recovered', i.recovered.left
      ? `${i.recovered.found - i.recovered.left} of ${i.recovered.found} character save(s) the last run couldn't write; ${i.recovered.left} still waiting for the database`
      : `${i.recovered.found} character save(s) the last run couldn't write`, i.recovered.left ? 'warn' : 'info');
  }
  out.push({ level: 'info', text: '----' });
  return out;
}
