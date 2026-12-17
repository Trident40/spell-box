/* sb-inventory: the satchel screen.
   The client script sends 'open' / 'update' with the view, 'error' with a message and 'close'.
   Everything the player does goes back as an event (move, quick, use, unequip, give, drop,
   destroy, side) and the server answers with a fresh view. Nothing here decides anything. */

import { $, el, glyph, language, on, onLanguage, send, t, useLocales } from '@spellbox/ui-kit';
import { formatCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);
import { iconFor } from './icons.js';

type GearSlot = 'head' | 'face' | 'neck' | 'hands' | 'back' | 'outfit' | 'wand';
interface Item { slot: number; name: string; label: string; count: number; weight: number; category: string; usable: boolean; gear?: GearSlot; description?: string; icons: string[] }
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

const root = $('#inventory');
let v: View | null = null;
let filter = 'all';
let search = '';
let message = '';
let messageTimer = 0;
let menu: { x: number; y: number; at: Loc } | null = null;
let dialog: null | { kind: 'split' | 'drop' | 'destroy' | 'give' | 'take'; at: Loc; item: Item; n: number; to?: number } = null;
let tip: { item: Item; x: number; y: number; at: Loc } | null = null;
let mirrorOff = false;

const grams = (g: number) => {
  let lang = language() === 'no' ? 'nb' : language();
  try { new Intl.NumberFormat(lang); } catch { lang = 'en'; }
  return g >= 1000 ? `${new Intl.NumberFormat(lang, { maximumFractionDigits: g >= 10_000 ? 0 : 1, minimumFractionDigits: g >= 10_000 ? 0 : 1 }).format(g / 1000)} kg` : `${g} g`;
};
const sideKey = () => v?.side?.key;
const sameLoc = (a: Loc, b: Loc) => a.in === b.in && a.slot === b.slot;

function itemAt(at: Loc): Item | null {
  if (!v) return null;
  if (at.in === 'gear') return v.equipment[at.slot];
  const list = at.in === 'satchel' ? v.satchel.items : v.side?.items ?? [];
  return list.find((i) => i.slot === at.slot) ?? null;
}

/* ---------------- icons: the first picture that loads, else our own drawing ---------------- */

const resolved = new Map<string, string | null>();
function picture(item: Item, cls = 'pic'): HTMLElement {
  const box = el('div', { class: cls });
  const kind = item.gear ?? item.category;
  const fallback = () => { box.innerHTML = iconFor(kind); box.classList.add('drawn'); };
  const known = resolved.get(item.name);
  if (known === null || !item.icons.length) { fallback(); return box; }
  if (known) {
    // Already loaded once: straight from the browser's memory cache, no placeholder, no fade.
    const img = new Image();
    img.alt = '';
    img.src = known;
    box.append(img);
    return box;
  }
  const tryAt = (i: number) => {
    const src = item.icons[i];
    if (!src) { resolved.set(item.name, null); fallback(); return; }
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.onload = () => { resolved.set(item.name, src); img.className = 'fresh'; box.replaceChildren(img); box.classList.remove('drawn'); };
    img.onerror = () => tryAt(i + 1);
    img.src = src;
  };
  fallback(); // shows straight away; the picture swaps in when it arrives
  tryAt(0);
  return box;
}

/* ---------------- cells ---------------- */

function cell(at: Loc, item: Item | null, extra: { key?: string | null; hot?: number; dim?: boolean; socket?: string } = {}): HTMLElement {
  const c = el('div', { class: `cell${item ? ' full' : ''}${extra.dim ? ' dim' : ''}${at.in === 'gear' ? ' socket' : ''}` });
  c.dataset.loc = JSON.stringify(at);
  if (item) {
    c.append(picture(item));
    if (item.count > 1) c.append(el('span', { class: 'count' }, item.count >= 1000 ? `${Math.floor(item.count / 1000)}k` : String(item.count)));
    if (at.in !== 'gear') c.append(el('span', { class: 'wt' }, grams(item.weight * item.count)));
  } else if (extra.socket) {
    const ghost = el('div', { class: 'pic drawn ghost' });
    ghost.innerHTML = iconFor(extra.socket);
    c.append(ghost);
  }
  if (extra.hot) c.append(el('span', { class: 'hot' }, extra.key ? extra.key.toUpperCase() : String(extra.hot)));
  return c;
}

