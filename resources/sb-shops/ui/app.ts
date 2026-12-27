/* sb-shops: the shop counter.
   The client script sends 'open' / 'update' with the view, 'refresh' when someone else changed the
   shop, 'done' and 'refused' with a message, and 'close'. Everything the player does goes back as an
   event (buy, sell, stock, unstock, price, want, order, till, staff, deed, sign, tryon, view) and the server
   answers with a fresh view. Nothing here decides anything: prices, stock and who may do what all
   come from the server. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { formatCoins, parseCoins, splitCoins, KNUTS_PER_GALLEON, KNUTS_PER_SICKLE } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Thing {
  item: string; label: string; icons: string[]; category: string;
  /** How the shelves sort it: where it's worn, food or drink, or its kind. */
  group?: string;
  /** Clothing: the slot it's worn in, so it can be tried on. */
  wear?: string;
  /** Food and drink: the share of full health it gives back. */
  heal?: number;
  /** Not sold to students. */
  ofAge?: boolean;
}
interface Supply extends Thing { list: number; cost: number; onShelf: number | null }
interface Shelf extends Thing { count: number | null; price: number; yours: number }
interface Want extends Thing { price: number; wanted: number | null; have: number }
interface Carried extends Thing { slot: number; count: number; shelvable: boolean }
interface Line { at: string; kind: string; delta: number; balance: number; detail: string; who: string }
interface Member { citizenId: string; name: string; grade: number; gradeLabel: string; online: boolean; self: boolean }
interface Person { id: number; name: string }
interface StaffView {
  kind?: 'deed' | 'trade';
  owner: string | null;
  ownerLabel?: string;
  members: Member[];
  /** Grades this player can hand out, lowest first. */
  grades?: { grade: number; label: string }[];
  nearby: Person[];
  /** False for staff who only see the list (and can hand in their notice). */
  manage?: boolean;
}
interface View {
  tab: string;
  shop: { id: string; label: string; kind: 'ministry' | 'trade' | 'deed'; type?: 'general' | 'clothing' | 'food'; job: string; owner: string | null; closed: boolean; levy: number; here: boolean };
  me: { citizenId: string; rank: number; rankLabel: string; admin: boolean; purse: number; vault: number | null; ofAge?: boolean };
  /** The counter has clothes and the game can show them on you. */
  fitting?: boolean;
  /** What's being tried on, by slot. */
  trying?: Record<string, string>;
  /** What the shop's supplier sells, for managers. */
  supply?: Supply[] | null;
  supplier?: string;
  can: { order?: boolean; stock: boolean; price: boolean; sign: boolean; till: boolean; withdraw: boolean; deposit: boolean; staff: boolean; deed: boolean; staffPower: number };
  shelves: Shelf[];
  buys: Want[];
  satchel: Carried[] | null;
  items: { item: string; label: string }[] | null;
  till: { balance: number; ledger: Line[] } | null;
  staff: StaffView | null;
  deed: { price: number; forSale: boolean; refund: number; held: number; max: number } | null;
  nearby: Person[] | null;
  maxPrice: number;
}

const root = $('#shop');
let v: View | null = null;
let tab = 'shelves';
const basket = new Map<string, number>();
let pay: 'purse' | 'gringotts' = 'purse';
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
let busy = false;
/** What's typed in the shelf search. */
let query = '';
/** Which kind of ware the shelves are showing ('all' for everything). */
let group = 'all';
/** How many of each thing a manager means to order from the supplier. */
const ordering = new Map<string, number>();
/** The game couldn't put a live figure in the looking glass: an engraved one stands in. */
let glassOff = false;
/** How many the player means to sell, per item on the "we buy" list. */
const selling = new Map<string, number>();
/** Buttons that want a second click ("Sell up?"), by their key. */
let arming: string | null = null;
/** A view that came in while the player was typing; shown once they finish. */
let held: View | null = null;

const money = (k: number) => formatCoins(k, 'short', language());
const kindIcon: Record<string, string> = { ministry: 'seal', trade: 'briefcase', deed: 'scroll' };
const typeIcon: Record<string, string> = { clothing: 'cloak', food: 'goblet' };
/** The order the shelf chips come in: clothes from the top down, then the table, then the rest. */
const GROUPS = ['head', 'face', 'neck', 'hands', 'back', 'outfit', 'food', 'drink', 'potion', 'ingredient', 'book', 'document', 'tool', 'clothing', 'wand', 'valuable', 'misc'];
const groupIcon: Record<string, string> = { head: 'head', face: 'face', neck: 'neck', hands: 'hands', back: 'cloak', outfit: 'outfit', food: 'food', drink: 'goblet', potion: 'potion', ingredient: 'ingredient', book: 'book', document: 'document', tool: 'tool', clothing: 'outfit', wand: 'wand', valuable: 'valuable', misc: 'misc' };
const groupOf = (x: Thing) => (x.group && GROUPS.includes(x.group) ? x.group : 'misc');
const catIcon = (c: string) => (['food', 'potion', 'ingredient', 'book', 'document', 'tool', 'valuable'].includes(c) ? c : 'misc');
/** Our own inked glyph for a ware: by where it's worn or what it is. */
const inked = (x: Thing) => (x.wear ? groupIcon[x.wear] ?? 'outfit' : x.group === 'drink' ? 'goblet' : catIcon(x.category));

/* ---------------- small pieces ---------------- */

/**
 * An amount as struck coins: a gold, silver or bronze disc before each part, so Galleons, Sickles
 * and Knuts read at a glance in every language. The plain text is there for screen readers.
 */
function purse(k: number, cls = ''): HTMLElement {
  const { galleons, sickles, knuts } = splitCoins(Math.max(0, k));
  const parts: [number, number, string][] = [[galleons, KNUTS_PER_GALLEON, 'g'], [sickles, KNUTS_PER_SICKLE, 's'], [knuts, 1, 'k']];
  const shown = parts.filter(([n]) => n > 0);
  const box = el('span', { class: `coins ${cls}`, title: money(k), 'aria-label': money(k) });
  for (const [n, per, metal] of shown.length ? shown : [[0, 1, 'k'] as [number, number, string]]) {
    box.append(el('span', { class: `cn ${metal}` }, el('i', { class: 'disc' }), formatCoins(n * per, 'short', language())));
  }
  return box;
}

