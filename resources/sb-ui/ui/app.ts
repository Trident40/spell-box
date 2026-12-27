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
on('dismiss', () => { (document.activeElement as HTMLElement | null)?.blur?.(); stage.hide(); menuKeys = null; menuBox.hidden = true; asking(null); });
on('paused', ({ on: p }: { on: boolean }) => { document.body.classList.toggle('paused', !!p); });

/** A menu (on the right, where the name card is) or a text box is up: the HUD makes room for it. */
function asking(what: 'menu' | 'dialog' | null) {
  const b = document.body.classList;
  b.toggle('asking-menu', what === 'menu');
  b.toggle('asking-dialog', what === 'dialog');
}

/* ---------------- toasts ---------------- */

const GLYPH: Record<string, string> = { info: 'sparkle', success: 'check', error: 'close', warning: 'alert', warn: 'alert' };
const MAX_TOASTS = 4;
interface Toast { node: HTMLElement; key: string; count: number; badge: HTMLElement; timer: ReturnType<typeof setTimeout> }
const toasts: Toast[] = [];
const toastBox = $('#toasts');

const dropToast = (tt: Toast) => {
  const i = toasts.indexOf(tt);
  if (i < 0) return;
  toasts.splice(i, 1);
  clearTimeout(tt.timer);
  tt.node.classList.add('leaving');
  setTimeout(() => tt.node.remove(), 350);
};
const lifeOf = (message: string) => Math.min(9000, 3500 + message.length * 40);
const arm = (tt: Toast, life: number) => {
  clearTimeout(tt.timer);
  tt.node.style.setProperty('--life', `${life}ms`);
  tt.timer = setTimeout(() => dropToast(tt), life);
};

on('toast', ({ message, kind = 'info' }: { message: string; kind?: string }) => {
  if (typeof message !== 'string' || !message) return;
  const life = lifeOf(message);
  const key = `${kind}\u0000${message}`;
  // The same words again while they're still up: count them on the one toast instead of stacking copies.
  const same = toasts.find((x) => x.key === key);
  if (same) {
    same.count++;
    same.badge.textContent = `×${same.count}`;
    same.badge.hidden = false;
    same.badge.getAnimations?.().forEach((a) => a.cancel());
    same.badge.animate?.([{ transform: 'scale(1.5)', opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' });
    // Start its timer bar over.
    const timer = same.node.querySelector('.timer') as HTMLElement | null;
    if (timer) { const fresh = timer.cloneNode() as HTMLElement; timer.replaceWith(fresh); }
    arm(same, life);
    return;
  }
  const badge = el('span', { class: 'tcount' });
  badge.hidden = true;
  const node = el('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, el('span', { class: 'tglyph' }, glyph(GLYPH[kind] ?? 'sparkle')), el('span', {}, message), badge, el('span', { class: 'timer' }));
  const tt: Toast = { node, key, count: 1, badge, timer: 0 as unknown as ReturnType<typeof setTimeout> };
  toastBox.append(node);
  toasts.push(tt);
  arm(tt, life);
  while (toasts.length > MAX_TOASTS) dropToast(toasts[0]!);
});

/* ---------------- progress ---------------- */

// The bar fills on the compositor (a transform, not a width), and a cancelled one flashes before it goes.
const progressBox = $('#progress');
const progressFill = progressBox.querySelector('.fill') as HTMLElement;
const progressRail = progressBox.querySelector('.rail') as HTMLElement;
let progressId: number | null = null;
let progressRun: Animation[] = [];
let progressDone = 0 as unknown as ReturnType<typeof setTimeout>;
let progressHide = 0 as unknown as ReturnType<typeof setTimeout>;

const stopProgressMotion = () => { for (const a of progressRun) a.cancel(); progressRun = []; };
const closeProgress = (how: 'done' | 'cancelled') => {
  progressBox.classList.add(how);
  clearTimeout(progressHide);
  progressHide = setTimeout(() => {
    progressBox.hidden = true;
    progressBox.classList.remove('done', 'cancelled');
    stopProgressMotion();
  }, how === 'done' ? 260 : 420);
};

on('progress', ({ id, label, ms }: { id: number; label: string; ms: number }) => {
  ms = Math.max(0, Number(ms) || 0);
  clearTimeout(progressHide);
  clearTimeout(progressDone);
  // A new bar while one is running: the old one is over, and the server hears it didn't finish.
  if (progressId !== null && progressId !== id) send('progressDone', { id: progressId, completed: false });
  progressId = id;
  stopProgressMotion();
  progressBox.classList.remove('done', 'cancelled');
  (progressBox.querySelector('.label') as HTMLElement).textContent = label;
  progressBox.hidden = false;
  const timing: KeyframeAnimationOptions = { duration: Math.max(1, ms), easing: 'linear', fill: 'forwards' };
  try {
    progressRun = [
      progressFill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], timing),
      progressRail.animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }], timing),
    ];
  } catch { progressFill.style.transform = 'scaleX(1)'; }
  progressDone = setTimeout(() => {
    if (progressId !== id) return;
    progressId = null;
    send('progressDone', { id, completed: true });
    closeProgress('done');
  }, ms);
});
on('progressCancel', () => {
  if (progressId === null) return;
  clearTimeout(progressDone);
  send('progressDone', { id: progressId, completed: false });
  progressId = null;
  for (const a of progressRun) a.pause();
  closeProgress('cancelled');
});

