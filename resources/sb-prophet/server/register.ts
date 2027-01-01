import { randomUUID } from 'node:crypto';
import {
  formatCoins, getAdmin, getJobs, getOwlPost, onMenu, parseCoins,
  type ProphetArticleInfo, type ProphetEditionInfo, type Result, type SpellBoxJobsApi, type SpellBoxOwlPostApi, type SpellBoxPlayer,
  type SpellBoxProphetApi, type SpellBoxServerApi, type SpellBoxThirdEyeApi, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';
import {
  SECTIONS, bannedWordIn, cleanBody, cleanPictures, fromPlainText, oneLine, plainText, teaser, wordCount,
  type Block, type Picture, type Refusal, type Section,
} from '../shared/article.js';
import { DEFAULTS, ID, PROPHET_JOB, prophetSchema, type ProphetConfig, type Spot } from './config.js';
import { createStore, prophetMigrations, type Article, type Ban, type Edition, type Operation, type Stand } from './store.js';

/** What sb-prophet needs from the game. main.ts has the real one; tests pass a fake (or none). */
export interface ProphetWorld {
  /** Where a player stands, and the map they're on. */
  where(source: number): Spot | null;
}

export interface ProphetOptions {
  resourceDir: string;
  config?: unknown;
  world?: ProphetWorld;
  now?: () => Date;
  random?: () => number;
  /** sb-3rdeye, when it's running. Asked again now and then, since it may start after us. */
  eye?: () => SpellBoxThirdEyeApi | undefined;
  /** sb-jobs, for the Editor-in-Chief's staff page. Defaults to the running sb-jobs export. */
  jobs?: () => SpellBoxJobsApi | undefined;
  /** sb-owlpost, for deliveries. Defaults to the running sb-owlpost export. */
  owl?: () => SpellBoxOwlPostApi | undefined;
}

export interface Prophet {
  api: SpellBoxProphetApi;
  config: ProphetConfig;
  /** Puts the newsstands on the 3rd eye now (it's on a timer; tests call it by hand). */
  hookEye(): boolean;
  /** Waits for everything still being written or delivered. */
  flush(): Promise<void>;
}

/** The satchel item a copy of the paper is. Its metadata says which edition. */
export const PAPER_ITEM = 'daily_prophet';
const SLACK = 150;

type Power = 'write' | 'review' | 'publish' | 'manage' | 'staff' | 'till' | 'mod';
type Fail = { ok: false; reason: string };
const fail = (reason: string): Fail => ({ ok: false, reason });

export function parseProphetConfig(raw: unknown): ProphetConfig {
  const r = prophetSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/**
 * sb-prophet: the wizarding newspaper. Reporters write stories in the newsroom and hand them in,
 * editors approve them and send an edition to press, and everyone else buys a copy at a newsstand
 * (or has it brought by owl) and reads it.
 */
export async function register(sb: SpellBoxServerApi, options: ProphetOptions): Promise<Prophet> {
  const log = sb.logger('sb-prophet');
  const now = options.now ?? (() => new Date());
  const config = options.config !== undefined ? parseProphetConfig(options.config) : loadConfig(options.resourceDir, 'prophet', prophetSchema, DEFAULTS, (m) => log.info(m));
  const world = options.world;

  sb.i18n.register('sb-prophet', locales);
  sb.items.define(PAPER_ITEM, {
    label: 'The Daily Prophet', weight: 40, stack: false, usable: true, consume: false, category: 'document',
    description: 'A copy of the wizarding world\'s newspaper. Use it to read it.',
  });
  if (!sb.jobs.get(config.job)) {
    if (config.defineJob && config.job === DEFAULTS.job && sb.jobs.define(config.job, PROPHET_JOB)) log.info(`added the ${config.job} job (paste it into sb-core's config/jobs.json to change its grades or wages)`);
    else log.warn(`there's no "${config.job}" job in sb-core's jobs.json, so the paper has no staff`);
  }
  {
    const top = Math.max(0, ...Object.keys(sb.jobs.get(config.job)?.grades ?? {}).map(Number));
    for (const [what, grade] of Object.entries(config.grades)) {
      if (grade > top) log.warn(`config grades.${what} is ${grade}, but the ${config.job} job only goes up to grade ${top}: only the top grade can do that`);
    }
  }

  await sb.database.migrate('sb-prophet', prophetMigrations);
  const store = createStore(sb.database.db, now, options.random);

  /* ---------------- what is kept in memory ---------------- */

  const state = await store.state();
  const stands = new Map<string, Stand>((await store.stands()).map((s) => [s.id, s]));
  const bans = new Map<string, Ban>((await store.bans()).map((b) => [b.citizenId, b]));
  const subscribers = new Set<string>(config.subscriptions ? (await store.subscribers()).map((s) => s.citizenId) : []);
  /** The newest editions, newest first. Read again after anything that changes one. */
  let recent: Edition[] = await store.editions(30);
  const reload = async () => { recent = await store.editions(30); };
  log.info(`${recent.length ? `issue No. ${recent[0]!.number} is the latest` : 'no edition yet'}, ${stands.size} newsstand${stands.size === 1 ? '' : 's'}`);

  /**
   * Everything that changes the paper goes through here one at a time, so two editors pressing
   * Publish together make one edition, not two halves.
   */
  let chain: Promise<unknown> = Promise.resolve();
  const desk = <T>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job, job);
    chain = next.catch(() => {});
    return next;
  };
  const background = new Set<Promise<unknown>>();
  const later = (what: string, job: Promise<unknown>) => {
    const p = job.catch((e) => log.error(what, e)).finally(() => background.delete(p));
    background.add(p);
  };

  /* ---------------- little helpers ---------------- */

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`prophet.${key}`, vars);
  const no = (p: SpellBoxPlayer, key: string, vars?: TranslationVars): Fail => fail(tr(p, key, vars));
  const refused = (p: SpellBoxPlayer, r: Refusal): Fail => fail(tr(p, `refuse.${r.reason}`, r.vars));
  const coinText = (p: SpellBoxPlayer, n: number) => formatCoins(n, 'short', p.language());
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const still = (p: SpellBoxPlayer) => sb.getPlayer(p.source)?.citizenId === p.citizenId;
  const price = () => Math.min(state.price ?? config.price, config.maxPrice);
  const jobsApi = (): SpellBoxJobsApi | undefined => { try { return options.jobs ? options.jobs() : getJobs(); } catch { return undefined; } };
  const owlPost = (): SpellBoxOwlPostApi | undefined => { try { return options.owl ? options.owl() : getOwlPost(); } catch { return undefined; } };
  const adminLog = (action: string, target: string | null, detail: string, by: string) => {
    try { getAdmin()?.log(action, target, detail, by); } catch { /* sb-admin is optional */ }
  };
  const distance = (a: Spot, b: Spot) => ((a.area || 'Overland') !== (b.area || 'Overland') ? Infinity : Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
  const int = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) ? n : null; };
  /** An amount from the page: a whole number of Knuts, or text like "1s 10k". */
  const knuts = (v: unknown): number | null => (typeof v === 'number' ? (Number.isInteger(v) ? v : null) : typeof v === 'string' ? parseCoins(v) : null);

  /* ---------------- who may do what ---------------- */

  const onStaff = (p: SpellBoxPlayer) => p.data.job.name === config.job;
  const isMod = (p: SpellBoxPlayer) => sb.permissions.has(p.source, 'admin.prophet');
  const powersOf = (p: SpellBoxPlayer): Power[] => {
    const working = onStaff(p) && (!config.dutyRequired || p.data.job.onDuty);
    const grade = working ? p.data.job.grade : -1;
    const boss = working && p.data.job.isBoss === true;
    const mod = isMod(p);
    const can = (min: number) => boss || grade >= min;
    const out: Power[] = [];
    if (can(config.grades.write) && !bans.has(p.citizenId)) out.push('write');
    if (can(config.grades.review) || mod) out.push('review');
    if (can(config.grades.publish) || mod) out.push('publish');
    if (can(config.grades.manage) || mod) out.push('manage');
    if (boss) out.push('staff', 'till');
    if (mod) out.push('mod');
    return out;
  };
  const can = (p: SpellBoxPlayer, power: Power) => powersOf(p).includes(power);
  /** Why someone with no powers has none: barred from writing, off duty, or simply not on the staff. */
  const lockedOut = (p: SpellBoxPlayer) => (onStaff(p) && bans.has(p.citizenId) ? 'barred' : onStaff(p) && config.dutyRequired && !p.data.job.onDuty ? 'offDuty' : 'noPower');

  /* ---------------- what the pages are sent ---------------- */

  const summary = (a: Article, p?: SpellBoxPlayer) => ({
    id: a.id, ref: a.ref, headline: a.headline, strap: a.strap, section: a.section, byline: a.byline, status: a.status, note: a.note, reviewedBy: a.reviewedBy,
    words: wordCount(a.body), pictures: a.pictures.length, updatedAt: a.updatedAt, edition: a.edition, mine: !!p && a.authorId === p.citizenId,
  });
  const info = (a: Article): ProphetArticleInfo => ({ ref: a.ref, headline: a.headline, strap: a.strap, section: a.section, byline: a.byline, authorId: a.authorId, status: a.status, edition: a.edition });
  const editionInfo = async (e: Edition): Promise<ProphetEditionInfo> => ({ ...e, articles: (await store.articlesOf(e.number)).filter((a) => a.status === 'published').map(info) });

  /** The Editor-in-Chief's view of their own staff: who's in town, and the grades they can hand out. Null for everyone else. */
  const personnel = (p: SpellBoxPlayer) => {
    const job = p.data.job;
    if (!can(p, 'staff') || !jobsApi()) return null;
    const def = sb.jobs.get(job.name);
    const gradeLabel = (g: number, fallback: string) => sb.i18n.label(p.source, `core.job.${job.name}.${g}`, fallback);
    const grades = Object.entries(def?.grades ?? {}).map(([g, d]) => ({ grade: Number(g), label: gradeLabel(Number(g), d.label) }))
      .filter((g) => g.grade < job.grade).sort((a, b) => a.grade - b.grade);
    const staff = sb.getPlayers().filter((o) => o.data.job.name === job.name && o.citizenId !== p.citizenId).map((o) => ({
      citizenId: o.citizenId, name: fullName(o), grade: o.data.job.grade, gradeLabel: gradeLabel(o.data.job.grade, o.data.job.gradeLabel), onDuty: o.data.job.onDuty,
    })).sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name));
    const nearby = sb.getPlayers().filter((o) => o.data.job.name !== job.name && o.data.stage === 'graduate').map((o) => {
      const a = world?.where(p.source), b = world?.where(o.source);
      return { citizenId: o.citizenId, name: fullName(o), distance: a && b ? distance(a, b) : Infinity };
    }).filter((o) => o.distance <= 1500).sort((a, b) => a.distance - b.distance).slice(0, 12).map(({ citizenId, name }) => ({ citizenId, name }));
    return { job: sb.i18n.label(p.source, `core.job.${job.name}`, job.label), grades, staff, nearby };
  };

  const cooldownLeft = () => {
    const last = recent[0];
    if (!last || !config.edition.cooldownMinutes) return 0;
    return Math.max(0, Math.ceil((new Date(last.publishedAt).getTime() + config.edition.cooldownMinutes * 60_000 - now().getTime()) / 1000));
  };

  const newsroomState = async (p: SpellBoxPlayer) => {
    const powers = powersOf(p);
    const editor = powers.includes('review') || powers.includes('publish');
    const [mine, onDesk, approved] = await Promise.all([
      onStaff(p) ? store.articlesBy(p.citizenId, 40) : Promise.resolve([]),
      powers.includes('review') ? store.withStatus('submitted') : Promise.resolve([]),
      editor ? store.withStatus('approved') : Promise.resolve([]),
    ]);
    const ban = bans.get(p.citizenId);
    return {
      me: {
        name: fullName(p), powers,
        job: onStaff(p) ? sb.i18n.label(p.source, `core.job.${p.data.job.name}`, p.data.job.label) : '',
        grade: onStaff(p) ? sb.i18n.label(p.source, `core.job.${p.data.job.name}.${p.data.job.grade}`, p.data.job.gradeLabel) : '',
        barred: ban ? ban.reason || true : null,
      },
      limits: {
        headline: config.article.headline, strap: config.article.strap, chars: config.article.maxChars, pictures: config.pictures.enabled ? config.pictures.max : 0, caption: 120,
        maxOpen: config.article.maxOpen, minArticles: config.edition.minArticles, maxArticles: config.edition.maxArticles, maxPrice: config.maxPrice,
      },
      hosts: config.pictures.hosts,
      sections: [...SECTIONS],
      mine: mine.map((a) => summary(a, p)),
      desk: onDesk.map((a) => summary(a, p)),
      approved: approved.map((a) => summary(a, p)),
      editions: recent.slice(0, 20),
      nextNumber: (recent[0]?.number ?? 0) + 1,
      cooldown: cooldownLeft(),
      price: price(),
      pay: config.pay,
      till: powers.includes('manage') ? state.till : null,
      subscribers: powers.includes('manage') ? subscribers.size : null,
      personnel: personnel(p),
    };
  };

  /* ---------------- reading ---------------- */

  const editionOfCopy = (metadata: Record<string, unknown> | undefined) => int(metadata?.edition);
  /** The editions someone has a copy of in their satchel, newest first. */
  const held = (p: SpellBoxPlayer): number[] => {
    const out = new Set<number>();
    for (const slot of p.items.list()) {
      if (slot.name !== PAPER_ITEM) continue;
      const n = editionOfCopy(slot.metadata);
      if (n !== null) out.add(n);
    }
    return [...out].sort((a, b) => b - a);
  };
  const reachable = (p: SpellBoxPlayer, s: Stand) => {
    const at = world?.where(p.source);
    return !!at && distance(at, s.spot) <= s.reach + SLACK;
  };
  const onSale = () => recent.filter((e) => !e.pulled).slice(0, 1 + config.stands.backIssues);
  const readsFree = (p: SpellBoxPlayer) => onStaff(p) || isMod(p);

  /** One edition as the paper page draws it. Without `full` it is the front page only: headlines and the opening of each story. */
  const paperView = async (p: SpellBoxPlayer, e: Edition, stand: Stand | null, forceFull = false) => {
    const mine = held(p);
    const owned = mine.includes(e.number);
    const full = forceFull || owned || readsFree(p);
    const stories = (await store.articlesOf(e.number)).filter((a) => a.status === 'published');
    const shelf = stand
      ? onSale().map((s) => ({ number: s.number, headline: s.headline, date: s.publishedAt, price: s.price, owned: mine.includes(s.number) }))
      : recent.filter((s) => mine.includes(s.number) && !s.pulled).map((s) => ({ number: s.number, headline: s.headline, date: s.publishedAt, price: s.price, owned: true }));
    return {
      number: e.number, date: e.publishedAt, price: e.price, full, owned,
      articles: stories.map((a, i) => ({
        ref: a.ref, headline: a.headline, strap: a.strap, section: a.section, byline: a.byline, lead: i === 0,
        body: full ? a.body : teaser(a.body, i === 0 ? 420 : 180),
        pictures: full ? a.pictures : a.pictures.slice(0, i === 0 ? 1 : 0),
      })),
      stand: stand ? { id: stand.id, label: stand.label } : null,
      shelf,
      subscription: config.subscriptions ? { on: subscribers.has(p.citizenId), owl: !!owlPost() } : null,
      purse: p.money.get('purse'),
    };
  };

  const showPaper = async (p: SpellBoxPlayer, e: Edition, stand: Stand | null, forceFull = false) => {
    p.push('prophet:open', { mode: 'paper', view: await paperView(p, e, stand, forceFull) });
  };
  /** Walking up to a newsstand: the newest edition's front page, and the shelf of what it sells. */
  const openStand = async (p: SpellBoxPlayer, s: Stand) => {
    const first = onSale()[0];
    if (!first) { p.notify(tr(p, 'stand.empty'), 'info'); return; }
    await showPaper(p, first, s);
  };

  sb.items.useable(PAPER_ITEM, async (p, slot) => {
    const n = editionOfCopy(slot.metadata);
    const e = n === null ? onSale()[0] : recent.find((x) => x.number === n) ?? await store.edition(n);
    if (!e) { p.notify(tr(p, 'copy.blank'), 'info'); return false; }
    if (e.pulled) { p.notify(tr(p, 'copy.withdrawn', { number: e.number }), 'error'); return false; }
    await showPaper(p, e, null, true);
    return true;
  });

  const copyFor = (e: Edition) => ({ edition: e.number, headline: e.headline, date: e.publishedAt });

  /* ---------------- stories ---------------- */

  /** Reads and checks what the write page sent. */
  const storyFrom = (p: SpellBoxPlayer, i: Record<string, unknown>, handingIn: boolean) => {
    const headline = oneLine(i.headline, config.article.headline);
    const strap = oneLine(i.strap, config.article.strap);
    const section = (SECTIONS as readonly string[]).includes(String(i.section)) ? String(i.section) as Section : 'news';
    const body = cleanBody(i.body, { chars: config.article.maxChars, blocks: 80 });
    if (!body.ok) return refused(p, body);
    const pictures = cleanPictures(i.pictures, { enabled: config.pictures.enabled, hosts: config.pictures.hosts, max: config.pictures.max, caption: 120 });
    if (!pictures.ok) return refused(p, pictures);
    if (handingIn) {
      if (headline.length < 4) return no(p, 'refuse.headline');
      if (body.chars < 40) return no(p, 'refuse.tooShort');
      const word = bannedWordIn([headline, strap, plainText(body.body), ...pictures.pictures.map((x) => x.caption)].join(' '), config.bannedWords);
      if (word) return no(p, 'refuse.bannedWord', { word });
    }
    return { ok: true as const, headline, strap, section, body: body.body, pictures: pictures.pictures };
  };

  const reviewers = () => sb.getPlayers().filter((o) => can(o, 'review'));

  const saveStory = (p: SpellBoxPlayer, i: Record<string, unknown>) => desk(async () => {
    const id = i.id === undefined || i.id === null ? null : int(i.id);
    const existing = id === null ? null : await store.article(id);
    if (id !== null && !existing) return no(p, 'story.gone');
    const handIn = i.submit === true;
    const own = !existing || existing.authorId === p.citizenId;
    const asWriter = own && (!existing || existing.status === 'draft' || existing.status === 'returned');
    const asEditor = !!existing && !asWriter && can(p, 'review') && (existing.status === 'submitted' || existing.status === 'approved');
    if (asWriter && !can(p, 'write')) return no(p, bans.has(p.citizenId) ? 'barred' : 'noPower');
    if (!asWriter && !asEditor) return no(p, 'story.locked');
    const story = storyFrom(p, i, handIn || asEditor);
    if (!story.ok) return story;
    const { ok: _ok, ...fields } = story;
    let saved: Article;
    if (!existing) {
      if (await store.openCount(p.citizenId) >= config.article.maxOpen) return no(p, 'story.tooMany', { max: config.article.maxOpen });
      saved = await store.createArticle({ ...fields, authorId: p.citizenId, byline: fullName(p), status: handIn ? 'submitted' : 'draft' });
    } else {
      await store.updateArticle(existing.id, { ...fields, ...(asWriter && handIn ? { status: 'submitted' as const, note: '' } : {}) });
      saved = { ...existing, ...fields, ...(asWriter && handIn ? { status: 'submitted' as const } : {}) };
    }
    if (asWriter && handIn) {
      sb.emit('prophet:submitted', info(saved));
      for (const o of reviewers()) if (o.citizenId !== p.citizenId) o.notify(tr(o, 'desk.new', { headline: saved.headline, name: saved.byline }), 'info');
    }
    return { ok: true as const, id: saved.id, message: tr(p, asEditor ? 'story.edited' : handIn ? 'story.handedIn' : 'story.saved'), state: await newsroomState(p) };
  });

  const readStory = async (p: SpellBoxPlayer, i: Record<string, unknown>) => {
    const a = await store.article(int(i.id) ?? -1);
    if (!a) return no(p, 'story.gone');
    if (a.authorId !== p.citizenId && !can(p, 'review') && !can(p, 'publish')) return no(p, 'noPower');
    return { ok: true as const, story: { ...summary(a, p), body: a.body, picturesList: a.pictures } };
  };

  const discardStory = (p: SpellBoxPlayer, i: Record<string, unknown>) => desk(async () => {
    const a = await store.article(int(i.id) ?? -1);
    if (!a || a.authorId !== p.citizenId) return no(p, 'story.gone');
    if (a.status === 'submitted') {
      await store.updateArticle(a.id, { status: 'draft' });
      return { ok: true as const, message: tr(p, 'story.takenBack'), state: await newsroomState(p) };
    }
    if (a.status !== 'draft' && a.status !== 'returned' && a.status !== 'spiked') return no(p, 'story.locked');
    await store.deleteArticle(a.id);
    return { ok: true as const, message: tr(p, 'story.binned'), state: await newsroomState(p) };
  });

  const reviewStory = (p: SpellBoxPlayer, i: Record<string, unknown>) => desk(async () => {
    if (!can(p, 'review')) return no(p, 'noPower');
    const a = await store.article(int(i.id) ?? -1);
    if (!a) return no(p, 'story.gone');
    const action = String(i.action);
    const note = oneLine(i.note, 240);
    const by = fullName(p);
    const author = a.authorId ? sb.getPlayerByCitizenId(a.authorId) : undefined;
    const tell = (key: string, kind: 'success' | 'error' | 'info') => { if (author && author.citizenId !== p.citizenId) author.notify(tr(author, key, { headline: a.headline, name: by, note }), kind); };
    if (action === 'approve') {
      if (a.status !== 'submitted') return no(p, 'story.locked');
      await store.updateArticle(a.id, { status: 'approved', note: '', reviewedBy: by });
      tell('told.approved', 'success');
    } else if (action === 'return') {
      if (a.status !== 'submitted' && a.status !== 'approved') return no(p, 'story.locked');
      if (!note) return no(p, 'refuse.note');
      await store.updateArticle(a.id, { status: a.authorId ? 'returned' : 'spiked', note, reviewedBy: by });
      tell('told.returned', 'info');
    } else if (action === 'spike') {
      if (a.status !== 'submitted' && a.status !== 'approved') return no(p, 'story.locked');
      await store.updateArticle(a.id, { status: 'spiked', note, reviewedBy: by });
      tell('told.spiked', 'error');
      adminLog('prophet spike', a.byline, `${a.ref} "${a.headline}"${note ? `: ${note}` : ''}`, by);
    } else return no(p, 'story.locked');
    return { ok: true as const, state: await newsroomState(p) };
  });

  /* ---------------- going to press ---------------- */

  const report = (op: Operation, error: unknown) =>
    log.error(`Prophet ${op.ref} (${op.phase}, ${op.citizen_id}, ${op.account}, ${op.amount} Knuts)`, error);

  const refresh = async () => {
    state.till = (await store.state()).till;
    await reload();
  };

  // Claim before calling core. Only an explicit refusal makes a credit safe to repeat.
  const credit = async (op: Operation) => {
    await store.advance(op, 'credit');
    const player = sb.getPlayerByCitizenId(op.citizen_id);
    const key = op.kind === 'writer' ? 'pay.reason' : op.kind === 'owl' ? 'owl.reason' : 'buy.reason';
    const reason = `${op.ref} ${sb.i18n.t(player?.source ?? sb.i18n.default, 'prophet.' + key, { number: op.edition })}`;
    const paid = player ? player.money.add(op.account, op.amount, reason)
      : await sb.money.addOffline(op.citizen_id, op.account, op.amount, reason);
    if (paid === false) {
      await store.advance(op, 'owed');
      report(op, 'credit refused, still owed');
      return;
    }
    if (paid !== true) throw new Error('Unconfirmed credit');
    await store.advance(op, 'done');
    if (player && op.kind === 'writer') {
      const a = await store.article(op.article);
      if (a && still(player)) player.notify(tr(player, a.position === 0 ? 'pay.lead' : 'pay.printed',
        { headline: a.headline, amount: coinText(player, op.amount), number: op.edition }), 'success');
    }
  };

  const recover = async (citizenId?: string, issue?: number) => {
    for (const op of await store.pending(citizenId)) {
      if (issue !== undefined && (op.kind !== 'writer' || op.edition !== issue)) continue;
      try {
        if (op.phase === 'owed') await credit(op);
        else if (op.phase === 'sold' || op.phase === 'release') {
          await store.post(op);
          await refresh();
        } else report(op, 'outcome unknown, reconcile manually before retrying');
      } catch (err) { report(op, err); }
    }
  };
  await recover();

  const sell = async (e: Edition, citizenId: string, account: Operation['account'], reason: string,
    deliver: () => Promise<boolean>, buyer?: SpellBoxPlayer) => {
    const op: Operation = {
      ref: buyer ? 'stand-' + randomUUID() : `owl-${e.number}-${citizenId}`,
      kind: buyer ? 'stand' : 'owl', phase: 'debit', citizen_id: citizenId, account, amount: e.price, edition: e.number, article: 0,
    };
    try {
      if (buyer && (await store.pending(citizenId)).some((r) => r.edition === e.number && (r.kind === 'stand' || r.kind === 'owl'))) return 'blocked';
      await store.begin(op);
      if (e.price) {
        const player = sb.getPlayerByCitizenId(citizenId);
        const memo = op.ref + ' ' + reason;
        let paid = buyer ? still(buyer) && buyer.money.remove(account, e.price, memo)
          : player ? player.money.remove(account, e.price, memo) : await sb.money.addOffline(citizenId, account, -e.price, memo);
        if (paid === false && !buyer && player) {
          op.account = 'purse';
          await store.advance(op, 'fallback');
          paid = still(player) && player.money.remove('purse', e.price, memo);
        }
        if (paid === false) {
          await store.advance(op, 'done');
          return 'short';
        }
        if (paid !== true) throw new Error('Unconfirmed debit');
      }
      await store.advance(op, 'delivery');
      const arrived = await deliver();
      if (arrived === false) {
        await store.advance(op, e.price ? 'owed' : 'done');
        if (e.price) await credit(op);
        return 'blocked';
      }
      if (arrived !== true) throw new Error('Unconfirmed delivery');
      await store.advance(op, 'sold');
      await store.post(op);
      await refresh();
      return 'sold';
    } catch (err) {
      report(op, err);
      return 'blocked';
    }
  };

  const deliver = async (e: Edition) => {
    if (!config.subscriptions) return;
    for (const citizenId of [...subscribers]) {
      const online = sb.getPlayerByCitizenId(citizenId);
      const owl = owlPost();
      if (!owl && !online) continue;
      const text = (key: string, vars?: TranslationVars) => sb.i18n.t(online?.source ?? sb.i18n.default, `prophet.${key}`, vars);
      const result = await sell(e, citizenId, 'gringotts', text('owl.reason', { number: e.number }), async () => {
        if (owl) return (await owl.send({ from: { name: text('masthead') }, to: citizenId, subject: text('owl.subject', { number: e.number }), body: text('owl.body', { headline: e.headline }), items: [{ name: PAPER_ITEM, count: 1, metadata: copyFor(e) }] })).ok;
        return !!online && still(online) && online.items.add(PAPER_ITEM, 1, copyFor(e));
      });
      if (result === 'short') online?.notify(text('owl.unpaid', { number: e.number }), 'error');
      if (result !== 'sold') continue;
      if (online && !owl && still(online)) online.notify(text('owl.arrived', { number: e.number }), 'success');
      sb.emit('prophet:bought', online ?? null, e.number, e.price, null);
    }
  };

  const publish = (p: SpellBoxPlayer | null, order: unknown, byName: string) => desk(async () => {
    const say = (key: string, vars?: TranslationVars): Fail => (p ? no(p, key, vars) : fail(key));
    if (p && !can(p, 'publish')) return say('noPower');
    const wait = cooldownLeft();
    if (wait > 0 && !(p && isMod(p))) return say('press.cooldown', { minutes: Math.ceil(wait / 60) });
    const ids = Array.isArray(order) ? order.map(int) : [];
    if (ids.some((n) => n === null) || new Set(ids).size !== ids.length) return say('press.bad');
    if (ids.length < config.edition.minArticles) return say('press.tooFew', { min: config.edition.minArticles });
    if (ids.length > config.edition.maxArticles) return say('press.tooMany', { max: config.edition.maxArticles });
    const stories: Article[] = [];
    for (const id of ids as number[]) {
      const a = await store.article(id);
      if (!a || a.status !== 'approved') return say('press.changed');
      stories.push(a);
    }
    const edition = await store.publish({ headline: stories[0]!.headline, publishedBy: byName, price: price() }, stories, config.pay);
    await reload();
    await recover(undefined, edition.number);
    const done: ProphetEditionInfo = { ...edition, articles: stories.map((a) => ({ ...info(a), status: 'published' as const, edition: edition.number })) };
    if (config.edition.announce) for (const o of sb.getPlayers()) o.notify(tr(o, 'press.out', { number: edition.number, headline: edition.headline }), 'info');
    adminLog('prophet edition', `No. ${edition.number}`, `"${edition.headline}", ${stories.length} stor${stories.length === 1 ? 'y' : 'ies'}`, byName);
    sb.emit('prophet:published', done);
    later('delivering the paper', desk(() => deliver(edition)));
    return { ok: true as const, edition: done, message: p ? tr(p, 'press.done', { number: edition.number }) : '', state: p ? await newsroomState(p) : null };
  });

  /** Takes a printed story, or a whole edition, out of print (or puts it back). */
  const pull = (number: number, articleId: number | null, reason: string, byName: string, back = false) => desk(async (): Promise<Result> => {
    const e = await store.edition(number);
    if (!e) return fail('edition');
    if (articleId === null) {
      if (e.pulled === !back) return fail('already');
      await store.setPulled(number, !back, back ? '' : reason);
    } else {
      const stories = await store.articlesOf(number);
      const a = stories.find((x) => x.id === articleId);
      if (!a || a.status !== (back ? 'pulled' : 'published')) return fail('already');
      await store.updateArticle(a.id, { status: back ? 'published' : 'pulled', note: back ? '' : reason, reviewedBy: byName });
      const left = stories.filter((x) => (x.id === a.id ? back : x.status === 'published'));
      // The front page is whatever is first among what's left; an edition with nothing left comes off sale.
      if (left[0]) await store.setHeadline(number, left[0].headline);
      if (!left.length) await store.setPulled(number, true, reason);
      else if (back && e.pulled) await store.setPulled(number, false, '');
      if (!back) sb.emit('prophet:pulled', number, a.ref, reason);
      adminLog(back ? 'prophet restore' : 'prophet pull', `No. ${number}`, `${a.ref} "${a.headline}"${reason ? `: ${reason}` : ''}`, byName);
    }
    if (articleId === null) {
      if (!back) sb.emit('prophet:pulled', number, null, reason);
      adminLog(back ? 'prophet restore' : 'prophet pull', `No. ${number}`, reason || 'the whole edition', byName);
    }
    await reload();
    return { ok: true };
  });

  /* ---------------- buying ---------------- */

  const buy = (p: SpellBoxPlayer, i: Record<string, unknown>) => desk(async () => {
    const s = stands.get(String(i.stand ?? ''));
    if (!s || !reachable(p, s)) return no(p, 'stand.far');
    const e = onSale().find((x) => x.number === int(i.edition));
    if (!e) return no(p, 'stand.gone');
    if (held(p).includes(e.number)) return no(p, 'stand.have');
    const account = i.pay === 'gringotts' ? 'gringotts' : 'purse';
    const reason = tr(p, 'buy.reason', { number: e.number });
    const result = await sell(e, p.citizenId, account, reason, async () => still(p) && p.items.add(PAPER_ITEM, 1, copyFor(e)), p);
    if (result === 'short') return no(p, 'buy.short', { price: coinText(p, e.price) });
    if (result !== 'sold') return no(p, 'buy.full');
    sb.emit('prophet:bought', p, e.number, e.price, s.id);
    const fresh = recent.find((x) => x.number === e.number) ?? e;
    return { ok: true as const, message: tr(p, 'buy.done', { number: e.number }), view: await paperView(p, fresh, s) };
  });

  const subscribe = (p: SpellBoxPlayer, i: Record<string, unknown>) => desk(async () => {
    if (!config.subscriptions) return no(p, 'owl.off');
    const on = i.on === true;
    if (on) { await store.subscribe(p.citizenId, fullName(p)); subscribers.add(p.citizenId); } else { await store.unsubscribe(p.citizenId); subscribers.delete(p.citizenId); }
    return { ok: true as const, on, message: tr(p, on ? 'owl.on' : 'owl.stopped', { price: coinText(p, price()) }) };
  });

  /* ---------------- callbacks ---------------- */

  const plain = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const callback = (name: string, fn: (p: SpellBoxPlayer, input: Record<string, unknown>) => unknown, perSecond = 3) =>
    sb.callbacks.register(`sb-prophet:${name}`, (p, input) => fn(p, plain(input)), { perSecond });

  const pushState = (p: SpellBoxPlayer) => p.push('prophet:state', { staff: powersOf(p).length > 0, key: config.newsroom.key });

  callback('hello', (p) => { pushState(p); return { ok: true }; });
  callback('newsroom', async (p) => {
    if (!powersOf(p).length) return no(p, lockedOut(p));
    return { ok: true, state: await newsroomState(p) };
  });
  callback('save', (p, i) => saveStory(p, i), 2);
  callback('story', (p, i) => readStory(p, i), 5);
  callback('discard', (p, i) => discardStory(p, i), 2);
  callback('review', (p, i) => reviewStory(p, i), 3);
  callback('publish', (p, i) => publish(p, i.order, fullName(p)), 1);
  callback('price', (p, i) => desk(async () => {
    if (!can(p, 'manage')) return no(p, 'noPower');
    const n = knuts(i.price);
    if (n === null || n < 0 || n > config.maxPrice) return no(p, 'price.bad', { max: coinText(p, config.maxPrice) });
    await store.savePrice(n);
    state.price = n;
    return { ok: true, message: tr(p, 'price.set', { price: coinText(p, n) }), state: await newsroomState(p) };
  }), 2);
  callback('till', (p, i) => desk(async () => {
    if (!can(p, 'till')) return no(p, 'noPower');
    const n = knuts(i.amount);
    if (n === null || !Number.isSafeInteger(n) || n <= 0 || n > state.till) return no(p, 'till.bad');
    const op: Operation = {
      ref: 'till-' + randomUUID(), kind: 'till', phase: 'credit', citizen_id: p.citizenId,
      amount: n, account: 'gringotts', edition: 0, article: 0,
    };
    try {
      await store.begin(op);
      state.till -= n;
      const paid = still(p) && can(p, 'till') && p.money.add('gringotts', n, op.ref + ' ' + tr(p, 'till.reason'));
      if (paid === false) {
        await store.advance(op, 'release');
        await store.post(op);
        await refresh();
        return no(p, 'till.bad');
      }
      if (paid !== true) throw new Error('Unconfirmed till credit');
      await store.advance(op, 'done');
    } catch (err) {
      report(op, err);
      await refresh();
      return no(p, 'till.bad');
    }
    adminLog('prophet till', fullName(p), op.ref + ' ' + formatCoins(n, 'short'), fullName(p));
    return { ok: true, message: tr(p, 'till.done', { amount: coinText(p, n) }), state: await newsroomState(p) };
  }), 1);
  callback('edition', async (p, i) => {
    if (!powersOf(p).length) return no(p, 'noPower');
    const e = await store.edition(int(i.number) ?? -1);
    if (!e) return no(p, 'stand.gone');
    return { ok: true, edition: e, articles: (await store.articlesOf(e.number)).map((a) => summary(a, p)) };
  }, 4);
  callback('pull', async (p, i) => {
    if (!can(p, 'manage')) return no(p, 'noPower');
    const number = int(i.edition);
    const reason = oneLine(i.reason, 200);
    if (number === null) return no(p, 'stand.gone');
    const r = await pull(number, i.id === undefined || i.id === null ? null : int(i.id), reason, fullName(p), i.back === true);
    if (!r.ok) return no(p, 'pull.already');
    return { ok: true, state: await newsroomState(p) };
  }, 2);
  callback('read', async (p, i) => {
    const s = i.stand ? stands.get(String(i.stand)) : undefined;
    if (s && !reachable(p, s)) return no(p, 'stand.far');
    const n = int(i.edition);
    const e = recent.find((x) => x.number === n) ?? (n === null ? null : await store.edition(n));
    if (!e || (e.pulled && !isMod(p))) return no(p, 'stand.gone');
    // Away from a stand you can only open what you hold (or what the staff read for nothing).
    if (!s && !held(p).includes(e.number) && !readsFree(p)) return no(p, 'stand.far');
    if (s && !onSale().some((x) => x.number === e.number) && !held(p).includes(e.number) && !readsFree(p)) return no(p, 'stand.gone');
    return { ok: true, view: await paperView(p, e, s ?? null) };
  }, 4);
  callback('buy', (p, i) => buy(p, i), 2);
  callback('subscribe', (p, i) => subscribe(p, i), 2);

  /* ---- the Editor-in-Chief's desk: the usual sb-jobs hiring, promoting and firing, for their own staff ---- */
  const staffTarget = (p: SpellBoxPlayer, i: Record<string, unknown>): SpellBoxPlayer | Fail => {
    if (!personnel(p)) return no(p, 'staff.bossOnly');
    return sb.getPlayerByCitizenId(String(i.citizenId ?? '')) ?? no(p, 'staff.notHere');
  };
  callback('promote', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const r = jobsApi()!.setGrade(p, t, Math.round(Number(i.grade)));
    if (!r.ok) return r;
    adminLog('prophet grade', fullName(t), `${t.data.job.name} ${t.data.job.grade}`, fullName(p));
    return { ok: true, state: await newsroomState(p) };
  }, 2);
  callback('dismiss', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const r = jobsApi()!.fire(p, t);
    if (!r.ok) return r;
    adminLog('prophet dismiss', fullName(t), config.job, fullName(p));
    return { ok: true, state: await newsroomState(p) };
  }, 2);
  callback('recruit', (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    if (t.data.job.name === p.data.job.name) return no(p, 'staff.already', { name: t.data.charinfo.firstName });
    // The offer waits on their answer, which can take a while: the editor hears back with a notice.
    void jobsApi()!.hire(p, t).then((r) => {
      if (!still(p)) return;
      if (r.ok) { adminLog('prophet recruit', fullName(t), config.job, fullName(p)); p.notify(tr(p, 'staff.joined', { name: fullName(t) }), 'success'); } else p.notify(r.reason, 'error');
    }).catch((e) => log.error('recruiting', e));
    return { ok: true, message: tr(p, 'staff.offered', { name: fullName(t) }) };
  }, 2);

  sb.on('player:loaded', (p: SpellBoxPlayer) => {
    pushState(p);
    later('recovering Prophet payments', desk(() => recover(p.citizenId)));
  });
  sb.on('player:jobChanged', (p: SpellBoxPlayer) => pushState(p));
  sb.on('player:dutyChanged', (p: SpellBoxPlayer) => pushState(p));

  /* ---------------- the 3rd eye ---------------- */

  let eyeAt: SpellBoxThirdEyeApi | undefined;
  const eyeZone = (eye: SpellBoxThirdEyeApi, s: Stand) => {
    const area = s.spot.area && s.spot.area !== 'Overland' ? { areaId: s.spot.area } : {};
    eye.addSphereZone({ center: { x: s.spot.x, y: s.spot.y, z: s.spot.z }, radius: s.reach, ...area }, [{
      name: 'read', label: 'prophet.eye.read', icon: 'scroll', order: 1, distance: s.reach + SLACK,
      onSelect: async (ctx) => { const p = sb.getPlayer(ctx.player.source); if (p) await openStand(p, s); },
    }], { resource: 'sb-prophet', id: `stand:${s.id}` });
  };
  const hookEye = (): boolean => {
    const eye = options.eye?.();
    if (!eye) { eyeAt = undefined; return false; }
    try {
      // The eye forgets everything when it restarts, so check our stands are still on it.
      const ours = eye.list().filter((r) => r.resource === 'sb-prophet').length;
      if (eye === eyeAt && ours === stands.size) return true;
      eye.removeResource('sb-prophet');
      for (const s of stands.values()) eyeZone(eye, s);
      eyeAt = eye;
      return true;
    } catch (e) {
      log.error('putting the newsstands on the 3rd eye failed', e);
      return false;
    }
  };
  const reEye = (s: Stand | null, removed?: string) => {
    if (!eyeAt) return;
    try {
      if (removed) eyeAt.remove(`stand:${removed}`);
      if (s) eyeZone(eyeAt, s);
    } catch (e) { log.error('updating the 3rd eye failed', e); }
  };
  hookEye();
  sb.every(10_000, () => { hookEye(); });

  /* ---------------- commands ---------------- */

  const nearest = (p: SpellBoxPlayer): Stand | undefined => {
    const at = world?.where(p.source);
    if (!at) return undefined;
    return [...stands.values()].map((s) => ({ s, d: distance(at, s.spot) })).filter((x) => x.d <= x.s.reach + SLACK).sort((a, b) => a.d - b.d)[0]?.s;
  };

  sb.commands.register('prophet', { help: 'prophet.help.prophet' }, async (p) => {
    if (!p) return;
    const s = nearest(p);
    if (s) return openStand(p, s);
    // Nowhere near a stand: open the newest copy in the satchel instead.
    const mine = held(p);
    const e = recent.find((x) => mine.includes(x.number) && !x.pulled) ?? (readsFree(p) ? onSale()[0] : undefined);
    if (e) return showPaper(p, e, null);
    p.notify(tr(p, stands.size ? 'stand.find' : 'stand.none'), 'info');
  });

  sb.commands.register('newsroom', { help: 'prophet.help.newsroom' }, (p) => {
    if (!p) return;
    if (!powersOf(p).length) return p.notify(tr(p, lockedOut(p)), 'error');
    p.push('prophet:newsroom', {});
  });

  const say = (source: number, text: string) => sb.sendChat(source, text);
  const USAGE = '/prophetadmin stand [name] | stands | movestand <id> | removestand <id> | pull <issue> [story ref] [reason] | restore <issue> [story ref] | ban <player> [reason] | unban <player or citizen id> | bans | price <amount> | till';
  sb.commands.register('prophetadmin', { help: 'prophet.cmd.prophetadmin', permission: 'admin.prophet' }, async (p, args, source) => {
    const [sub, ...rest] = args;
    const by = p ? fullName(p) : 'console';
    switch ((sub ?? '').toLowerCase()) {
      case 'stand': {
        const at = p ? world?.where(p.source) : null;
        if (!at) return say(source, 'Stand where the newsstand should be, in game, and run this again.');
        const label = oneLine(rest.join(' '), 64) || 'Daily Prophet newsstand';
        let n = stands.size + 1;
        while (stands.has(`stand_${n}`)) n++;
        const s: Stand = { id: `stand_${n}`, label, spot: { area: at.area || 'Overland', x: at.x, y: at.y, z: at.z }, reach: config.stands.reach };
        await store.saveStand(s, by);
        stands.set(s.id, s);
        reEye(s);
        adminLog('prophet stand', s.id, label, by);
        return say(source, `Newsstand ${s.id} ("${label}") is up here. People read it with the 3rd eye or /prophet.`);
      }
      case 'stands': {
        if (!stands.size) return say(source, 'No newsstands yet. Stand where one should be and use /prophetadmin stand [name].');
        for (const s of stands.values()) say(source, `${s.id}: ${s.label} (${s.spot.area} ${Math.round(s.spot.x)}, ${Math.round(s.spot.y)}, ${Math.round(s.spot.z)})`);
        return;
      }
      case 'movestand': {
        const s = stands.get(rest[0] ?? '');
        const at = p ? world?.where(p.source) : null;
        if (!s || !ID.test(s.id)) return say(source, 'No newsstand by that id. Try /prophetadmin stands.');
        if (!at) return say(source, 'Stand where it should go, in game, and run this again.');
        s.spot = { area: at.area || 'Overland', x: at.x, y: at.y, z: at.z };
        await store.saveStand(s, by);
        reEye(s, s.id);
        return say(source, `Moved ${s.id} here.`);
      }
      case 'removestand': {
        const s = stands.get(rest[0] ?? '');
        if (!s) return say(source, 'No newsstand by that id. Try /prophetadmin stands.');
        await store.removeStand(s.id);
        stands.delete(s.id);
        reEye(null, s.id);
        adminLog('prophet stand removed', s.id, s.label, by);
        return say(source, `Took down ${s.id}.`);
      }
      case 'pull': case 'restore': {
        const back = sub!.toLowerCase() === 'restore';
        const number = int(rest[0]);
        if (number === null) return say(source, `/prophetadmin ${back ? 'restore' : 'pull'} <issue number> [story ref]${back ? '' : ' [reason]'}`);
        const hasRef = /^P-[A-Z0-9]{5}$/i.test(rest[1] ?? '');
        const a = hasRef ? await store.articleByRef(rest[1]!) : null;
        if (hasRef && (!a || a.edition !== number)) return say(source, `Issue No. ${number} has no story ${rest[1]!.toUpperCase()}.`);
        const reason = oneLine(rest.slice(hasRef ? 2 : 1).join(' '), 200);
        const r = await pull(number, a ? a.id : null, reason, by, back);
        if (!r.ok) return say(source, r.reason === 'edition' ? `There is no issue No. ${number}.` : back ? 'That is in print already.' : 'That is out of print already.');
        return say(source, a ? `${back ? 'Put back' : 'Pulled'} "${a.headline}" (${a.ref}) ${back ? 'into' : 'from'} issue No. ${number}.` : `Issue No. ${number} is ${back ? 'back on sale' : 'off sale, and copies of it no longer open'}.`);
      }
      case 'ban': {
        const t = sb.findPlayer(rest[0]);
        if (!t) return say(source, 'Nobody in play by that id. /prophetadmin ban <player> [reason]');
        const ban = await store.ban({ citizenId: t.citizenId, name: fullName(t), reason: oneLine(rest.slice(1).join(' '), 200), by });
        bans.set(t.citizenId, ban);
        pushState(t);
        adminLog('prophet ban', fullName(t), ban.reason, by);
        return say(source, `${fullName(t)} can't write for the paper any more.`);
      }
      case 'unban': {
        const t = sb.findPlayer(rest[0]);
        const id = t?.citizenId ?? [...bans.values()].find((b) => b.citizenId.toLowerCase() === (rest[0] ?? '').toLowerCase())?.citizenId;
        if (!id || !bans.has(id)) return say(source, 'Nobody barred by that id. Try /prophetadmin bans.');
        const was = bans.get(id)!;
        await store.unban(id);
        bans.delete(id);
        if (t) pushState(t);
        adminLog('prophet unban', was.name, '', by);
        return say(source, `${was.name} may write for the paper again.`);
      }
      case 'bans': {
        if (!bans.size) return say(source, 'Nobody is barred from writing.');
        for (const b of bans.values()) say(source, `${b.name} (${b.citizenId}), by ${b.by}${b.reason ? `: ${b.reason}` : ''}`);
        return;
      }
      case 'price': {
        const n = rest.length ? parseCoins(rest.join(' ')) : null;
        if (n === null || n < 0 || n > config.maxPrice) return say(source, `/prophetadmin price <amount up to ${formatCoins(config.maxPrice, 'short')}>, like 5k or 1s. It is ${formatCoins(price(), 'short')} now.`);
        await desk(async () => { await store.savePrice(n); state.price = n; });
        return say(source, `The next edition will cost ${formatCoins(n, 'short')}.`);
      }
      case 'till':
        return say(source, `The paper's till holds ${formatCoins(state.till, 'short')}. ${subscribers.size} reader${subscribers.size === 1 ? '' : 's'} take it by owl.`);
      default:
        return say(source, USAGE);
    }
  });

  onMenu(sb, (menu) => {
    menu.registerEntry({ id: 'prophet:newsroom', section: 'work', order: 55, glyph: 'note', label: 'prophet.menu.newsroom', description: 'prophet.menu.newsroom.about', command: 'newsroom', visible: (p) => powersOf(p).length > 0 });
    menu.registerEntry({ id: 'prophet:paper', section: 'you', order: 40, glyph: 'scroll', label: 'prophet.menu.paper', description: 'prophet.menu.paper.about', command: 'prophet', visible: (p) => held(p).length > 0 || readsFree(p) });
  });

  /* ---------------- for other resources ---------------- */

  const api: SpellBoxProphetApi = {
    latest: async () => { const e = onSale()[0]; return e ? editionInfo(e) : null; },
    edition: async (number) => { const e = await store.edition(Math.round(Number(number))); return e ? editionInfo(e) : null; },
    editions: async (limit = 20) => (await store.editions(Math.max(1, Math.min(100, Math.round(Number(limit)) || 20)))).map((e) => ({ ...e })),
    file: (story) => desk(async () => {
      const headline = oneLine(story?.headline, config.article.headline);
      if (headline.length < 4) return fail('A story needs a headline.');
      const body = cleanBody(fromPlainText(String(story?.body ?? '')), { chars: config.article.maxChars, blocks: 80 });
      if (!body.ok || !body.body.length) return fail(`A story needs some text, up to ${config.article.maxChars} letters.`);
      const pictures = cleanPictures((story.pictures ?? []).map((x) => ({ url: x?.url, caption: x?.caption ?? '' })), { enabled: config.pictures.enabled, hosts: config.pictures.hosts, max: config.pictures.max, caption: 120 });
      if (!pictures.ok) return fail(`The pictures on that story can't be used (${pictures.reason}).`);
      const section = (SECTIONS as readonly string[]).includes(String(story.section)) ? story.section as Section : 'news';
      const a = await store.createArticle({
        headline, strap: oneLine(story.strap, config.article.strap), section, body: body.body as Block[], pictures: pictures.pictures as Picture[],
        authorId: '', byline: oneLine(story.byline, 80) || 'Daily Prophet staff', status: 'submitted',
      });
      sb.emit('prophet:submitted', info(a));
      for (const o of reviewers()) o.notify(tr(o, 'desk.new', { headline: a.headline, name: a.byline }), 'info');
      return { ok: true as const, ref: a.ref };
    }),
    open: async (player, edition) => {
      const p = sb.getPlayer(player?.source);
      const e = edition === undefined ? onSale()[0] : await store.edition(Math.round(Number(edition)));
      if (!p) return fail('That player is not in play.');
      if (!e || e.pulled) return fail('There is no such edition on sale.');
      await showPaper(p, e, null, true);
      return { ok: true };
    },
    give: async (player, edition) => {
      const p = sb.getPlayer(player?.source);
      const e = edition === undefined ? onSale()[0] : await store.edition(Math.round(Number(edition)));
      if (!p) return fail('That player is not in play.');
      if (!e || e.pulled) return fail('There is no such edition on sale.');
      return p.items.add(PAPER_ITEM, 1, copyFor(e)) ? { ok: true } : fail('Their satchel is full.');
    },
    isStaff: (player) => { const p = sb.getPlayer(player?.source); return !!p && onStaff(p); },
    powers: (player) => { const p = sb.getPlayer(player?.source); return p ? powersOf(p) : []; },
    stands: () => [...stands.values()].map((s) => ({ id: s.id, label: s.label, area: s.spot.area, x: s.spot.x, y: s.spot.y, z: s.spot.z, reach: s.reach })),
    price: () => price(),
  };

  return {
    api, config, hookEye,
    flush: async () => { await chain; await Promise.all([...background]); await chain; },
  };
}
