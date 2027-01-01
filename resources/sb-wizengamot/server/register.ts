import {
  formatCoins, getAdmin, getAuror, getBillboards, getJobs, getOwlPost, getThirdEye, onMenu,
  type AurorCase, type AurorPower, type BillboardContent, type CourtCase, type CourtPower, type CourtSession, type CourtStage, type EyeOption,
  type Result, type SpellBoxAurorApi, type SpellBoxPlayer, type SpellBoxServerApi, type SpellBoxWizengamotApi, type TranslationVars,
} from '@spellbox/sdk';
import { loadConfig } from '@spellbox/sdk/config';
import { BENCH_POWERS, courtSchema, DEFAULTS, JOBS, POINTS, STAGES, type CourtConfig, type Point } from './config.js';
import { CourtStore, newRef, type CourtPlace } from './store.js';
import { locales } from '../locales/index.js';

export interface Spot { x: number; y: number; z: number }

/** The game, as sb-wizengamot needs it. main.ts fills this in from ArcaneMP; tests bring their own. */
export interface CourtWorld {
  position(source: number): Spot | null;
  area(source: number): string | null;
  /** Keeps them within `radius` cm of `at` (the chains of the chair). */
  hold(source: number, owner: string, at: Spot, radius: number): boolean;
  release(source: number, owner: string): void;
  teleport(source: number, at: Spot): void;
}

export interface CourtOptions {
  resourceDir?: string;
  config?: unknown;
  world?: CourtWorld;
  clock?: () => number;
  /** sb-auror's export. Tests hand it over; in game it's looked up each time, so a restart of sb-auror is picked up. */
  auror?: () => SpellBoxAurorApi | undefined;
}

export interface Court {
  api: SpellBoxWizengamotApi;
  config: CourtConfig;
  store: CourtStore;
  /** One pass of the courtroom clock: who's in court, and whether the bench is still there. Runs every 5 seconds by itself. */
  tick(): Promise<void>;
  paintBoards(): Promise<void>;
  /** Adds the court's options to the 3rd eye (again, after sb-3rdeye restarts). */
  attachEye(): boolean;
  /** Adds the court's own charges to sb-auror (again, after sb-auror restarts). */
  addCharges(): void;
  /** Adjourns every hearing (the resource is stopping). */
  stop(): Promise<void>;
}

type Fail = { ok: false; reason: string };
const OK: Result = { ok: true };
const fail = (reason: string): Fail => ({ ok: false, reason });
const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
const dist = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const CHAINS = 'sb-wizengamot';
const COURT = 'the Wizengamot';
const DEFAULT_ROOM = 'ten';

const NO_WORLD: CourtWorld = { position: () => null, area: () => null, hold: () => false, release: () => {}, teleport: () => {} };

interface Session {
  room: string;
  roomLabel: string;
  centre: Spot | null;
  caseRef: string;
  accusedId: string;
  judgeId: string;
  judgeName: string;
  stage: CourtStage;
  startedAt: number;
  absent: boolean;
  chained: boolean;
  /** Who has the hearing on their HUD right now. */
  present: Set<string>;
  objection: { by: string; side: 'prosecution' | 'defence'; grounds: string } | null;
  vote: { convict: number; clear: number; result: 'convict' | 'clear' } | null;
  voting: boolean;
  contempt: Map<string, number>;
  lastOrder: number;
}

/**
 * sb-wizengamot: trials. Officers send their arrests up (or the convicted appeal), the court lists
 * the case, both sides put their exhibits in, and a hearing in the courtroom ends in a verdict
 * that sb-auror carries out. Cases, exhibits and the court record are kept in the database.
 */
