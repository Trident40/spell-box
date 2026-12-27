import type { LevelInfo, LevelUpHandler, SpellBoxLevelingApi, SpellBoxPlayer, SpellBoxServerApi, XpModifier } from '@spellbox/sdk';
import { formatCoins } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { createActivity, cleanPulse, type Pos } from './activity.js';
import { DEFAULTS, levelingSchema, type LevelingConfig } from './config.js';
import { createCurve } from './curve.js';
import { locales } from '../locales/index.js';

/** What sb-leveling needs from the game. main.ts has the real one; tests pass a fake. */
export interface LevelingWorld {
  /** Where the server sees this player, in cm. */
  where(source: number): Pos | null;
  /** Real things players do that the game tells the server about (chat, commands, casts, loot, doors...). */
  onAction(handler: (source: number, what: string) => void): void;
  /** The server hearing a player's voice start and stop, when the game says. */
  onVoice?(handler: (source: number, talking: boolean) => void): void;
  /** The game's magic effects, for "auto" and /levelfx. */
  effects(): { name: string; path: string }[];
  /** A burst on this player that everyone nearby sees. */
  burst(source: number, path: string, scale: number): boolean;
  /** A sound where this player stands, heard nearby. */
  sound(source: number, event: string): void;
}

export interface LevelingOptions {
  resourceDir: string;
  config?: unknown;
  world?: LevelingWorld;
  now?: () => number;
}

/** What's kept on the character (metadata key `leveling`). sb-core reads `level` for job requirements. */
interface Saved { level: number; xp: number; minutes: number }

const KEY = 'leveling';
const TIME_REASON = 'Time in the world';
const ADMIN = 'admin.leveling';
/** Time XP goes onto the character this often (minutes). Level changes and other XP go on at once. */
const SAVE_EVERY_MINUTES = 5;
/** How long the Hall of Fame's database read is reused before asking again. */
const FAME_CACHE_MS = 30_000;

/** Words that make a catalog effect a good level-up burst, best first. */
const AUTO_EFFECT_HINTS = ['levelup', 'level_up', 'reward', 'unlock', 'revelio', 'sparkle', 'burst', 'ancient', 'glow', 'magic'];

export function pickAutoEffect(effects: { name: string; path: string }[]): string {
  for (const hint of AUTO_EFFECT_HINTS) {
    const hit = effects.find((e) => `${e.name} ${e.path}`.toLowerCase().includes(hint));
    if (hit) return hit.path;
  }
  return effects[0]?.path ?? '';
}

export interface Leveling {
  api: SpellBoxLevelingApi;
  /** Runs the once-a-minute check now (it's on a timer; tests call it by hand). */
  tick(): Promise<void>;
  config: LevelingConfig;
}

/**
 * sb-leveling: one level per character, 1 to 100 by default, earned by time actually spent
 * playing. Other resources can give XP, change it on the way in (double XP weekends), hook
 * level-ups for rewards, and gate jobs on a level (`requires.level` in jobs.json).
 */
