/*
 * Translations inside a page. The page brings its resource's locales; sb-core says which language
 * the player sees (through the managed view, as `sb:lang`), and the page redraws when it changes.
 *
 *   import { useLocales, t } from '@spellbox/ui-kit';
 *   import { locales } from '../locales/index.js';
 *   useLocales(locales);
 *   el('button', {}, t('satchel.drop'));
 *
 * Static text in index.html can carry `data-i18n="key"` (and data-i18n-placeholder,
 * data-i18n-title, data-i18n-aria-label); `translatePage()` fills those in, and runs again by
 * itself whenever the language changes.
 */

import {
  SOURCE_LANGUAGE, translate, type LanguageState, type LocaleTable, type Locales, type TranslationVars,
} from '@spellbox/sdk/i18n';
import { on, send } from './dom.js';

let locales: Locales = {};
let state: LanguageState = { lang: SOURCE_LANGUAGE, fallback: SOURCE_LANGUAGE, available: [], choose: false, overrides: {} };
const listeners = new Set<(lang: string) => void>();

/** Hand the page its resource's text. Call once, before drawing anything. */
export function useLocales(...all: Locales[]): void {
  for (const l of all) for (const [code, table] of Object.entries(l)) locales[code] = { ...locales[code], ...table };
  translatePage();
}

/** This page's text in the player's language. */
export function t(key: string, vars?: TranslationVars): string {
  return translate(locales, state.lang, key, vars, state.overrides);
}

/** A name from the server's config (an item, a job, a subject): translated when the server sent one, else as configured. */
export function label(key: string, configured: string): string {
  return state.overrides[key] ?? configured;
}

/** The language the page is showing. */
export const language = (): string => state.lang;
/** Everything sb-core said about language (what can be picked, the server default). */
export const languageState = (): LanguageState => state;

/** Runs when the player's language changes (after the static text is redone). Redraw here. */
export function onLanguage(fn: (lang: string) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The player picked a language (the login screen's picker). sb-core checks it and answers with sb:lang. */
export function chooseLanguage(code: string): void {
  send('sb:setLanguage', { code });
}

const ATTRS: [string, string][] = [['data-i18n-placeholder', 'placeholder'], ['data-i18n-title', 'title'], ['data-i18n-aria-label', 'aria-label']];

/** Fills every data-i18n element under `root` with its text. */
export function translatePage(root: ParentNode = document): void {
  if (typeof document === 'undefined') return;
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-i18n]'))) node.textContent = t(node.dataset.i18n!);
  for (const [attr, target] of ATTRS) {
    for (const node of Array.from(root.querySelectorAll<HTMLElement>(`[${attr}]`))) node.setAttribute(target, t(node.getAttribute(attr)!));
  }
  document.documentElement.lang = state.lang;
}

const apply = (next: Partial<LanguageState> | undefined) => {
  if (!next || typeof next.lang !== 'string') return;
  const changed = next.lang !== state.lang || JSON.stringify(next.overrides ?? {}) !== JSON.stringify(state.overrides);
  state = {
    lang: next.lang,
    fallback: typeof next.fallback === 'string' ? next.fallback : SOURCE_LANGUAGE,
    available: Array.isArray(next.available) ? next.available : [],
    choose: next.choose === true,
    overrides: (next.overrides && typeof next.overrides === 'object' ? next.overrides : {}) as LocaleTable,
  };
  if (!changed) return;
  translatePage();
  for (const fn of listeners) {
    try { fn(state.lang); } catch (e) { setTimeout(() => { throw e; }); }
  }
};

if (typeof window !== 'undefined') {
  on('sb:lang', apply);
  // The player's own browser languages, so sb-core can pick theirs before they choose.
  const tell = () => send('sb:locale', { languages: Array.from(navigator.languages ?? [navigator.language]).slice(0, 8) });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tell); else setTimeout(tell);
}
