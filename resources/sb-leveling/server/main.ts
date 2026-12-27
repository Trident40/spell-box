import path from 'node:path';
import { waitForSpellBox, reportServerError } from '@spellbox/sdk';
import { register, type LevelingWorld } from './register.js';

const resourceDir = path.resolve(__dirname, '..');
const warn = (what: string, e: unknown) => console.warn(`[sb-leveling] ${what}: ${(e as Error)?.message ?? e}`);

/** The game, as sb-leveling sees it. Everything is wrapped: a missing API must never stop the clock. */
const world: LevelingWorld = {
  where(source) {
    const loc = PlayerManager.getById(source)?.location();
    return loc ? { x: loc.x, y: loc.y, z: loc.z } : null;
  },
  onAction(handler) {
    const by = (what: string) => (player: { id?: number } | undefined) => {
      if (typeof player?.id === 'number') handler(player.id, what);
    };
    const on = (event: string, fn: (...args: any[]) => void) => {
      try { (Events.on as (e: string, f: (...a: any[]) => void) => void)(event, fn); } catch (e) { warn(`listening to ${event}`, e); }
    };
    on('chatCommand', by('command'));
    on('chatMessage', by('chat'));
    on('playerSpellCast', by('spell'));
    on('lootableTaken', by('loot'));
    on('doorUnlocked', by('door'));
    on('playerGearChanged', by('gear'));
    on('playerFastTravelCompleted', by('travel'));
    on('playerMapTravelCompleted', by('travel'));
    on('beastCared', (_beast: unknown, player: { id?: number }) => by('beast')(player));
    on('pvpHit', (casterId: number) => { if (typeof casterId === 'number') handler(casterId, 'duel'); });
    on('npcDamaged', (_npc: number, attackerId: number | null) => {
      if (typeof attackerId === 'number' && PlayerManager.getById(attackerId)) handler(attackerId, 'fight');
    });
  },
  onVoice(handler) {
    try {
      Events.on('playerVoiceStart', (player) => { if (typeof player?.id === 'number') handler(player.id, true); });
      Events.on('playerVoiceStop', (player) => { if (typeof player?.id === 'number') handler(player.id, false); });
    } catch (e) { warn('listening to voice', e); }
  },
  effects() {
    try { return Fx.catalog().filter((e) => /magic/i.test(e.category)).map((e) => ({ name: e.name, path: e.path })); }
    catch (e) { warn('reading the effect catalog', e); return []; }
  },
  burst(source, fxPath, scale) {
    const player = PlayerManager.getById(source);
    const loc = player?.location();
    if (!player || !loc) return false;
    const fx = Fx.create(`sb-leveling:${source}`, fxPath, { x: loc.x, y: loc.y, z: loc.z, scale, ttl: 6 });
    if (!fx) return false;
    try { fx.attachTo(player); } catch { /* stays where they stood */ }
    return true;
  },
  sound(source, event) {
    const loc = PlayerManager.getById(source)?.location();
    if (loc) Audio.playSoundAt(event, loc.x, loc.y, loc.z, { range: 3000 });
  },
};

waitForSpellBox()
  .then((sb) => register(sb, { resourceDir, world }))
  .then((leveling) => Exports.register('leveling', leveling.api))
  .catch((e: Error) => { console.error(`[sb-leveling] failed to start: ${e.message}`); reportServerError('sb-leveling', e, { context: 'starting up' }); });
