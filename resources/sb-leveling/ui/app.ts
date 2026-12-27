/* sb-leveling's page: the thin XP bar, "+XP" notes, the level-up moment and the /level screen.
   The client script drives it with Web.emit; it answers through callEvent. */

import { $, el, glyph, language, on, onLanguage, send, svg, t, translatePage, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Info {
  level: number; xp: number; into: number; needed: number; progress: number; maxLevel: number;
  title: string; next: { level: number; title: string } | null; activeMinutes: number; away: boolean;
}
interface LevelUp {
  from: number; to: number; title: string; newTitle: string | null; lines: string[]; milestone: boolean; max: boolean;
  house?: string; name?: string; next?: { level: number; title: string } | null; info?: Info; chime?: number;
}

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmt = (n: number) => { try { return Math.round(n).toLocaleString(language() === 'no' ? 'nb' : language()); } catch { return String(Math.round(n)); } };
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp01 = (n: number) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
const playedFor = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? t('leveling.ui.hoursMinutes', { h: fmt(h), m }) : t('leveling.ui.minutes', { m });
};

let current: Info | null = null;
let barOn = true;

/* =====================================================================================
 * The bar
 * ===================================================================================== */

const bar = $('#bar');
const barFill = bar.querySelector('.fill') as HTMLElement;
const barNum = bar.querySelector('.num') as HTMLElement;
const barAway = bar.querySelector('.away') as HTMLElement;
// Ten little notches, so the bar reads as a ruler and not a loading screen.
(bar.querySelector('.ticks') as HTMLElement).append(...Array.from({ length: 9 }, () => el('i')));

function paintBar(info: Info, glint: boolean) {
  bar.hidden = !barOn;
  barNum.textContent = String(info.level);
  barFill.style.width = `${clamp01(info.progress) * 100}%`;
  bar.classList.toggle('max', info.level >= info.maxLevel);
  bar.title = info.level >= info.maxLevel ? t('leveling.ui.barMax', { level: info.level, title: info.title }) : t('leveling.ui.bar', { level: info.level, title: info.title, into: fmt(info.into), needed: fmt(info.needed) });
  barAway.hidden = !info.away;
  bar.classList.toggle('is-away', info.away);
  if (glint && !calm) { bar.classList.remove('gain'); void bar.offsetWidth; bar.classList.add('gain'); }
}

on('state', ({ info, settings }: { info: Info; settings?: { bar?: boolean } }) => {
  if (!info) return;
  if (settings) barOn = settings.bar !== false;
  const gained = !!current && info.xp > current.xp;
  const back = !!current?.away && !info.away;
  current = info;
  if (!playing) paintBar(info, gained);
  if (!panel.hidden) refreshPanelNumbers(info);
  if (back) note(t('leveling.ui.welcomeBack'), '', 'back');
});
on('covered', ({ on: covered }: { on: boolean }) => document.body.classList.toggle('covered', !!covered));
on('reset', () => {
  current = null;
  bar.hidden = true;
  closePanelNow();
  gains.replaceChildren();
  lastGain = null;
});

/* "+120 XP · A quest" rising from the bar. */
const gains = $('#gains');
let lastGain: { reason: string; amount: number; at: number; node: HTMLElement } | null = null;

function note(main: string, sub: string, kind = '') {
  const g = el('div', { class: `gain-note${kind ? ` ${kind}` : ''}` }, el('b', {}, main), sub ? el('span', {}, sub) : null);
  gains.append(g);
  while (gains.children.length > 3) gains.firstElementChild!.remove();
  // Removed when its animation ends, so a restarted (merged) note lives its full time again.
  g.addEventListener('animationend', (e) => { if (e.target === g && e.animationName === 'note') g.remove(); });
  setTimeout(() => { if (g.isConnected && !g.getAnimations().length) g.remove(); }, 4000);
  return g;
}

