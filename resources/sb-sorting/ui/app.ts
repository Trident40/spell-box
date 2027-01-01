import { $, COLOURS, HOUSES, crest, el, glyph, on, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);
type Sitting = {
  mode: 'random' | 'choice' | 'quiz';
  ready: boolean;
  supplies: { item: string; label: string; have: number; need: number }[];
};
type Question = { id: string; text: string; answers: { id: number; text: string }[] };
type Reply = { questions?: Question[]; ok?: boolean; reason?: string; house?: string };
const root = $('#ceremony');
const ui = (key: string) => t('sorting.ui.' + key);
const house = (name: string) => t('sorting.house.' + name);
const traits = (name: string) => t('sorting.house.' + name + '.traits');
let sitting: Sitting | undefined;
let questions: Question[] = [];
let index = 0;
let answers: Record<string, number> = {};
let choice = '';
let verdict = '';
let pending = '';
let reason = '';
let beat = 0;
let started = 0;
let shortcuts: HTMLButtonElement[] = [];

function button(label: string, fn: () => void, cls = 'primary') {
  const b = el('button', { type: 'button', class: cls }, label);
  b.onclick = fn;
  return b;
}

function reset() {
  clearTimeout(beat);
  root.hidden = true;
  root.replaceChildren();
  sitting = undefined;
  questions = [];
  shortcuts = [];
  answers = {};
  index = 0;
  choice = verdict = pending = reason = '';
}
function leave() {
  if (!sitting) return;
  reset();
  send('sortingLeave');
}
function ask(action: 'paper' | 'decide', input: object = {}) {
  if (pending) return;
  pending = action;
  reason = '';
  started = performance.now();
  draw();
  send('sorting-' + action, input);
}
function choose(answer: number) {
  answers[questions[index]!.id] = answer;
  if (index + 1 === questions.length) return ask('decide', { answers });
  index++;
  draw();
}

function draw() {
  if (!sitting) return;
  shortcuts = [];
  const content = el('article', { class: 'scroll' });
  const heading = (text: string) => content.append(el('h1', {}, text), ornament());
  const copy = (text: string) => content.append(el('p', {}, text));
  const hat = () => content.append(glyph('sorting', 'hat', true));
  const q = questions[index];
  if (!sitting.ready) {
    heading(ui('supplies'));
    const list = el('ul');
    for (const { label, have, need } of sitting.supplies) {
      list.append(el('li', {}, el('span', {}, label), el('b', {}, t('sorting.ui.amount', { have, need })),
        have >= need ? glyph('check') : el('i')));
    }
    content.append(list);
    copy(ui('return'));
  } else if (pending) {
    hat();
    heading(ui('thinking'));
  } else if (verdict) {
    content.style.setProperty('--ink', COLOURS[verdict]![0]);
    content.classList.add('verdict');
    content.append(crest(verdict));
    heading(house(verdict));
    copy(traits(verdict));
  } else if (sitting.mode === 'choice') {
    heading(ui('choice'));
    const row = el('div', { class: 'houses' });
    for (const { name } of HOUSES) {
      const pennant = button('', () => { choice = name; reason = ''; draw(); }, 'pennant');
      pennant.style.setProperty('--cloth', COLOURS[name]![0]);
      pennant.setAttribute('aria-pressed', String(choice === name));
      pennant.append(crest(name), el('span', {}, house(name)));
      row.append(pennant);
    }
    const confirm = button(ui('confirm'), () => ask('decide', { house: choice }));
    confirm.disabled = !choice;
    content.append(row);
    if (choice) copy(traits(choice));
    content.append(confirm);
  } else if (q) {
    const progress = el('div', { class: 'steps' }, ...questions.map((_, i) =>
      el('i', { class: i < index ? 'past' : i === index ? 'here' : '' })));
    content.append(progress, el('h2', {}, q.text));
    const options = el('div', { class: 'answers' });
    shortcuts = q.answers.map((answer, i) => {
      const b = button(answer.text, () => choose(answer.id), 'answer');
      b.prepend(el('kbd', {}, String(i + 1)));
      b.setAttribute('aria-pressed', String(answers[q.id] === answer.id));
      return b;
    });
    options.append(...shortcuts);
    content.append(options);
    if (index) content.append(button(ui('back'), () => { index--; reason = ''; draw(); }, 'back'));
  } else {
    hat();
    heading(ui('title'));
    copy(ui(sitting.mode));
    const quiz = sitting.mode === 'quiz';
    content.append(button(ui('begin'), () => ask(quiz ? 'paper' : 'decide')));
  }
  if (reason) content.append(el('strong', { role: 'alert' }, reason));
  const close = button(ui('close'), leave, 'close');
  close.prepend(el('kbd', {}, 'Esc'));
  root.replaceChildren(el('main', { class: 'frame' }, content, close));
  root.hidden = false;
  (content.querySelector<HTMLButtonElement>('.primary:enabled, button[aria-pressed="true"]')
    ?? content.querySelector<HTMLButtonElement>('button') ?? close).focus();
}

on('sortingOpen', (data: Sitting) => { reset(); sitting = data; draw(); });
on('sortingClosed', reset);
on('sortingReply', ({ action, result }: { action: string; result?: Reply }) => {
  if (!sitting || !pending || pending !== action) return;
  const accepted = result?.house;
  if (action === 'decide' && result?.ok && accepted && HOUSES.some(h => h.name === accepted)) {
    beat = window.setTimeout(() => {
      verdict = accepted;
      pending = '';
      draw();
    }, Math.max(0, 1050 - (performance.now() - started)));
    return;
  }
  pending = '';
  if (action === 'paper' && result?.questions?.length) questions = result.questions;
  else reason = result?.reason || ui('retry');
  draw();
});

window.addEventListener('keydown', e => {
  if (!sitting) return;
  if (e.key === 'Escape') { e.preventDefault(); leave(); return; }
  if (e.repeat) { e.preventDefault(); return; }
  if (/^[1-6]$/.test(e.key)) shortcuts[Number(e.key) - 1]?.click();
});
send('ready');
