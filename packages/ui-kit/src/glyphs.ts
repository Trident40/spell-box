/*
 * Spell-Box's glyphs: the little pictures in every screen (the heart on the HUD, the tabs in the
 * staff menu, the empty slots in the satchel...). They're drawn with an ink pen in
 * scripts/glyphs (broad nib, engraved shading), so they all share one hand. One colour:
 * they take the text colour, so `color: var(--gold)` is all the styling they need.
 *
 *   glyph('wand')             an <svg class="sb-glyph"> element (glyph('wand', '', true) keeps the shading, for big ones)
 *   glyphMarkup('wand', 'x')  the same as a string, for templates
 *   hasGlyph('wand')          so pages can accept a glyph name or a picture URL
 */
import { GLYPH_DATA } from './glyphs.data.js';

export type GlyphName = keyof typeof GLYPH_DATA;

export const hasGlyph = (name: string | undefined | null): boolean => typeof name === 'string' && Object.prototype.hasOwnProperty.call(GLYPH_DATA, name);

export const glyphNames = (): string[] => Object.keys(GLYPH_DATA);

/**
 * detail: keep the engraved shading. Worth it from about 28px up; smaller than that the
 * hatching turns to mush, so by default you get the plain version.
 */
export function glyphMarkup(name: string, cls = '', detail = false): string {
  const g = GLYPH_DATA[name] ?? GLYPH_DATA.sparkle!;
  const [full, lite, tone, w = 32, h = 32] = g;
  const ink = detail || !lite ? full : lite;
  return `<svg viewBox="0 0 ${w} ${h}" class="sb-glyph g-${hasGlyph(name) ? name : 'sparkle'}${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false">` +
    (tone ? `<path class="tone" d="${tone}"/>` : '') + `<path d="${ink}"/></svg>`;
}

// Parsing SVG markup is the slow part of a glyph, and pages redraw the same few dozen over and
// over, so each one is parsed once and cloned after that (cloning is a plain node copy).
const parsed = new Map<string, SVGElement>();
const MAX_PARSED = 400;

export function glyph(name: string, cls = '', detail = false): SVGElement {
  const key = `${name}|${cls}|${detail ? 1 : 0}`;
  let master = parsed.get(key);
  if (!master) {
    const t = document.createElement('template');
    t.innerHTML = glyphMarkup(name, cls, detail);
    master = t.content.firstElementChild as SVGElement;
    // A page that builds class names on the fly can't grow this forever.
    if (parsed.size >= MAX_PARSED) parsed.delete(parsed.keys().next().value!);
    parsed.set(key, master);
  }
  return master.cloneNode(true) as SVGElement;
}

/** The divider under a title: two hairlines and a pen-drawn lozenge between them. */
export function ornament(cls = ''): HTMLElement {
  const d = document.createElement('div');
  d.className = `ornament${cls ? ` ${cls}` : ''}`;
  d.setAttribute('aria-hidden', 'true');
  d.append(glyph('rule'));
  return d;
}

/** A glyph as a CSS url(), for masks and backgrounds: `mask: ${glyphUrl('coin')} center / contain no-repeat`. */
export function glyphUrl(name: string, detail = false, colour = '#000'): string {
  const svgText = glyphMarkup(name, '', detail).replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" fill="${colour}" `);
  return `url("data:image/svg+xml,${encodeURIComponent(svgText)}")`;
}

// The frames theme.css draws with (round icon rims, coin faces), as CSS variables.
if (typeof document !== 'undefined') {
  const root = document.documentElement.style;
  root.setProperty('--sb-bezel', glyphUrl('bezel'));
  root.setProperty('--sb-coin', glyphUrl('coin'));
  root.setProperty('--sb-twinkle', glyphUrl('twinkle'));
  root.setProperty('--sb-lozenge', glyphUrl('lozenge'));
  root.setProperty('--sb-search', glyphUrl('search', false, '#d4af37'));
}
