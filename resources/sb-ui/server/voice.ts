import type { SpellBoxServerApi } from '@spellbox/sdk';

// ArcaneMP describes voice radii in world units (whisper 3, shout 25). Verify against a live map.
const CM_PER_VOICE_UNIT = 100;

interface Person {
  source: number;
  name: string;
  world: number;
  area: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  listening: boolean;
}

/** Compute separately per listener. Names outside their audible set never go to their client. */
export function nearby(listener: Person, speakers: Person[], muted: (source: number) => boolean): string[] {
  if (!listener.listening) return [];
  const heard: { name: string; distance: number }[] = [];
  for (const p of speakers) {
    if (p.source === listener.source || p.world !== listener.world || p.area !== listener.area || !(p.radius > 0)) continue;
    const distance = Math.hypot(p.x - listener.x, p.y - listener.y, p.z - listener.z);
    if (distance <= p.radius * CM_PER_VOICE_UNIT && !muted(p.source)) heard.push({ name: p.name, distance });
  }
  return heard.sort((a, b) => a.distance - b.distance).slice(0, 4).map((p) => p.name);
}

export function startVoice(sb: SpellBoxServerApi) {
  const sent = new Map<number, string>();
  sb.on('player:unloaded', (_id, source) => sent.delete(source));
  // Speech events alone miss movement, server-set range changes and disconnects without a stop.
  sb.every(250, () => {
    const players = sb.getPlayers();
    const present = new Map<number, Person>();
    const handles = new Map<number, Player>();
    const speakers: Person[] = [];
    for (const p of players) {
      const source = p.source;
      try {
        const player = PlayerManager.getById(source);
        if (!player || !Voice.isPlayerVoiceEnabled(player)) continue;
        const talking = Voice.isPlayerTalking(player) && !Voice.isPlayerMuted(player);
        // Don't fetch positions while the server is quiet.
        handles.set(source, player);
        if (!talking) continue;
        const loc = player.location();
        if (!loc) continue;
        const info = p.data.charinfo;
        const person = {
          source, name: info.firstName + ' ' + info.lastName, area: loc.areaId || 'Overland',
          world: player.virtualWorld, x: loc.x, y: loc.y, z: loc.z,
          radius: Voice.getPlayerRange(player), listening: !Voice.isPlayerDeaf(player),
        };
        present.set(source, person);
        speakers.push(person);
      } catch { handles.delete(source); } // Missing voice methods or a player who just left.
    }
    for (const p of players) {
      const source = p.source;
      const player = handles.get(source);
      let names: string[] = [];
      if (player && speakers.length) {
        try {
          let listener = present.get(source);
          if (!listener) {
            const loc = player.location();
            if (loc) listener = {
              source, name: '', area: loc.areaId || 'Overland', world: player.virtualWorld,
              x: loc.x, y: loc.y, z: loc.z, radius: 0, listening: !Voice.isPlayerDeaf(player),
            };
          }
          if (listener) names = nearby(listener, speakers, (id) => Voice.isLocallyMuted(player, handles.get(id)!));
        } catch { names = []; } // No list when the listener or mute state is unavailable.
      }
      const key = JSON.stringify(names);
      if ((sent.get(source) ?? '[]') === key) continue;
      sent.set(source, key);
      p.push('sb-ui:speakers', { names });
    }
  });
}
