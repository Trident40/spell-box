/* sb-spells: the spellbook. Chapters down the side (one per subject that teaches spells, plus the
   ones picked up elsewhere), the open page on the right: every spell of the chapter, the ones you
   know inked in, the rest still faint with the lesson that teaches them.
   The client script sends 'open' and 'update' with a view and 'close'. The page only sends 'close'.
   Nothing is decided here: the server says what is known. */

import { $, el, glyph, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Line { spell: string; known: boolean; lesson?: string; year?: number; state: 'known' | 'open' | 'later' | 'notEnrolled' | 'missed' }
interface Chapter { id: string; label: string; spells: Line[] }
interface View {
  me: { name: string; student: boolean; year: number; house: string };
  lock: boolean;
  known: number;
  total: number;
  chapters: Chapter[];
}
type Filter = 'all' | 'known' | 'locked';

const root = $('#book');
let v: View | null = null;
/** The chapter that's open: a chapter id, or 'all'. */
let chapter = 'all';
let filter: Filter = 'all';
let search = '';

const FILTERS: Filter[] = ['all', 'known', 'locked'];
/** Our own pictures for the chapters we ship; anything else gets the wand. */
const CHAPTER_GLYPH: Record<string, string> = {
  all: 'book', charms: 'wand', defence: 'shield', transfiguration: 'twinkle', potions: 'potion', herbology: 'ingredient', history_of_magic: 'scroll',
  astronomy: 'moon', flying: 'broom', care_of_magical_creatures: 'paw', divination: 'eye', arithmancy: 'hash', elsewhere: 'star',
};
const chapterGlyph = (id: string) => CHAPTER_GLYPH[id] ?? 'wand';

/** Spells are stored under the game's names ("WingardiumLeviosa"): written out, they read as two words. */
const pretty = (spell: string) => spell.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');

const matches = (l: Line) => {
  if (filter === 'known' && !l.known) return false;
  if (filter === 'locked' && l.known) return false;
  const q = search.trim().toLowerCase();
  return !q || l.spell.toLowerCase().includes(q) || pretty(l.spell).toLowerCase().includes(q) || (l.lesson ?? '').toLowerCase().includes(q);
};

/* ---------------- one spell ---------------- */

/** A wax seal with the spell's first letter pressed in: ours, and different for every spell without any artwork. */
const sigil = (l: Line) => el('span', { class: `sigil${l.known ? '' : ' faint'}` }, l.known ? (l.spell[0] ?? '?').toUpperCase() : glyph('lock'));

function status(l: Line): HTMLElement {
  if (l.state === 'known') return el('span', { class: 'st known' }, glyph('check'), t('spells.book.state.known'));
  if (l.state === 'open') return el('span', { class: 'st open' }, glyph('bell'), t('spells.book.state.open'));
  if (l.state === 'later') return el('span', { class: 'st' }, glyph('hourglass'), t('spells.book.state.later', { year: l.year ?? 0 }));
  if (l.state === 'notEnrolled') return el('span', { class: 'st' }, glyph('lock'), t('spells.book.state.notEnrolled'));
  return el('span', { class: 'st' }, glyph('tower'), t('spells.book.state.missed'));
}

const entry = (l: Line, subject: string | null) => el('article', { class: `spell ${l.state}` },
  sigil(l),
  el('div', { class: 'what' },
    el('h4', {}, pretty(l.spell)),
    l.lesson ? el('p', { class: 'lesson' }, subject ? `${l.lesson} · ${subject}` : l.lesson) : null,
    status(l)));

/* ---------------- the page ---------------- */

const heading = (text: string, count: string | null) => el('div', { class: 'rule' }, el('span', {}, text), count ? el('i', {}, count) : null);
const tally = (spells: Line[]) => `${spells.filter((s) => s.known).length} / ${spells.length}`;

function page(view: View): HTMLElement[] {
  const out: Kid[] = [];
  if (chapter === 'all') {
    for (const c of view.chapters) {
      const shown = c.spells.filter(matches);
      if (!shown.length) continue;
      out.push(heading(c.label, tally(c.spells)), el('div', { class: 'spells' }, ...shown.map((l) => entry(l, null))));
    }
  } else {
    const c = view.chapters.find((x) => x.id === chapter);
    const shown = (c?.spells ?? []).filter(matches);
    // By school year, in the order the lessons come. Spells no lesson teaches have no year.
    const years = [...new Set(shown.map((l) => l.year ?? 0))].sort((a, b) => a - b);
    for (const y of years) {
      const group = shown.filter((l) => (l.year ?? 0) === y);
      if (y > 0) out.push(heading(t('spells.book.year', { year: y }), null));
      out.push(el('div', { class: 'spells' }, ...group.map((l) => entry(l, null))));
    }
  }
  if (!out.length) {
    const none = !view.total ? 'spells.book.emptyBook' : search.trim() ? 'spells.book.emptySearch' : filter === 'known' ? 'spells.book.emptyKnown' : 'spells.book.emptyLocked';
    out.push(el('div', { class: 'empty' }, glyph(filter === 'locked' && !search.trim() && view.total ? 'star' : 'book', '', true), el('p', {}, t(none))));
  }
  return out.filter(Boolean) as HTMLElement[];
}

/* ---------------- the whole book ---------------- */

/** Chapters as the index lists them: all spells first. */
const index = (view: View) => [{ id: 'all', label: t('spells.book.all'), spells: view.chapters.flatMap((c) => c.spells) }, ...view.chapters];

function drawPage() {
  if (!v) return;
  const leaf = root.querySelector('.leaf');
  if (!leaf) return;
  const c = index(v).find((x) => x.id === chapter);
  leaf.replaceChildren(
    el('div', { class: 'leafhead' },
      el('h3', {}, c?.label ?? ''),
      el('span', { class: 'tally' }, c ? tally(c.spells) : '')),
    el('div', { class: 'scroll' }, ...page(v)));
}

function render() {
  if (!v) return;
  const view = v;
  const list = index(view);
  if (!list.some((c) => c.id === chapter)) chapter = 'all';

  const close = el('button', { class: 'x', type: 'button', title: t('spells.book.close') }, glyph('close'));
  close.onclick = closeScreen;

  const box = el('input', { class: 'input', type: 'text', spellcheck: 'false', maxlength: '40', placeholder: t('spells.book.search') });
  box.value = search;
  // Typing redraws the page only: the box keeps its caret and nothing else moves.
  box.oninput = () => { search = box.value; drawPage(); };

  const chips = el('div', { class: 'chips' }, ...FILTERS.map((f) => {
    const b = el('button', { class: `chip${f === filter ? ' on' : ''}`, type: 'button' }, t(`spells.book.filter.${f}`));
    b.onclick = () => setFilter(f);
    return b;
  }));

  const nav = el('nav', { class: 'chapters' }, ...list.map((c) => {
    const knownHere = c.spells.filter((s) => s.known).length;
    const b = el('button', { class: `chapter${c.id === chapter ? ' on' : ''}`, type: 'button', 'data-id': c.id },
      glyph(chapterGlyph(c.id)),
      el('span', { class: 'cname' }, c.label),
      el('span', { class: 'ccount' }, `${knownHere}/${c.spells.length}`),
      el('span', { class: 'bar' }, el('i', { style: `width:${c.spells.length ? Math.round((knownHere / c.spells.length) * 100) : 0}%` })));
    b.onclick = () => go(c.id);
    return b;
  }));

  const card = el('div', { class: 'grimoire frame', 'data-house': view.me.house },
    el('header', {},
      el('div', { class: 'crest' }, glyph('book', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, t('spells.book.title')),
        el('div', { class: 'sub' },
          el('i', {}, view.me.name),
          el('span', { class: 'sb-ribbon' }, t('spells.book.count', { known: view.known, total: view.total })),
          view.lock ? null : el('span', { class: 'sb-ribbon dim' }, t('spells.book.unlocked')))),
      el('div', { class: 'find' }, glyph('search'), box),
      close),
    ornament(),
    el('div', { class: 'body' },
      el('aside', {}, nav, chips),
      el('section', { class: 'leaf' })),
    el('footer', {},
      el('span', {}, el('kbd', {}, '↑'), el('kbd', {}, '↓'), t('spells.book.keys.chapters')),
      el('span', {}, el('kbd', {}, '←'), el('kbd', {}, '→'), t('spells.book.keys.filter')),
      el('span', {}, el('kbd', {}, 'A–Z'), t('spells.book.keys.search')),
      el('span', {}, el('kbd', {}, 'Esc'), t('spells.book.keys.close'))));
  root.replaceChildren(el('div', { class: 'veil' }), card);
  drawPage();
}

function go(id: string) {
  if (chapter === id) return;
  chapter = id;
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('.chapter'))) b.classList.toggle('on', b.dataset.id === id);
  root.querySelector<HTMLElement>('.chapter.on')?.scrollIntoView({ block: 'nearest' });
  drawPage();
}