const resolved = new Map<string, string | null>();
/** The item's picture from the icon CDN when it loads, our own inked glyph until then (or for good). */
function picture(x: Thing): HTMLElement {
  const box = el('div', { class: 'pic drawn' }, glyph(inked(x), '', true));
  const known = resolved.get(x.item);
  if (known === null || !x.icons.length) return box;
  const show = (src: string, fresh: boolean) => {
    const img = new Image(); img.alt = ''; img.src = src;
    if (fresh) img.className = 'fresh';
    box.replaceChildren(img); box.classList.remove('drawn');
  };
  // Already loaded once: no fade, so redrawing the page doesn't make every picture flicker.
  if (known) { show(known, false); return box; }
  const tryAt = (i: number) => {
    const src = x.icons[i];
    if (!src) { resolved.set(x.item, null); return; }
    const img = new Image();
    img.onload = () => { resolved.set(x.item, src); show(src, true); };
    img.onerror = () => tryAt(i + 1);
    img.src = src;
  };
  tryAt(0);
  return box;
}

const button = (text: Kid, cls: string, fn: () => void, disabled = false): HTMLButtonElement => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, text);
  if (disabled || busy) b.disabled = true;
  b.onclick = (e) => { e.stopPropagation(); fn(); };
  return b;
};
/** A button that asks "are you sure?" on the first click. */
const careful = (key: string, text: string, sure: string, cls: string, fn: () => void, disabled = false) => {
  const armed = arming === key;
  return button(armed ? sure : text, `${cls}${armed ? ' armed' : ''}`, () => {
    if (!armed) { arming = key; render(); setTimeout(() => { if (arming === key) { arming = null; render(); } }, 3500); return; }
    arming = null;
    fn();
  }, disabled);
};
const ribbon = (text: string, cls = '') => el('span', { class: `sb-ribbon ${cls}` }, text);
const stamp = (text: string, cls = '') => el('span', { class: `sb-stamp ${cls}` }, text);
const input = (attrs: Record<string, string>) => el('input', { class: 'input', type: 'text', spellcheck: 'false', autocomplete: 'off', ...attrs });
const numberBox = (value: number, max: number) => input({ class: 'input qty', inputmode: 'numeric', value: String(value), 'data-max': String(max) });
const qty = (box: HTMLInputElement, max = 9999) => Math.max(1, Math.min(max, Math.floor(Number(box.value) || 1)));
const coinsOf = (box: HTMLInputElement): number | null => {
  const raw = box.value.trim();
  if (!raw) return null;
  const k = parseCoins(raw);
  return k === null || k < 0 ? null : k;
};
/** A price box that shows what it reads as ("2s 10k") while you type. */
const coinBox = (attrs: Record<string, string>) => {
  const box = input({ class: 'input coin', ...attrs });
  const wrap = el('span', { class: 'coinbox' }, box, el('span', { class: 'reads' }));
  const echo = () => {
    const k = coinsOf(box);
    const out = wrap.querySelector('.reads')!;
    out.replaceChildren(box.value.trim() ? (k === null ? el('span', { class: 'bad' }, '?') : purse(k, 'tiny')) : '');
  };
  box.addEventListener('input', echo);
  echo();
  return { wrap, box };
};
/** − [n] + : a quantity you can type or step, from 1 to max. */
function stepper(value: number, max: number, set: (n: number) => void, opts: { min?: number; all?: boolean } = {}): HTMLElement {
  const min = opts.min ?? 1;
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.floor(n) || min));
  const box = input({ class: 'input qty', inputmode: 'numeric', value: String(value), 'aria-label': t('shops.ui.quantity') });
  const minus = el('button', { class: 'step', type: 'button', title: t('shops.ui.less') }, glyph('minus'));
  const plus = el('button', { class: 'step', type: 'button', title: t('shops.ui.more') }, glyph('plus'));
  minus.disabled = value <= min || busy;
  plus.disabled = value >= max || busy;
  minus.onclick = (e) => { e.stopPropagation(); set(clamp(value - 1)); };
  plus.onclick = (e) => { e.stopPropagation(); set(clamp(value + 1)); };
  box.onchange = () => set(clamp(Number(box.value)));
  box.onkeydown = (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); set(clamp(value + (e.shiftKey ? 10 : 1))); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); set(clamp(value - (e.shiftKey ? 10 : 1))); }
    else if (e.key === 'Enter') box.blur();
  };
  box.onclick = (e) => e.stopPropagation();
  const kids: Kid[] = [minus, box, plus];
  if (opts.all && max > min) {
    const all = el('button', { class: 'step wide', type: 'button', title: t('shops.ui.all') }, t('shops.ui.all'));
    all.disabled = value >= max || busy;
    all.onclick = (e) => { e.stopPropagation(); set(max); };
    kids.push(all);
  }
  return el('span', { class: 'stepper' }, ...kids);
}
const empty = (text: string, icon = 'box') => el('div', { class: 'empty' }, glyph(icon, '', true), el('p', {}, text));
const section = (title: string, ...kids: Kid[]) => el('section', { class: 'block' }, el('h3', {}, title), ...kids);

function act(event: string, payload: Record<string, unknown> = {}) {
  if (busy) return;
  busy = true;
  send(event, payload);
  render();
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; const n = root.querySelector('.note'); n?.classList.remove('on'); }, 4500);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

/* ---------------- the tabs ---------------- */

function tabs(view: View): { id: string; icon: string; label: string; badge?: string }[] {
  const out: { id: string; icon: string; label: string; badge?: string }[] = [];
  const owned = view.shop.kind !== 'deed' || !!view.shop.owner;
  const items = [...basket.values()].reduce((a, b) => a + b, 0);
  if (owned) out.push({ id: 'shelves', icon: 'coins', label: t('shops.ui.tab.shelves'), ...(items ? { badge: String(items) } : {}) });
  if (owned && (view.buys.length || view.can.price)) out.push({ id: 'sell', icon: 'hand', label: t('shops.ui.tab.sell') });
  if (view.can.stock || view.can.price) out.push({ id: 'stock', icon: 'box', label: t('shops.ui.tab.stock') });
  if (view.till) out.push({ id: 'till', icon: 'valuable', label: t('shops.ui.tab.till') });
  if (view.staff) out.push({ id: 'staff', icon: 'users', label: t('shops.ui.tab.staff') });
  if (view.deed && (view.deed.forSale || view.can.deed)) out.push({ id: 'deed', icon: 'scroll', label: t('shops.ui.tab.deed') });
  return out;
}

/* ---------------- shelves: buying ---------------- */

