/* sb-creatures: the key game. A ring closes around a key; press that key before it shuts. Enough
   right and the creature settles, too many wrong and it has had enough of you.
   The client script sends 'start' with a run and 'stop'. The page sends 'done' with every key press
   (or quit). The rules live in shared/run.ts and the server marks the run again from the presses. */

import { $, el, glyph, on, onLanguage, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import { score, type Press, type Run, type Score } from '../shared/run.js';

useLocales(locales);

interface KeyCap { key: string; label: string }
interface Game extends Run { id: string; title: string; species: string; keys: KeyCap[] }

const root = $('#game');
const CIRC = 2 * Math.PI * 92;
/** How long the ending stays up before the result goes back. */
const ENDING_MS = 1300;

let game: Game | null = null;
let presses: Press[] = [];
let began = 0;
let frame = 0;
let ending = 0;
/** What is on screen, so a frame only touches what changed. */
let drawn = { marks: 0, prompt: -2, over: false };

const CODES: Record<string, string> = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', space: 'Space' };
/** Which of the run's keys a key press is, by where the key sits (so W is W on any layout), or -1. */
function keyIndex(e: KeyboardEvent): number {
  if (!game) return -1;
  const byCode = game.keys.findIndex(({ key }) => e.code === (CODES[key] ?? (/^\d$/.test(key) ? 'Digit' + key : 'Key' + key.toUpperCase())));
  if (byCode >= 0) return byCode;
  const typed = e.key === ' ' ? 'space' : e.key.toLowerCase().replace(/^arrow/, '');
  return game.keys.findIndex(({ key }) => key === typed);
}

const now = () => performance.now() - began;
const part = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel);

function build(g: Game) {
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ring.setAttribute('viewBox', '0 0 200 200');
  ring.setAttribute('class', 'ring');
  for (const cls of ['track', 'sweep']) {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', '100'); c.setAttribute('cy', '100'); c.setAttribute('r', '92'); c.setAttribute('class', cls);
    ring.append(c);
  }
  root.replaceChildren(el('div', { class: 'tamer' },
    el('header', {},
      el('span', { class: 'disc' }, glyph('paw')),
      el('div', { class: 'titles' }, el('h2', {}, g.title), g.species ? el('small', {}, g.species) : null)),
    ornament(),
    el('div', { class: 'dial' }, ring, el('div', { class: 'cap' }, el('b', {}, ''))),
    el('div', { class: 'pips' }, ...g.seq.map(() => el('i', {}))),
    el('div', { class: 'slips' }, el('span', {}, t('creatures.game.slips')), el('span', { class: 'paws' }, ...Array.from({ length: g.misses + 1 }, () => el('i', {}, glyph('paw'))))),
    el('p', { class: 'hint' }, t('creatures.game.hint')),
    el('p', { class: 'esc' }, el('kbd', {}, 'Esc'), ' ', t('creatures.game.esc'))));
}

function draw(s: Score, at: number) {
  if (!game) return;
  const cap = part('.cap')!;
  const letter = part('.cap b')!;
  const sweep = part<SVGCircleElement>('.sweep')!;
  const pips = root.querySelectorAll('.pips i');

  // Marks that came in since the last frame: colour the pip, flash the dial.
  for (let i = drawn.marks; i < s.marks.length; i++) {
    const mark = s.marks[i]!;
    pips[i]?.classList.add(mark);
    cap.classList.remove('hit', 'miss');
    void cap.offsetWidth; // restart the animation
    cap.classList.add(mark);
  }
  if (s.marks.length !== drawn.marks) {
    drawn.marks = s.marks.length;
    root.querySelectorAll('.paws i').forEach((paw, i) => paw.classList.toggle('gone', i < s.misses));
  }
  if (s.over) return;

  // Which prompt is up: -1 while waiting (the lead-in, or the breath between two).
  const up = at >= s.promptAt ? s.marks.length : -1;
  if (up !== drawn.prompt) {
    drawn.prompt = up;
    letter.textContent = up >= 0 ? game.keys[game.seq[up]!]?.label ?? '' : s.marks.length ? '' : t('creatures.game.ready');
    cap.classList.toggle('ready', up < 0 && !s.marks.length);
    cap.classList.toggle('live', up >= 0);
    pips.forEach((pip, i) => pip.classList.toggle('now', i === up));
  }
  const left = up >= 0 ? Math.max(0, 1 - (at - s.promptAt) / game.ms) : 1;
  sweep.style.strokeDashoffset = String(CIRC * (1 - left));
  sweep.classList.toggle('late', up >= 0 && left < 0.3);
}

function finish(s: Score) {
  if (!game || ending) return;
  const g = game;
  drawn.over = true;
  const cap = part('.cap')!;
  cap.classList.remove('live', 'ready');
  part('.cap b')!.textContent = '';
  part('.tamer')!.classList.add(s.won ? 'won' : 'lost');
  part('.hint')!.textContent = t(s.won ? 'creatures.game.won' : 'creatures.game.lost');
  part<SVGCircleElement>('.sweep')!.style.strokeDashoffset = s.won ? '0' : String(CIRC);
  ending = window.setTimeout(() => { ending = 0; send('done', { id: g.id, quit: false, presses }); }, ENDING_MS);
}

function tick() {
  frame = 0;
  if (!game || drawn.over) return;
  const at = now();
  const s = score(game, presses, at);
  draw(s, at);
  if (s.over) finish(s);
  else frame = requestAnimationFrame(tick);
}

function close() {
  if (frame) cancelAnimationFrame(frame);
  if (ending) clearTimeout(ending);
  frame = 0; ending = 0; game = null; presses = [];
  root.hidden = true;
  root.replaceChildren();
}

function valid(g: Game): boolean {
  return !!g && typeof g.id === 'string' && Array.isArray(g.seq) && g.seq.length > 0 && Array.isArray(g.keys) && g.keys.length > 1
    && g.seq.every((k) => Number.isInteger(k) && k >= 0 && k < g.keys.length) && g.ms > 0 && g.misses >= 0;
}

on('start', (g: Game) => {
  close();
  if (!valid(g)) { if (g && typeof g.id === 'string') send('done', { id: g.id, quit: true, presses: [] }); return; }
  game = g;
  began = performance.now();
  drawn = { marks: 0, prompt: -2, over: false };
  build(g);
  root.hidden = false;
  frame = requestAnimationFrame(tick);
});
on('stop', close);

window.addEventListener('keydown', (e) => {
  if (!game) return;
  e.preventDefault();
  if (drawn.over || e.repeat) return;
  if (e.key === 'Escape') {
    const id = game.id;
    close();
    send('done', { id, quit: true, presses: [] });
    return;
  }
  const at = now();
  // Only a press on a prompt that is up counts, so only those are kept.
  const s = score(game, presses, at);
  if (s.over || at < s.promptAt || presses.length >= 300) return;
  presses.push({ k: keyIndex(e), t: at });
  if (frame) cancelAnimationFrame(frame);
  tick();
});

onLanguage(() => { /* a run is seconds long: the next one is in the new language */ });

send('ready');
