import fs from 'node:fs';
import path from 'node:path';
import type { CharacterSummary, House, Migration, SpellBoxServerApi } from '@spellbox/sdk';
import { getAuror } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

/**
 * Where a character wakes up. Their last spot is remembered as they play (sampled every few
 * seconds, written every minute and when they leave). After picking a character the player
 * chooses: where they left off, their common room (students), or any spot the owner set up.
 */

export interface Spot { x: number; y: number; z: number }
/** A spot on a map, facing a way. Only the open world (Overland) is remembered. */
export interface Place extends Spot { area: string; yaw: number }

export type SpawnFor = 'everyone' | 'students' | 'graduates';

export interface SpawnSpot {
  /** Short name, letters, numbers and _ only. It's what /spawnspot and the config use. */
  id: string;
  /** What players see. Shipped spots are translated unless you rename them. */
  label: string;
  /** A glyph from the ui-kit (home, tower, pin, door, globe...). */
  icon: string;
  /** An exact spot (set it in game with /spawnspot add). Wins over `floo`. */
  position: Spot | null;
  yaw: number;
  /** Otherwise a Floo Flame, by the name on the map (part of it is enough) or its id. */
  floo: string | null;
  /** Who gets it. */
  for: SpawnFor;
  /** Only these jobs (jobs.json names). Empty: any job. */
  jobs: string[];
  /** Only accounts with this permission (an Auror office, a staff room). */
  permission: string | null;
}

export interface SpawnConfig {
  /** The "where do you want to wake up?" step after character select. Off: everyone goes back to where they left off. */
  enabled: boolean;
  /** Remember where each character was and offer it. */
  lastLocation: boolean;
  /** Students get their own house's common room. */
  commonRooms: boolean;
  /** Cover the screen from the moment a character is picked until they're standing where they wake up. */
  loadingScreen: boolean;
  /** Where each common room's spawn is. Shipped from the game's own room data. */
  commonRoomSpots: Record<Exclude<House, 'Unaffiliated'>, Spot & { yaw: number }>;
  spots: SpawnSpot[];
  /** How often to note where people are, and how often to write it down (seconds). */
  sampleSeconds: number;
  saveSeconds: number;
}

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'] as const;

export const defaultSpawns: SpawnConfig = {
  enabled: true,
  lastLocation: true,
  commonRooms: true,
  loadingScreen: true,
  commonRoomSpots: {
    Gryffindor: { x: 356266, y: -450406, z: -80796, yaw: 0 },
    Hufflepuff: { x: 364171, y: -449072, z: -83794, yaw: 0 },
    Ravenclaw: { x: 356963, y: -457631, z: -78100, yaw: 0 },
    Slytherin: { x: 360037, y: -456090, z: -86300, yaw: 0 },
  },
  spots: [
    { id: 'hogsmeade', label: 'Hogsmeade', icon: 'home', position: null, yaw: 0, floo: 'Hogsmeade', for: 'everyone', jobs: [], permission: null },
    { id: 'great_hall', label: 'The Great Hall', icon: 'tower', position: null, yaw: 0, floo: 'Great Hall', for: 'students', jobs: [], permission: null },
  ],
  sampleSeconds: 10,
  saveSeconds: 60,
};

/** The labels Spell-Box ships translations for. */
const SHIPPED_LABELS: Record<string, string> = { hogsmeade: 'Hogsmeade', great_hall: 'The Great Hall' };

const ID = /^[a-z0-9_]{1,32}$/;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isSpot = (p: any): p is Spot & { yaw?: unknown } => !!p && finite(p.x) && finite(p.y) && finite(p.z);

