/* sb-login: the castle gate. Sign in, register, PIN. Everything here is drawn by the page itself
   (no game behind it), and every answer is checked by sb-core, never here. */

import { $, chooseLanguage, createMotes, el, glyph, language, languageState, on, onLanguage, ornament, send, svg, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);

interface LoginPayload {
  screen: 'welcome' | 'pin' | 'setup' | 'done';
  username: string | null;
  spellboxId: string | null;
  sessionId: number;
  pin: { min: number; max: number };
  passwordMin: number;
  allowRegistration: boolean;
}
interface AuthResult { ok: boolean; error?: string; field?: 'username' | 'password' | 'pin' }

const gate = $('#gate');
const foot = $('#foot');
const motes = createMotes($('#motes') as unknown as HTMLCanvasElement);
let info: LoginPayload | null = null;

/* ================= the backdrop: night sky, the sigil, the castle ================= */

/** Same sky every time: a tiny seeded random. */
function rng(seed: number) {
  return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
}

/*
 * Everything that moves back here moves as a whole layer (transform or opacity on its own element),
 * so the browser can hand it to the compositor. Nothing animates inside an SVG and nothing animated
 * sits under a filter: those repaint the whole picture every frame.
 */
const layer = (cls: string, viewBox: string, ratio: string, inner: string, defs = '') =>
  svg(`<svg viewBox="${viewBox}" preserveAspectRatio="${ratio}" class="${cls}" aria-hidden="true">${defs ? `<defs>${defs}</defs>` : ''}${inner}</svg>`);

function sky(): SVGElement[] {
  const r = rng(7);
  // Steady stars in one layer, twinkling ones split over three layers that pulse out of step.
  const groups = ['', '', '', ''];
  for (let i = 0; i < 220; i++) {
    const x = r() * 1600, y = r() * 640, s = r() < .08 ? 1.6 : r() * .9 + .3;
    const g = r() < .25 ? 1 + Math.floor(r() * 3) : 0;
    groups[g] += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${s.toFixed(2)}"/>`;
  }
  return groups.map((stars, i) => layer(`stars${i ? ` tw tw${i}` : ''}`, '0 0 1600 900', 'xMidYMid slice', `<g fill="#f6e7b8">${stars}</g>`));
}

const WORDS = ['CLAVIS', 'PORTA', 'CUSTOS', 'FIDES', 'ARCANUM', 'SIGILLUM', 'LUMEN', 'VIGIL'];

