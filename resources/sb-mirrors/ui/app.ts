import { $, el, on, ornament, send, t, useLocales } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';

useLocales(locales);
type Contact = { peer: string; alias: string; known: string; blocked: number; saved: number };
type Line = { id: number; sender: string; recipient: string; author: string; sent: string; body: string };
type Glass = {
  id: string; contacts: Contact[]; unread: number; limit: number; lines: Line[];
  call?: { id: string; caller: string; callee: string; phase: string };
};
const root = $('#glass');
const tr = (key: string) => t('mirrors.' + key);
let data: Glass | undefined;
let tab = 'contacts', peer = '', draft = '', alias = '', pending = '', error = '', request = '';
let before = 0;
let dirty = false;
const contact = (id: string) => data?.contacts.find(c => c.peer === id);
const label = (id: string) => contact(id)?.alias || contact(id)?.known ||
  data?.lines.find(l => l.sender === id)?.author || id;
function select(id: string) {
  if (peer !== id) { draft = request = ''; alias = contact(id)?.alias ?? ''; }
  peer = id;
}
function ask(op: string, extra = {}) {
  if (pending || root.hidden) return;
  pending = op;
  for (const input of Array.from(root.querySelectorAll('input'))) input.readOnly = true;
  error = '';
  send('mirrorRequest', { op, ...extra });
}
function refresh() {
  if (pending) { dirty = true; return; }
  dirty = false;
  if (tab === 'contacts') ask('open');
  else ask('page', { before, ...(tab === 'thread' ? { peer } : {}) });
}
function go(next: string, id = peer) {
  if (pending) return;
  select(id);
  tab = next;
  before = 0;
  refresh();
}
function button(text: string, action: () => void, cls = '') {
  const b = el('button', { type: 'button', class: cls }, text);
  b.onclick = () => { if (!pending) action(); };
  return b;
}
function field(key: string, value: string, max: number, change: (s: string) => void) {
  const input = el('input', { placeholder: tr(key), 'aria-label': tr(key), maxlength: String(max), id: key, autocomplete: 'off' });
  input.value = value;
  input.oninput = () => change(input.value);
  return input;
}
const row = (...kids: HTMLElement[]) => el('div', { class: 'row' }, ...kids);
function glass(d: Glass) {
  const call = d.call;
  const incoming = call?.callee === d.id;
  const partner = call ? (incoming ? call.caller : call.callee) : peer;
  const ringing = call?.phase === 'ringing';
  const panel = el('section', { class: 'surface' },
    el('div', { class: 'stars', 'aria-hidden': 'true' }),
    el('div', { class: 'moon', 'aria-hidden': 'true' }, '✦'),
    el('small', {}, call ? tr(ringing ? 'ringing' : 'connected') : tr('title')),
    el('h1', {}, partner ? label(partner) : d.id), ornament(),
    el('p', {}, tr('written')));
  const controls = row();
  if (call) {
    const respond = (op: string) => ask(op, { call: call.id });
    if (ringing && incoming) controls.append(button(tr('answer'), () => respond('answer'), 'gold'),
      button(tr('decline'), () => respond('decline')));
    else {
      if (!ringing) controls.append(button(tr('write'), () => go('thread', partner), 'gold'));
      controls.append(button(tr('end'), () => respond('end')));
    }
  } else if (peer && !contact(peer)?.blocked) {
    controls.append(button(tr('call'), () => ask('call', { peer }), 'gold'));
  }
  panel.append(controls);
  const rim = el('div', { class: 'rim' + (ringing ? ' ring' : '') }, panel);
  for (let i = 0; i < 48; i++) {
    const stone = el('i', { 'aria-hidden': 'true' }, i % 6 ? '♦' : '✦');
    const angle = i * Math.PI / 24;
    stone.style.left = 50 + 48 * Math.sin(angle) + '%';
    stone.style.top = 50 - 48.5 * Math.cos(angle) + '%';
    rim.append(stone);
  }
  return el('aside', {}, rim, el('small', {}, tr('address') + '  ·  ' + d.id));
}
function draw() {
  if (!data || root.hidden) return;
  const d = data;
  const old = document.activeElement;
  const pos = old instanceof HTMLInputElement ? old.selectionStart : null;
  const book = el('article', {}, el('nav', {},
    button(tr('contacts'), () => go('contacts', ''), tab === 'contacts' ? 'chosen' : ''),
    button(tr('letters') + (d.unread ? ' · ' + d.unread : ''), () => go('letters', ''), tab !== 'contacts' ? 'chosen' : '')));
  const list = el('div', { class: 'list' });
  if (tab === 'contacts') {
    const address = field('address', peer, 16, s => { select(s.trim()); nickname.value = alias; });
    const nickname = field('alias', alias, 40, s => { alias = s; });
    book.append(row(address, nickname, button(tr('add'), () => ask('add', { peer, alias }), 'gold')));
    for (const c of d.contacts) {
      const b = button(label(c.peer), () => go('thread', c.peer), 'entry');
      b.prepend(el('em', {}, c.blocked ? '×' : label(c.peer).slice(0, 1).toUpperCase()));
      b.append(el('span', {}, c.blocked ? tr('blocked') : c.peer), el('b', {}, '›'));
      list.append(b);
    }
    if (!d.contacts.length) list.append(el('p', {}, tr('help')));
    book.append(list, button(tr('write'), () => { if (peer) go('thread'); else address.focus(); }, 'wide'));
  } else {
    const c = contact(peer);
    if (tab === 'thread') {
      book.append(row(button('‹ ' + label(peer), () => go('contacts'), 'back'),
        button(tr(c?.saved ? 'remove' : 'add'), () => ask(c?.saved ? 'remove' : 'add', { peer, alias })),
        button(tr(c?.blocked ? 'unblock' : 'block'), () => ask(c?.blocked ? 'unblock' : 'block', { peer }))));
    }
    for (const line of d.lines) {
      const mine = line.sender === d.id;
      const id = mine ? line.recipient : line.sender;
      const item = button('', () => go('thread', id), 'line');
      item.append(el('strong', {}, (mine ? '↗ ' : '↙ ') + label(id)),
        el('time', {}, new Date(line.sent).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })), el('p', {}, line.body));
      list.append(item);
    }
    if (!d.lines.length) list.append(el('p', {}, tr('empty')));
    book.append(list);
    const pages = row();
    if (before) pages.append(button(tr('latest'), () => go(tab)));
    if (d.lines.length === 25) pages.append(button(tr('older'), () => { before = d.lines.at(-1)!.id; refresh(); }));
    if (pages.childElementCount) book.append(pages);
    if (tab === 'thread' && !c?.blocked) {
      const input = field('write', draft, d.limit, s => { draft = s; request = ''; });
      const seal = () => {
        if (pending || !draft.trim()) return;
        request ||= Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        ask('send', { peer, body: draft, request });
      };
      input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) seal(); };
      book.append(row(input, button(tr('send'), seal, 'gold')));
    }
  }
  if (error) book.append(el('div', { role: 'alert' }, error));
  const exit = el('button', { class: 'exit' }, 'Esc  ×');
  exit.onclick = leave;
  root.replaceChildren(el('main', {}, glass(d), book, exit));
  if (old?.id && pos !== null) {
    const input = document.getElementById(old.id) as HTMLInputElement | null;
    input?.focus();
    input?.setSelectionRange(pos, pos);
  }
}
function leave() { root.hidden = true; send('mirrorLeave'); }
on('mirrorClosed', () => {
  root.hidden = true;
  root.replaceChildren();
  data = undefined;
  pending = peer = draft = alias = error = request = '';
  dirty = false;
  before = 0;
  tab = 'contacts';
});
on('mirrorOpen', () => { root.hidden = false; pending = 'open'; });
on('mirrorChanged', refresh);
on('mirrorReply', (result: Glass & { ok: boolean; reason?: string }) => {
  if (root.hidden) return;
  const op = pending;
  pending = '';
  if (!result.ok) {
    error = result.reason || tr('unavailable');
    if (!data) { leave(); return; }
  } else if (result.id) {
    const connected = result.call?.phase === 'connected' && data?.call?.phase !== 'connected';
    data = result;
    if (connected && result.call) {
      go('thread', result.call.caller === result.id ? result.call.callee : result.call.caller);
      return;
    }
  } else {
    if (op === 'send') { draft = request = ''; before = 0; }
    if (op === 'add' || op === 'remove') { select(''); tab = 'contacts'; before = 0; }
    refresh();
    return;
  }
  draw();
  if (dirty && result.ok) refresh();
});
window.addEventListener('keydown', e => { if (!root.hidden && e.key === 'Escape') leave(); });
send('ready');