const matches = (s: { label: string; item: string }) => !query || s.label.toLowerCase().includes(query) || s.item.includes(query);
/** Puts n of an item in the basket, never more than the shelf holds. */
function setBasket(s: Shelf, n: number) {
  const most = s.count === null ? 9999 : s.count;
  const k = Math.max(0, Math.min(most, n));
  if (k <= 0) basket.delete(s.item); else basket.set(s.item, k);
  render();
}

/** Shows the wares that match the search and the chip that's picked, where they are (no redraw). */
function applyFilter() {
  let any = false;
  const cards = Array.from(root.querySelectorAll<HTMLElement>('.ware'));
  for (const c of cards) {
    const hit = (!query || (c.dataset.find ?? '').includes(query)) && (group === 'all' || c.dataset.group === group);
    c.hidden = !hit;
    any ||= hit;
  }
  const none = root.querySelector<HTMLElement>('.nomatch');
  if (none) none.hidden = any || !cards.length;
  for (const b of Array.from(root.querySelectorAll<HTMLElement>('.chip'))) {
    const on = b.dataset.g === group;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

function shelvesTab(view: View): HTMLElement {
  const forSale = view.shelves.filter((s) => s.price > 0 && s.count !== 0);
  const visible = view.shelves.filter((s) => s.price > 0 || view.me.rank >= 0 || view.me.admin);
  const funds = pay === 'gringotts' ? view.me.vault ?? 0 : view.me.purse;
  const groups = GROUPS.filter((g) => visible.some((s) => groupOf(s) === g));
  if (group !== 'all' && !groups.includes(group)) group = 'all';
  const cards = visible.map((s) => {
    const out = s.count === 0 || s.price <= 0;
    const inBasket = basket.get(s.item) ?? 0;
    const left = s.count === null ? Infinity : s.count - inBasket;
    const minor = !!s.ofAge && view.me.ofAge === false;
    const dear = !out && !minor && !inBasket && s.yours > funds;
    const wearing = !!s.wear && view.trying?.[s.wear] === s.item;
    const fit = s.wear && view.fitting && !out ? el('button', { class: `try${wearing ? ' on' : ''}`, type: 'button', 'aria-pressed': String(wearing), title: t(wearing ? 'shops.ui.takeOff' : 'shops.ui.tryOn') }, glyph('eye'), el('span', {}, t(wearing ? 'shops.ui.takeOff' : 'shops.ui.tryOn'))) : null;
    if (fit) {
      fit.disabled = busy;
      fit.onclick = (e) => { e.stopPropagation(); act('tryon', { item: s.item }); };
      fit.onkeydown = (e) => e.stopPropagation();
    }
    const card = el('div', { class: `ware${out ? ' out' : ''}${inBasket ? ' picked' : ''}${dear ? ' dear' : ''}${wearing ? ' wearing' : ''}`, 'data-find': `${s.label.toLowerCase()} ${s.item}`, 'data-group': groupOf(s) },
      picture(s),
      el('div', { class: 'name' }, s.label),
      el('div', { class: 'price' }, s.price > 0 ? purse(s.yours) : el('span', { class: 'nfs' }, t('shops.ui.notForSale')),
        s.price > 0 && s.yours !== s.price ? el('s', {}, money(s.price)) : null),
      el('div', { class: 'tags' },
        s.count === 0 ? stamp(t('shops.ui.soldOut'), 'red')
          : minor ? ribbon(t('shops.ui.ofAgeOnly'), 'red')
          : dear ? ribbon(t('shops.ui.cantAfford'), 'dim')
          : s.count !== null && s.count <= 5 ? ribbon(t('shops.ui.left', { count: s.count }), 'amber')
          : s.heal ? el('span', { class: 'heal', title: t('shops.ui.restores', { percent: s.heal }) }, glyph('heart'), `+${s.heal}%`) : null,
        inBasket ? el('span', { class: 'sb-seal' }, String(inBasket)) : null),
      fit,
    );
    if ((query && !matches(s)) || (group !== 'all' && groupOf(s) !== group)) card.hidden = true;
    if (!out && !minor && !view.shop.closed) {
      card.classList.add('can');
      card.tabIndex = 0;
      card.title = `${t('shops.ui.addToBasket')}. ${t('shops.ui.quickHint')}`;
      if (left <= 0) card.classList.add('full');
      // Click adds one, shift-click five; right-click takes one back off.
      card.onclick = (e) => { if (left > 0) setBasket(s, inBasket + (e.shiftKey ? 5 : 1)); };
      card.oncontextmenu = (e) => { e.preventDefault(); if (inBasket) setBasket(s, inBasket - 1); };
      card.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === '+') { e.preventDefault(); if (left > 0) setBasket(s, inBasket + (e.shiftKey ? 5 : 1)); }
        else if (e.key === '-' || e.key === 'Backspace') { e.preventDefault(); if (inBasket) setBasket(s, inBasket - 1); }
      };
    }
    return card;
  });
  const none = el('p', { class: 'hint nomatch' }, t('shops.ui.noMatch'));
  none.hidden = !cards.length || cards.some((c) => !c.hidden);
  const wares = cards.length ? el('div', { class: 'wares' }, ...cards) : empty(view.shop.closed ? t('shops.ui.closedNote') : t('shops.ui.bareShelves'), 'box');

  // Searching and the chips filter the cards where they are, so the box keeps its focus while you type.
  const search = input({ class: 'input search', placeholder: t('shops.ui.search'), value: query, 'data-k': 'search', 'aria-label': t('shops.ui.search') });
  search.oninput = () => { query = search.value.trim().toLowerCase(); applyFilter(); };
  search.onkeydown = (e) => { if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; search.dispatchEvent(new Event('input')); } };
  const chip = (g: string, icon: string, count: number) => {
    const b = el('button', { class: `chip${group === g ? ' on' : ''}`, type: 'button', 'data-g': g, 'aria-pressed': String(group === g) }, glyph(icon), el('span', {}, t(`shops.ui.group.${g}`)), el('em', {}, String(count)));
    b.onclick = () => { group = g; applyFilter(); };
    return b;
  };
  const chips = groups.length > 1
    ? el('div', { class: 'chips', role: 'group' }, chip('all', typeIcon[view.shop.type ?? ''] ?? 'coins', visible.length), ...groups.map((g) => chip(g, groupIcon[g] ?? 'misc', visible.filter((s) => groupOf(s) === g).length)))
    : null;
  const toolbar = visible.length > 6 || chips ? el('div', { class: 'toolbar' }, el('div', { class: 'find' }, el('span', { class: 'sicon' }, glyph('search')), search), chips) : null;

  // The basket
  const lines = [...basket.entries()].map(([item, n]) => ({ s: view.shelves.find((x) => x.item === item)!, n })).filter((l) => l.s);
  const total = lines.reduce((sum, l) => sum + l.s.yours * l.n, 0);
  const from = pay === 'gringotts' ? view.me.vault ?? 0 : view.me.purse;
  const rows = lines.map(({ s, n }) => {
    const drop = el('button', { class: 'step drop', type: 'button', title: t('shops.ui.removeLine') }, glyph('close'));
    drop.onclick = () => setBasket(s, 0);
    return el('div', { class: 'bline' },
      el('div', { class: 'bhead' }, el('span', { class: 'bname' }, s.label), drop),
      el('div', { class: 'bfoot' },
        stepper(n, s.count === null ? 9999 : s.count, (k) => setBasket(s, k)),
        el('span', { class: 'beach' }, n > 1 ? t('shops.ui.each', { amount: money(s.yours) }) : ''),
        purse(s.yours * n, 'bsum')));
  });
  const purseBtn = el('button', { class: `pay${pay === 'purse' ? ' on' : ''}`, type: 'button', 'aria-pressed': String(pay === 'purse') }, glyph('satchel'), el('span', {}, t('shops.ui.purse')), purse(view.me.purse));
  purseBtn.onclick = () => { pay = 'purse'; render(); };
  const vaultBtn = el('button', { class: `pay${pay === 'gringotts' ? ' on' : ''}`, type: 'button', 'aria-pressed': String(pay === 'gringotts') }, glyph('lock'), el('span', {}, t('shops.ui.vault')), view.me.vault === null ? el('b', {}, '—') : purse(view.me.vault));
  if (view.me.vault === null) { vaultBtn.disabled = true; vaultBtn.title = t('shops.ui.noVault'); } else vaultBtn.onclick = () => { pay = 'gringotts'; render(); };
  const short = total > from;
  const payLabel = busy ? t('shops.ui.paying') : short ? t('shops.ui.notEnough') : t('shops.ui.pay', { amount: money(total) });
  const basketBox = el('aside', { class: 'basket' },
    el('div', { class: 'bhd' }, el('h3', {}, t('shops.ui.basket')), rows.length ? (() => {
      const b = el('button', { class: 'step drop', type: 'button', title: t('shops.ui.clear'), 'aria-label': t('shops.ui.clear') }, glyph('undo'));
      b.onclick = () => { basket.clear(); render(); };
      return b;
    })() : null),
    rows.length ? el('div', { class: 'blines' }, ...rows) : el('div', { class: 'bempty' }, glyph('satchel', '', true), el('p', { class: 'hint' }, forSale.length ? t('shops.ui.basketHint') : t('shops.ui.nothingToBuy')), forSale.length ? el('p', { class: 'fine' }, t('shops.ui.quickHint')) : null),
    el('div', { class: 'total' }, el('span', {}, t('shops.ui.total')), purse(total, 'big')),
    rows.length ? el('div', { class: `after${short ? ' short' : ''}` }, short ? t('shops.ui.shortBy', { amount: money(total - from) }) : t('shops.ui.leftAfter', { amount: money(from - total) })) : null,
    el('div', { class: 'pays' }, purseBtn, vaultBtn),
    button(payLabel, `btn-gold wide${busy ? ' working' : ''}`, () => {
      act('buy', { basket: lines.map((l) => ({ item: l.s.item, count: l.n })), total, pay });
    }, !rows.length || short || view.shop.closed),
    view.shop.levy > 0 ? el('p', { class: 'fine' }, t('shops.ui.levyNote', { percent: Math.round(view.shop.levy * 1000) / 10 })) : null,
  );
  return el('div', { class: 'split' }, el('div', { class: 'main' }, view.shop.closed ? el('div', { class: 'closed-sign' }, stamp(t('shops.ui.closed'), 'red'), el('p', {}, t('shops.ui.closedNote'))) : null, toolbar, el('div', { class: 'shelf' }, wares, none)), basketBox);
}

