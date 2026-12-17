import path from 'node:path';
import type { EyeEntityType } from '@spellbox/sdk';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type EyeEntity, type EyeWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

type Thing = { id: number; position: { x: number; y: number; z: number }; modelPath?: string };
const plain = (t: Thing | null | undefined): EyeEntity | null =>
  t ? { id: t.id, position: { x: t.position.x, y: t.position.y, z: t.position.z }, modelPath: t.modelPath ?? null } : null;

/** The game, as sb-3rdeye sees it. Every lookup is wrapped: a missing API means "nothing there", never a crash. */
const world: EyeWorld = {
  find(type: EyeEntityType, id: number) {
    try {
      switch (type) {
        case 'player': return plain(PlayerManager.getById(id) as unknown as Thing | null);
        case 'npc': return plain(NPCManager.getAll().find((e) => e.id === id) as unknown as Thing | undefined);
        case 'beast': return plain(BeastManager.getAll().find((e) => e.id === id) as unknown as Thing | undefined);
        case 'worldObject': return plain(WorldObjectManager.getAll().find((e) => e.id === id) as unknown as Thing | undefined);
        case 'character': return plain(CharacterManager.getAll().find((e) => e.id === id) as unknown as Thing | undefined);
      }
    } catch { /* gone mid-lookup */ }
    return null;
  },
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
  .then((sb) => register(sb, {
    resourceDir, world,
    onResourceStop: (handler) => Events.on('resourceStop', (name) => handler(String(name))),
  }))
  .then((eye) => Exports.register('eye', eye.api))
  .catch((e: Error) => { console.error(`[sb-3rdeye] failed to start: ${e.message}`); reportServerError('sb-3rdeye', e, { context: 'starting up' }); });
