import { randomBytes, randomInt } from 'node:crypto';
import type { SpellBoxPlayer, SpellBoxServerApi } from '@spellbox/sdk';
import { longest, score, shuffle, type Press, type Run } from '../shared/run.js';
import type { Config, Level } from './config.js';

export type Outcome = 'won' | 'lost' | 'cancelled';
export interface GameView {
  /** The line over the ring: "Tame the creature". */
  title: string;
  /** Named under it. */
  species: string;
}
interface Open { id: string; run: Run; started: number; finish(outcome: Outcome): void }
interface Report { id: string; quit: boolean; presses: Press[] }

const LABELS: Record<string, string> = { up: '↑', down: '↓', left: '←', right: '→', space: '␣' };
/** The page's ending flourish, and a little room for the trip to the server and back. */
const GRACE_MS = 9000;
/** The page counts from when it got the run, so the server's clock is always ahead of it. This much the other way is a lie. */
const EARLY_MS = 400;

function report(input: unknown): Report {
  const bad = () => new Error('Not a creature game result');
  if (!input || typeof input !== 'object') throw bad();
  const { id, quit, presses } = input as Record<string, unknown>;
  if (typeof id !== 'string' || id.length > 32) throw bad();
  if (!Array.isArray(presses) || presses.length > 400) throw bad();
  let last = 0;
  const list = presses.map((p: unknown) => {
    const { k, t } = (p ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(k) || (k as number) < -1 || (k as number) > 7) throw bad();
    if (typeof t !== 'number' || !Number.isFinite(t) || t < last) throw bad();
    last = t;
    return { k: k as number, t };
  });
  return { id, quit: quit === true, presses: list };
}

/** The key game, one run per character at a time. The page plays it; the result is marked again here. */
export function games(sb: SpellBoxServerApi, cfg: Config, now: () => number, random: () => number = () => randomInt(1 << 30) / (1 << 30)) {
  const log = sb.logger('sb-creatures');
  const open = new Map<string, Open>();
  const keys = cfg.minigame.keys;

  sb.callbacks.register<Report, { ok: boolean }>('sb-creatures:game', (p, input) => {
    const game = open.get(p.citizenId);
    if (!game || game.id !== input.id) return { ok: false };
    if (input.quit) { game.finish('cancelled'); return { ok: true }; }
    const marked = score(game.run, input.presses, Infinity);
    if (now() - game.started < marked.endedAt - EARLY_MS) {
      log.info('Creature game from ' + p.citizenId + ' finished before it could have. Counted as lost.');
      game.finish('lost');
    } else game.finish(marked.won ? 'won' : 'lost');
    return { ok: true };
  }, { validate: report, perSecond: 4 });

  // Leaving for character select (or the server) ends a run.
  const offUnload = sb.on('player:unloaded', (citizenId: string) => open.get(citizenId)?.finish('cancelled'));

  return {
    enabled: cfg.minigame.enabled,
    /** Runs the game on the player's screen. Resolves once it is decided, they back away, or they go. */
    play(p: SpellBoxPlayer, level: Level, view: GameView): Promise<Outcome> {
      if (open.has(p.citizenId)) return Promise.resolve('cancelled');
      const run: Run = { seq: shuffle(level.prompts, keys.length, random), ms: level.ms, misses: level.misses };
      const id = randomBytes(8).toString('hex');
      return new Promise<Outcome>((resolve) => {
        const timer = setTimeout(() => game.finish('cancelled'), longest(run) + GRACE_MS);
        timer.unref?.();
        const game: Open = {
          id, run, started: now(),
          finish(outcome) {
            if (open.get(p.citizenId) !== game) return;
            open.delete(p.citizenId);
            clearTimeout(timer);
            try { if (sb.getPlayer(p.source)?.citizenId === p.citizenId) p.push('creatures:stop', { id }); } catch { /* they left */ }
            resolve(outcome);
          },
        };
        open.set(p.citizenId, game);
        try {
          p.push('creatures:game', {
            id, ...run, title: view.title, species: view.species,
            keys: keys.map(k => ({ key: k, label: LABELS[k] ?? k.toUpperCase() })),
          });
        } catch (e) {
          // They never saw a run, so there is nothing to wait for.
          log.error('Starting a creature game', e);
          game.finish('cancelled');
        }
      });
    },
    playing: (p: SpellBoxPlayer) => open.has(p.citizenId),
    stop() {
      offUnload();
      for (const game of [...open.values()]) game.finish('cancelled');
    },
  };
}
