import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type Mungos, type MungosWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');

declare const console: { warn(...a: unknown[]): void; error(...a: unknown[]): void };
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
const safe = (what: string, fn: () => unknown) => { try { fn(); } catch (e) { console.warn(`[sb-stmungos] ${what}: ${(e as Error)?.message ?? e}`); } };
const HOLD = 'sb-stmungos';

/** Full health as the game last reported it. 0 when it hasn't said yet. */
const maxOf = (source: number): number => {
  try { return Pvp.getVitals(source)?.max || player(source)?.maxHealth || 0; } catch { return 0; }
};

/** The game, as sb-stmungos sees it. A missing player or API is "nothing happened", never a crash. */
const world: MungosWorld = {
  position(source) {
    const p = player(source)?.position;
    return p ? { x: p.x, y: p.y, z: p.z } : null;
  },
  virtualWorld(source) {
    try { return player(source)?.virtualWorld ?? null; } catch { return null; }
  },
  area(source) {
    try { return player(source)?.location()?.areaId ?? null; } catch { return null; }
  },
  vitals(source) {
    try {
      const v = Pvp.getVitals(source);
      const max = v?.max || player(source)?.maxHealth || 0;
      return v && max > 0 ? { hp: v.hp, max } : null;
    } catch { return null; }
  },
  isDead(source) {
    try { return player(source)?.isDead() ?? false; } catch { return false; }
  },
  // null hands the choice back to server.json's mod.autoRespawn (and respawns anyone still held).
  holdDeath(source, on) { safe('auto respawn', () => player(source)?.setAutoRespawn(on ? false : null)); },
  revive(source, share) {
    const p = player(source);
    if (!p) return false;
    try {
      const max = maxOf(source);
      return p.revive({ health: share >= 100 || !(max > 0) ? 'max' : Math.max(1, Math.round((max * share) / 100)) });
    } catch (e) { console.warn(`[sb-stmungos] revive: ${(e as Error)?.message ?? e}`); return false; }
  },
  respawn(source, at) {
    const p = player(source);
    if (!p) return false;
    try { return p.respawn(at ? { position: { x: at.x, y: at.y, z: at.z } } : undefined); } catch (e) { console.warn(`[sb-stmungos] respawn: ${(e as Error)?.message ?? e}`); return false; }
  },
  heal(source, share) {
    const p = player(source);
    if (!p) return false;
    try {
      const v = Pvp.getVitals(source);
      const max = v?.max || p.maxHealth;
      // Nothing to give back to someone who's down, or already at their best.
      if (!v || !(max > 0) || v.hp <= 0 || v.hp >= max) return false;
      p.setHealth(Math.min(max, Math.round(v.hp + (max * share) / 100)));
      return true;
    } catch { return false; }
  },
  setHealth(source, share) {
    safe('health', () => {
      const p = player(source);
      if (!p) return;
      const max = maxOf(source);
      p.setHealth(share >= 100 || !(max > 0) ? 'max' : Math.max(1, Math.round((max * share) / 100)));
    });
  },
  hold(source, at, radius) {
    const p = player(source);
    if (!p) return false;
    try { return p.hold({ owner: HOLD, x: at.x, y: at.y, z: at.z, radius, radiusZ: Math.max(300, radius), mode: 'clamp' }); } catch (e) { console.warn(`[sb-stmungos] hold: ${(e as Error)?.message ?? e}`); return false; }
  },
  release(source) { safe('release', () => player(source)?.release(HOLD)); },
  teleport(source, at) { safe('teleport', () => player(source)?.teleport(at.x, at.y, at.z)); },
};

let mungos: Mungos | null = null;

// The game decides a fall inside these handlers, so they're wired up before anything else.
Events.on('playerDied', (p, killerNpcId) => { safe('a fall', () => mungos?.died(p.id, killerNpcId === null || killerNpcId === undefined ? 'accident' : 'creature')); });
Events.on('pvpDefeat', (victim, _killer, kind) => { safe('a duel', () => { mungos?.struck(victim.id); if (kind === 'death') mungos?.died(victim.id, 'curse'); }); });
Events.on('playerDownedEnded', (p) => { safe('standing up', () => mungos?.stoodUp(p.id)); });

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world }))
  .then((m) => {
    mungos = m;
    Exports.register('stmungos', m.api);
    Events.on('resourceStop', (name: unknown) => { if (name === 'sb-stmungos') m.flush(); });
    // sb-3rdeye restarting forgets everyone's options: put ours back when it's up again.
    Events.on('resourceStart', (name: unknown) => { if (name === 'sb-3rdeye') setTimeout(() => m.attachEye(), 1000); });
  })
  .catch((e: Error) => { console.error(`[sb-stmungos] failed to start: ${e.message}`); reportServerError('sb-stmungos', e, { context: 'starting up' }); });
