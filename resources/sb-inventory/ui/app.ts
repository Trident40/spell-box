/* sb-inventory: the satchel screen.
   The client script sends 'open' / 'update' with the whole view, 'delta' with only what changed
   since (merged here), 'refused' with the reason, 'moved' after a take-all or stow, and 'close'.
   Everything the player does goes back as an event (move, quick, use, unequip, give, drop,
   destroy, side, sort, takeAll, stow) and the server answers. Nothing here decides anything.

   The page is built once when it opens. Updates after that only touch the slots, numbers and
   labels that changed, so a picture that's already showing never reloads, the search box keeps
   its text and focus, and the cell under the mouse stays the same element. */

import { $, el, glyph, language, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { formatCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { iconFor } from './icons.js';
import { forgetPicture, knownPicture, loadPicture } from './pictures.js';
import { applyDelta, learnIcons, type DeltaView, type ViewDelta } from '../server/delta.js';

useLocales(locales);

type GearSlot = 'head' | 'face' | 'neck' | 'hands' | 'back' | 'outfit' | 'wand';
interface Item {
  slot: number; name: string; label: string; count: number; weight: number; category: string; usable: boolean; gear?: GearSlot; description?: string; icons: string[];
  /** One is used up each time. */
  consume?: boolean;
  /** Flagged by its definition or metadata as something not to be caught with. */
  illicit?: boolean;
  /** Facts from the item's metadata: [what, value]. */
  notes?: [string, string | number][];
}
interface Side { key: string; kind: 'ground' | 'stash'; label: string; sub: string; size: number; items: Item[]; weight: number; maxWeight: number }
interface View {
  satchel: { size: number; items: Item[]; weight: number; maxWeight: number };
  equipment: Record<GearSlot, Item | null>;
  hotbar: number;
  purse: number;
  side: Side | null;
  nearby: { key: string; label: string }[];
  people: { id: number; name: string }[];
  keys?: (string | null)[];
  satchelKey?: string | null;
  rev?: number;
  /** Staff tools this player may open from the screen. */
  can?: { stashes?: boolean; wardrobe?: boolean };
}
type Loc = { in: 'satchel'; slot: number } | { in: 'gear'; slot: GearSlot } | { in: 'side'; slot: number };

/* Labels are locale keys (inventory.ui.*), looked up when drawn so a language change shows at once. */
const GEAR: { slot: GearSlot; side: 'l' | 'r' }[] = [
  { slot: 'head', side: 'l' },
  { slot: 'face', side: 'l' },
  { slot: 'neck', side: 'l' },
  { slot: 'hands', side: 'l' },
  { slot: 'back', side: 'r' },
  { slot: 'outfit', side: 'r' },
  { slot: 'wand', side: 'r' },
];
const FILTERS: { id: string; cats: string[] }[] = [
  { id: 'all', cats: [] },
  { id: 'wear', cats: ['clothing', 'wand'] },
  { id: 'eat', cats: ['food'] },
  { id: 'potion', cats: ['potion', 'ingredient'] },
  { id: 'paper', cats: ['book', 'document'] },
  { id: 'tool', cats: ['tool', 'valuable'] },
  { id: 'misc', cats: ['misc'] },
];
const FILTER_ICON: Record<string, string> = { all: 'misc', wear: 'back', eat: 'food', potion: 'potion', paper: 'book', tool: 'tool', misc: 'valuable' };
const CATS = ['clothing', 'wand', 'food', 'potion', 'ingredient', 'book', 'document', 'tool', 'valuable', 'misc'];

const root = $('#inventory');
/** What's drawn. Usually the same object as `truth`; for a moment after a drop it's our guess at the result. */
let v: View | null = null;
/** The view as the server last described it. Changes are merged into this, never into a guess. */
let truth: View | null = null;
/** Every picture list the server has sent, by item name (changes leave them off once seen). */
const iconLists = new Map<string, string[]>();
let filter = 'all';
let search = '';
let menu: { x: number; y: number; at: Loc } | null = null;
let dialog: null | { kind: 'split' | 'drop' | 'destroy' | 'give' | 'take'; at: Loc; item: Item; n: number; to?: number } = null;
/** The staff card (trunks & chests, wardrobe), when it's open. */
let staff: null | StaffState = null;
let tip: { item: Item; x: number; y: number; at: Loc } | null = null;
let mirrorOff = false;
let framing: 'full' | 'body' | 'head' = 'full';

/* ---------------- small helpers ---------------- */

let numberLang = '';
let kgFormat: Intl.NumberFormat[] = [];
const grams = (g: number) => {
  if (numberLang !== language()) {
    numberLang = language();
    let lang = numberLang === 'no' ? 'nb' : numberLang;
    try { new Intl.NumberFormat(lang); } catch { lang = 'en'; }
    kgFormat = [new Intl.NumberFormat(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 }), new Intl.NumberFormat(lang, { maximumFractionDigits: 0 })];
  }
  return g >= 1000 ? `${kgFormat[g >= 10_000 ? 1 : 0]!.format(g / 1000)} kg` : `${g} g`;
};
const sideKey = () => v?.side?.key;
const sameLoc = (a: Loc, b: Loc) => a.in === b.in && a.slot === b.slot;
const locId = (at: Loc) => `${at.in}:${at.slot}`;
const cat = (c: string) => t(`inventory.ui.cat.${CATS.includes(c) ? c : 'misc'}`);
const slotName = (s: GearSlot) => t(`inventory.slot.${s}`);
const shortCount = (n: number) => (n >= 1000 ? `${Math.floor(n / 1000)}k` : String(n));

/** Every item by where it is, rebuilt once per update so hovering and dragging never search lists. */
let index = new Map<string, Item>();
function reindex() {
  index = new Map();
  if (!v) return;
  for (const i of v.satchel.items) index.set(`satchel:${i.slot}`, i);
  for (const g of GEAR) { const i = v.equipment[g.slot]; if (i) index.set(`gear:${g.slot}`, i); }
  for (const i of v.side?.items ?? []) index.set(`side:${i.slot}`, i);
}
const itemAt = (at: Loc): Item | null => index.get(locId(at)) ?? null;

const locs = new WeakMap<Element, Loc>();
const locOf = (target: EventTarget | null): Loc | null => {
  const c = (target as HTMLElement | null)?.closest?.('[data-loc]') as HTMLElement | null;
  if (!c) return null;
  return locs.get(c) ?? (c.dataset.loc ? JSON.parse(c.dataset.loc) as Loc : null);
};
const tagLoc = <E extends HTMLElement>(e: E, at: Loc): E => { e.dataset.loc = JSON.stringify(at); locs.set(e, at); return e; };

const matches = (it: Item) => {
  const cats = FILTERS.find((f) => f.id === filter)?.cats ?? [];
  if (cats.length && !cats.includes(it.category)) return false;
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return it.label.toLowerCase().includes(q) || it.name.toLowerCase().includes(q) || cat(it.category).toLowerCase().includes(q) || (it.description ?? '').toLowerCase().includes(q);
};

/** What using it is called: you wear a hat, eat a pasty, drink a potion, read a book. */
const verbOf = (it: Item): string | null => {
  if (it.gear) return 'wear';
  if (!it.usable) return null;
  if (it.category === 'food') return 'eat';
  if (it.category === 'potion') return 'drink';
  if (it.category === 'book' || it.category === 'document') return 'read';
  return 'use';
};

/* ---------------- icons: the first picture that loads, else our own drawing ---------------- */

const setPicture = (box: HTMLElement, src: string, fresh: boolean, gone?: () => void) => {
  const img = new Image();
  img.alt = '';
  img.draggable = false;
  img.decoding = 'async';
  // A picture that goes missing after all (cache cleared mid-session): back to our own drawing, quietly.
  img.onerror = () => { gone?.(); if (box.contains(img)) { box.innerHTML = box.dataset.drawn ?? ''; box.classList.add('drawn'); } };
  img.src = src;
  if (fresh) img.className = 'fresh';
  box.classList.remove('drawn');
  box.replaceChildren(img);
};
function picture(item: Item, cls = 'pic'): HTMLElement {
  const box = el('div', { class: cls });
  const drawn = iconFor(item.gear ?? item.category);
  box.dataset.drawn = drawn;
  const known = knownPicture(item.name, item.icons);
  // Already found once (this visit or an earlier one): no placeholder, no fade, no searching.
  if (known) { setPicture(box, known, false, () => forgetPicture(item.name, item.icons)); return box; }
  // Our own drawing shows straight away; the picture swaps in if one arrives.
  box.innerHTML = drawn;
  box.classList.add('drawn');
  if (known === null || !item.icons.length) return box;
  loadPicture(item.name, item.icons, (src) => { if (box.isConnected) setPicture(box, src, true); });
  return box;
}

/* ---------------- cells: built once, repainted when what's in them changes ---------------- */

interface CellExtra { key?: string | null; hot?: number; socket?: string }
function cell(at: Loc, extra: CellExtra = {}): HTMLElement {
  const c = tagLoc(el('div', { class: `cell${at.in === 'gear' ? ' socket' : ''}` }), at);
  paint(c, null, extra);
  return c;
}

/** Fills a cell for an item (or none). Does nothing when it already shows exactly that. */
function paint(c: HTMLElement, item: Item | null, extra: CellExtra = {}) {
  const at = locs.get(c)!;
  const sig = item ? `${item.name}|${item.count}|${item.label}|${item.icons[0] ?? ''}|${item.weight}|${item.illicit ? 1 : 0}` : '';
  const full = `${sig}#${extra.hot ?? ''}${extra.key ?? ''}`;
  if (c.dataset.sig === full) return;
  const before = c.dataset.sig?.split('#')[0] ?? '';
  c.dataset.sig = full;
  c.classList.toggle('full', !!item);
  c.classList.toggle('flagged', !!item?.illicit);
  const kids: HTMLElement[] = [];
  if (item) {
    kids.push(picture(item));
    if (item.count > 1) kids.push(el('span', { class: 'count' }, shortCount(item.count)));
    if (at.in !== 'gear') kids.push(el('span', { class: 'wt' }, grams(item.weight * item.count)));
    // A small wax-red corner on anything you shouldn't be caught carrying.
    if (item.illicit) kids.push(el('i', { class: 'illicit', title: t('inventory.ui.tag.illicit') }));
  } else if (extra.socket) {
    const ghost = el('div', { class: 'pic drawn ghost' });
    ghost.innerHTML = iconFor(extra.socket);
    kids.push(ghost);
  }
  if (extra.hot) kids.push(el('span', { class: 'hot' }, extra.key ? extra.key.toUpperCase() : String(extra.hot)));
  c.replaceChildren(...kids);
  // Something new landed here, or the stack grew: a little glow so the eye finds it.
  const [wasName, wasCount] = before.split('|');
  if (item && glow && (wasName !== item.name || Number(wasCount) < item.count)) {
    c.classList.remove('landed');
    void c.offsetWidth;
    c.classList.add('landed');
  }
}

/* ---------------- asking the server ---------------- */

/** Where the last thing we asked for started, so a "no" can be shown on the slot it was about. */
let askedAt: Loc | null = null;
function act(event: string, payload: unknown, at: Loc | null = null) {
  askedAt = at;
  send(event, payload);
}
const cellAt = (at: Loc): HTMLElement | null => {
  if (at.in === 'satchel') return ui.satchelCells[at.slot - 1] ?? null;
  if (at.in === 'gear') return ui.sockets.get(at.slot)?.cell ?? null;
  return ui.sideCells[at.slot - 1] ?? null;
};
/** The slot shakes its head: a short red flicker on the thing that wouldn't do what was asked. */
function refuse(at: Loc | null) {
  const c = at ? cellAt(at) : null;
  if (!c) return;
  c.classList.remove('refused');
  void c.offsetWidth;
  c.classList.add('refused');
  setTimeout(() => c.classList.remove('refused'), 600);
}

/* ---------------- the screen ---------------- */

const overlay = el('div', { class: 'overlay' });
/** The staff card has its own layer: the overlay is rebuilt as the mouse moves, and that would take the cursor out of its text boxes. */
const staffLayer = el('div', { class: 'stafflayer' });
let built = false;
/** Off while the page is first filled, so opening doesn't make every slot glow. */
let glow = false;

/** References into the page, so updates go straight to what changed. */
const ui = {
  curtain: el('div', { class: 'curtain' }),
  slotsUsed: el('div', { class: 'sub' }),
  purse: el('b', {}),
  weight: null as unknown as HTMLElement,
  wNow: el('b', {}),
  wMax: el('span', {}),
  wPct: el('em', {}),
  wFree: el('div', { class: 'wfree' }),
  bar: el('div', { class: 'bar' }),
  barFill: el('i', {}),
  barAdd: el('i', { class: 'add' }),
  search: null as unknown as HTMLInputElement,
  satchelGrid: el('div', { class: 'grid' }),
  satchelCells: [] as HTMLElement[],
  sockets: new Map<GearSlot, { wrap: HTMLElement; cell: HTMLElement; label: HTMLElement }>(),
  hotbar: el('div', { class: 'hotbar' }),
  hotCells: [] as HTMLElement[],
  sidePanel: el('section', { class: 'panel side frame' }),
  sideShape: '',
  sideCells: [] as HTMLElement[],
  sideWeight: null as null | { now: HTMLElement; fill: HTMLElement; add: HTMLElement; bar: HTMLElement },
  msg: el('div', { class: 'msg' }),
};

function setMessage(m: string, kind: 'err' | 'ok' = 'err') {
  ui.msg.textContent = m;
  ui.msg.className = `msg ${kind}${m ? ' on' : ''}`;
  if (m) { ui.msg.classList.remove('shake'); void ui.msg.offsetWidth; if (kind === 'err') ui.msg.classList.add('shake'); }
}

/** Builds the whole page. Only on open, on a language change, or when the satchel's size changes. */
function build() {
  if (!v) return;
  const view = v;

  // Left: the satchel
  const searchBox = el('input', { class: 'search', type: 'text', placeholder: t('inventory.ui.search'), spellcheck: 'false' });
  searchBox.value = search;
  searchBox.oninput = () => { search = searchBox.value; applyFilter(); };
  searchBox.onkeydown = (e) => { if (e.key === 'Escape' && searchBox.value) { e.stopPropagation(); e.preventDefault(); search = searchBox.value = ''; applyFilter(); searchBox.blur(); } };
  ui.search = searchBox;
  const tabs = el('div', { class: 'tabs' }, ...FILTERS.map((f) => {
    const b = el('button', { class: `tab${filter === f.id ? ' on' : ''}`, type: 'button', title: t(`inventory.ui.filter.${f.id}`) });
    b.dataset.f = f.id;
    b.innerHTML = iconFor(FILTER_ICON[f.id], false);
    b.onclick = () => { filter = f.id; applyFilter(); };
    return b;
  }));
  const sortBtn = el('button', { class: 'tool-btn', type: 'button', title: t('inventory.ui.sortHint') }, glyph('refresh'), el('span', {}, t('inventory.ui.sort')));
  sortBtn.onclick = () => act('sort', { where: 'satchel' });

  ui.satchelCells = [];
  for (let s = 1; s <= view.satchel.size; s++) {
    ui.satchelCells.push(cell({ in: 'satchel', slot: s }, s <= view.hotbar ? { hot: s } : {}));
  }
  ui.satchelGrid.replaceChildren(...ui.satchelCells);
  ui.bar.replaceChildren(ui.barFill, ui.barAdd);
  ui.weight = el('div', { class: 'weight' },
    el('div', { class: 'wline' }, ui.wNow, ui.wMax, ui.wPct),
    ui.bar,
    ui.wFree,
  );
  const satchel = el('section', { class: 'panel satchel frame' },
    el('header', {},
      el('div', { class: 'crest' }, el('span', { class: 'glyph' })),
      el('div', { class: 'titles' }, el('h2', {}, t('inventory.ui.satchel')), ui.slotsUsed),
      el('div', { class: 'purse' }, el('span', {}, t('inventory.ui.purse')), ui.purse),
    ),
    ui.weight,
    el('div', { class: 'tools' }, el('div', { class: 'searchrow' }, searchBox, sortBtn), tabs),
    ui.satchelGrid,
  );
  satchel.querySelector('.crest .glyph')!.innerHTML = iconFor('satchel');

  // Middle: the looking glass, with gear sockets either side and the hotbar below
  ui.sockets.clear();
  const sockets = (s: 'l' | 'r') => el('div', { class: `sockets ${s}` }, ...GEAR.filter((g) => g.side === s).map((g) => {
    const c = cell({ in: 'gear', slot: g.slot }, { socket: g.slot });
    const label = el('b', {});
    const wrap = el('div', { class: `gear ${s}` }, c, el('div', { class: 'gl' }, el('span', {}, t(`inventory.ui.gear.${g.slot}`)), label));
    ui.sockets.set(g.slot, { wrap, cell: c, label });
    return wrap;
  }));
  const mirror = el('div', { class: `mirror${mirrorOff ? ' off' : ''}`, id: 'mirror' }, el('div', { class: 'glass' }), el('div', { class: 'arch' }));
  const turn = (by: number) => { const b = el('button', { class: 'rot', type: 'button', title: t(by < 0 ? 'inventory.ui.turnLeft' : 'inventory.ui.turnRight') }, glyph('turn', by < 0 ? 'flip' : '')); b.onclick = () => send('rotate', { by }); return b; };
  const frames = el('div', { class: 'framing' }, ...(['full', 'body', 'head'] as const).map((f) => {
    const b = el('button', { class: `fr${framing === f ? ' on' : ''}`, type: 'button' }, t(`inventory.ui.frame.${f}`));
    b.onclick = () => {
      framing = f;
      send('framing', { to: f });
      root.classList.toggle('zoomed', f !== 'full');
      for (const x of Array.from(root.querySelectorAll('.fr'))) x.classList.toggle('on', x === b);
    };
    return b;
  }));
  ui.hotCells = Array.from({ length: view.hotbar }, (_, i) => cell({ in: 'satchel', slot: i + 1 }, { hot: i + 1 }));
  ui.hotbar.replaceChildren(...ui.hotCells);
  const stage = el('section', { class: 'stage' },
    el('div', { class: 'stage-title' }, el('span', { class: 'ornament' }, t('inventory.ui.lookingGlass'))),
    el('div', { class: 'dressing' }, sockets('l'), mirror, sockets('r')),
    el('div', { class: 'turn' }, turn(-30), el('span', {}, t('inventory.ui.dragToTurn')), turn(30), frames),
    view.hotbar ? ui.hotbar : null,
  );

  // Right: whatever's nearby (filled by refresh)
  ui.sideShape = '';

  const footer = el('footer', {},
    el('div', { class: 'hints' },
      el('span', {}, el('kbd', {}, t('inventory.ui.key.drag')), ` ${t('inventory.ui.hint.move')}`), el('span', {}, el('kbd', {}, 'Shift'), ` ${t('inventory.ui.hint.half')}`),
      el('span', {}, el('kbd', {}, 'Shift'), ` ${t('inventory.ui.hint.quick')}`), el('span', {}, el('kbd', {}, t('inventory.ui.key.rightClick')), ` ${t('inventory.ui.hint.options')}`),
      el('span', {}, el('kbd', {}, t('inventory.ui.key.dblClick')), ` ${t('inventory.ui.hint.use')}`), el('span', {}, el('kbd', {}, '/'), ` ${t('inventory.ui.hint.search')}`),
      el('span', {}, el('kbd', {}, 'Esc'), ` ${t('inventory.ui.hint.close')}`),
    ),
    ui.msg,
    el('div', { class: 'credit' }, t('inventory.ui.credit')),
  );
  const close = el('button', { class: 'close', type: 'button', title: t('inventory.ui.closeEsc') }, glyph('close'));
  close.onclick = closeScreen;

  // The game draws the figure as a real body in the world, so a close-up overhangs the glass. The
  // curtain is a solid wall round the glass (behind the panels) that hides the overhang.
  ui.curtain = el('div', { class: 'curtain' });
  root.classList.toggle('zoomed', framing !== 'full');
  root.replaceChildren(el('div', { class: 'veil' }), ui.curtain, el('div', { class: 'layout' }, satchel, stage, ui.sidePanel), footer, close, overlay, staffLayer);
  built = true;
  glow = false;
  refresh();
  glow = true;
  requestAnimationFrame(reportMirror);
}

/** Brings the page up to date with `v`, touching only what changed. */
function refresh() {
  if (!v || !built) return;
  const view = v;
  reindex();
  if (ui.satchelCells.length !== view.satchel.size || ui.hotCells.length !== view.hotbar) { build(); return; }

  // Header and weight
  ui.slotsUsed.textContent = t('inventory.ui.slotsUsed', { used: view.satchel.items.length, size: view.satchel.size });
  ui.purse.textContent = formatCoins(view.purse, 'short', language());
  paintWeight();

  // Slots
  const keys = view.keys ?? [];
  for (let s = 1; s <= view.satchel.size; s++) {
    paint(ui.satchelCells[s - 1]!, itemAt({ in: 'satchel', slot: s }), s <= view.hotbar ? { hot: s, key: keys[s - 1] ?? null } : {});
  }
  for (let i = 0; i < ui.hotCells.length; i++) paint(ui.hotCells[i]!, itemAt({ in: 'satchel', slot: i + 1 }), { hot: i + 1, key: keys[i] ?? null });
  for (const g of GEAR) {
    const s = ui.sockets.get(g.slot)!;
    const it = view.equipment[g.slot];
    paint(s.cell, it, { socket: g.slot });
    s.wrap.classList.toggle('worn', !!it);
    s.label.textContent = it ? it.label : t('inventory.ui.nothing');
  }
  refreshSide();
  applyFilter();
  if (menu && !itemAt(menu.at)) menu = null;
  if (tip) { const now = itemAt(tip.at); tip = now ? { ...tip, item: now } : null; }
  renderOverlay();
}

/** The satchel's weight line and bar, with a preview of what's being dragged in. */
function paintWeight(adding = 0) {
  if (!v) return;
  const { weight, maxWeight } = v.satchel;
  ui.wNow.textContent = grams(weight + adding);
  ui.wMax.textContent = maxWeight ? ` ${t('inventory.ui.of', { max: grams(maxWeight) })}` : '';
  const pct = maxWeight ? Math.min(100, (weight / maxWeight) * 100) : 0;
  const after = maxWeight ? ((weight + adding) / maxWeight) * 100 : 0;
  ui.wPct.textContent = maxWeight ? `${Math.round(adding ? after : pct)}%` : '';
  ui.bar.hidden = !maxWeight;
  ui.barFill.style.width = `${pct}%`;
  ui.barAdd.style.left = `${pct}%`;
  ui.barAdd.style.width = `${Math.max(0, Math.min(100, after) - pct)}%`;
  const over = !!maxWeight && weight + adding > maxWeight;
  ui.bar.classList.toggle('heavy', pct > 90 && !adding);
  ui.bar.classList.toggle('over', over);
  ui.weight.classList.toggle('previewing', adding > 0);
  ui.wFree.textContent = maxWeight
    ? over ? t('inventory.ui.overBy', { w: grams(weight + adding - maxWeight) }) : t('inventory.ui.room', { w: grams(Math.max(0, maxWeight - weight - adding)) })
    : t('inventory.ui.noLimit');
  ui.wFree.classList.toggle('bad', over);
}

/** The side panel: rebuilt when it's a different place, otherwise only its slots and weight change. */
function refreshSide() {
  if (!v) return;
  const side = v.side;
  const panel = ui.sidePanel;
  const empty = !side || (side.kind === 'ground' && side.items.length === 0);
  const shape = JSON.stringify([side?.key, side?.kind, side?.label, side?.sub, side?.size, side?.maxWeight, empty, v.nearby, language(), v.can]);
  if (shape !== ui.sideShape) {
    ui.sideShape = shape;
    ui.sideCells = [];
    ui.sideWeight = null;
    panel.className = `panel side frame${side?.kind === 'stash' ? ' stash' : ''}`;
    const sideTabs = v.nearby.length > 1 ? el('div', { class: 'places' }, ...v.nearby.map((n) => {
      const b = el('button', { class: `place${side?.key === n.key ? ' on' : ''}`, type: 'button' }, n.label);
      b.onclick = () => send('side', { key: n.key });
      return b;
    })) : null;
    let body: HTMLElement;
    let actions: HTMLElement | null = null;
    // Staff only: place a trunk here, or name a piece of clothing, without typing a command.
    const staffBtn = v.can?.stashes || v.can?.wardrobe ? el('button', { class: 'tool-btn staff', type: 'button', title: t('inventory.ui.staff.hint'), 'aria-label': t('inventory.ui.staff.open') }, glyph('key')) : null;
    if (staffBtn) staffBtn.onclick = () => openStaff();
    if (!side) {
      body = el('div', { class: 'empty' }, el('div', { class: 'glyph' }), el('h3', {}, t('inventory.ui.nothingNearby')), el('p', {}, t('inventory.ui.nothingNearbyHint')));
    } else if (empty) {
      body = tagLoc(el('div', { class: 'empty drop' }, el('div', { class: 'glyph' }), el('h3', {}, t('inventory.ui.leaveHere')), el('p', {}, t('inventory.ui.leaveHereHint'))), { in: 'side', slot: 1 });
    } else {
      const g = el('div', { class: 'grid' });
      for (let s = 1; s <= side.size; s++) { const c = cell({ in: 'side', slot: s }); ui.sideCells.push(c); g.append(c); }
      let weight: HTMLElement | null = null;
      if (side.maxWeight) {
        const now = el('b', {}), fill = el('i', {}), add = el('i', { class: 'add' }), bar = el('div', { class: 'bar' }, fill, add);
        ui.sideWeight = { now, fill, add, bar };
        weight = el('div', { class: 'weight small' }, el('div', { class: 'wline' }, now, el('span', {}, ` ${t('inventory.ui.of', { max: grams(side.maxWeight) })}`)), bar);
      }
      const take = el('button', { class: 'tool-btn gold', type: 'button', title: t('inventory.ui.takeAllHint') }, glyph('bring'), el('span', {}, t('inventory.ui.takeAll')));
      take.onclick = () => act('takeAll', { side: sideKey() });
      const tidy = el('button', { class: 'tool-btn', type: 'button', title: t('inventory.ui.sortHint') }, glyph('refresh'), el('span', {}, t('inventory.ui.sort')));
      tidy.onclick = () => act('sort', { where: 'side', side: sideKey() });
      const stow = side.kind === 'stash' ? el('button', { class: 'tool-btn', type: 'button', title: t('inventory.ui.stowHint') }, glyph('box'), el('span', {}, t('inventory.ui.stow'))) : null;
      if (stow) stow.onclick = () => act('stow', { side: sideKey() });
      actions = el('div', { class: 'side-actions' }, take, stow, tidy);
      body = el('div', { class: 'sidebody' }, weight, g);
    }
    panel.replaceChildren(
      el('header', {},
        el('div', { class: 'crest' }, el('span', { class: 'glyph' })),
        el('div', { class: 'titles' }, el('h2', {}, side?.label ?? t('inventory.ui.nearby')), el('div', { class: 'sub' }, side?.sub ?? t('inventory.ui.nearbySub'))),
        staffBtn,
      ),
      ...[sideTabs, body, actions].filter((x): x is HTMLElement => !!x),
    );
    panel.querySelector('.crest .glyph')!.innerHTML = iconFor(side?.kind === 'stash' ? 'valuable' : 'ingredient');
    panel.querySelector('.empty .glyph')?.insertAdjacentHTML('beforeend', iconFor(side ? 'ingredient' : 'valuable'));
  }
  if (!side || empty) return;
  for (let s = 1; s <= ui.sideCells.length; s++) paint(ui.sideCells[s - 1]!, itemAt({ in: 'side', slot: s }));
  paintSideWeight();
}

function paintSideWeight(adding = 0) {
  const w = ui.sideWeight;
  const side = v?.side;
  if (!w || !side?.maxWeight) return;
  const pct = Math.min(100, (side.weight / side.maxWeight) * 100);
  const after = Math.min(100, ((side.weight + adding) / side.maxWeight) * 100);
  w.now.textContent = grams(side.weight + adding);
  w.fill.style.width = `${pct}%`;
  w.add.style.left = `${pct}%`;
  w.add.style.width = `${Math.max(0, after - pct)}%`;
  w.bar.classList.toggle('over', side.weight + adding > side.maxWeight);
}

/** Menus, dialogs and the tooltip live on their own layer, so hovering never rebuilds the screen. */
function renderOverlay() {
  const kids: HTMLElement[] = [];
  if (v && menu) kids.push(menuBox(menu));
  if (v && dialog) kids.push(dialogBox());
  if (v && tip && !menu && !dialog && !drag) kids.push(tipBox(tip));
  overlay.replaceChildren(...kids);
  // Keep the menu on screen: measured once it exists, nudged in if it spills over an edge.
  const ctx = overlay.querySelector<HTMLElement>('.ctx');
  if (ctx) {
    const r = ctx.getBoundingClientRect();
    if (r.right > innerWidth - 8) ctx.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`;
    if (r.bottom > innerHeight - 8) ctx.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
  }
  const tipEl = overlay.querySelector<HTMLElement>('.tip');
  if (tipEl && tip) { tipH = tipEl.offsetHeight; tipEl.style.top = `${tipPos(tip.x, tip.y).top}px`; }
  dialogFocus?.();
  dialogFocus = null;
}
let dialogFocus: (() => void) | null = null;

/** Search and the tabs only dim cells; no need to rebuild anything for that. */
function applyFilter() {
  if (!v) return;
  const q = search.trim() !== '' || filter !== 'all';
  let shown = 0;
  for (const c of ui.satchelCells) {
    const it = itemAt(locs.get(c)!);
    const hit = !!it && matches(it);
    if (hit) shown++;
    c.classList.toggle('dim', q && !!it && !hit);
    c.classList.toggle('hit', q && hit && search.trim() !== '');
  }
  ui.satchelGrid.classList.toggle('filtered', q);
  ui.satchelGrid.dataset.none = q && !shown ? t('inventory.ui.noMatch') : '';
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('.tab'))) b.classList.toggle('on', b.dataset.f === filter);
}

/* ---------------- the live figure ---------------- */

let lastRect = '';
function reportMirror() {
  const m = document.getElementById('mirror')?.querySelector('.glass');
  if (!m || root.hidden) return;
  const r = m.getBoundingClientRect();
  const rect = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  ui.curtain.style.cssText = `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px`;
  const key = JSON.stringify(rect);
  if (key === lastRect) return;
  lastRect = key;
  send('preview', { rect });
}
let resizeQueued = false;
window.addEventListener('resize', () => {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => { resizeQueued = false; lastRect = ''; reportMirror(); });
});

/* ---------------- right-click menu ---------------- */

function menuBox(m: { x: number; y: number; at: Loc }): HTMLElement {
  const it = itemAt(m.at);
  const box = el('div', { class: 'ctx', style: `left:${m.x}px;top:${m.y}px` });
  if (!it || !v) return box;
  const row = (label: string, fn: () => void, cls = '', hint = '') => {
    const b = el('button', { class: `row ${cls}`, type: 'button' }, el('span', {}, label), hint ? el('kbd', {}, hint) : null);
    b.onclick = (e) => { e.stopPropagation(); menu = null; fn(); renderOverlay(); };
    box.append(b);
  };
  const off = (label: string, why: string) => {
    box.append(el('div', { class: 'row off' }, el('span', {}, label), el('em', {}, why)));
  };
  box.append(el('div', { class: 'head' }, el('b', {}, it.label), el('span', {}, it.count > 1 ? `× ${it.count}` : '')));
  if (m.at.in === 'satchel') {
    const slot = m.at.slot;
    const verb = verbOf(it);
    if (verb) row(t(`inventory.ui.menu.${verb}`), () => act('use', { slot }, m.at), 'gold', t('inventory.ui.key.dblClick'));
    if (v.side) row(t('inventory.ui.menu.putIn', { place: v.side.label }), () => act('quick', { from: m.at, side: sideKey() }, m.at), '', 'Shift');
    if (it.count > 1) row(t('inventory.ui.menu.split'), () => { dialog = { kind: 'split', at: m.at, item: it, n: Math.floor(it.count / 2) }; });
    // Always on the menu, so nobody has to wonder where giving went: greyed out with the reason when no one is near.
    if (v.people.length) row(t('inventory.ui.menu.giveTo'), () => { dialog = { kind: 'give', at: m.at, item: it, n: 1, to: v!.people[0]!.id }; send('side', {}); });
    else off(t('inventory.ui.menu.giveTo'), t('inventory.ui.menu.noOneNear'));
    row(t(it.count > 1 ? 'inventory.ui.menu.dropSome' : 'inventory.ui.menu.drop'), () => { if (it.count > 1) dialog = { kind: 'drop', at: m.at, item: it, n: it.count }; else act('drop', { from: m.at }, m.at); });
    box.append(el('div', { class: 'sep' }));
    row(t('inventory.ui.menu.vanish'), () => { dialog = { kind: 'destroy', at: m.at, item: it, n: 1 }; }, 'danger');
  } else if (m.at.in === 'gear') {
    row(t('inventory.ui.menu.takeOff'), () => act('unequip', { slot: m.at.slot }, m.at), 'gold', t('inventory.ui.key.dblClick'));
    row(t('inventory.ui.menu.drop'), () => act('drop', { from: m.at }, m.at));
  } else {
    row(t('inventory.ui.menu.take'), () => act('quick', { from: m.at, side: sideKey() }, m.at), 'gold', t('inventory.ui.key.dblClick'));
    if (it.count > 1) row(t('inventory.ui.menu.takeSome'), () => { dialog = { kind: 'take', at: m.at, item: it, n: Math.ceil(it.count / 2) }; });
  }
  return box;
}

/* ---------------- how many / who to ---------------- */

function freeSlot(items: Item[], size: number, from = 1): number | null {
  const used = new Set(items.map((i) => i.slot));
  for (let s = from; s <= size; s++) if (!used.has(s)) return s;
  for (let s = 1; s < from; s++) if (!used.has(s)) return s;
  return null;
}
/** A free satchel slot, past the hotbar when there's one, so a split doesn't land on a hotkey. */
const freeSatchelSlot = () => (v ? freeSlot(v.satchel.items, v.satchel.size, v.hotbar + 1) : null);
const freeSideSlot = () => (v?.side ? freeSlot(v.side.items, v.side.size) : null);

function confirmDialog() {
  const d = dialog;
  if (!d) return;
  const n = d.n;
  if (d.kind === 'split') { const to = freeSatchelSlot(); if (to === null) flash(t('inventory.ui.noFreeSlot')); else act('move', { from: d.at, to: { in: 'satchel', slot: to }, count: n }, d.at); }
  if (d.kind === 'drop') act('drop', { from: d.at, count: n }, d.at);
  if (d.kind === 'destroy') act('destroy', { slot: d.at.slot, count: n }, d.at);
  if (d.kind === 'give' && d.to) act('give', { slot: d.at.slot, count: n, to: d.to }, d.at);
  if (d.kind === 'take') { const to = freeSatchelSlot(); if (to !== null) act('move', { from: d.at, to: { in: 'satchel', slot: to }, count: n, side: sideKey() }, d.at); else flash(t('inventory.satchelFull')); }
  dialog = null;
  renderOverlay();
}

function dialogBox(): HTMLElement {
  const d = dialog!;
  const max = d.kind === 'split' ? d.item.count - 1 : d.item.count;
  const range = el('input', { class: 'range', type: 'range', min: '1', max: String(Math.max(1, max)), value: String(Math.min(d.n, max)) });
  const num = el('input', { class: 'num', type: 'number', min: '1', max: String(Math.max(1, max)), value: String(Math.min(d.n, max)) });
  const weight = el('span', { class: 'qweight' });
  const set = (n: number) => {
    d.n = Math.max(1, Math.min(max, Math.floor(n) || 1));
    range.value = num.value = String(d.n);
    range.style.setProperty('--fill', `${max > 1 ? ((d.n - 1) / (max - 1)) * 100 : 100}%`);
    weight.textContent = grams(d.item.weight * d.n);
  };
  set(d.n);
  range.oninput = () => set(Number(range.value));
  num.oninput = () => set(Number(num.value));
  num.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); confirmDialog(); } };
  const quickPick = (label: string, n: number) => { const b = el('button', { class: 'pick', type: 'button' }, label); b.onclick = () => set(n); return b; };
  const go = el('button', { class: `btn btn-gold${d.kind === 'destroy' ? ' danger' : ''}`, type: 'button' }, t(`inventory.ui.verb.${d.kind}`));
  const back = el('button', { class: 'btn btn-ghost', type: 'button' }, t('inventory.ui.cancel'));
  back.onclick = () => { dialog = null; renderOverlay(); };
  go.onclick = confirmDialog;
  // Whoever was picked has walked off: fall back to whoever is still here.
  if (d.kind === 'give' && !v!.people.some((p) => p.id === d.to)) d.to = v!.people[0]?.id;
  if (d.kind === 'give') go.disabled = !d.to;
  const people = d.kind === 'give' ? el('div', { class: 'people' }, ...(v!.people.length ? [] : [el('p', { class: 'nobody' }, t('inventory.ui.menu.noOneNear'))]), ...v!.people.map((p) => {
    const b = el('button', { class: `who${d.to === p.id ? ' on' : ''}`, type: 'button' }, el('b', {}, p.name), el('span', {}, `#${p.id}`));
    b.onclick = () => { d.to = p.id; go.disabled = false; for (const x of Array.from(overlay.querySelectorAll('.who'))) x.classList.toggle('on', x === b); };
    return b;
  })) : null;
  dialogFocus = () => { if (max > 1) { num.focus(); num.select(); } else go.focus(); };
  return el('div', { class: 'modal' }, el('div', { class: 'qcard frame' },
    el('div', { class: 'big' }, picture(d.item, 'pic hero')),
    el('h3', {}, t(`inventory.ui.dialog.${d.kind}`)),
    d.kind === 'give' ? el('p', { class: 'who-hint' }, t('inventory.ui.giveHint')) : null,
    el('p', { class: 'what' }, d.item.label, d.item.count > 1 ? el('span', { class: 'have' }, ` · ${t('inventory.ui.youHave', { n: d.item.count })}`) : null),
    people,
    d.kind === 'destroy' ? el('p', { class: 'warn' }, t('inventory.ui.evanesco')) : null,
    max > 1 ? el('div', { class: 'qty' }, range, num) : null,
    max > 1 ? el('div', { class: 'picks' }, quickPick('1', 1), quickPick(t('inventory.ui.half'), Math.max(1, Math.floor(max / 2))), quickPick(t('inventory.ui.all'), max), weight) : null,
    el('div', { class: 'actions' }, back, go),
  ));
}