on('xp', ({ amount, reason, capped }: { amount: number; reason: string; capped?: boolean }) => {
  // The hourly cap for this kind of XP is reached: say so once, quietly, rather than nothing at all.
  if (capped && !(amount > 0)) { note(t('leveling.ui.cappedTitle'), reason ? `${reason} · ${t('leveling.ui.capped')}` : t('leveling.ui.capped'), 'capped'); return; }
  if (capped) reason = reason ? `${reason} · ${t('leveling.ui.capped')}` : t('leveling.ui.capped');
  // A run of the same reward (ten feathers picked up in a row) is one note that keeps counting.
  if (lastGain && lastGain.reason === reason && lastGain.node.isConnected && Date.now() - lastGain.at < 2500) {
    lastGain.amount += amount;
    lastGain.at = Date.now();
    const b = lastGain.node.querySelector('b')!;
    b.textContent = t('leveling.ui.xp', { amount: `+${fmt(lastGain.amount)}` });
    lastGain.node.classList.remove('bump'); void lastGain.node.offsetWidth; lastGain.node.classList.add('bump');
    lastGain.node.style.animation = 'none'; void lastGain.node.offsetWidth; lastGain.node.style.animation = '';
    return;
  }
  const g = note(t('leveling.ui.xp', { amount: `+${fmt(amount)}` }), reason);
  lastGain = { reason, amount, at: Date.now(), node: g };
});

/* =====================================================================================
 * The chime: synthesised, so it works without shipping audio, and is tuned to sound like
 * a little glass bell rather than a phone.
 * ===================================================================================== */

let audio: AudioContext | null = null;
function chime(volume: number, big: boolean) {
  if (!(volume > 0)) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
    const ctx = audio;
    const out = ctx.createGain();
    out.gain.value = volume * 0.5;
    // A touch of room: a short feedback delay, filtered, so the bell blooms.
    const delay = ctx.createDelay();
    delay.delayTime.value = 0.13;
    const fb = ctx.createGain();
    fb.gain.value = 0.32;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 3800;
    delay.connect(tone).connect(fb).connect(delay);
    out.connect(ctx.destination);
    out.connect(delay);
    tone.connect(ctx.destination);

    const t0 = ctx.currentTime + 0.02;
    const bell = (f: number, at: number, dur: number, gain: number) => {
      for (const [mult, g] of [[1, 1], [2, 0.32], [3.01, 0.14], [4.2, 0.07]] as const) {
        const o = ctx.createOscillator();
        const v = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = f * mult;
        v.gain.setValueAtTime(0.0001, t0 + at);
        v.gain.exponentialRampToValueAtTime(gain * g, t0 + at + 0.008);
        v.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur / mult ** 0.35);
        o.connect(v).connect(out);
        o.start(t0 + at);
        o.stop(t0 + at + dur + 0.1);
      }
    };
    // The rising arpeggio, then the chord as the number lands.
    [392, 523.25, 659.25, 783.99].forEach((f, i) => bell(f, i * 0.085, 1.1, 0.22));
    [1046.5, 1318.5, 1567.98].forEach((f) => bell(f, 0.9, 2.6, 0.16));
    if (big) {
      [1046.5, 1318.5, 1567.98, 2093].forEach((f, i) => bell(f, 1.45 + i * 0.07, 2.2, 0.08));
      // A low swell underneath a milestone.
      const o = ctx.createOscillator();
      const v = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = 130.81;
      v.gain.setValueAtTime(0.0001, t0);
      v.gain.exponentialRampToValueAtTime(0.18, t0 + 0.9);
      v.gain.exponentialRampToValueAtTime(0.0001, t0 + 3.6);
      o.connect(v).connect(out);
      o.start(t0);
      o.stop(t0 + 3.8);
    }
    // Shimmer: a breath of bright noise as the number lands.
    const len = Math.floor(ctx.sampleRate * 1.4);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const nv = ctx.createGain();
    nv.gain.value = 0.09;
    noise.connect(hp).connect(nv).connect(out);
    noise.start(t0 + 0.88);
  } catch { /* no audio here: the show goes on silently */ }
}

/* =====================================================================================
 * Sparks
 * ===================================================================================== */

const canvas = $('#sparks') as unknown as HTMLCanvasElement;
const ctx2d = canvas.getContext('2d')!;
type P = { x: number; y: number; px: number; py: number; vx: number; vy: number; life: number; age: number; size: number; hue: string; kind: 'spark' | 'ember' | 'ring' };
let parts: P[] = [];
let animating = false;

const GOLDS = ['255,236,170', '244,220,138', '255,248,220', '212,175,55', '255,210,120'];
const HOUSE_TINT: Record<string, string> = { Gryffindor: '227,120,70', Hufflepuff: '240,200,80', Ravenclaw: '140,170,255', Slytherin: '120,220,160' };

