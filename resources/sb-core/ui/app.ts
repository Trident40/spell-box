/* sb-core's error page: the red boxes in the top-left corner and the error log behind them.
   sb-core's client script sends the whole state with Web.emit('state'); clicks go back with callEvent. */

import { $, el, glyph, on, onLanguage, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import type { ErrorEntry } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface State {
  show: boolean; open: boolean; toasts: ErrorEntry[]; list: ErrorEntry[]; total: number;
  key: string; staff: boolean; fadeSeconds: number;
}

const stack = $('#err-stack');
const log = $('#err-log');
let state: State = { show: false, open: false, toasts: [], list: [], total: 0, key: 'F10', staff: false, fadeSeconds: 12 };
const expanded = new Set<string>();

const side = (s: string) => (['client', 'server', 'page'].includes(s) ? t(`core.errorLog.side.${s}`) : s);

/* A cracked wax seal: the error mark. */
const mark = () => glyph('seal', 'mark', true);

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 5) return t('core.errorLog.justNow');
  if (s < 60) return t('core.errorLog.secondsAgo', { count: s });
  if (s < 3600) return t('core.errorLog.minutesAgo', { count: Math.floor(s / 60) });
  return t('core.errorLog.hoursAgo', { count: Math.floor(s / 3600) });
};

/* ---------------- the red boxes ---------------- */

const cards = new Map<string, HTMLElement>();

function card(e: ErrorEntry): HTMLElement {
  const count = el('b', { class: 'count sb-seal' }, e.count > 1 ? `×${e.count}` : '');
  count.hidden = e.count < 2;
  const node = el('div', { class: 'err-card', 'data-key': e.key },
    el('div', { class: 'err-head' }, mark(),
      el('span', { class: 'err-res' }, e.resource),
      el('span', { class: 'err-side sb-ribbon red' }, side(e.side)),
      count),
    el('div', { class: 'err-msg' }, e.message),
    el('div', { class: 'err-foot' },
      el('span', { class: 'err-ref' }, [e.context, e.ref].filter(Boolean).join(' · ')),
      el('span', { class: 'err-hint' }, el('kbd', {}, state.key), ' ', t('core.errorLog.openAndCopy'))),
    el('i', { class: 'err-timer' }),
  );
  if (state.fadeSeconds > 0) (node.querySelector('.err-timer') as HTMLElement).style.animationDuration = `${state.fadeSeconds}s`;
  return node;
}

function drawStack() {
  const want = state.show && !state.open ? state.toasts : [];
  const keys = new Set(want.map((e) => e.key));
  for (const [k, node] of cards) {
    if (keys.has(k)) continue;
    cards.delete(k);
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 450);
  }
  // Newest on top. A repeat updates its count and starts its fade again.
  want.forEach((e, i) => {
    let node = cards.get(e.key);
    if (!node) {
      node = card(e);
      cards.set(e.key, node);
    } else {
      const c = node.querySelector('.count') as HTMLElement;
      const before = c.textContent;
      c.textContent = e.count > 1 ? `×${e.count}` : '';
      c.hidden = e.count < 2;
      if (before !== c.textContent) {
        node.classList.remove('again'); void node.offsetWidth; node.classList.add('again');
        const t = node.querySelector('.err-timer') as HTMLElement;
        t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
        if (state.fadeSeconds > 0) t.style.animationDuration = `${state.fadeSeconds}s`;
      }
    }
    if (stack.children[i] !== node) stack.insertBefore(node, stack.children[i] ?? null);
  });
  stack.classList.toggle('no-fade', state.fadeSeconds === 0);
}

/* ---------------- the error log ---------------- */

let flash: { key: string; text: string; ok: boolean } | null = null;

