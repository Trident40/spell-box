import type { SpellBoxClientApi } from './api.js';
import type { FocusKind, FocusWhy } from './focus.js';

/*
 * A web view that plays by the rules. Client scripts make their views with this instead of
 * Web.createView, and get: a queue until the page is ready, input through sb-core's focus manager
 * (so it is always given back), and a page that reports keys or clicks it should not be getting.
 */

type Handler = (payload: any) => void;

declare const Web: {
  createView(url: string, options?: { width?: number; height?: number; x?: number; y?: number; zIndex?: number; visible?: boolean; focus?: boolean }): number;
  destroyView(viewId: number): boolean;
  focusView(viewId: number, focused?: boolean): boolean;
  hideView(viewId: number): boolean;
  isViewVisible(viewId: number): boolean;
  on(viewId: number, eventName: string, handler: (payload: unknown) => void): void;
  emit(viewId: number, eventName: string, payload?: unknown): boolean;
  getScreenSize(): { width: number; height: number };
};
declare const Events: { on(name: string, handler: (...args: any[]) => void): void; off?(name: string, handler: (...args: any[]) => void): void } | undefined;
declare const console: { error(...a: unknown[]): void; warn(...a: unknown[]): void };

export interface ManagedViewOptions {
  /** Your resource's name, for /sbcheck. */
  resource: string;
  /** What this view is, for /sbcheck: "hud", "satchel". */
  name: string;
  url: string;
  zIndex: number;
  /** Events whose last payload is sent again if the view ever has to be rebuilt (a HUD's state). */
  replay?: string[];
  /** The manager took input away without you asking (a character loaded over a pre-game screen). Close your screen. */
  onRevoked?: () => void;
  /** The view was rebuilt after misbehaving; the page is fresh. */
  onReset?: () => void;
}

export interface ManagedView {
  /** The Web view id, or -1 when it could not be made (or was destroyed). */
  readonly id: number;
  /** True while this view has asked for input and not given it back. */
  readonly open: boolean;
  /** Web.emit, held back until the page says it is ready. */
  emit(event: string, payload?: unknown): void;
  /** Web.on with the payload already parsed. */
  on(event: string, handler: Handler): void;
  /** Ask for the mouse and keyboard. gate = pre-game screen, screen = something opened while playing. */
  take(kind: FocusKind, reason?: string): void;
  /** Give them back. */
  give(): void;
  /** Gone for good: no view, no input, nothing left behind. */
  destroy(): void;
}

/** Messages held for a page that hasn't said it's ready. A page that never does can't grow this forever. */
const MAX_QUEUE = 500;

const parse = (p: unknown): any => {
  if (typeof p !== 'string') return p ?? {};
  try { return JSON.parse(p); } catch { return {}; }
};

