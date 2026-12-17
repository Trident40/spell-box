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
/** Whatever is on screen gets the keyboard (the PIN pad listens for digits). */
let keys: ((e: KeyboardEvent) => void) | null = null;
let waiting: ((r: AuthResult) => void) | null = null;

/* ================= the backdrop: night sky, the sigil, the castle ================= */

/** Same sky every time: a tiny seeded random. */
function rng(seed: number) {
  return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
}

function sky(): SVGElement {
  const r = rng(7);
  let stars = '';
  for (let i = 0; i < 220; i++) {
    const x = r() * 1600, y = r() * 640, s = r() < .08 ? 1.6 : r() * .9 + .3;
    const tw = r() < .25 ? ` class="tw" style="animation-delay:${(r() * 6).toFixed(2)}s"` : '';
    stars += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${s.toFixed(2)}"${tw}/>`;
  }
  return svg(`<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" class="stars"><g fill="#f6e7b8">${stars}</g></svg>`);
}

const WORDS = ['CLAVIS', 'PORTA', 'CUSTOS', 'FIDES', 'ARCANUM', 'SIGILLUM', 'LUMEN', 'VIGIL'];

function sigil(): SVGElement {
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
  return svg(`
    <svg viewBox="0 0 1000 1000" class="sigil">
      <defs>
        <path id="ringText" d="M ${c} ${c} m -410 0 a 410 410 0 1 1 820 0 a 410 410 0 1 1 -820 0"/>
        <radialGradient id="sigilGlow"><stop offset="0" stop-color="#f4dc8a" stop-opacity=".22"/><stop offset=".6" stop-color="#d4af37" stop-opacity=".05"/><stop offset="1" stop-color="#d4af37" stop-opacity="0"/></radialGradient>
      </defs>
      <circle cx="${c}" cy="${c}" r="500" fill="url(#sigilGlow)" class="halo"/>
      <g class="ring r1" stroke="#d4af37">${ticks}<circle cx="${c}" cy="${c}" r="474" fill="none" stroke-width="1"/></g>
      <g class="ring r2"><circle cx="${c}" cy="${c}" r="432" fill="none" stroke="#d4af37" stroke-width="1"/><circle cx="${c}" cy="${c}" r="388" fill="none" stroke="#d4af37" stroke-width="1"/>
        <text font-family="Cinzel, serif" font-size="25" fill="#d4af37"><textPath href="#ringText" textLength="${(2 * Math.PI * 410 - 30).toFixed(0)}" lengthAdjust="spacing">${words}</textPath></text></g>
      <g class="ring r3" fill="#d4af37"><circle cx="${c}" cy="${c}" r="360" fill="none" stroke="#d4af37" stroke-width="1" stroke-dasharray="2 10"/>${gems}</g>
      <g class="ring r4" fill="none" stroke="#d4af37" stroke-width="1.2"><path d="${star}"/><circle cx="${c}" cy="${c}" r="300"/><circle cx="${c}" cy="${c}" r="292" stroke-dasharray="1 5"/></g>
    </svg>`);
}

function castle(): SVGElement {
  // [x, width, height, roof] for each tower, from left to right. Roof 0 is battlements.
  const towers: [number, number, number, number][] = [
    [40, 70, 120, 70], [150, 46, 170, 90], [210, 120, 90, 0], [330, 54, 210, 120], [392, 150, 120, 0], [430, 40, 250, 140],
    [560, 64, 190, 100], [640, 180, 140, 0], [700, 48, 300, 170], [760, 70, 230, 110], [850, 120, 160, 0], [980, 52, 260, 150],
    [1040, 160, 110, 0], [1110, 44, 200, 120], [1200, 80, 150, 80], [1300, 140, 90, 0], [1350, 50, 180, 100], [1460, 90, 120, 60],
  ];
  const base = 300;
  const r = rng(11);
  let body = '', lights = '';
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
        lights += `<rect x="${wx.toFixed(1)}" y="${wy}" width="5" height="9" rx="2.5" style="animation-delay:${(r() * 8).toFixed(2)}s;animation-duration:${(3 + r() * 5).toFixed(2)}s"/>`;
      }
    }
  }
  return svg(`
    <svg viewBox="0 0 1600 300" preserveAspectRatio="xMidYMax slice" class="castle">
      <defs><linearGradient id="mist" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b0e22" stop-opacity="0"/><stop offset="1" stop-color="#05060d"/></linearGradient></defs>
      <path d="M0 260 Q 200 230 420 250 T 900 240 T 1600 255 V300 H0 Z" fill="#070914"/>
      <g fill="#04050c">${body}</g>
      <g class="lights" fill="#f4c55e">${lights}</g>
      <rect x="0" y="180" width="1600" height="120" fill="url(#mist)"/>
    </svg>`);
}

