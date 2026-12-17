/* sb-3rdeye's page: the eye in the middle of the screen and the list of what you can do.
   The client script drives it ("state", "menu"); it answers with "select" and "close". */

import { $, el, glyph, hasGlyph, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Opt { key: string; label: string; icon: string | null }

/** An option's icon can be any of Spell-Box's glyphs by name (see ui-kit); anything else is shown as text (an emoji) or loaded as an image. */
const isImage = (icon: string) => /^(fw|https?):\/\//i.test(icon) || /\.(png|svg|jpe?g|webp|gif)$/i.test(icon);

function iconFor(icon: string | null): Node {
  const box = el('span', { class: 'icon' });
  if (icon && hasGlyph(icon)) {
    box.append(glyph(icon));
  } else if (icon && isImage(icon)) {
    box.append(el('img', { src: icon, alt: '' }));
  } else {
    if (icon) box.textContent = icon.slice(0, 4); else box.append(glyph('twinkle'));
  }
  return box;
}

const root = $('#root');
const list = $('#options');
const hint = $('#hint');
let menu = false;
let items: Opt[] = [];
let focusIndex = -1;
let releaseKey: string | null = null;
let shownKeys = '';

// Twelve little runes round the eye. Old Futhark, because it looks the part.
const runes = root.querySelector('.runes')!;
'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃ'.split('').forEach((r, i) => {
  const a = (i / 12) * Math.PI * 2;
  const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  t.setAttribute('x', String(60 + Math.cos(a) * 52));
  t.setAttribute('y', String(60 + Math.sin(a) * 52));
  t.textContent = r;
  runes.append(t);
});

function render(options: Opt[]) {
  const keys = options.map((o) => `${o.key}|${o.label}|${o.icon}`).join('\n');
  if (keys === shownKeys && !menu) return; // same list: leave it alone so it doesn't flicker
  shownKeys = keys;
  items = options;
  focusIndex = -1;
  list.replaceChildren(...options.map((o, i) => {
    const li = el('li', {}, iconFor(o.icon), el('span', { class: 'label' }, o.label), el('span', { class: 'num' }, i < 9 ? String(i + 1) : ''));
    li.style.animationDelay = `${Math.min(i, 8) * 28}ms`;
    li.addEventListener('mouseenter', () => setFocus(i));
    li.addEventListener('mousedown', (e) => {
      if (!menu || e.button !== 0) return;
      e.stopPropagation();
      send('select', { key: o.key });
    });
    return li;
  }));
  root.classList.toggle('lit', options.length > 0);
  paintHint();
}

function paintHint() {
  if (!items.length) { hint.replaceChildren(); return; }
  hint.innerHTML = menu
    ? t('eye.ui.hintMenu', { n: Math.min(9, items.length) })
    : t('eye.ui.hintPick');
}
onLanguage(() => paintHint());

function setFocus(i: number) {
  focusIndex = i;
  Array.from(list.children).forEach((li, j) => li.classList.toggle('focus', j === i));
}

on('state', (d: { active?: boolean; options?: Opt[]; kind?: string | null }) => {
  if (menu) return;
  root.hidden = !d?.active;
  root.classList.toggle('player', d?.kind === 'player');
  render(d?.active ? d.options ?? [] : []);
});

on('menu', (d: { open?: boolean; options?: Opt[]; releaseKey?: string | null }) => {
  menu = !!d?.open;
  releaseKey = d?.releaseKey ?? null;
  document.body.classList.toggle('menu', menu);
  if (menu) {
    root.hidden = false;
    shownKeys = '';
    render(d.options ?? []);
    if (items.length) setFocus(0);
  } else {
    render([]);
    root.hidden = true;
  }
});

// While the menu has the mouse the game hears nothing, so the page does the closing.
window.addEventListener('mousedown', (e) => {
  if (!menu) return;
  if (e.button === 2 || !(e.target as HTMLElement).closest('#options li')) send('close');
});
window.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keyup', (e) => { if (menu && releaseKey && e.key === releaseKey) send('close'); });
window.addEventListener('keydown', (e) => {
  if (!menu) return;
  if (e.key === 'Escape' || e.key === 'Backspace') { send('close'); return; }
  if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'Tab') { setFocus(Math.min(items.length - 1, focusIndex + 1)); e.preventDefault(); }
  else if (e.key === 'ArrowUp' || e.key === 'w') { setFocus(Math.max(0, focusIndex - 1)); e.preventDefault(); }
  else if (e.key === 'Enter' || e.key === 'e' || e.key === ' ') { if (items[focusIndex]) send('select', { key: items[focusIndex]!.key }); }
  else if (/^[1-9]$/.test(e.key) && items[Number(e.key) - 1]) send('select', { key: items[Number(e.key) - 1]!.key });
});

send('ready');
