/*
 * A dropdown drawn by the page itself.
 *
 * The browser's own <select> and <datalist> pop their lists up in a little window of the
 * browser's, and the game's web view doesn't draw those: in game a <select> looks like a box you
 * can't open. This one is plain elements, so it opens the same in game and in the web panel, and
 * it can do what a <select> can't: search as you type, a second line under each choice, headings.
 */
import { el, t } from '@spellbox/ui-kit';

export interface Choice {
  value: string;
  label: string;
  /** A quieter second bit: the item's id, a grade number, how many they hold. */
  sub?: string;
  /** Choices with the same group sit under one heading, in the order the groups first appear. */
  group?: string;
}

export interface PickerOptions {
  choices: Choice[];
  value?: string;
  placeholder?: string;
  /** Also take whatever they type, when nothing in the list matches it. */
  free?: boolean;
  onChange?: (value: string) => void;
}

export interface Picker {
  root: HTMLElement;
  get(): string;
  set(value: string): void;
  /** Swap the list (another job's ranks). Keeps the value when it's still there, else takes the first. */
  choices(list: Choice[], value?: string): void;
  focus(): void;
}

const T = (key: string, vars?: Record<string, string | number>) => t(`admin.ui.pick.${key}`, vars);
/** More than this and the list waits for a few letters rather than drawing a thousand rows. */
const MOST = 150;

