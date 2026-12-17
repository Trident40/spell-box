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
