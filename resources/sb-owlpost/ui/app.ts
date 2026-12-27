import { $, el, glyph, language, on, onLanguage, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);
interface Item { name: string; label: string; count: number; slot: number }
interface Letter {
  id: number; from: string | null; name: string; subject: string; body: string;
  at: string; read: boolean; items: { label: string; count: number }[];
}
interface View {
  letters: Letter[]; people: { id: string; name: string }[]; items: Item[];
  limits: { body: number; subject: number }; maxStacks: number;
  postage: { letter: string; parcel: string };
}

const root = $('#post');
const tr = (key: string) => t('owlpost.' + key);
const when = (time: string) => new Date(time).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' });
let data: View | undefined;
let current = 0;
let writing = false;
let confirming = false;
let busy = false;
let notice = '';
let draft = { to: '', subject: '', body: '' };
const picked = new Map<number, Item>();

function button(key: string, action: () => void, gold = false) {
  const b = el('button', { class: 'btn ' + (gold ? 'btn-gold' : 'btn-ghost') }, tr(key));
  b.onclick = () => { if (!busy || key === 'close') action(); };
  return b;
}
function ask(action: string, input: unknown) {
  if (busy) return;
  busy = true;
  notice = '';
  send('owl-' + action, input);
}
function compose(to = '') {
  draft = { to, subject: '', body: '' };
  picked.clear();
  writing = true;
  confirming = false;
  current = 0;
  notice = '';
  render();
}
function list(v: View) {
  const nav = el('nav');
  if (!v.letters.length) nav.append(el('p', {}, tr('empty')));
  for (const l of v.letters) {
    const row = el('button', { class: 'row' + (l.id === current ? ' selected' : '') },
      el('strong', {}, !l.read && el('span', { title: tr('unread') }, '◆ '), l.name),
      el('span', {}, l.subject || l.body.slice(0, 65)),
      el('small', {}, when(l.at), l.items.length > 0 && el('span', { title: tr('parcel') }, glyph('box'), tr('parcel'))));
    row.onclick = () => {
      if (busy) return;
      writing = confirming = false;
      current = l.id;
      notice = '';
      if (!l.read) ask('read', { id: l.id });
      render();
    };
    nav.append(row);
  }
  return nav;
}
function read(l: Letter) {
  const paper = el('article', { class: 'paper' },
    el('small', {}, l.name + ' · ' + when(l.at)), el('h2', {}, l.subject || tr('untitled')),
    el('div', { class: 'body' }, l.body));
  const actions = el('footer');
  if (l.from) actions.append(button('reply', () => compose(l.from!), true));
  if (l.items.length) {
    paper.append(el('strong', {}, tr('parcel')), ...l.items.map((s) => el('div', {}, s.count + ' × ' + s.label)));
    actions.append(button('take', () => ask('collect', { id: l.id })));
  } else if (confirming) {
    actions.append(button('back', () => { confirming = false; render(); }),
      button('confirm', () => ask('delete', { id: l.id })));
  } else actions.append(button('remove', () => { confirming = true; render(); }));
  return el('section', {}, paper, actions);
}
function write(v: View) {
  const to = el('input', { list: 'people', placeholder: tr('address'), maxlength: '160' });
  const people = el('datalist', { id: 'people' }, ...v.people.map((p) => el('option', { value: p.id, label: p.name })));
  const subject = el('input', { placeholder: tr('subject'), maxlength: String(v.limits.subject), 'aria-label': tr('subject') });
  const body = el('textarea', { placeholder: tr('body'), maxlength: String(v.limits.body), 'aria-label': tr('body') });
  to.value = draft.to;
  subject.value = draft.subject;
  body.value = draft.body;
  const counter = el('small');
  const price = el('strong');
  const submit = button('send', () => ask('send', {
    ...draft, items: [...picked.values()].map(({ name, slot, count }) => ({ name, slot, count })),
  }), true);
  const sync = () => {
    draft = { to: to.value, subject: subject.value, body: body.value };
    counter.textContent = body.value.length + ' / ' + v.limits.body;
    price.textContent = tr('postage') + ' · ' + (picked.size ? v.postage.parcel : v.postage.letter);
    submit.disabled = busy || !draft.body.trim() || !draft.to.trim();
  };
  to.oninput = subject.oninput = body.oninput = sync;
  const paper = el('article', { class: 'paper draft' }, el('label', {}, tr('to'), to), people, subject, body, counter);
  if (v.items.length) {
    const choices = el('details', {}, el('summary', {}, tr('parcel') + ' · ' + t('owlpost.pick', { count: v.maxStacks })));
    const inputs = new Map<number, HTMLInputElement>();
    function limit() {
      for (const [slot, field] of inputs) field.disabled = !picked.has(slot) && picked.size >= v.maxStacks;
    }
    for (const item of v.items) {
      const qty = el('input', { type: 'number', min: '0', max: String(item.count), value: String(picked.get(item.slot)?.count ?? 0) });
      inputs.set(item.slot, qty);
      qty.oninput = () => {
        const count = Math.max(0, Math.min(item.count, Math.floor(Number(qty.value))));
        qty.value = String(count);
        if (count) picked.set(item.slot, { ...item, count });
        else picked.delete(item.slot);
        limit();
        sync();
      };
      choices.append(el('label', {}, item.label + ' × ' + item.count + '  (#' + item.slot + ')', qty));
    }
    limit();
    choices.open = picked.size > 0;
    paper.append(choices);
  }
  sync();
  return el('section', {}, paper, el('footer', {}, price, submit));
}
function unread(v: View) { return tr('letters') + ' · ' + tr('unread') + ' ' + v.letters.filter((l) => !l.read).length; }
function render() {
  if (root.hidden) return;
  const desk = el('main', { class: 'frame' },
    el('header', {}, glyph('scroll', 'crest', true), el('h1', {}, tr('title')), ornament(), button('close', () => send('owlClose'))));
  if (data) {
    const l = data.letters.find((r) => r.id === current);
    const side = el('aside', {}, button('compose', () => compose(), true), el('h3', { id: 'count' }, unread(data)), list(data));
    const page = writing ? write(data) : l ? read(l) : el('article', { class: 'paper welcome' },
      glyph('scroll', 'seal', true), el('h2', {}, tr('title')), el('p', {}, data.letters.length ? tr('letters') : tr('empty')),
      button('compose', () => compose(), true));
    desk.append(el('div', { class: 'columns' }, side, page));
  }
  desk.append(el('div', { class: 'notice', role: 'status' }, notice || (!data ? tr('loading') : '')));
  root.replaceChildren(desk);
}
on('owlOpen', () => { root.hidden = false; render(); });
on('owlLetters', (v: View) => {
  if (root.hidden) return;
  data = v;
  // An arrival should not interrupt typing or move the caret.
  if (writing && root.querySelector('nav')) {
    $('#count').textContent = unread(v);
    $('nav').replaceWith(list(v));
  } else render();
});
on('owlAnswer', (a: { ok: boolean; action: string; reason?: string }) => {
  busy = false;
  if (!a.ok) notice = a.reason || tr('failed');
  else if (a.action === 'send') { writing = false; notice = tr('sent'); }
  else if (a.action === 'delete') current = 0;
  confirming = false;
  render();
});
on('owlClose', () => {
  root.hidden = true;
  root.replaceChildren();
  data = undefined;
  current = 0;
  busy = writing = confirming = false;
  notice = '';
  picked.clear();
  draft = { to: '', subject: '', body: '' };
});
onLanguage(render);
window.addEventListener('keydown', (e) => {
  if (!root.hidden && e.key === 'Escape') { e.preventDefault(); send('owlClose'); }
});
send('ready');
