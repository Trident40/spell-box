import fs from 'node:fs';
import path from 'node:path';
import { defaultSorting, questionsSchema } from './config.js';

/**
 * Before the Sorting Hat was its own resource its settings were in sb-school: `sorting` and
 * `sortingQuiz` in school.json, and the questions in sorting.json. A server updating from then has
 * no sb-sorting config yet, so the first start takes those over instead of the shipped defaults:
 * the Hat carries on exactly as the owner had it.
 */
/** `notes` are for the log once the caller has really written the new files, so nobody is told to delete an old one too early. */
export function takeOver(resourceDir: string, schoolConfigDir: string): { sorting?: unknown; questions?: unknown; notes: string[] } {
  const out: { sorting?: unknown; questions?: unknown; notes: string[] } = { notes: [] };
  const log = (msg: string) => { out.notes.push(msg); };
  /*
   * A file that isn't there is simply a server with nothing to take over. One that is there but
   * can't be read stops the start instead: carrying on would write the shipped defaults in its
   * place, and the owner's own setting or questions would never be looked at again.
   */
  const read = (file: string): unknown => {
    const full = path.join(schoolConfigDir, file);
    let text: string;
    try { text = fs.readFileSync(full, 'utf8'); } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') return undefined;
      throw new Error(`can't read ${full} to take over your old Sorting Hat settings: ${(e as Error).message}`);
    }
    try { return JSON.parse(text); } catch (e) {
      throw new Error(`${full} is not valid JSON (${(e as Error).message}). Fix it, or move it away to start from the shipped defaults: it holds your old Sorting Hat settings, which sb-sorting takes over on its first start.`);
    }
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
