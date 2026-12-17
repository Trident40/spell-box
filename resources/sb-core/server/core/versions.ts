import fs from 'node:fs';
import path from 'node:path';

export interface ResourceVersion { name: string; version: string }

/**
 * Reads the version of every sb-* resource sitting next to sb-core (same folder), so a server that
 * updated some resources and not others finds out at start instead of chasing odd bugs. Anything it
 * can't read is skipped: this only ever warns.
 */
export function installedVersions(resourceDir: string): ResourceVersion[] {
  const parent = path.dirname(resourceDir);
  let names: string[];
  try { names = fs.readdirSync(parent); } catch { return []; }
  const found: ResourceVersion[] = [];
  for (const name of names.sort()) {
    if (!name.startsWith('sb-')) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(parent, name, 'package.json'), 'utf8')) as { version?: unknown };
      if (typeof manifest.version === 'string') found.push({ name, version: manifest.version });
    } catch { /* not a resource, or no manifest */ }
  }
  return found;
}

/** The resources whose version isn't `version`. */
export function mismatchedVersions(resourceDir: string, version: string): ResourceVersion[] {
  return installedVersions(resourceDir).filter((r) => r.version !== version);
}