function sigil(): HTMLElement {
  const c = 500;
  const at = (r: number, deg: number) => [c + r * Math.cos((deg - 90) * Math.PI / 180), c + r * Math.sin((deg - 90) * Math.PI / 180)] as const;
  let ticks = '';
  for (let i = 0; i < 180; i++) {
    const long = i % 15 === 0;
    const [x1, y1] = at(470, i * 2), [x2, y2] = at(long ? 446 : 460, i * 2);
    ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke-width="${long ? 2 : 1}"/>`;
  }
  let gems = '';
  for (let i = 0; i < 12; i++) {
    const [x, y] = at(360, i * 30);
    gems += `<path d="M${x} ${y - 9} L${x + 6} ${y} L${x} ${y + 9} L${x - 6} ${y} Z"/>`;
  }
  // A seven-pointed star joining points on the inner ring.
  const pts = Array.from({ length: 7 }, (_, i) => at(300, (i * 3 % 7) * (360 / 7)));
  const star = `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')} Z`;
  const words = WORDS.join('  ·  ') + '  ·';
  const box = '0 0 1000 1000', fit = 'xMidYMid meet';
  return el('div', { class: 'sigil' },
    layer('halo', box, fit, `<circle cx="${c}" cy="${c}" r="500" fill="url(#sigilGlow)"/>`,
      '<radialGradient id="sigilGlow"><stop offset="0" stop-color="#f4dc8a" stop-opacity=".22"/><stop offset=".6" stop-color="#d4af37" stop-opacity=".05"/><stop offset="1" stop-color="#d4af37" stop-opacity="0"/></radialGradient>'),
    layer('ring r1', box, fit, `<g stroke="#d4af37">${ticks}<circle cx="${c}" cy="${c}" r="474" fill="none" stroke-width="1"/></g>`),
    layer('ring r2', box, fit, `<circle cx="${c}" cy="${c}" r="432" fill="none" stroke="#d4af37" stroke-width="1"/><circle cx="${c}" cy="${c}" r="388" fill="none" stroke="#d4af37" stroke-width="1"/>
        <text font-family="Cinzel, serif" font-size="25" fill="#d4af37"><textPath href="#ringText" textLength="${(2 * Math.PI * 410 - 30).toFixed(0)}" lengthAdjust="spacing">${words}</textPath></text>`,
      `<path id="ringText" d="M ${c} ${c} m -410 0 a 410 410 0 1 1 820 0 a 410 410 0 1 1 -820 0"/>`),
    layer('ring r3', box, fit, `<g fill="#d4af37"><circle cx="${c}" cy="${c}" r="360" fill="none" stroke="#d4af37" stroke-width="1" stroke-dasharray="2 10"/>${gems}</g>`),
    layer('ring r4', box, fit, `<g fill="none" stroke="#d4af37" stroke-width="1.2"><path d="${star}"/><circle cx="${c}" cy="${c}" r="300"/><circle cx="${c}" cy="${c}" r="292" stroke-dasharray="1 5"/></g>`));
}

function castle(): SVGElement[] {
  // [x, width, height, roof] for each tower, from left to right. Roof 0 is battlements.
  const towers: [number, number, number, number][] = [
    [40, 70, 120, 70], [150, 46, 170, 90], [210, 120, 90, 0], [330, 54, 210, 120], [392, 150, 120, 0], [430, 40, 250, 140],
    [560, 64, 190, 100], [640, 180, 140, 0], [700, 48, 300, 170], [760, 70, 230, 110], [850, 120, 160, 0], [980, 52, 260, 150],
    [1040, 160, 110, 0], [1110, 44, 200, 120], [1200, 80, 150, 80], [1300, 140, 90, 0], [1350, 50, 180, 100], [1460, 90, 120, 60],
  ];
  const base = 300;
  const r = rng(11);
  let body = '';
  // Lit windows in three groups that flicker out of step with each other.
  const lights = ['', '', ''];
  for (const [x, w, h, roof] of towers) {
    const top = base - h;
    body += `<rect x="${x}" y="${top}" width="${w}" height="${h}"/>`;
    if (roof) body += `<path d="M${x - 6} ${top} L${x + w / 2} ${top - roof} L${x + w + 6} ${top} Z"/><line x1="${x + w / 2}" y1="${top - roof}" x2="${x + w / 2}" y2="${top - roof - 16}" stroke="#04050c" stroke-width="2"/>`;
    else for (let bx = x; bx < x + w - 6; bx += 14) body += `<rect x="${bx}" y="${top - 9}" width="8" height="9"/>`;
    const rows = Math.floor(h / 34);
    for (let row = 1; row < rows; row++) {
      for (let col = 0; col < Math.max(1, Math.floor(w / 26)); col++) {
        if (r() > .3) continue;
        const wx = x + 8 + col * 26 + r() * 4, wy = top + row * 34 - 10;
        lights[Math.floor(r() * 3)] += `<rect x="${wx.toFixed(1)}" y="${wy}" width="5" height="9" rx="2.5"/>`;
      }
    }
  }
  const box = '0 0 1600 300', fit = 'xMidYMax slice';
  return [
    layer('castle', box, fit, `<path d="M0 260 Q 200 230 420 250 T 900 240 T 1600 255 V300 H0 Z" fill="#070914"/><g fill="#04050c">${body}</g>`),
    ...lights.map((l, i) => layer(`castle lights l${i + 1}`, box, fit, `<g fill="#f4c55e">${l}</g>`)),
    layer('castle mist', box, fit, '<rect x="0" y="180" width="1600" height="120" fill="url(#mist)"/>',
      '<linearGradient id="mist" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b0e22" stop-opacity="0"/><stop offset="1" stop-color="#05060d"/></linearGradient>'),
  ];
}

$('#sky').append(...sky());
$('#scene').append(sigil(), ...castle());
motes.start();

/* ================= focus: given out carefully, always given back ================= */

/**
 * Set once the gates open. From then on the page never takes focus again: the game (or the screen
 * underneath) owns the keyboard, and a text box focused here could keep hold of it.
 */
let released = false;
let focusTimer: ReturnType<typeof setTimeout> | undefined;

/** Focus something on the new card once it has been laid out, unless we've let go meanwhile. */
function focusSoon(target: () => HTMLElement | null | undefined, delay = 40) {
  clearTimeout(focusTimer);
  if (released) return;
  focusTimer = setTimeout(() => {
    focusTimer = undefined;
    if (released) return;
    const node = target();
    if (node && node.isConnected && !node.closest('.out')) node.focus({ preventScroll: true });
  }, delay);
}

// sb-core took the keyboard away (another screen went on top, or we're done): nothing queued may grab it back.
addEventListener('sb:blur', () => { clearTimeout(focusTimer); focusTimer = undefined; });

/* ================= shared pieces ================= */

function header(title: string, lede?: string, kicker?: string | Node) {
  return el('header', { class: 'head' },
    kicker ? el('div', { class: 'kicker' }, kicker) : null,
    el('h1', {}, title),
    ornament(),
    lede ? el('p', { class: 'lede' }, lede) : null);
}

/** "Step I of II", with two little lozenges showing where you are. */
function steps(n: 1 | 2) {
  return el('span', { class: 'steps' },
    el('i', { class: 'on' }), el('i', { class: n === 2 ? 'on' : '' }),
    el('span', {}, t(n === 1 ? 'login.step1' : 'login.step2')));
}

let nextFieldId = 1;
function field(label: string, input: HTMLInputElement, ...extra: (Node | null)[]) {
  input.id ||= `f${nextFieldId++}`;
  const note = el('div', { class: 'note', id: `${input.id}-note`, 'aria-live': 'polite' });
  input.setAttribute('aria-describedby', note.id);
  const f = el('div', { class: 'field' },
    el('label', { for: input.id }, label),
    el('div', { class: 'control' }, input, ...extra),
    note);
  // Typing again takes the red away.
  input.addEventListener('input', () => mark(input, null));
  return f;
}

/** Shows (or clears) a problem right under one field. */
function mark(input: HTMLInputElement, problem: string | null) {
  const f = input.closest('.field');
  const note = f?.querySelector('.note');
  if (!f || !note) return;
  f.classList.toggle('bad', !!problem);
  if (problem) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  if (problem !== null || note.classList.contains('problem')) {
    note.textContent = problem ?? '';
    note.classList.toggle('problem', !!problem);
  }
}

function textInput(attrs: Record<string, string>) {
  return el('input', { class: 'input', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', ...attrs }) as HTMLInputElement;
}

/** Password box with a show/hide eye. Caps Lock is noticed page-wide (see below). */
function passwordInput(placeholder: string, value = '') {
  const input = textInput({ type: 'password', placeholder, maxlength: '128' });
  input.value = value;
  const eye = el('button', { class: 'eye', type: 'button', tabindex: '-1', title: t('login.showPassword'), 'aria-label': t('login.showPassword'), 'aria-pressed': 'false' }, glyph('eye'));
  eye.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the box
  eye.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.classList.toggle('on', show);
    eye.setAttribute('aria-pressed', String(show));
    const word = t(show ? 'login.hidePassword' : 'login.showPassword');
    eye.title = word; eye.setAttribute('aria-label', word);
    if (!released) input.focus();
  });
  const caps = el('span', { class: 'caps', 'aria-hidden': 'true' }, t('login.capsLock'));
  return { input, eye, caps };
}

// Caps Lock: one listener for the whole page; the badge shows inside whichever password box has focus.
const capsCheck = (e: KeyboardEvent | MouseEvent) => {
  if (typeof e.getModifierState === 'function') document.body.classList.toggle('caps-on', e.getModifierState('CapsLock'));
};
addEventListener('keydown', capsCheck);
addEventListener('keyup', capsCheck);
addEventListener('mousedown', capsCheck);

/** How hard a password is to guess, in plain words. */
function strength(pw: string): [number, string] {
  if (!pw) return [0, ''];
  let score = Math.min(3, Math.floor(pw.length / 5));
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (/^(.)\1+$/.test(pw)) score = 0;
  const level = score <= 2 ? 1 : score <= 4 ? 2 : 3;
  return [level, t(`login.strength.${level}`)];
}

function meter(input: HTMLInputElement) {
  const word = el('b');
  const bar = el('div', { class: 'meter', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), word);
  const draw = () => {
    const [level, text] = strength(input.value);
    bar.dataset.level = String(level);
    word.textContent = text;
  };
  input.addEventListener('input', draw);
  draw();
  return bar;
}

function spinner() { return el('span', { class: 'spin', 'aria-hidden': 'true' }); }

function submitButton(label: string) {
  return el('button', { class: 'btn btn-gold wide', type: 'submit' }, el('span', { class: 'label' }, label), spinner()) as HTMLButtonElement;
}

function link(label: string, fn: () => void) {
  const a = el('button', { class: 'link', type: 'button' }, label);
  a.addEventListener('click', fn);
  return a;
}

/* ================= talking to sb-core ================= */

interface Answer extends AuthResult { retryAfter?: number }

/**
 * Every request carries its own number and the client script hands it back with the answer, so a
 * late answer (one that timed out, or belongs to a screen we've left) can never be mistaken for
 * the answer to something newer. Only one request is out at a time.
 */
let nextRid = 1;
const asking = new Map<number, (r: Answer) => void>();

let inflight: Promise<Answer> | null = null;

function ask(action: string, body: Record<string, string>): Promise<Answer> {
  // A double press: wait for the first one, then report nothing (the first one's answer is what counts).
  if (inflight) return inflight.then(() => ({ ok: false, error: '' }));
  const rid = nextRid++;
  const p = new Promise<Answer>((resolve) => {
    asking.set(rid, resolve);
    send('auth', { action, rid, ...body });
    if (!('callEvent' in window)) setTimeout(() => answer({ rid, ok: false, error: t('login.didNotWork') }), 700); // browser preview
  });
  inflight = p;
  void p.then(() => { if (inflight === p) inflight = null; });
  return p;
}

function answer(r: Answer & { rid?: number }) {
  // An older client script doesn't echo the number back: the one request that's out is the one answered.
  const rid = typeof r?.rid === 'number' ? r.rid : asking.keys().next().value;
  const done = rid === undefined ? undefined : asking.get(rid);
  if (!done) return;
  asking.delete(rid!);
  done({ ok: !!r.ok, error: typeof r.error === 'string' ? r.error : undefined, field: r.field, retryAfter: typeof r.retryAfter === 'number' ? r.retryAfter : undefined });
}
on('authResult', answer);

/** While a request is out: the card's buttons and boxes are held still. */
const slowNotes = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
function busy(panel: HTMLElement, on: boolean) {
  panel.classList.toggle('busy', on);
  panel.setAttribute('aria-busy', String(on));
  // Still no answer after a few seconds: a line under the card says it's being worked on.
  clearTimeout(slowNotes.get(panel));
  panel.querySelector('.slow-note')?.remove();
  if (on) {
    slowNotes.set(panel, setTimeout(() => {
      if (!panel.isConnected || !panel.classList.contains('busy') || released) return;
      const err = panel.querySelector('.error');
      const note = el('p', { class: 'slow-note', role: 'status' }, t('login.stillChecking'));
      if (err) err.before(note); else panel.append(note);
    }, 4000));
  }
  panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((b) => {
    if (on) { if (!b.disabled) { b.disabled = true; b.dataset.held = '1'; } }
    else if (b.dataset.held) { b.disabled = false; delete b.dataset.held; }
  });
}

/* ---- wrong answers: a short wait that grows, and a countdown when the castle says so ---- */

let misses = 0;
let waitUntil = 0;
let waitTimer: ReturnType<typeof setInterval> | undefined;
/** 4:05, 0:42: reads the same in every language. */
const clockText = (ms: number) => { const s = Math.max(1, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * After a wrong guess the screen stays still for a moment (longer after each one), which keeps an
 * honest player clear of sb-core's "slow down", and when sb-core says how long an account or PC is
 * locked for, shows the time running down. `hold` is called with true/false around the wait.
 */
function cooldown(r: Answer, hold: (on: boolean) => void, show: (text: string) => void) {
  misses++;
  const pause = r.retryAfter && r.retryAfter > 0 ? r.retryAfter * 1000 : Math.min(3000, misses < 3 ? 0 : 500 * (misses - 2));
  if (!pause) return;
  clearInterval(waitTimer);
  waitUntil = Date.now() + pause;
  hold(true);
  const tick = () => {
    const left = waitUntil - Date.now();
    // The countdown goes when it has run out; an ordinary "that was wrong" stays until they type again.
    if (left <= 0) { clearInterval(waitTimer); waitTimer = undefined; hold(false); if (r.retryAfter) show(''); return; }
    if (r.retryAfter) show(t('login.retryIn', { time: clockText(left) }));
  };
  tick();
  waitTimer = setInterval(tick, 250);
}
const waiting = () => waitUntil > Date.now();

/* ================= the PIN pad ================= */

interface Pad { el: HTMLElement; clear(): void; shake(): void; busy(on: boolean): void; readonly value: string }

function pinPad(onEnter: (pin: string) => void): Pad {
  const { min, max } = info!.pin;
  let pin = '';
  let locked = false;
  const dots = el('div', { class: 'dots', role: 'img', 'aria-label': t('login.pin.title') });
  dots.addEventListener('animationend', (e) => { if (e.target === dots) dots.classList.remove('shake'); });
  for (let i = 0; i < max; i++) dots.append(el('i', { class: i >= min ? 'optional' : '' }));
  const draw = () => {
    Array.from(dots.children).forEach((d, i) => d.classList.toggle('on', i < pin.length));
    dots.classList.toggle('ready', pin.length >= min);
    okKey.classList.toggle('ready', pin.length >= min);
  };
  const press = (k: string) => {
    if (locked || waiting()) return;
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k === 'clear') pin = '';
    else if (k === 'ok') { if (pin.length >= min) onEnter(pin); return; }
    else if (pin.length < max) pin += k;
    draw();
    if (pin.length === max) onEnter(pin);
  };
  const flash = (k: string) => {
    const b = pad.querySelector(`[data-k="${k}"]`);
    b?.classList.add('pressed');
    setTimeout(() => b?.classList.remove('pressed'), 120);
  };
  const keyBtn = (label: string | Node, k: string, cls = '', aria?: string) => {
    // Out of the Tab order: digits are typed straight in, so Tab only visits the links.
    const b = el('button', { class: `key ${cls}`, type: 'button', tabindex: '-1', 'data-k': k, ...(aria ? { 'aria-label': aria } : {}) }, label);
    b.addEventListener('mousedown', (e) => e.preventDefault()); // a click never leaves focus on a key
    b.addEventListener('click', () => press(k));
    return b;
  };
  const okKey = keyBtn(glyph('check'), 'ok', 'soft ok', t('login.continue'));
  const pad = el('div', { class: 'keypad' },
    ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => keyBtn(d, d)),
    keyBtn(glyph('backspace'), 'back', 'soft', t('login.back')), keyBtn('0', '0'), okKey);
  padKeys = (e) => {
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if ((tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && !(target as HTMLInputElement).disabled) return;
    // Enter or Space on a focused link or button does what that button says, not "submit the PIN".
    if ((e.key === 'Enter' || e.key === ' ') && tag === 'BUTTON' && !target!.classList.contains('key')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = /^\d$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'back' : e.key === 'Delete' ? 'clear' : e.key === 'Enter' ? 'ok' : null;
    if (!k) return;
    e.preventDefault();
    if (e.repeat && k !== 'back') return;
    flash(k);
    press(k);
  };
  // A PIN pasted in (Ctrl+V) types its digits.
  padPaste = (text) => { for (const c of text.replace(/\D/g, '').slice(0, max)) { if (pin.length >= max || locked) break; press(c); } };
  const wrap = el('div', { class: 'pin' }, dots, pad);
  return {
    el: wrap,
    get value() { return pin; },
    clear() { pin = ''; draw(); },
    shake() { dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake'); },
    busy(on) { locked = on; dots.classList.toggle('busy', on); wrap.classList.toggle('held', on); },
  };
}

/* ================= screens ================= */

/** Whatever is on screen gets the keyboard (the PIN pad listens for digits), and Escape goes back. */
let keys: ((e: KeyboardEvent) => void) | null = null;
let paste: ((text: string) => void) | null = null;
let escape: (() => void) | null = null;
/** A PIN pad built for the card about to be shown: its keys go live when that card does. */
let padKeys: ((e: KeyboardEvent) => void) | null = null;
let padPaste: ((text: string) => void) | null = null;

function show(panel: HTMLElement, focus?: () => HTMLElement | null | undefined, back?: () => void) {
  if (released) return;
  keys = padKeys; paste = padPaste;
  padKeys = null; padPaste = null;
  escape = back ?? null;
  const card = el('section', { class: 'gatecard frame' }, panel);
  for (const old of Array.from(gate.querySelectorAll('.gatecard:not(.out)'))) {
    // Focus left in the card going away would swallow the next screen's keys (the PIN pad's digits).
    if (old.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    old.classList.add('out');
    old.setAttribute('aria-hidden', 'true');
    old.querySelectorAll<HTMLElement>('button, input').forEach((n) => { (n as HTMLButtonElement).disabled = true; });
    setTimeout(() => old.remove(), 300);
  }
  gate.append(card);
  focusSoon(focus ?? (() => card.querySelector<HTMLElement>('[data-first], input:not([readonly])')));
}

let veilTimer: ReturnType<typeof setTimeout> | undefined;
function veil() {
  const words = el('p', {}, t('login.opening'));
  const panel = el('div', { class: 'panel veil', role: 'status' }, el('div', { class: 'big-spin' }), words);
  show(panel, () => null);
  // A full server can take a while to look an account up: say so, instead of a spinner that looks stuck.
  clearTimeout(veilTimer);
  veilTimer = setTimeout(() => { if (panel.isConnected && !panel.closest('.out') && !released) { words.textContent = t('login.openingSlow'); words.classList.add('slow'); } }, 7000);
}

function welcome() {
  current = welcome;
  const open = info!.allowRegistration;
  const begin = el('button', { class: 'btn btn-gold wide', type: 'button' }, t('login.welcome.begin'));
  const back = el('button', { class: 'btn btn-ghost wide', type: 'button' }, t('login.welcome.haveAccount'));
  begin.addEventListener('click', () => register());
  back.addEventListener('click', () => signIn());
  show(el('div', { class: 'panel' },
    header(t('login.welcome.title'), t(open ? 'login.welcome.lede' : 'login.welcome.ledeClosed'), t('login.welcome.kicker')),
    el('div', { class: 'choices' }, open ? begin : null, back),
    el('p', { class: 'fine' }, t('login.welcome.fine'))), () => (open ? begin : back));
}

/** Where "back" goes from the sign-in page: the PIN pad if this PC knows someone, else the welcome. */
const home = () => (info?.screen === 'pin' ? pinScreen() : info?.screen === 'setup' ? setup() : welcome());

function signIn(prefill: { username?: string } = {}) {
  current = () => signIn({ username: name.value });
  const name = textInput({ placeholder: t('login.signIn.namePlaceholder'), maxlength: '20' });
  name.value = prefill.username ?? '';
  const pw = passwordInput(t('login.signIn.passwordPlaceholder'));
  const err = el('div', { class: 'error', role: 'alert' });
  const go = submitButton(t('login.signIn.submit'));
  const form = el('form', { class: 'panel', novalidate: '' },
    header(t('login.signIn.title'), t('login.signIn.lede')),
    field(t('login.field.accountName'), name), field(t('login.field.password'), pw.input, pw.caps, pw.eye),
    err, go,
    el('div', { class: 'links' }, info!.allowRegistration ? link(t('login.signIn.newHere'), () => register()) : null, info!.screen === 'pin' ? link(t('login.backToPin'), pinScreen) : null));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.classList.contains('busy') || waiting()) return;
    const n = name.value.trim();
    if (!n || !pw.input.value) {
      err.textContent = t('login.signIn.fillIn');
      if (!n) mark(name, ''); else mark(pw.input, '');
      (n ? pw.input : name).focus();
      flag(form);
      return;
    }
    busy(form, true); err.textContent = '';
    const r = await ask('signin', { username: n, password: pw.input.value });
    if (r.ok || !form.isConnected) return;
    busy(form, false);
    if (!r.error) return;
    err.textContent = r.error;
    flag(form);
    if (r.field === 'username') { mark(name, ''); name.select(); }
    else if (r.field === 'password') { mark(pw.input, ''); pw.input.select(); }
    cooldown(r, (on) => { go.disabled = on; }, (text) => { err.textContent = text; });
  });
  show(form, () => (name.value ? pw.input : name), info!.screen === 'welcome' || info!.screen === 'pin' ? home : undefined);
}

interface Draft { username?: string; password?: string; again?: string; error?: string; field?: string }

/** Step one of making or finishing an account: name and password. Step two is the PIN. */
function credentials(mode: 'register' | 'setup', draft: Draft = {}) {
  const fixedName = mode === 'setup' ? info!.username : null;
  const name = textInput({ placeholder: t('login.credentials.namePlaceholder'), maxlength: '20' });
  name.value = fixedName ?? draft.username ?? '';
  if (fixedName) { name.readOnly = true; name.tabIndex = -1; }
  const pw = passwordInput(t('login.credentials.passwordPlaceholder', { count: info!.passwordMin }), draft.password);
  const pw2 = passwordInput(t('login.credentials.again'), draft.again);
  const match = el('span', { class: 'match', title: t('login.credentials.matches'), 'aria-label': t('login.credentials.matches') }, glyph('check'));
  const err = el('div', { class: 'error', role: 'alert' }, draft.error ?? '');
  const next = submitButton(t('login.continue'));
  const title = t(mode === 'register' ? 'login.credentials.registerTitle' : 'login.credentials.setupTitle');
  const lede = t(mode === 'register' ? 'login.credentials.registerLede' : fixedName ? 'login.credentials.resetLede' : 'login.credentials.setupLede');
  const draftNow = (): Draft => ({ username: name.value, password: pw.input.value, again: pw2.input.value });
  current = () => credentials(mode, draftNow());

  const nameProblem = () => (/^[A-Za-z0-9_.-]{3,20}$/.test(name.value.trim()) ? null : t('login.credentials.badName'));
  const pwProblem = () => (pw.input.value.length < info!.passwordMin ? t('login.credentials.shortPassword', { count: info!.passwordMin }) : null);
  const sameProblem = () => (pw.input.value !== pw2.input.value ? t('login.credentials.mismatch') : null);
  const drawMatch = () => match.classList.toggle('on', !!pw2.input.value && pw.input.value.length >= info!.passwordMin && pw.input.value === pw2.input.value);
  pw.input.addEventListener('input', drawMatch);
  pw2.input.addEventListener('input', drawMatch);
  // Gentle checking: a box is only judged once you've left it with something typed in.
  name.addEventListener('blur', () => { if (name.value && !name.readOnly && !released) mark(name, nameProblem()); });
  pw.input.addEventListener('blur', () => { if (pw.input.value && !released) mark(pw.input, pwProblem()); });
  pw2.input.addEventListener('blur', () => { if (pw2.input.value && pw.input.value && !released) mark(pw2.input, sameProblem()); });

  const form = el('form', { class: 'panel', novalidate: '' },
    header(title, lede, steps(1)),
    field(t('login.field.accountName'), name),
    field(t('login.field.password'), pw.input, pw.caps, pw.eye), meter(pw.input),
    field(t('login.field.confirmPassword'), pw2.input, pw2.caps, match, pw2.eye),
    err, next,
    mode === 'register' ? el('div', { class: 'links' }, link(t('login.credentials.haveAccount'), () => signIn({ username: name.value.trim() }))) : null);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = name.value.trim();
    const checks: [HTMLInputElement, () => string | null][] = [[name, nameProblem], [pw.input, pwProblem], [pw2.input, sameProblem]];
    for (const [input, check] of checks) {
      if (input.readOnly) continue;
      const problem = check();
      if (!problem) continue;
      mark(input, problem); err.textContent = '';
      input.focus(); input.select();
      flag(form);
      return;
    }
    choosePin(mode, { username: n, password: pw.input.value }, (r) => credentials(mode, { ...draftNow(), ...r }));
  });
  drawMatch();
  // Came back with a problem from sb-core (name taken, password too like the name): show it on its box.
  const focus = () => {
    const bad = draft.field === 'username' && !name.readOnly ? name : draft.field === 'password' ? pw.input : null;
    if (bad) { mark(bad, ''); return bad; }
    return name.readOnly || name.value ? (pw.input.value ? (pw2.input.value ? next : pw2.input) : pw.input) : name;
  };
  show(form, focus, mode === 'register' ? welcome : undefined);
}
const register = () => credentials('register');
const setup = () => credentials('setup');

