import type { GangDefinition, ItemDefinition, JobDefinition, SubjectDefinition } from '@spellbox/sdk';

export interface Definitions {
  items: Record<string, ItemDefinition>;
  jobs: Record<string, JobDefinition>;
  gangs: Record<string, GangDefinition>;
  /** Empty until sb-school (or your own school resource) registers some. */
  subjects: Record<string, SubjectDefinition>;
}

type RawItems = Record<string, Omit<ItemDefinition, 'name'>>;

export function buildDefinitions(raw: { items: RawItems; jobs: Record<string, JobDefinition>; gangs: Record<string, GangDefinition> }): Definitions {
  const items: Record<string, ItemDefinition> = {};
  for (const [name, def] of Object.entries(raw.items)) items[name] = { ...def, name };
  return { items, jobs: raw.jobs, gangs: raw.gangs, subjects: {} };
}

export function validateDefinitions(defs: Definitions, defaultJob: string, defaultGang: string): string[] {
  const problems: string[] = [];
  if (!defs.jobs[defaultJob]?.grades['0']) problems.push(`jobs.json needs "${defaultJob}" with a grade "0" (it is the default job).`);
  if (!defs.gangs[defaultGang]?.grades['0']) problems.push(`gangs.json needs "${defaultGang}" with a grade "0" (it is the default gang).`);
  return problems;
}

/**
 * Every workplace has someone in charge: the top grade of each job (and gang) always gets the boss
 * menu (hire, promote, demote, let go), even when jobs.json forgot `"isBoss": true` on it. Lower
 * grades can be bosses too, if the owner marks them. The default job and gang have nobody to run.
 */
export function ensureBosses(defs: Definitions, defaultJob: string, defaultGang: string): string[] {
  const fixed: string[] = [];
  const top = (kind: string, name: string, grades: Record<string, { isBoss?: boolean }>) => {
    const keys = Object.keys(grades).map(Number).filter(Number.isInteger);
    if (!keys.length) return;
    const g = grades[String(Math.max(...keys))]!;
    if (!g.isBoss) { g.isBoss = true; fixed.push(`${kind} ${name}`); }
  };
  for (const [name, job] of Object.entries(defs.jobs)) if (name !== defaultJob) top('job', name, job.grades);
  for (const [name, gang] of Object.entries(defs.gangs)) if (name !== defaultGang) top('gang', name, gang.grades);
  return fixed;
}
