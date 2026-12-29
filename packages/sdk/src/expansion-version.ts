import { SPELLBOX_VERSION } from './version.js';
import { waitForSpellBox as waitForCore } from './index.js';
export * from './index.js';

declare const __SPELLBOX_EXPANSION__: string;

export async function waitForSpellBox(timeoutMs?: number) {
  const core = await waitForCore(timeoutMs);
  const error = expansionError(__SPELLBOX_EXPANSION__, core.version);
  if (error) throw error;
  return core;
}

function numeric(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match?.slice(1).map(Number);
}

export function expansionError(name: string, found: string | undefined, minimum = SPELLBOX_VERSION): Error | undefined {
  const actual = numeric(found ?? '');
  const required = numeric(minimum);
  if (actual && required) {
    const i = required.findIndex((part, index) => part !== actual[index]);
    if (i === -1 || actual[i]! > required[i]!) return;
  }
  return new Error(`${name} needs Spell-Box ${minimum} or newer. Found ${found || 'unknown'}. Update Spell-Box.`);
}
