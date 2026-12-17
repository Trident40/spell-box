import { GRADE_ORDER, type ExamGrade, type PlayerData, type Requirements, type TranslationVars } from '@spellbox/sdk';

const atLeast = (have: ExamGrade | undefined, need: ExamGrade) =>
  have !== undefined && GRADE_ORDER.indexOf(have) <= GRADE_ORDER.indexOf(need);

/** The level sb-leveling keeps in metadata; 1 for a character it hasn't seen. */
export const levelOf = (data: PlayerData): number => {
  const l = (data.metadata?.leveling as { level?: unknown } | undefined)?.level;
  return typeof l === 'number' && l >= 1 ? Math.floor(l) : 1;
};

/**
 * Returns null when the character meets every requirement, or a reason a player can read.
 * `t` gives text in their language.
 */
export function checkRequirements(
  data: PlayerData, req: Requirements | undefined, subjectLabel: (id: string) => string,
  t: (key: string, vars?: TranslationVars) => string,
): string | null {
  if (!req) return null;
  if (req.stage && data.stage !== req.stage) return t(req.stage === 'graduate' ? 'core.requires.graduate' : 'core.requires.student');
  if (req.minYear && (data.stage !== 'student' || data.school.year < req.minYear)) return t('core.requires.year', { year: req.minYear });
  if (req.house && !req.house.includes(data.school.house)) return t('core.requires.house', { houses: req.house.map((h) => t(`core.house.${h}`)).join(', ') });
  if (req.level && levelOf(data) < req.level) return t('core.requires.level', { level: req.level });
  for (const [subject, grade] of Object.entries(req.owls ?? {})) {
    if (!atLeast(data.school.owls[subject], grade)) return t('core.requires.owl', { grade, subject: subjectLabel(subject) });
  }
  for (const [subject, grade] of Object.entries(req.newts ?? {})) {
    if (!atLeast(data.school.newts[subject], grade)) return t('core.requires.newt', { grade, subject: subjectLabel(subject) });
  }
  return null;
}

