import { randomBytes } from 'node:crypto';
import type { SpellBoxServerApi, SpellBoxPlayer, SpellBoxCreaturesApi, SpellBoxJobTasksApi,
  SpellBoxThirdEyeApi, SpellBoxLevelingApi } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { settings } from './config.js';
import { rounds } from './rounds.js';
import { createStore, snapshot, type Pen, type Position } from './store.js';

type Animal = { destroy(): void };
type Options = {
  resourceDir: string;
  available: boolean;
  now(): number;
  where(source: number): Position | null;
  species(): string[];
  spawn(pen: Pen, source: number): Animal;
  tasks?(): SpellBoxJobTasksApi | undefined;
  eye?(): SpellBoxThirdEyeApi | undefined;
  leveling?(): Pick<SpellBoxLevelingApi, 'addXp'> | undefined;
};
const resource = 'sb-creatures';
const actions = ['feed', 'groom', 'muck'] as const;
type Action = typeof actions[number];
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
  const pens = new Map((await store.list()).map(p => [p.id, p]));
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
  function tick() {
    if (stopped || !game.available || !pens.size) return;
    const visitors = sb.getPlayers().map(p => ({ source: p.source, pos: where(p.source) }));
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
    const { species, hunger, grooming } = snapshot(pen, game.now(), cfg);
    p.notify(p.t('creatures.status', { species, hunger, grooming }));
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

  function zones() {
    try {
      const eye = game.eye?.();
      if (!eye) return;
      eye.removeResource(resource);
      for (const pen of pens.values()) {
        const { x, y, z, area, id } = pen;
        eye.addSphereZone({ center: { x, y, z }, radius: cfg.reach, areaId: area },
          actions.map((action, order) => ({
            name: action, label: 'creatures.' + action, icon: action === 'muck' ? 'broom' : 'paw', order,
            distance: cfg.reach, canInteract: ({ player }) => near(player, pen),
            onSelect: ({ player }) => care(player, id, action),
          })), { resource, id: 'pen:' + id });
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
    const pen = [...pens.values()].filter(q => distance(q, pos) <= cfg.reach)
      .sort((a, b) => distance(a, pos) - distance(b, pos))[0];
    if (!pen) return p.notify(p.t('creatures.far'));
    if (!args.length) return status(p, pen);
    const action = actions.find(a => a === args[0]);
    if (!action) return p.notify(p.t('creatures.help'));
    await care(p, pen.id, action);
  });
  sb.commands.register('creatureplace', { permission: 'admin.creatures', help: 'creatures.staff' }, async (_, args, source) => {
    const say = (key: string, vars = {}) => sb.sendChat(source, sb.i18n.t(source, 'creatures.' + key, vars));
    const [command, value] = args;
    if (command === 'list') {
      if (!pens.size) return say('empty');
      for (const { id, species, area, x, y, z } of pens.values())
        say('entry', { id, species, area, x: Math.round(x), y: Math.round(y), z: Math.round(z) });
      return;
    }
    if (command === 'remove' && value) {
      if (!pens.has(value)) return say('missing');
      if (busy.has(value)) return say('busy');
      busy.add(value);
      try {
        await store.remove(value);
        pens.delete(value);
        dismiss(value);
      } finally { busy.delete(value); }
      say('removed', { id: value });
    } else if (command === 'pen' && value) {
      if (!game.available) return say('version');
      const choices = game.species();
      const species = choices.find(s => s.toLowerCase() === value.toLowerCase());
      if (!species) return say('unknown', { species: choices.join(', ') });
      const pos = where(source);
      if (!pos) return say('location');
      const id = randomBytes(6).toString('hex');
      const now = game.now();
      const pen = { ...pos, id, species, feed: now, groom: now, muck: null };
      await store.place(pen);
      pens.set(id, pen);
      say('placed', { id, species });
    } else return say('usage');
    await refresh();
  });

  const api: SpellBoxCreaturesApi = { pens: () => [...pens.values()].map(p => snapshot(p, game.now(), cfg)) };
  await refresh();
  const cancel = sb.every(2000, tick);
  // A neighbour may publish its exports or finish loading its saved points after resourceStart.
  const reconcile = sb.every(30000, () => {
    void jobs.refresh();
    try {
      const eye = game.eye?.();
      if (eye && eye.list().filter(z => z.resource === resource).length !== pens.size) zones();
    } catch (e) { log.error('Checking pen zones', e); }
  });
  return {
    api, tick, refresh, jobsStopped: jobs.jobsStopped,
    stop() {
      if (stopped) return;
      stopped = true;
      cancel();
      reconcile();
      for (const id of animals.keys()) dismiss(id);
      try { game.eye?.()?.removeResource(resource); } catch (e) { log.error('Removing pen zones', e); }
      jobs.stop();
    },
  };
}
