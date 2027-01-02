/* sb-characters: the character select and creation screens. The client script sends the list in
   with Web.emit('characters'); picks go back through callEvent. */

import { $, crest, createStage, el, glyph, hasGlyph, HOUSES, on, onLanguage, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { lookingGlass, type LookingGlass } from './looking-glass.js';
import { locales } from '../locales/index.js';
import { answerForKey } from './quiz-keys.js';

useLocales(locales);

const screen = $('#screen');
const stage = createStage(screen, $('#motes') as unknown as HTMLCanvasElement);
on('close', () => stage.hide());

/* ---------------- character select ---------------- */

interface CharacterSummary { citizenId: string; slot: number; name: string; stage: 'student' | 'graduate'; house: string; year: number; job: string }
interface CharactersPayload { characters: CharacterSummary[]; max: number; sorting: 'random' | 'quiz' | 'choice' | 'staff' | 'arrival' | 'none'; allowMatureStudents: boolean; npcLooks?: { id: string; label: string }[] }
/** One sitting under the Sorting Hat: the questions the school dealt this player. */
interface SortingPaper { questions: { id: string; text: string; answers: { id: number; text: string }[] }[] }

let lastCharacters: CharactersPayload | null = null;
let busy = false;
/** "Accept & begin" was pressed: once the new character turns up in the list, carry straight on. */
let justMade: string[] | null = null;
/** Timers that belong to the screen on show (delete confirmations): dropped when it's redrawn. */
let screenTimers: number[] = [];
const clearScreenTimers = () => { for (const id of screenTimers.splice(0)) clearTimeout(id); };

/** Small things remembered on this computer: who you played last, where each one woke up. */
const memory = {
  get(key: string): string | null { try { return localStorage.getItem(`sb-characters:${key}`); } catch { return null; } },
  set(key: string, value: string) { try { localStorage.setItem(`sb-characters:${key}`, value); } catch { /* storage off */ } },
};

/** A button that's waiting on the server: a quiet spinner, no second press. */
const working = (b: HTMLButtonElement, on: boolean) => { b.disabled = on; b.classList.toggle('busy', on); b.setAttribute('aria-busy', String(on)); };
/** The live creator step, while a new character is being made. */
let glass: LookingGlass | null = null;
const dropGlass = (restore: boolean) => {
  if (!glass) return;
  glass.destroy();
  glass = null;
  screen.classList.remove('studio');
  if (restore) send('creatorClose');
};
on('close', () => dropGlass(false));

on('characters', (p: CharactersPayload) => {
  lastCharacters = p; busy = false; waitingFor = null;
  // Just made one: pick it and go on to where they'll wake up, no second click.
  const made = justMade && p.characters.find((c) => !justMade!.includes(c.citizenId));
  justMade = null;
  renderSelect(p, made ? made.citizenId : undefined);
  if (made) startPlay(made.citizenId);
});
on('characterError', ({ message }: { message: string }) => {
  busy = false; justMade = null;
  const err = screen.querySelector('.error');
  if (err) err.textContent = message;
  screen.querySelectorAll('button').forEach((b) => { working(b as HTMLButtonElement, false); });
  screen.querySelectorAll('.spawn-row.locked').forEach((r) => r.classList.remove('locked'));
  screen.querySelectorAll('.card.leaving').forEach((c) => c.classList.remove('leaving'));
});

/* ---------------- the list is slow to come, or didn't ---------------- */

/** Which of the two is on show, so a new language can redraw it. */
let waitingFor: 'loading' | 'failed' | null = null;

function renderWaiting(state: 'loading' | 'failed') {
  dropGlass(false);
  clearScreenTimers();
  busy = false;
  waitingFor = state;
  const failed = state === 'failed';
  const retry = el('button', { class: 'btn btn-gold', type: 'button' }, t('characters.select.retry')) as HTMLButtonElement;
  const again = () => { if (waitingFor !== 'failed') return; working(retry, true); send('retryCharacters'); };
  retry.addEventListener('click', again);
  stage.show(el('div', { class: 'select waiting' },
    el('div', { class: 'wordmark' },
      el('h1', {}, 'Spell-Box'),
      el('p', { role: 'status', 'aria-live': 'polite' }, t(failed ? 'characters.select.loadFailed' : 'characters.select.loading')),
      ornament()),
    failed
      ? el('div', { class: 'select-actions' }, retry, el('div', { class: 'hint' }, t('characters.select.loadFailedHint')))
      : el('div', { class: 'wait-ring', 'aria-hidden': 'true' }),
  ), (e) => { if (e.key === 'Enter' && failed) { e.preventDefault(); again(); } });
}
on('charactersLoading', () => renderWaiting('loading'));
on('charactersFailed', () => renderWaiting('failed'));

/* ---------------- on the way to where they wake up ---------------- */

/** Covers the whole screen while the game brings the place in. It takes no keys and no clicks. */
on('waking', ({ where }: { where?: string }) => {
  dropGlass(false);
  clearScreenTimers();
  busy = false; waitingFor = null;
  const note = el('p', { class: 'wake-note', role: 'status', 'aria-live': 'polite' }, where ? t('characters.wake.where', { place: where }) : t('characters.wake.lede'));
  stage.show(el('div', { class: 'wake-cover' },
    el('div', { class: 'wordmark' },
      el('h2', { class: 'spawn-title' }, t('characters.wake.title')),
      note,
      ornament()),
    el('div', { class: 'wait-ring', 'aria-hidden': 'true' }),
  ));
  // A slow disk or a first visit to the castle: say it's still coming, so nobody thinks it hung.
  screenTimers.push(window.setTimeout(() => { note.textContent = t('characters.wake.slow'); }, 12_000));
});

/** Set by the select screen: plays a character as if its card was picked. */
let startPlay: (citizenId: string) => void = () => {};

const houseName = (h: string) => t(`characters.house.${h}`);
/** "3rd year, Gryffindor" */
const studentLine = (c: CharacterSummary) => (c.house === 'Unaffiliated'
  ? t('characters.select.awaitingSorting')
  : t('characters.select.student', { year: c.year >= 1 && c.year <= 7 ? t(`characters.ordinal.${c.year}`) : String(c.year), house: houseName(c.house) }));

function renderSelect(p: CharactersPayload, prefer?: string) {
  // Back from the creator, or the character was just made (the client keeps that look).
  dropGlass(false);
  clearScreenTimers();
  let active = 0;
  const cards: HTMLElement[] = [];
  const play = el('button', { class: 'btn btn-gold' }, t('characters.select.enter')) as HTMLButtonElement;
  const hint = el('div', { class: 'hint' });
  const err = el('div', { class: 'error', role: 'alert' });
  /** Asks twice before deleting: the first press arms this card for a few seconds. */
  const disarms = new Map<number, () => void>();

  const choose = (i: number, focus = true) => {
    active = Math.max(0, Math.min(cards.length - 1, i));
    cards.forEach((c, j) => { c.classList.toggle('active', j === active); c.setAttribute('aria-selected', String(j === active)); });
    const c = p.characters[active];
    play.textContent = t(!c ? 'characters.select.begin' : c.stage === 'student' ? 'characters.select.returnToHogwarts' : 'characters.select.continue');
    if (focus) cards[active]?.focus({ preventScroll: true });
  };
  const go = () => {
    if (busy) return;
    const c = p.characters[active];
    if (!c) { if (p.characters.length < p.max) renderCreate(p); return; }
    busy = true; working(play, true); err.textContent = '';
    memory.set('last', c.citizenId);
    send('selectCharacter', { citizenId: c.citizenId });
  };
  startPlay = (citizenId) => {
    const i = p.characters.findIndex((c) => c.citizenId === citizenId);
    if (i < 0) return;
    choose(i, false);
    go();
  };

  p.characters.forEach((c, i) => {
    const remove = el('button', { class: 'remove', type: 'button', title: t('characters.select.delete'), 'aria-label': t('characters.select.delete') }, glyph('close')) as HTMLButtonElement;
    const line = () => (c.stage === 'student' ? studentLine(c) : c.job);
    const sub = el('div', { class: 'sub' }, line());
    const card = el('div', { class: 'card focusable', tabindex: '0', role: 'option', 'data-house': c.house },
      remove, crest(c.house),
      el('div', { class: 'meta' }, el('div', { class: 'name' }, c.name), sub, el('span', { class: `tag sb-ribbon${c.stage === 'student' ? '' : ' green'}` }, t(c.stage === 'student' ? 'characters.select.studentTag' : 'characters.select.graduateTag'))),
      el('i', { class: 'fuse', 'aria-hidden': 'true' }));
    card.style.animationDelay = `${i * 80}ms`;
    card.addEventListener('mouseenter', () => { if (!busy) choose(i); });
    card.addEventListener('click', () => { if (active === i) go(); else choose(i); });
    card.addEventListener('dblclick', go);
    const disarm = () => { card.classList.remove('confirm'); sub.textContent = line(); disarms.delete(i); };
    const arm = () => {
      if (busy) return;
      if (card.classList.contains('confirm')) {
        // Second press: it really goes. Wait for the new list (or an error) before anything else.
        disarm();
        busy = true; card.classList.add('leaving'); working(remove, true); err.textContent = '';
        send('deleteCharacter', { citizenId: c.citizenId });
        return;
      }
      for (const other of [...disarms.values()]) other();
      card.classList.add('confirm');
      sub.textContent = t('characters.select.deleteConfirm');
      disarms.set(i, disarm);
      screenTimers.push(window.setTimeout(() => { if (disarms.get(i) === disarm) disarm(); }, 4000));
    };
    remove.addEventListener('click', (e) => { e.stopPropagation(); arm(); });
    (card as any).arm = arm;
    cards.push(card);
  });

  for (let s = p.characters.length; s < p.max; s++) {
    const first = s === p.characters.length;
    const card = el('div', { class: `card empty focusable${first ? '' : ' locked'}`, tabindex: first ? '0' : '-1', role: 'option' },
      el('div', { class: 'plus' }, el('b', {}, glyph('plus')), el('span', {}, t('characters.select.new'))));
    card.style.animationDelay = `${s * 80}ms`;
    if (first) {
      const i = cards.length;
      card.addEventListener('mouseenter', () => { if (!busy) choose(i); });
      card.addEventListener('click', () => renderCreate(p));
      cards.push(card);
    }
  }

  play.addEventListener('click', go);
  hint.append(el('kbd', {}, '←'), ' ', el('kbd', {}, '→'), ' ', t('characters.select.toChoose'), ' ', el('kbd', {}, 'Enter'), ' ', t('characters.select.toPlay'));

  stage.show(el('div', { class: 'select' },
    el('div', { class: 'wordmark' },
      el('h1', {}, 'Spell-Box'),
      el('p', {}, t(p.characters.length ? 'characters.select.welcomeBack' : 'characters.select.welcomeNew')),
      ornament()),
    el('div', { class: 'cards', role: 'listbox' }, ...cards),
    el('div', { class: 'select-actions' }, play, err, hint),
  ), (e) => {
    if (busy && e.key !== 'Escape') return;
    if (e.key === 'ArrowRight') choose(active + 1);
    else if (e.key === 'ArrowLeft') choose(active - 1);
    else if (e.key === 'Home') choose(0);
    else if (e.key === 'End') choose(cards.length - 1);
    else if (e.key === 'Enter') go();
    else if (e.key === 'Delete') (cards[active] as any)?.arm?.();
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= cards.length) choose(Number(e.key) - 1);
    else return;
    e.preventDefault();
  });
  // Straight back to whoever was played last on this computer (or the one just made).
  const want = prefer ?? memory.get('last');
  const at = want ? p.characters.findIndex((c) => c.citizenId === want) : -1;
  choose(at >= 0 ? at : 0);
}

