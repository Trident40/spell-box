/* sb-prophet's page. Two things live here: the paper (a broadsheet you read, bought at a newsstand
   or unfolded from the satchel) and the newsroom (where the staff write it). The client script
   opens one or the other with Web.emit('open'); every request goes back through send('call'). */

import { formatCoins, parseCoins } from '@spellbox/sdk';
import { $, el, glyph, language, on, onLanguage, send, t, translatePage, useLocales, type Kid } from '@spellbox/ui-kit';
import { locales } from '../locales/index.js';
import { teaser, wordCount, type Block, type BlockType, type Picture, type Run } from '../shared/article.js';

useLocales(locales);

/* ---------------- what the server sends ---------------- */

interface PaperArticle { ref: string; headline: string; strap: string; section: string; byline: string; lead: boolean; body: Block[]; pictures: Picture[] }
interface ShelfCopy { number: number; headline: string; date: string; price: number; owned: boolean }
interface PaperView {
  number: number; date: string; price: number; full: boolean; owned: boolean;
  articles: PaperArticle[];
  stand: { id: string; label: string } | null;
  shelf: ShelfCopy[];
  subscription: { on: boolean; owl: boolean } | null;
  purse: number;
}
type Status = 'draft' | 'submitted' | 'returned' | 'approved' | 'published' | 'spiked' | 'pulled';
interface Story { id: number; ref: string; headline: string; strap: string; section: string; byline: string; status: Status; note: string; reviewedBy: string; words: number; pictures: number; updatedAt: string; edition: number | null; mine: boolean }
interface FullStory extends Story { body: Block[]; picturesList: Picture[] }
interface EditionRow { number: number; headline: string; publishedAt: string; publishedBy: string; price: number; sold: number; pulled: boolean; pulledReason: string }
interface Staffer { citizenId: string; name: string; grade: number; gradeLabel: string; onDuty: boolean }
interface Newsroom {
  me: { name: string; powers: string[]; job: string; grade: string; barred: string | true | null };
  limits: { headline: number; strap: number; chars: number; pictures: number; caption: number; maxOpen: number; minArticles: number; maxArticles: number; maxPrice: number };
  hosts: string[];
  sections: string[];
  mine: Story[]; desk: Story[]; approved: Story[];
  editions: EditionRow[];
  nextNumber: number; cooldown: number; price: number;
  pay: { perArticle: number; leadBonus: number };
  till: number | null; subscribers: number | null;
  personnel: { job: string; grades: { grade: number; label: string }[]; staff: Staffer[]; nearby: { citizenId: string; name: string }[] } | null;
}

const root = $('#prophet');
const reader = root.querySelector('.reader') as HTMLElement;
const sheet = root.querySelector('.sheet') as HTMLElement;
const counter = root.querySelector('.counter') as HTMLElement;
const deskEl = root.querySelector('.desk') as HTMLElement;
const page = deskEl.querySelector('.page') as HTMLElement;

let mode: 'paper' | 'newsroom' = 'paper';
let busy = false;
let session = 0;
let selection = 0;
let teardown: ReturnType<typeof setTimeout> | undefined;

/* ---------------- talking to the client ---------------- */

let nextId = 1;
const waiting = new Map<number, (r: any) => void>();
function call<T = any>(name: string, input: unknown = {}): Promise<T> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, reason: t('prophet.ui.noAnswer') } as T); }, 12_000);
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r); });
    send('call', { id, name, input });
  });
}
on('reply', ({ id, result }: { id: number; result: unknown }) => { const done = waiting.get(id); waiting.delete(id); done?.(result); });

/* ---------------- little helpers ---------------- */

const money = (n: number) => formatCoins(n, 'long', language());
const short = (n: number) => formatCoins(n, 'short', language());
const locale = () => (language() === 'no' ? 'nb' : language());
const longDate = (iso: string) => { try { if (Number.isNaN(Date.parse(iso))) return ''; return new Date(iso).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); } catch { return iso.slice(0, 10); } };
const when = (iso: string) => { try { if (Number.isNaN(Date.parse(iso))) return ''; return new Date(iso).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso.slice(0, 16).replace('T', ' '); } };
const fill = (node: HTMLElement, ...kids: Kid[]) => node.replaceChildren(...(kids.filter(Boolean) as (Node | string)[]));
const sectionName = (id: string) => t(`prophet.section.${id}`);
const stamp = (text: string, colour: string) => el('span', { class: `sb-stamp ${colour}` }, text);
const ribbon = (text: string, colour = '', icon?: string) => el('span', { class: `sb-ribbon ${colour}` }, icon ? glyph(icon) : null, text);
const button = (label: string, cls: string, onClick: () => void, disabled = false, icon?: string) => {
  const b = el('button', { class: `btn ${cls}`, type: 'button' }, icon ? glyph(icon) : null, label);
  b.disabled = disabled;
  b.addEventListener('click', () => { if (!busy) onClick(); });
  return b;
};
const heading = (icon: string, title: string, sub?: string, ...extra: Kid[]) => el('header', { class: 'head' },
  el('div', { class: 'head-text' }, el('h2', {}, glyph(icon), title), sub ? el('p', {}, sub) : null),
  extra.some(Boolean) ? el('div', { class: 'head-actions' }, ...extra) : null);
const empty = (text: string, icon = 'note') => el('div', { class: 'empty' }, glyph(icon), el('span', {}, text));
const typing = (e: Event) => { const n = e.target as HTMLElement | null; return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable); };
const STATUS_COLOUR: Record<Status, string> = { draft: 'dim', submitted: 'blue', returned: 'amber', approved: 'green', published: 'green', spiked: 'red', pulled: 'red' };
const statusMark = (s: Status) => stamp(t(`prophet.status.${s}`), STATUS_COLOUR[s]);

/* ---------------- dialogs and toasts ---------------- */

let closeDialog: ((v: string | null) => void) | null = null;

/** A small sheet over the page (the game's browser has no prompt or confirm). Resolves with what was typed ("yes" without an input), or null. */
function dialog(opts: { title?: string; body: Kid[]; confirm?: string; input?: boolean | 'optional'; placeholder?: string; danger?: boolean; value?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    closeDialog?.(null);
    const box = el('input', { class: 'input', maxlength: '200', placeholder: opts.placeholder ?? '' }) as HTMLInputElement;
    box.value = opts.value ?? '';
    const done = (v: string | null) => { shade.classList.add('out'); setTimeout(() => shade.remove(), 160); closeDialog = null; resolve(v); };
    const yes = button(opts.confirm ?? t('prophet.ui.confirm'), opts.danger ? 'btn-gold danger' : 'btn-gold', () => {
      if (opts.input === true && !box.value.trim()) { box.focus(); return; }
      done(opts.input ? box.value.trim() || ' ' : 'yes');
    });
    const shade = el('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true' }, el('div', { class: 'ask-box frame' },
      opts.title ? el('h3', { class: 'ask-title' }, opts.title) : null,
      ...opts.body,
      opts.input ? box : null,
      el('div', { class: 'row end' }, button(t('prophet.ui.cancel'), 'btn-ghost', () => done(null)), yes),
    ));
    shade.addEventListener('mousedown', (e) => { if (e.target === shade) done(null); });
    if (opts.input) box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && closeDialog === done) { e.preventDefault(); yes.click(); }
    });
    closeDialog = done;
    root.append(shade);
    (opts.input ? box : yes).focus();
  });
}

