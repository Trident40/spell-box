import { randomBytes } from 'node:crypto';
import type { SpellBoxServerApi, SpellBoxPlayer, SpellBoxCreaturesApi, SpellBoxJobTasksApi,
  SpellBoxThirdEyeApi, SpellBoxLevelingApi, CreatureGameOutcome } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { levelFor, namedLevel, settings } from './config.js';
import { games } from './game.js';
import { rounds } from './rounds.js';
import { createStore, isWild, snapshot, type Pen, type Position, type Wild } from './store.js';

type Animal = { destroy(): void; react?(name: 'upset' | 'groom'): unknown };
/** A wild creature, as much of it as taming needs. */
export type WildAnimal = Animal & {
  /** Where it is right now, or null when the game can't say. */
  where(): { x: number; y: number; z: number } | null;
  /** Stand still (true) while somebody tries to tame it, or carry on (false). */
  hold(on: boolean): void;
  /** Tame now: walk with this player. False when it can't. */
  follow(source: number): boolean;
  /** Spooked: wild again and off. */
  flee(): void;
};
type Roamer = { animal?: WildAnimal; awayUntil: number; leaveAt?: number; busy: boolean;
  follower?: { citizenId: string; source: number; until: number } };
type Options = {
  resourceDir: string;
  available: boolean;
  now(): number;
  where(source: number): Position | null;
  species(): string[];
  spawn(pen: Pen, source: number): Animal;
  spawnWild?(wild: Wild, roam: number, source: number): WildAnimal;
  /** 0 to 1, for the order of the keys. Tests pass their own. */
  random?(): number;
  tasks?(): SpellBoxJobTasksApi | undefined;
  eye?(): SpellBoxThirdEyeApi | undefined;
  leveling?(): Pick<SpellBoxLevelingApi, 'addXp'> | undefined;
};
const resource = 'sb-creatures';
const actions = ['feed', 'groom', 'muck'] as const;
type Action = typeof actions[number];
/** How long a creature that bolted stays in sight before it is gone. */
const BOLT_MS = 6000;
const distance = (a: Position, b: Position | null) => b && a.area === b.area && a.world === b.world
  ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity;