function setFilter(f: Filter) {
  if (filter === f) return;
  filter = f;
  Array.from(root.querySelectorAll('.chip')).forEach((b, i) => b.classList.toggle('on', FILTERS[i] === f));
  drawPage();
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden) { search = ''; filter = 'all'; chapter = 'all'; }
  v = data;
  root.hidden = false;
  root.classList.remove('leaving');
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => {
  // A spell was learned or forgotten while the book is open: keep the chapter, the filter and the search.
  v = data;
  if (root.hidden) return;
  if (document.activeElement?.tagName === 'INPUT') { drawPage(); return; }
  render();
});
on('close', () => { root.hidden = true; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || !v) return;
  const box = root.querySelector<HTMLInputElement>('.find input');
  const typing = document.activeElement === box;
  if (e.key === 'Escape') {
    e.preventDefault();
    // First Esc empties the search, the next one shuts the book.
    if (search) { search = ''; if (box) { box.value = ''; box.blur(); } drawPage(); return; }
    closeScreen();
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const ids = index(v).map((c) => c.id);
    const at = Math.max(0, ids.indexOf(chapter));
    go(ids[(at + (e.key === 'ArrowDown' ? 1 : ids.length - 1)) % ids.length]!);
    return;
  }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(typing && search)) {
    e.preventDefault();
    const at = FILTERS.indexOf(filter);
    setFilter(FILTERS[(at + (e.key === 'ArrowRight' ? 1 : FILTERS.length - 1)) % FILTERS.length]!);
    return;
  }
  // Any letter starts a search, wherever the focus is.
  if (!typing && box && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && /\S/.test(e.key)) box.focus();
});

send('ready');
export {};
