/*
 * What a billboard shows, and how that turns into something the game can draw.
 * Shared by the server (which checks it), the client (which draws it) and the tests.
 * No game globals in here.
 */

/** The built-in board designs. Each is a small animated web page in dist/boards/. */
export const TEMPLATES = {
  notice: {
    label: 'Notice',
    hint: 'A pinned parchment notice: a heading and a few lines.',
    fields: { title: 'Heading', body: 'Text', footer: 'Signed' },
    size: { width: 768, height: 1024 },
  },
  wanted: {
    label: 'Wanted poster',
    hint: 'Ministry-style wanted poster. The picture is a link to an image, or left empty.',
    fields: { name: 'Name', crime: 'Wanted for', reward: 'Reward', picture: 'Picture link (optional)' },
    size: { width: 768, height: 1024 },
  },
  sign: {
    label: 'Shop sign',
    hint: 'A gilded shop sign: a name and a line under it.',
    fields: { title: 'Name', subtitle: 'Line under it', since: 'Est. (optional)' },
    size: { width: 1024, height: 512 },
  },
  prophet: {
    label: 'Daily Prophet',
    hint: 'A front page with a moving headline photo frame.',
    fields: { headline: 'Headline', body: 'Story', picture: 'Picture link (optional)' },
    size: { width: 768, height: 1024 },
  },
  housecup: {
    label: 'House Cup board',
    hint: 'Live House Cup standings. Fills itself in from sb-school.',
    fields: { title: 'Heading (optional)' },
    size: { width: 1024, height: 768 },
  },
} as const;

export type TemplateName = keyof typeof TEMPLATES;
export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as TemplateName[];

export type BoardContent =
  /** A PNG, JPEG or BMP from sb-billboards/images/. */
  | { kind: 'image'; file: string }
  /** One of the built-in designs, filled in. */
  | { kind: 'template'; template: TemplateName; fields: Record<string, string>; animated?: boolean; width?: number; height?: number }
  /** Your own picture from the web (Imgur and friends), by link. Drawn through the boards page. */
  | { kind: 'link'; url: string; fit?: 'cover' | 'contain'; width?: number; height?: number }
  /** Any web page, drawn live. */
  | { kind: 'url'; url: string; width?: number; height?: number };

export const IMAGE_FILE = /^[\w\- .]{1,80}\.(png|jpe?g|bmp)$/i;
const FIELD_MAX = 400;

/** Keeps a texture size in what the game takes (16 to 4096). */
const px = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(16, Math.min(4096, Math.round(n))) : fallback);

/**
 * Checks content that came from a client or another resource. Returns the cleaned content, or a
 * reason it's no good. `allowUrls` is the config switch for outside web pages.
 */
/**
 * Turns what people paste into a direct image link. Imgur page links (imgur.com/AbC123) become
 * the image itself (i.imgur.com/AbC123.png); everything else is left as it is.
 */