function grid(where: 'satchel' | 'side', size: number, items: Item[], hotbar = 0, keys: (string | null)[] = []): HTMLElement {
  const g = el('div', { class: 'grid' });
  const by = new Map(items.map((i) => [i.slot, i]));
  const q = search.trim().toLowerCase();
  const cats = FILTERS.find((f) => f.id === filter)?.cats ?? [];
  for (let s = 1; s <= size; s++) {
    const it = by.get(s) ?? null;
    const dim = !!it && where === 'satchel' && ((cats.length > 0 && !cats.includes(it.category)) || (q !== '' && !it.label.toLowerCase().includes(q)));
    g.append(cell({ in: where, slot: s }, it, { dim, ...(where === 'satchel' && s <= hotbar ? { hot: s, key: keys[s - 1] ?? null } : {}) }));
  }
  return g;
}

/* ---------------- the screen ---------------- */

const overlay = el('div', { class: 'overlay' });

/** Menus, dialogs and the tooltip live on their own layer, so hovering never rebuilds the screen. */
function renderOverlay() {
  const kids: HTMLElement[] = [];
  if (v && menu) kids.push(menuBox(menu));
  if (v && dialog) kids.push(dialogBox());
  if (v && tip && !menu && !dialog && !drag) kids.push(tipBox(tip));
  overlay.replaceChildren(...kids);
}

/** Search and the tabs only dim cells; no need to rebuild anything for that. */
function applyFilter() {
  if (!v) return;
  const q = search.trim().toLowerCase();
  const cats = FILTERS.find((f) => f.id === filter)?.cats ?? [];
  for (const c of Array.from(root.querySelectorAll<HTMLElement>('.satchel .grid .cell'))) {
    const it = itemAt(JSON.parse(c.dataset.loc!) as Loc);
    c.classList.toggle('dim', !!it && ((cats.length > 0 && !cats.includes(it.category)) || (q !== '' && !it.label.toLowerCase().includes(q))));
  }
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('.tab'))) b.classList.toggle('on', b.dataset.f === filter);
}

function setMessage(m: string) {
  message = m;
  const box = root.querySelector('footer .msg');
  if (box) { box.textContent = m; box.classList.toggle('on', !!m); }
}

