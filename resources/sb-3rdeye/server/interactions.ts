import type { EyeContext, MenuItem, Result, SpellBoxPlayer, SpellBoxServerApi, SpellBoxThirdEyeApi } from '@spellbox/sdk';
import { formatCoins, getJobs, getLeveling, getSchool, parseCoins } from '@spellbox/sdk';
import type { EyeConfig } from './config.js';
import type { EyeOptionEx } from './register.js';
import type { TranslationVars } from '@spellbox/sdk';

declare const Imports: { get(resourceName: string): Record<string, unknown> | undefined };

/** The bit of sb-inventory's export we use. It does the weight and reach checks, and can't duplicate. */
interface InventoryGive { give(p: SpellBoxPlayer, slot: number, count: number, to: SpellBoxPlayer): Result }
const inventory = (): InventoryGive | undefined => {
  try { return Imports.get('sb-inventory')?.inventory as InventoryGive | undefined; } catch { return undefined; }
};

const RES = 'sb-3rdeye';
const name = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const first = (p: SpellBoxPlayer) => p.data.charinfo.firstName;
const sorted = (p: SpellBoxPlayer) => p.data.school.house !== 'Unaffiliated';
/** Text in this player's language. Option labels are locale keys; sb-3rdeye translates them per player. */
const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`eye.${key}`, vars);

/**
 * The things you can do to another player out of the box. Each one leans on the resource that owns
 * it (sb-inventory for items, sb-jobs for hiring, sb-school for points) and simply isn't offered
 * when that resource isn't running. Every one can be switched off in config/3rdeye.json.
 */