/* ---------------- tooltip ---------------- */

const TIP_W = 280;
/** Beside the pointer, flipped to the other side near the right edge and lifted clear of the bottom (it's as tall as its text). */
let tipH = 240;
const tipPos = (x: number, y: number) => ({ left: x + TIP_W + 24 > innerWidth ? x - TIP_W - 14 : x + 18, top: Math.max(8, Math.min(y + 14, innerHeight - tipH - 10)) });
function tipBox(tp: { item: Item; x: number; y: number; at: Loc }): HTMLElement {
  const i = tp.item;
  const { left, top } = tipPos(tp.x, tp.y);
  const hot = tp.at.in === 'satchel' && v && tp.at.slot <= v.hotbar ? (v.keys?.[tp.at.slot - 1] ?? String(tp.at.slot)).toUpperCase() : null;
  const verb = verbOf(i);
  const action = tp.at.in === 'gear' ? t('inventory.ui.dblTakeOff') : tp.at.in === 'side' ? t('inventory.ui.dblTake') : verb ? t(`inventory.ui.dbl.${verb}`) : '';
  // What it's for, in a line of small tags: the part a new player can't guess from a picture.
  const tags: HTMLElement[] = [];
  if (i.illicit) tags.push(el('span', { class: 'ttag bad' }, t('inventory.ui.tag.illicit')));
  if (verb && tp.at.in !== 'gear') tags.push(el('span', { class: 'ttag' }, t(`inventory.ui.tag.${verb}`)));
  if (i.consume) tags.push(el('span', { class: 'ttag quiet' }, t('inventory.ui.tag.usedUp')));
  const notes = (i.notes ?? []).map(([k, val]) => el('div', { class: 'tnote' },
    el('span', {}, t(`inventory.ui.note.${k}`)),
    el('b', {}, typeof val === 'number' && (k === 'durability' || k === 'quality') ? `${val}%` : String(val)),
  ));
  return el('div', { class: `tip${i.illicit ? ' illicit' : ''}`, style: `left:${left}px;top:${top}px` },
    el('div', { class: 'tcat' }, i.gear ? `${cat(CATS.includes(i.category) ? i.category : 'clothing')} · ${slotName(i.gear)}` : cat(i.category), tp.at.in === 'gear' ? el('span', { class: 'tag' }, t('inventory.ui.worn')) : null),
    el('h4', {}, i.label),
    tags.length ? el('div', { class: 'ttags' }, ...tags) : null,
    i.description ? el('p', {}, i.description) : null,
    i.illicit ? el('p', { class: 'twarn' }, t('inventory.ui.illicitHint')) : null,
    notes.length ? el('div', { class: 'tnotes' }, ...notes) : null,
    el('div', { class: 'tmeta' },
      el('span', {}, i.count > 1 ? `${i.count} × ${grams(i.weight)} = ${grams(i.weight * i.count)}` : grams(i.weight)),
      hot ? el('span', { class: 'hotkey' }, t('inventory.ui.onHotbar', { key: hot })) : null,
    ),
    action ? el('div', { class: 'thint' }, action) : null,
  );
}