function render() {
  if (!v) return;
  const view = v;
  const pct = view.satchel.maxWeight ? Math.min(100, (view.satchel.weight / view.satchel.maxWeight) * 100) : 0;

  // Left: the satchel
  const searchBox = el('input', { class: 'search', type: 'text', placeholder: t('inventory.ui.search'), value: search, spellcheck: 'false' });
  searchBox.oninput = () => { search = searchBox.value; applyFilter(); };
  const tabs = el('div', { class: 'tabs' }, ...FILTERS.map((f) => {
    const b = el('button', { class: `tab${filter === f.id ? ' on' : ''}`, type: 'button', title: t(`inventory.ui.filter.${f.id}`) });
    b.dataset.f = f.id;
    b.innerHTML = iconFor(FILTER_ICON[f.id], false);
    b.onclick = () => { filter = f.id; applyFilter(); };
    return b;
  }));
  const used = view.satchel.items.length;
  const satchel = el('section', { class: 'panel satchel frame' },
    el('header', {},
      el('div', { class: 'crest' }, el('span', { class: 'glyph' })),
      el('div', { class: 'titles' }, el('h2', {}, t('inventory.ui.satchel')), el('div', { class: 'sub' }, t('inventory.ui.slotsUsed', { used, size: view.satchel.size }))),
      el('div', { class: 'purse' }, el('span', {}, t('inventory.ui.purse')), el('b', {}, formatCoins(view.purse, 'short', language()))),
    ),
    el('div', { class: 'weight' },
      el('div', { class: 'wline' }, el('b', {}, grams(view.satchel.weight)), el('span', {}, view.satchel.maxWeight ? ` ${t('inventory.ui.of', { max: grams(view.satchel.maxWeight) })}` : ''), el('em', {}, view.satchel.maxWeight ? `${Math.round(pct)}%` : '')),
      view.satchel.maxWeight ? el('div', { class: `bar${pct > 90 ? ' heavy' : ''}` }, el('i', { style: `width:${pct}%` })) : null,
    ),
    el('div', { class: 'tools' }, searchBox, tabs),
    grid('satchel', view.satchel.size, view.satchel.items, view.hotbar, view.keys ?? []),
  );
  satchel.querySelector('.crest .glyph')!.innerHTML = iconFor('misc');

  // Middle: the looking glass, with gear sockets either side and the hotbar below
  const sockets = (s: 'l' | 'r') => el('div', { class: `sockets ${s}` }, ...GEAR.filter((g) => g.side === s).map((g) => {
    const it = view.equipment[g.slot];
    return el('div', { class: `gear ${s}${it ? ' worn' : ''}` },
      cell({ in: 'gear', slot: g.slot }, it, { socket: g.slot }),
      el('div', { class: 'gl' }, el('span', {}, t(`inventory.ui.gear.${g.slot}`)), el('b', {}, it ? it.label : t('inventory.ui.nothing'))),
    );
  }));
  const mirror = el('div', { class: `mirror${mirrorOff ? ' off' : ''}`, id: 'mirror' },
    el('div', { class: 'glass' }),
    el('div', { class: 'arch' }),
  );
  const turn = (by: number) => { const b = el('button', { class: 'rot', type: 'button', title: t(by < 0 ? 'inventory.ui.turnLeft' : 'inventory.ui.turnRight') }, glyph('turn', by < 0 ? 'flip' : '')); b.onclick = () => send('rotate', { by }); return b; };
  const frames = el('div', { class: 'framing' }, ...(['full', 'body', 'head'] as const).map((f) => {
    const b = el('button', { class: `fr${framing === f ? ' on' : ''}`, type: 'button' }, t(`inventory.ui.frame.${f}`));
    b.onclick = () => {
      framing = f;
      send('framing', { to: f });
      for (const x of Array.from(root.querySelectorAll('.fr'))) x.classList.toggle('on', x === b);
    };
    return b;
  }));
  const hotbar = el('div', { class: 'hotbar' }, ...Array.from({ length: view.hotbar }, (_, i) => {
    const it = view.satchel.items.find((x) => x.slot === i + 1) ?? null;
    return cell({ in: 'satchel', slot: i + 1 }, it, { hot: i + 1, key: view.keys?.[i] ?? null });
  }));
  const stage = el('section', { class: 'stage' },
    el('div', { class: 'stage-title' }, el('span', { class: 'ornament' }, t('inventory.ui.lookingGlass'))),
    el('div', { class: 'dressing' }, sockets('l'), mirror, sockets('r')),
    el('div', { class: 'turn' }, turn(-30), el('span', {}, t('inventory.ui.dragToTurn')), turn(30), frames),
    hotbar,
  );

  // Right: whatever's nearby
  const side = view.side;
  const sideTabs = view.nearby.length > 1 ? el('div', { class: 'places' }, ...view.nearby.map((n) => {
    const b = el('button', { class: `place${side?.key === n.key ? ' on' : ''}`, type: 'button' }, n.label);
    b.onclick = () => send('side', { key: n.key });
    return b;
  })) : null;
  let sideBody: HTMLElement;
  if (!side) {
    sideBody = el('div', { class: 'empty' }, el('div', { class: 'glyph' }), el('h3', {}, t('inventory.ui.nothingNearby')), el('p', {}, t('inventory.ui.nothingNearbyHint')));
  } else if (side.kind === 'ground' && side.items.length === 0) {
    sideBody = el('div', { class: 'empty drop', 'data-loc': JSON.stringify({ in: 'side', slot: 1 }) }, el('div', { class: 'glyph' }), el('h3', {}, t('inventory.ui.leaveHere')), el('p', {}, t('inventory.ui.leaveHereHint')));
  } else {
    const sw = side.maxWeight ? Math.min(100, (side.weight / side.maxWeight) * 100) : 0;
    sideBody = el('div', { class: 'sidebody' },
      side.maxWeight ? el('div', { class: 'weight small' }, el('div', { class: 'wline' }, el('b', {}, grams(side.weight)), el('span', {}, ` ${t('inventory.ui.of', { max: grams(side.maxWeight) })}`)), el('div', { class: 'bar' }, el('i', { style: `width:${sw}%` }))) : null,
      grid('side', side.size, side.items),
    );
  }
  const sidePanel = el('section', { class: `panel side frame${side?.kind === 'stash' ? ' stash' : ''}` },
    el('header', {},
      el('div', { class: 'crest' }, el('span', { class: 'glyph' })),
      el('div', { class: 'titles' }, el('h2', {}, side?.label ?? t('inventory.ui.nearby')), el('div', { class: 'sub' }, side?.sub ?? t('inventory.ui.nearbySub'))),
    ),
    sideTabs,
    sideBody,
  );
  sidePanel.querySelector('.crest .glyph')!.innerHTML = iconFor(side?.kind === 'stash' ? 'valuable' : 'ingredient');
  sidePanel.querySelector('.empty .glyph')?.insertAdjacentHTML('beforeend', iconFor(side ? 'ingredient' : 'valuable'));

  const footer = el('footer', {},
    el('div', { class: 'hints' },
      el('span', {}, el('kbd', {}, t('inventory.ui.key.drag')), ` ${t('inventory.ui.hint.move')}`), el('span', {}, el('kbd', {}, 'Shift'), ` ${t('inventory.ui.hint.half')}`),
      el('span', {}, el('kbd', {}, 'Ctrl'), ` ${t('inventory.ui.hint.quick')}`), el('span', {}, el('kbd', {}, t('inventory.ui.key.rightClick')), ` ${t('inventory.ui.hint.options')}`),
      el('span', {}, el('kbd', {}, t('inventory.ui.key.dblClick')), ` ${t('inventory.ui.hint.use')}`), el('span', {}, el('kbd', {}, 'Esc'), ` ${t('inventory.ui.hint.close')}`),
    ),
    el('div', { class: `msg${message ? ' on' : ''}` }, message),
    el('div', { class: 'credit' }, t('inventory.ui.credit')),
  );
  const close = el('button', { class: 'close', type: 'button', title: t('inventory.ui.closeEsc') }, glyph('close'));
  close.onclick = closeScreen;

  root.replaceChildren(el('div', { class: 'veil' }), el('div', { class: 'layout' }, satchel, stage, sidePanel), footer, close, overlay);
  renderOverlay();
  requestAnimationFrame(reportMirror);
}

