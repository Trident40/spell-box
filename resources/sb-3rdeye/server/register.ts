import type {
  EyeChoice, EyeContext, EyeEntityType, EyeMeta, EyeOption, EyePrompt, EyeTarget, EyeVec3, MenuItem, SpellBoxPlayer, SpellBoxServerApi, SpellBoxThirdEyeApi,
} from '@spellbox/sdk';
import { formatCoins, parseCoins } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import {
  EV, ENTITY_TYPES, checkTarget, dist, findOption, interestOf, isVec3, matches, normalize, optionKey, pick, splitKey, splitPath,
  type EyeClientConfig, type HitForMatch, type Interest, type Normalized, type WireOption,
} from '../shared/match.js';
import { DEFAULTS, eyeSchema, type EyeConfig } from './config.js';
import { addInteractions } from './interactions.js';
import { locales } from '../locales/index.js';

/** One thing in the world, as the server sees it. */
export interface EyeEntity { id: number; position: EyeVec3; modelPath?: string | null }

/** What sb-3rdeye needs from the game. main.ts has the real one; tests pass a fake. */
export interface EyeWorld {
  find(type: EyeEntityType, id: number): EyeEntity | null;
  /** Where this player is, in cm. */
  position(source: number): EyeVec3 | null;
  /** The map this player is on ("Overland", a dungeon...), when the game says. */
  areaId(source: number): string | null;
}

export interface EyeOptions {
  resourceDir: string;
  config?: unknown;
  world: EyeWorld;
  /** Hears `resourceStop` so a stopped resource's options go with it. */
  onResourceStop?: (handler: (name: string) => void) => void;
}

export interface ThirdEye {
  api: SpellBoxThirdEyeApi;
  config: EyeConfig;
}

/** Kept for resources that imported it before `disabled` moved into the SDK's EyeOption. */
export type EyeOptionEx = EyeOption;

type Verdict = { show: false } | { show: true; disabled?: string; retryIn?: number };
const HIDE: Verdict = { show: false };
const SHOW: Verdict = { show: true };

/** A player who looked this recently still hears that the options changed. */
const LOOKING_MS = 15_000;

interface Registration {
  id: string;
  resource: string | null;
  spec: EyeTarget;
  options: Normalized<EyeOption>[];
}

interface Parsed { hit: HitForMatch; entity: EyeEntity | null; target: SpellBoxPlayer | null }

interface PlayerState {
  enabled: boolean;
  last: { seq: number; hit: HitForMatch; keys: Set<string> } | null;
  /** When they last asked what's under the eye. */
  lookedAt: number;
}

const RESOURCE = 'sb-3rdeye';

/**
 * sb-3rdeye: hold a key, an eye opens in the middle of the screen, and whatever it rests on (a
 * player, an NPC, a beast, a prop, a spot on the map) shows what you can do with it. Resources add
 * the options; this decides who sees what, and checks everything again on the server before it runs.
 */
