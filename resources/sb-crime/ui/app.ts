/* sb-crime: the fence's counter and the hidden cauldron, one page.
   The client script sends 'open' / 'update' with the view, 'brewed' when a batch is done, 'done'
   and 'error' with a message, and 'close'. What the player does goes back as an event (sell, buy,
   brew, cancel) and the server answers with a fresh view. Nothing here decides anything: prices,
   what's wanted and whether a brew works all come from the server. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { formatCoins, splitCoins, KNUTS_PER_GALLEON, KNUTS_PER_SICKLE } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Thing { item: string; label: string; description: string; category: string; severity: number | null; have: number }
interface Offer extends Thing { price: number; full: number; pct: number; totals: number[] }
interface Ware extends Thing { price: number }
interface FenceView { screen: 'fence'; fence: { id: string; label: string }; purse: number; max: number; buys: Offer[]; sells: Ware[] }
interface Recipe { id: string; label: string; description: string; count: number; seconds: number; risk: number; severity: number | null; category: string; inputs: { item: string; label: string; need: number; have: number }[] }
interface BrewView { screen: 'brew'; still: { id: string; label: string }; brewing: { recipe: string; msLeft: number } | null; recipes: Recipe[] }
type View = FenceView | BrewView;

const root = $('#den');
let v: View | null = null;
let tab: 'buys' | 'sells' = 'buys';
let busy = false;
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
/** How many of each the player means to sell or buy. */
const amount = new Map<string, number>();
/** The recipe picked at the cauldron. */
let picked = '';
/** The batch on the fire: when it's done, by this page's clock. */
let fire: { recipe: string; total: number; endsAt: number } | null = null;
let fireTimer = 0;

const money = (k: number) => formatCoins(k, 'short', language());
const CLASS = ['', 'C', 'B', 'A'];
const catIcon = (c: string) => (['food', 'potion', 'ingredient', 'book', 'document', 'tool', 'valuable'].includes(c) ? c : 'misc');

/* ---------------- small pieces ---------------- */

/** An amount as struck coins: gold, silver and bronze discs, so it reads at a glance in every language. */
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

const klass = (severity: number | null) => (severity ? el('span', { class: `sb-stamp ${severity >= 3 ? 'red' : severity === 2 ? 'amber' : 'dim'}` }, t('crime.ui.classOf', { class: CLASS[severity] ?? '?' })) : null);
const pic = (category: string) => el('div', { class: 'pic' }, glyph(catIcon(category), '', true));
const empty = (text: string, icon: string) => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));

function button(label: Kid[], cls: string, onClick: () => void, disabled = false) {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, ...label);
  b.disabled = disabled || busy;
  b.addEventListener('click', () => { if (!busy && !b.disabled) onClick(); });
  return b;
}

/** − n +, kept between 1 and `max`. */
function stepper(key: string, max: number, onChange: () => void) {
  const now = () => Math.min(Math.max(1, amount.get(key) ?? 1), Math.max(1, max));
  const shown = el('b', { class: 'qty' }, String(now()));
  const step = (by: number, label: string) => {
    const b = el('button', { class: 'nudge', type: 'button', 'aria-label': label }, by < 0 ? '−' : '+');
    b.addEventListener('click', () => { amount.set(key, Math.min(Math.max(1, now() + by), Math.max(1, max))); shown.textContent = String(now()); sync(); onChange(); });
    return b;
  };
  const less = step(-1, t('crime.ui.fewer'));
  const more = step(1, t('crime.ui.more'));
  const sync = () => { less.disabled = now() <= 1; more.disabled = now() >= max; };
  sync();
  return { node: el('span', { class: 'stepper' }, less, shown, more), value: now };
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; root.querySelector('.note')?.classList.remove('on'); }, kind === 'err' ? 5000 : 3600);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

function act(event: string, input: Record<string, unknown>) {
  if (busy) return;
  busy = true;
  root.classList.add('busy');
  send(event, input);
  // If nothing comes back (a dropped message), don't leave the page locked.
  window.setTimeout(() => { if (busy) { busy = false; render(); } }, 8000);
}

function closeScreen() {
  if (root.hidden) return;
  root.classList.add('leaving');
  window.setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  stopFire();
  send('close');
}