/* ---------------- dragging ---------------- */

let drag: null | { from: Loc; item: Item; x0: number; y0: number; half: boolean; shift: boolean; ghost?: HTMLElement; started: boolean; x: number; y: number; over: HTMLElement | null } = null;
let dragFrame = 0;
let hoverAt: Loc | null = null;

root.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (menu && !(e.target as HTMLElement).closest('.ctx')) { menu = null; renderOverlay(); return; }
  const at = locOf(e.target);
  const it = at ? itemAt(at) : null;
  if (!at || !it || dialog) return;
  if (e.ctrlKey) { act('quick', { from: at, side: sideKey() }, at); return; }
  e.preventDefault();
  drag = { from: at, item: it, x0: e.clientX, y0: e.clientY, half: e.shiftKey && it.count > 1, shift: e.shiftKey, started: false, x: e.clientX, y: e.clientY, over: null };
});

const mirrorDrag = { on: false, x: 0, pending: 0, queued: false };
/** Turning the figure: at most one message a frame, however fast the mouse moves. */
function turnBy(dx: number) {
  mirrorDrag.pending += dx;
  if (mirrorDrag.queued) return;
  mirrorDrag.queued = true;
  requestAnimationFrame(() => {
    mirrorDrag.queued = false;
    const by = Math.round(mirrorDrag.pending * 0.6);
    mirrorDrag.pending = 0;
    if (by) send('rotate', { by });
  });
}
root.addEventListener('pointerdown', (e) => {
  if (e.button === 0 && (e.target as HTMLElement).closest('#mirror')) { mirrorDrag.on = true; mirrorDrag.x = e.clientX; }
});

