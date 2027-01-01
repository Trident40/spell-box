import { controlKey } from '@spellbox/sdk';
import type { ConfigSchema } from '@spellbox/sdk/config';

/** config/admin.json. Every key is optional: anything left out keeps the default below. */
export interface AdminConfig {
  /** The staff menu's key (players can rebind it in the game's Controls). */
  menuKey: string;
  bans: {
    /** Where banned players can appeal (a Discord invite, a forum). Shown on the ban screen. "" for none. */
    appeal: string;
    /** Also turn away a banned player's PC by the hardware id the game reports. Catches most new-account dodges. */
    matchHardware: boolean;
    /** Also turn away their IP address. Off by default: households and cafés share IPs. */
    matchIp: boolean;
    /** Quick picks in the ban window. "perm" is permanent. */
    durations: string[];
  };
  warns: {
    /** Seconds before a warned player can close the warning. */
    holdSeconds: number;
  };
  reports: {
    /** /report for players. */
    enabled: boolean;
    /** Seconds between two reports from the same player. */
    cooldownSeconds: number;
  };
  announce: {
    /** Seconds an announcement stays on screen. */
    seconds: number;
  };
  restarts: {
    /** Daily restarts, server time, 24h "HH:MM". */
    times: string[];
    /** Minutes before a restart when players are warned. */
    warnAt: number[];
    /** Stop the server process at the end so your host starts it again. Off: everyone is saved and kicked, nothing more. */
    exit: boolean;
  };
  world: {
    /** Weather names offered in the Server tab. The game takes any template name; this is just the shortlist. */
    weather: string[];
  };
  web: {
    /** The browser panel. */
    enabled: boolean;
    /** Port it listens on. Open it in your firewall, or keep it closed and use a tunnel. */
    port: number;
    /** Address to listen on. "0.0.0.0" is everywhere, "127.0.0.1" only this machine. */
    host: string;
    /** How staff reach it, e.g. "https://panel.myserver.net". Used in the link /panel gives. "" shows the port only. */
    publicUrl: string;
    /** Hours a browser stays signed in. */
    sessionHours: number;
    /** A session nobody has used for this many minutes (no open tab, no request) is signed out. 0 turns that off. */
    idleMinutes: number;
    /** Browsers one account can be signed in on at once. One more signs the oldest out. */
    maxSessions: number;
  };
  audit: {
    /** Days the audit log (the Log tab) is kept. 0 keeps it forever. */
    keepDays: number;
  };
  players: {
    /** Players per page in the staff menu and the web panel. */
    pageSize: number;
  };
}

export const DEFAULTS: AdminConfig = {
  menuKey: 'f7',
  bans: { appeal: '', matchHardware: true, matchIp: false, durations: ['1h', '6h', '1d', '3d', '1w', '2w', '30d', 'perm'] },
  warns: { holdSeconds: 6 },
  reports: { enabled: true, cooldownSeconds: 60 },
  announce: { seconds: 12 },
  restarts: { times: [], warnAt: [30, 15, 5, 1], exit: true },
  world: { weather: [] },
  web: { enabled: true, port: 40125, host: '0.0.0.0', publicUrl: '', sessionHours: 12, idleMinutes: 120, maxSessions: 5 },
  audit: { keepDays: 180 },
  players: { pageSize: 50 },
};

interface Issue { path: PropertyKey[]; message: string }

