import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { getSchool } from '@spellbox/sdk';
import { placesSchema } from '../resources/sb-school/server/config.js';
import { defaultPlaces } from '../resources/sb-school/server/defaults.js';
import { HOGWARTS_LOCATIONS } from '../resources/sb-school/server/hogwarts.js';
import { fillFromDefaults, inVolume, type Spot } from '../resources/sb-school/server/places.js';
import type { SchoolWorld } from '../resources/sb-school/server/register.js';
import { boot, flush, type World } from './harness.js';

let w: World | undefined;
afterEach(async () => { await w?.stop(); w = undefined; });

const shipped = placesSchema.parse(defaultPlaces);
/** Standing in a room: the game's floor spot, lifted to where a player's middle is. */
const standingIn = (id: string): Spot => { const p = HOGWARTS_LOCATIONS[id]!.position; return { x: p.x, y: p.y, z: p.z + 90 }; };

describe("the game's Hogwarts rooms", () => {
  it('has every room spot inside its own box, and the next room over outside it', () => {
    for (const [id, g] of Object.entries(HOGWARTS_LOCATIONS)) {
      if (id === 'HOG_Class_HerbologyPatrolProf') continue; // the professor's spot sits just past the greenhouse box in the game data
      assert.ok(inVolume(g.volume, { ...g.position, z: g.position.z + 90 }), `${id} spot is in its box`);
    }
    const charms = HOGWARTS_LOCATIONS.HOG_Class_Charms!.volume;
    assert.equal(inVolume(charms, standingIn('HOG_Class_DADA')), false);
    assert.equal(inVolume(charms, standingIn('HOG_Ravenclaw_CommonRoom')), false);
  });

  it('turns the box with the room', () => {
    const v = { center: { x: 0, y: 0, z: 0 }, extent: { x: 1000, y: 100, z: 100 }, yaw: 90 };
    assert.equal(inVolume(v, { x: 0, y: 900, z: 0 }), true, 'long side runs along y once turned');
    assert.equal(inVolume(v, { x: 900, y: 0, z: 0 }), false);
  });

  it('agrees with the plain turned-box check everywhere around a room', () => {
    const naive = (v: typeof HOGWARTS_LOCATIONS[string]['volume'], at: Spot, slack = 150) => {
      const dx = at.x - v.center.x, dy = at.y - v.center.y, dz = at.z - v.center.z;
      const a = (-v.yaw * Math.PI) / 180;
      const lx = dx * Math.cos(a) - dy * Math.sin(a);
      const ly = dx * Math.sin(a) + dy * Math.cos(a);
      return Math.abs(lx) <= v.extent.x + slack && Math.abs(ly) <= v.extent.y + slack && Math.abs(dz) <= v.extent.z + slack;
    };
    let seed = 7;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    for (const g of Object.values(HOGWARTS_LOCATIONS)) {
      const v = g.volume;
      for (let i = 0; i < 400; i++) {
        const at = { x: v.center.x + rand() * 3 * (v.extent.x + v.extent.y + 300), y: v.center.y + rand() * 3 * (v.extent.x + v.extent.y + 300), z: v.center.z + rand() * 3 * (v.extent.z + 150) };
        assert.equal(inVolume(v, at), naive(v, at));
      }
    }
  });

  it('ships every classroom and common room already placed, but not the hall or library', () => {
    for (const id of ['charms', 'defence', 'potions', 'herbology', 'astronomy', 'common_gryffindor', 'common_slytherin']) {
      assert.ok(shipped[id]!.position && shipped[id]!.volume, `${id} is placed`);
      assert.match(shipped[id]!.region, /^HOG_/);
    }
    assert.equal(shipped.great_hall!.position, null);
    assert.equal(shipped.library!.position, null);
  });

  it("fills an older places.json, keeping what staff set", () => {
    const old = placesSchema.parse({
      charms: { label: 'Flitwick\'s room', position: null, radius: 9, region: '' },
      potions: { label: 'the dungeon', position: { x: 1, y: 2, z: 3 }, radius: 10, region: '' },
      library: { label: 'the Library', position: null, radius: 25, region: '' },
    });
    const filled = fillFromDefaults(old, shipped);
    assert.ok(filled.includes('charms') && filled.includes('common_hufflepuff'));
    assert.ok(!filled.includes('potions') && !filled.includes('library'));
    assert.equal(old.charms!.label, "Flitwick's room", 'the label stays');
    assert.equal(old.charms!.region, 'HOG_Class_Charms');
    assert.deepEqual(old.potions!.position, { x: 1, y: 2, z: 3 });
    assert.equal(old.library!.position, null);
  });
});

describe('places on a server', () => {
  const positions = new Map<number, Spot>();
  const world: SchoolWorld = {
    where: (source) => positions.get(source) ?? null,
    setHourglasses: () => {}, onGameAward: () => {}, setClock: () => {}, setMeal: () => {}, setDuelingTable: () => {}, setBanners: () => {},
  };
  const say = () => w!.host.players.get(2)!.chat.at(-1)!;

  it('knows which room someone is in from the shipped places', async () => {
    w = await boot({ world });
    w.host.join(2, 'acc-owner');
    await flush();
    positions.set(2, standingIn('HOG_Class_Potions'));
    await w.host.command(2, '/place here');
    assert.match(say(), /You're in: the Potions Classroom/);
    positions.set(2, standingIn('HOG_Hufflepuff_CommonRoom'));
    await w.host.command(2, '/place here');
    assert.match(say(), /Hufflepuff common room/);
    assert.equal(getSchool()!.places.isIn(w.sb.getPlayer(2) ?? ({ source: 2 } as never), 'common_hufflepuff'), true);
  });

  it('points a place at a game room, and clear goes back to the game room', async () => {
    w = await boot({ world });
    w.host.join(2, 'acc-owner');
    await flush();
    await w.host.command(2, '/place use library HOG_Class_Alchemy');
    assert.match(say(), /HOG_Class_Alchemy/);
    assert.equal(getSchool()!.places.get('library')!.region, 'HOG_Class_Alchemy');
    await w.host.command(2, '/place use library nowhere');
    assert.match(say(), /Usage: \/place use/);

    positions.set(2, { x: 5, y: 6, z: 7 });
    await w.host.command(2, '/place set charms');
    assert.deepEqual(getSchool()!.places.get('charms')!.position, { x: 5, y: 6, z: 7 });
    await w.host.command(2, '/place clear charms');
    assert.match(say(), /back to the game's own room/);
    assert.equal(getSchool()!.places.get('charms')!.region, 'HOG_Class_Charms');
    await w.host.command(2, '/place rooms commonroom');
    assert.match(say(), /HOG_Gryffindor_CommonRoom/);
  });
});
