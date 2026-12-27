import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getJobs } from '@spellbox/sdk';
import { boot, flush, playable } from './harness.js';

test('a demoted boss cannot complete an open job offer and a new boss can hire afterwards', async (t) => {
  const w = await boot({
    resources: ['sb-characters', 'sb-school', 'sb-jobs'],
    school: { allowMatureStudents: true },
  });
  t.after(() => w.stop());
  await playable(w, 1, 'acc-1', 'female mature');
  const client = await playable(w, 2, 'acc-2', 'female mature');
  await playable(w, 3, 'acc-3', 'female mature');
  const boss = w.sb.getPlayer(1)!;
  const worker = w.sb.getPlayer(2)!;
  const replacement = w.sb.getPlayer(3)!;
  const job = 'three_broomsticks';
  const jobs = getJobs()!;
  assert.ok(boss.setJob(job, 2).ok);
  const offer = jobs.hire(boss, worker);
  await flush();
  const first = client.pushed('ui').at(-1);
  assert.ok(first);
  assert.ok(boss.setJob(job, 0).ok);
  await w.host.callClient(2, 'spellbox:uiResult', { id: first.id, value: 'yes' });
  assert.equal((await offer).ok, false);
  assert.equal(worker.data.job.name, 'unemployed');

  assert.ok(replacement.setJob(job, 2).ok);
  const fresh = jobs.hire(replacement, worker);
  await flush();
  const second = client.pushed('ui').at(-1);
  assert.notEqual(second.id, first.id);
  await w.host.callClient(2, 'spellbox:uiResult', { id: second.id, value: 'yes' });
  assert.deepEqual(await fresh, { ok: true });
  assert.equal(worker.data.job.name, job);
  assert.equal(worker.data.job.grade, 0);
});
