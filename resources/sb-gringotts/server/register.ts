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
const fail = (reason: string): Result => ({ ok: false, reason });

export interface GringottsOptions { resourceDir: string; config?: unknown }

/**
 * sb-gringotts: the bank. Graduates can move coin between their purse and their vault, send money to
 * another character's vault (the goblins take a small cut) and read their statement.
 */
export function register(sb: SpellBoxServerApi, options: GringottsOptions): SpellBoxGringottsApi {
  const log = sb.logger('sb-gringotts');
  const config = options.config !== undefined
    ? (() => { const r = schema.safeParse(options.config); if (!r.success) throw new Error(r.error.issues[0]!.message); return r.data; })()
    : loadConfig(options.resourceDir, 'gringotts', schema, DEFAULTS, (m) => log.info(m));

  sb.i18n.register('sb-gringotts', locales);
  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`gringotts.${key}`, vars);
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => fail(tr(p, key, vars));
  const coins = (p: SpellBoxPlayer, n: number, style: 'long' | 'short' = 'long') => formatCoins(n, style, p.language());
  const vaultCheck = (p: SpellBoxPlayer) => (p.data.stage === 'graduate' ? null : tr(p, 'noVault'));
  const fee = (amount: number) => (config.transferFee > 0 ? Math.max(1, Math.round(amount * config.transferFee)) : 0);

  const api: SpellBoxGringottsApi = {
    fee,
    deposit(p, amount) {
      const closed = vaultCheck(p);
      if (closed) return fail(closed);
      if (!(amount > 0)) return no(p, 'howMuchDeposit');
      if (p.money.get('purse') < amount) return no(p, 'onlyOnYou', { amount: coins(p, p.money.get('purse')) });
      p.money.remove('purse', amount, tr(p, 'ledger.deposit'));
      p.money.add('gringotts', amount, tr(p, 'ledger.deposit'));
      return { ok: true, message: tr(p, 'deposited', { amount: coins(p, amount), vault: coins(p, p.money.get('gringotts')) }) };
    },
    withdraw(p, amount) {
      const closed = vaultCheck(p);
      if (closed) return fail(closed);
      if (!(amount > 0)) return no(p, 'howMuchWithdraw');
      if (p.money.get('gringotts') < amount) return no(p, 'vaultOnly', { amount: coins(p, p.money.get('gringotts')) });
      p.money.remove('gringotts', amount, tr(p, 'ledger.withdrawal'));
      p.money.add('purse', amount, tr(p, 'ledger.withdrawal'));
      return { ok: true, message: tr(p, 'withdrew', { amount: coins(p, amount) }) };
    },
    async transfer(p, to, amount, note) {
      const closed = vaultCheck(p);
      if (closed) return fail(closed);
      if (!(amount > 0)) return no(p, 'howMuchSend');
      if (config.maxTransfer > 0 && amount > config.maxTransfer) return no(p, 'maxTransfer', { amount: coins(p, config.maxTransfer) });
      if (to === p.citizenId) return no(p, 'ownVault');
      const recipient = await sb.characters.lookup(to);
      if (!recipient) return no(p, 'noVaultFor', { id: to });
      if (recipient.stage !== 'graduate') return no(p, 'stillAtSchool', { name: recipient.name });
      const cut = fee(amount);
      if (p.money.get('gringotts') < amount + cut) return no(p, 'needWithFee', { amount: coins(p, amount + cut), fee: coins(p, cut) });
      const memo = note ? `: ${note.slice(0, 60)}` : '';
      if (!p.money.remove('gringotts', amount + cut, tr(p, 'ledger.transferTo', { name: recipient.name, id: to, memo }))) return no(p, 'refused');
      // The recipient may be offline, so their line is written in their language if they're here, else the server's.
      const them = sb.getPlayerByCitizenId(to);
      const sender = `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
      const sent = await sb.money.addOffline(to, 'gringotts', amount, sb.i18n.t(them?.source ?? sb.i18n.default, 'gringotts.ledger.transferFrom', { name: sender, id: p.citizenId, memo }));
      if (!sent) {
        p.money.add('gringotts', amount + cut, tr(p, 'ledger.refunded'));
        return no(p, 'bounced');
      }
      them?.notify(tr(them, 'received', { name: sender, amount: coins(them, amount), memo }), 'success');
      return { ok: true, message: cut ? tr(p, 'sentFee', { amount: coins(p, amount), name: recipient.name, fee: coins(p, cut) }) : tr(p, 'sent', { amount: coins(p, amount), name: recipient.name }) };
    },
  };

  /* ---- commands ---- */
  const say = (source: number, msg: string) => sb.sendChat(source, msg);
  const reply = (p: SpellBoxPlayer, source: number, r: Result) => {
    say(source, r.ok ? r.message : r.reason);
    if (r.ok) p.notify(r.message, 'success');
  };
  const amountOf = (args: string[]) => parseCoins(args.join(' '));

  const statement = async (p: SpellBoxPlayer, source: number) => {
    const rows = (await sb.money.history(p.citizenId, 10)).filter((r) => r.account === 'gringotts');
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
    const n = amountOf(rest);
    if (!to || n === null) return say(source, tr(p!, 'transferUsage'));
    reply(p!, source, await api.transfer(p!, to.toUpperCase(), n));
  });
  sb.commands.register('statement', { help: 'gringotts.help.statement', graduatesOnly: true }, (p, _a, source) => statement(p!, source));

  /** The counter: a menu for people who'd rather not type. */
  sb.commands.register('gringotts', { help: 'gringotts.help.gringotts', graduatesOnly: true }, async (p, _a, source) => {
    const player = p!;
    const choice = await player.ui.menu(tr(player, 'menu.title'), [
      { label: tr(player, 'menu.deposit'), description: tr(player, 'menu.purse', { amount: coins(player, player.money.get('purse')) }), value: 'deposit' },
      { label: tr(player, 'menu.withdraw'), description: tr(player, 'menu.vault', { amount: coins(player, player.money.get('gringotts')) }), value: 'withdraw' },
      { label: tr(player, 'menu.send'), description: config.transferFee ? tr(player, 'menu.fee', { percent: +(config.transferFee * 100).toFixed(2) }) : tr(player, 'menu.toAnother'), value: 'transfer' },
      { label: tr(player, 'menu.statement'), description: tr(player, 'menu.statementDetail'), value: 'statement' },
    ], 'Fortius Quo Fidelius');
    if (!choice) return;
    if (choice === 'statement') return statement(player, source);
    const ask = async (label: string) => parseCoins((await player.ui.input(tr(player, 'menu.short'), label, '5g 3s')) ?? '');
    if (choice === 'transfer') {
      const to = (await player.ui.input(tr(player, 'menu.send'), tr(player, 'menu.theirId'), 'AB12CD34'))?.trim().toUpperCase();
      if (!to) return;
      const n = await ask(tr(player, 'menu.howMuch'));
      if (n === null) return player.notify(tr(player, 'notAmount'), 'error');
      const r = await api.transfer(player, to, n);
      return player.notify(r.ok ? r.message : r.reason, r.ok ? 'success' : 'error');
    }
    const n = await ask(tr(player, choice === 'deposit' ? 'menu.howMuchDeposit' : 'menu.howMuchWithdraw'));
    if (n === null) return player.notify(tr(player, 'notAmount'), 'error');
    const r = choice === 'deposit' ? api.deposit(player, n) : api.withdraw(player, n);
    player.notify(r.ok ? r.message : r.reason, r.ok ? 'success' : 'error');
  });

  return api;
}
