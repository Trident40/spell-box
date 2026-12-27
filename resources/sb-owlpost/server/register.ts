import { randomUUID } from 'node:crypto';
import { formatCoins, type SpellBoxServerApi, type SpellBoxPlayer as Player, type ItemSlot,
  type SpellBoxOwlPostApi, type SpellBoxThirdEyeApi, type OwlLetter, type Result } from '@spellbox/sdk';
import { locales } from '../locales/index.js';
import { settings, type Spot } from './config.js';
import { createStore } from './store.js';
import { createDelivery, type DeliveryAdapter } from './delivery.js';

type Stack = NonNullable<OwlLetter['items']>[number];
type Picked = { slot: number; count: number; name: string };
type Draft = { to: string; subject?: string; body: string; items?: Picked[] };
type Options = {
  resourceDir: string;
  config?: unknown;
  where(source: number): Spot | null;
  inventory(): boolean;
  eye?: () => SpellBoxThirdEyeApi | undefined;
  delivery?: DeliveryAdapter;
  store?: Awaited<ReturnType<typeof createStore>>;
};
const clean = (s: string) => s.trim().replace(/\s+/gu, ' ');
const nameOf = (p: Player) => clean(p.data.charinfo.firstName + ' ' + p.data.charinfo.lastName);
const positive = (v: number) => Number.isSafeInteger(v) && v > 0;

// Reserve both queues synchronously so even opposite-direction sends cannot deadlock.
function queues() {
  const tails = new Map<string, Promise<void>>();
  return async <T>(ids: string[], work: () => Promise<T>) => {
    const ready = Promise.all(ids.map((id) => tails.get(id)));
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    for (const id of ids) tails.set(id, tail);
    await ready;
    try { return await work(); }
    finally {
      release();
      for (const id of ids) if (tails.get(id) === tail) tails.delete(id);
    }
  };
}