/* ---------------- we buy: selling to the shop ---------------- */

function sellTab(view: View): HTMLElement {
  const lines = view.buys.filter((w) => w.wanted === null || w.wanted > 0);
  if (!lines.length) return empty(t('shops.ui.buyingNothing'), 'hand');
  return el('div', { class: 'list' }, ...lines.map((w) => {
    const most = Math.min(w.have, w.wanted ?? Infinity);
    const n = Math.max(1, Math.min(selling.get(w.item) ?? most, Math.max(1, most)));
    return el('div', { class: `row sellrow${most < 1 ? ' dim' : ''}` },
      picture(w),
      el('div', { class: 'what' }, el('b', {}, w.label), el('span', {}, t('shops.ui.paysEach', { amount: money(w.price) }))),
      el('div', { class: 'facts' },
        w.wanted !== null ? ribbon(t('shops.ui.wants', { count: w.wanted }), 'blue') : ribbon(t('shops.ui.wantsAny'), 'blue'),
        ribbon(t('shops.ui.youHave', { count: w.have }), w.have ? 'green' : 'dim')),
      el('div', { class: 'doit' },
        most >= 1 ? stepper(n, most, (k) => { selling.set(w.item, k); render(); }, { all: true }) : null,
        button(most >= 1 ? t('shops.ui.sellFor', { amount: money(w.price * n) }) : t('shops.ui.sell'), 'btn-gold', () => act('sell', { item: w.item, count: n, price: w.price }), most < 1)),
    );
  }));
}

/* ---------------- back room: stocking, prices, the "we buy" list ---------------- */

