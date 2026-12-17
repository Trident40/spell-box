/* sb-ui: toasts, progress bar, side menu and text input (the HUD is in hud.ts). sb-ui's client script drives it
   with Web.emit; it answers through callEvent. Character select lives in sb-characters. */

import { $, createStage, el, glyph, on, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import './hud.js';
import type { MenuItem } from '@spellbox/sdk';

useLocales(locales);

const stage = createStage($('#screen'), $('#motes') as unknown as HTMLCanvasElement);

// The game's pause menu is up: get out of its way (but keep anything that's asking a question).
// The client gave up on whatever was being asked (logout, or input was taken away).
on('dismiss', () => { stage.hide(); menuKeys = null; menuBox.hidden = true; });
on('paused', ({ on: p }: { on: boolean }) => { document.body.classList.toggle('paused', !!p); });

/* ---------------- toasts ---------------- */

const GLYPH: Record<string, string> = { info: 'sparkle', success: 'check', error: 'close' };
on('toast', ({ message, kind = 'info' }: { message: string; kind?: string }) => {
  const life = Math.min(9000, 3500 + message.length * 40);
  const t = el('div', { class: `toast ${kind}` }, el('span', { class: 'tglyph' }, glyph(GLYPH[kind] ?? 'sparkle')), el('span', {}, message), el('span', { class: 'timer' }));
  t.style.setProperty('--life', `${life}ms`);
  const box = $('#toasts');
  box.append(t);
  while (box.children.length > 4) box.firstElementChild!.remove();
  setTimeout(() => { t.classList.add('leaving'); setTimeout(() => t.remove(), 350); }, life);
});

/* ---------------- progress ---------------- */

let progressId: number | null = null;
on('progress', ({ id, label, ms }: { id: number; label: string; ms: number }) => {
  const box = $('#progress');
  const fill = box.querySelector('.fill') as HTMLElement;
  progressId = id;
  (box.querySelector('.label') as HTMLElement).textContent = label;
  fill.style.transition = 'none';
  fill.style.width = '0%';
  box.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    fill.style.transition = `width ${ms}ms linear`;
    fill.style.width = '100%';
  }));
  setTimeout(() => {
    if (progressId !== id) return;
    box.hidden = true;
    progressId = null;
    send('progressDone', { id, completed: true });
  }, ms);
});
on('progressCancel', () => {
  if (progressId === null) return;
  send('progressDone', { id: progressId, completed: false });
  progressId = null;
  $('#progress').hidden = true;
});

/* ---------------- side menu ---------------- */

const menuBox = $('#menu');
let menuKeys: ((e: KeyboardEvent) => void) | null = null;

on('menu', ({ id, title, subtitle, items }: { id: number; title: string; subtitle?: string; items: MenuItem[] }) => {
  let active = 0;
  const rows: HTMLElement[] = [];
  const done = (value: string | null) => {
    menuKeys = null;
    menuBox.classList.add('leaving');
    setTimeout(() => { menuBox.hidden = true; menuBox.classList.remove('leaving'); }, 250);
    send('menuResult', { id, value });
  };
  const choose = (i: number) => {
    active = (i + rows.length) % rows.length;
    rows.forEach((r, j) => r.classList.toggle('active', j === active));
    rows[active]?.scrollIntoView({ block: 'nearest' });
  };
  items.forEach((item, i) => {
    const b = el('button', { class: 'item' }, el('b', {}, item.label), item.description && el('small', {}, item.description));
    b.onmouseenter = () => choose(i);
    b.onclick = () => done(item.value);
    rows.push(b);
  });
  menuBox.classList.remove('leaving');
  menuBox.replaceChildren(
    el('h3', {}, title), ...(subtitle ? [el('div', { class: 'sub' }, subtitle)] : []), ornament(),
    el('div', { class: 'items' }, ...rows),
    el('div', { class: 'foot' }, el('span', {}, el('kbd', {}, '↑'), el('kbd', {}, '↓'), ' ', t('ui.menu.choose'), '  ', el('kbd', {}, 'Enter'), ' ', t('ui.menu.select')), el('span', {}, el('kbd', {}, 'Esc'), ' ', t('ui.menu.close'))),
  );
  menuBox.hidden = false;
  if (rows.length) choose(0);
  menuKeys = (e) => {
    if (e.key === 'ArrowDown') choose(active + 1);
    else if (e.key === 'ArrowUp') choose(active - 1);
    else if (e.key === 'Enter' && items[active]) done(items[active]!.value);
    else if (e.key === 'Escape' || e.key === 'Backspace') done(null);
    else return;
    e.preventDefault();
  };
});

/* ---------------- input dialog ---------------- */

on('input', ({ id, title, label, placeholder }: { id: number; title: string; label: string; placeholder?: string }) => {
  const done = (value: string | null) => { stage.hide(); send('inputResult', { id, value }); };
  const input = el('input', { class: 'input', placeholder: placeholder ?? '', maxlength: '200', autofocus: '' });
  const ok = el('button', { class: 'btn btn-gold', type: 'button' }, t('ui.input.confirm'));
  const cancel = el('button', { class: 'btn btn-ghost', type: 'button' }, t('ui.input.cancel'));
  ok.onclick = () => done(input.value);
  cancel.onclick = () => done(null);
  stage.show(el('div', { class: 'dialog frame' }, el('h2', {}, title), ornament(), el('label', { class: 'field' }, el('span', {}, label), input), el('div', { class: 'actions' }, cancel, ok)),
    (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(input.value); }
      if (e.key === 'Escape') { e.preventDefault(); done(null); }
    });
});

/* ---------------- keys ---------------- */

window.addEventListener('keydown', (e) => {
  if (menuKeys && !menuBox.hidden) { menuKeys(e); return; }
  stage.key(e);
});

send('ready');
export {};
