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
};

waitForSpellBox().then((sb) => register(sb, { resourceDir, world })).catch((e: Error) => { console.error(`[sb-characters] ${e.message}`); reportServerError('sb-characters', e, { context: 'starting up' }); });