$('#sky').append(sky());
$('#scene').append(sigil(), castle());
motes.start();

/* ================= shared pieces ================= */

function header(title: string, lede?: string, kicker?: string) {
  return el('header', { class: 'head' },
    kicker ? el('div', { class: 'kicker' }, kicker) : null,
    el('h1', {}, title),
    ornament(),
    lede ? el('p', { class: 'lede' }, lede) : null);
}

function field(label: string, input: HTMLInputElement, extra?: Node | null) {
  return el('label', { class: 'field' }, el('span', {}, label), el('div', { class: 'control' }, input, extra ?? null));
}

function textInput(attrs: Record<string, string>) {
  const i = el('input', { class: 'input', spellcheck: 'false', autocomplete: 'off', ...attrs }) as HTMLInputElement;
  return i;
}

/** Password box with a show/hide eye and a Caps Lock warning. */
function passwordInput(placeholder: string) {
  const input = textInput({ type: 'password', placeholder, maxlength: '128' });
  const eye = el('button', { class: 'eye', type: 'button', tabindex: '-1', title: t('login.showPassword') }, '◉');
  eye.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.classList.toggle('on', show);
    input.focus();
  });
  const caps = el('div', { class: 'caps', hidden: '' }, t('login.capsLock'));
  const check = (e: KeyboardEvent) => { caps.hidden = !e.getModifierState?.('CapsLock'); };
  input.addEventListener('keydown', check);
  input.addEventListener('keyup', check);
  return { input, eye, caps };
}

/** How hard a password is to guess, in plain words. */
function strength(pw: string): [number, string] {
  if (!pw) return [0, ''];
  let score = Math.min(3, Math.floor(pw.length / 5));
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const level = score <= 2 ? 1 : score <= 4 ? 2 : 3;
  return [level, level ? t(`login.strength.${level}`) : ''];
}

function meter(input: HTMLInputElement) {
  const bar = el('div', { class: 'meter' }, el('i'), el('i'), el('i'), el('b'));
  input.addEventListener('input', () => {
    const [level, word] = strength(input.value);
    bar.dataset.level = String(level);
    bar.querySelector('b')!.textContent = word;
  });
  return bar;
}

function spinner() { return el('span', { class: 'spin', 'aria-hidden': 'true' }); }

function submitButton(label: string) {
  const b = el('button', { class: 'btn btn-gold wide', type: 'submit' }, el('span', { class: 'label' }, label), spinner());
  return b as HTMLButtonElement;
}

function link(label: string, fn: () => void) {
  const a = el('button', { class: 'link', type: 'button' }, label);
  a.addEventListener('click', fn);
  return a;
}

/** Sends one request to sb-core and waits for its answer. */
function ask(action: string, body: Record<string, string>): Promise<AuthResult> {
  return new Promise((resolve) => {
    waiting = resolve;
    send('auth', { action, ...body });
  });
}
on('authResult', (r: AuthResult) => { const w = waiting; waiting = null; w?.(r); });

function busy(form: HTMLElement, on: boolean) {
  form.classList.toggle('busy', on);
  form.querySelectorAll('button, input').forEach((b) => { (b as HTMLButtonElement).disabled = on; });
}

/* ================= the PIN pad ================= */

interface Pad { el: HTMLElement; clear(): void; shake(): void; busy(on: boolean): void }

