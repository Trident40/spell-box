/* sb-housing: the notice on a front door, and the home's papers for whoever lives there.
   The client script sends 'open' / 'update' with the view, 'refresh' when someone else changed the
   home, 'done' and 'refused' with a message, and 'close'. Everything the player does goes back as an
   event (take, lock, key, pay, leave, transfer, plate, go) and the server answers with a fresh view.
   Nothing here decides anything: prices, terms and who may do what all come from the server. */

import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales, type Kid } from '@spellbox/ui-kit';
import { formatCoins, parseCoins, splitCoins, KNUTS_PER_GALLEON, KNUTS_PER_SICKLE } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

useLocales(locales);

type Tenure = 'owned' | 'mortgage' | 'rent';
interface KeyHolder { citizenId: string; name: string }
interface Line { at: string; kind: string; amount: number }
interface Person { id: number; name: string; hasKey: boolean }
interface Mortgage { deposit: number; total: number; instalment: number; instalments: number }
interface Tenancy {
  tenure: Tenure | null; since: string | null; nextDue: string | null; missed: number; arrears: number;
  /** Mortgage: Knuts still owed, how many instalments are left, and what one comes to. */
  owed: number; left: number; instalment: number;
  rent: number; paid: number;
  /** What selling back to the Ministry pays. */
  refund: number;
  keys: KeyHolder[]; history: Line[]; nearby: Person[];
}
interface View {
  /** The server's clock when it wrote this, so "in 3 days" doesn't lean on the player's own. */
  now: string;
  home: {
    id: string; label: string; plate: string | null; status: Tenure | 'vacant'; price: number; rent: number;
    hasInside: boolean; hasDoor: boolean; hasChest: boolean; locked: boolean; resident: string | null;
  };
  you: {
    role: 'resident' | 'keyholder' | 'visitor'; admin: boolean; here: boolean; inside: boolean; vault: number; purse: number;
    /** Why this player can't take the place, in their words. */
    cannot: string | null;
    canEnter: boolean; canLock: boolean; canChest: boolean; belongings: boolean;
  };
  terms: { periodHours: number; warnings: number; sellBack: number; maxKeys: number; mortgage: Mortgage | null; transfer: boolean };
  tenancy: Tenancy | null;
}

const root = $('#home');
let v: View | null = null;
let tab = 'papers';
let note: { text: string; kind: 'ok' | 'err' } | null = null;
let noteTimer = 0;
let busy = false;
/** Buttons that want a second press ("Sell your home?"), by their key. */
let arming: string | null = null;
/** A view that came in while the player was typing; shown once they finish. */
let held: View | null = null;
/** What's typed in each box, so a redraw doesn't lose it. */
const drafts = new Map<string, string>();
/** How far the server's clock is from this one. */
let skew = 0;

const money = (k: number) => formatCoins(k, 'short', language());
// English dates the British way round: 26 November, not November 26.
const locale = () => (language() === 'no' ? 'nb' : language() === 'en' ? 'en-GB' : language());
const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
const moment = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const nameOf = (view: View) => view.home.plate || view.home.label;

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