// Sized when a show starts (and on resize during one), not kept full-screen while idle.
function resize() {
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) { canvas.width = innerWidth; canvas.height = innerHeight; }
}
addEventListener('resize', () => { if (animating) resize(); });

function burst(x: number, y: number, big: boolean, house?: string) {
  resize();
  const tint = house ? HOUSE_TINT[house] : undefined;
  const n = calm ? 0 : big ? 320 : 200;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = (Math.random() ** 0.6) * (big ? 17 : 13) + 2;
    parts.push({
      x, y, px: x, py: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s * 0.82 - 1.5, life: 55 + Math.random() * 70, age: 0,
      size: Math.random() * 2.2 + 0.6, hue: tint && Math.random() < 0.3 ? tint : GOLDS[(Math.random() * GOLDS.length) | 0]!, kind: 'spark',
    });
  }
  for (let i = 0; i < (calm ? 0 : big ? 90 : 50); i++) {
    parts.push({
      x: x + (Math.random() - 0.5) * innerWidth * 0.5, y: y + Math.random() * innerHeight * 0.4, px: 0, py: 0,
      vx: (Math.random() - 0.5) * 0.4, vy: -(Math.random() * 1.2 + 0.35), life: 160 + Math.random() * 120, age: 0,
      size: Math.random() * 2 + 0.8, hue: GOLDS[(Math.random() * GOLDS.length) | 0]!, kind: 'ember',
    });
  }
  const rings = big ? 3 : 2;
  for (let i = 0; i < rings; i++) parts.push({ x, y, px: 0, py: 0, vx: 0, vy: 0, life: 70 + i * 16, age: -i * 7, size: 0, hue: GOLDS[0]!, kind: 'ring' });
  if (!animating) { animating = true; requestAnimationFrame(frame); }
}

/*
 * Each glow is a small pre-drawn sprite per colour, stamped with drawImage. Building a radial
 * gradient for every particle on every frame (hundreds of them) was most of the cost of the show.
 */
const sprites = new Map<string, HTMLCanvasElement>();
function sprite(hue: string): HTMLCanvasElement {
  let c = sprites.get(hue);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g2 = c.getContext('2d')!;
  const g = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, `rgba(${hue},1)`);
  g.addColorStop(0.35, `rgba(${hue},.45)`);
  g.addColorStop(1, `rgba(${hue},0)`);
  g2.fillStyle = g;
  g2.fillRect(0, 0, 64, 64);
  sprites.set(hue, c);
  return c;
}
const rgb = new Map<string, string>();
const solid = (hue: string) => { let v = rgb.get(hue); if (!v) { v = `rgb(${hue})`; rgb.set(hue, v); } return v; };

function frame() {
  ctx2d.clearRect(0, 0, canvas.width, canvas.height);
  ctx2d.globalCompositeOperation = 'lighter';
  let alive = 0;
  for (const p of parts) {
    p.age++;
    if (p.age >= p.life) continue;
    parts[alive++] = p;
    if (p.age < 0) continue;
    const t = p.age / p.life;
    const alpha = Math.max(0, 1 - t);
    if (p.kind === 'ring') {
      const r = (1 - (1 - t) ** 3) * Math.max(innerWidth, innerHeight) * 0.42;
      ctx2d.globalAlpha = alpha * 0.55;
      ctx2d.strokeStyle = solid(p.hue);
      ctx2d.lineWidth = 2 + (1 - t) * 6;
      ctx2d.beginPath();
      ctx2d.ellipse(p.x, p.y, r, r * 0.92, 0, 0, Math.PI * 2);
      ctx2d.stroke();
      continue;
    }
    p.px = p.x; p.py = p.y;
    if (p.kind === 'spark') { p.vx *= 0.955; p.vy = p.vy * 0.955 + 0.09; }
    else { p.vx += (Math.random() - 0.5) * 0.05; }
    p.x += p.vx; p.y += p.vy;
    const flicker = p.kind === 'ember' ? 0.55 + 0.45 * Math.sin(p.age * 0.3 + p.size * 7) : 1;
    if (p.kind === 'spark') {
      ctx2d.globalAlpha = alpha;
      ctx2d.strokeStyle = solid(p.hue);
      ctx2d.lineWidth = p.size;
      ctx2d.beginPath();
      ctx2d.moveTo(p.px - p.vx * 1.6, p.py - p.vy * 1.6);
      ctx2d.lineTo(p.x, p.y);
      ctx2d.stroke();
    }
    const r = p.size * 4;
    ctx2d.globalAlpha = alpha * flicker;
    ctx2d.drawImage(sprite(p.hue), p.x - r, p.y - r, r * 2, r * 2);
  }
  parts.length = alive;
  ctx2d.globalAlpha = 1;
  if (parts.length) requestAnimationFrame(frame);
  // Done: let the full-screen bitmap go until the next show.
  else { animating = false; canvas.width = canvas.height = 0; }
}

