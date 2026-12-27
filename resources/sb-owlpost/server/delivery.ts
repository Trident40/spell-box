import type { SpellBoxServerApi } from '@spellbox/sdk';
import type { Config, Spot } from './config.js';

type Location = Spot & { world: number };
type Bird = Pick<Beast, 'id' | 'capturable' | 'moveAlong' | 'stop' | 'destroy'>;
type Hooks = {
  ended(id: number, reason: string): void;
  left(source: number): void;
  stop(): void;
};

export interface DeliveryAdapter {
  beasts(): {
    catalog(): { id: string; canFly: boolean }[];
    create(species: 'Owl', options: { x: number; y: number; z: number; preferredOwnerId: number }): Bird;
  } | undefined;
  locate(source: number): Location | null;
  listen(hooks: Hooks): void;
  now(): number;
  later(ms: number, fn: () => void): () => void;
}

type Flight = {
  citizen: string;
  source: number;
  origin: Location;
  bird?: Bird;
  cancel?: () => void;
  expires: number;
  landed: boolean;
};

/** The adapter stays local to this resource. No entity handles cross the Spell-Box bus. */
export function createDelivery(sb: SpellBoxServerApi, cfg: Config['delivery'], adapter?: DeliveryAdapter) {
  if (!cfg.enabled || !adapter) return;
  const game = adapter;
  const unsupported = () => {
    sb.logger('sb-owlpost').info('Owl flights unavailable. Letters and parcels will still arrive.');
  };
  let factory;
  try {
    factory = game.beasts();
    if (!factory || typeof factory.create !== 'function' ||
        !factory.catalog().some((s) => s.id === 'Owl' && s.canFly)) return unsupported();
  } catch { return unsupported(); }
  const beasts = factory;
  const active = new Map<string, Flight>();
  const cooldown = new Map<string, number>();
  let stopped = false;
  let warned = false;
  function warn() {
    if (warned) return;
    warned = true;
    sb.logger('sb-owlpost').warn('An owl flight could not complete. Letter delivery is unaffected.');
  }

  // The flight object is the token. Retire it before stop(), which may signal a move end itself.
  function retire(f: Flight) {
    if (active.get(f.citizen) !== f) return;
    active.delete(f.citizen);
    f.cancel?.();
    if (!f.bird) return;
    try { f.bird.stop(); } catch { warn(); }
    try { f.bird.destroy(); } catch { warn(); }
  }

  function check(f: Flight) {
    if (active.get(f.citizen) !== f) return;
    try {
      const at = game.locate(f.source);
      const start = f.origin;
      if (game.now() >= f.expires || sb.getPlayerByCitizenId(f.citizen)?.source !== f.source ||
          !at || at.area !== start.area || at.world !== start.world ||
          !(Math.hypot(at.x - start.x, at.y - start.y, at.z - start.z) <= 1500)) return retire(f);
      if (!f.bird) {
        const { x, y, z } = at;
        const bird = beasts.create('Owl', { x: x - 900, y: y + 300, z: z + 500, preferredOwnerId: f.source });
        f.bird = bird;
        bird.capturable = false;
        if (!bird.moveAlong([
          { x: x - 250, y: y + 150, z: z + 250, air: true },
          { x, y: y + 150, z },
        ], { loop: 'once', then: 'stand' })) return retire(f);
      }
      if (active.get(f.citizen) === f) {
        f.cancel = game.later(Math.min(500, Math.max(0, f.expires - game.now())), () => check(f));
      }
    } catch { retire(f); warn(); }
  }

  function left(source: number) {
    for (const f of active.values()) if (f.source === source) retire(f);
  }
  function stop() {
    stopped = true;
    for (const f of active.values()) retire(f);
    cooldown.clear();
  }
  try {
    game.listen({
      left, stop,
      ended(id, reason) {
        for (const f of active.values()) {
          if (f.bird?.id !== id) continue;
          if (reason !== 'arrived') return retire(f);
          if (!f.landed) {
            f.landed = true;
            f.expires = Math.min(f.expires, game.now() + 3000);
          }
          return;
        }
      },
    });
  } catch { stop(); return unsupported(); }
  sb.on('player:unloaded', (citizen, source) => {
    const f = active.get(citizen);
    if (f?.source === source) retire(f);
  });

  return (citizen: string, source: number) => {
    if (stopped || active.has(citizen) || active.size >= cfg.maxOwls) return;
    try {
      const now = game.now();
      for (const [key, until] of cooldown) if (until <= now) cooldown.delete(key);
      if (cooldown.has(citizen)) return;
      const origin = game.locate(source);
      if (!origin || !cfg.areas.includes(origin.area) ||
          ![origin.x, origin.y, origin.z, origin.world].every(Number.isFinite)) return;
      const f: Flight = { citizen, source, origin: { ...origin }, expires: now + cfg.lifetimeSeconds * 1000, landed: false };
      // Reserve a slot immediately, even though creation runs outside the send transaction.
      active.set(citizen, f);
      f.cancel = game.later(0, () => check(f));
      cooldown.set(citizen, now + cfg.cooldownSeconds * 1000);
    } catch {
      const f = active.get(citizen);
      if (f) retire(f);
      warn();
    }
  };
}