/* ---------------- the live figure ---------------- */

let framing: 'full' | 'body' | 'head' = 'full';
let lastRect = '';
function reportMirror() {
  const m = document.getElementById('mirror')?.querySelector('.glass');
  if (!m || root.hidden) return;
  const r = m.getBoundingClientRect();
  const rect = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  const key = JSON.stringify(rect);
  if (key === lastRect) return;
  lastRect = key;
  send('preview', { rect });
}
window.addEventListener('resize', () => { lastRect = ''; reportMirror(); });

/* ---------------- right-click menu ---------------- */

function menuBox(m: { x: number; y: number; at: Loc }): HTMLElement {
  const it = itemAt(m.at);
  const box = el('div', { class: 'ctx', style: `left:${Math.min(m.x, innerWidth - 230)}px;top:${Math.min(m.y, innerHeight - 320)}px` });
  if (!it || !v) return box;
  const row = (label: string, fn: () => void, cls = '') => { const b = el('button', { class: `row ${cls}`, type: 'button' }, label); b.onclick = (e) => { e.stopPropagation(); menu = null; fn(); renderOverlay(); }; box.append(b); };
  box.append(el('div', { class: 'head' }, el('b', {}, it.label), el('span', {}, it.count > 1 ? `× ${it.count}` : '')));
  if (m.at.in === 'satchel') {
    const slot = m.at.slot;
    if (it.gear) row(t('inventory.ui.menu.wear'), () => send('use', { slot }), 'gold');
    else if (it.usable) row(t('inventory.ui.menu.use'), () => send('use', { slot }), 'gold');
    if (v.side) row(t('inventory.ui.menu.putIn', { place: v.side.label }), () => send('quick', { from: m.at, side: sideKey() }));
    if (it.count > 1) row(t('inventory.ui.menu.split'), () => { dialog = { kind: 'split', at: m.at, item: it, n: Math.floor(it.count / 2) }; });
    if (v.people.length) row(t('inventory.ui.menu.giveTo'), () => { dialog = { kind: 'give', at: m.at, item: it, n: it.count > 1 ? 1 : 1, to: v!.people[0]!.id }; });
    row(t(it.count > 1 ? 'inventory.ui.menu.dropSome' : 'inventory.ui.menu.drop'), () => { if (it.count > 1) dialog = { kind: 'drop', at: m.at, item: it, n: it.count }; else send('drop', { from: m.at }); });
    row(t('inventory.ui.menu.vanish'), () => { dialog = { kind: 'destroy', at: m.at, item: it, n: 1 }; }, 'danger');
  } else if (m.at.in === 'gear') {
    row(t('inventory.ui.menu.takeOff'), () => send('unequip', { slot: m.at.slot }), 'gold');
    row(t('inventory.ui.menu.drop'), () => send('drop', { from: m.at }));
  } else {
    row(t('inventory.ui.menu.take'), () => send('quick', { from: m.at, side: sideKey() }), 'gold');
    if (it.count > 1) row(t('inventory.ui.menu.takeSome'), () => { dialog = { kind: 'take', at: m.at, item: it, n: Math.ceil(it.count / 2) }; });
  }
  return box;
}

