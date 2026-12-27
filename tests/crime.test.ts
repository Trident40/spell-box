import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { coins, getAuror, getCrime, withOwnDatabase, type SpellBoxPlayer } from '@spellbox/sdk';
import { ALL, boot, flush, playable, type World } from './harness.js';
import { acrossResources } from './boundary.js';
import type { AurorWorld } from '../resources/sb-auror/server/register.js';
import { register as registerCrime, parseCrimeConfig, type Crime, type CrimeWorld } from '../resources/sb-crime/server/register.js';

let w: World;
let crime: Crime;
afterEach(async () => { await w?.stop(); });

type Where = { area: string; region: string; x: number; y: number; z: number };
let now = Date.parse('2026-12-17T10:00:00Z');
let roll = 0.99;
/** Things sb-crime is waiting on (a brew, someone making up their mind). Tests let them through by hand. */
let waits: { ms: number; go: () => void }[] = [];
const pos = new Map<number, Where>();
const helpless = new Set<number>();
const effects: string[] = [];
const at = (source: number, x: number, region = 'HM_HighStreet') => pos.set(source, { area: 'Overland', region, x, y: 0, z: 0 });

/** No waiting about in tests: every progress bar is off unless a test turns one on. */
const QUICK = { gather: { ms: 0 }, restraint: { tieMs: 0, untieMs: 0 }, robbery: { ms: 0 } };
const merge = (a: any, b: any): any => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof a?.[k] === 'object' ? merge(a[k], v) : v;
  return out;
};

async function start(config: Record<string, unknown> = {}, extra: Parameters<typeof boot>[0] = {}) {
  now = Date.parse('2026-12-17T10:00:00Z');
  roll = 0.99;
  waits = [];
  pos.clear(); helpless.clear(); effects.length = 0;
  const aurorWorld: AurorWorld = {
    position: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { x: 0, y: 0, z: 0 } : null),
    area: () => 'Overland', hold: () => true, release: () => {}, follow: () => true, stopFollow: () => {}, teleport: () => {}, holster: () => {}, clip: () => {},
  };
  w = await boot({ school: { allowMatureStudents: true, day: { enabled: false } }, auror: { restrain: { castMs: 0 } }, aurorWorld, clock: () => now, resources: [...ALL, 'sb-auror'], ...extra });
  const world: CrimeWorld = {
    where: (s) => (w.host.getPlayer(s) ? pos.get(s) ?? { area: 'Overland', region: 'HM_HighStreet', x: 0, y: 0, z: 0 } : null),
    helpless: (s) => helpless.has(s),
    effect: (s, name, seconds) => { effects.push(`${s} ${name} ${seconds}`); return true; },
  };
  crime = await registerCrime(withOwnDatabase(acrossResources(w.sb)), {
    config: merge(QUICK, config), world, clock: () => now, random: () => roll,
    wait: (ms) => new Promise<void>((go) => { waits.push({ ms, go }); }),
    eye: () => w.exports['sb-3rdeye']?.eye as never,
    auror: () => w.exports['sb-auror']?.auror as never,
  });
  w.exports['sb-crime'] = { crime: crime.api };
  await new Promise((r) => setTimeout(r, 5));
}
const adult = async (id: number, account = `acc-${id}`) => { await playable(w, id, account, 'female mature'); at(id, 0); return w.sb.getPlayer(id)!; };
const student = async (id: number) => { await playable(w, id, `acc-${id}`); at(id, 0); return w.sb.getPlayer(id)!; };
const officer = (p: SpellBoxPlayer) => {
  p.updateSchool((s) => ({ ...s, newts: { ...s.newts, defence: 'O', charms: 'O', potions: 'O', transfiguration: 'O' } }));
  assert.ok(p.setJob('auror', 3).ok);
  p.setDuty(true);
  return p;
};
const auror = () => getAuror()!;
const cid = (id: number) => w.sb.getPlayer(id)!.citizenId;
const said = (id: number) => w.host.getPlayer(id)!.pushed('notify').at(-1)?.message ?? '';
const settle = async () => { await flush(); await new Promise((r) => setTimeout(r, 5)); await flush(); };
const menuOf = (id: number) => w.host.getPlayer(id)!.pushed('ui').at(-1);
const answer = async (id: number, value: string | null) => { await settle(); const m = menuOf(id); await w.host.callClient(id, 'spellbox:uiResult', { id: m.id, value }); await flush(); return m; };

