import { getAuror, getSpells, getStMungos, onMenu } from '@spellbox/sdk';
import type { SpellBoxPlayer, SpellBoxServerApi, SpellBoxSpellsApi, SpellBoxVoiceCastApi, VoiceCastCheck } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { fromValue, settings, type VoiceCastConfig } from './config.js';
import { spellKey, type VoiceCastState } from '../shared.js';

export interface VoiceCastOptions {
  resourceDir: string;
  /** Replace config/voicecast.json (tests). */
  config?: unknown;
  now?: () => number;
}

/** Where a character's own on/off choice is kept (character metadata, so it saves with them). */
export const VOICECAST_KEY = 'voicecast';

/** Why a spoken cast was refused. `tooSoon` and `off` are quiet; the rest tell the player. */
export type VoiceCastRefusal = 'off' | 'unknown' | 'blocked' | 'tooSoon' | 'bound' | 'wounded' | 'refused';
export type VoiceCastAnswer = { ok: true; spell: string } | { ok: false; reason: VoiceCastRefusal };

/**
 * sb-voicecast: say the incantation, cast the spell. The player's own game hears the word (on the
 * voice chat microphone, nothing leaves their PC) and tells its client script, which asks here
 * before the wand moves. So what's said is only ever a request: this file decides.
 */
