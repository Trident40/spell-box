import { formatCoins, parseCoins, type BankResult, type SpellBoxGringottsApi, type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import type { TranslationVars } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

export interface GringottsConfig {
  /** The goblins' cut on transfers to another vault, 0 to 0.2 (0.01 is 1%). At least one Knut when above 0. */
  transferFee: number;
  /** Most that can be sent in one transfer, in Knuts (config takes Galleons or "1000g"). 0 means no limit. */
  maxTransfer: number;
}

const DEFAULTS = { transferFee: 0.01, maxTransfer: 0 };

const schema: ConfigSchema<GringottsConfig> = {
  safeParse(raw) {
    const c = { ...DEFAULTS, ...(raw as Record<string, unknown> | null) };
    const issue = (path: string, message: string) => ({ success: false as const, error: { issues: [{ path: [path], message }] } });
    if (typeof c.transferFee !== 'number' || c.transferFee < 0 || c.transferFee > 0.2) return issue('transferFee', 'should be between 0 and 0.2 (0.01 is 1%)');
    const max = parseCoins(c.maxTransfer as string | number);
    if (max === null || max < 0) return issue('maxTransfer', 'should be an amount like 1000 or "1000g", or 0 for no limit');
    return { success: true, data: { transferFee: c.transferFee, maxTransfer: max } };
  },
};

type Result = BankResult;
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** One line of a vault statement, newest first. */
export interface StatementLine { at: string; delta: number; balance: number; reason: string }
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
  lines: StatementLine[];
}

export type GringottsApi = SpellBoxGringottsApi & {
  /** What a transfer would cost and who it would reach, without moving anything. */
  quote(player: SpellBoxPlayer, toCitizenId: string, amount: number): Promise<Quote>;
  /** The latest vault lines, newest first (at most 50). */
  statement(player: SpellBoxPlayer, limit?: number): Promise<StatementLine[]>;
  /** Opens the counter on the player's screen. */
  open(player: SpellBoxPlayer, tab?: string): Promise<void>;
};

export interface GringottsOptions { resourceDir: string; config?: unknown }

const PAYEES_KEY = 'gringotts.payees';
const MAX_PAYEES = 6;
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
    return rows.filter((r) => r.account === 'gringotts').slice(0, n).map((r) => ({ at: r.at, delta: r.delta, balance: r.balance, reason: r.reason }));
  };

  const api: GringottsApi = {
    fee,
    deposit(p, rawAmount) {
      const closed = vaultCheck(p);
      if (closed) return fail(closed);
      const amount = whole(rawAmount);
      if (!(amount > 0)) return no(p, 'howMuchDeposit');
      if (p.money.get('purse') < amount) return no(p, 'onlyOnYou', { amount: coins(p, p.money.get('purse')) });
      if (!move(p, 'purse', 'gringotts', amount, tr(p, 'ledger.deposit'))) return no(p, 'refusedCounter');
      return { ok: true, message: tr(p, 'deposited', { amount: coins(p, amount), vault: coins(p, p.money.get('gringotts')) }) };
    },
    withdraw(p, rawAmount) {
      const closed = vaultCheck(p);
      if (closed) return fail(closed);
      const amount = whole(rawAmount);
      if (!(amount > 0)) return no(p, 'howMuchWithdraw');
      if (p.money.get('gringotts') < amount) return no(p, 'vaultOnly', { amount: coins(p, p.money.get('gringotts')) });
      if (!move(p, 'gringotts', 'purse', amount, tr(p, 'ledger.withdrawal'))) return no(p, 'refusedCounter');
      return { ok: true, message: tr(p, 'withdrew', { amount: coins(p, amount) }) };
    },
    async transfer(p, to, amount, note) {
      if (sending.has(p.citizenId)) return no(p, 'stillCounting');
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
        if (stillHere(p)) rememberPayee(p, { id: q.to, name: q.name });
        return { ok: true, message: q.fee ? tr(p, 'sentFee', { amount: coins(p, q.amount), name: q.name, fee: coins(p, q.fee) }) : tr(p, 'sent', { amount: coins(p, q.amount), name: q.name }) };
      } finally {
        sending.delete(p.citizenId);
      }
    },
    quote,
    statement,
    async open(p, tab = 'counter') {
      if (vaultCheck(p)) { p.notify(tr(p, 'noVault'), 'error'); return; }
      const view = await viewFor(p, tab);
      if (!stillHere(p)) return;
      watching.add(p.source);
      p.push('gringotts:open', view);
    },
  };

  /* ---- the counter page ---- */

  /** Who has the counter open, by source: they hear about every coin that moves while it is. */
  const watching = new Set<number>();

  const viewFor = async (p: SpellBoxPlayer, tab: string): Promise<BankView> => ({
    tab: TABS.includes(tab) ? tab : 'counter',
    me: { citizenId: p.citizenId, name: fullName(p) },
    purse: p.money.get('purse'),
    vault: p.money.get('gringotts'),
    fee: config.transferFee,
    maxTransfer: config.maxTransfer,
    payees: payees(p),
    lines: await statement(p, 30),
  });

  // Balances on an open counter stay live: wages, a shop, a transfer from a friend. Only players
  // with the counter open get anything, and only the purse and vault matter to it.
  sb.on('player:moneyChanged', (p: SpellBoxPlayer, account: string, amount: number, delta: number, reason: string) => {
    if (!watching.has(p.source) || (account !== 'gringotts' && account !== 'purse')) return;
    p.push('gringotts:balance', {
      purse: p.money.get('purse'),
      vault: p.money.get('gringotts'),
      line: account === 'gringotts' ? { at: new Date().toISOString(), delta, balance: amount, reason } : null,
    });
  });
  sb.on('player:unloaded', (_c: string, source: number) => { watching.delete(source); });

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

  sb.callbacks.register('sb-gringotts:deposit', (p, i: { amount: number }) => api.deposit(p, i.amount), opts((v) => ({ amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:withdraw', (p, i: { amount: number }) => api.withdraw(p, i.amount), opts((v) => ({ amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:quote', (p, i: { to: string; amount: number }) => quote(p, i.to, i.amount), opts((v) => ({ to: toIn(v), amount: amountIn(v) })));
  sb.callbacks.register('sb-gringotts:transfer', (p, i: { to: string; amount: number; note: string }) => api.transfer(p, i.to, i.amount, i.note), opts((v) => ({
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
  sb.commands.register('gringotts', { help: 'gringotts.help.gringotts', graduatesOnly: true }, async (p, args) => {
    const tab = ({ send: 'send', transfer: 'send', statement: 'statement' } as Record<string, string>)[(args[0] ?? '').toLowerCase()] ?? 'counter';
    await api.open(p!, tab);
  });

  return api;
}
