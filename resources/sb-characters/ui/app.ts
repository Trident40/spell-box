/* sb-characters: the character select and creation screens. The client script sends the list in
   with Web.emit('characters'); picks go back through callEvent. */

import { $, crest, createStage, el, glyph, hasGlyph, HOUSES, on, onLanguage, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { lookingGlass, type LookingGlass } from './looking-glass.js';
import { locales } from '../locales/index.js';

useLocales(locales);

const screen = $('#screen');
const stage = createStage(screen, $('#motes') as unknown as HTMLCanvasElement);
on('close', () => stage.hide());

/* ---------------- character select ---------------- */

interface CharacterSummary { citizenId: string; slot: number; name: string; stage: 'student' | 'graduate'; house: string; year: number; job: string }
interface CharactersPayload { characters: CharacterSummary[]; max: number; sorting: 'random' | 'choice' | 'staff' | 'none'; allowMatureStudents: boolean }

let lastCharacters: CharactersPayload | null = null;
let busy = false;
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

on('characters', (p: CharactersPayload) => { lastCharacters = p; busy = false; renderSelect(p); });
on('characterError', ({ message }: { message: string }) => {
  busy = false;
  const err = screen.querySelector('.error');
  if (err) err.textContent = message;
  screen.querySelectorAll('button').forEach((b) => { (b as HTMLButtonElement).disabled = false; });
});

const houseName = (h: string) => t(`characters.house.${h}`);
/** "3rd year, Gryffindor" */
const studentLine = (c: CharacterSummary) => (c.house === 'Unaffiliated'
  ? t('characters.select.awaitingSorting')
  : t('characters.select.student', { year: c.year >= 1 && c.year <= 7 ? t(`characters.ordinal.${c.year}`) : String(c.year), house: houseName(c.house) }));

function renderSelect(p: CharactersPayload) {
  // Back from the creator, or the character was just made (the client keeps that look).
  dropGlass(false);
  let active = 0;
  const cards: HTMLElement[] = [];
  const play = el('button', { class: 'btn btn-gold' }, t('characters.select.enter'));
  const hint = el('div', { class: 'hint' });
  const err = el('div', { class: 'error' });

  const choose = (i: number) => {
    active = Math.max(0, Math.min(cards.length - 1, i));
    cards.forEach((c, j) => c.classList.toggle('active', j === active));
    const c = p.characters[active];
    play.textContent = t(!c ? 'characters.select.begin' : c.stage === 'student' ? 'characters.select.returnToHogwarts' : 'characters.select.continue');
    cards[active]?.focus({ preventScroll: true });
  };
  const go = () => {
    if (busy) return;
    const c = p.characters[active];
    if (!c) { if (p.characters.length < p.max) renderCreate(p); return; }
    busy = true; play.disabled = true; err.textContent = '';
    send('selectCharacter', { citizenId: c.citizenId });
  };

  p.characters.forEach((c, i) => {
    const remove = el('button', { class: 'remove', title: t('characters.select.delete') }, glyph('close'));
    const sub = el('div', { class: 'sub' }, c.stage === 'student' ? studentLine(c) : c.job);
    const card = el('div', { class: 'card focusable', tabindex: '0', 'data-house': c.house },
      remove, crest(c.house),
      el('div', { class: 'meta' }, el('div', { class: 'name' }, c.name), sub, el('span', { class: `tag sb-ribbon${c.stage === 'student' ? '' : ' green'}` }, t(c.stage === 'student' ? 'characters.select.studentTag' : 'characters.select.graduateTag'))));
    card.style.animationDelay = `${i * 80}ms`;
    card.addEventListener('mouseenter', () => choose(i));
    card.addEventListener('click', () => { if (active === i) go(); else choose(i); });
    card.addEventListener('dblclick', go);
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      if (card.classList.contains('confirm')) { send('deleteCharacter', { citizenId: c.citizenId }); return; }
      card.classList.add('confirm');
      sub.textContent = t('characters.select.deleteConfirm');
      setTimeout(() => { card.classList.remove('confirm'); sub.textContent = c.stage === 'student' ? studentLine(c) : c.job; }, 4000);
    });
    cards.push(card);
  });

  for (let s = p.characters.length; s < p.max; s++) {
    const first = s === p.characters.length;
    const card = el('div', { class: `card empty focusable${first ? '' : ' locked'}`, tabindex: first ? '0' : '-1' },
      el('div', { class: 'plus' }, el('b', {}, glyph('plus')), el('span', {}, t('characters.select.new'))));
    card.style.animationDelay = `${s * 80}ms`;
    if (first) {
      const i = cards.length;
      card.addEventListener('mouseenter', () => choose(i));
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
    el('div', { class: 'cards' }, ...cards),
    el('div', { class: 'select-actions' }, play, err, hint),
  ), (e) => {
    if (e.key === 'ArrowRight') choose(active + 1);
    else if (e.key === 'ArrowLeft') choose(active - 1);
    else if (e.key === 'Enter') go();
    else return;
    e.preventDefault();
  });
  choose(0);
}

