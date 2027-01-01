import { randomUUID } from 'node:crypto';
import type { MirrorCall, MirrorEnd, SpellBoxPlayer as Player, SpellBoxServerApi } from '@spellbox/sdk';
import type { Config } from './config.js';

export function calls(sb: SpellBoxServerApi, cfg: Config, now: () => number, equipped: (p?: Player) => boolean) {
  const live = new Map<string, MirrorCall>();
  function publish(call: MirrorCall, end?: MirrorEnd) {
    for (const id of [call.caller, call.callee]) {
      const p = sb.getPlayerByCitizenId(id);
      if (!p) continue;
      p.push('mirrors:changed', {});
      if (end) p.notify(p.t('mirrors.ended'));
      else if (call.phase === 'ringing' && id === call.callee) p.notify(p.t('mirrors.ringing'));
      else if (call.phase === 'connected') p.notify(p.t('mirrors.connected'));
    }
    if (end) sb.emit('mirrors:ended', { ...call }, end);
    else if (call.phase === 'connected') sb.emit('mirrors:connected', { ...call });
    else sb.emit('mirrors:ringing', { ...call });
  }
  function end(id: string, why: MirrorEnd) {
    const call = live.get(id);
    if (!call) return false;
    live.delete(call.caller);
    live.delete(call.callee);
    publish(call, why);
    return true;
  }
  function current(id: string) {
    const call = live.get(id);
    if (!call) return;
    if (now() >= call.expiresAt) end(id, 'timeout');
    else if (![call.caller, call.callee].every(c => equipped(sb.getPlayerByCitizenId(c)))) end(id, 'unavailable');
    else return { ...call };
  }
  return {
    current, end,
    ring(caller: string, callee: string) {
      if (caller === callee || current(caller) || current(callee)) return false;
      const call: MirrorCall = { id: randomUUID(), caller, callee, phase: 'ringing', expiresAt: now() + cfg.ringSeconds * 1000 };
      live.set(caller, call);
      live.set(callee, call);
      publish(call);
      return true;
    },
    answer(id: string) {
      const call = current(id);
      if (!call || call.callee !== id || call.phase !== 'ringing') return false;
      call.phase = 'connected';
      call.expiresAt = now() + cfg.callMinutes * 60000;
      live.set(call.caller, call);
      live.set(call.callee, call);
      publish(call);
      return true;
    },
    tick() { for (const id of live.keys()) current(id); },
    stop() { for (const id of live.keys()) end(id, 'stop'); },
  };
}
