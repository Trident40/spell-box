import type { SpellBoxJobTasksApi, SpellBoxServerApi } from '@spellbox/sdk';
import type { Pen } from './store.js';

const job = 'creature_keeper';
const owner = 'sb-creatures';
const prefix = 'creatures_';

/** Jobs stores placed points separately from configured routes. Only reconcile our own namespace. */
export function rounds(sb: SpellBoxServerApi, tasks: () => SpellBoxJobTasksApi | undefined, pens: Map<string, Pen>, reach: number) {
  const log = sb.logger(owner);
  let registered = false;
  let stopped = false;
  let reported = false;
  const report = (message: string) => {
    if (!reported) log.info('Keeper rounds unavailable: ' + message);
    reported = true;
  };
  async function sync() {
    if (stopped) return;
    const api = tasks();
    if (!api) return;
    let route = api.routes()[job];
    if (!route && pens.size) {
      const result = api.register(job, {
        pools: { pens: [] },
        rounds: [{
          id: 'pencheck', label: sb.i18n.t('en', 'jobs.round.creature_keeper.pencheck'),
          action: sb.i18n.t('en', 'jobs.action.creature_keeper.pencheck'),
          icon: 'paw', pool: 'pens', stops: 1, bonus: '1g',
        }],
      }, owner);
      if (!result.ok) return report(result.reason);
      registered = true;
      route = api.routes()[job];
    }
    if (!route) return;
    const points = new Set((route.pools.pens ?? []).map(p => p.id));
    for (const id of points) {
      if (stopped) return;
      if (!/^creatures_[0-9a-f]{12}$/.test(id) || pens.has(id.slice(prefix.length))) continue;
      const result = await api.removePoint(job, 'pens', id);
      if (!result.ok) report(result.reason);
    }
    for (const p of pens.values()) {
      if (stopped) return;
      const id = prefix + p.id;
      if (points.has(id)) continue;
      const { x, y, z, area } = p;
      const result = await api.addPoint(job, 'pens', { id, label: p.species, x, y, z, area, radius: reach });
      if (!result.ok) report(result.reason);
    }
  }

  let pending = Promise.resolve();
  return {
    refresh() {
      pending = pending.then(sync).catch(e => report(String(e)));
      return pending;
    },
    jobsStopped() { registered = false; },
    stop() {
      stopped = true;
      try { if (registered) tasks()?.unregister(job); }
      catch (e) { report(String(e)); }
    },
  };
}