export function register(sb: SpellBoxServerApi, options: EyeOptions): ThirdEye {
  const log = sb.logger(RESOURCE);
  sb.i18n.register(RESOURCE, locales);
  const config = options.config !== undefined
    ? (() => { const r = eyeSchema.safeParse({ ...DEFAULTS, ...(options.config as object) }); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, '3rdeye', eyeSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;
  const debug = (msg: string) => { if (config.debug) log.info(`[debug] ${msg}`); };

  /* ---------------- registrations ---------------- */

  const registrations = new Map<string, Registration>();
  let nextId = 1;

  // What the server has options for, in short. Clients skip asking about anything outside it.
  let interest: Interest = interestOf([]);
  let interestText = JSON.stringify(interest);

  // Tell everyone who's looking to ask again after a change, at most every 100 ms.
  let invalidating: ReturnType<typeof setTimeout> | null = null;
  const invalidate = () => {
    if (invalidating) return;
    invalidating = setTimeout(() => {
      invalidating = null;
      const next = interestOf([...registrations.values()].map((r) => r.spec));
      const text = JSON.stringify(next);
      if (text !== interestText) {
        interest = next;
        interestText = text;
        for (const p of sb.getPlayers()) p.push(EV.interest, interest);
      }
      // Only people using the eye care. Everyone else asks afresh the next time they open it.
      const since = Date.now() - LOOKING_MS;
      for (const [source, st] of states) {
        if (st.lookedAt < since) continue;
        sb.getPlayer(source)?.push(EV.invalidate, {});
      }
    }, 100);
    (invalidating as { unref?: () => void }).unref?.();
  };

  const add = (spec: unknown, opts: EyeOption | EyeOption[], meta?: EyeMeta): string => {
    const target = checkTarget(spec, true);
    const list = normalize(opts, config.defaultDistance, { group: meta?.group, order: meta?.order });
    const id = meta?.id ? String(meta.id) : `${meta?.resource ?? 'anon'}:${nextId++}`;
    const prev = registrations.get(id);
    if (prev && meta?.resource && prev.resource && prev.resource !== meta.resource) {
      throw new TypeError(`sb-3rdeye: "${id}" belongs to ${prev.resource}`);
    }
    registrations.set(id, { id, resource: meta?.resource ?? null, spec: target, options: list });
    debug(`added ${id} (${target.type}): ${list.map((o) => o.name).join(', ')}`);
    invalidate();
    return id;
  };

  const remove = (id: string) => {
    const ok = registrations.delete(id);
    if (ok) invalidate();
    return ok;
  };

  const removeOption = (id: string, names: string | string[]) => {
    const reg = registrations.get(id);
    if (!reg) return false;
    const drop = new Set(Array.isArray(names) ? names : [names]);
    const before = reg.options.length;
    // A name with a "/" takes one option out of a sub-menu ("manage/fire"); a parent left empty goes too.
    let changed = false;
    const prune = (list: Normalized<EyeOption>[], prefix: string): Normalized<EyeOption>[] => list.filter((o) => {
      const full = prefix + o.name;
      if (drop.has(full)) { changed = true; return false; }
      if (o.children.length) { o.children = prune(o.children, `${full}/`); if (!o.children.length) { changed = true; return false; } }
      return true;
    });
    reg.options = prune(reg.options, '');
    if (reg.options.length === 0) registrations.delete(id);
    if (changed || reg.options.length !== before) invalidate();
    return changed;
  };

  const removeResource = (resource: string) => {
    let n = 0;
    for (const [id, reg] of registrations) if (reg.resource === resource) { registrations.delete(id); n++; }
    if (n) { invalidate(); debug(`removed ${n} from ${resource}`); }
    return n;
  };

  /* ---------------- per player ---------------- */

  const states = new Map<number, PlayerState>();
  const stateOf = (source: number) => {
    let s = states.get(source);
    if (!s) { s = { enabled: true, last: null, lookedAt: 0 }; states.set(source, s); }
    return s;
  };

  const clientConfig = (): EyeClientConfig => ({
    key: config.key, mode: config.mode, selectKey: config.selectKey, rayLength: config.rayLength,
    defaultDistance: config.defaultDistance, traceIntervalMs: config.traceIntervalMs, idleTraceMs: config.idleTraceMs, traceCharacters: config.traceCharacters,
    freezeMovement: config.freezeMovement, zoneGridCm: config.zoneGridCm, debug: config.debug,
    quickPick: config.quickPick, numberKeys: config.numberKeys, doubleTapLatch: config.doubleTapLatch,
  });
  const hello = (p: SpellBoxPlayer) => {
    // Straight from the registrations, so a player loading inside the 100 ms window isn't told old news.
    const now = interestOf([...registrations.values()].map((r) => r.spec));
    return { config: clientConfig(), enabled: stateOf(p.source).enabled, interest: now };
  };

  sb.on('player:loaded', (p) => p.push(EV.config, hello(p)));
  sb.on('player:unloaded', (_citizenId, source) => { states.delete(source); asking.delete(source); });

  /* ---------------- what's the eye on? ---------------- */

  /** Checks a client's "I'm looking at X" and builds the server's own view of it. Null means no. */
  const parseHit = (player: SpellBoxPlayer, raw: unknown): Parsed | null => {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isVec3(r.location)) return null;
    const location = pick(r.location);
    const me = world.position(player.source);
    if (!me) return null;
    // The camera sits behind the player, so allow the ray plus a bit.
    if (dist(me, location) > config.rayLength + 600) return null;

    let entityRef: HitForMatch['entity'] = null;
    let entity: EyeEntity | null = null;
    let target: SpellBoxPlayer | null = null;
    if (r.entity && typeof r.entity === 'object') {
      const e = r.entity as Record<string, unknown>;
      const type = e.type as EyeEntityType;
      if (ENTITY_TYPES.includes(type) && Number.isInteger(e.id)) {
        entity = world.find(type, e.id as number);
        if (!entity) return null; // something that isn't there
        if (type === 'player') {
          if (entity.id === player.source) return null;
          // Someone still on the login or character screen has nothing to offer.
          target = sb.getPlayer(entity.id) ?? null;
          if (!target) return null;
        }
        entityRef = { type, id: e.id as number };
      }
    }
    const levelObject = typeof r.levelObject === 'string' && r.levelObject.length < 512 ? r.levelObject : null;
    return {
      entity, target,
      hit: { entity: entityRef, levelObject, location, modelPath: entity?.modelPath ?? null, areaId: world.areaId(player.source) },
    };
  };

  const distanceTo = (player: SpellBoxPlayer, parsed: Parsed) => {
    const me = world.position(player.source);
    return me ? dist(me, parsed.entity ? parsed.entity.position : parsed.hit.location) : Infinity;
  };

  const contextFor = (player: SpellBoxPlayer, parsed: Parsed, reg: Registration, opt: Normalized<EyeOption>, distance = distanceTo(player, parsed), name = opt.name): EyeContext => ({
    player,
    target: parsed.target,
    // A plain summary, never the game's own object: values are copied between resources, and the
    // game's objects lose their methods on the way. Look the live one up with the id when you need it.
    entity: parsed.entity && parsed.hit.entity
      ? { type: parsed.hit.entity.type, id: parsed.entity.id, position: pick(parsed.entity.position), modelPath: parsed.entity.modelPath ?? null }
      : null,
    hit: { entity: parsed.hit.entity, levelObject: parsed.hit.levelObject, location: parsed.hit.location },
    distance,
    registrationId: reg.id,
    option: name,
    args: opt.raw.args,
  });

  /* ---------------- cooldowns ---------------- */

  /** "<registration>|<option>|<who>|<on what>" -> when it ends. */
  const cooldowns = new Map<string, number>();
  /** What a `pair` or `target` cooldown is tied to: the other player's character, the entity, the level object, or the zone itself. */
  const targetKeyOf = (ctx: EyeContext) =>
    ctx.target ? ctx.target.citizenId
      : ctx.hit.entity ? `${ctx.hit.entity.type}:${ctx.hit.entity.id}`
        : ctx.hit.levelObject ?? ctx.registrationId;
  const cooldownOf = (raw: EyeOption) => {
    const c = raw.cooldown;
    if (typeof c === 'number') return c > 0 ? { seconds: c, per: 'player' as const, reason: undefined as string | undefined } : null;
    if (c && typeof c === 'object' && c.seconds > 0) return { seconds: c.seconds, per: c.per ?? 'player', reason: c.reason };
    return null;
  };
  const cooldownKey = (regId: string, option: string, per: 'player' | 'pair' | 'target', citizenId: string, targetKey: string) =>
    `${regId}|${option}|${per === 'target' ? '*' : citizenId}|${per === 'player' ? '*' : targetKey}`;
  /** ms left on this option for this player and target. */
  const cooling = (raw: EyeOption, ctx: EyeContext) => {
    const c = cooldownOf(raw);
    if (!c) return 0;
    const until = cooldowns.get(cooldownKey(ctx.registrationId, ctx.option, c.per, ctx.player.citizenId, targetKeyOf(ctx)));
    return until ? Math.max(0, until - Date.now()) : 0;
  };
  const startCooldown = (raw: EyeOption, ctx: EyeContext) => {
    const c = cooldownOf(raw);
    if (!c) return;
    const now = Date.now();
    cooldowns.set(cooldownKey(ctx.registrationId, ctx.option, c.per, ctx.player.citizenId, targetKeyOf(ctx)), now + c.seconds * 1000);
    if (cooldowns.size > 5000) for (const [k, t] of cooldowns) if (t <= now) cooldowns.delete(k);
  };
  /** "12 s", "3 min": short enough for the line under an option. */
  const timeLeft = (player: SpellBoxPlayer, ms: number) => {
    const s = Math.max(1, Math.ceil(ms / 1000));
    return s < 90 ? player.t('eye.time.seconds', { count: s }) : player.t('eye.time.minutes', { count: Math.ceil(s / 60) });
  };

  /**
   * Waits for an answer that may be a promise, but never longer than canInteractTimeoutMs. A plain
   * value (most canInteracts) goes straight through, with no timer.
   */
  const within = <T>(v: T | PromiseLike<T>, fallback: T): T | Promise<T> => {
    if (!v || typeof (v as PromiseLike<T>).then !== 'function') return v as T;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      Promise.resolve(v),
      new Promise<T>((res) => { timer = setTimeout(() => res(fallback), config.canInteractTimeoutMs); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  /** Should this player see this option, and can they pick it? */
  const verdict = async (opt: Normalized<EyeOption>, ctx: EyeContext): Promise<Verdict> => {
    const raw = opt.raw as EyeOptionEx;
    let step = 'canInteract';
    try {
      if (typeof raw.canInteract === 'function' && (await within(raw.canInteract(ctx), false)) === false) return HIDE;
      step = 'disabled';
      // Too slow to say counts as greyed out: better a dead row than an option that shouldn't run.
      const off = typeof raw.disabled === 'function' ? await within(raw.disabled(ctx), true) : raw.disabled;
      if (off) return { show: true, disabled: sb.i18n.t(ctx.player.source, typeof off === 'string' ? off : 'eye.client.denied') };
      const left = cooling(raw, ctx);
      if (!left) return SHOW;
      const why = cooldownOf(raw)?.reason;
      const time = timeLeft(ctx.player, left);
      // A reason written as plain text isn't a locale key, so its {time} is filled in here.
      return { show: true, retryIn: left, disabled: why ? sb.i18n.t(ctx.player.source, why, { time }).replace('{time}', time) : ctx.player.t('eye.cooldown', { time }) };
    } catch (e) {
      log.warn(`${step} of ${ctx.registrationId}/${opt.name} threw: ${(e as Error)?.message ?? e}`);
      return HIDE;
    }
  };

  const optionsFor = async (player: SpellBoxPlayer, parsed: Parsed) => {
    // Slots in registration order, filled as each answer comes in, so a slow async canInteract
    // can't shuffle the list from one look to the next. The client puts them in menu order.
    const keys = new Set<string>();
    const checks: Promise<void>[] = [];
    const distance = distanceTo(player, parsed); // once, not once per option
    const tr = (text: string) => sb.i18n.t(player.source, text);

    const fill = (reg: Registration, list: Normalized<EyeOption>[], path: string[], slots: (WireOption | null)[]) => {
      for (const opt of list) {
        const at = slots.push(null) - 1;
        const here = [...path, opt.name];
        checks.push(verdict(opt, contextFor(player, parsed, reg, opt, distance, here.join('/'))).then((v) => {
          if (!v.show) return;
          const key = optionKey(reg.id, here);
          // A label can be a locale key (sb.i18n); anything else comes back as written.
          const wire: WireOption = { key, label: tr(opt.label), icon: opt.icon, distance: opt.distance, order: opt.order };
          if (opt.group) wire.group = tr(opt.group);
          if (v.disabled) wire.disabled = v.disabled;
          if (v.retryIn) wire.retryIn = v.retryIn;
          if (opt.children.length) {
            // A greyed-out sub-menu doesn't open, so its children needn't be asked.
            if (!v.disabled) { const kids: (WireOption | null)[] = []; fill(reg, opt.children, here, kids); (wire as WireOption & { pending?: (WireOption | null)[] }).pending = kids; }
          } else keys.add(key);
          slots[at] = wire;
        }));
      }
    };
    const top: (WireOption | null)[] = [];
    for (const reg of registrations.values()) {
      if (matches(reg.spec, parsed.hit)) fill(reg, reg.options, [], top);
    }
    // Each answer can add more checks (a sub-menu's children), so wait until none are left.
    for (let done = 0; done < checks.length;) { const n = checks.length; await Promise.all(checks.slice(done)); done = n; }

    /** Drops what was hidden, and any sub-menu that ended up with nothing in it. */
    const settle = (slots: (WireOption | null)[]): WireOption[] => {
      const out: WireOption[] = [];
      for (const o of slots) {
        if (!o) continue;
        const w = o as WireOption & { pending?: (WireOption | null)[] };
        if (w.pending) {
          const kids = settle(w.pending);
          delete w.pending;
          if (!kids.length) continue;
          w.children = kids;
        }
        out.push(w);
      }
      return out;
    };
    return { options: settle(top), keys };
  };

  sb.callbacks.register(EV.hello, (p) => hello(p), { perSecond: 2 });

  sb.callbacks.register(EV.resolve, async (player, input: unknown) => {
    const s = stateOf(player.source);
    const p = (input && typeof input === 'object' ? input : {}) as { seq?: unknown; hit?: unknown };
    const seq = Number.isInteger(p.seq) ? (p.seq as number) : -1;
    if (!s.enabled || seq < 0) return { seq, options: [] };
    s.lookedAt = Date.now();
    const parsed = parseHit(player, p.hit);
    if (!parsed) { s.last = null; return { seq, options: [] }; }
    const { options: found, keys } = await optionsFor(player, parsed);
    if (!sb.getPlayer(player.source)) return { seq, options: [] }; // left while canInteract ran
    s.last = { seq, hit: parsed.hit, keys };
    debug(`${player.data.charinfo.firstName} looks at ${parsed.hit.entity ? `${parsed.hit.entity.type} ${parsed.hit.entity.id}` : parsed.hit.levelObject ? `level object ${parsed.hit.levelObject}` : 'a spot'}: ${found.length} option(s)`);
    return { seq, options: found };
  }, { perSecond: config.resolvePerSecond });

  sb.callbacks.register(EV.select, async (player, input: unknown) => {
    const s = stateOf(player.source);
    const p = (input && typeof input === 'object' ? input : {}) as { seq?: unknown; key?: unknown };
    const fail = (reason: string) => ({ ok: false, reason });
    if (!s.enabled) return fail('disabled');
    if (!s.last || p.seq !== s.last.seq || typeof p.key !== 'string' || !s.last.keys.has(p.key)) return fail('stale');
    const split = splitKey(p.key);
    if (!split) return fail('stale');
    const reg = registrations.get(split[0]);
    const chain = reg ? findOption(reg.options, splitPath(split[1])) : null;
    const opt = chain?.at(-1);
    if (!reg || !chain || !opt || opt.children.length) return fail('gone');

    // Everything again, against the world as it is now: still there, still matches, still close enough.
    const { modelPath: _m, areaId: _a, ...claim } = s.last.hit;
    const checked = await recheck(player, reg, chain, claim);
    if (!checked.ok) {
      // Greyed out: say why here, so the client needn't guess.
      if (checked.reason === 'unavailable' && checked.why) player.notify(checked.why, 'error');
      return fail(checked.reason);
    }

    s.last = null; // one pick per look
    debug(`${player.data.charinfo.firstName} picked ${reg.id}/${checked.ctx.option}`);

    // The answer goes back first, so the menu closes before anything the option opens (a menu, an input).
    queueMicrotask(() => { void run(reg, chain, checked.ctx, player, claim); });
    return { ok: true };
  }, { perSecond: 4 });

  type Checked = { ok: true; ctx: EyeContext } | { ok: false; reason: 'gone' | 'tooFar' | 'denied' | 'unavailable'; why?: string };
  /**
   * The server's own look at a pick: the thing is still there and still matches, the player is close
   * enough by the server's positions, and canInteract and disabled (for the option and every
   * sub-menu above it) still say yes.
   */
  const recheck = async (player: SpellBoxPlayer, reg: Registration, chain: Normalized<EyeOption>[], claim: unknown): Promise<Checked> => {
    if (registrations.get(reg.id) !== reg) return { ok: false, reason: 'gone' };
    const parsed = parseHit(player, claim);
    if (!parsed || !matches(reg.spec, parsed.hit)) return { ok: false, reason: 'gone' };
    const distance = distanceTo(player, parsed);
    let ctx!: EyeContext;
    const names: string[] = [];
    for (const opt of chain) {
      names.push(opt.name);
      ctx = contextFor(player, parsed, reg, opt, distance, names.join('/'));
      if (distance > opt.distance + config.distanceToleranceCm) return { ok: false, reason: 'tooFar' };
      const v = await verdict(opt, ctx);
      if (!v.show) return { ok: false, reason: 'denied' };
      if (v.disabled) return { ok: false, reason: 'unavailable', why: v.disabled };
    }
    return { ok: true, ctx };
  };

  /* ---------------- questions before an option runs ---------------- */

  const CANCEL = Symbol('cancel');
  const text = (player: SpellBoxPlayer, v: string | undefined, fallback = '') => (v ? sb.i18n.t(player.source, v) : fallback);
  const bound = (v: number | ((ctx: EyeContext) => number) | undefined, ctx: EyeContext) => {
    const n = typeof v === 'function' ? v(ctx) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
  };
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

  /** Asks one question. CANCEL when they closed it or the answer won't do (they're told why). */
  const askPrompt = async (player: SpellBoxPlayer, prompt: EyePrompt, ctx: EyeContext, title: string): Promise<unknown> => {
    const heading = text(player, prompt.title, title);
    switch (prompt.type) {
      case 'text': {
        const typed = await player.ui.input(heading, text(player, prompt.label), text(player, prompt.placeholder) || undefined);
        if (typed === null) return CANCEL;
        const max = Math.max(1, Math.min(2000, prompt.maxLength ?? 200));
        const clean = String(typed).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
        if (!clean && !prompt.optional) return CANCEL;
        return clean;
      }
      case 'number': {
        const min = prompt.min ?? 1, max = bound(prompt.max, ctx);
        const typed = await player.ui.input(heading, text(player, prompt.label), text(player, prompt.placeholder) || undefined);
        if (typed === null) return CANCEL;
        const n = /^\s*-?\d{1,12}\s*$/.test(String(typed)) ? Number(typed) : NaN;
        if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
          player.notify(max !== undefined ? player.t('eye.prompt.numberRange', { min, max }) : player.t('eye.prompt.numberMin', { min }), 'error');
          return CANCEL;
        }
        return n;
      }
      case 'coins': {
        const min = Math.max(1, prompt.min ?? 1), max = bound(prompt.max, ctx);
        const typed = await player.ui.input(heading, text(player, prompt.label), text(player, prompt.placeholder) || player.t('eye.coin.example'));
        if (typed === null) return CANCEL;
        const amount = parseCoins(String(typed));
        const say = (n: number) => formatCoins(n, 'long', player.language());
        if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) { player.notify(player.t('eye.coin.notAmount'), 'error'); return CANCEL; }
        if (amount < min) { player.notify(player.t('eye.prompt.coinsMin', { amount: say(min) }), 'error'); return CANCEL; }
        if (max !== undefined && amount > max) { player.notify(player.t('eye.prompt.coinsMax', { amount: say(Math.max(0, max)) }), 'error'); return CANCEL; }
        return amount;
      }
      case 'choice': {
        const choices: EyeChoice[] = (typeof prompt.choices === 'function' ? await prompt.choices(ctx) : prompt.choices) ?? [];
        if (!choices.length) { player.notify(player.t('eye.prompt.nothing'), 'error'); return CANCEL; }
        const items: MenuItem[] = choices.slice(0, 60).map((c) => ({ label: text(player, c.label), description: c.description ? text(player, c.description) : undefined, value: String(c.value) }));
        const picked = await player.ui.menu(heading, items, text(player, prompt.label) || undefined);
        if (picked === null || !items.some((i) => i.value === picked)) return CANCEL;
        return picked;
      }
      case 'player': {
        const radius = prompt.radius && prompt.radius > 0 ? prompt.radius : 500;
        const me = world.position(player.source);
        const nearby = (p: SpellBoxPlayer) => {
          const at = world.position(p.source);
          return !!me && !!at && dist(me, at) <= radius;
        };
        const allowed = (p: SpellBoxPlayer) => {
          if (p.source === player.source) return false;
          if (!prompt.includeTarget && ctx.target && p.source === ctx.target.source) return false;
          try { return !prompt.filter || prompt.filter(p, ctx) === true; } catch { return false; }
        };
        const here = sb.getPlayers().filter((p) => allowed(p) && nearby(p))
          .map((p) => ({ p, d: dist(me!, world.position(p.source)!) })).sort((a, b) => a.d - b.d).slice(0, 30);
        if (!here.length) { player.notify(player.t('eye.prompt.nobodyNear'), 'error'); return CANCEL; }
        const picked = await player.ui.menu(heading, here.map(({ p, d }) => ({
          label: fullName(p), description: player.t('eye.prompt.metres', { m: Math.max(1, Math.round(d / 100)) }), value: p.citizenId,
        })), text(player, prompt.label) || player.t('eye.prompt.whoSubtitle'));
        if (picked === null) return CANCEL;
        // They may have walked off, logged out or swapped character while the list was up.
        const chosen = here.find((h) => h.p.citizenId === picked)?.p;
        const live = chosen && sb.getPlayer(chosen.source);
        if (!live || live.citizenId !== picked || !allowed(live) || !(() => { const a = world.position(player.source), b = world.position(live.source); return !!a && !!b && dist(a, b) <= radius + config.distanceToleranceCm; })()) {
          player.notify(player.t('eye.prompt.walkedOff'), 'error');
          return CANCEL;
        }
        return live;
      }
      case 'confirm': {
        const picked = await player.ui.menu(heading, [
          { label: text(player, prompt.yes, player.t('eye.prompt.yes')), value: 'yes' },
          { label: text(player, prompt.no, player.t('eye.prompt.no')), value: 'no' },
        ], text(player, prompt.text));
        return picked === 'yes' ? true : CANCEL;
      }
      default:
        return CANCEL;
    }
  };

  /** One set of questions per player at a time: a second pick while one is open is dropped. */
  const asking = new Set<number>();

  const run = async (reg: Registration, chain: Normalized<EyeOption>[], first: EyeContext, player: SpellBoxPlayer, claim: unknown) => {
    const opt = chain.at(-1)!;
    let ctx = first;
    const prompts = opt.raw.prompt ? (Array.isArray(opt.raw.prompt) ? opt.raw.prompt : [opt.raw.prompt]) : [];
    try {
      if (prompts.length) {
        if (asking.has(player.source)) return;
        asking.add(player.source);
        const who = player.citizenId;
        const answers: unknown[] = [];
        try {
          const title = sb.i18n.t(player.source, opt.label);
          for (const prompt of prompts) {
            const a = await askPrompt(player, prompt, ctx, title);
            if (a === CANCEL) return;
            // Logged out or swapped character while the question was up.
            if (sb.getPlayer(player.source)?.citizenId !== who) return;
            answers.push(a);
          }
        } finally { asking.delete(player.source); }
        // People walk off while someone types. Check it all again before anything happens.
        const again = await recheck(player, reg, chain, claim);
        if (!again.ok) {
          player.notify(again.reason === 'unavailable' && again.why ? again.why : player.t(`eye.client.${again.reason === 'unavailable' ? 'denied' : again.reason}`), 'error');
          return;
        }
        ctx = { ...again.ctx, input: Array.isArray(opt.raw.prompt) ? answers : answers[0], inputs: answers };
      } else ctx = { ...ctx, inputs: [] };

      // Before the handler, so a second pick while an async handler is still running is already held off.
      startCooldown(opt.raw, ctx);
      if (typeof opt.raw.onSelect === 'function' && (await opt.raw.onSelect(ctx)) === false) endCooldown(opt.raw, ctx);
    } catch (e) {
      sb.errors.report(e, { source: player.source, resource: reg.resource ?? RESOURCE, context: `3rd eye option ${ctx.option}` });
    }
    if (opt.raw.serverEvent) sb.emit(opt.raw.serverEvent, ctx);
    if (opt.raw.clientEvent) player.push(opt.raw.clientEvent, { option: opt.name, args: opt.raw.args ?? null, hit: ctx.hit, input: plainInput(ctx.input) });
    sb.emit('3rdeye:selected', ctx);
  };
  /** Answers as they can travel to a client: a picked player becomes their session id. */
  const plainInput = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(plainInput);
    if (v && typeof v === 'object' && typeof (v as SpellBoxPlayer).source === 'number') return (v as SpellBoxPlayer).source;
    return v ?? null;
  };
  const endCooldown = (raw: EyeOption, ctx: EyeContext) => {
    const c = cooldownOf(raw);
    if (c) cooldowns.delete(cooldownKey(ctx.registrationId, ctx.option, c.per, ctx.player.citizenId, targetKeyOf(ctx)));
  };

  options.onResourceStop?.((name) => {
    if (name !== RESOURCE) { removeResource(name); return; }
    if (invalidating) { clearTimeout(invalidating); invalidating = null; }
    states.clear();
    cooldowns.clear();
    asking.clear();
  });

  /* ---------------- the export ---------------- */

  const many = <T>(v: T | T[]) => (Array.isArray(v) ? v : [v]);
  const api: SpellBoxThirdEyeApi = {
    add: (target, o, m) => add(target, o, m),
    addGlobalPlayer: (o, m) => add({ type: 'global', entityType: 'player' }, o, m),
    addGlobalNpc: (o, m) => add({ type: 'global', entityType: 'npc' }, o, m),
    addGlobalBeast: (o, m) => add({ type: 'global', entityType: 'beast' }, o, m),
    addGlobalObject: (o, m) => add({ type: 'global', entityType: 'worldObject' }, o, m),
    addGlobalCharacter: (o, m) => add({ type: 'global', entityType: 'character' }, o, m),
    addEntity: (ids, o, m) => add({ type: 'entity', ids: many(ids) }, o, m),
    addModel: (models, o, m) => add({ type: 'model', models: many(models), match: m?.match }, o, m),
    addLevelObject: (keys, o, m) => add({ type: 'levelObject', keys: many(keys) }, o, m),
    addSphereZone: (zone, o, m) => add({ type: 'sphere', ...zone }, o, m),
    addBoxZone: (zone, o, m) => add({ type: 'box', ...zone }, o, m),
    remove,
    removeOption,
    removeResource,
    setPlayerEnabled(player, enabled) {
      if (!player || typeof player.source !== 'number') throw new TypeError('sb-3rdeye: setPlayerEnabled needs a Spell-Box player');
      const s = stateOf(player.source);
      s.enabled = !!enabled;
      if (!enabled) s.last = null;
      player.push(EV.enabled, { enabled: s.enabled });
    },
    list: () => [...registrations.values()].map((r) => ({ id: r.id, resource: r.resource, target: r.spec, options: r.options.flatMap((o) => names(o, '')) })),
    cooldownLeft(player, registrationId, option, targetKey = '') {
      const now = Date.now();
      let until = 0;
      for (const per of ['player', 'pair', 'target'] as const) until = Math.max(until, cooldowns.get(cooldownKey(registrationId, option, per, player.citizenId, targetKey)) ?? 0);
      return until > now ? Math.ceil((until - now) / 1000) : 0;
    },
    clearCooldown(registrationId, option, player) {
      const prefix = `${registrationId}|${option}|`;
      const mine = player ? `${prefix}${player.citizenId}|` : null;
      for (const k of cooldowns.keys()) if (k.startsWith(mine ?? prefix)) cooldowns.delete(k);
      invalidate();
    },
  };
  /** "manage", "manage/promote", "manage/fire": an option and everything in its sub-menu. */
  function names(o: Normalized<EyeOption>, prefix: string): string[] {
    return [prefix + o.name, ...o.children.flatMap((c) => names(c, `${prefix}${o.name}/`))];
  }

  /* ---------------- console and staff ---------------- */

  const listLines = () => {
    const all = api.list();
    return [`${all.length} registration(s)`, ...all.map((r) => `  ${r.id}  [${r.target.type}]  ${r.resource ?? '-'}  -> ${r.options.join(', ')}`)];
  };
  sb.console.register('3rdeye', (args) => {
    if (args[0] === 'list') for (const line of listLines()) log.info(line);
    else if (args[0] === 'debug') { config.debug = !config.debug; log.info(`debug ${config.debug ? 'on' : 'off'}`); }
    else log.info('usage: 3rdeye list | 3rdeye debug');
  });
  sb.commands.register('3rdeye', { help: '/3rdeye list | debug: what the 3rd eye knows about (staff)', permission: 'admin.3rdeye' }, (_p, args, source) => {
    if (args[0] === 'debug') {
      config.debug = !config.debug;
      for (const p of sb.getPlayers()) p.push(EV.config, hello(p));
      return sb.sendChat(source, `3rd eye debug ${config.debug ? 'on: aim at things and watch the server console' : 'off'}.`);
    }
    for (const line of listLines().slice(0, 30)) sb.sendChat(source, line);
  });

  if (config.interactions.enabled) {
    addInteractions(sb, api, config, (a, b, cm) => {
      const pa = world.position(a.source), pb = world.position(b.source);
      return !!pa && !!pb && dist(pa, pb) <= cm + config.distanceToleranceCm;
    });
  }

  log.info(`ready (key ${config.key}, ${config.mode})`);
  return { api, config };
}
