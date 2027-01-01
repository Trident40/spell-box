/* sb-potions: the herb plot and the cauldron, one page.
   The client script sends 'open' / 'update' with the view, 'done' and 'error' with a message, and
   'close'. What the player does goes back as one event ('act') and the server answers with a fresh
   view. Nothing here decides anything: what grows, what is ripe and what a cauldron gives all come
   from the server. The page only counts the time down between views. */

import { $, el, glyph, on, onLanguage, ornament, send, svg, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Thing { item: string; label: string; have: number; icons: string[]; category: string }
interface Skill { points: number; rank: number; title: string; next: number | null; from: number; craft: 'potions' | 'herbology' }
interface Crop {
  plant: string; label: string; art: string | null; stage: string; progress: number; msLeft: number; ripe: boolean; withered: boolean; thirsty: boolean;
  watered: boolean; fertiliser: string | null; mine: boolean; byName: string; claimLeft: number; witherLeft: number; harvest: number; gives: Thing | null;
}
interface Seed { plant: string; label: string; art: string | null; seed: Thing; gives: string; yield: number; minutes: number; size: string; fits: boolean; level: number; rank: string; locked: boolean }
interface PlotView { screen: 'plot'; place: { id: string; size: string }; art: string; skill: Skill; planted: number; max: number; crop: Crop | null; seeds: Seed[]; fertilisers: Thing[] }
interface Input extends Thing { need: number }
interface Recipe extends Thing { id: string; about: string; count: number; seconds: number; level: number; rank: string; locked: boolean; does: string[]; inputs: Input[] }
interface Brew { ingredients: string; id: string; label: string; icons: string[]; batches: number; msLeft: number; total: number; ready: boolean; here: boolean; at: string }
interface BrewView { screen: 'brew'; place: { id: string; label: string }; art: string; skill: Skill; maxBatches: number; slots: { used: number; max: number }; brews: Brew[]; recipes: Recipe[] }
type View = PlotView | BrewView;

const root = $('#bench');
let v: View | null = null;
/** When the view arrived, by this page's clock: every "time left" in it counts from here. */
let seenAt = 0;
let busy = false;
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
let ticker = 0;
let watchdog = 0;
let closing = 0;
let question: HTMLDialogElement | null = null;
/** The recipe picked at the cauldron, and how many batches of it. */
let picked = '';
let batches = 1;
/** The seed picked at the plot. */
let seedPick = '';

const left = (ms: number) => Math.max(0, ms - (Date.now() - seenAt));
const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? t('potions.ui.minSec', { minutes: Math.floor(s / 60), seconds: String(s % 60).padStart(2, '0') }) : t('potions.ui.seconds', { seconds: s });
};

/* ---------------- pictures ---------------- */

/** An item's picture: each address in turn, and the pen-drawn glyph when none of them loads. */
function pic(x: { icons: string[]; category: string }, cls = '') {
  const box = el('div', { class: `pic ${cls}` });
  const drawn = () => { box.replaceChildren(glyph(x.category === 'potion' ? 'potion' : 'ingredient', '', true)); box.classList.add('drawn'); };
  const tryAt = (i: number) => {
    const url = x.icons[i];
    if (!url) return drawn();
    const img = el('img', { alt: '', draggable: 'false' });
    img.onerror = () => tryAt(i + 1);
    img.src = url;
    box.replaceChildren(img);
  };
  tryAt(0);
  return box;
}

