/*
 * Translations. Every Spell-Box resource keeps its text in `locales/<code>.json`: flat keys, with
 * English (en.json) as the source every other language is checked against.
 *
 *   "gringotts.deposited": "You put {amount} in your vault."
 *   "accounts.triesLeft": "{count, plural, one {# try} other {# tries}} left before the account locks."
 *
 * `{name}` drops a value in. `{count, plural, ...}` picks a form by the number: =0, =1 (exact),
 * zero, one, two, few, many, other (the language's own plural rules). `#` inside it is the number.
 * Nothing in here touches the game, so the same code runs on the server, the client and in pages.
 */

/** One language's text: key -> text. */
export type LocaleTable = Record<string, string>;
/** Every language a resource ships: code -> table. */
export type Locales = Record<string, LocaleTable>;
/** Values for the `{name}` slots. */
export type TranslationVars = Record<string, string | number | boolean | null | undefined>;

/** The language every key is written in first. Anything missing elsewhere falls back to it. */
export const SOURCE_LANGUAGE = 'en';

/** The languages Spell-Box ships. `native` is what players see in the picker. */
export const LANGUAGES: Record<string, { name: string; native: string }> = {
  en: { name: 'English', native: 'English' },
  de: { name: 'German', native: 'Deutsch' },
  nl: { name: 'Dutch', native: 'Nederlands' },
  es: { name: 'Spanish', native: 'Español' },
  fr: { name: 'French', native: 'Français' },
  it: { name: 'Italian', native: 'Italiano' },
  hu: { name: 'Hungarian', native: 'Magyar' },
  pl: { name: 'Polish', native: 'Polski' },
  pt: { name: 'Portuguese', native: 'Português' },
  th: { name: 'Thai', native: 'ภาษาไทย' },
  tr: { name: 'Turkish', native: 'Türkçe' },
  no: { name: 'Norwegian', native: 'Norsk' },
};

/** Other spellings of a language code that should land on one of ours. */
const ALIASES: Record<string, string> = { nb: 'no', nn: 'no', 'no-no': 'no', 'pt-br': 'pt', 'pt-pt': 'pt' };

/**
 * The best of `available` for what a player's browser or settings asked for ("de-AT", "pt-BR",
 * "nb"). Undefined when nothing fits.
 */
export function matchLanguage(wanted: string | readonly string[] | undefined | null, available: readonly string[]): string | undefined {
  const list = Array.isArray(wanted) ? wanted : wanted ? [wanted] : [];
  const have = new Set(available.map((a) => a.toLowerCase()));
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const code = raw.trim().toLowerCase().replace(/_/g, '-');
    if (!code) continue;
    for (const c of [code, ALIASES[code], code.split('-')[0], ALIASES[code.split('-')[0] ?? '']]) {
      if (c && have.has(c)) return available.find((a) => a.toLowerCase() === c);
    }
  }
  return undefined;
}

type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

const rulesCache = new Map<string, { select(n: number): string } | null>();

/** The plural form a number takes in a language, from Intl when the runtime has it, else our own rules. */
export function pluralCategory(lang: string, n: number): PluralCategory {
  let rules = rulesCache.get(lang);
  if (rules === undefined) {
    try {
      const I = (globalThis as { Intl?: { PluralRules?: new (l: string) => { select(n: number): string } } }).Intl;
      rules = I?.PluralRules ? new I.PluralRules(lang) : null;
    } catch { rules = null; }
    rulesCache.set(lang, rules);
  }
  if (rules) return rules.select(n) as PluralCategory;
  const i = Math.floor(Math.abs(n));
  const whole = i === Math.abs(n);
  switch (lang.split('-')[0]) {
    case 'th': return 'other';
    case 'fr': case 'pt': return i === 0 || i === 1 ? 'one' : 'other';
    case 'pl':
      if (!whole) return 'other';
      if (i === 1) return 'one';
      if (i % 10 >= 2 && i % 10 <= 4 && !(i % 100 >= 12 && i % 100 <= 14)) return 'few';
      return 'many';
    default: return n === 1 ? 'one' : 'other';
  }
}

/* ---------------- the message format ---------------- */

type Part = string | { name: string } | { name: string; arms: Record<string, Part[]> };

const parsed = new Map<string, Part[]>();

function parse(text: string): Part[] {
  let i = 0;
  const parts = (inArm: boolean): Part[] => {
    const out: Part[] = [];
    let buf = '';
    while (i < text.length) {
      const c = text[i]!;
      if (c === '}' && inArm) break;
      if (c !== '{') { buf += c; i++; continue; }
      // {name} or {name, plural, ...}
      const close = scanName();
      if (!close) { buf += c; i++; continue; }
      if (buf) { out.push(buf); buf = ''; }
      out.push(close);
    }
    if (buf) out.push(buf);
    return out;
  };
  const scanName = (): Part | null => {
    const start = i;
    const m = /^\{\s*([A-Za-z0-9_.]+)\s*(\}|,\s*plural\s*,)/.exec(text.slice(i));
    if (!m) return null;
    i += m[0].length;
    if (m[2] === '}') return { name: m[1]! };
    const arms: Record<string, Part[]> = {};
    for (;;) {
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text[i] === '}') { i++; return { name: m[1]!, arms }; }
      const sel = /^(=\d+|zero|one|two|few|many|other)\s*\{/.exec(text.slice(i));
      if (!sel) { i = start; return null; }
      i += sel[0].length;
      arms[sel[1]!] = parts(true);
      if (text[i] !== '}') { i = start; return null; }
      i++;
    }
  };
  return parts(false);
}

