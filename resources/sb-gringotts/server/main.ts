import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type BankWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

/** The game, as the bank sees it: where people stand. A missing API means "don't know", never a crash. */
const world: BankWorld = {
  position(source) {
    try {
      const p = PlayerManager.getById(source)?.position;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    } catch { return null; }
  },
  areaId(source) {
    try { return PlayerManager.getById(source)?.location()?.areaId ?? null; } catch { return null; }
  },
};

waitForSpellBox()
  .then((sb) => {
    const bank = register(sb, { resourceDir, world });
    Exports.register('gringotts', bank);
    // The teller spots go on the 3rd eye once it's up, and back on whenever it restarts.
    setTimeout(() => { try { bank.attachEye(); } catch { /* sb-3rdeye is optional */ } }, 1500);
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => { try { bank.attachEye(); } catch { /* gone again */ } }, 1000); });
  })
  .catch((e: Error) => { console.error(`[sb-gringotts] failed to start: ${e.message}`); reportServerError('sb-gringotts', e, { context: 'starting up' }); });
