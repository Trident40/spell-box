import path from 'node:path';
import type { SpellBoxPlayer } from '@spellbox/sdk';
import { getThirdEye, reportServerError, waitForSpellBox, RESOURCES } from '@spellbox/sdk';
import { register, type ShopsWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

/** The game, as sb-shops sees it: where people stand. */
const world: ShopsWorld = {
  where(source) {
    try {
      const loc = PlayerManager.getById(source)?.location();
      return loc ? { area: loc.areaId || 'Overland', x: loc.x, y: loc.y, z: loc.z } : null;
    } catch { return null; }
  },
};

type InventoryExport = { icons?: (item: string, player?: SpellBoxPlayer) => string[] };

waitForSpellBox()
  .then((sb) => register(sb, {
    resourceDir, world,
    eye: () => getThirdEye(),
    // Item pictures come from sb-inventory (its icon CDN setting), when it's running.
    icons: (item, player) => {
      try { return (Imports.get(RESOURCES.inventory)?.inventory as InventoryExport | undefined)?.icons?.(item, { data: player.data } as SpellBoxPlayer) ?? []; } catch { return []; }
    },
  }))
  .then((shops) => Exports.register('shops', shops.api))
  .catch((e: Error) => { console.error(`[sb-shops] failed to start: ${e.message}`); reportServerError('sb-shops', e, { context: 'starting up' }); });
