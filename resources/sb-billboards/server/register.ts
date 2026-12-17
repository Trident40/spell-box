import type { BillboardInfo, SpellBoxBillboardsApi, SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { cleanContent, describeContent, TEMPLATES, TEMPLATE_NAMES, type BoardContent, type LiveData } from '../shared/content.js';
import { centreOf, checkModel, norm, poseFor, type BoardModel, type Pose, type Vec3 } from '../shared/placement.js';
import { billboardsSchema, DEFAULTS, MODEL_NAME, type BillboardsConfig } from './config.js';

/** What sb-billboards needs from the game. main.ts has the real one; tests pass a fake. */
export interface BillboardWorld {
  /**
   * Spawns (or replaces, same key) the board's mesh and returns its network id, or 0 when the game
   * refused. `onlyFor` limits it to one player's game (the ghost).
   */
  spawn(key: string, model: BoardModel, pose: Pose, scale: number, opts: { area: string; streamRange: number; drawDistance: number; collision: boolean; onlyFor?: number }): number;
  destroy(key: string): void;
  /** Where a player stands, and the map they're on. */
  where(source: number): { area: string; x: number; y: number; z: number } | null;
  name(source: number): string;
  /** The picture files in sb-billboards/images/. */
  images(): string[];
}

export interface BillboardsOptions {
  resourceDir: string;
  config?: unknown;
  world?: BillboardWorld;
  /** The House Cup standings (sb-school), for House Cup boards. */
  houseCup?: () => Promise<Record<string, number>> | Record<string, number> | undefined;
  /** For tests: makes ids predictable. */
  newId?: () => string;
}

export interface Billboards {
  api: SpellBoxBillboardsApi;
  config: BillboardsConfig;
  /** Checks the House Cup now (it's on a timer; tests call it by hand). */
  refreshLive(): Promise<void>;
}

interface Board {
  id: string;
  model: string;
  label: string;
  area: string;
  pose: Pose;
  scale: number;
  content: BoardContent;
  createdBy: string;
  updatedAt: string;
  entity: number;
}

/** What a player's game needs to draw one board. */
export interface ClientBoard {
  id: string;
  entity: number;
  slot: number;
  parameter: string;
  content: BoardContent;
  centre: Vec3;
  area: string;
}

const PERMISSION = 'admin.billboards';
const KEY = (id: string) => `sb-billboards:${id}`;
const GHOST = (source: number) => `sb-billboards:ghost:${source}`;
const ID_ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
const randomId = () => `b${Array.from({ length: 6 }, () => ID_ABC[Math.floor(Math.random() * ID_ABC.length)]).join('')}`;

const vec = (v: unknown): Vec3 | null => {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e8;
  return ok(o.x) && ok(o.y) && ok(o.z) ? { x: o.x as number, y: o.y as number, z: o.z as number } : null;
};
const num = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;

/**
 * sb-billboards: staff put up boards anywhere in the world (signs, posters, notices, the House
 * Cup), aiming a ghost outline like building in a survival game. Each board is a mesh the server
 * spawns for everyone, with a picture or a live page painted onto it by every player's game.
 */
export async function register(sb: SpellBoxServerApi, options: BillboardsOptions): Promise<Billboards> {
  const log = sb.logger('sb-billboards');
  const config = options.config !== undefined
    ? (() => { const r = billboardsSchema.safeParse(options.config); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'billboards', billboardsSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;
  const newId = options.newId ?? randomId;
  const db = sb.database.db;

  await sb.database.migrate('sb-billboards', {
    '001_boards': {
      async up(d: any) {
        await d.schema.createTable('sb_billboards')
          .addColumn('id', 'varchar(16)', (c: any) => c.primaryKey())
          .addColumn('model', 'varchar(40)', (c: any) => c.notNull())
          .addColumn('label', 'varchar(60)', (c: any) => c.notNull())
          .addColumn('area', 'varchar(160)', (c: any) => c.notNull())
          .addColumn('x', 'double precision', (c: any) => c.notNull())
          .addColumn('y', 'double precision', (c: any) => c.notNull())
          .addColumn('z', 'double precision', (c: any) => c.notNull())
          .addColumn('yaw', 'double precision', (c: any) => c.notNull())
          .addColumn('scale', 'double precision', (c: any) => c.notNull())
          .addColumn('content', 'text', (c: any) => c.notNull())
          .addColumn('created_by', 'varchar(80)', (c: any) => c.notNull())
          .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
          .execute();
        await d.schema.createTable('sb_billboard_models')
          .addColumn('name', 'varchar(40)', (c: any) => c.primaryKey())
          .addColumn('data', 'text', (c: any) => c.notNull())
          .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
          .execute();
      },
    },
  });

  /* ---------------- models ---------------- */

  /** Config models win over saved ones with the same name (and can't be changed in game). */
  const saved = new Map<string, BoardModel>();
  for (const row of await db.selectFrom('sb_billboard_models').selectAll().execute() as { name: string; data: string }[]) {
    try {
      const ok = checkModel(JSON.parse(row.data));
      if (ok.ok) saved.set(row.name, ok.model); else log.warn(`model ${row.name} in the database is broken (${ok.reason}), skipped`);
    } catch { log.warn(`model ${row.name} in the database isn't valid JSON, skipped`); }
  }
  const model = (name: string): BoardModel | undefined => config.models[name] ?? saved.get(name);
  const allModels = () => ({ ...Object.fromEntries(saved), ...config.models });

  /* ---------------- boards ---------------- */

  const boards = new Map<string, Board>();
  const images = () => { try { return world?.images() ?? []; } catch { return []; } };

  const info = (b: Board): BillboardInfo => {
    const m = model(b.model);
    const at = m ? centreOf(m, b.scale, b.pose) : { centre: { x: b.pose.x, y: b.pose.y, z: b.pose.z }, facing: b.pose.yaw };
    return {
      id: b.id, model: b.model, label: b.label, area: b.area, scale: b.scale, content: b.content, entity: b.entity,
      centre: { x: round(at.centre.x), y: round(at.centre.y), z: round(at.centre.z) }, facing: round(at.facing, 2),
    };
  };

  let live: LiveData = {};
  const forClient = (b: Board): ClientBoard | null => {
    const m = model(b.model);
    if (!m || !b.entity) return null;
    return { id: b.id, entity: b.entity, slot: m.slot, parameter: m.parameter, content: b.content, centre: info(b).centre, area: b.area };
  };
  const everyone = (event: string, payload: unknown) => { for (const s of sb.getConnected()) sb.push(s, event, payload); };
  const sendAll = (source: number) => sb.push(source, 'sb-billboards:all', { boards: [...boards.values()].map(forClient).filter(Boolean), live, webRange: config.webRange });
  const announce = (b: Board) => { const c = forClient(b); if (c) everyone('sb-billboards:set', { board: c }); };

  const spawn = (b: Board) => {
    const m = model(b.model);
    if (!m) { b.entity = 0; return; }
    if (!world) { b.entity = 1; return; }
    try {
      b.entity = world.spawn(KEY(b.id), m, b.pose, b.scale, { area: b.area, streamRange: config.streamRange, drawDistance: config.drawDistance, collision: config.collision }) || 0;
    } catch (e) {
      b.entity = 0;
      log.warn(`couldn't spawn board ${b.id} (${m.mesh}): ${(e as Error).message}`);
    }
    if (!b.entity) log.warn(`the game wouldn't spawn board ${b.id} (model ${b.model}, ${m.mesh})`);
  };

  const save = async (b: Board) => {
    const row = {
      model: b.model, label: b.label, area: b.area, x: b.pose.x, y: b.pose.y, z: b.pose.z, yaw: b.pose.yaw, scale: b.scale,
      content: JSON.stringify(b.content), created_by: b.createdBy, updated_at: b.updatedAt,
    };
    const exists = await db.selectFrom('sb_billboards').select('id').where('id', '=', b.id).executeTakeFirst();
    if (exists) await db.updateTable('sb_billboards').set(row).where('id', '=', b.id).execute();
    else await db.insertInto('sb_billboards').values({ id: b.id, ...row }).execute();
  };

  for (const r of await db.selectFrom('sb_billboards').selectAll().execute() as Record<string, any>[]) {
    let content: BoardContent;
    try {
      const ok = cleanContent(JSON.parse(r.content), { allowUrls: true });
      if (!ok.ok) { log.warn(`board ${r.id}: ${ok.reason} Skipped.`); continue; }
      content = ok.content;
    } catch { log.warn(`board ${r.id} has broken content, skipped`); continue; }
    const b: Board = {
      id: r.id, model: r.model, label: r.label, area: r.area, scale: Number(r.scale), content, createdBy: r.created_by, updatedAt: r.updated_at, entity: 0,
      pose: { x: Number(r.x), y: Number(r.y), z: Number(r.z), yaw: Number(r.yaw) },
    };
    if (!model(b.model)) log.warn(`board ${b.id} uses model "${b.model}", which doesn't exist any more. It stays saved but hidden until the model is back.`);
    boards.set(b.id, b);
    spawn(b);
  }
  if (boards.size) log.info(`${boards.size} board${boards.size === 1 ? '' : 's'} up`);

  /* ---------------- changes (shared by staff and the export) ---------------- */

  type Fail = { ok: false; reason: string };
  const fail = (reason: string): Fail => ({ ok: false, reason });

  const create = async (input: { model: string; centre: Vec3; facing: number; scale?: number; content: unknown; label?: string; area?: string }, by: { source: number; name: string }): Promise<{ ok: true; id: string } | Fail> => {
    const m = model(input.model);
    if (!m) return fail(`There's no board model called "${input.model}".`);
    if (boards.size >= config.maxBoards) return fail(`The server is at its limit of ${config.maxBoards} boards (maxBoards).`);
    const c = cleanContent(input.content, { allowUrls: config.allowUrls, allowImageLinks: config.allowImageLinks, images: world ? images() : undefined });
    if (!c.ok) return c;
    const scale = input.scale ?? 1;
    if (!num(scale, 0.05, 50)) return fail('Size is 0.05 to 50.');
    let id = newId();
    while (boards.has(id)) id = newId();
    const b: Board = {
      id, model: input.model, label: (input.label ?? '').trim().slice(0, 60) || describeContent(c.content).slice(0, 60),
      area: input.area ?? 'Overland', pose: poseFor(m, scale, input.centre, norm(input.facing)), scale, content: c.content,
      createdBy: by.name.slice(0, 80), updatedAt: new Date().toISOString(), entity: 0,
    };
    await save(b);
    boards.set(id, b);
    spawn(b);
    announce(b);
    log.info(`${by.name} put up board ${id} (${b.model}) "${b.label}"`);
    sb.emit('billboards:placed', info(b), by.source);
    return { ok: true, id };
  };

  const update = async (id: string, changes: { content?: unknown; label?: string; scale?: number; centre?: Vec3; facing?: number; area?: string }, by: { source: number; name: string }): Promise<{ ok: true } | Fail> => {
    const b = boards.get(id);
    if (!b) return fail(`There's no board ${id}.`);
    const m = model(b.model);
    if (!m) return fail(`Board ${id}'s model "${b.model}" is missing.`);
    let content = b.content;
    if (changes.content !== undefined) {
      const c = cleanContent(changes.content, { allowUrls: config.allowUrls, allowImageLinks: config.allowImageLinks, images: world ? images() : undefined });
      if (!c.ok) return c;
      content = c.content;
    }
    const scale = changes.scale ?? b.scale;
    if (!num(scale, 0.05, 50)) return fail('Size is 0.05 to 50.');
    // Resizing keeps the picture's middle where it was.
    const was = centreOf(m, b.scale, b.pose);
    const centre = changes.centre ?? was.centre;
    const facing = changes.facing ?? was.facing;
    const moved = changes.centre !== undefined || changes.facing !== undefined || scale !== b.scale || (changes.area !== undefined && changes.area !== b.area);
    b.content = content;
    b.scale = scale;
    b.pose = poseFor(m, scale, centre, norm(facing));
    if (changes.area) b.area = changes.area;
    if (changes.label !== undefined) b.label = changes.label.trim().slice(0, 60) || describeContent(content).slice(0, 60);
    b.updatedAt = new Date().toISOString();
    await save(b);
    if (moved) spawn(b);
    announce(b);
    log.info(`${by.name} ${moved ? 'moved' : 'changed'} board ${id}`);
    sb.emit('billboards:placed', info(b), by.source);
    return { ok: true };
  };

  const remove = async (id: string, by: { source: number; name: string }) => {
    const b = boards.get(id);
    if (!b) return false;
    boards.delete(id);
    await db.deleteFrom('sb_billboards').where('id', '=', id).execute();
    try { world?.destroy(KEY(id)); } catch { /* already gone */ }
    everyone('sb-billboards:remove', { id });
    log.info(`${by.name} took down board ${id} "${b.label}"`);
    sb.emit('billboards:removed', id, by.source);
    return true;
  };

  const saveModel = async (name: string, raw: unknown): Promise<{ ok: true } | Fail> => {
    if (!MODEL_NAME.test(name)) return fail('Model names are lower case letters, numbers, - and _ (40 at most).');
    if (config.models[name]) return fail(`"${name}" comes from config/billboards.json. Change it there.`);
    const ok = checkModel(raw);
    if (!ok.ok) return ok;
    const data = JSON.stringify(ok.model);
    const now = new Date().toISOString();
    if (saved.has(name)) await db.updateTable('sb_billboard_models').set({ data, updated_at: now }).where('name', '=', name).execute();
    else await db.insertInto('sb_billboard_models').values({ name, data, updated_at: now }).execute();
    const before = saved.get(name);
    saved.set(name, ok.model);
    // Boards on this model take the change: same middle and facing, new mesh details.
    for (const b of boards.values()) {
      if (b.model !== name) continue;
      if (before) { const at = centreOf(before, b.scale, b.pose); b.pose = poseFor(ok.model, b.scale, at.centre, at.facing); }
      spawn(b);
      announce(b);
      await save(b);
    }
    return { ok: true };
  };

  const removeModel = async (name: string): Promise<{ ok: true } | Fail> => {
    if (config.models[name]) return fail(`"${name}" comes from config/billboards.json. Remove it there.`);
    if (!saved.has(name)) return fail(`There's no model "${name}".`);
    const using = [...boards.values()].filter((b) => b.model === name).length;
    if (using) return fail(`${using} board${using === 1 ? ' uses' : 's use'} "${name}". Take ${using === 1 ? 'it' : 'them'} down first.`);
    saved.delete(name);
    await db.deleteFrom('sb_billboard_models').where('name', '=', name).execute();
    return { ok: true };
  };

  /* ---------------- live designs (the House Cup) ---------------- */

  const refreshLive = async () => {
    if (!options.houseCup || ![...boards.values()].some((b) => b.content.kind === 'template' && b.content.template === 'housecup')) return;
    let houses: Record<string, number> | undefined;
    try { houses = await options.houseCup(); } catch (e) { log.warn(`couldn't read the House Cup: ${(e as Error).message}`); return; }
    if (!houses || JSON.stringify(houses) === JSON.stringify(live.houses)) return;
    live = { ...live, houses: { ...houses } };
    everyone('sb-billboards:live', { live });
  };
  if (config.houseCupSeconds > 0 && options.houseCup) {
    const t = setInterval(() => { refreshLive().catch(() => { /* logged inside */ }); }, config.houseCupSeconds * 1000);
    (t as { unref?: () => void }).unref?.();
    refreshLive().catch(() => { /* logged inside */ });
  }
  sb.on('school:houseCupWon', () => { refreshLive().catch(() => { /* logged inside */ }); });

  /* ---------------- players ---------------- */

  sb.callbacks.registerPreLogin('sb-billboards:all', (source) => { sendAll(source); return true; }, { perSecond: 1 });
  sb.on('player:loaded', (p) => sendAll(p.source));

  /* ---------------- staff ---------------- */

  const staff = (source: number) => sb.permissions.has(source, PERMISSION);
  const who = (source: number) => ({ source, name: world?.name(source) ?? `player ${source}` });
  const ghosts = new Set<number>();
  const dropGhost = (source: number) => {
    if (!ghosts.delete(source)) return;
    try { world?.destroy(GHOST(source)); } catch { /* gone */ }
  };
  sb.on('account:disconnected', (source: number) => dropGhost(source));

  /** Everything the panel shows. Nearest boards first. */
  const panel = (source: number, lookingAt?: number) => {
    const here = world?.where(source) ?? null;
    const list = [...boards.values()].map((b) => {
      const i = info(b);
      const dist = here && b.area === here.area ? Math.hypot(i.centre.x - here.x, i.centre.y - here.y, i.centre.z - here.z) : null;
      return { ...i, distance: dist === null ? null : Math.round(dist / 100), missing: !model(b.model), summary: describeContent(b.content) };
    }).sort((a, b) => (a.distance ?? 1e12) - (b.distance ?? 1e12));
    const looked = lookingAt ? [...boards.values()].find((b) => b.entity === lookingAt)?.id ?? null : null;
    return {
      boards: list,
      models: Object.entries(allModels()).map(([name, m]) => ({ name, ...m, fromConfig: !!config.models[name], boards: [...boards.values()].filter((b) => b.model === name).length })),
      images: images(),
      templates: TEMPLATE_NAMES.map((t) => ({ name: t, label: TEMPLATES[t].label, hint: TEMPLATES[t].hint, fields: TEMPLATES[t].fields, size: TEMPLATES[t].size })),
      allowUrls: config.allowUrls,
      allowImageLinks: config.allowImageLinks,
      maxBoards: config.maxBoards,
      ghostMesh: config.ghostMesh,
      lookingAt: looked,
      area: here?.area ?? null,
    };
  };

  const guard = <I, O>(fn: (source: number, input: I) => O | Promise<O>) => async (p: { source: number }, input: unknown): Promise<O | Fail> => {
    if (!staff(p.source)) return fail('Billboards are a staff tool.');
    return fn(p.source, (input ?? {}) as I);
  };

  sb.callbacks.register('sb-billboards:open', guard((source, input: { lookingAt?: number }) => panel(source, typeof input.lookingAt === 'number' ? input.lookingAt : undefined)), { perSecond: 4 });

  sb.callbacks.register('sb-billboards:place', guard(async (source, input: { id?: string; model?: string; centre?: unknown; facing?: unknown; scale?: unknown; content?: unknown; label?: string }) => {
    dropGhost(source);
    const centre = vec(input.centre);
    if (!centre || !num(input.facing, -100000, 100000)) return fail("That spot didn't come through. Try again.");
    const area = world?.where(source)?.area ?? 'Overland';
    const scale = num(input.scale, 0.05, 50) ? input.scale as number : undefined;
    if (input.id) {
      return update(String(input.id), {
        centre, facing: input.facing as number, area,
        ...(scale !== undefined ? { scale } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(typeof input.label === 'string' ? { label: input.label } : {}),
      }, who(source));
    }
    return create({ model: String(input.model ?? ''), centre, facing: input.facing as number, scale: scale ?? 1, content: input.content, label: typeof input.label === 'string' ? input.label : '', area }, who(source));
  }), { perSecond: 4 });

  sb.callbacks.register('sb-billboards:edit', guard(async (source, input: { id?: string; content?: unknown; label?: string; scale?: number }) => update(String(input.id ?? ''), {
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(typeof input.label === 'string' ? { label: input.label } : {}),
    ...(num(input.scale, 0.05, 50) ? { scale: input.scale } : {}),
  }, who(source))), { perSecond: 4 });

  sb.callbacks.register('sb-billboards:remove', guard(async (source, input: { id?: string }) => {
    const ok = await remove(String(input.id ?? ''), who(source));
    return ok ? { ok: true } : fail("That board's already gone.");
  }), { perSecond: 4 });

  sb.callbacks.register('sb-billboards:model', guard(async (source, input: { name?: string; model?: unknown }) => {
    const r = await saveModel(String(input.name ?? ''), input.model);
    if (r.ok) log.info(`${who(source).name} saved board model "${input.name}"`);
    return r;
  }), { perSecond: 4 });

  sb.callbacks.register('sb-billboards:modelRemove', guard(async (_source, input: { name?: string }) => removeModel(String(input.name ?? ''))), { perSecond: 4 });

  /** The real-mesh ghost while aiming: only the placing staff member's game gets it. */
  sb.callbacks.register('sb-billboards:ghost', guard((source, input: { model?: string; centre?: unknown; facing?: unknown; scale?: unknown; off?: boolean }) => {
    if (input.off || !config.ghostMesh || !world) { dropGhost(source); return { entity: 0 }; }
    const m = model(String(input.model ?? ''));
    const centre = vec(input.centre);
    if (!m || !centre || !num(input.facing, -100000, 100000)) return { entity: 0 };
    const scale = num(input.scale, 0.05, 50) ? input.scale as number : 1;
    const area = world.where(source)?.area ?? 'Overland';
    try {
      const entity = world.spawn(GHOST(source), m, poseFor(m, scale, centre, norm(input.facing as number)), scale, { area, streamRange: 20000, drawDistance: 0, collision: false, onlyFor: source });
      if (entity) ghosts.add(source);
      return { entity };
    } catch { return { entity: 0 }; }
  }), { perSecond: 12 });

  const open = (_p: unknown, _args: string[], source: number) => { sb.push(source, 'sb-billboards:panel', {}); };
  for (const name of ['billboard', 'billboards', 'bb']) {
    sb.commands.register(name, { help: 'Put up, move and change boards in the world (staff)', permission: PERMISSION }, open);
  }

  sb.console.register('sbbillboards', async (args) => {
    const [sub, id] = args;
    if (sub === 'list') {
      if (!boards.size) return log.info('no boards up');
      for (const b of boards.values()) log.info(`${b.id}  ${b.model.padEnd(16)} ${b.area}  "${b.label}"${model(b.model) ? '' : '  (model missing)'}`);
      return;
    }
    if (sub === 'remove' && id) return log.info((await remove(id, { source: 0, name: 'console' })) ? `took down ${id}` : `no board ${id}`);
    log.info('usage: sbbillboards list | remove <id>');
  });

  /* ---------------- the export ---------------- */

  const system = { source: 0, name: 'a resource' };
  const api: SpellBoxBillboardsApi = {
    list: () => [...boards.values()].map(info),
    get: (id) => { const b = boards.get(id); return b ? info(b) : undefined; },
    create: (board) => create({ ...board }, system),
    update: (id, changes) => update(id, { ...changes }, system),
    move: (id, to) => update(id, { centre: to.centre, facing: to.facing, ...(to.area ? { area: to.area } : {}) }, system),
    remove: (id) => remove(id, system),
    models: () => allModels(),
  };

  return { api, config, refreshLive };
}
