import type { SpellBoxPlayer, SpellBoxServerApi, SpellBoxSpellsApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';

export interface SpellsConfig {
  /** Lock every spell a character hasn't learned, using the game's own spell locks. */
  lockSpells: boolean;
  /** Spells every new character already knows. */
  starterSpells: string[];
}

const DEFAULTS: SpellsConfig = { lockSpells: true, starterSpells: [] };

const configSchema: ConfigSchema<SpellsConfig> = {
  safeParse(raw) {
    const c = { ...DEFAULTS, ...(raw as Partial<SpellsConfig> | null) };
    const bad = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (typeof c.lockSpells !== 'boolean') return bad('lockSpells', 'should be true or false');
    if (!Array.isArray(c.starterSpells) || c.starterSpells.some((x) => typeof x !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(x))) {
      return bad('starterSpells', 'should be a list of spell names like "Lumos"');
    }
    return { success: true, data: { lockSpells: c.lockSpells, starterSpells: [...new Set(c.starterSpells)] } };
  },
};

function fromValue(raw: unknown): SpellsConfig {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export interface SpellsOptions {
  resourceDir: string;
  /** Replace config/spells.json (tests). */
  config?: unknown;
}

/** Where a character's known spells are kept (character metadata, so it saves with them). */
export const SPELLS_KEY = 'spells';

/**
 * sb-spells: who knows which spells. Passing a lesson in sb-school teaches its spell; anything else
 * (a book, a quest, a tutor) can call `getSpells().grant(player, 'Accio')`. When a spell is learned
 * the client plays the game's own spell lesson if it has one.
 */
export function register(sb: SpellBoxServerApi, options: SpellsOptions): SpellBoxSpellsApi {
  const log = sb.logger('sb-spells');
  const config = options.config !== undefined
    ? fromValue(options.config)
    : loadConfig(options.resourceDir, 'spells', configSchema, DEFAULTS, (m) => log.info(m));
  sb.i18n.register('sb-spells', locales);
  const list = (p: SpellBoxPlayer) => [...(p.metadata.get<string[]>(SPELLS_KEY) ?? [])];

  /** Tell the client which spells to unlock, and which to lock again after a revoke. */
  const policy = (p: SpellBoxPlayer, relock: string[] = []) => {
    p.push('spellPolicy', { lock: config.lockSpells, known: list(p), relock });
  };

  sb.characters.onCreate((draft) => {
    if (config.starterSpells.length) draft.metadata[SPELLS_KEY] = [...config.starterSpells];
    return draft;
  });

  const api: SpellBoxSpellsApi = {
    list,
    has: (p, spell) => list(p).includes(spell),
    grant(p, spell, options = {}) {
      const known = list(p);
      if (known.includes(spell)) return false;
      p.metadata.set(SPELLS_KEY, [...known, spell]);
      policy(p);
      if (options.lesson !== false) p.push('learnSpell', { spell });
      p.notify(p.t('spells.learned', { spell }), 'success');
      sb.emit('player:spellLearned', p, spell);
      return true;
    },
    revoke(p, spell) {
      const known = list(p);
      if (!known.includes(spell)) return false;
      const left = known.filter((s) => s !== spell);
      p.metadata.set(SPELLS_KEY, left);
      policy(p, [spell]);
      sb.emit('player:spellForgotten', p, spell);
      return true;
    },
  };

  // Lessons that teach a spell (subjects.json in sb-school, "grantsSpell").
  // When they practised it, the game's wand lesson has just played: don't play it twice.
  sb.on('player:lessonPassed', (player, subject, lessonId, practised) => {
    const spell = sb.subjects.get(subject)?.lessons.find((l) => l.id === lessonId)?.grantsSpell;
    if (spell) api.grant(player, spell, { lesson: !practised });
  });

  sb.on('player:loaded', (player) => policy(player));

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);

  sb.commands.register('spells', { help: 'spells.help.spells' }, (p, _a, source) => {
    const known = list(p!);
    say(source, known.length ? p!.t('spells.known', { spells: known.join(', ') }) : p!.t('spells.none'));
  });

  sb.commands.register('teachspell', { help: '/teachspell <id> <spell>', permission: 'school.teach' }, (_p, args, source) => {
    if (!args[0] || !args[1]) return say(source, 'Usage: /teachspell <id> <spell>, where <id> is their session number from /id');
    const t = sb.findPlayer(args[0]);
    if (!t) return say(source, `Nobody with a character in play matches ${args[0] ?? '?'}. Use their session number from /id.`);
    say(source, api.grant(t, args[1]) ? `Taught ${args[1]}.` : 'They already know that one.');
  });

  sb.commands.register('forgetspell', { help: '/forgetspell <id> <spell>', permission: 'school.teach' }, (_p, args, source) => {
    if (!args[0] || !args[1]) return say(source, 'Usage: /forgetspell <id> <spell>, where <id> is their session number from /id');
    const t = sb.findPlayer(args[0]);
    if (!t) return say(source, `Nobody with a character in play matches ${args[0] ?? '?'}. Use their session number from /id.`);
    say(source, api.revoke(t, args[1]) ? `${args[1]} is gone. Obliviate!` : "They don't know that one.");
  });

  return api;
}