function render(lang: string, list: Part[], vars: TranslationVars, count?: number): string {
  let out = '';
  for (const p of list) {
    if (typeof p === 'string') { out += count === undefined ? p : p.replace(/#/g, String(count)); continue; }
    const v = vars[p.name];
    if (!('arms' in p)) { out += v === undefined || v === null ? `{${p.name}}` : String(v); continue; }
    const n = Number(v);
    const arm = p.arms[`=${n}`] ?? p.arms[pluralCategory(lang, n)] ?? p.arms.other ?? [];
    out += render(lang, arm, vars, Number.isFinite(n) ? n : undefined);
  }
  return out;
}

/** Fills in a template. `lang` picks the plural rules. Unknown `{slots}` are left as they are. */
export function formatMessage(lang: string, template: string, vars: TranslationVars = {}): string {
  if (!template.includes('{')) return template;
  let p = parsed.get(template);
  if (!p) {
    p = parse(template);
    if (parsed.size > 5000) parsed.clear();
    parsed.set(template, p);
  }
  return render(lang, p, vars);
}

/** The `{slots}` a template uses, for checking translations against English. */
export function placeholders(template: string): string[] {
  const names = new Set<string>();
  const walk = (list: Part[]) => {
    for (const p of list) {
      if (typeof p === 'string') continue;
      names.add(p.name);
      if ('arms' in p) for (const arm of Object.values(p.arms)) walk(arm);
    }
  };
  walk(parse(template));
  return [...names].sort();
}

/**
 * Looks a key up in `lang`, then in English. `overrides` (a server owner's own wording, from
 * sb-core's config/locales) win over both. Undefined when no language has it.
 */
export function lookupMessage(locales: Locales, lang: string, key: string, overrides?: LocaleTable): { text: string; lang: string } | undefined {
  const own = overrides?.[key];
  if (typeof own === 'string') return { text: own, lang };
  const text = locales[lang]?.[key];
  if (typeof text === 'string' && text !== '') return { text, lang };
  const en = locales[SOURCE_LANGUAGE]?.[key];
  if (typeof en === 'string') return { text: en, lang: SOURCE_LANGUAGE };
  return undefined;
}

/** Translates a key, falling back to English and then to the key itself. */
export function translate(locales: Locales, lang: string, key: string, vars?: TranslationVars, overrides?: LocaleTable): string {
  const hit = lookupMessage(locales, lang, key, overrides);
  return hit ? formatMessage(hit.lang, hit.text, vars) : key;
}

/** Puts several resources' locales together (later ones win on the same key). */
export function mergeLocales(...all: (Locales | undefined)[]): Locales {
  const out: Locales = {};
  for (const l of all) {
    if (!l) continue;
    for (const [code, table] of Object.entries(l)) out[code] = { ...out[code], ...table };
  }
  return out;
}

/**
 * A label from config that we ship a translation for (an item, a job, a subject). Server owners
 * can rename things in their config files, and then their name is used as written: the shipped
 * translation only applies while the label is still the one we shipped.
 */
export function translateLabel(locales: Locales, lang: string, key: string, configured: string, overrides?: LocaleTable): string {
  if (overrides && typeof overrides[key] === 'string') return overrides[key]!;
  const shipped = locales[SOURCE_LANGUAGE]?.[key];
  if (shipped === undefined || shipped !== configured) return configured;
  return translate(locales, lang, key, undefined, overrides);
}

/* ---------------- on the client ---------------- */

/** What sb-core tells every client (and every page) about language. */
export interface LanguageState {
  /** The language this player sees. */
  lang: string;
  /** The server's default. */
  fallback: string;
  /** What players can pick from: code and the name in that language. */
  available: { code: string; native: string }[];
  /** Whether players may pick their own (else the server's default is used for everyone). */
  choose: boolean;
  /** The server owner's own wording for this language (sb-core config/locales/<lang>.json). */
  overrides: LocaleTable;
}

/** Client scripts: `t()` for this resource's text in the player's language. */
export interface ClientTranslator {
  t(key: string, vars?: TranslationVars): string;
  /** A name from the server's config (an item, a job): translated when the server sent one, else as configured. */
  label(key: string, configured: string): string;
  readonly lang: string;
}

/**
 * For a client script. `core` is getSpellBoxClient(); pass your resource's locales.
 *
 *   const { t } = createClientTranslator(core, locales);
 */
export function createClientTranslator(core: { language?: () => LanguageState }, locales: Locales): ClientTranslator {
  const state = (): LanguageState | undefined => { try { return core.language?.(); } catch { return undefined; } };
  return {
    t: (key, vars) => { const s = state(); return translate(locales, s?.lang ?? SOURCE_LANGUAGE, key, vars, s?.overrides); },
    label: (key, configured) => state()?.overrides?.[key] ?? configured,
    get lang() { return state()?.lang ?? SOURCE_LANGUAGE; },
  };
}
