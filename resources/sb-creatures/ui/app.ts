/* sb-creatures: the key game. A ring closes around a key; press that key before it shuts. Enough
   right and the creature settles, too many wrong and it has had enough of you.
   The client script sends 'start' with a run and 'stop'. The page sends 'done' with every key press
   (or quit). The rules live in shared/run.ts and the server marks the run again from the presses. */

import { $, createMotes, el, glyph, on, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import { astrolabe } from './engraving.js';
import { LEAD_MS, score, type Press, type Run, type Score } from '../shared/run.js';

useLocales(locales);

interface KeyCap { key: string; label: string }
interface Game extends Run { id: string; title: string; species: string; keys: KeyCap[] }

const root = $('#game');

/** How long the ending stays up before the result goes back. */
const ENDING_MS = 1300;

let game: Game | null = null;
let presses: Press[] = [];
let began = 0;
let frame = 0;
let ending = 0;
/** What is on screen, so a frame only touches what changed. */
let over = false;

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
const motes = createMotes($<HTMLCanvasElement>('#motes'));

function build(g: Game) {
  const face = el('b');
  const dial = el('div', { class: 'dial' }, astrolabe(),
    el('div', { class: 'burst' }),
    ...['right', 'left'].map(side => el('div', { class: 'half ' + side }, el('i'))),
    el('div', { class: 'needle' }, el('i')),
    el('div', { class: 'cap' }, face),
    el('div', { class: 'seal' }, glyph('check', 'positive'), glyph('paw', 'bond', true),
      el('span', { class: 'negative' }, '\u00d7')));
  const pips = g.seq.map(() => el('i'));
  const paws = Array.from({ length: Math.min(5, g.misses + 1) }, () => el('i', {}, glyph('paw')));
  const count = el('span', { class: 'remaining' });
  const trust = el('i');
  const hint = el('p', { class: 'hint' });
  const scoreline = el('div', { class: 'rhythm' });
  const panel = el('main', { class: 'tamer' },
    el('header', {},
      el('div', { class: 'species' }, glyph('paw'), el('span', {}, g.species)),
      el('h1', { class: g.title.length > 36 ? 'long' : '' }, g.title), ornament()),
    dial, scoreline, hint,
    el('div', { class: 'pips' }, ...pips),
    el('footer', {},
      el('section', {}, el('span', {}, t('creatures.game.trust')), el('div', { class: 'meter' }, trust)),
      glyph('heart', 'heart', true),
      el('section', {}, el('span', {}, t('creatures.game.slips')), el('div', { class: 'paws' }, ...paws, count))),
    el('div', { class: 'esc' }, el('kbd', {}, 'Esc'), t('creatures.game.esc')));
  root.replaceChildren(panel);
  const right = dial.querySelector<HTMLElement>('.right i')!;
  const left = dial.querySelector<HTMLElement>('.left i')!;
  const needle = panel.querySelector<HTMLElement>('.needle')!;
  const ready = t('creatures.game.ready');
  const instruction = t('creatures.game.hint');
  let last = -1, streak = 0, bond = 0, phase = '', numeral = 0;

  return (s: Score, at: number) => {
    const n = s.marks.length;
    const state = s.over ? (s.won ? 'won' : 'lost') : at >= s.promptAt ? 'live' : n ? s.marks[n - 1]! : 'ready';
    const changed = last !== n;
    if (changed) {
      for (let i = Math.max(0, last); i < n; i++) {
        const mark = s.marks[i]!;
        pips[i]!.className = mark;
        streak = mark === 'hit' ? streak + 1 : 0;
        bond = Math.max(0, bond + (mark === 'hit' ? 1 : -1));
      }
      last = n;
      if (!s.over) pips[n]!.className = 'current';
      const remaining = g.misses + 1 - s.misses;
      paws.forEach((paw, i) => paw.classList.toggle('gone', i >= remaining));
      if (g.misses >= 5) count.textContent = String(remaining);
      // Cosmetic only: marks and the shared score are the only inputs to this meter.
      hint.classList.toggle('quiet', n >= 2 && !s.over);
      trust.style.transform = 'scaleX(' + (s.over ? Number(s.won) : bond / g.seq.length) + ')';
      scoreline.textContent = streak > 1 && !s.over ? t('creatures.game.streak', { count: streak }) : '';
    }
    if (phase !== state || changed) {
      phase = state;
      panel.dataset.phase = phase;
      if (s.over || !n) hint.textContent = s.over ? t('creatures.game.' + phase) : phase === 'ready' ? ready : instruction;
      if (phase === 'live') face.textContent = g.keys[g.seq[n]!]!.label;
    }
    if (state === 'ready') {
      const digit = Math.ceil(3 * (LEAD_MS - at) / LEAD_MS);
      if (digit !== numeral) face.textContent = String(numeral = digit);
    }
    // Two clipped semicircles empty clockwise without painting an SVG stroke every frame.
    const elapsed = state === 'live' ? (at - s.promptAt) / g.ms : state === 'ready' ? at / LEAD_MS : 0;
    const angle = Math.min(360, elapsed * 360);
    right.style.transform = 'rotate(' + Math.min(180, angle) + 'deg)';
    left.style.transform = 'rotate(' + Math.max(0, angle - 180) + 'deg)';
    needle.style.transform = 'rotate(' + angle + 'deg)';
  };
}

let draw: ReturnType<typeof build> | undefined;
function finish() {
  if (!game || ending) return;
  const g = game;
  over = true;
  ending = window.setTimeout(() => { ending = 0; send('done', { id: g.id, quit: false, presses }); }, ENDING_MS);
}

function tick() {
  frame = 0;
  if (!game || !draw || over) return;
  const at = now();
  const s = score(game, presses, at);
  draw(s, at);
  if (s.over) finish();
  else frame = requestAnimationFrame(tick);
}

function close() {
  if (frame) cancelAnimationFrame(frame);
  if (ending) clearTimeout(ending);
  frame = 0; ending = 0; game = null; presses = []; draw = undefined;
  motes.stop();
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
  over = false;
  draw = build(g);
  motes.start();
  root.hidden = false;
  frame = requestAnimationFrame(tick);
});
on('stop', close);

window.addEventListener('keydown', (e) => {
  if (!game) return;
  e.preventDefault();
  if (over || e.repeat) return;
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

send('ready');