export const spawnSchema: ConfigSchema<SpawnConfig> = {
  safeParse(value: unknown) {
    const issues: { path: PropertyKey[]; message: string }[] = [];
    const v = (value ?? {}) as Record<string, any>;
    const out: SpawnConfig = structuredClone(defaultSpawns);
    const bad = (p: PropertyKey[], m: string) => issues.push({ path: p, message: m });
    for (const k of ['enabled', 'lastLocation', 'commonRooms', 'loadingScreen'] as const) {
      if (v[k] === undefined) continue;
      if (typeof v[k] === 'boolean') out[k] = v[k]; else bad([k], 'expected true or false');
    }
    for (const [k, lo, hi] of [['sampleSeconds', 2, 600], ['saveSeconds', 10, 3600]] as const) {
      if (v[k] === undefined) continue;
      if (finite(v[k]) && v[k] >= lo && v[k] <= hi) out[k] = v[k]; else bad([k], `expected a number from ${lo} to ${hi}`);
    }
    if (v.commonRoomSpots !== undefined) {
      for (const h of HOUSES) {
        const s = v.commonRoomSpots?.[h];
        if (s === undefined) continue;
        if (isSpot(s) && (s.yaw === undefined || finite(s.yaw))) out.commonRoomSpots[h] = { x: s.x, y: s.y, z: s.z, yaw: finite(s.yaw) ? s.yaw : 0 };
        else bad(['commonRoomSpots', h], 'expected { "x": .., "y": .., "z": .., "yaw": .. }');
      }
    }
    if (v.spots !== undefined) {
      if (!Array.isArray(v.spots)) bad(['spots'], 'expected a list of spots');
      else {
        out.spots = [];
        v.spots.forEach((s: any, i: number) => {
          const at = (k: string, m: string) => bad(['spots', i, k], m);
          if (!s || typeof s !== 'object') return bad(['spots', i], 'expected a spot');
          if (typeof s.id !== 'string' || !ID.test(s.id)) return at('id', 'expected lowercase letters, numbers and _ (up to 32)');
          if (out.spots.some((o) => o.id === s.id) || s.id === 'last' || s.id === 'common_room') return at('id', `"${s.id}" is used twice or reserved`);
          const spot: SpawnSpot = { id: s.id, label: s.id, icon: 'pin', position: null, yaw: 0, floo: null, for: 'everyone', jobs: [], permission: null };
          if (typeof s.label === 'string' && s.label.length >= 1 && s.label.length <= 48) spot.label = s.label; else return at('label', 'expected a name up to 48 characters');
          if (s.icon !== undefined) { if (typeof s.icon === 'string' && /^[a-z-]{1,24}$/.test(s.icon)) spot.icon = s.icon; else at('icon', 'expected a glyph name'); }
          if (s.position !== undefined && s.position !== null) { if (isSpot(s.position)) spot.position = { x: s.position.x, y: s.position.y, z: s.position.z }; else at('position', 'expected { "x": .., "y": .., "z": .. } or null'); }
          if (s.yaw !== undefined) { if (finite(s.yaw) && s.yaw >= -360 && s.yaw <= 360) spot.yaw = s.yaw; else at('yaw', 'expected a number from -360 to 360'); }
          if (s.floo !== undefined && s.floo !== null) { if (typeof s.floo === 'string' && s.floo.length <= 64) spot.floo = s.floo; else at('floo', 'expected a Floo Flame name'); }
          if (s.for !== undefined) { if (['everyone', 'students', 'graduates'].includes(s.for)) spot.for = s.for; else at('for', 'expected "everyone", "students" or "graduates"'); }
          if (s.jobs !== undefined) { if (Array.isArray(s.jobs) && s.jobs.every((j: unknown) => typeof j === 'string')) spot.jobs = s.jobs; else at('jobs', 'expected a list of job names'); }
          if (s.permission !== undefined && s.permission !== null) { if (typeof s.permission === 'string' && s.permission.length <= 64) spot.permission = s.permission; else at('permission', 'expected a permission name'); }
          if (!spot.position && !spot.floo) return at('position', 'a spot needs a position or a floo');
          out.spots.push(spot);
        });
      }
    }
    return issues.length ? { success: false as const, error: { issues } } : { success: true as const, data: out };
  },
};