/* ---------------- where do you want to wake up? ---------------- */

interface SpawnOption { id: string; label: string; icon: string; detail: string; house?: string }

on('spawns', ({ citizenId, options }: { citizenId: string; options: SpawnOption[] }) => {
  busy = false;
  if (Array.isArray(options) && options.length) renderSpawns(citizenId, options);
});

function renderSpawns(citizenId: string, options: SpawnOption[]) {
  clearScreenTimers();
  const who = lastCharacters?.characters.find((c) => c.citizenId === citizenId);
  let active = 0;
  const tiles: HTMLElement[] = [];
  const wake = el('button', { class: 'btn btn-gold' }, t('characters.spawn.wake')) as HTMLButtonElement;
  const back = el('button', { class: 'btn btn-ghost', type: 'button' }, t('characters.spawn.back')) as HTMLButtonElement;
  const err = el('div', { class: 'error', role: 'alert' });
  const row = el('div', { class: 'spawn-row', role: 'radiogroup' });

  const choose = (i: number, focus = true) => {
    active = Math.max(0, Math.min(tiles.length - 1, i));
    tiles.forEach((tile, j) => { tile.classList.toggle('active', j === active); tile.setAttribute('aria-checked', String(j === active)); });
    if (focus) tiles[active]?.focus({ preventScroll: true });
  };
  const go = () => {
    if (busy) return;
    const o = options[active];
    if (!o) return;
    busy = true; working(wake, true); back.disabled = true; err.textContent = '';
    row.classList.add('locked');
    memory.set(`spawn:${citizenId}`, o.id);
    send('chooseSpawn', { citizenId, id: o.id });
  };
  const leave = () => { if (!busy && lastCharacters) renderSelect(lastCharacters, citizenId); };

  options.forEach((o, i) => {
    const art = o.house ? crest(o.house) : el('span', { class: 'spawn-glyph' }, glyph(hasGlyph(o.icon) ? o.icon : 'pin', '', true));
    const tile = el('div', { class: 'spawn focusable', tabindex: '0', role: 'radio', 'data-house': o.house ?? '' },
      el('div', { class: 'spawn-art' }, art),
      el('div', { class: 'spawn-name' }, o.label),
      o.detail ? el('div', { class: 'spawn-detail' }, o.detail) : null,
      i < 9 ? el('kbd', { class: 'spawn-key', 'aria-hidden': 'true' }, String(i + 1)) : null);
    if (o.id === 'last') tile.append(el('span', { class: 'spawn-tag sb-ribbon' }, t('characters.spawn.lastTag')));
    tile.style.animationDelay = `${i * 70}ms`;
    tile.addEventListener('mouseenter', () => { if (!busy) choose(i); });
    tile.addEventListener('click', () => { if (busy) return; if (active === i) go(); else choose(i); });
    tile.addEventListener('dblclick', go);
    tiles.push(tile);
  });
  row.append(...tiles);

  wake.addEventListener('click', go);
  back.addEventListener('click', leave);
  const hint = el('div', { class: 'hint' }, el('kbd', {}, '←'), ' ', el('kbd', {}, '→'), ' ', t('characters.select.toChoose'), ' ', el('kbd', {}, 'Enter'), ' ', t('characters.spawn.toWake'), ' ', el('kbd', {}, 'Esc'), ' ', t('characters.spawn.toGoBack'));

  stage.show(el('div', { class: 'select spawns' },
    el('div', { class: 'wordmark' },
      el('h2', { class: 'spawn-title' }, t('characters.spawn.title')),
      el('p', {}, who ? t('characters.spawn.lede', { name: who.name }) : t('characters.spawn.ledeAnon')),
      ornament()),
    row,
    el('div', { class: 'select-actions' }, el('div', { class: 'spawn-buttons' }, back, wake), err, hint),
  ), (e) => {
    if (busy) return;
    if (e.key === 'ArrowRight') choose(active + 1);
    else if (e.key === 'ArrowLeft') choose(active - 1);
    else if (e.key === 'Home') choose(0);
    else if (e.key === 'End') choose(tiles.length - 1);
    else if (e.key === 'Enter') go();
    else if (e.key === 'Escape' || e.key === 'Backspace') leave();
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= tiles.length) choose(Number(e.key) - 1);
    else return;
    e.preventDefault();
  });
  // Where this character woke up last time, if it's still on offer; otherwise the first choice.
  const was = memory.get(`spawn:${citizenId}`);
  const at = was ? options.findIndex((o) => o.id === was) : -1;
  choose(at >= 0 ? at : 0);
}

