import fs from 'node:fs';
import path from 'node:path';
import { getSchool, reportServerError, waitForSpellBox } from '@spellbox/sdk';
import { IMAGE_FILE } from '../shared/content.js';
import { register, type BillboardWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');
const imagesDir = path.join(resourceDir, 'images');

/** The game, as sb-billboards sees it. */
const world: BillboardWorld = {
  spawn(key, model, pose, scale, opts) {
    const obj = WorldObject.create(key, model.mesh, {
      x: pose.x, y: pose.y, z: pose.z, pitch: 0, yaw: pose.yaw, roll: 0,
      scale, collision: opts.collision, streamRange: opts.streamRange, drawDistance: opts.drawDistance,
      ...(model.material ? { materials: { [model.slot]: model.material } } : {}),
    });
    if (!obj) return 0;
    // Dungeons and other maps: the board lives on the map it was put up on.
    if (opts.area && opts.area !== 'Overland') {
      try { obj.setVirtualWorld(0, opts.area); } catch (e) { console.warn(`[sb-billboards] couldn't put ${key} on map ${opts.area}: ${(e as Error).message}`); }
    }
    if (opts.onlyFor !== undefined) {
      const p = PlayerManager.getById(opts.onlyFor);
      if (p) obj.setVisibleTo(p);
    }
    return obj.id;
  },
  destroy(key) {
    WorldObject.destroy(key);
  },
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
  },
  name(source) {
    return PlayerManager.getById(source)?.nickname ?? `player ${source}`;
  },
  images() {
    try { return fs.readdirSync(imagesDir).filter((f) => IMAGE_FILE.test(f)).sort(); } catch { return []; }
  },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world, houseCup: () => getSchool()?.housePoints() }))
  .then((billboards) => Exports.register('billboards', billboards.api))
  .catch((e: Error) => { console.error(`[sb-billboards] failed to start: ${e.message}`); reportServerError('sb-billboards', e, { context: 'starting up' }); });
