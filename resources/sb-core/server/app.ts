import { z } from 'zod';
import { SPELLBOX_VERSION, type ItemSlot, type NewCharacterInput, type SpellBoxServerApi, type Unsubscribe } from '@spellbox/sdk';
import { coreConfigSchema, gangsSchema, itemsSchema, jobsSchema, type CoreConfig } from './config-schema.js';
import { defaultCore, defaultGangs, defaultItems, defaultJobs } from './defaults.js';
import type { Host } from './host.js';
import { Bus } from './kernel/bus.js';
import { Callbacks } from './kernel/callbacks.js';
import { Commands } from './kernel/commands.js';
import { loadConfig } from './kernel/config.js';
import { ConsoleCommands } from './kernel/console.js';
import { LogFeed } from './kernel/log-feed.js';
import { registerFocusReports } from './core/focus-reports.js';
import path from 'node:path';
import { coreMigrations, createSqlBridge, databaseHealth, migrate, openDatabase, type DB } from './kernel/db.js';
import { Hints, need, showValue } from './kernel/guard.js';
import { Modules, startupSummary } from './core/summary.js';
import { createLogger, type Logger } from './kernel/log.js';
import { Permissions } from './kernel/permissions.js';
import { RateLimiter } from './kernel/ratelimit.js';
import { Accounts } from './core/accounts.js';
import { registerBuiltinCommands } from './core/builtin-commands.js';
import { buildDefinitions, validateDefinitions, ensureBosses } from './core/definitions.js';
import type { Player } from './core/player.js';
import { Players } from './core/players.js';
import { npcLookAllowed, npcLookChoices } from './core/npc-looks.js';
import { CharacterRepository } from './core/repository.js';
import { UiBridge } from './core/ui-bridge.js';
import { ErrorReporter } from './core/errors.js';
import { registerErrorCommands } from './core/error-commands.js';
import { ServerCounter } from './core/server-counter.js';
import { mismatchedVersions } from './core/versions.js';
import { definitionLabels, I18n } from './core/i18n.js';
import { locales as coreLocales } from '../locales/index.js';

/** Set once for the whole framework: `pnpm set-version <x.y.z>` (scripts/version.mjs). */
export const VERSION = SPELLBOX_VERSION;

/** Who counts as staff for the error box: full server errors, and the boxes when only staff see them. */
export const ERRORS_PERMISSION = 'admin.errors';

export interface SpellBox {
  api: SpellBoxServerApi;
  players: Players;
  accounts: Accounts;
  commands: Commands;
  callbacks: Callbacks;
  config: CoreConfig;
  db: DB;
  errors: ErrorReporter;
  counter: ServerCounter;
  i18n: I18n;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Replace config/core.json (tests). */
  config?: unknown;
  logSink?: (line: string) => void;
  random?: () => number;
  /** Run deferred work (debounced saves) with this instead of setTimeout (tests). */
  schedule?: (fn: () => void, ms: number) => void;
  /** Clock for lockouts (tests). */
  now?: () => number;
  /** The pause between tries of a save that failed (tests make it instant). */
  wait?: (ms: number) => Promise<void>;
  /** Used by the server counter instead of the global fetch (tests). */
  fetch?: typeof globalThis.fetch;
}