function toast(text: string, kind: 'ok' | 'err' = 'ok') {
  const box = root.querySelector('.toasts') as HTMLElement;
  while (box.childElementCount >= 4) box.firstElementChild?.remove();
  const n = el('div', { class: `toast ${kind === 'ok' ? 'success' : 'error'}`, role: kind === 'err' ? 'alert' : 'status' }, glyph(kind === 'ok' ? 'check' : 'alert'), el('span', {}, text));
  box.append(n);
  setTimeout(() => n.classList.add('out'), kind === 'err' ? 5000 : 3600);
  setTimeout(() => n.remove(), kind === 'err' ? 5600 : 4200);
}

const why = (r: any) => r?.reason ?? t(r?.slow ? 'prophet.ui.slow' : 'prophet.ui.failed');

/** One request at a time. Shows why it failed, keeps a fresh newsroom when one comes back, and says the server's own words when it has some. */
async function act(name: string, input: unknown, success?: (r: any) => string): Promise<any> {
  if (busy) return null;
  const opened = session;
  busy = true;
  root.classList.add('busy');
  try {
    const r = await call(name, input);
    if (opened !== session) return null;
    if (!r?.ok) { toast(why(r), 'err'); return r; }
    if (r.state) room = r.state;
    const said = success ? success(r) : r.message;
    if (said) toast(said);
    return r;
  } finally {
    busy = false;
    root.classList.remove('busy');
  }
}

/* =====================================================================================
 * The paper
 * ===================================================================================== */

let paper: PaperView | null = null;
/** 0 is the front page; n is the n-th story, full length. */
let leaf = 0;
/** Opened from the newsroom's archive: closing goes back there. */
let fromNewsroom = false;

const runNodes = (runs: Run[]): Node[] => runs.map((r) => {
  let n: Node = document.createTextNode(r.text);
  if (r.i) n = el('em', {}, n);
  if (r.b) n = el('strong', {}, n);
  return n;
});
const TAG: Record<BlockType, 'p' | 'h3' | 'blockquote'> = { p: 'p', h: 'h3', q: 'blockquote' };
const bodyNodes = (body: Block[]): HTMLElement[] => body.map((b) => el(TAG[b.type], {}, ...runNodes(b.runs)));

/** A Prophet photograph: framed, a little faded, and never quite still. A picture that won't load leaves no hole. */
function photo(p: Picture, cls = ''): HTMLElement {
  const img = el('img', { src: p.url, alt: p.caption, referrerpolicy: 'no-referrer', draggable: 'false' });
  const fig = el('figure', { class: `photo ${cls}` }, el('div', { class: 'plate' }, img), p.caption ? el('figcaption', {}, p.caption) : null);
  img.addEventListener('error', () => fig.remove());
  return fig;
}

/** The first paragraphs of a story, up to about `max` letters, for the front page of a copy you own. */
function opening(body: Block[], max: number): Block[] {
  const out: Block[] = [];
  let left = max;
  for (const b of body) {
    if (b.type !== 'p') continue;
    const length = b.runs.reduce((n, r) => n + r.text.length, 0);
    if (length > left) { if (left > 160 || !out.length) out.push(...teaser([b], Math.max(left, 160))); break; }
    out.push(b);
    left -= length;
  }
  return out;
}

const ornamentRule = () => el('div', { class: 'rule-orn', 'aria-hidden': 'true' }, el('i'), el('b', {}, '❦'), el('i'));

function masthead(v: PaperView): HTMLElement {
  return el('header', { class: 'masthead' },
    el('div', { class: 'ears' },
      el('span', { class: 'ear' }, t('prophet.ui.ear.left')),
      el('h1', {}, t('prophet.masthead')),
      el('span', { class: 'ear' }, t('prophet.ui.ear.right')),
    ),
    el('div', { class: 'dateline' },
      el('span', {}, t('prophet.ui.issue', { number: v.number })),
      el('span', { class: 'date' }, longDate(v.date)),
      el('span', {}, v.price > 0 ? money(v.price) : t('prophet.ui.free')),
    ),
  );
}

function frontPage(v: PaperView): Kid[] {
  const [lead, ...rest] = v.articles;
  if (!lead) return [masthead(v), el('p', { class: 'blank' }, t('prophet.ui.blank'))];
  const open = (i: number) => { if (v.full) turn(i + 1); };
  const more = (i: number) => (v.full ? el('button', { class: 'continued', type: 'button' }, t('prophet.ui.continued', { page: i + 2 })) : null);
  const leadMore = more(0);
  leadMore?.addEventListener('click', () => open(0));
  const headline = el('h2', { class: `headline lead${lead.headline.length > 48 ? ' long' : ''}` }, lead.headline);
  if (v.full) { headline.classList.add('link'); headline.addEventListener('click', () => open(0)); }
  const leadBlock = el('section', { class: 'lead-story' },
    el('div', { class: 'kicker' }, sectionName(lead.section)),
    headline,
    lead.strap ? el('p', { class: 'strap' }, lead.strap) : null,
    el('div', { class: `lead-body${lead.pictures[0] ? ' with-photo' : ''}` },
      lead.pictures[0] ? photo(lead.pictures[0], 'moving') : null,
      el('div', { class: 'columns first' }, el('p', { class: 'byline' }, t('prophet.ui.by', { name: lead.byline })), ...bodyNodes(v.full ? opening(lead.body, 950) : lead.body), leadMore),
    ),
  );
  const cards = rest.map((a, i) => {
    const link = more(i + 1);
    const card = el('section', { class: `story-card${v.full ? ' link' : ''}` },
      el('div', { class: 'kicker' }, sectionName(a.section)),
      el('h3', { class: 'headline' }, a.headline),
      a.strap ? el('p', { class: 'strap' }, a.strap) : null,
      ...bodyNodes(v.full ? teaser(a.body, 200) : a.body),
      link,
    );
    if (v.full) card.addEventListener('click', () => open(i + 1));
    return card;
  });
  return [
    masthead(v), leadBlock,
    cards.length ? ornamentRule() : null,
    cards.length ? el('div', { class: `cards n${Math.min(cards.length, 4)}` }, ...cards) : null,
    !v.full ? el('p', { class: 'sealed' }, glyph('lock'), t('prophet.ui.sealed')) : null,
  ];
}

function storyPage(v: PaperView, a: PaperArticle, n: number): Kid[] {
  const [first, ...others] = a.pictures;
  return [
    el('header', { class: 'running-head' },
      el('span', {}, t('prophet.masthead')),
      el('span', {}, t('prophet.ui.issue', { number: v.number })),
      el('span', {}, t('prophet.ui.pageOf', { page: n + 1, pages: v.articles.length + 1 })),
    ),
    el('div', { class: 'kicker' }, sectionName(a.section)),
    el('h2', { class: `headline${a.headline.length > 48 ? ' long' : ''}` }, a.headline),
    a.strap ? el('p', { class: 'strap' }, a.strap) : null,
    el('p', { class: 'byline' }, t('prophet.ui.by', { name: a.byline })),
    ornamentRule(),
    first ? photo(first, 'moving wide') : null,
    el('div', { class: 'columns first full' }, ...bodyNodes(a.body)),
    others.length ? el('div', { class: 'gallery' }, ...others.map((p) => photo(p, 'moving'))) : null,
    el('div', { class: 'endmark', 'aria-hidden': 'true' }, '❧'),
  ];
}

