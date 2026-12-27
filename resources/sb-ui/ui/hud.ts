/* sb-ui: the HUD. Who you are and what's in your purse (top right), your health and your breath
   (bottom middle), where you are and the castle clock, and anything a resource asks to keep on screen
   (the current lesson, a job, a countdown). sb-ui's client script feeds it; it never answers.

   Everything here is drawn once and then updated in place: an event that changes nothing on screen
   touches nothing, and moving parts only ever animate transform and opacity. */

import { $, drawnCrest as crest, el, glyph, hasGlyph, on, onLanguage, ornament, t, t as tr, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

// Before anything is drawn (this file loads ahead of app.ts).
useLocales(locales);

/* ---------------- what arrives ---------------- */

interface Hud {
  hidden?: boolean;
  name: string; house: string; stage: 'student' | 'graduate'; year: number;
  purse: number; gringotts: number; job: string; onDuty: boolean;
  /** Their session number, the one people type in commands. */
  session: number | null;
}

export interface HudConfig {
  health: { show: boolean; numbers: boolean; lowAt: number };
  stamina: { show: boolean };
  mounts: boolean;
  location: boolean;
  clock: boolean;
  tracker: boolean;
  session: boolean;
  brand: { show: boolean; text: string };
  scale: number;
  vitals: 'bottom-left' | 'bottom-centre';
  /** Where the house crest pictures come from: {house} becomes Gryffindor etc. "" draws our own shield. */
  crests: string;
  /** Seconds of calm before the HUD fades back. 0: never. */
  fadeWhenIdle: number;
  /** How the house shows on the card: a quiet line, a small crest beside it, or not at all. */
  house: { style: 'text' | 'crest' | 'off' };
  /** Our own strip of the four slotted spells (the client turns "auto" into yes or no). */
  spells: boolean;
}

interface Vitals {
  hp: number | null; maxHp: number | null;
  /** 0..1, or null when there's no stamina (turned off). */
  stamina: number | null;
  winded: boolean;
  /** 0..1 while on a broom. */
  boost: number | null;
  mount: { name: string; hp: number; max: number } | null;
  downed: boolean;
}

interface Track {
  key: string; title: string; detail?: string; icon?: string;
  /** Local times (the client turned the server's "in N ms" into these). */
  startsAt?: number; endsAt?: number; since?: number;
  off?: boolean;
}

/* ---------------- little helpers ---------------- */

const num = (n: unknown, d = 0) => (typeof n === 'number' && Number.isFinite(n) ? n : d);
const str = (s: unknown, d = '') => (typeof s === 'string' ? s : d);
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** 1 Galleon = 17 Sickles = 493 Knuts. */
const split = (k: number) => ({ g: Math.floor(k / 493), s: Math.floor((k % 493) / 29), k: k % 29 });
const coins = (k: number) => { const c = split(Math.abs(k)); return [c.g && `${c.g.toLocaleString()}G`, c.s && `${c.s}S`, c.k && `${c.k}K`].filter(Boolean).join(' ') || '0K'; };
const yearName = (y: number) => t('ui.hud.yearN', { year: y });
const houseName = (h: string) => t(`ui.house.${h}`);
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}:${String(s % 60).padStart(2, '0')}`; };
/** Writes text only when it differs: an unchanged node is never touched. */
const setText = (node: Element, text: string) => { if (node.textContent !== text) node.textContent = text; };
const setHidden = (node: HTMLElement, hidden: boolean) => { if (node.hidden !== hidden) node.hidden = hidden; };
/** A one-off flourish on the compositor (no class juggling, no forced reflow to restart it). */
const flourish = (node: Element, frames: Keyframe[], ms: number) => { try { node.animate(frames, { duration: ms, easing: 'cubic-bezier(.2,.8,.2,1)' }); } catch { /* old engine: no flourish */ } };

/** A glyph from ui-kit (tracker lines can name any of them; unknown names get the star). */
const icon = (name: string) => glyph(hasGlyph(name) ? name : 'star', 'ico');

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];

/* ---------------- config ---------------- */

let config: HudConfig = {
  health: { show: true, numbers: true, lowAt: 25 }, stamina: { show: true }, mounts: true,
  location: true, clock: true, tracker: true, session: true, brand: { show: true, text: '' }, scale: 1, vitals: 'bottom-centre', crests: 'crests/{house}.webp',
  fadeWhenIdle: 12, house: { style: 'text' }, spells: false,
};

const applyScale = () => {
  // Designed at 1080p. Bigger and smaller screens scale with it (and a narrow screen by its width,
  // so the card and the meters never meet), then the server's own nudge.
  const s = Math.max(0.7, Math.min(1.6, window.innerHeight / 1080, window.innerWidth / 1600)) * config.scale;
  document.documentElement.style.setProperty('--hud-scale', s.toFixed(3));
  measureVitals();
};
let configKey = '';
let resizeQueued = false;
window.addEventListener('resize', () => {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => { resizeQueued = false; applyScale(); });
});

on('hudConfig', (raw: Partial<HudConfig>) => {
  if (!raw || typeof raw !== 'object') return;
  const b = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  config = {
    health: { show: b(raw.health?.show, true), numbers: b(raw.health?.numbers, true), lowAt: Math.max(0, Math.min(90, num(raw.health?.lowAt, 25))) },
    stamina: { show: b(raw.stamina?.show, true) },
    mounts: b(raw.mounts, true), location: b(raw.location, true), clock: b(raw.clock, true), tracker: b(raw.tracker, true), session: b(raw.session, true),
    brand: { show: b(raw.brand?.show, true), text: str(raw.brand?.text).slice(0, 40) },
    scale: Math.max(0.6, Math.min(1.6, num(raw.scale, 1))),
    vitals: raw.vitals === 'bottom-left' ? 'bottom-left' : 'bottom-centre',
    crests: typeof raw.crests === 'string' && /^(https?:\/\/|[\w.\-\/{}]+$)/.test(raw.crests) ? raw.crests : '',
    fadeWhenIdle: Math.max(0, Math.min(600, num(raw.fadeWhenIdle, 12))),
    house: { style: raw.house?.style === 'crest' || raw.house?.style === 'off' ? raw.house.style : 'text' },
    spells: raw.spells === true,
  };
  // The same settings again (a reconnect, a page given its state back): nothing to redraw.
  const key = JSON.stringify(config);
  if (key === configKey) return;
  configKey = key;
  vitalsBox.classList.toggle('centre', config.vitals === 'bottom-centre');
  applyScale();
  renderStrip();
  renderBrand();
  if (lastHud) drawCard(lastHud, false);
  if (lastVitals) drawVitals(lastVitals);
  drawSpells();
  renderTracks();
  wake();
});

// Another resource's screen (the satchel, a shop) is open: the HUD gets out of its way.
on('covered', (c: { on?: boolean } | null) => { document.body.classList.toggle('covered', c?.on === true); });

/* ---------------- fading back when nothing is happening ---------------- */

// Full health, full breath, not riding, nothing new in the purse or on the tracker: after a while the
// meters and the card fade back so the game has the screen. Anything that changes brings them back.
let idleTimer = 0 as unknown as ReturnType<typeof setTimeout>;
const calm = () => {
  if (voice.talking || voice.names.length) return false;
  const v = lastVitals;
  if (!v) return true;
  if (v.downed || v.winded || v.boost !== null || v.mount) return false;
  if (v.hp !== null && v.maxHp !== null && v.maxHp > 0 && v.hp < v.maxHp - 0.05) return false;
  return v.stamina === null || v.stamina >= 0.999;
};
function wake() {
  clearTimeout(idleTimer);
  document.body.classList.remove('idle');
  if (!config.fadeWhenIdle || !lastHud || !calm()) return;
  idleTimer = setTimeout(() => { if (lastHud && calm()) document.body.classList.add('idle'); }, config.fadeWhenIdle * 1000);
}

/* ---------------- the top-right column ---------------- */

const hud = $('#hud');
const strip = el('div', { class: 'strip' });
const card = el('div', { class: 'idcard' });
const tracks = el('div', { class: 'tracks' });
const speakers = el('div', { class: 'speakers', hidden: '' });
hud.append(strip, card, speakers, tracks);

type VoiceState = { talking: boolean; tier: number | null; names: string[] };
let voice: VoiceState = { talking: false, tier: null, names: [] };
function renderVoice() {
  speakers.replaceChildren();
  speakers.hidden = !voice.talking && !voice.names.length;
  const wave = () => el('span', { class: 'wave', 'aria-hidden': 'true' },
    ...[5, 12, 18, 9, 6].map((h) => el('i', { style: 'height:' + h + 'px' })));
  if (voice.talking) {
    const tier = voice.tier === null ? undefined : ['whisper', 'normal', 'shout'][voice.tier];
    speakers.append(el('div', { class: 'speaking' }, wave(), t('ui.voice.speaking'),
      tier && el('span', {}, t('ui.voice.' + tier))));
  }
  for (const name of voice.names) {
    speakers.append(el('div', { class: 'speaker' }, wave(), el('span', {}, name)));
  }
}
on('hudVoice', (state: VoiceState) => {
  voice = state;
  renderVoice();
  wake();
});

let lastHud: Hud | null = null;
let shownPurse: number | null = null;

on('hud', (raw: Partial<Hud> | null) => {
  // No character in play. (A null sent through Web.emit can arrive as {}, so "no name" means none.)
  if (!raw || typeof raw.name !== 'string' || raw.hidden) {
    hud.hidden = true; vitalsBox.hidden = true; wounded.hidden = true;
    document.body.classList.remove('low', 'downed', 'idle', 'riding');
    clearTimeout(idleTimer);
    lastHud = null; shownPurse = null; lastVitals = null; cardShape = '';
    for (const m of [hp, st, boost, mount]) { m.last = -1; m.text = ''; }
    loadout = null; drawSpells();
    trackList.clear(); renderTracks(true);
    measureVitals();
    return;
  }
  const h: Hud = {
    name: raw.name, house: str(raw.house, 'Unaffiliated'),
    stage: raw.stage === 'graduate' ? 'graduate' : 'student', year: num(raw.year, 1) || 1,
    purse: num(raw.purse), gringotts: num(raw.gringotts), job: str(raw.job), onDuty: raw.onDuty === true,
    session: typeof raw.session === 'number' && Number.isFinite(raw.session) ? raw.session : null,
  };
  const fresh = !lastHud || lastHud.name !== h.name;
  const moneyMoved = !fresh && (lastHud!.purse !== h.purse || lastHud!.gringotts !== h.gringotts);
  drawCard(h, !fresh);
  setHidden(hud, false);
  setHidden(vitalsBox, false);
  lastHud = h;
  if (fresh || moneyMoved) wake();
  measureVitals();
});

/* The card is built once per "shape" (who, what house, what role) and its numbers are updated in place,
   so a purse change doesn't rebuild the crest (and make it flicker while the picture reloads). */
let cardShape = '';
let coinEls: { g: HTMLElement; s: HTMLElement; k: HTMLElement } | null = null;
let purseRow: HTMLElement | null = null;
let vaultEl: HTMLElement | null = null;
let crestEl: { key: string; node: Element } | null = null;
let rolling = 0;

function drawCard(h: Hud, animate: boolean, force = false) {
  // A student's house is one quiet line with their year (or a small crest beside it, or nothing:
  // config "house.style"). Someone who has left school reads as their job, never their house.
  const student = h.stage === 'student';
  const style = config.house.style;
  const sorted = HOUSES.includes(h.house);
  const role = !student ? (h.job || t('ui.hud.betweenJobs'))
    : style === 'off' ? yearName(h.year)
    : sorted ? t('ui.hud.houseYear', { house: houseName(h.house), year: yearName(h.year) })
    : t('ui.hud.awaitingSorting', { year: yearName(h.year) });
  const showCrest = student && style === 'crest' && sorted;
  const colours = student && style !== 'off' && sorted ? h.house : 'none';
  const shape = JSON.stringify([h.name, colours, showCrest, role, h.onDuty, !!h.job, config.session ? h.session : null, config.crests]);
  if (force || shape !== cardShape) {
    cardShape = shape;
    cancelAnimationFrame(rolling);
    hud.dataset.house = colours;
    vitalsBox.dataset.house = colours;
    const coin = (cls: string, label: string) => {
      const b = el('b', {}, '0');
      return { b, node: el('div', { class: `coin ${cls}`, title: label }, el('i', { class: 'sb-coin' }), b, el('small', {}, label)) };
    };
    const g = coin('galleon', t('ui.hud.galleons'));
    const s = coin('sickle', t('ui.hud.sickles'));
    const k = coin('knut', t('ui.hud.knuts'));
    coinEls = { g: g.b, s: s.b, k: k.b };

    const tags: HTMLElement[] = [];
    if (h.stage === 'graduate' && h.onDuty) tags.push(el('span', { class: 'tag duty sb-ribbon green' }, glyph('flame', 'sb-lamp green'), t('ui.hud.onDuty')));
    if (h.stage === 'graduate' && !h.onDuty && h.job) tags.push(el('span', { class: 'tag off sb-ribbon dim' }, t('ui.hud.offDuty')));

    purseRow = el('div', { class: 'purse' }, g.node, s.node, k.node);
    vaultEl = h.stage === 'graduate' ? el('b', {}, '') : null;
    card.replaceChildren(
      el('div', { class: 'plate' },
        ...(showCrest ? [el('div', { class: 'crestwrap' }, houseCrest(h.house))] : []),
        el('div', { class: 'id' },
          el('div', { class: 'name' }, el('span', {}, h.name), ...(config.session && h.session !== null ? [el('span', { class: 'sess', title: t('ui.hud.session') }, el('i', {}, 'No.'), String(h.session))] : [])),
          el('div', { class: 'role' }, role),
          ...(tags.length ? [el('div', { class: 'tags' }, ...tags)] : []))),
      purseRow,
      ...(vaultEl ? [el('div', { class: 'vault' }, el('span', {}, t('ui.hud.vault')), vaultEl)] : []),
    );
    showPurse(h.purse);
    shownPurse = h.purse;
  }
  if (vaultEl) {
    const before = vaultEl.textContent;
    setText(vaultEl, coins(h.gringotts));
    if (animate && before && before !== vaultEl.textContent) flourish(vaultEl, [{ transform: 'none' }, { transform: 'scale(1.18)', color: '#f4dc8a', offset: 0.4 }, { transform: 'none' }], 500);
  }

  // Money changed: the purse glints, the coins count up (or down) to the new sum and the difference floats off it.
  if (shownPurse !== null && shownPurse !== h.purse) {
    const from = shownPurse;
    shownPurse = h.purse;
    if (!animate) { showPurse(h.purse); return; }
    const delta = h.purse - from;
    const tone = delta > 0
      ? [{ borderColor: 'rgba(255,255,255,.04)' }, { borderColor: 'rgba(244,220,138,.7)', backgroundColor: 'rgba(212,175,55,.18)', boxShadow: '0 0 16px rgba(212,175,55,.35)', offset: 0.3 }, { borderColor: 'rgba(255,255,255,.04)' }]
      : [{ borderColor: 'rgba(255,255,255,.04)' }, { borderColor: 'rgba(224,103,90,.5)', backgroundColor: 'rgba(224,103,90,.12)', offset: 0.3 }, { borderColor: 'rgba(255,255,255,.04)' }];
    for (const c of Array.from(purseRow!.children)) if (c.classList.contains('coin')) flourish(c, tone, 900);
    const d = el('div', { class: `delta ${delta > 0 ? 'up' : 'down'}` }, `${delta > 0 ? '+' : '−'} ${coins(delta)}`);
    purseRow!.append(d);
    setTimeout(() => d.remove(), 2200);
    rollPurse(from, h.purse);
  }
}

function showPurse(knuts: number) {
  if (!coinEls) return;
  const p = split(Math.max(0, Math.round(knuts)));
  setText(coinEls.g, p.g.toLocaleString());
  setText(coinEls.s, String(p.s));
  setText(coinEls.k, String(p.k));
}

/** Counts the purse from one sum to the other over a moment. Only text changes, a frame at a time. */
function rollPurse(from: number, to: number) {
  cancelAnimationFrame(rolling);
  const ms = Math.min(900, 350 + Math.log10(Math.abs(to - from) + 1) * 120);
  const start = performance.now();
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / ms);
    const eased = 1 - (1 - p) ** 3;
    showPurse(from + (to - from) * eased);
    if (p < 1) rolling = requestAnimationFrame(frame);
  };
  rolling = requestAnimationFrame(frame);
}

/** The house crest: the picture from config.crests (Spell-Box's own by default), or the drawn shield when there's none or it doesn't load. */
const failedCrests = new Set<string>();
function houseCrest(house: string): Element {
  if (!config.crests || !HOUSES.includes(house)) return crest(house);
  const src = config.crests.replaceAll('{house}', house).replaceAll('{house_lower}', house.toLowerCase());
  if (failedCrests.has(src)) return crest(house);
  // The same picture as last time: keep the element, so it never blinks while reloading.
  if (crestEl?.key === src) return crestEl.node;
  const img = el('img', { class: 'crestimg', src, alt: t('ui.hud.crest', { house: houseName(house) }), draggable: 'false', decoding: 'async' });
  img.onerror = () => { failedCrests.add(src); if (crestEl?.node === img) crestEl = null; img.replaceWith(crest(house)); };
  crestEl = { key: src, node: img };
  return img;
}

/* ---- where you are, and the time ---- */

const PLACES = ['overland', 'hogwarts', 'hogsmeade', 'dungeon', 'sanctuary', 'tents', 'tutorial'];
const placeName = (map: string) => (PLACES.includes(map) ? t(`ui.place.${map}`) : map);
let where: { map: string; floor: number | null } | null = null;
let clock: { minute: number; perSecond: number; at: number } | null = null;

on('where', (w: { map?: string; floor?: number | null } | null) => {
  where = w && typeof w.map === 'string' && w.map !== 'none' ? { map: w.map, floor: typeof w.floor === 'number' ? w.floor : null } : null;
  if (renderStrip()) wake();
});
on('clock', (c: { minute?: number; perSecond?: number; off?: boolean } | null) => {
  clock = c && !c.off && typeof c.minute === 'number' ? { minute: c.minute, perSecond: Math.max(0, num(c.perSecond)), at: Date.now() } : null;
  renderStrip();
  tickClock();
  ensureTicker();
});

const clockNow = () => (clock ? (clock.minute + ((Date.now() - clock.at) / 1000) * clock.perSecond) % 1440 : 0);
const isNight = (m: number) => m < 6 * 60 || m >= 20 * 60;
let stripKey = '';
let clockChip: { node: HTMLElement; time: HTMLElement; night: boolean | null; ico: HTMLElement } | null = null;
/** Draws the place and clock chips when what they say changes. True when the place changed. */
function renderStrip(): boolean {
  const place = config.location && where ? placeName(where.map) : null;
  const floor = place && where!.map === 'hogwarts' && where!.floor !== null ? (where!.floor === 0 ? t('ui.hud.groundFloor') : t('ui.hud.floor', { floor: where!.floor })) : null;
  const showClock = config.clock && !!clock;
  const key = JSON.stringify([place, floor, showClock]);
  if (key === stripKey) return false;
  stripKey = key;
  const kids: HTMLElement[] = [];
  if (place) kids.push(el('div', { class: 'chip place sb-plaque' }, icon('pin'), el('span', {}, place), ...(floor ? [el('small', {}, floor)] : [])));
  clockChip = null;
  if (showClock) {
    const time = el('b', { class: 'time' });
    const ico = el('span', { class: 'cico' });
    const node = el('div', { class: 'chip clock sb-plaque' }, ico, time);
    clockChip = { node, time, ico, night: null };
    kids.push(node);
    tickClock();
  }
  strip.replaceChildren(...kids);
  setHidden(strip, !kids.length);
  return true;
}
/** The clock's minute, and the sun or moon when it turns day or night. */
function tickClock() {
  if (!clockChip || !clock) return;
  const m = clockNow();
  setText(clockChip.time, hhmm(m));
  const night = isNight(m);
  if (night !== clockChip.night) {
    clockChip.night = night;
    clockChip.node.classList.toggle('night', night);
    clockChip.ico.replaceChildren(icon(night ? 'moon' : 'sun'));
  }
}
const hhmm = (minute: number) => { const m = Math.floor(minute) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/* ---- things a resource keeps on screen: the current lesson, a shift, a countdown ---- */

const trackList = new Map<string, Track>();
on('track', (raw: Partial<Track> | null) => {
  if (!raw || typeof raw.key !== 'string') return;
  if (raw.off || typeof raw.title !== 'string') trackList.delete(raw.key);
  else {
    const old = trackList.get(raw.key);
    const entry: Track = { key: raw.key, title: raw.title.slice(0, 60), since: Date.now() };
    if (typeof raw.detail === 'string') entry.detail = raw.detail.slice(0, 90);
    if (typeof raw.icon === 'string') entry.icon = raw.icon;
    if (typeof raw.startsAt === 'number') entry.startsAt = raw.startsAt;
    if (typeof raw.endsAt === 'number') entry.endsAt = raw.endsAt;
    // The same line sent again (a reconnect, a refresh): its bar carries on from where it was.
    if (old && old.title === entry.title && old.since !== undefined) entry.since = old.since;
    if (!old) wake();
    trackList.delete(raw.key); // newest goes last
    trackList.set(raw.key, entry);
    while (trackList.size > 4) trackList.delete(trackList.keys().next().value!);
  }
  renderTracks();
  ensureTicker();
});

interface TrackRow { row: HTMLElement; title: HTMLElement; when: HTMLElement; detail: HTMLElement; bar: HTMLElement; fill: HTMLElement; ico: HTMLElement; icon: string; scale: number }
const rows = new Map<string, TrackRow>();

function trackRow(key: string): TrackRow {
  const title = el('b');
  const when = el('span', { class: 'when' });
  const detail = el('div', { class: 'tdetail' });
  const fill = el('i');
  const bar = el('div', { class: 'tbar' }, fill);
  const ico = el('div', { class: 'tico sb-bezel' });
  const row = el('div', { class: 'track', 'data-key': key }, ico, el('div', { class: 'tbody' }, el('div', { class: 'thead' }, title, when), detail, bar));
  return { row, title, when, detail, bar, fill, ico, icon: '', scale: -1 };
}

/** Keeps one row per line: new lines slide in, finished ones fade out, the rest are updated where they stand. */
function renderTracks(instant = false) {
  const now = Date.now();
  for (const [k, tk] of trackList) if (tk.endsAt !== undefined && now > tk.endsAt + 1500) trackList.delete(k);
  const want = config.tracker ? trackList : new Map<string, Track>();
  for (const [k, r] of rows) {
    if (want.has(k)) continue;
    rows.delete(k);
    if (instant || hud.hidden) { r.row.remove(); continue; }
    r.row.classList.add('leaving');
    setTimeout(() => { r.row.remove(); if (!tracks.childElementCount) setHidden(tracks, true); }, 320);
  }
  let prev: Element | null = null;
  for (const tk of want.values()) {
    let r = rows.get(tk.key);
    if (!r) { r = trackRow(tk.key); rows.set(tk.key, r); }
    // In order, after the previous line (rows on their way out stay where they were).
    const after: Element | null = prev ? prev.nextElementSibling : tracks.firstElementChild;
    if (after !== r.row) tracks.insertBefore(r.row, after);
    prev = r.row;
    drawTrack(r, tk, now);
  }
  setHidden(tracks, !tracks.childElementCount);
}

function drawTrack(r: TrackRow, tk: Track, now: number) {
  setText(r.title, tk.title);
  setText(r.detail, tk.detail ?? '');
  setHidden(r.detail, !tk.detail);
  const ic = tk.icon ?? 'star';
  if (r.icon !== ic) { r.icon = ic; r.ico.replaceChildren(icon(ic)); }
  let scale: number | null = null;
  let soon = false;
  let ending = false;
  if (tk.startsAt !== undefined && now < tk.startsAt) {
    setText(r.when, tr('ui.track.startsIn', { time: mmss(tk.startsAt - now) }));
    soon = true;
    scale = clamp01(1 - (tk.startsAt - now) / Math.max(1, tk.startsAt - (tk.since ?? now)));
  } else if (tk.endsAt !== undefined) {
    const from = tk.startsAt ?? tk.since ?? now;
    setText(r.when, now >= tk.endsAt ? tr('ui.track.ending') : tr('ui.track.left', { time: mmss(tk.endsAt - now) }));
    ending = tk.endsAt - now <= 60_000;
    scale = clamp01(1 - (tk.endsAt - now) / Math.max(1, tk.endsAt - from));
  } else setText(r.when, '');
  r.row.classList.toggle('soon', soon);
  r.row.classList.toggle('ending', ending);
  setHidden(r.bar, scale === null);
  if (scale !== null && Math.abs(scale - r.scale) > 0.0005) { r.scale = scale; r.fill.style.transform = `scaleX(${scale.toFixed(4)})`; }
}

// One heartbeat for everything that counts down, and only while something does.
let ticker = 0 as unknown as ReturnType<typeof setInterval>;
function ensureTicker() {
  const need = !hud.hidden && ((!!clock && config.clock) || trackList.size > 0);
  if (need && !ticker) ticker = setInterval(tick, 1000);
  else if (!need && ticker) { clearInterval(ticker); ticker = 0 as unknown as ReturnType<typeof setInterval>; }
}
function tick() {
  if (hud.hidden) { ensureTicker(); return; }
  if (clock && config.clock) tickClock();
  if (trackList.size) renderTracks();
  ensureTicker();
}

/* ---------------- the bottom: health, breath, broom and mount ---------------- */

const vitalsBox = $('#vitals');
const wounded = $('#wounded');

const meter = (cls: string, ico: string, label?: string) => {
  const fill = el('div', { class: 'fill' });
  const ghost = el('div', { class: 'ghost' });
  const value = el('b', { class: 'num' });
  const row = el('div', { class: `vital ${cls}` },
    el('div', { class: 'vico sb-bezel' }, icon(ico)),
    el('div', { class: 'meter' },
      ...(label ? [el('div', { class: 'vlabel' }, el('span', {}, label), value)] : []),
      el('div', { class: 'bar' }, ghost, fill, el('div', { class: 'ticks' }), el('span', { class: 'cap l' }), el('span', { class: 'cap r' }))),
    ...(label ? [] : [value]));
  return { row, fill, ghost, value, last: -1, text: '', timer: 0 as unknown as ReturnType<typeof setTimeout>, label: row.querySelector('.vlabel span') as HTMLElement | null };
};
const hp = meter('hp', 'heart');
const st = meter('st', 'breath');
const boost = meter('boost', 'broom', t('ui.hud.broom'));
const mount = meter('mount', 'wing', t('ui.hud.mount'));
const brand = el('div', { class: 'brand' });

/* ---- the four slotted spells, in a quiet row over the health bar ---- */

interface Loadout { set: number; slots: (string | null)[] }
/** "/Game/.../WingardiumLeviosa.WingardiumLeviosa" or "Spell_Lumos" -> "Wingardium Leviosa", "Lumos". Incantations aren't translated. */
const spellName = (raw: string) => (raw.split(/[\/.]/).pop() ?? raw).replace(/^Spell_?/i, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().slice(0, 28) || raw.slice(0, 28);
const ROMAN = ['I', 'II', 'III', 'IV'];
const spellSet = el('div', { class: 'sset' });
const spellSlots = [0, 1, 2, 3].map((i) => {
  const name = el('span', { class: 'sname' });
  const fill = el('i');
  const node = el('div', { class: 'slot empty' }, el('b', { class: 'skey' }, el('span', {}, String(i + 1))), name, el('span', { class: 'scool' }, fill));
  return { node, name, fill, spell: null as string | null, run: null as Animation | null, done: 0 as unknown as ReturnType<typeof setTimeout> };
});
const spellsRow = el('div', { class: 'spells' }, spellSet, ...spellSlots.map((s) => s.node));
spellsRow.hidden = true;
let loadout: Loadout | null = null;
/** Cooldowns still running, by the game's name for the spell: when each ends and how long it is in all. */
const cooling = new Map<string, { endsAt: number; total: number; paused: boolean; left: number }>();

function drawSpells() {
  const show = config.spells && !!loadout && loadout.slots.some(Boolean);
  setHidden(spellsRow, !show);
  if (!show || !loadout) return;
  const set = ROMAN[loadout.set] ?? String(loadout.set + 1);
  setText(spellSet, set);
  spellSet.title = t('ui.hud.spellSet', { n: loadout.set + 1 });
  spellSlots.forEach((s, i) => {
    const spell = loadout!.slots[i] ?? null;
    if (s.spell !== spell) {
      s.spell = spell;
      setText(s.name, spell ? spellName(spell) : '');
      s.node.classList.toggle('empty', !spell);
    }
    drawCooldown(s);
  });
}

/** A slot's cooldown: the name dims and a hairline under it fills back up, on the compositor. */
function drawCooldown(s: (typeof spellSlots)[number]) {
  const c = s.spell ? cooling.get(s.spell) : undefined;
  const now = Date.now();
  s.run?.cancel(); s.run = null;
  clearTimeout(s.done);
  const left = c ? (c.paused ? c.left : c.endsAt - now) : 0;
  if (!c || left <= 0) {
    if (c && s.spell) cooling.delete(s.spell);
    if (s.node.classList.contains('cooling')) {
      s.node.classList.remove('cooling');
      // Ready again: a small glint, so it's noticed without looking.
      if (c) flourish(s.node, [{ filter: 'brightness(1)' }, { filter: 'brightness(1.9)', offset: 0.3 }, { filter: 'brightness(1)' }], 600);
    }
    return;
  }
  s.node.classList.add('cooling');
  const from = clamp01(1 - left / c.total);
  s.fill.style.transform = `scaleX(${from.toFixed(4)})`;
  if (c.paused) return;
  try { s.run = s.fill.animate([{ transform: `scaleX(${from.toFixed(4)})` }, { transform: 'scaleX(1)' }], { duration: left, easing: 'linear', fill: 'forwards' }); } catch { /* old engine: the bar waits where it is */ }
  s.done = setTimeout(() => drawCooldown(s), left + 30);
}

const keepCooldown = (spell: string, c: { remaining?: number; total?: number; paused?: boolean } | null) => {
  const left = num(c?.remaining) * 1000;
  const total = num(c?.total) * 1000;
  if (!c || left <= 0 || total <= 0) {
    // Over. A slot showing it gets a marker to clear (and glint); a spell that isn't slotted is just forgotten.
    if (spellSlots.some((s) => s.spell === spell) && cooling.has(spell)) cooling.set(spell, { endsAt: 0, total: 1, paused: false, left: 0 });
    else cooling.delete(spell);
  }
  else cooling.set(spell, { endsAt: Date.now() + left, total: Math.max(total, left), paused: c.paused === true, left });
};
on('spells', (raw: { set?: number; slots?: unknown[]; cooldowns?: Record<string, { remaining?: number; total?: number; paused?: boolean }> } | null) => {
  if (!raw || !Array.isArray(raw.slots)) return;
  loadout = { set: Math.max(0, Math.min(3, Math.floor(num(raw.set)))), slots: [0, 1, 2, 3].map((i) => (typeof raw.slots![i] === 'string' && raw.slots![i] ? (raw.slots![i] as string) : null)) };
  cooling.clear();
  for (const [spell, c] of Object.entries(raw.cooldowns ?? {})) keepCooldown(spell, c);
  drawSpells();
  wake();
});
on('spellCooldown', (raw: { spell?: string; cooldown?: { remaining?: number; total?: number; paused?: boolean } | null } | null) => {
  if (!raw || typeof raw.spell !== 'string') return;
  keepCooldown(raw.spell, raw.cooldown ?? null);
  for (const s of spellSlots) if (s.spell === raw.spell) drawCooldown(s);
});

vitalsBox.append(mount.row, boost.row, spellsRow, hp.row, st.row, brand);

/** Moves a bar to `f` (0..1). Losses leave a pale trail that drains after a beat; gains glow. */
function setBar(m: ReturnType<typeof meter>, f: number) {
  f = clamp01(f);
  if (Math.abs(f - m.last) < 0.0005) return;
  const was = m.last < 0 ? f : m.last;
  m.last = f;
  m.fill.style.transform = `scaleX(${f.toFixed(4)})`;
  clearTimeout(m.timer);
  if (f < was) {
    m.row.classList.remove('heal');
    m.row.classList.add('hit');
    m.timer = setTimeout(() => { m.ghost.style.transform = `scaleX(${f.toFixed(4)})`; m.row.classList.remove('hit'); }, 450);
  } else {
    m.ghost.style.transform = `scaleX(${f.toFixed(4)})`;
    if (f - was > 0.01) {
      m.row.classList.remove('hit');
      m.row.classList.add('heal');
      m.timer = setTimeout(() => m.row.classList.remove('heal'), 700);
    }
  }
}
/** The number beside a bar, redrawn only when it reads differently. */
function setValue(m: ReturnType<typeof meter>, text: string, draw: () => void) {
  if (m.text === text) return;
  m.text = text;
  draw();
}

let lastVitals: Vitals | null = null;
let staminaFull = 0 as unknown as ReturnType<typeof setTimeout>;
on('vitals', (raw: Partial<Vitals> | null) => {
  if (!raw || typeof raw !== 'object') return;
  const v: Vitals = {
    hp: typeof raw.hp === 'number' ? raw.hp : null, maxHp: typeof raw.maxHp === 'number' ? raw.maxHp : null,
    stamina: typeof raw.stamina === 'number' ? clamp01(raw.stamina) : null, winded: raw.winded === true,
    boost: typeof raw.boost === 'number' ? clamp01(raw.boost) : null,
    mount: raw.mount && typeof raw.mount === 'object' && typeof raw.mount.hp === 'number' ? { name: str(raw.mount.name, t('ui.hud.mount')), hp: raw.mount.hp, max: num(raw.mount.max, 1) || 1 } : null,
    downed: raw.downed === true,
  };
  drawVitals(v);
  wake();
});

function drawVitals(v: Vitals) {
  lastVitals = v;
  const body = document.body.classList;
  const riding = config.mounts && (v.boost !== null || !!v.mount);
  if (riding !== body.contains('riding')) body.toggle('riding', riding);

  // Health
  const haveHp = config.health.show && v.hp !== null && v.maxHp !== null && v.maxHp > 0;
  setHidden(hp.row, !haveHp);
  if (haveHp) {
    const f = clamp01(v.hp! / v.maxHp!);
    setBar(hp, f);
    const cur = String(Math.ceil(v.hp!));
    const max = Math.ceil(v.maxHp!);
    setValue(hp, config.health.numbers ? `${cur}/${max}` : '', () => hp.value.replaceChildren(...(config.health.numbers ? [cur, el('small', {}, ` / ${max}`)] : [])));
    setHidden(hp.value, !config.health.numbers);
    const low = f > 0 && f * 100 <= config.health.lowAt;
    hp.row.classList.toggle('low', low);
    body.toggle('low', low && !v.downed);
  } else body.remove('low');

  // Breath (stamina). It tucks itself away once it's been full for a moment, and at once while riding
  // (no one sprints on a broom) or while down.
  const haveSt = config.stamina.show && v.stamina !== null;
  setHidden(st.row, !haveSt);
  if (haveSt) {
    setBar(st, v.stamina!);
    setText(st.value, v.winded ? t('ui.hud.winded') : '');
    st.row.classList.toggle('winded', v.winded);
    const full = v.stamina! >= 0.999 && !v.winded;
    if (full && (riding || v.downed)) { clearTimeout(staminaFull); staminaFull = 0 as unknown as ReturnType<typeof setTimeout>; st.row.classList.add('rest'); }
    else if (full) {
      if (!staminaFull && !st.row.classList.contains('rest')) staminaFull = setTimeout(() => { staminaFull = 0 as unknown as ReturnType<typeof setTimeout>; st.row.classList.add('rest'); }, 2500);
    } else {
      clearTimeout(staminaFull); staminaFull = 0 as unknown as ReturnType<typeof setTimeout>;
      st.row.classList.remove('rest');
    }
  }

  // A broom's boost and a mount's health, only while riding.
  setHidden(boost.row, !config.mounts || v.boost === null);
  if (v.boost !== null) { setBar(boost, v.boost); setText(boost.value, `${Math.round(v.boost * 100)}%`); }
  else boost.last = -1;
  setHidden(mount.row, !config.mounts || !v.mount);
  if (v.mount) {
    setBar(mount, v.mount.hp / v.mount.max);
    if (mount.label) setText(mount.label, v.mount.name);
    setText(mount.value, `${Math.ceil(v.mount.hp)} / ${Math.ceil(v.mount.max)}`);
  } else mount.last = -1;

  // Down and out.
  if (v.downed !== body.contains('downed')) {
    body.toggle('downed', v.downed);
    if (v.downed) {
      wounded.replaceChildren(el('div', { class: 'wtitle' }, t('ui.hud.wounded')), ornament(), el('div', { class: 'wsub' }, t('ui.hud.woundedSub')));
      wounded.hidden = false;
    } else {
      // Back on their feet: the words lift away instead of vanishing.
      wounded.classList.add('leaving');
      setTimeout(() => { if (!body.contains('downed')) { wounded.hidden = true; wounded.classList.remove('leaving'); } }, 600);
    }
  }
}

function renderBrand() {
  setHidden(brand, !config.brand.show);
  brand.replaceChildren(el('span', { class: 'mark' }, glyph('brand')), el('span', {}, config.brand.text || 'Spell-Box'));
}

/* The progress bar sits above the meters. When the meters grow (riding: broom and mount bars), it
   moves up with them instead of being drawn on top of them. Measured only when their size changes. */
let measureQueued = false;
function measureVitals() {
  if (measureQueued) return;
  measureQueued = true;
  requestAnimationFrame(() => {
    measureQueued = false;
    const root = document.documentElement.style;
    if (vitalsBox.hidden || config.vitals !== 'bottom-centre') { root.setProperty('--vitals-clear', '0px'); return; }
    const r = vitalsBox.getBoundingClientRect();
    root.setProperty('--vitals-clear', `${Math.max(0, Math.round(window.innerHeight - r.top))}px`);
  });
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => measureVitals()).observe(vitalsBox);

renderBrand();
renderStrip();
applyScale();

// A new language: everything with words in it is drawn again.
onLanguage(() => {
  renderVoice();
  if (boost.label) boost.label.textContent = t('ui.hud.broom');
  if (mount.label && !lastVitals?.mount) mount.label.textContent = t('ui.hud.mount');
  if (lastHud) drawCard(lastHud, false, true);
  stripKey = '';
  renderStrip();
  for (const r of rows.values()) r.when.textContent = '';
  renderTracks();
  if (lastVitals) { st.value.textContent = ''; drawVitals(lastVitals); }
  drawSpells();
});
