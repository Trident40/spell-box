import type { House } from '@spellbox/sdk';
import type { SortingQuestions } from './config.js';

/** Where a question's text lives in the locale files: `sorting.question.<id>`, and `.0`, `.1`... for its answers. */
const KEY = 'sorting.question';

type RealHouse = Exclude<House, 'Unaffiliated'>;

/** What the creator gets to show: the questions for one sitting, with no hint of which answer leans where. */
export interface SortingPaper {
  questions: { id: string; text: string; answers: { id: number; text: string }[] }[];
}

export interface SortingQuizOptions {
  questions: SortingQuestions;
  /** How many to ask each time. 0: all of them. */
  ask: number;
  shuffle: boolean;
  houses: readonly RealHouse[];
  random: () => number;
  /** A question or an answer in this player's language. */
  text(source: number, key: string, configured: string): string;
}

export interface SortingQuiz {
  /** The questions for whoever is at `source`. Asking again deals a fresh set. */
  paper(source: number): SortingPaper;
  /** Their answers (question id -> answer id). Every question on their paper has to be answered. */
  answer(source: number, answers: unknown): { ok: true; house: RealHouse } | { ok: false; reason: 'noPaper' | 'unfinished' };
  /**
   * The house the Hat called for them. It stands until `forget`, a fresh paper or them leaving, so
   * a character that's refused and tried again still lands where they were told.
   */
  called(source: number): RealHouse | undefined;
  /** Their character is made (or they left): the sitting is over. */
  forget(source: number): void;
  /** Adds the points up. Exported for anyone who wants the Hat's sums without a sitting. */
  tally(picks: Record<string, number>): Record<RealHouse, number>;
}

/** Locale keys for the questions, so the shipped ones read in every language until an owner rewrites them. */
export function sortingLabels(questions: SortingQuestions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions) {
    out[`${KEY}.${q.id}`] = q.question;
    q.answers.forEach((a, i) => { out[`${KEY}.${q.id}.${i}`] = a.text; });
  }
  return out;
}

/** Things an owner can get wrong in questions.json that the shape alone doesn't catch. */
export function checkSorting(questions: SortingQuestions, houses: readonly string[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  if (!questions.length) problems.push('questions.json has no questions, and sorting.json has mode set to "quiz".');
  for (const q of questions) {
    if (seen.has(q.id)) problems.push(`questions.json has the question id "${q.id}" twice.`);
    seen.add(q.id);
    q.answers.forEach((a, i) => {
      if (!Object.values(a.houses).some((n) => (n ?? 0) > 0)) problems.push(`questions.json "${q.id}" answer ${i + 1} doesn't lean towards any house.`);
    });
  }
  for (const h of houses) {
    if (questions.length && !questions.some((q) => q.answers.some((a) => ((a.houses as Record<string, number | undefined>)[h] ?? 0) > 0))) {
      problems.push(`questions.json has no answer that leans towards ${h}, so nobody could ever be sorted there.`);
    }
  }
  return problems;
}

/**
 * The Sorting Hat's questions. The server deals the paper, keeps the scores to itself and calls
 * the house, so a player can't be anywhere the answers didn't put them.
 */
export function createSortingQuiz(o: SortingQuizOptions): SortingQuiz {
  const byId = new Map(o.questions.map((q) => [q.id, q]));
  const papers = new Map<number, string[]>();
  const verdicts = new Map<number, RealHouse>();

  const shuffled = <T>(list: readonly T[]): T[] => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(o.random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };

  const tally = (picks: Record<string, number>) => {
    const points = Object.fromEntries(o.houses.map((h) => [h, 0])) as Record<RealHouse, number>;
    for (const [id, pick] of Object.entries(picks)) {
      const leans = byId.get(id)?.answers[pick]?.houses as Record<string, number | undefined> | undefined;
      if (!leans) continue;
      for (const h of o.houses) points[h] += leans[h] ?? 0;
    }
    return points;
  };

  return {
    tally,

    paper(source) {
      const count = o.ask > 0 ? Math.min(o.ask, o.questions.length) : o.questions.length;
      // Always a random draw from the file. Without shuffle, the ones drawn keep the file's order.
      const picked = shuffled(o.questions).slice(0, count);
      const drawn = o.shuffle ? picked : o.questions.filter((q) => picked.includes(q));
      papers.set(source, drawn.map((q) => q.id));
      verdicts.delete(source);
      return {
        questions: drawn.map((q) => {
          const answers = q.answers.map((a, i) => ({ id: i, text: o.text(source, `${KEY}.${q.id}.${i}`, a.text) }));
          return { id: q.id, text: o.text(source, `${KEY}.${q.id}`, q.question), answers: o.shuffle ? shuffled(answers) : answers };
        }),
      };
    },

    answer(source, answers) {
      const paper = papers.get(source);
      if (!paper) return { ok: false, reason: 'noPaper' };
      const given = answers && typeof answers === 'object' ? answers as Record<string, unknown> : {};
      const picks: Record<string, number> = {};
      for (const id of paper) {
        const pick = given[id];
        if (typeof pick !== 'number' || !Number.isInteger(pick) || !byId.get(id)!.answers[pick]) return { ok: false, reason: 'unfinished' };
        picks[id] = pick;
      }
      const points = tally(picks);
      const top = Math.max(...Object.values(points));
      // Level at the top: the Hat takes its pick between them.
      const tied = o.houses.filter((h) => points[h] === top);
      const house = tied[Math.floor(o.random() * tied.length)] ?? tied[0]!;
      verdicts.set(source, house);
      return { ok: true, house };
    },

    called(source) {
      return verdicts.get(source);
    },

    forget(source) {
      verdicts.delete(source);
      papers.delete(source);
    },
  };
}
