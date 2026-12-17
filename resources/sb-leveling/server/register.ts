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
  /** Real things players do that the game tells the server about (commands, casts, loot, doors...). */
  onAction(handler: (source: number, what: string) => void): void;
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

  const read = (p: SpellBoxPlayer): Saved => {
    const raw = p.metadata.get<Partial<Saved>>(KEY);
    const xp = typeof raw?.xp === 'number' && raw.xp >= 0 ? Math.floor(raw.xp) : 0;
    const minutes = typeof raw?.minutes === 'number' && raw.minutes >= 0 ? Math.floor(raw.minutes) : 0;
    return { level: curve.levelFor(xp), xp, minutes };
  };
  const write = (p: SpellBoxPlayer, s: Saved) => p.metadata.set(KEY, { level: s.level, xp: s.xp, minutes: s.minutes });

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
  const push = (p: SpellBoxPlayer) => p.push('sb-leveling:state', {
    info: info(p),
    settings: { bar: config.bar, chime: config.celebration.chime, glow: config.celebration.glow, mirror: config.native.mirror },
  });

  /* ---------------- leaderboard rows ---------------- */

  const dirty = new Map<string, { name: string; level: number; xp: number; minutes: number }>();
  const mark = (p: SpellBoxPlayer, s: Saved) => dirty.set(p.citizenId, { name: name(p), level: s.level, xp: s.xp, minutes: s.minutes });
  const flush = async (only?: string) => {
    const rows = only ? (dirty.has(only) ? [[only, dirty.get(only)!] as const] : []) : [...dirty.entries()];
    for (const [citizenId, r] of rows) {
      dirty.delete(citizenId);
      try {
        const values = { name: r.name.slice(0, 80), level: r.level, xp: r.xp, minutes: r.minutes, updated_at: new Date(now()).toISOString() };
        const there = await db.selectFrom('sb_leveling').select('citizen_id').where('citizen_id', '=', citizenId).executeTakeFirst();
        if (there) await db.updateTable('sb_leveling').set(values).where('citizen_id', '=', citizenId).execute();
        else await db.insertInto('sb_leveling').values({ citizen_id: citizenId, ...values }).execute();
      } catch (e) {
        log.error(`couldn't save the leaderboard row for ${citizenId}`, e);
      }
    }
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

  /* ---------------- the API ---------------- */

  const api: SpellBoxLevelingApi = {
    get: (p) => info(p),
    level: (p) => read(p).level,
    addXp(p, amount, reason, opts = {}) {
      const s = read(p);
      let gained = Number.isFinite(amount) ? amount : 0;
      if (!opts.skipModifiers) {
        for (const m of modifiers) {
          try { const v = m(p, gained, reason); if (typeof v === 'number' && Number.isFinite(v)) gained = v; }
          catch (e) { sb.errors.report(e, { resource: 'sb-leveling', context: 'an XP modifier' }); }
        }
      }
      gained = Math.max(0, Math.round(gained));
      if (!gained) return { gained: 0, level: s.level, levelsGained: 0 };
      const from = s.level;
      s.xp += gained;
      s.level = curve.levelFor(s.xp);
      write(p, s);
      mark(p, s);
      remember(p.citizenId, gained, reason);
      sb.emit('player:xpGained', p, gained, reason, s.xp);
      if (!opts.silent) p.push('sb-leveling:xp', { amount: gained, reason });
      push(p);
      if (s.level > from) levelUp(p, from, s.level);
      return { gained, level: s.level, levelsGained: s.level - from };
    },
    removeXp(p, amount, reason) {
      const s = read(p);
      const from = s.level;
      s.xp = Math.max(0, s.xp - Math.max(0, Math.round(amount)));
      s.level = curve.levelFor(s.xp);
      write(p, s);
      mark(p, s);
      remember(p.citizenId, -Math.round(amount), reason);
      push(p);
      if (s.level !== from) sb.emit('player:levelChanged', p, s.level, from);
      return { level: s.level };
    },
    setLevel(p, level, reason) {
      const s = read(p);
      const from = s.level;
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
      await flush();
      const rows = await db.selectFrom('sb_leveling as l')
        .innerJoin('sb_characters as c', 'c.citizen_id', 'l.citizen_id')
        .select(['l.citizen_id', 'l.name', 'l.xp'])
        .where('c.deleted_at', 'is', null)
        .orderBy('l.xp', 'desc')
        .limit(Math.max(1, Math.min(100, Math.floor(limit))))
        .execute();
      return rows.map((r: any) => ({ citizenId: String(r.citizen_id), name: String(r.name), level: curve.levelFor(Number(r.xp)), xp: Number(r.xp) }));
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
      if (verdict.counted) {
        const s = read(p);
        s.minutes += 1;
        write(p, s);
        api.addXp(p, config.xpPerMinute, TIME_REASON, { silent: true });
      }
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
    xpPerMinute: config.xpPerMinute,
  }));
  sb.callbacks.register('sb-leveling:top', async () => api.top(10));

  sb.on('player:loaded', (p: SpellBoxPlayer) => {
    activity.start(p.source);
    const raw = p.metadata.get<Partial<Saved>>(KEY);
    const s = read(p);
    // First visit, or the curve changed since they last played: put the stored level right quietly.
    if (!raw || raw.level !== s.level) write(p, s);
    mark(p, s);
    push(p);
  });
  sb.on('player:unloaded', (citizenId: string, source: number) => {
    activity.stop(source);
    recent.delete(citizenId);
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