const dragCount = (d: NonNullable<typeof drag>) => (d.half ? Math.ceil(d.item.count / 2) : d.item.count);

/** Grams this drag would add to the satchel (when it comes from elsewhere) or to the open trunk. */
function dragLoad(d: NonNullable<typeof drag>, to: Loc | null): { satchel: number; side: number } {
  const w = d.item.weight * dragCount(d);
  if (!to) return { satchel: 0, side: 0 };
  if (to.in === 'satchel' && d.from.in !== 'satchel') return { satchel: w, side: 0 };
  if (to.in === 'side' && d.from.in !== 'side') return { satchel: 0, side: w };
  return { satchel: 0, side: 0 };
}

/** Would the server say no to this drop? Only the cases we can tell for sure: wrong socket, too heavy. */
function badDrop(d: NonNullable<typeof drag>, to: Loc): boolean {
  if (!v) return false;
  if (to.in === 'gear') return d.item.gear !== to.slot;
  const there = itemAt(to);
  const merges = !!there && there.name === d.item.name;
  const load = dragLoad(d, to);
  if (load.satchel && v.satchel.maxWeight && !there) return v.satchel.weight + load.satchel > v.satchel.maxWeight;
  if (load.side && v.side?.maxWeight && !there) return v.side.weight + load.side > v.side.maxWeight;
  return false;
}

