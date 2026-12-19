/* sb-core's error page: the red boxes in the top-left corner and the error log behind them.
   sb-core's client script sends the whole state with Web.emit('state'); clicks go back with callEvent.

   Both halves keep their elements between updates and only touch what changed: a new error, a
   count going up or a copy flash rebuilds one row, so the log keeps its scroll position and the
   row you're on keeps the keyboard. */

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

const refLine = (e: ErrorEntry) => [e.context, e.ref].filter(Boolean).join(' · ');

/* ---------------- the red boxes ---------------- */

const cards = new Map<string, { node: HTMLElement; count: number }>();

const timer = () => {
  const bar = el('i', { class: 'err-timer' });
  if (state.fadeSeconds > 0) bar.style.animationDuration = `${state.fadeSeconds}s`;
  return bar;
};

function card(e: ErrorEntry): HTMLElement {
  const count = el('b', { class: 'count sb-seal' }, e.count > 1 ? `×${e.count}` : '');
  count.hidden = e.count < 2;
  return el('div', { class: 'err-card', 'data-key': e.key },
    el('div', { class: 'err-head' }, mark(),
      el('span', { class: 'err-res' }, e.resource),
      el('span', { class: 'err-side sb-ribbon red' }, side(e.side)),
      count),
    el('div', { class: 'err-msg' }, e.message),
    el('div', { class: 'err-foot' },
      el('span', { class: 'err-ref' }, refLine(e)),
      el('span', { class: 'err-hint' }, el('kbd', {}, state.key), ' ', t('core.errorLog.openAndCopy'))),
    timer(),
  );
}

function leave(node: HTMLElement) {
  // Fold the box away from its real height (height can't animate from auto), so the ones below
  // slide up instead of jumping.
  node.style.setProperty('--h', `${node.offsetHeight}px`);
  node.classList.add('leaving');
  let gone = false;
  const remove = () => { if (!gone) { gone = true; node.remove(); } };
  node.addEventListener('animationend', (ev) => { if (ev.target === node) remove(); });
  setTimeout(remove, 600); // in case the animation never runs (hidden page, reduced motion)
}

function drawStack() {
  const want = state.show && !state.open ? state.toasts : [];
  const keys = new Set(want.map((e) => e.key));
  for (const [k, c] of cards) {
    if (keys.has(k)) continue;
    cards.delete(k);
    leave(c.node);
  }
  // Newest on top. A repeat updates its count and starts its fade again.
  let anchor: Element | null = stack.firstElementChild;
  for (const e of want) {
    let c = cards.get(e.key);
    if (!c) {
      c = { node: card(e), count: e.count };
      cards.set(e.key, c);
    } else if (c.count !== e.count) {
      c.count = e.count;
      const count = c.node.querySelector('.count') as HTMLElement;
      count.textContent = e.count > 1 ? `×${e.count}` : '';
      count.hidden = e.count < 2;
      // A fresh timer bar restarts its fade, and the pulse runs on its own: no forced layout.
      c.node.querySelector('.err-timer')?.replaceWith(timer());
      c.node.animate?.([
        { boxShadow: 'var(--card-shadow)' },
        { boxShadow: '0 14px 36px rgba(0,0,0,.5), 0 0 0 1px var(--blood), 0 0 34px rgba(224, 72, 60, .55)', offset: .35 },
        { boxShadow: 'var(--card-shadow)' },
      ], { duration: 520, easing: 'ease-out' });
      count.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.35)', offset: .4 }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
    }
    // Skip over boxes on their way out; they keep their place until they're gone.
    while (anchor && anchor.classList.contains('leaving')) anchor = anchor.nextElementSibling;
    if (anchor !== c.node) stack.insertBefore(c.node, anchor);
    else anchor = anchor.nextElementSibling;
  }
  stack.classList.toggle('no-fade', state.fadeSeconds === 0);
}

/* ---------------- the error log ---------------- */

let flash: { key: string; text: string; ok: boolean } | null = null;

/** The parts of the log that stay put while it's open. */
let shell: {
  list: HTMLElement; empty: HTMLElement; total: HTMLElement;
  copyAll: HTMLButtonElement; clear: HTMLButtonElement;
} | null = null;
const rows = new Map<string, { node: HTMLElement; sig: string }>();

