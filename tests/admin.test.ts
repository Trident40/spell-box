import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { parseDuration, formatDuration } from '../resources/sb-admin/server/config.js';
import type { AdminWorld, Spot } from '../resources/sb-admin/server/register.js';
import { boot, flush, playable, type World } from './harness.js';

/*
 * sb-admin: bans that hold at the door, warnings players have to read, reports, permissions
 * that hold whichever way staff come in (game, console, browser), and the web panel's login.
 */

let w: World;
afterEach(async () => { await w?.stop(); });

/** A game where everyone stands somewhere, and staff moves are written down. */
function fakeWorld() {
  const spots = new Map<number, Spot>();
  const moves: [number, Spot][] = [];
  const healed: number[] = [];
  const world: AdminWorld = {
    where: (s) => spots.get(s) ?? { area: 'Overland', x: s * 1000, y: 0, z: 0, yaw: 0 },
    name: (s) => `nick${s}`,
    setGhost: () => {}, setVisible: () => {}, setInvulnerable: () => {}, land: () => {},
    teleport: (s, spot) => { spots.set(s, spot); moves.push([s, spot]); return true; },
    heal: (s) => { healed.push(s); return true; },
    onNoclipKey: () => {},
    clock: () => ({ hour: 12, minute: 0, weather: 'Clear', timeScale: 1 }),
    setTime: () => true, setWeather: () => true, setTimeScale: () => true, exit: () => {},
  };
  // The game's own inventory of brooms and mounts: empty for everyone who connects.
  const stable = new Map<number, string[]>();
  world.mounts = {
    list: () => [{ id: 'Broom_EmberDash', type: 'Broom' }, { id: 'Broom_Hogwarts', type: 'Broom' }, { id: 'Mount_Hippogriff', type: 'Creature' }],
    owned: (s) => stable.get(s) ?? [],
    give: async (s, id) => { if (id === 'Broom_Cursed') return 'ITEM_UNKNOWN'; stable.set(s, [...(stable.get(s) ?? []), id]); return null; },
    take: async (s, id) => { stable.set(s, (stable.get(s) ?? []).filter((x) => x !== id)); return null; },
  };
  return { world, moves, healed, spots, stable };
}

let cb = 1000;
async function call(source: number, name: string, input: unknown = {}) {
  const id = ++cb;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const reply = w.host.getPlayer(source)?.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply.ok ? reply.result : reply;
}

/** Staff (the owner) on session 1, Ada on session 2. */
async function two(extra: Parameters<typeof boot>[0] = {}) {
  const fake = fakeWorld();
  w = await boot({ adminWorld: fake.world, ...extra });
  const staff = await playable(w, 1, 'acc-owner');
  const ada = await playable(w, 2, 'acc-2');
  return { staff, ada, ...fake, adaId: w.sb.accounts.get(2)!.spellboxId! };
}

describe('sb-admin durations', () => {
  it('reads the durations staff type', () => {
    assert.equal(parseDuration('30m'), 30 * 60_000);
    assert.equal(parseDuration('6h'), 6 * 3_600_000);
    assert.equal(parseDuration('3d'), 3 * 86_400_000);
    assert.equal(parseDuration('2w'), 14 * 86_400_000);
    assert.equal(parseDuration('1mo'), 30 * 86_400_000);
    assert.equal(parseDuration('perm'), 0);
    assert.equal(parseDuration('soon'), null);
    assert.equal(parseDuration('0d'), null);
    assert.equal(formatDuration(90 * 60_000), '1h 30m');
    assert.equal(formatDuration(0), 'permanent');
  });
});