/* ---------------- side menu ---------------- */

const menuBox = $('#menu');
let menuKeys: ((e: KeyboardEvent) => void) | null = null;
/** The last menu's slide-out: a new menu opening during it must not be hidden by it. */
let menuLeaving = 0 as unknown as ReturnType<typeof setTimeout>;

on('menu', ({ id, title, subtitle, items }: { id: number; title: string; subtitle?: string; items: MenuItem[] }) => {
  // A menu nobody can answer would only hold the mouse: the client always numbers its questions.
  if (typeof id !== 'number' || !Array.isArray(items)) return;
  let active = 0;
  const rows: HTMLElement[] = [];
  const done = (value: string | null) => {
    if (menuKeys !== keys) return; // already answered (a double click, Enter held down)
    menuKeys = null;
    asking(null);
    menuBox.classList.add('leaving');
    clearTimeout(menuLeaving);
    menuLeaving = setTimeout(() => { menuBox.hidden = true; menuBox.classList.remove('leaving'); }, 250);
    send('menuResult', { id, value });
  };
  const choose = (i: number) => {
    active = (i + rows.length) % rows.length;
    rows.forEach((r, j) => r.classList.toggle('active', j === active));
    rows[active]?.scrollIntoView({ block: 'nearest' });
  };
  items.forEach((item, i) => {
    const b = el('button', { class: 'item' }, el('b', {}, item.label), item.description && el('small', {}, item.description));
    // The mouse moving, not a row sliding under a still mouse: scrolling with the arrow keys used to
    // hand the highlight to whichever row ended up under the pointer.
    b.onmousemove = () => { if (active !== i) choose(i); };
    b.onclick = () => done(item.value);
    rows.push(b);
  });
  clearTimeout(menuLeaving);
  stage.hide(); // a text box that was up has been answered by the client already
  menuBox.classList.remove('leaving');
  menuBox.replaceChildren(
    el('h3', {}, title), ...(subtitle ? [el('div', { class: 'sub' }, subtitle)] : []), ornament(),
    el('div', { class: 'items' }, ...rows),
    el('div', { class: 'foot' }, el('span', {}, el('kbd', {}, '↑'), el('kbd', {}, '↓'), ' ', t('ui.menu.choose'), '  ', el('kbd', {}, 'Enter'), ' ', t('ui.menu.select')), el('span', {}, el('kbd', {}, 'Esc'), ' ', t('ui.menu.close'))),
  );
  menuBox.hidden = false;
  asking('menu');
  if (rows.length) choose(0);
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') choose(active + 1);
    else if (e.key === 'ArrowUp') choose(active - 1);
    else if (e.key === 'Enter' && items[active]) done(items[active]!.value);
    else if (e.key === 'Escape' || e.key === 'Backspace') done(null);
    else if (e.key === 'Home') choose(0);
    else if (e.key === 'End') choose(rows.length - 1);
    else return;
    e.preventDefault();
  };
  menuKeys = keys;
});

/* ---------------- input dialog ---------------- */

on('input', ({ id, title, label, placeholder }: { id: number; title: string; label: string; placeholder?: string }) => {
  if (typeof id !== 'number') return; // same as menus: no number, no way to answer it
  // One question at a time: a text box replaces a menu that was up (the client has already answered it).
  if (menuKeys) { menuKeys = null; clearTimeout(menuLeaving); menuBox.hidden = true; }
  let answered = false;
  const done = (value: string | null) => {
    if (answered) return;
    answered = true;
    // Let go of the keyboard before the client unfocuses the view: a text box still focused in a
    // closed page can keep the game's keys.
    input.blur();
    asking(null);
    stage.hide();
    send('inputResult', { id, value });
  };
  const input = el('input', { class: 'input', placeholder: placeholder ?? '', maxlength: '200', autofocus: '' });
  const ok = el('button', { class: 'btn btn-gold', type: 'button' }, t('ui.input.confirm'));
  const cancel = el('button', { class: 'btn btn-ghost', type: 'button' }, t('ui.input.cancel'));
  ok.onclick = () => done(input.value);
  cancel.onclick = () => done(null);
  asking('dialog');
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