function pinPad(onEnter: (pin: string) => void): Pad {
  const { min, max } = info!.pin;
  let pin = '';
  let locked = false;
  const dots = el('div', { class: 'dots', role: 'status', 'aria-label': 'PIN' });
  for (let i = 0; i < max; i++) dots.append(el('i', { class: i >= min ? 'optional' : '' }));
  const draw = () => Array.from(dots.children).forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const press = (k: string) => {
    if (locked) return;
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k === 'ok') { if (pin.length >= min) onEnter(pin); return; }
    else if (pin.length < max) pin += k;
    draw();
    if (pin.length === max) onEnter(pin);
  };
  const keyBtn = (label: string | Node, k: string, cls = '') => {
    const b = el('button', { class: `key ${cls}`, type: 'button', 'data-k': k }, label);
    b.addEventListener('click', () => { press(k); b.blur(); });
    return b;
  };
  const pad = el('div', { class: 'keypad' },
    ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => keyBtn(d, d)),
    keyBtn(glyph('backspace'), 'back', 'soft'), keyBtn('0', '0'), keyBtn(glyph('check'), 'ok', 'soft ok'));
  keys = (e) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    const k = /^\d$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'back' : e.key === 'Enter' ? 'ok' : null;
    if (!k) return;
    e.preventDefault();
    const b = pad.querySelector(`[data-k="${k}"]`);
    b?.classList.add('pressed');
    setTimeout(() => b?.classList.remove('pressed'), 120);
    press(k);
  };
  return {
    el: el('div', { class: 'pin' }, dots, pad),
    clear() { pin = ''; draw(); },
    shake() { dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake'); },
    busy(on) { locked = on; dots.classList.toggle('busy', on); },
  };
}

/* ================= screens ================= */

function show(panel: HTMLElement) {
  keys = null;
  const card = el('section', { class: 'gatecard frame' }, panel);
  for (const old of Array.from(gate.querySelectorAll('.gatecard:not(.out)'))) {
    old.classList.add('out');
    setTimeout(() => old.remove(), 260);
  }
  gate.append(card);
  setTimeout(() => (card.querySelector('[autofocus], input:not([readonly])') as HTMLElement | null)?.focus(), 40);
}

function veil() {
  show(el('div', { class: 'panel veil' }, el('div', { class: 'big-spin' }), el('p', {}, t('login.opening'))));
}

function welcome() {
  current = welcome;
  const begin = el('button', { class: 'btn btn-gold wide', type: 'button' }, t('login.welcome.begin'));
  const back = el('button', { class: 'btn btn-ghost wide', type: 'button' }, t('login.welcome.haveAccount'));
  begin.addEventListener('click', () => register());
  back.addEventListener('click', () => signIn());
  const open = info!.allowRegistration;
  show(el('div', { class: 'panel' },
    header(t('login.welcome.title'), t(open ? 'login.welcome.lede' : 'login.welcome.ledeClosed'), t('login.welcome.kicker')),
    el('div', { class: 'choices' }, open ? begin : null, back),
    el('p', { class: 'fine' }, t('login.welcome.fine'))));
  (open ? begin : back).focus();
}

function signIn() {
  current = signIn;
  const name = textInput({ placeholder: t('login.signIn.namePlaceholder'), maxlength: '20', autofocus: '' });
  const pw = passwordInput(t('login.signIn.passwordPlaceholder'));
  const err = el('div', { class: 'error', role: 'alert' });
  const go = submitButton(t('login.signIn.submit'));
  const form = el('form', { class: 'panel', novalidate: '' },
    header(t('login.signIn.title'), t('login.signIn.lede')),
    field(t('login.field.accountName'), name), field(t('login.field.password'), pw.input, pw.eye), pw.caps,
    err, go,
    el('div', { class: 'links' }, info!.allowRegistration ? link(t('login.signIn.newHere'), register) : null, info!.screen === 'pin' ? link(t('login.backToPin'), pinScreen) : null));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!name.value.trim() || !pw.input.value) { err.textContent = t('login.signIn.fillIn'); return; }
    busy(form, true); err.textContent = '';
    const r = await ask('signin', { username: name.value.trim(), password: pw.input.value });
    busy(form, false);
    if (!r.ok) { err.textContent = r.error ?? t('login.didNotWork'); pw.input.select(); flag(form); }
  });
  show(form);
}

