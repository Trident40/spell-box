import { formatCoins, getThirdEye, parseCoins, type BankResult, type SpellBoxGringottsApi, type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import type { TranslationVars } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

/** A spot in the world where a teller stands: look at it with the 3rd eye to open the counter. */
export interface CounterSpot { x: number; y: number; z: number; radius: number; areaId?: string }

export interface GringottsConfig {
  /** The goblins' cut on transfers to another vault, 0 to 0.2 (0.01 is 1%). At least one Knut when above 0. */
  transferFee: number;
  /** Most that can be sent in one transfer, in Knuts (config takes Galleons or "1000g"). 0 means no limit. */
  maxTransfer: number;
  /** Most one character can send in a day (midnight to midnight, UTC), fees not counted. 0 means no limit. */
  dailyLimit: number;
  /** Seconds a character waits between two transfers. 0 for none. */
  transferCooldownSeconds: number;
  /** The counter asks "are you sure?" for a deposit, withdrawal or transfer of this much or more. 0 never asks. */
  confirmAbove: number;
  /** Where the tellers are. Each one becomes a 3rd-eye spot ("Speak to a teller") when sb-3rdeye is running. */
  counters: CounterSpot[];
  /** With this on, the bank only works within reach of one of `counters` (the page, and the chat commands). */
  requireCounter: boolean;
  /** People standing this close (cm) are offered as payees on the transfer tab. 0 offers nobody. */
  nearbyRadius: number;
}

const DEFAULTS = { transferFee: 0.01, maxTransfer: 0, dailyLimit: 0, transferCooldownSeconds: 2, confirmAbove: '500g' as string | number, counters: [] as unknown[], requireCounter: false, nearbyRadius: 800 };

const schema: ConfigSchema<GringottsConfig> = {
  safeParse(raw) {
    const c = { ...DEFAULTS, ...(raw as Record<string, unknown> | null) };
    const issue = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (typeof c.transferFee !== 'number' || c.transferFee < 0 || c.transferFee > 0.2) return issue('transferFee', 'should be between 0 and 0.2 (0.01 is 1%)');
    const amount = (v: unknown) => { const n = parseCoins(v as string | number); return n === null || n < 0 || !Number.isSafeInteger(n) ? null : n; };
    const max = amount(c.maxTransfer);
    if (max === null) return issue('maxTransfer', 'should be an amount like 1000 or "1000g", or 0 for no limit');
    const daily = amount(c.dailyLimit);
    if (daily === null) return issue('dailyLimit', 'should be an amount like 5000 or "5000g", or 0 for no limit');
    const confirm = amount(c.confirmAbove);
    if (confirm === null) return issue('confirmAbove', 'should be an amount like "500g", or 0 to never ask');
    const num = (v: unknown, min: number) => typeof v === 'number' && Number.isFinite(v) && v >= min;
    if (!num(c.transferCooldownSeconds, 0)) return issue('transferCooldownSeconds', 'should be a number of seconds, 0 or more');
    if (!num(c.nearbyRadius, 0)) return issue('nearbyRadius', 'should be a distance in cm, 0 or more');
    if (typeof c.requireCounter !== 'boolean') return issue('requireCounter', 'should be true or false');
    if (!Array.isArray(c.counters)) return issue('counters', 'should be a list of spots like { "x": 0, "y": 0, "z": 0, "radius": 250 }');
    const counters: CounterSpot[] = [];
    for (const raw of c.counters as Record<string, unknown>[]) {
      if (!raw || !num(raw.x, -Infinity) || !num(raw.y, -Infinity) || !num(raw.z, -Infinity)) return issue('counters', 'every counter needs x, y and z (cm)');
      if (raw.radius !== undefined && !num(raw.radius, 10)) return issue('counters', 'a counter\'s radius is in cm, 10 or more');
      counters.push({ x: raw.x as number, y: raw.y as number, z: raw.z as number, radius: (raw.radius as number | undefined) ?? 250, ...(typeof raw.areaId === 'string' && raw.areaId ? { areaId: raw.areaId } : {}) });
    }
    return { success: true, data: { transferFee: c.transferFee, maxTransfer: max, dailyLimit: daily, transferCooldownSeconds: c.transferCooldownSeconds as number, confirmAbove: confirm, counters, requireCounter: c.requireCounter, nearbyRadius: c.nearbyRadius as number } };
  },
};

type Result = BankResult;
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** What a statement line is, so the page can mark wages and fines and filter by them. */
export type LineKind = 'wage' | 'fine' | 'transferIn' | 'transferOut' | 'deposit' | 'withdrawal' | 'refund' | 'other';
/** One line of a vault statement, newest first. */
export interface StatementLine { at: string; delta: number; balance: number; reason: string; kind: LineKind }
/** Someone this character sent money to lately, for the counter's quick picks. */
export interface Payee { id: string; name: string }
/** What a transfer would look like, before the player confirms it. */
export type Quote = { ok: true; to: string; name: string; amount: number; fee: number; total: number; after: number } | { ok: false; reason: string };

/** What the counter page draws. Amounts in Knuts. */
export interface BankView {
  tab: string;
  me: { citizenId: string; name: string };
  purse: number;
  vault: number;
  fee: number;
  maxTransfer: number;
  payees: Payee[];
  /** Graduates standing close by, nearest first: one click instead of asking for their vault number. */
  nearby: Payee[];
  /** Ask before moving this much or more (0: never). */
  confirmAbove: number;
  /** The day's transfer allowance and how much of it is used (limit 0: none). */
  dailyLimit: number;
  sentToday: number;
  lines: StatementLine[];
}

/** What sb-gringotts needs from the game. main.ts has the real one; tests pass a fake. */
export interface BankWorld {
  /** Where this player is, in cm. */
  position(source: number): { x: number; y: number; z: number } | null;
  /** The map this player is on, when the game says. */
  areaId?(source: number): string | null;
}

export type GringottsApi = SpellBoxGringottsApi & {
  /** What a transfer would cost and who it would reach, without moving anything. */
  quote(player: SpellBoxPlayer, toCitizenId: string, amount: number): Promise<Quote>;
  /** The latest vault lines, newest first (at most 50). */
  statement(player: SpellBoxPlayer, limit?: number): Promise<StatementLine[]>;
  /** Opens the counter on the player's screen. */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
  /** Puts the teller spots on the 3rd eye (again, after sb-3rdeye restarts). Returns how many. */
  attachEye(): number;
  /** Hands the game in after the fact (positions, for counters and people nearby). */
  useWorld(world: BankWorld): void;
  /** How much of today's transfer allowance this character has used, in Knuts. */
  sentToday(player: SpellBoxPlayer): number;
};

export interface GringottsOptions { resourceDir: string; config?: unknown; world?: BankWorld; now?: () => number }

const PAYEES_KEY = 'gringotts.payees';
const SENT_KEY = 'gringotts.sent';
const MAX_PAYEES = 8;
const TABS = ['counter', 'send', 'statement'];

/** Whole Knuts only. Anything else (fractions, NaN, Infinity) comes out as NaN and is refused. */
const whole = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : NaN);
/** A note on a transfer: one line, no control characters, short enough for a ledger. */
const cleanNote = (note: unknown): string => (typeof note === 'string' ? note.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '');
const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;

