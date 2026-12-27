import path from 'node:path';
import { waitForSpellBox, reportServerError, type SpellBoxPlayer } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { hudSchema, DEFAULTS } from './config.js';
import { startVoice } from './voice.js';

/*
 * sb-ui's server half is small: it reads config/hud.json and hands it, with the player's session
 * number, to their HUD when their character loads. It also filters the nearby speaker list.
 */

const resourceDir = path.resolve(__dirname, '..');

waitForSpellBox()
  .then((sb) => {
    const log = sb.logger('sb-ui');
    const config = loadConfig(resourceDir, 'hud', hudSchema, DEFAULTS, (m) => log.info(m));
    const send = (p: SpellBoxPlayer) => p.push('sb-ui:hud', { config, session: sb.accounts.get(p.source)?.sessionId ?? null });
    sb.on('player:loaded', send);
    // Started (or restarted) with people already playing.
    for (const p of sb.getPlayers()) send(p);
    if (config.voice.show && config.voice.nearby && typeof Voice !== 'undefined') startVoice(sb);
    log.info(`HUD ready: health ${config.health.show ? 'on' : 'off'}, breath ${config.stamina.enabled ? 'on' : 'off'}`);
  })
  .catch((e) => { console.error('[sb-ui] failed to start', e); reportServerError('sb-ui', e, { context: 'starting up' }); });