export async function register(sb: SpellBoxServerApi, options: Options): Promise<SpellBoxOwlPostApi> {
  const cfg = settings(options.resourceDir, options.config);
  const store = options.store ?? await createStore(sb);
  const locked = queues();
  const placed = await store.placed();
  const fly = createDelivery(sb, cfg.delivery, options.delivery);
  const offices = () => [...cfg.offices, ...placed];
  const recent = new Map<string, number[]>();
  sb.i18n.register('sb-owlpost', locales);
  const fail = (p: Player | undefined, key: string, vars = {}): Result =>
    ({ ok: false, reason: sb.i18n.t(p?.source ?? sb.i18n.default, 'owlpost.' + key, vars) });
  const coins = (p: Player, n: number) => formatCoins(n, 'short', p.language());
  const label = (p: Player, name: string) => sb.i18n.label(p.source, 'core.item.' + name, sb.items.get(name)?.label ?? name);
  function nearby(p: Player) {
    const at = options.where(p.source);
    return at && offices().some((o) => at.area === o.area &&
      Math.hypot(at.x - o.x, at.y - o.y, at.z - o.z) <= cfg.office.radius);
  }

  async function correspondents(id: string) {
    const names = new Map<string, string>();
    for (const r of await store.contacts(id)) {
      if (r.sender) names.set(r.sender, r.sender_name);
      names.set(r.recipient, r.recipient_name);
    }
    return names;
  }
  async function resolve(address: string, p?: Player) {
    const direct = await sb.characters.lookup(address);
    if (direct || !p) return direct;
    // Only the server needs the town roster. Suggestions are limited to known correspondents.
    const names = await correspondents(p.citizenId);
    for (const player of sb.getPlayers()) names.set(player.citizenId, nameOf(player));
    const matches = [...names].filter(([, n]) => clean(n).toLowerCase() === address.toLowerCase());
    if (matches.length > 1) return 'ambiguous';
    return matches.length ? sb.characters.lookup(matches[0]![0]) : undefined;
  }

  async function announce(id: string, sender?: string) {
    const count = await store.unread(id);
    const p = sb.getPlayerByCitizenId(id);
    if (!p || (!sender && !count)) return;
    p.notify(sender ? p.t('owlpost.arrived', { name: sender }) : p.t('owlpost.waiting', { count }));
    p.push('owlpost:changed', { unread: count });
    sb.emit('owlpost:delivered', id, count);
    if (sender) fly?.(id, p.source);
  }
  const hello = (p: Player) => p.push('owlpost:key', { key: cfg.key });
  sb.on('player:loaded', (p) => { hello(p); void announce(p.citizenId).catch(console.error); });
  // Started (or restarted) with people already playing.
  for (const p of sb.getPlayers()) hello(p);

  async function post(input: OwlLetter, p?: Player, picks: Picked[] = []): Promise<Result> {
    if (!input || typeof input.to !== 'string' || typeof input.body !== 'string' ||
        typeof (input.subject ?? '') !== 'string') return fail(p, 'invalid');
    const body = input.body.trim().replace(/\r\n?/g, '\n').replace(/[^\S\n]+/gu, ' ').replace(/\n{3,}/g, '\n\n');
    const subject = clean(input.subject ?? '');
    const address = clean(input.to);
    if (!address || address.length > 160 || !body || body.length > cfg.limits.body ||
        subject.length > cfg.limits.subject) return fail(p, 'invalid');
    const to = await resolve(address, p);
    if (to === 'ambiguous') return fail(p, 'ambiguous');
    if (!to) return fail(p, 'unknown');
    const from = typeof input.from === 'string' ? await sb.characters.lookup(input.from) : undefined;
    if (typeof input.from === 'string' && !from) return fail(p, 'unknown');
    const sender = p?.citizenId ?? from?.citizenId ?? null;
    const name = p ? nameOf(p) : from?.name ?? (typeof input.from === 'object' ? clean(input.from.name) :
      sb.i18n.t(sb.i18n.default, 'owlpost.system'));
    if (!name || name.length > 160) return fail(p, 'invalid');
    const target = to.citizenId;
    if (sender === target) return fail(p, 'self');

    return locked(sender ? [sender, target] : [target], async (): Promise<Result> => {
      const drop = await store.room(target, cfg.limits.inbox);
      if (p && drop === undefined) return fail(p, 'full');
      const now = Date.now();
      const times = p ? (recent.get(p.citizenId) ?? []).filter((t) => now - t < 60000) : [];
      if (p && times.length >= cfg.limits.perMinute) return fail(p, 'slow');
      if (p && sb.getPlayerByCitizenId(p.citizenId)?.source !== p.source) return fail(p, 'failed');

      if (input.items !== undefined && !Array.isArray(input.items)) return fail(p, 'items');
      const stacks = [...(input.items ?? [])];
      if (p && picks.length) {
        if (!options.inventory()) return fail(p, 'inventory');
        if (!nearby(p)) return fail(p, 'office');
        const slots = new Set<number>();
        for (const pick of picks) {
          const item = p.items.at(pick.slot);
          if (!item || item.name !== pick.name || slots.has(pick.slot) || !positive(pick.count) ||
              pick.count > item.count) return fail(p, 'items');
          slots.add(pick.slot);
          stacks.push({ name: item.name, count: pick.count, metadata: item.metadata });
        }
      }
      if (stacks.length > cfg.parcel.maxStacks) return fail(p, 'items');
      for (const s of stacks) {
        if (!s || typeof s.name !== 'string' || !positive(s.count)) return fail(p, 'items');
        const def = sb.items.get(s.name);
        if (!def || (!def.stack && s.count !== 1)) return fail(p, 'items');
      }
      const parcel = stacks.length ? JSON.stringify(stacks) : null;
      if (parcel && Buffer.byteLength(parcel) > 65535) return fail(p, 'items');
      const price = parcel ? cfg.postage.parcel : cfg.postage.letter;
      if (p && price && !p.money.remove('purse', price, 'Owl Post: letter to ' + to.name))
        return fail(p, 'funds', { amount: coins(p, price) });

      const taken: ItemSlot[] = [];
      let id: number;
      try {
        if (p) {
          for (const pick of picks) {
            const item = p.items.take(pick.slot, pick.count);
            if (!item) throw new Error('Slot changed');
            taken.push(item);
          }
          // Persist the debit before creating a collectible parcel. Core may retry a failed save
          // later, so inventory and letter storage cannot guarantee atomicity across a crash.
          if (price || parcel) await p.save();
        }
        id = await store.deliver({ sender, sender_name: name, recipient: target, recipient_name: to.name,
          subject, body, parcel, opened: 0, sent_at: new Date(now).toISOString() }, drop);
      } catch (error) {
        if (p) {
          for (const item of taken) {
            if (p.items.put(item, item.slot) === null && p.items.put(item) === null)
              console.error('[sb-owlpost] restore failed', p.citizenId, item);
          }
          if (price && !p.money.add('purse', price, 'Owl Post: refund')) console.error('[sb-owlpost] refund failed', p.citizenId);
          await p.save();
        }
        console.error('[sb-owlpost] send failed', error);
        return fail(p, 'failed');
      }
      if (p) recent.set(p.citizenId, [...times, now]);
      // Notification failures cannot undo a committed delivery.
      try {
        sb.emit('owlpost:sent', sender, target, id);
        await announce(target, name);
      } catch (e) { console.error('[sb-owlpost] notification failed', e); }
      return { ok: true };
    });
  }

  async function act(p: Player, id: number, action: string): Promise<Result> {
    const to = p.citizenId;
    return locked([to], async (): Promise<Result> => {
      const letter = await store.find(to, id);
      if (!letter) return fail(p, 'missing');
      if (action === 'delete') {
        if (letter.parcel) return fail(p, 'pending');
        await store.remove(to, id);
      } else if (action === 'read') {
        if (!letter.opened) await store.read(to, id);
      } else {
        if (!letter.parcel) return fail(p, 'collected');
        if (!options.inventory()) return fail(p, 'inventory');
        const added: { slot: number; count: number }[] = [];
        const full = new Error('Insufficient space');
        try {
          // Claim first. If any put fails, unwind the exact slots and roll back the claim.
          const claimed = await store.claim(to, id, () => {
            if (sb.getPlayerByCitizenId(to)?.source !== p.source) throw new Error('Character left');
            for (const stack of JSON.parse(letter.parcel!) as Stack[]) {
              const slot = p.items.put(stack);
              if (slot === null) throw full;
              added.push({ slot, count: stack.count });
            }
          });
          if (!claimed) return fail(p, 'collected');
        } catch (error) {
          for (const a of added.reverse()) {
            if (!p.items.take(a.slot, a.count)) console.error('[sb-owlpost] rollback failed', to, id, a.slot);
          }
          if (error !== full) console.error('[sb-owlpost] claim failed', error);
          return fail(p, error === full ? 'space' : 'failed');
        }
        await p.save();
      }
      return { ok: true };
    });
  }

  sb.callbacks.register('sb-owlpost:open', async (p) => {
    const letters = await store.list(p.citizenId);
    const choices = await correspondents(p.citizenId);
    choices.delete(p.citizenId);
    return {
      ok: true, limits: cfg.limits, maxStacks: cfg.parcel.maxStacks,
      postage: { letter: coins(p, cfg.postage.letter), parcel: coins(p, cfg.postage.parcel) },
      people: [...choices].map(([id, name]) => ({ id, name })),
      items: options.inventory() && nearby(p) ? p.items.list().map(({ slot, count, name }) =>
        ({ slot, count, name, label: label(p, name) })) : [],
      letters: letters.map((r) => ({
        id: r.id, from: r.sender, name: r.sender_name, subject: r.subject, body: r.body,
        at: r.sent_at, read: !!r.opened, items: r.parcel ?
          (JSON.parse(r.parcel) as Stack[]).map((s) => ({ label: label(p, s.name), count: s.count })) : [],
      })),
    };
  }, { perSecond: 8, validate: () => ({}) });
  sb.callbacks.register('sb-owlpost:send', (p, d: Draft) =>
    post({ to: d.to, subject: d.subject, body: d.body }, p, d.items), {
    perSecond: 5,
    validate(raw): Draft {
      const d = raw as Draft;
      if (!d || typeof d.to !== 'string' || d.to.length > 160 || typeof d.body !== 'string' ||
          d.body.length > Math.min(16000, 4 * cfg.limits.body) ||
          (d.subject !== undefined && (typeof d.subject !== 'string' || d.subject.length > 4 * cfg.limits.subject)) ||
          (d.items !== undefined && (!Array.isArray(d.items) || d.items.length > cfg.parcel.maxStacks ||
            d.items.some((i) => !i || !positive(i.slot) || !positive(i.count) || typeof i.name !== 'string' || i.name.length > 160))))
        throw new Error('Invalid letter');
      return d;
    },
  });
  for (const action of ['read', 'delete', 'collect']) {
    sb.callbacks.register('sb-owlpost:' + action, (p, i: { id: number }) => act(p, i.id, action), {
      perSecond: 6,
      validate(raw) {
        const i = raw as { id: number };
        if (!i || !positive(i.id)) throw new Error('Invalid letter id');
        return { id: i.id };
      },
    });
  }

  const open = (p: Player) => p.push('owlpost:open', {});
  for (const alias of ['owl', 'letters']) sb.commands.register(alias, { help: 'owlpost.open' }, (p) => { if (p) open(p); });
  function zones(force = false) {
    try {
      const eye = options.eye?.();
      if (!eye || (!force && eye.list().filter((z) => z.resource === 'sb-owlpost').length === offices().length)) return;
      eye.removeResource('sb-owlpost');
      for (const { id, area, x, y, z } of offices()) {
        eye.addSphereZone({ center: { x, y, z }, radius: cfg.office.radius, areaId: area }, [{
          name: 'owl', label: 'owlpost.title', icon: 'scroll', distance: cfg.office.radius,
          onSelect: (ctx) => open(ctx.player),
        }], { resource: 'sb-owlpost', id: 'owl:' + id });
      }
    } catch (e) { console.error('[sb-owlpost] office zones', e); }
  }
  zones(true);
  if (options.eye) sb.every(10000, () => zones());
  sb.commands.register('owlpost', { help: 'owlpost.staff', permission: 'admin.owlpost' }, async (_, args, source) => {
    const say = (key: string, vars = {}) => sb.sendChat(source, sb.i18n.t(source, 'owlpost.' + key, vars));
    const [action, id] = args;
    if (action === 'list') {
      if (!offices().length) return say('noOffice');
      for (const o of offices()) sb.sendChat(source, o.id + ' · ' + o.label + ' (' + o.area + ')');
    } else if (action === 'remove' && id) {
      if (cfg.offices.some((o) => o.id === id)) return say('fixed');
      const office = placed.find((o) => o.id === id);
      if (!office) return say('noOffice');
      await store.removeOffice(id);
      const index = placed.indexOf(office);
      if (index >= 0) placed.splice(index, 1);
      zones(true);
      say('removed', { id });
    } else if (action === 'add') {
      const label = clean(args.slice(1).join(' '));
      const spot = options.where(source);
      if (!spot || !label || label.length > 100) return say('help');
      const office = { ...spot, label, id: randomUUID().slice(0, 8) };
      await store.place(office);
      placed.push(office);
      zones(true);
      say('added', { label, id: office.id });
    } else say('help');
  });
  return { send: (letter) => post(letter), unread: (id) => store.unread(id) };
}
