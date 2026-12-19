import type { FocusKind, FocusOrder, FocusReport, FocusViewDetails, FocusViewInfo, FocusWhy, SpellBoxFocusApi } from '@spellbox/sdk';

/*
 * The one place that decides which web view has the mouse and keyboard.
 *
 * Every Spell-Box screen asks here instead of calling Web.focusView on its own. That buys us:
 *  - only one view is ever focused, so two screens can't fight over the cursor
 *  - input always comes back: closing the last screen unfocuses every view we know, then does it
 *    again a few times in case the game missed it
 *  - a character in play beats any login or character screen, even one that forgot to close, and
 *    going back to character select closes any menu left open from play
 *  - a page that still gets keys or clicks after it closed is caught, named and dealt with
 */

export interface FocusDeps {
  now(): number;
  later(fn: () => void, ms: number): void;
  log(line: string): void;
  controlsLocked(): boolean | string;
  chatOpen(): boolean | string;
  gameKeysAt(): number | null;
  /** Something looks wrong: a good moment to tell the server. */
  trouble?(): void;
}

interface Entry extends FocusViewInfo {
  id: number;
  apply: (focused: boolean, why: FocusWhy) => void;
  describe?: () => FocusViewDetails;
  wants: boolean;
  kind: FocusKind | null;
  reason: string | null;
  claimedAt: number;
  granted: boolean;
  strays: number;
  resets: number;
  lastInput: number | null;
}

/** How long after the last screen closes a late key from its page is still fair. */
const GRACE_MS = 400;
/** Unfocus everything again this long after the last screen closed. */
const SWEEPS_MS = [300, 1500, 4000];
/** Strays before the view is rebuilt, and how many rebuilds before we stop trying. */
const STRAYS_PER_RESET = 3;
const MAX_RESETS = 2;

export interface FocusManager extends SpellBoxFocusApi {
  /**
   * A character loaded (true): pre-game screens lose input. Back at a pre-game screen (false):
   * screens left open from play lose it.
   */
  setInPlay(on: boolean): void;
}

