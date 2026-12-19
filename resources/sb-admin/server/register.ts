import path from 'node:path';
import { formatCoins, parseCoins, type AdminRecord, type AdminResult, type SpellBoxAdminApi, type SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { createAdmin, PERMISSIONS, type Actor, type ActResult, type Admin, type AdminWorld } from './actions.js';
import { adminSchema, DEFAULTS, type AdminConfig } from './config.js';
import { createStats, type Stats } from './stats.js';
import { AdminStore } from './store.js';
import { createWebPanel, type WebPanel } from './web.js';
import { locales } from '../locales/index.js';

export type { AdminWorld, Spot } from './actions.js';

/** A spot written the way Spell-Box configs take it (creator.json's scene uses exactly this). */
export function formatSpot(here: { x: number; y: number; z: number; yaw: number }): string {
  const r = (n: number) => Math.round(n);
  return `"position": { "x": ${r(here.x)}, "y": ${r(here.y)}, "z": ${r(here.z)} }, "yaw": ${r(here.yaw)}`;
}

export interface AdminOptions {
  /** The resource folder (config/admin.json lives in it). Leave out in tests and pass `config`. */
  resourceDir?: string;
  config?: unknown;
  world?: AdminWorld;
  clock?: () => number;
  /** Start the web panel's HTTP server. Tests leave it off and call `web.handle` directly. */
  listen?: boolean;
}

export interface AdminHandle {
  /** The `admin` export other resources get with getAdmin(). */
  api: SpellBoxAdminApi;
  admin: Admin;
  web: WebPanel | undefined;
  stats: Stats;
  config: AdminConfig;
  stop(): Promise<void>;
}

/** Help text for the staff commands, shown by /help to people who hold the permission. */
const CONSOLE_CONSOLE: Actor = { accountId: 'console', name: 'Console', via: 'console' };

/**
 * sb-admin: the staff menu (F7 or /admin), the web panel, and the commands underneath both.
 * Every action goes through one place (actions.ts) so permissions and history work the same
 * from the game, the console and the browser.
 */
export async function register(sb: SpellBoxServerApi, options: AdminOptions = {}): Promise<AdminHandle> {
  const log = sb.logger('sb-admin');
  const clock = options.clock ?? Date.now;
  const config: AdminConfig = options.config !== undefined || !options.resourceDir
    ? (() => { const r = adminSchema.safeParse(options.config ?? {}); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'admin', adminSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;

  sb.i18n.register('sb-admin', locales);
  await AdminStore.migrate(sb);
  const store = new AdminStore(sb, clock);
  await store.load();
  const admin = createAdmin(sb, store, config, world, clock);
  const stats = createStats(sb, clock);
  const web = config.web.enabled
    ? createWebPanel(sb, admin, stats, { dir: path.join(options.resourceDir ?? '.', 'dist', 'web'), clock, listen: options.listen ?? !!options.resourceDir, game: () => world?.clock() ?? null })
    : undefined;

  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const reply = (source: number, r: ActResult) => say(source, r.ok ? r.message : r.error);
  const run = async (source: number, action: string, input: Record<string, unknown>) => reply(source, await admin.run(admin.actor(source), action, input));

  /* ---------------- the in-game menu ---------------- */

  async function menuState(source: number, full: boolean) {
    const actor = admin.actor(source);
    const perms = await admin.allowed(actor);
    return {
      me: { name: actor.name, source, perms, self: admin.selfState(source) },
      players: perms.includes('admin.players') ? admin.players() : [],
      server: { ...stats.snapshot(), chart: undefined, restart: admin.restart.at ? { in: Math.max(0, Math.round((admin.restart.at - clock()) / 1000)), reason: admin.restart.reason } : null },
      reports: perms.includes('admin.reports') ? await store.openReportCount() : 0,
      // The newest few, for the front page of the menu (kept in memory, so the poll costs nothing).
      latestReports: perms.includes('admin.reports') ? await store.latestOpenReports(3) : [],
      ...(full ? {
        durations: config.bans.durations,
        weather: config.world.weather,
        clock: world?.clock() ?? null,
        ...admin.lists(perms),
        web: !!web && perms.includes('admin.web'),
      } : {}),
    };
  }

  const staffOnly = (source: number) => sb.permissions.has(source, 'admin.panel');
  const pre = <T>(name: string, fn: (source: number, input: Record<string, unknown>) => Promise<T> | T, perSecond = 8) => {
    sb.callbacks.registerPreLogin(name, async (source, input) => {
      if (!staffOnly(source)) return { ok: false, error: 'You need admin.panel for that.' };
      return fn(source, (input && typeof input === 'object' ? input : {}) as Record<string, unknown>);
    }, { perSecond });
  };

  pre('sb-admin:open', (s) => menuState(s, true), 4);
  pre('sb-admin:refresh', (s) => menuState(s, false), 4);
  pre('sb-admin:details', async (s, i) => {
    if (!sb.permissions.has(s, 'admin.players')) return { ok: false, error: 'You need admin.players.' };
    return admin.details(typeof i.source === 'number' ? { source: i.source } : { accountId: String(i.accountId ?? '') });
  });
  pre('sb-admin:act', (s, i) => admin.run(admin.actor(s), String(i.action ?? ''), i), 6);
  pre('sb-admin:history', async (s, i) => {
    if (!sb.permissions.has(s, 'admin.history')) return { rows: [], total: 0 };
    const kind = String(i.kind ?? 'all');
    return store.history({ kind: (['ban', 'warn', 'kick', 'note', 'edit'].includes(kind) ? kind : 'all') as 'all', search: String(i.search ?? ''), activeBans: i.active === true, offset: Number(i.offset) || 0, limit: 40 });
  });
  pre('sb-admin:reports', async (s, i) => (sb.permissions.has(s, 'admin.reports') ? store.reports(i.all === true ? 'all' : 'open') : []));
  pre('sb-admin:activity', () => admin.activity(100));
  pre('sb-admin:search', async (s, i) => (sb.permissions.has(s, 'admin.players') ? sb.accounts.search(String(i.q ?? ''), 20) : []));
  // Teleport to the marker on their map: the client reads it and sends it here.
  pre('sb-admin:waypoint', (s, i) => admin.run(admin.actor(s), 'tp', { x: i.x, y: i.y, z: Number(i.z) + 100, snap: true }));
  pre('sb-admin:panel', (s) => panelLink(s));

  const openMenu = (source: number) => sb.push(source, 'sb-admin:menu', { open: true });
  sb.commands.register('admin', { help: 'Open the staff menu (or press F7)', permission: 'admin.panel', preLogin: true }, (_p, _a, source) => openMenu(source));
  // The client's menu key: a claim, checked here.
  sb.callbacks.registerPreLogin('sb-admin:key', (source) => {
    if (staffOnly(source)) openMenu(source);
    else log.info(`menu key from session ${sb.accounts.get(source)?.sessionId ?? source}, who doesn't have admin.panel`);
    return true;
  }, { perSecond: 4 });
  // Staff get the key once they're signed in; nobody else ever sees the row in Controls.
  sb.on('account:connected', (source: number) => {
    if (staffOnly(source)) sb.push(source, 'sb-admin:staff', { key: config.menuKey });
  });
  for (const s of sb.getConnected()) if (staffOnly(s)) sb.push(s, 'sb-admin:staff', { key: config.menuKey });

  /* ---------------- the web panel's door ---------------- */

  function panelLink(source: number): ActResult {
    if (!web) return { ok: false, error: 'The web panel is switched off (web.enabled in config/admin.json).' };
    if (!sb.permissions.has(source, 'admin.web')) return { ok: false, error: 'You need admin.web for the web panel.' };
    const code = web.issue(admin.actor(source));
    const url = web.link(code);
    sb.push(source, 'sb-admin:clipboard', { text: url });
    log.info(`${admin.actor(source).name} asked for a web panel login code`);
    return { ok: true, message: `Web panel login (copied, works once, 5 minutes): ${url}`, data: { url, code } };
  }
  sb.commands.register('panel', { help: 'A one-time login link for the web panel', permission: 'admin.web', preLogin: true }, (_p, _a, source) => reply(source, panelLink(source)));

  /* ---------------- chat commands (everything the menu does, typed) ---------------- */

  const rest = (args: string[], from: number) => args.slice(from).join(' ');
  const cmd = (name: string, help: string, permission: string, fn: (source: number, args: string[]) => void | Promise<void>) =>
    sb.commands.register(name, { help, permission, preLogin: true }, (_p, args, source) => fn(source, args));

  cmd('kick', '/kick <id> <reason>', 'admin.kick', (s, a) => run(s, 'kick', { target: a[0], reason: rest(a, 1) }));
  cmd('warn', '/warn <id> <reason>', 'admin.warn', (s, a) => run(s, 'warn', { target: a[0], reason: rest(a, 1) }));
  cmd('ban', '/ban <id or SB-id> <30m|6h|3d|2w|perm> <reason>', 'admin.ban', (s, a) => run(s, 'ban', { target: a[0], duration: a[1], reason: rest(a, 2) }));
  cmd('unban', '/unban <ban id, e.g. B-7KQ2MX> [reason]', 'admin.ban', (s, a) => run(s, 'unban', { ref: a[0], reason: rest(a, 1) }));
  cmd('note', '/note <id or SB-id> <text>', 'admin.notes', (s, a) => run(s, 'note', { target: a[0], text: rest(a, 1) }));
  cmd('dm', '/dm <id> <message>', 'admin.dm', (s, a) => run(s, 'dm', { target: a[0], text: rest(a, 1) }));
  cmd('announce', '/announce <message>', 'admin.announce', (s, a) => run(s, 'announce', { text: rest(a, 0) }));
  cmd('goto', '/goto <id>', 'admin.teleport', (s, a) => run(s, 'goto', { target: a[0] }));
  cmd('bring', '/bring <id>', 'admin.teleport', (s, a) => run(s, 'bring', { target: a[0] }));
  cmd('sendback', '/sendback <id>: back to where they were before /bring', 'admin.teleport', (s, a) => run(s, 'sendback', { target: a[0] }));
  cmd('tp', '/tp <x> <y> <z>', 'admin.teleport', (s, a) => run(s, 'tp', { x: a[0], y: a[1], z: a[2] }));
  cmd('tpm', 'Teleport to the marker on your map', 'admin.teleport', (s) => sb.push(s, 'sb-admin:tpm', {}));
  cmd('spectate', '/spectate <id> (again, or no id, to stop)', 'admin.spectate', (s, a) => run(s, 'spectate', { target: a[0] ?? 'stop' }));
  cmd('freeze', '/freeze <id> (again to unfreeze)', 'admin.freeze', (s, a) => run(s, 'freeze', { target: a[0] }));
  cmd('heal', '/heal [id]: you, or them', 'admin.heal', (s, a) => run(s, 'heal', { target: a[0] ?? 'me' }));
  cmd('invisible', 'Turn invisible to everyone else (again to undo)', 'admin.ghost', (s) => run(s, 'invisible', {}));
  cmd('god', 'God mode: nothing can hurt you (again to undo)', 'admin.ghost', (s) => run(s, 'god', {}));
  cmd('ids', 'Show session numbers over heads (again to hide)', 'admin.ids', (s) => run(s, 'ids', {}));
  cmd('settime', '/settime <hour> [minute]', 'admin.world', (s, a) => run(s, 'time', { hour: Number(a[0]), minute: Number(a[1] ?? 0) }));
  cmd('setweather', '/setweather <name>', 'admin.world', (s, a) => run(s, 'weather', { weather: rest(a, 0) }));
  cmd('restartin', '/restartin <minutes> [reason] | /restartin cancel', 'admin.server', (s, a) => (a[0] === 'cancel' ? run(s, 'cancelRestart', {}) : run(s, 'restart', { minutes: Number(a[0]), reason: rest(a, 1) })));

  /* ---- older staff commands, kept as they were ---- */

  /** Staff type a session number (see /id), a Spell-Box id or a citizen id. */
  const target = (source: number, id: string | undefined) => {
    const p = sb.findPlayer(id);
    if (!p) say(source, `Nobody with a character in play matches ${id ?? '?'} (use their session number from /id).`);
    return p;
  };

  sb.commands.register('givemoney', { help: '/givemoney <id> purse|gringotts <amount, e.g. 5g 3s>', permission: 'admin.money' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const amount = parseCoins(args.slice(2).join(' '));
    if (amount === null || amount <= 0) return say(source, 'Amounts look like 5g, 12s, 40k or 5g 3s 2k.');
    void admin.run(admin.actor(source), 'money', { target: t.source, account: args[1] ?? '', amount }).then((r) => say(source, r.ok ? `Gave ${formatCoins(amount)}.` : r.error));
  });

  sb.commands.register('takemoney', { help: '/takemoney <id> purse|gringotts <amount>', permission: 'admin.money' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    const amount = parseCoins(args.slice(2).join(' '));
    if (amount === null || amount <= 0) return say(source, 'Amounts look like 5g, 12s, 40k or 5g 3s 2k.');
    void admin.run(admin.actor(source), 'money', { target: t.source, account: args[1] ?? '', amount, take: true }).then((r) => say(source, r.ok ? `Took ${formatCoins(amount)}.` : r.error));
  });

  sb.commands.register('giveitem', { help: '/giveitem <id> <item> [count]', permission: 'admin.items' }, (_p, args, source) => {
    const t = target(source, args[0]);
    if (!t) return;
    void admin.run(admin.actor(source), 'item', { target: t.source, item: args[1] ?? '', count: Number(args[2] ?? 1) }).then((r) => say(source, r.ok ? 'Item given.' : "Couldn't give that (unknown item or full pockets)."));
  });

  /* ---- editing a character (the player card's Character section, typed) ---- */

  cmd('setyear', '/setyear <id> <1-7>', 'admin.school', (s, a) => run(s, 'year', { target: a[0], year: Number(a[1]) }));
  cmd('sethouse', '/sethouse <id> <Gryffindor|Hufflepuff|Ravenclaw|Slytherin|none>', 'admin.school', (s, a) => run(s, 'house', { target: a[0], house: a[1] === 'none' ? 'Unaffiliated' : a[1] }));
  cmd('setstage', '/setstage <id> student|graduate', 'admin.school', (s, a) => run(s, 'stage', { target: a[0], stage: a[1] }));
  cmd('setexam', '/setexam <id> owl|newt <subject> <O|E|A|P|D|T|none>', 'admin.school', (s, a) => run(s, 'exam', { target: a[0], kind: a[1], subject: a[2], grade: a[3] }));
  cmd('removejob', '/removejob <id>: back to the default job', 'admin.jobs', (s, a) => run(s, 'job', { target: a[0], remove: true }));
  cmd('setname', '/setname <id> <first name> <last name>', 'admin.character', (s, a) => run(s, 'charinfo', { target: a[0], firstName: a[1], lastName: rest(a, 2) }));
  cmd('setmoney', '/setmoney <id> purse|gringotts <amount, e.g. 5g 3s>', 'admin.money', (s, a) => run(s, 'money', { target: a[0], account: a[1], amount: rest(a, 2), op: 'set' }));
  cmd('takeitem', '/takeitem <id> <item> [count]', 'admin.items', (s, a) => run(s, 'item', { target: a[0], item: a[1], count: Number(a[2] ?? 1), take: true }));
  cmd('charselect', '/charselect <id>: save them and send them to character select', 'admin.character', (s, a) => run(s, 'charselect', { target: a[0] }));

  /* ---- where am I: for filling in configs ---- */

  sb.commands.register('getloc', { help: 'Your position and facing, copied in config format', permission: 'admin.getloc', preLogin: true }, (_p, args, source) => {
    const here = world?.where(source);
    if (!here) return say(source, "Can't read your position right now (still loading in?).");
    const spot = formatSpot(here);
    const note = args.join(' ').slice(0, 60);
    sb.push(source, 'sb-admin:clipboard', { text: spot });
    say(source, `${spot}  (copied, map ${here.area})`);
    log.info(`getloc ${world!.name(source)} [${source}]${note ? ` "${note}"` : ''} map ${here.area}: ${spot}`);
  });

  /* ---- noclip: fly through walls. Movement is on the admin's own client; the server hides them. ---- */

  sb.commands.register('noclip', { help: 'Fly through walls, unseen (again to land)', permission: 'admin.noclip', preLogin: true }, (_p, _a, source) => {
    if (!world) return say(source, 'Noclip needs the game (not available here).');
    void admin.run(admin.actor(source), 'noclip', {}).then((r) => reply(source, r.ok ? { ...r, message: r.message.startsWith('Noclip on') ? `${r.message} Nobody can see you. /noclip again to land.` : 'Noclip off. Back on your feet.' } : r));
  });
  // The client's keybind (staff only get it once they've used /noclip). Checked here, not there.
  world?.onNoclipKey((source) => {
    if (sb.permissions.has(source, 'admin.noclip')) admin.toggleNoclip(source);
  });

  /* ---------------- the server console ---------------- */

  const out = (r: ActResult) => log.info(r.ok ? r.message : r.error);
  sb.console.register('sbadmin', async (args) => {
    const [sub, ...a] = args;
    switch ((sub ?? '').toLowerCase()) {
      case 'role': {
        const [action, who, role] = a;
        if ((action === 'add' || action === 'remove') && who && role) {
          // SB-id, username, ArcaneMP account id, or session number of someone online.
          const accountId = await sb.accounts.find(who);
          if (!accountId) return log.info(`no Spell-Box account matches ${who}`);
          if (action === 'add') return log.info((await sb.permissions.grant(accountId, role, 'console')) ? `granted ${role} to ${accountId}` : `unknown role ${role}`);
          await sb.permissions.revoke(accountId, role);
          return log.info(`removed ${role} from ${accountId}`);
        }
        break;
      }
      case 'web': {
        if (!web) return log.info('the web panel is switched off (web.enabled in config/admin.json)');
        const code = web.issue(CONSOLE_CONSOLE);
        return log.info(`web panel login code (works once, 5 minutes, full access): ${code}\n    ${web.link(code)}`);
      }
      case 'kick': return out(await admin.run(CONSOLE_CONSOLE, 'kick', { target: a[0], reason: a.slice(1).join(' ') }));
      case 'warn': return out(await admin.run(CONSOLE_CONSOLE, 'warn', { target: a[0], reason: a.slice(1).join(' ') }));
      case 'ban': return out(await admin.run(CONSOLE_CONSOLE, 'ban', { target: a[0], duration: a[1], reason: a.slice(2).join(' ') }));
      case 'unban': return out(await admin.run(CONSOLE_CONSOLE, 'unban', { ref: a[0], reason: a.slice(1).join(' ') }));
      case 'announce': return out(await admin.run(CONSOLE_CONSOLE, 'announce', { text: a.join(' ') }));
      case 'restart': return out(await admin.run(CONSOLE_CONSOLE, a[0] === 'cancel' ? 'cancelRestart' : 'restart', { minutes: Number(a[0]), reason: a.slice(1).join(' ') }));
      case 'bans': {
        const bans = store.activeBans();
        if (!bans.length) return log.info('no bans in force');
        return log.info(`${bans.length} ban(s) in force:\n${bans.map((b) => `    ${b.ref}  ${b.targetName}${b.accountId ? ` (${b.accountId})` : ''}  until ${b.expiresAt ?? 'forever'}  by ${b.authorName}: ${b.reason}`).join('\n')}`);
      }
      case 'players': {
        const list = admin.players();
        return log.info(list.length ? list.map((p) => `[${p.session}] ${p.nickname}${p.character ? ` as ${p.character.name}` : ''} ${p.spellboxId ?? ''} ${p.ping}ms`).join('\n') : 'nobody online');
      }
      default: break;
    }
    log.info([
      'usage:',
      '  sbadmin web                                  a login code for the web panel',
      '  sbadmin players                              who is online',
      '  sbadmin kick|warn <session> <reason>',
      '  sbadmin ban <session, SB-id or username> <30m|6h|3d|2w|perm> <reason>',
      '  sbadmin unban <ban id> [reason]',
      '  sbadmin bans                                 bans in force',
      '  sbadmin announce <text>',
      '  sbadmin restart <minutes> [reason] | cancel',
      '  sbadmin role add|remove <SB-id, username or session number> <role>',
    ].join('\n'));
  });

  /* ---------------- for other resources ---------------- */

  const as = (by?: string): Actor => ({ accountId: 'console', name: (by ?? 'Server').slice(0, 40) || 'Server', via: 'console' });
  const plain = (r: ActResult): AdminResult => (r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error });
  const record = (a: { ref: string; kind: AdminRecord['kind']; accountId: string | null; targetName: string; reason: string; authorName: string; createdAt: string; expiresAt: string | null; revokedAt: string | null }): AdminRecord => ({
    ref: a.ref, kind: a.kind, accountId: a.accountId, targetName: a.targetName, reason: a.reason, authorName: a.authorName, createdAt: a.createdAt, expiresAt: a.expiresAt, revokedAt: a.revokedAt,
  });
  const api: SpellBoxAdminApi = {
    ban: async (t, duration, reason, by) => plain(await admin.run(as(by), 'ban', { target: t, duration, reason })),
    unban: async (ref, reason, by) => plain(await admin.run(as(by), 'unban', { ref, reason: reason ?? '' })),
    kick: async (t, reason, by) => plain(await admin.run(as(by), 'kick', { target: t, reason })),
    warn: async (t, reason, by) => plain(await admin.run(as(by), 'warn', { target: t, reason })),
    note: async (t, text, by) => plain(await admin.run(as(by), 'note', { target: t, text })),
    announce: async (text, by) => plain(await admin.run(as(by), 'announce', { text })),
    banOf: (accountId) => { const b = store.findBan(String(accountId).toUpperCase(), []); return b ? record(b) : null; },
    history: async (accountId) => (await store.history({ accountId: String(accountId).toUpperCase(), limit: 200 })).rows.map(record),
    restart: async (minutes, reason) => plain(await admin.run(as(), 'restart', { minutes, reason: reason ?? '' })),
    log: (action, target, detail, by) => admin.record({ ...as(by), via: 'game' }, String(action ?? ''), target == null ? null : String(target), String(detail ?? '')),
  };

  log.info(`staff tools ready (${Object.keys(PERMISSIONS).length} permissions, ${store.activeBans().length} ban(s) in force)`);

  return {
    api, admin, web, stats, config,
    async stop() { await web?.close(); },
  };
}