export function addInteractions(
  sb: SpellBoxServerApi, eye: SpellBoxThirdEyeApi, config: EyeConfig,
  /** True while two players stand within `cm` of each other. */
  near: (a: SpellBoxPlayer, b: SpellBoxPlayer, cm: number) => boolean,
) {
  const c = config.interactions;
  const reach = c.reach;
  const options: EyeOptionEx[] = [];
  const coins = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'long', p.language());
  const jobName = (viewer: SpellBoxPlayer, who: SpellBoxPlayer) => sb.i18n.label(viewer.source, `core.job.${who.data.job.name}`, who.data.job.label);
  const gradeName = (viewer: SpellBoxPlayer, who: SpellBoxPlayer) => sb.i18n.label(viewer.source, `core.job.${who.data.job.name}.${who.data.job.grade}`, who.data.job.gradeLabel);
  const houseName = (viewer: SpellBoxPlayer, h: string) => viewer.t(`core.house.${h}`);

  // "You did this a moment ago" per pair, so nobody can spam someone's screen.
  const recent = new Map<string, number>();
  const cooled = (kind: string, a: SpellBoxPlayer, b: SpellBoxPlayer) => {
    const key = `${kind}:${a.citizenId}:${b.citizenId}`;
    const now = Date.now();
    if ((recent.get(key) ?? 0) > now) return false;
    recent.set(key, now + c.cooldownSeconds * 1000);
    if (recent.size > 2000) for (const [k, t] of recent) if (t <= now) recent.delete(k);
    return true;
  };
  const tooSoon = (p: SpellBoxPlayer) => p.notify(tr(p, 'tooSoon'), 'error');
  /** Greys the option out while the pair is cooling down, so nobody has to pick it to find out. */
  const cooling = (kind: string) => ({ player, target }: EyeContext) =>
    !!target && (recent.get(`${kind}:${player.citizenId}:${target.citizenId}`) ?? 0) > Date.now() ? 'eye.tooSoon' : null;

  // Everything that waits on an answer checks the other player is still here before it acts.
  const still = (t: SpellBoxPlayer) => sb.getPlayer(t.source)?.citizenId === t.citizenId;

  if (c.introduce) {
    options.push({
      name: 'introduce', label: 'eye.opt.introduce', icon: 'wave', distance: reach, order: 0, disabled: cooling('introduce'),
      onSelect: ({ player, target }) => {
        if (!target) return;
        if (!cooled('introduce', player, target)) return tooSoon(player);
        target.notify(tr(target, 'introduce.them', { name: name(player), first: first(player) }));
        player.notify(tr(player, 'introduce.you', { name: first(target) }), 'success');
      },
    });
  }

  if (c.papers) {
    options.push({
      name: 'papers', label: 'eye.opt.papers', icon: 'scroll', distance: reach, order: 1, disabled: cooling('papers'),
      onSelect: async ({ player, target }) => {
        if (!target) return;
        if (!cooled('papers', player, target)) return tooSoon(player);
        player.notify(tr(player, 'papers.handed', { name: first(target) }), 'success');
        await target.ui.menu(...papersOf(player, target));
      },
    });
  }

  if (c.coin) {
    options.push({
      name: 'coin', label: 'eye.opt.coin', icon: 'coins', distance: reach, order: 10,
      canInteract: ({ player }) => player.money.get('purse') > 0,
      onSelect: async ({ player, target }) => {
        if (!target) return;
        const typed = await player.ui.input(tr(player, 'coin.title', { name: first(target) }), tr(player, 'coin.prompt', { amount: coins(player, player.money.get('purse')) }), tr(player, 'coin.example'));
        if (typed === null) return;
        const amount = parseCoins(typed);
        if (amount === null || amount <= 0) return player.notify(tr(player, 'coin.notAmount'), 'error');
        if (c.maxCoin && amount > c.maxCoin) return player.notify(tr(player, 'coin.max', { amount: coins(player, c.maxCoin) }), 'error');
        if (!still(target)) return player.notify(tr(player, 'gone', { name: first(target) }), 'error');
        if (!near(player, target, reach)) return player.notify(tr(player, 'tooFar', { name: first(target) }), 'error');
        // Out of one purse, then into the other. If the second fails, it goes straight back.
        if (!player.money.remove('purse', amount, tr(player, 'coin.ledgerTo', { name: name(target) }))) return player.notify(tr(player, 'coin.notEnough'), 'error');
        if (!target.money.add('purse', amount, tr(target, 'coin.ledgerFrom', { name: name(player) }))) {
          player.money.add('purse', amount, tr(player, 'coin.ledgerReturned', { name: name(target) }));
          return player.notify(tr(player, 'coin.failed'), 'error');
        }
        player.notify(tr(player, 'coin.gave', { name: first(target), amount: coins(player, amount) }), 'success');
        target.notify(tr(target, 'coin.got', { name: name(player), amount: coins(target, amount) }), 'success');
      },
    });
  }

  if (c.items) {
    options.push({
      name: 'item', label: 'eye.opt.item', icon: 'satchel', distance: reach, order: 11,
      canInteract: ({ player }) => !!inventory() && player.items.list().length > 0,
      onSelect: async ({ player, target }) => {
        const inv = inventory();
        if (!target || !inv) return;
        const slots = player.items.list().slice().sort((a, b) => a.slot - b.slot);
        const label = (n: string) => sb.i18n.label(player.source, `core.item.${n}`, sb.items.get(n)?.label ?? n);
        const pickSlot = await player.ui.menu(tr(player, 'item.title', { name: first(target) }), slots.map((s) => ({
          label: label(s.name), description: s.count > 1 ? tr(player, 'item.youHave', { count: s.count }) : undefined, value: String(s.slot),
        } as MenuItem)), tr(player, 'item.fromSatchel'));
        if (pickSlot === null) return;
        const slot = player.items.at(Number(pickSlot));
        if (!slot) return player.notify(tr(player, 'item.gone'), 'error');
        let count = 1;
        if (slot.count > 1) {
          const typed = await player.ui.input(tr(player, 'item.howMany', { item: label(slot.name) }), tr(player, 'item.upTo', { count: slot.count }), String(slot.count));
          if (typed === null) return;
          count = Number(typed.trim() || slot.count);
          if (!Number.isInteger(count) || count < 1 || count > slot.count) return player.notify(tr(player, 'item.pickNumber', { count: slot.count }), 'error');
        }
        if (!still(target)) return player.notify(tr(player, 'gone', { name: first(target) }), 'error');
        const r = inv.give(player, Number(pickSlot), count, target);
        player.notify(r.ok ? tr(player, 'item.handed', { name: first(target), count, item: label(slot.name) }) : r.reason, r.ok ? 'success' : 'error');
      },
    });
  }

  if (c.jobs) {
    const isBoss = (p: SpellBoxPlayer) => p.data.stage === 'graduate' && p.data.job.isBoss && p.data.job.name !== sb.jobs.default;
    options.push({
      name: 'hire', label: 'eye.opt.hire', icon: 'briefcase', distance: reach, order: 20,
      canInteract: ({ player, target }) => !!getJobs() && !!target && isBoss(player)
        && target.data.stage === 'graduate' && target.data.job.name !== player.data.job.name,
      onSelect: async ({ player, target }) => {
        const jobs = getJobs();
        if (!target || !jobs) return;
        player.notify(tr(player, 'hire.offered', { name: first(target), job: jobName(player, player) }));
        const r = await jobs.hire(player, target);
        player.notify(r.ok ? tr(player, 'hire.accepted', { name: first(target) }) : r.reason, r.ok ? 'success' : 'error');
      },
    });
    options.push({
      name: 'staff', label: 'eye.opt.staff', icon: 'briefcase', distance: reach, order: 21,
      canInteract: ({ player, target }) => !!getJobs() && !!target && isBoss(player)
        && target.data.job.name === player.data.job.name && target.data.job.grade < player.data.job.grade,
      onSelect: async ({ player, target }) => {
        const jobs = getJobs();
        const def = sb.jobs.get(player.data.job.name);
        if (!target || !jobs || !def) return;
        const grades = Object.entries(def.grades).map(([g, d]) => ({ grade: Number(g), ...d }))
          .filter((g) => g.grade < player.data.job.grade && g.grade !== target.data.job.grade);
        const action = await player.ui.menu(name(target), [
          ...grades.map((g) => ({ label: tr(player, 'staff.makeThem', { grade: sb.i18n.label(player.source, `core.job.${player.data.job.name}.${g.grade}`, g.label) }), description: tr(player, 'staff.perPaycheck', { pay: coins(player, g.pay) }), value: `grade:${g.grade}` })),
          { label: tr(player, 'staff.letGo'), description: tr(player, 'staff.letGoDetail'), value: 'fire' },
        ], tr(player, 'staff.subtitle', { grade: gradeName(player, target), job: jobName(player, player) }));
        if (!action) return;
        const r = action === 'fire' ? jobs.fire(player, target) : jobs.setGrade(player, target, Number(action.slice(6)));
        player.notify(r.ok ? tr(player, 'done') : r.reason, r.ok ? 'success' : 'error');
      },
    });
  }

  if (c.housePoints) {
    /** How many points this player may give or take at once, or 0 when they can't. */
    const capFor = (p: SpellBoxPlayer) => {
      if (sb.permissions.has(p.source, 'school.points') && p.data.stage === 'graduate') return c.staffMaxPoints;
      const school = getSchool();
      return school && school.isPrefect(p) ? c.prefectMaxPoints : 0;
    };
    const can = ({ player, target }: EyeContext) => !!getSchool() && !!target && target.data.stage === 'student' && sorted(target) && capFor(player) > 0;
    const points = (sign: 1 | -1) => async ({ player, target }: EyeContext) => {
      const school = getSchool();
      if (!target || !school) return;
      const cap = capFor(player);
      const steps = [...new Set([1, 2, 5, 10, 20, 50].filter((n) => n <= cap).concat(cap))].sort((a, b) => a - b);
      const house = target.data.school.house;
      const pick = await player.ui.menu(tr(player, sign > 0 ? 'points.awardTo' : 'points.takeFrom', { house: houseName(player, house) }), steps.map((n) => ({
        label: tr(player, sign > 0 ? 'points.plus' : 'points.minus', { count: n }), value: String(n),
      })), tr(player, 'points.for', { name: name(target) }));
      if (pick === null) return;
      const reason = (await player.ui.input(tr(player, 'points.whatFor'), tr(player, 'points.reasonHint'), tr(player, sign > 0 ? 'points.examplePlus' : 'points.exampleMinus')))?.trim();
      if (!reason) return;
      if (!still(target)) return player.notify(tr(player, 'gone', { name: first(target) }), 'error');
      const n = Math.min(Number(pick), capFor(player)) * sign;
      if (!n) return player.notify(tr(player, 'points.notAnyMore'), 'error');
      const by = tr(target, player.data.stage === 'student' ? 'points.byPrefect' : 'points.byStaff', { name: name(player) });
      const r = school.awardPoints(target, n, `${reason.slice(0, 80)} (${by})`);
      player.notify(r.ok ? `${houseName(player, house)} ${n > 0 ? '+' : ''}${n}.` : r.reason, r.ok ? 'success' : 'error');
    };
    options.push({ name: 'points+', label: 'eye.opt.pointsPlus', icon: 'star', distance: reach, order: 30, canInteract: can, onSelect: points(1) });
    options.push({ name: 'points-', label: 'eye.opt.pointsMinus', icon: 'hourglass', distance: reach, order: 31, canInteract: can, onSelect: points(-1) });
  }

  if (c.staffLookup) {
    options.push({
      name: 'lookup', label: 'eye.opt.lookup', icon: 'eye', distance: config.rayLength, order: 90,
      canInteract: ({ player }) => sb.permissions.has(player.source, 'admin.lookup'),
      onSelect: async ({ player, target }) => {
        if (!target) return;
        const acc = sb.accounts.get(target.source);
        const d = target.data;
        await player.ui.menu(name(target), [
          { label: `Session ${acc?.sessionId ?? '?'}`, description: `${acc?.spellboxId ?? 'no Spell-Box id'} · citizen ${target.citizenId}`, value: 'ok' },
          { label: d.stage === 'student' ? `Year ${d.school.year} student` : 'Graduate', description: d.school.house, value: 'ok' },
          { label: d.job.label, description: `${d.job.gradeLabel}${d.job.onDuty ? ', on duty' : ''}`, value: 'ok' },
          { label: 'Purse', description: formatCoins(d.money.purse), value: 'ok' },
        ], 'Staff only');
      },
    });
  }

  if (options.length) eye.addGlobalPlayer(options, { resource: RES, id: `${RES}:players` });

  /** The papers card the other player sees: name, house and year or job, and level when sb-leveling runs. */
  function papersOf(p: SpellBoxPlayer, viewer: SpellBoxPlayer): [string, MenuItem[], string] {
    const d = p.data;
    const rows: MenuItem[] = [];
    const born = d.charinfo.birthdate ? new Date(d.charinfo.birthdate) : null;
    const date = (when: Date) => {
      const lang = viewer.language() === 'no' ? 'nb' : viewer.language();
      try { return when.toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' }); } catch { return when.toISOString().slice(0, 10); }
    };
    const bornText = born && !Number.isNaN(born.getTime()) ? date(born) : null;
    rows.push({ label: name(p), description: [d.charinfo.nationality, bornText && tr(viewer, 'papers.born', { date: bornText })].filter(Boolean).join(', ') || undefined, value: 'ok' });
    if (d.stage === 'student') {
      rows.push({ label: sorted(p) ? houseName(viewer, d.school.house) : tr(viewer, 'papers.unsorted'), description: tr(viewer, 'papers.year', { year: d.school.year }), value: 'ok' });
      const roles = d.school.roles.map((r) => r.replace(/_/g, ' ')).join(', ');
      if (roles) rows.push({ label: roles.charAt(0).toUpperCase() + roles.slice(1), value: 'ok' });
    } else {
      if (sorted(p)) rows.push({ label: tr(viewer, 'papers.formerly', { house: houseName(viewer, d.school.house) }), description: d.school.graduatedAt ? tr(viewer, 'papers.left') : undefined, value: 'ok' });
      if (d.job.name !== sb.jobs.default) rows.push({ label: jobName(viewer, p), description: gradeName(viewer, p), value: 'ok' });
    }
    const leveling = getLeveling();
    if (leveling) {
      try { const info = leveling.get(p); rows.push({ label: tr(viewer, 'papers.level', { level: info.level }), description: info.title, value: 'ok' }); } catch { /* not loaded yet */ }
    }
    return [tr(viewer, d.stage === 'student' ? 'papers.hogwarts' : 'papers.identity'), rows, tr(viewer, 'papers.shows', { name: name(p) })];
  }
}
