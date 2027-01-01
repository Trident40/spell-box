import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type SceneWorld } from './register.js';

// dist/server.js -> resource root, where config/ lives
const resourceDir = path.resolve(__dirname, '..');

/** How far below a wake-up spot to look for the floor (cm). */
const FLOOR_SEARCH_CM = 500;

/** The newest move we asked the game for, per player: its answer is the one that counts. */
const asked = new Map<number, { kind: 'teleport' | 'floo' | 'travel'; id: number }>();
const ask = (source: number, kind: 'teleport' | 'floo' | 'travel', id: number | undefined): void => {
  if (typeof id === 'number' && id > 0) asked.set(source, { kind, id });
  else asked.delete(source);
};
type Arrival = Parameters<NonNullable<SceneWorld['onArrived']>>[0];
const arrivals: Arrival[] = [];
/** The game says a move ended. Only the newest one we asked for is passed on. */
const answered = (kind: 'teleport' | 'floo' | 'travel', player: { id: number }, id: number, ok: boolean, replaced: boolean, floor?: boolean) => {
  const source = player?.id;
  const mine = asked.get(source);
  if (!mine || mine.kind !== kind || mine.id !== id) return;
  if (replaced) return; // another move took over: its own answer follows
  asked.delete(source);
  for (const fn of arrivals) {
    try { fn(source, { ok, ...(floor === undefined ? {} : { floor }) }); } catch (e) { console.error('[sb-characters] arrival handler failed', e); }
  }
};
Events.on('playerTeleportCompleted', (p, id, status, done) => answered('teleport', p, id, status === 0, status === 1, done?.requested?.snapToGround ? !!done.groundSnapped : undefined));
Events.on('playerFastTravelCompleted', (p, id, status) => answered('floo', p, id, status === 0, status === 1));
// 6 = arrived, only without an extra level we never ask for.
Events.on('playerMapTravelCompleted', (p, id, status) => answered('travel', p, id, status === 0 || status === 6, status === 1));
Events.on('playerDisconnected', (p) => { asked.delete(p.id); });

const OVERLAND = '/Game/Levels/Overland/Overland';

/** The bits of ArcaneMP sb-characters uses to move people to the character screen scene. */
const world: SceneWorld = {
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { area: loc.areaId, x: loc.x, y: loc.y, z: loc.z, yaw: loc.yaw } : null;
  },
  teleport(source, spot, yaw) {
    ask(source, 'teleport', PlayerManager.getById(source)?.teleport(spot, undefined, undefined, { yaw, snapToGround: true }));
  },
  floo(source, id) {
    const request = PlayerManager.getById(source)?.fastTravel(id) ?? 0;
    ask(source, 'floo', request);
    return request > 0;
  },
  home(source) {
    ask(source, 'travel', PlayerManager.getById(source)?.travelToMap(OVERLAND));
  },
  onArrived(handler) { arrivals.push(handler); },
  place(source, at, reload) {
    const p = PlayerManager.getById(source);
    if (!p) return;
    const here = p.location();
    // Remembered spots are all in the open world: load it with them standing there if they're elsewhere.
    // The same load is the way out when a teleport across the map didn't land.
    if (reload || (here && here.areaId && here.areaId !== 'Overland')) {
      ask(source, 'travel', p.travelToMap(OVERLAND, { position: { x: at.x, y: at.y, z: at.z }, yaw: at.yaw }));
      return;
    }
    // Settle onto the floor right under the spot, and no further. The game holds them until the
    // floor under them loads; with a long search (it was 500 m) the ground far below loaded first,
    // so a spot up in the castle (a dormitory, a common room) dropped them into the lake. A short
    // search waits for the room itself. Someone who logged off on a broom falls the rest of the way,
    // and the game skips the fall damage after a teleport.
    ask(source, 'teleport', p.teleport({ x: at.x, y: at.y, z: at.z + 50 }, undefined, undefined, { yaw: at.yaw, snapToGround: true, groundSnapDistance: FLOOR_SEARCH_CM }));
  },
};

waitForSpellBox().then((sb) => register(sb, { resourceDir, world })).catch((e: Error) => { console.error(`[sb-characters] ${e.message}`); reportServerError('sb-characters', e, { context: 'starting up' }); });