function stockTab(view: View): HTMLElement {
  const blocks: HTMLElement[] = [];
  const ministry = view.shop.kind === 'ministry';

  if (view.can.sign) {
    blocks.push(el('div', { class: 'signbar' },
      el('span', {}, t('shops.ui.sign')),
      view.shop.closed ? stamp(t('shops.ui.closed'), 'red') : stamp(t('shops.ui.open'), 'green'),
      button(view.shop.closed ? t('shops.ui.turnOpen') : t('shops.ui.turnClosed'), 'btn-ghost small', () => act('sign', { closed: !view.shop.closed }))));
  }

  // From the satchel onto the shelves
  if (view.can.stock && view.satchel) {
    const goods = view.satchel.filter((c) => c.shelvable);
    blocks.push(section(t('shops.ui.fromSatchel'), goods.length ? el('div', { class: 'list tight' }, ...goods.map((c) => {
      const n = numberBox(c.count, c.count);
      const onShelf = view.shelves.find((s) => s.item === c.item);
      const { wrap: priceWrap, box: price } = coinBox({ placeholder: onShelf?.price ? money(onShelf.price) : t('shops.ui.pricePh'), 'data-k': `sp:${c.slot}` });
      return el('div', { class: 'row' }, picture(c),
        el('div', { class: 'what' }, el('b', {}, c.label), el('span', {}, t('shops.ui.carrying', { count: c.count }))),
        el('div', { class: 'doit' }, n, view.can.price ? priceWrap : null, button(t('shops.ui.shelve'), 'btn-gold', () => {
          const k = view.can.price ? coinsOf(price) : null;
          if (view.can.price && price.value.trim() && k === null) return say(t('shops.ui.badAmount'), 'err');
          act('stock', { slot: c.slot, count: qty(n, c.count), ...(k !== null ? { price: k } : {}) });
        })));
    })) : el('p', { class: 'hint' }, t('shops.ui.nothingToShelve'))));
  }

  // What's on the shelves
  const shelfRows = view.shelves.map((s) => {
    const { wrap: priceWrap, box: price } = coinBox({ value: s.price > 0 ? money(s.price) : '', placeholder: t('shops.ui.notForSale'), 'data-k': `pr:${s.item}` });
    const take = numberBox(1, Math.max(1, s.count ?? 1));
    return el('div', { class: 'row' }, picture(s),
      el('div', { class: 'what' }, el('b', {}, s.label), el('span', {}, s.count === null ? t('shops.ui.neverRunsOut') : t('shops.ui.onShelf', { count: s.count }))),
      el('div', { class: 'facts' }, s.price > 0 ? ribbon(t('shops.ui.onSale'), 'green') : ribbon(t('shops.ui.inBack'), 'dim')),
      el('div', { class: 'doit' },
        view.can.price ? priceWrap : null,
        view.can.price ? button(t('shops.ui.setPrice'), 'btn-ghost', () => {
          const k = price.value.trim() ? coinsOf(price) : 0;
          if (k === null) return say(t('shops.ui.badAmount'), 'err');
          act('price', { item: s.item, price: k });
        }) : null,
        s.count !== null && s.count > 0 && view.can.stock ? take : null,
        s.count !== null && s.count > 0 && view.can.stock ? button(t('shops.ui.takeBack'), 'btn-ghost', () => act('unstock', { item: s.item, count: qty(take, s.count!) })) : null,
        ministry && view.can.price ? careful(`rm:${s.item}`, t('shops.ui.remove'), t('shops.ui.sure'), 'btn-ghost', () => act('price', { item: s.item, price: 0 })) : null,
      ));
  });
  const adder = ministry && view.can.price && view.items ? picker(view, (item, k) => act('price', { item, price: k }), t('shops.ui.addLine')) : null;
  blocks.push(section(t('shops.ui.onShelves'), shelfRows.length ? el('div', { class: 'list tight' }, ...shelfRows) : el('p', { class: 'hint' }, t('shops.ui.bareShelves')), adder));

  // Ordering in from the supplier, out of the till
  if (view.can.order && view.supply?.length) {
    const inTill = view.till?.balance ?? 0;
    blocks.push(section(t('shops.ui.supply', { supplier: view.supplier ?? '' }),
      el('p', { class: 'hint' }, t('shops.ui.supplyHint'), ' ', el('span', { class: 'intill' }, t('shops.ui.inTheTill'), ' ', purse(inTill))),
      el('div', { class: 'list tight' }, ...view.supply.map((x) => {
        const most = Math.max(0, Math.min(999, Math.floor(inTill / x.cost)));
        const n = Math.max(1, Math.min(ordering.get(x.item) ?? Math.min(5, Math.max(1, most)), Math.max(1, most)));
        return el('div', { class: `row supplyrow${most < 1 ? ' dim' : ''}` }, picture(x),
          el('div', { class: 'what' }, el('b', {}, x.label), el('span', {}, t('shops.ui.listPrice', { amount: money(x.list) }))),
          el('div', { class: 'facts' }, ribbon(t('shops.ui.onShelf', { count: x.onShelf ?? 0 }), x.onShelf ? 'green' : 'dim'), purse(x.cost, 'each')),
          el('div', { class: 'doit' },
            most >= 1 ? stepper(n, most, (k) => { ordering.set(x.item, k); render(); }) : null,
            button(most >= 1 ? t('shops.ui.orderFor', { amount: money(x.cost * n) }) : t('shops.ui.tillShortFor'), 'btn-gold', () => act('order', { item: x.item, count: n, price: x.cost }), most < 1)));
      }))));
  }

  // The "we buy" list
  if (view.can.price && view.items) {
    const wantRows = view.buys.map((w) => {
      const { wrap: priceWrap, box: price } = coinBox({ value: money(w.price), 'data-k': `wp:${w.item}` });
      const wanted = input({ class: 'input qty', inputmode: 'numeric', value: w.wanted === null ? '' : String(w.wanted), placeholder: '∞' });
      return el('div', { class: 'row' }, picture(w),
        el('div', { class: 'what' }, el('b', {}, w.label), el('span', {}, w.wanted === null ? t('shops.ui.wantsAny') : t('shops.ui.wants', { count: w.wanted }))),
        el('div', { class: 'doit' }, priceWrap, wanted,
          button(t('shops.ui.save'), 'btn-ghost', () => {
            const k = coinsOf(price);
            if (!k) return say(t('shops.ui.badAmount'), 'err');
            act('want', { item: w.item, price: k, wanted: wanted.value.trim() ? Math.max(0, Math.floor(Number(wanted.value) || 0)) : null });
          }),
          careful(`want:${w.item}`, t('shops.ui.remove'), t('shops.ui.sure'), 'btn-ghost', () => act('want', { item: w.item, price: 0, wanted: null }))));
    });
    blocks.push(section(t('shops.ui.weBuy'),
      el('p', { class: 'hint' }, view.shop.kind === 'ministry' ? t('shops.ui.weBuyMinistry') : t('shops.ui.weBuyHint')),
      wantRows.length ? el('div', { class: 'list tight' }, ...wantRows) : null,
      picker(view, (item, k) => act('want', { item, price: k, wanted: null }), t('shops.ui.addWant'))));
  }
  return el('div', { class: 'stack' }, ...blocks);
}

