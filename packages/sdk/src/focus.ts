/*
 * Who has the mouse and keyboard. One manager in sb-core's client hands input to exactly one web
 * view at a time and always takes it back, so a screen that closes can't leave the cursor behind.
 * These are the shapes it talks in, plus the plain-words report /sbcheck prints.
 */

/**
 * gate: a screen that only exists before a character is in play (login, character select). The
 * manager takes input back from these the moment a character loads, whatever the screen thinks.
 * screen: anything a player opens while playing (a menu, the satchel).
 */
export type FocusKind = 'gate' | 'screen';

/** Why the manager is calling a view's `apply`. */
export type FocusWhy = 'claim' | 'release' | 'revoked' | 'sweep' | 'stray' | 'outranked';

/** What the manager wants done about input a closed view received. */
export type StrayAction = 'ok' | 'unfocus' | 'reset';

/**
 * The manager's answer to a view's own request: what that view should do with its focus right now.
 * Empty means nothing changes (it is waiting behind a higher screen, or already has input).
 */
export interface FocusOrder {
  focused?: boolean;
  why?: FocusWhy;
}

export interface FocusViewInfo {
  resource: string;
  name: string;
  /** Higher wins when two screens are open at once. A view's zIndex is a good value. */
  priority: number;
}

/** What a view can say about itself. All optional: say what you know. */
export interface FocusViewDetails {
  viewId?: number;
  visible?: boolean;
  /** A text box in the page has the keyboard (the game's browserInputFocusChange). */
  keyboard?: boolean;
  ready?: boolean;
}

export interface FocusViewState extends FocusViewInfo, FocusViewDetails {
  id: number;
  /** The screen asked for input and hasn't given it back. */
  wants: boolean;
  /** The manager gave it input (only ever one view). */
  granted: boolean;
  kind: FocusKind | null;
  reason: string | null;
  /** Times the page got a key or click while nothing was meant to be open. */
  strays: number;
  /** Times the view was thrown away and rebuilt because of that. */
  resets: number;
  /** Milliseconds since the page last saw a key or click, or null for never. */
  lastInputMsAgo: number | null;
}

export interface FocusReport {
  inPlay: boolean;
  /** "resource/view" of the one view holding input, or null when the game has it. */
  owner: string | null;
  /** Game.areControlsLocked(): some resource (ours or not) holds a control lock. */
  controlsLocked: boolean | string;
  chatOpen: boolean | string;
  /** Milliseconds since a movement key last reached the game, or null for never. */
  gameKeysMsAgo: number | null;
  views: FocusViewState[];
  /** The last things that happened, oldest first. */
  log: string[];
}

export interface SpellBoxFocusApi {
  /**
   * Tell the manager about a view. `apply` must do the real work: Web.focusView(view, focused).
   * It is called when something else changes who has input (another screen, a character loading,
   * the tidy-up after the last screen closes), never from inside your own claim/release/stray call:
   * those return what to do instead.
   */
  register(info: FocusViewInfo, apply: (focused: boolean, why: FocusWhy) => void, describe?: () => FocusViewDetails): number;
  unregister(id: number): void;
  /** Ask for the mouse and keyboard. Do what the answer says. */
  claim(id: number, kind: FocusKind, reason?: string): FocusOrder;
  /** Give them back. Safe to call twice, or without a claim. Do what the answer says. */
  release(id: number): FocusOrder;
  /** The page got a key or click. 'unfocus': unfocus your view again. 'reset': destroy and rebuild it. */
  stray(id: number, what: string): StrayAction;
  report(): FocusReport;
}

const text = (v: unknown, max = 80): string => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, max);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const flag = (v: unknown): boolean | string => (typeof v === 'boolean' ? v : text(v, 60));

