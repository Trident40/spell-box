/* Rough load check: 300 players connect, make and load characters, change things, then a full save.
   Run with: SPELLBOX_TEST_MYSQL=... pnpm --filter @spellbox/tests bench:mysql */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createConnection } from 'mysql2/promise';
import { startSpellBox } from '../resources/sb-core/server/app.js';
import { FakeHost } from './fake-host.js';

async function main() {
  const [, user, password, host, port, name] = process.env.SPELLBOX_TEST_MYSQL!.match(/^([^:]+):([^@]*)@([^:/]+):(\d+)\/(\w+)$/)!;
  const conn = await createConnection({ host, port: Number(port), user, password });
  await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
  await conn.query(`CREATE DATABASE \`${name}\``);
  await conn.end();

  const N = Number(process.env.PLAYERS ?? 300);
  const fake = new FakeHost(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bench-')));
  const sb = await startSpellBox(fake, {
    config: { database: { driver: 'mysql', mysql: { host, port: Number(port), user, password, database: name } } },
    logSink: () => {}, schedule: () => {},
  });

  let t = performance.now();
  await Promise.all([...Array(N).keys()].map(async (i) => {
    const hp = fake.join(i + 1, `acc-${i}`); // fires playerConnected like the real host
    await new Promise((r) => setTimeout(r, 50));
    const r = await sb.players.create(hp, { firstName: 'Ada', lastName: `Tester${String.fromCharCode(65 + (i % 26))}` });
    if (!r.ok) throw new Error(r.reason);
    await sb.players.select(hp, r.citizenId);
  }));
  console.log(`${N} players joined, created and loaded a character in ${Math.round(performance.now() - t)} ms`);

  for (const p of sb.players.all()) { p.money.add('purse', 5 * 493, 'bench'); p.items.add('chocolate_frog', 2); p.metadata.set('hunger', 50); }
  t = performance.now();
  await sb.players.saveAll();
  console.log(`full save of ${N} characters: ${Math.round(performance.now() - t)} ms`);
  await sb.stop();
}

main().catch((e) => { console.error(e); process.exit(1); });