/** Pick any item and a price. */
function picker(view: View, done: (item: string, price: number) => void, label: string): HTMLElement {
  const search = input({ placeholder: t('shops.ui.findItem') });
  const list = el('select', { class: 'input' });
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...(view.items ?? []).filter((i) => !q || i.label.toLowerCase().includes(q) || i.item.includes(q)).slice(0, 200).map((i) => el('option', { value: i.item }, i.label)));
  };
  search.oninput = fill;
  fill();
  const { wrap: priceWrap, box: price } = coinBox({ placeholder: t('shops.ui.pricePh') });
  return el('div', { class: 'picker' }, search, list, priceWrap, button(label, 'btn-gold', () => {
    const k = coinsOf(price);
    if (!list.value) return say(t('shops.ui.pickItem'), 'err');
    if (!k) return say(t('shops.ui.badAmount'), 'err');
    done(list.value, k);
  }));
}

/* ---------------- the till ---------------- */

function tillTab(view: View): HTMLElement {
  const till = view.till!;
  const { wrap: takeWrap, box: take } = coinBox({ placeholder: money(till.balance), 'data-k': 'take' });
  const { wrap: putWrap, box: put } = coinBox({ placeholder: '5g', 'data-k': 'put' });
  const kinds: Record<string, string> = { sale: 'coins', levy: 'seal', bought: 'hand', withdraw: 'back', deposit: 'bring', deed: 'scroll', staff: 'users', supply: 'box' };
  return el('div', { class: 'stack' },
    el('div', { class: 'tillhead' },
      el('div', { class: 'balance' }, el('span', {}, t('shops.ui.inTheTill')), purse(till.balance, 'huge')),
      el('div', { class: 'tillacts' },
        view.can.withdraw ? el('div', { class: 'doit' }, takeWrap, button(t('shops.ui.toVault'), 'btn-gold', () => {
          const k = take.value.trim() ? coinsOf(take) : till.balance;
          if (!k) return say(t('shops.ui.badAmount'), 'err');
          act('till', { action: 'withdraw', amount: k });
        }, till.balance <= 0)) : el('p', { class: 'hint' }, t('shops.ui.onlyOwnerTakes')),
        view.can.deposit ? el('div', { class: 'doit' }, putWrap, button(t('shops.ui.float'), 'btn-ghost', () => {
          const k = coinsOf(put);
          if (!k) return say(t('shops.ui.badAmount'), 'err');
          act('till', { action: 'deposit', amount: k });
        })) : null)),
    section(t('shops.ui.ledger'), till.ledger.length ? el('div', { class: 'ledger' }, ...till.ledger.map((l) => el('div', { class: `lline ${l.delta < 0 ? 'neg' : 'pos'}` },
      el('span', { class: 'lic' }, glyph(kinds[l.kind] ?? 'note')),
      el('span', { class: 'lwhen' }, new Date(l.at).toLocaleString(language() === 'no' ? 'nb' : language(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })),
      el('span', { class: 'lwhat' }, el('b', {}, t(`shops.ui.entry.${l.kind}`)), ` ${l.detail}`),
      el('span', { class: 'lwho' }, l.who),
      el('span', { class: 'lsum' }, l.delta === 0 ? '' : `${l.delta > 0 ? '+' : '−'}${money(Math.abs(l.delta))}`)))) : el('p', { class: 'hint' }, t('shops.ui.noLedger'))));
}


/* ---------------- staff ---------------- */

function staffTab(view: View): HTMLElement {
  const st = view.staff!;
  const manage = st.manage !== false && view.can.staff;
  const power = view.can.staffPower;
  const grades = st.grades ?? [];
  const members = st.members.map((m) => {
    const acts: Kid[] = [];
    if (manage && m.grade < power && !m.self) {
      const up = grades.find((g) => g.grade > m.grade);
      const down = [...grades].reverse().find((g) => g.grade < m.grade);
      if (up) acts.push(button(t('shops.ui.promote'), 'btn-ghost small', () => act('staff', { action: 'grade', citizenId: m.citizenId, grade: up.grade })));
      if (down) acts.push(button(t('shops.ui.demote'), 'btn-ghost small', () => act('staff', { action: 'grade', citizenId: m.citizenId, grade: down.grade })));
      acts.push(careful(`fire:${m.citizenId}`, t('shops.ui.letGo'), t('shops.ui.sure'), 'btn-ghost small danger', () => act('staff', { action: 'fire', citizenId: m.citizenId })));
    }
    const top = grades.length ? grades[grades.length - 1]!.grade : 2;
    return el('div', { class: 'row person' },
      el('span', { class: `dot${m.online ? ' on' : ''}`, title: m.online ? t('shops.ui.inTown') : t('shops.ui.away') }),
      el('div', { class: 'what' }, el('b', {}, m.name), el('span', {}, m.self ? t('shops.ui.you') : m.online ? t('shops.ui.inTown') : t('shops.ui.away'))),
      el('div', { class: 'facts' }, ribbon(m.gradeLabel, m.grade >= top ? '' : m.grade > 0 ? 'blue' : 'dim')),
      el('div', { class: 'doit' }, ...acts));
  });
  const hire = st.nearby.map((p) => el('div', { class: 'row person' },
    el('span', { class: 'dot on' }),
    el('div', { class: 'what' }, el('b', {}, p.name)),
    el('div', { class: 'facts' }),
    el('div', { class: 'doit' }, button(t('shops.ui.offerJob'), 'btn-gold small', () => act('staff', { action: 'hire', target: p.id })))));
  const me = st.members.find((m) => m.self);
  const canHire = manage && (st.kind === 'trade' || power >= 2);
  return el('div', { class: 'stack' },
    el('div', { class: 'row person owner' }, el('span', { class: 'dot on' }), el('div', { class: 'what' }, el('b', {}, st.owner ?? ''), el('span', {}, st.kind === 'trade' ? t('shops.ui.tradeStaffHint') : '')), el('div', { class: 'facts' }, ribbon(st.ownerLabel ?? t('shops.rank.3'), '')), el('div', { class: 'doit' })),
    section(t('shops.ui.staff'), members.length ? el('div', { class: 'list tight' }, ...members) : el('p', { class: 'hint' }, t('shops.ui.noStaff'))),
    canHire ? section(t('shops.ui.hire'), el('p', { class: 'hint' }, t('shops.ui.hireHint')), hire.length ? el('div', { class: 'list tight' }, ...hire) : el('p', { class: 'hint' }, t('shops.ui.nobodyNear'))) : null,
    me ? careful('quit', t('shops.ui.quit'), t('shops.ui.sure'), 'btn-ghost danger', () => act('staff', { action: 'quit' })) : null);
}