/** All the work of a drag move happens once a frame, however many pointer events arrive. */
function dragTick() {
  dragFrame = 0;
  const d = drag;
  if (!d?.started || !d.ghost) return;
  d.ghost.style.transform = `translate(${d.x - 36}px, ${d.y - 36}px) rotate(-4deg) scale(1.06)`;
  const hit = (document.elementFromPoint(d.x, d.y) as HTMLElement | null)?.closest('[data-loc]') as HTMLElement | null;
  if (hit === d.over) return;
  d.over?.classList.remove('over', 'bad');
  d.over = hit;
  const to = hit ? locOf(hit) : null;
  if (hit && to) hit.classList.add('over', ...(badDrop(d, to) ? ['bad'] : []));
  const load = dragLoad(d, to);
  paintWeight(load.satchel);
  paintSideWeight(load.side);
}

window.addEventListener('pointermove', (e) => {
  if (mirrorDrag.on) {
    const dx = e.clientX - mirrorDrag.x;
    if (dx) { turnBy(dx); mirrorDrag.x = e.clientX; }
  }
  if (!drag) {
    const at = locOf(e.target);
    hoverAt = at;
    const it = at ? itemAt(at) : null;
    const was = tip;
    tip = it && at ? { item: it, x: e.clientX, y: e.clientY, at } : null;
    if (!!was !== !!tip || (was && tip && (was.item.name !== tip.item.name || !sameLoc(was.at, tip.at)))) renderOverlay();
    else if (tip) {
      const box = overlay.querySelector('.tip') as HTMLElement | null;
      if (box) { const p = tipPos(tip.x, tip.y); box.style.left = `${p.left}px`; box.style.top = `${p.top}px`; }
    }
    return;
  }
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (!drag.started && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
  if (!drag.started) {
    drag.started = true;
    tip = null;
    renderOverlay();
    const n = dragCount(drag);
    drag.ghost = el('div', { class: 'dragghost' }, picture(drag.item), n > 1 ? el('span', { class: 'count' }, shortCount(n)) : null);
    document.body.append(drag.ghost);
    root.classList.add('dragging');
    for (const c of Array.from(root.querySelectorAll<HTMLElement>('[data-loc]'))) {
      const at = locs.get(c);
      if (at && sameLoc(at, drag.from)) c.classList.add('lifted');
    }
    // The socket it belongs in glows; the others go quiet.
    for (const [slot, s] of ui.sockets) s.cell.classList.add(drag.item.gear === slot ? 'wants' : 'nope');
  }
  if (!dragFrame) dragFrame = requestAnimationFrame(dragTick);
});

function endDrag() {
  for (const c of Array.from(root.querySelectorAll('.lifted, .wants, .nope, .over'))) c.classList.remove('lifted', 'wants', 'nope', 'over', 'bad');
  root.classList.remove('dragging');
  paintWeight();
  paintSideWeight();
}

window.addEventListener('pointerup', (e) => {
  mirrorDrag.on = false;
  const d = drag;
  drag = null;
  if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
  if (!d) return;
  // Shift and a plain click (no drag): straight to the other side, like Ctrl + click.
  if (!d.started) { if (d.shift) act('quick', { from: d.from, side: sideKey() }, d.from); return; }
  const target = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
  let to = locOf(target);
  if (to && to.in === 'side' && target?.closest('.empty.drop')) to = { in: 'side', slot: freeSideSlot() ?? 1 };
  // Let go over nothing: the picture floats back where it came from.
  if (!to || sameLoc(to, d.from)) { returnGhost(d); endDrag(); refresh(); return; }
  const count = d.half ? Math.ceil(d.item.count / 2) : undefined;
  const wrong = to.in === 'gear' ? (d.item.gear ? (to.slot !== d.item.gear ? t('inventory.ui.goesIn', { slot: slotName(d.item.gear) }) : null) : t('inventory.ui.cantWear')) : null;
  if (wrong) { returnGhost(d); endDrag(); refresh(); flash(wrong); refuse(to); return; }
  d.ghost?.remove();
  act('move', { from: d.from, to, ...(count ? { count } : {}), side: sideKey() }, to);
  endDrag();
  // Show it where it was dropped straight away; the server's answer follows and has the last word.
  guessMove(d.from, to, count);
  refresh();
});

/** Floats the dragged picture back to its own slot instead of making it vanish. */
function returnGhost(d: NonNullable<typeof drag>) {
  const g = d.ghost;
  if (!g) return;
  const home = root.querySelector<HTMLElement>(`[data-loc='${JSON.stringify(d.from)}']`)?.getBoundingClientRect();
  if (!home) { g.remove(); return; }
  g.classList.add('home');
  g.style.transform = `translate(${home.left + home.width / 2 - 36}px, ${home.top + home.height / 2 - 36}px) scale(.9)`;
  setTimeout(() => g.remove(), 200);
}

/* ---------------- clicks ---------------- */

root.addEventListener('dblclick', (e) => {
  const at = locOf(e.target);
  const it = at ? itemAt(at) : null;
  if (!at || !it) return;
  if (e.shiftKey || e.ctrlKey) return; // those clicks already moved it
  if (at.in === 'satchel' && (it.usable || it.gear)) act('use', { slot: at.slot }, at);
  else if (at.in === 'gear') act('unequip', { slot: at.slot }, at);
  else if (at.in === 'side') act('quick', { from: at, side: sideKey() }, at);
});

root.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const at = locOf(e.target);
  if (!at || !itemAt(at)) { if (menu) { menu = null; renderOverlay(); } return; }
  menu = { x: e.clientX, y: e.clientY, at };
  tip = null;
  renderOverlay();
});