/** The creator on show, for the Sorting Hat's replies. */
let hat: { paper(r: any): void; verdict(r: any): void } | null = null;
on('sortingQuiz', (r) => hat?.paper(r));
on('sortingVerdict', (r) => hat?.verdict(r));

function renderCreate(p: CharactersPayload) {
  clearScreenTimers();
  const state = { firstName: '', lastName: '', gender: 'female', birthdate: '1879-09-01', mature: false, house: undefined as string | undefined, npcLook: '' };
  /** Game characters the owner lets anyone be played as. Usually none, and then nothing is drawn. */
  const npcLooks = p.npcLooks ?? [];
  const npcChoice = () => {
    const row = el('div', { class: 'toggle npc-looks' });
    for (const [id, label] of [['', t('characters.create.ownLook')], ...npcLooks.map((l) => [l.id, l.label])] as [string, string][]) {
      const b = el('button', { type: 'button', class: state.npcLook === id ? 'on' : '' }, label);
      b.onclick = () => {
        state.npcLook = id;
        row.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        send('npcPreview', { id });
      };
      row.append(b);
    }
    return el('div', { class: 'npc-choice' }, el('span', {}, t('characters.create.playAs')), row);
  };
  const steps = [t('characters.create.stepWho'), t('characters.create.stepLook'), t(p.sorting === 'choice' ? 'characters.create.stepHouse' : 'characters.create.stepSorting'), t('characters.create.stepLetter')];
  const LOOK = 1;
  const HOUSE = 2;
  const LETTER = 3;
  let step = 0;
  /** The Hat's questions (sorting: quiz): where they are in them, and what they've answered. */
  const quiz = { paper: null as SortingPaper | null, at: 0, answers: {} as Record<string, number>, waiting: false };
  /** Keys for the step on show, on top of Enter and Escape. */
  let stepKey: ((e: KeyboardEvent) => boolean) | null = null;

  const stepper = el('div', { class: 'steps' });
  const body = el('div');
  const err = el('div', { class: 'error' });
  const back = el('button', { class: 'btn btn-ghost', type: 'button' });
  const next = el('button', { class: 'btn btn-gold', type: 'button' });

  const validName = (n: string) => /^[\p{L}][\p{L}' -]{1,19}$/u.test(n.trim());
  /** "  ada  " -> "Ada": spaces squeezed and a capital to start, the rest left as typed (McGonagall). */
  const tidyName = (n: string) => n.trim().replace(/\s+/g, ' ').replace(/^\p{Ll}/u, (c) => c.toUpperCase());

  /* ---- the Sorting Hat's questions ---- */
  const hatNote = (text: string, cls = '') => el('div', { class: `sorting-note${cls ? ` ${cls}` : ''}` }, el('span', { class: 'hat' }, glyph('sorting', '', true)), text);
  const drawQuiz = () => {
    if (step !== HOUSE) return;
    stepKey = null;
    const sorted = !!state.house;
    // Continue only once the Hat has spoken. Until then the answers move things along.
    next.style.visibility = sorted ? 'visible' : 'hidden';
    if (sorted) {
      const again = el('button', { class: 'quiz-again', type: 'button' }, t('characters.create.quizAgain'));
      again.onclick = () => { state.house = undefined; askHat(); };
      body.replaceChildren(el('div', { class: 'step' }, el('div', { class: 'quiz-verdict', 'data-house': state.house! },
        el('small', {}, t('characters.create.quizVerdict')),
        crest(state.house),
        el('b', {}, houseName(state.house!)),
        el('i', {}, t(`characters.house.${state.house}.traits`)),
        again)));
      return;
    }
    if (quiz.waiting || !quiz.paper) {
      body.replaceChildren(el('div', { class: 'step' }, hatNote(t(quiz.paper ? 'characters.create.quizThinking' : 'characters.create.quizIntro'), quiz.paper ? 'thinking' : '')));
      return;
    }
    const total = quiz.paper.questions.length;
    const q = quiz.paper.questions[quiz.at]!;
    const pick = (id: number) => {
      quiz.answers[q.id] = id;
      if (quiz.at < total - 1) { quiz.at++; drawQuiz(); return; }
      // Last one: off to the Hat. It takes a moment over it, as it should.
      quiz.waiting = true; err.textContent = '';
      thinkingSince = Date.now();
      send('sortingAnswers', { answers: quiz.answers });
      drawQuiz();
    };
    const list = el('div', { class: 'quiz-answers', role: 'radiogroup', 'aria-label': q.text });
    q.answers.forEach((a, i) => {
      const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(quiz.answers[q.id] === a.id), class: `quiz-answer${quiz.answers[q.id] === a.id ? ' on' : ''}` },
        el('kbd', {}, String(i + 1)), el('span', {}, a.text));
      b.onclick = () => pick(a.id);
      list.append(b);
    });
    body.replaceChildren(el('div', { class: 'step quiz' },
      state.mature && el('p', { class: 'quiz-note' }, t('characters.create.leftYearsAgo')),
      el('div', { class: 'quiz-progress' },
        el('span', {}, t('characters.create.quizProgress', { n: quiz.at + 1, total })),
        el('div', { class: 'quiz-pips' }, ...quiz.paper.questions.map((_, i) => el('i', { class: i < quiz.at ? 'done' : i === quiz.at ? 'on' : '' })))),
      el('h3', { class: 'quiz-question' }, q.text),
      list));
    stepKey = (e) => {
      // A held number key is swallowed here too, so it never falls through to anything else.
      if (e.repeat && /^[1-9]$/.test(e.key)) return true;
      const at = answerForKey(e, q.answers.length);
      if (at === null) return false;
      pick(q.answers[at]!.id);
      return true;
    };
  };
  let thinkingSince = 0;
  const askHat = () => {
    quiz.paper = null; quiz.at = 0; quiz.answers = {}; quiz.waiting = false;
    send('sortingQuiz');
    drawQuiz();
  };
  const onPaper = (r: SortingPaper | { ok: false; reason?: string }) => {
    if (!card.isConnected) return;
    if (!('questions' in r) || !r.questions.length) { err.textContent = ('reason' in r && r.reason) || t('characters.create.quizFailed'); return; }
    quiz.paper = r; quiz.at = 0; quiz.answers = {}; quiz.waiting = false;
    drawQuiz();
  };
  const onVerdict = (r: { ok: boolean; house?: string; reason?: string }) => {
    if (!card.isConnected || !quiz.waiting) return;
    const settle = () => {
      quiz.waiting = false;
      if (r.ok && r.house) state.house = r.house;
      else { err.textContent = r.reason || t('characters.create.quizFailed'); quiz.at = Math.max(0, (quiz.paper?.questions.length ?? 1) - 1); }
      drawQuiz();
    };
    // However quick the server is, the Hat gets its moment.
    screenTimers.push(window.setTimeout(settle, Math.max(0, 1800 - (Date.now() - thinkingSince))));
  };
  hat = { paper: onPaper, verdict: onVerdict };

  const render = () => {
    err.textContent = '';
    stepKey = null;
    next.style.visibility = 'visible';
    stepper.replaceChildren(...steps.map((s, i) => el('span', { class: i === step ? 'on' : i < step ? 'done' : '' }, el('i', {}, i < step ? glyph('check') : String(i + 1)), s)));
    back.textContent = step === 0 ? (lastCharacters?.characters.length ? t('characters.create.back') : '') : t('characters.create.back');
    back.style.visibility = back.textContent ? 'visible' : 'hidden';
    next.textContent = t(step === LETTER ? 'characters.create.accept' : 'characters.create.continue');
    working(next, false); back.disabled = false;

    if (step === LOOK) {
      const figure = state.gender === 'female' ? 'female' : 'male';
      glassActions.append(back, next);
      if (!glass) {
        glass = lookingGlass({
          body: figure,
          header: el('div', { class: 'lg-header' },
            el('h2', {}, t('characters.create.lookTitle')),
            el('p', { class: 'lede' }, t('characters.create.lookLede', { name: state.firstName.trim() })),
            npcLooks.length ? npcChoice() : null,
            stepper),
          actions: glassActions,
          error: err,
        });
        lastBody = figure;
      } else {
        glass.element.querySelector('.lg-header')?.append(stepper);
        glass.element.querySelector('.lg-panel')?.append(err, glassActions);
        const lede = glass.element.querySelector('.lg-header .lede');
        if (lede) lede.textContent = t('characters.create.lookLede', { name: state.firstName.trim() });
        if (figure !== lastBody) { glass.setBody(figure); lastBody = figure; }
      }
      mount(glass.element);
      return;
    }
    card.querySelector('.create-head')!.after(stepper);
    actions.append(back, next);
    stepper.after(body, err, actions);
    mount(card);

    if (step === 0) {
      const first = el('input', { class: 'input', maxlength: '20', placeholder: t('characters.create.firstPlaceholder'), autofocus: '' });
      const last = el('input', { class: 'input', maxlength: '20', placeholder: t('characters.create.lastPlaceholder') });
      const birth = el('input', { class: 'input', type: 'date', min: '1840-01-01', max: '1885-12-31' });
      first.value = state.firstName; last.value = state.lastName; birth.value = state.birthdate;
      first.oninput = () => { state.firstName = first.value; };
      last.oninput = () => { state.lastName = last.value; };
      birth.oninput = () => { state.birthdate = birth.value; };
      const toggle = el('div', { class: 'toggle' });
      for (const [v, label] of [['female', t('characters.create.witch')], ['male', t('characters.create.wizard')]] as const) {
        const b = el('button', { type: 'button', class: state.gender === v ? 'on' : '' }, label);
        b.onclick = () => { state.gender = v; toggle.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); };
        toggle.append(b);
      }
      const mature = el('input', { type: 'checkbox' });
      mature.checked = state.mature;
      mature.onchange = () => { state.mature = mature.checked; };
      body.replaceChildren(el('div', { class: 'step' },
        el('div', { class: 'row2' }, el('label', { class: 'field' }, el('span', {}, t('characters.create.firstName')), first), el('label', { class: 'field' }, el('span', {}, t('characters.create.lastName')), last)),
        el('div', { class: 'row2' }, el('div', { class: 'field' }, el('span', {}, t('characters.create.iAm')), toggle), el('label', { class: 'field' }, el('span', {}, t('characters.create.birthdate')), birth)),
        p.allowMatureStudents && el('label', { class: 'checkline' }, mature, t('characters.create.mature')),
      ));
      first.focus();
    } else if (step === HOUSE) {
      // Graduates get a line about their schooldays above the houses (or instead of the Sorting).
      const note = state.mature
        ? el('div', { class: 'sorting-note' }, el('span', { class: 'hat' }, glyph('mortarboard', '', true)),
          t('characters.create.leftYearsAgo'), ' ', el('br'), t(p.sorting === 'choice' ? 'characters.create.whichHouse' : 'characters.create.houseOnRecord'))
        : null;
      if (p.sorting === 'quiz') {
        if (state.house || quiz.paper) drawQuiz(); else askHat();
      } else if (p.sorting === 'choice') {
        const row = el('div', { class: 'houses', role: 'radiogroup' });
        const pennants: HTMLButtonElement[] = [];
        const pickHouse = (b: HTMLButtonElement, name: string) => {
          state.house = name; err.textContent = '';
          pennants.forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
        };
        for (const h of HOUSES) {
          const b = el('button', { type: 'button', role: 'radio', 'aria-checked': String(state.house === h.name), class: `pennant${state.house === h.name ? ' on' : ''}`, 'data-house': h.name }, crest(h.name), el('b', {}, houseName(h.name)), el('small', {}, t(`characters.house.${h.name}.traits`))) as HTMLButtonElement;
          b.onclick = () => pickHouse(b, h.name);
          // Picking twice is "yes, that one": straight on to the letter.
          b.ondblclick = () => { pickHouse(b, h.name); next.click(); };
          pennants.push(b);
          row.append(b);
        }
        body.replaceChildren(el('div', { class: 'step' }, note, row));
      } else if (state.mature) {
        body.replaceChildren(el('div', { class: 'step' }, note));
      } else {
        body.replaceChildren(el('div', { class: 'step' }, el('div', { class: 'sorting-note' }, el('span', { class: 'hat' }, glyph('sorting', '', true)),
          t(p.sorting === 'random' ? 'characters.create.sortRandom' : p.sorting === 'staff' ? 'characters.create.sortStaff' : p.sorting === 'arrival' ? 'characters.create.sortArrival' : 'characters.create.sortNone'))));
      }
    } else {
      const name = `${state.firstName.trim()} ${state.lastName.trim()}`;
      body.replaceChildren(el('div', { class: 'step' }, el('div', { class: 'letter' },
        el('div', { class: 'head' }, t(state.mature ? 'characters.letter.ministry' : 'characters.letter.hogwarts')),
        t('characters.letter.dear', { name }), el('br'), el('br'),
        state.mature
          ? t('characters.letter.mature')
          : state.house ? t('characters.letter.studentHouse', { house: houseName(state.house) }) : t('characters.letter.student'),
        el('br'), el('br'), el('i', {}, t('characters.letter.signed')),
        el('div', { class: 'seal' }, state.mature ? 'M' : 'H'))));
    }
  };

  back.onclick = () => {
    if (step === 0) { dropGlass(true); renderSelect(p); return; }
    // Mid-questions, Back is the question before.
    if (step === HOUSE && p.sorting === 'quiz' && !state.house && quiz.paper && !quiz.waiting && quiz.at > 0) { quiz.at--; drawQuiz(); return; }
    if (step === HOUSE && quiz.waiting) return;
    step--; render();
  };
  next.onclick = () => {
    if (step === 0) {
      state.firstName = tidyName(state.firstName); state.lastName = tidyName(state.lastName);
      if (!validName(state.firstName) || !validName(state.lastName)) { err.textContent = t('characters.create.badName'); return; }
    }
    if (step === HOUSE && p.sorting === 'choice' && !state.house) { err.textContent = t('characters.create.chooseHouse'); return; }
    if (step === HOUSE && p.sorting === 'quiz' && !state.house) { err.textContent = t('characters.create.quizFinish'); return; }
    if (step < LETTER) { step++; render(); return; }
    if (busy) return;
    busy = true; working(next, true); back.disabled = true;
    justMade = p.characters.map((c) => c.citizenId);
    send('createCharacter', {
      firstName: state.firstName.trim(), lastName: state.lastName.trim(), gender: state.gender,
      birthdate: state.birthdate || undefined, matureStudent: state.mature || undefined, house: state.house,
      npcLook: state.npcLook || undefined,
    });
  };

  let lastBody: 'male' | 'female' = 'female';
  const actions = el('div', { class: 'actions' }, back, next);
  const glassActions = el('div', { class: 'actions' });
  const card = el('div', { class: 'create frame' },
    el('div', { class: 'create-head' },
      el('h2', {}, t('characters.create.title')),
      el('p', { class: 'lede' }, t('characters.create.lede'))),
    stepper, body, err, actions);
  const keys = (e: KeyboardEvent) => {
    if (glass && step === LOOK && glass.key(e)) { e.preventDefault(); return; }
    if (stepKey?.(e)) { e.preventDefault(); return; }
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); next.click(); }
    if (e.key === 'Escape') { e.preventDefault(); if (back.style.visibility !== 'hidden' && !busy) back.click(); }
  };
  const mount = (node: HTMLElement) => {
    screen.classList.toggle('studio', node === glass?.element);
    if (screen.firstElementChild !== node) stage.show(node, keys);
  };
  render();
}

// A new language on the select screen: draw it again. (Mid-creation, the next step picks it up.)
onLanguage(() => {
  if (waitingFor && screen.querySelector('.waiting')) renderWaiting(waitingFor);
  else if (lastCharacters && !glass && screen.querySelector('.select')) renderSelect(lastCharacters);
});

/* ---------------- keys ---------------- */

window.addEventListener('keydown', (e) => stage.key(e));

send('ready');
export {};
