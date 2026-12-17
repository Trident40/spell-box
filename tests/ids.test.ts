import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { boot, flush, type World } from './harness.js';

/*
 * Staff type the session number from /id (or a Spell-Box id, or a citizen id) wherever a command
 * says <id>. The game's own connection number is something nobody sees, and it is NOT the session
 * number, so these tests join players on connection numbers that are nothing like their sessions.
 */

const STAFF = 40;   // session 1
const STUDENT = 57; // session 2

describe('ids in commands', () => {
  let w: World;
  afterEach(async () => { await w?.stop(); });

  async function two() {
    w = await boot();
    const staff = w.host.join(STAFF, 'acc-owner');
    await flush();
    await w.host.command(STAFF, '/newchar Minerva Stern');
    await w.host.command(STAFF, '/play 1');
    const student = w.host.join(STUDENT, 'acc-2');
    await flush();
    await w.host.command(STUDENT, '/newchar Ada Pennyfeather');
    await w.host.command(STUDENT, '/play 1');
    assert.equal(w.sb.accounts.get(STAFF)!.sessionId, 1);
    assert.equal(w.sb.accounts.get(STUDENT)!.sessionId, 2);
    return { staff, student, ada: w.sb.getPlayer(STUDENT)!, minerva: w.sb.getPlayer(STAFF)! };
  }
  const run = async (line: string) => { await w.host.command(STAFF, line); };

  it('findPlayer takes a session number, a Spell-Box id or a citizen id, and not the connection number', async () => {
    const { ada } = await two();
    assert.equal(w.sb.findPlayer('2')?.citizenId, ada.citizenId);
    assert.equal(w.sb.findPlayer(2)?.citizenId, ada.citizenId);
    assert.equal(w.sb.findPlayer(ada.data.accountId)?.citizenId, ada.citizenId);
    assert.equal(w.sb.findPlayer(ada.data.accountId.toLowerCase())?.citizenId, ada.citizenId);
    assert.equal(w.sb.findPlayer(ada.citizenId.toLowerCase())?.citizenId, ada.citizenId);
    assert.equal(w.sb.findPlayer(String(STUDENT)), undefined);
    assert.equal(w.sb.findPlayer(''), undefined);
    assert.equal(w.sb.findPlayer(undefined), undefined);
  });

  it('/teachspell and /forgetspell work with the session number', async () => {
    const { staff, student, ada } = await two();
    await run('/teachspell 2 Accio');
    assert.equal(staff.chat.at(-1), 'Taught Accio.');
    assert.deepEqual(w.exports['sb-spells']!.spells && (w.exports['sb-spells']!.spells as any).list(ada).includes('Accio'), true);
    assert.equal(student.pushed('learnSpell').at(-1).spell, 'Accio');

    await run(`/teachspell ${ada.data.accountId} Lumos`);
    assert.equal(staff.chat.at(-1), 'Taught Lumos.');

    await run('/forgetspell 2 Accio');
    assert.match(staff.chat.at(-1)!, /Accio is gone/);

    await run(`/teachspell ${STUDENT} Accio`);
    assert.match(staff.chat.at(-1)!, /Nobody with a character in play matches 57\. Use their session number from \/id/);
    await run('/teachspell 2');
    assert.match(staff.chat.at(-1)!, /^Usage: \/teachspell/);
  });

  it('money, items, jobs and gangs work with the session number', async () => {
    const { staff, ada } = await two();
    const purse = ada.data.money.purse ?? 0;
    await run('/givemoney 2 purse 5g');
    assert.match(staff.chat.at(-1)!, /^Gave /);
    assert.ok((ada.data.money.purse ?? 0) > purse);
    await run('/giveitem 2 chocolate_frog 2');
    assert.equal(staff.chat.at(-1), 'Item given.');
    assert.equal(ada.items.count('chocolate_frog'), 2);

    // Ada is still a student, so the job itself is refused, but she was found.
    const job = Object.keys(w.sb.jobs.all()).find((j) => j !== ada.data.job.name)!;
    await run(`/setjob 2 ${job} 0`);
    assert.doesNotMatch(staff.chat.at(-1)!, /Nobody with a character/);
    await run('/setgang 2 nonsense 0');
    assert.doesNotMatch(staff.chat.at(-1)!, /Nobody with a character/);
    await run(`/setjob ${STUDENT} ${job} 0`);
    assert.match(staff.chat.at(-1)!, /Nobody with a character in play matches 57/);
  });

  it('school commands work with the session number', async () => {
    const { staff, ada } = await two();
    await run('/sortplayer 2 Ravenclaw');
    assert.equal(ada.data.school.house, 'Ravenclaw', staff.chat.at(-1));
    await run('/points 2 +5 a fine essay');
    assert.doesNotMatch(staff.chat.at(-1)!, /Nobody with a character/);
    await run(`/points ${STUDENT} +5 a fine essay`);
    assert.match(staff.chat.at(-1)!, /Nobody with a character in play matches 57/);
  });

  it('/give hands an item to the player with that session number', async () => {
    const { student, ada, minerva } = await two();
    ada.items.add('quill', 3);
    const slot = ada.items.list().find((s) => s.name === 'quill')!.slot;
    await w.host.command(STUDENT, `/give 1 ${slot} 2`);
    assert.equal(student.chat.at(-1), 'Handed over.');
    assert.equal(minerva.items.count('quill'), 2);
    await w.host.command(STUDENT, `/give ${STAFF} ${slot} 1`);
    assert.match(student.chat.at(-1)!, /Nobody with that number is in town/);
  });

  it('no command turns what staff typed straight into a connection number', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (!full.endsWith('.ts')) continue;
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          if (/getPlayer\(\s*Number\(\s*(args\[|id\b)/.test(line)) offenders.push(`${path.relative(root, full)}:${i + 1}`);
        });
      }
    };
    walk(path.join(root, 'resources'));
    walk(path.join(root, 'examples'));
    assert.deepEqual(offenders, [], 'use sb.findPlayer(args[0]) for an <id> a person typed');
  });
});
