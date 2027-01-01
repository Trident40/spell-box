import type { House, Result, SortingSupply, SpellBoxPlayer, SpellBoxSchoolApi, SpellBoxServerApi, SpellBoxSortingApi, TranslationVars } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { defaultSorting, questionsSchema, sortingConfigSchema, type SortingQuestions } from './config.js';
import { defaultQuestions } from './questions.js';
import { checkSorting, createSortingQuiz, sortingLabels } from './quiz.js';
import { takeOver } from './migrate.js';
import { CLOSE, DECIDE, LEAVE, OPEN, PAPER, type SittingView, type Verdict } from './sitting.js';
import { locales } from '../locales/index.js';

type RealHouse = Exclude<House, 'Unaffiliated'>;
export const HOUSES: RealHouse[] = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];

export interface SortingOptions {
  /** The resource folder, where config/ lives. Left out in tests that pass `config`. */
  resourceDir?: string;
  /** sb-school's config folder, to take the old settings over from on the very first start. */
  schoolConfigDir?: string;
  /** Replace config/sorting.json (tests). */
  config?: unknown;
  /** Replace config/questions.json (tests). */
  questions?: unknown;
  /** sb-school's API. Asked for each time, so the school restarting doesn't leave us with a dead one. */
  school: () => SpellBoxSchoolApi | undefined;
  random?: () => number;
}

export interface Sorting {
  api: SpellBoxSortingApi;
  /** Sets the creator's sorting step again (after sb-school restarted and reset it). */
  announce(): void;
}

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/**
 * sb-sorting: the Sorting Hat. It decides which house a new student belongs to (at random, from
 * its questions, or by their own choice), in the character creator or in game, optionally only
 * once they carry their school supplies. sb-school keeps the house and everything that follows
 * from it; a server that wants its own ceremony leaves this resource out.
 */
