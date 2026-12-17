import path from 'node:path';
import { build } from 'esbuild';
import { acrossResources } from './boundary.js';

/*
 * A pretend game client: runs the real client scripts (bundled the way they ship) against fake
 * `Web`, `Events`, `Key`... globals, one sandbox per resource like the game does.
 *
 * The part that matters is who has the mouse and keyboard. We can't see inside ArcaneMP, so the
 * fake is deliberately the STRICTEST game we can imagine, with every way input could get stuck:
 *  - focus is counted: two focusView(true) need two focusView(false)
 *  - createView({ focus: true }) is a hold that focusView(false) does not undo
 *  - a text box left focused in a page keeps the keyboard until the page blurs it or the view dies
 *  - a hidden view still captures if it is focused
 *  - a resource can only touch its own views
 * Client code that leaves nothing captured here leaves nothing captured under any kinder rules.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const bundles = new Map<string, Promise<string>>();

/** A client entry point, bundled exactly like scripts/build-resource.mjs does it. */
export function bundle(entry: string): Promise<string> {
  let b = bundles.get(entry);
  if (!b) {
    b = build({
      entryPoints: [path.resolve(ROOT, entry)], bundle: true, write: false, platform: 'neutral', target: 'es2022', format: 'iife', logLevel: 'silent',
    }).then((r) => r.outputFiles[0]!.text);
    bundles.set(entry, b);
  }
  return b;
}

export const CLIENTS = {
  'sb-core': 'resources/sb-core/client/main.ts',
  'sb-ui': 'resources/sb-ui/client/main.ts',
  'sb-login': 'resources/sb-login/client/main.ts',
  'sb-characters': 'resources/sb-characters/client/main.ts',
  'sb-inventory': 'resources/sb-inventory/client/main.ts',
} as const;

type Fn = (...args: any[]) => any;

export interface FakeView {
  id: number;
  owner: string;
  url: string;
  zIndex: number;
  visible: boolean;
  destroyed: boolean;
  /** focusView(true) calls not yet undone. */
  focus: number;
  /** Made with focus: true. Only destroying the view lets go. */
  createHold: boolean;
  /** A text box in the page has the keyboard. */
  textBox: boolean;
  /** Everything the client script sent the page with Web.emit. */
  received: { event: string; payload: any }[];
  handlers: Map<string, Fn[]>;
}

/** Stands in for any game namespace we don't care about: every call works and returns nothing. */
const loose = (over: Record<string, unknown> = {}): any => new Proxy(over, {
  get: (t, k) => (k in t ? (t as any)[k] : typeof k === 'symbol' ? undefined : () => undefined),
});

export class FakeGame {
  readonly views = new Map<number, FakeView>();
  readonly exports: Record<string, Record<string, unknown>> = {};
  readonly logs: string[] = [];
  readonly sentToServer: { name: string; payload: any }[] = [];
  /** Where Events.emitServer goes. Set by `connect`, or by a test. */
  toServer: (name: string, payload: unknown) => void = () => {};
  /** Control locks by resource (Game.lockControls). */
  readonly locks = new Map<string, number>();
  /** Movement keys the game itself received. */
  gameKeys = 0;
  chatOpen = false;
  /** What Game.setClipboard last put on the clipboard. */
  clipboard = '';
  /** Resources holding the game's pause menu shut (Game.setPauseMenuEnabled(false)). */
  readonly pauseHolds = new Set<string>();

  private nextView = 1;
  private clock = 1_000_000;
  private timers: { at: number; id: number; fn: Fn }[] = [];
  private nextTimer = 1;
  private readonly events = new Map<string, { owner: string; fn: Fn }[]>();
  private readonly keys = new Map<string, Fn[]>();
  private readonly keybinds = new Map<string, string>();
  /** More of the game, for a test that needs it (LocalPlayer, Minimap, Broom...). Set before start(). */
  readonly extra: Record<string, unknown> = {};
  /** Keys taken away from the game with Game.setKeySwallowed. */
  readonly swallowed = new Set<string>();

  /* ---------------- what a test looks at ---------------- */

  /** Everything holding the mouse or keyboard away from the game. Empty means the player can play. */
  captured(): string[] {
    const out: string[] = [];
    for (const v of this.views.values()) {
      if (v.destroyed) continue;
      const who = `${v.owner} view ${v.id}`;
      if (v.focus > 0) out.push(`${who} is focused${v.focus > 1 ? ` x${v.focus}` : ''}`);
      if (v.createHold) out.push(`${who} was created with focus: true`);
      if (v.textBox) out.push(`${who} has a text box holding the keyboard`);
    }
    for (const [r, n] of this.locks) if (n > 0) out.push(`${r} holds ${n} control lock(s)`);
    if (this.chatOpen) out.push('chat is open');
    return out;
  }

  view(owner: string): FakeView {
    const v = [...this.views.values()].reverse().find((x) => x.owner === owner && !x.destroyed);
    if (!v) throw new Error(`${owner} has no live view`);
    return v;
  }
  has(owner: string): boolean { return [...this.views.values()].some((x) => x.owner === owner && !x.destroyed); }