/* ---------------- how many / who to ---------------- */

function freeSatchelSlot(): number | null {
  if (!v) return null;
  const used = new Set(v.satchel.items.map((i) => i.slot));
  for (let s = 1; s <= v.satchel.size; s++) if (!used.has(s)) return s;
  return null;
}
function freeSideSlot(): number | null {
  if (!v?.side) return null;
  const used = new Set(v.side.items.map((i) => i.slot));
  for (let s = 1; s <= v.side.size; s++) if (!used.has(s)) return s;
  return null;
}

function dialogBox(): HTMLElement {
  const d = dialog!;
  const max = d.kind === 'split' ? d.item.count - 1 : d.item.count;
  const range = el('input', { class: 'range', type: 'range', min: '1', max: String(Math.max(1, max)), value: String(Math.min(d.n, max)) });
  const num = el('input', { class: 'num', type: 'number', min: '1', max: String(Math.max(1, max)), value: String(Math.min(d.n, max)) });
  const set = (n: number) => { d.n = Math.max(1, Math.min(max, Math.floor(n) || 1)); range.value = num.value = String(d.n); };
  range.oninput = () => set(Number(range.value));
  num.oninput = () => set(Number(num.value));
  const go = el('button', { class: `btn btn-gold${d.kind === 'destroy' ? ' danger' : ''}`, type: 'button' }, t(`inventory.ui.verb.${d.kind}`));
  const back = el('button', { class: 'btn btn-ghost', type: 'button' }, t('inventory.ui.cancel'));
  back.onclick = () => { dialog = null; renderOverlay(); };
  go.onclick = () => {
    const n = d.n;
    if (d.kind === 'split') { const to = freeSatchelSlot(); if (to === null) { flash(t('inventory.ui.noFreeSlot')); } else send('move', { from: d.at, to: { in: 'satchel', slot: to }, count: n }); }
    if (d.kind === 'drop') send('drop', { from: d.at, count: n });
    if (d.kind === 'destroy') send('destroy', { slot: d.at.slot, count: n });
    if (d.kind === 'give' && d.to) send('give', { slot: d.at.slot, count: n, to: d.to });
    if (d.kind === 'take') { const to = freeSatchelSlot(); if (to !== null) send('move', { from: d.at, to: { in: 'satchel', slot: to }, count: n, side: sideKey() }); else flash(t('inventory.satchelFull')); }
    dialog = null;
    renderOverlay();
  };
  const people = d.kind === 'give' ? el('div', { class: 'people' }, ...v!.people.map((p) => {
    const b = el('button', { class: `who${d.to === p.id ? ' on' : ''}`, type: 'button' }, el('b', {}, p.name), el('span', {}, `#${p.id}`));
    b.onclick = () => { d.to = p.id; renderOverlay(); };
    return b;
  })) : null;
  return el('div', { class: 'modal' }, el('div', { class: 'qcard frame' },
    el('div', { class: 'big' }, picture(d.item, 'pic hero')),
    el('h3', {}, t(`inventory.ui.dialog.${d.kind}`)),
    el('p', { class: 'what' }, d.item.label),
    people,
    d.kind === 'destroy' ? el('p', { class: 'warn' }, t('inventory.ui.evanesco')) : null,
    max > 1 ? el('div', { class: 'qty' }, range, num) : null,
    el('div', { class: 'actions' }, back, go),
  ));
}

