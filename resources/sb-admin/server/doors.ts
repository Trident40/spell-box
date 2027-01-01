import type { SpellBoxServerApi } from '@spellbox/sdk';
import type { Actor } from './actions.js';

/*
 * The game's own doors. A player joins without a story save, so every door the story would have
 * opened comes up locked for everyone. Staff stand at one, list what's near (/doors) and hold it
 * unlocked or locked for the whole server (/door). What they choose is kept in the database and
 * put back at every start.
 *
 * Two kinds: physical doors (the server holds them, by the door's persistent id) and the game's
 * "logic locks" (a named lock behind a whole area; each client is told when it signs in).
 */

/** A door as the staff member's own game lists it. Everything in it is a claim: it is only shown back to them. */
export interface NearDoor {
  name: string;
  /** Persistent id `<name>:<guid>`. */
  id: string;
  /** Metres. */
  dist: number;
  locked: boolean;
  level: 1 | 2 | 3 | 'key' | null;
}

export interface HeldDoor {
  selector: string;
  kind: 'door' | 'lock';
  name: string;
  unlocked: boolean;
  by: string;
  at: string;
}

/** What doors.ts needs from ArcaneMP. Missing (an older server) means the commands answer "can't". */
export interface DoorWorld {
  /** Hold a door locked or unlocked for everyone; null lets go of it. False when the game refused. */
  set(selector: string, locked: boolean | null): boolean;
  /** Whether anything (this or another resource) already holds this door's lock. */
  held(selector: string): boolean;
}

export interface DoorsOptions {
  world?: DoorWorld;
  clock: () => number;
  actor(source: number): Actor;
  record(actor: Actor, code: string, target: string | null, detail: string): void;
  say(source: number, text: string): void;
  log(line: string): void;
}

