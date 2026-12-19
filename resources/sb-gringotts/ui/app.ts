/* sb-gringotts: the bank counter.
   The client script sends 'open' with the view, 'balance' whenever coin moves while the counter is
   open, 'answer' with the server's reply to whatever the player asked, and 'close'. The page sends
   deposit, withdraw, quote, transfer, statement and close. Every rule (fees, limits, who has a
   vault) lives on the server; this page only shows it and asks. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { coins, formatCoins, parseCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

interface Line { at: string; delta: number; balance: number; reason: string }
interface Payee { id: string; name: string }
interface View {
  tab: string;
  me: { citizenId: string; name: string };
  purse: number;
  vault: number;
  fee: number;
  maxTransfer: number;
  payees: Payee[];
  lines: Line[];
}
interface Slip { to: string; name: string; amount: number; fee: number; total: number; after: number; note: string }
interface Answer { action: string; ok: boolean; message?: string; reason?: string; key?: string; lines?: Line[]; to?: string; name?: string; amount?: number; fee?: number; total?: number; after?: number }

const root = $('#bank');
let v: View | null = null;
let tab = 'counter';
let mode: 'deposit' | 'withdraw' = 'deposit';
/** What the player has typed, kept across redraws. */
const typed = { counter: '', to: '', amount: '', note: '' };
let slip: Slip | null = null;
let busy = false;
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
let moreAsked = false;
/** A line just arrived: the statement shows it with a glow. */
let fresh = false;

const short = (k: number) => formatCoins(k, 'short', language());
const long = (k: number) => formatCoins(k, 'long', language());
const TABS: { id: string; icon: string; key: string }[] = [
  { id: 'counter', icon: 'coins', key: 'gringotts.ui.tab.counter' },
  { id: 'send', icon: 'mail', key: 'gringotts.ui.tab.send' },
  { id: 'statement', icon: 'scroll', key: 'gringotts.ui.tab.statement' },
];

/** Knuts from what was typed, or null when it isn't a positive amount. */
const amountOf = (text: string): number | null => {
  const k = text.trim() ? parseCoins(text) : null;
  return k === null || !(k > 0) ? null : Math.floor(k);
};

/* ---------------- small pieces ---------------- */

const button = (text: Kid, cls: string, fn: () => void, disabled = false): HTMLButtonElement => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, text);
  if (disabled || busy) b.disabled = true;
  b.onclick = (e) => { e.stopPropagation(); fn(); };
  return b;
};
const field = (label: string, input: HTMLElement, ...after: Kid[]) => el('label', { class: 'field' }, el('span', {}, label), input, ...after);
const textBox = (value: string, attrs: Record<string, string>, onInput: (value: string) => void, onEnter?: () => void) => {
  const box = el('input', { class: 'input', type: 'text', spellcheck: 'false', autocomplete: 'off', ...attrs });
  box.value = value;
  box.oninput = () => onInput(box.value);
  if (onEnter) box.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } };
  return box;
};
/** The line under an amount box that says what was understood ("5 Galleons, 3 Sickles"). */
const reading = () => el('div', { class: 'reading' });
const showReading = (box: HTMLElement, text: string, over = false) => {
  const k = amountOf(text);
  box.textContent = !text.trim() ? '' : k === null ? t('gringotts.amountFormat') : long(k);
  box.className = `reading${!text.trim() ? '' : k === null || over ? ' bad' : ' good'}`;
};

function act(event: string, payload: Record<string, unknown> = {}) {
  if (busy) return;
  busy = true;
  send(event, payload);
  render();
}

function say(text: string, kind: 'ok' | 'err') {
  note = { text, kind };
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(() => { note = null; root.querySelector('.note')?.classList.remove('on'); }, 5000);
  const n = root.querySelector('.note');
  if (n) { n.textContent = text; n.className = `note on ${kind}`; }
}

/* ---------------- the counter: deposit and withdraw ---------------- */

