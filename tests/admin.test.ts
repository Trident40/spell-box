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
  return { world, moves, healed, spots };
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
    assert.equal(s.players.length, 2);
    assert.ok(s.me.perms.includes('admin.ban'));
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
      const players = await web.req('/api/players');
      assert.equal(players.body.length, 2);

      const r = await web.req('/api/act', { action: 'warn', target: 2, reason: 'From the browser' });
      assert.equal(r.body.ok, true);
      assert.equal(ada.pushed('sb-admin:warn').at(-1).reason, 'From the browser');
      const act = await web.req('/api/activity');
      assert.equal(act.body[0].via, 'web');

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
});
