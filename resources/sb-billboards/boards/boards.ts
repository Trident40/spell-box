/* The built-in board designs. The game draws this page onto a board's mesh, so it never gets
   clicks: everything here is just looks. Which design and what it says come in the address
   (index.html#<data>), and a new address arrives when staff change the board. */

import { crest } from '@spellbox/ui-kit';
import { translate } from '@spellbox/sdk/i18n';
import { locales } from '../locales/index.js';
import { decodeHash, VIDEO_LINK } from '../shared/content.js';

interface Data { t?: string; f?: Record<string, string>; a?: boolean; h?: Record<string, number>; u?: string; fit?: string; l?: string }

/** The viewer's language (it comes in the address); the design's own words are drawn in it. */
let lang = 'en';
const B = (key: string) => translate(locales, lang, `billboards.board.${key}`);

const root = document.getElementById('board')!;

function el(tag: string, cls = '', text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const kids = (parent: HTMLElement, ...children: (Node | null | false | undefined)[]) => {
  for (const c of children) if (c) parent.append(c);
  return parent;
};
/** Blank lines split paragraphs; single line breaks stay line breaks. */
const paragraphs = (text: string, cls: string) => {
  const box = el('div', cls);
  for (const para of text.split(/\n\s*\n/)) kids(box, el('p', '', para.trim()));
  return box;
};
/** Shrinks a line of text until it fits its box. Again once the fonts are in, and on resize. */
const fitted: [HTMLElement, number][] = [];
const fitOne = (e: HTMLElement, min: number) => {
  e.style.fontSize = '';
  let size = parseFloat(getComputedStyle(e).fontSize);
  let guard = 60;
  // Width only: a single line's glyphs always poke a few px past its line box, which isn't overflow.
  while (guard-- > 0 && size > min && e.scrollWidth > e.clientWidth + 1) {
    size *= 0.94;
    e.style.fontSize = `${size}px`;
  }
};
const fit = (e: HTMLElement, min = 10) => {
  fitted.push([e, min]);
  requestAnimationFrame(() => fitOne(e, min));
};
const refit = () => { for (const [e, min] of fitted) if (e.isConnected) fitOne(e, min); };
document.fonts?.ready.then(refit).catch(() => { /* fine */ });
window.addEventListener('resize', refit);
const picture = (url: string | undefined, cls: string) => {
  const frame = el('div', `pic ${cls}`);
  if (url && /^https:\/\//i.test(url)) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => { img.remove(); frame.classList.add('empty'); };
    frame.append(img);
  } else frame.classList.add('empty');
  // An empty frame gets a hooded figure in drifting smoke, so it still moves like a wizard photo.
  frame.append(kids(el('div', 'smoke'), el('i'), el('i'), el('i')));
  return frame;
};

const dateLine = () => {
  const d = new Date();
  return d.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' });
};

const DESIGNS: Record<string, (f: Record<string, string>, d: Data) => HTMLElement> = {
  /** Someone's own picture, by link: edge to edge, nothing added. */
  picture(_f, d) {
    const box = el('article', `picture fit-${d.fit === 'contain' ? 'contain' : 'cover'}`);
    if (d.u && /^https:\/\//i.test(d.u)) {
      const failed = () => box.replaceChildren(kids(el('div', 'missing'), el('div', 'glyph', '\u2726'), el('p', '', B('noPicture')), el('small', '', d.u!.slice(0, 90))));
      if (VIDEO_LINK.test(d.u)) {
        // Short clips (Imgur gifv, mp4, webm): silent, looping, like a GIF.
        const v = document.createElement('video');
        v.src = d.u; v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
        v.onerror = failed;
        box.append(v);
        v.play().catch(() => { /* autoplay is allowed when muted */ });
      } else {
        const img = document.createElement('img');
        img.src = d.u;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onerror = failed;
        box.append(img);
      }
    }
    return box;
  },

  notice(f) {
    const sheet = el('article', 'paper notice');
    kids(sheet,
      el('div', 'pin'),
      el('div', 'rule top'),
      f.title ? el('h1', '', f.title) : null,
      f.body ? paragraphs(f.body, 'body') : null,
      f.footer ? el('div', 'sign-off', f.footer) : null,
      el('div', 'rule bottom'),
    );
    return sheet;
  },

  wanted(f) {
    const sheet = el('article', 'paper wanted');
    const reward = f.reward ? kids(el('div', 'reward'), el('span', 'label', B('reward')), el('strong', '', f.reward)) : null;
    // "Wanted" is a long word in some languages: it shrinks to stay on the sheet.
    const big = el('h1', 'big', B('wanted'));
    fit(big, 24);
    kids(sheet,
      el('div', 'ministry', B('ministry')),
      big,
      picture(f.picture, 'mugshot'),
      f.name ? el('h2', 'name', f.name) : null,
      f.crime ? kids(el('div', 'crime'), el('span', 'label', B('wantedFor')), el('p', '', f.crime)) : null,
      reward,
      el('div', 'small', B('contact')),
    );
    return sheet;
  },

  sign(f) {
    const board = el('article', 'sign');
    const title = el('h1', 'gilt', f.title ?? 'Spell-Box');
    kids(board,
      el('div', 'corner tl'), el('div', 'corner tr'), el('div', 'corner bl'), el('div', 'corner br'),
      f.since ? el('div', 'since', B('est').replace('{year}', f.since)) : null,
      title,
      f.subtitle ? el('div', 'subtitle', f.subtitle) : null,
      kids(el('div', 'twinkles'), ...Array.from({ length: 14 }, () => el('i'))),
    );
    fit(title, 24);
    return board;
  },

  prophet(f) {
    const page = el('article', 'paper prophet');
    const headline = el('h2', 'headline', f.headline ?? '');
    const masthead = el('h1', '', B('prophet'));
    fit(masthead, 20);
    kids(page,
      kids(el('header', 'masthead'),
        kids(el('div', 'ears'), el('span', '', B('price')), el('span', '', dateLine())),
        masthead,
        el('div', 'tagline', B('tagline'))),
      headline,
      picture(f.picture, 'photo'),
      f.body ? paragraphs(f.body, 'columns') : null,
    );
    return page;
  },

  housecup(f, d) {
    const board = el('article', 'cup');
    const houses = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
    const points = d.h ?? {};
    const top = Math.max(1, ...houses.map((h) => points[h] ?? 0));
    const leader = houses.reduce((a, b) => ((points[b] ?? 0) > (points[a] ?? 0) ? b : a), houses[0]!);
    const anyPoints = houses.some((h) => (points[h] ?? 0) > 0);
    const cols = el('div', 'houses');
    for (const h of houses) {
      const p = points[h] ?? 0;
      const col = el('div', `house${anyPoints && h === leader ? ' leads' : ''}`);
      col.dataset.house = h;
      const glass = kids(el('div', 'glass'), kids(el('div', 'sand'), el('i'), el('i'), el('i')));
      (glass.firstElementChild as HTMLElement).style.setProperty('--fill', `${Math.max(4, (p / top) * 100)}%`);
      kids(col, kids(el('div', 'crest'), crest(h)), glass, el('div', 'points', p.toLocaleString(lang)), el('div', 'hname', h));
      cols.append(col);
    }
    kids(board, el('h1', '', f.title || B('houseCup')), el('div', 'rule'), cols);
    return board;
  },
};

function render(): void {
  let data: Data = {};
  try { data = (decodeHash(location.hash) ?? {}) as Data; } catch { data = { t: 'notice', f: { title: 'Spell-Box', body: "This board's details didn't come through." } }; }
  lang = typeof data.l === 'string' && data.l in locales ? data.l : 'en';
  document.documentElement.lang = lang;
  const design = DESIGNS[data.t ?? ''] ?? DESIGNS.notice!;
  document.body.classList.toggle('still', data.a === false);
  document.body.classList.toggle('bare', data.t === 'picture');
  fitted.length = 0;
  root.replaceChildren(design(data.f ?? {}, data));
}

window.addEventListener('hashchange', render);
render();
