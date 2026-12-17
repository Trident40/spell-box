import { svg } from './dom.js';

export const HOUSES = [
  { name: 'Gryffindor', traits: 'Courage, nerve and a little too much daring' },
  { name: 'Hufflepuff', traits: 'Loyalty, patience and fair play' },
  { name: 'Ravenclaw', traits: 'Wit, learning and curiosity' },
  { name: 'Slytherin', traits: 'Ambition, cunning and resolve' },
] as const;
export const COLOURS: Record<string, [string, string]> = {
  Gryffindor: ['#b3242c', '#e3a43a'], Hufflepuff: ['#e0b12b', '#3a2b16'], Ravenclaw: ['#24468f', '#b7894a'],
  Slytherin: ['#1f6b45', '#b9bdc4'], Unaffiliated: ['#55535f', '#c9c3b0'],
};

/**
 * The house crest. For the four houses that's Spell-Box's own crest art (crests/<House>.webp, which the build copies
 * next to every page); if the picture can't load, or there's no house, you get the drawn shield instead.
 */
export function crest(house: string | null | undefined): Element {
  if (typeof house !== 'string' || !HOUSES.some(h => h.name === house)) return drawnCrest(house);
  const img = document.createElement('img');
  img.className = 'crest crest-art';
  img.src = `crests/${house}.webp`;
  img.alt = `${house} crest`;
  img.draggable = false;
  img.onerror = () => img.replaceWith(drawnCrest(house));
  return img;
}

let crestId = 0;
/** A simple heraldic shield in house colours with the house initial (the fallback when there's no crest art). */
export function drawnCrest(house: string | null | undefined): SVGElement {
  // Anything that isn't one of the four houses (no character yet, an odd record) gets the plain shield.
  const known = typeof house === 'string' && house !== 'Unaffiliated' && !!COLOURS[house];
  const [a, b] = known ? COLOURS[house!]! : COLOURS.Unaffiliated!;
  const id = `c${crestId++}`;
  const letter = known ? house![0] : '?';
  return svg(`
    <svg viewBox="0 0 100 120" class="crest" aria-hidden="true">
      <defs>
        <linearGradient id="${id}f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${a}" stop-opacity=".55"/></linearGradient>
        <linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".45" stop-color="#d4af37"/><stop offset="1" stop-color="#7a5c14"/></linearGradient>
      </defs>
      <path d="M50 4 L94 16 V56 C94 86 74 106 50 116 C26 106 6 86 6 56 V16 Z" fill="url(#${id}f)" stroke="url(#${id}g)" stroke-width="4"/>
      <path d="M50 13 L86 23 V56 C86 81 70 98 50 107 C30 98 14 81 14 56 V23 Z" fill="none" stroke="${b}" stroke-opacity=".7" stroke-width="1.5"/>
      <path d="M14 46 H86" stroke="${b}" stroke-opacity=".35" stroke-width="10"/>
      <text x="50" y="72" text-anchor="middle" font-family="Cinzel, serif" font-weight="700" font-size="40" fill="url(#${id}g)" stroke="rgba(20,12,4,.55)" stroke-width="2" paint-order="stroke">${letter}</text>
      <path d="M50 88 l3 6 6 1 -4.5 4 1.2 6 -5.7 -3 -5.7 3 1.2 -6 -4.5 -4 6 -1z" fill="url(#${id}g)" stroke="rgba(20,12,4,.5)" stroke-width="1"/>
    </svg>`);
}
