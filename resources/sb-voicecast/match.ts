/*
 * Which spell did they say? The speech model writes down what it heard as ordinary English, and an
 * incantation is not ordinary English: "Lumos" comes back as "low mos", "Protego" as "protigo".
 * So nothing is compared letter for letter. Both sides are boiled down to roughly how they sound,
 * and the closest spell wins if it is close enough and clearly closer than the runner-up.
 *
 * Used by the page (the real thing) and by the tests.
 */

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U']);

/** Roughly how a word sounds: letters only, the usual English spellings folded together. */
export function soundKey(text: string): string {
  return String(text).toUpperCase().replace(/[^A-Z]/g, '')
    .replace(/PH/g, 'F').replace(/CK/g, 'K').replace(/GH/g, '')
    .replace(/C(?=[EIY])/g, 'S').replace(/C/g, 'K').replace(/Q/g, 'K').replace(/X/g, 'KS')
    .replace(/Z/g, 'S').replace(/Y/g, 'I').replace(/W/g, 'U').replace(/H/g, '')
    .replace(/(.)\1+/g, '$1');
}

/** Sounds that get mistaken for each other. Swapping one for the other costs little. */
const CLOSE = new Set<string>();
for (const pair of ['BP', 'DT', 'GK', 'VF', 'MN', 'LR', 'BV', 'DG', 'TK', 'SJ', 'GJ', 'IE', 'OU', 'AO', 'AE']) {
  CLOSE.add(pair);
  CLOSE.add(pair[1]! + pair[0]!);
}

/** A vowel counts for half a consonant: they are what the model gets wrong most. */
const weight = (c: string) => (VOWELS.has(c) ? 0.5 : 1);
const swap = (a: string, b: string) => {
  if (a === b) return 0;
  if (VOWELS.has(a) && VOWELS.has(b)) return CLOSE.has(a + b) ? 0.2 : 0.35;
  return CLOSE.has(a + b) ? 0.5 : Math.max(weight(a), weight(b));
};
const total = (s: string) => { let t = 0; for (const c of s) t += weight(c); return t; };

/** 1 for the same sound, 0 for nothing in common. */
export function likeness(a: string, b: string): number {
  let prev: number[] = [0];
  for (let j = 1; j <= b.length; j++) prev[j] = prev[j - 1]! + weight(b[j - 1]!);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [prev[0]! + weight(a[i - 1]!)];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + weight(a[i - 1]!), cur[j - 1]! + weight(b[j - 1]!), prev[j - 1]! + swap(a[i - 1]!, b[j - 1]!));
    }
    prev = cur;
  }
  return 1 - prev[b.length]! / Math.max(total(a), total(b), 1);
}

export interface Match {
  /** The spell, or null when nothing was close enough (or two spells were too close to call). */
  id: string | null;
  /** The closest spell, whether or not it was close enough. */
  closest: string | null;
  /** How close, 0 to 1. */
  score: number;
}

/** More words than this in one go and it's a sentence. The longest incantation is two words; the model may split those. */
const MOST_WORDS = 6;

export interface Matcher { (heard: string): Match }

/**
 * @param words spell id -> the ways it may be said or misheard ("Lumos": ["lumos", "low mos"])
 * @param strictness 0 to 1: how sure it has to be. Higher = fewer wrong casts, more repeats.
 */
export function createMatcher(words: Record<string, string[]>, strictness = 0.7): Matcher {
  const keys: { id: string; key: string }[] = [];
  for (const [id, forms] of Object.entries(words)) {
    for (const form of forms) {
      const key = soundKey(form);
      if (key.length >= 3) keys.push({ id, key });
    }
  }
  const min = Math.min(0.95, Math.max(0.4, strictness));
  return (heard) => {
    const spoken = String(heard).toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(Boolean);
    // A sentence is someone talking, not casting.
    if (!spoken.length || spoken.length > MOST_WORDS || !keys.length) return { id: null, closest: null, score: 0 };
    // The whole thing, and every run of words inside it: the model likes to add an "and" or an "uh".
    const runs = new Set<string>();
    for (let from = 0; from < spoken.length; from++) {
      for (let to = from + 1; to <= spoken.length; to++) {
        const key = soundKey(spoken.slice(from, to).join(''));
        if (key.length >= 3) runs.add(key);
      }
    }
    const best = new Map<string, { score: number; size: number }>();
    for (const said of runs) {
      for (const { id, key } of keys) {
        const score = likeness(said, key);
        if (score > (best.get(id)?.score ?? -1)) best.set(id, { score, size: Math.min(said.length, key.length) });
      }
    }
    const ranked = [...best.entries()].sort((x, y) => y[1].score - x[1].score);
    let [first, second] = ranked;
    if (!first) return { id: null, closest: null, score: 0 };
    // "Wingardium Leviosa" has "Levioso" inside it. When two are both good, the one that accounts
    // for more of what was said is the one that was said.
    if (second && second[1].score >= min && first[1].score - second[1].score < 0.08 && second[1].size >= first[1].size + 3) [first, second] = [second, first];
    const clear = first[1].score >= min && (first[1].score - (second?.[1].score ?? 0) >= 0.08 || first[1].size >= (second?.[1].size ?? 0) + 3);
    return { id: clear ? first[0] : null, closest: first[0], score: first[1].score };
  };
}
