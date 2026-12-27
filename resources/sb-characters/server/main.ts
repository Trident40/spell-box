import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type SceneWorld } from './register.js';

// dist/server.js -> resource root, where config/ lives
const resourceDir = path.resolve(__dirname, '..');

/** How far below a wake-up spot to look for the floor (cm). */
const FLOOR_SEARCH_CM = 500;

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
    // Settle onto the floor right under the spot, and no further. The game holds them until the
    // floor under them loads; with a long search (it was 500 m) the ground far below loaded first,
    // so a spot up in the castle (a dormitory, a common room) dropped them into the lake. A short
    // search waits for the room itself. Someone who logged off on a broom falls the rest of the way,
    // and the game skips the fall damage after a teleport.
    p.teleport({ x: at.x, y: at.y, z: at.z + 50 }, undefined, undefined, { yaw: at.yaw, snapToGround: true, groundSnapDistance: FLOOR_SEARCH_CM });
  },
};

waitForSpellBox().then((sb) => register(sb, { resourceDir, world })).catch((e: Error) => { console.error(`[sb-characters] ${e.message}`); reportServerError('sb-characters', e, { context: 'starting up' }); });