/* =====================================================================================
 * The sigil: rings of ticks and marks drawn with shapes (no rune font to go missing)
 * ===================================================================================== */

function sigil(big: boolean): SVGElement {
  const c = 300;
  const ticks = (r: number, n: number, len: number, every = 0, longLen = 0) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const l = every && i % every === 0 ? longLen : len;
    const x1 = c + Math.cos(a) * r; const y1 = c + Math.sin(a) * r;
    const x2 = c + Math.cos(a) * (r - l); const y2 = c + Math.sin(a) * (r - l);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }).join('');
  const diamonds = (r: number, n: number, s: number) => Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const x = c + Math.cos(a) * r; const y = c + Math.sin(a) * r;
    return `<path d="M${x} ${y - s}L${x + s * 0.6} ${y}L${x} ${y + s}L${x - s * 0.6} ${y}Z" transform="rotate(${(a * 180) / Math.PI + 90} ${x} ${y})"/>`;
  }).join('');
  const star = (r: number, points: number) => {
    const pts = Array.from({ length: points * 2 }, (_, i) => {
      const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
      const rr = i % 2 ? r * 0.42 : r;
      return `${(c + Math.cos(a) * rr).toFixed(1)},${(c + Math.sin(a) * rr).toFixed(1)}`;
    });
    return `<polygon points="${pts.join(' ')}"/>`;
  };
  return svg(`
    <svg viewBox="0 0 600 600" class="sigil-svg${big ? ' big' : ''}" aria-hidden="true">
      <defs>
        <linearGradient id="g-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#fff3c4"/><stop offset=".45" stop-color="#e8c25a"/><stop offset="1" stop-color="#a7801f"/>
        </linearGradient>
        <radialGradient id="g-core" cx=".5" cy=".5" r=".5">
          <stop offset="0" stop-color="rgba(255,236,170,.35)"/><stop offset=".55" stop-color="rgba(212,175,55,.08)"/><stop offset="1" stop-color="rgba(212,175,55,0)"/>
        </radialGradient>
      </defs>
      <circle cx="300" cy="300" r="300" fill="url(#g-core)"/>
      <g class="ring r1"><circle cx="300" cy="300" r="286" class="draw"/><g class="tick">${ticks(286, 120, 7, 10, 16)}</g></g>
      <g class="ring r2"><circle cx="300" cy="300" r="252" class="draw thin dashed"/><g class="mark">${diamonds(252, 12, 9)}</g></g>
      <g class="ring r3"><circle cx="300" cy="300" r="214" class="draw"/><circle cx="300" cy="300" r="206" class="draw thin"/></g>
      <g class="ring r4 star">${star(196, big ? 12 : 8)}</g>
      ${big ? `<g class="ring r5"><circle cx="300" cy="300" r="320" class="draw thin dashed"/><g class="tick">${ticks(320, 60, 10)}</g></g>` : ''}
    </svg>`);
}

/* =====================================================================================
 * The level-up moment
 * ===================================================================================== */

const show = $('#levelup');
const numOld = show.querySelector('.old') as HTMLElement;
const numNew = show.querySelector('.new') as HTMLElement;
const titleEl = show.querySelector('.title') as HTMLElement;
const newTitleEl = show.querySelector('.newtitle') as HTMLElement;
const linesEl = show.querySelector('.lines') as HTMLElement;
const meterFill = show.querySelector('.meter-fill') as HTMLElement;
const kicker = show.querySelector('.kicker') as HTMLElement;
let playing = false;
const queue: LevelUp[] = [];

on('levelup', (u: LevelUp) => {
  queue.push(u);
  if (!playing) void playNext();
});

async function playNext() {
  if (!queue.length) { playing = false; if (current) paintBar(current, true); return; }
  // Several level-ups waiting (a big XP gift): one show, from the first level to the last.
  const all = queue.splice(0);
  const first = all[0]!;
  const last = all[all.length - 1]!;
  const u: LevelUp = {
    ...last, from: first.from, lines: all.flatMap((x) => x.lines ?? []).slice(0, 6),
    newTitle: all.map((x) => x.newTitle).filter(Boolean).pop() ?? null, milestone: all.some((x) => x.milestone),
  };
  playing = true;
  await play(u);
  void playNext();
}