/** Our own drawing of a plant in its pot, for a server without the picture CDN (or a plant it has no pictures of). */
function potted(stage: string) {
  const grown = { seed: 0, seedling: 1, sprout: 2, growing: 3, wilting: 3, mature: 4, withered: 4 }[stage] ?? 0;
  const droop = stage === 'wilting' || stage === 'withered';
  const leaf = (x: number, y: number, r: number, flip: boolean) => `<path class="leaf" d="M${x} ${y}q${flip ? -r : r} ${-r * 0.9} ${flip ? -r * 1.5 : r * 1.5} ${droop ? r * 0.5 : -r * 0.2}q${flip ? r * 0.9 : -r * 0.9} ${r * 0.5} ${flip ? r * 1.5 : -r * 1.5} ${droop ? -r * 0.5 : r * 0.2}z"/>`;
  const stem = grown ? `<path class="stem" d="M60 150q${droop ? 10 : -3} ${-grown * 12} ${droop ? 8 : 0} ${-grown * 24}"/>` : '';
  const leaves = [grown >= 1 ? leaf(60, 150 - 16, 9, false) : '', grown >= 2 ? leaf(60, 150 - 34, 12, true) : '', grown >= 3 ? leaf(60, 150 - 56, 14, false) + leaf(60, 150 - 70, 12, true) : '',
    grown >= 4 ? `<circle class="bloom" cx="${droop ? 68 : 60}" cy="${150 - 100}" r="9"/>` : ''].join('');
  return svg(`<svg viewBox="0 0 120 220" class="potted ${stage}" aria-hidden="true">
    <ellipse class="shade" cx="60" cy="206" rx="40" ry="6"/>${stem}${leaves}
    <path class="pot" d="M26 150h68l-8 52a6 6 0 0 1-6 5H40a6 6 0 0 1-6-5z"/><path class="rim" d="M20 140h80v12H20z"/>
    ${grown === 0 ? '<ellipse class="soil" cx="60" cy="141" rx="30" ry="3"/>' : ''}</svg>`);
}

/** A tall picture from the icon CDN (a plant's growth stage, the cauldron), with our own drawing behind it until it loads, and if it never does. */
function art(url: string | null, fallback: Node) {
  const box = el('div', { class: 'art' }, fallback);
  if (url) {
    const img = el('img', { alt: '', draggable: 'false' });
    img.onload = () => { box.replaceChildren(img); };
    img.src = url;
  }
  return box;
}

function cauldronDrawn(state: string) {
  return el('div', { class: `pot-drawn ${state}` }, el('div', { class: 'steam' }, el('i', {}), el('i', {}), el('i', {})), glyph('potion', '', true), el('div', { class: 'embers' }));
}

/* ---------------- small pieces ---------------- */

function button(label: Kid[], cls: string, onClick: () => void, disabled = false) {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, ...label);
  b.disabled = disabled || busy;
  b.addEventListener('click', () => { if (!busy && !b.disabled) onClick(); });
  return b;
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  window.clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; root.querySelector('.note')?.classList.remove('on'); }, kind === 'err' ? 5000 : 3600);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

function dismiss() {
  question?.close();
  question?.remove();
  question = null;
}

function discard(action: 'clear' | 'tip', label: string, detail: string, arg = '') {
  if (busy || question) return;
  const cancel = button([t('potions.ui.close')], 'btn-ghost', dismiss);
  const confirm = button([label], 'btn-gold', () => {
    if (question !== dialog) return;
    dismiss();
    act(action, arg);
  });
  const dialog = el('dialog', { class: 'discard' },
    el('h3', {}, label + '?'), el('p', {}, detail), el('div', { class: 'actions' }, cancel, confirm));
  question = dialog;
  root.append(dialog);
  dialog.addEventListener('cancel', dismiss);
  dialog.showModal();
  cancel.focus();
}

function act(action: string, arg = '', extra: Record<string, unknown> = {}) {
  if (busy) return;
  busy = true;
  root.classList.add('busy');
  send('act', { action, arg, ...extra });
  window.clearTimeout(watchdog);
  watchdog = window.setTimeout(() => {
    if (busy && !root.hidden) send('act', { action: 'look', arg: '' });
  }, 8000);
}

function closeScreen() {
  if (root.hidden) return;
  root.classList.add('leaving');
  window.clearTimeout(watchdog);
  closing = window.setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  window.clearInterval(ticker);
  ticker = 0;
  send('close');
}

