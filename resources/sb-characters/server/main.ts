import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type SceneWorld } from './register.js';

// dist/server.js -> resource root, where config/ lives
const resourceDir = path.resolve(__dirname, '..');

/** The bits of ArcaneMP sb-characters uses to move people to the character screen scene. */
const world: SceneWorld = {
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { area: loc.areaId, x: loc.x, y: loc.y, z: loc.z, yaw: loc.yaw } : null;
  },
  teleport(source, spot, yaw) {
    PlayerManager.getById(source)?.teleport(spot, undefined, undefined, { yaw, snapToGround: true });
  },
  floo(source, id) {
    return (PlayerManager.getById(source)?.fastTravel(id) ?? 0) > 0;
  },
  home(source) {
    PlayerManager.getById(source)?.travelToMap('/Game/Levels/Overland/Overland');
  },
  place(source, at) {
    const p = PlayerManager.getById(source);
    if (!p) return;
    const here = p.location();
    // Remembered spots are all in the open world: load it with them standing there if they're elsewhere.
    if (here && here.areaId && here.areaId !== 'Overland') {
      p.travelToMap('/Game/Levels/Overland/Overland', { position: { x: at.x, y: at.y, z: at.z }, yaw: at.yaw });
      return;
    }
    // Snap down to the floor, so someone who logged off on a broom doesn't wake up in mid-air.
    p.teleport({ x: at.x, y: at.y, z: at.z + 50 }, undefined, undefined, { yaw: at.yaw, snapToGround: true, groundSnapDistance: 50000 });
  },
};

waitForSpellBox().then((sb) => register(sb, { resourceDir, world })).catch((e: Error) => { console.error(`[sb-characters] ${e.message}`); reportServerError('sb-characters', e, { context: 'starting up' }); });
