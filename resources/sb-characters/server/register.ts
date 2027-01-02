import { cleanFocusReport, describeFocus, type CharacterSummary, type SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';

/**
 * sb-characters: character select and creation, plus the chat commands that do the same job.
 * The logic (slots, validation, saving) lives in sb-core; this resource only decides when to show
 * the screen and passes the player's picks along.
 */
/** Citizen ids are 8 characters; anything else from the client is rubbish. */
const citizenId = (input: unknown): string => {
  if (typeof input !== 'string' || input.length > 16) throw new Error('bad citizen id');
  return input;
};

import fs from 'node:fs';
import { locales } from '../locales/index.js';
import path from 'node:path';
import { createSpawns, type Place, type Spawns, type SpawnsOptions } from './spawns.js';

interface Frame { dist: number; height: number; pitch: number; fov: number; shift: number }
interface Spot { x: number; y: number; z: number }
export interface SceneConfig {
  /** Take players somewhere scenic while they pick or make a character. */
  enabled: boolean;
  /** An exact spot (set it in game with /creatorspot). Wins over `floo`. */
  position: Spot | null;
  yaw: number;
  /** Otherwise the first of these Floo Flames that exists, by the name on the map or its id. */
  floo: string[];
  /** The time of day the player sees there, so it's never pitch dark. */
  hour: number;
  minute: number;
}
export interface CreatorConfig { camera: { body: Frame; face: Frame }; scene: SceneConfig }

/** What sb-characters needs from the game to move players about. main.ts wires it to ArcaneMP. */
export interface SceneWorld {
  where(source: number): { area: string; x: number; y: number; z: number; yaw: number } | null;
  teleport(source: number, spot: Spot, yaw: number): void;
  floo(source: number, id: string): boolean;
  /** Back to their spawn point (getSpawn, else World.spawn). */
  home(source: number): void;
  /**
   * Stand them on a remembered spot, loading the open world first if they're on another map. Left out: teleport.
   * `reload`: load the open world with them standing there whatever map they're on (slower, but it always lands).
   */
  place?(source: number, at: Place, reload?: boolean): void;
  /**
   * Tells when the newest move asked for a player has ended. `ok` false: it didn't land. `floor`:
   * whether the game found the floor under the spot (teleports only). Left out: moves count as instant.
   */
  onArrived?(handler: (source: number, how: { ok: boolean; floor?: boolean }) => void): void;
}

/**
 * Where the creator's camera sits. dist: cm in front of the character. height: cm above the
 * player's origin (about knee height). fov: horizontal degrees. shift: cm sideways on screen,
 * negative is left. Press F7 in the creator to tune these live and copy the result.
 */
export const defaultCreator: CreatorConfig = {
  camera: {
    body: { dist: 340, height: 30, pitch: -5, fov: 70, shift: 0 },
    face: { dist: 200, height: 70, pitch: -3, fov: 36, shift: 0 },
  },
  // A spot out in the open world (the Overland map), picked in game with /getloc. Set position
  // to null to use the first Floo Flame on the list that the game knows instead; /creatorspot
  // in game saves wherever you are standing.
  scene: {
    enabled: true,
    position: { x: 292487, y: -225892, z: -95599 },
    yaw: -38,
    floo: ['Falbarton Castle', 'Hogwarts Valley', 'Lower Hogsfield', 'Keenbridge', 'Brocburrow'],
    hour: 17,
    minute: 30,
  },
};

const RANGES: Record<keyof Frame, [number, number]> = { dist: [10, 3000], height: [-300, 400], pitch: [-89, 89], fov: [5, 120], shift: [-500, 500] };
const creatorSchema: ConfigSchema<CreatorConfig> = {
  safeParse(value: unknown) {
    const issues: { path: PropertyKey[]; message: string }[] = [];
    const camera = (value as any)?.camera ?? {};
    const out: CreatorConfig = {
      camera: { body: { ...defaultCreator.camera.body }, face: { ...defaultCreator.camera.face } },
      scene: { ...defaultCreator.scene, floo: [...defaultCreator.scene.floo] },
    };
    const sc = (value as any)?.scene;
    if (sc !== undefined) {
      const bad = (k: string, m: string) => issues.push({ path: ['scene', k], message: m });
      if (sc.enabled !== undefined) { if (typeof sc.enabled === 'boolean') out.scene.enabled = sc.enabled; else bad('enabled', 'expected true or false'); }
      if (sc.position !== undefined) {
        const p = sc.position;
        if (p === null) out.scene.position = null;
        else if (p && [p.x, p.y, p.z].every((n) => typeof n === 'number' && Number.isFinite(n))) out.scene.position = { x: p.x, y: p.y, z: p.z };
        else bad('position', 'expected { "x": .., "y": .., "z": .. } or null');
      }
      for (const [k, lo, hi] of [['yaw', -360, 360], ['hour', 0, 23], ['minute', 0, 59]] as const) {
        const v = sc[k];
        if (v === undefined) continue;
        if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) out.scene[k] = v;
        else bad(k, `expected a number from ${lo} to ${hi}`);
      }
      if (sc.floo !== undefined) {
        if (Array.isArray(sc.floo) && sc.floo.every((f: unknown) => typeof f === 'string' && f.length <= 64)) out.scene.floo = sc.floo;
        else bad('floo', 'expected a list of Floo Flame names');
      }
    }
    for (const name of ['body', 'face'] as const) {
      for (const [k, [lo, hi]] of Object.entries(RANGES) as [keyof Frame, [number, number]][]) {
        const v = camera[name]?.[k];
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) issues.push({ path: ['camera', name, k], message: `expected a number from ${lo} to ${hi}` });
        else out.camera[name][k] = v;
      }
    }
    return issues.length ? { success: false as const, error: { issues } } : { success: true as const, data: out };
  },
};

