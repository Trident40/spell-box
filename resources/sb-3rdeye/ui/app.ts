/* sb-3rdeye's page: the eye in the middle of the screen and the list of what you can do.
   The client script drives it ("state", "menu"); it answers with "select" and "close". */

import { $, el, glyph, hasGlyph, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import { edgeFocus, pickable, stepFocus, type UiOption } from '../shared/aim.js';

useLocales(locales);

/** An option's icon can be any of Spell-Box's glyphs by name (see ui-kit); anything else is shown as text (an emoji) or loaded as an image. */
const isImage = (icon: string) => /^(fw|https?):\/\//i.test(icon) || /\.(png|svg|jpe?g|webp|gif)$/i.test(icon);

function iconFor(icon: string | null): Node {
  const box = el('span', { class: 'icon' });
  if (icon && hasGlyph(icon)) {
    box.append(glyph(icon));
  } else if (icon && isImage(icon)) {
    const img = el('img', { src: icon, alt: '' });
    img.addEventListener('error', () => img.replaceWith(glyph('twinkle')), { once: true });
    box.append(img);
  } else {
    if (icon) box.textContent = icon.slice(0, 4); else box.append(glyph('twinkle'));
  }
  return box;
}

const root = $('#root');
const list = $('#options');
const hint = $('#hint');
const kindLine = $('#kind');
const farLine = $('#far');
let menu = false;
/** Everything on offer, sub-menus and all. */
let tree: UiOption[] = [];
/** The sub-menus opened so far, by key, from the top down. Empty on the first list. */
let trail: string[] = [];
/** The list on screen: `tree`, or the children at the end of `trail`. */
let items: UiOption[] = [];
let rows: HTMLLIElement[] = [];
/** One option and a click runs it; the hint says so. */
let quick = false;
let numbers = false;
let latched = false;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let heldUntil = 0;
let focusIndex = -1;
let releaseKey: string | null = null;
let shownKeys = '';
let kind: string | null = null;
let far = false;
let closer = 0;

// Twelve little runes round the eye. Old Futhark, because it looks the part.
const runes = root.querySelector('.runes')!;
'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃ'.split('').forEach((r, i) => {
  const a = (i / 12) * Math.PI * 2;
  const n = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  n.setAttribute('x', String(60 + Math.cos(a) * 52));
  n.setAttribute('y', String(60 + Math.sin(a) * 52));
  n.textContent = r;
  runes.append(n);
});

const signature = (options: UiOption[]) => options.map((o) => `${o.key}|${o.label}|${o.icon}|${o.disabled ?? ''}|${o.group ?? ''}|${o.children ? 's' : ''}`).join('\n');

/** The list `trail` leads to. A trail that no longer exists (the options changed) falls back to the first list. */
function level(): UiOption[] {
  let at = tree;
  for (let i = 0; i < trail.length; i++) {
    const next = at.find((o) => o.key === trail[i] && o.children && !o.disabled);
    if (!next) { trail = trail.slice(0, i); break; }
    at = next.children!;
  }
  return at;
}
/** The sub-menu we're in, or null on the first list. */
function parent(): UiOption | null {
  let at = tree, found: UiOption | null = null;
  for (const key of trail) { found = at.find((o) => o.key === key) ?? null; if (!found?.children) return null; at = found.children; }
  return found;
}

function row(o: UiOption, i: number): HTMLLIElement {
  const text = el('span', { class: 'text' }, el('span', { class: 'label' }, o.label));
  if (o.disabled) text.append(el('span', { class: 'why' }, o.disabled));
  const li = el('li', { role: 'menuitem' }, iconFor(o.icon), text, el('span', { class: 'num' }, i < 9 ? String(i + 1) : ''));
  if (o.children) { li.classList.add('more'); li.setAttribute('aria-haspopup', 'menu'); li.append(el('span', { class: 'chev', 'aria-hidden': 'true' }, '›')); }
  // A heading over the first option of each named group (and over what follows one, so it isn't mistaken for part of it).
  const before = items[i - 1]?.group ?? '';
  if ((o.group ?? '') !== before && (o.group || i > 0)) { li.classList.add('head'); li.dataset.group = o.group ?? ''; if (!o.group) li.classList.add('gap'); }
  if (o.disabled) { li.classList.add('off'); li.setAttribute('aria-disabled', 'true'); }
  li.style.animationDelay = `${Math.min(i, 8) * 26}ms`;
  li.addEventListener('mouseenter', () => { if (menu && pickable(items[i])) setFocus(i); });
  li.addEventListener('mousedown', (e) => {
    if (!menu || e.button !== 0) return;
    e.stopPropagation();
    choose(i);
  });
  return li;
}

/** Draws the list. The same list again is left alone, so nothing flickers or replays its entrance. */
function render(options: UiOption[], force = false) {
  const keys = signature(options);
  if (keys === shownKeys && !force) return;
  const prevKey = items[focusIndex]?.key;
  shownKeys = keys;
  items = options;
  rows = options.map(row);
  list.classList.toggle('sub', trail.length > 0);
  list.replaceChildren(...rows);
  // Keep the keyboard on the same option when only its state changed (walked out of reach and back).
  const same = prevKey ? items.findIndex((o) => o.key === prevKey) : -1;
  focusIndex = -1;
  if (menu) setFocus(same >= 0 && pickable(items[same]) ? same : edgeFocus(items, 'first'));
  paint();
}

/** A partial repaint when only disabled states changed: no new rows, no entrance again. */
function update(all: UiOption[]) {
  tree = all;
  const options = level();
  if (options.length !== items.length || options.some((o, i) => o.key !== items[i]!.key)) { render(options, true); return; }
  items = options;
  shownKeys = signature(options);
  options.forEach((o, i) => {
    const li = rows[i]!;
    li.classList.toggle('off', !!o.disabled);
    li.toggleAttribute('aria-disabled', !!o.disabled);
    const text = li.querySelector('.text')!;
    let why = text.querySelector('.why');
    if (o.disabled) {
      if (!why) { why = el('span', { class: 'why' }); text.append(why); }
      why.textContent = o.disabled;
    } else why?.remove();
  });
  if (!pickable(items[focusIndex])) setFocus(edgeFocus(items, 'first'));
  paint();
}

/** Everything around the list: lit or not, the caption, the "draw nearer" line and the key hints. */
function paint() {
  const any = items.length > 0;
  root.classList.toggle('lit', any && items.some(pickable));
  root.classList.toggle('far', !any && far);
  root.classList.toggle('player', kind === 'player');
  root.classList.toggle('numbers', numbers && !menu && !quick);
  const inside = menu ? parent() : null;
  kindLine.textContent = inside ? inside.label : (any || far) && kind ? t(`eye.kind.${kind}`) : '';
  kindLine.classList.toggle('sub', !!inside);
  farLine.hidden = any || !far;
  if (!farLine.hidden) {
    const m = Math.max(1, Math.round(closer / 100));
    farLine.replaceChildren(el('b', {}, t('eye.ui.drawNearer')), el('span', {}, t('eye.ui.closer', { m })));
  }
  if (!any) { hint.replaceChildren(); return; }
  const n = Math.min(9, items.length);
  // Only our own locale text goes in here (it carries the <b> for the keys); labels never do.
  if (menu) hint.innerHTML = `${t('eye.ui.hintMenu', { n })}<br>${trail.length ? t('eye.ui.hintBack') : t('eye.ui.hintKeys')}`;
  else hint.innerHTML = [quick ? t('eye.ui.hintQuick') : numbers ? t('eye.ui.hintPickNumbers', { n }) : t('eye.ui.hintPick'), latched ? t('eye.ui.hintLatched') : ''].filter(Boolean).join('<br>');
}
onLanguage(() => paint());

function setFocus(i: number) {
  if (focusIndex === i) return;
  rows[focusIndex]?.classList.remove('focus');
  focusIndex = i;
  const li = rows[i];
  if (li) { li.classList.add('focus'); li.scrollIntoView({ block: 'nearest' }); }
}

function choose(i: number) {
  const o = items[i];
  if (!menu || !pickable(o)) { rows[i]?.classList.add('nope'); setTimeout(() => rows[i]?.classList.remove('nope'), 320); return; }
  if (o!.children) { enter(o!.key); return; }
  flash(o!.key);
  send('select', { key: o!.key });
}

/** Opens a sub-menu. */
function enter(key: string) {
  trail = [...trail, key];
  render(level(), true);
}
/** One level back up. False on the first list, where there's nowhere to go back to. */
function back(): boolean {
  if (!trail.length) return false;
  const from = trail[trail.length - 1];
  trail = trail.slice(0, -1);
  render(level(), true);
  const i = items.findIndex((o) => o.key === from);
  if (i >= 0 && pickable(items[i])) setFocus(i);
  return true;
}

/** The picked row lights up for a moment before everything goes, so the pick is seen to land. */
function flash(key: string) {
  const i = items.findIndex((o) => o.key === key);
  rows[i]?.classList.add('picked');
  root.classList.add('picked');
  heldUntil = performance.now() + 170;
}
/** Hides the eye, after the pick's flash if one is playing. */
function hide() {
  clearTimeout(hideTimer);
  const go = () => { root.classList.remove('picked'); tree = []; trail = []; render([]); root.hidden = true; paint(); };
  const wait = heldUntil - performance.now();
  heldUntil = 0;
  if (wait > 0) hideTimer = setTimeout(go, wait); else go();
}
/** Showing again: a flash still fading out is cut short. */
function show() {
  clearTimeout(hideTimer);
  root.classList.remove('picked');
  root.hidden = false;
}
on('picked', (d: { key?: string }) => { if (typeof d?.key === 'string') flash(d.key); });

on('state', (d: { active?: boolean; options?: UiOption[]; kind?: string | null; far?: boolean; closer?: number; waiting?: boolean; quick?: boolean; numbers?: boolean; latched?: boolean }) => {
  if (menu) return;
  if (!d?.active) { hide(); return; }
  show();
  kind = d.kind ?? null;
  far = !!d.far;
  closer = Number(d.closer) || 0;
  quick = !!d.quick;
  numbers = !!d.numbers;
  latched = !!d.latched;
  root.classList.toggle('waiting', !!d.waiting);
  tree = d.options ?? [];
  trail = [];
  render(tree);
  paint();
});

on('menu', (d: { open?: boolean; update?: boolean; options?: UiOption[]; releaseKey?: string | null; kind?: string | null; into?: string | null }) => {
  if (d?.update) { if (menu) update(d.options ?? []); return; }
  menu = !!d?.open;
  releaseKey = d?.releaseKey ?? null;
  document.body.classList.toggle('menu', menu);
  root.classList.remove('waiting');
  if (menu) {
    show();
    if (d.kind !== undefined) kind = d.kind ?? null;
    far = false;
    tree = d.options ?? [];
    trail = d.into ? [d.into] : [];
    render(level(), true);
  } else {
    hide();
  }
});

// While the menu has the mouse the game hears nothing, so the page does the closing.
window.addEventListener('mousedown', (e) => {
  if (!menu) return;
  if (e.button === 2) { if (!back()) send('close'); return; }
  if (!(e.target as HTMLElement).closest('#options li')) send('close');
});
window.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keyup', (e) => { if (menu && releaseKey && e.key === releaseKey) send('close'); });
window.addEventListener('keydown', (e) => {
  if (!menu) return;
  const k = e.key;
  const move = (i: number) => { if (i >= 0) setFocus(i); e.preventDefault(); };
  if (k === 'Escape') { send('close'); return; }
  if (k === 'Backspace' || k === 'ArrowLeft' || k === 'a' || k === 'A') { e.preventDefault(); if (!back() && k === 'Backspace') send('close'); return; }
  if ((k === 'ArrowRight' || k === 'd' || k === 'D') && items[focusIndex]?.children && pickable(items[focusIndex])) { e.preventDefault(); enter(items[focusIndex]!.key); return; }
  if (k === 'ArrowDown' || k === 's' || k === 'S' || (k === 'Tab' && !e.shiftKey)) move(stepFocus(items, focusIndex, 1));
  else if (k === 'ArrowUp' || k === 'w' || k === 'W' || (k === 'Tab' && e.shiftKey)) move(stepFocus(items, focusIndex, -1));
  else if (k === 'Home' || k === 'PageUp') move(edgeFocus(items, 'first'));
  else if (k === 'End' || k === 'PageDown') move(edgeFocus(items, 'last'));
  else if (k === 'Enter' || k === 'e' || k === 'E' || k === ' ') { e.preventDefault(); if (focusIndex >= 0) choose(focusIndex); }
  else if (/^[1-9]$/.test(k) && items[Number(k) - 1]) { const i = Number(k) - 1; if (pickable(items[i])) setFocus(i); choose(i); }
});

send('ready');