async function play(u: LevelUp) {
  const big = u.milestone || u.max;
  if (!panel.hidden) closePanelNow();
  show.dataset.house = u.house ?? 'Unaffiliated';
  show.classList.remove('play', 'leaving', 'landed', 'big', 'max');
  show.classList.toggle('big', big);
  show.classList.toggle('max', u.max);
  show.querySelector('.sigil')!.replaceChildren(sigil(big));
  kicker.textContent = t(u.max ? 'leveling.ui.summit' : big ? 'leveling.ui.milestone' : 'leveling.ui.levelUp');
  numOld.textContent = String(u.from);
  numNew.textContent = String(u.to);
  titleEl.textContent = u.title;
  newTitleEl.hidden = !u.newTitle;
  linesEl.replaceChildren(...(u.lines ?? []).map((l, i) => {
    const row = el('div', { class: 'line' }, el('span', { class: 'star' }, glyph('twinkle')), el('span', {}, l));
    row.style.setProperty('--i', String(i));
    return row;
  }));
  meterFill.style.transition = 'none';
  meterFill.style.width = '0%';
  bar.classList.add('levelling');
  show.hidden = false;
  void show.offsetWidth;
  show.classList.add('play');
  chime(typeof u.chime === 'number' ? u.chime : 0.6, big);

  // The number counts up through every level crossed, then lands.
  const steps = Math.min(12, u.to - u.from - 1);
  if (steps > 0 && !calm) {
    await wait(420);
    for (let i = 1; i <= steps; i++) {
      numOld.textContent = String(Math.round(u.from + ((u.to - u.from - 1) * i) / steps));
      numOld.classList.remove('tick'); void numOld.offsetWidth; numOld.classList.add('tick');
      await wait(Math.max(30, 380 / steps));
    }
    await wait(80);
  } else {
    await wait(calm ? 200 : 880);
  }
  show.classList.add('landed');
  const r = (show.querySelector('.number') as HTMLElement).getBoundingClientRect();
  burst(r.left + r.width / 2, r.top + r.height / 2, big, u.house);

  // The bar fills to where they are in the new level.
  await wait(900);
  const into = u.info ? clamp01(u.info.progress) : 0;
  meterFill.style.transition = 'width 1.4s cubic-bezier(.2,.8,.2,1)';
  meterFill.style.width = `${(u.max ? 1 : into) * 100}%`;
  if (current) paintBar(current, true);
  bar.classList.remove('levelling');

  await wait((big ? 5200 : 3600) + (u.lines?.length ?? 0) * 350);
  show.classList.add('leaving');
  await wait(950);
  show.hidden = true;
  show.classList.remove('play', 'leaving', 'landed');
}

/* =====================================================================================
 * /level
 *
 * Built once when it opens. After that the numbers are painted in place (the bar, the medallion,
 * the stats) when the once-a-minute state comes in, and only the tab body is rebuilt when the
 * tab changes, so nothing replays its entrance animation while they're reading it.
 * ===================================================================================== */

type Tab = 'progress' | 'titles' | 'fame';
const TABS: Tab[] = ['progress', 'titles', 'fame'];
interface PanelData {
  /** The key that opens this screen, as the browser names it ("F7"), so it can close it too. */
  key?: string | null;
  info: Info; name: string; house: string; stage: string; now?: number;
  recent: { amount: number; reason: string; at: number }[]; ladder: { level: number; title: string }[]; xpPerMinute: number;
}
interface Fame {
  rows: { name: string; level: number; xp: number; title?: string; me?: boolean }[];
  me: { place: number | null; level: number; xp: number; title: string } | null;
  failed?: boolean;
}

const panel = $('#panel');
let panelData: PanelData | null = null;
let tab: Tab = 'progress';
let fame: Fame | null = null;
let fameAsked = 0;

const M_R = 84;
const M_LEN = 2 * Math.PI * M_R;

