import fs from 'node:fs';
import path from 'node:path';
import {
  LANGUAGES, SOURCE_LANGUAGE, matchLanguage, mergeLocales, translate, translateLabel,
  type LanguageState, type LocaleTable, type Locales, type TranslationVars,
} from '@spellbox/sdk';
import type { CoreConfig } from '../config-schema.js';
import type { Host } from '../host.js';
import type { Logger } from '../kernel/log.js';

interface Seat {
  lang: string;
  /** They (or their account) picked it, as opposed to it being guessed. */
  chosen: boolean;
  /** What their browser asked for, kept until we know whether the account has a choice saved. */
  detected?: string[];
  /** The account was looked up: a detected language may apply now. */
  ready: boolean;
}

/**
 * Who sees which language, and the text for it.
 *
 * Every resource registers its locales here. A player's language is, in order: what they picked
 * (saved on their Spell-Box account), what their browser prefers (when `language.detect` is on),
 * the server default. Server owners can rewrite any line, or add a language of their own, with
 * `config/locales/<code>.json` in sb-core's folder.
 */
export class I18n {
  private locales: Locales = {};
  private overrides: Locales = {};
  /** Names from config files that may have a shipped translation: key -> the name as configured. */
  private readonly labels = new Map<string, string>();
  private readonly seats = new Map<number, Seat>();
  private readonly changeHandlers: ((source: number, lang: string) => void)[] = [];
  /** Saves a picked language on the account. Set by Accounts. */
  persist: (source: number, lang: string) => void = () => {};
  /** Whether this client may change language right now (a rate limit, set by the core). */
  allow: (source: number) => boolean = () => true;
  readonly available: string[];
  readonly fallback: string;

  /** Players may pick their own. */
  get choosable(): boolean { return this.cfg.choose; }

  constructor(private readonly host: Host, private readonly cfg: CoreConfig['language'], private readonly log: Logger) {
    this.overrides = loadOverrides(host.resourceDir, log);
    const wanted = cfg.available.length ? cfg.available : Object.keys(LANGUAGES);
    this.available = [...new Set(wanted.map((c) => c.trim()).filter(Boolean))];
    const unknown = this.available.filter((c) => !LANGUAGES[c] && !this.overrides[c]);
    if (unknown.length) log.warn(`language.available lists ${unknown.join(', ')}, but there is no text for ${unknown.length === 1 ? 'it' : 'them'}. Add config/locales/<code>.json, or players see English.`);
    this.fallback = this.available.includes(cfg.default) ? cfg.default : (this.available[0] ?? SOURCE_LANGUAGE);
    if (this.fallback !== cfg.default) log.warn(`language.default "${cfg.default}" isn't in language.available, using "${this.fallback}"`);
    if (!this.available.includes(this.fallback)) this.available.unshift(this.fallback);

    host.onClient('spellbox:lang', (p, payload) => {
      const msg = (typeof payload === 'string' ? safeJson(payload) : payload) as { detect?: unknown; choose?: unknown } | undefined;
      if (!msg) return;
      if (Array.isArray(msg.detect)) this.detect(p.id, msg.detect.filter((x): x is string => typeof x === 'string').slice(0, 8));
      else if (typeof msg.choose === 'string' && msg.choose.length <= 16 && this.allow(p.id)) this.set(p.id, msg.choose);
    });
  }

  /* ---------------- text ---------------- */

  register(resource: string, locales: Locales): void {
    if (!locales || typeof locales !== 'object') return;
    this.locales = mergeLocales(this.locales, locales);
    this.labelCache.clear();
    const missing = Object.keys(locales).length ? '' : ' (no languages in it)';
    this.log.debug(`${resource}: text for ${Object.keys(locales).join(', ')}${missing}`);
  }

  private langOf(target: number | string): string {
    return typeof target === 'number' ? this.language(target) : (target || this.fallback);
  }

  t(target: number | string, key: string, vars?: TranslationVars): string {
    const lang = this.langOf(target);
    return translate(this.locales, lang, key, vars, this.overrides[lang]);
  }

  /** Like `t`, but undefined when nobody has the key (so a plain sentence can pass through as itself). */
  maybe(target: number | string, key: string, vars?: TranslationVars): string | undefined {
    const lang = this.langOf(target);
    const has = this.overrides[lang]?.[key] !== undefined || this.locales[lang]?.[key] !== undefined || this.locales[SOURCE_LANGUAGE]?.[key] !== undefined;
    return has ? translate(this.locales, lang, key, vars, this.overrides[lang]) : undefined;
  }

  label(target: number | string, key: string, configured?: string): string {
    const lang = this.langOf(target);
    const name = configured ?? this.labels.get(key);
    if (name === undefined) return this.t(lang, key);
    return translateLabel(this.locales, lang, key, name, this.overrides[lang]);
  }

  /** Config names (items, jobs, subjects) with their configured text, so pages can show them translated too. */
  registerLabels(labels: Record<string, string>): void {
    for (const [k, v] of Object.entries(labels ?? {})) if (typeof v === 'string') this.labels.set(k, v);
    this.labelCache.clear();
  }

  private readonly labelCache = new Map<string, LocaleTable>();

  /** Every config name that reads differently in this language: what pages get, so they can show them. */
  private labelsFor(lang: string): LocaleTable {
    let out = this.labelCache.get(lang);
    if (out) return out;
    out = {};
    for (const [key, configured] of this.labels) {
      const text = translateLabel(this.locales, lang, key, configured, this.overrides[lang]);
      if (text !== configured) out[key] = text;
    }
    this.labelCache.set(lang, out);
    return out;
  }

