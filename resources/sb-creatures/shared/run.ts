/*
 * The rules of the key game, in one place. The page plays a run with them and the server marks the
 * same run again from the key presses the page hands in, so a win is only ever decided here.
 */

/** One run: which key each prompt wants (an index into the keys), and how tight it is. */
export interface Run {
  /** Key index per prompt. */
  seq: number[];
  /** How long a prompt waits for its key, in ms. */
  ms: number;
  /** Misses the beast puts up with. One more and it's over. */
  misses: number;
}

/** A key going down: which of the keys (-1 for none of them) and when, in ms since the run began. */
export interface Press { k: number; t: number }

/** The pause before the first prompt, and between prompts. */
export const LEAD_MS = 1100;
export const GAP_MS = 260;

export type Mark = 'hit' | 'miss';
export interface Score {
  marks: Mark[];
  misses: number;
  won: boolean;
  /** True once the run is decided, either way. */
  over: boolean;
  /** When the prompt being waited on appeared (or will). */
  promptAt: number;
  /** When the run ended; only meaningful with `over`. */
  endedAt: number;
}

/**
 * Marks a run up to `now`. Each prompt takes the first press that lands while it is up: the right
 * key is a hit, any other is a miss, and so is letting the time run out. Presses between prompts
 * count for nothing.
 */
export function score(run: Run, presses: readonly Press[], now: number): Score {
  const marks: Mark[] = [];
  let misses = 0;
  let at = LEAD_MS;
  let p = 0;
  for (let i = 0; i < run.seq.length; i++) {
    while (p < presses.length && presses[p]!.t < at) p++;
    const press = presses[p];
    const closes = at + run.ms;
    let ended: number;
    if (press && press.t <= closes) {
      if (press.t > now) return { marks, misses, won: false, over: false, promptAt: at, endedAt: 0 };
      marks.push(press.k === run.seq[i] ? 'hit' : 'miss');
      ended = press.t;
      p++;
    } else {
      if (now < closes) return { marks, misses, won: false, over: false, promptAt: at, endedAt: 0 };
      marks.push('miss');
      ended = closes;
    }
    if (marks[i] === 'miss' && ++misses > run.misses) return { marks, misses, won: false, over: true, promptAt: at, endedAt: ended };
    if (i === run.seq.length - 1) return { marks, misses, won: true, over: true, promptAt: at, endedAt: ended };
    at = ended + GAP_MS;
  }
  return { marks, misses, won: true, over: true, promptAt: at, endedAt: at };
}

/** The longest a run can possibly take. */
export const longest = (run: Run): number => LEAD_MS + run.seq.length * (run.ms + GAP_MS);

/** A fresh order every time, never the same key more than twice running. */
export function shuffle(prompts: number, keys: number, random: () => number): number[] {
  const seq: number[] = [];
  while (seq.length < prompts) {
    let k = Math.min(keys - 1, Math.max(0, Math.floor(random() * keys)));
    const n = seq.length;
    if (keys > 1 && n >= 2 && seq[n - 1] === k && seq[n - 2] === k) k = (k + 1 + Math.min(keys - 2, Math.max(0, Math.floor(random() * (keys - 1))))) % keys;
    seq.push(k);
  }
  return seq;
}