export async function register(sb: SpellBoxServerApi, game: Options) {
  const log = sb.logger(resource);
  const cfg = settings(game.resourceDir, msg => log.info(msg));
  const feed = cfg.feedItem;
  if (!game.available) log.info('Live animals require ArcaneMP 1.20.0 or newer. Saved pens still support care and rounds.');
  sb.i18n.register(resource, locales);
  if (feed === 'creature_feed') sb.items.define(feed, { label: sb.i18n.t('en', 'core.item.creature_feed'), weight: 250,
    category: 'misc', stack: true, usable: false, consume: false });
  const store = await createStore(sb);
  const saved = await store.list();
  const started = game.now();
  const pens = new Map(saved.filter((p): p is Pen => !isWild(p)).map(p => [p.id, { ...p, calm: p.calm ?? started }]));
  const wilds = new Map(saved.filter(isWild).map(w => [w.id, w]));
  const roamers = new Map<string, Roamer>();
  const roamer = (id: string) => roamers.get(id) ?? roamers.set(id, { awayUntil: 0, busy: false }).get(id)!;
  const spooked = new Map<string, number>();
  const minigame = games(sb, cfg, game.now, game.random);
  const jobs = rounds(sb, () => game.tasks?.(), pens, cfg.reach);
  const animals = new Map<string, Animal>();
  const retryAfter = new Map<string, number>();
  const busy = new Set<string>();
  const working = new Set<string>();
  let stopped = false;

  function where(source: number) {
    try { return game.where(source); } catch { return null; }
  }
  function dismiss(id: string) {
    retryAfter.delete(id);
    const animal = animals.get(id);
    animals.delete(id);
    try { animal?.destroy(); } catch (e) { log.error('Removing creature', e); }
  }
  function dismissWild(id: string) {
    const r = roamers.get(id);
    if (!r) return;
    const animal = r.animal;
    r.animal = undefined;
    r.leaveAt = undefined;
    r.follower = undefined;
    try { animal?.destroy(); } catch (e) { log.error('Removing wild creature', e); }
  }
  function roam(visitors: { source: number; pos: Position | null }[]) {
    const now = game.now();
    for (const wild of wilds.values()) {
      const r = roamer(wild.id);
      if (r.busy) continue;
      if (r.follower) {
        const { citizenId, source, until } = r.follower;
        const tamer = sb.getPlayer(source);
        if (now < until && tamer?.citizenId === citizenId) continue;
        if (tamer?.citizenId === citizenId) tamer.notify(tamer.t('creatures.home', { species: wild.species }));
        dismissWild(wild.id);
        r.awayUntil = now + cfg.wild.respawnMinutes * 60000;
        continue;
      }
      if (r.leaveAt !== undefined) {
        if (now >= r.leaveAt) dismissWild(wild.id);
        continue;
      }
      const owner = visitors.find(v => distance(wild, v.pos) <= cfg.spawnRadius);
      if (!owner) dismissWild(wild.id);
      else if (!r.animal && now >= r.awayUntil && now >= (retryAfter.get(wild.id) ?? 0)
        && [...roamers.values()].filter(o => o.animal).length < cfg.wild.maxAlive) {
        try {
          r.animal = game.spawnWild!(wild, cfg.wild.roam, owner.source);
          retryAfter.delete(wild.id);
        } catch (e) {
          retryAfter.set(wild.id, now + 60000);
          log.error('Spawning wild ' + wild.species, e);
        }
      }
    }
  }
  function tick() {
    if (stopped || !game.available || !(pens.size || wilds.size)) return;
    const visitors = sb.getPlayers().map(p => ({ source: p.source, pos: where(p.source) }));
    if (game.spawnWild) roam(visitors);
    for (const pen of pens.values()) {
      const owner = visitors.find(v => distance(pen, v.pos) <= cfg.spawnRadius);
      if (!owner) dismiss(pen.id);
      else if (!animals.has(pen.id) && game.now() >= (retryAfter.get(pen.id) ?? 0)) {
        try {
          animals.set(pen.id, game.spawn(pen, owner.source));
          retryAfter.delete(pen.id);
        } catch (e) {
          retryAfter.set(pen.id, game.now() + 60000);
          log.error('Spawning ' + pen.species, e);
        }
      }
    }
  }

  function status(p: SpellBoxPlayer, pen: Pen) {
    const { species, hunger, grooming, calm } = snapshot(pen, game.now(), cfg);
    p.notify(p.t('creatures.status', { species, hunger, grooming, calm }));
  }
  function near(p: SpellBoxPlayer, pen: Pen) {
    return !stopped && pens.has(pen.id) && sb.getPlayer(p.source)?.citizenId === p.citizenId
      && distance(pen, where(p.source)) <= cfg.reach;
  }
  async function care(p: SpellBoxPlayer, id: string, action: Action) {
    const pen = pens.get(id);
    const fail = (key: string) => { p.notify(p.t('creatures.' + key), 'error'); return false; };
    if (!pen || !near(p, pen)) return fail('far');
    if (busy.has(id) || working.has(p.citizenId)) return fail('busy');
    const last = pen[action];
    if (last !== null && game.now() - last < cfg.cooldownSeconds * 1000) return fail('wait');
    if (action === 'feed' && !p.items.count(feed)) return fail('need');
    busy.add(id);
    working.add(p.citizenId);
    try {
      const started = game.now();
      if (!await p.ui.progress(p.t('creatures.' + action), cfg.careSeconds * 1000)) return false;
      if (game.now() - started < cfg.careSeconds * 1000 || !near(p, pen)) return false;
      if (action === 'feed' && !p.items.remove(feed, 1)) return fail('need');
      const updated = { ...pen, [action]: game.now() };
      try { await store.save(updated); }
      catch (e) {
        if (action === 'feed' && !p.items.add(feed, 1)) log.error('Feed refund failed for ' + p.citizenId, e);
        log.error('Saving creature care', e);
        return fail('error');
      }
      pens.set(id, updated);
      if (!stopped && sb.getPlayer(p.source)?.citizenId === p.citizenId) {
        if (action === 'muck') p.notify(p.t('creatures.done'), 'success');
        else status(p, updated);
        try { if (cfg.xp.amount) game.leveling?.()?.addXp(p, cfg.xp.amount, p.t('creatures.' + action), { source: 'sb-creatures:care', hourlyCap: cfg.xp.hourlyCap }); }
        catch (e) { log.error('Granting care XP', e); }
      }
      return true;
    } finally { busy.delete(id); working.delete(p.citizenId); }
  }

  const here = (p: SpellBoxPlayer) => !stopped && sb.getPlayer(p.source)?.citizenId === p.citizenId;
  const xp = (p: SpellBoxPlayer, amount: number, key: string, source: string) => {
    try { if (amount) game.leveling?.()?.addXp(p, amount, p.t(key), { source, hourlyCap: cfg.xp.hourlyCap }); }
    catch (e) { log.error('Granting creature XP', e); }
  };
  /** The key game, or the plain bar when an owner has switched the game off. */
  async function challenge(p: SpellBoxPlayer, species: string, title: string, level?: string): Promise<CreatureGameOutcome> {
    if (!minigame.enabled) {
      const began = game.now();
      const filled = await p.ui.progress(title, cfg.careSeconds * 1000);
      return filled && game.now() - began >= cfg.careSeconds * 1000 ? 'won' : 'cancelled';
    }
    return minigame.play(p, namedLevel(cfg, level) ?? levelFor(cfg, species), { title, species });
  }

  async function calm(p: SpellBoxPlayer, id: string) {
    const pen = pens.get(id);
    const fail = (key: string) => { p.notify(p.t('creatures.' + key), 'error'); return false; };
    if (!pen || !near(p, pen)) return fail('far');
    if (busy.has(id) || working.has(p.citizenId)) return fail('busy');
    if (game.now() < (spooked.get(id) ?? 0)) return fail('spooked');
    if (game.now() - (pen.calm ?? 0) < cfg.cooldownSeconds * 1000) return fail('settled');
    busy.add(id);
    working.add(p.citizenId);
    try {
      const outcome = await challenge(p, pen.species, p.t('creatures.calm'));
      const current = pens.get(id);
      // Walked off (or was moved) while the game was up: nothing happened, either way.
      if (outcome === 'cancelled' || !current || !near(p, current)) return false;
      if (outcome === 'lost') {
        spooked.set(id, game.now() + Math.max(30, cfg.cooldownSeconds) * 1000);
        try { animals.get(id)?.react?.('upset'); } catch (e) { log.error('Creature reaction', e); }
        return fail('restless');
      }
      const updated = { ...current, calm: game.now() };
      try { await store.save(updated); }
      catch (e) { log.error('Saving creature care', e); return fail('error'); }
      pens.set(id, updated);
      try { animals.get(id)?.react?.('groom'); } catch (e) { log.error('Creature reaction', e); }
      if (here(p)) {
        p.notify(p.t('creatures.calmed', { species: updated.species }), 'success');
        xp(p, cfg.calm.xp, 'creatures.calm', 'sb-creatures:calm');
        sb.emit('creatures:calmed', p, { id, species: updated.species });
      }
      return true;
    } finally { busy.delete(id); working.delete(p.citizenId); }
  }

  /** Where a wild creature is: the animal itself when the game says, its ground otherwise. */
  function spot(wild: Wild): Position {
    let at: { x: number; y: number; z: number } | null = null;
    try { at = roamers.get(wild.id)?.animal?.where() ?? null; } catch { /* gone this instant */ }
    return at ? { ...wild, x: at.x, y: at.y, z: at.z } : wild;
  }
  const tameable = (wild: Wild) => {
    const r = roamers.get(wild.id);
    return !!r?.animal && !r.follower && r.leaveAt === undefined;
  };
  const nearWild = (p: SpellBoxPlayer, wild: Wild) => here(p) && wilds.has(wild.id) && tameable(wild)
    && distance(spot(wild), where(p.source)) <= cfg.wild.reach;
  const following = (p: SpellBoxPlayer) => [...roamers.values()].some(r => r.follower?.citizenId === p.citizenId);

  async function tame(p: SpellBoxPlayer, id: string) {
    const wild = wilds.get(id);
    const fail = (key: string) => { p.notify(p.t('creatures.' + key), 'error'); return false; };
    if (!wild || !nearWild(p, wild)) return fail('nowild');
    const r = roamer(id);
    const animal = r.animal!;
    if (r.busy || busy.has(id) || working.has(p.citizenId)) return fail('busy');
    if (following(p)) return fail('already');
    r.busy = true;
    working.add(p.citizenId);
    const quiet = (what: string, fn: () => unknown) => { try { return fn(); } catch (e) { log.error(what, e); return undefined; } };
    let held = false;
    const release = () => {
      if (!held) return;
      held = false;
      if (r.animal === animal) quiet('Releasing a wild creature', () => animal.hold(false));
    };
    try {
      held = true;
      quiet('Holding a wild creature', () => animal.hold(true));
      const outcome = await challenge(p, wild.species, p.t('creatures.tame'));
      if (stopped || r.animal !== animal || !wilds.has(id)) return false;
      release();
      // Gone, or no longer beside it (it was held, so it didn't move: they did): nothing happened.
      if (outcome === 'cancelled' || !here(p) || distance(spot(wild), where(p.source)) > cfg.wild.reach) return false;
      const now = game.now();
      if (outcome === 'lost') {
        quiet('Creature bolting', () => animal.flee());
        r.leaveAt = now + BOLT_MS;
        r.awayUntil = now + cfg.wild.respawnMinutes * 60000;
        return fail('bolted');
      }
      const minutes = cfg.wild.followMinutes;
      if (minutes > 0 && quiet('Creature following', () => animal.follow(p.source)) === true) {
        r.follower = { citizenId: p.citizenId, source: p.source, until: now + minutes * 60000 };
        p.notify(p.t('creatures.tamed', { species: wild.species, minutes }), 'success');
      } else {
        // No walk together on this server: it stays a moment, friendly, then wanders off home.
        quiet('Creature reaction', () => animal.react?.('groom'));
        r.leaveAt = now + 30000;
        r.awayUntil = now + cfg.wild.respawnMinutes * 60000;
        p.notify(p.t('creatures.trusts', { species: wild.species }), 'success');
      }
      const count = (Number(p.metadata.get('creaturesTamed')) || 0) + 1;
      p.metadata.set('creaturesTamed', count);
      xp(p, cfg.wild.xp, 'creatures.tame', 'sb-creatures:tame');
      sb.emit('creatures:tamed', p, { id, species: wild.species, count });
      return true;
    } finally { release(); r.busy = false; working.delete(p.citizenId); }
  }

  function zones() {
    try {
      const eye = game.eye?.();
      if (!eye) return;
      eye.removeResource(resource);
      for (const pen of pens.values()) {
        const { x, y, z, area, id } = pen;
        eye.addSphereZone({ center: { x, y, z }, radius: cfg.reach, areaId: area },
          [...actions.map((action, order) => ({
            name: action, label: 'creatures.' + action, icon: action === 'muck' ? 'broom' : 'paw', order,
            distance: cfg.reach, canInteract: ({ player }: { player: SpellBoxPlayer }) => near(player, pen),
            onSelect: ({ player }: { player: SpellBoxPlayer }) => care(player, id, action),
          })), {
            name: 'calm', label: 'creatures.calm', icon: 'paw', order: actions.length,
            distance: cfg.reach, canInteract: ({ player }: { player: SpellBoxPlayer }) => near(player, pen),
            onSelect: ({ player }: { player: SpellBoxPlayer }) => calm(player, id),
          }], { resource, id: 'pen:' + id });
      }
      // A wild creature wanders, so its zone covers the whole ground and the option checks the animal.
      for (const wild of wilds.values()) {
        const { x, y, z, area, id } = wild;
        const radius = cfg.wild.roam + cfg.wild.reach;
        eye.addSphereZone({ center: { x, y, z }, radius, areaId: area }, {
          name: 'tame', label: 'creatures.tame', icon: 'paw', order: 0,
          distance: radius, canInteract: ({ player }) => nearWild(player, wild),
          onSelect: ({ player }) => tame(player, id),
        }, { resource, id: 'wild:' + id });
      }
    } catch (e) { log.error('Registering pen zones', e); }
  }
  function refresh() {
    if (stopped) return;
    tick();
    zones();
    return jobs.refresh();
  }

  sb.commands.register('creature', { help: 'creatures.help' }, async (p, args) => {
    if (!p) return;
    const pos = where(p.source);
    if (args[0] === 'tame') {
      const wild = [...wilds.values()].filter(w => nearWild(p, w))
        .sort((a, b) => distance(spot(a), pos) - distance(spot(b), pos))[0];
      if (!wild) return p.notify(p.t('creatures.nowild'));
      await tame(p, wild.id);
      return;
    }
    const pen = [...pens.values()].filter(q => distance(q, pos) <= cfg.reach)
      .sort((a, b) => distance(a, pos) - distance(b, pos))[0];
    if (!pen) return p.notify(p.t('creatures.far'));
    if (!args.length) return status(p, pen);
    if (args[0] === 'calm') { await calm(p, pen.id); return; }
    const action = actions.find(a => a === args[0]);
    if (!action) return p.notify(p.t('creatures.help'));
    await care(p, pen.id, action);
  });
  sb.commands.register('creatureplace', { permission: 'admin.creatures', help: 'creatures.staff' }, async (_, args, source) => {
    const say = (key: string, vars = {}) => sb.sendChat(source, sb.i18n.t(source, 'creatures.' + key, vars));
    const [command, value] = args;
    if (command === 'list') {
      if (!pens.size && !wilds.size) return say('empty');
      for (const { id, species, area, x, y, z } of pens.values())
        say('entry', { id, species, area, x: Math.round(x), y: Math.round(y), z: Math.round(z) });
      for (const { id, species, area, x, y, z } of wilds.values())
        say('wildEntry', { id, species, area, x: Math.round(x), y: Math.round(y), z: Math.round(z) });
      return;
    }
    if (command === 'remove' && value) {
      if (!pens.has(value) && !wilds.has(value)) return say('missing');
      if (busy.has(value) || roamers.get(value)?.busy) return say('busy');
      busy.add(value);
      try {
        await store.remove(value);
        if (wilds.delete(value)) { dismissWild(value); roamers.delete(value); retryAfter.delete(value); }
        else { pens.delete(value); spooked.delete(value); dismiss(value); }
      } finally { busy.delete(value); }
      say('removed', { id: value });
    } else if (command === 'wild' && value) {
      if (!game.available || !game.spawnWild) return say('version');
      const choices = game.species();
      const species = choices.find(s => s.toLowerCase() === value.toLowerCase());
      if (!species) return say('unknown', { species: choices.join(', ') });
      const pos = where(source);
      if (!pos) return say('location');
      const id = randomBytes(6).toString('hex');
      const wild: Wild = { ...pos, id, species, kind: 'wild' };
      await store.place(wild);
      wilds.set(id, wild);
      say('wildPlaced', { id, species });
    } else if (command === 'pen' && value) {
      if (!game.available) return say('version');
      const choices = game.species();
      const species = choices.find(s => s.toLowerCase() === value.toLowerCase());
      if (!species) return say('unknown', { species: choices.join(', ') });
      const pos = where(source);
      if (!pos) return say('location');
      const id = randomBytes(6).toString('hex');
      const now = game.now();
      const pen = { ...pos, id, species, feed: now, groom: now, muck: null, calm: now };
      await store.place(pen);
      pens.set(id, pen);
      say('placed', { id, species });
    } else return say('usage');
    await refresh();
  });

  const api: SpellBoxCreaturesApi = {
    pens: () => [...pens.values()].map(p => snapshot(p, game.now(), cfg)),
    wilds: () => [...wilds.values()].map((w) => {
      const r = roamers.get(w.id);
      const state = r?.follower ? 'following' as const
        : r?.leaveAt !== undefined || game.now() < (r?.awayUntil ?? 0) ? 'away' as const : 'roaming' as const;
      return { ...w, state };
    }).map(({ kind: _kind, ...rest }) => rest),
    async play(player, options) {
      if (stopped || !player || typeof options?.title !== 'string') return 'cancelled';
      const p = sb.getPlayer(player.source);
      if (!p || p.citizenId !== player.citizenId || working.has(p.citizenId)) return 'cancelled';
      working.add(p.citizenId);
      try { return await challenge(p, String(options.species ?? ''), options.title.slice(0, 80), options.level); }
      finally { working.delete(p.citizenId); }
    },
  };
  await refresh();
  const cancel = sb.every(2000, tick);
  // A neighbour may publish its exports or finish loading its saved points after resourceStart.
  const reconcile = sb.every(30000, () => {
    void jobs.refresh();
    try {
      const eye = game.eye?.();
      if (eye && eye.list().filter(z => z.resource === resource).length !== pens.size + wilds.size) zones();
    } catch (e) { log.error('Checking pen zones', e); }
  });
  return {
    api, tick, refresh, jobsStopped: jobs.jobsStopped,
    stop() {
      if (stopped) return;
      stopped = true;
      cancel();
      reconcile();
      minigame.stop();
      for (const id of animals.keys()) dismiss(id);
      for (const id of roamers.keys()) dismissWild(id);
      try { game.eye?.()?.removeResource(resource); } catch (e) { log.error('Removing pen zones', e); }
      jobs.stop();
    },
  };
}