function button(label: string | Node, event: string, extra?: Node): HTMLButtonElement {
  const b = el('button', { class: 'err-btn', type: 'button' }, label, extra ?? '');
  b.addEventListener('click', () => send(event));
  return b;
}

function buildShell() {
  const list = el('div', { class: 'err-list', role: 'list' });
  const empty = el('div', { class: 'err-empty' }, el('span', { class: 'spark' }, glyph('twinkle', '', true)), el('div', {}, t('core.errorLog.empty')));
  const total = el('span', { class: 'err-total' });
  const copyAll = button(t('core.errorLog.copyAll'), 'copyAll');
  const clear = button(t('core.errorLog.clear'), 'clear');
  log.replaceChildren(
    el('header', {},
      el('div', { class: 'title' }, mark(), el('h1', { class: 'display' }, t('core.errorLog.title'))),
      el('p', {}, t('core.errorLog.intro'))),
    ornament(),
    list, empty,
    el('footer', {},
      total,
      el('div', { class: 'actions' }, copyAll, clear, button(t('core.errorLog.close'), 'close', el('kbd', {}, 'Esc')))),
  );
  rows.clear();
  shell = { list, empty, total, copyAll, clear };
}

function row(e: ErrorEntry, open: boolean, copied: typeof flash): HTMLElement {
  const node = el('button', {
    class: `err-row${open ? ' open' : ''}${copied ? (copied.ok ? ' copied' : ' failed') : ''}`,
    type: 'button', title: t('core.errorLog.copyThis'), role: 'listitem', 'data-key': e.key,
  },
  el('div', { class: 'err-head' }, mark(),
    el('span', { class: 'err-res' }, e.resource),
    el('span', { class: 'err-side sb-ribbon red' }, side(e.side)),
    e.count > 1 ? el('b', { class: 'count sb-seal' }, `×${e.count}`) : null,
    el('span', { class: 'err-when', 'data-at': String(e.last) }, ago(e.last))),
  el('div', { class: 'err-msg' }, e.message),
  el('div', { class: 'err-foot' },
    el('span', { class: 'err-ref' }, refLine(e)),
    copied ? el('span', { class: 'err-copied' }, copied.text) : el('span', { class: 'err-hint' }, t('core.errorLog.clickToCopy')),
    e.stack ? el('span', { class: 'err-more', 'data-more': '1' }, t(open ? 'core.errorLog.hideDetails' : 'core.errorLog.details')) : null),
  open && e.stack ? el('pre', { class: 'err-stack' }, e.stack.split('\n').map((l) => l.trim()).join('\n')) : null,
  );
  node.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('[data-more]')) { toggle(e.key); return; }
    send('copy', { key: e.key });
  });
  return node;
}

function toggle(key: string, want?: boolean) {
  const open = want ?? !expanded.has(key);
  if (open === expanded.has(key)) return;
  if (open) expanded.add(key); else expanded.delete(key);
  drawLog();
}