  /** The view that would get a key press right now, as the strict game sees it. */
  private target(): FakeView | undefined {
    return [...this.views.values()].filter((v) => !v.destroyed && (v.focus > 0 || v.createHold || v.textBox)).sort((a, b) => b.zIndex - a.zIndex)[0];
  }

  /* ---------------- what a test does ---------------- */

  /** The page calls back to its client script (callEvent). */
  page(v: FakeView, event: string, payload: unknown = {}) {
    for (const h of [...(v.handlers.get(event) ?? [])]) h(JSON.stringify(payload));
  }

  /** The player clicks into a text box on a page. Only lands if that page can be clicked. */
  typeInto(v: FakeView) {
    if (v.destroyed || !(v.focus > 0 || v.createHold)) return false;
    v.textBox = true;
    this.fire('browserInputFocusChange', v.owner, { viewId: v.id, focused: true });
    return true;
  }

  /** The player presses a movement key: it lands on a page, on the game, or nowhere (a lock or chat has it). */
  pressKey(key = 'w'): 'game' | 'blocked' | FakeView {
    const v = this.target();
    if (v) { this.page(v, 'sb:input', { t: 'a key' }); return v; } // what ui-kit's guard reports
    if (this.captured().length) return 'blocked';
    this.gameKeys++;
    for (const h of [...(this.keys.get(key) ?? [])]) h();
    return 'game';
  }

  pressKeybind(id: string) { if (this.keybinds.has(id) && !this.captured().length) this.fire('keybindPressed', null, id); }

  /** Something the server sent this client. */
  fromServer(name: string, payload: unknown) { this.fire(name, null, JSON.stringify(payload)); }
  push(event: string, payload: unknown = {}) { this.fromServer('spellbox:push', { event, payload }); }

  /** Runs timers due in the next `ms`, in order, letting promises settle in between. */
  async advance(ms: number) {
    const until = this.clock + ms;
    for (;;) {
      await settle();
      const due = this.timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.clock = Math.max(this.clock, due.at);
      try { due.fn(); } catch (e) { this.logs.push(`timer threw: ${(e as Error).message}`); }
    }
    this.clock = until;
    await settle();
  }

  /* ---------------- the game, as each resource sees it ---------------- */

  private fire(name: string, owner: string | null, ...args: unknown[]) {
    for (const h of [...(this.events.get(name) ?? [])]) if (owner === null || h.owner === owner) h.fn(...args);
  }

  private own(resource: string, id: number): FakeView | undefined {
    const v = this.views.get(id);
    return v && !v.destroyed && v.owner === resource ? v : undefined;
  }