export function directImageLink(url: string): string {
  const u = url.trim();
  const imgur = /^https:\/\/(?:www\.|m\.)?imgur\.com\/([A-Za-z0-9]{5,10})(?:[?#].*)?$/i.exec(u);
  if (imgur) return `https://i.imgur.com/${imgur[1]}.png`;
  // Imgur's .gifv is a page around an mp4; the board plays the mp4 itself.
  if (/^https:\/\/i\.imgur\.com\/[A-Za-z0-9]+\.gifv$/i.test(u)) return u.replace(/\.gifv$/i, '.mp4');
  return u;
}

/** Why something was refused: English in `reason`, and the locale line (billboards.e.<key>) to show a player instead. */
export interface Refusal { ok: false; reason: string; key: string; vars?: Record<string, string | number> }
const refuse = (key: string, reason: string, vars?: Record<string, string | number>): Refusal => ({ ok: false, reason, key: `billboards.e.${key}`, ...(vars ? { vars } : {}) });

export function cleanContent(raw: unknown, opts: { allowUrls: boolean; allowImageLinks?: boolean; images?: string[] }): { ok: true; content: BoardContent } | Refusal {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (c.kind === 'image') {
    const file = typeof c.file === 'string' ? c.file.trim() : '';
    if (!IMAGE_FILE.test(file) || file.includes('..')) return refuse('imageType', 'Images are PNG, JPEG or BMP files in sb-billboards/images/.');
    if (opts.images && !opts.images.includes(file)) return refuse('noImage', `There's no images/${file} on the server.`, { file });
    return { ok: true, content: { kind: 'image', file } };
  }
  if (c.kind === 'template') {
    const template = c.template as TemplateName;
    if (!TEMPLATE_NAMES.includes(template)) return refuse('design', `Pick a design: ${TEMPLATE_NAMES.join(', ')}.`, { list: TEMPLATE_NAMES.join(', ') });
    const fields: Record<string, string> = {};
    const raw = (c.fields ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(TEMPLATES[template].fields)) {
      const v = raw[key];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v !== 'string') return refuse('fieldText', `${key} should be text.`, { field: key });
      fields[key] = v.slice(0, FIELD_MAX);
    }
    for (const key of ['picture']) {
      if (fields[key] && !/^https:\/\//i.test(fields[key]!)) return refuse('pictureHttps', 'Picture links start with https:// (an Imgur link works).');
    }
    const size = TEMPLATES[template].size;
    return {
      ok: true,
      content: {
        kind: 'template', template, fields, animated: c.animated !== false,
        width: px(c.width, size.width), height: px(c.height, size.height),
      },
    };
  }
  if (c.kind === 'link') {
    if (opts.allowImageLinks === false) return refuse('linksOff', 'Picture links are turned off on this server (allowImageLinks in config/billboards.json).');
    const url = directImageLink(typeof c.url === 'string' ? c.url : '');
    if (!/^https:\/\/[^\s"'<>()]{3,1500}$/i.test(url)) return refuse('pictureHttps', 'Picture links start with https:// (an Imgur link works).');
    if (/^https:\/\/(?:www\.)?imgur\.com\/(a|gallery)\//i.test(url)) return refuse('album', "That's an Imgur album. Open the picture itself and copy its link (it starts with i.imgur.com).");
    return { ok: true, content: { kind: 'link', url, fit: c.fit === 'contain' ? 'contain' : 'cover', width: px(c.width, 1024), height: px(c.height, 1024) } };
  }
  if (c.kind === 'url') {
    if (!opts.allowUrls) return refuse('urlsOff', 'Outside web pages are turned off on this server (allowUrls in config/billboards.json).');
    const url = typeof c.url === 'string' ? c.url.trim() : '';
    if (!/^(https:\/\/|fw:\/\/resources\/)[^\s"'<>]{3,1500}$/i.test(url)) return refuse('urlHttps', 'Web pages start with https:// (or fw://resources/ for a page in another resource).');
    return { ok: true, content: { kind: 'url', url, width: px(c.width, 1024), height: px(c.height, 512) } };
  }
  return refuse('kind', 'Content is an image, a design or a web page.');
}

/** Where the built-in designs live once built. */
export const BOARDS_PAGE = 'fw://resources/sb-billboards/dist/boards/index.html';

const g = globalThis as { btoa?: (s: string) => string; atob?: (s: string) => string };

/** Short, URL-safe base64 of UTF-8 text (the game hands the page its hash untouched). */
export function encodeHash(data: unknown): string {
  // UTF-8 as a byte string, without TextEncoder (the game's script engine may not have it).
  const bin = unescape(encodeURIComponent(JSON.stringify(data)));
  const b64 = g.btoa ? g.btoa(bin) : base64(bin);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeHash(hash: string): unknown {
  const b64 = hash.replace(/^#/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = g.atob ? g.atob(b64) : unbase64(b64);
  return JSON.parse(decodeURIComponent(escape(bin)));
}

// The game's script engine may not have btoa/atob, so here are small ones.
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(bin: string): string {
  let out = '';
  for (let i = 0; i < bin.length; i += 3) {
    const a = bin.charCodeAt(i), b = bin.charCodeAt(i + 1), c = bin.charCodeAt(i + 2);
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += ABC[(n >> 18) & 63]! + ABC[(n >> 12) & 63]! + (i + 1 < bin.length ? ABC[(n >> 6) & 63]! : '=') + (i + 2 < bin.length ? ABC[n & 63]! : '=');
  }
  return out;
}
function unbase64(b64: string): string {
  let out = '';
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  for (let i = 0; i < clean.length; i += 4) {
    const n = (ABC.indexOf(clean[i]!) << 18) | (ABC.indexOf(clean[i + 1]!) << 12) | ((ABC.indexOf(clean[i + 2] ?? 'A') & 63) << 6) | (ABC.indexOf(clean[i + 3] ?? 'A') & 63);
    out += String.fromCharCode((n >> 16) & 255);
    if (i + 2 < clean.length) out += String.fromCharCode((n >> 8) & 255);
    if (i + 3 < clean.length) out += String.fromCharCode(n & 255);
  }
  return out;
}

/** Links the picture design plays as a silent looping video rather than shows as an image. */
export const VIDEO_LINK = /\.(mp4|webm)(\?.*)?$/i;

/** Live numbers a design shows (the House Cup), filled in by the server. */
export interface LiveData { houses?: Record<string, number> }

/** What Billboards.create gets for this content: an image path or a live page. */
export function toTexture(content: BoardContent, live: LiveData = {}, lang?: string): { image: string } | { web: { url: string; width: number; height: number } } {
  if (content.kind === 'image') return { image: `images/${content.file}` };
  if (content.kind === 'url') return { web: { url: content.url, width: content.width ?? 1024, height: content.height ?? 512 } };
  if (content.kind === 'link') {
    return { web: { url: `${BOARDS_PAGE}#${encodeHash({ t: 'picture', u: directImageLink(content.url), fit: content.fit ?? 'cover', ...(lang && lang !== 'en' ? { l: lang } : {}) })}`, width: content.width ?? 1024, height: content.height ?? 1024 } };
  }
  const size = TEMPLATES[content.template].size;
  const data: Record<string, unknown> = { t: content.template, f: content.fields, a: content.animated !== false };
  // The design's own words (Wanted, Reward, the Prophet's masthead) are drawn in the viewer's language.
  if (lang && lang !== 'en') data.l = lang;
  if (content.template === 'housecup' && live.houses) data.h = live.houses;
  return { web: { url: `${BOARDS_PAGE}#${encodeHash(data)}`, width: content.width ?? size.width, height: content.height ?? size.height } };
}

/** A line for lists: what's on the board, in a few words. */
export function describeContent(content: BoardContent): string {
  if (content.kind === 'image') return content.file;
  if (content.kind === 'url' || content.kind === 'link') return content.url.replace(/^https:\/\//, '').slice(0, 48);
  const f = content.fields;
  const first = f.title ?? f.name ?? f.headline ?? '';
  return `${TEMPLATES[content.template].label}${first ? `: ${first.slice(0, 40)}` : ''}`;
}

/**
 * Friendly warnings about a picture link that passes the checks but probably won't last or won't
 * show: links that expire, links to a page around the picture rather than the picture itself.
 * Empty when it looks fine. The panel shows these under the link box; nothing is refused for them.
 */
const ADVICE = {
  discord: 'Discord links stop working after a day or so. Upload the picture somewhere that keeps it, like Imgur.',
  google: "That's a Google search link, not the picture. Open the picture and copy its own address.",
  page: "That's a page around the picture. Right-click the picture itself and copy its address.",
  drive: 'Google Drive page links don\u2019t show as pictures. Share it publicly and use a direct link instead.',
  dropbox: 'Dropbox links need ?raw=1 on the end to give the picture itself.',
  type: "This link doesn't end in a picture type. If the preview stays empty, copy the picture's own address.",
} as const;
export type AdviceName = keyof typeof ADVICE;

/** The same warnings by name, for a page that shows them in the reader's language (billboards.advice.<name>). */
export function linkAdviceNames(raw: string): AdviceName[] {
  const url = directImageLink(raw);
  const out: AdviceName[] = [];
  if (!/^https:\/\//i.test(url)) return out;
  if (/^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/attachments\//i.test(url) && /[?&]ex=/i.test(url)) out.push('discord');
  if (/^https:\/\/(?:www\.)?google\.[a-z.]+\/(?:imgres|url)\?/i.test(url)) out.push('google');
  if (/^https:\/\/(?:www\.)?(?:pinterest\.[a-z.]+\/pin|deviantart\.com\/[^/]+\/art)\//i.test(url)) out.push('page');
  if (/^https:\/\/drive\.google\.com\/file\//i.test(url)) out.push('drive');
  if (/^https:\/\/(?:www\.)?dropbox\.com\//i.test(url) && !/[?&]raw=1/i.test(url)) out.push('dropbox');
  if (!/\.(png|jpe?g|gif|webp|svg|avif|bmp|mp4|webm)(\?.*)?$/i.test(url) && !out.length) out.push('type');
  return out;
}
export function linkAdvice(raw: string): string[] {
  return linkAdviceNames(raw).map((n) => ADVICE[n]);
}

/** Picture shapes a link board can take, by texture size. */
export const SHAPES: { name: string; label: string; width: number; height: number }[] = [
  { name: 'square', label: 'Square', width: 1024, height: 1024 },
  { name: 'portrait', label: 'Portrait (3:4)', width: 768, height: 1024 },
  { name: 'tall', label: 'Tall (1:2)', width: 512, height: 1024 },
  { name: 'landscape', label: 'Landscape (2:1)', width: 1024, height: 512 },
  { name: 'wide', label: 'Wide (16:9)', width: 1280, height: 720 },
];

/** The shape closest to a picture's own proportions (compared as ratios, on a log scale). */
export function shapeFor(width: number, height: number): (typeof SHAPES)[number] {
  if (!(width > 0) || !(height > 0)) return SHAPES[0]!;
  const want = Math.log(width / height);
  return SHAPES.reduce((best, s) => (Math.abs(Math.log(s.width / s.height) - want) < Math.abs(Math.log(best.width / best.height) - want) ? s : best), SHAPES[0]!);
}

/** A short ratio for a picture's size, like "2:1" or "4:3"; decimals when it's nothing neat. */
export function ratioLabel(width: number, height: number): string {
  if (!(width > 0) || !(height > 0)) return '';
  const r = width / height;
  const neat: [number, string][] = [[1, '1:1'], [2, '2:1'], [0.5, '1:2'], [4 / 3, '4:3'], [3 / 4, '3:4'], [16 / 9, '16:9'], [9 / 16, '9:16'], [3 / 2, '3:2'], [2 / 3, '2:3']];
  const hit = neat.find(([v]) => Math.abs(v - r) / v < 0.03);
  return hit ? hit[1] : `${Math.round(r * 100) / 100}:1`;
}