/* ---------------- staff: trunks & chests, and the wardrobe ---------------- */

interface StashRow { id: string; label: string; personal: boolean; slots: number; maxWeight: number; job?: string; house?: string; stage?: string; away: number | null }
interface GearRow { id: string; slot: GearSlot | null; name: string; item?: string }
interface StaffState {
  tab: 'trunks' | 'wardrobe';
  stashes: StashRow[] | null;
  jobs: { name: string; label: string }[];
  houses: string[];
  form: { label: string; slots: number; personal: boolean; kg: number; house: string; job: string; stage: string };
  /** The trunk whose Remove was pressed once: the next press does it. */
  sure: string | null;
  filter: string;
  gear: GearRow[] | null;
  worn: GearRow[];
  total: number;
  found: number;
  callIt: string;
}

/* Questions for the server go out numbered and come back under the same number. */
let askSeq = 0;
const asking = new Map<number, (r: any) => void>();
const ask = (name: string, input?: unknown) => new Promise<any>((done) => {
  const id = ++askSeq;
  asking.set(id, done);
  send('ask', { id, name, input });
  setTimeout(() => { if (asking.delete(id)) done({ ok: false, key: 'inventory.ui.wentWrong' }); }, 8000);
});
on('answer', ({ id, result }: { id: number; result: unknown }) => { const f = asking.get(id); asking.delete(id); f?.(result); });
const why = (r: { reason?: string; key?: string }) => r.reason ?? t(r.key ?? 'inventory.ui.didntWork');

/** The parts of the card that change after it's built. */
let staffUi: null | { note: HTMLElement; list: HTMLElement; results: HTMLElement; worn: HTMLElement; count: HTMLElement } = null;

function closeStaff() {
  if (!staff) return;
  staff = null;
  staffUi = null;
  staffLayer.replaceChildren();
}
function staffNote(text: string, kind: 'ok' | 'err' = 'ok') {
  if (!staffUi) return;
  staffUi.note.textContent = text;
  staffUi.note.className = `snote ${kind}${text ? ' on' : ''}`;
}

function openStaff(tab?: 'trunks' | 'wardrobe') {
  if (!v?.can) return;
  menu = null; dialog = null; tip = null;
  renderOverlay();
  staff = {
    tab: tab ?? (v.can.stashes ? 'trunks' : 'wardrobe'), stashes: null, jobs: [], houses: [],
    form: { label: '', slots: 30, personal: true, kg: 0, house: '', job: '', stage: '' },
    sure: null, filter: '', gear: null, worn: [], total: 0, found: 0, callIt: '',
  };
  drawStaff();
}

function drawStaff() {
  const st = staff;
  if (!st || !v) return;
  const can = v.can ?? {};
  const tabBtn = (id: 'trunks' | 'wardrobe') => {
    const b = el('button', { class: `place${st.tab === id ? ' on' : ''}`, type: 'button' }, t(`inventory.ui.staff.tab.${id}`));
    b.onclick = () => { st.tab = id; st.sure = null; drawStaff(); };
    return b;
  };
  const note = el('div', { class: 'snote' });
  const list = el('div', { class: 'slist' });
  const results = el('div', { class: 'slist' });
  const worn = el('div', { class: 'slist worn' });
  const count = el('span', { class: 'scount' });
  staffUi = { note, list, results, worn, count };
  const shut = el('button', { class: 'close', type: 'button', title: t('inventory.ui.closeEsc') }, glyph('close'));
  shut.onclick = closeStaff;
  const body = st.tab === 'trunks' ? trunksTab(st) : wardrobeTab(st);
  const modal = el('div', { class: 'modal' }, el('div', { class: 'scard frame' },
    shut,
    el('h3', {}, t('inventory.ui.staff.title')),
    can.stashes && can.wardrobe ? el('div', { class: 'places' }, tabBtn('trunks'), tabBtn('wardrobe')) : null,
    body,
    note,
  ));
  // A click on the dark outside the card closes it, like the other cards.
  modal.onpointerdown = (e) => { if (e.target === modal) closeStaff(); };
  staffLayer.replaceChildren(modal);
  if (st.tab === 'trunks') { fillTrunks(); if (!st.stashes) void loadTrunks(); } else { fillGear(); if (!st.gear) void loadGear(); }
}