export function register(sb: SpellBoxServerApi, options: { resourceDir?: string; config?: unknown; world?: SceneWorld; spawns?: unknown; every?: SpawnsOptions['every']; now?: () => number } = {}): { spawns: Spawns } {
  sb.i18n.register('sb-characters', locales);
  const log = sb.logger('sb-characters');
  const creator: CreatorConfig = options.config !== undefined
    ? loadConfigValue(options.config)
    : options.resourceDir ? loadConfig(options.resourceDir, 'creator', creatorSchema, defaultCreator, (m) => log.info(m)) : defaultCreator;
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const world = options.world;

  /* ---- the scene ---- */

  /** Where to put people back once they've picked a character. Absent: their spawn point. */
  const returnTo = new Map<number, { area: string; x: number; y: number; z: number; yaw: number } | null>();
  const atScene = (source: number) => returnTo.has(source);
  const leaveFor = (source: number) => {
    if (!atScene(source)) returnTo.set(source, world?.where(source) ?? null);
  };
  const toScene = (source: number) => {
    if (!world || !creator.scene.enabled || sb.getPlayer(source)) return;
    const pos = creator.scene.position;
    if (!pos) return; // the client picks a Floo Flame and asks for it (sb-characters:scene)
    try {
      leaveFor(source);
      world.teleport(source, pos, creator.scene.yaw);
    } catch (e) { log.warn(`could not take ${source} to the scene: ${(e as Error).message}`); }
  };
  const fromScene = (source: number) => {
    if (!world || !atScene(source)) return;
    const back = returnTo.get(source);
    returnTo.delete(source);
    const now = world.where(source);
    try {
      if (back && now && back.area === now.area) world.teleport(source, back, back.yaw);
      else world.home(source);
    } catch (e) { log.warn(`could not bring ${source} back from the scene: ${(e as Error).message}`); }
  };
  /* ---- the roster: one read of the account's characters per visit to the screen ---- */

  /**
   * Picking a character used to read the whole list three times (the screen, the wake-up choices,
   * the pick). It's kept here while they sit on the screen and dropped the moment anything about
   * it can change: a new character, a deletion, playing one, leaving.
   */
  const ROSTER_MS = 30_000;
  const rosters = new Map<number, { list: Promise<CharacterSummary[]>; until: number }>();
  const clock = options.now ?? (() => Date.now());
  const roster = (source: number, fresh = false): Promise<CharacterSummary[]> => {
    const had = rosters.get(source);
    if (!fresh && had && had.until > clock() && !sb.getPlayer(source)) return had.list;
    const list = sb.characters.list(source);
    rosters.set(source, { list, until: clock() + ROSTER_MS });
    list.catch(() => { if (rosters.get(source)?.list === list) rosters.delete(source); });
    return list;
  };
  const forgetRoster = (source: number) => { rosters.delete(source); };

  /* ---- waking up: where they chose, where they left off, or back from the scene ---- */

  const spawns = createSpawns(sb, {
    ...(options.resourceDir ? { resourceDir: options.resourceDir } : {}),
    ...(options.spawns !== undefined ? { config: options.spawns } : {}),
    ...(options.every ? { every: options.every } : {}),
    ...(options.now ? { now: options.now } : {}),
    characters: (source) => roster(source),
    ...(world ? { world: {
      where: (s) => world.where(s),
      place: (s, at, reload) => (world.place ? world.place(s, at, reload) : world.teleport(s, at, at.yaw)),
      floo: (s, id) => world.floo(s, id),
    } } : {}),
  });

  /* ---- the trip: the screen stays covered until they stand where they wake up ---- */

  /**
   * The move from the character screen to the wake-up spot is the game streaming a far-off part of
   * the map in, which takes as long as their PC takes. The client keeps a loading screen up from
   * the pick until we say they're there. A move that didn't land is made again the slow, sure way
   * (the open world loaded with them standing on the spot) instead of leaving them on the scene.
   */
  const WAKE_LIMIT_MS = 75_000;
  const SLOW_MS = 20_000;
  interface Trip { since: number; name: string; at: Place | null; home: boolean; retried: boolean; timer: ReturnType<typeof setTimeout> }
  const trips = new Map<number, Trip>();
  const awake = (source: number, note?: string) => {
    const trip = trips.get(source);
    if (trip) {
      clearTimeout(trip.timer);
      trips.delete(source);
      const took = clock() - trip.since;
      const line = `${trip.name} was standing where they wake up ${(took / 1000).toFixed(1)} s after picking their character${note ? ` (${note})` : ''}`;
      if (note || took >= SLOW_MS) log.warn(line); else log.info(line);
    }
    sb.push(source, 'characters:awake', {});
  };
  const travel = (source: number, name: string, at: Place | null, home: boolean, since: number) => {
    const old = trips.get(source);
    if (old) clearTimeout(old.timer);
    if (!world?.onArrived) { trips.delete(source); sb.push(source, 'characters:awake', {}); return; }
    const timer = setTimeout(() => awake(source, 'the game never said they arrived'), WAKE_LIMIT_MS);
    (timer as { unref?: () => void }).unref?.();
    trips.set(source, { since, name, at, home, retried: false, timer });
  };
  world?.onArrived?.((source, how) => {
    const trip = trips.get(source);
    if (!trip) return;
    if (how.ok) return awake(source, how.floor === false ? 'the floor under the spot was not found, so they may have dropped a little' : undefined);
    if (!trip.retried && world) {
      trip.retried = true;
      try {
        if (trip.at && world.place && trip.at.area === 'Overland') { log.warn(`${trip.name}'s move to where they wake up did not land. Loading the open world with them standing there instead.`); world.place(source, trip.at, true); return; }
        if (trip.home) { world.home(source); return; }
      } catch (e) { log.warn(`could not move ${source} a second time: ${(e as Error).message}`); }
    }
    awake(source, 'the move did not land');
  });

  sb.on('player:loaded', (player) => {
    const { source, citizenId } = player;
    const name = `${player.data.charinfo.firstName} ${player.data.charinfo.lastName}`;
    forgetRoster(source);
    const since = clock();
    const back = () => { const was = atScene(source); fromScene(source); return was; };
    spawns.arrive(source, citizenId)
      .then((moved) => {
        if (moved) { returnTo.delete(source); travel(source, name, typeof moved === 'object' ? moved : null, false, since); }
        else if (back()) travel(source, name, null, true, since);
        else awake(source);
      })
      .catch(() => { if (back()) travel(source, name, null, true, since); else awake(source); });
  });
  sb.on('player:unloaded', (_citizenId: string, source: number) => { forgetRoster(source); const t = trips.get(source); if (t) { clearTimeout(t.timer); trips.delete(source); } });
  sb.on('account:disconnected', (source) => { returnTo.delete(source); spawns.forget(source); forgetRoster(source); const t = trips.get(source); if (t) { clearTimeout(t.timer); trips.delete(source); } });

  sb.callbacks.registerPreLogin('sb-characters:scene', (source, input) => {
    const id = (input as { id?: unknown })?.id;
    if (!world || !creator.scene.enabled || creator.scene.position || sb.getPlayer(source)) return false;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(id)) return false;
    leaveFor(source);
    return world.floo(source, id);
  }, { perSecond: 1 });

  // /sbcheck (typed in chat, caught by the client): what's holding their controls, in plain words.
  sb.callbacks.registerPreLogin('sb-characters:check', (source, input) => {
    const st = (input ?? {}) as Record<string, any>;
    const lock = (name: string, v: any) => {
      if (!v || typeof v !== 'object') return `${name}: ${String(v).slice(0, 60)}`;
      const holders = Array.isArray(v.holders) ? v.holders.slice(0, 5).map((h: unknown) => String(h).slice(0, 30)) : [];
      return `${name}: ${v.enabled === false ? 'held off' : 'allowed'}${v.locked ? ', game lock ON' : ''}${holders.length ? ` (by ${holders.join(', ')})` : ''}`;
    };
    say(source, [lock('Jump', st.jump), lock('Sprint', st.sprint), lock('Dodge', st.dodge)].join(' | '));
    say(source, `Controls locked: ${st.controlsLocked === true ? 'yes' : 'no'} | In air: ${st.inAir === true ? 'yes' : 'no'} | Creator open: ${st.creator?.active ? `yes (${String(st.creator.holder).slice(0, 20)})` : 'no'} | Script camera: ${st.camera === true ? 'yes' : 'no'}`);
    // Who has the mouse and keyboard, view by view (sb-core's focus manager).
    const focus = cleanFocusReport(st.focus);
    if (focus) for (const line of describeFocus(focus)) say(source, line);
    else say(source, `Input: no report from the focus manager (${String(st.focus).slice(0, 60)})`);
    return true;
  }, { perSecond: 1 });

  const clientScene = () => (creator.scene.enabled && world ? creator.scene : null);

  /** Sends the list to the client, which opens the character screen. */
  const showSelect = async (source: number): Promise<CharacterSummary[]> => {
    const characters = await roster(source, true);
    sb.push(source, 'characters', { characters, max: sb.characters.max, options: sb.characters.options(), creator: { camera: creator.camera, scene: clientScene(), cover: spawns.loadingScreen() } });
    toScene(source);
    return characters;
  };

  sb.on('account:connected', (source) => { showSelect(source).catch((e) => log.error('could not send characters', e)); });

  // A restart with people online: anyone without a character gets the screen again.
  for (const source of sb.getConnected()) {
    if (!sb.getPlayer(source)) showSelect(source).catch(() => {});
  }

  /* ---- what the screen calls ---- */

  sb.callbacks.registerPreLogin('sb-characters:list', (source) => showSelect(source));
  sb.callbacks.registerPreLogin('sb-characters:create', async (source, input) => {
    const r = await sb.characters.create(source, input as never);
    if (r.ok) { forgetRoster(source); await showSelect(source); }
    return r;
  }, { perSecond: 1 });
  // An NPC look tried on in the creator. sb-core only takes the ones the owner opened to everyone.
  sb.callbacks.registerPreLogin('sb-characters:npcPreview', (source, input) => sb.npcLooks.preview(source, typeof input === 'string' ? input.slice(0, 64) : ''), { perSecond: 4 });
  // The wake-up choices for one character, asked for when they hit play.
  sb.callbacks.registerPreLogin('sb-characters:spawns', (source, input) => spawns.choices(source, citizenId(input)), { perSecond: 2 });
  // Input: the citizen id, or { citizenId, spawn: { id, flooId? } } once they've picked where to wake up.
  sb.callbacks.registerPreLogin('sb-characters:select', async (source, input) => {
    const pick = input && typeof input === 'object' ? input as { citizenId?: unknown; spawn?: unknown } : { citizenId: input };
    const id = citizenId(pick.citizenId);
    if (!(await spawns.choose(source, id, pick.spawn))) return { ok: false, reason: t(source, 'characters.spawn.gone') };
    const r = await sb.characters.select(source, id);
    if (!r.ok) spawns.forget(source);
    forgetRoster(source);
    return r;
  }, { perSecond: 1 });
  sb.callbacks.registerPreLogin('sb-characters:delete', async (source, input) => {
    const ok = await sb.characters.remove(source, citizenId(input));
    forgetRoster(source);
    if (ok) await showSelect(source);
    return ok;
  }, { perSecond: 1 });

  /* ---- the same through chat ---- */

  const t = (source: number, key: string, vars?: Record<string, string | number>) => sb.i18n.t(source, key, vars);
  const house = (source: number, h: string) => t(source, `characters.house.${h}`);

  sb.commands.register('characters', { help: 'characters.help.characters', preLogin: true }, async (_p, _a, source) => {
    const list = await showSelect(source);
    if (!list.length) return say(source, t(source, 'characters.chat.none'));
    for (const c of list) {
      say(source, `[${c.slot}] ${c.name}: ${c.stage === 'student'
        ? t(source, 'characters.chat.student', { house: house(source, c.house), year: c.year })
        : t(source, 'characters.chat.graduate', { job: c.job })}`);
    }
    say(source, t(source, 'characters.chat.playHint'));
  });

  sb.commands.register('newchar', { help: 'characters.help.newchar', preLogin: true }, async (_p, args, source) => {
    const [firstName, lastName, ...rest] = args;
    if (!firstName || !lastName) return say(source, t(source, 'characters.chat.newcharUsage'));
    const house = (['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'] as const).find((h) => rest.some((r) => r.toLowerCase() === h.toLowerCase()));
    const r = await sb.characters.create(source, {
      firstName, lastName,
      gender: rest.includes('female') ? 'female' : 'male',
      matureStudent: rest.includes('mature'),
      ...(house ? { house } : {}),
    });
    forgetRoster(source);
    say(source, r.ok ? t(source, 'characters.chat.created', { name: `${firstName} ${lastName}` }) : r.reason);
  });

  sb.commands.register('play', { help: 'characters.help.play', preLogin: true }, async (_p, args, source) => {
    const pick = (await roster(source)).find((c) => String(c.slot) === args[0] || c.citizenId === args[0]);
    if (!pick) return say(source, t(source, 'characters.chat.noSlotSee'));
    // /play 1 common_room: wake up somewhere else than where they left off.
    if (args[1]) {
      const { options: list } = await spawns.choices(source, pick.citizenId);
      const want = args[1].toLowerCase();
      const where = list.find((o) => o.id === want && !o.floo);
      if (!where) return say(source, t(source, 'characters.chat.spawnHelp', { list: list.filter((o) => !o.floo).map((o) => o.id).join(', ') || '-' }));
      await spawns.choose(source, pick.citizenId, { id: where.id });
    }
    const r = await sb.characters.select(source, pick.citizenId);
    forgetRoster(source);
    if (!r.ok) spawns.forget(source);
    if (!r.ok) return say(source, r.reason);
    const d = sb.getPlayer(source)!.data;
    if (d.stage === 'student') {
      say(source, d.school.house === 'Unaffiliated'
        ? t(source, 'characters.chat.welcomeNew', { name: d.charinfo.firstName })
        : t(source, 'characters.chat.welcomeStudent', { name: d.charinfo.firstName, house: house(source, d.school.house), year: d.school.year }));
    } else {
      say(source, t(source, 'characters.chat.welcomeBack', { name: d.charinfo.firstName }));
    }
  });

  sb.commands.register('deletechar', { help: 'characters.help.deletechar', preLogin: true }, async (_p, args, source) => {
    if (args[1] !== 'confirm') return say(source, t(source, 'characters.chat.deleteConfirm'));
    const pick = (await sb.characters.list(source)).find((c) => String(c.slot) === args[0]);
    if (!pick) return say(source, t(source, 'characters.chat.noSlot'));
    const ok = await sb.characters.remove(source, pick.citizenId);
    forgetRoster(source);
    say(source, ok ? t(source, 'characters.chat.deleted', { name: pick.name }) : t(source, 'characters.chat.deleteFailed'));
  });

  sb.commands.register('creatorspot', { help: 'characters.cmd.creatorspot', permission: 'admin.creator' }, (_p, _a, source) => {
    const here = world?.where(source);
    if (!here) return say(source, "Can't read your position right now.");
    creator.scene = { ...creator.scene, enabled: true, position: { x: Math.round(here.x), y: Math.round(here.y), z: Math.round(here.z) }, yaw: Math.round(here.yaw) };
    if (options.resourceDir) {
      try {
        const file = path.join(options.resourceDir, 'config', 'creator.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(creator, null, 2) + '\n');
      } catch (e) { log.error('could not save config/creator.json', e); }
    }
    say(source, `Character screens now open here (${creator.scene.position!.x}, ${creator.scene.position!.y}, ${creator.scene.position!.z}), facing ${creator.scene.yaw}. Saved to config/creator.json.`);
  });

  sb.commands.register('logout', { help: 'characters.help.logout' }, async (_p, _a, source) => {
    spawns.remember(source);
    forgetRoster(source);
    await sb.characters.logout(source);
    await showSelect(source);
  });

  return { spawns };
}

function loadConfigValue(value: unknown): CreatorConfig {
  const r = creatorSchema.safeParse(value);
  if (!r.success) throw new Error(`creator config is invalid: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ')}`);
  return r.data;
}