export function register(sb: SpellBoxServerApi, options: SortingOptions): Sorting {
  const log = sb.logger('sb-sorting');
  const random = options.random ?? Math.random;
  const info = (m: string) => log.info(m);

  const old = options.resourceDir && options.schoolConfigDir ? takeOver(options.resourceDir, options.schoolConfigDir) : { notes: [] };
  const config = options.config !== undefined
    ? sortingConfigSchema.parse(options.config)
    : loadConfig(options.resourceDir!, 'sorting', sortingConfigSchema, old.sorting ?? defaultSorting, info);
  const questions: SortingQuestions = options.questions !== undefined
    ? questionsSchema.parse(options.questions)
    : loadConfig(options.resourceDir!, 'questions', questionsSchema, old.questions ?? defaultQuestions, info);
  old.notes.forEach(info);

  sb.i18n.register('sb-sorting', locales);
  sb.i18n.registerLabels(sortingLabels(questions));

  const mode = config.mode;
  const list = config.supplies.required ? config.supplies.items : [];
  // Nobody has a satchel in the character creator, so a list to buy first means sorting in game.
  const when = list.length ? 'arrival' : config.when;
  if (mode === 'quiz') {
    const problems = checkSorting(questions, HOUSES);
    if (problems.length) throw new Error(`config problems:\n  - ${problems.join('\n  - ')}`);
  }
  if (list.length && config.when === 'creation' && mode !== 'off') log.info('sorting.json asks for school supplies first, so students are sorted in game with /sort ("when": "arrival"), not in the character creator.');
  if (config.supplies.required && !config.supplies.items.length) log.warn('sorting.json has "supplies.required": true but no items listed, so there is nothing to buy.');
  const unknown = list.filter((s) => !sb.items.get(s.item)).map((s) => s.item);
  if (unknown.length) log.warn(`sorting.json lists supplies that aren't items on this server: ${unknown.join(', ')}. Nobody can be sorted until they exist (sb-core/config/items.json) or come off the list.`);

  const tx = (source: number, key: string, vars?: TranslationVars) => sb.i18n.t(source, `sorting.${key}`, vars);
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const anyHouse = () => HOUSES[Math.floor(random() * HOUSES.length)] ?? HOUSES[0]!;
  const isHouse = (h: unknown): h is RealHouse => HOUSES.includes(h as RealHouse);
  const unsorted = (p: SpellBoxPlayer) => p.data.school.house === 'Unaffiliated';

  /* ---- the supplies list ---- */
  const supplies = (p: SpellBoxPlayer): SortingSupply[] => list.map((s) => ({
    item: s.item,
    label: sb.i18n.label(p.source, `core.item.${s.item}`, sb.items.get(s.item)?.label ?? s.item),
    need: s.count,
    have: p.items.count(s.item),
  }));
  const missing = (p: SpellBoxPlayer) => supplies(p).filter((s) => s.have < s.need);

  /* ---- in the character creator ---- */
  const creatorQuiz = createSortingQuiz({
    questions, ask: config.quiz.questions, shuffle: config.quiz.shuffle, houses: HOUSES, random,
    text: (source, key, configured) => sb.i18n.label(source, key, configured),
  });
  /** Tells the character creator what its third step is. Said again when sb-school restarts, since the school says its own piece on starting. */
  const announce = () => {
    if (mode === 'off') return;
    // The mode itself, or a note that the Hat is waiting at the castle.
    sb.characters.setOption('sorting', when === 'creation' ? mode : 'arrival');
    // The creator asks for the questions, then hands the answers back; these are the names it calls.
    if (mode === 'quiz' && when === 'creation') sb.characters.setOption('sortingQuiz', { ask: 'sb-sorting:quiz', answer: 'sb-sorting:answer' });
  };
  announce();
  if (mode === 'quiz' && when === 'creation') {
    sb.callbacks.registerPreLogin('sb-sorting:quiz', (source) => creatorQuiz.paper(source), { perSecond: 2 });
    sb.callbacks.registerPreLogin('sb-sorting:answer', (source, input) => {
      const r = creatorQuiz.answer(source, input);
      return r.ok ? r : { ok: false, reason: tx(source, r.reason) };
    }, { perSecond: 2 });
    // The verdict stands until their character is really made: a refusal further along (another
    // resource's hook, the save) mustn't cost them the house they were just told.
    sb.on('character:created', (source) => creatorQuiz.forget(source));
    sb.on('account:disconnected', (source) => creatorQuiz.forget(source));
  }
  if (mode !== 'off' && when === 'creation') {
    sb.characters.onCreate((draft, input, source) => {
      if (draft.school.house !== 'Unaffiliated') return draft; // somebody's own hook got there first
      if (mode === 'random') draft.school.house = anyHouse();
      // Made without sitting the questions (through chat, say): the Hat makes up its own mind.
      if (mode === 'quiz') draft.school.house = creatorQuiz.called(source) ?? anyHouse();
      if (mode === 'choice' && isHouse(input.house)) draft.school.house = input.house;
      return draft; // we're handed a copy, so hand it back
    });
  }

  /* ---- in game: a sitting under the Hat ---- */
  const sittingQuiz = createSortingQuiz({
    questions, ask: config.quiz.questions, shuffle: config.quiz.shuffle, houses: HOUSES, random,
    text: (source, key, configured) => sb.i18n.label(source, key, configured),
  });
  /** Who has the Hat's screen open, by connection, and which character that was. */
  const sittings = new Map<number, string>();
  const forget = (source: number) => { sittings.delete(source); sittingQuiz.forget(source); };

  /** Everything that can stop the Hat seeing them right now, apart from the supplies. */
  const refusal = (p: SpellBoxPlayer): string | null => {
    if (mode === 'off') return p.t('sorting.off');
    if (!unsorted(p)) return p.t('school.api.alreadySorted');
    if (!options.school()) return p.t('sorting.noSitting');
    return null;
  };

  const sort = (p: SpellBoxPlayer, house: RealHouse): Verdict => {
    const school = options.school();
    if (!school) return fail(p.t('sorting.noSitting'));
    const r = school.sort(p, house);
    return r.ok ? { ok: true, house } : r;
  };

  const open = (p: SpellBoxPlayer): Result => {
    const why = refusal(p);
    if (why) return fail(why);
    const lines = supplies(p);
    const view: SittingView = { mode: mode as SittingView['mode'], supplies: lines, ready: lines.every((s) => s.have >= s.need) };
    sittings.set(p.source, p.citizenId);
    sittingQuiz.forget(p.source);
    p.push(OPEN, view);
    return { ok: true };
  };

  /** The sitting this call belongs to, or why there isn't one. Checked again on every call: the page can send anything. */
  const sitting = (p: SpellBoxPlayer): string | null => {
    if (sittings.get(p.source) !== p.citizenId) return p.t('sorting.noSitting');
    const why = refusal(p);
    if (why) return why;
    const short = missing(p);
    if (short.length) return p.t('sorting.supplies.missing', { items: short.map((s) => s.label).join(', ') });
    return null;
  };

  sb.callbacks.register(PAPER, (p) => {
    const why = sitting(p) ?? (mode === 'quiz' ? null : p.t('sorting.noPaper'));
    return why ? fail(why) : sittingQuiz.paper(p.source);
  }, { perSecond: 2, validate: () => ({}) });

  sb.callbacks.register(DECIDE, (p, input: { answers?: unknown; house?: unknown }): Verdict => {
    const why = sitting(p);
    if (why) return fail(why);
    let house: RealHouse;
    if (mode === 'quiz') {
      const r = sittingQuiz.answer(p.source, input.answers);
      if (!r.ok) return fail(p.t(`sorting.${r.reason}`));
      house = r.house;
    } else if (mode === 'choice') {
      if (!isHouse(input.house)) return fail(p.t('sorting.pickOne', { houses: HOUSES.map((h) => p.t(`core.house.${h}`)).join(', ') }));
      house = input.house;
    } else {
      house = anyHouse();
    }
    // Forgotten first: `player:sorted` fires inside `sort`, and this sitting mustn't be told to close itself.
    forget(p.source);
    const verdict = sort(p, house);
    if (!verdict.ok) sittings.set(p.source, p.citizenId);
    return verdict;
  }, {
    perSecond: 2,
    validate: (raw) => {
      const given = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      return { answers: given.answers, house: given.house };
    },
  });

  sb.callbacks.register(LEAVE, (p) => { forget(p.source); return { ok: true }; }, { perSecond: 4, validate: () => ({}) });

  // Sorted some other way while the screen was up (a professor, another resource): take it down.
  sb.on('player:sorted', (p) => {
    if (!sittings.has(p.source)) return;
    forget(p.source);
    p.push(CLOSE);
  });
  sb.on('player:unloaded', (_citizenId, source) => forget(source));

  /* ---- telling an unsorted student what to do ---- */
  sb.on('player:needsSorting', (p) => {
    if (mode === 'off') return;
    const short = missing(p);
    p.notify(short.length ? p.t('sorting.supplies.missing', { items: short.map((s) => s.label).join(', ') }) : p.t('sorting.arrival'), 'info');
  });

  /* ---- commands ---- */
  sb.commands.register('sort', { help: 'sorting.help.sort' }, (p, args, source) => {
    if (!p) return;
    const named = HOUSES.find((h) => h.toLowerCase() === args[0]?.toLowerCase());
    // "/sort ravenclaw" still works where students choose, for anyone who'd rather type it.
    if (named && mode === 'choice') {
      const why = refusal(p);
      if (why) return say(source, why);
      const short = missing(p);
      if (short.length) return say(source, tx(source, 'supplies.missing', { items: short.map((s) => s.label).join(', ') }));
      const verdict = sort(p, named);
      return say(source, verdict.ok ? tx(source, 'spoken', { house: sb.i18n.t(source, `core.house.${named}`) }) : verdict.reason);
    }
    const r = open(p);
    if (!r.ok) say(source, r.reason);
  });

  sb.commands.register('supplies', { help: 'sorting.help.supplies' }, (p, _args, source) => {
    if (!p) return;
    const lines = supplies(p);
    if (!lines.length) return say(source, tx(source, 'supplies.none'));
    say(source, tx(source, 'supplies.title'));
    for (const s of lines) say(source, tx(source, 'supplies.line', { label: s.label, have: Math.min(s.have, s.need), need: s.need }));
    if (lines.every((s) => s.have >= s.need) && unsorted(p) && mode !== 'off') say(source, tx(source, 'supplies.ready'));
  });

  log.info(mode === 'off'
    ? 'the Sorting Hat is off ("mode": "off"): staff sort students with /sortplayer'
    : `the Sorting Hat sorts by ${mode === 'quiz' ? `quiz (${Math.min(config.quiz.questions || questions.length, questions.length)} of ${questions.length} questions)` : mode}, ${when === 'creation' ? 'in the character creator' : 'in game with /sort'}${list.length ? `, once a student carries ${list.length} kinds of school supplies` : ''}`);

  const api: SpellBoxSortingApi = {
    mode: () => mode,
    when: () => when,
    supplies: (player) => supplies(player),
    hasSupplies: (player) => missing(player).length === 0,
    open: (player) => open(player),
  };
  return { api, announce };
}
