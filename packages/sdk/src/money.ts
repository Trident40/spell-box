import { pluralCategory } from './i18n.js';

/**
 * Wizarding money. Everything is stored as whole Knuts so there's never any rounding:
 *   1 Galleon = 17 Sickles, 1 Sickle = 29 Knuts, so 1 Galleon = 493 Knuts.
 */
export const KNUTS_PER_SICKLE = 29;
export const SICKLES_PER_GALLEON = 17;
export const KNUTS_PER_GALLEON = KNUTS_PER_SICKLE * SICKLES_PER_GALLEON;

export interface Coins { galleons: number; sickles: number; knuts: number }

/** Build an amount in Knuts: `coins(5, 3, 2)` is 5 Galleons, 3 Sickles and 2 Knuts. */
export function coins(galleons = 0, sickles = 0, knuts = 0): number {
  return Math.round(galleons * KNUTS_PER_GALLEON + sickles * KNUTS_PER_SICKLE + knuts);
}

/** Split Knuts into Galleons, Sickles and Knuts. */
export function splitCoins(total: number): Coins {
  const sign = total < 0 ? -1 : 1;
  let k = Math.abs(Math.round(total));
  const galleons = Math.floor(k / KNUTS_PER_GALLEON); k -= galleons * KNUTS_PER_GALLEON;
  const sickles = Math.floor(k / KNUTS_PER_SICKLE); k -= sickles * KNUTS_PER_SICKLE;
  return { galleons: galleons * sign, sickles: sickles * sign, knuts: k * sign };
}

type CoinWord = Partial<Record<'one' | 'few' | 'many' | 'other', string>> & { other: string };

/**
 * The coins in each language, as the books translate them, plus the one-letter short forms.
 * Plural forms follow the language's own rules (Polish has three).
 */
export const COIN_NAMES: Record<string, { galleon: CoinWord; sickle: CoinWord; knut: CoinWord; short: [string, string, string]; and?: string }> = {
  en: { galleon: { one: 'Galleon', other: 'Galleons' }, sickle: { one: 'Sickle', other: 'Sickles' }, knut: { one: 'Knut', other: 'Knuts' }, short: ['G', 'S', 'K'] },
  de: { galleon: { one: 'Galleone', other: 'Galleonen' }, sickle: { one: 'Sickel', other: 'Sickel' }, knut: { one: 'Knut', other: 'Knuts' }, short: ['G', 'S', 'K'] },
  nl: { galleon: { one: 'Galjoen', other: 'Galjoenen' }, sickle: { one: 'Sikkel', other: 'Sikkels' }, knut: { one: 'Knoet', other: 'Knoeten' }, short: ['G', 'S', 'K'] },
  es: { galleon: { one: 'galeón', other: 'galeones' }, sickle: { one: 'sickle', other: 'sickles' }, knut: { one: 'knut', other: 'knuts' }, short: ['G', 'S', 'K'] },
  fr: { galleon: { one: 'Gallion', other: 'Gallions' }, sickle: { one: 'Mornille', other: 'Mornilles' }, knut: { one: 'Noise', other: 'Noises' }, short: ['G', 'M', 'N'] },
  it: { galleon: { one: 'Galeone', other: 'Galeoni' }, sickle: { one: 'Falce', other: 'Falci' }, knut: { one: 'Zellino', other: 'Zellini' }, short: ['G', 'F', 'Z'] },
  hu: { galleon: { other: 'galleon' }, sickle: { other: 'sarló' }, knut: { other: 'knút' }, short: ['G', 'S', 'K'] },
  pl: { galleon: { one: 'galeon', few: 'galeony', many: 'galeonów', other: 'galeona' }, sickle: { one: 'sykl', few: 'sykle', many: 'sykli', other: 'sykla' }, knut: { one: 'knut', few: 'knuty', many: 'knutów', other: 'knuta' }, short: ['G', 'S', 'K'] },
  pt: { galleon: { one: 'galeão', other: 'galeões' }, sickle: { one: 'sicle', other: 'sicles' }, knut: { one: 'nuque', other: 'nuques' }, short: ['G', 'S', 'N'] },
  th: { galleon: { other: 'เกลเลียน' }, sickle: { other: 'ซิกเกิ้ล' }, knut: { other: 'นัท' }, short: ['G', 'S', 'K'] },
  tr: { galleon: { other: 'Galleon' }, sickle: { other: 'Sickle' }, knut: { other: 'Knut' }, short: ['G', 'S', 'K'] },
  no: { galleon: { one: 'galleon', other: 'galleoner' }, sickle: { one: 'sigd', other: 'sigder' }, knut: { one: 'knut', other: 'knuter' }, short: ['G', 'S', 'K'] },
};

/**
 * Human-readable money, in English unless you pass a language.
 *   formatCoins(2500)                -> "5 Galleons, 1 Sickle, 6 Knuts"
 *   formatCoins(2500, 'short')       -> "5G 1S 6K"
 *   formatCoins(2500, 'fr')          -> "5 Gallions, 1 Mornille, 6 Noises"
 *   formatCoins(2500, 'short', 'fr') -> "5G 1M 6N"
 *   formatCoins(2500, player.language())
 */
export function formatCoins(total: number, styleOrLang: string = 'long', lang?: string): string {
  const style = styleOrLang === 'short' || styleOrLang === 'long' ? styleOrLang : 'long';
  const code = (styleOrLang === 'short' || styleOrLang === 'long' ? lang : styleOrLang) ?? 'en';
  const names = COIN_NAMES[code] ?? COIN_NAMES[code.split('-')[0] ?? ''] ?? COIN_NAMES.en!;
  const { galleons, sickles, knuts } = splitCoins(total);
  const parts: [number, CoinWord, string][] = [[galleons, names.galleon, names.short[0]], [sickles, names.sickle, names.short[1]], [knuts, names.knut, names.short[2]]];
  const shown = parts.filter(([n]) => n !== 0);
  const word = (n: number, w: CoinWord) => w[pluralCategory(code, Math.abs(n)) as keyof CoinWord] ?? w.other;
  if (!shown.length) return style === 'short' ? `0${names.short[2]}` : `0 ${word(0, names.knut)}`;
  return style === 'short'
    ? shown.map(([n, , s]) => `${n}${s}`).join(' ')
    : shown.map(([n, w]) => `${n} ${word(n, w)}`).join(', ');
}

/**
 * Reads money people type: "5g 3s 2k", "5g", "12s", "40k", "5 galleons 2 sickles", or a bare
 * number (Galleons). Returns Knuts, or null when it doesn't make sense.
 */
export function parseCoins(input: string | number): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? coins(input) : null;
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return coins(Number(s));
  const re = /(-?\d+)\s*(g|galleons?|s|sickles?|k|knuts?)\b/g;
  let total = 0; let matched = '';
  for (const m of s.matchAll(re)) {
    const n = Number(m[1]);
    total += m[2]!.startsWith('g') ? n * KNUTS_PER_GALLEON : m[2]!.startsWith('s') ? n * KNUTS_PER_SICKLE : n;
    matched += m[0];
  }
  return matched.replace(/\s/g, '') === s.replace(/[\s,]/g, '') ? total : null;
}