  languages(): { code: string; name: string; native: string }[] {
    return this.available.map((code) => ({
      code,
      name: LANGUAGES[code]?.name ?? code,
      native: LANGUAGES[code]?.native ?? this.overrides[code]?.['core.language.name'] ?? code,
    }));
  }

  /* ---------------- who sees what ---------------- */

  language(source: number): string {
    return this.seats.get(source)?.lang ?? this.fallback;
  }

  /** A player joined and their account was looked up. `saved` is the language stored on it, if any. */
  connect(source: number, saved: string | null | undefined): void {
    const seat = this.seats.get(source) ?? { lang: this.fallback, chosen: false, ready: false };
    seat.ready = true;
    const pick = this.cfg.choose && saved ? matchLanguage(saved, this.available) : undefined;
    if (pick) { seat.lang = pick; seat.chosen = true; }
    else if (!seat.chosen && this.cfg.detect && seat.detected) seat.lang = matchLanguage(seat.detected, this.available) ?? seat.lang;
    this.seats.set(source, seat);
    this.push(source);
  }

  /** The account they signed in to (which may not be the one this PC was linked to). */
  signedIn(source: number, saved: string | null | undefined): void {
    const seat = this.seats.get(source);
    if (!seat) return this.connect(source, saved);
    if (seat.chosen) {
      // Picked on the login screen: that's their choice now.
      if (seat.lang !== saved) this.persist(source, seat.lang);
      return;
    }
    const pick = this.cfg.choose && saved ? matchLanguage(saved, this.available) : undefined;
    if (pick && pick !== seat.lang) { seat.lang = pick; seat.chosen = true; this.changed(source); }
    else if (pick) seat.chosen = true;
  }

  detect(source: number, languages: string[]): void {
    const seat = this.seats.get(source) ?? { lang: this.fallback, chosen: false, ready: false };
    this.seats.set(source, seat);
    if (seat.detected) return; // the first page to ask decides; the rest are the same browser
    seat.detected = languages;
    if (!seat.ready || seat.chosen || !this.cfg.detect) return;
    const pick = matchLanguage(languages, this.available);
    if (pick && pick !== seat.lang) { seat.lang = pick; this.changed(source); }
  }

  set(source: number, code: string): boolean {
    if (!this.cfg.choose) return false;
    const pick = matchLanguage(code, this.available);
    if (!pick) return false;
    const seat = this.seats.get(source) ?? { lang: this.fallback, chosen: false, ready: true };
    this.seats.set(source, seat);
    const before = seat.lang;
    const wasChosen = seat.chosen;
    seat.lang = pick;
    seat.chosen = true;
    // Picking the language they already have is nothing to write down again.
    if (before !== pick || !wasChosen) this.persist(source, pick);
    if (before !== pick) this.changed(source); else this.push(source);
    return true;
  }

  drop(source: number): void { this.seats.delete(source); }

  onChange(handler: (source: number, lang: string) => void): void { this.changeHandlers.push(handler); }

  state(source: number): LanguageState {
    const lang = this.language(source);
    return {
      lang,
      fallback: this.fallback,
      available: this.languages().map(({ code, native }) => ({ code, native })),
      choose: this.cfg.choose,
      overrides: { ...this.labelsFor(lang), ...this.overrides[lang] },
    };
  }

  private push(source: number): void {
    this.host.getPlayer(source)?.emit('spellbox:push', { event: 'lang', payload: this.state(source) });
  }

  private changed(source: number): void {
    this.push(source);
    for (const h of this.changeHandlers) {
      try { h(source, this.language(source)); } catch (e) { this.log.error('language change handler failed', e); }
    }
  }
}

/** config/locales/<code>.json: a server owner's own wording. Flat keys, like the shipped files. */
function loadOverrides(resourceDir: string, log: Logger): Locales {
  const dir = path.join(resourceDir, 'config', 'locales');
  const out: Locales = {};
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return out; }
  for (const file of files) {
    const code = file.slice(0, -5);
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('it should be one object of "key": "text" pairs');
      const table: LocaleTable = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string') table[k] = v;
      out[code] = table;
      log.info(`config/locales/${file}: ${Object.keys(table).length} line(s) of your own wording`);
    } catch (e) {
      log.warn(`config/locales/${file} was skipped: ${(e as Error).message}`);
    }
  }
  return out;
}

/** The names in items.json, jobs.json and gangs.json, under the keys their translations use. */
export function definitionLabels(defs: {
  items: Record<string, { label: string; description?: string | undefined }>;
  jobs: Record<string, { label: string; grades: Record<string, { label: string }> }>;
  gangs: Record<string, { label: string; grades: Record<string, { label: string }> }>;
}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, item] of Object.entries(defs.items)) {
    out[`core.item.${name}`] = item.label;
    if (item.description) out[`core.item.${name}.description`] = item.description;
  }
  for (const [kind, all] of [['job', defs.jobs], ['gang', defs.gangs]] as const) {
    for (const [name, def] of Object.entries(all)) {
      out[`core.${kind}.${name}`] = def.label;
      for (const [grade, g] of Object.entries(def.grades)) out[`core.${kind}.${name}.${grade}`] = g.label;
    }
  }
  return out;
}

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return undefined; } }