function drawCounter(v: PaperView) {
  const kids: Kid[] = [];
  const pages = v.full ? v.articles.length + 1 : 1;
  if (pages > 1) {
    const prev = button(t('prophet.ui.prev'), 'btn-ghost small', () => turn(leaf - 1), leaf === 0);
    const next = button(t('prophet.ui.next'), 'btn-ghost small', () => turn(leaf + 1), leaf >= pages - 1);
    kids.push(el('div', { class: 'pager' }, prev, el('span', { class: 'folio' }, t('prophet.ui.pageOf', { page: leaf + 1, pages })), next));
  }
  if (v.stand) {
    const current = v.shelf.find((s) => s.number === v.number);
    if (current && !v.owned) {
      const can = v.purse >= v.price;
      const buy = button(v.price > 0 ? t('prophet.ui.buy', { price: short(v.price) }) : t('prophet.ui.take'), 'btn-gold', async () => {
        const r = await act('buy', { stand: v.stand!.id, edition: v.number, pay: can ? 'purse' : 'gringotts' });
        if (r?.ok && r.view) { paper = r.view; leaf = 0; drawPaper(true); }
      }, false, 'coins');
      kids.push(el('div', { class: 'buy' }, buy, el('span', { class: 'purse' }, t(can ? 'prophet.ui.purse' : 'prophet.ui.fromVault', { amount: short(v.purse) }))));
    } else if (v.owned) kids.push(el('div', { class: 'buy' }, ribbon(t('prophet.ui.yours'), 'green', 'check')));
    if (v.shelf.length > 1) {
      kids.push(el('div', { class: 'shelf' }, el('span', { class: 'shelf-label' }, t('prophet.ui.shelf')), ...v.shelf.map((s) => {
        const b = el('button', { class: `copy${s.number === v.number ? ' on' : ''}`, type: 'button', title: s.headline }, t('prophet.ui.issueShort', { number: s.number }), s.owned ? glyph('check') : null);
        b.addEventListener('click', () => { if (s.number !== v.number) void openEdition(s.number, v.stand!.id); });
        return b;
      })));
    }
    if (v.subscription) {
      const sub = v.subscription;
      const b = button(t(sub.on ? 'prophet.ui.owlStop' : 'prophet.ui.owlStart'), 'btn-ghost small', async () => {
        const r = await act('subscribe', { on: !sub.on });
        if (r?.ok && paper?.subscription) { paper.subscription.on = r.on; drawCounter(paper); }
      }, false, 'mail');
      b.title = t('prophet.ui.owlHint');
      kids.push(el('div', { class: 'owl' }, b));
    }
  } else if (v.shelf.length > 1) {
    kids.push(el('div', { class: 'shelf' }, el('span', { class: 'shelf-label' }, t('prophet.ui.yourCopies')), ...v.shelf.map((s) => {
      const b = el('button', { class: `copy${s.number === v.number ? ' on' : ''}`, type: 'button', title: s.headline }, t('prophet.ui.issueShort', { number: s.number }));
      b.addEventListener('click', () => { if (s.number !== v.number) void openEdition(s.number, null); });
      return b;
    })));
  }
  if (fromNewsroom) kids.push(button(t('prophet.ui.backToNewsroom'), 'btn-ghost small', () => showNewsroom(), false, 'goto'));
  fill(counter, ...kids);
  counter.hidden = !kids.some(Boolean);
}

async function openEdition(number: number, stand: string | null) {
  if (busy) return;
  const opened = session;
  busy = true;
  try {
    const request = ++selection;
    const r = await call('read', { edition: number, ...(stand ? { stand } : {}) });
    if (request !== selection) return;
    if (!r?.ok) { toast(why(r), 'err'); return; }
    paper = r.view;
    leaf = 0;
    drawPaper(true);
  } finally { busy = false; }
}

function turn(to: number) {
  if (!paper) return;
  const pages = paper.full ? paper.articles.length + 1 : 1;
  const next = Math.max(0, Math.min(pages - 1, to));
  if (next === leaf) return;
  const forward = next > leaf;
  leaf = next;
  drawPaper(false, forward ? 'turn-forward' : 'turn-back');
}

function drawPaper(fresh = false, motion = '') {
  if (!paper) return;
  const v = paper;
  const a = leaf > 0 ? v.articles[leaf - 1] : undefined;
  sheet.className = `sheet ${a ? 'inside' : 'front'}`;
  fill(sheet, ...(a ? storyPage(v, a, leaf) : frontPage(v)));
  sheet.scrollTop = 0;
  drawCounter(v);
  const cls = fresh ? 'unfold' : motion;
  if (cls) { void sheet.offsetWidth; sheet.classList.add(cls); }
}

/* =====================================================================================
 * The newsroom
 * ===================================================================================== */

type Tab = 'stories' | 'desk' | 'press' | 'archive' | 'staff' | 'office';
let room: Newsroom | null = null;
let tab: Tab = 'stories';
const can = (power: string) => !!room?.me.powers.includes(power);

const TABS: { id: Tab; icon: string; show: () => boolean; count?: () => number }[] = [
  { id: 'stories', icon: 'note', show: () => can('write') || !!room?.mine.length },
  { id: 'desk', icon: 'document', show: () => can('review'), count: () => room?.desk.length ?? 0 },
  { id: 'press', icon: 'scroll', show: () => can('publish'), count: () => room?.approved.length ?? 0 },
  { id: 'archive', icon: 'book', show: () => true },
  { id: 'staff', icon: 'users', show: () => !!room?.personnel },
  { id: 'office', icon: 'coins', show: () => can('manage') },
];
const tabsFor = () => TABS.filter((x) => x.show());

/** What is open on top of a tab: the write page, a story on the editors' desk, or an old edition. */
type Over = { kind: 'write'; draft: Draft } | { kind: 'proof'; story: FullStory } | { kind: 'edition'; edition: EditionRow; stories: Story[] } | null;
let over: Over = null;

async function leave(): Promise<boolean> {
  if (over?.kind !== 'write' || !over.draft.dirty) return true;
  return (await dialog({ title: t('prophet.ui.unsaved.title'), body: [el('p', {}, t('prophet.ui.unsaved.body'))], confirm: t('prophet.ui.unsaved.leave'), danger: true })) !== null;
}

async function go(to: Tab) {
  if (to === tab && !over) return;
  if (!(await leave())) return;
  over = null;
  tab = to;
  drawRoom(true);
}