function rank(skill: Skill) {
  const span = skill.next === null ? 1 : Math.max(0, Math.min(1, (skill.points - skill.from) / Math.max(1, skill.next - skill.from)));
  return el('div', { class: 'rank', title: skill.next === null ? t('potions.ui.rankTop') : t('potions.ui.rankNext', { points: skill.next - skill.points }) },
    el('span', {}, t(`potions.ui.craft.${skill.craft}`)),
    el('b', {}, skill.title),
    el('div', { class: 'meter' }, el('i', { style: `width:${Math.round(span * 100)}%` })),
  );
}

function shell(icon: string, title: string, sub: string, skill: Skill, ...body: Kid[]) {
  const x = el('button', { class: 'x', type: 'button', 'aria-label': t('potions.ui.close') }, glyph('close'));
  x.addEventListener('click', closeScreen);
  return el('section', { class: `slab frame ${v?.screen ?? ''}` },
    el('header', {},
      el('div', { class: 'crest' }, glyph(icon)),
      el('div', { class: 'titles' }, el('h2', {}, title), el('div', { class: 'sub' }, sub)),
      rank(skill), x,
    ),
    ornament(),
    ...body,
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}`, role: 'status' }, note?.text ?? ''), el('span', { class: 'keys' }, t('potions.ui.keys'))),
  );
}

const empty = (text: string, icon: string) => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));
const fact = (icon: string, text: string, cls = '') => el('div', { class: `fact ${cls}` }, glyph(icon), el('span', {}, text));
const bar = (cls: string) => el('div', { class: `bar ${cls}` }, el('i', {}));

/* ---------------- the herb plot ---------------- */

function drawPlot(view: PlotView) {
  const c = view.crop;
  const title = t('potions.ui.plot.title');
  const sub = t(`potions.ui.plot.size.${view.place.size}`);
  if (c) {
    const url = view.art && c.art ? `${view.art}herbs/${c.art}/${c.stage}.webp` : null;
    const state = c.withered ? ['red', 'withered'] : c.ripe ? ['green', 'ripe'] : c.thirsty ? ['amber', 'thirsty'] : ['dim', 'growing'];
    const bed = el('aside', { class: `bed ${c.stage}` },
      art(url, potted(c.stage)),
      el('h3', {}, c.label),
      el('span', { class: `sb-stamp ${state[0]}` }, t(`potions.ui.plot.state.${state[1]}`)),
      c.ripe ? null : el('div', { class: 'grow' }, bar('green'), el('span', { class: 'left', 'data-ms': String(c.msLeft), 'data-total': String(c.msLeft / Math.max(0.0001, 1 - c.progress)) })),
    );
    const canPick = c.ripe && !c.withered && (c.mine || c.claimLeft <= 0);
    const care = el('div', { class: 'care' },
      el('h3', {}, t('potions.ui.plot.care')),
      fact('user', c.mine ? t('potions.ui.plot.yours') : t('potions.ui.plot.by', { name: c.byName })),
      c.gives ? fact('ingredient', t('potions.ui.plot.gives', { count: c.harvest, item: c.gives.label })) : null,
      c.ripe ? null : fact(c.watered ? 'check' : c.thirsty ? 'alert' : 'hourglass',
        t(c.watered ? 'potions.ui.plot.wateredFact' : c.thirsty ? 'potions.ui.plot.thirstyFact' : 'potions.ui.plot.notThirstyFact'), c.thirsty ? 'warn' : c.watered ? 'good' : ''),
      c.ripe && !c.watered && !c.withered ? fact('alert', t('potions.ui.plot.parched'), 'warn') : null,
      c.fertiliser ? fact('check', t('potions.ui.plot.fedWith', { item: c.fertiliser }), 'good') : null,
      !c.mine && c.claimLeft > 0 ? fact('lock', t('potions.ui.plot.claimed', { name: c.byName }), 'warn') : null,
      c.withered ? fact('alert', t('potions.ui.plot.witheredFact'), 'warn') : null,
      el('div', { class: 'actions' },
        canPick ? button([glyph('hand'), t('potions.ui.plot.harvest')], 'btn-gold', () => act('harvest')) : null,
        !c.ripe && !c.watered ? button([glyph('wand'), t('potions.ui.plot.water')], c.thirsty ? 'btn-gold' : 'btn-ghost', () => act('water'), !c.thirsty) : null,
        ...view.fertilisers.map((f) => button([pic(f, 'tiny'), t('potions.ui.plot.fertilise', { item: f.label, count: f.have })], 'btn-ghost', () => act('fertilise', f.item), f.have < 1)),
        c.mine || c.withered || (c.ripe && c.claimLeft <= 0) ? button([glyph('close'), t(c.withered ? 'potions.ui.plot.clearDead' : 'potions.ui.plot.clear')], 'btn-ghost small', () => discard('clear', t(c.withered ? 'potions.ui.plot.clearDead' : 'potions.ui.plot.clear'), c.label + (c.fertiliser ? ' · ' + c.fertiliser : ''))) : null,
      ),
      !c.ripe && !c.watered && !c.thirsty ? el('p', { class: 'hint' }, t('potions.ui.plot.waterHint')) : null,
    );
    return shell('ingredient', title, sub, view.skill, el('div', { class: 'split' }, bed, care));
  }

  const can = (s: Seed) => !s.locked && s.fits && s.seed.have > 0;
  if (!view.seeds.some((s) => s.plant === seedPick)) seedPick = view.seeds.find(can)?.plant ?? view.seeds[0]?.plant ?? '';
  const now = view.seeds.find((s) => s.plant === seedPick);
  const full = view.planted >= view.max;
  const row = (s: Seed) => {
    const b = el('button', { class: `line${s.plant === seedPick ? ' on' : ''}${can(s) ? '' : ' short'}`, type: 'button', 'aria-pressed': String(s.plant === seedPick) },
      pic(s.seed),
      el('div', { class: 'what' },
        el('div', { class: 'name' }, el('b', {}, s.label), s.locked ? el('span', { class: 'sb-stamp dim' }, s.rank) : !s.fits ? el('span', { class: 'sb-stamp amber' }, t(`potions.ui.plot.needs.${s.size}`)) : null),
        el('small', {}, t('potions.ui.plot.seedLine', { count: s.yield, item: s.gives, minutes: s.minutes })),
      ),
      el('em', { class: s.seed.have > 0 ? 'have' : 'have none' }, t('potions.ui.have', { count: s.seed.have })),
    );
    b.addEventListener('click', () => { if (seedPick !== s.plant) { seedPick = s.plant; render(); } });
    return b;
  };
  const bed = el('aside', { class: 'bed bare' },
    art(view.art && now?.art ? `${view.art}herbs/${now.art}/empty.webp` : null, potted('seed')),
    el('h3', {}, now ? now.label : t('potions.ui.plot.bare')),
    el('span', { class: 'sb-stamp dim' }, t('potions.ui.plot.state.bare')),
    now ? button([glyph('plus'), t('potions.ui.plot.plant')], 'btn-gold', () => act('plant', now.plant), !can(now) || full) : null,
    now && !can(now) ? el('p', { class: 'hint warn' }, now.locked ? t('potions.ui.needRank', { rank: now.rank }) : !now.fits ? t(`potions.ui.plot.needs.${now.size}`) : t('potions.ui.plot.noSeed', { item: now.seed.label }))
      : full ? el('p', { class: 'hint warn' }, t('potions.ui.plot.full', { max: view.max })) : null,
  );
  return shell('ingredient', title, sub, view.skill,
    el('div', { class: 'split' }, bed,
      el('div', { class: 'body' }, el('h3', {}, t('potions.ui.plot.seeds', { planted: view.planted, max: view.max })),
        ...(view.seeds.length ? view.seeds.map(row) : [empty(t('potions.ui.plot.nothing'), 'ingredient')]))),
  );
}

/* ---------------- the cauldron ---------------- */

function drawBrew(view: BrewView) {
  if (!view.recipes.some((r) => r.id === picked)) {
    picked = view.recipes.find((r) => !r.locked && r.inputs.every((i) => i.have >= i.need))?.id ?? view.recipes.find((r) => !r.locked)?.id ?? view.recipes[0]?.id ?? '';
    batches = 1;
  }
  const now = view.recipes.find((r) => r.id === picked);
  batches = Math.min(Math.max(1, batches), view.maxBatches);
  const ready = !!now && !now.locked && now.inputs.every((i) => i.have >= i.need * batches);
  const full = view.slots.used >= view.slots.max;
  const here = view.brews.filter((b) => b.here);
  const state = here.some((b) => b.ready) ? 'ready' : here.length ? 'brewing' : 'cold';

  const line = (r: Recipe) => {
    const ok = !r.locked && r.inputs.every((i) => i.have >= i.need);
    const b = el('button', { class: `line${r.id === picked ? ' on' : ''}${ok ? '' : ' short'}`, type: 'button', 'aria-pressed': String(r.id === picked) },
      pic(r),
      el('div', { class: 'what' },
        el('div', { class: 'name' }, el('b', {}, r.label), r.locked ? el('span', { class: 'sb-stamp dim' }, r.rank) : null),
        el('div', { class: 'needs' }, ...r.inputs.map((i) => el('span', { class: `need${i.have >= i.need ? ' ok' : ''}` }, glyph(i.have >= i.need ? 'check' : 'close'), `${i.label} ×${i.need}`))),
      ),
    );
    b.addEventListener('click', () => { if (picked !== r.id) { picked = r.id; batches = 1; render(); } });
    return b;
  };

  const fire = (b: Brew) => el('div', { class: `fire${b.ready ? ' ready' : ''}${b.here ? '' : ' away'}` },
    pic({ icons: b.icons, category: 'potion' }, 'tiny'),
    el('div', { class: 'what' },
      el('b', {}, b.batches > 1 ? `${b.label} ×${b.batches}` : b.label),
      b.ready ? el('small', { class: 'good' }, b.here ? t('potions.ui.brew.ready') : t('potions.ui.brew.readyAt', { place: b.at }))
        : el('div', { class: 'grow' }, bar('ember'), el('span', { class: 'left', 'data-ms': String(b.msLeft), 'data-total': String(b.total) })),
      !b.ready && !b.here ? el('small', {}, t('potions.ui.brew.at', { place: b.at })) : null,
    ),
    b.here && b.ready ? button([glyph('potion'), t('potions.ui.brew.bottle')], 'btn-gold small', () => act('bottle', b.id)) : null,
    b.here && !b.ready ? button([t('potions.ui.brew.tip')], 'btn-ghost small', () => discard('tip', t('potions.ui.brew.tip'), [b.label + ' ×' + b.batches, b.ingredients].filter(Boolean).join(' · '), b.id)) : null,
  );

  const stepper = () => {
    const nudge = (by: number, label: string) => {
      const b = el('button', { class: 'nudge', type: 'button', 'aria-label': label }, by < 0 ? '−' : '+');
      b.disabled = by < 0 ? batches <= 1 : batches >= view.maxBatches;
      b.addEventListener('click', () => { batches = Math.min(Math.max(1, batches + by), view.maxBatches); render(); });
      return b;
    };
    return el('span', { class: 'stepper' }, nudge(-1, t('potions.ui.fewer')), el('b', { class: 'qty' }, String(batches)), nudge(1, t('potions.ui.more')));
  };

  const side = !now ? el('aside', { class: 'bed' }, empty(t('potions.ui.brew.noRecipes'), 'potion')) : el('aside', { class: `bed ${state}` },
    art(view.art ? `${view.art}cauldron/pewter/${state}.webp` : null, cauldronDrawn(state)),
    el('h3', {}, now.label),
    now.about ? el('p', { class: 'flavour' }, now.about) : null,
    ...now.does.map((d) => fact('sparkle', d, 'good')),
    el('div', { class: 'stock' }, ...now.inputs.map((i) => el('div', { class: i.have >= i.need * batches ? 'ok' : 'low' },
      pic(i, 'tiny'), el('span', {}, `${i.label} ×${i.need * batches}`), el('em', {}, t('potions.ui.have', { count: i.have }))))),
    el('div', { class: 'go' },
      el('div', { class: 'row' },
        el('span', {}, t('potions.ui.brew.batches')), stepper(),
        el('span', { class: 'time' }, glyph('hourglass'), clock(now.seconds * (1 + (batches - 1) / 2) * 1000)),
      ),
      button([glyph('flame'), t('potions.ui.brew.brew', { count: now.count * batches })], 'btn-gold', () => act('brew', now.id, { batches }), !ready || full),
      now.locked ? el('p', { class: 'hint warn' }, t('potions.ui.needRank', { rank: now.rank }))
        : full ? el('p', { class: 'hint warn' }, t('potions.ui.brew.full', { max: view.slots.max }))
          : ready ? null : el('p', { class: 'hint warn' }, t('potions.ui.brew.missing')),
    ),
  );

  return shell('potion', view.place.label, t('potions.ui.brew.sub'), view.skill,
    el('div', { class: 'split' },
      side,
      el('div', { class: 'body' },
        view.brews.length ? el('h3', {}, t('potions.ui.brew.onFire', { used: view.slots.used, max: view.slots.max })) : null,
        ...view.brews.map(fire),
        el('h3', {}, t('potions.ui.brew.recipes')),
        ...(view.recipes.length ? view.recipes.map(line) : [empty(t('potions.ui.brew.noRecipes'), 'book')]),
      ),
    ),
  );
}

/* ---------------- drawing ---------------- */

/** Counts every bar and "time left" down, and asks for a fresh view the moment one of them is done. */
function tick() {
  if (!v || root.hidden) return;
  let due = false;
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('.left[data-ms]'))) {
    const ms = left(Number(node.dataset.ms));
    const total = Math.max(1, Number(node.dataset.total));
    node.textContent = clock(ms);
    const fill = node.parentElement?.querySelector<HTMLElement>('.bar i');
    if (fill) fill.style.width = `${Math.min(100, 100 - (ms / total) * 100)}%`;
    if (ms <= 0) due = true;
  }
  const c = v.screen === 'plot' ? v.crop : null;
  if (c && ((c.claimLeft > 0 && !left(c.claimLeft)) || (c.witherLeft > 0 && !left(c.witherLeft)))) due = true;
  if (due && !busy) { dismiss(); act('look'); }
}

function render() {
  if (!v) return;
  root.classList.toggle('busy', busy);
  const scroll = root.querySelector('.body')?.scrollTop ?? 0;
  dismiss();
  root.replaceChildren(el('div', { class: 'veil' }), v.screen === 'plot' ? drawPlot(v) : drawBrew(v));
  const body = root.querySelector('.body');
  if (body) body.scrollTop = scroll;
  tick();
  if (!ticker) ticker = window.setInterval(tick, 500);
}

const release = () => { window.clearTimeout(watchdog); busy = false; };
const take = (data: View) => { release(); v = data; seenAt = Date.now(); };
on('open', (data: View) => {
  window.clearTimeout(closing);
  root.classList.remove('leaving');
  const wasHidden = root.hidden;
  if (wasHidden || !v || v.place.id !== data.place.id) { note = null; picked = ''; seedPick = ''; batches = 1; }
  take(data);
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); window.setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => { take(data); render(); });
on('done', ({ message }: { message: string }) => { release(); render(); say(message, 'ok'); });
on('refused', ({ message, key }: { message?: string; key?: string }) => { release(); render(); say(message ?? t(key ?? 'potions.ui.didntWork'), 'err'); });
on('close', () => { dismiss(); release(); root.hidden = true; window.clearInterval(ticker); ticker = 0; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || !v) return;
  if (e.key === 'Escape') { e.preventDefault(); if (question) dismiss(); else closeScreen(); }
});

send('ready');
export {};