/** Step one of making or finishing an account: name and password. Step two is the PIN. */
function credentials(mode: 'register' | 'setup') {
  current = () => credentials(mode);
  const fixedName = mode === 'setup' ? info!.username : null;
  const name = textInput({ placeholder: t('login.credentials.namePlaceholder'), maxlength: '20', autofocus: '' });
  if (fixedName) { name.value = fixedName; name.readOnly = true; }
  const pw = passwordInput(t('login.credentials.passwordPlaceholder', { count: info!.passwordMin }));
  const pw2 = passwordInput(t('login.credentials.again'));
  const err = el('div', { class: 'error', role: 'alert' });
  const next = submitButton(t('login.continue'));
  const title = t(mode === 'register' ? 'login.credentials.registerTitle' : 'login.credentials.setupTitle');
  const lede = t(mode === 'register' ? 'login.credentials.registerLede' : fixedName ? 'login.credentials.resetLede' : 'login.credentials.setupLede');
  const form = el('form', { class: 'panel', novalidate: '' },
    header(title, lede, t('login.step1')),
    field(t('login.field.accountName'), name), field(t('login.field.password'), pw.input, pw.eye), meter(pw.input), field(t('login.field.confirmPassword'), pw2.input, pw2.eye), pw.caps,
    err, next,
    mode === 'register' ? el('div', { class: 'links' }, link(t('login.credentials.haveAccount'), signIn)) : null);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = name.value.trim();
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(n)) { err.textContent = t('login.credentials.badName'); name.focus(); return; }
    if (pw.input.value.length < info!.passwordMin) { err.textContent = t('login.credentials.shortPassword', { count: info!.passwordMin }); pw.input.focus(); return; }
    if (pw.input.value !== pw2.input.value) { err.textContent = t('login.credentials.mismatch'); pw2.input.select(); return; }
    choosePin(mode, { username: n, password: pw.input.value }, () => credentials(mode));
  });
  show(form);
}
const register = () => credentials('register');
const setup = () => credentials('setup');

/** Pick a PIN, then type it again. Then send everything. */
function choosePin(action: 'register' | 'setup' | 'forgot', body: Record<string, string>, back: () => void) {
  current = () => choosePin(action, body, back);
  const { min, max } = info!.pin;
  let first = '';
  const err = el('div', { class: 'error', role: 'alert' });
  const prompt = el('p', { class: 'prompt' }, t('login.pin.choose'));
  const pad = pinPad(async (pin) => {
    if (!first) {
      first = pin; pad.clear(); prompt.textContent = t('login.pin.again'); err.textContent = '';
      return;
    }
    if (pin !== first) {
      first = ''; pad.shake(); pad.clear(); prompt.textContent = t('login.pin.choose'); err.textContent = t('login.pin.mismatch');
      return;
    }
    pad.busy(true); err.textContent = '';
    const r = await ask(action, { ...body, pin });
    pad.busy(false);
    if (r.ok) return;
    if (r.field === 'username' || r.field === 'password') { back(); setTimeout(() => { const e = gate.querySelector('.gatecard:last-child .error'); if (e) e.textContent = r.error ?? ''; }, 60); return; }
    first = ''; pad.shake(); pad.clear(); prompt.textContent = t('login.pin.choose'); err.textContent = r.error ?? t('login.didNotWork');
  });
  show(el('div', { class: 'panel' },
    header(t(action === 'forgot' ? 'login.pin.newTitle' : 'login.pin.title'), min === max ? t('login.pin.ledeExact', { count: min }) : t('login.pin.ledeRange', { min, max }), t('login.step2')),
    prompt, pad.el, err,
    el('div', { class: 'links' }, link(t('login.back'), back))));
}