/** A report that came over the network from a client: keep the shape, drop anything else. */
export function cleanFocusReport(input: unknown): FocusReport | null {
  if (!input || typeof input !== 'object') return null;
  const r = input as Record<string, unknown>;
  if (!Array.isArray(r.views)) return null;
  return {
    inPlay: r.inPlay === true,
    owner: typeof r.owner === 'string' ? text(r.owner) : null,
    controlsLocked: flag(r.controlsLocked),
    chatOpen: flag(r.chatOpen),
    gameKeysMsAgo: numOrNull(r.gameKeysMsAgo),
    views: r.views.slice(0, 16).filter((v) => v && typeof v === 'object').map((raw) => {
      const v = raw as Record<string, unknown>;
      return {
        id: num(v.id), resource: text(v.resource, 40), name: text(v.name, 40), priority: num(v.priority),
        wants: v.wants === true, granted: v.granted === true,
        kind: v.kind === 'gate' || v.kind === 'screen' ? v.kind : null,
        reason: typeof v.reason === 'string' ? text(v.reason, 60) : null,
        strays: num(v.strays), resets: num(v.resets), lastInputMsAgo: numOrNull(v.lastInputMsAgo),
        ...(typeof v.viewId === 'number' ? { viewId: v.viewId } : {}),
        ...(typeof v.visible === 'boolean' ? { visible: v.visible } : {}),
        ...(typeof v.keyboard === 'boolean' ? { keyboard: v.keyboard } : {}),
        ...(typeof v.ready === 'boolean' ? { ready: v.ready } : {}),
      };
    }),
    log: Array.isArray(r.log) ? r.log.slice(-30).map((l) => text(l, 160)) : [],
  };
}

const ago = (ms: number | null) => (ms === null ? 'never' : ms < 1000 ? 'just now' : `${Math.round(ms / 1000)}s ago`);
const label = (v: FocusViewInfo) => `${v.resource}/${v.name}`;

/** What is wrong, if anything. Empty when the game has the mouse and keyboard as far as we can tell. */
export function focusProblems(r: FocusReport): string[] {
  const out: string[] = [];
  if (r.inPlay) {
    for (const v of r.views) {
      if (v.granted) out.push(`${label(v)} holds the mouse and keyboard (${v.kind ?? 'screen'}${v.reason ? `: ${v.reason}` : ''})`);
      else if (v.wants) out.push(`${label(v)} is waiting for input it was refused`);
      if (!v.granted && v.keyboard) out.push(`${label(v)} is closed but a text box in its page still has the keyboard`);
      if (!v.granted && v.lastInputMsAgo !== null && v.lastInputMsAgo < 15_000 && v.strays > 0) out.push(`${label(v)} is closed but its page got a key or click ${ago(v.lastInputMsAgo)}`);
    }
    if (r.controlsLocked === true) out.push('a control lock is held (Game.lockControls). Spell-Box never takes one, so it belongs to another resource');
    if (r.chatOpen === true) out.push('the chat box is open');
  }
  return out;
}

/** The report in plain words, one line each: for chat and the server console. */
export function describeFocus(r: FocusReport): string[] {
  const problems = focusProblems(r);
  const lines: string[] = [];
  lines.push(!r.inPlay
    ? `Input: no character in play. ${r.owner ? `${r.owner} has the mouse.` : 'No screen has the mouse.'}`
    : problems.length
      ? `Input: HELD. ${problems.join('; ')}.`
      : 'Input: Spell-Box holds nothing. No screen is open, no page has the keyboard, no control lock.');
  lines.push(`Movement keys last reached the game: ${ago(r.gameKeysMsAgo)} | Control lock: ${r.controlsLocked === true ? 'yes' : r.controlsLocked === false ? 'no' : r.controlsLocked} | Chat open: ${r.chatOpen === true ? 'yes' : r.chatOpen === false ? 'no' : r.chatOpen}`);
  for (const v of r.views) {
    lines.push(`  ${label(v)} (view ${v.viewId ?? '?'}): ${v.granted ? 'HAS INPUT' : v.wants ? 'wants input' : 'closed'}`
      + `${v.visible === undefined ? '' : v.visible ? ', visible' : ', hidden'}`
      + `${v.keyboard ? ', TEXT BOX HAS KEYBOARD' : ''}`
      + `, last key/click ${ago(v.lastInputMsAgo)}`
      + `${v.strays ? `, ${v.strays} stray` : ''}${v.resets ? `, rebuilt ${v.resets}x` : ''}`);
  }
  if (r.log.length) lines.push(`  recent: ${r.log.slice(-8).join(' > ')}`);
  return lines;
}