/** Pick a PIN, then type it again. Then send everything. `back` gets sb-core's complaint, if any. */
function choosePin(action: 'register' | 'setup' | 'forgot', body: Record<string, string>, back: (r?: { error?: string; field?: string }) => void) {
  current = () => choosePin(action, body, back);
  const { min, max } = info!.pin;
  let first = '';
  const err = el('div', { class: 'error', role: 'alert' });
  const prompt = el('p', { class: 'prompt', 'aria-live': 'polite' }, t('login.pin.choose'));
  const restart = (problem: string) => {
    first = ''; pad.shake(); pad.clear();
    prompt.textContent = t('login.pin.choose'); prompt.classList.remove('second');
    err.textContent = problem;
  };
  const pad = pinPad(async (pin) => {
    if (!first) {
      first = pin; pad.clear(); err.textContent = '';
      prompt.textContent = t('login.pin.again'); prompt.classList.add('second');
      return;
    }
    if (pin !== first) return restart(t('login.pin.mismatch'));
    busy(panel, true); pad.busy(true); err.textContent = '';
    const r = await ask(action, { ...body, pin });
    if (r.ok || !panel.isConnected) return;
    busy(panel, false); pad.busy(false);
    if (!r.error) return;
    // The name or password was turned down: back to step one with everything still filled in.
    if (r.field === 'username' || r.field === 'password') return back({ error: r.error, field: r.field });
    if (r.field === 'pin') return restart(r.error);
    // Not about the PIN (slow down, no answer): keep what they typed, so OK just tries again.
    err.textContent = r.error; pad.shake();
  });
  const panel = el('div', { class: 'panel' },
    header(t(action === 'forgot' ? 'login.pin.newTitle' : 'login.pin.title'), min === max ? t('login.pin.ledeExact', { count: min }) : t('login.pin.ledeRange', { min, max }), steps(2)),
    prompt, pad.el, err,
    el('div', { class: 'links' }, link(t('login.back'), () => back())));
  show(panel, () => null, () => back());
}