let cbId = 900;
async function call(source: number, name: string, input: unknown = {}) {
  const id = ++cbId;
  await w.host.callClient(source, 'spellbox:cb', { id, name, input });
  const reply = w.host.getPlayer(source)!.events.find((e) => e.name === 'spellbox:cbr' && e.payload.id === id)?.payload;
  assert.ok(reply, `${name} answered`);
  return reply.result ?? reply;
}

/** The owner, standing at `x`, puts a place down with /crimeplace. */
async function place(what: string, x: number, region = 'HM_HighStreet') {
  if (!w.sb.getPlayer(9)) await adult(9, 'acc-owner');
  at(9, x, region);
  await w.host.command(9, `/crimeplace ${what}`);
  at(9, 90_000);
}

describe('sb-crime: what is illegal, and who can take part', () => {
  it('tells the Office what is contraband and which charges go with it', async () => {
    await start();
    assert.equal(auror().contraband.get('living_death')?.severity, 3);
    assert.equal(auror().contraband.get('billywig_stings')?.severity, 1);
    assert.equal(auror().contraband.get('hand_of_glory')?.charge, 'dark_artefact');
    assert.equal(auror().contraband.get('smuggler_crate')?.charge, 'smuggling');
    assert.equal(auror().contraband.get('binding_rope'), null, 'a rope is only a rope');
    assert.ok(w.sb.items.get('bootleg_felix')?.usable);
    const s = await adult(2);
    for (const id of ['contraband', 'trafficking', 'illicit_brewing', 'smuggling', 'unlawful_restraint', 'robbery']) {
      const r = await auror().charge({ citizenId: s.citizenId, charges: [id], outcome: 'caution' });
      assert.ok(r.ok, `${id}: ${r.ok ? '' : r.reason}`);
    }
  });

  it('lets another resource flag its own items, with a price the fences pay', async () => {
    await start();
    const api = getCrime()!;
    assert.equal(api.flag('no_such_thing', 2), false);
    assert.equal(api.flag('quill', 2, { value: coins(1) }), true);
    assert.equal(api.isContraband('quill'), true);
    assert.equal(api.isContraband('parchment'), false);
    assert.equal(auror().contraband.get('quill')?.severity, 2, 'the Office knows too');
    assert.equal(api.priceOf('quill'), coins(1));
    assert.ok(api.goods().some((g) => g.item === 'quill' && g.severity === 2));
    // sb-auror restarting forgets flags; sb-crime puts them back.
    auror().contraband.unflag('quill');
    assert.equal(crime.flagAll(), true);
    assert.equal(auror().contraband.get('quill')?.severity, 2);
  });

  it('keeps students and officers on duty out of it', async () => {
    await start();
    await place('fence knockturn Borgin', 0);
    await place('still cellar', 0);
    const kid = await student(2);
    const grown = await adult(3);
    const api = getCrime()!;
    assert.equal(api.allowed(kid), false);
    assert.equal(api.allowed(grown), true);
    const refused = await call(2, 'sb-crime:fence', { fence: 'knockturn' });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /student/i);
    assert.equal((await call(2, 'sb-crime:still', { still: 'cellar' })).ok, false);
    assert.equal((await call(2, 'sb-crime:hello')).key, '', 'no hands-up key for a student');
    assert.equal((await call(3, 'sb-crime:hello')).key, 'y');
    assert.ok((await call(3, 'sb-crime:fence', { fence: 'knockturn' })).ok);

    // A student can't even drink the stuff.
    kid.items.add('billywig_fizz', 1);
    await w.sb.items.use(kid, kid.items.list().find((i) => i.name === 'billywig_fizz')!.slot);
    assert.equal(kid.items.count('billywig_fizz'), 1);

    officer(grown);
    assert.equal(api.allowed(grown), false, 'not while on duty');
    assert.match((await call(3, 'sb-crime:fence', { fence: 'knockturn' })).reason, /duty/i);
    await w.stop();

    await start({ adultsOnly: false });
    const second = await student(2);
    assert.equal(getCrime()!.allowed(second), true, 'the owner can open it to students');
  });

  it('refuses a config that makes no sense, and fills in what is missing', () => {
    assert.throws(() => parseCrimeConfig({ goods: { 'Bad Name': { label: 'x', severity: 1 } } }));
    assert.throws(() => parseCrimeConfig({ fences: { floor: 3 } }));
    const c = parseCrimeConfig({ robbery: { maxItems: 1 } });
    assert.equal(c.robbery.maxItems, 1);
    assert.equal(c.robbery.maxCoin, coins(15));
    assert.equal(c.adultsOnly, true);
    assert.deepEqual(c.safeZones.regions, ['hogwarts', 'hog_']);
  });
});