function drawRail() {
  if (!room) return;
  const me = deskEl.querySelector('.me') as HTMLElement;
  fill(me,
    el('div', { class: 'name' }, room.me.name),
    room.me.grade ? el('div', { class: 'grade' }, room.me.grade) : null,
    can('mod') && !room.me.grade ? ribbon(t('prophet.ui.serverStaff'), 'red', 'gavel') : null,
    room.me.barred ? ribbon(t('prophet.ui.barred'), 'red', 'lock') : null,
  );
  const nav = deskEl.querySelector('.tabs') as HTMLElement;
  const tabs = tabsFor();
  fill(nav, ...tabs.map((x, i) => {
    const count = x.count?.() ?? 0;
    const b = el('button', { class: `tab${tab === x.id ? ' on' : ''}`, type: 'button', title: `${t(`prophet.ui.tab.${x.id}`)} (${i + 1})` },
      glyph(x.icon), el('span', { class: 'label' }, t(`prophet.ui.tab.${x.id}`)), count ? el('span', { class: 'sb-seal' }, String(count)) : el('kbd', {}, String(i + 1)));
    if (tab === x.id) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => void go(x.id));
    return b;
  }));
  (deskEl.querySelector('.keys') as HTMLElement).textContent = t('prophet.ui.keys', { count: tabs.length });
}

const storyRow = (s: Story, onOpen: () => void, ...extra: Kid[]) => {
  const row = el('div', { class: 'story-row', tabindex: '0' },
    el('div', { class: 'story-main' },
      el('div', { class: 'story-title' }, s.headline || t('prophet.ui.untitled')),
      el('div', { class: 'story-meta' },
        el('span', {}, sectionName(s.section)), el('span', {}, t('prophet.ui.words', { count: s.words })),
        s.mine ? null : el('span', {}, t('prophet.ui.by', { name: s.byline })),
        el('span', {}, when(s.updatedAt)),
        s.edition ? el('span', {}, t('prophet.ui.issueShort', { number: s.edition })) : null,
      ),
      s.note && (s.status === 'returned' || s.status === 'spiked' || s.status === 'pulled') ? el('div', { class: 'story-note' }, glyph('chat'), el('span', {}, t('prophet.ui.editorSays', { name: s.reviewedBy, note: s.note }))) : null,
    ),
    el('div', { class: 'story-side' }, statusMark(s.status), ...extra),
  );
  row.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('button')) onOpen(); });
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === row) onOpen(); });
  return row;
};

/* ---------------- my stories ---------------- */

function drawStories() {
  const r = room!;
  const open = r.mine.filter((s) => ['draft', 'returned', 'submitted', 'approved'].includes(s.status));
  const done = r.mine.filter((s) => !open.includes(s));
  const write = can('write');
  fill(page,
    heading('note', t('prophet.ui.stories.title'), t('prophet.ui.stories.sub', { count: open.length, max: r.limits.maxOpen }),
      write ? button(t('prophet.ui.newStory'), 'btn-gold', () => startWriting(null), open.length >= r.limits.maxOpen, 'plus') : null),
    r.me.barred ? el('div', { class: 'banner red' }, glyph('lock'), el('span', {}, typeof r.me.barred === 'string' ? t('prophet.ui.barredWhy', { reason: r.me.barred }) : t('prophet.ui.barredPlain'))) : null,
    open.length ? el('div', { class: 'list' }, ...open.map((s) => storyRow(s, () => void openMine(s)))) : empty(t(write ? 'prophet.ui.stories.none' : 'prophet.ui.stories.noneRead')),
    done.length ? el('h3', { class: 'sub-head' }, t('prophet.ui.stories.past')) : null,
    done.length ? el('div', { class: 'list' }, ...done.map((s) => storyRow(s, () => void openMine(s)))) : null,
  );
}

async function fetchStory(id: number, request: number): Promise<FullStory | null> {
  const r = await call('story', { id });
  if (request !== selection) return null;
  if (!r?.ok) { toast(why(r), 'err'); return null; }
  return r.story as FullStory;
}

async function openMine(s: Story) {
  const request = ++selection;
  const full = await fetchStory(s.id, request);
  if (request !== selection || full?.id !== s.id) return;
  if ((s.status === 'draft' || s.status === 'returned') && can('write')) startWriting(full);
  else { over = { kind: 'proof', story: full }; drawRoom(true); }
}

/* ---------------- the write page ---------------- */

interface Draft { id: number | null; headline: string; strap: string; section: string; body: Block[]; pictures: Picture[]; status: Status | null; note: string; reviewedBy: string; editing: boolean; dirty: boolean }

function startWriting(s: FullStory | null, editing = false) {
  over = {
    kind: 'write',
    draft: s
      ? { id: s.id, headline: s.headline, strap: s.strap, section: s.section, body: s.body, pictures: s.picturesList.map((p) => ({ ...p })), status: s.status, note: s.note, reviewedBy: s.reviewedBy, editing, dirty: false }
      : { id: null, headline: '', strap: '', section: room?.sections[0] ?? 'news', body: [], pictures: [], status: null, note: '', reviewedBy: '', editing: false, dirty: false },
  };
  drawRoom(true);
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'LI', 'UL', 'OL', 'SECTION', 'ARTICLE']);

/** Reads the write box back into blocks: whatever the browser made of the typing, only paragraphs, crossheads, quotes, bold and italic come out. */
function readBody(box: HTMLElement): Block[] {
  const out: Block[] = [];
  let cur: Block | null = null;
  const flush = () => { if (cur && cur.runs.some((r) => r.text.trim())) out.push(cur); cur = null; };
  const walk = (node: Node, type: BlockType, b: boolean, i: boolean) => {
    if (node.nodeType === 3) {
      const text = (node.textContent ?? '').replace(/\u00a0/g, ' ');
      if (!text) return;
      cur ??= { type, runs: [] };
      cur.runs.push({ text, ...(b ? { b: true as const } : {}), ...(i ? { i: true as const } : {}) });
      return;
    }
    if (node.nodeType !== 1) return;
    const e = node as HTMLElement;
    const tag = e.tagName;
    if (tag === 'BR') { flush(); return; }
    const weight = e.style?.fontWeight ?? '';
    const nb = b || tag === 'B' || tag === 'STRONG' || weight === 'bold' || Number(weight) >= 600;
    const ni = i || tag === 'I' || tag === 'EM' || e.style?.fontStyle === 'italic';
    if (BLOCK_TAGS.has(tag)) {
      flush();
      const inner: BlockType = /^H\d$/.test(tag) ? 'h' : tag === 'BLOCKQUOTE' ? 'q' : type;
      for (const c of Array.from(e.childNodes)) walk(c, inner, nb, ni);
      flush();
      return;
    }
    for (const c of Array.from(e.childNodes)) walk(c, type, nb, ni);
  };
  for (const c of Array.from(box.childNodes)) walk(c, 'p', false, false);
  flush();
  return out;
}