const field = (label: string, control: HTMLElement, cls = '') => el('label', { class: `field ${cls}` }, el('span', {}, label), control);
const pick = (options: [string, string][], value: string, change: (v: string) => void) => {
  const sel = el('select', { class: 'input' }, ...options.map(([val, label]) => { const o = el('option', { value: val }, label); if (val === value) o.selected = true; return o; }));
  sel.onchange = () => change(sel.value);
  return sel;
};

function trunksTab(st: StaffState): HTMLElement {
  const f = st.form;
  const name = el('input', { class: 'input', type: 'text', maxlength: '64', placeholder: t('inventory.ui.staff.namePh'), spellcheck: 'false' });
  name.value = f.label;
  name.oninput = () => { f.label = name.value; };
  const slots = el('input', { class: 'input', type: 'number', min: '1', max: '200' });
  slots.value = String(f.slots);
  slots.oninput = () => { f.slots = Math.max(1, Math.min(200, Math.floor(Number(slots.value)) || 1)); };
  const kg = el('input', { class: 'input', type: 'number', min: '0', max: '10000' });
  kg.placeholder = t('inventory.ui.staff.noLimit');
  kg.value = f.kg ? String(f.kg) : '';
  kg.oninput = () => { f.kg = Math.max(0, Math.min(10_000, Number(kg.value) || 0)); };
  const kind = el('div', { class: 'seg' }, ...([true, false] as const).map((personal) => {
    const b = el('button', { class: `fr${f.personal === personal ? ' on' : ''}`, type: 'button' }, t(personal ? 'inventory.ui.staff.personal' : 'inventory.ui.staff.shared'));
    b.onclick = () => { f.personal = personal; for (const x of Array.from(kind.children)) x.classList.toggle('on', x === b); hint.textContent = t(personal ? 'inventory.ui.staff.personalHint' : 'inventory.ui.staff.sharedHint'); };
    return b;
  }));
  const hint = el('p', { class: 'shint' }, t(f.personal ? 'inventory.ui.staff.personalHint' : 'inventory.ui.staff.sharedHint'));
  const anyone = t('inventory.ui.staff.anyone');
  const house = pick([['', anyone], ...st.houses.map((h): [string, string] => [h, h])], f.house, (x) => { f.house = x; });
  const job = pick([['', anyone], ...st.jobs.map((j): [string, string] => [j.name, j.label])], f.job, (x) => { f.job = x; });
  const stage = pick([['', anyone], ['student', t('inventory.ui.staff.students')], ['graduate', t('inventory.ui.staff.graduates')]], f.stage, (x) => { f.stage = x; });
  const go = el('button', { class: 'btn btn-gold', type: 'button' }, t('inventory.ui.staff.place'));
  go.onclick = async () => {
    if (!f.label.trim()) { staffNote(t('inventory.staff.needsName'), 'err'); name.focus(); return; }
    go.disabled = true;
    const r = await ask('stashPlace', {
      label: f.label.trim(), slots: f.slots, personal: f.personal, maxWeight: Math.round(f.kg * 1000),
      ...(f.house ? { house: f.house } : {}), ...(f.job ? { job: f.job } : {}), ...(f.stage ? { stage: f.stage } : {}),
    });
    go.disabled = false;
    if (!staff) return;
    if (!r.ok) { staffNote(why(r), 'err'); return; }
    staffNote(t('inventory.ui.staff.placed', { name: f.label.trim() }));
    f.label = name.value = '';
    void loadTrunks();
  };
  name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } };
  return el('div', { class: 'sbody' },
    el('p', { class: 'slead' }, t('inventory.ui.staff.trunksLead')),
    el('div', { class: 'sform' },
      field(t('inventory.ui.staff.name'), name, 'wide'),
      field(t('inventory.ui.staff.slots'), slots),
      field(t('inventory.ui.staff.limit'), kg),
      el('div', { class: 'field wide' }, el('span', {}, t('inventory.ui.staff.kind')), kind),
      field(t('inventory.ui.staff.house'), house),
      field(t('inventory.ui.staff.job'), job),
      el('div', { class: 'field wide' }, hint),
      field(t('inventory.ui.staff.stage'), stage),
      el('div', { class: 'field go' }, go),
    ),
    el('h4', {}, t('inventory.ui.staff.placedTitle')),
    staffUi!.list,
  );
}

async function loadTrunks() {
  const r = await ask('stashes');
  if (!staff) return;
  if (!r.ok) { staffNote(why(r), 'err'); staff.stashes = []; fillTrunks(); return; }
  const fresh = !staff.jobs.length && r.jobs.length;
  staff.stashes = r.stashes; staff.jobs = r.jobs; staff.houses = r.houses;
  // The house and job lists arrive with the first answer: draw the form again with them in.
  if (fresh && staff.tab === 'trunks') { const keep = staffUi?.note.textContent ?? ''; drawStaff(); if (keep) staffNote(keep); return; }
  fillTrunks();
}

function fillTrunks() {
  const st = staff;
  if (!st || !staffUi) return;
  if (!st.stashes) { staffUi.list.replaceChildren(el('p', { class: 'sempty' }, t('inventory.ui.staff.loading'))); return; }
  if (!st.stashes.length) { staffUi.list.replaceChildren(el('p', { class: 'sempty' }, t('inventory.ui.staff.none'))); return; }
  staffUi.list.replaceChildren(...st.stashes.map((d) => {
    const who = [d.house, d.job ? st.jobs.find((j) => j.name === d.job)?.label ?? d.job : null, d.stage === 'student' ? t('inventory.ui.staff.students') : d.stage === 'graduate' ? t('inventory.ui.staff.graduates') : null].filter(Boolean).join(' · ');
    const rm = el('button', { class: `tool-btn${st.sure === d.id ? ' danger' : ''}`, type: 'button' }, t(st.sure === d.id ? 'inventory.ui.staff.sure' : 'inventory.ui.staff.remove'));
    rm.onclick = async () => {
      if (st.sure !== d.id) { st.sure = d.id; fillTrunks(); return; }
      st.sure = null;
      rm.disabled = true;
      const r = await ask('stashRemove', d.id);
      if (!staff) return;
      if (!r.ok) staffNote(why(r), 'err'); else staffNote(t('inventory.ui.staff.removed', { name: d.label }));
      void loadTrunks();
    };
    return el('div', { class: 'srow' },
      el('div', { class: 'sname' }, el('b', {}, d.label), el('code', {}, d.id)),
      el('div', { class: 'smeta' },
        el('span', {}, `${t(d.personal ? 'inventory.ui.staff.personal' : 'inventory.ui.staff.shared')} · ${t('inventory.ui.staff.nSlots', { n: d.slots })}${d.maxWeight ? ` · ${grams(d.maxWeight)}` : ''}`),
        who ? el('span', { class: 'swho' }, who) : null,
      ),
      el('span', { class: 'saway' }, d.away === null ? t('inventory.ui.staff.elsewhere') : t('inventory.ui.staff.metres', { n: d.away })),
      el('div', { class: 'sacts' }, rm),
    );
  }));
}

let gearTimer = 0;
function wardrobeTab(st: StaffState): HTMLElement {
  const search = el('input', { class: 'search', type: 'text', maxlength: '48', placeholder: t('inventory.ui.staff.gearSearch'), spellcheck: 'false' });
  search.value = st.filter;
  search.oninput = () => { st.filter = search.value; clearTimeout(gearTimer); gearTimer = window.setTimeout(() => { void loadGear(); }, 280); };
  const callIt = el('input', { class: 'input', type: 'text', maxlength: '64', placeholder: t('inventory.ui.staff.callItPh'), spellcheck: 'false' });
  callIt.value = st.callIt;
  callIt.oninput = () => { st.callIt = callIt.value; };
  const check = el('button', { class: 'tool-btn', type: 'button', title: t('inventory.ui.staff.checkHint') }, glyph('refresh'), el('span', {}, t('inventory.ui.staff.check')));
  check.onclick = async () => {
    check.disabled = true;
    const r = await ask('wardrobeCheck');
    check.disabled = false;
    if (!staff) return;
    if (!r.ok) staffNote(why(r), 'err');
    else if (r.problems.length) staffNote(t('inventory.ui.staff.checkBad', { what: r.problems.join(' · ') }), 'err');
    else staffNote(t('inventory.ui.staff.checkOk'));
  };
  return el('div', { class: 'sbody' },
    el('p', { class: 'slead' }, t('inventory.ui.staff.wardrobeLead')),
    el('div', { class: 'shead' }, el('h4', {}, t('inventory.ui.staff.wearing')), check),
    staffUi!.worn,
    el('div', { class: 'shead' }, el('h4', {}, t('inventory.ui.staff.gameList')), staffUi!.count),
    el('div', { class: 'sform two' }, search, callIt),
    staffUi!.results,
  );
}

