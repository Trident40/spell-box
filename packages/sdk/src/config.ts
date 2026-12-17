/**
 * Server-only helper: `import { loadConfig } from '@spellbox/sdk/config'`.
 *
 * Reads `config/<name>.json` from your resource folder and validates it with any schema that has a
 * `safeParse` (zod works). A missing file is written with your defaults, so a fresh server boots with
 * zero setup and owners have a file to edit. Bad config stops the boot with a message that names the
 * file and the field.
 */
import fs from 'node:fs';
import path from 'node:path';

interface Issue { path: PropertyKey[]; message: string }
export interface ConfigSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: Issue[] } };
}

export function loadConfig<T>(resourceDir: string, name: string, schema: ConfigSchema<T>, defaults: unknown, log: (msg: string) => void = () => {}): T {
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
    log(`wrote default config/${name}.json`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`config/${name}.json is invalid:\n${issues}`);
  }
  return parsed.data;
}