describe('sb-crime: fences', () => {
  it('pays less the more it is sold, and the price creeps back', async () => {
    await start();
    await place('fence knockturn Mr Borgin', 0);
    const p = await adult(2);
    p.items.add('doxy_venom', 12);
    const purse = p.money.get('purse');
    const view = (await call(2, 'sb-crime:fence', { fence: 'knockturn' })).view;
    assert.equal(view.screen, 'fence');
    assert.equal(view.fence.label, 'Mr Borgin');
    const row = view.buys.find((b: any) => b.item === 'doxy_venom');
    assert.equal(row.price, coins(1));
    assert.equal(row.pct, 100);
    assert.equal(row.have, 12);
    assert.deepEqual(row.totals.slice(0, 2), [coins(1), coins(1) + Math.floor(coins(1) * 0.96)]);
    assert.equal(view.buys[0].item, 'doxy_venom', 'what you carry is listed first');

    const sold = await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 5 });
    assert.ok(sold.ok, sold.reason);
    const five = [0, 1, 2, 3, 4].reduce((sum, i) => sum + Math.floor(coins(1) * (1 - 0.04 * i)), 0);
    assert.equal(p.money.get('purse'), purse + five);
    assert.equal(p.items.count('doxy_venom'), 7);
    assert.equal(getCrime()!.priceOf('doxy_venom'), Math.floor(coins(1) * 0.8), 'five sold: 20% off');
    assert.equal(sold.view.buys.find((b: any) => b.item === 'doxy_venom').pct, 80);

    now += 2.5 * 3_600_000; // 6 an hour come back
    assert.equal(getCrime()!.priceOf('doxy_venom'), coins(1));

    assert.equal((await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 11 })).ok, false, 'ten at a time');
    assert.equal((await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 8 })).ok, false, 'only has seven');
    assert.equal((await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: -1 })).ok, false);
    assert.equal((await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 1.5 })).ok, false);
    assert.equal((await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'quill', count: 1 })).ok, false, 'not a fence\'s thing');
    assert.equal(p.items.count('doxy_venom'), 7);
  });

  it('never pays less than the floor, and remembers the market over a restart', async () => {
    await start({ fences: { dropPerSale: 0.5, floor: 0.4 } });
    await place('fence knockturn', 0);
    const p = await adult(2);
    p.items.add('doxy_venom', 4);
    await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 4 });
    assert.equal(getCrime()!.priceOf('doxy_venom'), Math.floor(coins(1) * 0.4));
    await flush();
    const again = await registerCrime(withOwnDatabase(acrossResources(w.sb)), { config: { fences: { dropPerSale: 0.5, floor: 0.4 } }, clock: () => now });
    assert.equal(again.api.priceOf('doxy_venom'), Math.floor(coins(1) * 0.4), 'the glut is in the database');
    assert.equal(again.places().length, 1, 'and so is the fence');
  });

  it('sells ropes and restricted goods for coin, with the reason in the ledger', async () => {
    await start();
    await place('fence knockturn', 0);
    const p = await adult(2);
    p.money.add('purse', coins(10), 'test');
    const purse = p.money.get('purse');
    const view = (await call(2, 'sb-crime:fence', { fence: 'knockturn' })).view;
    assert.ok(view.sells.some((s: any) => s.item === 'binding_rope' && s.price === coins(2)));
    assert.ok(view.sells.some((s: any) => s.item === 'acromantula_venom'));
    assert.ok(!view.sells.some((s: any) => s.item === 'living_death'), 'finished potions are brewed, not bought');
    const bought = await call(2, 'sb-crime:fenceBuy', { fence: 'knockturn', item: 'binding_rope', count: 2 });
    assert.ok(bought.ok, bought.reason);
    assert.equal(p.items.count('binding_rope'), 2);
    assert.equal(p.money.get('purse'), purse - coins(4));
    assert.equal((await call(2, 'sb-crime:fenceBuy', { fence: 'knockturn', item: 'hand_of_glory', count: 1 })).ok, false, 'can\'t afford it');
    assert.equal((await call(2, 'sb-crime:fenceBuy', { fence: 'knockturn', item: 'quill', count: 1 })).ok, false, 'not stocked');
    assert.equal(p.money.get('purse'), purse - coins(4));
  });

  it('only deals where the character is standing, in hours, one fence at a time', async () => {
    await start({ fences: { rotateMinutes: 60, openAtOnce: 1 } });
    await place('fence a', 0);
    await place('fence b', 50_000);
    const p = await adult(2);
    const open = () => getCrime()!.fences().filter((f) => f.open).map((f) => f.id);
    const first = open();
    assert.equal(first.length, 1, 'one open at a time');
    now += 60 * 60_000;
    assert.notEqual(open()[0], first[0], 'the dealing moves on');
    const shut = open()[0] === 'a' ? 'b' : 'a';
    at(2, shut === 'a' ? 0 : 50_000);
    assert.match((await call(2, 'sb-crime:fence', { fence: shut })).reason, /nobody|not here|gone|quiet/i);
    at(2, shut === 'a' ? 50_000 : 0);
    assert.ok((await call(2, 'sb-crime:fence', { fence: open()[0] })).ok);
    at(2, 20_000);
    assert.equal((await call(2, 'sb-crime:fence', { fence: open()[0] })).ok, false, 'too far away');
    await w.stop();

    const hour = new Date(Date.parse('2026-12-17T10:00:00Z')).getHours();
    await start({ fences: { hours: { from: (hour + 2) % 24, to: (hour + 4) % 24 } } });
    await place('fence a', 0);
    await adult(2);
    assert.equal((await call(2, 'sb-crime:fence', { fence: 'a' })).ok, false, 'not at this hour');
    now += 2 * 3_600_000;
    assert.ok((await call(2, 'sb-crime:fence', { fence: 'a' })).ok);
  });

  it('sometimes gets noticed', async () => {
    await start({ fences: { reportChance: 1 } });
    await place('fence knockturn', 0);
    const p = await adult(2);
    p.items.add('doxy_venom', 1);
    roll = 0;
    await call(2, 'sb-crime:fenceSell', { fence: 'knockturn', item: 'doxy_venom', count: 1 });
    await settle();
    const [r] = await auror().reports();
    assert.equal(r!.kind, 'trafficking');
    assert.doesNotMatch(`${r!.summary} ${r!.description}`, /Ada|Pennyfeather/, 'never a name');
    assert.match(r!.description, /witch/i);
    assert.equal(r!.where, 'High Street');
  });
});