/* ---------------- the deed ---------------- */

function deedTab(view: View): HTMLElement {
  const d = view.deed!;
  const paper = el('div', { class: 'deed' },
    el('div', { class: 'deed-seal' }, glyph('crown', '', true)),
    el('p', { class: 'deed-kicker' }, t('shops.ui.deedOf')),
    el('h2', {}, view.shop.label),
    el('p', { class: 'deed-body' }, d.forSale ? t('shops.ui.deedForSale') : t('shops.ui.deedHeld', { name: view.shop.owner ?? '' })),
    el('div', { class: 'deed-price' }, el('span', {}, t('shops.ui.deedPrice')), purse(d.price, 'big')),
  );
  const acts: Kid[] = [];
  if (d.forSale) {
    const blocked = view.me.vault === null ? t('shops.ui.noVault') : d.held >= d.max ? t('shops.ui.deedLimit', { count: d.max }) : view.me.vault < d.price ? t('shops.ui.vaultShort') : '';
    acts.push(careful('buydeed', t('shops.ui.buyDeed', { amount: money(d.price) }), t('shops.ui.sureBuy'), 'btn-gold wide', () => act('deed', { action: 'buy' }), !!blocked));
    if (blocked) acts.push(el('p', { class: 'hint' }, blocked));
    else acts.push(el('p', { class: 'fine' }, t('shops.ui.paidFromVault')));
  } else if (view.can.deed) {
    acts.push(section(t('shops.ui.handOn'),
      el('p', { class: 'hint' }, t('shops.ui.handOnHint')),
      view.nearby?.length ? (() => {
        const who = el('select', { class: 'input' }, ...view.nearby!.map((p) => el('option', { value: String(p.id) }, p.name)));
        const { wrap: priceWrap, box: price } = coinBox({ placeholder: '0', 'data-k': 'deedprice' });
        return el('div', { class: 'picker' }, who, priceWrap, button(t('shops.ui.offerDeed'), 'btn-gold', () => {
          const k = price.value.trim() ? coinsOf(price) : 0;
          if (k === null) return say(t('shops.ui.badAmount'), 'err');
          act('deed', { action: 'transfer', target: Number(who.value), price: k });
        }));
      })() : el('p', { class: 'hint' }, t('shops.ui.nobodyNear'))));
    acts.push(section(t('shops.ui.sellUp'),
      el('p', { class: 'hint' }, t('shops.ui.sellUpHint', { amount: money(d.refund) })),
      careful('sellup', t('shops.ui.sellBack', { amount: money(d.refund) }), t('shops.ui.sure'), 'btn-ghost danger', () => act('deed', { action: 'sell' }))));
  }
  return el('div', { class: 'deedwrap' }, paper, el('div', { class: 'stack' }, ...acts));
}


/* ---------------- the whole page ---------------- */

