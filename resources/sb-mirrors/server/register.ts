import { onMenu, type SpellBoxServerApi, type SpellBoxPlayer as Player, type SpellBoxMirrorsApi, type Result } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { settings, type Config } from './config.js';
import { createStore, type Contact } from './store.js';
import { calls } from './calls.js';

type Options = {
  resourceDir: string;
  config?: Config;
  now?: () => number;
  where(source: number): { x: number; y: number; z: number; area: unknown; world: unknown } | null;
};
type Action = { op: string; peer?: string; alias?: string; body?: string; request?: string; before?: number; call?: string };
const name = (p: Player) => [p.data.charinfo.firstName, p.data.charinfo.lastName].join(' ').trim();
const address = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,16}$/.test(s);
const ops = ['open', 'page', 'add', 'remove', 'block', 'unblock', 'send', 'call', 'answer', 'decline', 'end'];
function validate(raw: unknown): Action {
  const a = raw as Action;
  if (!a || !ops.includes(a.op) || (a.peer !== undefined && !address(a.peer)) ||
    (a.before !== undefined && (!Number.isSafeInteger(a.before) || a.before < 0)) ||
    (a.alias !== undefined && (typeof a.alias !== 'string' || a.alias.length > 40)) ||
    (a.call !== undefined && (typeof a.call !== 'string' || a.call.length > 40)) ||
    (a.op === 'send' && (typeof a.body !== 'string' || a.body.length > 1000 ||
      typeof a.request !== 'string' || !/^[a-z0-9_-]{8,60}$/i.test(a.request)))) throw new Error('Invalid mirror request');
  return a;
}