function counterTab(view: View): HTMLElement {
  const from = mode === 'deposit' ? view.purse : view.vault;
  const seg = (m: 'deposit' | 'withdraw', icon: string) => {
    const b = el('button', { class: `seg${mode === m ? ' on' : ''}`, type: 'button' }, glyph(icon), el('span', {}, t(`gringotts.ui.${m}`)));
    b.onclick = () => { if (mode !== m) { mode = m; render(); root.querySelector<HTMLInputElement>('.amount-box')?.focus(); } };
    return b;
  };
  const line = reading();
  const go = el('button', { class: 'btn btn-gold wide', type: 'button' });
  const refresh = () => {
    const k = amountOf(typed.counter);
    const over = k !== null && k > from;
    showReading(line, typed.counter, over);
    go.disabled = busy || k === null || over;
    go.textContent = over ? t('gringotts.ui.notEnough')
      : k === null ? t(`gringotts.ui.${mode}`)
      : t(mode === 'deposit' ? 'gringotts.ui.doDeposit' : 'gringotts.ui.doWithdraw', { amount: short(k) });
  };
  const submit = () => {
    const k = amountOf(typed.counter);
    if (k === null) return say(t('gringotts.amountFormat'), 'err');
    if (k > from) return say(t('gringotts.ui.notEnough'), 'err');
    act(mode, { amount: k });
  };
  go.onclick = submit;
  const box = textBox(typed.counter, { class: 'input big amount-box', placeholder: t('gringotts.ui.amountPlaceholder') }, (s) => { typed.counter = s; refresh(); }, submit);
  const chip = (label: string, k: number) => {
    const b = el('button', { class: 'chip', type: 'button' }, label);
    if (k <= 0 || k > from) b.disabled = true;
    b.onclick = () => { typed.counter = short(k); box.value = typed.counter; refresh(); box.focus(); };
    return b;
  };
  refresh();
  return el('div', { class: 'pane' },
    el('div', { class: 'segs' }, seg('deposit', 'satchel'), seg('withdraw', 'lock')),
    el('p', { class: 'hint' }, t(mode === 'deposit' ? 'gringotts.ui.depositHint' : 'gringotts.ui.withdrawHint'),
      ' ', el('b', {}, short(from))),
    field(t('gringotts.ui.amount'), box, line),
    el('div', { class: 'chips' }, ...[1, 10, 50, 100].map((g) => chip(short(coins(g)), coins(g))), chip(t('gringotts.ui.all'), from)),
    go,
  );
}

/* ---------------- transfers ---------------- */

function sendTab(view: View): HTMLElement {
  if (slip) return slipPane(view, slip);
  const amountLine = reading();
  const feeLine = el('div', { class: 'feeline' });
  const go = el('button', { class: 'btn btn-gold wide', type: 'button' }, t('gringotts.ui.review'));
  const fee = (k: number) => (view.fee > 0 ? Math.max(1, Math.round(k * view.fee)) : 0);
  const refresh = () => {
    const k = amountOf(typed.amount);
    const over = k !== null && (k + fee(k) > view.vault || (view.maxTransfer > 0 && k > view.maxTransfer));
    showReading(amountLine, typed.amount, over);
    feeLine.textContent = k !== null && view.fee > 0 ? t('gringotts.ui.withFee', { fee: short(fee(k)), total: short(k + fee(k)) }) : '';
    go.disabled = busy || k === null || over || typed.to.trim().length < 3;
  };
  const review = () => {
    const k = amountOf(typed.amount);
    if (!typed.to.trim()) return say(t('gringotts.ui.whoTo'), 'err');
    if (k === null) return say(t('gringotts.amountFormat'), 'err');
    act('quote', { to: typed.to.trim().toUpperCase(), amount: k });
  };
  go.onclick = review;
  const to = textBox(typed.to, { class: 'input mono', placeholder: 'AB12CD34', maxlength: '32' }, (s) => { typed.to = s; refresh(); }, review);
  const amount = textBox(typed.amount, { class: 'input', placeholder: t('gringotts.ui.amountPlaceholder') }, (s) => { typed.amount = s; refresh(); }, review);
  const memo = textBox(typed.note, { class: 'input', placeholder: t('gringotts.ui.notePlaceholder'), maxlength: '60' }, (s) => { typed.note = s; }, review);
  const recent = view.payees.length ? el('div', { class: 'payees' },
    el('span', { class: 'label' }, t('gringotts.ui.recent')),
    ...view.payees.map((p) => {
      const b = el('button', { class: `payee${typed.to.trim().toUpperCase() === p.id ? ' on' : ''}`, type: 'button', title: p.id }, glyph('user'), el('span', {}, p.name));
      b.onclick = () => { typed.to = p.id; render(); root.querySelector<HTMLInputElement>('.amount-send')?.focus(); };
      return b;
    })) : null;
  amount.classList.add('amount-send');
  refresh();
  return el('div', { class: 'pane' },
    recent,
    el('div', { class: 'row2' },
      field(t('gringotts.ui.to'), to, el('div', { class: 'reading' }, t('gringotts.ui.toHint'))),
      field(t('gringotts.ui.amount'), amount, amountLine, feeLine)),
    field(t('gringotts.ui.note'), memo),
    go,
  );
}