let openOne: { close(): void } | null = null;
/** Whether a dropdown's list is showing (Escape closes it before anything else). */
export const pickerOpen = () => openOne !== null;
/** Shuts whichever list is open: the menu closed, the screen was rebuilt. */
export const closePickers = () => openOne?.close();

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function picker(o: PickerOptions): Picker {
  let list = o.choices;
  let value = o.value ?? '';
  // With a placeholder nothing is picked to begin with: "Pick an item", not whichever comes first.
  if (!o.free && !o.placeholder && !list.some((c) => c.value === value)) value = list[0]?.value ?? '';

  const text = el('span', { class: 'sbx-pick-text' });
  const button = el('button', { type: 'button', class: 'sbx-pick', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, text, el('i', { class: 'sbx-pick-caret' })) as HTMLButtonElement;
  const paint = () => {
    const c = list.find((x) => x.value === value);
    text.replaceChildren(...(c ? [c.label, c.sub ? el('small', {}, c.sub) : null] : [value || o.placeholder || T('choose')]).filter(Boolean) as (string | Node)[]);
    text.classList.toggle('empty', !c && !value);
    button.disabled = !list.length && !o.free;
  };
  paint();

  const search = el('input', { type: 'text', class: 'sbx-pick-search', placeholder: o.free ? T('searchOrType') : T('search'), maxlength: '64', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const rows = el('div', { class: 'sbx-pick-list', role: 'listbox' });
  const panel = el('div', { class: 'sbx-pick-panel' }, search, rows);
  let shown: { value: string; node: HTMLElement }[] = [];
  let at = -1;

  const choose = (v: string) => {
    const changed = v !== value;
    value = v;
    paint();
    close();
    button.focus();
    if (changed) o.onChange?.(v);
  };

  const mark = (i: number, scroll = true) => {
    at = shown.length ? Math.max(0, Math.min(i, shown.length - 1)) : -1;
    shown.forEach((s, n) => s.node.classList.toggle('at', n === at));
    if (scroll && at >= 0) {
      const n = shown[at]!.node;
      if (n.offsetTop < rows.scrollTop) rows.scrollTop = n.offsetTop - 4;
      else if (n.offsetTop + n.offsetHeight > rows.scrollTop + rows.clientHeight) rows.scrollTop = n.offsetTop + n.offsetHeight - rows.clientHeight + 4;
    }
  };

  function fill() {
    const q = fold(search.value.trim());
    const hits = q ? list.filter((c) => fold(`${c.label} ${c.sub ?? ''} ${c.value}`).includes(q)) : list;
    // The ones that start with what was typed come first: "lum" finds Lumos before Illuminate.
    const ranked = q ? [...hits].sort((a, b) => Number(fold(b.label).startsWith(q)) - Number(fold(a.label).startsWith(q))) : hits;
    const some = ranked.slice(0, MOST);
    const nodes: HTMLElement[] = [];
    shown = [];
    let group: string | undefined;
    for (const c of some) {
      if (!q && c.group !== group) { group = c.group; if (group) nodes.push(el('div', { class: 'sbx-pick-group' }, group)); }
      const n = el('button', { type: 'button', class: `sbx-pick-opt${c.value === value ? ' on' : ''}`, role: 'option', tabindex: '-1' }, el('span', {}, c.label), c.sub ? el('small', {}, c.sub) : null);
      const i = shown.length;
      n.addEventListener('click', () => choose(c.value));
      n.addEventListener('mousemove', () => { if (at !== i) mark(i, false); });
      shown.push({ value: c.value, node: n });
      nodes.push(n);
    }
    const typed = search.value.trim();
    if (o.free && typed && !list.some((c) => fold(c.label) === q || fold(c.value) === q)) {
      const n = el('button', { type: 'button', class: 'sbx-pick-opt free', role: 'option', tabindex: '-1' }, el('span', {}, T('use', { text: typed })));
      const i = shown.length;
      n.addEventListener('click', () => choose(typed));
      n.addEventListener('mousemove', () => { if (at !== i) mark(i, false); });
      shown.push({ value: typed, node: n });
      nodes.push(n);
    }
    if (!nodes.length) nodes.push(el('div', { class: 'sbx-pick-none' }, list.length ? T('noMatch') : T('empty')));
    if (ranked.length > some.length) nodes.push(el('div', { class: 'sbx-pick-none' }, T('more', { count: ranked.length - some.length })));
    rows.replaceChildren(...nodes);
    const current = shown.findIndex((s) => s.value === value);
    mark(q ? 0 : Math.max(0, current));
  }

  /** Under the button when there's room, above it when there isn't, never off the screen. */
  function place() {
    const r = button.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 220 && above > below;
    const room = Math.max(140, Math.min(380, up ? above : below));
    panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8))}px`;
    panel.style.width = `${Math.max(220, r.width)}px`;
    panel.style.maxHeight = `${room}px`;
    if (up) { panel.style.top = ''; panel.style.bottom = `${window.innerHeight - r.top + 4}px`; } else { panel.style.bottom = ''; panel.style.top = `${r.bottom + 4}px`; }
    panel.classList.toggle('up', up);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); button.focus(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(at + 1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); mark(at - 1); return; }
    if (e.key === 'PageDown') { e.preventDefault(); mark(at + 8); return; }
    if (e.key === 'PageUp') { e.preventDefault(); mark(at - 8); return; }
    if (e.key === 'Enter') {
      // Never the form behind it: Enter picks from the list.
      e.preventDefault(); e.stopImmediatePropagation();
      if (at >= 0 && shown[at]) choose(shown[at]!.value);
      return;
    }
    if (e.key === 'Tab') { close(); return; }
    // The tab shortcuts (1-6, /) are for when nobody is typing.
    e.stopPropagation();
  };
  const onDown = (e: MouseEvent) => { if (!panel.contains(e.target as Node) && !button.contains(e.target as Node)) close(); };
  const onScroll = (e: Event) => { if (!panel.contains(e.target as Node)) close(); };

  const me = { close };
  function open() {
    if (openOne === me) return;
    openOne?.close();
    openOne = me;
    search.value = '';
    // A short list needs no search box, unless typing is how you add your own.
    search.hidden = list.length <= 7 && !o.free;
    document.body.append(panel);
    fill();
    place();
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('open');
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    if (search.hidden) panel.focus(); else search.focus();
    const on = shown[at]?.node;
    if (on) rows.scrollTop = Math.max(0, on.offsetTop - rows.clientHeight / 2);
  }
  function close() {
    if (openOne !== me) return;
    openOne = null;
    panel.remove();
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('open');
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', close);
  }
  panel.tabIndex = -1;
  search.addEventListener('input', fill);
  button.addEventListener('click', () => (openOne === me ? close() : open()));
  button.addEventListener('keydown', (e) => {
    if (openOne === me) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
  });

  return {
    root: button,
    get: () => value,
    set(v) { value = v; paint(); },
    choices(next, v) {
      list = next;
      const want = v ?? value;
      value = list.some((c) => c.value === want) ? want : o.free ? want : o.placeholder ? '' : list[0]?.value ?? '';
      paint();
      if (openOne === me) fill();
    },
    focus: () => button.focus(),
  };
}
