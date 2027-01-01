import fs from 'node:fs';
import path from 'node:path';
import { defaultSorting, questionsSchema } from './config.js';

/**
 * Before the Sorting Hat was its own resource its settings were in sb-school: `sorting` and
 * `sortingQuiz` in school.json, and the questions in sorting.json. A server updating from then has
 * no sb-sorting config yet, so the first start takes those over instead of the shipped defaults:
 * the Hat carries on exactly as the owner had it.
 */
export function takeOver(resourceDir: string, schoolConfigDir: string, log: (msg: string) => void): { sorting?: unknown; questions?: unknown } {
  const out: { sorting?: unknown; questions?: unknown } = {};
  const read = (file: string): unknown => {
    try { return JSON.parse(fs.readFileSync(path.join(schoolConfigDir, file), 'utf8')); } catch { return undefined; }
  };

  if (!fs.existsSync(path.join(resourceDir, 'config', 'sorting.json'))) {
    const school = read('school.json') as { sorting?: unknown; sortingQuiz?: { questions?: unknown; shuffle?: unknown } } | undefined;
    const old = school?.sorting;
    if (old === 'random' || old === 'quiz' || old === 'choice' || old === 'staff') {
      const quiz = { ...defaultSorting.quiz };
      if (Number.isInteger(school?.sortingQuiz?.questions) && (school!.sortingQuiz!.questions as number) >= 0 && (school!.sortingQuiz!.questions as number) <= 50) quiz.questions = school!.sortingQuiz!.questions as number;
      if (typeof school?.sortingQuiz?.shuffle === 'boolean') quiz.shuffle = school.sortingQuiz.shuffle;
      // "staff" meant nobody is sorted automatically: that is "off" here, so adding this resource changes nothing for them.
      out.sorting = { ...defaultSorting, mode: old === 'staff' ? 'off' : old, quiz };
      log(`first start: took over "sorting": "${old}" from sb-school/config/school.json as "mode": "${old === 'staff' ? 'off' : old}" in config/sorting.json. The "sorting" and "sortingQuiz" lines in school.json aren't used any more and can be deleted.`);
    }
  }

  if (!fs.existsSync(path.join(resourceDir, 'config', 'questions.json'))) {
    const old = read('sorting.json');
    if (old !== undefined) {
      if (questionsSchema.safeParse(old).success) {
        out.questions = old;
        log('first start: copied your Sorting Hat questions from sb-school/config/sorting.json to config/questions.json. The old file isn\'t used any more and can be deleted.');
      } else {
        log('first start: sb-school/config/sorting.json has questions this version can\'t read, so config/questions.json starts from the shipped ones.');
      }
    }
  }
  return out;
}