function medallion(): SVGElement {
  const ticks = Array.from({ length: 60 }, (_, i) => {
    const a = (i / 60) * Math.PI * 2;
    const r1 = 100; const r2 = i % 5 === 0 ? 92 : 96;
    return `<line x1="${(110 + Math.cos(a) * r1).toFixed(1)}" y1="${(110 + Math.sin(a) * r1).toFixed(1)}" x2="${(110 + Math.cos(a) * r2).toFixed(1)}" y2="${(110 + Math.sin(a) * r2).toFixed(1)}"/>`;
  }).join('');
  return svg(`
    <svg viewBox="0 0 220 220" class="medallion" aria-hidden="true">
      <defs>
        <linearGradient id="m-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".5" stop-color="#e3bb4f"/><stop offset="1" stop-color="#9a7419"/></linearGradient>
        <radialGradient id="m-face" cx=".5" cy=".38" r=".65"><stop offset="0" stop-color="#26294a"/><stop offset="1" stop-color="#0b0c1a"/></radialGradient>
      </defs>
      <g class="m-ticks">${ticks}</g>
      <circle cx="110" cy="110" r="${M_R}" class="m-track"/>
      <circle cx="110" cy="110" r="${M_R}" class="m-arc" stroke-dasharray="${M_LEN.toFixed(1)}" stroke-dashoffset="${M_LEN.toFixed(1)}" transform="rotate(-90 110 110)"/>
      <circle cx="110" cy="110" r="72" fill="url(#m-face)" class="m-face"/>
      <text x="110" y="86" class="m-lv"></text>
      <text x="110" y="135" class="m-num"></text>
    </svg>`);
}

const stat = (key: string, label: string, cls = '') => el('div', { class: `stat ${cls}`, 'data-stat': key }, el('div', { class: 'stat-v' }), el('div', { class: 'stat-l' }, label));
const q = <T extends Element = HTMLElement>(sel: string) => panel.querySelector(sel) as T | null;
const setText = (sel: string, text: string) => { const n = q(sel); if (n && n.textContent !== text) n.textContent = text; };

function renderPanel() {
  if (!panelData) return;
  const { house, stage, name } = panelData;
  panel.dataset.house = house;

  const tabs = el('div', { class: 'tabs', role: 'tablist' }, ...TABS.map((which, i) => {
    const b = el('button', { class: 'tab', role: 'tab', 'data-tab': which, 'aria-selected': 'false' },
      el('span', { class: 'tab-key' }, String(i + 1)), t(`leveling.ui.tab.${which}`));
    b.addEventListener('click', () => pickTab(which));
    return b;
  }));

  const close = el('button', { class: 'close', 'aria-label': t('leveling.ui.close') }, glyph('close'));
  close.addEventListener('click', () => send('close'));

  panel.replaceChildren(el('div', { class: 'sheet frame', role: 'dialog', 'aria-label': name },
    close,
    el('div', { class: 'hero' },
      el('div', { class: 'medal-wrap' }, medallion(), el('div', { class: 'medal-glow' })),
      el('div', { class: 'who' },
        el('div', { class: 'eyebrow' }, t(stage === 'graduate' ? 'leveling.ui.graduate' : 'leveling.ui.student')),
        el('h1', {}, name),
        el('div', { class: 'rank' }),
        el('div', { class: 'next' }),
        el('div', { class: 'status' }),
      ),
    ),
    el('div', { class: 'big-meter' },
      el('div', { class: 'big-meter-head' }, el('span', { class: 'step' }), el('span', { class: 'nums' })),
      el('div', { class: 'big-track' }, el('div', { class: 'big-fill' }, el('span', { class: 'glint' })), el('div', { class: 'ticks' }, ...Array.from({ length: 9 }, () => el('i')))),
    ),
    el('div', { class: 'stats' },
      stat('next', t('leveling.ui.timeToNext'), 'accent'),
      stat('xp', t('leveling.ui.totalXp')),
      stat('played', t('leveling.ui.timePlayed')),
    ),
    tabs,
    el('div', { class: 'tab-body' }),
    el('div', { class: 'foot' },
      el('span', {}, el('kbd', {}, '1'), el('kbd', {}, '2'), el('kbd', {}, '3'), ` ${t('leveling.ui.toSwitch')}`),
      panelData.key ? el('span', {}, el('kbd', {}, panelData.key.toUpperCase()), ` ${t('leveling.ui.keyToggle')}`) : el('span', {}, el('kbd', {}, 'Esc'), ` ${t('leveling.ui.toClose')}`),
    ),
  ));
  q('.m-lv')!.textContent = t('leveling.ui.medalLevel');
  // Let the empty arc and bar be laid out first, so they sweep up to where they are.
  void panel.offsetWidth;
  paintNumbers(panelData.info);
  renderTab();
}