export function register(sb: SpellBoxServerApi, options: VoiceCastOptions): SpellBoxVoiceCastApi {
  const log = sb.logger('sb-voicecast');
  const config: VoiceCastConfig = options.config !== undefined ? fromValue(options.config) : settings(options.resourceDir, (m) => log.info(m));
  const now = options.now ?? Date.now;
  sb.i18n.register('sb-voicecast', locales);

  const blocked = new Set(config.blocked.map(spellKey));
  const checks: VoiceCastCheck[] = [];
  const lastCast = new Map<number, number>();
  const lastNotice = new Map<number, number>();

  const chosen = (p: SpellBoxPlayer) => p.metadata.get<boolean>(VOICECAST_KEY) ?? config.onByDefault;
  const isOn = (p: SpellBoxPlayer) => config.enabled && chosen(p);

  /** sb-spells, when the server runs it and it locks spells. Without either, every spell is open. */
  const locking = (): SpellBoxSpellsApi | undefined => {
    const spells = getSpells();
    if (!spells) return undefined;
    try { return typeof spells.locked === 'function' && !spells.locked() ? undefined : spells; } catch { return spells; }
  };
  /** The spell as this character's spellbook writes it, or null when they haven't learned it. */
  const knownAs = (p: SpellBoxPlayer, key: string, spells: SpellBoxSpellsApi) => spells.list(p).find((s) => spellKey(s) === key) ?? null;

  const state = (p: SpellBoxPlayer): VoiceCastState => {
    const spells = locking();
    return {
      on: isOn(p), engine: config.engine, strictness: config.strictness, words: config.words, microphone: config.microphone, mode: config.mode, key: config.key,
      spells: spells ? spells.list(p).map(spellKey) : null,
      blocked: [...blocked], fizzle: config.fizzle, hud: config.hud, debug: config.debug,
      labels: {
        key: p.t('voicecast.key'), listening: p.t('voicecast.hud.listening'),
        waiting: p.t('voicecast.hud.waiting'), unavailable: p.t('voicecast.unavailable'), allow: p.t('voicecast.allow'),
      },
    };
  };
  const send = (p: SpellBoxPlayer) => p.push('voicecast:state', state(p));

  const setOn = (p: SpellBoxPlayer, on: boolean, quiet = false) => {
    if (!config.enabled) { if (!quiet) p.notify(p.t('voicecast.disabled'), 'warning'); return false; }
    const was = chosen(p);
    if (was !== on) p.metadata.set(VOICECAST_KEY, on);
    send(p);
    if (!quiet) p.notify(p.t(on ? (config.mode === 'hold' ? 'voicecast.on.hold' : 'voicecast.on') : 'voicecast.off'), on ? 'success' : 'info');
    if (was !== on) sb.emit('player:voiceCastToggled', p, on);
    return true;
  };

  /** Tells them why, but not on every word of a sentence. */
  const refuse = (p: SpellBoxPlayer, reason: VoiceCastRefusal, message?: string): VoiceCastAnswer => {
    const at = now();
    if (reason !== 'off' && reason !== 'tooSoon' && at - (lastNotice.get(p.source) ?? -Infinity) >= 3000) {
      lastNotice.set(p.source, at);
      p.notify(message ?? p.t(`voicecast.no.${reason}`), 'warning');
    }
    return { ok: false, reason };
  };

  const cast = async (p: SpellBoxPlayer, input: unknown): Promise<VoiceCastAnswer> => {
    if (!isOn(p)) return refuse(p, 'off');
    const id = (input as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_ ]{1,64}$/.test(id)) return { ok: false, reason: 'unknown' };
    const key = spellKey(id);
    // The gap is checked first, so someone reading the whole spellbook aloud gets one answer, not twenty.
    if (now() - (lastCast.get(p.source) ?? -Infinity) < config.cooldownSeconds * 1000) return refuse(p, 'tooSoon');
    if (blocked.has(key)) return refuse(p, 'blocked');
    const spells = locking();
    const spell = spells ? knownAs(p, key, spells) : id;
    if (!spell) return refuse(p, 'unknown');
    try {
      const auror = getAuror();
      if (auror && (auror.isRestrained(p) || !auror.hasWand(p) || auror.custody(p.citizenId))) return refuse(p, 'bound');
    } catch (e) { log.warn(`couldn't ask sb-auror about ${p.citizenId}: ${(e as Error).message}`); }
    try {
      if (getStMungos()?.isWounded(p)) return refuse(p, 'wounded');
    } catch (e) { log.warn(`couldn't ask sb-stmungos about ${p.citizenId}: ${(e as Error).message}`); }
    for (const check of checks) {
      try {
        const answer = await check(p, spell);
        if (answer === false) return refuse(p, 'refused');
        if (typeof answer === 'string' && answer) return refuse(p, 'refused', answer);
      } catch (e) {
        // A broken rule refuses: better a fizzle than a cast the server meant to stop.
        log.error('a canCast check threw', e);
        return refuse(p, 'refused');
      }
    }
    // The checks can take a moment: they may have left, switched it off, or cast again meanwhile.
    if (!isOn(p) || now() - (lastCast.get(p.source) ?? -Infinity) < config.cooldownSeconds * 1000) return { ok: false, reason: 'tooSoon' };
    lastCast.set(p.source, now());
    sb.emit('player:voiceCast', p, spell);
    return { ok: true, spell };
  };

  sb.callbacks.register('sb-voicecast:cast', cast, { perSecond: 4 });
  // The key in toggle mode. `on` missing: flip it.
  sb.callbacks.register('sb-voicecast:toggle', (p, input: { on?: unknown } | null) => {
    const on = typeof input?.on === 'boolean' ? input.on : !chosen(p);
    return { ok: setOn(p, on), on: isOn(p) };
  }, { perSecond: 2 });

  sb.on('player:loaded', send);
  sb.on('player:unloaded', (_id, source) => { lastCast.delete(source); lastNotice.delete(source); });
  // What they may say follows what they know.
  sb.on('player:spellLearned', send);
  sb.on('player:spellForgotten', send);

  sb.commands.register('voicecast', { help: 'voicecast.help' }, (p, args) => {
    if (!p) return;
    const word = (args[0] ?? '').toLowerCase();
    setOn(p, word === 'on' ? true : word === 'off' ? false : !chosen(p));
  });

  onMenu(sb, (menu) => {
    if (!config.enabled) return;
    if (config.key) menu.registerKey({ id: 'voicecast', key: config.key, label: 'voicecast.key', resource: 'sb-voicecast', bind: 'voicecast', hold: config.mode === 'hold' });
    menu.registerEntry({ id: 'voicecast', label: 'voicecast.title', description: 'voicecast.about', glyph: 'wand', section: 'you', order: 25, command: 'voicecast', ...(config.key && config.mode === 'toggle' ? { key: 'voicecast' } : {}) });
  });

  if (!config.enabled) log.info('voice casting is switched off in config/voicecast.json');

  return {
    isOn,
    setOn: (p, on) => { setOn(p, on, true); },
    canCast: (check) => { checks.push(check); },
  };
}