export function createManagedView(core: SpellBoxClientApi, options: ManagedViewOptions): ManagedView {
  const tag = `[${options.resource}] ${options.name}`;
  const safe = <T>(what: string, fn: () => T, fallback: T): T => {
    try { return fn(); } catch (e) { console.error(`${tag}: ${what} failed`, e); return fallback; }
  };

  let view = -1;
  let ready = false;
  let wants = false;
  let dead = false;
  let keyboard = false;
  const queue: [string, unknown][] = [];
  const handlers: [string, Handler][] = [];
  const last = new Map<string, unknown>();

  const apply = (focused: boolean, why: FocusWhy) => {
    if (view >= 0) {
      // A text box left focused inside a closed page can keep the keyboard, so the page lets go too,
      // first, while the view still has focus and the game can see the text box drop it.
      if (!focused && ready) safe('blur', () => Web.emit(view, 'sb:blur', {}), false);
      safe(focused ? 'focus' : 'unfocus', () => Web.focusView(view, focused), false);
    }
    if (why === 'revoked' && !focused) {
      wants = false;
      safe('onRevoked', () => options.onRevoked?.(), undefined);
    }
  };

  const wire = (event: string, handler: Handler) => {
    if (view >= 0) Web.on(view, event, (p) => safe(`"${event}" handler`, () => handler(parse(p)), undefined));
  };

  const make = () => {
    ready = false;
    keyboard = false;
    view = safe('createView', () => {
      const { width, height } = Web.getScreenSize();
      // Never focus: true here. Input is only ever taken with focusView, so there is one way in and one way out.
      return Web.createView(options.url, { width, height, x: 0, y: 0, visible: true, focus: false, zIndex: options.zIndex });
    }, -1);
    if (view < 0) return;
    Web.on(view, 'ready', () => {
      ready = true;
      for (const [e, p] of queue.splice(0)) Web.emit(view, e, p ?? {});
    });
    Web.on(view, 'sb:input', (p) => {
      if (!focus) return;
      const action = safe('stray', () => focus!.stray(regId, String(parse(p).t ?? 'input')), 'ok' as const);
      if (action === 'unfocus') apply(false, 'stray');
      else if (action === 'reset') rebuild();
    });
    // ui-kit pages report their own script errors (window.onerror); they go to the red box.
    Web.on(view, 'sb:error', (p) => {
      const e = parse(p) as { message?: unknown; stack?: unknown };
      if (typeof e.message !== 'string') return;
      safe('report a page error', () => core.errors?.report({
        side: 'page', resource: options.resource, context: options.name,
        message: e.message as string, ...(typeof e.stack === 'string' ? { stack: e.stack } : {}),
      }), undefined);
    });
    // Language: the page says what its browser prefers, and the login screen's picker asks for one.
    Web.on(view, 'sb:locale', (p) => {
      const list = parse(p).languages;
      if (Array.isArray(list)) safe('detect language', () => core.detectLanguage?.(list.filter((x: unknown) => typeof x === 'string').slice(0, 8)), undefined);
    });
    Web.on(view, 'sb:setLanguage', (p) => {
      const code = parse(p).code;
      if (typeof code === 'string') safe('set language', () => core.setLanguage?.(code), undefined);
    });
    for (const [e, h] of handlers) wire(e, h);
    // Every page hears which language to show, first thing after it's ready.
    const lang = safe('read language', () => core.language?.(), undefined);
    if (lang) queue.unshift(['sb:lang', lang]);
  };

  const rebuild = () => {
    if (dead) return;
    const old = view;
    view = -1;
    queue.length = 0;
    if (old >= 0) {
      safe('unfocus', () => Web.focusView(old, false), false);
      safe('destroyView', () => Web.destroyView(old), false);
    }
    make();
    for (const e of options.replay ?? []) if (last.has(e)) queue.push([e, last.get(e)]);
    if (wants && view >= 0) safe('focus', () => Web.focusView(view, true), false);
    safe('onReset', () => options.onReset?.(), undefined);
  };

  // If sb-core's manager can't be reached for any reason, the view still works on its own.
  let focus = core.focus as SpellBoxClientApi['focus'] | undefined;
  const regId = focus
    ? safe('register with the focus manager', () => focus!.register(
      { resource: options.resource, name: options.name, priority: options.zIndex },
      apply,
      () => ({ viewId: view, ready, keyboard, visible: view >= 0 ? safe('isViewVisible', () => Web.isViewVisible(view), false) : false }),
    ), -1)
    : -1;
  if (regId < 0) focus = undefined;

  make();

  // And again whenever it changes.
  const stopLanguage = safe('listen for language', () => core.onLanguage?.((lang) => {
    if (dead || view < 0) return;
    if (!ready) { const i = queue.findIndex(([e]) => e === 'sb:lang'); if (i >= 0) queue.splice(i, 1); queue.unshift(['sb:lang', lang]); return; }
    safe('emit sb:lang', () => Web.emit(view, 'sb:lang', lang), false);
  }), undefined);

  // The game says when a text box in one of our pages takes or drops the keyboard.
  const onInputFocus = (e: { viewId?: number; focused?: boolean }) => {
    if (e && e.viewId === view) keyboard = e.focused === true;
  };
  if (typeof Events !== 'undefined') safe('listen for input focus', () => Events!.on('browserInputFocusChange', onInputFocus), undefined);

  /** Queue a message for a page that isn't ready yet. */
  let warnedFull = false;
  const hold = (event: string, payload: unknown) => {
    // State-like events (the ones replayed after a rebuild) only matter as their latest value, so a
    // HUD pushed fifty times while its page loads sends one message, not fifty.
    if (options.replay?.includes(event)) {
      const i = queue.findIndex(([e]) => e === event);
      if (i >= 0) { queue[i] = [event, payload]; return; }
    }
    if (queue.length >= MAX_QUEUE) {
      queue.shift();
      if (!warnedFull) { warnedFull = true; console.warn(`${tag}: the page never said it was ready; dropping the oldest messages for it`); }
    }
    queue.push([event, payload]);
  };

  return {
    get id() { return view; },
    get open() { return wants; },

    emit(event, payload) {
      if (dead) return;
      if (options.replay?.includes(event)) last.set(event, payload);
      if (!ready) { hold(event, payload); return; }
      if (view >= 0) safe(`emit ${event}`, () => Web.emit(view, event, payload ?? {}), false);
    },

    on(event, handler) {
      handlers.push([event, handler]);
      wire(event, handler);
    },

    take(kind, reason) {
      if (dead || view < 0) return;
      wants = true;
      // The manager answers; this view does its own focusing. No answer at all means no manager.
      const order = focus ? safe('claim', () => focus!.claim(regId, kind, reason), { focused: true, why: 'claim' as FocusWhy }) : { focused: true, why: 'claim' as FocusWhy };
      if (typeof order?.focused === 'boolean') apply(order.focused, order.why ?? 'claim');
    },

    give() {
      if (dead) return;
      wants = false;
      // Unfocus first and unconditionally: whatever the manager thinks, this view lets go.
      apply(false, 'release');
      if (focus) safe('release', () => focus!.release(regId), {});
    },

    destroy() {
      if (dead) return;
      const old = view;
      wants = false;
      if (old >= 0) {
        if (ready) safe('blur', () => Web.emit(old, 'sb:blur', {}), false);
        safe('unfocus', () => Web.focusView(old, false), false);
      }
      dead = true;
      view = -1;
      queue.length = 0;
      last.clear();
      focus?.unregister(regId);
      // Nothing left listening on this view's behalf.
      if (typeof stopLanguage === 'function') safe('stop listening for language', () => stopLanguage(), undefined);
      if (typeof Events !== 'undefined' && typeof Events.off === 'function') safe('stop listening for input focus', () => Events!.off!('browserInputFocusChange', onInputFocus), undefined);
      if (old >= 0) {
        safe('hideView', () => Web.hideView(old), false);
        safe('destroyView', () => Web.destroyView(old), false);
      }
    },
  };
}
