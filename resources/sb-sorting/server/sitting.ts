/** What the sitting screen is sent and sends back. The page keeps its own copy of these shapes. */

/** One line of the supplies list, in this player's language. */
export interface SupplyLine { item: string; label: string; need: number; have: number }

/** Pushed to the client as `sb-sorting:open` when the Hat will see them (or to show what they still have to buy). */
export interface SittingView {
  mode: 'random' | 'quiz' | 'choice';
  /** The whole list with what they hold. Empty when the server has no required list. */
  supplies: SupplyLine[];
  /** False: something is missing. The page shows the list and no sitting. */
  ready: boolean;
}

export type Verdict = { ok: true; house: string } | { ok: false; reason: string };

export const OPEN = 'sb-sorting:open';
export const CLOSE = 'sb-sorting:close';
export const PAPER = 'sb-sorting:paper';
export const DECIDE = 'sb-sorting:decide';
export const LEAVE = 'sb-sorting:leave';