describe('sb-admin bans', () => {
  it('bans someone online, kicks them, and turns them away when they come back', async () => {
    const { staff, ada, adaId } = await two();
    await w.host.command(1, '/ban 2 3d Griefing the Great Hall');
    assert.match(staff.chat.at(-1)!, /^Banned Ada Pennyfeather for 3d \(B-[A-Z0-9]{6}\)\.$/);
    assert.match(ada.kicked!, /banned from this server/);
    assert.match(ada.kicked!, /Griefing the Great Hall/);
    assert.match(ada.kicked!, /Ban ID: B-/);
    w.host.leave(2);
    await flush();

    // Same PC: turned away before the login screen.
    const back = w.host.join(3, 'acc-2');
    await flush();
    assert.match(back.kicked ?? '', /banned from this server/);
    assert.equal(w.sb.getConnected().includes(3), false);

    // Lifted: in they come.
    const ref = w.admin!.api.banOf(adaId)!.ref;
    w.host.leave(3);
    await w.host.command(1, `/unban ${ref} appeal accepted`);
    assert.match(staff.chat.at(-1)!, /^Lifted B-/);
    const again = w.host.join(4, 'acc-2');
    await flush();
    assert.equal(again.kicked, undefined);
    assert.equal(w.admin!.api.banOf(adaId), null);
  });

  it('catches a banned player on a new account from the same PC (hardware id)', async () => {
    await two();
    await w.host.command(1, '/ban 2 perm Cheating');
    w.host.leave(2);
    await flush();
    const stranger = w.host.join(5, 'acc-new');
    await flush();
    assert.equal(stranger.kicked, undefined, 'a stranger gets in');
    const dodger = w.host.join(6, 'acc-dodge', { hardwareId: 'hw-acc-2' });
    await flush();
    assert.match(dodger.kicked ?? '', /banned from this server/);
  });

  it('can be told not to match hardware ids', async () => {
    await two({ admin: { bans: { matchHardware: false } } });
    await w.host.command(1, '/ban 2 perm Cheating');
    const dodger = w.host.join(6, 'acc-dodge', { hardwareId: 'hw-acc-2' });
    await flush();
    assert.equal(dodger.kicked, undefined);
  });

  it('bans an offline account by Spell-Box id, and a new PC signing into it is sent away', async () => {
    const { adaId } = await two();
    w.host.leave(2);
    await flush();
    await w.host.command(1, `/ban ${adaId} 1w Ban evasion`);
    assert.ok(w.admin!.api.banOf(adaId));
    const history = await w.admin!.api.history(adaId);
    assert.equal(history[0]!.kind, 'ban');
    assert.equal(history[0]!.reason, 'Ban evasion');
  });

  it("won't let staff ban the owner, or themselves", async () => {
    const { staff } = await two();
    await w.host.consoleCommand('sbadmin role add 2 admin');
    const ownerId = w.sb.accounts.get(1)!.spellboxId!;
    await w.host.command(2, `/ban ${ownerId} 1d no`);
    assert.match(w.host.getPlayer(2)!.chat.at(-1)!, /can't ban the server owner/);
    await w.host.command(1, `/ban ${ownerId} 1d testing`);
    assert.match(staff.chat.at(-1)!, /can't ban yourself/);
    await w.host.command(2, '/kick 1 bye');
    assert.match(w.host.getPlayer(2)!.chat.at(-1)!, /can't kick the server owner/);
  });
});

describe('sb-admin warns, kicks and notes', () => {
  it('shows a warning now, and the ack is saved', async () => {
    const { ada, adaId } = await two();
    await w.host.command(1, '/warn 2 Please stop blocking the door');
    const shown = ada.pushed('sb-admin:warn').at(-1);
    assert.equal(shown.reason, 'Please stop blocking the door');
    assert.match(shown.ref, /^W-/);
    assert.equal(await call(2, 'sb-admin:ack', { ref: shown.ref }), true);
    assert.equal(await call(2, 'sb-admin:ack', { ref: shown.ref }), false, 'once');
    const h = (await w.admin!.api.history(adaId))[0]!;
    assert.equal(h.kind, 'warn');
  });

  it('keeps a warning for someone offline until they next join', async () => {
    const { adaId } = await two();
    w.host.leave(2);
    await flush();
    await w.host.command(1, `/warn ${adaId} Read the rules`);
    const back = w.host.join(7, 'acc-2');
    await flush();
    assert.equal(back.pushed('sb-admin:warn').at(-1)?.reason, 'Read the rules');
  });

  it('kicks with a reason and remembers it', async () => {
    const { ada, adaId } = await two();
    await w.host.command(1, '/kick 2 Go to bed');
    assert.match(ada.kicked!, /Go to bed/);
    const h = (await w.admin!.api.history(adaId))[0]!;
    assert.equal(h.kind, 'kick');
  });

  it('leaves staff notes only staff see', async () => {
    const { adaId } = await two();
    await w.host.command(1, '/note 2 Friendly, new to RP');
    const h = (await w.admin!.api.history(adaId))[0]!;
    assert.equal(h.kind, 'note');
    assert.equal(h.reason, 'Friendly, new to RP');
  });
});

describe('sb-admin permissions', () => {
  it('a moderator can warn and kick but not ban or give money', async () => {
    const { ada } = await two();
    const mod = await playable(w, 3, 'acc-3');
    await w.host.consoleCommand('sbadmin role add 3 moderator');
    await w.host.command(3, '/ban 2 1d test');
    assert.match(mod.chat.at(-1)!, /permission/);
    await w.host.command(3, '/givemoney 2 purse 5g');
    assert.match(mod.chat.at(-1)!, /permission/);
    await w.host.command(3, '/warn 2 Language');
    assert.match(mod.chat.at(-1)!, /^Warned/);
    assert.equal(ada.pushed('sb-admin:warn').length, 1);
    const r = await call(3, 'sb-admin:act', { action: 'ban', target: 2, duration: '1d', reason: 'x' });
    assert.deepEqual(r, { ok: false, error: 'You need admin.ban for that.' });
  });

  it('players without admin.panel get nothing from the menu callbacks', async () => {
    await two();
    const r = await call(2, 'sb-admin:open');
    assert.equal(r.ok, false);
    const s = await call(1, 'sb-admin:open');
    assert.equal(s.players, undefined, 'the menu state no longer carries the whole player list');
    assert.equal(typeof s.playersRev, 'number');
    assert.ok(s.me.perms.includes('admin.ban'));
    const page = await call(1, 'sb-admin:players', { limit: 1 });
    assert.equal(page.rows.length, 1);
    assert.equal(page.total, 2);
    assert.equal(page.online, 2);
    const found = await call(1, 'sb-admin:players', { search: 'acc-2' });
    assert.ok(found.total <= 2);
    assert.equal((await call(2, 'sb-admin:players', {})).ok, false);
  });

  it('staff cannot act on someone who outranks them, and only see what their role allows', async () => {
    const { adaId } = await two();
    await playable(w, 3, 'acc-3');
    await playable(w, 4, 'acc-4');
    await w.host.consoleCommand('sbadmin role add 3 moderator');
    await w.host.consoleCommand('sbadmin role add 4 admin');
    for (const [action, input] of [['kick', { reason: 'no' }], ['freeze', {}], ['warn', { reason: 'no' }]] as const) {
      const r = await call(3, 'sb-admin:act', { action, target: 4, ...input });
      assert.equal(r.ok, false, `a moderator can't ${action} an admin`);
      assert.match(r.error, /higher staff role/);
    }
    assert.equal((await call(4, 'sb-admin:act', { action: 'warn', target: 3, reason: 'Fair enough' })).ok, true, 'the other way round is fine');
    assert.equal((await call(3, 'sb-admin:act', { action: 'warn', target: 2, reason: 'Mind the stairs' })).ok, true);

    // A moderator reads the record but not the IP or the PC ids; an admin (who can ban) sees them.
    const mod = await call(3, 'sb-admin:details', { source: 2 });
    assert.equal(mod.account.spellboxId, adaId);
    assert.equal(mod.history[0].reason, 'Mind the stairs');
    assert.deepEqual([mod.connection.ip, mod.connection.hardwareId, mod.connection.arcaneId], ['', '', '']);
    assert.deepEqual(mod.account.devices, []);
    const full = await call(4, 'sb-admin:details', { source: 2 });
    assert.notEqual(full.connection.hardwareId, '');
  });
});

describe('sb-admin moving people', () => {
  it('goto, bring and send back', async () => {
    const { moves, healed, spots } = await two();
    await w.host.command(1, '/goto 2');
    assert.deepEqual([moves.at(-1)![0], moves.at(-1)![1].x], [1, 1850], 'just behind Ada');
    spots.set(1, { area: 'Overland', x: 5000, y: 0, z: 0, yaw: 0 });
    await w.host.command(1, '/bring 2');
    assert.deepEqual([moves.at(-1)![0], moves.at(-1)![1].x], [2, 5150], 'just in front of staff');
    await w.host.command(1, '/sendback 2');
    assert.equal(moves.at(-1)![1].x, 2000, 'back where Ada stood');
    await w.host.command(1, '/heal 2');
    assert.deepEqual(healed, [2]);
  });

  it('freezes and unfreezes', async () => {
    const { ada } = await two();
    await w.host.command(1, '/freeze 2');
    assert.equal(ada.pushed('sb-admin:freeze').at(-1).on, true);
    assert.equal(w.admin!.admin.isFrozen(2), true);
    await w.host.command(1, '/freeze 2');
    assert.equal(ada.pushed('sb-admin:freeze').at(-1).on, false);
  });
});

describe('sb-admin reports', () => {
  it('a player reports, staff hear it, and closing it tells the player', async () => {
    const { staff, ada } = await two();
    await w.host.command(2, '/report 1 they took my broom');
    assert.match(ada.chat.at(-1)!, /reached the staff \(R-/);
    assert.match(staff.chat.at(-1)!, /\[Report R-[A-Z0-9]+\] Ada Pennyfeather about Ada Pennyfeather: they took my broom/);
    const open = await w.admin!.admin.store.reports('open');
    assert.equal(open.length, 1);
    await w.host.command(2, '/report again');
    assert.match(ada.chat.at(-1)!, /Give it a minute/);

    const r = await call(1, 'sb-admin:act', { action: 'report', ref: open[0]!.ref, status: 'closed', note: 'Returned it' });
    assert.equal(r.ok, true);
    assert.match(ada.pushed('sb-admin:notice').at(-1).text, /closed your report R-.*Returned it/);
    assert.equal((await w.admin!.admin.store.reports('open')).length, 0);
  });
});

describe('sb-admin console and other resources', () => {
  it('runs from the server console', async () => {
    const { ada } = await two();
    const lines: string[] = [];
    const stop = w.sb.logs.on((l) => lines.push(l.text));
    await w.host.consoleCommand('sbadmin kick 2 Console says bye');
    assert.match(ada.kicked!, /Console says bye/);
    await w.host.consoleCommand('sbadmin players');
    assert.ok(lines.some((l) => /\[1\] nick1/.test(l)));
    stop();
  });

  it('other resources can ban through getAdmin()', async () => {
    const { ada, adaId } = await two();
    const api = w.exports['sb-admin']!.admin as import('@spellbox/sdk').SpellBoxAdminApi;
    const r = await api.ban(2, '1d', 'Speed hacking', 'Anticheat');
    assert.equal(r.ok, true);
    assert.match(ada.kicked!, /Speed hacking/);
    assert.equal(api.banOf(adaId)!.authorName, 'Anticheat');
  });
});

describe('sb-admin web panel', () => {
  async function serve() {
    const server = http.createServer((req, res) => w.admin!.web!.handle(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let cookie = '';
    const req = async (path: string, body?: unknown, headers: Record<string, string> = { 'X-Spellbox': '1' }) => {
      const r = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json', ...headers } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return { status: r.status, body: await r.json().catch(() => null) as any };
    };
    return { req, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it('signs in with a one-time code from /panel, then acts as that staff member', async () => {
    const { staff, ada } = await two();
    const web = await serve();
    try {
      assert.equal((await web.req('/api/me')).status, 401);
      await w.host.command(1, '/panel');
      const code = /#code=([A-Z0-9-]+)/.exec(staff.chat.at(-1)!)![1]!;
      assert.equal(staff.pushed('sb-admin:clipboard').at(-1).text.includes(code), true);

      assert.equal((await web.req('/api/login', { code }, {})).status, 403, 'needs the header');
      assert.equal((await web.req('/api/login', { code })).status, 200);
      assert.equal((await web.req('/api/login', { code })).status, 401, 'codes work once');

      const me = await web.req('/api/me');
      assert.equal(me.status, 200);
      assert.ok(me.body.perms.includes('admin.ban'));
      const players = await web.req('/api/players?limit=1');
      assert.equal(players.body.rows.length, 1);
      assert.equal(players.body.total, 2);
      assert.equal(players.body.online, 2);
      assert.equal((await web.req('/api/players?q=zzzz-nobody')).body.total, 0);

      const r = await web.req('/api/act', { action: 'warn', target: 2, reason: 'From the browser' });
      assert.equal(r.body.ok, true);
      assert.equal(ada.pushed('sb-admin:warn').at(-1).reason, 'From the browser');
      const act = await web.req('/api/activity');
      assert.equal(act.body.rows[0].via, 'web');

      const con = await web.req('/api/console', { line: 'sbadmin bans' });
      assert.equal(con.body.ok, true);
      const nope = await web.req('/api/console', { line: 'notacommand' });
      assert.equal(nope.body.ok, false);

      const dash = await web.req('/api/dashboard');
      assert.equal(dash.body.players, 2);

      await web.req('/api/logout', {});
      assert.equal((await web.req('/api/me')).status, 401);
    } finally { await web.close(); }
  });

  it('a staff member who loses the role is signed out of the panel', async () => {
    let now = Date.now();
    await two({ clock: () => now });
    const mod = await playable(w, 3, 'acc-3');
    await w.host.consoleCommand('sbadmin role add 3 admin');
    const web = await serve();
    try {
      await w.host.command(3, '/panel');
      const code = /#code=([A-Z0-9-]+)/.exec(mod.chat.at(-1)!)![1]!;
      assert.equal((await web.req('/api/login', { code })).status, 200);
      assert.equal((await web.req('/api/me')).status, 200);
      await w.host.consoleCommand('sbadmin role remove 3 admin');
      // Permissions are checked again every 15 seconds.
      now += 16_000;
      assert.equal((await web.req('/api/me')).status, 401);
    } finally { await web.close(); }
  });

  it('the console gets a full-access code', async () => {
    await two();
    const lines: string[] = [];
    const stop = w.sb.logs.on((l) => lines.push(l.text));
    await w.host.consoleCommand('sbadmin web');
    stop();
    const code = /code[^:]*: ([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/.exec(lines.join('\n'))?.[1];
    assert.ok(code, lines.join('\n'));
    const web = await serve();
    try {
      assert.equal((await web.req('/api/login', { code })).status, 200);
      const me = await web.req('/api/me');
      assert.equal(me.body.console, true);
      const staff = await web.req('/api/staff');
      assert.ok(staff.body.roles.moderator);
    } finally { await web.close(); }
  });

  /** A fresh one-time code for session 1, straight from the panel. */
  const codeFor = (source = 1) => w.admin!.web!.issue(w.admin!.admin.actor(source));

  it('answers in the language the browser asks for, and says which ones it has', async () => {
    await two();
    const web = await serve();
    try {
      const hello = await web.req('/api/hello');
      assert.equal(hello.status, 200, 'works signed out, so the login card can offer the picker');
      assert.ok(hello.body.languages.some((l: { code: string }) => l.code === 'de'));
      assert.equal(typeof hello.body.language, 'string');
      const bad = await web.req('/api/login', { code: 'AAAA-AAAA-AAAA' }, { 'X-Spellbox': '1', 'X-Spellbox-Lang': 'de' });
      assert.equal(bad.status, 401);
      assert.match(bad.body.error, /Code ist falsch/);
      assert.equal((await web.req('/api/login', { code: codeFor() })).status, 200);
      const r = await web.req('/api/act', { action: 'warn', target: 2, reason: '' }, { 'X-Spellbox': '1', 'X-Spellbox-Lang': 'de' });
      assert.equal(r.body.error, 'Eine Verwarnung braucht einen Grund.');
      const odd = await web.req('/api/act', { action: 'warn', target: 2, reason: '' }, { 'X-Spellbox': '1', 'X-Spellbox-Lang': '../../etc' });
      assert.equal(odd.body.error, 'A warning needs a reason.', 'an unknown language falls back to the server default');
    } finally { await web.close(); }
  });

  it('a new code cancels the unused one before it, and sessions are capped per account', async () => {
    await two({ admin: { web: { maxSessions: 2 } } });
    const first = codeFor();
    const second = codeFor();
    const a = await serve(); const b = await serve(); const c = await serve();
    try {
      assert.equal((await a.req('/api/login', { code: first })).status, 401, 'the older code died when the newer one was made');
      assert.equal((await a.req('/api/login', { code: second })).status, 200);
      assert.equal((await b.req('/api/login', { code: codeFor() })).status, 200);
      assert.equal((await c.req('/api/login', { code: codeFor() })).status, 200);
      assert.equal((await a.req('/api/me')).status, 401, 'the oldest session made way for the third');
      assert.equal((await b.req('/api/me')).status, 200);
      assert.equal(w.admin!.web!.sessions().length, 2);
      assert.equal(w.admin!.web!.signOut(), 2);
      assert.equal((await c.req('/api/me')).status, 401);
    } finally { await a.close(); await b.close(); await c.close(); }
  });

  it('signs out a session nobody has used for a while', async () => {
    let now = Date.parse('2026-03-01T10:00:00Z');
    await two({ clock: () => now, admin: { web: { idleMinutes: 30 } } });
    const web = await serve();
    try {
      assert.equal((await web.req('/api/login', { code: codeFor() })).status, 200);
      now += 20 * 60_000;
      assert.equal((await web.req('/api/me')).status, 200, 'using it keeps it alive');
      now += 20 * 60_000;
      assert.equal((await web.req('/api/me')).status, 200);
      now += 31 * 60_000;
      assert.equal((await web.req('/api/me')).status, 401);
    } finally { await web.close(); }
  });

  it('keeps a searchable log of who did what, for those allowed to read it', async () => {
    await two();
    await playable(w, 3, 'acc-3');
    await w.host.consoleCommand('sbadmin role add 3 helper');
    const web = await serve();
    try {
      assert.equal((await web.req('/api/login', { code: codeFor() })).status, 200);
      await web.req('/api/act', { action: 'warn', target: 2, reason: 'Running in the corridors' });
      await web.req('/api/act', { action: 'note', target: 2, text: 'Friendly, new to the server' });
      await flush();
      const all = await web.req('/api/activity');
      assert.ok(all.body.total >= 3, 'the sign-in and both actions');
      assert.ok(all.body.rows.some((r: { code: string }) => r.code === 'webLogin'));
      const found = await web.req('/api/activity?q=corridors');
      assert.equal(found.body.total, 1);
      assert.equal(found.body.rows[0].code, 'warned');
      assert.equal(found.body.rows[0].via, 'web');
      assert.equal((await web.req('/api/activity?via=console')).body.rows.every((r: { via: string }) => r.via === 'console'), true);
    } finally { await web.close(); }
    // In game the same log needs admin.history.
    const mine = await call(1, 'sb-admin:activity', { search: 'corridors' });
    assert.equal(mine.total, 1);
  });
});

describe('sb-admin bans that change, notes that go, and the way back', () => {
  it('changes when a ban ends and keeps an appeal note', async () => {
    const { adaId } = await two();
    const ban = await call(1, 'sb-admin:act', { action: 'ban', target: adaId, duration: '1d', reason: 'Cheating' });
    assert.equal(ban.ok, true);
    const ref = ban.data.ref;
    const before = Date.parse(ban.data.expiresAt);
    const longer = await call(1, 'sb-admin:act', { action: 'banEdit', ref, duration: '1w', appeal: 'Appealed on Discord, turned down' });
    assert.equal(longer.ok, true);
    assert.ok(Date.parse(longer.data.expiresAt) > before + 5 * 86_400_000);
    assert.equal(longer.data.appealNote, 'Appealed on Discord, turned down');
    const kept = await call(1, 'sb-admin:act', { action: 'banEdit', ref, duration: 'keep', appeal: 'Second look: stays' });
    assert.equal(kept.data.expiresAt, longer.data.expiresAt, 'keep leaves the end alone');
    assert.equal((await call(1, 'sb-admin:act', { action: 'banEdit', ref, duration: 'keep', appeal: 'Second look: stays' })).ok, false, 'nothing to change');
    assert.equal((await call(1, 'sb-admin:act', { action: 'banEdit', ref, duration: 'perm' })).data.expiresAt, null);
    const card = await call(1, 'sb-admin:details', { accountId: adaId });
    assert.equal(card.history.find((h: { ref: string }) => h.ref === ref).appealNote, 'Second look: stays');
    assert.equal(card.ban.appealNote, 'Second look: stays');
    await call(1, 'sb-admin:act', { action: 'unban', ref });
    assert.equal((await call(1, 'sb-admin:act', { action: 'banEdit', ref, duration: '1d' })).ok, false, 'a lifted ban stays as it was');
    assert.ok(w.admin!.admin.activity().some((a) => a.code === 'banEdited'));
  });

  it('removes a staff note, keeping the record of who did', async () => {
    const { adaId } = await two();
    const n = await call(1, 'sb-admin:act', { action: 'note', target: adaId, text: 'Wrong player, my mistake' });
    assert.equal(n.ok, true);
    const gone = await call(1, 'sb-admin:act', { action: 'removeNote', ref: n.data.ref });
    assert.equal(gone.ok, true);
    assert.ok((await w.admin!.api.history(adaId)).find((h) => h.ref === n.data.ref)!.revokedAt);
    assert.equal((await call(1, 'sb-admin:act', { action: 'removeNote', ref: n.data.ref })).ok, false);
    assert.equal((await call(1, 'sb-admin:act', { action: 'removeNote', ref: 'B-AAAAAA' })).ok, false, 'only notes');
  });

  it('returns staff to where they stood before a goto', async () => {
    const { moves, spots, staff } = await two();
    spots.set(1, { area: 'Overland', x: 10, y: 20, z: 30, yaw: 0 });
    assert.equal((await call(1, 'sb-admin:act', { action: 'return' })).ok, false, 'nowhere to return to yet');
    assert.equal((await call(1, 'sb-admin:act', { action: 'goto', target: 2 })).ok, true);
    const back = await call(1, 'sb-admin:act', { action: 'return' });
    assert.equal(back.ok, true);
    assert.deepEqual([moves.at(-1)![0], moves.at(-1)![1].x, moves.at(-1)![1].y], [1, 10, 20]);
    await w.host.command(1, '/goto 2');
    await w.host.command(1, '/return');
    assert.match(staff.chat.at(-1)!, /Back where you were/);
    assert.equal((await call(1, 'sb-admin:act', { action: 'bring', target: 1 })).ok, false, "you can't bring yourself");
  });
});

describe('sb-admin character editing', () => {
  // Straight to the actions as staff on session 1 (the menu callback is rate limited, and these tests click fast).
  const act = (action: string, input: Record<string, unknown>): Promise<any> => w.admin!.admin.run(w.admin!.admin.actor(1), action, { target: 2, ...input });
  const ada = () => w.sb.getPlayer(2)!;
  /** Runs an edit that should work, and shows the error when it doesn't. */
  const done = async (action: string, input: Record<string, unknown>) => { const r = await act(action, input); assert.equal(r.ok, true, r.error); return r; };

  it('moves a student between years, re-enrolling their classes', async () => {
    const { ada: player } = await two();
    const r = await act('year', { year: 4 });
    assert.equal(r.ok, true, r.error);
    assert.equal(ada().data.school.year, 4);
    assert.ok(ada().data.school.enrolled.length > 0);
    for (const id of ada().data.school.enrolled) assert.ok(w.sb.subjects.get(id)!.years.includes(4), `${id} is taught in year 4`);
    assert.equal(ada().metadata.get('school:yearClasses'), 0);
    assert.match(player.pushed('notify').at(-1)?.message ?? '', /year 4/);
    assert.equal((await act('year', { year: 9 })).ok, false);
    assert.equal((await act('year', { year: 4 })).ok, false, 'already there');
  });

  it('plays a character as one of the game\'s own characters (an NPC look)', async () => {
    const { ada: player } = await two({ core: { characters: { npcLooks: { enabled: true, allowed: ['EleazarFig', 'GerboldOllivander'] } } } });
    assert.deepEqual(w.admin!.admin.lists(['admin.character']).npcLooks.map((l: { id: string }) => l.id), ['EleazarFig', 'GerboldOllivander']);
    assert.equal((await act('npclook', { look: 'Voldemort' })).ok, false, 'not on the list');
    const r = await done('npclook', { look: 'eleazarfig' });
    assert.match(r.message, /EleazarFig/);
    assert.equal(player.transmog, 'EleazarFig');
    assert.equal(ada().npcLook.get(), 'EleazarFig');
    assert.match(player.pushed('notify').at(-1)?.message ?? '', /changed how you look/);
    assert.equal((await act('npclook', { look: 'EleazarFig' })).ok, false, 'already on');
    await w.host.command(1, '/npclook 2 none');
    assert.equal(player.transmog, '');
    assert.equal(ada().npcLook.get(), null);
  });

  it('changes house, stage and exam results, past the school rules', async () => {
    await two();
    await done('house', { house: 'gryffindor' });
    assert.equal(ada().data.school.house, 'Gryffindor');
    // A year 1 can't sit N.E.W.T.s under the school's rules; staff can still write one down.
    await done('exam', { kind: 'newt', subject: 'charms', grade: 'o' });
    assert.equal(ada().data.school.newts.charms, 'O');
    await done('exam', { kind: 'newt', subject: 'charms', grade: 'none' });
    assert.equal(ada().data.school.newts.charms, undefined);
    assert.equal((await act('exam', { kind: 'owl', subject: 'charms', grade: 'Q' })).ok, false);

    await done('stage', { stage: 'graduate' });
    assert.equal(ada().data.stage, 'graduate');
    assert.deepEqual(ada().data.school.enrolled, []);
    assert.ok(ada().data.school.graduatedAt);
    await done('stage', { stage: 'student' });
    assert.equal(ada().data.stage, 'student');
    assert.equal(ada().data.school.graduatedAt, null);
    assert.ok(ada().data.school.enrolled.length > 0);
    await done('house', { house: 'Unaffiliated' });
    assert.equal(ada().data.school.house, 'Unaffiliated');
  });

  it('awards house points and gives school roles', async () => {
    await two();
    await act('house', { house: 'Hufflepuff' });
    await done('points', { points: 25, reason: 'Kindness' });
    assert.equal(ada().data.school.housePoints, 25);
    assert.equal((await w.school!.api.housePoints()).Hufflepuff, 25);
    await done('schoolRole', { role: 'prefect' });
    assert.deepEqual(ada().data.school.roles, ['prefect']);
    await done('schoolRole', { role: 'prefect', remove: true });
    assert.deepEqual(ada().data.school.roles, []);
  });

  it('teaches and takes spells, and sets levels', async () => {
    await two();
    await done('spell', { spell: 'Accio' });
    assert.ok(w.sb.getPlayer(2)!.metadata.get<string[]>('spells')!.includes('Accio'));
    assert.equal((await act('spell', { spell: 'Accio' })).ok, false, 'already known');
    await done('spell', { spell: 'Accio', remove: true });
    assert.equal((await act('spell', { spell: 'not a spell!' })).ok, false);

    await done('level', { mode: 'set', value: 12 });
    assert.equal(w.leveling!.api.level(ada()), 12);
    assert.equal((await act('level', { mode: 'set', value: 1000 })).ok, false);
    const xp = w.leveling!.api.get(ada()).xp;
    await done('level', { mode: 'add', value: 50 });
    assert.equal(w.leveling!.api.get(ada()).xp, xp + 50);
  });

  it('gives any job at any grade (requirements skipped), and takes it away', async () => {
    await two();
    // A first-year with no N.E.W.T.s can't be an Auror by the rules. Staff can make them one.
    assert.equal(ada().setJob('auror', 1).ok, false);
    const r = await act('job', { job: 'auror', grade: 1 });
    assert.equal(r.ok, true, r.error);
    assert.equal(ada().data.job.name, 'auror');
    assert.equal(ada().data.job.grade, 1);
    assert.equal((await act('job', { job: 'auror', grade: 99 })).ok, false);
    await done('duty', { on: true });
    assert.equal(ada().data.job.onDuty, true);
    await done('job', { remove: true });
    assert.equal(ada().data.job.name, 'unemployed');
  });

  it('renames a character and changes their details', async () => {
    const { ada: player } = await two();
    const r = await act('charinfo', { firstName: 'Ada', lastName: 'Thornfield', birthdate: '1878-03-02' });
    assert.equal(r.ok, true, r.error);
    assert.equal(ada().data.charinfo.lastName, 'Thornfield');
    assert.equal(ada().data.charinfo.birthdate, '1878-03-02');
    assert.match(player.pushed('notify').at(-1)?.message ?? '', /Ada Thornfield/);
    assert.equal((await act('charinfo', { firstName: 'X' })).ok, false, 'too short');
    assert.equal((await act('charinfo', { birthdate: 'last tuesday' })).ok, false);
  });

  it('sets money and takes items', async () => {
    await two();
    await done('money', { account: 'purse', amount: '2g', op: 'set' });
    assert.equal(ada().money.get('purse'), 2 * 493);
    assert.equal((await act('money', { account: 'purse', amount: '3g', op: 'take' })).ok, false, "she doesn't have that much");
    const item = Object.keys(w.sb.items.all())[0]!;
    await done('item', { item, count: 2 });
    await done('item', { item, count: 1, take: true });
    assert.equal(ada().items.count(item), 1);
    assert.equal((await act('item', { item, count: 5, take: true })).ok, false);
  });

  it('gives and takes brooms, and puts them back when the character is loaded again', async () => {
    const { ada: player, stable, staff } = await two();
    const s = await call(1, 'sb-admin:open');
    assert.deepEqual(s.mounts.map((m: { label: string }) => m.label), ['Ember Dash Broom', 'Hogwarts Broom', 'Hippogriff'], 'brooms first, named from the game ids');
    assert.ok(s.items.every((i: { category?: string }) => typeof i.category === 'string'), 'every item says what kind it is');

    await done('mount', { mount: 'Broom_Hogwarts' });
    assert.deepEqual(stable.get(2), ['Broom_Hogwarts']);
    assert.deepEqual(ada().metadata.get('admin:mounts'), ['Broom_Hogwarts']);
    assert.match(player.pushed('notify').at(-1)?.message ?? '', /Hogwarts Broom/);
    assert.equal((await act('mount', { mount: 'Broom_Hogwarts' })).ok, false, 'she already has it');
    assert.equal((await act('mount', { mount: 'a flying carpet' })).ok, false);
    // By name, the way it is typed in chat; no name at all is the first broom.
    await w.host.command(1, '/givebroom 2 ember dash');
    assert.match(staff.chat.at(-1)!, /Ember Dash Broom/);
    assert.deepEqual(stable.get(2), ['Broom_Hogwarts', 'Broom_EmberDash']);
    const d = await call(1, 'sb-admin:details', { source: 2 });
    assert.deepEqual(d.character.mounts, ['Ember Dash Broom', 'Hogwarts Broom']);
    assert.ok(Array.isArray(d.character.items));

    await done('mount', { mount: 'Ember Dash Broom', take: true });
    assert.deepEqual(stable.get(2), ['Broom_Hogwarts']);
    assert.equal((await act('mount', { mount: 'Broom_EmberDash', take: true })).ok, false, 'nothing left to take');

    // She leaves: the game forgets its inventory. Back in play, the broom is hers again.
    w.host.leave(2);
    stable.delete(2);
    await flush();
    w.host.join(2, 'acc-2');
    await flush();
    await w.host.command(2, '/play 1');
    await flush();
    assert.deepEqual(stable.get(2), ['Broom_Hogwarts']);
    const edits = (await w.admin!.api.history(w.sb.accounts.get(2)!.spellboxId!)).filter((h) => h.kind === 'edit').map((e) => e.reason);
    assert.ok(edits.includes('+Hogwarts Broom') && edits.includes('-Ember Dash Broom'));
  });

  it('logs every edit on the player\'s record, and moderators can\'t edit', async () => {
    const { adaId } = await two();
    await act('year', { year: 3 });
    await act('job', { job: 'auror', grade: 0 });
    const edits = (await w.admin!.api.history(adaId)).filter((h) => h.kind === 'edit');
    assert.equal(edits.length, 2);
    assert.match(edits.map((e) => e.reason).join('\n'), /year 1 → 3/);
    assert.match(edits[0]!.reason, /Unemployed → Auror/);
    assert.ok(edits.every((e) => /^E-[A-Z0-9]{6}$/.test(e.ref)));
    assert.ok(w.admin!.admin.activity().some((a) => a.action === 'set the school year of'));

    await playable(w, 3, 'acc-3');
    await w.host.consoleCommand('sbadmin role add 3 moderator');
    for (const [action, input] of [['year', { year: 5 }], ['job', { job: 'auror' }], ['charinfo', { lastName: 'Nope' }], ['spell', { spell: 'Lumos' }], ['level', { value: 5 }]] as const) {
      const r = await call(3, 'sb-admin:act', { action, target: 2, ...input });
      assert.equal(r.ok, false, `${action} needs more than moderator`);
    }
    assert.equal(ada().data.school.year, 3);
  });

  it('chat commands and the menu lists', async () => {
    const { staff } = await two();
    await w.host.command(1, '/setyear 2 6');
    assert.equal(ada().data.school.year, 6);
    await w.host.command(1, '/sethouse 2 Slytherin');
    assert.equal(ada().data.school.house, 'Slytherin');
    await w.host.command(1, '/setexam 2 owl potions E');
    assert.equal(ada().data.school.owls.potions, 'E');
    await w.host.command(1, '/setname 2 Ada Van Der Berg');
    assert.equal(ada().data.charinfo.lastName, 'Van Der Berg');
    await w.host.command(1, '/setstage 2 graduate');
    assert.equal(ada().data.stage, 'graduate');
    assert.match(staff.chat.at(-1)!, /left Hogwarts/);

    const s = await call(1, 'sb-admin:open');
    assert.ok(s.jobs.some((j: { name: string }) => j.name === 'auror'));
    assert.ok(s.subjects.length > 0);
    assert.equal(s.defaultJob, 'unemployed');
    assert.deepEqual(s.features, { school: true, spells: true, leveling: true });
    const d = await call(1, 'sb-admin:details', { source: 2 });
    assert.equal(d.character.school.owls.potions, 'E');
    assert.equal(d.character.lastName, 'Van Der Berg');
    assert.ok(d.character.level.level >= 1);
    assert.ok(Array.isArray(d.character.spells));
  });
});

describe('sb-admin store and staff workflow', () => {
  it('finds bans by account or identifier, lets expired and lifted ones go, and learns new PCs', async () => {
    let now = Date.parse('2026-06-01T12:00:00Z');
    w = await boot({ adminWorld: fakeWorld().world, clock: () => now });
    const store = w.admin!.admin.store;
    const base = { citizenId: null, reason: 'test', authorId: 'console', authorName: 'Console' } as const;
    // A pile of bans, so the lookups have something to search through.
    for (let i = 0; i < 60; i++) await store.add({ ...base, kind: 'ban', accountId: `SB-F${String(i).padStart(5, '0')}`, targetName: `filler ${i}`, ids: [`arcane:f${i}`], expiresAt: null });
    const short = await store.add({ ...base, kind: 'ban', accountId: 'SB-SHORT1', targetName: 'Short', ids: ['hwid:short'], expiresAt: new Date(now + 60_000).toISOString() });
    const perm = await store.add({ ...base, kind: 'ban', accountId: 'SB-PERM01', targetName: 'Perm', ids: ['arcane:perm'], expiresAt: null });
    assert.match(perm.ref, /^B-/);
    assert.ok(perm.id > short.id, 'the new row knows its id');

    assert.equal(store.findBan('SB-SHORT1', [])?.ref, short.ref);
    assert.equal(store.findBan(null, ['hwid:short'])?.ref, short.ref);
    assert.equal(store.findBan('SB-NOBODY', ['arcane:perm', 'ip:1.2.3.4'])?.ref, perm.ref);
    assert.equal(store.findBan('SB-NOBODY', ['arcane:nope']), undefined);
    assert.equal(store.activeBans().length, 62);

    now += 2 * 60_000;
    assert.equal(store.findBan('SB-SHORT1', ['hwid:short']), undefined, 'expired');
    assert.equal(store.activeBans().length, 61);

    await store.addBanIds(perm, ['arcane:newpc']);
    assert.equal(store.findBan(null, ['arcane:newpc'])?.ref, perm.ref, 'a new PC is caught too');

    const lifted = await store.revoke(perm.ref, 'Console', 'appeal');
    assert.equal(lifted?.revokedBy, 'Console');
    assert.equal(store.findBan('SB-PERM01', ['arcane:newpc']), undefined);
    assert.equal(await store.revoke(perm.ref, 'Console', 'again'), undefined, 'only once');

    // Read back from the database the way a restart would, the index comes out the same.
    await store.load();
    assert.equal(store.activeBans().length, 60);
    assert.equal(store.findBan(null, ['arcane:f7'])?.targetName, 'filler 7');
  });

  it('counts history once it runs past a page, and not before', async () => {
    const { adaId } = await two();
    for (let i = 0; i < 3; i++) await w.host.command(1, `/note 2 note ${i}`);
    const small = await w.admin!.admin.store.history({ accountId: adaId, limit: 50 });
    assert.deepEqual([small.rows.length, small.total], [3, 3]);
    const paged = await w.admin!.admin.store.history({ accountId: adaId, limit: 2 });
    assert.deepEqual([paged.rows.length, paged.total], [2, 3]);
    const next = await w.admin!.admin.store.history({ accountId: adaId, limit: 2, offset: 2 });
    assert.deepEqual([next.rows.length, next.total, next.rows[0]!.reason], [1, 3, 'note 0']);
    assert.deepEqual(await w.admin!.admin.store.counts(adaId), { ban: 0, warn: 0, kick: 0, note: 3, edit: 0 });
  });

  it('reports: the player hears when someone takes it, a close only lands once, and the menu shows the newest', async () => {
    const { ada } = await two();
    const mod = await playable(w, 3, 'acc-3');
    await w.host.consoleCommand('sbadmin role add 3 admin');
    await w.host.command(2, '/report the door is stuck');
    const menu = await call(1, 'sb-admin:open');
    assert.equal(menu.reports, 1);
    assert.equal(menu.latestReports[0].message, 'the door is stuck');
    const ref = menu.latestReports[0].ref;
    const modNotices = mod.pushed('sb-admin:notice').length;

    const took = await call(1, 'sb-admin:act', { action: 'report', ref, status: 'claimed' });
    assert.equal(took.ok, true);
    assert.match(ada.pushed('sb-admin:notice').at(-1).text, new RegExp(`looking into your report ${ref}`));
    const again = await call(1, 'sb-admin:act', { action: 'report', ref, status: 'claimed' });
    assert.match(again.message, /already have/);
    const over = await call(3, 'sb-admin:act', { action: 'report', ref, status: 'claimed' });
    assert.match(over.message, /taken over from/);
    assert.equal(mod.pushed('sb-admin:notice').length, modNotices, 'taking it over sends no notice to staff');

    const noticesBefore = ada.pushed('sb-admin:notice').length;
    assert.equal((await call(3, 'sb-admin:act', { action: 'report', ref, status: 'closed', note: 'Fixed' })).ok, true);
    const twice = await call(1, 'sb-admin:act', { action: 'report', ref, status: 'closed', note: 'Fixed too' });
    assert.equal(twice.ok, false);
    assert.match(twice.error, /already closed/);
    assert.equal(ada.pushed('sb-admin:notice').length, noticesBefore + 1, 'told once');

    const after = await call(1, 'sb-admin:refresh');
    assert.equal(after.reports, 0);
    assert.deepEqual(after.latestReports, []);
    assert.equal((await w.admin!.admin.store.reports('all')).length, 1);
  });

  it("doesn't send a newcomer back to the spot of whoever had their session before", async () => {
    const { moves, staff } = await two();
    await w.host.command(1, '/bring 2');
    w.host.leave(2);
    await flush();
    await playable(w, 2, 'acc-9');
    const before = moves.length;
    await w.host.command(1, '/sendback 2');
    assert.match(staff.chat.at(-1)!, /Nowhere to send them back to/);
    assert.equal(moves.length, before);
  });

  it('opens the card of an offline account with its record', async () => {
    const { adaId } = await two();
    await w.host.command(1, '/warn 2 Mind the stairs');
    w.host.leave(2);
    await flush();
    const d = await call(1, 'sb-admin:details', { accountId: adaId });
    assert.equal(d.live, null);
    assert.equal(d.account.spellboxId, adaId);
    assert.equal(d.history[0].reason, 'Mind the stairs');
  });
});