const RADIUS = { min: 2, fallback: 15, max: 60 };
// Ids are the game's own text (`<name>:<guid>`): anything printable, no markup.
const SELECTOR = /^[^\u0000-\u001f<>"'`]{1,190}$/;
const LOCK_ID = /^[\w.\-]{1,120}$/;
const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/** Reads what a client says is near it: bounded, typed, nearest first. */
export function readNearDoors(input: unknown): NearDoor[] {
  if (!Array.isArray(input)) return [];
  const out: NearDoor[] = [];
  for (const d of input.slice(0, 40)) {
    if (!d || typeof d !== 'object') continue;
    const r = d as Record<string, unknown>;
    const id = clean(r.id, 190);
    if (!id || !SELECTOR.test(id)) continue;
    const level = r.level === 1 || r.level === 2 || r.level === 3 || r.level === 'key' ? r.level : null;
    const dist = Number(r.dist);
    out.push({ name: clean(r.name, 80) || id, id, dist: Number.isFinite(dist) ? Math.max(0, Math.round(dist * 10) / 10) : 0, locked: r.locked === true, level });
  }
  return out.sort((a, b) => a.dist - b.dist).slice(0, 15);
}

export async function createDoors(sb: SpellBoxServerApi, options: DoorsOptions) {
  const { world, clock } = options;
  const db = sb.database.db;
  const held = new Map<string, HeldDoor>();
  /** The last list each staff member was shown, so "/door unlock 2" means the second line of it. */
  const lists = new Map<number, NearDoor[]>();
  const t = (source: number, key: string, vars?: Record<string, string | number>) => sb.i18n.t(source, key, vars);

  for (const r of await db.selectFrom('sb_admin_doors').selectAll().execute() as Record<string, any>[]) {
    held.set(r.selector, { selector: r.selector, kind: r.kind === 'lock' ? 'lock' : 'door', name: r.name, unlocked: !!Number(r.unlocked), by: r.by_name, at: r.at });
  }

  const locks = () => [...held.values()].filter((h) => h.kind === 'lock').map((h) => ({ id: h.selector, unlocked: h.unlocked }));
  const tellLocks = (source: number) => { const list = locks(); if (list.length) sb.push(source, 'sb-admin:locks', { locks: list }); };

  // Put back what staff chose before the restart.
  let applied = 0;
  for (const h of held.values()) if (h.kind === 'door' && world?.set(h.selector, !h.unlocked)) applied++;
  for (const s of sb.getConnected()) tellLocks(s);
  sb.on('account:connected', (source: number) => tellLocks(source));
  sb.on('account:disconnected', (source: number) => { lists.delete(source); });
  if (held.size) options.log(`holding ${applied} door(s) and ${locks().length} area lock(s) the way staff set them`);

  async function save(h: HeldDoor) {
    held.set(h.selector, h);
    await db.deleteFrom('sb_admin_doors').where('selector', '=', h.selector).execute();
    await db.insertInto('sb_admin_doors').values({ selector: h.selector, kind: h.kind, name: h.name, unlocked: h.unlocked ? 1 : 0, by_name: h.by, at: h.at }).execute();
  }
  async function forget(selector: string) {
    held.delete(selector);
    await db.deleteFrom('sb_admin_doors').where('selector', '=', selector).execute();
  }

  const state = (source: number, d: NearDoor) => {
    const ours = held.get(d.id);
    const base = !d.locked ? t(source, 'admin.door.open')
      : d.level === 'key' ? t(source, 'admin.door.lockedKey')
      : d.level ? t(source, 'admin.door.lockedLevel', { level: d.level })
      : t(source, 'admin.door.locked');
    return ours ? `${base} ${t(source, ours.unlocked ? 'admin.door.heldOpen' : 'admin.door.heldShut', { by: ours.by })}` : base;
  };

  /** The client answered /doors with what is near its player. */
  function near(source: number, input: unknown): boolean {
    const doors = readNearDoors((input as { doors?: unknown })?.doors);
    lists.set(source, doors);
    if (!doors.length) { options.say(source, t(source, 'admin.door.none')); return true; }
    options.say(source, [t(source, 'admin.door.head'), ...doors.map((d, i) => t(source, 'admin.door.line', { n: i + 1, name: d.name, dist: d.dist, state: state(source, d) }))].join('\n'));
    return true;
  }

  /** /doors [metres] */
  function list(source: number, args: string[]) {
    if (!world) return options.say(source, t(source, 'admin.e.doorsOff'));
    const asked = Number(args[0]);
    const metres = Number.isFinite(asked) && asked > 0 ? Math.min(RADIUS.max, Math.max(RADIUS.min, asked)) : RADIUS.fallback;
    sb.push(source, 'sb-admin:doors', { radius: Math.round(metres * 100) });
  }

  /** Which door "2" or a pasted id means for this staff member. */
  function pick(source: number, arg: string | undefined): { selector: string; name: string } | null {
    const raw = clean(arg, 190);
    if (!raw) return null;
    if (/^\d{1,2}$/.test(raw)) {
      const d = lists.get(source)?.[Number(raw) - 1];
      return d ? { selector: d.id, name: d.name } : null;
    }
    if (raw.includes(':') && SELECTOR.test(raw)) return { selector: raw, name: held.get(raw)?.name ?? raw.split(':')[0]! };
    return null;
  }

  /** /door unlock|lock|reset <number> | held | area <lock id> open|shut|reset */
  async function door(source: number, args: string[]) {
    const sub = (args[0] ?? '').toLowerCase();
    const actor = options.actor(source);
    const stamp = () => new Date(clock()).toISOString();

    if (sub === 'held') {
      const all = [...held.values()];
      if (!all.length) return options.say(source, t(source, 'admin.door.heldNone'));
      return options.say(source, all.map((h) => t(source, h.kind === 'lock' ? 'admin.door.heldArea' : 'admin.door.heldLine', {
        name: h.name, selector: h.selector, state: t(source, h.unlocked ? 'admin.door.open' : 'admin.door.locked'), by: h.by,
      })).join('\n'));
    }

    if (sub === 'area') {
      const id = clean(args[1], 120);
      const what = (args[2] ?? '').toLowerCase();
      if (!LOCK_ID.test(id) || !['open', 'shut', 'reset'].includes(what)) return options.say(source, t(source, 'admin.e.doorUsage'));
      if (what === 'reset') {
        if (held.get(id)?.kind !== 'lock') return options.say(source, t(source, 'admin.e.doorNotHeld'));
        await forget(id);
        options.record(actor, 'areaReset', id, '');
        return options.say(source, t(source, 'admin.door.areaReset', { id }));
      }
      const unlocked = what === 'open';
      await save({ selector: id, kind: 'lock', name: id, unlocked, by: actor.name, at: stamp() });
      for (const s of sb.getConnected()) sb.push(s, 'sb-admin:locks', { locks: [{ id, unlocked }] });
      options.record(actor, unlocked ? 'areaOpened' : 'areaShut', id, '');
      return options.say(source, t(source, unlocked ? 'admin.door.areaOpened' : 'admin.door.areaShut', { id }));
    }

    if (!['unlock', 'lock', 'reset'].includes(sub)) return options.say(source, t(source, 'admin.e.doorUsage'));
    if (!world) return options.say(source, t(source, 'admin.e.doorsOff'));
    const target = pick(source, args[1]);
    if (!target) return options.say(source, t(source, 'admin.e.doorPick'));
    const ours = held.get(target.selector);

    if (sub === 'reset') {
      if (!ours || ours.kind !== 'door') return options.say(source, t(source, 'admin.e.doorNotHeld'));
      world.set(target.selector, null);
      await forget(target.selector);
      options.record(actor, 'doorReset', target.name, target.selector);
      return options.say(source, t(source, 'admin.door.reset', { name: target.name }));
    }

    // A home's front door (sb-housing) or another resource's: theirs to open, not ours.
    if (!ours && world.held(target.selector)) return options.say(source, t(source, 'admin.e.doorTaken'));
    const unlocked = sub === 'unlock';
    if (!world.set(target.selector, !unlocked)) return options.say(source, t(source, unlocked ? 'admin.e.doorCant' : 'admin.e.doorNoLock'));
    await save({ selector: target.selector, kind: 'door', name: target.name, unlocked, by: actor.name, at: stamp() });
    options.record(actor, unlocked ? 'doorUnlocked' : 'doorLocked', target.name, target.selector);
    options.say(source, t(source, unlocked ? 'admin.door.unlocked' : 'admin.door.lockedNow', { name: target.name }));
  }

  return { near, list, door, held: () => [...held.values()] };
}

export type Doors = Awaited<ReturnType<typeof createDoors>>;