function shell(icon: string, title: string, sub: string, side: Kid, ...body: Kid[]) {
  const x = el('button', { class: 'x', type: 'button', 'aria-label': t('crime.ui.close') }, glyph('close'));
  x.addEventListener('click', closeScreen);
  return el('section', { class: `slab frame ${v?.screen ?? ''}` },
    el('header', {},
      el('div', { class: 'crest' }, glyph(icon)),
      el('div', { class: 'titles' }, el('h2', {}, title), el('div', { class: 'sub' }, sub)),
      side, x,
    ),
    ornament(),
    ...body,
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}`, role: 'status' }, note?.text ?? ''), el('span', { class: 'keys' }, t(v?.screen === 'brew' ? 'crime.ui.keysClose' : 'crime.ui.keys'))),
  );
}

/* ---------------- the fence ---------------- */

function fenceRow(x: Offer | Ware, selling: boolean, view: FenceView) {
  const offer = x as Offer;
  const max = selling ? Math.min(x.have, view.max) : Math.max(1, Math.min(view.max, Math.floor(view.purse / Math.max(1, x.price))));
  const can = selling ? x.have > 0 : view.purse >= x.price;
  const total = el('span', { class: 'total' });
  const pick = stepper(`${selling ? 's' : 'b'}:${x.item}`, max, () => paint());
  const sum = () => (selling ? offer.totals[pick.value() - 1] ?? offer.price * pick.value() : x.price * pick.value());
  const go = button([glyph(selling ? 'coins' : 'satchel'), t(selling ? 'crime.ui.sell' : 'crime.ui.buy')], 'btn-gold small', () => act(selling ? 'sell' : 'buy', { item: x.item, count: pick.value() }), !can);
  const paint = () => total.replaceChildren(purse(sum()));
  paint();
  const market = selling ? el('div', { class: `market${offer.pct < 100 ? ' down' : ''}`, title: t('crime.ui.glutHint') },
    el('span', { class: 'meter' }, el('i', { style: `width:${Math.max(4, Math.min(100, offer.pct))}%` })),
    el('small', {}, offer.pct >= 100 ? t('crime.ui.payingFull') : t('crime.ui.paying', { pct: offer.pct })),
  ) : null;
  return el('article', { class: `row${can ? '' : ' cant'}${x.severity ? ` sev${x.severity}` : ''}` },
    pic(x.category),
    el('div', { class: 'what' },
      el('div', { class: 'name' }, el('b', {}, x.label), klass(x.severity)),
      x.description ? el('small', {}, x.description) : null,
      market,
    ),
    el('div', { class: 'have' }, x.have > 0 ? t('crime.ui.have', { count: x.have }) : ''),
    el('div', { class: 'each' }, purse(x.price), el('small', {}, t('crime.ui.each'))),
    can ? pick.node : el('span', { class: 'stepper ghost' }),
    el('div', { class: 'go' }, can ? total : null, go),
  );
}

function drawFence(view: FenceView) {
  const mine = view.buys.filter((b) => b.have > 0);
  const others = view.buys.filter((b) => b.have <= 0);
  const tabBtn = (id: 'buys' | 'sells', icon: string, label: string, count: number) => {
    const b = el('button', { class: `tab${tab === id ? ' on' : ''}`, type: 'button' }, glyph(icon), label, count ? el('i', { class: 'badge' }, String(count)) : null);
    b.addEventListener('click', () => { if (tab !== id) { tab = id; render(); } });
    return b;
  };
  const list = tab === 'buys'
    ? [
      mine.length ? null : empty(t('crime.ui.nothingToSell'), 'satchel'),
      ...mine.map((x) => fenceRow(x, true, view)),
      others.length ? el('h3', {}, t('crime.ui.alsoWant')) : null,
      ...others.map((x) => fenceRow(x, true, view)),
    ]
    : (view.sells.length ? view.sells.map((x) => fenceRow(x, false, view)) : [empty(t('crime.ui.noWares'), 'box')]);
  return shell('coins', view.fence.label, t('crime.ui.fenceSub'),
    el('div', { class: 'wallet' }, el('span', {}, t('crime.ui.purse')), purse(view.purse)),
    el('nav', { class: 'tabs' }, tabBtn('buys', 'hand', t('crime.ui.tab.buys'), mine.length), tabBtn('sells', 'box', t('crime.ui.tab.sells'), 0)),
    el('div', { class: 'body' }, ...list, tab === 'buys' ? el('p', { class: 'hint' }, t('crime.ui.glutHint')) : null),
  );
}

/* ---------------- the cauldron ---------------- */

function stopFire() { window.clearInterval(fireTimer); fireTimer = 0; }
function tickFire() {
  const bar = root.querySelector<HTMLElement>('.fire .bar i');
  const left = root.querySelector<HTMLElement>('.fire .left');
  if (!fire || !bar || !left) return stopFire();
  const ms = Math.max(0, fire.endsAt - Date.now());
  bar.style.width = `${Math.min(100, 100 - (ms / Math.max(1, fire.total)) * 100)}%`;
  left.textContent = t('crime.ui.seconds', { seconds: Math.ceil(ms / 1000) });
}

function drawBrew(view: BrewView) {
  if (!view.recipes.some((r) => r.id === picked)) picked = view.recipes.find((r) => r.inputs.every((i) => i.have >= i.need))?.id ?? view.recipes[0]?.id ?? '';
  // The server says how long is left; from here the page counts it down itself.
  if (view.brewing) {
    const total = (view.recipes.find((r) => r.id === view.brewing!.recipe)?.seconds ?? 1) * 1000;
    if (!fire || fire.recipe !== view.brewing.recipe) fire = { recipe: view.brewing.recipe, total, endsAt: Date.now() + view.brewing.msLeft };
    picked = view.brewing.recipe;
  } else fire = null;
  const now = view.recipes.find((r) => r.id === picked);
  const ready = !!now && now.inputs.every((i) => i.have >= i.need);

  const card = (r: Recipe) => {
    const ok = r.inputs.every((i) => i.have >= i.need);
    const b = el('button', { class: `recipe${r.id === picked ? ' on' : ''}${ok ? '' : ' short'}`, type: 'button', 'aria-pressed': String(r.id === picked) },
      pic(r.category),
      el('div', { class: 'what' },
        el('div', { class: 'name' }, el('b', {}, r.label), klass(r.severity)),
        el('div', { class: 'needs' }, ...r.inputs.map((i) => el('span', { class: `need${i.have >= i.need ? ' ok' : ''}` }, glyph(i.have >= i.need ? 'check' : 'close'), `${i.label} ×${i.need}`))),
      ),
    );
    b.disabled = !!fire;
    b.addEventListener('click', () => { if (picked !== r.id) { picked = r.id; render(); } });
    return b;
  };

  const pot = el('div', { class: `pot${fire ? ' lit' : ''}` },
    el('div', { class: 'steam' }, el('i', {}), el('i', {}), el('i', {})),
    glyph('potion', '', true),
    el('div', { class: 'embers' }),
  );
  const side = !now ? empty(t('crime.ui.noRecipes'), 'potion') : el('aside', { class: 'bench' },
    pot,
    el('h3', {}, now.label),
    now.description ? el('p', { class: 'flavour' }, now.description) : null,
    el('div', { class: 'facts' },
      el('div', {}, glyph('potion'), el('span', {}, t('crime.ui.makes', { count: now.count }))),
      el('div', {}, glyph('hourglass'), el('span', {}, t('crime.ui.seconds', { seconds: now.seconds }))),
      el('div', { class: now.risk >= 25 ? 'risky' : '' }, glyph('alert'), el('span', {}, t('crime.ui.risk', { pct: now.risk }))),
    ),
    el('div', { class: 'stock' }, ...now.inputs.map((i) => el('div', { class: i.have >= i.need ? 'ok' : 'low' },
      glyph(i.have >= i.need ? 'check' : 'close'), el('span', {}, `${i.label} ×${i.need}`), el('em', {}, t('crime.ui.have', { count: i.have }))))),
    fire
      ? el('div', { class: 'fire' },
        el('div', { class: 'bar' }, el('i', {})),
        el('div', { class: 'row' }, el('span', { class: 'left' }), button([t('crime.ui.stop')], 'btn-ghost small', () => { fire = null; act('cancel', {}); window.setTimeout(() => act('refresh', {}), 150); })),
        el('p', { class: 'hint' }, t('crime.ui.stayClose')),
      )
      : el('div', { class: 'fire' },
        button([glyph('flame'), t('crime.ui.brewBtn')], 'btn-gold', () => act('brew', { recipe: now.id }), !ready),
        ready ? null : el('p', { class: 'hint warn' }, t('crime.ui.missing')),
      ),
  );
  return shell('potion', view.still.label, t('crime.ui.brewSub'), null,
    el('div', { class: 'split' },
      el('div', { class: 'body' }, el('h3', {}, t('crime.ui.recipes')), ...view.recipes.map(card)),
      side,
    ),
  );
}

/* ---------------- drawing ---------------- */

function render() {
  if (!v) return;
  root.classList.toggle('busy', busy);
  const scroll = root.querySelector('.body')?.scrollTop ?? 0;
  root.replaceChildren(el('div', { class: 'veil' }), v.screen === 'fence' ? drawFence(v) : drawBrew(v));
  const body = root.querySelector('.body');
  if (body) body.scrollTop = scroll;
  if (v.screen === 'brew' && fire) { tickFire(); if (!fireTimer) fireTimer = window.setInterval(tickFire, 200); } else stopFire();
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden || !v || v.screen !== data.screen) { amount.clear(); note = null; tab = 'buys'; fire = null; }
  v = data;
  busy = false;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); window.setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => { busy = false; v = data; render(); });
on('brewed', ({ ok, message, view }: { ok: boolean; message: string; view: View }) => { busy = false; fire = null; v = view; render(); say(message, ok ? 'ok' : 'err'); });
on('done', ({ message }: { message: string }) => { busy = false; amount.clear(); render(); say(message, 'ok'); });
on('error', ({ message, key }: { message?: string; key?: string }) => { busy = false; render(); say(message ?? t(key ?? 'crime.ui.didntWork'), 'err'); });
on('close', () => { root.hidden = true; stopFire(); fire = null; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || !v) return;
  if (e.key === 'Escape') { e.preventDefault(); closeScreen(); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (v.screen === 'fence' && (e.key === '1' || e.key === '2')) { e.preventDefault(); const to = e.key === '1' ? 'buys' : 'sells'; if (tab !== to) { tab = to; render(); } }
});

send('ready');
export {};
