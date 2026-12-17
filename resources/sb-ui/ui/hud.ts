/* sb-ui: the HUD. Who you are and what's in your purse (top right), your health and your breath
   (bottom left), where you are and the castle clock, and anything a resource asks to keep on screen
   (the current lesson, a job, a countdown). sb-ui's client script feeds it; it never answers. */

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
const yearName = (y: number) => (y >= 1 && y <= 7 ? t(`ui.hud.year${y}`) : t('ui.hud.yearN', { year: y }));
const houseName = (h: string) => t(`ui.house.${h}`);
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}:${String(s % 60).padStart(2, '0')}`; };

/** A glyph from ui-kit (tracker lines can name any of them; unknown names get the star). */
const icon = (name: string) => glyph(hasGlyph(name) ? name : 'star', 'ico');

/* ---------------- config ---------------- */

let config: HudConfig = {
  health: { show: true, numbers: true, lowAt: 25 }, stamina: { show: true }, mounts: true,
  location: true, clock: true, tracker: true, session: true, brand: { show: true, text: '' }, scale: 1, vitals: 'bottom-centre', crests: 'crests/{house}.webp',
};

const applyScale = () => {
  // Designed at 1080p. Bigger and smaller screens scale with it, then the server's own nudge.
  const s = Math.max(0.7, Math.min(1.6, window.innerHeight / 1080)) * config.scale;
  document.documentElement.style.setProperty('--hud-scale', s.toFixed(3));
};
window.addEventListener('resize', applyScale);
applyScale();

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
  };
  vitalsBox.classList.toggle('centre', config.vitals === 'bottom-centre');
  applyScale();
  renderStrip();
  renderBrand();
  if (lastHud) drawCard(lastHud, false);
  if (lastVitals) drawVitals(lastVitals);
  renderTracks();
});

// Another resource's screen (the satchel, a shop) is open: the HUD gets out of its way.
on('covered', (c: { on?: boolean } | null) => { document.body.classList.toggle('covered', c?.on === true); });

/* ---------------- the top-right column ---------------- */

const hud = $('#hud');
const strip = el('div', { class: 'strip' });
const card = el('div', { class: 'idcard' });
const tracks = el('div', { class: 'tracks' });
hud.append(strip, card, tracks);

let lastHud: Hud | null = null;
let shownPurse: number | null = null;

on('hud', (raw: Partial<Hud> | null) => {
  // No character in play. (A null sent through Web.emit can arrive as {}, so "no name" means none.)
  if (!raw || typeof raw.name !== 'string' || raw.hidden) {
    hud.hidden = true; vitalsBox.hidden = true; wounded.hidden = true;
    document.body.classList.remove('low', 'downed');
    lastHud = null; shownPurse = null; lastVitals = null;
    trackList.clear(); renderTracks();
    return;
  }
  const h: Hud = {
    name: raw.name, house: str(raw.house, 'Unaffiliated'),
    stage: raw.stage === 'graduate' ? 'graduate' : 'student', year: num(raw.year, 1) || 1,
    purse: num(raw.purse), gringotts: num(raw.gringotts), job: str(raw.job), onDuty: raw.onDuty === true,
    session: typeof raw.session === 'number' && Number.isFinite(raw.session) ? raw.session : null,
  };
  const fresh = !lastHud || lastHud.name !== h.name;
  drawCard(h, !fresh);
  hud.hidden = false;
  vitalsBox.hidden = false;
  lastHud = h;
});

function drawCard(h: Hud, animate: boolean) {
  hud.dataset.house = h.house;
  vitalsBox.dataset.house = h.house;
  const role = h.stage === 'student'
    ? (h.house === 'Unaffiliated' ? t('ui.hud.awaitingSorting', { year: yearName(h.year) }) : t('ui.hud.houseYear', { house: houseName(h.house), year: yearName(h.year) }))
    : (h.job || t('ui.hud.betweenJobs'));
  const purse = split(h.purse);
  const coin = (cls: string, n: number, label: string) => el('div', { class: `coin ${cls}`, title: label }, el('i', { class: 'sb-coin' }), el('b', {}, n.toLocaleString()), el('small', {}, label));

  const tags: HTMLElement[] = [];
  if (h.stage === 'graduate' && h.onDuty) tags.push(el('span', { class: 'tag duty sb-ribbon green' }, glyph('flame', 'sb-lamp green'), t('ui.hud.onDuty')));
  if (h.stage === 'graduate' && !h.onDuty && h.job) tags.push(el('span', { class: 'tag off sb-ribbon dim' }, t('ui.hud.offDuty')));

  const purseRow = el('div', { class: 'purse' }, coin('galleon', purse.g, t('ui.hud.galleons')), coin('sickle', purse.s, t('ui.hud.sickles')), coin('knut', purse.k, t('ui.hud.knuts')));
  card.replaceChildren(
    el('div', { class: 'plate' },
      el('div', { class: 'crestwrap' }, houseCrest(h.house)),
      el('div', { class: 'id' },
        el('div', { class: 'name' }, el('span', {}, h.name), ...(config.session && h.session !== null ? [el('span', { class: 'sess', title: t('ui.hud.session') }, el('i', {}, 'No.'), String(h.session))] : [])),
        el('div', { class: 'role' }, role),
        ...(tags.length ? [el('div', { class: 'tags' }, ...tags)] : []))),
    purseRow,
    ...(h.stage !== 'graduate' ? [] : [el('div', { class: 'vault' }, el('span', {}, t('ui.hud.vault')), el('b', {}, coins(h.gringotts)))]),
  );

  // Money changed: the purse glints and the difference floats off it.
  if (animate && shownPurse !== null && shownPurse !== h.purse) {
    const delta = h.purse - shownPurse;
    purseRow.classList.add(delta > 0 ? 'gain' : 'spend');
    const d = el('div', { class: `delta ${delta > 0 ? 'up' : 'down'}` }, `${delta > 0 ? '+' : '−'} ${coins(delta)}`);
    purseRow.append(d);
    setTimeout(() => d.remove(), 2200);
  }
  if (animate && lastHud && h.stage === 'graduate' && lastHud.gringotts !== h.gringotts) card.querySelector('.vault')?.classList.add('bump');
  shownPurse = h.purse;
}

/** The house crest: the picture from config.crests (Spell-Box's own by default), or the drawn shield when there's none or it doesn't load. */
const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const failedCrests = new Set<string>();
function houseCrest(house: string): Element {
  if (!config.crests || !HOUSES.includes(house)) return crest(house);
  const src = config.crests.replaceAll('{house}', house).replaceAll('{house_lower}', house.toLowerCase());
  if (failedCrests.has(src)) return crest(house);
  const img = el('img', { class: 'crestimg', src, alt: t('ui.hud.crest', { house: houseName(house) }), draggable: 'false' });
  img.onerror = () => { failedCrests.add(src); img.replaceWith(crest(house)); };
  return img;
}

/* ---- where you are, and the time ---- */

const PLACES = ['overland', 'hogwarts', 'hogsmeade', 'dungeon', 'sanctuary', 'tents', 'tutorial'];
const placeName = (map: string) => (PLACES.includes(map) ? t(`ui.place.${map}`) : map);
let where: { map: string; floor: number | null } | null = null;
let clock: { minute: number; perSecond: number; at: number } | null = null;

on('where', (w: { map?: string; floor?: number | null } | null) => {
  where = w && typeof w.map === 'string' && w.map !== 'none' ? { map: w.map, floor: typeof w.floor === 'number' ? w.floor : null } : null;
  renderStrip();
});
on('clock', (c: { minute?: number; perSecond?: number; off?: boolean } | null) => {
  clock = c && !c.off && typeof c.minute === 'number' ? { minute: c.minute, perSecond: Math.max(0, num(c.perSecond)), at: Date.now() } : null;
  renderStrip();
});

const clockNow = () => (clock ? (clock.minute + ((Date.now() - clock.at) / 1000) * clock.perSecond) % 1440 : 0);
function renderStrip() {
  const kids: HTMLElement[] = [];
  if (config.location && where) {
    const place = placeName(where.map);
    const floor = where.map === 'hogwarts' && where.floor !== null ? (where.floor === 0 ? t('ui.hud.groundFloor') : t('ui.hud.floor', { floor: where.floor })) : null;
    kids.push(el('div', { class: 'chip place sb-plaque' }, icon('pin'), el('span', {}, place), ...(floor ? [el('small', {}, floor)] : [])));
  }
  if (config.clock && clock) {
    const m = clockNow();
    const night = m < 6 * 60 || m >= 20 * 60;
    kids.push(el('div', { class: `chip clock sb-plaque${night ? ' night' : ''}` }, icon(night ? 'moon' : 'sun'), el('b', { class: 'time' }, hhmm(m))));
  }
  strip.replaceChildren(...kids);
  strip.hidden = !kids.length;
}
const hhmm = (minute: number) => { const m = Math.floor(minute) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/* ---- things a resource keeps on screen: the current lesson, a shift, a countdown ---- */

const trackList = new Map<string, Track>();
on('track', (t: Partial<Track> | null) => {
  if (!t || typeof t.key !== 'string') return;
  if (t.off || typeof t.title !== 'string') trackList.delete(t.key);
  else {
    const entry: Track = { key: t.key, title: t.title.slice(0, 60), since: Date.now() };
    if (typeof t.detail === 'string') entry.detail = t.detail.slice(0, 90);
    if (typeof t.icon === 'string') entry.icon = t.icon;
    if (typeof t.startsAt === 'number') entry.startsAt = t.startsAt;
    if (typeof t.endsAt === 'number') entry.endsAt = t.endsAt;
    trackList.delete(t.key); // newest goes last
    trackList.set(t.key, entry);
    while (trackList.size > 4) trackList.delete(trackList.keys().next().value!);
  }
  renderTracks();
});

function renderTracks() {
  const now = Date.now();
  for (const [k, t] of trackList) if (t.endsAt !== undefined && now > t.endsAt + 1500) trackList.delete(k);
  if (!config.tracker || !trackList.size) { tracks.replaceChildren(); tracks.hidden = true; return; }
  tracks.hidden = false;
  // Update in place when the same entries are up, so the bars glide instead of jumping.
  const keys = [...trackList.keys()].join('|');
  if (tracks.dataset.keys !== keys) {
    tracks.dataset.keys = keys;
    tracks.replaceChildren(...[...trackList.values()].map((t) => el('div', { class: 'track', 'data-key': t.key },
      el('div', { class: 'tico sb-bezel' }, icon(t.icon ?? 'star')),
      el('div', { class: 'tbody' },
        el('div', { class: 'thead' }, el('b', {}, t.title), el('span', { class: 'when' })),
        ...(t.detail ? [el('div', { class: 'tdetail' }, t.detail)] : []),
        el('div', { class: 'tbar' }, el('i'))))));
  }
  for (const row of tracks.children as unknown as HTMLElement[]) {
    const t = trackList.get(row.dataset.key ?? '');
    if (!t) continue;
    const when = row.querySelector('.when') as HTMLElement;
    const bar = row.querySelector('.tbar') as HTMLElement;
    const fill = bar.firstElementChild as HTMLElement;
    if (t.startsAt !== undefined && now < t.startsAt) {
      when.textContent = tr('ui.track.startsIn', { time: mmss(t.startsAt - now) });
      row.classList.add('soon');
      fill.style.transform = `scaleX(${clamp01(1 - (t.startsAt - now) / Math.max(1, t.startsAt - (t.since ?? now)))})`;
    } else if (t.endsAt !== undefined) {
      row.classList.remove('soon');
      const from = t.startsAt ?? t.since ?? now;
      when.textContent = now >= t.endsAt ? tr('ui.track.ending') : tr('ui.track.left', { time: mmss(t.endsAt - now) });
      fill.style.transform = `scaleX(${clamp01(1 - (t.endsAt - now) / Math.max(1, t.endsAt - from))})`;
    } else { when.textContent = ''; bar.hidden = true; }
  }
}

// One heartbeat for everything that counts down.
setInterval(() => {
  if (hud.hidden) return;
  if (clock && config.clock) {
    const t = strip.querySelector('.clock .time');
    if (t) t.textContent = hhmm(clockNow());
  }
  if (trackList.size) renderTracks();
}, 1000);

/* ---------------- the bottom-left: health, breath, broom and mount ---------------- */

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
  return { row, fill, ghost, value, last: -1, timer: 0 as unknown as ReturnType<typeof setTimeout>, label: row.querySelector('.vlabel span') as HTMLElement | null };
};
const hp = meter('hp', 'heart');
const st = meter('st', 'breath');
const boost = meter('boost', 'broom', t('ui.hud.broom'));
const mount = meter('mount', 'wing', t('ui.hud.mount'));
const brand = el('div', { class: 'brand' });
vitalsBox.append(mount.row, boost.row, hp.row, st.row, brand);

/** Moves a bar to `f` (0..1). Losses leave a pale trail that drains after a beat; gains glow. */
function setBar(m: ReturnType<typeof meter>, f: number) {
  f = clamp01(f);
  if (Math.abs(f - m.last) < 0.0005) return;
  const was = m.last < 0 ? f : m.last;
  m.last = f;
  m.fill.style.transform = `scaleX(${f})`;
  clearTimeout(m.timer);
  if (f < was) {
    m.row.classList.remove('heal');
    m.row.classList.add('hit');
    m.timer = setTimeout(() => { m.ghost.style.transform = `scaleX(${f})`; m.row.classList.remove('hit'); }, 450);
  } else {
    m.ghost.style.transform = `scaleX(${f})`;
    if (f - was > 0.01) {
      m.row.classList.remove('hit');
      m.row.classList.add('heal');
      m.timer = setTimeout(() => m.row.classList.remove('heal'), 700);
    }
  }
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
});

function drawVitals(v: Vitals) {
  lastVitals = v;
  // Health
  const haveHp = config.health.show && v.hp !== null && v.maxHp !== null && v.maxHp > 0;
  hp.row.hidden = !haveHp;
  if (haveHp) {
    const f = clamp01(v.hp! / v.maxHp!);
    setBar(hp, f);
    hp.value.replaceChildren(...(config.health.numbers ? [String(Math.ceil(v.hp!)), el('small', {}, ` / ${Math.ceil(v.maxHp!)}`)] : []));
    hp.value.hidden = !config.health.numbers;
    const low = f > 0 && f * 100 <= config.health.lowAt;
    hp.row.classList.toggle('low', low);
    document.body.classList.toggle('low', low && !v.downed);
  } else document.body.classList.remove('low');

  // Breath (stamina). It tucks itself away once it's been full for a moment.
  const haveSt = config.stamina.show && v.stamina !== null;
  st.row.hidden = !haveSt;
  if (haveSt) {
    setBar(st, v.stamina!);
    st.value.textContent = v.winded ? t('ui.hud.winded') : '';
    st.row.classList.toggle('winded', v.winded);
    if (v.stamina! >= 0.999 && !v.winded) {
      if (!staminaFull) staminaFull = setTimeout(() => st.row.classList.add('rest'), 2500);
    } else {
      clearTimeout(staminaFull); staminaFull = 0 as unknown as ReturnType<typeof setTimeout>;
      st.row.classList.remove('rest');
    }
  }

  // A broom's boost and a mount's health, only while riding.
  boost.row.hidden = !config.mounts || v.boost === null;
  if (v.boost !== null) { setBar(boost, v.boost); boost.value.textContent = `${Math.round(v.boost * 100)}%`; }
  mount.row.hidden = !config.mounts || !v.mount;
  if (v.mount) {
    setBar(mount, v.mount.hp / v.mount.max);
    if (mount.label) mount.label.textContent = v.mount.name;
    mount.value.textContent = `${Math.ceil(v.mount.hp)} / ${Math.ceil(v.mount.max)}`;
  }

  // Down and out.
  if (v.downed !== document.body.classList.contains('downed')) {
    document.body.classList.toggle('downed', v.downed);
    if (v.downed) {
      wounded.replaceChildren(el('div', { class: 'wtitle' }, t('ui.hud.wounded')), ornament(), el('div', { class: 'wsub' }, t('ui.hud.woundedSub')));
      wounded.hidden = false;
    } else wounded.hidden = true;
  }
}

function renderBrand() {
  brand.hidden = !config.brand.show;
  brand.replaceChildren(el('span', { class: 'mark' }, glyph('brand')), el('span', {}, config.brand.text || 'Spell-Box'));
}
renderBrand();
renderStrip();

// A new language: everything with words in it is drawn again.
onLanguage(() => {
  if (boost.label) boost.label.textContent = t('ui.hud.broom');
  if (mount.label && !lastVitals?.mount) mount.label.textContent = t('ui.hud.mount');
  if (lastHud) drawCard(lastHud, false);
  renderStrip();
  renderTracks();
});