const button = (text: Kid | Kid[], cls: string, fn: () => void, disabled = false): HTMLButtonElement => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, ...(Array.isArray(text) ? text : [text]));
  if (disabled || busy) b.disabled = true;
  b.onclick = (e) => { e.stopPropagation(); fn(); };
  return b;
};
/** A button that asks "are you sure?" on the first press. */
const careful = (key: string, text: Kid | Kid[], sure: string, cls: string, fn: () => void, disabled = false) => {
  const armed = arming === key;
  return button(armed ? sure : text, `${cls}${armed ? ' armed' : ''}`, () => {
    if (armed && arming !== key) return;
    if (!armed) { arming = key; render(); setTimeout(() => { if (arming === key) { arming = null; render(); } }, 3500); return; }
    arming = null;
    fn();
  }, disabled);
};
const ribbon = (text: Kid | Kid[], cls = '') => el('span', { class: `sb-ribbon ${cls}` }, ...(Array.isArray(text) ? text : [text]));
const stamp = (text: string, cls = '') => el('span', { class: `sb-stamp ${cls}` }, text);
/** A text box that remembers what's in it across redraws. */
const input = (key: string, initial: string, attrs: Record<string, string>) => {
  const box = el('input', { class: 'input', type: 'text', spellcheck: 'false', autocomplete: 'off', 'data-k': key, ...attrs });
  box.value = drafts.get(key) ?? initial;
  box.addEventListener('input', () => { drafts.set(key, box.value); });
  return box;
};
const coinsOf = (box: HTMLInputElement): number | null => {
  const raw = box.value.trim();
  if (!raw) return null;
  const k = parseCoins(raw);
  return k === null || k < 0 ? null : k;
};
/** A price box that shows what it reads as ("2s 10k") while you type. */
const coinBox = (key: string, attrs: Record<string, string>) => {
  const box = input(key, '', { class: 'input coin', ...attrs });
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
const section = (title: string, ...kids: Kid[]) => el('section', { class: 'block' }, el('h3', {}, title), ...kids);
const hint = (text: string) => el('p', { class: 'hint' }, text);
const fact = (label: string, ...kids: Kid[]) => el('div', { class: 'fact' }, el('span', { class: 'flabel' }, label), ...kids);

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

/** "every week", "every 3 days", "every 6 hours": how often a payment falls due. */
function every(hours: number): string {
  if (hours >= 168 && hours % 168 === 0) return t('housing.ui.every.weeks', { count: hours / 168 });
  if (hours >= 24 && hours % 24 === 0) return t('housing.ui.every.days', { count: hours / 24 });
  if (hours >= 1) return t('housing.ui.every.hours', { count: Math.round(hours) });
  return t('housing.ui.every.minutes', { count: Math.max(1, Math.round(hours * 60)) });
}

/** "in 3 days", "in 5 hours", "any moment now": how long until a payment. */
function dueIn(iso: string): string {
  const ms = Date.parse(iso) - (Date.now() + skew);
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return t('housing.ui.due.now');
  if (minutes < 90) return t('housing.ui.due.minutes', { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 36) return t('housing.ui.due.hours', { count: hours });
  return t('housing.ui.due.days', { count: Math.round(hours / 24) });
}

/* ---------------- the notice: a home nobody lives in ---------------- */

function offers(view: View): HTMLElement {
  const { home, you, terms } = view;
  const period = every(terms.periodHours);
  const funds = Math.max(you.vault, you.purse);
  const card = (how: 'outright' | 'mortgage' | 'rent', icon: string, first: number, label: string, lines: Kid[]) => {
    const short = !you.cannot && funds < first;
    return el('div', { class: `offer o-${how}${you.cannot || short ? ' off' : ''}` },
      el('div', { class: 'ocrest' }, glyph(icon, '', true)),
      el('h3', {}, t(`housing.ui.offer.${how}.title`)),
      el('div', { class: 'oprice' }, purse(first, 'big'), how === 'outright' ? null : el('span', { class: 'owhen' }, how === 'rent' ? period : t('housing.ui.offer.today'))),
      el('div', { class: 'olines' }, ...lines),
      short ? ribbon(t('housing.ui.offer.short'), 'dim') : null,
      careful(`take:${how}`, label, [t('housing.ui.offer.sure'), money(first), how === 'mortgage' && terms.mortgage ? t('housing.ui.offer.mortgage.then', { count: terms.mortgage.instalments, amount: money(terms.mortgage.instalment), period }) : how === 'rent' ? period : ''].filter(Boolean).join(' · '), 'btn-gold wide', () => act('take', { how, amount: first }), !!you.cannot || short));
  };
  const cards: HTMLElement[] = [];
  if (home.price > 0) {
    cards.push(card('outright', 'document', home.price, t('housing.ui.offer.outright.button', { amount: money(home.price) }), [
      el('p', {}, t('housing.ui.offer.outright.line'))]));
  }
  const m = terms.mortgage;
  if (home.price > 0 && m) {
    cards.push(card('mortgage', 'coins', m.deposit, t('housing.ui.offer.mortgage.button', { amount: money(m.deposit) }), [
      el('p', {}, t('housing.ui.offer.mortgage.then', { count: m.instalments, amount: money(m.instalment), period })),
      el('p', { class: 'sum' }, t('housing.ui.offer.mortgage.total', { amount: money(m.deposit + m.total) }))]));
  }
  if (home.rent > 0) {
    cards.push(card('rent', 'key', home.rent, t('housing.ui.offer.rent.button', { amount: money(home.rent) }), [
      el('p', {}, t('housing.ui.offer.rent.line'))]));
  }
  if (!cards.length) return el('div', { class: 'plain' }, glyph('door', '', true), el('p', {}, t('housing.ui.notOnOffer')));
  const recurring = home.rent > 0 || !!m;
  return el('div', { class: 'stack' },
    you.cannot ? el('div', { class: 'warn' }, glyph('alert'), el('p', {}, you.cannot)) : el('p', { class: 'lede' }, t('housing.ui.notice.vacant')),
    el('div', { class: `offers n${cards.length}` }, ...cards),
    el('div', { class: 'smallprint' },
      el('p', {}, glyph('coins'), t('housing.ui.terms.payFrom')),
      recurring ? el('p', {}, glyph('clock'), t('housing.ui.terms.auto')) : null,
      recurring ? el('p', {}, glyph('alert'), terms.warnings > 0 ? t('housing.ui.terms.warnings', { count: terms.warnings }) : t('housing.ui.terms.noWarnings')) : null));
}

/* ---------------- somebody else's home ---------------- */

function visiting(view: View): HTMLElement {
  const { home, you } = view;
  if (you.role === 'keyholder') {
    return el('div', { class: 'plain' },
      el('div', { class: 'ocrest' }, glyph('key', '', true)),
      el('h3', {}, t('housing.ui.keyholder.title')),
      el('p', {}, home.resident ? t('housing.ui.keyholder.body', { name: home.resident }) : t('housing.ui.keyholder.bodyAnon')),
      careful('return', t('housing.ui.keyholder.return'), t('housing.ui.keyholder.sure'), 'btn-ghost danger', () => act('key', { action: 'return' })));
  }
  return el('div', { class: 'plain' },
    el('div', { class: 'ocrest' }, glyph('door', '', true)),
    el('h3', {}, home.resident ? t('housing.ui.taken.named', { name: home.resident }) : t('housing.ui.taken.anon')),
    el('p', {}, home.locked ? t('housing.ui.taken.locked') : t('housing.ui.taken.unlocked')));
}

/* ---------------- papers: how it's held and what's owed ---------------- */

function papersTab(view: View, ten: Tenancy, mine: boolean): HTMLElement {
  const { home, terms } = view;
  const tenure = ten.tenure ?? 'owned';
  const who = home.resident ?? '';
  const paper = el('div', { class: 'deed' },
    el('div', { class: 'deed-seal' }, glyph(tenure === 'rent' ? 'key' : 'home', '', true)),
    el('p', { class: 'deed-kicker' }, t('housing.ui.papers.kicker')),
    el('h2', {}, nameOf(view)),
    home.plate ? el('p', { class: 'deed-street' }, home.label) : null,
    el('p', { class: 'deed-body' }, t(`housing.ui.tenure.${tenure}`, { name: who })),
    ten.since ? el('p', { class: 'deed-since' }, t('housing.ui.papers.since', { date: day(ten.since) })) : null);

  const funds = Math.max(view.you.vault, view.you.purse);
  const payment = (what: 'arrears' | 'mortgage', amount: number, label: string, cls: string) => {
    if (!mine) return null;
    const short = amount > funds;
    return careful(what, short ? t('housing.short', { amount: money(amount) }) : label,
      t('housing.ui.papers.paySure', { amount: money(amount) }), cls, () => act('pay', { what }), short);
  };
  const arrears = tenure === 'mortgage' ? Math.min(ten.arrears, ten.owed) : ten.arrears;
  const facts: Kid[] = [];
  if (arrears > 0) {
    facts.push(el('div', { class: 'warn arrears' },
      glyph('alert'),
      el('div', { class: 'wtext' },
        el('b', {}, t('housing.ui.papers.arrears.title')),
        el('p', {}, t('housing.ui.papers.arrears.body'), ' ', purse(arrears)),
        el('p', { class: 'wfine' }, ten.missed >= terms.warnings ? t('housing.ui.papers.lastWarning') : t('housing.ui.papers.missed', { missed: ten.missed, count: terms.warnings }))),
      payment('arrears', arrears, t('housing.ui.papers.arrears.pay'), 'btn-gold small')));
  }
  if (tenure === 'owned') {
    facts.push(el('div', { class: 'settled' }, glyph('check'), el('p', {}, t('housing.ui.papers.nothingDue'))));
  } else {
    const due = tenure === 'rent' ? ten.rent : ten.instalment;
    facts.push(el('div', { class: 'facts2' },
      fact(t(tenure === 'rent' ? 'housing.ui.papers.rent' : 'housing.ui.papers.instalment'), purse(due, 'big'), el('em', {}, every(terms.periodHours))),
      ten.nextDue ? fact(t('housing.ui.papers.next'), el('b', { class: 'due-in', 'data-due': ten.nextDue }, dueIn(ten.nextDue)), el('em', {}, moment(ten.nextDue))) : null));
  }
  if (tenure === 'mortgage') {
    const whole = ten.paid + ten.owed;
    const share = whole > 0 ? Math.max(0, Math.min(100, Math.round((ten.paid / whole) * 100))) : 0;
    const bar = el('div', { class: 'bar', role: 'img', 'aria-label': `${share}%` }, el('i', {}));
    (bar.firstElementChild as HTMLElement).style.width = `${share}%`;
    facts.push(el('div', { class: 'loan' },
      el('div', { class: 'loanrow' },
        fact(t('housing.ui.papers.paid'), purse(ten.paid)),
        fact(t('housing.ui.papers.owed'), purse(ten.owed))),
      bar,
      el('div', { class: 'loanfoot' },
        el('span', { class: 'hint' }, t('housing.ui.papers.left', { count: ten.left })),
        arrears < ten.owed ? payment('mortgage', ten.owed, t('housing.ui.papers.payOff'), 'btn-ghost small') : null)));
  }
  const small = tenure === 'owned' ? null : el('div', { class: 'smallprint' },
    el('p', {}, glyph('clock'), t('housing.ui.papers.auto')),
    arrears > 0 ? null : el('p', {}, glyph('check'), ten.missed > 0 ? t('housing.ui.papers.missed', { missed: ten.missed, count: terms.warnings }) : t('housing.ui.papers.cleanSlate')),
    el('p', {}, glyph('alert'), terms.warnings > 0 ? t('housing.ui.terms.warnings', { count: terms.warnings }) : t('housing.ui.terms.noWarnings')));
  // A mortgage fills the right-hand side, so its small print goes under the sheet instead.
  const under = tenure === 'mortgage';
  return el('div', { class: 'deedwrap' }, el('div', { class: 'leaf' }, paper, under ? small : null), el('div', { class: 'stack' }, ...facts, under ? null : small));
}

/* ---------------- keys ---------------- */

function keysTab(view: View, ten: Tenancy, mine: boolean): HTMLElement {
  const { terms, you } = view;
  const full = ten.keys.length >= terms.maxKeys;
  const holders = ten.keys.map((k) => el('div', { class: 'row' },
    el('span', { class: 'ric' }, glyph('key')),
    el('div', { class: 'what' }, el('b', {}, k.name), el('span', {}, t('housing.ui.keys.holder'))),
    el('div', { class: 'doit' },
      mine ? careful(`revoke:${k.citizenId}`, t('housing.ui.keys.takeBack'), t('housing.ui.keys.sure'), 'btn-ghost small danger', () => act('key', { action: 'revoke', citizenId: k.citizenId })) : null)));
  const near = ten.nearby.filter((p) => !p.hasKey).map((p) => el('div', { class: 'row' },
    el('span', { class: 'ric' }, glyph('user')),
    el('div', { class: 'what' }, el('b', {}, p.name), el('span', {}, t('housing.ui.keys.give.standing'))),
    el('div', { class: 'doit' }, button(t('housing.ui.keys.give.button'), 'btn-gold small', () => act('key', { action: 'give', target: p.id }), full))));
  return el('div', { class: 'stack' },
    el('section', { class: 'block' },
      el('div', { class: 'bhead' },
        el('h3', {}, t('housing.ui.keys.holders')),
        ribbon(t('housing.ui.keys.out', { count: ten.keys.length, max: terms.maxKeys }), full ? 'amber' : ''),
        mine && ten.keys.length ? careful('locks', [glyph('lock'), t('housing.ui.keys.changeLocks')], t('housing.ui.keys.changeSure'), 'btn-ghost small danger', () => act('key', { action: 'changeLocks' })) : null),
      holders.length ? el('div', { class: 'list' }, ...holders) : hint(t('housing.ui.keys.none')),
      mine && ten.keys.length ? el('p', { class: 'fine left' }, t('housing.ui.keys.changeHint')) : null),
    mine ? section(t('housing.ui.keys.give.title'),
      !you.here ? hint(t('housing.ui.keys.give.notHere'))
        : full ? hint(t('housing.ui.keys.give.full'))
        : near.length ? el('div', { class: 'list' }, ...near) : hint(t('housing.ui.keys.give.nobody'))) : null);
}

/* ---------------- the payment book ---------------- */

const bookIcon: Record<string, string> = { bought: 'document', deposit: 'coin', rent: 'coins', instalment: 'coins', missed: 'alert', arrears: 'check', paidOff: 'star', transfer: 'hand' };

function bookTab(ten: Tenancy): HTMLElement {
  if (!ten.history.length) return el('div', { class: 'plain' }, glyph('book', '', true), el('p', {}, t('housing.ui.book.empty')));
  return el('div', { class: 'ledger' }, ...ten.history.map((l) => el('div', { class: `lline k-${l.kind}` },
    el('span', { class: 'lic' }, glyph(bookIcon[l.kind] ?? 'note')),
    el('span', { class: 'lwhen' }, moment(l.at)),
    el('span', { class: 'lwhat' }, t(`housing.ui.book.kind.${bookIcon[l.kind] ? l.kind : 'other'}`)),
    el('span', { class: 'lsum' }, l.amount > 0 ? purse(l.amount) : null, l.kind === 'missed' ? el('em', {}, t('housing.ui.book.unpaid')) : null))));
}

/* ---------------- the deed: the name on the door, and giving the place up ---------------- */

function deedTab(view: View, ten: Tenancy): HTMLElement {
  const { home, you, terms } = view;
  const blocks: Kid[] = [];

  const name = input('plate', home.plate ?? '', { class: 'input plate', maxlength: '40', placeholder: t('housing.ui.deed.plate.ph'), 'aria-label': t('housing.ui.deed.plate.title') });
  const save = () => act('plate', { text: name.value.trim() });
  name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
  blocks.push(section(t('housing.ui.deed.plate.title'),
    el('div', { class: 'picker' },
      el('span', { class: 'ric' }, glyph('door')),
      name,
      button(t('housing.ui.deed.plate.save'), 'btn-gold small', save),
      home.plate ? button(t('housing.ui.deed.plate.clear'), 'btn-ghost small', () => { drafts.delete('plate'); act('plate', { text: '' }); }) : null),
    el('p', { class: 'fine left' }, t('housing.ui.deed.plate.hint'))));

  if (ten.tenure === 'owned' && terms.transfer) {
    const near = ten.nearby;
    blocks.push(section(t('housing.ui.deed.hand.title'),
      hint(t('housing.ui.deed.hand.hint')),
      !you.here ? hint(t('housing.ui.deed.hand.notHere'))
        : near.length ? (() => {
          const who = el('select', { class: 'input', 'data-k': 'handto', 'aria-label': t('housing.ui.deed.hand.title') }, ...near.map((p) => el('option', { value: String(p.id) }, p.name)));
          const kept = drafts.get('handto');
          if (kept && near.some((p) => String(p.id) === kept)) who.value = kept;
          const disarm = () => {
            if (arming !== 'hand') return;
            arming = null;
            render();
          };
          who.onchange = () => { drafts.set('handto', who.value); disarm(); };
          const { wrap, box: price } = coinBox('handprice', { placeholder: t('housing.ui.deed.hand.ph'), 'aria-label': t('housing.ui.deed.hand.price') });
          const chosen = near.find((p) => String(p.id) === who.value) ?? near[0]!;
          price.addEventListener('input', disarm);
          const amount = price.value.trim() ? coinsOf(price) : 0;
          const value = amount === null ? t('housing.ui.badAmount') : amount ? money(amount) : t('housing.ui.deed.hand.gift');
          return el('div', { class: 'picker' }, who, wrap,
            careful('hand', t('housing.ui.deed.hand.button'), t('housing.ui.deed.hand.sure', { name: chosen.name, amount: value }), 'btn-gold small', () => {
              if (amount === null) return say(t('housing.ui.badAmount'), 'err');
              act('transfer', { target: chosen.id, price: amount });
            }));
        })() : hint(t('housing.ui.deed.hand.nobody'))));
  } else if (ten.tenure === 'mortgage' && terms.transfer) {
    blocks.push(section(t('housing.ui.deed.hand.title'), hint(t('housing.ui.deed.hand.mortgage'))));
  }

  const chest = home.hasChest ? ` ${t('housing.ui.deed.chest')}` : '';
  if (ten.tenure === 'rent') {
    blocks.push(el('section', { class: 'block parting' },
      el('h3', {}, t('housing.ui.deed.end.title')),
      hint(t('housing.ui.deed.end.hint') + chest),
      careful('leave', t('housing.ui.deed.end.button'), t('housing.ui.deed.end.sure'), 'btn-ghost danger', () => act('leave'))));
  } else {
    blocks.push(el('section', { class: 'block parting' },
      el('h3', {}, t('housing.ui.deed.sell.title')),
      el('p', { class: 'hint' }, t(ten.tenure === 'mortgage' ? 'housing.ui.deed.sell.hintMortgage' : 'housing.ui.deed.sell.hint') + chest),
      el('div', { class: 'sellrow' },
        fact(t('housing.ui.deed.sell.pays'), purse(ten.refund, 'big')),
        careful('leave', t('housing.ui.deed.sell.button', { amount: money(ten.refund) }), t('housing.ui.deed.sell.sure'), 'btn-ghost danger', () => act('leave')))));
  }
  return el('div', { class: 'stack' }, ...blocks);
}

/* ---------------- the whole page ---------------- */

function tabs(view: View): { id: string; icon: string; label: string; badge?: string }[] {
  const ten = view.tenancy;
  if (!ten) return [];
  const mine = view.you.role === 'resident';
  const out: { id: string; icon: string; label: string; badge?: string }[] = [
    { id: 'papers', icon: 'scroll', label: t('housing.ui.tab.papers'), ...(ten.arrears > 0 ? { badge: '!' } : {}) },
    { id: 'keys', icon: 'key', label: t('housing.ui.tab.keys'), ...(ten.keys.length ? { badge: String(ten.keys.length) } : {}) },
    { id: 'book', icon: 'book', label: t('housing.ui.tab.book') },
  ];
  if (mine) out.push({ id: 'deed', icon: 'document', label: t('housing.ui.tab.deed') });
  return out;
}

/** What you can do at the door, whoever you are. */
function doorBar(view: View): HTMLElement | null {
  const { home, you } = view;
  const go = (where: string, icon: string, key: string, cls = 'btn-ghost') => button([glyph(icon), el('span', {}, t(key))], `${cls} small`, () => act('go', { where }));
  const kids: Kid[] = [];
  if (you.canEnter) kids.push(go('in', 'door', 'housing.ui.go.in', 'btn-gold'));
  if (you.inside) kids.push(go('out', 'logout', 'housing.ui.go.out'));
  if (you.role === 'visitor' && home.status !== 'vacant' && you.here && !you.inside) kids.push(go('knock', 'bell', 'housing.ui.go.knock'));
  if (you.canChest) kids.push(go('chest', 'box', 'housing.ui.go.chest'));
  if (you.belongings) kids.push(go('belongings', 'satchel', 'housing.ui.go.belongings'));
  if (you.canLock) {
    kids.push(button([glyph(home.locked ? 'key' : 'lock'), el('span', {}, t(home.locked ? 'housing.ui.go.unlock' : 'housing.ui.go.lock'))], 'btn-ghost small', () => act('lock', { locked: !home.locked })));
  }
  return kids.length ? el('div', { class: 'doorbar' }, ...kids) : null;
}

/** Redraws the page, keeping where each list was scrolled to. */
function render() {
  if (!v) return;
  const view = v;
  const { home, you } = view;
  const ten = view.tenancy;
  const mine = you.role === 'resident';
  const list = tabs(view);
  if (!list.some((x) => x.id === tab)) tab = list[0]?.id ?? 'papers';

  const scrolls = Array.from(root.querySelectorAll<HTMLElement>('[data-scroll]')).map((e) => [e.dataset.scroll!, e.scrollTop] as const);

  const vacant = home.status === 'vacant';
  const status = !vacant ? stamp(t('housing.ui.status.taken'), 'blue')
    : home.price > 0 && home.rent > 0 ? stamp(t('housing.ui.status.either'), 'amber')
    : home.price > 0 ? stamp(t('housing.ui.status.forSale'), 'amber')
    : home.rent > 0 ? stamp(t('housing.ui.status.toLet'), 'amber')
    : stamp(t('housing.ui.status.closed'), 'dim');
  const sub = vacant ? t('housing.ui.sub.vacant')
    : mine ? t('housing.ui.sub.yours')
    : home.resident ? t('housing.ui.sub.homeOf', { name: home.resident }) : t('housing.ui.sub.someone');
  const close = el('button', { class: 'x', type: 'button', title: t('housing.ui.close'), 'aria-label': t('housing.ui.close') }, glyph('close'));
  close.onclick = closeScreen;

  const nav = el('nav', { class: 'tabs', role: 'tablist' }, ...list.map((x, i) => {
    const b = el('button', { class: `tab${x.id === tab ? ' on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(x.id === tab), title: `${x.label} (${i + 1})` },
      glyph(x.icon), el('span', {}, x.label), x.badge ? el('em', { class: `badge${x.badge === '!' ? ' red' : ''}` }, x.badge) : null);
    b.onclick = () => switchTab(x.id);
    return b;
  }));

  const body = !ten ? (vacant ? offers(view) : visiting(view))
    : tab === 'keys' ? keysTab(view, ten, mine) : tab === 'book' ? bookTab(ten) : tab === 'deed' && mine ? deedTab(view, ten) : papersTab(view, ten, mine);
  const kind = ten ? 'papers' : 'notice';

  const card = el('div', { class: `house frame ${kind}` },
    el('header', {},
      el('div', { class: 'crest' }, glyph('home', '', true)),
      el('div', { class: 'titles' },
        el('div', { class: 'name' },
          el('h2', {}, nameOf(view)),
          status),
        el('div', { class: 'sub' },
          home.plate ? el('span', { class: 'street' }, home.label) : null,
          el('span', { class: 'lic' }, sub),
          vacant ? null : ribbon([glyph(home.locked ? 'lock' : 'key'), t(home.locked ? 'housing.ui.door.locked' : 'housing.ui.door.unlocked')], home.locked ? 'amber' : 'green'),
          ten && !mine ? ribbon(t('housing.ui.staffView'), 'blue') : null)),
      el('div', { class: 'wallet' },
        el('div', { class: 'purse' }, el('span', {}, t('housing.ui.purse')), purse(you.purse)),
        el('div', { class: 'purse' }, el('span', {}, t('housing.ui.vault')), purse(you.vault))),
      close),
    ornament(),
    list.length > 1 ? nav : null,
    el('div', { class: `body t-${ten ? tab : 'notice'}`, 'data-scroll': `body:${ten ? tab : 'notice'}` }, body),
    doorBar(view),
    el('footer', {}, el('div', { class: `note${note ? ` on ${note.kind}` : ''}`, role: 'status', 'aria-live': 'polite' }, note?.text ?? ''), busy ? el('div', { class: 'quill' }, glyph('wand')) : null),
  );
  const active = document.activeElement;
  const keep = active instanceof HTMLElement && root.contains(active) ? active.dataset.k : undefined;
  root.replaceChildren(el('div', { class: 'veil' }), card);
  for (const [k, top] of scrolls) { const e = root.querySelector<HTMLElement>(`[data-scroll="${k}"]`); if (e) e.scrollTop = top; }
  if (keep) root.querySelector<HTMLElement>(`[data-k="${keep}"]`)?.focus();
}

function switchTab(id: string) {
  if (id === tab) return;
  tab = id; arming = null; render();
}

function closeScreen() {
  if (root.classList.contains('leaving')) return;
  root.classList.add('leaving');
  setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); }, 200);
  send('close');
}

/** Is the player typing in one of the page's boxes? */
const typing = () => {
  const a = document.activeElement;
  return !!a && root.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA');
};

const take = (data: View) => {
  arming = null;
  v = data;
  const at = Date.parse(data.now);
  skew = Number.isFinite(at) ? at - Date.now() : 0;
};

on('open', (data: View) => {
  const fresh = !v || v.home.id !== data.home.id || root.hidden;
  if (fresh) { drafts.clear(); arming = null; note = null; tab = 'papers'; }
  take(data);
  held = null;
  busy = false;
  const wasHidden = root.hidden;
  root.hidden = false;
  render();
  if (wasHidden) { root.classList.add('entering'); setTimeout(() => root.classList.remove('entering'), 450); }
});
on('update', (data: View) => { if (root.hidden || data.home.id !== v?.home.id) return; busy = false; held = null; take(data); render(); });
// Someone else changed the home. Don't pull the page out from under a half-typed name: wait.
on('refresh', (data: View) => {
  if (!v || data.home.id !== v.home.id) return;
  if (!arming && typing()) { held = data; return; }
  held = null;
  take(data);
  render();
});
root.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!held || typing()) return;
    take(held); held = null;
    if (!busy) render();
  }, 0);
});
on('done', ({ message }: { message: string }) => {
  drafts.clear();
  busy = false;
  render();
  say(message, 'ok');
});
on('refused', ({ message, key }: { message?: string; key?: string }) => { busy = false; render(); say(message ?? t(key ?? 'housing.ui.didntWork'), 'err'); });
on('close', () => { root.hidden = true; held = null; });
onLanguage(() => { if (v && !root.hidden) render(); });

// "in 3 days" counts down by itself while the page is up.
setInterval(() => {
  if (root.hidden) return;
  for (const e of Array.from(root.querySelectorAll<HTMLElement>('.due-in'))) {
    const text = dueIn(e.dataset.due!);
    if (e.textContent !== text) e.textContent = text;
  }
}, 20_000);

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
  // 1-4 jump between the papers.
  const list = tabs(v);
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= list.length) { e.preventDefault(); switchTab(list[n - 1]!.id); }
});

send('ready');
export {};