/* ---------------- where do you want to wake up? ---------------- */

interface SpawnOption { id: string; label: string; icon: string; detail: string; house?: string }

on('spawns', ({ citizenId, options }: { citizenId: string; options: SpawnOption[] }) => {
  busy = false;
  if (Array.isArray(options) && options.length) renderSpawns(citizenId, options);
});

function renderSpawns(citizenId: string, options: SpawnOption[]) {
  const who = lastCharacters?.characters.find((c) => c.citizenId === citizenId);
  let active = 0;
  const tiles: HTMLElement[] = [];
  const wake = el('button', { class: 'btn btn-gold' }, t('characters.spawn.wake'));
  const back = el('button', { class: 'btn btn-ghost', type: 'button' }, t('characters.spawn.back'));
  const err = el('div', { class: 'error' });

  const choose = (i: number) => {
    active = Math.max(0, Math.min(tiles.length - 1, i));
    tiles.forEach((tile, j) => { tile.classList.toggle('active', j === active); tile.setAttribute('aria-checked', String(j === active)); });
    tiles[active]?.focus({ preventScroll: true });
  };
  const go = () => {
    if (busy) return;
    const o = options[active];
    if (!o) return;
    busy = true; wake.disabled = true; back.disabled = true; err.textContent = '';
    send('chooseSpawn', { citizenId, id: o.id });
  };
  const leave = () => { if (!busy && lastCharacters) renderSelect(lastCharacters); };

  options.forEach((o, i) => {
    const art = o.house ? crest(o.house) : el('span', { class: 'spawn-glyph' }, glyph(hasGlyph(o.icon) ? o.icon : 'pin', '', true));
    const tile = el('div', { class: 'spawn focusable', tabindex: '0', role: 'radio', 'data-house': o.house ?? '' },
      el('div', { class: 'spawn-art' }, art),
      el('div', { class: 'spawn-name' }, o.label),
      o.detail ? el('div', { class: 'spawn-detail' }, o.detail) : null);
    if (o.id === 'last') tile.append(el('span', { class: 'spawn-tag sb-ribbon' }, t('characters.spawn.lastTag')));
    tile.style.animationDelay = `${i * 70}ms`;
    tile.addEventListener('mouseenter', () => choose(i));
    tile.addEventListener('click', () => { if (active === i) go(); else choose(i); });
    tile.addEventListener('dblclick', go);
    tiles.push(tile);
  });

  wake.addEventListener('click', go);
  back.addEventListener('click', leave);
  const hint = el('div', { class: 'hint' }, el('kbd', {}, '←'), ' ', el('kbd', {}, '→'), ' ', t('characters.select.toChoose'), ' ', el('kbd', {}, 'Enter'), ' ', t('characters.spawn.toWake'), ' ', el('kbd', {}, 'Esc'), ' ', t('characters.spawn.toGoBack'));

  stage.show(el('div', { class: 'select spawns' },
    el('div', { class: 'wordmark' },
      el('h2', { class: 'spawn-title' }, t('characters.spawn.title')),
      el('p', {}, who ? t('characters.spawn.lede', { name: who.name }) : t('characters.spawn.ledeAnon')),
      ornament()),
    el('div', { class: 'spawn-row', role: 'radiogroup' }, ...tiles),
    el('div', { class: 'select-actions' }, el('div', { class: 'spawn-buttons' }, back, wake), err, hint),
  ), (e) => {
    if (e.key === 'ArrowRight') choose(active + 1);
    else if (e.key === 'ArrowLeft') choose(active - 1);
    else if (e.key === 'Enter') go();
    else if (e.key === 'Escape') leave();
    else return;
    e.preventDefault();
  });
  choose(0);
}

