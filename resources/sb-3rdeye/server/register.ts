import type {
  EyeContext, EyeEntityType, EyeMeta, EyeOption, EyeTarget, EyeVec3, SpellBoxPlayer, SpellBoxServerApi, SpellBoxThirdEyeApi,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import {
  EV, ENTITY_TYPES, checkTarget, dist, isVec3, matches, normalize, optionKey, pick, splitKey,
  type EyeClientConfig, type HitForMatch, type Normalized, type WireOption,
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

  // Tell everyone who's looking to ask again after a change, at most every 100 ms.
  let invalidating: ReturnType<typeof setTimeout> | null = null;
  const invalidate = () => {
    if (invalidating) return;
    invalidating = setTimeout(() => {
      invalidating = null;
      for (const p of sb.getPlayers()) p.push(EV.invalidate, {});
    }, 100);
    (invalidating as { unref?: () => void }).unref?.();
  };

  const add = (spec: unknown, opts: EyeOption | EyeOption[], meta?: EyeMeta): string => {
    const target = checkTarget(spec, true);
    const list = normalize(opts, config.defaultDistance);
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
    reg.options = reg.options.filter((o) => !drop.has(o.name));
    if (reg.options.length === 0) registrations.delete(id);
    if (reg.options.length !== before) invalidate();
    return reg.options.length !== before;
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
    if (!s) { s = { enabled: true, last: null }; states.set(source, s); }
    return s;
  };

  const clientConfig = (): EyeClientConfig => ({
    key: config.key, mode: config.mode, selectKey: config.selectKey, rayLength: config.rayLength,
    defaultDistance: config.defaultDistance, traceIntervalMs: config.traceIntervalMs, traceCharacters: config.traceCharacters,
    freezeMovement: config.freezeMovement, zoneGridCm: config.zoneGridCm, debug: config.debug,
  });
  const hello = (p: SpellBoxPlayer) => ({ config: clientConfig(), enabled: stateOf(p.source).enabled });

  sb.on('player:loaded', (p) => p.push(EV.config, hello(p)));
  sb.on('player:unloaded', (_citizenId, source) => { states.delete(source); });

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

  const contextFor = (player: SpellBoxPlayer, parsed: Parsed, reg: Registration, opt: Normalized<EyeOption>): EyeContext => ({
    player,
    target: parsed.target,
    // A plain summary, never the game's own object: values are copied between resources, and the
    // game's objects lose their methods on the way. Look the live one up with the id when you need it.
    entity: parsed.entity && parsed.hit.entity
      ? { type: parsed.hit.entity.type, id: parsed.entity.id, position: pick(parsed.entity.position), modelPath: parsed.entity.modelPath ?? null }
      : null,
    hit: { entity: parsed.hit.entity, levelObject: parsed.hit.levelObject, location: parsed.hit.location },
    distance: distanceTo(player, parsed),
    registrationId: reg.id,
    option: opt.name,
    args: opt.raw.args,
  });

  const allowed = async (opt: Normalized<EyeOption>, ctx: EyeContext): Promise<boolean> => {
    const fn = opt.raw.canInteract;
    if (typeof fn !== 'function') return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        Promise.resolve(fn(ctx)),
        new Promise<boolean>((res) => { timer = setTimeout(() => res(false), config.canInteractTimeoutMs); }),
      ]);
      return answer !== false;
    } catch (e) {
      log.warn(`canInteract of ${ctx.registrationId}/${opt.name} threw: ${(e as Error)?.message ?? e}`);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const optionsFor = async (player: SpellBoxPlayer, parsed: Parsed) => {
    const out: WireOption[] = [];
    const keys = new Set<string>();
    const checks: Promise<void>[] = [];
    for (const reg of registrations.values()) {
      if (!matches(reg.spec, parsed.hit)) continue;
      for (const opt of reg.options) {
        checks.push(allowed(opt, contextFor(player, parsed, reg, opt)).then((ok) => {
          if (!ok) return;
          const key = optionKey(reg.id, opt.name);
          keys.add(key);
          // A label can be a locale key (sb.i18n); anything else comes back as written.
          out.push({ key, label: sb.i18n.t(player.source, opt.label), icon: opt.icon, distance: opt.distance, order: opt.order });
        }));
      }
    }
    await Promise.all(checks);
    return { options: out, keys };
  };

  sb.callbacks.register(EV.hello, (p) => hello(p), { perSecond: 2 });

  sb.callbacks.register(EV.resolve, async (player, input: unknown) => {
    const s = stateOf(player.source);
    const p = (input && typeof input === 'object' ? input : {}) as { seq?: unknown; hit?: unknown };
    const seq = Number.isInteger(p.seq) ? (p.seq as number) : -1;
    if (!s.enabled || seq < 0) return { seq, options: [] };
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
    const opt = reg?.options.find((o) => o.name === split[1]);
    if (!reg || !opt) return fail('gone');

    // Everything again, against the world as it is now: still there, still matches, still close enough.
    const { modelPath: _m, areaId: _a, ...claim } = s.last.hit;
    const parsed = parseHit(player, claim);
    if (!parsed || !matches(reg.spec, parsed.hit)) return fail('gone');
    const ctx = contextFor(player, parsed, reg, opt);
    if (ctx.distance > opt.distance + config.distanceToleranceCm) return fail('tooFar');
    if (!(await allowed(opt, ctx))) return fail('denied');

    s.last = null; // one pick per look
    debug(`${player.data.charinfo.firstName} picked ${reg.id}/${opt.name}`);

    // The answer goes back first, so the menu closes before anything the option opens (a menu, an input).
    queueMicrotask(() => { void run(reg, opt, ctx, player); });
    return { ok: true };
  }, { perSecond: 4 });

  const run = async (reg: Registration, opt: Normalized<EyeOption>, ctx: EyeContext, player: SpellBoxPlayer) => {
    try {
      if (typeof opt.raw.onSelect === 'function') await opt.raw.onSelect(ctx);
    } catch (e) {
      sb.errors.report(e, { source: player.source, resource: reg.resource ?? RESOURCE, context: `3rd eye option ${opt.name}` });
    }
    if (opt.raw.serverEvent) sb.emit(opt.raw.serverEvent, ctx);
    if (opt.raw.clientEvent) player.push(opt.raw.clientEvent, { option: opt.name, args: opt.raw.args ?? null, hit: ctx.hit });
    sb.emit('3rdeye:selected', ctx);
  };

  options.onResourceStop?.((name) => { if (name !== RESOURCE) removeResource(name); });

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
    list: () => [...registrations.values()].map((r) => ({ id: r.id, resource: r.resource, target: r.spec, options: r.options.map((o) => o.name) })),
  };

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
