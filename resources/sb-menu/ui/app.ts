/* sb-menu: the quick menu. Everything this character can open, in sections, with the keys beside
   it. Arrows move, Enter opens, typing filters, Esc closes.
   The client script sends 'open' with a view and 'close'. The page sends 'run' with an entry id and
   'close'. Who may see what was decided on the server before the view got here. */

import { $, el, glyph, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Entry { id: string; label: string; description: string; glyph: string; section: string; confirm: boolean; key: string | null }
interface Section { id: string; label: string; entries: Entry[] }
interface KeyLine { id: string; label: string; key: string; hold: boolean }
interface View {
  me: { name: string; line: string; house: string };
  sections: Section[];
  keys: KeyLine[];
}

const root = $('#hub');
let v: View | null = null;
let query = '';
/** The entry the keyboard is on. */
let sel: string | null = null;
/** An entry that wants a second press, and the timer that lets it go. */
let armed: string | null = null;
let armTimer = 0;

const matches = (e: Entry) => {
  const q = query.trim().toLowerCase();
  return !q || e.label.toLowerCase().includes(q) || e.description.toLowerCase().includes(q);
};
const shown = (): Entry[] => (v ? v.sections.flatMap((s) => s.entries.filter(matches)) : []);
const tiles = () => Array.from(root.querySelectorAll<HTMLElement>('.tile'));

/* ---------------- picking ---------------- */

function mark() {
  for (const b of tiles()) {
    const mine = b.dataset.id === sel;
    b.classList.toggle('on', mine);
    b.classList.toggle('armed', b.dataset.id === armed);
    const about = b.querySelector('.about');
    const entry = shown().find((e) => e.id === b.dataset.id);
    if (about && entry) about.textContent = b.dataset.id === armed ? t('menu.confirm') : entry.description;
  }
}

function select(id: string | null, scroll = true) {
  if (armed && armed !== id) disarm();
  sel = id;
  mark();
  if (scroll) root.querySelector<HTMLElement>('.tile.on')?.scrollIntoView({ block: 'nearest' });
}

function disarm() {
  armed = null;
  clearTimeout(armTimer);
}

function pick(id: string) {
  const entry = shown().find((e) => e.id === id);
  if (!entry) return;
  if (entry.confirm && armed !== id) {
    armed = id;
    clearTimeout(armTimer);
    armTimer = window.setTimeout(() => { armed = null; mark(); }, 3500);
    select(id);
    return;
  }
  disarm();
  // The menu goes at once; the client closes the view and tells the server what was picked.
  root.hidden = true;
  send('run', { id });
}

/** The tile next to the selected one in a direction, by where they sit on screen (sections have rows of different lengths). */
function neighbour(dir: 'up' | 'down'): string | null {
  const all = tiles();
  const from = all.find((b) => b.dataset.id === sel);
  if (!from) return all[0]?.dataset.id ?? null;
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2;
  let best: HTMLElement | null = null;
  let score = Infinity;
  for (const b of all) {
    if (b === from) continue;
    const r = b.getBoundingClientRect();
    const dy = dir === 'down' ? r.top - a.top : a.top - r.top;
    if (dy < 4) continue;
    const s = dy * 3 + Math.abs(r.left + r.width / 2 - ax);
    if (s < score) { score = s; best = b; }
  }
  return best?.dataset.id ?? null;
}

/* ---------------- drawing ---------------- */

function tile(e: Entry, keys: Map<string, KeyLine>): HTMLElement {
  const key = e.key ? keys.get(e.key) : undefined;
  const b = el('button', { class: 'tile', type: 'button', 'data-id': e.id, title: e.label },
    el('span', { class: 'disc' }, glyph(e.glyph)),
    el('span', { class: 'words' }, el('b', {}, e.label), el('small', { class: 'about' }, e.description)),
    key ? el('kbd', {}, key.key) : null);
  b.onclick = () => pick(e.id);
  b.onmousemove = () => { if (sel !== e.id) select(e.id, false); };
  return b;
}

function drawMain() {
  if (!v) return;
  const main = root.querySelector('.main');
  if (!main) return;
  const keys = new Map(v.keys.map((k) => [k.id, k]));
  const out: Kid[] = [];
  for (const s of v.sections) {
    const list = s.entries.filter(matches);
    if (!list.length) continue;
    out.push(el('section', {}, el('h3', {}, s.label), el('div', { class: 'tiles' }, ...list.map((e) => tile(e, keys)))));
  }
  if (!out.length) out.push(el('div', { class: 'empty' }, glyph('search', '', true), el('p', {}, t(v.sections.length ? 'menu.empty' : 'menu.nothing'))));
  main.replaceChildren(...(out.filter(Boolean) as Node[]));
  const list = shown();
  if (!list.some((e) => e.id === sel)) sel = list[0]?.id ?? null;
  mark();
}

function render() {
  if (!v) return;
  const view = v;
  const close = el('button', { class: 'x', type: 'button', title: t('menu.close') }, glyph('close'));
  close.onclick = closeScreen;

  const box = el('input', { class: 'input', type: 'text', spellcheck: 'false', maxlength: '40', placeholder: t('menu.search') });
  box.value = query;
  // Typing redraws the entries only: the box keeps its caret and the card keeps its size.
  box.oninput = () => { query = box.value; disarm(); sel = null; drawMain(); };

  const keys = view.keys.length ? el('aside', { class: 'keys' },
    el('h3', {}, t('menu.keys.title')),
    el('div', { class: 'keylist' }, ...view.keys.map((k) => el('div', { class: 'keyrow' },
      el('span', {}, k.label),
      el('span', { class: 'cap' }, k.hold ? el('i', {}, t('menu.keys.hold')) : null, el('kbd', {}, k.key))))),
    el('p', { class: 'fine' }, t('menu.keys.note'))) : null;

  const card = el('div', { class: `hub frame${keys ? '' : ' nokeys'}`, 'data-house': view.me.house },
    el('header', {},
      el('div', { class: 'crest' }, glyph('lantern', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, t('menu.title')),
        el('div', { class: 'sub' }, el('i', {}, view.me.name), view.me.line ? el('span', { class: 'who' }, view.me.line) : null)),
      el('div', { class: 'find' }, glyph('search'), box),
      close),
    ornament(),
    el('div', { class: 'body' }, el('div', { class: 'main' }), keys),
    el('footer', {},
      el('span', {}, el('kbd', {}, '↑'), el('kbd', {}, '↓'), el('kbd', {}, '←'), el('kbd', {}, '→'), t('menu.hint.move')),
      el('span', {}, el('kbd', {}, 'Enter'), t('menu.hint.open')),
      el('span', {}, el('kbd', {}, 'A–Z'), t('menu.hint.find')),
      el('span', {}, el('kbd', {}, 'Esc'), t('menu.hint.close'))));
  root.replaceChildren(el('div', { class: 'veil' }), card);
  (root.querySelector('.veil') as HTMLElement).onclick = closeScreen;
  drawMain();
  // The card keeps the height it opened with, so filtering never makes it jump.
  if (!query) card.style.height = `${Math.ceil(card.getBoundingClientRect().height)}px`;
}

function closeScreen() {
  disarm();
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 160);
  send('close');
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden) { query = ''; sel = null; disarm(); }
  v = { me: data.me, sections: Array.isArray(data.sections) ? data.sections : [], keys: Array.isArray(data.keys) ? data.keys : [] };
  root.hidden = false;
  root.classList.remove('leaving');
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 400); }
});
on('close', () => { root.hidden = true; disarm(); });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || !v) return;
  const box = root.querySelector<HTMLInputElement>('.find input');
  const typing = document.activeElement === box;
  const list = shown();
  const at = list.findIndex((x) => x.id === sel);
  const step = (n: number) => { if (list.length) select(list[(Math.max(0, at) + n + list.length) % list.length]!.id); };
  switch (e.key) {
    case 'Escape':
      e.preventDefault();
      if (armed) { disarm(); mark(); return; }
      // First Esc empties the filter, the next one closes the menu.
      if (query) { query = ''; if (box) { box.value = ''; box.blur(); } drawMain(); return; }
      closeScreen();
      return;
    case 'Enter':
      e.preventDefault();
      if (sel) pick(sel);
      return;
    case 'ArrowDown': case 'ArrowUp': {
      e.preventDefault();
      const next = neighbour(e.key === 'ArrowDown' ? 'down' : 'up');
      if (next) select(next);
      else if (list.length) select(list[e.key === 'ArrowDown' ? 0 : list.length - 1]!.id); // wrap round
      return;
    }
    case 'ArrowRight': case 'ArrowLeft':
      // In the box with text in it, left and right belong to the caret.
      if (typing && query) return;
      e.preventDefault();
      step(e.key === 'ArrowRight' ? 1 : -1);
      return;
    case 'Tab':
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
      return;
    case 'Home': case 'End':
      if (typing && query) return;
      e.preventDefault();
      if (list.length) select(list[e.key === 'Home' ? 0 : list.length - 1]!.id);
      return;
    default:
      // Any letter starts filtering, wherever the focus is.
      if (!typing && box && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /\S/.test(e.key)) box.focus();
  }
});

send('ready');
export {};