export async function register(sb: SpellBoxServerApi, options: LevelingOptions): Promise<Leveling> {
  const log = sb.logger('sb-leveling');
  const config = options.config !== undefined
    ? (() => { const r = levelingSchema.safeParse(options.config); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'leveling', levelingSchema, DEFAULTS, (m) => log.info(m));
  const now = options.now ?? Date.now;
  const world = options.world;
  const curve = createCurve(config);
  const activity = createActivity(config.afk, now);
  const db = sb.database.db;

  await sb.database.migrate('sb-leveling', {
    '001_leaderboard': {
      async up(d: any) {
        await d.schema.createTable('sb_leveling')
          .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
          .addColumn('name', 'varchar(80)', (c: any) => c.notNull())
          .addColumn('level', 'integer', (c: any) => c.notNull())
          .addColumn('xp', 'bigint', (c: any) => c.notNull())
          .addColumn('minutes', 'integer', (c: any) => c.notNull())
          .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
          .execute();
        await d.schema.createIndex('sb_leveling_xp').on('sb_leveling').column('xp').execute();
      },
    },
  });

  /* ---------------- titles ---------------- */

  const titleSteps = Object.entries(config.titles).map(([l, t]) => [Number(l), t] as const).sort((a, b) => a[0] - b[0]);
  sb.i18n.register('sb-leveling', locales);
  // The shipped titles have translations; a title the server owner wrote themselves is shown as written.
  sb.i18n.registerLabels(Object.fromEntries(titleSteps.map(([l, t]) => [`leveling.title.${l}`, t])));
  const title = (level: number) => {
    let out = titleSteps[0]?.[1] ?? '';
    for (const [at, t] of titleSteps) if (level >= at) out = t;
    return out;
  };
  /** The title in a player's language (or as the server owner wrote it, if they changed it). */
  const titleFor = (target: number | string, level: number) => {
    let at = titleSteps[0]?.[0] ?? 1;
    for (const [l] of titleSteps) if (level >= l) at = l;
    return sb.i18n.label(target, `leveling.title.${at}`, title(level));
  };
  const nextTitle = (level: number) => {
    const n = titleSteps.find(([at, t]) => at > level && at <= config.maxLevel && t !== title(level));
    return n ? { level: n[0], title: n[1] } : null;
  };

  /* ---------------- state ---------------- */

  /*
   * The numbers live here while a character is in play, and go onto the character (metadata) in
   * batches. Writing metadata sends the whole character to their client and queues a save of it,
   * which is a lot to do every minute for every player just to add 10 XP. So time XP is put on
   * the character every few minutes, and everything else (a level change, XP from a quest, staff
   * changes) straight away. The leaderboard row is always written on the way out, and the next
   * load takes whichever is further along, so logging out between saves loses nothing.
   */
  interface Live { s: Saved; stored: Saved | null; unsaved: number }
  const live = new Map<string, Live>();
  /** The numbers of characters who left during this run of the server, in case they come straight back. */
  const parked = new Map<string, Saved>();

  const parse = (raw: Partial<Saved> | undefined): Saved => {
    const xp = typeof raw?.xp === 'number' && Number.isFinite(raw.xp) && raw.xp >= 0 ? Math.floor(raw.xp) : 0;
    const minutes = typeof raw?.minutes === 'number' && Number.isFinite(raw.minutes) && raw.minutes >= 0 ? Math.floor(raw.minutes) : 0;
    return { level: curve.levelFor(xp), xp, minutes };
  };

  const read = (p: SpellBoxPlayer): Saved => {
    const raw = p.metadata.get<Partial<Saved>>(KEY);
    const l = live.get(p.citizenId);
    // Our own last write is still what's on the character: the live numbers are newer. (Compared
    // by value: the character's metadata reaches us as a copy.)
    if (l && l.stored && raw && raw.xp === l.stored.xp && raw.minutes === l.stored.minutes && raw.level === l.stored.level) return { ...l.s };
    const s = parse(raw);
    live.set(p.citizenId, { s: { ...s }, stored: raw ? { level: Number(raw.level), xp: Number(raw.xp), minutes: Number(raw.minutes) } : null, unsaved: 0 });
    return s;
  };

  /** Puts it on the character now. */
  const store = (p: SpellBoxPlayer, l: Live) => {
    const value = { level: l.s.level, xp: l.s.xp, minutes: l.s.minutes };
    p.metadata.set(KEY, value);
    l.stored = value;
    l.unsaved = 0;
  };

  /** `later` is for time XP: it waits for the next batch unless the level changed. */
  const write = (p: SpellBoxPlayer, s: Saved, later = false) => {
    const l = live.get(p.citizenId) ?? { s, stored: null, unsaved: 0 };
    const storedLevel = l.stored?.level;
    l.s = { ...s };
    live.set(p.citizenId, l);
    if (later && storedLevel === s.level && l.unsaved + 1 < SAVE_EVERY_MINUTES) { l.unsaved++; return; }
    store(p, l);
  };

  const info = (p: SpellBoxPlayer, s = read(p)): LevelInfo => {
    const pr = curve.progress(s.xp);
    const next = nextTitle(pr.level);
    return {
      level: pr.level, xp: s.xp, into: pr.into, needed: pr.needed, progress: pr.progress, maxLevel: config.maxLevel,
      title: titleFor(p.source, pr.level), next: next ? { level: next.level, title: titleFor(p.source, next.level) } : null, activeMinutes: s.minutes, away: activity.isAway(p.source),
    };
  };

  /** Recent gains this session, for the /level screen. */
  const recent = new Map<string, { amount: number; reason: string; at: number }[]>();
  const remember = (citizenId: string, amount: number, reason: string) => {
    const list = recent.get(citizenId) ?? [];
    const last = list[0];
    if (last && last.reason === reason && now() - last.at < 30 * 60_000) { last.amount += amount; last.at = now(); }
    else list.unshift({ amount, reason, at: now() });
    recent.set(citizenId, list.slice(0, 8));
  };

  const name = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  // The settings never change while running, so they ride along with the first state only.
  const told = new Set<number>();
  const push = (p: SpellBoxPlayer) => {
    const first = !told.has(p.source);
    told.add(p.source);
    p.push('sb-leveling:state', first
      ? { info: info(p), settings: { bar: config.bar, chime: config.celebration.chime, glow: config.celebration.glow, mirror: config.native.mirror } }
      : { info: info(p) });
  };

  /* ---------------- leaderboard rows ---------------- */

  const dirty = new Map<string, { name: string; level: number; xp: number; minutes: number }>();
  const mark = (p: SpellBoxPlayer, s: Saved) => dirty.set(p.citizenId, { name: name(p), level: s.level, xp: s.xp, minutes: s.minutes });
  /** One statement per row: insert, or update the row that's there. */
  const upsert = async (citizenId: string, values: Record<string, unknown>) => {
    const insert = db.insertInto('sb_leveling').values({ citizen_id: citizenId, ...values });
    if (sb.database.dialect === 'mysql') await insert.onDuplicateKeyUpdate(values).execute();
    else await insert.onConflict((oc: any) => oc.column('citizen_id').doUpdateSet(values)).execute();
  };
  let fameCache: { at: number; limit: number; rows: { citizenId: string; name: string; xp: number }[] } | null = null;
  const flush = async (only?: string) => {
    const rows = only ? (dirty.has(only) ? [[only, dirty.get(only)!] as const] : []) : [...dirty.entries()];
    for (const [citizenId] of rows) dirty.delete(citizenId);
    // A few at a time, so a full server's batch doesn't take every connection in the pool.
    for (let i = 0; i < rows.length; i += 8) {
      await Promise.all(rows.slice(i, i + 8).map(async ([citizenId, r]) => {
        try {
          await upsert(citizenId, { name: r.name.slice(0, 80), level: r.level, xp: r.xp, minutes: r.minutes, updated_at: new Date(now()).toISOString() });
        } catch (e) {
          // Put it back for the next round, unless something newer is already waiting.
          if (!dirty.has(citizenId)) dirty.set(citizenId, r);
          log.error(`couldn't save the leaderboard row for ${citizenId}`, e);
        }
      }));
    }
    if (rows.length) fameCache = null;
  };

  /* ---------------- hooks ---------------- */

  const modifiers = new Set<XpModifier>();
  const levelHandlers = new Set<LevelUpHandler>();

  const effectPath = (() => {
    if (config.celebration.effect !== 'auto') return config.celebration.effect;
    try {
      const picked = world ? pickAutoEffect(world.effects()) : '';
      if (picked) log.info(`level-up effect: ${picked} (set celebration.effect in config/leveling.json to choose another; /levelfx lists them)`);
      return picked;
    } catch { return ''; }
  })();

  const celebrate = (p: SpellBoxPlayer, from: number, to: number, lines: string[] = [], effect = effectPath) => {
    const before = title(from);
    const after = title(to);
    const next = nextTitle(to);
    p.push('sb-leveling:levelup', {
      from, to, title: titleFor(p.source, to), newTitle: after !== before ? titleFor(p.source, to) : null, lines: lines.slice(0, 6),
      milestone: to % 10 === 0 || to >= config.maxLevel, max: to >= config.maxLevel, house: p.data.school.house,
      name: name(p), next: next ? { level: next.level, title: titleFor(p.source, next.level) } : null, info: info(p),
    });
    try {
      if (effect && world) world.burst(p.source, effect, config.celebration.effectScale * (to % 10 === 0 ? 1.6 : 1));
      if (config.celebration.sound && world) world.sound(p.source, config.celebration.sound);
    } catch (e) { log.warn(`level-up effect failed: ${(e as Error).message}`); }
  };

  /** Rewards from config and from other resources, for every level crossed. Returns the lines to show. */
  const rewardsFor = async (p: SpellBoxPlayer, from: number, to: number): Promise<string[]> => {
    const lines: string[] = [];
    for (let level = from + 1; level <= to; level++) {
      const r = config.rewards[String(level)];
      if (r) {
        const coins = (n: number) => formatCoins(n, 'long', p.language());
        const why = p.t('leveling.reward', { level });
        if (r.purse) { p.money.add('purse', r.purse, why); lines.push(p.t('leveling.inPurse', { amount: coins(r.purse) })); }
        if (r.gringotts) {
          const account = p.data.stage === 'graduate' ? 'gringotts' : 'purse';
          p.money.add(account, r.gringotts, why);
          lines.push(p.t(account === 'gringotts' ? 'leveling.inVault' : 'leveling.inPurse', { amount: coins(r.gringotts) }));
        }
        for (const [item, count] of Object.entries(r.items ?? {})) {
          const label = sb.i18n.label(p.source, `core.item.${item}`, sb.items.get(item)?.label ?? item);
          if (p.items.add(item, count)) lines.push(`${count > 1 ? `${count} × ` : ''}${label}`);
          else lines.push(p.t('leveling.satchelFull', { item: label }));
        }
        if (r.message) lines.push(r.message);
      }
      for (const h of levelHandlers) {
        try {
          const out = await h(p, level);
          if (typeof out === 'string' && out.trim()) lines.push(out.trim());
          else if (Array.isArray(out)) for (const l of out) if (typeof l === 'string' && l.trim()) lines.push(l.trim());
        } catch (e) {
          sb.errors.report(e, { resource: 'sb-leveling', context: `a level ${level} hook` });
        }
      }
    }
    return lines;
  };

  const announce = (p: SpellBoxPlayer, from: number, to: number) => {
    const every = config.celebration.announceEvery;
    if (!every) return;
    const hit = Math.floor(to / every) * every;
    if (hit <= from || hit < every) return;
    const newTitle = title(hit) !== title(hit - 1);
    for (const source of sb.getConnected()) {
      sb.sendChat(source, `✦ ${newTitle
        ? sb.i18n.t(source, 'leveling.announceTitle', { name: name(p), level: hit, title: titleFor(source, hit) })
        : sb.i18n.t(source, 'leveling.announce', { name: name(p), level: hit })}`);
    }
  };

  const levelUp = (p: SpellBoxPlayer, from: number, to: number) => {
    sb.emit('player:levelChanged', p, to, from);
    announce(p, from, to);
    void rewardsFor(p, from, to).then((lines) => {
      if (!sb.getPlayerByCitizenId(p.citizenId)) return;
      celebrate(p, from, to, lines);
    });
  };

  /* ---------------- caps on XP from one source ---------------- */

  /*
   * What each character got from each capped source in the last hour, as a short list of
   * (when, how much). Kept by character, not by session, so logging out and back in doesn't
   * hand out a fresh hour. A server restart does forget it, which is an hour's worth at most.
   */
  const HOUR = 3_600_000;
  /** When each character was last told a source's cap is reached. */
  const toldCapped = new Map<string, number>();
  const spent = new Map<string, { at: number; amount: number }[]>();
  const usedIn = (key: string) => {
    const list = spent.get(key);
    if (!list) return 0;
    const since = now() - HOUR;
    while (list.length && list[0]!.at <= since) list.shift();
    if (!list.length) { spent.delete(key); return 0; }
    return list.reduce((a, e) => a + e.amount, 0);
  };
  /** The cap for a source: the server owner's, else what the source asked for. 0 is none. */
  const capFor = (source: string, asked?: number) => {
    const own = config.xpCaps.sources[source];
    if (typeof own === 'number') return own;
    return typeof asked === 'number' && Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : 0;
  };
  /** How much more this character can get from this source right now. Infinity when nothing caps it. */
  const capRoom = (citizenId: string, source: string, asked?: number) => {
    const cap = capFor(source, asked);
    let room = cap > 0 ? Math.max(0, cap - usedIn(`${citizenId}|${source}`)) : Infinity;
    if (config.xpCaps.total > 0) room = Math.min(room, Math.max(0, config.xpCaps.total - usedIn(`${citizenId}|*`)));
    return room;
  };
  const spend = (citizenId: string, source: string, amount: number) => {
    for (const key of [`${citizenId}|${source}`, `${citizenId}|*`]) {
      const list = spent.get(key) ?? [];
      const last = list.at(-1);
      // Many small grants in the same minute are one entry, so the list stays short.
      if (last && now() - last.at < 60_000) last.amount += amount;
      else list.push({ at: now(), amount });
      spent.set(key, list);
    }
    if (spent.size > 20_000) for (const key of [...spent.keys()]) usedIn(key);
  };

  /* ---------------- the API ---------------- */

  /**
   * XP in. `minutes` is for the once-a-minute time XP, which also adds to their time played and
   * goes onto the character in batches.
   */
  const give = (p: SpellBoxPlayer, amount: number, reason: string, opts: { silent?: boolean; skipModifiers?: boolean; source?: string; hourlyCap?: number } = {}, minutes = 0): { gained: number; level: number; levelsGained: number; capped?: boolean; capLeft?: number } => {
    const s = read(p);
    s.minutes += minutes;
    let gained = Number.isFinite(amount) ? amount : 0;
    // The cap looks at what was asked for, before modifiers: a double-XP weekend doubles what gets through.
    const source = typeof opts.source === 'string' && opts.source ? opts.source.slice(0, 64) : null;
    const room = source && gained > 0 ? capRoom(p.citizenId, source, opts.hourlyCap) : Infinity;
    const capped = gained > room;
    if (capped) gained = Math.max(0, Math.floor(room));
    if (source && gained > 0 && (capFor(source, opts.hourlyCap) > 0 || config.xpCaps.total > 0)) spend(p.citizenId, source, gained);
    const capInfo = source && Number.isFinite(room) ? { capped, capLeft: Math.max(0, Math.floor(room - gained)) } : {};
    // Nothing got through: tell them once in a while, so a job round that pays no XP isn't a mystery.
    if (capped && gained <= 0 && !opts.silent) {
      const key = `${p.citizenId}|${source}`;
      if (now() - (toldCapped.get(key) ?? -Infinity) >= 10 * 60_000) {
        toldCapped.set(key, now());
        if (toldCapped.size > 5000) toldCapped.clear();
        p.push('sb-leveling:xp', { amount: 0, reason, capped: true });
      }
    }
    if (!opts.skipModifiers) {
      for (const m of modifiers) {
        try { const v = m(p, gained, reason); if (typeof v === 'number' && Number.isFinite(v)) gained = v; }
        catch (e) { sb.errors.report(e, { resource: 'sb-leveling', context: 'an XP modifier' }); }
      }
    }
    gained = Math.max(0, Math.round(gained));
    if (!gained) {
      if (minutes) { write(p, s, true); mark(p, s); }
      return { gained: 0, level: s.level, levelsGained: 0, ...capInfo };
    }
    const from = s.level;
    s.xp = Math.min(Number.MAX_SAFE_INTEGER, s.xp + gained);
    s.level = curve.levelFor(s.xp);
    write(p, s, minutes > 0);
    mark(p, s);
    remember(p.citizenId, gained, reason);
    sb.emit('player:xpGained', p, gained, reason, s.xp);
    if (!opts.silent) p.push('sb-leveling:xp', capped ? { amount: gained, reason, capped: true } : { amount: gained, reason });
    push(p);
    if (s.level > from) levelUp(p, from, s.level);
    return { gained, level: s.level, levelsGained: s.level - from, ...capInfo };
  };

  /** The Hall of Fame from the table, reused for a few seconds (everyone opening /level at once is one read). */
  const fameRows = async (limit: number) => {
    if (fameCache && fameCache.limit >= limit && now() - fameCache.at < FAME_CACHE_MS) return fameCache.rows;
    const rows = await db.selectFrom('sb_leveling as l')
      .innerJoin('sb_characters as c', 'c.citizen_id', 'l.citizen_id')
      .select(['l.citizen_id', 'l.name', 'l.xp'])
      .where('c.deleted_at', 'is', null)
      .orderBy('l.xp', 'desc')
      .limit(limit)
      .execute();
    fameCache = { at: now(), limit, rows: rows.map((r: any) => ({ citizenId: String(r.citizen_id), name: String(r.name), xp: Number(r.xp) })) };
    return fameCache.rows;
  };

  const api: SpellBoxLevelingApi = {
    get: (p) => info(p),
    level: (p) => read(p).level,
    addXp: (p, amount, reason, opts = {}) => give(p, amount, reason, opts),
    xpLeft: (p, source, hourlyCap) => capRoom(p.citizenId, String(source).slice(0, 64), hourlyCap),
    touch(p) { if (p && typeof p.source === 'number') acted(p.source); },
    removeXp(p, rawAmount, reason) {
      const s = read(p);
      const from = s.level;
      // Anything that isn't a number takes nothing: NaN here used to wipe the character's XP.
      const amount = typeof rawAmount === 'number' && Number.isFinite(rawAmount) ? Math.max(0, Math.round(rawAmount)) : 0;
      s.xp = Math.max(0, s.xp - amount);
      s.level = curve.levelFor(s.xp);
      write(p, s);
      mark(p, s);
      if (amount) remember(p.citizenId, -amount, reason);
      push(p);
      if (s.level !== from) sb.emit('player:levelChanged', p, s.level, from);
      return { level: s.level };
    },
    setLevel(p, level, reason) {
      const s = read(p);
      const from = s.level;
      // Not a number: nothing changes (it used to drop them to the start of their level).
      if (typeof level !== 'number' || !Number.isFinite(level)) return { level: from };
      const to = Math.max(1, Math.min(config.maxLevel, Math.floor(level)));
      s.xp = curve.xpFor(to);
      s.level = to;
      write(p, s);
      mark(p, s);
      remember(p.citizenId, 0, reason);
      push(p);
      if (to !== from) {
        sb.emit('player:levelChanged', p, to, from);
        if (to > from) celebrate(p, from, to, [reason]);
      }
      return { level: to };
    },
    xpFor: (level) => curve.xpFor(level),
    levelFor: (xp) => curve.levelFor(xp),
    title,
    addModifier(m) { modifiers.add(m); return () => { modifiers.delete(m); }; },
    onLevelUp(h) { levelHandlers.add(h); return () => { levelHandlers.delete(h); }; },
    isAway: (p) => activity.isAway(p.source),
    async lookup(citizenId) {
      const live = sb.getPlayerByCitizenId(citizenId);
      if (live) { const s = read(live); return { level: s.level, xp: s.xp, activeMinutes: s.minutes }; }
      await flush(citizenId);
      const row = await db.selectFrom('sb_leveling').selectAll().where('citizen_id', '=', citizenId).executeTakeFirst();
      if (row) return { level: curve.levelFor(Number(row.xp)), xp: Number(row.xp), activeMinutes: Number(row.minutes) };
      return (await sb.characters.lookup(citizenId)) ? { level: 1, xp: 0, activeMinutes: 0 } : null;
    },
    async top(limit = 10) {
      // The table can be a few minutes behind for people in play, so their live numbers are laid
      // over it, rather than writing everyone's row out first every time someone asks.
      const n = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 10)));
      const byId = new Map((await fameRows(n)).map((r) => [r.citizenId, { ...r }]));
      for (const p of sb.getPlayers()) {
        const s = read(p);
        const there = byId.get(p.citizenId);
        if (!there || s.xp >= there.xp) byId.set(p.citizenId, { citizenId: p.citizenId, name: name(p), xp: s.xp });
      }
      return [...byId.values()].sort((a, b) => b.xp - a.xp).slice(0, n)
        .map((r) => ({ citizenId: r.citizenId, name: r.name, level: curve.levelFor(r.xp), xp: r.xp }));
    },
    celebrate: (p, from, to, lines) => celebrate(p, from, to, lines),
  };

  /* ---------------- the minute ---------------- */

  const setAway = (p: SpellBoxPlayer, away: boolean) => {
    sb.emit('player:awayChanged', p, away);
    push(p);
  };

  const tick = async () => {
    for (const p of sb.getPlayers()) {
      const verdict = activity.minute(p.source, (() => { try { return world?.where(p.source) ?? null; } catch { return null; } })());
      if (verdict.counted) give(p, config.xpPerMinute, TIME_REASON, { silent: true }, 1);
      if (verdict.changed) setAway(p, verdict.away);
    }
    minuteCount++;
    if (minuteCount % 5 === 0) await flush();
  };
  let minuteCount = 0;
  sb.every(60_000, () => { void tick(); });

  /* ---------------- signals ---------------- */

  const acted = (source: number) => {
    if (!activity.act(source)) return;
    const p = sb.getPlayer(source);
    if (p) setAway(p, false);
  };
  world?.onAction((source) => acted(source));
  try { world?.onVoice?.((source, talking) => activity.voice(source, !!talking)); } catch { /* a game without voice events */ }
  for (const event of ['player:itemUsed', 'player:lessonPassed', 'player:appearanceChanged', 'player:dutyChanged', 'player:spellLearned', 'player:sorted'] as const) {
    sb.on(event, (p: SpellBoxPlayer) => { if (p?.source !== undefined) acted(p.source); });
  }

  sb.callbacks.register('sb-leveling:pulse', (p, input) => {
    if (activity.pulse(p.source, cleanPulse(input))) setAway(p, false);
    return true;
  }, { perSecond: 1 });

  sb.callbacks.register('sb-leveling:open', (p) => ({
    info: info(p), name: name(p), house: p.data.school.house, stage: p.data.stage,
    recent: (recent.get(p.citizenId) ?? []).map((r) => (r.reason === TIME_REASON ? { ...r, reason: p.t('leveling.reason.time') } : r)),
    ladder: titleSteps.filter(([at]) => at <= config.maxLevel).map(([level]) => ({ level, title: titleFor(p.source, level) })),
    xpPerMinute: config.xpPerMinute, now: now(),
  }));
  sb.callbacks.register('sb-leveling:top', async () => api.top(10));
  /** The Hall of Fame tab: the top ten, with titles, and where the asker stands. */
  sb.callbacks.register('sb-leveling:fame', async (p) => {
    const rows = await api.top(10);
    const mine = read(p);
    let place: number | null = rows.findIndex((r) => r.citizenId === p.citizenId) + 1 || null;
    if (!place) {
      try {
        const ahead = await db.selectFrom('sb_leveling as l')
          .innerJoin('sb_characters as c', 'c.citizen_id', 'l.citizen_id')
          .select((eb: any) => eb.fn.countAll().as('n'))
          .where('c.deleted_at', 'is', null)
          .where('l.xp', '>', mine.xp)
          .where('l.citizen_id', '!=', p.citizenId)
          .executeTakeFirst();
        place = Number(ahead?.n ?? 0) + 1;
      } catch { place = null; }
    }
    return {
      rows: rows.map((r) => ({ name: r.name, level: r.level, xp: r.xp, title: titleFor(p.source, r.level), me: r.citizenId === p.citizenId })),
      me: { place, level: mine.level, xp: mine.xp, title: titleFor(p.source, mine.level) },
    };
  }, { perSecond: 1 });

  sb.on('player:loaded', async (p: SpellBoxPlayer) => {
    activity.start(p.source);
    told.delete(p.source);
    const raw = p.metadata.get<Partial<Saved>>(KEY);
    const fromCharacter = parse(raw);
    // They may have left between two batches: what we still hold from their last visit (this
    // run of the server), or else their leaderboard row, can be further along than the character.
    let best = fromCharacter;
    const left = parked.get(p.citizenId);
    parked.delete(p.citizenId);
    live.delete(p.citizenId);
    if (left) {
      if (left.xp > best.xp) best = { ...left };
    } else {
      try {
        const row = await db.selectFrom('sb_leveling').select(['xp', 'minutes']).where('citizen_id', '=', p.citizenId).executeTakeFirst();
        if (row && Number(row.xp) > best.xp) best = parse({ xp: Number(row.xp), minutes: Math.max(Number(row.minutes), best.minutes) });
      } catch (e) { log.warn(`couldn't read the leaderboard row for ${p.citizenId}: ${(e as Error).message}`); }
      if (sb.getPlayerByCitizenId(p.citizenId)?.source !== p.source) return; // gone again while we looked
      // Anything earned while we looked is added on top.
      const meanwhile = read(p);
      if (best !== fromCharacter) best = parse({ xp: best.xp + Math.max(0, meanwhile.xp - fromCharacter.xp), minutes: best.minutes + Math.max(0, meanwhile.minutes - fromCharacter.minutes) });
      else best = meanwhile;
    }
    read(p);
    // First visit, catching up, or the curve changed since they last played: put it right quietly.
    if (!raw || raw.level !== best.level || best.xp !== fromCharacter.xp || best.minutes !== fromCharacter.minutes) write(p, best);
    mark(p, best);
    push(p);
  });
  sb.on('player:unloaded', (citizenId: string, source: number) => {
    activity.stop(source);
    told.delete(source);
    recent.delete(citizenId);
    // Kept (it's three numbers) so coming straight back picks up exactly where they left off.
    const l = live.get(citizenId);
    if (l) parked.set(citizenId, { ...l.s });
    live.delete(citizenId);
    void flush(citizenId);
  });

  /* ---------------- commands ---------------- */

  const say = (source: number, msg: string) => sb.sendChat(source, msg);

  sb.commands.register('level', { help: 'leveling.help.level' }, (p) => {
    p!.push('sb-leveling:panel', {});
  });

  sb.commands.register('givexp', { help: '/givexp <id> <amount> [reason]', permission: ADMIN }, (_p, args, source) => {
    const [target, n, ...why] = args;
    const p = sb.findPlayer(target);
    const amount = Number(n);
    if (!p || !Number.isFinite(amount) || amount === 0) return say(source, 'Usage: /givexp <id> <amount> [reason] (negative takes XP away)');
    const reason = why.join(' ').slice(0, 60) || 'A gift from the staff';
    if (amount > 0) {
      const r = api.addXp(p, amount, reason, { skipModifiers: true });
      say(source, `${name(p)}: +${r.gained} XP, now level ${r.level}.`);
    } else {
      const r = api.removeXp(p, -amount, reason);
      say(source, `${name(p)}: ${amount} XP, now level ${r.level}.`);
    }
  });

  sb.commands.register('setlevel', { help: '/setlevel <id> <level>', permission: ADMIN }, (_p, args, source) => {
    const p = sb.findPlayer(args[0]);
    const level = Number(args[1]);
    if (!p || !Number.isInteger(level)) return say(source, `Usage: /setlevel <id> <level 1-${config.maxLevel}>`);
    const r = api.setLevel(p, level, 'Set by staff');
    say(source, `${name(p)} is now level ${r.level}.`);
  });

  sb.commands.register('levelfx', { help: '/levelfx [list | <number> | <path>]: try level-up effects on yourself', permission: ADMIN }, (p, args, source) => {
    const list = world ? world.effects() : [];
    const arg = args[0];
    if (arg === 'list') {
      if (!list.length) return say(source, "The game's effect catalog is empty here.");
      list.slice(0, 40).forEach((e, i) => say(source, `${i + 1}. ${e.name}  ${e.path}`));
      return say(source, 'Try one with /levelfx <number>, then put its path in celebration.effect in config/leveling.json.');
    }
    if (!p) return say(source, 'Pick a character first.');
    const pick = !arg ? effectPath : /^\d+$/.test(arg) ? list[Number(arg) - 1]?.path : arg;
    if (!pick && arg) return say(source, 'No effect with that number. /levelfx list shows them.');
    const lvl = read(p).level;
    celebrate(p, Math.max(1, lvl - 1), lvl, ['This is only a preview'], pick ?? '');
    say(source, pick ? `Playing ${pick}` : 'No effect set: just the screen.');
  });

  sb.commands.register('leveltop', { help: 'leveling.help.leveltop' }, async (_p, _a, source) => {
    const top = await api.top(10);
    if (!top.length) return say(source, sb.i18n.t(source, 'leveling.top.empty'));
    say(source, sb.i18n.t(source, 'leveling.top.title'));
    top.forEach((r, i) => say(source, `${i + 1}. ${r.name}  ${sb.i18n.t(source, 'leveling.top.level', { level: r.level })}  (${titleFor(source, r.level)})`));
  });

  log.info(`levels 1-${config.maxLevel}, ${config.hoursToMax} hours of play to the top, ${config.xpPerMinute} XP a minute`);
  return { api, tick, config };
}
