import { createMotes } from './motes.js';

/**
 * A full-screen layer (character select, dialogs) with the motes behind it and its own keyboard
 * handling. Needs `<canvas id="motes" hidden>` and `<div id="screen" hidden>` in the page.
 */
export function createStage(root: HTMLElement, canvas: HTMLCanvasElement) {
  const motes = createMotes(canvas);
  let keys: ((e: KeyboardEvent) => void) | null = null;

  return {
    get open() { return !root.hidden && !root.classList.contains('leaving'); },
    show(content: HTMLElement, onKey?: (e: KeyboardEvent) => void) {
      root.classList.remove('leaving');
      root.replaceChildren(content);
      root.hidden = false;
      keys = onKey ?? null;
      motes.start();
      (content.querySelector('[autofocus], input, .btn-gold') as HTMLElement | null)?.focus();
    },
    hide() {
      if (root.hidden) return;
      keys = null;
      root.classList.add('leaving');
      motes.stop();
      setTimeout(() => { if (root.classList.contains('leaving')) { root.hidden = true; root.replaceChildren(); } }, 350);
    },
    /** Pass keydown events here; they go to whatever is showing. */
    key(e: KeyboardEvent) { keys?.(e); },
  };
}
