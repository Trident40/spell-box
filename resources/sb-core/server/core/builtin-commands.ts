import { formatCoins } from '@spellbox/sdk';
import type { Host } from '../host.js';
import type { I18n } from './i18n.js';
import type { Commands } from '../kernel/commands.js';
import type { ConsoleCommands } from '../kernel/console.js';
import type { Logger } from '../kernel/log.js';
import type { Definitions } from './definitions.js';
import type { Players } from './players.js';

/**
 * The few commands the core itself owns. Everything else (characters, school, jobs, admin) comes
 * from its own resource, so you can swap those out without touching this one.
 */
export function registerBuiltinCommands(host: Host, cmds: Commands, consoleCmds: ConsoleCommands, players: Players, defs: Definitions, log: Logger, i18n: I18n, sessionOf: (source: number) => number | undefined = () => undefined, stats?: () => string[]): void {
  const say = (source: number, msg: string) => host.getPlayer(source)?.sendChat(msg);
  const t = (source: number, key: string, vars?: Record<string, string | number>) => i18n.t(source, key, vars);

  cmds.register('help', { help: 'core.help.help', preLogin: true }, (_p, _a, source) => {
    for (const c of cmds.list(source)) say(source, `/${c.name}: ${c.help}`);
  });

  cmds.register('me', { help: 'core.help.me' }, (p, _a, source) => {
    const d = p!.data;
    const lang = i18n.language(source);
    const job = i18n.label(source, `core.job.${d.job.name}`, d.job.label);
    const grade = i18n.label(source, `core.job.${d.job.name}.${d.job.grade}`, d.job.gradeLabel);
    say(source, `${d.charinfo.firstName} ${d.charinfo.lastName} (${d.citizenId})`);
    if (d.stage === 'student') {
      const house = d.school.house === 'Unaffiliated' ? t(source, 'core.me.unsorted') : t(source, `core.house.${d.school.house}`);
      const classes = d.school.enrolled.map((s) => i18n.label(source, `school.subject.${s}`, defs.subjects[s]?.label ?? s)).join(', ');
      say(source, t(source, 'core.me.student', { house, year: d.school.year, classes: classes || t(source, 'core.me.none') }));
    } else {
      say(source, t(source, d.job.onDuty ? 'core.me.jobOnDuty' : 'core.me.job', { job, grade, gang: i18n.label(source, `core.gang.${d.gang.name}`, d.gang.label) }));
    }
    const purse = formatCoins(d.money.purse ?? 0, lang);
    say(source, d.stage === 'graduate'
      ? t(source, 'core.me.moneyVault', { purse, vault: formatCoins(d.money.gringotts ?? 0, lang) })
      : t(source, 'core.me.money', { purse }));
  });

  cmds.register('language', { help: 'core.help.language', preLogin: true }, async (p, args, source) => {
    const list = i18n.languages();
    const pick = args[0];
    if (pick) {
      if (!i18n.set(source, pick)) say(source, t(source, 'core.language.unknown', { list: list.map((l) => l.code).join(', ') }));
      else say(source, t(source, 'core.language.set', { name: list.find((l) => l.code === i18n.language(source))?.native ?? pick }));
      return;
    }
    if (!i18n.choosable) { say(source, t(source, 'core.language.fixed')); return; }
    if (!p) { say(source, t(source, 'core.language.list', { list: list.map((l) => `${l.code} (${l.native})`).join(', ') })); return; }
    const chosen = await p.ui.menu(t(source, 'core.language.title'), list.map((l) => ({
      label: l.native, value: l.code, ...(l.code === i18n.language(source) ? { description: t(source, 'core.language.current') } : {}),
    })), t(source, 'core.language.subtitle'));
    if (chosen && i18n.set(source, chosen)) say(source, t(source, 'core.language.set', { name: list.find((l) => l.code === chosen)?.native ?? chosen }));
  });

  consoleCmds.register('spellbox', async (args) => {
    if (args[0] === 'save') {
      const r = await players.saveAll();
      log.info(r.saved ? `saved ${r.saved} character(s) with unsaved changes in ${r.ms} ms` : 'nothing to save: every character in play is already in the database');
    } else if (args[0] === 'stats') {
      for (const line of stats?.() ?? []) log.info(line);
    } else if (args[0] === 'players') {
      const list = players.all();
      log.info(`${list.length} character(s) in play`);
      for (const p of list) log.info(`  [${sessionOf(p.source) ?? p.source}] ${p.data.accountId} ${p.data.charinfo.firstName} ${p.data.charinfo.lastName} (${p.citizenId})`);
    } else {
      log.info('usage: spellbox save | spellbox players | spellbox stats');
    }
  });
}