function pinScreen() {
  current = pinScreen;
  const err = el('div', { class: 'error', role: 'alert' });
  const pad = pinPad(async (pin) => {
    busy(panel, true); pad.busy(true); err.textContent = '';
    const r = await ask('pin', { pin });
    if (r.ok || !panel.isConnected) return;
    busy(panel, false); pad.busy(false);
    if (!r.error) return;
    pad.shake();
    err.textContent = r.error;
    if (r.field === 'pin' || r.retryAfter) {
      pad.clear();
      cooldown(r, (on) => { pad.busy(on); }, (text) => { err.textContent = text; });
    }
  });
  const panel = el('div', { class: 'panel' },
    el('header', { class: 'head' },
      el('div', { class: 'kicker' }, t('login.pin.welcomeBack')),
      el('h1', { class: 'name' }, info!.username ?? t('login.pin.nobody')),
      ornament(),
      el('p', { class: 'lede' }, t('login.pin.lede'))),
    pad.el, err,
    el('div', { class: 'links' }, link(t('login.pin.forgot'), () => forgot()), link(t('login.pin.notYou'), () => signIn())));
  show(panel, () => null);
}

function forgot(draft: { password?: string; error?: string } = {}) {
  const pw = passwordInput(t('login.forgot.placeholder'), draft.password);
  current = () => forgot({ password: pw.input.value });
  const err = el('div', { class: 'error', role: 'alert' }, draft.error ?? '');
  const form = el('form', { class: 'panel', novalidate: '' },
    header(t('login.forgot.title'), t('login.forgot.lede'), steps(1)),
    field(t('login.field.password'), pw.input, pw.caps, pw.eye), err, submitButton(t('login.continue')),
    el('div', { class: 'links' }, link(t('login.backToPin'), pinScreen)));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!pw.input.value) { mark(pw.input, t('login.forgot.typePassword')); err.textContent = ''; flag(form); pw.input.focus(); return; }
    choosePin('forgot', { password: pw.input.value }, (r) => forgot({ password: pw.input.value, error: r?.error }));
  });
  if (draft.error) setTimeout(() => mark(pw.input, ''), 0);
  show(form, () => pw.input, pinScreen);
}