function drawLog() {
  const visible = state.show && state.open;
  const opening = visible && log.hidden;
  log.hidden = !visible;
  if (!visible) {
    // Closed: drop the rows (and their stacks) instead of keeping them around unseen.
    if (rows.size) { for (const r of rows.values()) r.node.remove(); rows.clear(); }
    stopClock();
    return;
  }
  if (!shell) buildShell();
  const s = shell!;
  const had = document.activeElement as HTMLElement | null;
  const focusedKey = had?.classList.contains('err-row') ? had.dataset.key : undefined;

  const keep = new Set<string>();
  let anchor: Element | null = s.list.firstElementChild;
  for (const e of state.list) {
    keep.add(e.key);
    const open = expanded.has(e.key);
    const copied = flash && flash.key === e.key ? flash : null;
    const sig = `${e.count}|${e.last}|${open ? 1 : 0}|${copied ? `${copied.ok}${copied.text}` : ''}`;
    let r = rows.get(e.key);
    if (!r || r.sig !== sig) {
      const node = row(e, open, copied);
      if (r) {
        if (anchor === r.node) anchor = node;
        r.node.replaceWith(node);
      }
      r = { node, sig };
      rows.set(e.key, r);
    }
    if (anchor !== r.node) s.list.insertBefore(r.node, anchor);
    else anchor = anchor.nextElementSibling;
  }
  for (const [k, r] of rows) if (!keep.has(k)) { r.node.remove(); rows.delete(k); }
  for (const k of expanded) if (!keep.has(k)) expanded.delete(k);

  const any = state.list.length > 0;
  s.list.hidden = !any;
  s.empty.hidden = any;
  s.total.textContent = t('core.errorLog.total', { count: state.total });
  const copiedAll = flash?.key === '*' ? flash : null;
  s.copyAll.textContent = copiedAll ? t(copiedAll.ok ? 'core.errorLog.copiedShort' : 'core.errorLog.couldNotCopyShort') : t('core.errorLog.copyAll');
  s.copyAll.classList.toggle('done', !!copiedAll?.ok);
  s.copyAll.disabled = !any;
  s.clear.disabled = !any;

  // A row that was rebuilt under the keyboard keeps it.
  if (focusedKey && document.activeElement !== rows.get(focusedKey)?.node) rows.get(focusedKey)?.node.focus({ preventScroll: true });
  if (opening) {
    s.list.scrollTop = 0;
    // Ready for the keyboard straight away: arrows move, Enter copies.
    (s.list.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true });
    startClock();
  }
}

/* Times in the log stay fresh while it's open: only the "5m ago" text is touched. */
let clock = 0;
function startClock() {
  if (clock) return;
  clock = window.setInterval(() => {
    for (const node of Array.from(log.querySelectorAll<HTMLElement>('.err-when[data-at]'))) {
      const text = ago(Number(node.dataset.at));
      if (node.textContent !== text) node.textContent = text;
    }
  }, 15_000);
}
function stopClock() { if (clock) { clearInterval(clock); clock = 0; } }

function draw() {
  document.body.classList.toggle('off', !state.show);
  drawStack();
  drawLog();
}

on('state', (s: State) => { state = s; draw(); });
let flashTimer = 0;
on('copied', (c: { key: string; ok: boolean; ref?: string; count?: number }) => {
  flash = { key: c.key, ok: c.ok, text: c.ok ? (c.key === '*' ? t('core.errorLog.copiedCount', { count: c.count ?? 0 }) : t('core.errorLog.copied')) : t('core.errorLog.couldNotCopy') };
  drawLog();
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => { flash = null; drawLog(); }, 1800);
});
// /testerror page: a real error in this page, caught the same way any page's would be.
on('test', () => { setTimeout(() => { throw new Error('This is a test error from /testerror (UI page). Nothing is broken.'); }, 0); });

window.addEventListener('keydown', (e) => {
  if (!state.open) return;
  if (e.key === 'Escape' || e.key.toUpperCase() === state.key.toUpperCase()) { e.preventDefault(); send('close'); return; }
  const list = shell ? (Array.from(shell.list.children) as HTMLElement[]) : [];
  if (!list.length) return;
  const at = list.indexOf(document.activeElement as HTMLElement);
  const go = (i: number) => { const n = list[Math.max(0, Math.min(list.length - 1, i))]!; n.focus(); n.scrollIntoView({ block: 'nearest' }); };
  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); go(at < 0 ? 0 : at + 1); break;
    case 'ArrowUp': e.preventDefault(); go(at < 0 ? 0 : at - 1); break;
    case 'Home': e.preventDefault(); go(0); break;
    case 'End': e.preventDefault(); go(list.length - 1); break;
    case 'ArrowRight': case 'ArrowLeft': {
      const key = at >= 0 ? list[at]!.dataset.key : undefined;
      if (key) { e.preventDefault(); toggle(key, e.key === 'ArrowRight'); }
      break;
    }
  }
});
// A new language: redraw everything in it.
onLanguage(() => {
  for (const c of cards.values()) c.node.remove();
  cards.clear();
  shell = null;
  rows.clear();
  draw();
});

send('ready');
