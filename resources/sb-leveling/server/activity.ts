/*
 * Who's actually playing. Once a minute every character in play is looked at, and the minute
 * counts (time XP) only if they were really there for it.
 *
 * Two kinds of signal:
 *  - real ones: talking on voice, a chat line, a command, a spell cast, a Spell-Box screen, using
 *    an item, opening a door, looting, taking a lesson... Things a mouse jiggler can't fake.
 *  - light ones: walking about (the server sees them move) and looking around (the camera turning).
 *
 * A minute with a real signal counts. A minute with only light signals counts too, as long as
 * there was a real one in the last `proofMinutes`. So someone exploring on a broom keeps earning,
 * but auto-walk into a wall, running in circles or a jiggler stops paying after a few minutes.
 * A few minutes with nothing at all and they're "away" (shown on their screen) until they're back.
 *
 * Voice is real too, with one exception: a mic left open by a television or music talks for the
 * whole minute, every minute, with nothing else going on. That stops counting after `proofMinutes`.
 *
 * The client's report (look, movement, voice, keys) is one input; the server's own view of where
 * they are and what they did is the other. A hacked client can lie about its half, which is why
 * the server keeps its own: it never takes the client's word for more than one minute at a time,
 * and it only believes a client that is the sole witness for `trustMinutes` in a row. After that
 * the server has to see something itself (a chat line, a command, a cast, a few steps, their voice
 * arriving) before the client's "I clicked something" counts again. Someone really playing does
 * one of those without thinking about it; a script that only sends reports does not.
 */

export interface ActivityConfig {
  awayAfterMinutes: number;
  proofMinutes: number;
  lookSeconds: number;
  moveMetres: number;
  /** Minutes in a row the client's own report is believed with nothing seen by the server. */
  trustMinutes?: number;
}

/** What a client says it did in the last minute. Seconds are out of 60. */
export interface Pulse {
  /** Seconds the camera was turning. */
  look: number;
  /** Seconds the character was moving. */
  move: number;
  /** Seconds talking on voice. */
  talk: number;
  /** Discrete real actions: chat lines, spell casts, interacting with things, typing or clicking in a Spell-Box screen. */
  acts: number;
  /** Movement keys reaching the game (the client's own count of seconds with a key held). */
  keys: number;
}

export type Pos = { x: number; y: number; z: number };

interface State {
  lastPos: Pos | null;
  /** Every report since the last minute was judged, added up (and clamped like one report). */
  pulse: Pulse | null;
  pulseAt: number;
  /** Minutes in a row where an unbroken stream of voice was the only sign of life. */
  droning: number;
  /** Minutes in a row where the client's report was the only witness of anything real. */
  selfOnly: number;
  /** The server heard their voice this minute (a start, or still talking from before). */
  heard: boolean;
  talking: boolean;
  serverActs: number;
  lastReal: number;
  lastActive: number;
  away: boolean;
  lastWhy: string;
}

export type MinuteVerdict = { counted: boolean; away: boolean; changed: boolean; why: string };

const SECS = 60;
const MAX_ACTS = 200;
/** Voice for this many seconds of a minute, with nothing else at all, reads as an open mic, not a conversation. */
const DRONE_SECONDS = 57;

/** Two reports from the same minute, as one. A client that sends early (back from away) loses nothing. */
const mergePulse = (a: Pulse | null, b: Pulse): Pulse => (a
  ? {
    look: Math.min(SECS, a.look + b.look), move: Math.min(SECS, a.move + b.move), talk: Math.min(SECS, a.talk + b.talk),
    acts: Math.min(MAX_ACTS, a.acts + b.acts), keys: Math.min(SECS, a.keys + b.keys),
  }
  : { ...b });

export const cleanPulse = (input: unknown): Pulse => {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const secs = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(SECS, Math.floor(v))) : 0);
  const acts = typeof o.acts === 'number' && Number.isFinite(o.acts) ? Math.max(0, Math.min(MAX_ACTS, Math.floor(o.acts))) : 0;
  return { look: secs(o.look), move: secs(o.move), talk: secs(o.talk), acts, keys: secs(o.keys) };
};