export function createFocusManager(deps: FocusDeps): FocusManager {
  const views = new Map<number, Entry>();
  const history: string[] = [];
  let nextId = 1;
  let claims = 0;
  let inPlay = false;
  let owner: Entry | null = null;
  let sweep = 0;
  let releasedAt = -Infinity;
  const started = deps.now();

  const label = (v: Entry) => `${v.resource}/${v.name}`;
  const note = (line: string) => {
    history.push(`+${((deps.now() - started) / 1000).toFixed(1)}s ${line}`);
    if (history.length > 30) history.shift();
    deps.log(line);
  };
  // The view whose own request we are in the middle of. It is never called back from inside its
  // own call: it gets the answer as the return value and acts on it itself. Calls only ever go
  // from the manager out to a view from a timer, a server push or another view's request.
  let caller: Entry | null = null;
  let answer: FocusOrder = {};
  const call = (v: Entry, focused: boolean, why: FocusWhy) => {
    if (v === caller) { answer = { focused, why }; return; }
    try { v.apply(focused, why); } catch (e) { note(`${label(v)} failed to ${focused ? 'take' : 'give back'} input: ${(e as Error)?.message ?? e}`); }
  };

  const pick = (): Entry | null => {
    let best: Entry | null = null;
    for (const v of views.values()) {
      if (!v.wants) continue;
      if (!best || v.priority > best.priority || (v.priority === best.priority && v.claimedAt > best.claimedAt)) best = v;
    }
    return best;
  };

  /** Unfocus every view we know, now and a few more times, for as long as nothing is open. */
  const sweepAll = (skip?: Entry) => {
    const mine = ++sweep;
    const run = (first: boolean) => {
      if (mine !== sweep || owner) return;
      for (const v of views.values()) if (!(first && v === skip)) call(v, false, 'sweep');
    };
    run(true);
    for (const ms of SWEEPS_MS) deps.later(() => run(false), ms);
  };

  const settle = (why: FocusWhy) => {
    const next = pick();
    const prev = owner;
    // Take it from everyone else first, so there is never a moment with two focused views.
    for (const v of views.values()) {
      if (v === next || !v.granted) continue;
      v.granted = false;
      call(v, false, v.wants ? 'outranked' : why);
    }
    owner = next;
    if (next) {
      sweep++;
      if (!next.granted) {
        next.granted = true;
        call(next, true, 'claim');
        note(`${label(next)} has input (${next.reason ?? next.kind})`);
      }
      return;
    }
    if (prev) {
      releasedAt = deps.now();
      note('input back to the game');
    }
    sweepAll(prev ?? undefined);
  };

  const drop = (v: Entry) => { v.wants = false; v.kind = null; v.reason = null; };

  /** Runs one view's request and hands back what that view should now do with its own focus. */
  const asked = (v: Entry, fn: () => void): FocusOrder => {
    const outer = caller;
    const outerAnswer = answer;
    caller = v;
    answer = {};
    try { fn(); return answer; } finally { caller = outer; answer = outerAnswer; }
  };

  return {
    register(info, apply, describe) {
      const id = nextId++;
      views.set(id, {
        id, resource: String(info?.resource ?? '?'), name: String(info?.name ?? '?'), priority: Number(info?.priority) || 0,
        apply, describe, wants: false, kind: null, reason: null, claimedAt: 0, granted: false, strays: 0, resets: 0, lastInput: null,
      });
      return id;
    },

    unregister(id) {
      const v = views.get(id);
      if (!v) return;
      views.delete(id);
      if (v.wants || v.granted) { v.granted = false; drop(v); settle('release'); }
    },

    claim(id, kind, reason) {
      const v = views.get(id);
      if (!v) return { focused: true, why: 'claim' }; // a view we don't know looks after itself
      return asked(v, () => {
        if (kind === 'gate' && inPlay) {
          // A login or character screen has no business opening over a character in play.
          note(`${label(v)} asked for input as a pre-game screen while a character is in play: refused`);
          call(v, false, 'revoked');
          return;
        }
        if (!v.wants) v.claimedAt = ++claims;
        v.wants = true;
        v.kind = kind;
        v.reason = reason ? String(reason).slice(0, 60) : null;
        settle('claim');
      });
    },

    release(id) {
      const v = views.get(id);
      if (!v || !v.wants) return { focused: false, why: 'release' };
      return asked(v, () => {
        drop(v);
        if (!v.granted) answer = { focused: false, why: 'release' };
        settle('release');
      });
    },

    stray(id, what) {
      const v = views.get(id);
      if (!v) return 'ok';
      const t = deps.now();
      v.lastInput = t;
      // Something is open, so input reaching a page is expected (the game decides which one).
      if (owner || t - releasedAt < GRACE_MS) return 'ok';
      v.strays++;
      note(`${label(v)} got ${String(what).slice(0, 20)} with no screen open`);
      deps.trouble?.();
      if (v.strays % STRAYS_PER_RESET === 0 && v.resets < MAX_RESETS) {
        v.resets++;
        note(`${label(v)} keeps getting input: rebuilding the view`);
        return 'reset';
      }
      return 'unfocus';
    },

    setInPlay(on) {
      if (inPlay === on) return;
      inPlay = on;
      // A character loaded: login and character screens have no business holding input. Back at a
      // pre-game screen (logout): a menu or satchel left open from play would sit over character
      // select and keep the mouse from it, so those go instead.
      const stale: FocusKind = on ? 'gate' : 'screen';
      let revoked = false;
      let closed = 0;
      for (const v of views.values()) {
        if (v.kind !== stale || !v.wants) continue;
        note(on ? `${label(v)} was still open when the character loaded: closed` : `${label(v)} was still open on the way back to character select: closed`);
        const had = v.granted;
        v.granted = false;
        drop(v);
        call(v, false, 'revoked');
        closed++;
        if (had) revoked = true;
      }
      // Leaving play with nothing left open: the pre-game screen will claim input on its own.
      if (!on && !closed) return;
      if (revoked) owner = null;
      // Even with nothing to revoke: a character just loaded, so make sure the game has input.
      const next = pick();
      if (next) settle('revoked');
      else {
        if (revoked) { releasedAt = deps.now(); note('input back to the game'); }
        sweepAll();
      }
    },

    report(): FocusReport {
      const t = deps.now();
      const keys = deps.gameKeysAt();
      return {
        inPlay,
        owner: owner ? label(owner) : null,
        controlsLocked: deps.controlsLocked(),
        chatOpen: deps.chatOpen(),
        gameKeysMsAgo: keys === null ? null : Math.max(0, t - keys),
        views: [...views.values()].map((v) => {
          let details: FocusViewDetails = {};
          try { details = { ...(v.describe?.() ?? {}) }; } catch { /* a view that can't describe itself still gets listed */ }
          return {
            id: v.id, resource: v.resource, name: v.name, priority: v.priority,
            wants: v.wants, granted: v.granted, kind: v.kind, reason: v.reason,
            strays: v.strays, resets: v.resets, lastInputMsAgo: v.lastInput === null ? null : Math.max(0, t - v.lastInput),
            ...details,
          };
        }),
        log: [...history],
      };
    },
  };
}
