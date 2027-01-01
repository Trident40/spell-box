/*
 * What an article is made of, for both sides: the newsroom page builds it, the server checks it,
 * and the paper draws it. A story is never HTML. It is a short list of blocks (paragraphs, a
 * crosshead, a pulled quote), each a run of plain text that may be bold or italic, so nothing a
 * reporter types can ever turn into markup on somebody else's screen.
 */

export interface Run { text: string; b?: true; i?: true }
export type BlockType = 'p' | 'h' | 'q';
export interface Block { type: BlockType; runs: Run[] }
export interface Picture { url: string; caption: string }

export const SECTIONS = ['news', 'ministry', 'hogwarts', 'sport', 'society', 'opinion', 'notices'] as const;
export type Section = (typeof SECTIONS)[number];

export interface Limits {
  headline: number;
  strap: number;
  chars: number;
  blocks: number;
  pictures: number;
  caption: number;
}
export const LIMITS: Limits = { headline: 90, strap: 160, chars: 6000, blocks: 80, pictures: 3, caption: 120 };

/** Why something was turned away. The name is a locale key under `prophet.refuse.`. */
export type Refusal = { ok: false; reason: string; vars?: Record<string, string | number> };
const refuse = (reason: string, vars?: Record<string, string | number>): Refusal => ({ ok: false, reason, ...(vars ? { vars } : {}) });

/** One line of text: no line breaks, no control characters, no runs of spaces at the ends. */
export const oneLine = (v: unknown, max: number): string =>
  (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);

const runText = (v: unknown): string => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]+/g, '').replace(/[\t\n ]+/g, ' ');

/** Checks a story's body and hands back a clean copy: known block types, plain text, merged runs. */
export function cleanBody(raw: unknown, limits: Pick<Limits, 'chars' | 'blocks'> = LIMITS): { ok: true; body: Block[]; chars: number } | Refusal {
  if (!Array.isArray(raw)) return refuse('body');
  const body: Block[] = [];
  let chars = 0;
  for (const b of raw) {
    if (!b || typeof b !== 'object') return refuse('body');
    const type = (b as Block).type;
    if (type !== 'p' && type !== 'h' && type !== 'q') return refuse('body');
    const given = (b as Block).runs;
    if (!Array.isArray(given)) return refuse('body');
    const runs: Run[] = [];
    for (const r of given) {
      if (!r || typeof r !== 'object') return refuse('body');
      const text = runText((r as Run).text);
      if (!text) continue;
      // A crosshead is already a heading: it carries no bold or italic of its own.
      const bold = type !== 'h' && (r as Run).b === true;
      const italic = type !== 'h' && (r as Run).i === true;
      const last = runs[runs.length - 1];
      if (last && !!last.b === bold && !!last.i === italic) last.text += text;
      else runs.push({ text, ...(bold ? { b: true as const } : {}), ...(italic ? { i: true as const } : {}) });
    }
    if (runs.length) {
      runs[0]!.text = runs[0]!.text.replace(/^\s+/, '');
      const end = runs[runs.length - 1]!;
      end.text = end.text.replace(/\s+$/, '');
    }
    const kept = runs.filter((r) => r.text);
    if (!kept.length) continue;
    chars += kept.reduce((n, r) => n + r.text.length, 0);
    body.push({ type, runs: kept });
  }
  if (body.length > limits.blocks) return refuse('tooManyBlocks', { max: limits.blocks });
  if (chars > limits.chars) return refuse('tooLong', { max: limits.chars, over: chars - limits.chars });
  return { ok: true, body, chars };
}

/** A story typed as plain text (another resource filing a notice): blank lines make paragraphs. */
export function fromPlainText(text: string): Block[] {
  return String(text ?? '').split(/\n\s*\n|\r\n\s*\r\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).map((p) => ({ type: 'p' as const, runs: [{ text: p }] }));
}

export const plainText = (body: Block[]): string => body.map((b) => b.runs.map((r) => r.text).join('')).join('\n\n');
export const wordCount = (body: Block[]): number => plainText(body).split(/\s+/).filter(Boolean).length;

/** The opening of a story, for the front page of a paper nobody has paid for yet. */
export function teaser(body: Block[], max = 260): Block[] {
  const first = body.find((b) => b.type === 'p');
  if (!first) return [];
  const text = first.runs.map((r) => r.text).join('');
  if (text.length <= max) return [{ type: 'p', runs: [{ text }] }];
  const cut = text.slice(0, max);
  return [{ type: 'p', runs: [{ text: `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40)).replace(/[\s,;:.]+$/, '')}…` }] }];
}

/**
 * Turns what people paste into a direct picture link. An Imgur page (imgur.com/AbC123) becomes the
 * picture itself; an Imgur .gifv becomes the .gif, so the photograph moves the way Prophet ones do.
 */
export function directPictureLink(url: string): string {
  const u = url.trim();
  const page = /^https:\/\/(?:www\.|m\.)?imgur\.com\/([A-Za-z0-9]{5,10})(?:[?#].*)?$/i.exec(u);
  if (page) return `https://i.imgur.com/${page[1]}.png`;
  if (/^https:\/\/i\.imgur\.com\/[A-Za-z0-9]+\.gifv$/i.test(u)) return u.replace(/\.gifv$/i, '.gif');
  return u;
}

export const hostOf = (url: string): string => /^https:\/\/([^/?#:]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';

/**
 * Checks the pictures on a story. Links are https only, and when the owner lists `hosts`, only
 * from those sites (a host matches itself and anything under it: "imgur.com" allows i.imgur.com).
 */
export function cleanPictures(raw: unknown, opts: { enabled: boolean; hosts: string[]; max: number; caption: number }): { ok: true; pictures: Picture[] } | Refusal {
  if (raw === undefined || raw === null) return { ok: true, pictures: [] };
  if (!Array.isArray(raw)) return refuse('pictures');
  const pictures: Picture[] = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') return refuse('pictures');
    const typed = typeof (p as Picture).url === 'string' ? (p as Picture).url.trim() : '';
    if (!typed) continue;
    if (!opts.enabled) return refuse('picturesOff');
    const url = directPictureLink(typed);
    if (!/^https:\/\/[^\s"'<>()\\]{3,500}$/i.test(url)) return refuse('pictureHttps');
    if (/^https:\/\/(?:www\.)?imgur\.com\/(a|gallery)\//i.test(url)) return refuse('pictureAlbum');
    const host = hostOf(url);
    if (opts.hosts.length && !opts.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return refuse('pictureHost', { hosts: opts.hosts.join(', ') });
    pictures.push({ url, caption: oneLine((p as Picture).caption, opts.caption) });
  }
  if (pictures.length > opts.max) return refuse('tooManyPictures', { max: opts.max });
  return { ok: true, pictures };
}

/** The first word on the owner's list that a story uses, or null. Whole words, any case. */
export function bannedWordIn(text: string, words: string[]): string | null {
  const lower = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  for (const w of words) {
    const clean = w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (clean && lower.includes(` ${clean} `)) return w;
  }
  return null;
}