function renderCreate(p: CharactersPayload) {
  const state = { firstName: '', lastName: '', gender: 'female', birthdate: '1879-09-01', mature: false, house: undefined as string | undefined };
  const steps = [t('characters.create.stepWho'), t('characters.create.stepLook'), t(p.sorting === 'choice' ? 'characters.create.stepHouse' : 'characters.create.stepSorting'), t('characters.create.stepLetter')];
  const LOOK = 1;
  const HOUSE = 2;
  const LETTER = 3;
  let step = 0;

  const stepper = el('div', { class: 'steps' });
  const body = el('div');
  const err = el('div', { class: 'error' });
  const back = el('button', { class: 'btn btn-ghost', type: 'button' });
  const next = el('button', { class: 'btn btn-gold', type: 'button' });

  const validName = (n: string) => /^[\p{L}][\p{L}' -]{1,19}$/u.test(n.trim());

  const render = () => {
    err.textContent = '';
    stepper.replaceChildren(...steps.map((s, i) => el('span', { class: i === step ? 'on' : i < step ? 'done' : '' }, el('i', {}, i < step ? glyph('check') : String(i + 1)), s)));
    back.textContent = step === 0 ? (lastCharacters?.characters.length ? t('characters.create.back') : '') : t('characters.create.back');
    back.style.visibility = back.textContent ? 'visible' : 'hidden';
    next.textContent = t(step === LETTER ? 'characters.create.accept' : 'characters.create.continue');
    next.disabled = false;

    if (step === LOOK) {
      const figure = state.gender === 'female' ? 'female' : 'male';
      glassActions.append(back, next);
      if (!glass) {
        glass = lookingGlass({
          body: figure,
          header: el('div', { class: 'lg-header' },
            el('h2', {}, t('characters.create.lookTitle')),
            el('p', { class: 'lede' }, t('characters.create.lookLede', { name: state.firstName.trim() })),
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
      if (state.mature) {
        body.replaceChildren(el('div', { class: 'step' }, el('div', { class: 'sorting-note' }, el('span', { class: 'hat' }, glyph('mortarboard', '', true)),
          t('characters.create.leftYearsAgo'), ' ', el('br'), t(p.sorting === 'choice' ? 'characters.create.whichHouse' : 'characters.create.houseOnRecord'))));
      }
      if (p.sorting === 'choice') {
        const row = el('div', { class: 'houses' });
        for (const h of HOUSES) {
          const b = el('button', { type: 'button', class: `pennant${state.house === h.name ? ' on' : ''}`, 'data-house': h.name }, crest(h.name), el('b', {}, houseName(h.name)), el('small', {}, t(`characters.house.${h.name}.traits`)));
          b.onclick = () => { state.house = h.name; row.querySelectorAll('.pennant').forEach((x) => x.classList.toggle('on', x === b)); };
          row.append(b);
        }
        body.replaceChildren(el('div', { class: 'step' }, row));
      } else if (!state.mature) {
        body.replaceChildren(el('div', { class: 'step' }, el('div', { class: 'sorting-note' }, el('span', { class: 'hat' }, glyph('sorting', '', true)),
          t(p.sorting === 'random' ? 'characters.create.sortRandom' : p.sorting === 'staff' ? 'characters.create.sortStaff' : 'characters.create.sortNone'))));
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
    step--; render();
  };
  next.onclick = () => {
    if (step === 0) {
      if (!validName(state.firstName) || !validName(state.lastName)) { err.textContent = t('characters.create.badName'); return; }
    }
    if (step === HOUSE && p.sorting === 'choice' && !state.house) { err.textContent = t('characters.create.chooseHouse'); return; }
    if (step < LETTER) { step++; render(); return; }
    if (busy) return;
    busy = true; next.disabled = true;
    send('createCharacter', {
      firstName: state.firstName.trim(), lastName: state.lastName.trim(), gender: state.gender,
      birthdate: state.birthdate || undefined, matureStudent: state.mature || undefined, house: state.house,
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
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); next.click(); }
    if (e.key === 'Escape') { e.preventDefault(); back.click(); }
  };
  const mount = (node: HTMLElement) => {
    screen.classList.toggle('studio', node === glass?.element);
    if (screen.firstElementChild !== node) stage.show(node, keys);
  };
  render();
}

// A new language on the select screen: draw it again. (Mid-creation, the next step picks it up.)
onLanguage(() => { if (lastCharacters && !glass && screen.querySelector('.select')) renderSelect(lastCharacters); });

/* ---------------- keys ---------------- */

window.addEventListener('keydown', (e) => stage.key(e));

send('ready');
export {};