/** A wrong answer: the card shudders a little. */
function flag(node: HTMLElement) {
  const card = node.closest('.gatecard') as HTMLElement | null;
  if (!card) return;
  card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
  const done = (e: AnimationEvent) => { if (e.target === card) { card.classList.remove('shake'); card.removeEventListener('animationend', done); } };
  card.addEventListener('animationend', done);
}

/** The language picker in the corner: only when the server lets players pick. */
function languagePicker(): HTMLElement | null {
  const st = languageState();
  if (!st.choose || st.available.length < 2) return null;
  const select = el('select', { class: 'lang-select', title: t('login.language'), 'aria-label': t('login.language') }) as HTMLSelectElement;
  for (const l of st.available) {
    const o = el('option', { value: l.code }, l.native) as HTMLOptionElement;
    if (l.code === language()) o.selected = true;
    select.append(o);
  }
  select.addEventListener('change', () => chooseLanguage(select.value));
  return el('label', { class: 'lang' }, el('span', { class: 'globe', 'aria-hidden': 'true' }, glyph('globe')), select);
}

function renderFoot() {
  const leave = el('button', { class: 'link quiet', type: 'button' }, t('login.leave'));
  leave.addEventListener('click', () => send('quit'));
  foot.replaceChildren(
    el('div', {}, info ? el('span', { class: 'chip sb-ribbon' }, t('login.session', { session: info.sessionId })) : null,
      info?.spellboxId ? el('span', { class: 'chip sb-ribbon dim' }, info.spellboxId) : null),
    el('div', { class: 'foot-right' }, languagePicker(), leave));
}

