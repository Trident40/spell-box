import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createDoors, readNearDoors, type DoorWorld } from '../resources/sb-admin/server/doors.js';
import { boot, flush, playable, type World } from './harness.js';

/*
 * sb-admin's door tool: staff list the game's doors near them, hold one unlocked or locked for
 * everyone, and the choice survives a restart. Doors another resource holds are left alone.
 */

let w: World;
afterEach(async () => { await w?.stop(); });

function fakeDoors(taken: string[] = [], noLock: string[] = []) {
  const state = new Map<string, boolean>();
  const world: DoorWorld = {
    set: (selector, locked) => {
      if (locked === null) { state.delete(selector); return true; }
      if (locked && noLock.includes(selector)) return false;
      state.set(selector, locked);
      return true;
    },
    held: (selector) => taken.includes(selector) || state.has(selector),
  };
  return { world, state };
}

const KITCHEN = 'BP_KitchenDoor_C_2:9F1C22AA';
const PANTRY = 'BP_Door_Pantry:11AA22BB';
const near = [
  { name: 'BP_Door_Pantry', id: PANTRY, dist: 7.25, locked: false, level: null },
  { name: 'BP_KitchenDoor_C_2', id: KITCHEN, dist: 1.5, locked: true, level: 2 },
];

let cb = 5000;
async function call(source: number, name: string, input: unknown = {}) {
  const id = ++cb;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const reply = w.host.getPlayer(source)?.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply.ok ? reply.result : reply;
}
const chat = (source: number) => w.host.getPlayer(source)!.chat.join('\n');

async function start(doors?: DoorWorld) {
  w = await boot(doors ? { adminDoors: doors } : {});
  await playable(w, 1, 'acc-owner');
  await playable(w, 2, 'acc-2');
}

describe('sb-admin doors', () => {
  it('only takes well-formed doors from a client, nearest first', () => {
    const got = readNearDoors([...near, { id: 'no colon but fine', name: 'x', dist: 'far' }, { id: '<script>:1' }, null, 'junk']);
    assert.deepEqual(got.map((d) => d.id), ['no colon but fine', KITCHEN, PANTRY]);
    assert.equal(got[1]!.level, 2);
    assert.deepEqual(readNearDoors('nope'), []);
  });

  it('lists the doors near a staff member, then unlocks one for everyone and keeps it', async () => {
    const fake = fakeDoors();
    await start(fake.world);
    await w.host.command(1, '/doors');
    await flush();
    assert.equal(await call(1, 'sb-admin:doorsNear', { doors: near }), true);
    assert.match(chat(1), /1\. BP_KitchenDoor_C_2, 1\.5 m, locked \(Alohomora level 2\)/);
    assert.match(chat(1), /2\. BP_Door_Pantry, 7\.3 m, unlocked/);

    await w.host.command(1, '/door unlock 1');
    await flush();
    assert.equal(fake.state.get(KITCHEN), false, 'held unlocked');
    assert.match(chat(1), /BP_KitchenDoor_C_2 is now unlocked for everyone/);
    assert.deepEqual(w.admin!.doors.held().map((h) => [h.selector, h.unlocked]), [[KITCHEN, true]]);

    // A restart: what staff chose is read back and applied to the game again.
    const again = fakeDoors();
    const reborn = await createDoors(w.sb, { world: again.world, clock: Date.now, actor: () => ({ accountId: 'console', name: 'Console', via: 'console' }), record: () => {}, say: () => {}, log: () => {} });
    assert.equal(again.state.get(KITCHEN), false);
    assert.equal(reborn.held().length, 1);

    await w.host.command(1, '/door held');
    await flush();
    assert.match(chat(1), /BP_KitchenDoor_C_2: unlocked, set by/);

    await w.host.command(1, '/door reset 1');
    await flush();
    assert.equal(fake.state.has(KITCHEN), false);
    assert.equal(w.admin!.doors.held().length, 0);
  });

  it('refuses players, unknown numbers, doors something else holds and doors with no lock', async () => {
    const fake = fakeDoors([KITCHEN], [PANTRY]);
    await start(fake.world);
    await w.host.command(2, '/door unlock 1');
    await flush();
    assert.equal(await call(2, 'sb-admin:doorsNear', { doors: near }), false);
    assert.equal(fake.state.size, 0);

    await w.host.command(1, '/door unlock 1');
    await flush();
    assert.match(chat(1), /Run \/doors first/);
    await call(1, 'sb-admin:doorsNear', { doors: near });
    await w.host.command(1, '/door unlock 1');
    await flush();
    assert.match(chat(1), /Something else on the server holds that door/);
    await w.host.command(1, '/door lock 2');
    await flush();
    assert.match(chat(1), /no lock to lock/);
    assert.equal(w.admin!.doors.held().length, 0);
  });

  it('opens an area lock for everyone online and for whoever signs in later', async () => {
    await start(fakeDoors().world);
    await w.host.command(1, '/door area M_OLI_01_HogwartsExteriors open');
    await flush();
    const got = JSON.stringify(w.host.getPlayer(2)!.events);
    assert.match(got, /sb-admin:locks/);
    assert.match(got, /M_OLI_01_HogwartsExteriors/);
    await playable(w, 3, 'acc-3');
    assert.match(JSON.stringify(w.host.getPlayer(3)!.events), /M_OLI_01_HogwartsExteriors/);
    await w.host.command(1, '/door area M_OLI_01_HogwartsExteriors reset');
    await flush();
    assert.equal(w.admin!.doors.held().length, 0);
  });

  it('says so on a server with no door controls', async () => {
    await start();
    await w.host.command(1, '/doors');
    await flush();
    assert.match(chat(1), /no door controls/);
  });
});