/** The confirmation: a parchment slip with everything that is about to happen. */
function slipPane(view: View, s: Slip): HTMLElement {
  const row = (label: string, value: Kid, cls = '') => el('div', { class: `srow ${cls}` }, el('span', {}, label), el('b', {}, value));
  const back = () => { slip = null; render(); };
  return el('div', { class: 'slipwrap' },
    el('div', { class: 'slip' },
      el('p', { class: 'kicker' }, t('gringotts.ui.slip')),
      el('h3', {}, s.name),
      el('p', { class: 'mono sid' }, s.to),
      row(t('gringotts.ui.slipAmount'), long(s.amount)),
      s.fee ? row(t('gringotts.ui.slipFee'), short(s.fee)) : null,
      row(t('gringotts.ui.slipTotal'), short(s.total), 'total'),
      row(t('gringotts.ui.slipAfter'), short(Math.max(0, view.vault - s.total))),
      s.note ? el('p', { class: 'memo' }, `“${s.note}”`) : null,
      el('div', { class: 'wax' }, glyph('seal', '', true))),
    el('div', { class: 'slipacts' },
      button(el('span', {}, glyph('mail'), ' ', t('gringotts.ui.confirm')), 'btn-gold wide', () => act('transfer', { to: s.to, amount: s.amount, note: s.note }), s.total > view.vault),
      button(t('gringotts.ui.change'), 'btn-ghost wide', back)),
  );
}

/* ---------------- the statement ---------------- */

const when = (iso: string) => {
  const d = new Date(iso.includes('T') || iso.endsWith('Z') ? iso : `${iso.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  try { return new Intl.DateTimeFormat(language(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d); } catch { return iso.slice(0, 16); }
};

function statementTab(view: View): HTMLElement {
  if (!view.lines.length) return el('div', { class: 'empty' }, glyph('scroll', '', true), el('p', {}, t('gringotts.statement.empty')));
  const rows = view.lines.map((l, i) => el('div', { class: `lline ${l.delta >= 0 ? 'pos' : 'neg'}${i === 0 && fresh ? ' fresh' : ''}` },
    el('span', { class: 'lic' }, glyph(l.delta >= 0 ? 'plus' : 'minus')),
    el('span', { class: 'lwhen' }, when(l.at)),
    el('span', { class: 'lwhat', title: l.reason }, l.reason),
    el('span', { class: 'lsum' }, `${l.delta >= 0 ? '+' : '−'}${short(Math.abs(l.delta))}`),
    el('span', { class: 'lbal' }, short(l.balance))));
  fresh = false;
  return el('div', { class: 'ledger' },
    el('div', { class: 'lline head' }, el('span', {}), el('span', {}, t('gringotts.ui.when')), el('span', {}, t('gringotts.ui.details')), el('span', { class: 'lsum' }, t('gringotts.ui.slipAmount')), el('span', { class: 'lbal' }, t('gringotts.ui.balance'))),
    ...rows,
    !moreAsked && view.lines.length >= 30 ? el('div', { class: 'more' }, button(t('gringotts.ui.more'), 'btn-ghost small', () => { moreAsked = true; act('statement'); })) : null);
}

/* ---------------- the whole page ---------------- */

/** The two balances on the left, kept by reference so live updates don't redraw the form being typed in. */
const tiles = { vault: el('b', {}), purse: el('b', {}) };

function render() {
  if (!v) return;
  const view = v;
  tiles.vault.textContent = short(view.vault);
  tiles.purse.textContent = short(view.purse);
  const close = el('button', { class: 'x', type: 'button', title: t('gringotts.ui.close') }, glyph('close'));
  close.onclick = closeScreen;
  const nav = el('nav', { class: 'tabs' }, ...TABS.map((x) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button' }, glyph(x.icon), el('span', {}, t(x.key)));
    b.onclick = () => { if (tab !== x.id) { tab = x.id; render(); } };
    return b;
  }));
  const body = tab === 'send' ? sendTab(view) : tab === 'statement' ? statementTab(view) : counterTab(view);
  const card = el('div', { class: 'bank frame' },
    el('header', {},
      el('div', { class: 'crest' }, glyph('coins', '', true)),
      el('div', { class: 'titles' },
        el('h2', {}, t('gringotts.menu.title')),
        el('div', { class: 'sub' }, el('i', {}, 'Fortius Quo Fidelius'), el('span', { class: 'sb-ribbon' }, t('gringotts.ui.vaultNo', { id: view.me.citizenId })))),
      close),
    ornament(),
    el('div', { class: 'layout' },
      el('aside', { class: 'side' },
        el('div', { class: 'tile vault' }, el('span', {}, glyph('lock'), t('gringotts.ui.vault')), tiles.vault, el('small', {}, view.me.name)),
        el('div', { class: 'tile purse' }, el('span', {}, glyph('satchel'), t('gringotts.ui.purse')), tiles.purse),
        el('p', { class: 'fine' }, view.fee > 0 ? t('gringotts.ui.feeNote', { percent: +(view.fee * 100).toFixed(2) }) : t('gringotts.ui.noFee')),
        view.maxTransfer > 0 ? el('p', { class: 'fine' }, t('gringotts.ui.maxNote', { amount: short(view.maxTransfer) })) : null),
      el('main', {}, nav, el('div', { class: `body t-${tab}` }, body))),
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}` }, note?.text ?? ''), busy ? el('div', { class: 'quill' }, glyph('wand')) : null),
  );
  root.replaceChildren(el('div', { class: 'veil' }), card);
}

