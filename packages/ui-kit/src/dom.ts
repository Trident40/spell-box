/* Tiny DOM helpers. No framework: the pages are small and have to start fast inside the game. */

declare function callEvent(name: string, payloadJson: string): void;

/** Talk back to the client script that owns this web view. */
export const send = (name: string, payload: unknown = {}) => {
  try { callEvent(name, JSON.stringify(payload)); } catch { /* running in a normal browser */ }
};

/**
 * True only for a message the client script sent with Web.emit, never for the browser's own events.
 * Our event names share the window with the DOM's: typing in a text box fires a native `input` that
 * bubbles up to window, a form fires `reset`, a script error fires `error`. Taking one of those for a
 * message from the game opened a fresh empty prompt on every key press and left the real one waiting
 * forever, with the mouse and keyboard held (BUG-107).
 */
export const fromGame = (e: Event): boolean => {
  if (!('detail' in e)) return false; // InputEvent, ErrorEvent and friends carry no detail
  const target = e.target as unknown;
  // Something inside the page (a text box, a form) bubbling up, not a message sent to the page.
  if (typeof Node !== 'undefined' && target instanceof Node && target !== document) return false;
  return typeof UIEvent === 'undefined' || !(e instanceof UIEvent);
};

/** Listen for an event the client script sent with Web.emit. Returns a function that stops listening. */
export const on = (name: string, fn: (detail: any) => void): (() => void) => {
  const handler = (e: Event) => { if (fromGame(e)) fn((e as CustomEvent).detail); };
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
};

/*
 * Every page does two things for the client's focus manager, without being asked:
 *  - lets go of the keyboard when the client says the screen closed (a text box left focused in a
 *    closed page can keep hold of it)
 *  - says when it gets a key or a click, so a page that still gets them after closing is caught
 * Capture phase, so the report goes out before the page's own handler closes anything.
 */
let lastTold = 0;
const tell = (t: string) => {
  const now = Date.now();
  if (now - lastTold < 250) return;
  lastTold = now;
  send('sb:input', { t });
};
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => tell('a key'), true);
  window.addEventListener('mousedown', () => tell('a click'), true);
  // Script errors in the page go to the client, which shows them in the red error box.
  let sent = 0;
  const report = (message: string, stack: string) => {
    if (++sent > 30) return; // a page stuck in a loop of errors doesn't flood anyone
    send('sb:error', { message: String(message).slice(0, 500), stack: String(stack ?? '').slice(0, 4000) });
  };
  window.addEventListener('error', (e) => {
    const err = e.error as Error | undefined;
    report(err?.message ?? e.message ?? 'Script error', err?.stack ?? (e.filename ? `    at ${e.filename}:${e.lineno}:${e.colno}` : ''));
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as Error | undefined;
    report(r && typeof r === 'object' && 'message' in r ? `Unhandled promise rejection: ${r.message}` : `Unhandled promise rejection: ${String(r)}`, (r as Error)?.stack ?? '');
  });
  // The browser only fetches a web font once something laid out needs it, which for most pages is
  // after app.js has drawn: text shows in Georgia for a frame, then jumps. Asking for the faces
  // we always use right away starts them loading in parallel with the script instead.
  try {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts?.load) {
      for (const face of ['500 1em Cinzel', '700 1em Cinzel', '500 1em "Cormorant Garamond"', 'italic 500 1em "Cormorant Garamond"', '600 1em "Cormorant Garamond"']) {
        fonts.load(face).catch(() => { /* the fallback fonts are fine */ });
      }
      fonts.ready.then(() => document.documentElement.classList.add('sb-fonts')).catch(() => {});
    }
  } catch { /* an old engine without the font loading API */ }
  window.addEventListener('sb:blur', () => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) active.blur?.();
  });
}

export type Kid = Node | string | null | false | undefined;

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v; else node.setAttribute(k, v);
  }
  node.append(...(kids.filter(Boolean) as (Node | string)[]));
  return node;
}

export const svg = (markup: string) => {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild as SVGElement;
};
