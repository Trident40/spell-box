import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { SHIPPED } from '../resources/sb-core/server/core/summary.js';

test('the module report lists every shipped resource exactly once', () => {
  const resources = readdirSync(new URL('../resources/', import.meta.url), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
  assert.deepEqual([...SHIPPED].sort(), resources.sort());
});