function drawWrite(d: Draft) {
  const r = room!;
  const mark = () => { d.dirty = true; };
  const headline = el('input', { class: 'input headline-in', maxlength: String(r.limits.headline), placeholder: t('prophet.ui.write.headline') }) as HTMLInputElement;
  headline.value = d.headline;
  const strap = el('input', { class: 'input strap-in', maxlength: String(r.limits.strap), placeholder: t('prophet.ui.write.strap') }) as HTMLInputElement;
  strap.value = d.strap;
  const section = el('select', { class: 'input section-in' }, ...r.sections.map((s) => { const o = el('option', { value: s }, sectionName(s)); if (s === d.section) o.selected = true; return o; })) as HTMLSelectElement;
  const box = el('div', { class: 'write-box', contenteditable: 'true', spellcheck: 'true', role: 'textbox', 'aria-multiline': 'true', 'data-placeholder': t('prophet.ui.write.body') });
  fill(box, ...bodyNodes(d.body));
  const count = el('span', { class: 'count' });
  const recount = () => {
    const body = readBody(box);
    const chars = body.reduce((n, b) => n + b.runs.reduce((m, x) => m + x.text.length, 0), 0);
    count.textContent = t('prophet.ui.write.count', { words: wordCount(body), chars, max: r.limits.chars });
    count.classList.toggle('over', chars > r.limits.chars);
    box.classList.toggle('blank', !box.textContent?.trim());
  };
  let timer = 0;
  box.addEventListener('input', () => { mark(); clearTimeout(timer); timer = window.setTimeout(recount, 200); });
  // Pasted text comes in plain: no fonts, colours or pictures from wherever it was copied.
  box.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    document.execCommand('insertText', false, text);
  });
  box.addEventListener('drop', (e) => e.preventDefault());
  for (const n of [headline, strap, section]) n.addEventListener('input', mark);
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* an engine without it still types */ }

  const tool = (label: string, title: string, run: () => void, cls = '') => {
    const b = el('button', { class: `tool ${cls}`, type: 'button', title }, label);
    // mousedown, so the selection in the write box isn't lost to the button
    b.addEventListener('mousedown', (e) => { e.preventDefault(); box.focus(); run(); mark(); recount(); });
    return b;
  };
  const format = (tag: string) => () => document.execCommand('formatBlock', false, tag);
  const tools = el('div', { class: 'tools', role: 'toolbar' },
    tool('B', t('prophet.ui.write.bold'), () => document.execCommand('bold'), 'bold'),
    tool('I', t('prophet.ui.write.italic'), () => document.execCommand('italic'), 'italic'),
    el('i', { class: 'sep' }),
    tool('¶', t('prophet.ui.write.para'), format('p')),
    tool(t('prophet.ui.write.crossShort'), t('prophet.ui.write.cross'), format('h3'), 'wide'),
    tool('“ ”', t('prophet.ui.write.quote'), format('blockquote')),
    count,
  );

  /* pictures */
  const pics = el('div', { class: 'pics' });
  const drawPics = () => {
    fill(pics, ...d.pictures.map((p, i) => {
      const url = el('input', { class: 'input', maxlength: '500', placeholder: t('prophet.ui.write.picLink') }) as HTMLInputElement;
      url.value = p.url;
      const cap = el('input', { class: 'input', maxlength: String(r.limits.caption), placeholder: t('prophet.ui.write.picCaption') }) as HTMLInputElement;
      cap.value = p.caption;
      const thumb = el('div', { class: 'thumb' });
      const show = () => {
        const link = url.value.trim();
        thumb.replaceChildren();
        if (!/^https:\/\//i.test(link)) return;
        const img = el('img', { src: link, alt: '', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', () => thumb.replaceChildren(glyph('alert')));
        thumb.append(img);
      };
      url.addEventListener('input', () => { p.url = url.value; mark(); });
      url.addEventListener('change', show);
      cap.addEventListener('input', () => { p.caption = cap.value; mark(); });
      show();
      const off = el('button', { class: 'tool', type: 'button', title: t('prophet.ui.write.picRemove') }, '×');
      off.addEventListener('click', () => { d.pictures.splice(i, 1); mark(); drawPics(); });
      return el('div', { class: 'pic' }, thumb, el('div', { class: 'pic-fields' }, url, cap), off);
    }),
    d.pictures.length < r.limits.pictures ? button(t('prophet.ui.write.picAdd'), 'btn-ghost small', () => { d.pictures.push({ url: '', caption: '' }); drawPics(); }, false, 'plus') : null,
    el('p', { class: 'hint' }, r.hosts.length ? t('prophet.ui.write.picHosts', { hosts: r.hosts.join(', ') }) : t('prophet.ui.write.picHint')));
  };
  if (r.limits.pictures > 0) drawPics();

  const gather = () => {
    d.headline = headline.value; d.strap = strap.value; d.section = section.value; d.body = readBody(box);
    return { id: d.id, headline: d.headline, strap: d.strap, section: d.section, body: d.body, pictures: d.pictures.filter((p) => p.url.trim()) };
  };
  const save = async (submit: boolean) => {
    if (submit && !d.editing && !(await dialog({ title: t('prophet.ui.write.handInTitle'), body: [el('p', {}, t('prophet.ui.write.handInBody'))], confirm: t('prophet.ui.write.handIn') }))) return;
    const res = await act('save', { ...gather(), submit });
    if (!res?.ok) return;
    d.id = res.id;
    d.dirty = false;
    if (submit || d.editing) { over = null; if (d.editing) tab = 'desk'; }
    drawRoom(!!over === false);
  };
  const preview = () => {
    const g = gather();
    over = { kind: 'proof', story: { id: d.id ?? -1, ref: '', headline: g.headline, strap: g.strap, section: g.section, byline: room!.me.name, status: d.status ?? 'draft', note: '', reviewedBy: '', words: wordCount(g.body), pictures: g.pictures.length, updatedAt: new Date().toISOString(), edition: null, mine: true, body: g.body, picturesList: g.pictures } };
    previewOf = d;
    drawRoom(true);
  };

  fill(page,
    heading('note', t(d.editing ? 'prophet.ui.write.editing' : d.id ? 'prophet.ui.write.titleEdit' : 'prophet.ui.write.title'), t('prophet.ui.write.sub'),
      button(t('prophet.ui.back'), 'btn-ghost small', async () => { if (await leave()) { over = null; drawRoom(true); } }, false, 'goto')),
    d.status === 'returned' && d.note ? el('div', { class: 'banner amber' }, glyph('chat'), el('span', {}, t('prophet.ui.editorSays', { name: d.reviewedBy, note: d.note }))) : null,
    el('div', { class: 'write' },
      el('div', { class: 'write-top' }, section, headline),
      strap,
      tools, box,
      r.limits.pictures > 0 ? el('h3', { class: 'sub-head' }, t('prophet.ui.write.pictures')) : null,
      r.limits.pictures > 0 ? pics : null,
    ),
    el('div', { class: 'row end sticky' },
      button(t('prophet.ui.write.preview'), 'btn-ghost', preview, false, 'eye'),
      d.editing ? null : button(t('prophet.ui.write.save'), 'btn-ghost', () => void save(false), false, 'check'),
      d.editing ? button(t('prophet.ui.write.saveChanges'), 'btn-gold', () => void save(false), false, 'check')
        : button(t('prophet.ui.write.handIn'), 'btn-gold', () => void save(true), false, 'mail'),
    ),
  );
  recount();
  if (!d.headline) headline.focus();
}
/** The draft a preview came from, so Back returns to the write page with nothing lost. */
let previewOf: Draft | null = null;

/* ---------------- a proof: one story as it will print, with the editors' buttons ---------------- */

function drawProof(s: FullStory) {
  const back = () => {
    if (previewOf) { over = { kind: 'write', draft: previewOf }; previewOf = null; } else over = null;
    drawRoom(true);
  };
  const review = async (action: 'approve' | 'return' | 'spike') => {
    let note = '';
    if (action !== 'approve') {
      const typed = await dialog({
        title: t(`prophet.ui.proof.${action}Title`), body: [el('p', {}, t(`prophet.ui.proof.${action}Body`, { name: s.byline }))],
        input: action === 'return' ? true : 'optional', placeholder: t('prophet.ui.proof.note'), confirm: t(`prophet.ui.proof.${action}`), danger: action === 'spike',
      });
      if (typed === null) return;
      note = typed.trim();
    }
    const r = await act('review', { id: s.id, action, note }, () => t(`prophet.ui.proof.${action}Done`));
    if (r?.ok) { over = null; drawRoom(true); }
  };
  const isPreview = !!previewOf;
  const mine = s.mine && !isPreview;
  const actions: Kid[] = [];
  if (!isPreview && can('review') && (s.status === 'submitted' || s.status === 'approved')) {
    actions.push(button(t('prophet.ui.proof.edit'), 'btn-ghost', () => { previewOf = null; startWriting(s, true); }, false, 'note'));
    actions.push(button(t('prophet.ui.proof.spike'), 'btn-ghost danger', () => void review('spike'), false, 'close'));
    actions.push(button(t('prophet.ui.proof.return'), 'btn-ghost', () => void review('return'), false, 'undo'));
    if (s.status === 'submitted') actions.push(button(t('prophet.ui.proof.approve'), 'btn-gold', () => void review('approve'), false, 'check'));
  }
  if (mine && (s.status === 'submitted' || s.status === 'spiked')) {
    actions.push(button(t(s.status === 'submitted' ? 'prophet.ui.proof.takeBack' : 'prophet.ui.proof.bin'), 'btn-ghost', async () => {
      const r = await act('discard', { id: s.id });
      if (r?.ok) { over = null; drawRoom(true); }
    }, false, s.status === 'submitted' ? 'undo' : 'close'));
  }
  const pics = s.picturesList;
  fill(page,
    heading('document', t(isPreview ? 'prophet.ui.proof.preview' : 'prophet.ui.proof.title'), isPreview ? t('prophet.ui.proof.previewSub') : `${s.ref} · ${t('prophet.ui.words', { count: s.words })}`,
      isPreview ? null : statusMark(s.status), button(t('prophet.ui.back'), 'btn-ghost small', back, false, 'goto')),
    s.note && !isPreview && s.status !== 'approved' && s.status !== 'published' && s.status !== 'submitted' ? el('div', { class: 'banner amber' }, glyph('chat'), el('span', {}, t('prophet.ui.editorSays', { name: s.reviewedBy, note: s.note }))) : null,
    el('div', { class: 'proof sheet inside' },
      el('div', { class: 'kicker' }, sectionName(s.section)),
      el('h2', { class: `headline${s.headline.length > 48 ? ' long' : ''}` }, s.headline || t('prophet.ui.untitled')),
      s.strap ? el('p', { class: 'strap' }, s.strap) : null,
      el('p', { class: 'byline' }, t('prophet.ui.by', { name: s.byline })),
      ornamentRule(),
      pics[0] ? photo(pics[0], 'moving wide') : null,
      el('div', { class: 'columns first full' }, ...bodyNodes(s.body)),
      pics.length > 1 ? el('div', { class: 'gallery' }, ...pics.slice(1).map((p) => photo(p, 'moving'))) : null,
    ),
    actions.length ? el('div', { class: 'row end sticky' }, ...actions) : null,
  );
}

/* ---------------- the editors' desk ---------------- */

async function openProof(s: Story) {
  const request = ++selection;
  const full = await fetchStory(s.id, request);
  if (request !== selection || full?.id !== s.id) return;
  previewOf = null;
  over = { kind: 'proof', story: full };
  drawRoom(true);
}

function drawDesk() {
  const r = room!;
  fill(page,
    heading('document', t('prophet.ui.desk.title'), t('prophet.ui.desk.sub')),
    r.desk.length ? el('div', { class: 'list' }, ...r.desk.map((s) => storyRow(s, () => void openProof(s)))) : empty(t('prophet.ui.desk.none'), 'check'),
  );
}

/* ---------------- going to press ---------------- */

/** The running order for the next edition: ids of approved stories, front page first. Stories left out stay approved. */
let lineup: number[] | null = null;

function drawPress() {
  const r = room!;
  const known = new Set(r.approved.map((s) => s.id));
  // Keep the order the editor made; new approvals join at the end, up to a full edition.
  lineup = (lineup ?? []).filter((id) => known.has(id));
  if (!pressTouched) for (const s of r.approved) if (!lineup.includes(s.id) && lineup.length < r.limits.maxArticles) lineup.push(s.id);
  const order = lineup;
  const inOrder = order.map((id) => r.approved.find((s) => s.id === id)!);
  const left = r.approved.filter((s) => !order.includes(s.id));
  const move = (id: number, by: number) => {
    const i = order.indexOf(id), j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    pressTouched = true;
    drawPress();
  };
  const small = (label: string, title: string, run: () => void, disabled = false) => { const b = el('button', { class: 'tool', type: 'button', title }, label); b.disabled = disabled; b.addEventListener('click', run); return b; };
  const ready = order.length >= r.limits.minArticles && r.cooldown <= 0;
  const send = button(t('prophet.ui.press.publish', { number: r.nextNumber }), 'btn-gold', async () => {
    const lead = inOrder[0]!;
    if (!(await dialog({ title: t('prophet.ui.press.confirmTitle', { number: r.nextNumber }), body: [el('p', {}, t('prophet.ui.press.confirmBody', { count: order.length, headline: lead.headline, price: short(r.price) }))], confirm: t('prophet.ui.press.confirm') }))) return;
    const res = await act('publish', { order });
    if (res?.ok) { lineup = null; pressTouched = false; tab = 'archive'; drawRoom(true); }
  }, !ready, 'scroll');
  fill(page,
    heading('scroll', t('prophet.ui.press.title', { number: r.nextNumber }), t('prophet.ui.press.sub', { min: r.limits.minArticles, max: r.limits.maxArticles }), send),
    r.cooldown > 0 ? el('div', { class: 'banner amber' }, glyph('hourglass'), el('span', {}, t('prophet.ui.press.cooldown', { minutes: Math.ceil(r.cooldown / 60) }))) : null,
    el('div', { class: 'press-facts' },
      el('div', {}, el('b', {}, t('prophet.ui.press.price')), el('span', {}, r.price > 0 ? money(r.price) : t('prophet.ui.free'))),
      el('div', {}, el('b', {}, t('prophet.ui.press.fee')), el('span', {}, t('prophet.ui.press.feeLine', { each: short(r.pay.perArticle), lead: short(r.pay.leadBonus) }))),
    ),
    inOrder.length ? el('div', { class: 'list' }, ...inOrder.map((s, i) => storyRow(s, () => void openProof(s),
      i === 0 ? ribbon(t('prophet.ui.press.front'), 'gold', 'star') : el('span', { class: 'folio' }, t('prophet.ui.press.page', { page: i + 1 })),
      el('div', { class: 'movers' },
        small('↑', t('prophet.ui.press.up'), () => move(s.id, -1), i === 0),
        small('↓', t('prophet.ui.press.down'), () => move(s.id, 1), i === inOrder.length - 1),
        small('×', t('prophet.ui.press.hold'), () => { order.splice(order.indexOf(s.id), 1); pressTouched = true; drawPress(); }),
      ),
    ))) : empty(t('prophet.ui.press.none')),
    left.length ? el('h3', { class: 'sub-head' }, t('prophet.ui.press.held')) : null,
    left.length ? el('div', { class: 'list' }, ...left.map((s) => storyRow(s, () => void openProof(s),
      small('+', t('prophet.ui.press.add'), () => { order.push(s.id); pressTouched = true; drawPress(); }, order.length >= r.limits.maxArticles)))) : null,
  );
}
let pressTouched = false;

/* ---------------- the archive ---------------- */

async function openArchive(e: EditionRow) {
  const request = ++selection;
  const r = await call('edition', { number: e.number });
  if (request !== selection) return;
  if (!r?.ok) { toast(why(r), 'err'); return; }
  over = { kind: 'edition', edition: r.edition, stories: r.articles };
  drawRoom(true);
}

function drawArchive() {
  const r = room!;
  fill(page,
    heading('book', t('prophet.ui.archive.title'), t('prophet.ui.archive.sub')),
    r.editions.length ? el('div', { class: 'list' }, ...r.editions.map((e) => {
      const row = el('div', { class: 'story-row', tabindex: '0' },
        el('div', { class: 'issue-no' }, t('prophet.ui.issueShort', { number: e.number })),
        el('div', { class: 'story-main' },
          el('div', { class: 'story-title' }, e.headline),
          el('div', { class: 'story-meta' }, el('span', {}, when(e.publishedAt)), el('span', {}, t('prophet.ui.archive.by', { name: e.publishedBy })), el('span', {}, t('prophet.ui.archive.sold', { count: e.sold })), el('span', {}, e.price > 0 ? short(e.price) : t('prophet.ui.free'))),
        ),
        el('div', { class: 'story-side' }, e.pulled ? stamp(t('prophet.status.pulled'), 'red') : null),
      );
      row.addEventListener('click', () => void openArchive(e));
      row.addEventListener('keydown', (k) => { if (k.key === 'Enter') void openArchive(e); });
      return row;
    })) : empty(t('prophet.ui.archive.none'), 'book'),
  );
}

function drawEdition(e: EditionRow, stories: Story[]) {
  const manage = can('manage');
  const pull = async (id: number | null, back: boolean, what: string) => {
    let reason = '';
    if (!back) {
      const typed = await dialog({ title: t('prophet.ui.archive.pullTitle'), body: [el('p', {}, t('prophet.ui.archive.pullBody', { what }))], input: 'optional', placeholder: t('prophet.ui.archive.pullReason'), confirm: t('prophet.ui.archive.pull'), danger: true });
      if (typed === null) return;
      reason = typed.trim();
    }
    const r = await act('pull', { edition: e.number, id, reason, back }, () => t(back ? 'prophet.ui.archive.restored' : 'prophet.ui.archive.pulled'));
    if (r?.ok) await openArchive(e);
  };
  const read = async () => {
    const request = ++selection;
    const r = await call('read', { edition: e.number });
    if (request !== selection) return;
    if (!r?.ok) { toast(why(r), 'err'); return; }
    paper = r.view; leaf = 0; fromNewsroom = true;
    showPaper();
  };
  fill(page,
    heading('book', t('prophet.ui.issue', { number: e.number }), `${longDate(e.publishedAt)} · ${t('prophet.ui.archive.sold', { count: e.sold })}`,
      e.pulled ? stamp(t('prophet.status.pulled'), 'red') : button(t('prophet.ui.archive.read'), 'btn-ghost small', () => void read(), false, 'eye'),
      manage ? button(t(e.pulled ? 'prophet.ui.archive.restoreAll' : 'prophet.ui.archive.pullAll'), `btn-ghost small${e.pulled ? '' : ' danger'}`, () => void pull(null, e.pulled, t('prophet.ui.issue', { number: e.number })), false, e.pulled ? 'undo' : 'close') : null,
      button(t('prophet.ui.back'), 'btn-ghost small', () => { over = null; drawRoom(true); }, false, 'goto')),
    e.pulled && e.pulledReason ? el('div', { class: 'banner red' }, glyph('alert'), el('span', {}, e.pulledReason)) : null,
    el('div', { class: 'list' }, ...stories.map((s, i) => storyRow(s, () => void openProof(s),
      el('span', { class: 'folio' }, i === 0 ? t('prophet.ui.press.front') : t('prophet.ui.press.page', { page: i + 1 })),
      manage && (s.status === 'published' || s.status === 'pulled')
        ? button(t(s.status === 'pulled' ? 'prophet.ui.archive.restore' : 'prophet.ui.archive.pull'), `btn-ghost small${s.status === 'pulled' ? '' : ' danger'}`, () => void pull(s.id, s.status === 'pulled', s.headline)) : null,
    ))),
  );
}

/* ---------------- the Editor-in-Chief: staff ---------------- */

function drawStaff() {
  const p = room!.personnel!;
  const row = (s: Staffer) => {
    const pick = el('select', { class: 'input small' }, ...p.grades.map((g) => { const o = el('option', { value: String(g.grade) }, g.label); if (g.grade === s.grade) o.selected = true; return o; })) as HTMLSelectElement;
    pick.addEventListener('change', async () => {
      const r = await act('promote', { citizenId: s.citizenId, grade: Number(pick.value) }, () => t('prophet.ui.staff.graded', { name: s.name }));
      if (r) drawRoom();
    });
    return el('div', { class: 'story-row' },
      el('div', { class: 'story-main' }, el('div', { class: 'story-title' }, s.name), el('div', { class: 'story-meta' }, el('span', {}, s.gradeLabel))),
      el('div', { class: 'story-side' },
        p.grades.some((g) => g.grade >= s.grade) ? pick : null,
        p.grades.some((g) => g.grade >= s.grade) ? button(t('prophet.ui.staff.dismiss'), 'btn-ghost small danger', async () => {
          if (!(await dialog({ title: t('prophet.ui.staff.dismissTitle'), body: [el('p', {}, t('prophet.ui.staff.dismissBody', { name: s.name }))], confirm: t('prophet.ui.staff.dismiss'), danger: true }))) return;
          const r = await act('dismiss', { citizenId: s.citizenId }, () => t('prophet.ui.staff.dismissed', { name: s.name }));
          if (r) drawRoom();
        }) : ribbon(t('prophet.ui.staff.senior'), 'dim'),
      ));
  };
  fill(page,
    heading('users', t('prophet.ui.staff.title'), t('prophet.ui.staff.sub', { job: p.job })),
    p.staff.length ? el('div', { class: 'list' }, ...p.staff.map(row)) : empty(t('prophet.ui.staff.none'), 'users'),
    el('h3', { class: 'sub-head' }, t('prophet.ui.staff.hire')),
    p.nearby.length ? el('div', { class: 'list' }, ...p.nearby.map((n) => el('div', { class: 'story-row' },
      el('div', { class: 'story-main' }, el('div', { class: 'story-title' }, n.name)),
      el('div', { class: 'story-side' }, button(t('prophet.ui.staff.offer'), 'btn-ghost small', () => void act('recruit', { citizenId: n.citizenId }), false, 'plus')),
    ))) : empty(t('prophet.ui.staff.nobodyNear'), 'user'),
  );
}

/* ---------------- the front office: price and till ---------------- */

function drawOffice() {
  const r = room!;
  const price = el('input', { class: 'input', maxlength: '24', placeholder: t('prophet.ui.office.pricePlaceholder') }) as HTMLInputElement;
  price.value = short(r.price);
  const setPrice = () => {
    const n = parseCoins(price.value);
    if (n === null || n < 0 || n > r.limits.maxPrice) { toast(t('prophet.ui.office.priceBad', { max: short(r.limits.maxPrice) }), 'err'); return; }
    void act('price', { price: n }).then((x) => { if (x) drawRoom(); });
  };
  price.addEventListener('keydown', (e) => { if (e.key === 'Enter') setPrice(); });
  const till = r.till ?? 0;
  fill(page,
    heading('coins', t('prophet.ui.office.title'), t('prophet.ui.office.sub')),
    el('div', { class: 'tiles' },
      el('div', { class: 'tile' }, el('b', {}, t('prophet.ui.office.till')), el('span', { class: 'big' }, money(till)),
        can('till') ? button(t('prophet.ui.office.withdraw'), 'btn-ghost small', async () => {
          const typed = await dialog({ title: t('prophet.ui.office.withdrawTitle'), body: [el('p', {}, t('prophet.ui.office.withdrawBody', { till: short(till) }))], input: true, value: short(till), confirm: t('prophet.ui.office.withdraw') });
          const n = typed ? parseCoins(typed) : null;
          if (typed === null) return;
          if (n === null || n <= 0 || n > till) { toast(t('prophet.ui.office.withdrawBad'), 'err'); return; }
          if (await act('till', { amount: n })) drawRoom();
        }, till <= 0, 'coins') : el('p', { class: 'hint' }, t('prophet.ui.office.tillHint'))),
      el('div', { class: 'tile' }, el('b', {}, t('prophet.ui.office.price')), el('div', { class: 'row' }, price, button(t('prophet.ui.office.set'), 'btn-ghost small', setPrice)),
        el('p', { class: 'hint' }, t('prophet.ui.office.priceHint', { max: short(r.limits.maxPrice) }))),
      el('div', { class: 'tile' }, el('b', {}, t('prophet.ui.office.readers')), el('span', { class: 'big' }, String(r.subscribers ?? 0)), el('p', { class: 'hint' }, t('prophet.ui.office.readersHint'))),
      el('div', { class: 'tile' }, el('b', {}, t('prophet.ui.office.sold')), el('span', { class: 'big' }, String(r.editions.reduce((n, e) => n + e.sold, 0))), el('p', { class: 'hint' }, t('prophet.ui.office.soldHint', { count: r.editions.length }))),
    ),
  );
}

function drawRoom(top = false) {
  if (top) selection++;
  if (!room) return;
  if (!tabsFor().some((x) => x.id === tab)) tab = tabsFor()[0]?.id ?? 'archive';
  drawRail();
  const scroll = page.scrollTop;
  if (over?.kind === 'write') drawWrite(over.draft);
  else if (over?.kind === 'proof') drawProof(over.story);
  else if (over?.kind === 'edition') drawEdition(over.edition, over.stories);
  else ({ stories: drawStories, desk: drawDesk, press: drawPress, archive: drawArchive, staff: drawStaff, office: drawOffice })[tab]();
  page.scrollTop = top ? 0 : scroll;
  page.classList.remove('turn');
  if (top) { void page.offsetWidth; page.classList.add('turn'); }
}

/* =====================================================================================
 * Opening, closing and keys
 * ===================================================================================== */

function showPaper() {
  selection++;
  mode = 'paper';
  deskEl.hidden = true;
  reader.hidden = false;
  root.dataset.mode = 'paper';
  drawPaper(true);
}
function showNewsroom() {
  mode = 'newsroom';
  fromNewsroom = false;
  reader.hidden = true;
  deskEl.hidden = false;
  root.dataset.mode = 'newsroom';
  drawRoom(true);
}

on('open', (p: { mode: 'paper' | 'newsroom'; view?: PaperView; state?: Newsroom }) => {
  clearTimeout(teardown);
  session++;
  selection++;
  closeDialog?.(null);
  root.hidden = false;
  root.classList.remove('leaving');
  if (p.mode === 'paper' && p.view) { paper = p.view; leaf = 0; fromNewsroom = false; showPaper(); }
  else if (p.mode === 'newsroom' && p.state) { room = p.state; over = null; previewOf = null; lineup = null; pressTouched = false; showNewsroom(); }
});

on('close', () => {
  if (root.hidden) return;
  closeDialog?.(null);
  session++;
  selection++;
  clearTimeout(teardown);
  root.classList.add('leaving');
  teardown = setTimeout(() => { root.hidden = true; root.classList.remove('leaving'); fill(sheet); fill(page); }, 260);
});

async function wantClose() {
  if (mode === 'paper' && fromNewsroom) { showNewsroom(); return; }
  if (mode === 'newsroom' && !(await leave())) return;
  send('close');
}
for (const b of Array.from(root.querySelectorAll('.close'))) b.addEventListener('click', () => void wantClose());
root.querySelector('.veil')!.addEventListener('mousedown', () => { if (mode === 'paper') void wantClose(); });

window.addEventListener('keydown', (e) => {
  if (root.hidden || root.classList.contains('leaving')) return;
  if (closeDialog) {
    if (e.key === 'Escape') { e.preventDefault(); closeDialog(null); }
    return;
  }
  if (e.key === 'Escape') {
    if (typing(e)) { (e.target as HTMLElement).blur(); return; }
    e.preventDefault();
    if (mode === 'newsroom' && over) { void leave().then((ok) => { if (ok) { if (previewOf) { over = { kind: 'write', draft: previewOf }; previewOf = null; } else over = null; drawRoom(true); } }); return; }
    void wantClose();
    return;
  }
  if (typing(e) || e.ctrlKey || e.altKey || e.metaKey) return;
  if (mode === 'paper') {
    if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { e.preventDefault(); turn(leaf + 1); }
    if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { e.preventDefault(); turn(leaf - 1); }
    return;
  }
  const n = Number(e.key);
  if (n >= 1 && n <= 9) { const x = tabsFor()[n - 1]; if (x) { e.preventDefault(); void go(x.id); } }
});

onLanguage(() => { translatePage(); if (root.hidden) return; if (mode === 'paper') drawPaper(); else drawRoom(); });

// Tell the client the page is up, so what it sends from now on arrives.
send('ready');
