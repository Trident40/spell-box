import { controlKey } from '@spellbox/sdk';
import type { SpellBoxPlayer, SpellBoxServerApi, SpellBoxSpellsApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';

export interface SpellsConfig {
  /** Lock every spell a character hasn't learned, using the game's own spell locks. */
  lockSpells: boolean;
  /** Spells every new character already knows. */
  starterSpells: string[];
  /** The default key for the spellbook. Players can move it in Controls. */
  key: string;
}

const DEFAULTS: SpellsConfig = { lockSpells: true, starterSpells: [], key: 'b' };

/** One spell on a page of the spellbook. */
export interface SpellbookLine {
  spell: string;
  known: boolean;
  /** The lesson that teaches it, in the player's language. Missing for spells no lesson teaches. */
  lesson?: string;
  year?: number;
  /**
   * known: they have it. open: their year covers it, the lesson is waiting. later: a later year.
   * notEnrolled: an elective they don't take. missed: they left Hogwarts without it.
   */
  state: 'known' | 'open' | 'later' | 'notEnrolled' | 'missed';
}
/** What the spellbook page draws: one chapter per subject that teaches spells, plus the ones picked up elsewhere. */
export interface SpellbookView {
  me: { name: string; student: boolean; year: number; house: string };
  /** False when the server lets everyone cast everything (lockSpells off). */
  lock: boolean;
  known: number;
  total: number;
  chapters: { id: string; label: string; spells: SpellbookLine[] }[];
}

const configSchema: ConfigSchema<SpellsConfig> = {
  safeParse(raw) {
    const c = { ...DEFAULTS, ...(raw as Partial<SpellsConfig> | null) };
    const bad = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (typeof c.lockSpells !== 'boolean') return bad('lockSpells', 'should be true or false');
    if (!Array.isArray(c.starterSpells) || c.starterSpells.some((x) => typeof x !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(x))) {
      return bad('starterSpells', 'should be a list of spell names like "Lumos"');
    }
    if (typeof c.key !== 'string' || !/^[a-z0-9_]{1,24}$/.test(c.key) || ['f9', 'f12', 'escape'].includes(c.key)) return bad('key', 'should be a key name like "b" or "f6" (not f9, f12 or escape: the game keeps those)');
    return { success: true, data: { lockSpells: c.lockSpells, starterSpells: [...new Set(c.starterSpells)], key: controlKey('spells.key', c.key, DEFAULTS.key) } };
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
    const known = list(p);
    p.push('spellPolicy', { lock: config.lockSpells, known, relock: relock.filter((s) => !known.includes(s)) });
  };

  /* ---- the spellbook ---- */

  /** Every subject that teaches at least one spell, in the order subjects.json lists them. Empty without sb-school. */
  const taught = () => {
    try {
      return Object.entries(sb.subjects.all())
        .map(([id, subject]) => ({ id, subject, lessons: (subject.lessons ?? []).filter((l) => l.grantsSpell) }))
        .filter((x) => x.lessons.length);
    } catch { return []; }
  };

  const book = (p: SpellBoxPlayer): SpellbookView => {
    const known = list(p);
    const has = (spell: string) => !!canonical(spell, known);
    const school = p.data.school;
    const student = p.data.stage === 'student';
    const inBook = new Set<string>();
    const chapters: SpellbookView['chapters'] = [];
    for (const { id, subject, lessons } of taught()) {
      const enrolled = subject.core || school.enrolled.includes(id);
      const spells = lessons.map((l): SpellbookLine => {
        inBook.add(l.grantsSpell!.toLowerCase());
        const mine = has(l.grantsSpell!);
        return {
          spell: l.grantsSpell!, known: mine, year: l.year,
          lesson: sb.i18n.label(p.source, `school.lesson.${id}.${l.id}`, l.label),
          state: mine ? 'known' : !student ? 'missed' : l.year > school.year ? 'later' : enrolled ? 'open' : 'notEnrolled',
        };
      }).sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
      chapters.push({ id, label: sb.i18n.label(p.source, `school.subject.${id}`, subject.label), spells });
    }
    // Starter spells, and anything a book, a quest or a tutor taught.
    const elsewhere = known.filter((s) => !inBook.has(s.toLowerCase())).sort((a, b) => a.localeCompare(b));
    if (elsewhere.length) chapters.push({ id: 'elsewhere', label: p.t('spells.book.elsewhere'), spells: elsewhere.map((spell) => ({ spell, known: true, state: 'known' as const })) });
    const all = chapters.flatMap((c) => c.spells);
    const c = p.data.charinfo;
    return {
      me: { name: `${c.firstName} ${c.lastName}`, student, year: school.year, house: school.house },
      lock: config.lockSpells, known: all.filter((s) => s.known).length, total: all.length, chapters,
    };
  };

  const open = (p: SpellBoxPlayer) => p.push('spells:open', { view: book(p), key: config.key });

  // The page asks for a fresh copy when it opens on the key, and when a spell comes or goes while it's open.
  sb.callbacks.register('sb-spells:book', (p) => ({ view: book(p), key: config.key }), { perSecond: 3 });

  /*
   * Spell names as people type them ("accio") matched to the way they're written everywhere
   * else ("Accio"): the spells lessons teach, the starter spells, and what this character knows.
   */
  const spellNames = () => {
    const names = new Set<string>(config.starterSpells);
    try {
      for (const subject of Object.values(sb.subjects.all())) for (const l of subject.lessons ?? []) if (l.grantsSpell) names.add(l.grantsSpell);
    } catch { /* no sb-school */ }
    return names;
  };
  const canonical = (typed: string, among: Iterable<string> = spellNames()) => {
    const lower = typed.trim().toLowerCase();
    for (const s of among) if (s.toLowerCase() === lower) return s;
    return null;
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
      // "accio" and "Accio" are the same spell: never learn it twice.
      if (canonical(spell, known)) return false;
      p.metadata.set(SPELLS_KEY, [...known, spell]);
      policy(p);
      if (options.lesson !== false) p.push('learnSpell', { spell });
      if (!options.quiet) p.notify(p.t('spells.learned', { spell }), 'success');
      sb.emit('player:spellLearned', p, spell);
      return true;
    },
    open,
    locked: () => config.lockSpells,
    revoke(p, spell) {
      const known = list(p);
      if (!known.includes(spell)) return false;
      const left = known.filter((s) => s !== spell);
      p.metadata.set(SPELLS_KEY, left);
      policy(p, [spell]);
      p.notify(p.t('spells.forgotten', { spell }), 'info');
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

  sb.on('player:loaded', (player) => { policy(player); player.push('spells:key', { key: config.key }); });

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);

  sb.commands.register('spells', { help: 'spells.help.spells' }, (p, _a, source) => {
    const known = list(p!).sort((a, b) => a.localeCompare(b));
    // The chat line stays (it's all you get on a server without the page); the spellbook opens on top.
    say(source, known.length ? p!.t('spells.known', { spells: known.join(', ') }) : p!.t('spells.none'));
    open(p!);
  });

  sb.commands.register('teachspell', { help: '/teachspell <id> <spell|all>', permission: 'school.teach' }, (_p, args, source) => {
    if (!args[0] || !args[1]) return say(source, sb.i18n.t(source, 'spells.usage.teachspell'));
    const t = sb.findPlayer(args[0]);
    if (!t) return say(source, `Nobody with a character in play matches ${args[0] ?? '?'}. Use their session number from /id.`);
    // "all": every spell the lessons teach (and the starter spells), in one go and without the wand lessons.
    if (args[1].toLowerCase() === 'all') {
      const taught = [...spellNames()].filter((s) => api.grant(t, s, { lesson: false, quiet: true }));
      if (taught.length) t.notify(t.t('spells.learnedMany', { count: taught.length }), 'success');
      return say(source, taught.length ? `Taught ${taught.length} spells: ${taught.join(', ')}.` : 'They already know every spell the lessons teach.');
    }
    // "accio" teaches Accio, the same spell the lesson teaches, not a second one the game has never heard of.
    const spell = canonical(args[1]) ?? args[1];
    say(source, api.grant(t, spell) ? `Taught ${spell}.` : `They already know ${spell}.`);
  });

  sb.commands.register('forgetspell', { help: '/forgetspell <id> <spell>', permission: 'school.teach' }, (_p, args, source) => {
    if (!args[0] || !args[1]) return say(source, sb.i18n.t(source, 'spells.usage.forgetspell'));
    const t = sb.findPlayer(args[0]);
    if (!t) return say(source, `Nobody with a character in play matches ${args[0] ?? '?'}. Use their session number from /id.`);
    const spell = canonical(args[1], list(t)) ?? args[1];
    say(source, api.revoke(t, spell) ? `${spell} is gone. Obliviate!` : `They don't know ${spell}. They know: ${list(t).join(', ') || 'nothing yet'}.`);
  });

  return api;
}