export const spawnMigrations: Record<string, Migration> = {
  '0001_last_location': {
    async up(d: any) {
      await d.schema.createTable('sb_character_spawns')
        .addColumn('citizen_id', 'varchar(16)', (c: any) => c.primaryKey())
        .addColumn('area', 'varchar(64)', (c: any) => c.notNull())
        .addColumn('x', 'double precision', (c: any) => c.notNull())
        .addColumn('y', 'double precision', (c: any) => c.notNull())
        .addColumn('z', 'double precision', (c: any) => c.notNull())
        .addColumn('yaw', 'double precision', (c: any) => c.notNull())
        .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
        .execute();
    },
  },
};

/** One choice on the "where do you want to wake up?" screen. */
export interface SpawnOption {
  id: string;
  label: string;
  icon: string;
  /** A line under the label ("Where you left off", "Gryffindor common room"). */
  detail: string;
  /** The client looks this Floo Flame up on its map; the option is hidden when it can't find it. */
  floo?: string;
  /** For the common room: the crest to show. */
  house?: string;
}

/** What the player picked, as the client sends it with their character. */
export interface SpawnChoice { id: string; flooId?: string }

/** What spawns.ts needs from the game. */
export interface SpawnWorld {
  where(source: number): Place | null;
  /** Stand them on a spot, loading the open world first if they're elsewhere. */
  place(source: number, at: Place, reload?: boolean): void;
  floo(source: number, id: string): boolean;
}

export interface SpawnsOptions {
  resourceDir?: string;
  config?: unknown;
  world?: SpawnWorld;
  now?: () => number;
  /** Runs `fn` every `ms`. Returns a stop function. */
  every?: (fn: () => void, ms: number) => () => void;
  /** The player's characters. Left out: straight from sb-core every time. */
  characters?: (source: number) => Promise<CharacterSummary[]>;
}

const OPEN_WORLD = new Set(['Overland', '']);
const MOVED_CM = 150;