/** The parts that move once a minute, changed in place. */
function paintNumbers(info: Info) {
  const maxed = info.level >= info.maxLevel;
  const p = maxed ? 1 : clamp01(info.progress);
  const arc = q<SVGCircleElement>('.m-arc');
  if (arc) arc.style.strokeDashoffset = (M_LEN * (1 - p)).toFixed(1);
  setText('.m-num', String(info.level));
  setText('.who .rank', info.title);
  setText('.who .next', info.next ? t('leveling.ui.nextTitle', { title: info.next.title, level: info.next.level }) : t('leveling.ui.allTitles'));
  const status = q('.who .status');
  if (status && status.dataset.away !== String(info.away)) {
    status.dataset.away = String(info.away);
    status.replaceChildren(info.away
      ? el('div', { class: 'away-pill sb-ribbon red' }, glyph('hourglass'), t('leveling.ui.away'))
      : el('div', { class: 'live-pill sb-ribbon green' }, glyph('flame', 'sb-lamp green'), t('leveling.ui.counting')));
  }
  setText('.big-meter .step', maxed ? t('leveling.ui.level', { level: info.maxLevel }) : t('leveling.ui.levelStep', { level: info.level, next: info.level + 1 }));
  setText('.big-meter .nums', maxed ? t('leveling.ui.top') : t('leveling.ui.xpOf', { into: fmt(info.into), needed: fmt(info.needed) }));
  const fill = q('.big-fill');
  if (fill) fill.style.width = `${p * 100}%`;
  q('.big-meter')?.classList.toggle('is-away', info.away);
  const minutesLeft = maxed ? 0 : Math.ceil((info.needed - info.into) / Math.max(1, panelData?.xpPerMinute ?? 1));
  setText('[data-stat="next"] .stat-v', maxed ? '—' : playedFor(minutesLeft));
  setText('[data-stat="xp"] .stat-v', fmt(info.xp));
  setText('[data-stat="played"] .stat-v', playedFor(info.activeMinutes));
}

const ago = (ms: number) => {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  return m < 1 ? t('leveling.ui.justNow') : t('leveling.ui.ago', { time: playedFor(m) });
};

function renderTab() {
  if (!panelData) return;
  panel.querySelectorAll<HTMLElement>('.tab').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const holder = q('.tab-body');
  if (!holder) return;
  const { info, recent, ladder } = panelData;
  let body: HTMLElement;
  if (tab === 'progress') {
    const stamp = panelData.now ?? Date.now();
    body = el('div', { class: 'tab-body recent', role: 'tabpanel' },
      recent.length
        ? el('div', { class: 'gains-list' }, ...recent.map((g, i) => {
          const row = el('div', { class: 'gain-row' },
            el('span', { class: 'why' }, g.reason),
            el('span', { class: 'when' }, ago(stamp - g.at)),
            el('span', { class: `amt${g.amount < 0 ? ' neg' : ''}` }, g.amount ? t('leveling.ui.xp', { amount: `${g.amount > 0 ? '+' : ''}${fmt(g.amount)}` }) : '—'),
          );
          row.style.setProperty('--i', String(i));
          return row;
        }))
        : el('div', { class: 'empty' }, glyph('hourglass'), el('span', {}, t('leveling.ui.nothingYet'))),
      el('p', { class: 'how' }, t('leveling.ui.how')),
    );
  } else if (tab === 'titles') {
    const here = [...ladder].reverse().find((s) => info.level >= s.level)?.level;
    body = el('div', { class: 'tab-body ladder', role: 'tabpanel' }, ...ladder.map((s) => {
      const reached = info.level >= s.level;
      return el('div', { class: `rung${reached ? ' reached' : ''}${s.level === here ? ' here' : ''}` },
        el('span', { class: 'rung-lv' }, String(s.level)),
        el('span', { class: 'rung-gem' }),
        el('span', { class: 'rung-title' }, s.title),
        s.level === here ? el('span', { class: 'rung-tag' }, t('leveling.ui.youAreHere')) : null,
      );
    }));
  } else {
    body = el('div', { class: 'tab-body fame', role: 'tabpanel' });
    paintFame(body);
  }
  holder.replaceWith(body);
}

