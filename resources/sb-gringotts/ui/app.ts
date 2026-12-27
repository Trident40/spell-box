/* sb-gringotts: the bank counter.
   The client script sends 'open' with the view, 'balance' whenever coin moves while the counter is
   open, 'answer' with the server's reply to whatever the player asked, and 'close'. The page sends
   deposit, withdraw, quote, transfer, statement and close. Every rule (fees, limits, who has a
   vault) lives on the server; this page only shows it and asks. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { coins, formatCoins, parseCoins } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

type Kind = 'wage' | 'fine' | 'transferIn' | 'transferOut' | 'deposit' | 'withdrawal' | 'refund' | 'other';
interface Line { at: string; delta: number; balance: number; reason: string; kind?: Kind }
interface Payee { id: string; name: string }
interface View {
  tab: string;
  me: { citizenId: string; name: string };
  purse: number;
  vault: number;
  fee: number;
  maxTransfer: number;
  payees: Payee[];
  nearby?: Payee[];
  confirmAbove?: number;
  dailyLimit?: number;
  sentToday?: number;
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
/** The payee picked from the list (their name goes on the box instead of a vault number). */
let picked: Payee | null = null;
/** A large deposit or withdrawal waiting for its second click: the amount that was armed. */
let armed: { mode: string; amount: number } | null = null;
let armTimer = 0;
/** The statement's filter and search, kept while the counter is open. */
type Filter = 'all' | 'wages' | 'fines' | 'transfers' | 'counter';
let filter = 'all' as Filter;
let query = '';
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
    const sure = !!armed && armed.mode === mode && armed.amount === k;
    if (armed && !sure) armed = null; // the amount changed: ask again
    go.classList.toggle('armed', sure);
    go.textContent = over ? t('gringotts.ui.notEnough')
      : k === null ? t(`gringotts.ui.${mode}`)
      : sure ? t('gringotts.ui.sure', { amount: long(k) })
      : t(mode === 'deposit' ? 'gringotts.ui.doDeposit' : 'gringotts.ui.doWithdraw', { amount: short(k) });
  };
  const submit = () => {
    const k = amountOf(typed.counter);
    if (k === null) return say(t('gringotts.amountFormat'), 'err');
    if (k > from) return say(t('gringotts.ui.notEnough'), 'err');
    // A large sum takes two clicks: the button says the amount in full and waits a few seconds.
    const limit = view.confirmAbove ?? 0;
    if (limit > 0 && k >= limit && !(armed && armed.mode === mode && armed.amount === k)) {
      armed = { mode, amount: k };
      clearTimeout(armTimer);
      armTimer = window.setTimeout(() => { armed = null; refresh(); }, 6000);
      refresh();
      return;
    }
    armed = null;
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
    // A name typed without picking from the list: if it can only be one person, it's them.
    const q = typed.to.trim().toLowerCase();
    const byName = known.filter((p) => p.name.toLowerCase().includes(q));
    if (!known.some((p) => p.id.toLowerCase() === q) && byName.length === 1) { picked = byName[0]!; typed.to = picked.id; }
    act('quote', { to: typed.to.trim().toUpperCase(), amount: k });
  };
  go.onclick = review;
  const amount = textBox(typed.amount, { class: 'input', placeholder: t('gringotts.ui.amountPlaceholder') }, (s) => { typed.amount = s; refresh(); }, review);
  const memo = textBox(typed.note, { class: 'input', placeholder: t('gringotts.ui.notePlaceholder'), maxlength: '60' }, (s) => { typed.note = s; }, review);
  amount.classList.add('amount-send');

  /* Who it goes to: a box that searches the people you know (paid lately, or standing next to you)
     as you type, and still takes a vault number typed out in full. */
  const known: (Payee & { where: 'recent' | 'nearby' })[] = [
    ...(view.nearby ?? []).map((p) => ({ ...p, where: 'nearby' as const })),
    ...view.payees.filter((p) => !(view.nearby ?? []).some((n) => n.id === p.id)).map((p) => ({ ...p, where: 'recent' as const })),
  ];
  const drop = el('div', { class: 'drop', role: 'listbox' });
  let at = -1;
  let shown: typeof known = [];
  const choose = (p: Payee) => { picked = p; typed.to = p.id; render(); root.querySelector<HTMLInputElement>('.amount-send')?.focus(); };
  const fill = () => {
    const q = typed.to.trim().toLowerCase();
    shown = known.filter((p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    if (at >= shown.length) at = shown.length - 1;
    const group = (where: 'nearby' | 'recent') => {
      const list = shown.filter((p) => p.where === where);
      if (!list.length) return [];
      return [el('div', { class: 'dhead' }, t(where === 'nearby' ? 'gringotts.ui.nearby' : 'gringotts.ui.recent')),
        ...list.map((p) => {
          const i = shown.indexOf(p);
          const row = el('button', { class: `dopt${i === at ? ' at' : ''}`, type: 'button', role: 'option' }, glyph(where === 'nearby' ? 'users' : 'user'), el('span', { class: 'dname' }, p.name), el('span', { class: 'did mono' }, p.id));
          // mousedown, not click: the box's blur would close the list before a click lands.
          row.onmousedown = (e) => { e.preventDefault(); choose(p); };
          return row;
        })];
    };
    drop.replaceChildren(...group('nearby'), ...group('recent'),
      ...(shown.length ? [] : [el('div', { class: 'dnone' }, known.length ? t('gringotts.ui.noMatch') : t('gringotts.ui.noPayees'))]));
  };
  const to = textBox(typed.to, { class: 'input to-box', placeholder: t('gringotts.ui.toPlaceholder'), maxlength: '32', role: 'combobox', 'aria-expanded': 'false' }, (s) => { typed.to = s; at = -1; fill(); refresh(); }, () => {
    if (at >= 0 && shown[at]) choose(shown[at]!); else review();
  });
  const openDrop = (on: boolean) => { combo.classList.toggle('open', on); to.setAttribute('aria-expanded', String(on)); };
  to.onfocus = () => { fill(); openDrop(true); };
  to.onblur = () => openDrop(false);
  to.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    if (!shown.length) return;
    at = e.key === 'ArrowDown' ? (at + 1) % shown.length : (at <= 0 ? shown.length - 1 : at - 1);
    fill();
    openDrop(true);
    drop.querySelector('.at')?.scrollIntoView({ block: 'nearest' });
  });
  const combo = el('div', { class: 'combo' }, to, drop);
  const clear = el('button', { class: 'unpick', type: 'button', title: t('gringotts.ui.change') }, glyph('close'));
  clear.onclick = () => { picked = null; typed.to = ''; render(); root.querySelector<HTMLInputElement>('.to-box')?.focus(); };
  const who = picked && picked.id === typed.to
    ? el('div', { class: 'chosen' }, glyph('user'), el('span', { class: 'dname' }, picked.name), el('span', { class: 'did mono' }, picked.id), clear)
    : combo;

  const chip = (g: number) => {
    const k = coins(g);
    const b = el('button', { class: 'chip', type: 'button' }, short(k));
    if (k + fee(k) > view.vault || (view.maxTransfer > 0 && k > view.maxTransfer)) b.disabled = true;
    b.onclick = () => { typed.amount = short(k); amount.value = typed.amount; refresh(); amount.focus(); };
    return b;
  };
  refresh();
  return el('div', { class: 'pane' },
    el('div', { class: 'row2' },
      field(t('gringotts.ui.payee'), who, el('div', { class: 'reading' }, picked && picked.id === typed.to ? '' : t('gringotts.ui.toHint'))),
      field(t('gringotts.ui.amount'), amount, amountLine, feeLine)),
    el('div', { class: 'chips' }, ...[1, 5, 10, 50, 100].map(chip)),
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
      (view.confirmAbove ?? 0) > 0 && s.amount >= view.confirmAbove! ? el('p', { class: 'large' }, glyph('alert'), ' ', t('gringotts.ui.largeSum')) : null,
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

const KIND_ICON: Record<Kind, string> = { wage: 'briefcase', fine: 'gavel', transferIn: 'mail', transferOut: 'mail', deposit: 'coins', withdrawal: 'satchel', refund: 'undo', other: 'lozenge' };
const FILTERS: { id: Filter; kinds: Kind[] | null }[] = [
  { id: 'all', kinds: null },
  { id: 'wages', kinds: ['wage'] },
  { id: 'fines', kinds: ['fine'] },
  { id: 'transfers', kinds: ['transferIn', 'transferOut', 'refund'] },
  { id: 'counter', kinds: ['deposit', 'withdrawal'] },
];
const inFilter = (l: Line, f: Filter) => { const kinds = FILTERS.find((x) => x.id === f)!.kinds; return !kinds || kinds.includes(l.kind ?? 'other'); };

function statementTab(view: View): HTMLElement {
  if (!view.lines.length) return el('div', { class: 'empty' }, glyph('scroll', '', true), el('p', {}, t('gringotts.statement.empty')));
  const rowsBox = el('div', { class: 'lrows' });
  const totals = el('div', { class: 'ltotals' });
  const chipsBox = el('div', { class: 'fchips' });
  let glow = fresh;
  fresh = false;

  /** Only the rows and the totals are redrawn while typing, so the search box keeps the keyboard. */
  const draw = () => {
    const q = query.trim().toLowerCase();
    const amountQ = q ? parseCoins(q) : null;
    const list = view.lines.filter((l) => inFilter(l, filter) && (!q || l.reason.toLowerCase().includes(q) || when(l.at).toLowerCase().includes(q)
      || short(Math.abs(l.delta)).toLowerCase().includes(q) || (amountQ !== null && amountQ > 0 && Math.abs(l.delta) === amountQ)));
    chipsBox.replaceChildren(...FILTERS.map((f) => {
      const n = view.lines.filter((l) => inFilter(l, f.id)).length;
      const b = el('button', { class: `fchip${filter === f.id ? ' on' : ''}`, type: 'button' }, t(`gringotts.ui.filter.${f.id}`), f.id === 'all' ? null : el('i', {}, String(n)));
      if (!n && f.id !== 'all') b.disabled = true;
      b.onclick = () => { filter = f.id; draw(); };
      return b;
    }));
    const inSum = list.reduce((a, l) => a + (l.delta > 0 ? l.delta : 0), 0);
    const outSum = list.reduce((a, l) => a + (l.delta < 0 ? -l.delta : 0), 0);
    totals.replaceChildren(
      el('span', {}, t('gringotts.ui.lines', { count: list.length })),
      el('span', { class: 'tin' }, t('gringotts.ui.totalIn'), ' ', el('b', {}, `+${short(inSum)}`)),
      el('span', { class: 'tout' }, t('gringotts.ui.totalOut'), ' ', el('b', {}, `−${short(outSum)}`)));
    rowsBox.replaceChildren(...(list.length ? list.map((l) => {
      const kind = l.kind ?? 'other';
      const tag = kind === 'wage' || kind === 'fine' ? el('span', { class: `ltag k-${kind}` }, t(`gringotts.ui.kind.${kind}`)) : null;
      return el('div', { class: `lline ${l.delta >= 0 ? 'pos' : 'neg'} k-${kind}${l === view.lines[0] && glow ? ' fresh' : ''}` },
        el('span', { class: 'lic' }, glyph(KIND_ICON[kind] ?? 'lozenge')),
        el('span', { class: 'lwhen' }, when(l.at)),
        el('span', { class: 'lwhat', title: l.reason }, tag, el('span', {}, l.reason)),
        el('span', { class: 'lsum' }, `${l.delta >= 0 ? '+' : '−'}${short(Math.abs(l.delta))}`),
        el('span', { class: 'lbal' }, short(l.balance)));
    }) : [el('div', { class: 'lnone' }, t('gringotts.ui.noLines'))]));
    glow = false;
  };
  const search = textBox(query, { class: 'input lsearch', placeholder: t('gringotts.ui.search'), maxlength: '40' }, (s) => { query = s; draw(); });
  draw();
  return el('div', { class: 'ledger' },
    el('div', { class: 'ltools' }, el('label', { class: 'lfind' }, glyph('search'), search), chipsBox),
    el('div', { class: 'lline head' }, el('span', {}), el('span', {}, t('gringotts.ui.when')), el('span', {}, t('gringotts.ui.details')), el('span', { class: 'lsum' }, t('gringotts.ui.slipAmount')), el('span', { class: 'lbal' }, t('gringotts.ui.balance'))),
    rowsBox,
    !moreAsked && view.lines.length >= 30 ? el('div', { class: 'more' }, button(t('gringotts.ui.more'), 'btn-ghost small', () => { moreAsked = true; act('statement'); })) : null,
    totals);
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
        view.maxTransfer > 0 ? el('p', { class: 'fine' }, t('gringotts.ui.maxNote', { amount: short(view.maxTransfer) })) : null,
        (view.dailyLimit ?? 0) > 0 ? el('div', { class: 'daily' },
          el('span', {}, t('gringotts.ui.dailyNote', { sent: short(view.sentToday ?? 0), limit: short(view.dailyLimit!) })),
          el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, Math.round(((view.sentToday ?? 0) / view.dailyLimit!) * 100))}%` }))) : null),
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
  if (wasHidden) { slip = null; note = null; moreAsked = false; typed.counter = ''; typed.amount = ''; typed.note = ''; typed.to = ''; picked = null; armed = null; filter = 'all'; query = ''; }
  v = data;
  tab = data.tab;
  busy = false;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
  root.querySelector<HTMLInputElement>('.amount-box')?.focus();
});

on('balance', (b: { purse: number; vault: number; line: Line | null; sentToday?: number }) => {
  if (!v) return;
  if (typeof b.sentToday === 'number') v.sentToday = b.sentToday;
  const before = { purse: v.purse, vault: v.vault };
  v.purse = b.purse;
  v.vault = b.vault;
  if (b.line) { v.lines = [b.line, ...v.lines].slice(0, 50); fresh = true; }
  tiles.vault.textContent = short(v.vault);
  tiles.purse.textContent = short(v.purse);
  if (before.vault !== v.vault) pulse(tiles.vault, v.vault > before.vault);
  if (before.purse !== v.purse) pulse(tiles.purse, v.purse > before.purse);
  // Only the statement redraws by itself (and not mid-search): the other tabs may have a box being typed in.
  if (tab === 'statement' && !busy && !(document.activeElement as HTMLElement | null)?.classList.contains('lsearch')) render();
});

on('answer', (a: Answer) => {
  busy = false;
  if (!v) return;
  if (!a.ok) { render(); return say(a.reason ?? t(a.key ?? 'gringotts.ui.wentWrong'), 'err'); }
  if (a.action === 'quote') {
    slip = { to: a.to!, name: a.name!, amount: a.amount!, fee: a.fee!, total: a.total!, after: a.after!, note: typed.note.trim() };
    // A vault number typed by hand now has a name: keep it, so "Change" comes back to the name, not the digits.
    picked = { id: a.to!, name: a.name! };
    typed.to = a.to!;
  } else if (a.action === 'transfer') {
    if (slip) v.payees = [{ id: slip.to, name: slip.name }, ...v.payees.filter((p) => p.id !== slip!.to)].slice(0, 8);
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