export async function register(sb: SpellBoxServerApi, options: CourtOptions = {}): Promise<Court> {
  const log = sb.logger('sb-wizengamot');
  const clock = options.clock ?? Date.now;
  const world = options.world ?? NO_WORLD;
  const auror = options.auror ?? getAuror;
  const config: CourtConfig = options.config !== undefined || !options.resourceDir
    ? (() => { const r = courtSchema.safeParse(options.config ?? DEFAULTS); if (!r.success) throw new Error(`${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`); return r.data; })()
    : loadConfig(options.resourceDir, 'court', courtSchema, DEFAULTS, (m) => log.info(m));

  sb.i18n.register('sb-wizengamot', locales);

  // The two workplaces, unless the owner already has them (or their own) in jobs.json.
  if (config.addJobs) {
    for (const [name, job] of Object.entries(JOBS)) {
      const wanted = name === 'wizengamot' ? config.court.job : config.defence.job;
      if (wanted !== name || sb.jobs.get(name)) continue;
      if (sb.jobs.define(name, job)) {
        sb.i18n.registerLabels({ [`core.job.${name}`]: job.label, ...Object.fromEntries(Object.entries(job.grades).map(([g, d]) => [`core.job.${name}.${g}`, d.label])) });
        log.info(`added the ${name} job (it isn't in sb-core's config/jobs.json; add it there to change the ranks or the pay)`);
      }
    }
  }
  for (const job of [config.court.job, config.defence.job]) if (!sb.jobs.get(job)) log.warn(`there's no "${job}" job in sb-core's jobs.json, so nobody can hold that post`);

  /** Charges only a court hands out. sb-auror forgets them when it restarts, so they're added again then. */
  const OWN_CHARGES: Record<string, { label: string; fine: number; minutes: number }> = {
    contempt: { label: 'Contempt of the Wizengamot', fine: config.contempt.fine, minutes: 5 },
    perjury: { label: 'Lying to the Wizengamot', fine: 493 * 80, minutes: 10 },
    failure_to_appear: { label: 'Failing to answer a summons', fine: 493 * 40, minutes: 5 },
  };
  const addCharges = () => {
    const a = auror();
    if (!a) return;
    for (const [id, c] of Object.entries(OWN_CHARGES)) { try { a.addCharge(id, c); } catch (e) { log.warn(`couldn't add the ${id} charge: ${(e as Error).message}`); } }
  };
  addCharges();

  await CourtStore.migrate(sb);
  const store = new CourtStore(sb, clock);
  for (const row of await store.reviews()) log.error(`Court reconciliation required: ${row.ref}`, row);
  const reset = await store.resetSessions();
  if (reset) log.info(`${reset} hearing(s) were cut short by a restart: back on the list`);
  let places: CourtPlace[] = await store.places();

  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`court.${key}`, vars);
  const coins = (p: SpellBoxPlayer | string, n: number) => formatCoins(n, 'long', typeof p === 'string' ? p : p.language());
  const clean = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  const staffLog = (action: string, target: string | null, detail: string, by: string) => { try { getAdmin()?.log(action, target, detail, by); } catch { /* sb-admin is optional */ } };
  const later = (fn: () => void, ms: number) => { const t = setTimeout(fn, ms) as unknown as { unref?: () => void }; t.unref?.(); };
  const online = (citizenId: string | null | undefined) => (citizenId ? sb.getPlayerByCitizenId(citizenId) : undefined);
  const chargeList = () => { try { return auror()?.charges() ?? []; } catch { return []; } };
  const chargeName = (target: number | string, id: string) => sb.i18n.label(target, `auror.charge.${id}`, chargeList().find((c) => c.id === id)?.label ?? id);
  const jobLabel = (p: SpellBoxPlayer, who: SpellBoxPlayer = p) => sb.i18n.label(p.source, `core.job.${who.data.job.name}`, who.data.job.label);
  const gradeLabel = (p: SpellBoxPlayer, who: SpellBoxPlayer = p) => sb.i18n.label(p.source, `core.job.${who.data.job.name}.${who.data.job.grade}`, who.data.job.gradeLabel);
  /** The name that goes on sb-auror's files: "the Wizengamot (Chief Warlock Ada Pennyfeather)". */
  const signed = (judge: SpellBoxPlayer) => `${COURT} (${judge.data.job.gradeLabel} ${fullName(judge)})`.slice(0, 80);

  /* ================================================================== who can do what */

  const working = (p: SpellBoxPlayer) => !config.dutyRequired || p.data.job.onDuty;
  const onBench = (p: SpellBoxPlayer) => p.data.job.name === config.court.job;
  const atBar = (p: SpellBoxPlayer) => p.data.job.name === config.defence.job;
  const powersOf = (p: SpellBoxPlayer): CourtPower[] => {
    const out: CourtPower[] = [];
    const job = p.data.job;
    if (onBench(p) && working(p)) for (const x of BENCH_POWERS) if (job.grade >= config.court.powers[x]) out.push(x);
    if (atBar(p) && working(p) && job.grade >= config.defence.grade) out.push('defend');
    try { if (auror()?.can(p, config.referral.aurorPower as AurorPower)) out.push('refer'); } catch { /* sb-auror is restarting */ }
    return out;
  };
  const can = (p: SpellBoxPlayer, power: CourtPower) => powersOf(p).includes(power);
  const noPower = (p: SpellBoxPlayer) => tr(p, (onBench(p) || atBar(p)) && !working(p) ? 'offDuty' : 'noPower');
  /** Members vote: everyone on the bench's job from the prosecuting grade up, on duty. */
  const isMember = (p: SpellBoxPlayer) => onBench(p) && working(p) && p.data.job.grade >= config.court.powers.prosecute;
  const courtStaff = () => sb.getPlayers().filter((p) => (onBench(p) || atBar(p)) && working(p));

  /* ================================================================== courtrooms */

  const rooms = () => {
    const out = new Map<string, { name: string; label: string; points: Partial<Record<Point, CourtPlace>> }>();
    for (const p of places) {
      const r = out.get(p.room) ?? { name: p.room, label: p.room, points: {} };
      r.points[p.point] = p;
      out.set(p.room, r);
    }
    for (const r of out.values()) r.label = r.points.bench?.label || [...Object.values(r.points)][0]?.label || r.name;
    if (!out.size) out.set(DEFAULT_ROOM, { name: DEFAULT_ROOM, label: config.room.label, points: {} });
    return out;
  };
  const roomOf = (name: string | null | undefined) => rooms().get(String(name ?? '')) ?? [...rooms().values()][0]!;

  const sessions = new Map<string, Session>();
  const reserved = new Map<string, Set<string>>();
  const sessionOf = (caseRef: string) => [...sessions.values()].find((s) => s.caseRef === caseRef);
  const benchOf = (p: SpellBoxPlayer) => [...sessions.values()].find((s) => s.judgeId === p.citizenId);
  const inRoom = (s: Session, p: SpellBoxPlayer) => {
    const at = world.position(p.source);
    return !s.centre || (!!at && dist(at, s.centre) <= config.room.radius);
  };
  const inCourt = (s: Session) => sb.getPlayers().filter((p) => inRoom(s, p));
  const announce = (s: Session, key: string, vars: (p: SpellBoxPlayer) => TranslationVars | undefined = () => undefined, kind: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    for (const p of inCourt(s)) p.notify(tr(p, key, vars(p)), kind);
  };
  const view = (s: Session): CourtSession => ({
    room: s.room, roomLabel: s.roomLabel, caseRef: s.caseRef, judge: { citizenId: s.judgeId, name: s.judgeName }, stage: s.stage,
    startedAt: new Date(s.startedAt).toISOString(), absent: s.absent, chained: s.chained,
  });

  const track = (p: SpellBoxPlayer, s: Session | null) => {
    p.ui.track('court', s ? { title: s.roomLabel, detail: `${s.caseRef} · ${tr(p, `stage.${s.stage}`)}`, icon: 'gavel' } : null);
  };
  const retrack = (s: Session) => { for (const cid of s.present) { const p = online(cid); if (p) track(p, s); } };

  const unchain = (s: Session) => {
    if (!s.chained) return;
    s.chained = false;
    const a = online(s.accusedId);
    if (a) world.release(a.source, CHAINS);
  };

  const endSession = (s: Session) => {
    if (sessions.get(s.room) !== s) return;
    sessions.delete(s.room);
    reserved.delete(s.room);
    unchain(s);
    for (const cid of s.present) { const p = online(cid); if (p) track(p, null); }
    s.present.clear();
  };

  /* ================================================================== telling people */

  const letter = (citizenId: string, subject: string, body: string) => {
    try { void getOwlPost()?.send({ from: { name: 'Wizengamot Administration Services' }, to: citizenId, subject, body })?.catch(() => { /* no owl today */ }); } catch { /* sb-owlpost is optional */ }
  };
  /** Tells someone now if they're in town, and by owl if they aren't. `key` has a `.owl` twin with the letter. */
  const tell = (citizenId: string, key: string, vars: TranslationVars, kind: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    const p = online(citizenId);
    if (p) return p.notify(tr(p, key, vars), kind);
    const lang = sb.i18n.default;
    letter(citizenId, sb.i18n.t(lang, 'court.owl.subject', vars), sb.i18n.t(lang, `court.${key}`, vars));
  };
  const parties = (c: CourtCase) => [...new Set([c.citizenId, c.prosecutor?.citizenId, c.defender?.citizenId].filter(Boolean) as string[])];

  /* ================================================================== the boards */

  let painting: Promise<void> | null = null;
  let paintAgain = false;
  async function paintBoards(): Promise<void> {
    if (!config.billboards.enabled) return;
    if (painting) { paintAgain = true; return painting; }
    painting = (async () => {
      await null;
      try {
        do {
          paintAgain = false;
          const boards = getBillboards();
          if (!boards) return;
          const match = config.billboards.match.toLowerCase();
          const mine = boards.list().filter((b) => b.label.toLowerCase().includes(match));
          if (!mine.length) return;
          const lang = sb.i18n.default;
          const open = (await store.open(6)).slice(0, 5);
          const body = open.length
            ? open.map((c) => `${c.ref} · ${c.accused} · ${sb.i18n.t(lang, c.status === 'session' ? 'court.board.sitting' : c.hearingAt ? 'court.board.listed' : 'court.board.waiting')}`).join('\n')
            : sb.i18n.t(lang, 'court.board.empty');
          const content: BillboardContent = { kind: 'template', template: 'notice', fields: { title: sb.i18n.t(lang, 'court.board.title'), body, footer: roomOf(null).label } };
          for (const b of mine) {
            if (JSON.stringify(b.content) === JSON.stringify({ ...b.content, ...content })) continue;
            const r = await boards.update(b.id, { content });
            if (!r.ok) log.warn(`couldn't put the court list on board ${b.id}: ${r.reason}`);
          }
        } while (paintAgain);
      } catch (e) {
        log.error('court list boards', e);
      } finally {
        painting = null;
      }
    })();
    return painting;
  }
  sb.on('billboards:placed', (b: { label?: string }, by: number) => {
    if (by && String(b?.label ?? '').toLowerCase().includes(config.billboards.match.toLowerCase())) void paintBoards();
  });

  /* ================================================================== filing */

  const lookup = async (citizenId: string): Promise<{ citizenId: string; name: string; player?: SpellBoxPlayer } | undefined> => {
    const p = sb.getPlayerByCitizenId(citizenId);
    if (p) return { citizenId, name: fullName(p), player: p };
    const c = citizenId ? await sb.characters.lookup(citizenId) : undefined;
    return c ? { citizenId, name: c.name } : undefined;
  };

  const room = async (who: string, by: SpellBoxPlayer | undefined): Promise<Fail | null> => {
    const open = await store.open(config.docket.maxOpen + 1);
    if (open.length >= config.docket.maxOpen) return fail(by ? tr(by, 'file.full') : 'The court list is full.');
    if (open.filter((c) => c.citizenId === who).length >= config.docket.perAccused) return fail(by ? tr(by, 'file.tooMany') : 'They already have too many cases waiting.');
    return null;
  };

  const filed = (c: CourtCase) => {
    tell(c.citizenId, c.kind === 'appeal' ? 'appeal.lodgedYou' : 'file.you', { ref: c.ref, by: c.filedBy }, c.kind === 'appeal' ? 'success' : 'warning');
    for (const o of courtStaff()) if (o.citizenId !== c.filedByCitizenId && o.citizenId !== c.citizenId) o.notify(tr(o, c.kind === 'appeal' ? 'appeal.new' : 'file.new', { ref: c.ref, name: c.accused }));
    sb.emit('wizengamot:filed', c);
    void paintBoards();
  };

  async function file(input: { citizenId: string; charges: string[]; summary?: string; by?: SpellBoxPlayer; as?: string }) {
    const by = input.by;
    if (by && !can(by, 'refer') && !can(by, 'prosecute')) return fail(noPower(by));
    if (!auror()) return fail(by ? tr(by, 'noAuror') : 'sb-auror is not running.');
    const who = await lookup(String(input.citizenId ?? ''));
    if (!who) return fail(by ? tr(by, 'nobody') : 'No such character.');
    if (by && who.citizenId === by.citizenId) return fail(tr(by, 'notYourself'));
    const known = new Set(chargeList().map((c) => c.id));
    const ids = Array.isArray(input.charges) ? [...new Set(input.charges.map(String))].slice(0, 30) : [];
    if (!ids.length) return fail(by ? tr(by, 'file.noCharges') : 'Pick at least one charge.');
    const bad = ids.find((id) => !known.has(id));
    if (bad) return fail(by ? tr(by, 'file.badCharge', { charge: bad }) : `Unknown charge ${bad}.`);
    const full = await room(who.citizenId, by);
    if (full) return full;
    const name = by ? fullName(by) : clean(input.as, 80) || 'the Ministry';
    let c = await store.addCase({ kind: 'trial', citizenId: who.citizenId, accused: who.name, charges: ids, summary: clean(input.summary, 1000), filedBy: name, filedByCitizenId: by?.citizenId ?? null, sourceCaseRef: null });
    await store.write(c.ref, name, 'filed');
    // An Interrogator who files a case prosecutes it.
    if (by && can(by, 'prosecute')) c = (await store.patch(c.ref, { prosecutor: { citizenId: by.citizenId, name } })) ?? c;
    by?.notify(tr(by, 'file.done', { ref: c.ref, name: c.accused }), 'success');
    staffLog('court case', c.accused, c.ref, name);
    filed(c);
    return { ok: true as const, case: c };
  }

  async function appeal(input: { caseRef: string; grounds: string; citizenId?: string; by?: SpellBoxPlayer }) {
    const by = input.by;
    const a = auror();
    if (!config.appeals.enabled) return fail(by ? tr(by, 'appeal.off') : 'Appeals are switched off.');
    if (!a) return fail(by ? tr(by, 'noAuror') : 'sb-auror is not running.');
    // The convicted appeal for themselves. An advocate (or a resource) says whose case it is.
    const forWhom = by && !can(by, 'defend') ? by.citizenId : String(input.citizenId ?? by?.citizenId ?? '');
    const who = await lookup(forWhom);
    if (!who) return fail(by ? tr(by, 'nobody') : 'No such character.');
    const ref = clean(input.caseRef, 16).toUpperCase();
    const source = (await a.record(who.citizenId)).cases.find((x) => x.ref === ref);
    if (!source) return fail(by ? tr(by, 'appeal.noCase', { ref }) : 'No such case on their record.');
    if (source.pardonedAt) return fail(by ? tr(by, 'appeal.pardoned') : 'That case was already pardoned.');
    if (clock() - Date.parse(source.createdAt) > config.appeals.days * 86_400_000) return fail(by ? tr(by, 'appeal.tooLate', { days: config.appeals.days }) : 'Too late to appeal.');
    if (await store.appealOf(source.ref)) return fail(by ? tr(by, 'appeal.already') : 'Already appealed.');
    const grounds = clean(input.grounds, 1000);
    if (by && grounds.length < 10) return fail(tr(by, 'appeal.needsGrounds'));
    const full = await room(who.citizenId, by);
    if (full) return full;
    const name = by ? fullName(by) : who.name;
    const amount = config.appeals.fee;
    const account = by && by.money.get('purse') >= amount ? 'purse' : 'gringotts';
    const fee = by && amount > 0 ? { payer: by.citizenId, account, amount } : undefined;
    const caseRef = newRef('T');
    let c: CourtCase;
    try {
      // Insert first. A rejected reservation never needs a compensating credit.
      c = await store.addCase({ kind: 'appeal', citizenId: who.citizenId, accused: who.name, charges: source.charges, summary: grounds, filedBy: name, filedByCitizenId: by?.citizenId ?? null, sourceCaseRef: ref }, caseRef, fee);
      if (by && fee) {
        if (!by.money.remove(account, amount, tr(by, 'appeal.ledger') + ' ' + caseRef)) {
          await store.cancelFee(caseRef);
          return fail(tr(by, 'appeal.noFee', { fee: coins(by, amount) }));
        }
        await store.transition(caseRef, 'pending', 'filed', { paid: true });
      }
    } catch (e) {
      log.error(`Appeal reservation or payment: ${caseRef} against ${ref}`, e);
      if (await store.appealOf(ref)) return fail(by ? tr(by, 'appeal.already') : 'Already appealed.');
      return fail(`Appeal unavailable (${caseRef})`);
    }
    await store.write(c.ref, name, 'appealed', '', { ref }).catch((e) => log.error(`Appeal record ${caseRef}`, e));
    if (by && by.citizenId !== who.citizenId) c = (await store.patch(c.ref, { defender: { citizenId: by.citizenId, name } })) ?? c;
    by?.notify(tr(by, 'appeal.done', { ref: c.ref }), 'success');
    staffLog('court appeal', c.accused, `${c.ref} against ${source.ref}`, name);
    filed(c);
    return { ok: true as const, case: c };
  }

  /* ================================================================== closing a case */

  const payAid = async (c: CourtCase) => {
    const d = c.defender;
    if (!d || config.defence.legalAid <= 0 || !['guilty', 'not_guilty', 'upheld', 'overturned'].includes(c.verdict ?? '')) return;
    const p = online(d.citizenId);
    const reason = p ? tr(p, 'aid.ledger', { ref: c.ref }) : sb.i18n.t(sb.i18n.default, 'court.aid.ledger', { ref: c.ref });
    const ok = p ? p.money.add('gringotts', config.defence.legalAid, reason) : await sb.money.addOffline(d.citizenId, 'gringotts', config.defence.legalAid, reason);
    if (!ok) throw new Error('Legal aid rejected: ' + c.ref);
    if (ok && p) p.notify(tr(p, 'aid.paid', { amount: coins(p, config.defence.legalAid), ref: c.ref }), 'success');
  };

  /** Closes a case for good, whatever way it ended, and sees everyone told. */
  const finish = async (c: CourtCase, verdict: NonNullable<CourtCase['verdict']>, by: string, extra: { convicted?: string[]; sentence?: CourtCase['sentence']; aurorCaseRef?: string | null; judgment?: string } = {}, reservedDecision = false): Promise<CourtCase | undefined> => {
    const done = await store.patch(c.ref, { status: 'closed', stage: null, verdict, closedAt: store.now(), judge: sessionOf(c.ref)?.judgeName ?? c.judge, ...extra }, reservedDecision ? 'review' : c.status);
    if (!done) return undefined;
    const s = sessionOf(c.ref);
    await store.write(c.ref, by, `verdict.${verdict}`, extra.judgment ?? '', { count: extra.convicted?.length ?? 0 }).catch((e) => log.error(`Verdict record ${c.ref}`, e));
    if (s) {
      endSession(s);
      announce(s, `closed.${verdict}`, () => ({ ref: c.ref, name: c.accused }), verdict === 'guilty' || verdict === 'upheld' ? 'error' : 'success');
    }
    for (const cid of parties(done)) if (!s || !online(cid)) tell(cid, `closed.${verdict}`, { ref: c.ref, name: c.accused });
    if (!reservedDecision) await payAid(done).catch((e) => log.error(`Legal aid ${c.ref}`, e));
    staffLog('court verdict', c.accused, `${c.ref} ${verdict}`, by);
    sb.emit('wizengamot:closed', done);
    void paintBoards();
    return done;
  };

  async function dismiss(ref: string, reason: string, by?: SpellBoxPlayer): Promise<Result> {
    const c = await store.caseByRef(ref);
    if (!c || c.status === 'closed') return fail(by ? tr(by, 'case.none') : 'No open case with that reference.');
    if (by) {
      if (!can(by, 'preside')) return fail(noPower(by));
      const s = sessionOf(c.ref);
      if (s && s.judgeId !== by.citizenId && !can(by, 'overturn')) return fail(tr(by, 'session.notYours'));
      if (clean(reason, 300).length < 4) return fail(tr(by, 'dismiss.needsReason'));
    }
    const done = await finish(c, 'dismissed', by ? fullName(by) : COURT, { judgment: clean(reason, 1000) });
    return done ? OK : fail(by ? tr(by, 'case.none') : 'No open case with that reference.');
  }

  /* ================================================================== the hearing */

  const askPlea = async (s: Session, c: CourtCase) => {
    const enter = async (plea: 'guilty' | 'not_guilty', how: 'said' | 'mute') => {
      if (sessionOf(c.ref) !== s) return;
      const now = await store.patch(c.ref, { plea }, 'session');
      if (!now) return;
      await store.write(c.ref, c.accused, `plea.${plea}`, '', { how });
      announce(s, how === 'mute' ? 'plea.mute' : `plea.${plea}`, () => ({ name: c.accused }));
      sb.emit('wizengamot:plea', now, plea);
    };
    const a = online(c.citizenId);
    if (!a || s.absent) return enter('not_guilty', 'mute');
    const lang = a.source;
    const pick = await a.ui.menu(tr(a, 'plea.title', { ref: c.ref }), [
      { label: tr(a, 'plea.optNotGuilty'), value: 'not_guilty' },
      { label: tr(a, 'plea.optGuilty'), description: tr(a, 'plea.optGuiltyHint'), value: 'guilty' },
    ], c.charges.map((id) => chargeName(lang, id)).join(' · '));
    return enter(pick === 'guilty' ? 'guilty' : 'not_guilty', pick ? 'said' : 'mute');
  };

  const setStage = async (s: Session, stage: CourtStage, by: string) => {
    s.stage = stage;
    const c = await store.patch(s.caseRef, { stage }, 'session');
    if (!c) return;
    await store.write(s.caseRef, by, 'stage', '', { stage });
    announce(s, `stage.announce.${stage}`, () => ({ ref: s.caseRef }));
    retrack(s);
    sb.emit('wizengamot:stage', c, stage);
    if (stage === 'plea' && !c.plea) void askPlea(s, c).catch((e) => log.error('taking the plea', e));
  };

  /** The members in court, not counting whoever is prosecuting this case. */
  const membersIn = (s: Session, c: CourtCase) => inCourt(s).filter((p) => isMember(p) && p.citizenId !== c.prosecutor?.citizenId && p.citizenId !== c.citizenId);
  const voteNeeded = (s: Session, c: CourtCase) => {
    const n = membersIn(s, c).length;
    return config.verdict.mode === 'vote' ? n >= 2 : config.verdict.mode === 'auto' ? n >= config.verdict.quorum : false;
  };

  async function adjourn(s: Session, by: string, why: 'bench' | 'left' | 'stopping') {
    const c = await store.patch(s.caseRef, { status: 'filed', stage: null }, 'session');
    if (!c) return;
    await store.write(s.caseRef, by, 'adjourned', '', { why }).catch((e) => log.error(`Adjournment record ${s.caseRef}`, e));
    announce(s, why === 'left' ? 'session.adjournedLeft' : 'session.adjourned', () => ({ ref: s.caseRef }), 'warning');
    endSession(s);
    if (c) sb.emit('wizengamot:session', c, 'adjourned');
    void paintBoards();
  }

  async function tick() {
    for (const s of [...sessions.values()]) {
      const judge = online(s.judgeId);
      if (!judge || !can(judge, 'preside')) { await adjourn(s, s.judgeName, 'left'); continue; }
      const here = new Set(inCourt(s).map((p) => p.citizenId));
      for (const cid of here) if (!s.present.has(cid)) { s.present.add(cid); track(online(cid)!, s); }
      for (const cid of [...s.present]) if (!here.has(cid)) { s.present.delete(cid); const p = online(cid); if (p) track(p, null); }
    }
  }
  sb.every(5000, () => { tick().catch((e) => log.error('courtroom clock', e)); });

  sb.on('player:unloaded', (citizenId: string) => {
    for (const s of sessions.values()) {
      s.present.delete(citizenId);
      if (s.accusedId === citizenId) { s.chained = false; s.absent = true; }
      if (s.judgeId === citizenId) void adjourn(s, s.judgeName, 'left').catch((e) => log.error('adjourning', e));
    }
  });
  const refresh = (p: SpellBoxPlayer) => p.push('sb-wizengamot:me', { staff: onBench(p) || atBar(p), key: config.key });
  sb.on('player:loaded', (p: SpellBoxPlayer) => refresh(p));
  sb.on('player:jobChanged', (p: SpellBoxPlayer) => refresh(p));

  /* ================================================================== the 3rd eye */

  const say = (p: SpellBoxPlayer, r: { ok: boolean; reason?: string }) => { if (!r.ok && r.reason) p.notify(r.reason, 'error'); };

  async function contempt(judge: SpellBoxPlayer, target: SpellBoxPlayer | undefined): Promise<Result> {
    const s = benchOf(judge);
    if (!s || !can(judge, 'preside')) return fail(tr(judge, 'session.notYours'));
    if (!target || !inRoom(s, target)) return fail(tr(judge, 'notInCourt'));
    if (target.citizenId === judge.citizenId) return fail(tr(judge, 'notYourself'));
    if ((s.contempt.get(target.citizenId) ?? 0) > clock()) return fail(tr(judge, 'contempt.tooSoon', { name: fullName(target) }));
    const r = await auror()?.charge({ citizenId: target.citizenId, charges: ['contempt'], outcome: 'fine', fine: config.contempt.fine, notes: `Wizengamot ${s.caseRef}`, as: signed(judge) });
    if (!r?.ok) return fail(r?.reason ?? tr(judge, 'noAuror'));
    s.contempt.set(target.citizenId, clock() + config.contempt.cooldown * 1000);
    await store.write(s.caseRef, fullName(judge), 'contempt', '', { name: fullName(target) });
    announce(s, 'contempt.done', (p) => ({ name: fullName(target), fine: coins(p, config.contempt.fine) }), 'warning');
    return OK;
  }

  async function remove(judge: SpellBoxPlayer, target: SpellBoxPlayer | undefined): Promise<Result> {
    const s = benchOf(judge);
    if (!s || !can(judge, 'preside')) return fail(tr(judge, 'session.notYours'));
    if (!target || !inRoom(s, target)) return fail(tr(judge, 'notInCourt'));
    if (target.citizenId === judge.citizenId) return fail(tr(judge, 'notYourself'));
    if (target.citizenId === s.accusedId) return fail(tr(judge, 'remove.accused'));
    const exit = roomOf(s.room).points.exit;
    if (!exit) return fail(tr(judge, 'remove.noExit'));
    world.teleport(target.source, exit.position);
    target.notify(tr(target, 'remove.you'), 'error');
    await store.write(s.caseRef, fullName(judge), 'removed', '', { name: fullName(target) });
    announce(s, 'remove.done', () => ({ name: fullName(target) }));
    return OK;
  }

  const eyeOptions: EyeOption[] = [
    { name: 'refer', label: 'court.eye.refer', icon: 'gavel', order: 37, group: 'court.eye.group',
      canInteract: ({ player, target }) => !!target && (can(player, 'refer') || can(player, 'prosecute')),
      onSelect: ({ player, target }) => { if (target) player.push('sb-wizengamot:open', { tab: 'file', citizenId: target.citizenId, name: fullName(target) }); } },
    { name: 'contempt', label: 'court.eye.contempt', icon: 'alert', order: 38, group: 'court.eye.group', distance: config.room.radius,
      canInteract: ({ player, target }) => { const s = benchOf(player); return !!s && !!target && inRoom(s, target); },
      onSelect: async ({ player, target }) => { say(player, await contempt(player, target ?? undefined)); } },
    { name: 'remove', label: 'court.eye.remove', icon: 'door', order: 39, group: 'court.eye.group', distance: config.room.radius,
      canInteract: ({ player, target }) => { const s = benchOf(player); return !!s && !!target && target.citizenId !== s.accusedId && inRoom(s, target); },
      onSelect: async ({ player, target }) => { say(player, await remove(player, target ?? undefined)); } },
  ];
  const attachEye = (): boolean => {
    const eye = getThirdEye();
    if (!eye) return false;
    try { eye.addGlobalPlayer(eyeOptions, { resource: 'sb-wizengamot', id: 'sb-wizengamot:court' }); return true; } catch (e) { log.warn(`couldn't add the court's options to the 3rd eye: ${(e as Error).message}`); return false; }
  };

  /* ================================================================== what the screen shows */

  const mayRead = (p: SpellBoxPlayer, c: CourtCase) => config.docket.public || c.citizenId === p.citizenId || powersOf(p).length > 0 || onBench(p) || atBar(p);

  /** The boss's view of their own staff. Null for everyone else. */
  const personnel = (p: SpellBoxPlayer) => {
    const job = p.data.job;
    if (!job.isBoss || (!onBench(p) && !atBar(p)) || !getJobs()) return null;
    const def = sb.jobs.get(job.name);
    const label = (g: number, fallback: string) => sb.i18n.label(p.source, `core.job.${job.name}.${g}`, fallback);
    const grades = Object.entries(def?.grades ?? {}).map(([g, d]) => ({ grade: Number(g), label: label(Number(g), d.label) })).filter((g) => g.grade < job.grade).sort((a, b) => a.grade - b.grade);
    const staff = sb.getPlayers().filter((o) => o.data.job.name === job.name && o.citizenId !== p.citizenId).map((o) => ({
      citizenId: o.citizenId, name: fullName(o), grade: o.data.job.grade, gradeLabel: label(o.data.job.grade, o.data.job.gradeLabel), onDuty: o.data.job.onDuty, senior: o.data.job.grade >= job.grade,
    })).sort((a, b) => b.grade - a.grade || a.name.localeCompare(b.name));
    return { job: jobLabel(p), grades, staff };
  };

  const appealable = async (p: SpellBoxPlayer) => {
    const a = auror();
    if (!a || !config.appeals.enabled) return [];
    const out: { ref: string; charges: string[]; outcome: string; fine: number; createdAt: string }[] = [];
    for (const c of (await a.record(p.citizenId)).cases.slice(0, 20)) {
      if (c.pardonedAt || clock() - Date.parse(c.createdAt) > config.appeals.days * 86_400_000) continue;
      if (await store.appealOf(c.ref)) continue;
      out.push({ ref: c.ref, charges: c.charges, outcome: c.outcome, fine: c.fine, createdAt: c.createdAt });
      if (out.length >= 8) break;
    }
    return out;
  };

  const stateFor = async (p: SpellBoxPlayer) => {
    const powers = powersOf(p);
    const insider = powers.length > 0 || onBench(p) || atBar(p);
    const all = config.docket.public || insider;
    const [open, closed, mine, appeals] = await Promise.all([store.open(config.docket.maxOpen), store.closed(30), store.casesFor(p.citizenId, 20), appealable(p)]);
    const picks = powers.includes('refer') || powers.includes('prosecute') || powers.includes('preside');
    const members = new Set(courtStaff().map((o) => o.citizenId));
    return {
      me: { citizenId: p.citizenId, name: fullName(p), job: insider ? jobLabel(p) : '', grade: insider ? gradeLabel(p) : '', powers, onDuty: p.data.job.onDuty, staff: onBench(p) || atBar(p), boss: p.data.job.isBoss && (onBench(p) || atBar(p)) },
      docket: all ? open : open.filter((c) => c.citizenId === p.citizenId),
      closed: all ? closed : closed.filter((c) => c.citizenId === p.citizenId),
      mine, appealable: appeals,
      sessions: [...sessions.values()].map(view),
      charges: chargeList().map((c) => ({ ...c, label: chargeName(p.source, c.id) })),
      rooms: [...rooms().values()].map((r) => ({ name: r.name, label: r.label, points: Object.keys(r.points) })),
      limits: {
        maxFine: config.sentence.maxFine, azkabanMultiplier: config.sentence.azkabanMultiplier, appeals: config.appeals.enabled, appealFee: config.appeals.fee, appealDays: config.appeals.days,
        contemptFine: config.contempt.fine, needsProsecutor: config.session.needsProsecutor, absentAfterMinutes: config.session.absentAfterMinutes, absentWarrant: config.sentence.absentWarrant, chains: config.dock.chains,
      },
      people: picks ? sb.getPlayers().filter((o) => o.citizenId !== p.citizenId).map((o) => ({
        citizenId: o.citizenId, name: fullName(o), session: sb.accounts.details(o.source)?.sessionId ?? null,
        role: members.has(o.citizenId) ? gradeLabel(p, o) : '', prosecute: can(o, 'prosecute'), defend: can(o, 'defend'),
      })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 120) : [],
      personnel: personnel(p),
      language: p.language(),
    };
  };

  const caseView = async (p: SpellBoxPlayer, c: CourtCase) => {
    const [exhibits, record] = await Promise.all([store.exhibits(c.ref), store.record(c.ref)]);
    const s = sessionOf(c.ref);
    return {
      case: c, exhibits, record,
      session: s ? view(s) : null,
      live: s ? {
        objection: s.objection, vote: s.vote, voting: s.voting, voteNeeded: voteNeeded(s, c), members: membersIn(s, c).length,
        present: inCourt(s).filter((o) => o.citizenId !== p.citizenId).map((o) => ({ citizenId: o.citizenId, name: fullName(o) })).slice(0, 80),
        accusedHere: !s.absent && !!online(c.citizenId) && inRoom(s, online(c.citizenId)!),
      } : null,
      accusedOnline: !!online(c.citizenId),
    };
  };

  /* ================================================================== requests from the screen */

  const plain = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  const callback = (name: string, fn: (p: SpellBoxPlayer, input: Record<string, unknown>) => unknown, perSecond = 3) =>
    sb.callbacks.register(`sb-wizengamot:${name}`, (p, input) => fn(p, plain(input)), { perSecond });
  /** Most requests answer with the whole screen again, plus the case that was open. */
  const back = async (p: SpellBoxPlayer, ref?: string, extra: Record<string, unknown> = {}) => {
    const c = ref ? await store.caseByRef(ref) : undefined;
    return { ok: true, state: await stateFor(p), file: c && mayRead(p, c) ? await caseView(p, c) : null, ...extra };
  };
  /** The case a request is about, when it's still open. */
  const openCase = async (p: SpellBoxPlayer, i: Record<string, unknown>): Promise<CourtCase | Fail> => {
    const c = await store.caseByRef(String(i.ref ?? ''));
    return c && c.status !== 'closed' ? c : fail(tr(p, 'case.none'));
  };
  /** The hearing this player presides over, with its case. */
  const myBench = async (p: SpellBoxPlayer): Promise<{ s: Session; c: CourtCase } | Fail> => {
    const s = benchOf(p);
    if (!s || !can(p, 'preside')) return fail(tr(p, 'session.notYours'));
    const c = await store.caseByRef(s.caseRef);
    return c && c.status === 'session' ? { s, c } : fail(tr(p, 'case.none'));
  };
  const sideOf = (p: SpellBoxPlayer, c: CourtCase): 'prosecution' | 'defence' | null =>
    c.prosecutor?.citizenId === p.citizenId && can(p, 'prosecute') ? 'prosecution'
      : (c.defender?.citizenId === p.citizenId && can(p, 'defend')) || (c.citizenId === p.citizenId && !c.defender) ? 'defence' : null;

  callback('state', async (p) => ({ ok: true, state: await stateFor(p) }));
  callback('hello', (p) => { refresh(p); return OK; });
  callback('case', async (p, i) => {
    const c = await store.caseByRef(String(i.ref ?? ''));
    if (!c || !mayRead(p, c)) return fail(tr(p, 'case.none'));
    return { ok: true, file: await caseView(p, c) };
  }, 4);

  callback('file', async (p, i) => {
    const r = await file({ citizenId: String(i.citizenId ?? ''), charges: i.charges as string[], summary: String(i.summary ?? ''), by: p });
    return r.ok ? back(p, r.case.ref, { ref: r.case.ref }) : r;
  }, 1);
  callback('appeal', async (p, i) => {
    const r = await appeal({ caseRef: String(i.caseRef ?? ''), grounds: String(i.grounds ?? ''), citizenId: i.citizenId ? String(i.citizenId) : undefined, by: p });
    return r.ok ? back(p, r.case.ref, { ref: r.case.ref }) : r;
  }, 1);

  /* ---- who speaks for whom ---- */

  callback('take', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (c.citizenId === p.citizenId) return fail(tr(p, 'notYourself'));
    if (i.side === 'prosecution') {
      if (!can(p, 'prosecute')) return fail(noPower(p));
      if (c.prosecutor) return fail(tr(p, 'take.taken'));
      if (c.defender?.citizenId === p.citizenId) return fail(tr(p, 'take.otherSide'));
      await store.patch(c.ref, { prosecutor: { citizenId: p.citizenId, name: fullName(p) } });
      await store.write(c.ref, fullName(p), 'prosecutor');
      tell(c.citizenId, 'take.prosecutorYou', { ref: c.ref, name: fullName(p) });
      return back(p, c.ref);
    }
    if (!can(p, 'defend')) return fail(noPower(p));
    if (c.defender) return fail(tr(p, 'take.taken'));
    const client = online(c.citizenId);
    if (!client) return fail(tr(p, 'take.clientAway', { name: c.accused }));
    // The accused decides who speaks for them. The advocate hears back when they've answered.
    void client.ui.menu(tr(client, 'take.offerTitle', { name: fullName(p) }), [
      { label: tr(client, 'take.offerYes'), value: 'yes' }, { label: tr(client, 'take.offerNo'), value: 'no' },
    ], tr(client, 'take.offerSub', { ref: c.ref })).then(async (pick) => {
      const now = await store.caseByRef(c.ref);
      const advocate = online(p.citizenId);
      if (pick !== 'yes' || !now || now.status === 'closed' || now.defender || !advocate || !can(advocate, 'defend')) { advocate?.notify(tr(advocate, 'take.declined', { name: c.accused }), 'error'); return; }
      await store.patch(c.ref, { defender: { citizenId: p.citizenId, name: fullName(advocate) } });
      await store.write(c.ref, fullName(advocate), 'defender');
      advocate.notify(tr(advocate, 'take.retained', { name: c.accused, ref: c.ref }), 'success');
      advocate.push('sb-wizengamot:changed', { ref: c.ref });
    }).catch((e) => log.error('offering to defend', e));
    return { ok: true, pending: true };
  }, 2);

  callback('appoint', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (!can(p, 'preside')) return fail(noPower(p));
    const side = i.side === 'prosecution' ? 'prosecution' : 'defence';
    const id = String(i.citizenId ?? '');
    if (!id) {
      await store.patch(c.ref, side === 'prosecution' ? { prosecutor: null } : { defender: null });
      await store.write(c.ref, fullName(p), `un${side === 'prosecution' ? 'prosecutor' : 'defender'}`);
      return back(p, c.ref);
    }
    const t = online(id);
    if (!t || !can(t, side === 'prosecution' ? 'prosecute' : 'defend')) return fail(tr(p, 'appoint.cant'));
    if (t.citizenId === c.citizenId || t.citizenId === (side === 'prosecution' ? c.defender : c.prosecutor)?.citizenId) return fail(tr(p, 'take.otherSide'));
    const who = { citizenId: t.citizenId, name: fullName(t) };
    await store.patch(c.ref, side === 'prosecution' ? { prosecutor: who } : { defender: who });
    await store.write(c.ref, who.name, side === 'prosecution' ? 'prosecutor' : 'defender', '', { by: fullName(p) });
    t.notify(tr(t, 'appoint.you', { ref: c.ref, name: c.accused }), 'info');
    return back(p, c.ref);
  }, 2);

  callback('drop', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (c.prosecutor?.citizenId === p.citizenId) { await store.patch(c.ref, { prosecutor: null }); await store.write(c.ref, fullName(p), 'unprosecutor'); return back(p, c.ref); }
    // The advocate steps down, or the accused lets them go.
    if (c.defender && (c.defender.citizenId === p.citizenId || c.citizenId === p.citizenId)) {
      const other = c.defender.citizenId === p.citizenId ? c.citizenId : c.defender.citizenId;
      await store.patch(c.ref, { defender: null });
      await store.write(c.ref, fullName(p), 'undefender');
      tell(other, 'take.parted', { ref: c.ref, name: fullName(p) });
      return back(p, c.ref);
    }
    return fail(tr(p, 'notParty'));
  }, 2);

  /* ---- listing and summoning ---- */

  callback('schedule', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (!can(p, 'record') && !can(p, 'preside')) return fail(noPower(p));
    const minutes = Math.round(Number(i.minutes));
    const where = i.room ? roomOf(String(i.room)) : roomOf(c.room);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      await store.patch(c.ref, { hearingAt: null });
      await store.write(c.ref, fullName(p), 'unlisted');
    } else {
      const at = new Date(clock() + Math.min(minutes, 10080) * 60_000).toISOString();
      await store.patch(c.ref, { hearingAt: at, room: where.name });
      await store.write(c.ref, fullName(p), 'listed', '', { minutes: Math.min(minutes, 10080), room: where.label });
      for (const cid of parties(c)) if (cid !== p.citizenId) tell(cid, 'schedule.you', { ref: c.ref, minutes: Math.min(minutes, 10080), room: where.label, name: c.accused });
    }
    void paintBoards();
    return back(p, c.ref);
  }, 2);

  const summoned = new Map<string, number>();
  callback('summon', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (!can(p, 'record') && !can(p, 'preside')) return fail(noPower(p));
    if ((summoned.get(c.ref) ?? 0) > clock()) return fail(tr(p, 'summon.tooSoon'));
    summoned.set(c.ref, clock() + 60_000);
    const where = roomOf(sessionOf(c.ref)?.room ?? c.room);
    if (!c.summonedAt) await store.patch(c.ref, { summonedAt: store.now() });
    await store.write(c.ref, fullName(p), 'summoned');
    const a = online(c.citizenId);
    if (!a) { tell(c.citizenId, 'summon.you', { ref: c.ref, room: where.label }); return back(p, c.ref, { summoned: 'owl' }); }
    const held = (() => { try { return !!auror()?.isRestrained(a) || !!auror()?.custody(a.citizenId); } catch { return false; } })();
    const dock = where.points.dock ?? where.points.bench;
    if (held || !config.summons.teleport || !dock) {
      a.notify(tr(a, 'summon.you', { ref: c.ref, room: where.label }), 'warning');
      return back(p, c.ref, { summoned: held ? 'held' : 'told' });
    }
    // They choose to come. Not answering is theirs to explain to the bench.
    void Promise.race([
      a.ui.menu(tr(a, 'summon.title', { room: where.label }), [
        { label: tr(a, 'summon.go'), description: tr(a, 'summon.goHint'), value: 'go' }, { label: tr(a, 'summon.stay'), value: 'stay' },
      ], tr(a, 'summon.sub', { ref: c.ref })),
      new Promise<null>((res) => later(() => res(null), config.summons.answerSeconds * 1000)),
    ]).then((pick) => {
      const now = online(c.citizenId);
      const judge = online(p.citizenId);
      if (pick !== 'go' || !now) { judge?.notify(tr(judge, 'summon.refused', { name: c.accused }), 'warning'); return; }
      const stillHeld = (() => { try { return !!auror()?.isRestrained(now) || !!auror()?.custody(now.citizenId); } catch { return false; } })();
      if (stillHeld) return;
      world.teleport(now.source, dock.position);
      judge?.notify(tr(judge, 'summon.came', { name: c.accused }), 'success');
    }).catch((e) => log.error('summoning', e));
    return back(p, c.ref, { summoned: 'asked' });
  }, 2);

  /* ---- exhibits ---- */

  callback('exhibit', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    const side = sideOf(p, c);
    if (!side) return fail(tr(p, 'notParty'));
    const all = await store.exhibits(c.ref);
    if (all.filter((e) => e.side === side).length >= 20) return fail(tr(p, 'exhibit.full'));
    let title = clean(i.title, 120);
    const body = clean(i.body, 1000);
    let lockerRef: string | null = null;
    const locker = clean(i.locker, 16).toUpperCase();
    if (locker) {
      if (side !== 'prosecution') return fail(tr(p, 'exhibit.lockerProsecution'));
      const held = (await auror()?.evidence())?.find((e) => e.ref === locker);
      if (!held) return fail(tr(p, 'exhibit.noLocker', { ref: locker }));
      if (all.some((e) => e.lockerRef === held.ref)) return fail(tr(p, 'exhibit.already'));
      lockerRef = held.ref;
      title ||= `${held.count}× ${sb.i18n.label(sb.i18n.default, `core.item.${held.item}`, sb.items.get(held.item)?.label ?? held.item)} (${held.fromName})`.slice(0, 120);
    }
    if (title.length < 3) return fail(tr(p, 'exhibit.needsTitle'));
    const e = await store.addExhibit({ caseRef: c.ref, side, title, body, lockerRef, addedBy: fullName(p) });
    await store.write(c.ref, fullName(p), 'exhibit', e.title, { ref: e.ref, side });
    const s = sessionOf(c.ref);
    if (s) announce(s, 'exhibit.presented', (o) => ({ ref: e.ref, title: e.title, side: tr(o, `side.${side}`) }));
    return back(p, c.ref);
  }, 2);

  callback('rule', async (p, i) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    const e = await store.exhibitByRef(String(i.exhibit ?? ''));
    if (!e || e.caseRef !== b.c.ref) return fail(tr(p, 'exhibit.none'));
    const ruling = i.ruling === 'struck' ? 'struck' : 'admitted';
    await store.ruleExhibit(e.ref, ruling);
    await store.write(b.c.ref, fullName(p), `ruling.${ruling}`, e.title, { ref: e.ref });
    announce(b.s, `exhibit.${ruling}`, () => ({ ref: e.ref, title: e.title }));
    return back(p, b.c.ref);
  }, 3);

  /* ---- ending a case without a verdict ---- */

  callback('withdraw', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    const mine = c.kind === 'appeal'
      ? c.citizenId === p.citizenId || c.defender?.citizenId === p.citizenId
      : c.prosecutor?.citizenId === p.citizenId || (!c.prosecutor && c.filedByCitizenId === p.citizenId);
    if (!mine) return fail(tr(p, 'notParty'));
    const done = await finish(c, 'withdrawn', fullName(p), { judgment: clean(i.reason, 1000) });
    return done ? back(p, c.ref) : fail(tr(p, 'case.none'));
  }, 1);

  callback('dismiss', async (p, i) => {
    const ref = String(i.ref ?? '');
    const r = await dismiss(ref, String(i.reason ?? ''), p);
    return r.ok ? back(p, ref) : r;
  }, 1);

  /* ---- the hearing ---- */

  callback('open', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    if (!can(p, c.kind === 'appeal' ? 'overturn' : 'preside')) return fail(c.kind === 'appeal' && can(p, 'preside') ? tr(p, 'appeal.needsChief') : noPower(p));
    if (c.status !== 'filed') return fail(tr(p, 'session.already'));
    if (benchOf(p)) return fail(tr(p, 'session.busy'));
    if (c.citizenId === p.citizenId || c.prosecutor?.citizenId === p.citizenId || c.defender?.citizenId === p.citizenId) return fail(tr(p, 'session.conflict'));
    if (c.kind === 'trial' && config.session.needsProsecutor && !c.prosecutor) return fail(tr(p, 'session.noProsecutor'));
    const where = i.room ? roomOf(String(i.room)) : roomOf(c.room);
    if (reserved.has(where.name)) return fail(tr(p, 'session.roomBusy', { room: where.label }));
    const mine = world.position(p.source);
    const bench = where.points.bench;
    if (bench && (!mine || !(dist(mine, bench.position) <= config.room.radius))) return fail(tr(p, 'session.notAtBench', { room: where.label }));
    const s: Session = {
      room: where.name, roomLabel: where.label, centre: bench?.position ?? mine, caseRef: c.ref, accusedId: c.citizenId, judgeId: p.citizenId, judgeName: fullName(p),
      stage: 'opening', startedAt: clock(), absent: false, chained: false, present: new Set(), objection: null, vote: null, voting: false, contempt: new Map(), lastOrder: 0,
    };
    const a = online(c.citizenId);
    const here = !!a && inRoom(s, a);
    if (!here) {
      // Appeals are heard on the papers if need be (the appellant may well be in Azkaban). A trial only after a summons went unanswered.
      const waited = c.summonedAt ? (clock() - Date.parse(c.summonedAt)) / 60_000 : -1;
      const allowed = c.kind === 'appeal' || (config.session.absentAfterMinutes >= 0 && waited >= config.session.absentAfterMinutes);
      if (!allowed) return fail(tr(p, c.summonedAt && config.session.absentAfterMinutes >= 0 ? 'session.waitSummons' : 'session.accusedAway', { name: c.accused, minutes: Math.max(1, Math.ceil(config.session.absentAfterMinutes - waited)) }));
      if (!i.absent) return { ok: false, reason: tr(p, 'session.confirmAbsent', { name: c.accused }), confirmAbsent: true };
      s.absent = true;
    }
    const people = new Set([s.judgeId, ...parties(c)]);
    if ([...reserved.values()].some((ids) => [...people].some((id) => ids.has(id)))) return fail(tr(p, 'session.busy'));
    reserved.set(s.room, people);
    let now: CourtCase | undefined;
    try {
      now = await store.patch(c.ref, { status: 'session', stage: 'opening', room: where.name, judge: s.judgeName }, 'filed');
      if (!now || now.status !== 'session') return fail(tr(p, 'session.already'));
      const judge = online(s.judgeId);
      const accused = online(s.accusedId);
      if (!judge || judge.source !== p.source || !can(judge, c.kind === 'appeal' ? 'overturn' : 'preside') ||
          (bench && !inRoom(s, judge)) || (!!accused && inRoom(s, accused)) === s.absent ||
          parties(now).some((id) => !people.has(id)) || (config.session.needsProsecutor && c.kind === 'trial' && !now.prosecutor)) {
        return fail(tr(p, 'session.conflict'));
      }
      sessions.set(s.room, s);
    } finally {
      if (sessions.get(s.room) !== s) {
        reserved.delete(s.room);
        await store.patch(c.ref, { status: 'filed', stage: null, room: c.room, judge: c.judge }, 'session')
          .catch((e) => log.error(`Opening rollback ${c.ref}`, e));
      }
    }
    await store.write(c.ref, s.judgeName, 'opened', '', { room: where.label, absent: s.absent ? 1 : 0 }).catch((e) => log.error(`Opening record ${c.ref}`, e));
    announce(s, 'session.opened', () => ({ ref: c.ref, name: c.accused, judge: s.judgeName, room: where.label }), 'warning');
    for (const cid of parties(c)) { const o = online(cid); if (o && !inRoom(s, o)) o.notify(tr(o, 'session.openedAway', { ref: c.ref, room: where.label }), 'warning'); }
    await tick();
    sb.emit('wizengamot:session', now, 'opened');
    void paintBoards();
    return back(p, c.ref);
  }, 1);

  callback('stage', async (p, i) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    const stage = String(i.stage ?? '') as CourtStage;
    if (!(STAGES as readonly string[]).includes(stage)) return fail(tr(p, 'stage.unknown'));
    await setStage(b.s, stage, fullName(p));
    return back(p, b.c.ref);
  }, 2);

  callback('order', async (p) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    if (clock() - b.s.lastOrder < 4000) return OK;
    b.s.lastOrder = clock();
    announce(b.s, 'order', () => undefined, 'warning');
    return OK;
  }, 1);

  callback('chains', async (p, i) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    if (!config.dock.chains) return fail(tr(p, 'chains.off'));
    const a = online(b.c.citizenId);
    if (!i.on) {
      unchain(b.s);
      a?.notify(tr(a, 'chains.freeYou'), 'success');
      await store.write(b.c.ref, fullName(p), 'unchained');
      return back(p, b.c.ref);
    }
    if (!a || !inRoom(b.s, a)) return fail(tr(p, 'notInCourt'));
    const dock = roomOf(b.s.room).points.dock?.position ?? world.position(a.source);
    if (dock && !world.hold(a.source, CHAINS, dock, config.dock.radius)) return fail(tr(p, 'chains.failed'));
    b.s.chained = true;
    a.notify(tr(a, 'chains.you'), 'error');
    await store.write(b.c.ref, fullName(p), 'chained');
    return back(p, b.c.ref);
  }, 2);

  callback('note', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    const s = sessionOf(c.ref);
    if (!s) return fail(tr(p, 'session.none'));
    if (!can(p, 'record') && s.judgeId !== p.citizenId) return fail(noPower(p));
    const text = clean(i.text, 600);
    if (text.length < 2) return fail(tr(p, 'note.empty'));
    await store.write(c.ref, clean(i.speaker, 80) || fullName(p), 'note', text, { scribe: fullName(p) });
    return back(p, c.ref);
  }, 3);

  callback('object', async (p, i) => {
    const c = await openCase(p, i);
    if ('ok' in c) return c;
    const s = sessionOf(c.ref);
    if (!s) return fail(tr(p, 'session.none'));
    const side = sideOf(p, c);
    if (!side) return fail(tr(p, 'notParty'));
    if (s.objection) return fail(tr(p, 'objection.pending'));
    const grounds = clean(i.grounds, 200);
    s.objection = { by: fullName(p), side, grounds };
    await store.write(c.ref, fullName(p), 'objection', grounds, { side });
    announce(s, 'objection.raised', (o) => ({ name: fullName(p), side: tr(o, `side.${side}`), grounds: grounds || tr(o, 'objection.noGrounds') }), 'warning');
    return back(p, c.ref);
  }, 1);

  callback('objection', async (p, i) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    if (!b.s.objection) return fail(tr(p, 'objection.none'));
    const ruling = i.ruling === 'sustained' ? 'sustained' : 'overruled';
    b.s.objection = null;
    await store.write(b.c.ref, fullName(p), `objection.${ruling}`);
    announce(b.s, `objection.${ruling}`, () => undefined);
    return back(p, b.c.ref);
  }, 2);

  callback('vote', async (p) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    const { s, c } = b;
    if (s.voting) return fail(tr(p, 'vote.running'));
    const voters = membersIn(s, c);
    if (voters.length < 2) return fail(tr(p, 'vote.tooFew'));
    if (s.stage !== 'deliberation') await setStage(s, 'deliberation', fullName(p));
    s.voting = true;
    announce(s, 'vote.called', () => ({ ref: c.ref }), 'warning');
    const appealCase = c.kind === 'appeal';
    const ballots = await Promise.all(voters.map((v) => Promise.race([
      v.ui.menu(tr(v, 'vote.title', { ref: c.ref, name: c.accused }), [
        { label: tr(v, appealCase ? 'vote.uphold' : 'vote.convict'), value: 'convict' },
        { label: tr(v, appealCase ? 'vote.overturn' : 'vote.clear'), value: 'clear' },
        { label: tr(v, 'vote.abstain'), value: '' },
      ], c.charges.map((id) => chargeName(v.source, id)).join(' · ')).catch(() => null),
      new Promise<null>((res) => later(() => res(null), config.verdict.voteSeconds * 1000)),
    ]).then((pick) => ({ id: v.citizenId, pick }))));
    s.voting = false;
    if (sessionOf(c.ref) !== s) return fail(tr(p, 'session.none'));
    const convict = ballots.filter((x) => x.pick === 'convict').length;
    const clear = ballots.filter((x) => x.pick === 'clear').length;
    // A tie goes the way the bench voted, and to the accused if the bench kept its hand down.
    const result: 'convict' | 'clear' = convict > clear ? 'convict' : clear > convict ? 'clear' : ballots.find((x) => x.id === s.judgeId)?.pick === 'convict' ? 'convict' : 'clear';
    s.vote = { convict, clear, result };
    await store.write(c.ref, fullName(p), 'vote', '', { convict, clear, result });
    announce(s, `vote.result.${appealCase ? 'appeal.' : ''}${result}`, () => ({ convict, clear }), 'warning');
    return back(p, c.ref);
  }, 1);

  callback('adjourn', async (p) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    await adjourn(b.s, fullName(p), 'bench');
    return back(p, b.c.ref);
  }, 1);

  callback('contempt', async (p, i) => {
    const r = await contempt(p, online(String(i.citizenId ?? '')));
    return r.ok ? back(p, benchOf(p)?.caseRef) : r;
  }, 1);
  callback('remove', async (p, i) => {
    const r = await remove(p, online(String(i.citizenId ?? '')));
    return r.ok ? back(p, benchOf(p)?.caseRef) : r;
  }, 1);

  callback('verdict', async (p, i) => {
    const b = await myBench(p);
    if ('ok' in b) return b;
    const { s, c } = b;
    const a = auror();
    if (!a) return fail(tr(p, 'noAuror'));
    if (s.voting) return fail(tr(p, 'vote.running'));
    const judgment = clean(i.judgment, 1000);
    const by = fullName(p);
    const needsVote = voteNeeded(s, c);
    if (needsVote && !s.vote) return fail(tr(p, 'vote.needed'));

    // Only the caller that moved session -> review can perform effects. A crash leaves
    // the case off the docket with the last attempted operation for reconciliation.
    const decide = async (verdict: NonNullable<CourtCase['verdict']>, details: Record<string, unknown>,
      apply: (step: <T>(name: string, run: () => T | Promise<T>) => Promise<T>) => Promise<NonNullable<Parameters<typeof finish>[3]>>) => {
      const audit = { by, judgment, verdict, details, pending: '', failed: false, results: {} as Record<string, unknown> };
      let status = 'review';
      const step = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
        audit.pending = name;
        await store.transition(c.ref, status, status, audit);
        const result = await run();
        audit.results[name] = result ?? true;
        audit.pending = '';
        if (result === false || (result && typeof result === 'object' && 'ok' in result && !result.ok)) {
          audit.failed = true;
          log.error(`Court effect rejected: ${c.ref} ${name}`, result);
        }
        await store.transition(c.ref, status, status, audit);
        return result;
      };
      if (sessionOf(c.ref) !== s) return fail(tr(p, 'case.none'));
      let claimed = false;
      try {
        await store.transition(c.ref, 'session', 'review', audit);
        claimed = true;
        const extra = await apply(step);
        const done = await finish(c, verdict, by, { judgment, ...extra }, true);
        if (!done) throw new Error('Verdict close rejected');
        status = 'closed';
        if (done.defender && config.defence.legalAid > 0) await step(`aid ${done.defender.citizenId} ${config.defence.legalAid}`, () => payAid(done));
        if (!audit.failed) return back(p, c.ref);
      } catch (e) {
        log.error(`Court reconciliation required: ${c.ref} ${audit.pending}`, e);
      } finally {
        if (claimed) endSession(s);
      }
      return fail(`Court review required (${c.ref})`);
    };

    if (c.kind === 'appeal') {
      const overturn = !!i.overturn;
      if (needsVote && (s.vote!.result === 'clear') !== overturn) return fail(tr(p, 'vote.against'));
      if (!overturn) return decide('upheld', {}, async () => ({}));
      return decide('overturned', { source: c.sourceCaseRef }, async (step) => {
        const r = await step('pardon', () => a.pardon(c.sourceCaseRef ?? '', undefined, signed(p)));
        if (!r.ok) throw new Error(r.reason);
        if (config.appeals.refundFines && r.record.finePaid > 0) {
          await step(`refund ${c.citizenId} gringotts ${r.record.finePaid}`, () => {
            const target = online(c.citizenId);
            const reason = target ? tr(target, 'appeal.refundLedger', { ref: c.ref }) : sb.i18n.t(sb.i18n.default, 'court.appeal.refundLedger', { ref: c.ref });
            return target ? target.money.add('gringotts', r.record.finePaid, reason) : sb.money.addOffline(c.citizenId, 'gringotts', r.record.finePaid, reason);
          });
        }
        return { aurorCaseRef: r.record.ref };
      });
    }

    const convicted = Array.isArray(i.convicted) ? [...new Set(i.convicted.map(String))].filter((id) => c.charges.includes(id)) : [];
    if (needsVote && (s.vote!.result === 'convict') !== convicted.length > 0) return fail(tr(p, 'vote.against'));
    const target = online(c.citizenId);
    if (!convicted.length) {
      return decide('not_guilty', { release: i.release !== false }, async (step) => {
        if (i.release !== false && target) {
          unchain(s);
          if (a.isRestrained(target)) await step('release', () => a.release(target));
          if (!a.hasWand(target)) await step('wand', () => a.returnWand(target));
        }
        return {};
      });
    }

    const outcome = String(i.outcome ?? '') as AurorCase['outcome'];
    if (!['caution', 'fine', 'cell', 'azkaban'].includes(outcome)) return fail(tr(p, 'sentence.pick'));
    const away = !target || s.absent;
    if (away && (outcome === 'cell' || outcome === 'azkaban')) return fail(tr(p, 'sentence.absent'));
    const known = new Map(chargeList().map((x) => [x.id, x]));
    const carriesFine = convicted.reduce((n, id) => n + (known.get(id)?.fine ?? 0), 0);
    const carriesTime = convicted.reduce((n, id) => n + (known.get(id)?.minutes ?? 0), 0);
    const askedFine = i.fine === undefined || i.fine === null || i.fine === '' ? NaN : Math.round(Number(i.fine));
    const fine = outcome === 'caution' ? 0 : Math.min(config.sentence.maxFine, Math.max(0, Number.isFinite(askedFine) ? askedFine : carriesFine));
    const askedTime = i.minutes === undefined || i.minutes === null || i.minutes === '' ? NaN : Math.round(Number(i.minutes));
    let minutes: number | undefined;
    if (outcome === 'azkaban') {
      const cap = Math.ceil(carriesTime * config.sentence.azkabanMultiplier);
      if (cap < 1) return fail(tr(p, 'sentence.noTime'));
      minutes = Math.min(cap, Math.max(1, Number.isFinite(askedTime) ? askedTime : carriesTime));
    } else if (outcome === 'cell' && Number.isFinite(askedTime)) minutes = Math.max(1, askedTime);
    const warrant = away && !!i.warrant && config.sentence.absentWarrant;
    return decide('guilty', { convicted, outcome, fine, minutes, warrant }, async (step) => {
      if (outcome === 'cell' || outcome === 'azkaban') unchain(s);
      const r = await step('charge', () => a.charge({ citizenId: c.citizenId, charges: convicted, outcome, notes: `Wizengamot ${c.ref}. ${judgment}`.trim().slice(0, 1000), minutes, cell: i.cell ? String(i.cell) : undefined, fine, as: signed(p) }));
      if (!r.ok) throw new Error(r.reason);
      if (warrant) {
        const wr = await step('warrant', () => a.warrant({ citizenId: c.citizenId, charges: convicted, reason: `Wizengamot ${c.ref}`, as: signed(p) }));
        if (wr.ok) await store.write(c.ref, by, 'warrant', '', { ref: wr.warrant.ref }).catch((e) => log.error(`Warrant record ${c.ref}`, e));
      }
      return { convicted, sentence: { outcome, fine: r.record.fine, minutes: r.record.minutes }, aurorCaseRef: r.record.ref };
    });
  }, 1);

  /* ---- the heads of the bench and of chambers: hiring, ranks, letting go ---- */

  const staffTarget = (p: SpellBoxPlayer, i: Record<string, unknown>): SpellBoxPlayer | Fail => {
    if (!personnel(p)) return fail(tr(p, 'staff.bossOnly'));
    return online(String(i.citizenId ?? '')) ?? fail(tr(p, 'staff.notHere'));
  };
  callback('promote', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const r = getJobs()!.setGrade(p, t, Math.round(Number(i.grade)));
    if (!r.ok) return r;
    staffLog('grade', fullName(t), `${t.data.job.name} ${t.data.job.grade}`, fullName(p));
    return back(p);
  }, 2);
  callback('discharge', async (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    const job = p.data.job.name;
    const r = getJobs()!.fire(p, t);
    if (!r.ok) return r;
    staffLog('dismiss', fullName(t), job, fullName(p));
    return back(p);
  }, 2);
  callback('recruit', (p, i) => {
    const t = staffTarget(p, i);
    if ('ok' in t) return t;
    if (t.data.job.name === p.data.job.name) return fail(tr(p, 'staff.already', { name: fullName(t) }));
    const job = p.data.job.name;
    void getJobs()!.hire(p, t).then((r) => {
      const boss = online(p.citizenId);
      if (!boss) return;
      if (r.ok) { staffLog('recruit', fullName(t), job, fullName(boss)); boss.notify(tr(boss, 'staff.joined', { name: fullName(t) }), 'success'); } else boss.notify(r.reason, 'error');
    }).catch((e) => log.error('recruiting', e));
    return OK;
  }, 2);

  /* ================================================================== commands */

  const chat = (source: number, text: string) => sb.sendChat(source, text);
  sb.commands.register('court', { help: 'court.help.court' }, (p) => { p!.push('sb-wizengamot:open', {}); });
  sb.commands.register('appeal', { help: 'court.help.appeal' }, async (p, args) => {
    const r = await appeal({ caseRef: args[0] ?? '', grounds: args.slice(1).join(' '), by: p! });
    say(p!, r);
  });
  sb.commands.register('order', { help: 'court.help.order', graduatesOnly: true }, (p) => {
    const s = benchOf(p!);
    if (!s || !can(p!, 'preside')) return p!.notify(tr(p!, 'session.notYours'), 'error');
    if (clock() - s.lastOrder < 4000) return;
    s.lastOrder = clock();
    announce(s, 'order', () => undefined, 'warning');
  });

  const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const USAGE = `/courtplace <${POINTS.join('|')}> [room] [courtroom name] | remove <room> [point] | list`;
  sb.commands.register('courtplace', { help: USAGE, permission: 'admin.court' }, async (p, args, source) => {
    const sub = (args[0] ?? 'list').toLowerCase();
    if (sub === 'list') {
      if (!places.length) return chat(source, 'No courtroom yet. Stand where the bench is and use /courtplace bench. Then dock, prosecution, defence, witness, gallery and exit.');
      for (const x of places) chat(source, `${x.room} ${x.point}${x.point === 'bench' ? ` "${x.label}"` : ''} (${Math.round(x.position.x)}, ${Math.round(x.position.y)}, ${Math.round(x.position.z)}${x.area ? `, ${x.area}` : ''})`);
      return;
    }
    if (sub === 'remove') {
      const name = slug(args[1] ?? '');
      const point = args[2]?.toLowerCase();
      if (!name) return chat(source, USAGE);
      if (reserved.has(name)) return chat(source, 'That courtroom is sitting right now. Try again when the hearing is over.');
      const n = await store.removePlace(name, point);
      places = await store.places();
      return chat(source, n ? `Removed ${n} point(s) from ${name}.` : `Nothing called that in ${name}.`);
    }
    if (!(POINTS as readonly string[]).includes(sub)) return chat(source, USAGE);
    if (!p) return chat(source, 'Stand where you want it, in game.');
    const at = world.position(p.source);
    if (!at) return chat(source, "Couldn't read where you're standing. Try again in a moment.");
    const name = slug(args[1] ?? '') || [...rooms().keys()][0]!;
    const existing = rooms().get(name);
    const label = args.slice(2).join(' ').trim() || existing?.points.bench?.label || (name === DEFAULT_ROOM ? config.room.label : name);
    await store.setPlace({ room: name, point: sub as Point, label, position: { x: at.x, y: at.y, z: at.z }, area: world.area(p.source) });
    places = await store.places();
    staffLog('court place', null, `${name} ${sub}`, fullName(p));
    chat(source, `Saved the ${sub} of ${label} where you're standing.`);
    void paintBoards();
  });

  sb.commands.register('courtdismiss', { help: 'court.cmd.dismiss', permission: 'admin.court' }, async (p, args, source) => {
    const c = await store.caseByRef(args[0] ?? '');
    if (!c || c.status === 'closed') return chat(source, `No open case ${args[0] ?? '?'}.`);
    await finish(c, 'dismissed', p ? fullName(p) : 'Staff', { judgment: args.slice(1).join(' ').trim() || 'Struck from the list by staff.' });
    chat(source, `${c.ref} (${c.accused}) was struck from the list.`);
  });

  onMenu(sb, (menu) => menu.registerEntry({ id: 'wizengamot:court', label: 'court.menu.label', description: 'court.menu.hint', glyph: 'gavel', section: 'work', order: 60, command: 'court' }));

  /* ================================================================== the export */

  const api: SpellBoxWizengamotApi = {
    powers: (p) => powersOf(p),
    can: (p, power) => can(p, power),
    file: (input) => file(input),
    appeal: (input) => appeal(input),
    get: (ref) => store.caseByRef(ref),
    docket: () => store.open(),
    casesFor: (citizenId) => store.casesFor(String(citizenId)),
    exhibits: (ref) => store.exhibits(String(ref).trim().toUpperCase()),
    transcript: (ref) => store.record(String(ref).trim().toUpperCase()),
    sessions: () => [...sessions.values()].map(view),
    dismiss: (ref, reason, by) => dismiss(ref, reason, by),
  };

  later(() => { attachEye(); void paintBoards(); }, 1500);
  log.info(`The Wizengamot is sitting: ${rooms().size} courtroom(s), ${places.length} point(s) set up, verdicts by ${config.verdict.mode === 'judge' ? 'the bench' : config.verdict.mode === 'vote' ? 'vote' : `vote when ${config.verdict.quorum} members are in court`}`);

  async function stop() {
    for (const s of [...sessions.values()]) await adjourn(s, COURT, 'stopping').catch((e) => log.error('adjourning', e));
  }

  return { api, config, store, tick, paintBoards, attachEye, addCharges, stop };
}
