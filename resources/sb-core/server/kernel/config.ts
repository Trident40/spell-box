import fs from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import type { Logger } from './log.js';

/**
 * Reads `config/<name>.json` from the resource folder and validates it. A missing file is written
 * with the shipped defaults, so a fresh server boots with zero setup and owners have a file to edit.
 * Invalid config stops the boot with a message that names the file and the bad field.
 */
export function loadConfig<S extends z.ZodType>(
  resourceDir: string, name: string, schema: S, defaults: unknown, log: Logger,
): z.infer<S> {
  const dir = path.join(resourceDir, 'config');
  const file = path.join(dir, `${name}.json`);
  let raw: unknown = defaults;
  if (fs.existsSync(file)) {
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`config/${name}.json is not valid JSON: ${(e as Error).message}`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(defaults, null, 2) + '\n');
    log.info(`wrote default config/${name}.json`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`config/${name}.json is invalid:\n${issues}`);
  }
  return parsed.data;
}