const newCharacter = z.object({
  firstName: z.string().max(40),
  lastName: z.string().max(40),
  birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  gender: z.enum(['male', 'female']).optional(),
  nationality: z.string().max(40).optional(),
  matureStudent: z.boolean().optional(),
  house: z.enum(['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin', 'Unaffiliated']).optional(),
  // Cleaned field by field in Players.create (core/appearance.ts); anything odd is just dropped.
  appearance: z.unknown().optional(),
  npcLook: z.string().max(64).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export async function startSpellBox(gameHost: Host, options: StartOptions = {}): Promise<SpellBox> {
  // Every error logged from here on also goes to the error reporter, once it exists.
  const tap: { onError?: (scope: string, msg: string, rest: unknown[]) => void } = {};
  // Every line also goes to the log feed (sb.logs), which staff tools read.
  const feed = new LogFeed();
  const out = options.logSink ?? ((line: string) => console.log(line));
  const sink = (line: string) => { feed.push(line); out(line); };
  const boot = createLogger('sb-core', 'info', sink);
  const config = options.config !== undefined
    ? coreConfigSchema.parse(options.config)
    : loadConfig(gameHost.resourceDir, 'core', coreConfigSchema, defaultCore, boot);
  const log: Logger = createLogger('sb-core', config.logLevel, sink, tap);
  log.info(`Spell-Box ${VERSION} starting on ArcaneMP ${gameHost.hostVersion}`);
  const behind = mismatchedVersions(gameHost.resourceDir, VERSION);
  if (behind.length) {
    log.warn(`these resources aren't Spell-Box ${VERSION}: ${behind.map((r) => `${r.name} (${r.version})`).join(', ')}. `
      + 'Update every sb-* folder from the same release (dist/ and package.json) so they match.');
  }

  const defs = buildDefinitions({
    items: loadConfig(gameHost.resourceDir, 'items', itemsSchema, defaultItems, log),
    jobs: loadConfig(gameHost.resourceDir, 'jobs', jobsSchema, defaultJobs, log),
    gangs: loadConfig(gameHost.resourceDir, 'gangs', gangsSchema, defaultGangs, log),
  });
  const problems = validateDefinitions(defs, config.jobs.default, config.jobs.defaultGang);
  if (problems.length) throw new Error(`config problems:\n  - ${problems.join('\n  - ')}`);
  const bossed = ensureBosses(defs, config.jobs.default, config.jobs.defaultGang);
  if (bossed.length) log.info(`gave the boss menu to the top grade of: ${bossed.join(', ')} (every workplace needs someone in charge)`);

  const db = await openDatabase(config.database, gameHost.resourceDir, log.child('db'));
  await migrate(db, 'core', coreMigrations(config.database.driver), log.child('db'));
  const bridge = createSqlBridge(db, { log: log.child('db') });
  const hints = new Hints(log.child('api'));

  const bus = new Bus(log.child('bus'));
  const i18n = new I18n(gameHost, config.language, log.child('i18n'));
  i18n.register('sb-core', coreLocales);
  i18n.registerLabels(definitionLabels(defs));
  i18n.onChange((source, lang) => bus.emit('player:languageChanged', source, lang));
  const perms = new Permissions(db, config.permissions.roles, config.permissions.owners);
  const limiter = new RateLimiter();
  // A page asks for a language with every click on the picker: a few a second is plenty.
  i18n.allow = (source) => limiter.take(`${source}:lang`, 1, 4);
  // Everything below sees signed-in players only, by their Spell-Box id (see core/accounts.ts).
  const accounts = new Accounts(gameHost, db, config, perms, limiter, log.child('accounts'), i18n, options.now);
  const host = accounts.host;
  const repo = new CharacterRepository(db, config.database.driver, {
    log: log.child('save'),
    journalFile: path.join(gameHost.resourceDir, 'unsaved-characters.json'),
    ...(options.wait ? { retryWaitMs: 0 } : {}),
  });
  // Changes the last run couldn't get into the database (it was down when characters left) go in before anyone plays.
  const recovered = await repo.recover();
  if (recovered.found) {
    if (recovered.left) log.warn(`${recovered.left} of ${recovered.found} character save(s) from the last run still can't be written; those characters can't be played until the database takes them (tried again every minute)`);
    else log.info(`wrote ${recovered.found} character save(s) the last run couldn't get into the database`);
  }
  const uiBridge = new UiBridge(host);
  const schedule = options.schedule ?? ((fn, ms) => { setTimeout(fn, ms); });
  const players = new Players(repo, config, defs, bus, perms, log.child('players'), {
    logMoney: (c, a, d, b, r) => { repo.logMoney(c, a, d, b, r).catch((e) => log.error(`money log row for ${c} (${a} ${d > 0 ? '+' : ''}${d}, "${r}") could not be written`, e)); },
    schedule,
    ...(options.wait ? { wait: options.wait } : {}),
    hint: (m) => hints.once(m),
    ask: (s, k, p, t) => uiBridge.ask(s, k, p, t),
    t: (s, key, vars) => i18n.t(s, key, vars),
    label: (s, key, configured) => i18n.label(s, key, configured),
    language: (s) => i18n.language(s),
    dropPlayer: (s) => uiBridge.dropPlayer(s),
  }, options.random);

  const errors = new ErrorReporter(gameHost, config, limiter, sink, {
    session: (s) => accounts.get(s)?.sessionId,
    spellboxId: (s) => accounts.get(s)?.spellboxId ?? null,
    citizenId: (s) => players.get(s)?.citizenId ?? null,
    isStaff: (hp) => { const signed = host.getPlayer(hp.id); return !!signed && perms.has(signed.accountId, ERRORS_PERMISSION); },
    t: (s, key) => i18n.t(s, key),
  }, VERSION, options.now);
  const reportError = (e: unknown, source: number | undefined, context: string) => { errors.report(e, { ...(source !== undefined ? { source } : {}), context }); };
  tap.onError = (scope, msg, rest) => errors.logged(scope, msg, rest);
  bus.reportError = reportError;

  const modules = new Modules(gameHost.resourceDir);
  const callbacks = new Callbacks(host, (s) => players.get(s), limiter, log.child('callbacks'), reportError);
  const commands = new Commands(host, (s) => players.get(s), perms, log.child('commands'), reportError, (s, key) => i18n.maybe(s, key),
    // Nobody types four commands a second; a script on a tampered client does.
    (s) => limiter.take(`${s}:chat-command`, 4, 12));
  const consoleCmds = new ConsoleCommands(host, log.child('console'));
  const stats = (): string[] => {
    const q = repo.stats();
    const mem = process.memoryUsage();
    const dbh = databaseHealth(db);
    const pool = dbh.pool();
    const heldNow = bridge.stats();
    return [
      `${players.all().length} character(s) in play, ${host.getPlayers().length} signed in, ${gameHost.getPlayers().length} connected`,
      `database: ${dbh.describe}${pool ? `, ${pool.open - pool.idle} of ${pool.limit} connection(s) busy, ${pool.waiting} quer${pool.waiting === 1 ? 'y' : 'ies'} waiting for one` : ''}`
        + `, ${dbh.slowQueries} slow quer${dbh.slowQueries === 1 ? 'y' : 'ies'}, waited for a free connection ${dbh.waited} time(s), ${heldNow.held} held by resources (${heldNow.reclaimed} taken back)`,
      `saves: ${q.saves.items} written in ${q.saves.batches} batch(es), ${q.saves.failed} failed, ${q.saves.pending} waiting, slowest batch ${q.saves.slowestMs} ms, ${q.retries} retried write(s), ${q.stranded} character(s) with changes waiting for the database`,
      `money log: ${q.moneyLog.items} row(s) in ${q.moneyLog.batches} insert(s), ${q.moneyLog.failed} failed, ${q.moneyLog.pending} waiting, ${q.moneyLog.pruned} old row(s) pruned`,
      `rate limits: ${limiter.size} bucket(s) held, ${bus.size} event listener(s), ${timers.size} timer(s)`,
      `memory: ${Math.round(mem.heapUsed / 1048576)} MB heap of ${Math.round(mem.heapTotal / 1048576)} MB`,
    ];
  };
  registerBuiltinCommands(host, commands, consoleCmds, players, defs, log.child('console'), i18n, (s) => accounts.get(s)?.sessionId, stats);
  accounts.registerCommands(commands, consoleCmds);
  errors.registerConsole(consoleCmds);
  registerErrorCommands(host, commands, i18n);
  registerFocusReports(gameHost, consoleCmds, limiter, log.child('focus'), { session: (s) => accounts.get(s)?.sessionId, resolve: (t) => accounts.resolve(t) });

  /* ---- usable items ---- */
  const usable = new Map<string, (p: Player, slot: ItemSlot) => boolean | void | Promise<boolean | void>>();
  // One use at a time per character: two quick clicks on your last potion must not drink it twice.
  const using = new WeakSet<Player>();
  const useItem = async (player: Player, slotNo: number): Promise<boolean> => {
    if (using.has(player)) return false;
    const slot = player.data.items.find((s) => s.slot === slotNo);
    if (!slot) return false;
    const def = defs.items[slot.name];
    const handler = usable.get(slot.name);
    if (!def?.usable || !handler) return false;
    using.add(player);
    try {
      const result = await handler(player, { ...slot, metadata: { ...slot.metadata } });
      if (result === false) return false;
      // The handler can await; if the item is gone by now (dropped, given away) the use doesn't count.
      if (def.consume) {
        // Take it from the slot that was used, unless it moved while the handler ran.
        const still = player.data.items.find((s) => s.slot === slotNo && s.name === slot.name);
        if (!(still ? player.items.take(slotNo, 1) : player.items.remove(slot.name, 1))) return false;
      }
      bus.emit('player:itemUsed', player, slot.name);
      return true;
    } finally {
      using.delete(player);
    }
  };
  callbacks.register('spellbox:useItem', (player, slotNo: number) => useItem(player as Player, slotNo),
    { validate: (i) => z.number().int().min(1).max(40).parse(i), perSecond: 4 });

  /* ---- timers that die with the core ---- */
  const timers = new Set<Unsubscribe>();
  /** Counts other resources stopping, so a timer one of them left behind can be told from one with a bug. */
  let stopEpoch = 0;
  const every = (ms: number, fn: () => void): Unsubscribe => {
    const born = stopEpoch;
    let failures = 0;
    const stop = host.setInterval(() => {
      try { fn(); failures = 0; } catch (e) {
        failures++;
        // Failing every time since a resource stopped: it was that resource's, and nobody is left to stop it.
        // The game says so itself when the function's resource is gone: no need to try four more times.
        const gone = /resource that has stopped/i.test(String((e as Error)?.message ?? e));
        if (gone || (born < stopEpoch && failures >= 5)) {
          cancel();
          if (gone) { log.info('stopped a timer left behind by a resource that was stopped or restarted'); return; }
          log.warn(`stopped a timer that failed ${failures} times in a row since a resource stopped (${(e as Error)?.message ?? e}); it belonged to a resource that was stopped or restarted without sb-core`);
          return;
        }
        log.error('timer failed', e);
      }
    }, ms);
    const cancel = () => { stop(); timers.delete(stop); };
    timers.add(stop);
    return cancel;
  };
  const saveLog = log.child('save');
  every(60_000, () => {
    // First whatever a character left behind unsaved, then everyone in play.
    repo.settleAll().catch((e) => saveLog.error('writing changes left behind failed', e));
    players.saveAll().then(({ saved, failed, ms }) => {
      if (!saved) return;
      if (failed) saveLog.warn(`${failed} of ${saved} character save(s) didn't go through; they stay in memory and are tried again (see the error above for why)`);
      // A full server should save in well under a second. Much slower means the database is struggling.
      if (ms > 5_000) saveLog.warn(`saving ${saved} character(s) took ${(ms / 1000).toFixed(1)} s; the database is slow to answer (check its load and connectionLimit)`);
      else saveLog.debug(`saved ${saved} character(s) in ${ms} ms`);
    }).catch((e) => saveLog.error('the minute save failed', e));
  });
  // Rate limit buckets that have filled up again are the same as none at all.
  every(60_000, () => { limiter.sweep(); accounts.sweep(); });
  // Connections other resources hold: one that was forgotten is reported, then taken back.
  every(15_000, () => { bridge.sweep(); });

  /* ---- the money log doesn't have to grow forever ---- */
  if (config.economy.moneyLogDays > 0) {
    const prune = () => {
      repo.pruneMoneyLog(config.economy.moneyLogDays)
        .then((n) => { if (n) saveLog.info(`money log: removed ${n} row(s) older than ${config.economy.moneyLogDays} day(s)`); })
        .catch((e) => saveLog.warn(`could not prune the money log: ${(e as Error).message}`));
    };
    schedule(prune, 60_000); // not during start-up, when everything else wants the database
    every(60 * 60_000, prune);
  }

  /* ---- the public server count (opt out in core.json) ---- */
  const counter = new ServerCounter({
    enabled: config.counter.enabled,
    url: config.counter.url,
    resourceDir: gameHost.resourceDir,
    version: VERSION,
    playerCount: () => gameHost.getPlayers().length,
    log: log.child('counter'),
    ...(options.now ? { now: options.now } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  if (counter.active) {
    log.info('This server is counted on the public Spell-Box server count (anonymous: a random id, the version and a rough player count). To opt out, set "counter": { "enabled": false } in config/core.json.');
    every(5 * 60_000, () => counter.tick());
  }

  /* ---- player lifecycle ---- */
  host.onPlayerConnected((hp) => { players.connected(hp).catch((e) => log.error(`connect for ${hp.accountId} failed`, e)); });
  host.onAppearanceChanged((hp, look) => players.appearanceChanged(hp.id, look));
  host.onPlayerDisconnected((hp) => {
    limiter.forget(`${hp.id}:`);
    players.disconnected(hp).catch((e) => log.error(`disconnect for ${hp.accountId} failed`, e));
  });

  const hostPlayer = (source: number) => {
    const hp = host.getPlayer(source);
    if (!hp) throw new Error(`no connected player with id ${source}`);
    return hp;
  };
  // What the creator may offer everyone. Empty unless the owner lists some (characters.npcLooks.creator).
  const characterOptions: Record<string, unknown> = {};
  const creatorNpcLooks = npcLookChoices(config.characters.npcLooks, 'creator');
  if (creatorNpcLooks.length) characterOptions.npcLooks = creatorNpcLooks;

  const api: SpellBoxServerApi = {
    version: VERSION,
    getPlayer: (s) => {
      if (typeof s !== 'number') hints.once(`sb.getPlayer(${showValue(s)}): expects the game's connection number (a number). For an id someone typed (session number, SB-id, citizen id) use sb.findPlayer(), for a citizen id sb.getPlayerByCitizenId().`);
      return players.get(s);
    },
    getPlayerByCitizenId: (id) => players.getByCitizenId(id),
    findPlayer: (target) => {
      const t = String(target ?? '').trim();
      if (!t) return undefined;
      const source = accounts.resolve(t);
      return source !== undefined ? players.get(source) : players.getByCitizenId(t.toUpperCase());
    },
    getPlayers: () => players.all(),
    getConnected: () => host.getPlayers().map((hp) => hp.id),
    accounts: {
      get: (source) => accounts.get(source),
      resolve: (target) => accounts.resolve(target),
      find: async (query) => (await accounts.find(query))?.spellbox_id,
      loginEnabled: accounts.loginEnabled,
      kick: (source, reason) => accounts.kick(source, reason),
      details: (source) => accounts.details(source),
      gate: (check) => accounts.gate(check),
      profile: (id) => accounts.profile(id),
      search: (query, limit) => accounts.search(query, limit),
    },
    on: (event: string, handler: (...args: any[]) => void) => {
      need.text('sb.on(event, handler)', 'event', event);
      need.fn(`sb.on("${event}", handler)`, 'handler', handler);
      return bus.on(event, handler);
    },
    emit: (event: string, ...args: unknown[]) => {
      need.text('sb.emit(event, ...args)', 'event', event);
      bus.emit(event, ...args);
    },
    push: (source, event, payload) => host.getPlayer(source)?.emit('spellbox:push', { event, payload: payload ?? null }),
    sendChat: (source, message) => host.getPlayer(source)?.sendChat(message),
    callbacks: {
      register: (name, handler, opts) => {
        const call = `sb.callbacks.register(${showValue(name)}, handler, options)`;
        need.text(call, 'name', name);
        need.fn(call, 'handler', handler);
        if (opts?.validate !== undefined) need.fn(call, 'options.validate', opts.validate);
        if (opts?.perSecond !== undefined) need.positive(call, 'options.perSecond', opts.perSecond);
        callbacks.register(name, handler, opts);
      },
      registerPreLogin: (name, handler, opts) => {
        const call = `sb.callbacks.registerPreLogin(${showValue(name)}, handler, options)`;
        need.text(call, 'name', name);
        need.fn(call, 'handler', handler);
        if (opts?.perSecond !== undefined) need.positive(call, 'options.perSecond', opts.perSecond);
        callbacks.registerPreLogin(name, handler, opts?.perSecond);
      },
    },
    characters: {
      list: (source) => players.list(hostPlayer(source)),
      create: async (source, input) => {
        const hp = hostPlayer(source);
        // What a client typed is theirs to get wrong: a refusal they can read, not a server error.
        const parsed = newCharacter.safeParse(input);
        if (!parsed.success) {
          const field = String(parsed.error.issues[0]?.path[0] ?? '');
          const cfg = config.characters;
          return { ok: false as const, reason: field === 'firstName' || field === 'lastName'
            ? i18n.t(source, 'core.characters.nameRules', { min: cfg.nameMinLength, max: cfg.nameMaxLength })
            : i18n.t(source, 'core.characters.badDetails') };
        }
        return players.create(hp, parsed.data as NewCharacterInput);
      },
      select: async (source, citizenId) => {
        need.text('sb.characters.select(source, citizenId)', 'citizenId', citizenId, 16);
        const r = await players.select(hostPlayer(source), citizenId);
        return r.ok ? { ok: true } : r;
      },
      remove: (source, citizenId) => players.delete(hostPlayer(source), citizenId),
      logout: (source) => players.unload(source),
      max: config.characters.maxCharacters,
      onCreate: (hook) => { need.fn('sb.characters.onCreate(hook)', 'hook', hook); players.onCreate(hook); },
      setOption: (key, value) => { characterOptions[key] = value; },
      options: () => ({ ...characterOptions }),
      lookup: (citizenId) => repo.lookup(citizenId),
      findByName: async (name) => (typeof name === 'string' ? repo.findByName(name) : []),
    },
    npcLooks: {
      enabled: config.characters.npcLooks.enabled,
      list: () => npcLookChoices(config.characters.npcLooks),
      creator: () => npcLookChoices(config.characters.npcLooks, 'creator'),
      isAllowed: (characterId) => npcLookAllowed(config.characters.npcLooks, characterId),
      preview: (source, characterId) => {
        // In play, the look on them is the saved one; this is only for the creator.
        if (players.get(source)) return false;
        if (characterId !== '' && !npcLookAllowed(config.characters.npcLooks, characterId, 'creator')) return false;
        try {
          const hp = hostPlayer(source);
          if (hp.getTransmog() !== characterId) hp.setTransmog(characterId);
          return true;
        } catch (e) {
          log.warn(`could not preview an NPC look for ${source}`, e);
          return false;
        }
      },
    },
    money: {
      history: (citizenId, limit = 10, account) => repo.moneyHistory(citizenId, Math.min(Math.max(1, limit), 100), typeof account === 'string' && account ? account : undefined),
      async addOffline(citizenId, account, amount, reason) {
        if (typeof citizenId !== 'string' || !citizenId) return false;
        // Under the character's lock: never while they're being loaded or their last save is on its way.
        return players.withCharacter(citizenId, async () => {
          const live = players.getByCitizenId(citizenId);
          if (live) return amount >= 0 ? live.money.add(account, amount, reason) : live.money.remove(account, -amount, reason);
          if (!config.economy.accounts.includes(account)) { hints.once(`sb.money.addOffline(..., ${showValue(account)}, ...): there is no such account. The accounts are: ${config.economy.accounts.join(', ')}.`); return false; }
          if (typeof amount !== 'number' || !Number.isFinite(amount)) { hints.once(`sb.money.addOffline(...): amount must be a number of Knuts, got ${showValue(amount)}. Use coins(galleons, sickles, knuts) to build one.`); return false; }
          if (Math.round(amount) === 0) return false;
          // Changes from their last visit that are still waiting for the database go in first.
          if (!(await repo.settle(citizenId))) return false;
          const r = await repo.adjustOfflineMoney(citizenId, account, Math.round(amount));
          if (!r) return false;
          // The coin has moved. A log line that won't write must not read as a failed payment,
          // or the caller refunds the sender while the other vault keeps it.
          try { await repo.logMoney(citizenId, r.account, Math.round(amount), r.balance, reason); }
          catch (e) { log.error(`money moved for ${citizenId} (${r.account} ${Math.round(amount)} Knuts, "${reason}") but the log line failed: ${(e as Error).message}`); }
          return true;
        });
      },
    },
    items: {
      get: (n) => defs.items[n],
      all: () => ({ ...defs.items }),
      define: (n, item) => {
        if (!/^[a-z0-9_]{1,48}$/.test(n)) { log.warn(`items.define("${n}"): use lowercase letters, numbers and _`); return false; }
        if (defs.items[n]) return false;
        const parsed = itemsSchema.safeParse({ [n]: item });
        if (!parsed.success) { log.warn(`items.define("${n}"): ${parsed.error.issues[0]?.message}`); return false; }
        defs.items[n] = { ...parsed.data[n]!, name: n };
        i18n.registerLabels(definitionLabels({ items: { [n]: defs.items[n]! }, jobs: {}, gangs: {} }));
        return true;
      },
      use: (player, slot) => {
        // From another resource a player arrives as a copy: find the real one it stands for.
        const live = players.get((player as { source?: number })?.source as number);
        if (!live) { hints.once('sb.items.use(player, slot): that player has no character in play (pass the player you got from sb.getPlayer)'); return Promise.resolve(false); }
        return useItem(live, slot);
      },
      useable: (n, h) => {
        need.text('sb.items.useable(name, handler)', 'name', n);
        need.fn(`sb.items.useable("${n}", handler)`, 'handler', h);
        if (!defs.items[n]?.usable) log.warn(`useable("${n}"): the item is missing or not marked usable in items.json`);
        usable.set(n, h as (p: Player, slot: ItemSlot) => boolean | void);
      },
    },
    jobs: {
      get: (n) => defs.jobs[n],
      all: () => ({ ...defs.jobs }),
      define: (n, job) => {
        if (typeof n !== 'string' || !/^[a-z0-9_]{1,48}$/.test(n)) { log.warn(`jobs.define("${n}"): use lowercase letters, numbers and _`); return false; }
        if (defs.jobs[n]) return false;
        const parsed = jobsSchema.safeParse({ [n]: job });
        if (!parsed.success) { log.warn(`jobs.define("${n}"): ${parsed.error.issues[0]?.message}`); return false; }
        defs.jobs[n] = parsed.data[n]!;
        ensureBosses({ items: {}, jobs: { [n]: defs.jobs[n]! }, gangs: {}, subjects: {} }, config.jobs.default, config.jobs.defaultGang);
        i18n.registerLabels(definitionLabels({ items: {}, jobs: { [n]: defs.jobs[n]! }, gangs: {} }));
        return true;
      },
      default: config.jobs.default,
    },
    gangs: { get: (n) => defs.gangs[n], all: () => ({ ...defs.gangs }), default: config.jobs.defaultGang },
    subjects: {
      get: (n) => defs.subjects[n],
      all: () => ({ ...defs.subjects }),
      register: (id, subject) => {
        const call = `sb.subjects.register(${showValue(id)}, subject)`;
        need.text(call, 'id', id, 48);
        need.object(call, 'subject', subject);
        need.text(call, 'subject.label', subject.label);
        defs.subjects[id] = subject;
        i18n.registerLabels({ [`school.subject.${id}`]: subject.label });
      },
    },
    i18n: {
      register: (resource, locales) => {
        need.text('sb.i18n.register(resource, locales)', 'resource', resource);
        need.object(`sb.i18n.register("${resource}", locales)`, 'locales', locales);
        i18n.register(resource, locales);
      },
      registerLabels: (labels) => i18n.registerLabels(labels),
      t: (target, key, vars) => i18n.t(target, key, vars),
      label: (target, key, configured) => i18n.label(target, key, configured),
      language: (source) => i18n.language(source),
      set: (source, lang) => i18n.set(source, lang),
      languages: () => i18n.languages(),
      default: i18n.fallback,
    },
    permissions: {
      has: (s, perm) => { const hp = host.getPlayer(s); return !!hp && perms.has(hp.accountId, perm); },
      hasAccount: (accountId, perm) => perms.check(accountId, perm),
      rolesOf: (accountId) => perms.rolesOfAccount(accountId),
      roles: () => JSON.parse(JSON.stringify(perms.defined)) as Record<string, string[]>,
      holders: () => perms.holders(),
      grant: (accountId, role, by) => perms.grant(accountId, role, by),
      revoke: (accountId, role) => perms.revoke(accountId, role),
    },
    commands: {
      register: (name, opts, handler) => {
        const call = `sb.commands.register(${showValue(name)}, options, handler)`;
        need.text(call, 'name', name, 32);
        if (!/^[a-z0-9_-]+$/i.test(name)) throw new TypeError(`${call}: a command name is letters, numbers, - and _ only${name.startsWith('/') ? ' (leave out the slash)' : ''}`);
        need.object(call, 'options', opts);
        if (typeof opts.help !== 'string') throw new TypeError(`${call}: options.help must be a string (what /help shows, or a locale key), got ${showValue(opts.help)}`);
        need.fn(call, 'handler', handler);
        commands.register(name, opts, handler as never);
      },
      list: (source) => commands.list(source),
    },
    console: {
      register: (command, handler) => {
        need.text('sb.console.register(command, handler)', 'command', command, 32);
        need.fn(`sb.console.register("${command}", handler)`, 'handler', handler);
        consoleCmds.register(command, handler);
      },
      run: (line) => consoleCmds.run(line),
      list: () => consoleCmds.list(),
    },
    logs: {
      recent: (limit) => feed.recent(limit),
      on: (handler) => feed.on(handler),
    },
    database: {
      // `db` and `migrate` only work inside sb-core. Other resources get their own versions from
      // the SDK, built on `execute` / `reserve` / `release` (see createSqlBridge).
      db,
      dialect: config.database.driver,
      migrate: (owner, migrations) => migrate(db, owner, migrations as never, log.child('db')),
      execute: (text, parameters, connection) => bridge.execute(text, parameters, connection),
      reserve: () => bridge.reserve(),
      release: (connection) => bridge.release(connection),
    },
    logger: (name) => {
      need.text('sb.logger(name)', 'name', name, 64);
      const l = createLogger(name, config.logLevel, sink, tap);
      return { debug: (m) => l.debug(m), info: (m) => l.info(m), warn: (m) => l.warn(m), error: (m, e) => (e === undefined ? l.error(m) : l.error(m, e)) };
    },
    every: (ms, fn) => {
      need.positive('sb.every(ms, fn)', 'ms', ms);
      need.fn(`sb.every(${ms}, fn)`, 'fn', fn);
      if (ms < 50) hints.once(`sb.every(${ms}, fn): that runs ${Math.round(1000 / ms)} times a second on the server for every resource that does it. Timers under 50 ms are run every 50 ms.`);
      return every(Math.max(50, ms), fn);
    },
    errors: {
      report: (error, opts = {}) => {
        // A resource that couldn't finish starting says so through reportServerError: it belongs in the start-up summary.
        if (opts.resource && opts.context === 'starting up') modules.fail(opts.resource, (error as Error)?.message ?? String(error));
        return errors.report(error, opts);
      },
      recent: (limit) => errors.recent(limit),
    },
  };
  host.registerExport('core', api);

  /* ---- which modules are running: one summary once they've had a moment to start ---- */
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;
  let summarised = false;
  const summarise = () => {
    summarised = true;
    for (const line of startupSummary({
      version: VERSION, hostVersion: gameHost.hostVersion, database: databaseHealth(db).describe, login: config.accounts.login,
      language: `${i18n.fallback}${config.language.choose ? ` (players can pick from ${i18n.available.length})` : ''}`,
      counts: { items: Object.keys(defs.items).length, jobs: Object.keys(defs.jobs).length, gangs: Object.keys(defs.gangs).length },
      modules: modules.report(), recovered,
    })) log[line.level](line.text);
  };
  const summariseSoon = (ms: number) => {
    if (summarised) return;
    clearTimeout(summaryTimer);
    summaryTimer = setTimeout(summarise, ms);
    summaryTimer.unref?.();
  };
  if (gameHost.onResourceStarted) {
    modules.tracked = true;
    const startedAt = Date.now();
    gameHost.onResourceStarted((name) => {
      modules.start(name);
      // Resources start one after another: wait for a quiet moment, but not for ever.
      if (!summarised) summariseSoon(Date.now() - startedAt > 30_000 ? 0 : 3_000);
      else if (name.startsWith('sb-')) log.info(`${name} started`);
    });
    gameHost.onResourceStopped?.((name) => {
      if (name === 'sb-core') return;
      // Whatever it added to the bus or the timers is dead weight from here on (see kernel/bus.ts).
      bus.resourceStopped();
      stopEpoch++;
      if (!name.startsWith('sb-')) return;
      modules.stop(name);
      log.info(`${name} stopped`);
    });
    summariseSoon(5_000);
  }
  consoleCmds.register('sbmodules', () => { summarise(); });

  // Players already online when the resource restarts sign in again (or go straight in with the
  // login screen off). Other resources pick them up with getConnected() or account:connected.
  accounts.start();
  log.info('Spell-Box core is ready');

  return {
    api, players, accounts, commands, callbacks, config, db, errors, counter, i18n,
    async stop() {
      for (const t of [...timers]) t();
      clearTimeout(summaryTimer);
      await players.settle();
      const { saved, stranded, ms } = await players.saveForShutdown();
      await repo.flush();
      const waiting = await repo.settleAll();
      if (saved) log.info(`saved ${saved} character(s) on the way down (${ms} ms)`);
      if (stranded || waiting) {
        log.error(`${waiting} character(s) have changes the database didn't take on the way down. They are in unsaved-characters.json (in sb-core's folder) and are written at the next start: don't delete that file.`);
      }
      bridge.releaseAll();
      await db.destroy();
    },
  };
}