async function loadGear() {
  const asked = staff?.filter ?? '';
  const r = await ask('wardrobe', asked);
  if (!staff || staff.filter !== asked) return; // typed on since: a newer answer is coming
  if (!r.ok) { staffNote(why(r), 'err'); staff.gear = []; fillGear(); return; }
  staff.gear = r.ids; staff.worn = r.worn; staff.total = r.total; staff.found = r.found;
  fillGear();
}

function gearRow(st: StaffState, g: GearRow): HTMLElement {
  const add = (give: boolean) => async (e: Event) => {
    const b = e.currentTarget as HTMLButtonElement;
    if (!g.slot) return;
    b.disabled = true;
    const r = await ask('wardrobeAdd', { slot: g.slot, id: g.id, give, ...(!g.item && st.callIt.trim() ? { label: st.callIt.trim() } : {}) });
    b.disabled = false;
    if (!staff) return;
    if (!r.ok) { staffNote(why(r), 'err'); return; }
    staffNote(t(give ? 'inventory.ui.staff.gave' : 'inventory.ui.staff.added', { name: r.label }));
    void loadGear();
  };
  const make = !g.item && g.slot ? el('button', { class: 'tool-btn', type: 'button', title: t('inventory.ui.staff.makeHint') }, t('inventory.ui.staff.make')) : null;
  if (make) make.onclick = add(false);
  const give = g.slot ? el('button', { class: 'tool-btn gold', type: 'button' }, t('inventory.ui.staff.give')) : null;
  if (give) give.onclick = add(true);
  return el('div', { class: 'srow gearrow' },
    el('div', { class: 'sname' }, el('b', {}, g.name || g.id), el('code', {}, g.id)),
    el('div', { class: 'smeta' }, el('span', {}, g.slot ? t(`inventory.ui.gear.${g.slot}`) : '?'), g.item ? el('span', { class: 'swho' }, t('inventory.ui.staff.isItem')) : null),
    el('div', { class: 'sacts' }, make, give),
  );
}

function fillGear() {
  const st = staff;
  if (!st || !staffUi) return;
  staffUi.worn.replaceChildren(...(st.worn.length ? st.worn.map((g) => gearRow(st, g)) : [el('p', { class: 'sempty' }, t(st.gear ? 'inventory.ui.staff.wearingNone' : 'inventory.ui.staff.loading'))]));
  staffUi.count.textContent = st.gear && st.total ? t('inventory.ui.staff.showing', { n: Math.min(st.gear.length, st.found), total: st.found }) : '';
  if (!st.gear) { staffUi.results.replaceChildren(el('p', { class: 'sempty' }, t('inventory.ui.staff.loading'))); return; }
  if (!st.total) { staffUi.results.replaceChildren(el('p', { class: 'sempty' }, t('inventory.ui.staff.noList'))); return; }
  if (!st.gear.length) { staffUi.results.replaceChildren(el('p', { class: 'sempty' }, t('inventory.ui.noMatch'))); return; }
  staffUi.results.replaceChildren(...st.gear.map((g) => gearRow(st, g)));
}

/* ---------------- open, update, close ---------------- */

let messageTimer = 0;
function flash(m: string, kind: 'err' | 'ok' = 'err') {
  setMessage(m, kind);
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => setMessage(''), kind === 'err' ? 4000 : 2500);
}

/**
 * The obvious moves (into an empty slot, or swapping two whole stacks of different things) are
 * shown before the server answers, so dragging feels instant. Anything trickier (merging, splitting,
 * clothes, weight) waits for the server. Either way the server's view replaces this a moment later.
 */
function guessMove(from: Loc, to: Loc, count?: number): boolean {
  if (!v || from.in === 'gear' || to.in === 'gear' || count) return false;
  const list = (l: Loc) => (l.in === 'satchel' ? v!.satchel.items : v!.side?.items);
  const a = list(from), b = list(to);
  if (!a || !b) return false;
  const it = a.find((x) => x.slot === from.slot);
  const there = b.find((x) => x.slot === to.slot);
  if (!it || (there && there.name === it.name)) return false;
  if (from.in !== to.in && there) return false; // swaps across boxes can fail on weight
  if (from.in !== to.in && to.in === 'satchel' && v.satchel.maxWeight && v.satchel.weight + it.weight * it.count > v.satchel.maxWeight) return false;
  if (from.in !== to.in && to.in === 'side' && v.side?.maxWeight && v.side.weight + it.weight * it.count > v.side.maxWeight) return false;
  // On copies: `truth` stays as the server described it, so its answer merges onto the real thing.
  const guess: View = { ...v, satchel: { ...v.satchel, items: [...v.satchel.items] }, side: v.side ? { ...v.side, items: [...v.side.items] } : null };
  const ga = from.in === 'satchel' ? guess.satchel.items : guess.side!.items;
  const gb = to.in === 'satchel' ? guess.satchel.items : guess.side!.items;
  ga.splice(ga.indexOf(it), 1);
  if (there) { gb.splice(gb.indexOf(there), 1); ga.push({ ...there, slot: from.slot }); }
  gb.push({ ...it, slot: to.slot });
  v = guess;
  return true;
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 220);
  menu = null; dialog = null; tip = null; drag = null; lastRect = '';
  closeStaff();
  document.querySelector('.dragghost')?.remove();
  send('close');
}

/** Takes a view from the server as the new truth and draws it. */
function adopt(data: View) {
  if (truth?.keys && !data.keys) data.keys = truth.keys;
  if (truth && data.satchelKey === undefined) data.satchelKey = truth.satchelKey;
  truth = v = data;
  if (staff && !data.can) closeStaff();
  if (drag) { reindex(); return; } // mid-drag: the next refresh after the drop catches up
  refresh();
}

on('open', (data: View) => {
  learnIcons(data as unknown as DeltaView, iconLists);
  truth = v = data; menu = null; dialog = null; tip = null; lastRect = '';
  closeStaff();
  setMessage('');
  const wasHidden = root.hidden;
  root.hidden = false;
  root.classList.remove('leaving');
  built = false;
  build();
  // The panels rise in once when it opens, not on every refresh.
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => {
  learnIcons(data as unknown as DeltaView, iconLists);
  adopt(data);
});
// Only what changed: merged onto what the server last described. If it doesn't follow on from
// that (one went missing), ask for everything again.
on('delta', (d: ViewDelta) => {
  if (!truth) return;
  const next = applyDelta(truth as unknown as DeltaView, d, iconLists) as unknown as View | null;
  if (!next) { send('resync'); return; }
  adopt(next);
});
on('refused', ({ message: m, key }: { message?: string; key?: string }) => {
  // A guess the server didn't confirm (it said no, or never got to it) is taken back.
  if (v !== truth && truth) { v = truth; if (!drag) refresh(); }
  flash(m ?? t(key ?? 'inventory.ui.didntWork'));
  refuse(askedAt);
});
on('moved', ({ n, what }: { n: number; what: string }) => { flash(t(what.endsWith('stow') ? 'inventory.ui.stowed' : 'inventory.ui.took', { n }), 'ok'); });
onLanguage(() => { if (v && !root.hidden) build(); });
on('close', () => { if (!root.hidden) root.hidden = true; lastRect = ''; closeStaff(); });
on('preview-off', () => { mirrorOff = true; document.getElementById('mirror')?.classList.add('off'); });

/** Which hotbar slot a key press means, going by the keys the player has bound (5 to 9 by default). */
function hotbarSlotFor(e: KeyboardEvent): number | null {
  if (!v?.hotbar) return null;
  const k = e.key.toLowerCase();
  for (let i = 0; i < v.hotbar; i++) {
    const bound = (v.keys?.[i] ?? String(i + 5)).toLowerCase();
    if (bound === k) return i + 1;
  }
  return null;
}

window.addEventListener('keydown', (e) => {
  if (root.hidden) return;
  const typing = document.activeElement?.tagName === 'INPUT';
  if (e.key === 'Escape') {
    e.preventDefault();
    if (staff) { closeStaff(); return; }
    if (dialog || menu) { dialog = null; menu = null; renderOverlay(); return; }
    closeScreen();
    return;
  }
  if (staff) return;
  if (dialog) { if (e.key === 'Enter' && !typing) { e.preventDefault(); confirmDialog(); } return; }
  if (typing) return;
  if ((e.key === '/' || (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey))) && ui.search) { e.preventDefault(); ui.search.focus(); ui.search.select(); return; }
  // A hotbar key: over an item it goes onto that hotbar slot, otherwise the slot is used.
  const hot = !e.repeat ? hotbarSlotFor(e) : null;
  if (hot) {
    e.preventDefault();
    const it = hoverAt ? itemAt(hoverAt) : null;
    if (hoverAt && it && !(hoverAt.in === 'satchel' && hoverAt.slot === hot)) act('move', { from: hoverAt, to: { in: 'satchel', slot: hot }, side: sideKey() }, hoverAt);
    else if (itemAt({ in: 'satchel', slot: hot })) act('use', { slot: hot }, { in: 'satchel', slot: hot });
    return;
  }
  // The key that opened it closes it too (I unless the player moved it).
  const key = (v?.satchelKey ?? 'i').toLowerCase();
  if (e.key.toLowerCase() === key && !e.repeat) { e.preventDefault(); closeScreen(); }
});

send('ready');
export {};
