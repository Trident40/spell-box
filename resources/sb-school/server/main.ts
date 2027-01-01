import path from 'node:path';
import { RESOURCES, waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type SchoolWorld } from './register.js';

// dist/server.js -> resource root, where config/ lives
const resourceDir = path.resolve(__dirname, '..');

/** The bits of ArcaneMP sb-school uses: where students are, the hourglasses, and the castle's clock. */
const world: SchoolWorld = {
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { x: loc.x, y: loc.y, z: loc.z, yaw: loc.yaw, region: loc.regionId } : null;
  },
  setHourglasses(points) {
    HousePoints.setAll(points);
  },
  onGameAward(handler) {
    // Returning false keeps the game's own award off the hourglasses; sb-school decides what counts.
    Events.on('housePointsRequest', (player, request) => {
      try { handler(player.id, request.house, request.delta); } catch (e) { console.error('[sb-school] game award', e); reportServerError('sb-school', e, { source: player.id, context: 'house points from the game' }); }
      return false;
    });
  },
  setClock(minuteOfDay, minutesPerSecond) {
    const m = Math.floor(minuteOfDay) % 1440;
    World.setTime(Math.floor(m / 60), m % 60, Math.floor((minuteOfDay % 1) * 60));
    World.setTimeScale(Math.min(600, Math.max(0, minutesPerSecond)));
  },
  setMeal(meal) {
    World.setMeal(meal as Parameters<typeof World.setMeal>[0]);
  },
  setDuelingTable(up) {
    World.setDuelingTable(up ? 'long' : 'game');
  },
  setBanners(house) {
    World.setGreatHallBanners(house as Parameters<typeof World.setGreatHallBanners>[0]);
  },
};

waitForSpellBox()
  .then((sb) => register(sb, {
    resourceDir,
    world,
    sortingRunning: () => { try { return !!Imports.get(RESOURCES.sorting)?.sorting; } catch { return false; } },
  }))
  .then((school) => {
    Exports.register('school', school.api);
    // sb-3rdeye is optional and may start after us (or restart and forget everyone's options).
    setTimeout(() => school.attachEye(), 1500);
    Events.on('resourceStart', (name: unknown) => { if (name === RESOURCES.thirdEye) setTimeout(() => school.attachEye(), 1000); });
  })
  .catch((e: Error) => { console.error(`[sb-school] failed to start: ${e.message}`); reportServerError('sb-school', e, { context: 'starting up' }); });
