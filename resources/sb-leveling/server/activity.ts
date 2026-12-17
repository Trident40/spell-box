/*
 * Who's actually playing. Once a minute every character in play is looked at, and the minute
 * counts (time XP) only if they were really there for it.
 *
 * Two kinds of signal:
 *  - real ones: talking on voice, a chat line, a command, a spell cast, a Spell-Box keybind, using
 *    an item, opening a door, looting, taking a lesson... Things a mouse jiggler can't fake.
 *  - light ones: walking about (the server sees them move) and looking around (the camera turning).
 *
 * A minute with a real signal counts. A minute with only light signals counts too, as long as
 * there was a real one in the last `proofMinutes`. So someone exploring on a broom keeps earning,
 * but auto-walk into a wall, running in circles or a jiggler stops paying after a few minutes.
 * A few minutes with nothing at all and they're "away" (shown on their screen) until they're back.
 *
 * The client's report (look, movement, voice, keys) is one input; the server's own view of where
 * they are and what they did is the other. A hacked client can lie about its half, which is why
 * the server keeps its own: it never takes the client's word for more than one minute at a time.
 */

export interface ActivityConfig {
  awayAfterMinutes: number;
  proofMinutes: number;
  lookSeconds: number;
  moveMetres: number;
}

/** What a client says it did in the last minute. Seconds are out of 60. */
export interface Pulse {
  /** Seconds the camera was turning. */
  look: number;
  /** Seconds the character was moving. */
  move: number;
  /** Seconds talking on voice. */
  talk: number;
  /** Discrete real actions: chat lines, spell casts, Spell-Box keybinds. */
  acts: number;
  /** Movement keys reaching the game (the client's own count of seconds with a key held). */
  keys: number;
}

export type Pos = { x: number; y: number; z: number };

interface State {
  lastPos: Pos | null;
  pulse: Pulse | null;
  pulseAt: number;
  serverActs: number;
  lastReal: number;
  lastActive: number;
  away: boolean;
}

export type MinuteVerdict = { counted: boolean; away: boolean; changed: boolean; why: string };

export const cleanPulse = (input: unknown): Pulse => {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const secs = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(60, Math.floor(v))) : 0);
  const acts = typeof o.acts === 'number' && Number.isFinite(o.acts) ? Math.max(0, Math.min(200, Math.floor(o.acts))) : 0;
  return { look: secs(o.look), move: secs(o.move), talk: secs(o.talk), acts, keys: secs(o.keys) };
};

export function createActivity(config: ActivityConfig, now: () => number) {
  const players = new Map<number, State>();

  const state = (source: number): State => {
    let s = players.get(source);
    if (!s) {
      // Arriving counts as proof: you just picked your character, you're here.
      const t = now();
      s = { lastPos: null, pulse: null, pulseAt: 0, serverActs: 0, lastReal: t, lastActive: t, away: false };
      players.set(source, s);
    }
    return s;
  };

  return {
    start(source: number) { players.delete(source); state(source); },
    stop(source: number) { players.delete(source); },
    isAway(source: number) { return players.get(source)?.away ?? false; },

    /** Something real happened on the server side (a command, a cast, an item...). */
    act(source: number) {
      const s = players.get(source);
      if (!s) return false;
      s.serverActs++;
      s.lastReal = now();
      // Coming back from away is instant. Returns true when they just came back.
      if (!s.away) return false;
      s.away = false;
      s.lastActive = now();
      return true;
    },

    /** The client's report for the last minute. Only the newest one counts. */
    pulse(source: number, p: Pulse) {
      const s = players.get(source);
      if (!s) return false;
      s.pulse = p;
      s.pulseAt = now();
      if (!(p.acts > 0 || p.talk >= 2)) return false;
      s.lastReal = now();
      if (!s.away) return false;
      s.away = false;
      s.lastActive = now();
      return true;
    },

    /** Judge the last minute. `pos` is where the server sees them now (null if it can't tell). */
    minute(source: number, pos: Pos | null): MinuteVerdict {
      const s = state(source);
      const t = now();
      const p = s.pulse && t - s.pulseAt <= 90_000 ? s.pulse : null;
      const moved = !!(pos && s.lastPos && Math.hypot(pos.x - s.lastPos.x, pos.y - s.lastPos.y, pos.z - s.lastPos.z) >= config.moveMetres * 100);
      if (pos) s.lastPos = pos;

      const real = s.serverActs > 0 || (p !== null && (p.acts > 0 || p.talk >= 2));
      // Movement only counts when the server saw it too: a client can't walk on the spot and claim it.
      const light = moved || (p !== null && p.look >= config.lookSeconds);
      s.serverActs = 0;
      s.pulse = null;

      if (real) s.lastReal = t;
      const proven = t - s.lastReal <= config.proofMinutes * 60_000;
      const counted = real || (light && proven);
      if (counted) s.lastActive = t;

      const wasAway = s.away;
      s.away = t - s.lastActive >= config.awayAfterMinutes * 60_000;
      const why = real ? 'active' : counted ? 'moving' : light ? 'needs proof' : 'idle';
      return { counted, away: s.away, changed: wasAway !== s.away, why };
    },

    /** For /level debug and tests. */
    peek(source: number) {
      const s = players.get(source);
      return s ? { away: s.away, lastRealMsAgo: now() - s.lastReal, lastActiveMsAgo: now() - s.lastActive } : null;
    },
  };
}

export type Activity = ReturnType<typeof createActivity>;