describe('sb-crime: gathering and brewing', () => {
  it('picks a spot clean for a while', async () => {
    await start();
    await place('gather marsh billywig_stings', 0);
    const p = await adult(2);
    roll = 0.99;
    await w.host.command(2, '/gather');
    assert.equal(p.items.count('billywig_stings'), 2);
    await w.host.command(2, '/gather');
    assert.equal(p.items.count('billywig_stings'), 2, 'nothing left for now');
    assert.match(said(2), /5 min/);
    now += 301_000;
    roll = 0;
    await w.host.command(2, '/gather');
    assert.equal(p.items.count('billywig_stings'), 3);
    at(2, 10_000);
    now += 301_000;
    await w.host.command(2, '/gather');
    assert.equal(p.items.count('billywig_stings'), 3, 'nothing grows here');
  });

  it('brews when the ingredients are there and the character stays', async () => {
    await start();
    await place('still cellar The Cellar', 0);
    const p = await adult(2);
    const view = (await call(2, 'sb-crime:still', { still: 'cellar' })).view;
    assert.equal(view.screen, 'brew');
    const fizz = view.recipes.find((r: any) => r.id === 'billywig_fizz');
    assert.ok(fizz && fizz.inputs.length > 0 && fizz.inputs.every((i: any) => i.have === 0));
    assert.equal((await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' })).ok, false, 'nothing to brew with');
    for (const i of fizz.inputs) p.items.add(i.item, i.need * 3);

    // 1: it works.
    let r = await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' });
    assert.ok(r.ok, r.reason);
    assert.equal(r.view.brewing.recipe, 'billywig_fizz');
    assert.equal(p.items.count('billywig_fizz'), 0, 'not until it has bubbled');
    assert.equal((await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' })).ok, false, 'one pot at a time');
    assert.equal(waits.at(-1)!.ms, fizz.seconds * 1000);
    waits.at(-1)!.go();
    await settle();
    assert.equal(p.items.count('billywig_fizz'), fizz.count);
    for (const i of fizz.inputs) assert.equal(p.items.count(i.item), i.need * 2);
    const done = w.host.getPlayer(2)!.pushed('crime:brewed').at(-1);
    assert.equal(done.ok, true);
    assert.equal(done.view.brewing, null);

    await new Promise((r) => setTimeout(r, 1100)); // the callback is rate-limited, on the real clock
    // 2: it goes wrong, and the ingredients are gone all the same.
    roll = 0;
    r = await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' });
    assert.ok(r.ok, JSON.stringify(r));
    waits.at(-1)!.go();
    await settle();
    assert.equal(p.items.count('billywig_fizz'), fizz.count);
    for (const i of fizz.inputs) assert.equal(p.items.count(i.item), i.need);
    assert.equal(w.host.getPlayer(2)!.pushed('crime:brewed').at(-1).ok, false);

    // 3: walking off spoils nothing but the afternoon.
    roll = 0.99;
    r = await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' });
    assert.ok(r.ok, r.reason);
    at(2, 30_000);
    waits.at(-1)!.go();
    await settle();
    assert.equal(p.items.count('billywig_fizz'), fizz.count);
    for (const i of fizz.inputs) assert.equal(p.items.count(i.item), i.need, 'kept');

    await new Promise((r) => setTimeout(r, 1100));
    // 4: stopping it.
    at(2, 0);
    r = await call(2, 'sb-crime:brew', { still: 'cellar', recipe: 'billywig_fizz' });
    assert.ok(r.ok, r.reason);
    await call(2, 'sb-crime:brewCancel');
    waits.at(-1)!.go();
    await settle();
    assert.equal(p.items.count('billywig_fizz'), fizz.count);
  });

  it('drinks with words, and with a game effect only when the owner names one', async () => {
    await start({ brewing: { effects: { billywig_fizz: { effect: 'Levitate', seconds: 12 } } } });
    const p = await adult(2);
    p.items.add('billywig_fizz', 1);
    p.items.add('living_death', 1);
    await w.sb.items.use(p, p.items.list().find((i) => i.name === 'billywig_fizz')!.slot);
    assert.equal(p.items.count('billywig_fizz'), 0);
    assert.match(said(2), /fizzes all the way down/);
    assert.deepEqual(effects, ['2 Levitate 12']);
    await w.sb.items.use(p, p.items.list().find((i) => i.name === 'living_death')!.slot);
    assert.match(said(2), /eyelids/);
    assert.equal(effects.length, 1, 'no effect named: words only');
  });
});

describe('sb-crime: binding ropes', () => {
  it('asks first, and silence is a no', async () => {
    await start();
    const a = await adult(2);
    const b = await adult(3);
    a.items.add('binding_rope', 2);
    assert.match((await getCrime()!.tie(a, a) as any).reason, /yourself/i);

    let done = getCrime()!.tie(a, b);
    const asked = await answer(3, 'no');
    assert.match(asked.title, /tie you up/i);
    let r = await done;
    assert.equal(r.ok, false);
    assert.equal(a.items.count('binding_rope'), 2, 'no rope used');
    assert.equal(auror().isRestrained(b), false);

    done = getCrime()!.tie(a, b);
    await flush();
    waits.at(-1)!.go(); // they never answer
    r = await done;
    assert.equal(r.ok, false);
    assert.equal(auror().isRestrained(b), false);
    await answer(3, 'yes'); // too late: the question has gone
    assert.equal(auror().isRestrained(b), false);

    done = getCrime()!.tie(a, b);
    await answer(3, 'yes');
    r = await done;
    assert.ok(r.ok, r.ok ? '' : r.reason);
    assert.equal(auror().restraint(b)?.kind, 'rope');
    assert.equal(a.items.count('binding_rope'), 1, 'the rope is used up');
    await settle();
    assert.equal((await auror().reports()).length, 0, 'agreeing to it is not a crime');
  });

  it('skips the question when they have their hands up or are down, and that is reported', async () => {
    await start();
    const a = await adult(2);
    const b = await adult(3);
    a.items.add('binding_rope', 1);
    await w.host.command(3, '/yield');
    assert.match(said(3), /hands are up/i);
    const r = await getCrime()!.tie(a, b);
    assert.ok(r.ok, r.ok ? '' : r.reason);
    assert.equal(auror().restraint(b)?.kind, 'rope');
    await settle();
    const [report] = await auror().reports();
    assert.equal(report!.kind, 'restraint');
    assert.doesNotMatch(report!.description, /Ada/);
    await w.stop();

    await start();
    const c = await adult(2);
    const d = await adult(3);
    c.items.add('binding_rope', 1);
    helpless.add(3);
    assert.ok((await getCrime()!.tie(c, d)).ok, 'someone knocked down can be tied');
    await w.stop();

    await start();
    const e = await adult(2);
    const f = await adult(3);
    e.items.add('binding_rope', 1);
    await w.host.command(3, '/yield');
    await w.host.command(3, '/yield');
    assert.match(said(3), /lower your hands/i);
    const done = getCrime()!.tie(e, f);
    await answer(3, 'no');
    assert.equal((await done).ok, false, 'hands down again: they are asked');
  });

  it('has limits: reach, safe places, students, cooldowns, and a breather afterwards', async () => {
    await start();
    const a = await adult(2);
    const b = await adult(3);
    const kid = await student(4);
    const c = await adult(5);
    a.items.add('binding_rope', 5);
    for (const id of [3, 4, 5]) helpless.add(id);
    const why = async (t: SpellBoxPlayer) => { const r = await getCrime()!.tie(a, t); return r.ok ? '' : r.reason; };

    assert.match(await why(kid), /student/i);
    at(3, 5000);
    assert.match(await why(b), /too far/i);
    at(3, 0, 'HOG_Class_Potions');
    assert.match(await why(b), /not here|safe|castle|school/i);
    assert.equal(getCrime()!.inSafeZone(b), true);
    at(3, 0);
    at(2, 0, 'Hogwarts');
    assert.match(await why(b), /not here|safe|castle|school/i, 'nor from inside the castle');
    at(2, 0);
    a.items.remove('binding_rope', 5);
    assert.match(await why(b), /rope/i);
    a.items.add('binding_rope', 5);

    assert.equal(await why(b), '');
    assert.match(await why(c), /10 min|wait|soon/i, 'one at a time, with a wait between');
    assert.equal(auror().isRestrained(c), false);
    assert.match(await why(b), /already/i);

    // The rope gives out after five minutes, and then they're left alone for a while.
    now += 301_000;
    await w.auror!.tick();
    assert.equal(auror().isRestrained(b), false);
    now += 10 * 60_000;
    assert.match(await why(b), /enough|leave|alone/i);
    now += 31 * 60_000;
    assert.equal(await why(b), '');
    assert.equal(a.items.count('binding_rope'), 3);
  });

  it('lets anyone cut a rope, but not an Auror\'s Incarcerous', async () => {
    await start();
    const a = await adult(2);
    const b = await adult(3);
    const passer = await adult(4);
    const off = officer(await adult(5));
    a.items.add('binding_rope', 1);
    helpless.add(3);
    await getCrime()!.tie(a, b);
    await w.host.command(4, `/untie ${cid(3)}`);
    assert.equal(auror().isRestrained(b), false);
    assert.match(said(3), /cut|free|loose/i);

    await auror().restrain(b, off);
    await w.host.command(4, `/untie ${cid(3)}`);
    assert.equal(auror().isRestrained(b), true, 'that takes Relashio and a badge');
    void passer;
  });

  it('can be switched off, or made rougher', async () => {
    await start({ restraint: { enabled: false } });
    const a = await adult(2);
    const b = await adult(3);
    a.items.add('binding_rope', 1);
    assert.equal((await getCrime()!.tie(a, b)).ok, false);
    await w.stop();
    await start({ restraint: { allowForce: true } });
    const c = await adult(2);
    const d = await adult(3);
    c.items.add('binding_rope', 1);
    assert.ok((await getCrime()!.tie(c, d)).ok, 'no question asked when the owner says so');
    await settle();
    assert.equal((await auror().reports())[0]!.kind, 'restraint');
  });
});

describe('sb-crime: robbery', () => {
  const tied = async (config: Record<string, unknown> = {}) => {
    await start(config);
    const a = await adult(2);
    const b = await adult(3);
    a.items.add('binding_rope', 1);
    helpless.add(3);
    assert.ok((await getCrime()!.tie(a, b)).ok);
    return { a, b };
  };

  it('takes some coin and a couple of things, never the wand, never everything', async () => {
    const { a, b } = await tied();
    b.money.add('purse', coins(100) - b.money.get('purse'), 'test');
    b.items.add('quill', 3);
    b.items.add('parchment', 1);
    b.items.add('chocolate_frog', 2);
    const wand = b.items.list().find((i) => w.sb.items.get(i.name)?.category === 'wand');
    const purseA = a.money.get('purse');
    const robbed: any[] = [];
    w.sb.on('crime:robbed', (_by: unknown, _t: unknown, taken: unknown) => robbed.push(taken));

    const done = w.host.command(2, `/rob ${cid(3)}`);
    await flush();
    let menu = menuOf(2);
    assert.match(menu.title, /Robbing Ada/);
    assert.equal(menu.items[0].value, 'coin');
    assert.match(menu.items[0].label, /15 Galleons/, 'capped, however full the purse');
    if (wand) assert.ok(!menu.items.some((i: any) => i.value === String(wand.slot)), 'a wand is not for taking');
    await answer(2, 'coin');
    assert.equal(a.money.get('purse'), purseA + coins(15));
    assert.equal(b.money.get('purse'), coins(85));
    menu = menuOf(2);
    assert.ok(!menu.items.some((i: any) => i.value === 'coin'), 'coin only once');
    await answer(2, String(b.items.list().find((i) => i.name === 'quill')!.slot));
    assert.ok(!menuOf(2).items.some((i: any) => /Parchment/.test(i.label)), 'papers stay with their owner');
    b.items.add('butterbeer', 1);
    await answer(2, String(b.items.list().find((i) => i.name === 'chocolate_frog')!.slot));
    await settle();
    await done;
    assert.equal(a.items.count('quill'), 3);
    assert.equal(a.items.count('chocolate_frog'), 2);
    assert.equal(b.items.count('butterbeer'), 1, 'two things, no more');
    assert.equal(b.items.count('parchment'), 1);
    assert.match(said(3), /15 Galleons/);
    assert.equal(robbed.length, 1);
    assert.equal(robbed[0].coin, coins(15));
    assert.equal(robbed[0].items.length, 2);

    await settle();
    const report = (await auror().reports()).find((r) => r.kind === 'robbery');
    assert.ok(report, 'the Office hears about it');
    assert.doesNotMatch(`${report!.summary} ${report!.description}`, /Ada|Pennyfeather/);
  });

  it('takes half a thin purse at most', async () => {
    const { a, b } = await tied();
    b.money.add('purse', 1, 'test');
    const had = b.money.get('purse');
    const before = a.money.get('purse');
    const done = w.host.command(2, `/rob ${cid(3)}`);
    await answer(2, 'coin');
    await answer(2, 'done');
    await done;
    assert.equal(a.money.get('purse') - before, Math.floor(had * 0.5));
  });

  it('won\'t rob the same character twice, or let the robber go again straight away', async () => {
    const { a, b } = await tied({ restraint: { cooldownSeconds: 0, protectMinutes: 0 } });
    const c = await adult(4);
    const d = await adult(5);
    b.items.add('quill', 5);
    b.items.add('chocolate_frog', 5);
    let done = w.host.command(2, `/rob ${cid(3)}`);
    await answer(2, String(b.items.list().find((i) => i.name === 'quill')!.slot));
    await answer(2, 'done');
    await done;
    assert.equal(a.items.count('quill'), 5);

    await w.host.command(2, `/rob ${cid(3)}`);
    assert.match(said(2), /lie low|min/i, 'the robber waits');
    // Someone else can't pick over what's left either.
    c.items.add('binding_rope', 1);
    await w.host.command(4, `/rob ${cid(3)}`);
    assert.match(said(4), /already|picked/i);
    assert.equal(c.items.count('chocolate_frog'), 0);

    // Two hours on, others can; a day on, the first robber can again.
    now += 121 * 60_000;
    await w.auror!.tick(); // the first rope gave out long ago
    a.items.add('binding_rope', 1);
    helpless.add(3);
    assert.ok((await getCrime()!.tie(a, b)).ok);
    await w.host.command(2, `/rob ${cid(3)}`);
    assert.match(said(2), /already|picked/i, 'not the same pair, not for a day');
    done = w.host.command(4, `/rob ${cid(3)}`);
    await answer(4, String(b.items.list().find((i) => i.name === 'chocolate_frog')!.slot));
    await answer(4, 'done');
    await done;
    assert.equal(c.items.count('chocolate_frog'), 5);
    void d;
  });

  it('needs them roped, close, and somewhere that is not safe', async () => {
    await start();
    const a = await adult(2);
    const b = await adult(3);
    b.items.add('quill', 1);
    await w.host.command(2, `/rob ${cid(3)}`);
    assert.match(said(2), /tied|rope/i);
    const off = officer(await adult(5));
    await auror().restrain(b, off);
    await w.host.command(2, `/rob ${cid(3)}`);
    assert.match(said(2), /tied|rope/i, 'an Auror\'s prisoner is not fair game');
    assert.equal(a.items.count('quill'), 0);
    await w.stop();

    const pair = await tied();
    pair.b.items.add('quill', 1);
    at(3, 0, 'HOG_GreatHall');
    await w.host.command(2, `/rob ${cid(3)}`);
    assert.equal(pair.a.items.count('quill'), 0);
    at(3, 9000);
    await w.host.command(2, `/rob ${cid(3)}`);
    assert.match(said(2), /too far/i);
  });
});

describe('sb-crime: smuggling', () => {
  const ready = async (config: Record<string, unknown> = {}) => {
    await start(config);
    await place('fence knockturn', 0);
    await place('drop near Too close', 500);
    await place('drop docks The Boathouse', 40_000);
    return adult(2);
  };

  it('hands over a crate, pays on delivery and makes them wait for the next', async () => {
    const p = await ready();
    const purse = p.money.get('purse');
    const heard: string[] = [];
    w.sb.on('crime:smuggled', (_p: unknown, outcome: string, pay: number) => heard.push(`${outcome} ${pay}`));
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 1);
    assert.equal(getCrime()!.smuggling(p), true);
    assert.match(said(2), /The Boathouse/, 'never the drop next door');
    const mark = w.host.getPlayer(2)!.pushed('crime:marker').at(-1);
    assert.equal(mark.x, 40_000);
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 1, 'one crate at a time');

    at(2, 500);
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 1, 'wrong drop');
    at(2, 40_000);
    now += 4 * 60_000;
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 0);
    // 12 Galleons, plus 4 Sickles for each 100 m of the 400 m between them.
    const pay = coins(12) + 4 * (coins(1) / 17) * 4;
    assert.equal(p.money.get('purse'), purse + pay);
    assert.deepEqual(heard, [`delivered ${pay}`]);
    assert.equal(w.host.getPlayer(2)!.pushed('crime:marker').at(-1).clear, true);

    at(2, 0);
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 0);
    assert.match(said(2), /min/);
    now += 17 * 60_000;
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 1);
  });

  it('fails when it is late or the crate is gone', async () => {
    const p = await ready();
    await w.host.command(2, '/smuggle');
    now += 9 * 60_000;
    await crime.tick();
    assert.equal(p.items.count('smuggler_crate'), 0, 'the crate goes with the deal');
    assert.equal(getCrime()!.smuggling(p), false);
    assert.match(said(2), /slow/i);

    now += 21 * 60_000;
    await w.host.command(2, '/smuggle');
    const slot = p.items.list().find((i) => i.name === 'smuggler_crate')!;
    p.items.take(slot.slot); // seized, dropped, whatever
    await crime.tick();
    assert.equal(getCrime()!.smuggling(p), false);
    assert.match(said(2), /lost/i);
  });

  it('tips off Aurors on duty after a while, sometimes', async () => {
    const p = await ready({ smuggling: { tipChance: 1 } });
    const off = officer(await adult(5));
    at(5, 80_000);
    roll = 0;
    await w.host.command(2, '/smuggle');
    at(2, 12_345);
    await crime.tick();
    await settle();
    assert.equal((await auror().reports()).length, 0, 'not yet');
    now += 91_000;
    await crime.tick();
    await settle();
    const [r] = await auror().reports();
    assert.equal(r!.kind, 'smuggling');
    assert.equal(r!.position?.x, 12_345, 'where they were seen');
    assert.match(said(5), /crate/i);
    assert.ok(w.host.getPlayer(5)!.pushed('sb-auror:backup').length > 0, 'with a marker');
    await crime.tick();
    assert.equal((await auror().reports()).length, 1, 'one tip per run');

    // And the crate shows up as contraband when they're searched.
    at(5, 12_345);
    await auror().restrain(p, off);
    const done = w.host.command(5, `/search ${cid(2)}`);
    await flush();
    const menu = menuOf(5);
    assert.match(menu.items[0].label, /⚠ Sealed Crate/);
    await w.host.callClient(5, 'spellbox:uiResult', { id: menu.id, value: null });
    await done;
    void p;
  });

  it('needs a drop point well away, and takes a leftover crate back at login', async () => {
    await start();
    await place('fence knockturn', 0);
    await place('drop near', 500);
    const p = await adult(2);
    await w.host.command(2, '/smuggle');
    assert.equal(p.items.count('smuggler_crate'), 0);
    assert.match(said(2), /nowhere/i);
    p.items.add('smuggler_crate', 1);
    w.sb.emit('player:loaded', p);
    assert.equal(p.items.count('smuggler_crate'), 0);
  });
});

describe('sb-crime: staff and the 3rd eye', () => {
  it('places things only for staff, and keeps them', async () => {
    await start();
    await adult(2);
    await w.host.command(2, '/crimeplace fence sneaky');
    assert.equal(crime.places().length, 0, 'not for players');
    await place('fence knockturn Mr Borgin', 100);
    await place('gather marsh no_such_item', 100);
    await place('still knockturn', 100);
    assert.deepEqual(crime.places().map((p) => `${p.kind} ${p.id} ${p.label}`), ['fence knockturn Mr Borgin'], 'bad items and reused ids are refused');
    await w.host.command(9, '/crimeplace remove knockturn');
    assert.equal(crime.places().length, 0);
  });

  it('puts its options on the 3rd eye', async () => {
    await start();
    await place('fence knockturn', 100);
    assert.equal(crime.hookEye(), true);
    const ours = w.eye!.api.list().filter((r) => r.resource === 'sb-crime');
    assert.equal(ours.length, 2, 'one for players, one for the fence');
  });
});