/** Redraws the page, keeping where each list was scrolled to. */
function render() {
  if (!v) return;
  const view = v;
  const list = tabs(view);
  if (!list.some((x) => x.id === tab)) tab = list[0]?.id ?? 'shelves';
  // The basket only keeps what's still on sale.
  let trimmed = false;
  for (const [item, n] of basket) {
    const s = view.shelves.find((x) => x.item === item);
    if (!s || s.price <= 0 || s.count === 0) { basket.delete(item); trimmed = true; }
    else if (s.count !== null && n > s.count) { basket.set(item, s.count); trimmed = true; }
  }

  const scrolls = Array.from(root.querySelectorAll<HTMLElement>('[data-scroll]')).map((e) => [e.dataset.scroll!, e.scrollTop] as const);

  const sub = view.shop.kind === 'ministry' ? t('shops.ui.kind.ministry')
    : view.shop.kind === 'trade' ? t('shops.ui.kind.trade', { job: view.shop.job })
    : view.shop.owner ? t('shops.ui.kind.deedOwned', { name: view.shop.owner }) : t('shops.ui.kind.deedForSale');
  const close = el('button', { class: 'x', type: 'button', title: t('shops.ui.close') }, glyph('close'));
  close.onclick = closeScreen;

  const nav = el('nav', { class: 'tabs', role: 'tablist' }, ...list.map((x, i) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(x.id === tab), title: `${x.label} (${i + 1})` },
      glyph(x.icon), el('span', {}, x.label), x.badge ? el('em', { class: 'badge' }, x.badge) : null);
    b.onclick = () => switchTab(x.id);
    return b;
  }));

  const body = tab === 'sell' ? sellTab(view) : tab === 'stock' ? stockTab(view) : tab === 'till' ? tillTab(view) : tab === 'staff' ? staffTab(view) : tab === 'deed' ? deedTab(view) : shelvesTab(view);
  const bodyBox = el('div', { class: `body t-${tab}`, 'data-scroll': `body:${tab}` }, body);
  const main = body.querySelector<HTMLElement>('.split .shelf');
  if (main) main.dataset.scroll = 'main';
  const blines = body.querySelector<HTMLElement>('.blines');
  if (blines) blines.dataset.scroll = 'blines';

  const type = view.shop.type ?? 'general';
  const fitting = !!view.fitting && tab === 'shelves';
  const card = el('div', { class: `counter frame k-${view.shop.kind} y-${type}` },
    el('header', {},
      el('div', { class: 'crest' }, glyph(typeIcon[type] ?? kindIcon[view.shop.kind] ?? 'coins', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, view.shop.label),
        el('div', { class: 'sub' }, type !== 'general' ? el('span', { class: 'trade' }, t(`shops.ui.type.${type}`)) : null, el('span', { class: 'lic' }, sub), view.me.rankLabel ? ribbon(view.me.rankLabel, view.me.rank < 0 ? 'red' : '') : null)),
      view.shop.kind !== 'deed' || view.shop.owner ? (view.shop.closed ? stamp(t('shops.ui.closed'), 'red') : stamp(t('shops.ui.open'), 'green')) : stamp(t('shops.ui.forSale'), 'amber'),
      el('div', { class: 'wallet' },
        el('div', { class: 'purse' }, el('span', {}, t('shops.ui.purse')), purse(view.me.purse)),
        view.me.vault !== null ? el('div', { class: 'purse' }, el('span', {}, t('shops.ui.vault')), purse(view.me.vault)) : null),
      close),
    ornament(),
    // A customer with only the shelves to look at doesn't need a row of one tab.
    list.length > 1 ? nav : null,
    bodyBox,
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}`, role: 'status', 'aria-live': 'polite' }, note?.text ?? ''), busy ? el('div', { class: 'quill' }, glyph('wand')) : null),
  );
  const keep = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.dataset.k : undefined;
  root.classList.toggle('fitting', fitting);
  root.replaceChildren(el('div', { class: 'veil' }), ...(fitting ? [glass(view)] : []), card);
  reportGlass();
  for (const [k, top] of scrolls) { const e = root.querySelector<HTMLElement>(`[data-scroll="${k}"]`); if (e) e.scrollTop = top; }
  if (keep) root.querySelector<HTMLElement>(`[data-k="${keep}"]`)?.focus();
  if (trimmed && held === null && lastWasRefresh) say(t('shops.ui.basketChanged'), 'err');
}
let lastWasRefresh = false;

/* ---------------- the looking glass ---------------- */

/**
 * A tall mirror beside the counter. The game stands the player's own figure in it (the middle is
 * left clear for that), wearing whatever they're trying on; an engraved figure when it can't.
 */
function glass(view: View): HTMLElement {
  const on = Object.entries(view.trying ?? {}).map(([slot, item]) => ({ slot, s: view.shelves.find((x) => x.item === item) })).filter((x) => x.s);
  const worn = on.map(({ slot, s }) => {
    const b = el('button', { class: 'worn', type: 'button', title: t('shops.ui.takeOff') }, glyph(groupIcon[slot] ?? 'outfit'), el('span', {}, s!.label), glyph('close'));
    b.disabled = busy;
    b.onclick = () => act('tryon', { item: s!.item });
    return b;
  });
  const mirror = el('div', { class: `mirror${glassOff ? ' off' : ''}`, id: 'mirror', title: t('shops.ui.glassHint') }, el('div', { class: 'glass' }), el('div', { class: 'arch' }));
  return el('aside', { class: 'fitroom' },
    el('div', { class: 'fit-title' }, t('shops.ui.glass')),
    mirror,
    el('div', { class: `wornlist${worn.length ? '' : ' none'}${worn.length > 3 ? ' many' : ''}` }, ...(worn.length ? worn : [el('p', { class: 'fine' }, t('shops.ui.glassEmpty')), el('p', { class: 'fine' }, t('shops.ui.glassHint'))])));
}

let lastGlass = '';
/** Tells the client where the glass is (so the game can stand the figure in it), or that it's gone. */
function reportGlass() {
  const g = root.hidden ? null : root.querySelector('#mirror .glass');
  const veil = root.querySelector<HTMLElement>('.veil');
  if (!g) {
    if (lastGlass) { lastGlass = ''; send('glass', {}); }
    return;
  }
  const r = g.getBoundingClientRect();
  const rect = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  // The veil darkens everything but the glass: it sits exactly on it, and its shadow is the dark.
  if (veil) veil.style.cssText = `left:${rect.x}px;top:${rect.y}px;width:${rect.w}px;height:${rect.h}px`;
  const key = JSON.stringify(rect);
  if (key === lastGlass) return;
  lastGlass = key;
  send('glass', { rect });
}
let glassQueued = false;
window.addEventListener('resize', () => {
  if (glassQueued) return;
  glassQueued = true;
  requestAnimationFrame(() => { glassQueued = false; reportGlass(); });
});
// Drag the glass to turn round.
const turning = { on: false, x: 0 };
window.addEventListener('mousedown', (e) => { if (e.button === 0 && (e.target as HTMLElement).closest?.('#mirror')) { turning.on = true; turning.x = e.clientX; e.preventDefault(); } });
window.addEventListener('mousemove', (e) => {
  if (!turning.on) return;
  const by = Math.round((e.clientX - turning.x) * 0.6);
  if (!by) return;
  turning.x = e.clientX;
  send('turn', { by });
});
window.addEventListener('mouseup', () => { turning.on = false; });
on('glass-off', () => { glassOff = true; document.getElementById('mirror')?.classList.add('off'); });

function switchTab(id: string) {
  if (id === tab) return;
  tab = id; arming = null; render();
}

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  lastGlass = '';
  send('close');
}

/** Is the player typing in one of the page's boxes? */
const typing = () => {
  const a = document.activeElement;
  return !!a && root.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA');
};

on('open', (data: View) => {
  const fresh = !v || v.shop.id !== data.shop.id || root.hidden;
  if (fresh) { basket.clear(); selling.clear(); ordering.clear(); query = ''; group = 'all'; arming = null; note = null; pay = data.me.vault !== null && data.me.purse === 0 ? 'gringotts' : 'purse'; }
  v = data;
  held = null;
  tab = data.tab;
  busy = false;
  const wasHidden = root.hidden;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => { busy = false; held = null; v = data; lastWasRefresh = false; render(); });
// Someone else changed the shop. Don't pull the page out from under a half-typed price: wait.
on('refresh', (data: View) => {
  if (!v || data.shop.id !== v.shop.id) return;
  if (typing() && tab !== 'shelves') { held = data; return; }
  v = data;
  lastWasRefresh = true;
  render();
  lastWasRefresh = false;
});
root.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!held || typing()) return;
    v = held; held = null;
    if (!busy) render();
  }, 0);
});
on('done', ({ message }: { message: string }) => {
  // A finished sale empties the basket.
  if (tab === 'shelves') basket.clear();
  if (tab === 'sell') selling.clear();
  if (tab === 'stock') ordering.clear();
  busy = false;
  render();
  say(message, 'ok');
});
on('refused', ({ message, key }: { message?: string; key?: string }) => { busy = false; render(); say(message ?? t(key ?? 'shops.ui.didntWork'), 'err'); });
on('close', () => { root.hidden = true; held = null; lastGlass = ''; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (arming) { arming = null; render(); return; }
    if (typing()) { (document.activeElement as HTMLElement).blur(); return; }
    closeScreen();
    return;
  }
  if (typing() || e.ctrlKey || e.altKey || e.metaKey || !v) return;
  // 1-6 jump between tabs, / goes to the shelf search.
  const list = tabs(v);
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= list.length) { e.preventDefault(); switchTab(list[n - 1]!.id); return; }
  if (e.key === '/' && tab === 'shelves') {
    const box = root.querySelector<HTMLInputElement>('.toolbar .search');
    if (box) { e.preventDefault(); box.focus(); }
  }
});

send('ready');
export {};