/**
 * sb-gringotts: the bank. Graduates can move coin between their purse and their vault, send money to
 * another character's vault (the goblins take a small cut) and read their statement, at the counter
 * (a page) or with chat commands.
 */
export function register(sb: SpellBoxServerApi, options: GringottsOptions): GringottsApi {
  const log = sb.logger('sb-gringotts');
  const config = options.config !== undefined
    ? (() => { const r = schema.safeParse(options.config); if (!r.success) throw new Error(r.error.issues[0]!.message); return r.data; })()
    : loadConfig(options.resourceDir, 'gringotts', schema, DEFAULTS, (m) => log.info(m));

  sb.i18n.register('sb-gringotts', locales);
  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`gringotts.${key}`, vars);
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(tr(p, key, vars));
  const coins = (p: SpellBoxPlayer, n: number, style: 'long' | 'short' = 'long') => formatCoins(n, style, p.language());
  const vaultCheck = (p: SpellBoxPlayer) => (p.data.stage === 'graduate' ? null : tr(p, 'noVault'));
  const fee = (amount: number) => (config.transferFee > 0 && amount > 0 ? Math.max(1, Math.round(amount * config.transferFee)) : 0);
  const now = options.now ?? (() => Date.now());
  let world: BankWorld | undefined = options.world;

  /* ---- where the tellers are ---- */

  const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  /** Slack on "are you at a counter": the page stays usable a few steps back from the desk. */
  const COUNTER_REACH = 600;
  /** With `requireCounter`, null when they're at one, else why not. Without it, always null. */
  const counterCheck = (p: SpellBoxPlayer): string | null => {
    if (!config.requireCounter || !config.counters.length) return null;
    const at = world?.position(p.source);
    if (!at) return null; // no positions to go by: don't lock everyone out of their vault
    const area = world?.areaId?.(p.source) ?? null;
    const near = config.counters.some((c) => (!c.areaId || !area || c.areaId === area) && dist(at, c) <= c.radius + COUNTER_REACH);
    return near ? null : tr(p, 'visitCounter');
  };

  /* ---- how much a character has sent today ---- */

  const today = () => new Date(now()).toISOString().slice(0, 10);
  const sentToday = (p: SpellBoxPlayer): number => {
    const s = p.metadata.get<{ day?: unknown; total?: unknown }>(SENT_KEY);
    return s && s.day === today() && typeof s.total === 'number' && Number.isFinite(s.total) && s.total > 0 ? Math.floor(s.total) : 0;
  };
  /** When each character last sent a transfer, for the pause between two. */
  const lastSent = new Map<string, number>();

  /* ---- what a statement line is ---- */

  // Ledger lines are stored as text in whatever language the player had then. To tell wages from
  // fines from transfers, each known line is turned into a pattern in every language we ship.
  let patterns: { kind: LineKind; re: RegExp }[] | null = null;
  let patternsAt = 0;
  const KINDS: [LineKind, string, string[]][] = [
    ['wage', 'jobs.wages', ['job']],
    ['fine', 'auror.case.ledger', []],
    ['deposit', 'gringotts.ledger.deposit', []],
    ['withdrawal', 'gringotts.ledger.withdrawal', []],
    ['transferOut', 'gringotts.ledger.transferTo', ['name', 'id', 'memo']],
    ['transferIn', 'gringotts.ledger.transferFrom', ['name', 'id', 'memo']],
    ['refund', 'gringotts.ledger.refunded', []],
    ['refund', 'gringotts.ledger.returned', []],
  ];
  const buildPatterns = () => {
    const out: { kind: LineKind; re: RegExp }[] = [];
    const seen = new Set<string>();
    for (const [kind, key, vars] of KINDS) {
      for (const lang of Object.keys(locales)) {
        const text = sb.i18n.t(lang, key, Object.fromEntries(vars.map((v) => [v, '\u0000'])));
        if (!text || text === key) continue; // that resource isn't running
        const source = `^${text.split('\u0000').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}`;
        if (seen.has(`${kind}|${source}`)) continue;
        seen.add(`${kind}|${source}`);
        out.push({ kind, re: new RegExp(source, 'i') });
      }
    }
    return out;
  };
  const kindOf = (reason: string): LineKind => {
    // Built again every minute: sb-jobs or sb-auror may start after the bank does.
    if (!patterns || now() - patternsAt > 60_000) { patterns = buildPatterns(); patternsAt = now(); }
    return patterns.find((p) => p.re.test(reason))?.kind ?? 'other';
  };

  /** Still the same character in play? Anything awaited can outlive a logout. */
  const stillHere = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;

  /**
   * Moves coin between two of a player's own accounts. Both halves happen or neither does: if the
   * second half is refused, the first is put back.
   */
  const move = (p: SpellBoxPlayer, from: string, to: string, amount: number, reason: string): boolean => {
    if (!p.money.remove(from, amount, reason)) return false;
    if (p.money.add(to, amount, reason)) return true;
    p.money.add(from, amount, tr(p, 'ledger.returned'));
    return false;
  };

  /** One transfer per sender at a time, so a double click never sends twice. */
  const sending = new Set<string>();

  const payees = (p: SpellBoxPlayer): Payee[] => {
    const list = p.metadata.get<Payee[]>(PAYEES_KEY);
    return Array.isArray(list) ? list.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string').slice(0, MAX_PAYEES) : [];
  };
  const rememberPayee = (p: SpellBoxPlayer, payee: Payee) => {
    p.metadata.set(PAYEES_KEY, [payee, ...payees(p).filter((x) => x.id !== payee.id)].slice(0, MAX_PAYEES));
  };

  const quote = async (p: SpellBoxPlayer, rawTo: string, rawAmount: number): Promise<Quote> => {
    const closed = vaultCheck(p);
    if (closed) return fail(closed);
    const amount = whole(rawAmount);
    if (!(amount > 0)) return no(p, 'howMuchSend');
    if (config.maxTransfer > 0 && amount > config.maxTransfer) return no(p, 'maxTransfer', { amount: coins(p, config.maxTransfer) });
    if (config.dailyLimit > 0) {
      const left = Math.max(0, config.dailyLimit - sentToday(p));
      if (amount > left) return left > 0 ? no(p, 'dailyLeft', { amount: coins(p, left), limit: coins(p, config.dailyLimit) }) : no(p, 'dailyDone', { limit: coins(p, config.dailyLimit) });
    }
    const to = String(rawTo ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,32}$/.test(to)) return no(p, 'noVaultFor', { id: to || '?' });
    if (to === p.citizenId) return no(p, 'ownVault');
    // Someone in town is answered from memory; only an absent character costs a database lookup.
    const live = sb.getPlayerByCitizenId(to);
    const recipient = live ? { name: fullName(live), stage: live.data.stage } : await sb.characters.lookup(to);
    if (!recipient) return no(p, 'noVaultFor', { id: to });
    if (recipient.stage !== 'graduate') return no(p, 'stillAtSchool', { name: recipient.name });
    const cut = fee(amount);
    const vault = p.money.get('gringotts');
    if (vault < amount + cut) return no(p, 'needWithFee', { amount: coins(p, amount + cut), fee: coins(p, cut) });
    return { ok: true, to, name: recipient.name, amount, fee: cut, total: amount + cut, after: vault - amount - cut };
  };

  const statement = async (p: SpellBoxPlayer, limit = 30): Promise<StatementLine[]> => {
    const n = Math.max(1, Math.min(50, whole(limit) || 30));
    // The money log mixes every account; ask for enough to fill a statement with vault lines.
    const rows = await sb.money.history(p.citizenId, 100);
    return rows.filter((r) => r.account === 'gringotts').slice(0, n).map((r) => ({ at: r.at, delta: r.delta, balance: r.balance, reason: r.reason, kind: kindOf(r.reason) }));
  };

  const api: GringottsApi = {
    fee,
    deposit(p, rawAmount) {
      const closed = vaultCheck(p) ?? counterCheck(p);
      if (closed) return fail(closed);
      const amount = whole(rawAmount);
      if (!(amount > 0)) return no(p, 'howMuchDeposit');
      if (p.money.get('purse') < amount) return no(p, 'onlyOnYou', { amount: coins(p, p.money.get('purse')) });
      if (!move(p, 'purse', 'gringotts', amount, tr(p, 'ledger.deposit'))) return no(p, 'refusedCounter');
      return { ok: true, message: tr(p, 'deposited', { amount: coins(p, amount), vault: coins(p, p.money.get('gringotts')) }) };
    },
    withdraw(p, rawAmount) {
      const closed = vaultCheck(p) ?? counterCheck(p);
      if (closed) return fail(closed);
      const amount = whole(rawAmount);
      if (!(amount > 0)) return no(p, 'howMuchWithdraw');
      if (p.money.get('gringotts') < amount) return no(p, 'vaultOnly', { amount: coins(p, p.money.get('gringotts')) });
      if (!move(p, 'gringotts', 'purse', amount, tr(p, 'ledger.withdrawal'))) return no(p, 'refusedCounter');
      return { ok: true, message: tr(p, 'withdrew', { amount: coins(p, amount) }) };
    },
    async transfer(p, to, amount, note) {
      if (sending.has(p.citizenId)) return no(p, 'stillCounting');
      const away = counterCheck(p);
      if (away) return fail(away);
      if (config.transferCooldownSeconds > 0 && now() - (lastSent.get(p.citizenId) ?? -Infinity) < config.transferCooldownSeconds * 1000) return no(p, 'stillCounting');
      sending.add(p.citizenId);
      try {
        const q = await quote(p, to, amount);
        if (!q.ok) return q;
        // The lookup was awaited: make sure the sender didn't log out meanwhile.
        if (!stillHere(p)) return no(p, 'refused');
        const memo = cleanNote(note) ? `: ${cleanNote(note)}` : '';
        if (!p.money.remove('gringotts', q.total, tr(p, 'ledger.transferTo', { name: q.name, id: q.to, memo }))) return no(p, 'refused');
        // The recipient may be offline, so their line is written in their language if they're here, else the server's.
        const them = sb.getPlayerByCitizenId(q.to);
        const sender = fullName(p);
        let sent = false;
        try {
          sent = await sb.money.addOffline(q.to, 'gringotts', q.amount, sb.i18n.t(them?.source ?? sb.i18n.default, 'gringotts.ledger.transferFrom', { name: sender, id: p.citizenId, memo }));
        } catch (e) {
          log.error(`transfer ${p.citizenId} -> ${q.to} failed`, e);
        }
        if (!sent) {
          // Never lose coin: whatever went wrong, the whole sum (fee included) goes back.
          const back = tr(p, 'ledger.refunded');
          if (!(stillHere(p) && p.money.add('gringotts', q.total, back))) await sb.money.addOffline(p.citizenId, 'gringotts', q.total, back).catch((e) => log.error(`refund to ${p.citizenId} failed`, e));
          return no(p, 'bounced');
        }
        if (them) them.notify(tr(them, 'received', { name: sender, amount: coins(them, q.amount), memo }), 'success');
        lastSent.set(p.citizenId, now());
        if (lastSent.size > 2000) { const old = now() - 60_000; for (const [k, t] of lastSent) if (t < old) lastSent.delete(k); }
        if (stillHere(p)) {
          rememberPayee(p, { id: q.to, name: q.name });
          if (config.dailyLimit > 0) p.metadata.set(SENT_KEY, { day: today(), total: sentToday(p) + q.amount });
        }
        return { ok: true, message: q.fee ? tr(p, 'sentFee', { amount: coins(p, q.amount), name: q.name, fee: coins(p, q.fee) }) : tr(p, 'sent', { amount: coins(p, q.amount), name: q.name }) };
      } finally {
        sending.delete(p.citizenId);
      }
    },
    quote,
    statement,
    async open(p, tab = 'counter') {
      const closed = vaultCheck(p) ?? counterCheck(p);
      if (closed) { p.notify(closed, 'error'); return; }
      const view = await viewFor(p, tab);
      if (!stillHere(p)) return;
      watching.add(p.source);
      p.push('gringotts:open', view);
    },
    attachEye() {
      let eye: ReturnType<typeof getThirdEye>;
      try { eye = getThirdEye(); } catch { return 0; }
      if (!eye) return 0;
      try { eye.removeResource('sb-gringotts'); } catch { /* an older sb-3rdeye */ }
      config.counters.forEach((c, i) => {
        eye!.addSphereZone({ center: { x: c.x, y: c.y, z: c.z }, radius: c.radius, ...(c.areaId ? { areaId: c.areaId } : {}) }, [{
          name: 'teller', label: 'gringotts.eye.teller', icon: 'coins', distance: c.radius + COUNTER_REACH, group: 'gringotts.eye.group',
          canInteract: ({ player }) => player.data.stage === 'graduate',
          onSelect: ({ player }) => { void api.open(player, 'counter'); },
        }, {
          name: 'statement', label: 'gringotts.eye.statement', icon: 'scroll', distance: c.radius + COUNTER_REACH, group: 'gringotts.eye.group', order: 1,
          canInteract: ({ player }) => player.data.stage === 'graduate',
          onSelect: ({ player }) => { void api.open(player, 'statement'); },
        }, {
          // Students see the desk too, and are told why it isn't for them yet.
          name: 'tooYoung', label: 'gringotts.eye.teller', icon: 'coins', distance: c.radius + COUNTER_REACH, group: 'gringotts.eye.group',
          canInteract: ({ player }) => player.data.stage !== 'graduate', disabled: 'gringotts.eye.noVault',
        }], { resource: 'sb-gringotts', id: `sb-gringotts:counter:${i}` });
      });
      return config.counters.length;
    },
    useWorld(w) { world = w; },
    sentToday,
  };

  /* ---- the counter page ---- */

  /** Who has the counter open, by source: they hear about every coin that moves while it is. */
  const watching = new Set<number>();

  /** Graduates standing close enough to hand a vault number over, nearest first. */
  const nearby = (p: SpellBoxPlayer): Payee[] => {
    if (!world || !(config.nearbyRadius > 0)) return [];
    const me = world.position(p.source);
    if (!me) return [];
    const out: { id: string; name: string; d: number }[] = [];
    for (const other of sb.getPlayers()) {
      if (other.source === p.source || other.data.stage !== 'graduate') continue;
      const at = world.position(other.source);
      const d = at ? dist(me, at) : Infinity;
      if (d <= config.nearbyRadius) out.push({ id: other.citizenId, name: fullName(other), d });
    }
    return out.sort((a, b) => a.d - b.d).slice(0, 8).map(({ id, name }) => ({ id, name }));
  };

  const viewFor = async (p: SpellBoxPlayer, tab: string): Promise<BankView> => ({
    tab: TABS.includes(tab) ? tab : 'counter',
    me: { citizenId: p.citizenId, name: fullName(p) },
    purse: p.money.get('purse'),
    vault: p.money.get('gringotts'),
    fee: config.transferFee,
    maxTransfer: config.maxTransfer,
    payees: payees(p),
    nearby: nearby(p),
    confirmAbove: config.confirmAbove,
    dailyLimit: config.dailyLimit,
    sentToday: sentToday(p),
    lines: await statement(p, 30),
  });

  // Balances on an open counter stay live: wages, a shop, a transfer from a friend. Only players
  // with the counter open get anything, and only the purse and vault matter to it.
  sb.on('player:moneyChanged', (p: SpellBoxPlayer, account: string, amount: number, delta: number, reason: string) => {
    if (!watching.has(p.source) || (account !== 'gringotts' && account !== 'purse')) return;
    p.push('gringotts:balance', {
      purse: p.money.get('purse'),
      vault: p.money.get('gringotts'),
      line: account === 'gringotts' ? { at: new Date(now()).toISOString(), delta, balance: amount, reason, kind: kindOf(reason) } : null,
      sentToday: sentToday(p),
    });
  });
  sb.on('player:unloaded', (_c: string, source: number) => { watching.delete(source); });

  /** The page only talks while it's open: a callback from a closed counter is somebody typing packets. */
  const atDesk = <I, O>(fn: (p: SpellBoxPlayer, i: I) => O) => (p: SpellBoxPlayer, i: I): O | { ok: false; reason: string } =>
    (watching.has(p.source) ? fn(p, i) : no(p, 'refusedCounter'));

  const amountIn = (v: unknown): number => {
    const a = (v as { amount?: unknown } | null)?.amount;
    if (typeof a !== 'number' || !Number.isFinite(a) || a < 0 || a > Number.MAX_SAFE_INTEGER) throw new Error('bad amount');
    return Math.floor(a);
  };
  const toIn = (v: unknown): string => {
    const to = (v as { to?: unknown } | null)?.to;
    if (typeof to !== 'string' || to.length > 32) throw new Error('bad vault');
    return to;
  };
  const opts = <T>(validate: (v: unknown) => T) => ({ validate, perSecond: 5 });

  sb.callbacks.register('sb-gringotts:deposit', atDesk((p, i: { amount: number }) => api.deposit(p, i.amount)), opts((v) => ({ amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:withdraw', atDesk((p, i: { amount: number }) => api.withdraw(p, i.amount)), opts((v) => ({ amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:quote', atDesk((p, i: { to: string; amount: number }) => quote(p, i.to, i.amount)), opts((v) => ({ to: toIn(v), amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:transfer', atDesk((p, i: { to: string; amount: number; note: string }) => api.transfer(p, i.to, i.amount, i.note)), opts((v) => ({
    to: toIn(v), amount: amountIn(v), note: cleanNote((v as { note?: unknown } | null)?.note),
  })));
  sb.callbacks.register('sb-gringotts:statement', async (p) => ({ ok: true, lines: await statement(p, 50) }), { perSecond: 2 });
  sb.callbacks.register('sb-gringotts:close', (p) => { watching.delete(p.source); return { ok: true }; });

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const reply = (p: SpellBoxPlayer, source: number, r: Result) => {
    say(source, r.ok ? r.message : r.reason);
    if (r.ok) p.notify(r.message, 'success');
  };
  const amountOf = (args: string[]) => parseCoins(args.join(' '));

  const chatStatement = async (p: SpellBoxPlayer, source: number) => {
    const away = counterCheck(p);
    if (away) return say(source, away);
    const rows = await statement(p, 10);
    say(source, tr(p, 'statement.vault', { id: p.citizenId, amount: coins(p, p.money.get('gringotts')) }));
    if (!rows.length) return say(source, tr(p, 'statement.empty'));
    for (const r of rows) say(source, `${r.at.slice(0, 10)}  ${r.delta >= 0 ? '+' : '-'}${coins(p, Math.abs(r.delta), 'short')}  ${r.reason}`);
  };

  sb.commands.register('deposit', { help: 'gringotts.help.deposit', graduatesOnly: true }, (p, args, source) => {
    const n = amountOf(args);
    reply(p!, source, n === null ? no(p!, 'amountFormat') : api.deposit(p!, n));
  });
  sb.commands.register('withdraw', { help: 'gringotts.help.withdraw', graduatesOnly: true }, (p, args, source) => {
    const n = amountOf(args);
    reply(p!, source, n === null ? no(p!, 'amountFormat') : api.withdraw(p!, n));
  });
  sb.commands.register('transfer', { help: 'gringotts.help.transfer', graduatesOnly: true }, async (p, args, source) => {
    const [to, ...rest] = args;
    // Anything after the amount is the note: /transfer AB12CD34 10g rent for May
    const words = [...rest];
    const amountWords: string[] = [];
    while (words.length && parseCoins([...amountWords, words[0]!].join(' ')) !== null) amountWords.push(words.shift()!);
    const n = amountWords.length ? parseCoins(amountWords.join(' ')) : null;
    if (!to || n === null) return say(source, tr(p!, 'transferUsage'));
    reply(p!, source, await api.transfer(p!, to.toUpperCase(), n, words.join(' ')));
  });
  sb.commands.register('statement', { help: 'gringotts.help.statement', graduatesOnly: true }, (p, _a, source) => chatStatement(p!, source));

  /** The counter: a page with deposits, withdrawals, transfers and the statement. */
  sb.commands.register('gringotts', { help: 'gringotts.help.gringotts', graduatesOnly: true }, async (p, args, source) => {
    // Staff: where am I standing, written the way config/gringotts.json wants a counter.
    if ((args[0] ?? '').toLowerCase() === 'here') {
      if (!sb.permissions.has(source, 'admin.gringotts')) return say(source, tr(p!, 'refusedCounter'));
      const at = world?.position(source);
      if (!at) return say(source, tr(p!, 'ui.wentWrong'));
      const area = world?.areaId?.(source);
      return say(source, JSON.stringify({ x: Math.round(at.x), y: Math.round(at.y), z: Math.round(at.z), radius: 250, ...(area ? { areaId: area } : {}) }));
    }
    const tab = ({ send: 'send', transfer: 'send', statement: 'statement' } as Record<string, string>)[(args[0] ?? '').toLowerCase()] ?? 'counter';
    await api.open(p!, tab);
  });

  return api;
}