  private globals(resource: string) {
    const game = this;
    const log = (level: string) => (...a: unknown[]) => { game.logs.push(`${level} ${a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.message : JSON.stringify(x))).join(' ')}`); };
    const Web = {
      getScreenSize: () => ({ width: 1920, height: 1080 }),
      createView(url: string, o: { zIndex?: number; visible?: boolean; focus?: boolean } = {}) {
        const v: FakeView = {
          id: game.nextView++, owner: resource, url, zIndex: o.zIndex ?? 0, visible: o.visible !== false, destroyed: false,
          focus: 0, createHold: o.focus === true, textBox: false, received: [], handlers: new Map(),
        };
        game.views.set(v.id, v);
        // The page loads, then says it is ready.
        game.setTimer(() => { if (!v.destroyed) game.page(v, 'ready'); }, 50);
        return v.id;
      },
      destroyView(id: number) {
        const v = game.own(resource, id);
        if (!v) return false;
        v.destroyed = true; v.focus = 0; v.createHold = false; v.textBox = false; v.visible = false;
        return true;
      },
      showView(id: number) { const v = game.own(resource, id); if (v) v.visible = true; return !!v; },
      hideView(id: number) { const v = game.own(resource, id); if (v) v.visible = false; return !!v; },
      isViewVisible(id: number) { return game.own(resource, id)?.visible === true; },
      focusView(id: number, focused = true) {
        const v = game.own(resource, id);
        if (!v) return false;
        if (focused) v.focus++;
        else if (v.focus > 0) v.focus--;
        return true;
      },
      on(id: number, event: string, handler: Fn) {
        const v = game.own(resource, id);
        if (!v) return;
        v.handlers.set(event, [...(v.handlers.get(event) ?? []), handler]);
      },
      emit(id: number, event: string, payload?: unknown) {
        const v = game.own(resource, id);
        if (!v) return false;
        v.received.push({ event, payload: payload === undefined ? undefined : JSON.parse(JSON.stringify(payload)) });
        // What ui-kit does in every page when the client says the screen closed.
        if (event === 'sb:blur' && v.textBox) {
          v.textBox = false;
          game.fire('browserInputFocusChange', v.owner, { viewId: v.id, focused: false });
        }
        return true;
      },
    };
    return {
      Web,
      Events: {
        on: (name: string, fn: Fn) => { game.events.set(name, [...(game.events.get(name) ?? []), { owner: resource, fn }]); },
        emitServer: (name: string, payload: unknown) => {
          const copy = payload === undefined ? undefined : JSON.parse(JSON.stringify(payload));
          game.sentToServer.push({ name, payload: copy });
          game.toServer(name, copy);
        },
      },
      Exports: { register: (name: string, value: unknown) => { (game.exports[resource] ??= {})[name] = value; } },
      Imports: { get: (name: string) => acrossResources(game.exports[name]) },
      Key: {
        bind: (key: string, a: unknown, b?: Fn) => { const fn = (typeof a === 'function' ? a : b) as Fn; game.keys.set(key, [...(game.keys.get(key) ?? []), fn]); return true; },
        unbind: (key: string, _state?: string, fn?: Fn) => { const l = game.keys.get(key) ?? []; game.keys.set(key, fn ? l.filter((h) => h !== fn) : []); return true; },
        isDown: () => false,
      },
      Keybinds: {
        define: (id: string, o: { key: string }) => { game.keybinds.set(id, o.key); },
        getKey: (id: string) => { if (!game.keybinds.has(id)) throw new TypeError(`no keybind ${id}`); return game.keybinds.get(id)!; },
      },
      Game: loose({
        setClipboard: (text: string) => { game.clipboard = String(text); return true; },
        setPauseMenuEnabled: (on: boolean) => { if (on) game.pauseHolds.delete(resource); else game.pauseHolds.add(resource); },
        lockControls: (on: boolean) => { game.locks.set(resource, Math.max(0, (game.locks.get(resource) ?? 0) + (on ? 1 : -1))); },
        areControlsLocked: () => [...game.locks.values()].some((n) => n > 0),
        setKeySwallowed: (key: string, on: boolean) => { if (on) game.swallowed.add(key); else game.swallowed.delete(key); },
      }),
      Chat: loose({ isOpen: () => game.chatOpen }),
      Hud: loose({ groups: () => [], hideGroup: () => true, showGroup: () => true, setVisible: () => true }),
      Nametags: loose(), Voice: loose({ getVolume: () => 1 }), World: loose(), MapIcons: loose({ list: () => [] }),
      LocalPlayer: loose(), Camera: loose({ state: { active: false } }),
      Creator: loose({ isActive: () => false, getCapabilities: () => ({ session: false, sessionHolder: 'none' }) }),
      CreatorPreview: loose(), AvatarPreview: loose(), Spells: loose(), SpellLearning: loose(),
      console: { log: log('log'), warn: log('warn'), error: log('error') },
      setTimeout: (fn: Fn, ms = 0) => game.setTimer(fn, ms),
      clearTimeout: (id: number) => { game.timers = game.timers.filter((t) => t.id !== id); },
      // The real Date, on the fake clock.
      Date: class extends Date {
        constructor(...a: any[]) { super(...((a.length ? a : [game.clock]) as [number])); }
        static override now() { return game.clock; }
      },
      ...game.extra,
    };
  }

  private setTimer(fn: Fn, ms: number) {
    const id = this.nextTimer++;
    this.timers.push({ at: this.clock + Math.max(0, ms), id, fn });
    return id;
  }

  /** Starts a resource's client script, bundled from its real entry point. */
  async start(resource: string, entry: string = (CLIENTS as Record<string, string>)[resource]!) {
    this.startSource(resource, await bundle(entry));
    await settle();
  }

  /**
   * Starts a script given as source. The game's globals are handed in as parameters, so each
   * resource sees its own `Web`, `Events`, timers and clock while sharing this process's realm
   * (values crossing between resources go through tests/boundary.ts, like the server tests).
   */
  startSource(resource: string, source: string) {
    const g = this.globals(resource) as Record<string, unknown>;
    const names = Object.keys(g);
    new Function(...names, source)(...names.map((n) => g[n]));
  }
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

/** The Spell-Box client resources, started in dependency order. */
export async function startClient(resources: (keyof typeof CLIENTS)[] = ['sb-core', 'sb-ui', 'sb-login', 'sb-characters', 'sb-inventory']): Promise<FakeGame> {
  const game = new FakeGame();
  for (const r of resources) await game.start(r);
  return game;
}

/**
 * Wires a fake client to a player on the fake host: what the server emits reaches the client's
 * scripts, and what they send goes back through the server's real handlers.
 */
export function connect(game: FakeGame, host: { callClient(id: number, name: string, payload: unknown): Promise<void> }, player: { id: number; events: { name: string; payload: any }[]; emit(name: string, payload: unknown): void }) {
  const seen = player.events.length;
  const emit = player.emit.bind(player);
  player.emit = (name, payload) => { emit(name, payload); game.fromServer(name, payload); };
  game.toServer = (name, payload) => { void host.callClient(player.id, name, payload); };
  for (const e of player.events.slice(0, seen)) game.fromServer(e.name, e.payload);
}