function row(e: ErrorEntry): HTMLElement {
  const open = expanded.has(e.key);
  const copied = flash && (flash.key === e.key) ? flash : null;
  const node = el('button', { class: `err-row${open ? ' open' : ''}${copied ? (copied.ok ? ' copied' : ' failed') : ''}`, type: 'button', title: t('core.errorLog.copyThis') },
    el('div', { class: 'err-head' }, mark(),
      el('span', { class: 'err-res' }, e.resource),
      el('span', { class: 'err-side sb-ribbon red' }, side(e.side)),
      e.count > 1 ? el('b', { class: 'count sb-seal' }, `×${e.count}`) : null,
      el('span', { class: 'err-when' }, ago(e.last))),
    el('div', { class: 'err-msg' }, e.message),
    el('div', { class: 'err-foot' },
      el('span', { class: 'err-ref' }, [e.context, e.ref].filter(Boolean).join(' · ')),
      copied ? el('span', { class: 'err-copied' }, copied.text) : el('span', { class: 'err-hint' }, t('core.errorLog.clickToCopy')),
      e.stack ? el('span', { class: 'err-more', 'data-more': '1' }, t(open ? 'core.errorLog.hideDetails' : 'core.errorLog.details')) : null),
    open && e.stack ? el('pre', { class: 'err-stack' }, e.stack.split('\n').map((l) => l.trim()).join('\n')) : null,
  );
  node.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('[data-more]')) {
      if (open) expanded.delete(e.key); else expanded.add(e.key);
      drawLog();
      return;
    }
    send('copy', { key: e.key });
  });
  return node;
}

function drawLog() {
  log.hidden = !(state.show && state.open);
  if (log.hidden) return;
  const copiedAll = flash?.key === '*' ? flash : null;
  log.replaceChildren(
    el('header', {},
      el('div', { class: 'title' }, mark(), el('h1', { class: 'display' }, t('core.errorLog.title'))),
      el('p', {}, t('core.errorLog.intro'))),
    ornament(),
    state.list.length
      ? el('div', { class: 'err-list' }, ...state.list.map(row))
      : el('div', { class: 'err-empty' }, el('span', { class: 'spark' }, glyph('twinkle')), el('div', {}, t('core.errorLog.empty'))),
    el('footer', {},
      el('span', { class: 'err-total' }, t('core.errorLog.total', { count: state.total })),
      el('div', { class: 'actions' },
        button(t('core.errorLog.copyAll'), 'copyAll', !state.list.length, copiedAll ? t(copiedAll.ok ? 'core.errorLog.copiedShort' : 'core.errorLog.couldNotCopyShort') : undefined),
        button(t('core.errorLog.clear'), 'clear', !state.list.length),
        button(t('core.errorLog.close'), 'close', false, undefined, el('kbd', {}, 'Esc')))),
  );
}

function button(label: string, event: string, disabled: boolean, override?: string, extra?: Node): HTMLElement {
  const b = el('button', { class: 'err-btn', type: 'button' }, override ?? label, extra ?? '');
  if (disabled) b.setAttribute('disabled', '');
  b.addEventListener('click', () => send(event));
  return b;
}

function draw() {
  document.body.classList.toggle('off', !state.show);
  drawStack();
  drawLog();
}

on('state', (s: State) => { state = s; draw(); });
on('copied', (c: { key: string; ok: boolean; ref?: string; count?: number }) => {
  flash = { key: c.key, ok: c.ok, text: c.ok ? (c.key === '*' ? t('core.errorLog.copiedCount', { count: c.count ?? 0 }) : t('core.errorLog.copied')) : t('core.errorLog.couldNotCopy') };
  drawLog();
  setTimeout(() => { if (flash?.key === c.key) { flash = null; drawLog(); } }, 1800);
});
// /testerror page: a real error in this page, caught the same way any page's would be.
on('test', () => { setTimeout(() => { throw new Error('This is a test error from /testerror (UI page). Nothing is broken.'); }, 0); });

window.addEventListener('keydown', (e) => {
  if (!state.open) return;
  if (e.key === 'Escape' || e.key.toUpperCase() === state.key.toUpperCase()) { e.preventDefault(); send('close'); }
});
// A new language: redraw everything in it.
onLanguage(() => { for (const node of cards.values()) node.remove(); cards.clear(); draw(); });
// Times in the log stay fresh while it's open.
setInterval(() => { if (state.open && !flash) drawLog(); }, 15_000);

send('ready');
