import { z } from 'zod';

const HOUSE = z.enum(['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin']);

/** config/sorting.json: how, when and after what shopping the Sorting Hat sorts. */
export const sortingConfigSchema = z.object({
  /**
   * random: the Hat decides. quiz: the Hat asks its questions and decides from the answers.
   * choice: they pick their own house. off: this resource sorts nobody (staff use /sortplayer).
   */
  mode: z.enum(['random', 'quiz', 'choice', 'off']).default('random'),
  /**
   * creation: sorted in the character creator, before they ever arrive. arrival: they arrive
   * unsorted and sit under the Hat in game with /sort. A required supplies list means arrival.
   */
  when: z.enum(['creation', 'arrival']).default('creation'),
  /** For `mode: "quiz"`. The questions themselves are in config/questions.json. */
  quiz: z.object({
    /** How many questions each sitting asks, drawn at random from questions.json. 0: all of them. */
    questions: z.number().int().min(0).max(50).default(6),
    /** Ask in a different order every time, with the answers shuffled too. Off: the questions drawn keep the file's order. */
    shuffle: z.boolean().default(true),
  }).strict().prefault({}),
  /** The school supplies list: what a student has to be carrying before the Hat will see them. */
  supplies: z.object({
    required: z.boolean().default(false),
    items: z.array(z.object({
      /** An item name from sb-core's items.json (or one a resource defined). */
      item: z.string().min(1),
      count: z.number().int().min(1).max(999).default(1),
    }).strict()).max(40).default([])
      // The same item twice would be checked twice against the same satchel: one quill would pass "a quill" and "a quill".
      .refine((items) => new Set(items.map((s) => s.item)).size === items.length, 'lists the same item twice: give it one line with the total count'),
  }).strict().prefault({}),
}).strict();
export type SortingConfig = z.infer<typeof sortingConfigSchema>;

/**
 * The Sorting Hat's questions (config/questions.json). Every answer leans towards one house or more:
 * `houses` says how many points it's worth to each. Most points at the end wins.
 */
export const questionsSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9_]+$/, 'lower case letters, numbers and _ only'),
  question: z.string().min(1).max(300),
  answers: z.array(z.object({
    text: z.string().min(1).max(200),
    houses: z.partialRecord(HOUSE, z.number().min(0).max(100)),
  }).strict()).min(2).max(6),
}).strict());
export type SortingQuestions = z.infer<typeof questionsSchema>;

/** Written to config/sorting.json on first boot (unless an older sb-school setting is taken over instead). */
export const defaultSorting = {
  mode: 'random',
  when: 'creation',
  quiz: { questions: 6, shuffle: true },
  supplies: {
    required: false,
    items: [
      { item: 'quill', count: 1 },
      { item: 'parchment', count: 1 },
      { item: 'ink_bottle', count: 1 },
    ],
  },
};