const pulse = (tile: HTMLElement, up: boolean) => {
  tile.classList.remove('up', 'down');
  void tile.offsetWidth; // restart the animation
  tile.classList.add(up ? 'up' : 'down');
};

function closeScreen() {
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

on('open', (data: View) => {
  const wasHidden = root.hidden;
  if (wasHidden) { slip = null; note = null; moreAsked = false; typed.counter = ''; typed.amount = ''; typed.note = ''; }
  v = data;
  tab = data.tab;
  busy = false;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
  root.querySelector<HTMLInputElement>('.amount-box')?.focus();
});

on('balance', (b: { purse: number; vault: number; line: Line | null }) => {
  if (!v) return;
  const before = { purse: v.purse, vault: v.vault };
  v.purse = b.purse;
  v.vault = b.vault;
  if (b.line) { v.lines = [b.line, ...v.lines].slice(0, 50); fresh = true; }
  tiles.vault.textContent = short(v.vault);
  tiles.purse.textContent = short(v.purse);
  if (before.vault !== v.vault) pulse(tiles.vault, v.vault > before.vault);
  if (before.purse !== v.purse) pulse(tiles.purse, v.purse > before.purse);
  // Only the statement redraws by itself: the other tabs may have a box being typed in.
  if (tab === 'statement' && !busy) render();
});

on('answer', (a: Answer) => {
  busy = false;
  if (!v) return;
  if (!a.ok) { render(); return say(a.reason ?? t(a.key ?? 'gringotts.ui.wentWrong'), 'err'); }
  if (a.action === 'quote') {
    slip = { to: a.to!, name: a.name!, amount: a.amount!, fee: a.fee!, total: a.total!, after: a.after!, note: typed.note.trim() };
  } else if (a.action === 'transfer') {
    if (slip && !v.payees.some((p) => p.id === slip!.to)) v.payees = [{ id: slip.to, name: slip.name }, ...v.payees].slice(0, 6);
    slip = null; typed.amount = ''; typed.note = '';
  } else if (a.action === 'statement' && a.lines) {
    v.lines = a.lines;
  } else if (a.action === 'deposit' || a.action === 'withdraw') {
    typed.counter = '';
  }
  render();
  if (a.message) say(a.message, 'ok');
  if (a.action === 'deposit' || a.action === 'withdraw') root.querySelector<HTMLInputElement>('.amount-box')?.focus();
});

on('close', () => { root.hidden = true; });
onLanguage(() => { if (v && !root.hidden) render(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || e.key !== 'Escape') return;
  e.preventDefault();
  if (slip) { slip = null; render(); return; }
  closeScreen();
});

send('ready');
export {};