function paintFame(body: Element) {
  if (!fame) {
    // Placeholder rows while the records are fetched, so the sheet doesn't jump when they land.
    body.replaceChildren(el('div', { class: 'sr' }, t('leveling.ui.consulting')),
      ...Array.from({ length: 5 }, (_, i) => { const r = el('div', { class: 'fame-row ghost' }); r.style.setProperty('--i', String(i)); return r; }));
    return;
  }
  if (fame.failed) { body.replaceChildren(el('div', { class: 'empty' }, glyph('alert'), el('span', {}, t('leveling.ui.fameFailed')))); return; }
  if (!fame.rows.length) { body.replaceChildren(el('div', { class: 'empty' }, glyph('crown'), el('span', {}, t('leveling.ui.nobody')))); return; }
  const row = (place: number | null, r: { name: string; level: number; title?: string; me?: boolean }, i: number) => {
    const n = el('div', { class: `fame-row${place && place <= 3 ? ` podium p${place}` : ''}${r.me ? ' me' : ''}` },
      el('span', { class: 'place' }, place ? (place <= 3 ? glyph('crown') : String(place)) : '—'),
      el('span', { class: 'fame-who' }, el('span', { class: 'fame-name' }, r.name), r.title ? el('span', { class: 'fame-title' }, r.title) : null),
      el('span', { class: 'fame-lv' }, t('leveling.ui.level', { level: r.level })),
    );
    if (place && place <= 3) n.querySelector('.place')!.setAttribute('aria-label', String(place));
    n.style.setProperty('--i', String(i));
    return n;
  };
  const rows = fame.rows.map((r, i) => row(i + 1, r, i));
  const mine = fame.me;
  if (mine && !fame.rows.some((r) => r.me) && panelData) {
    rows.push(el('div', { class: 'fame-gap' }, el('span', {}, t('leveling.ui.yourPlace'))));
    rows.push(row(mine.place, { name: panelData.name, level: mine.level, title: mine.title, me: true }, rows.length));
  }
  body.replaceChildren(...rows);
}

function pickTab(which: Tab) {
  if (tab === which) return;
  tab = which;
  // The Hall of Fame is asked for again at most every 15 seconds; the server caches it as well.
  if (which === 'fame' && (!fame || fame.failed || Date.now() - fameAsked > 15_000)) {
    fame = null;
    fameAsked = Date.now();
    send('top');
  }
  renderTab();
  (panel.querySelector(`.tab[data-tab="${which}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
}

function refreshPanelNumbers(info: Info) {
  if (!panelData) return;
  const crossedTitle = panelData.info.title !== info.title;
  panelData.info = info;
  paintNumbers(info);
  if (tab === 'titles' && crossedTitle) renderTab();
}

on('panel', (data: PanelData) => {
  if (!data?.info) return;
  panelData = data;
  tab = 'progress';
  fame = null;
  fameAsked = 0;
  panel.hidden = false;
  panel.classList.remove('leaving');
  renderPanel();
});
on('top', (data: Fame | Fame['rows']) => {
  // Older clients answered with just the rows.
  fame = Array.isArray(data) ? { rows: data, me: null } : { rows: Array.isArray(data?.rows) ? data.rows : [], me: data?.me ?? null, failed: !!data?.failed };
  if (tab !== 'fame' || panel.hidden) return;
  const body = panel.querySelector('.fame');
  if (body) paintFame(body);
});

function closePanelNow() {
  if (panel.hidden) return;
  panel.classList.add('leaving');
  setTimeout(() => { panel.hidden = true; panel.classList.remove('leaving'); }, 260);
}
on('panel-close', closePanelNow);
addEventListener('keydown', (e) => {
  if (panel.hidden || panel.classList.contains('leaving')) return;
  // The key that opened it closes it too (the game doesn't hear keys while a screen has them).
  if (e.key === 'Escape' || (panelData?.key && e.key.toLowerCase() === panelData.key.toLowerCase())) { e.preventDefault(); send('close'); return; }
  const n = TABS.indexOf(tab);
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    pickTab(TABS[(n + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!);
  } else if (e.key >= '1' && e.key <= String(TABS.length)) {
    pickTab(TABS[Number(e.key) - 1]!);
  }
});

// Static text in index.html, and the open screen, follow the player's language.
translatePage();
onLanguage(() => { translatePage(); if (current) paintBar(current, false); if (!panel.hidden) renderPanel(); });

send('ready');
