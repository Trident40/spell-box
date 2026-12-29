import path from 'node:path';
import { getJobs, getLeveling, getThirdEye, reportServerError, RESOURCES, waitForSpellBox } from '@spellbox/sdk';
import { register } from './register.js';

waitForSpellBox().then(sb => register(sb, {
  resourceDir: path.resolve(__dirname, '..'),
  available: typeof Beast !== 'undefined' && typeof Beast.create === 'function' && typeof Beast.catalog === 'function',
  now: Date.now,
  where(source) {
    const player = PlayerManager.getById(source);
    const loc = player?.location();
    return player && loc ? {
      x: loc.x, y: loc.y, z: loc.z, area: loc.areaId || 'Overland', world: player.virtualWorld,
    } : null;
  },
  species: () => Beast.catalog().map(s => s.id),
  spawn(pen, preferredOwnerId) {
    const species = Beast.catalog().find(s => s.id === pen.species);
    if (!species) throw new Error('Unknown species ' + pen.species);
    const { x, y, z } = pen;
    const animal = Beast.create(species.id, { x, y, z, preferredOwnerId });
    try {
      animal.capturable = false;
      animal.caged = true;
      animal.wild = false;
      animal.idle = 'relax';
      animal.area = { x, y, z, radius: 150 };
      return animal;
    } catch (e) { animal.destroy(); throw e; }
  },
  spawnWild(wild, roam, preferredOwnerId) {
    const species = Beast.catalog().find(s => s.id === wild.species);
    if (!species) throw new Error('Unknown species ' + wild.species);
    const { x, y, z } = wild;
    const animal = Beast.create(species.id, { x, y, z, preferredOwnerId });
    try {
      animal.capturable = false;
      animal.wild = true;
      animal.idle = 'wander';
      animal.area = { x, y, z, radius: roam };
    } catch (e) { animal.destroy(); throw e; }
    return {
      destroy: () => animal.destroy(),
      react: name => animal.react(name),
      where: () => { const at = animal.position; return at ? { x: at.x, y: at.y, z: at.z } : null; },
      hold(on) { animal.aiPaused = on; },
      follow(source) {
        const player = PlayerManager.getById(source);
        if (!player) return false;
        animal.wild = false;
        animal.area = null;
        animal.react('groom');
        return animal.follow(player);
      },
      flee() {
        animal.wild = true;
        animal.react('upset');
      },
    };
  },
  tasks: () => getJobs()?.tasks,
  eye: getThirdEye,
  leveling: getLeveling,
})).then(({ api, stop, refresh, jobsStopped }) => {
  Exports.register('creatures', api);
  Events.on('resourceStart', (name) => {
    if (name === RESOURCES.jobs || name === RESOURCES.thirdEye) void refresh();
  });
  Events.on('resourceStop', (name) => {
    if (name === RESOURCES.jobs) jobsStopped();
    if (name === RESOURCES.creatures) stop();
  });
}).catch(e => {
  console.error('[sb-creatures] startup failed', e);
  reportServerError('sb-creatures', e, { context: 'starting up' });
});