/** The screen showing now, so a new language can draw it again (with what was typed kept). */
let current: (() => void) | null = null;
onLanguage(() => {
  renderFoot();
  // Not mid-request: the card waiting on sb-core keeps its words until the answer is in.
  if (released || inflight) return;
  if (current) current(); else if (gate.querySelector('.veil')) veil();
});

/* ================= wiring ================= */

on('login', (p: LoginPayload) => {
  if (released) return;
  const same = info && info.screen === p.screen && current;
  info = p;
  renderFoot();
  // The same screen pushed again (a language change on the server, a reconnect): leave what's typed alone.
  if (same && !gate.querySelector('.veil')) return;
  if (p.screen === 'pin') pinScreen();
  else if (p.screen === 'setup') setup();
  else welcome();
});

on('unlocked', () => {
  if (released) return;
  released = true;
  keys = null; paste = null; escape = null;
  clearTimeout(focusTimer); clearInterval(waitTimer);
  // Signed in: nothing on this page may keep the keyboard once the game is handed back.
  (document.activeElement as HTMLElement | null)?.blur?.();
  gate.querySelectorAll('input, button, select').forEach((n) => { (n as HTMLInputElement).disabled = true; });
  foot.querySelectorAll('button, select').forEach((n) => { (n as HTMLButtonElement).disabled = true; });
  document.body.classList.add('opening');
  const card = gate.querySelector('.gatecard:last-child');
  card?.classList.add('out');
  gate.append(el('div', { class: 'opened', role: 'status' }, el('p', {}, info?.username ? t('login.welcomeName', { name: info.username }) : t('login.welcomePlain')), el('small', {}, t('login.gatesOpen'))));
  setTimeout(() => { motes.stop(); send('finished'); }, 1900);
});