export const adminSchema: ConfigSchema<AdminConfig> = {
  safeParse(raw) {
    const r = (raw ?? {}) as Partial<AdminConfig>;
    const c: AdminConfig = {
      ...DEFAULTS, ...r,
      bans: { ...DEFAULTS.bans, ...(r.bans ?? {}) },
      warns: { ...DEFAULTS.warns, ...(r.warns ?? {}) },
      reports: { ...DEFAULTS.reports, ...(r.reports ?? {}) },
      announce: { ...DEFAULTS.announce, ...(r.announce ?? {}) },
      restarts: { ...DEFAULTS.restarts, ...(r.restarts ?? {}) },
      world: { ...DEFAULTS.world, ...(r.world ?? {}) },
      web: { ...DEFAULTS.web, ...(r.web ?? {}) },
      audit: { ...DEFAULTS.audit, ...(r.audit ?? {}) },
      players: { ...DEFAULTS.players, ...(r.players ?? {}) },
    };
    const issues: Issue[] = [];
    const num = (path: string[], v: unknown, min: number, max: number) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) issues.push({ path, message: `should be a whole number from ${min} to ${max}` });
    };
    const bool = (path: string[], v: unknown) => { if (typeof v !== 'boolean') issues.push({ path, message: 'should be true or false' }); };
    const text = (path: string[], v: unknown, max: number) => { if (typeof v !== 'string' || v.length > max) issues.push({ path, message: `should be text, ${max} characters at most` }); };
    const list = (path: string[], v: unknown, ok: (x: unknown) => boolean, what: string) => {
      if (!Array.isArray(v) || !v.every(ok)) issues.push({ path, message: `should be a list of ${what}` });
    };

    text(['menuKey'], c.menuKey, 32);
    if (typeof c.menuKey === 'string') c.menuKey = controlKey('admin.menuKey', c.menuKey, DEFAULTS.menuKey);
    text(['bans', 'appeal'], c.bans.appeal, 200);
    bool(['bans', 'matchHardware'], c.bans.matchHardware);
    bool(['bans', 'matchIp'], c.bans.matchIp);
    list(['bans', 'durations'], c.bans.durations, (x) => typeof x === 'string' && (x === 'perm' || parseDuration(x) !== null), 'durations like "1h", "3d", "1w" or "perm"');
    num(['warns', 'holdSeconds'], c.warns.holdSeconds, 0, 60);
    bool(['reports', 'enabled'], c.reports.enabled);
    num(['reports', 'cooldownSeconds'], c.reports.cooldownSeconds, 0, 3600);
    num(['announce', 'seconds'], c.announce.seconds, 3, 120);
    list(['restarts', 'times'], c.restarts.times, (x) => typeof x === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(x), 'times like "06:00"');
    list(['restarts', 'warnAt'], c.restarts.warnAt, (x) => typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 120, 'minutes from 1 to 120');
    bool(['restarts', 'exit'], c.restarts.exit);
    list(['world', 'weather'], c.world.weather, (x) => typeof x === 'string' && x.length > 0 && x.length <= 64, 'weather names');
    bool(['web', 'enabled'], c.web.enabled);
    num(['web', 'port'], c.web.port, 0, 65535);
    text(['web', 'host'], c.web.host, 64);
    text(['web', 'publicUrl'], c.web.publicUrl, 200);
    num(['web', 'sessionHours'], c.web.sessionHours, 1, 168);
    num(['web', 'idleMinutes'], c.web.idleMinutes, 0, 10080);
    num(['web', 'maxSessions'], c.web.maxSessions, 1, 50);
    num(['audit', 'keepDays'], c.audit.keepDays, 0, 3650);
    num(['players', 'pageSize'], c.players.pageSize, 10, 200);
    if (issues.length) return { success: false, error: { issues } };
    c.restarts.warnAt = [...new Set(c.restarts.warnAt)].sort((a, b) => b - a);
    c.web.publicUrl = c.web.publicUrl.replace(/\/+$/, '');
    return { success: true, data: c };
  },
};

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000, mo: 2_592_000_000, y: 31_536_000_000 };

/** "30m", "6h", "3d", "2w", "1mo", "1y" -> milliseconds. "perm" / "permanent" -> 0. Anything else -> null. */
export function parseDuration(text: string | undefined): number | null {
  const t = (text ?? '').trim().toLowerCase();
  if (t === 'perm' || t === 'permanent' || t === 'forever') return 0;
  const m = /^(\d{1,4})\s*(m|min|mins|h|hr|hrs|d|day|days|w|wk|wks|mo|month|months|y|yr|yrs)$/.exec(t);
  if (!m) return null;
  const unit = m[2]!.startsWith('mo') ? 'mo' : m[2]!.startsWith('mi') ? 'm' : m[2]![0]!;
  const ms = Number(m[1]) * UNITS[unit]!;
  return ms > 0 ? ms : null;
}

/** 90_000_000 -> "1d 1h". For staff text. */
export function formatDuration(ms: number): string {
  if (ms <= 0) return 'permanent';
  const parts: string[] = [];
  let left = Math.round(ms / 60_000);
  for (const [u, size] of [['w', 10080], ['d', 1440], ['h', 60], ['m', 1]] as const) {
    if (left >= size) { parts.push(`${Math.floor(left / size)}${u}`); left %= size; }
    if (parts.length === 2) break;
  }
  return parts.join(' ') || '1m';
}