/* ---------------- tooltip ---------------- */

const CATS = ['clothing', 'wand', 'food', 'potion', 'ingredient', 'book', 'document', 'tool', 'valuable', 'misc'];
const cat = (c: string) => t(`inventory.ui.cat.${CATS.includes(c) ? c : 'misc'}`);
const slotName = (s: GearSlot) => t(`inventory.ui.slot.${s}`);
function tipBox(tp: { item: Item; x: number; y: number; at: Loc }): HTMLElement {
  const i = tp.item;
  const left = tp.x + 300 > innerWidth ? tp.x - 290 : tp.x + 18;
  const top = Math.min(tp.y + 14, innerHeight - 220);
  return el('div', { class: 'tip', style: `left:${left}px;top:${top}px` },
    el('div', { class: 'tcat' }, i.gear ? `${cat(CATS.includes(i.category) ? i.category : 'clothing')} · ${slotName(i.gear)}` : cat(i.category)),
    el('h4', {}, i.label),
    i.description ? el('p', {}, i.description) : null,
    el('div', { class: 'tmeta' }, el('span', {}, i.count > 1 ? `${i.count} × ${grams(i.weight)}` : grams(i.weight)), el('span', {}, tp.at.in === 'gear' ? t('inventory.ui.worn') : i.gear ? t('inventory.ui.dblWear') : i.usable ? t('inventory.ui.dblUse') : '')),
  );
}

/* ---------------- dragging ---------------- */

let drag: null | { from: Loc; item: Item; x0: number; y0: number; half: boolean; ghost?: HTMLElement; started: boolean } = null;

const locOf = (target: EventTarget | null): Loc | null => {
  const c = (target as HTMLElement | null)?.closest?.('[data-loc]') as HTMLElement | null;
  return c?.dataset.loc ? JSON.parse(c.dataset.loc) as Loc : null;
};

root.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (menu && !(e.target as HTMLElement).closest('.ctx')) { menu = null; renderOverlay(); return; }
  const at = locOf(e.target);
  const it = at ? itemAt(at) : null;
  if (!at || !it || dialog) return;
  if (e.ctrlKey) { send('quick', { from: at, side: sideKey() }); return; }
  drag = { from: at, item: it, x0: e.clientX, y0: e.clientY, half: e.shiftKey && it.count > 1, started: false };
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