export function createSpawns(sb: SpellBoxServerApi, options: SpawnsOptions = {}) {
  const log = sb.logger('sb-characters');
  const config: SpawnConfig = options.config !== undefined
    ? parseSpawns(options.config)
    : options.resourceDir ? loadConfig(options.resourceDir, 'spawns', spawnSchema, defaultSpawns, (m) => log.info(m)) : structuredClone(defaultSpawns);
  const world = options.world;
  const now = options.now ?? (() => Date.now());
  const db = sb.database.db;
  const ready = sb.database.migrate('sb-characters', spawnMigrations).catch((e) => { log.error('could not set up the spawn table', e); throw e; });
  ready.catch(() => {});

  /* ---- remembering where people are ---- */

  /** The latest open-world spot per citizen id, and whether it's been written down. */
  const latest = new Map<string, { at: Place; dirty: boolean }>();
  /** Don't note anything until they've arrived where they chose (the scene isn't where they were). */
  const settling = new Map<number, number>();
  const SETTLE_MS = 15_000;

  const held = (citizenId: string): boolean => {
    try { return !!getAuror()?.custody(citizenId); } catch { return false; }
  };

  const sample = (source: number, force = false) => {
    if (!world || !config.lastLocation) return;
    const p = sb.getPlayer(source);
    if (!p) return;
    if (!force && (settling.get(source) ?? 0) > now()) return;
    // A cell is not where anyone wants to wake up: sb-auror puts them back there itself.
    if (held(p.citizenId)) return;
    let here: Place | null = null;
    try { here = world.where(source); } catch { return; }
    if (!here || !OPEN_WORLD.has(here.area) || (here.x === 0 && here.y === 0 && here.z === 0)) return;
    const was = latest.get(p.citizenId);
    const moved = !was || Math.hypot(was.at.x - here.x, was.at.y - here.y, was.at.z - here.z) > MOVED_CM || Math.abs(was.at.yaw - here.yaw) > 20;
    if (moved) { latest.set(p.citizenId, { at: { ...here, area: 'Overland' }, dirty: true }); looked.delete(p.citizenId); }
  };

  const write = async (citizenId: string): Promise<void> => {
    const entry = latest.get(citizenId);
    if (!entry?.dirty) return;
    entry.dirty = false;
    const row = { area: entry.at.area, x: Math.round(entry.at.x), y: Math.round(entry.at.y), z: Math.round(entry.at.z), yaw: Math.round(entry.at.yaw), updated_at: new Date(now()).toISOString() };
    try {
      await ready;
      const r = await db.updateTable('sb_character_spawns').set(row).where('citizen_id', '=', citizenId).executeTakeFirst();
      if (Number(r?.numUpdatedRows ?? 0) === 0) await db.insertInto('sb_character_spawns').values({ citizen_id: citizenId, ...row }).execute();
    } catch (e) {
      entry.dirty = true;
      log.warn(`could not remember where ${citizenId} was: ${(e as Error).message}`);
    }
  };

  /** Everything waiting is written side by side, not one after another. */
  const flush = async () => { await Promise.all([...latest.keys()].map((id) => write(id))); };

  /**
   * Spots read from the table for characters not in play, so picking a character doesn't ask the
   * database the same thing three times (the screen, the pick, the arrival). Kept a minute.
   */
  const looked = new Map<string, { at: Promise<Place | null>; until: number }>();
  const LOOK_MS = 60_000;
  const lastOf = (citizenId: string): Promise<Place | null> => {
    const mine = latest.get(citizenId);
    if (mine) return Promise.resolve(mine.at);
    const seen = looked.get(citizenId);
    if (seen && seen.until > now()) return seen.at;
    const at = (async () => {
      try {
        await ready;
        const r = await db.selectFrom('sb_character_spawns').select(['area', 'x', 'y', 'z', 'yaw']).where('citizen_id', '=', citizenId).executeTakeFirst();
        return r ? { area: String(r.area), x: Number(r.x), y: Number(r.y), z: Number(r.z), yaw: Number(r.yaw) } : null;
      } catch {
        looked.delete(citizenId); // try the table again next time
        return null;
      }
    })();
    looked.set(citizenId, { at, until: now() + LOOK_MS });
    return at;
  };
  const prune = () => { const t = now(); for (const [id, v] of looked) if (v.until <= t) looked.delete(id); };

  const every = options.every ?? ((fn: () => void, ms: number) => { const t = setInterval(fn, ms); (t as any).unref?.(); return () => clearInterval(t); });
  const stops = [
    every(() => { for (const p of sb.getPlayers()) sample(p.source); }, config.sampleSeconds * 1000),
    every(() => { prune(); void flush(); }, config.saveSeconds * 1000),
  ];

  sb.on('player:unloaded', (citizenId: string, source: number) => {
    settling.delete(source);
    void write(citizenId).finally(() => {
      if (sb.getPlayerByCitizenId(citizenId)) return;
      // Hand the spot over to the lookup cache: they're most likely back on the select screen.
      const was = latest.get(citizenId);
      latest.delete(citizenId);
      if (was) looked.set(citizenId, { at: Promise.resolve(was.at), until: now() + LOOK_MS });
    });
  });

  /* ---- the choices ---- */

  const label = (source: number, s: SpawnSpot) =>
    (SHIPPED_LABELS[s.id] ? sb.i18n.label(source, `characters.spawn.spot.${s.id}`, s.label) : s.label);
  const t = (source: number, key: string, vars?: Record<string, string | number>) => sb.i18n.t(source, key, vars);

  const allowed = (source: number, c: CharacterSummary, s: SpawnSpot) => {
    if (s.for === 'students' && c.stage !== 'student') return false;
    if (s.for === 'graduates' && c.stage !== 'graduate') return false;
    if (s.jobs.length && !s.jobs.includes(c.jobName ?? '')) return false;
    if (s.permission && !sb.permissions.has(source, s.permission)) return false;
    return true;
  };

  /** What this character may pick, best first. Empty: no screen, they go back where they were. */
  const optionsFor = async (source: number, c: CharacterSummary): Promise<SpawnOption[]> => {
    const out: SpawnOption[] = [];
    if (config.lastLocation && await lastOf(c.citizenId)) out.push({ id: 'last', label: t(source, 'characters.spawn.last'), icon: 'hourglass', detail: t(source, 'characters.spawn.lastDetail') });
    if (config.commonRooms && c.stage === 'student' && c.house !== 'Unaffiliated' && config.commonRoomSpots[c.house as Exclude<House, 'Unaffiliated'>]) {
      out.push({ id: 'common_room', label: t(source, 'characters.spawn.commonRoom'), icon: 'door', detail: t(source, `characters.spawn.commonRoom.${c.house}`), house: c.house });
    }
    for (const s of config.spots) {
      if (!allowed(source, c, s)) continue;
      out.push({ id: s.id, label: label(source, s), icon: s.icon, detail: '', ...(!s.position && s.floo ? { floo: s.floo } : {}) });
    }
    return out;
  };

  /** Picked, waiting for the character to load. */
  const pending = new Map<number, { citizenId: string; choice: SpawnChoice; house: string }>();

  const roster = options.characters ?? ((source: number) => sb.characters.list(source));
  const character = async (source: number, citizenId: string) => (await roster(source)).find((c) => c.citizenId === citizenId);

  /** For the screen: the choices, or none when the step is off, there's only one, or they're in custody. */
  const choices = async (source: number, citizenId: string): Promise<{ options: SpawnOption[]; held?: boolean }> => {
    if (!config.enabled) return { options: [] };
    // The character, the cells and their last spot are asked for at once.
    const jailed = (async () => {
      try { return !!(await getAuror()?.prisoners())?.some((x) => x.citizenId === citizenId && x.secondsLeft > 0); } catch { return false; /* no sb-auror */ }
    })();
    if (config.lastLocation) void lastOf(citizenId);
    const [c, held] = await Promise.all([character(source, citizenId), jailed]);
    if (!c) return { options: [] };
    if (held) return { options: [], held: true };
    return { options: await optionsFor(source, c) };
  };

  /** Notes what they picked. False when it isn't one of their choices. */
  const choose = async (source: number, citizenId: string, input: unknown): Promise<boolean> => {
    pending.delete(source);
    if (!input || typeof input !== 'object') return true;
    const { id, flooId } = input as { id?: unknown; flooId?: unknown };
    if (typeof id !== 'string') return true;
    const c = await character(source, citizenId);
    if (!c || !config.enabled) return false;
    const option = (await optionsFor(source, c)).find((o) => o.id === id);
    if (!option) return false;
    const choice: SpawnChoice = { id };
    if (option.floo) {
      if (typeof flooId !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(flooId)) return false;
      choice.flooId = flooId;
    }
    pending.set(source, { citizenId, choice, house: c.house });
    return true;
  };

  const forget = (source: number) => { pending.delete(source); settling.delete(source); };

  /**
   * The character just loaded: take them where they chose, or where they left off. True when it
   * moved them; false leaves it to the caller (the scene's way back, or their spawn point).
   */
  /** Moves them to where they wake up. Answers the spot they were stood on, true for a Floo Flame, false for no move. */
  const arrive = async (source: number, citizenId: string): Promise<Place | boolean> => {
    settling.set(source, now() + SETTLE_MS);
    const pick = pending.get(source);
    pending.delete(source);
    if (!world) return false;
    const go = (at: Place): Place => { world.place(source, at); return at; };
    try {
      const id = pick?.citizenId === citizenId ? pick.choice.id : config.lastLocation ? 'last' : null;
      if (!id) return false;
      if (id === 'last') {
        const at = await lastOf(citizenId);
        return at ? go(at) : false;
      }
      if (id === 'common_room') {
        const s = config.commonRoomSpots[pick!.house as Exclude<House, 'Unaffiliated'>];
        return s ? go({ area: 'Overland', ...s }) : false;
      }
      const spot = config.spots.find((s) => s.id === id);
      if (!spot) return false;
      if (spot.position) return go({ area: 'Overland', ...spot.position, yaw: spot.yaw });
      if (pick?.choice.flooId) return world.floo(source, pick.choice.flooId);
      return false;
    } catch (e) {
      log.warn(`could not take ${source} to where they wake up: ${(e as Error).message}`);
      return false;
    }
  };

  /* ---- owners setting spots up in game ---- */

  const save = () => {
    if (!options.resourceDir) return;
    try {
      const file = path.join(options.resourceDir, 'config', 'spawns.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
    } catch (e) { log.error('could not save config/spawns.json', e); }
  };

  sb.commands.register('spawnspot', { help: 'characters.cmd.spawnspot', permission: 'admin.spawns' }, (_p, args, source) => {
    const say = (m: string) => sb.sendChat(source, m);
    const [cmd, id, ...rest] = args;
    if (cmd === 'list') {
      if (!config.spots.length) return say('No wake-up spots set up. Stand somewhere and type /spawnspot add <id> <name>.');
      for (const s of config.spots) {
        const where = s.position ? `${Math.round(s.position.x)}, ${Math.round(s.position.y)}, ${Math.round(s.position.z)}` : `Floo "${s.floo}"`;
        say(`${s.id}: ${s.label} (${where}, ${s.for}${s.jobs.length ? `, jobs ${s.jobs.join('/')}` : ''}${s.permission ? `, needs ${s.permission}` : ''})`);
      }
      return;
    }
    if (cmd === 'add') {
      if (!id || !ID.test(id) || id === 'last' || id === 'common_room') return say(sb.i18n.t(source, 'characters.usage.spawnspotAdd'));
      const here = world?.where(source);
      if (!here) return say("Can't read your position right now.");
      if (!OPEN_WORLD.has(here.area)) return say('Wake-up spots have to be in the open world, not inside a dungeon or another map.');
      const name = rest.join(' ').trim().slice(0, 48) || id;
      const spot: SpawnSpot = { ...(config.spots.find((s) => s.id === id) ?? { icon: 'pin', for: 'everyone' as const, jobs: [], permission: null, floo: null }), id, label: name, position: { x: Math.round(here.x), y: Math.round(here.y), z: Math.round(here.z) }, yaw: Math.round(here.yaw) };
      const i = config.spots.findIndex((s) => s.id === id);
      if (i >= 0) config.spots[i] = spot; else config.spots.push(spot);
      save();
      return say(`Wake-up spot "${name}" (${id}) ${i >= 0 ? 'moved' : 'added'} here. Saved to config/spawns.json.`);
    }
    if (cmd === 'remove') {
      const i = config.spots.findIndex((s) => s.id === id);
      if (i < 0) return say(`No wake-up spot called "${id ?? ''}". /spawnspot list shows them.`);
      config.spots.splice(i, 1);
      save();
      return say(`Wake-up spot "${id}" removed. Saved to config/spawns.json.`);
    }
    say(sb.i18n.t(source, 'characters.usage.spawnspot'));
  });

  return {
    config,
    choices,
    choose,
    arrive,
    /** Whether the screen stays covered while they travel to where they wake up. */
    loadingScreen: () => config.loadingScreen,
    forget,
    /** Notes where they are right now (before /logout), skipping the settle wait. */
    remember: (source: number) => sample(source, true),
    flush,
    lastOf,
    stop: () => { for (const s of stops) s(); return flush(); },
  };
}

export type Spawns = ReturnType<typeof createSpawns>;

function parseSpawns(value: unknown): SpawnConfig {
  const r = spawnSchema.safeParse(value);
  if (!r.success) throw new Error(`spawns config is invalid: ${r.error.issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join(', ')}`);
  return r.data;
}
