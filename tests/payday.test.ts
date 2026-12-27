import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getJobs } from '@spellbox/sdk';
import { FakeHost } from './fake-host.js';
import { boot, playable } from './harness.js';

test('payday resets the duty countdown and pays only the clerks on duty', async (t) => {
  const interval = 15 * 60_000;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  // The fake host never starts timers. Capture the real scheduled callback, including its clock reset.
  const ticks: (() => void)[] = [];
  t.mock.method(FakeHost.prototype, 'setInterval', (run: () => void, ms: number) => {
    if (ms === interval) ticks.push(run);
    return () => {};
  });
  const w = await boot({
    resources: ['sb-characters', 'sb-school', 'sb-jobs'],
    school: { allowMatureStudents: true, allowanceMinutes: 10 },
  });
  t.after(() => w.stop());
  const clerk = await playable(w, 1, 'acc-1', 'female mature');
  const p = w.sb.getPlayer(1)!;
  assert.ok(p.setJob('ministry', 0).ok);
  const jobs = getJobs()!;
  const lines = () => clerk.pushed('hud:track').filter((line) => line.key === 'sb-jobs:duty');
  const balance = p.money.get('gringotts');
  assert.equal(ticks.length, 1);
  assert.equal(jobs.nextPayday(), interval);
  now += interval - 1;
  p.setDuty(true);
  assert.equal(jobs.nextPayday(), 1);
  assert.equal(lines().at(-1).endsInMs, 1);
  assert.equal(p.money.get('gringotts'), balance);
  now++;
  ticks[0]!();
  assert.equal(jobs.nextPayday(), interval);
  assert.equal(lines().at(-1).endsInMs, interval);
  assert.equal(p.money.get('gringotts'), balance + p.data.job.pay);

  p.setDuty(false);
  assert.equal(lines().at(-1).off, true);
  const before = lines().length;
  now += interval - 1;
  assert.equal(jobs.nextPayday(), 1);
  now++;
  ticks[0]!();
  assert.equal(jobs.nextPayday(), interval);
  assert.equal(lines().length, before);
  assert.equal(p.money.get('gringotts'), balance + p.data.job.pay);
});