export function createActivity(config: ActivityConfig, now: () => number) {
  const players = new Map<number, State>();
  const trustMinutes = config.trustMinutes ?? 30;
  /** True once the game has told us about anyone's voice: from then on a client's "I talked" needs the server to have heard it. */
  let voiceSeen = false;
  const believed = (s: State) => s.selfOnly < trustMinutes;

  const state = (source: number): State => {
    let s = players.get(source);
    if (!s) {
      // Arriving counts as proof: you just picked your character, you're here.
      const t = now();
      s = { lastPos: null, pulse: null, pulseAt: 0, droning: 0, selfOnly: 0, heard: false, talking: false, serverActs: 0, lastReal: t, lastActive: t, away: false, lastWhy: 'arrived' };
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

    /** The server's own ears: this player's voice started or stopped arriving. Backs up what their client says about talking. */
    voice(source: number, talking: boolean) {
      voiceSeen = true;
      const s = players.get(source);
      if (!s) return;
      s.talking = talking;
      if (talking) s.heard = true;
    },
    /**
     * The client's report. Reports that land within the same minute add up (clamped to one
     * minute's worth), so an early report sent on the way back from away isn't overwritten.
     */
    pulse(source: number, p: Pulse) {
      const s = players.get(source);
      if (!s) return false;
      s.pulse = mergePulse(s.pulse, p);
      s.pulseAt = now();
      // A client that has been its own only witness for too long isn't taken at its word here either.
      if (!believed(s) || !(p.acts > 0 || (p.talk >= 2 && s.droning <= config.proofMinutes))) return false;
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

      // Movement only counts when the server saw it too: a client can't walk on the spot and claim it.
      const light = moved || (p !== null && p.look >= config.lookSeconds);
      // Voice is a real signal (people stand still and talk for ages, and that's roleplay), but a
      // mic left open next to a television talks without a breath for the whole minute while
      // nothing else happens. After `proofMinutes` of that in a row, the voice stops counting
      // until anything else shows up.
      // Only signals a jiggler or a weighted key can't fake break the run.
      const otherwise = s.serverActs > 0 || moved || (p !== null && p.acts > 0);
      const talked = p !== null && p.talk >= 2;
      // A quieter minute holds the count rather than clearing it (televisions have quiet scenes too).
      s.droning = talked && !otherwise ? s.droning + (p!.talk >= DRONE_SECONDS ? 1 : 0) : 0;
      const voiceCounts = talked && s.droning <= config.proofMinutes;
      // What the server saw with its own eyes this minute, against what only the client says.
      const heard = s.heard || s.talking;
      const serverSaw = s.serverActs > 0 || moved || heard || (talked && !voiceSeen);
      const claimed = (p !== null && p.acts > 0) || voiceCounts;
      if (serverSaw) s.selfOnly = 0;
      else if (claimed) s.selfOnly++;
      const real = s.serverActs > 0 || (claimed && s.selfOnly <= trustMinutes);
      const unbelieved = claimed && !real;
      s.serverActs = 0;
      s.pulse = null;
      s.heard = false;

      if (real) s.lastReal = t;
      const proven = t - s.lastReal <= config.proofMinutes * 60_000;
      const counted = real || (light && proven);
      if (counted) s.lastActive = t;

      const wasAway = s.away;
      s.away = t - s.lastActive >= config.awayAfterMinutes * 60_000;
      const why = real ? 'active' : counted ? 'moving' : unbelieved ? 'only the client says so' : talked ? 'open mic' : light ? 'needs proof' : 'idle';
      s.lastWhy = why;
      return { counted, away: s.away, changed: wasAway !== s.away, why };
    },

    /** For /level debug and tests. */
    peek(source: number) {
      const s = players.get(source);
      return s ? { away: s.away, lastRealMsAgo: now() - s.lastReal, lastActiveMsAgo: now() - s.lastActive, why: s.lastWhy } : null;
    },
  };
}

export type Activity = ReturnType<typeof createActivity>;