function pinScreen() {
  current = pinScreen;
  const err = el('div', { class: 'error', role: 'alert' });
  const pad = pinPad(async (pin) => {
    pad.busy(true); err.textContent = '';
    const r = await ask('pin', { pin });
    pad.busy(false);
    if (r.ok) return;
    pad.shake(); pad.clear(); err.textContent = r.error ?? t('login.pin.wrong');
  });
  show(el('div', { class: 'panel' },
    el('header', { class: 'head' },
      el('div', { class: 'kicker' }, t('login.pin.welcomeBack')),
      el('h1', { class: 'name' }, info!.username ?? t('login.pin.nobody')),
      ornament(),
      el('p', { class: 'lede' }, t('login.pin.lede'))),
    pad.el, err,
    el('div', { class: 'links' }, link(t('login.pin.forgot'), forgot), link(t('login.pin.notYou'), signIn))));
}

function forgot() {
  current = forgot;
  const pw = passwordInput(t('login.forgot.placeholder'));
  pw.input.setAttribute('autofocus', '');
  const err = el('div', { class: 'error', role: 'alert' });
  const form = el('form', { class: 'panel', novalidate: '' },
    header(t('login.forgot.title'), t('login.forgot.lede'), t('login.step1')),
    field(t('login.field.password'), pw.input, pw.eye), pw.caps, err, submitButton(t('login.continue')),
    el('div', { class: 'links' }, link(t('login.backToPin'), pinScreen)));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!pw.input.value) { err.textContent = t('login.forgot.typePassword'); return; }
    choosePin('forgot', { password: pw.input.value }, forgot);
  });
  show(form);
}

/** A wrong answer: the card shudders a little. */
function flag(node: HTMLElement) {
  const card = node.closest('.gatecard');
  card?.classList.remove('shake'); void (card as HTMLElement | null)?.offsetWidth; card?.classList.add('shake');
}

/** The language picker in the corner: only when the server lets players pick. */
function languagePicker(): HTMLElement | null {
  const st = languageState();
  if (!st.choose || st.available.length < 2) return null;
  const select = el('select', { class: 'lang-select', title: t('login.language') }) as HTMLSelectElement;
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

/** The screen showing now, so a new language can draw it again. */
let current: (() => void) | null = null;
onLanguage(() => {
  renderFoot();
  if (document.body.classList.contains('opening')) return;
  if (current) current(); else if (gate.querySelector('.veil')) veil();
});

/* ================= wiring ================= */

on('login', (p: LoginPayload) => {
  info = p;
  document.body.classList.remove('opening');
  renderFoot();
  if (p.screen === 'pin') pinScreen();
  else if (p.screen === 'setup') setup();
  else welcome();
});

on('unlocked', () => {
  keys = null;
  // Signed in: nothing on this page may keep the keyboard once the game is handed back.
  (document.activeElement as HTMLElement | null)?.blur?.();
  gate.querySelectorAll('input, button').forEach((n) => { (n as HTMLInputElement | HTMLButtonElement).disabled = true; });
  document.body.classList.add('opening');
  const card = gate.querySelector('.gatecard:last-child');
  card?.classList.add('out');
  gate.append(el('div', { class: 'opened' }, el('p', {}, info?.username ? t('login.welcomeName', { name: info.username }) : t('login.welcomePlain')), el('small', {}, t('login.gatesOpen'))));
  setTimeout(() => { motes.stop(); send('finished'); }, 1900);
});

addEventListener('keydown', (e) => keys?.(e));
// Nothing the game would do with Escape or Tab-to-nowhere should leak out.
addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); });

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
    if (screen === 'choosepin') { info = { ...sample }; choosePin('register', {}, register); }
    if (screen === 'opening') window.dispatchEvent(new CustomEvent('unlocked', { detail: {} }));
    if (demo.get('error')) setTimeout(() => { const e = gate.querySelector('.gatecard:last-child .error'); if (e) e.textContent = demo.get('error'); }, 400);
    if (demo.get('fill')) setTimeout(() => {
      gate.querySelectorAll<HTMLInputElement>('.gatecard:last-child input').forEach((i, n) => { if (!i.readOnly) i.value = n === 0 ? 'ada_pennyfeather' : 'Lumos-Maxima-7'; i.dispatchEvent(new Event('input')); });
      gate.querySelectorAll('.gatecard:last-child .dots i').forEach((d, n) => { if (n < 3) d.classList.add('on'); });
    }, 400);
  }, Number(demo.get('delay') ?? 600));
}