export async function register(sb: SpellBoxServerApi, options: Options) {
  const log = sb.logger('sb-mirrors');
  const cfg = options.config ?? settings(options.resourceDir, message => log.info(message));
  const now = options.now ?? Date.now;
  const store = await createStore(sb);
  sb.i18n.register('sb-mirrors', locales);
  if (!sb.items.get(cfg.item)) sb.items.define(cfg.item, {
    label: sb.i18n.t('en', 'core.item.two_way_mirror'), weight: 250, category: 'misc', stack: false, usable: true, consume: false,
  });
  let stopped = false;
  const sessions = new Map<number, symbol>();
  const viewing = new Set<string>();
  const equipped = (p?: Player) => !!p && !stopped && sb.getPlayer(p.source)?.citizenId === p.citizenId && p.items.count(cfg.item) > 0;
  const live = calls(sb, cfg, now, equipped);
  const fail = (p: Player, key = 'unavailable') => ({ ok: false as const, reason: p.t('mirrors.' + key) });
  const api: SpellBoxMirrorsApi = {
    open(p) {
      if (!equipped(p)) return fail(p, 'missing');
      p.push('mirrors:open', {});
      return { ok: true };
    },
    current: p => equipped(p) ? live.current(p.citizenId) : undefined,
    end: p => equipped(p) && live.end(p.citizenId, 'hangup') ? { ok: true } : fail(p),
  };
  const rates = new Map<string, number[]>();
  function allow(key: string, limit: number) {
    const times = (rates.get(key) ?? []).filter(t => t > now() - 60000);
    if (times.length >= limit) return false;
    rates.set(key, [...times, now()]);
    return true;
  }
  // Reserve both addresses before yielding, including for opposite-direction sends.
  const tails = new Map<string, Promise<void>>();
  async function locked(ids: string[], work: () => Promise<Result>) {
    const ready = Promise.all(ids.map(id => tails.get(id)));
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    for (const id of ids) tails.set(id, tail);
    await ready;
    try { return await work(); }
    finally {
      release();
      for (const id of ids) if (tails.get(id) === tail) tails.delete(id);
    }
  }
  const entry = (contacts: Contact[], owner: string, peer: string): Contact =>
    contacts.find(c => c.peer === peer) ?? { owner, peer, saved: 0, blocked: 0, known: '', alias: '' };
  const full = (list: Contact[], row: Contact) => !row.saved && !row.blocked && list.length >= cfg.contactLimit;
  const validSession = (p: Player) => {
    const token = sessions.get(p.source);
    return () => !!token && sessions.get(p.source) === token && equipped(p);
  };
  async function act(p: Player, a: Action) {
    const id = p.citizenId;
    const valid = validSession(p);
    if (!valid() && a.op === 'open') p.notify(p.t('mirrors.missing'));
    if (!valid()) return { ...fail(p, 'missing'), close: true };
    const call = live.current(id);
    if (a.op === 'open' || a.op === 'page') {
      if (a.peer === id) return fail(p);
      const contacts = await store.contacts(id);
      const lines = a.op === 'page' ? await store.page(id, a.before ?? 0, a.peer) : [];
      if (!valid()) return { ...fail(p, 'missing'), close: true };
      await store.read(id, lines.filter(l => l.recipient === id && !l.opened).map(l => l.id), new Date(now()).toISOString());
      const unread = await store.inboxCount(id, true);
      if (!valid()) return { ...fail(p, 'missing'), close: true };
      viewing.add(id);
      return { ok: true, id, contacts, unread, limit: cfg.messageChars, call: live.current(id),
        lines: lines.map(({ id, sender, recipient, author, sent, body }) => ({ id, sender, recipient, author, sent, body })) };
    }
    if (['answer', 'decline', 'end'].includes(a.op)) {
      if (!call || call.id !== a.call) return fail(p);
      if (a.op === 'end') return api.end(p);
      if (call.callee !== id || call.phase !== 'ringing') return fail(p);
      return (a.op === 'answer' ? live.answer(id) : live.end(id, 'decline')) ? { ok: true } : fail(p);
    }
    if (!address(a.peer)) return fail(p);
    const target = await sb.characters.lookup(a.peer);
    if (!valid() || !target || target.citizenId === id) return fail(p);
    const peer = target.citizenId;
    return locked([id, peer], async () => {
      const mine = await store.contacts(id);
      const row = entry(mine, id, peer);
      const other = entry(await store.contacts(peer), peer, id);
      if (!valid()) return fail(p);
      if (a.op === 'call' || a.op === 'send') {
        if (row.blocked || other.blocked) return fail(p);
        if (a.op === 'call') {
          if (!allow('call:' + id, cfg.callsPerMinute)) return fail(p, 'slow');
          return other.saved && equipped(sb.getPlayerByCitizenId(peer)) && live.ring(id, peer) ? { ok: true } : fail(p);
        }
        const body = a.body!.trim();
        if (!body || a.body!.length > cfg.messageChars) return fail(p);
        const previous = await store.previous(id, a.request!);
        if (previous) return previous.recipient === peer && previous.body === body ? { ok: true } : fail(p);
        if (await store.inboxCount(peer, true) >= cfg.inboxLimit) return fail(p, 'full');
        if (!valid()) return fail(p);
        if (!allow('send:' + id, cfg.messagesPerMinute)) return fail(p, 'slow');
        const line = await store.insert({ sender: id, recipient: peer, author: name(p), body,
          sent: new Date(now()).toISOString(), opened: null, request: a.request! });
        sb.emit('mirrors:delivered', peer, line);
        const recipient = sb.getPlayerByCitizenId(peer);
        if (recipient && equipped(recipient)) {
          recipient.notify(recipient.t('mirrors.waiting'));
          recipient.push('mirrors:changed', {});
        }
        return { ok: true };
      }
      if (a.op === 'add' || a.op === 'block') {
        if (full(mine, row)) return fail(p, 'full');
        if (a.op === 'add') {
          row.saved = 1;
          row.alias = a.alias?.trim() ?? '';
          row.known ||= await store.learned(id, peer);
        } else row.blocked = 1;
      } else if (a.op === 'remove') {
        row.saved = 0;
        row.alias = row.known = '';
      } else if (a.op === 'unblock') row.blocked = 0;
      else return fail(p);
      if (!valid()) return fail(p);
      await store.save([row]);
      const current = live.current(id);
      if (row.blocked && current && [current.caller, current.callee].includes(peer)) live.end(id, 'unavailable');
      return { ok: true };
    });
  }

  function near(p: Player, q: Player) {
    const a = options.where(p.source), b = options.where(q.source);
    return a && b && a.area === b.area && a.world === b.world && Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z) <= cfg.reachCm;
  }
  const pending = new Map<string, number>();
  async function exchange(p: Player, q?: Player): Promise<Result> {
    if (!q || q.citizenId === p.citizenId || !equipped(p) || !equipped(q) || !near(p, q)) return fail(p);
    const id = p.citizenId, peer = q.citizenId;
    const first = validSession(p), second = validSession(q);
    const until = now() + cfg.exchangeSeconds * 1000;
    const valid = () => first() && second() && near(p, q) && now() < until;
    if (!allow('exchange:' + id, 3)) return fail(p, 'slow');
    if (entry(await store.contacts(peer), peer, id).blocked || entry(await store.contacts(id), id, peer).blocked ||
        !valid() || (pending.get(peer) ?? 0) > now()) return fail(p);
    pending.set(peer, until);
    try {
      const choice = await q.ui.menu(q.t('mirrors.title') + ' · ' + name(p), [
        { label: q.t('mirrors.exchange'), value: 'yes' }, { label: q.t('mirrors.decline'), value: 'no' },
      ]);
      if (choice !== 'yes' || !valid()) return fail(p);
      return await locked([id, peer], async () => {
        const mine = await store.contacts(id), theirs = await store.contacts(peer);
        const a = entry(mine, id, peer), b = entry(theirs, peer, id);
        if (!valid() || a.blocked || b.blocked || full(mine, a) || full(theirs, b)) return fail(p);
        await store.save([{ ...a, saved: 1, known: name(q) }, { ...b, saved: 1, known: name(p) }]);
        if (first()) api.open(p);
        if (second()) api.open(q);
        return { ok: true };
      });
    } finally { if (pending.get(peer) === until) pending.delete(peer); }
  }
  sb.callbacks.register('sb-mirrors:act', act, { perSecond: 10, validate });
  sb.callbacks.register('sb-mirrors:close', p => { viewing.delete(p.citizenId); return { ok: true }; },
    { perSecond: 5, validate: () => ({}) });
  sb.commands.register('mirror', { help: 'mirrors.help' }, async (p, [op, arg]) => {
    if (!p) return;
    const valid = validSession(p);
    if (op && !valid()) { p.notify(p.t('mirrors.missing')); return; }
    const result = !op ? api.open(p) : op === 'exchange' ? await exchange(p, arg && /^\d+$/.test(arg) ? sb.findPlayer(arg) : undefined) :
      op === 'add' ? await act(p, { op, peer: arg }) : ['answer', 'end', 'decline'].includes(op)
        ? await act(p, { op, call: live.current(p.citizenId)?.id }) : fail(p, 'help');
    if (!result.ok) {
      if ('reason' in result && sb.getPlayer(p.source)?.citizenId === p.citizenId) p.notify(result.reason);
    }
    else if (valid() && (op === 'add' || op === 'answer')) api.open(p);
  });
  sb.items.useable(cfg.item, p => { api.open(p); return false; });
  function hello(p: Player) {
    sessions.set(p.source, Symbol());
    p.push('mirrors:key', { key: cfg.key, label: p.t('mirrors.title') });
    const valid = validSession(p);
    void store.inboxCount(p.citizenId, true).then(n => { if (n && valid()) p.notify(p.t('mirrors.waiting')); }).catch(e => log.error('Checking unread lines', e));
  }
  sb.on('player:loaded', hello);
  for (const p of sb.getPlayers()) hello(p);
  sb.on('player:unloaded', (id, source) => {
    sessions.delete(source);
    viewing.delete(id);
    pending.delete(id);
    live.end(id, 'unavailable');
  });
  let remove = () => {};
  onMenu(sb, menu => {
    if (cfg.key) menu.registerKey({ id: 'mirrors', key: cfg.key, label: 'mirrors.title', resource: 'sb-mirrors', bind: 'mirrors' });
    menu.registerEntry({ id: 'mirrors', label: 'mirrors.title', glyph: 'sparkle', section: 'you', command: 'mirror', ...(cfg.key ? { key: 'mirrors' } : {}) });
    remove = () => { menu.removeEntry('mirrors'); if (cfg.key) menu.removeKey('mirrors'); };
  });
  const tick = sb.every(1000, () => {
    live.tick();
    for (const id of viewing) {
      const p = sb.getPlayerByCitizenId(id);
      if (!equipped(p)) { viewing.delete(id); p?.push('mirrors:close', {}); }
    }
  });
  const prune = () => store.prune(new Date(now() - cfg.retentionDays * 86400000).toISOString());
  await prune();
  const clean = sb.every(60000, () => {
    for (const [key, times] of rates) if (times.every(t => t <= now() - 60000)) rates.delete(key);
    void prune().catch((e: unknown) => log.error('Pruning read lines', e));
  });
  return { api, stop() { stopped = true; tick(); clean(); live.stop(); remove(); } };
}