window.addEventListener('pointermove', (e) => {
  if (mirrorDrag.on) {
    const dx = e.clientX - mirrorDrag.x;
    if (dx) { turnBy(dx); mirrorDrag.x = e.clientX; }
  }
  if (!drag) {
    const at = locOf(e.target);
    const it = at ? itemAt(at) : null;
    const was = tip;
    tip = it && at ? { item: it, x: e.clientX, y: e.clientY, at } : null;
    if (!!was !== !!tip || (was && tip && (was.item.name !== tip.item.name || !sameLoc(was.at, tip.at)))) renderOverlay();
    else if (tip) { const t = root.querySelector('.tip') as HTMLElement | null; if (t) { t.style.left = `${tip.x + 300 > innerWidth ? tip.x - 290 : tip.x + 18}px`; t.style.top = `${Math.min(tip.y + 14, innerHeight - 220)}px`; } }
    return;
  }
  if (!drag.started && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
  if (!drag.started) {
    drag.started = true;
    tip = null;
    renderOverlay();
    drag.ghost = el('div', { class: 'dragghost' }, picture(drag.item), drag.half || drag.item.count > 1 ? el('span', { class: 'count' }, String(drag.half ? Math.ceil(drag.item.count / 2) : drag.item.count)) : null);
    document.body.append(drag.ghost);
    root.classList.add('dragging');
    for (const c of Array.from(root.querySelectorAll<HTMLElement>('[data-loc]'))) if (sameLoc(JSON.parse(c.dataset.loc!), drag.from)) c.classList.add('lifted');
    if (drag.item.gear) root.querySelector(`[data-loc='${JSON.stringify({ in: 'gear', slot: drag.item.gear })}']`)?.classList.add('wants');
  }
  drag.ghost!.style.transform = `translate(${e.clientX - 34}px, ${e.clientY - 34}px)`;
  for (const c of Array.from(root.querySelectorAll('.over'))) c.classList.remove('over');
  (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('[data-loc]')?.classList.add('over');
});

window.addEventListener('pointerup', (e) => {
  mirrorDrag.on = false;
  const d = drag;
  drag = null;
  if (!d) return;
  d.ghost?.remove();
  root.classList.remove('dragging');
  if (!d.started) return;
  const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null);
  let to = locOf(target);
  if (to && to.in === 'side' && target?.closest('.empty.drop')) to = { in: 'side', slot: freeSideSlot() ?? 1 };
  const settle = () => { for (const c of Array.from(root.querySelectorAll('.lifted, .wants, .over'))) c.classList.remove('lifted', 'wants', 'over'); };
  if (!to || sameLoc(to, d.from)) { settle(); return; }
  const count = d.half ? Math.ceil(d.item.count / 2) : undefined;
  if (to.in === 'gear' && d.item.gear && to.slot !== d.item.gear) { settle(); flash(t('inventory.ui.goesIn', { slot: slotName(d.item.gear) })); return; }
  send('move', { from: d.from, to, ...(count ? { count } : {}), side: sideKey() });
  // Show it where it was dropped straight away; the server's answer follows and has the last word.
  if (guessMove(d.from, to, count)) render(); else settle();
});

/* ---------------- clicks ---------------- */

root.addEventListener('dblclick', (e) => {
  const at = locOf(e.target);
  const it = at ? itemAt(at) : null;
  if (!at || !it) return;
  if (at.in === 'satchel' && (it.usable || it.gear)) send('use', { slot: at.slot });
  else if (at.in === 'gear') send('unequip', { slot: at.slot });
  else if (at.in === 'side') send('quick', { from: at, side: sideKey() });
});

root.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const at = locOf(e.target);
  if (!at || !itemAt(at)) { if (menu) { menu = null; renderOverlay(); } return; }
  menu = { x: e.clientX, y: e.clientY, at };
  tip = null;
  renderOverlay();
});

/* ---------------- open, update, close ---------------- */

function flash(m: string) {
  setMessage(m);
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => setMessage(''), 4000);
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
  a.splice(a.indexOf(it), 1);
  if (there) { b.splice(b.indexOf(there), 1); a.push({ ...there, slot: from.slot }); }
  b.push({ ...it, slot: to.slot });
  return true;
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 220);
  menu = null; dialog = null; tip = null; drag = null; lastRect = '';
  send('close');
}

on('open', (data: View) => {
  v = data; message = ''; menu = null; dialog = null; tip = null; lastRect = '';
  const wasHidden = root.hidden;
  root.hidden = false;
  root.classList.remove('leaving');
  render();
  // The panels rise in once when it opens, not on every refresh.
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => { if (v?.keys && !data.keys) data.keys = v.keys; if (v && data.satchelKey === undefined) data.satchelKey = v.satchelKey; v = data; render(); });
on('error', ({ message: m, key }: { message?: string; key?: string }) => { flash(m ?? t(key ?? 'inventory.ui.didntWork')); });
onLanguage(() => { if (v && !root.hidden) render(); });
on('close', () => { if (!root.hidden) root.hidden = true; lastRect = ''; });
on('preview-off', () => { mirrorOff = true; render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (dialog || menu) { dialog = null; menu = null; renderOverlay(); return; }
    closeScreen();
  }
  // The key that opened it closes it too (I unless the player moved it), but not while typing.
  const key = (v?.satchelKey ?? 'i').toLowerCase();
  if (e.key.toLowerCase() === key && !e.repeat && document.activeElement?.tagName !== 'INPUT') { e.preventDefault(); closeScreen(); }
});

send('ready');
export {};
