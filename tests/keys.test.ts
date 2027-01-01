import assert from 'node:assert/strict';
import { controlKey } from '@spellbox/sdk';
import { test } from 'node:test';
import { eyeSchema } from '../resources/sb-3rdeye/server/config.js';
import { adminSchema } from '../resources/sb-admin/server/config.js';
import { aurorSchema } from '../resources/sb-auror/server/config.js';
import { crimeSchema } from '../resources/sb-crime/server/config.js';
import { settings } from '../resources/sb-owlpost/server/config.js';
import { prophetSchema } from '../resources/sb-prophet/server/config.js';
import { schoolConfigSchema } from '../resources/sb-school/server/config.js';
import { mungosSchema } from '../resources/sb-stmungos/server/config.js';
import { courtSchema } from '../resources/sb-wizengamot/server/config.js';

test('previously accepted reserved keys warn and fall back without breaking startup', (t) => {
  const warnings: string[] = [];
  t.mock.method(console, 'warn', (line: string) => warnings.push(line));
  for (const key of ['f13', 'f24', 'wheelup', 'wheeldown']) {
    const parsed = (schema: { safeParse(value: unknown): any }, input: unknown) => {
      const result = schema.safeParse(input);
      assert.ok(result.success, JSON.stringify(result.error));
      return result.data;
    };
    const before = warnings.length;
    assert.equal(parsed(eyeSchema, { key }).key, 'lalt');
    assert.equal(parsed(adminSchema, { menuKey: key }).menuKey, 'f7');
    assert.equal(parsed(aurorSchema, { key }).key, 'f5');
    assert.equal(parsed(crimeSchema, { restraint: { yieldKey: key } }).restraint.yieldKey, '');
    assert.equal(settings('', { key }).key, 'p');
    assert.equal(parsed(prophetSchema, { newsroom: { key } }).newsroom.key, '');
    assert.equal(parsed(schoolConfigSchema, { planner: { key } }).planner.key, 'o');
    assert.equal(parsed(mungosSchema, { key }).key, 'k');
    assert.equal(parsed(courtSchema, { key }).key, 'u');
    assert.equal(warnings.length - before, 9);
    assert.ok(warnings.slice(before).every((line) => line.includes(key)));
  }
  assert.equal(eyeSchema.safeParse({ key: 'mouse4' }).success, true);
});

test('Controls exclusions leave ordinary defaults and intentional empty bindings alone', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const excluded = ['escape', 'Esc', 'f9', 'wheelup', 'wheeldown', ...Array.from({ length: 13 }, (_, i) => 'F' + (12 + i))];
  for (const key of excluded) assert.equal(controlKey('test', key, ''), '');
  for (const key of ['', 'b', 'lalt', 'mouse4', 'f1', 'f8', 'f10', 'f11', '5', '9']) assert.equal(controlKey('test', key, 'x'), key);
  assert.equal(warn.mock.callCount(), excluded.length);
});