addEventListener('keydown', (e) => {
  if (released) { e.preventDefault(); return; }
  if (e.key === 'Escape') {
    // Nothing the game would do with Escape should leak out; on a sub-screen it goes back a step.
    e.preventDefault();
    if (escape && !document.querySelector('.gatecard:last-child .busy, .gatecard:last-child [aria-busy="true"]')) escape();
    return;
  }
  keys?.(e);
});
addEventListener('paste', (e) => {
  if (!paste || (e.target as HTMLElement)?.tagName === 'INPUT') return;
  const text = e.clipboardData?.getData('text') ?? '';
  if (text) { e.preventDefault(); paste(text); }
});

veil();
renderFoot();
send('ready');

/* Opened straight in a browser (no game): show the screens with sample data. */
if (!('callEvent' in window)) {
  const demo = new URLSearchParams(location.search);
  const screen = (demo.get('screen') ?? 'welcome') as string;
  const sample: LoginPayload = { screen: 'welcome', username: 'ada', spellboxId: 'SB-7KQ2MX', sessionId: 3, pin: { min: 4, max: 6 }, passwordMin: 8, allowRegistration: true };
  setTimeout(() => {
    window.dispatchEvent(new CustomEvent('login', { detail: { ...sample, screen: screen === 'pin' || screen === 'forgot' ? 'pin' : screen === 'setup' ? 'setup' : 'welcome', spellboxId: screen === 'welcome' || screen === 'register' || screen === 'signin' ? null : sample.spellboxId } }));
    if (screen === 'register') register();
    if (screen === 'signin') signIn();
    if (screen === 'forgot') forgot();
    if (screen === 'choosepin') { info = { ...sample }; choosePin('register', {}, () => register()); }
    if (screen === 'opening') window.dispatchEvent(new CustomEvent('unlocked', { detail: {} }));
    if (demo.get('error')) setTimeout(() => { const e = gate.querySelector('.gatecard:last-child .error'); if (e) e.textContent = demo.get('error'); }, 400);
    if (demo.get('fill')) setTimeout(() => {
      gate.querySelectorAll<HTMLInputElement>('.gatecard:last-child input').forEach((i, n) => { if (!i.readOnly) i.value = n === 0 ? 'ada_pennyfeather' : 'Lumos-Maxima-7'; i.dispatchEvent(new Event('input')); });
      gate.querySelectorAll('.gatecard:last-child .dots i').forEach((d, n) => { if (n < 3) d.classList.add('on'); });
    }, 400);
  }, Number(demo.get('delay') ?? 600));
}
