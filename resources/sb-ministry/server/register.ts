import { randomUUID } from 'node:crypto';
import { formatCoins, getAuror, getThirdEye, onMenu, parseCoins, type Licence, type LicenceKind,
  type SpellBoxMinistryApi, type SpellBoxPlayer as Player, type SpellBoxServerApi } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { kinds, settings, type Config } from './config.js';
import { examine } from './exam.js';
import { createStore, type Store } from './store.js';

type Options = {
  resourceDir: string;
  where(source: number): { area: unknown; world: unknown; x: number; y: number; z: number } | null;
  now?: () => number;
  config?: Config;
  store?: Store;
};
type Session = { source: number; papers?: Licence[]; ready: Promise<void> };
const resource = 'sb-ministry';
const eyeId = resource + ':check';
const name = (p: Player) => p.data.charinfo.firstName + ' ' + p.data.charinfo.lastName;
const tr = (p: Player, k: string) => p.t('ministry.' + k);
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function register(sb: SpellBoxServerApi, options: Options) {
  const log = sb.logger(resource);
  const cfg = options.config ?? settings(options.resourceDir, msg => log.info(msg));
  const now = options.now ?? Date.now;
  const store = options.store ?? await createStore(sb);
  sb.i18n.register(resource, locales);
  if (!sb.jobs.get(cfg.job)) log.warn('Missing job ' + cfg.job + '. Check config/ministry.json before issuing licences.');
  const sessions = new Map<string, Session>();
  const busy = new Set<string>();
  let stopped = false;

  function load(p: Player) {
    const id = p.citizenId;
    const s: Session = { source: p.source, ready: Promise.resolve() };
    sessions.set(id, s);
    s.ready = store.load(id).then(rows => { s.papers = rows; })
      .catch(e => log.error('Loading licences for ' + id, e));
    return s.ready;
  }
  sb.on('player:loaded', p => { void load(p); });
  sb.on('player:unloaded', (id, source) => {
    if (sessions.get(id)?.source === source) sessions.delete(id);
  });
  await Promise.all(sb.getPlayers().map(load));
  function session(p: Player) {
    const s = sessions.get(p.citizenId);
    return !stopped && s?.source === p.source && sb.getPlayer(p.source)?.citizenId === p.citizenId ? s : undefined;
  }
  function guard(p: Player) {
    const s = session(p);
    return () => !!s && s === session(p);
  }
  function update(row: Licence) {
    const s = sessions.get(row.citizenId);
    if (!s) return;
    if (!s.papers) {
      // A reconnect may be loading the pre-commit snapshot. Read again after that load.
      const p = sb.getPlayerByCitizenId(row.citizenId);
      if (p) void load(p);
      return;
    }
    s.papers = [...s.papers.filter(r => r.kind !== row.kind), row];
  }
  const status = (r: Licence) => r.revokedAt !== null ? 'revoked' : r.expiresAt <= now() ? 'expired' : 'active';
  const paper = (p: Player, k: LicenceKind) => session(p)?.papers?.find(r => r.kind === k);
  const list = (p: Player) => (session(p)?.papers ?? []).map(r => ({ ...r }));
  function nearby(a: Player, b: Player) {
    if (a.citizenId === b.citizenId || !session(a) || !session(b)) return false;
    const x = options.where(a.source), y = options.where(b.source);
    return !!x && !!y && x.world === y.world && x.area === y.area &&
      Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z) <= cfg.reachCm;
  }
  function rank(p: Player, grade: number) {
    // Player data is a snapshot at the resource boundary. Re-read authority after every prompt.
    const job = sb.getPlayer(p.source)?.data.job, def = sb.jobs.get(cfg.job);
    if (!session(p) || !job || !def || job.name !== cfg.job || (cfg.requireDuty && !job.onDuty)) return false;
    return job.isBoss || job.grade === Math.max(...Object.keys(def.grades).map(Number)) || job.grade >= grade;
  }
  const clerk = (p: Player) => rank(p, cfg.issueGrade) || rank(p, cfg.revokeGrade);
  const unavailable = (p: Player) => p.notify(tr(p, 'unavailable'), 'warning');
  function officer(p: Player) {
    const live = sb.getPlayer(p.source);
    return !!session(p) && !!live?.data.job.onDuty && !!getAuror()?.can(live, 'records');
  }
  function rows(p: Player, who: Player, limited: boolean) {
    const items = list(who).map(r => ({
      label: tr(p, r.kind) + ' · ' + tr(p, status(r)),
      description: (limited ? '' : tr(p, 'issued') + ' ' + date(r.issuedAt) + ' · ') + tr(p, 'expires') + ' ' + date(r.expiresAt),
      value: r.kind,
    }));
    return items.length ? items : [{ label: tr(p, 'none'), value: 'back' }];
  }
  async function view(p: Player, who: Player, check: boolean) {
    const valid = guard(p), present = guard(who);
    await session(who)?.ready;
    if (!valid()) return;
    if (!present() || !session(who)?.papers || (check && (!officer(p) || !nearby(p, who)))) return unavailable(p);
    if (check) who.notify(who.t('ministry.checked', { name: name(p) }));
    await p.ui.menu(tr(p, 'papers'), rows(p, who, check), name(who));
  }
  async function prompt(p: Player, title: string, subtitle: string, action: string) {
    const until = now() + cfg.offerSeconds * 1000;
    const value = await p.ui.menu(title, [
      { label: tr(p, action), value: 'yes' }, { label: tr(p, 'cancel'), value: 'no' },
    ], subtitle);
    return value === 'yes' && now() < until;
  }
  async function exam(p: Player, q: Player, valid: () => boolean) {
    const last = await store.test(q.citizenId);
    if (!valid()) return false;
    if (last && last.passedUntil > now()) return last.passedUntil;
    if (last && last.lastAttempt + cfg.exam.cooldownSeconds * 1000 > now()) {
      q.notify(tr(q, 'wait'));
      return false;
    }
    if (!await prompt(q, tr(q, 'exam'), name(p), 'exam') || !valid()) return false;
    const score = await examine(q, valid);
    if (score === null || !valid()) return false;
    const passed = score >= cfg.exam.pass;
    const passedUntil = passed ? now() + cfg.exam.validMinutes * 60000 : 0;
    await store.score({ citizenId: q.citizenId, examinerId: p.citizenId, lastAttempt: now(), passedUntil });
    sb.emit('ministry:exam', q.citizenId, passed);
    if (!valid()) return false;
    for (const player of [p, q]) player.notify(player.t(passed ? 'ministry.passed' : 'ministry.failed', { score, total: 3 }));
    return passedUntil;
  }
  async function issue(p: Player, q: Player, kind: LicenceKind, valid: () => boolean) {
    const t = cfg.types[kind];
    const until = kind === 'apparition' ? await exam(p, q, valid) : Infinity;
    if (!until || !valid()) return;
    const fee = parseCoins(t.fee)!;
    const terms = [name(p), formatCoins(fee, 'short', q.language()), t.days + ' ' + tr(q, 'days')].join(' · ');
    if (!await prompt(q, tr(q, kind), terms, 'accept') || !valid() || now() >= until) {
      if (session(p)) p.notify(tr(p, 'cancelled'));
      return;
    }
    const issuedAt = now();
    const row: Licence = { id: randomUUID(), citizenId: q.citizenId, issuerId: p.citizenId, kind,
      issuedAt, expiresAt: issuedAt + t.days * 86400000, revokedAt: null };
    const ref = 'Ministry ' + kind + ' ' + row.id;
    if (fee && !q.money.remove(cfg.account, fee, ref)) {
      q.notify(tr(q, 'funds'), 'error');
      return;
    }
    try { await store.issue(row, fee); }
    catch (error) {
      if (fee) {
        const holder = sb.getPlayerByCitizenId(row.citizenId);
        const reason = 'Refund ' + ref;
        const restored = holder ? holder.money.add(cfg.account, fee, reason) :
          await sb.money.addOffline(row.citizenId, cfg.account, fee, reason);
        if (!restored) log.error('Refund failed for ' + row.citizenId + ': ' + reason, error);
        else log.warn(reason);
      }
      throw error;
    }
    update(row);
    const holder = sb.getPlayerByCitizenId(row.citizenId);
    if (holder) {
      holder.notify(holder.t('ministry.received', { licence: tr(holder, kind) }), 'success');
      sb.emit('ministry:issued', holder, { ...row });
    }
    if (session(p)) p.notify(p.t('ministry.granted', { licence: tr(p, kind), name: name(q) }), 'success');
  }
  async function office(p: Player): Promise<void> {
    const valid = guard(p);
    if (!clerk(p)) return unavailable(p);
    const nearbyPlayers = sb.getPlayers().filter(q => nearby(p, q)).map(q => ({ q, present: guard(q) }));
    if (!nearbyPlayers.length) return unavailable(p);
    const id = await p.ui.menu(tr(p, 'office'), nearbyPlayers.map(({ q }) => ({ label: name(q), value: q.citizenId, description: q.citizenId })));
    const picked = nearbyPlayers.find(x => x.q.citizenId === id);
    if (!picked || !valid()) return;
    const { q, present } = picked;
    await session(q)?.ready;
    const together = () => valid() && present() && !!session(q)?.papers && nearby(p, q);
    if (!together() || !clerk(p)) return;
    const choices = kinds.map(kind => {
      const r = paper(q, kind);
      const active = r && status(r) === 'active';
      const op = active ? 'revoke' : 'issue';
      const allowed = active ? rank(p, cfg.revokeGrade) : rank(p, cfg.issueGrade);
      const info = r ? [tr(p, status(r)), date(r.issuedAt), date(r.expiresAt)].join(' · ') : tr(p, 'none');
      return { kind, op, original: r?.id, label: tr(p, kind), description: info + (allowed ? ' · ' + tr(p, op) : ''), value: kind };
    });
    const selection = await p.ui.menu(name(q), [
      ...choices.map(({ label, description, value }) => ({ label, description, value })),
      { label: tr(p, 'back'), value: 'back' },
    ]);
    if (selection === 'back' && valid()) return office(p);
    const choice = choices.find(c => c.kind === selection);
    if (!choice || !together()) return;
    const { kind, op, original } = choice;
    const allowed = () => {
      if (!together()) return false;
      const r = paper(q, kind);
      if (r?.id !== original) return false;
      if (op === 'revoke') return rank(p, cfg.revokeGrade) && !!r && status(r) === 'active';
      return rank(p, cfg.issueGrade) && (!r || status(r) !== 'active') &&
        (!cfg.types[kind].graduatesOnly || sb.getPlayer(q.source)?.data.stage === 'graduate');
    };
    if (!allowed() || busy.has(q.citizenId)) return unavailable(p);
    busy.add(q.citizenId);
    try {
      if (op === 'issue') return await issue(p, q, kind, allowed);
      const reason = (await p.ui.input(tr(p, 'revoke') + ' · ' + tr(p, kind) + ' · ' + name(q), tr(p, 'reason')))?.trim();
      if (!reason || reason.length > 240 || !allowed()) return;
      const row = { ...paper(q, kind)!, revokedAt: now() };
      await store.revoke(row, p.citizenId, reason);
      update(row);
      sb.emit('ministry:revoked', row.citizenId, kind, row.id);
      if (present()) q.notify(q.t('ministry.withdrawn', { licence: tr(q, kind), reason }));
      if (valid()) p.notify(p.t('ministry.removed', { licence: tr(p, kind), name: name(q) }));
    } finally { busy.delete(q.citizenId); }
  }
  function run(p: Player, task: Promise<void>) {
    const valid = guard(p);
    return task.catch(error => {
      log.error('Ministry register', error);
      if (valid()) unavailable(p);
    });
  }
  const api: SpellBoxMinistryApi = {
    has(p, k) { const r = paper(p, k); return !!r && status(r) === 'active'; },
    list,
    open(p) { void run(p, view(p, p, false)); },
  };
  sb.commands.register('licences', { help: 'ministry.papers' }, p => { if (p) api.open(p); });
  sb.commands.register('ministry', { help: 'ministry.office' }, p => { if (p) return run(p, office(p)); });
  sb.commands.register('checklicences', { help: 'ministry.check' }, (p, [arg]) => {
    if (!p) return;
    const target = arg && /^\d+$/.test(arg) ? sb.findPlayer(arg) : undefined;
    if (!target || !officer(p) || !nearby(p, target)) return unavailable(p);
    return run(p, view(p, target, true));
  });
  let cleanup = () => {};
  onMenu(sb, menu => {
    menu.registerEntry({ id: 'ministry:papers', command: 'licences', glyph: 'document', section: 'you', label: 'ministry.papers' });
    menu.registerEntry({ id: 'ministry:office', command: 'ministry', glyph: 'document', section: 'work', label: 'ministry.office', visible: clerk });
    cleanup = () => { menu.removeEntry('ministry:papers'); menu.removeEntry('ministry:office'); };
  });
  function attachEye() {
    if (stopped) return;
    getThirdEye()?.addGlobalPlayer({
      name: 'checklicences', label: 'ministry.check', icon: 'document', order: 26, distance: cfg.reachCm,
      canInteract: ({ player, target }) => !!target && officer(player) && nearby(player, target),
      onSelect: ({ player, target }) => { if (target) return run(player, view(player, target, true)); },
    }, { resource, id: eyeId });
  }
  attachEye();
  return { api, attachEye, stop() { stopped = true; sessions.clear(); cleanup(); getThirdEye()?.remove(eyeId); } };
}
