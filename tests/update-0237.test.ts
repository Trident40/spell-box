import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, playable } from './harness.js';
import { applySchoolPreset } from '../resources/sb-school/server/register.js';
import { schoolConfigSchema } from '../resources/sb-school/server/config.js';

test('"school": "staff" hands lessons, years, exams and graduation to staff in one go', () => {
  const auto = applySchoolPreset(schoolConfigSchema.parse({}));
  assert.equal(auto.school, 'auto');
  assert.equal(auto.day.autoLessons, true);
  assert.equal(auto.progression.mode, 'auto');

  const staff = applySchoolPreset(schoolConfigSchema.parse({ school: 'staff' }));
  assert.equal(staff.day.autoLessons, false);
  assert.equal(staff.progression.mode, 'staff');
  assert.equal(staff.progression.autoExams, false);
  assert.equal(staff.progression.autoGraduate, false);

  // "auto" leaves an owner's own mix alone.
  const mixed = applySchoolPreset(schoolConfigSchema.parse({ progression: { mode: 'staff' } }));
  assert.equal(mixed.progression.mode, 'staff');
  assert.equal(mixed.progression.autoExams, true);
});

test('characters.findByName finds characters by full or part name, exact matches first', async (t) => {
  const w = await boot({ resources: ['sb-characters'] });
  t.after(() => w.stop());
  await playable(w, 1, 'acc-1');
  const me = w.sb.getPlayer(1)!;
  const { firstName, lastName } = me.data.charinfo;
  const full = await w.sb.characters.findByName(`${firstName.toUpperCase()} ${lastName}`);
  assert.equal(full[0]?.citizenId, me.citizenId);
  assert.equal(full[0]?.name, `${firstName} ${lastName}`);
  assert.ok((await w.sb.characters.findByName(lastName.slice(0, 3))).some((c) => c.citizenId === me.citizenId));
  assert.deepEqual(await w.sb.characters.findByName('Zzyzx'), []);
  assert.deepEqual(await w.sb.characters.findByName('  '), []);
  assert.deepEqual(await w.sb.characters.findByName('%'), []);
});

test('jobs.define adds a job at run time, never over one the owner wrote, and its top grade is the boss', async (t) => {
  const w = await boot({ resources: [] });
  t.after(() => w.stop());
  const job = { label: 'Honeydukes', grades: { '0': { label: 'Counter Hand', pay: '5g' }, '1': { label: 'Confectioner', pay: '9g' } } };
  assert.equal(w.sb.jobs.define('honeydukes_staff', job as never), true);
  assert.equal(w.sb.jobs.get('honeydukes_staff')?.grades['1']?.isBoss, true);
  assert.equal(w.sb.jobs.define('honeydukes_staff', job as never), false, 'taken');
  assert.equal(w.sb.jobs.define(w.sb.jobs.default, job as never), false, "the owner's jobs win");
  assert.equal(w.sb.jobs.define('Bad Name', job as never), false);
  assert.equal(w.sb.jobs.define('no_grades', { label: 'x' } as never), false);
});
