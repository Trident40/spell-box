import type { SpellBoxPlayer, SpellBoxSchoolApi, SpellBoxServerApi, SubjectDefinition, TranslationVars } from '@spellbox/sdk';
import { DETENTION_KEY, type Actions, type Actor, type Detention, type Done } from './actions.js';
import type { Classes } from './classes.js';
import type { SchoolConfig } from './config.js';
import { clockText, type Day } from './day.js';
import { commonRoomOf } from './defaults.js';
import type { HouseCup, PointsLog } from './housecup.js';
import type { PlacesApi } from './places.js';
import { PLANNER_TABS, type PlannerAnswer, type PlannerRow, type PlannerTab, type PlannerView } from './planner-view.js';

/** Classes attended so far this school year (for moving up automatically). */
export const YEAR_CLASSES_KEY = 'school:yearClasses';
/** Points earned for their house this term: { term, points }. */
export const TERM_POINTS_KEY = 'school:termPoints';

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const CITIZEN = /^[A-Za-z0-9-]{3,32}$/;
const ID = /^[a-z0-9_]{1,64}$/i;

/**
 * The school planner: one screen for the timetable, the House Cup, your record and (for those who
 * teach or patrol) the staff page. The server builds a view of plain data, the client shows it, and
 * every button comes back here as a callback that runs the same action the chat command does.
 */
export function createPlanner(deps: {
  sb: SpellBoxServerApi;
  school: SpellBoxSchoolApi;
  config: SchoolConfig;
  subjects: Record<string, SubjectDefinition>;
  classes: Classes;
  day: Day;
  cup: HouseCup;
  places: PlacesApi;
  actions: Actions;
  pointsLog: PointsLog;
  /** The term the House Cup is in (changes when one ends). */
  term: () => string;
  now: () => Date;
}) {
  const { sb, school, config, subjects, classes, day, cup, places, actions, pointsLog } = deps;
  const log = sb.logger('sb-school');
  const time = () => deps.now().getTime();
  const tr = (p: SpellBoxPlayer, key: string, vars?: TranslationVars) => p.t(`school.${key}`, vars);
  const subj = (p: SpellBoxPlayer, id: string) => sb.i18n.label(p.source, `school.subject.${id}`, subjects[id]?.label ?? id);
  const room = (p: SpellBoxPlayer, id: string) => sb.i18n.label(p.source, `school.place.${id}`, places.label(id));
  const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
  const lessonLabel = (p: SpellBoxPlayer, subject: string, id: string | undefined) => {
    const l = id ? subjects[subject]?.lessons.find((x) => x.id === id) : undefined;
    return l ? sb.i18n.label(p.source, `school.lesson.${subject}.${l.id}`, l.label) : null;
  };
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const actor = (p: SpellBoxPlayer): Actor => ({ source: p.source, player: p });

  /** Players whose client has the planner page loaded: for them the info commands open it. */
  const screens = new Set<number>();
  /** Who has it open, and on which tab. */
  const watching = new Map<number, PlannerTab>();

  const enabled = config.planner.enabled;
  const hasScreen = (source: number) => enabled && screens.has(source);

  /* ---------------- the view ---------------- */

  const timetable = (p: SpellBoxPlayer): PlannerView['timetable'] => {
    const at = time();
    const student = p.data.stage === 'student';
    const session = student ? classes.sessionFor(p) : undefined;
    const seat = session?.seats.get(p.citizenId);
    let nextMarked = false;
    const rows: PlannerRow[] = classes.plan(p, 8).map((r) => {
      const mine = r.now && session && session.subject === r.subject ? session : undefined;
      const state: PlannerRow['state'] = r.now ? 'now' : r.subject && !nextMarked ? 'next' : 'later';
      if (state === 'next') nextMarked = true;
      const topic = r.subject ? (mine ? lessonLabel(p, r.subject, seat?.lesson ?? mine.lesson) : r.now ? lessonLabel(p, r.subject, classes.nextLesson(p, r.subject)?.id) : null) : null;
      return {
        key: r.key, kind: r.kind, time: clockText(r.gameMinute), startsInMs: r.start - at, endsInMs: r.end - at, state,
        subject: r.subject ? subj(p, r.subject) : null, subjectId: r.subject,
        place: r.subject ? cap(room(p, r.subject)) : r.kind === 'lunch' ? cap(room(p, 'great_hall')) : null,
        detail: mine?.kind === 'live' ? classes.teacherOf(p, mine) : topic,
        seated: !!mine && !!seat,
      };
    });

    const n = student ? classes.nextClass(p) : null;
    const next: PlannerView['timetable']['next'] = session && seat
      ? { label: subj(p, session.subject), place: cap(room(p, session.subject)), startsInMs: session.lessonStart - at, now: true, seated: true, topic: lessonLabel(p, session.subject, seat.lesson), marked: places.known(session.subject) }
      : n ? { label: n.label, place: cap(room(p, n.place)), startsInMs: (n.now ? n.lessonStart : n.start) - at, now: n.now, seated: false, topic: null, marked: places.known(n.place) } : null;

    const routed = classes.guide.target(p);
    const spots = student ? [commonRoomOf(p.data.school.house), 'library', 'great_hall'] : ['library', 'great_hall'];
    const icons: Record<string, string> = { library: 'book', great_hall: 'goblet' };
    const extra = student ? classes.upcoming(p.data.school.year).filter((e) => p.data.school.enrolled.includes(e.subject)) : classes.upcoming();
    return {
      rows,
      next,
      route: routed ? cap(room(p, routed.place)) : null,
      guidance: classes.wantsRoute(p),
      places: spots.filter((id) => places.known(id)).map((id) => ({ id, label: cap(room(p, id)), icon: icons[id] ?? 'home' })),
      specials: extra.slice(0, 3).map((e) => classes.describe(p, e)),
      teaching: classes.sessions().filter((c) => c.kind === 'live').map((c) => ({ subject: subj(p, c.subject), teacher: classes.teacherOf(p, c) })),
    };
  };

  const termPoints = (p: SpellBoxPlayer) => {
    const mine = p.metadata.get<{ term: string; points: number }>(TERM_POINTS_KEY);
    return mine && mine.term === deps.term() ? mine.points : 0;
  };

  /** Past winners only change when a term ends, so they're read once and kept until then. */
  let pastCups: ReturnType<HouseCup['history']> | null = null;

  const cupView = async (p: SpellBoxPlayer): Promise<PlannerView['cup']> => {
    const at = time();
    const points = await school.housePoints();
    const house = p.data.school.house;
    const past = await (pastCups ??= cup.history(4));
    return {
      standings: HOUSES.map((h) => ({ house: h, points: points[h] ?? 0 })).sort((a, b) => b.points - a.points || a.house.localeCompare(b.house)),
      mine: HOUSES.includes(house) ? { house, term: termPoints(p), allTime: p.data.school.housePoints } : null,
      recent: pointsLog.recent(14).map((e) => ({ house: e.house, name: e.name, points: e.points, reason: e.reason, agoMs: Math.max(0, at - Date.parse(e.at)), mine: e.citizenId === p.citizenId })),
      past: past.map((c) => ({ winners: c.winners, date: c.endedAt.slice(0, 10), points: Math.max(0, ...Object.values(c.standings)) })),
      canEnd: actions.can.cup(actor(p)),
    };
  };

  /** Counted by the database rather than fetching every class they ever sat. */
  const attendance = async (citizenId: string) => {
    const [row] = await sb.database.db.selectFrom('sb_attendance')
      .select((eb: any) => [eb.fn.countAll().as('n'), eb.fn.sum('late').as('late')])
      .where('citizen_id', '=', citizenId).execute() as { n: number | string; late: number | string | null }[];
    return { count: Number(row?.n ?? 0), late: Number(row?.late ?? 0) };
  };

  const record = async (p: SpellBoxPlayer, full: boolean): Promise<PlannerView['record']> => {
    const s = p.data.school;
    const student = p.data.stage === 'student';
    const shown = Object.entries(subjects).filter(([id, def]) => (student
      ? def.years.includes(s.year) || s.enrolled.includes(id)
      : s.owls[id] || s.newts[id] || (s.lessonsPassed[id]?.length ?? 0) > 0));
    const detention = p.metadata.get<Detention>(DETENTION_KEY);
    const seen = full ? await attendance(p.citizenId) : null;
    return {
      student,
      year: s.year,
      graduatedAt: s.graduatedAt ?? null,
      progress: student && config.progression.mode === 'auto'
        ? { count: Math.min(p.metadata.get<number>(YEAR_CLASSES_KEY) ?? 0, config.progression.classesPerYear), total: config.progression.classesPerYear } : null,
      attended: seen ? seen.count : null,
      late: seen?.late ?? 0,
      detention: detention ? { reason: detention.reason, by: detention.by } : null,
      subjects: shown.map(([id, def]) => {
        const lessons = def.lessons.filter((l) => l.year <= s.year);
        const passed = s.lessonsPassed[id] ?? [];
        const enrolled = s.enrolled.includes(id);
        return {
          id, label: subj(p, id), core: !!def.core, enrolled,
          passed: lessons.filter((l) => passed.includes(l.id)).length, total: lessons.length,
          next: student && enrolled ? lessonLabel(p, id, classes.nextLesson(p, id)?.id) : null,
          owl: s.owls[id] ?? null, newt: s.newts[id] ?? null,
          canEnroll: student && !enrolled && def.years.includes(s.year),
        };
      }).sort((a, b) => Number(b.enrolled) - Number(a.enrolled) || a.label.localeCompare(b.label)),
      practise: student ? classes.learning.waiting(p).map(([subject, id]) => ({ id, label: lessonLabel(p, subject, id) ?? id, spell: subjects[subject]?.lessons.find((l) => l.id === id)?.grantsSpell ?? id })) : [],
      spells: [...(p.metadata.get<string[]>('spells') ?? [])],
      lessons: Object.values(s.lessonsPassed).reduce((n, list) => n + list.length, 0),
    };
  };

  const staff = (p: SpellBoxPlayer): PlannerView['staff'] => {
    const a = actor(p);
    if (!actions.can.staff(a)) return null;
    const teach = actions.can.teach(a);
    const patrol = actions.can.patrol(a);
    const at = time();
    const houseOf = (x: SpellBoxPlayer) => x.data.school.house;
    const everyone = sb.getPlayers().filter((x) => x.data.stage === 'student' && x.citizenId !== p.citizenId);
    const out = patrol ? actions.outOfBed(a) : null;
    return {
      teach,
      patrol,
      cup: actions.can.cup(a),
      maxPoints: actions.can.maxPoints(a),
      subjects: teach ? Object.entries(subjects).map(([id, def]) => ({
        id, label: subj(p, id),
        lessons: def.lessons.map((l) => ({ id: l.id, label: sb.i18n.label(p.source, `school.lesson.${id}.${l.id}`, l.label), year: l.year })),
      })).sort((x, y) => x.label.localeCompare(y.label)) : [],
      running: teach ? classes.sessions().map((c) => ({
        subject: c.subject, label: subj(p, c.subject), lesson: lessonLabel(p, c.subject, c.lesson), teacher: classes.teacherOf(p, c), kind: c.kind,
        mine: c.kind === 'live' && c.teacherSource === p.source, minutes: Math.max(0, Math.round((at - c.startedAt) / 60_000)),
        seated: [...c.seats.values()].map((seat) => {
          const who = sb.getPlayerByCitizenId(seat.citizenId);
          return who ? { citizenId: seat.citizenId, name: fullName(who), house: houseOf(who), late: seat.late } : null;
        }).filter((x): x is NonNullable<typeof x> => !!x).sort((x, y) => x.name.localeCompare(y.name)),
      })).sort((x, y) => Number(y.mine) - Number(x.mine) || Number(y.kind === 'live') - Number(x.kind === 'live') || x.label.localeCompare(y.label)) : [],
      students: everyone.map((x) => ({
        citizenId: x.citizenId, name: fullName(x), house: houseOf(x), year: x.data.school.year, near: actions.near(p.source, x.source),
        session: String(sb.accounts.get(x.source)?.sessionId ?? x.source),
      })).sort((x, y) => Number(y.near) - Number(x.near) || x.name.localeCompare(y.name)),
      curfew: school.day().enabled && school.day().kind === 'curfew',
      outOfBed: out?.ok ? out.students.map((x) => ({ citizenId: x.citizenId, name: fullName(x), house: houseOf(x) })) : [],
      detentions: patrol ? everyone.flatMap((x) => {
        const d = x.metadata.get<Detention>(DETENTION_KEY);
        return d ? [{ citizenId: x.citizenId, name: fullName(x), house: houseOf(x), reason: d.reason, by: d.by }] : [];
      }) : [],
    };
  };

  const viewFor = async (p: SpellBoxPlayer, wanted: string | undefined): Promise<PlannerView> => {
    const s = p.data.school;
    const student = p.data.stage === 'student';
    const staffView = staff(p);
    let tab: PlannerTab = (PLANNER_TABS as readonly string[]).includes(wanted ?? '') ? wanted as PlannerTab : 'timetable';
    if (tab === 'staff' && !staffView) tab = 'timetable';
    const slot = day.at(time());
    return {
      tab,
      houses: Object.fromEntries(HOUSES.map((h) => [h, p.t(`core.house.${h}`)])),
      me: {
        citizenId: p.citizenId, name: fullName(p), house: s.house, year: s.year, student,
        section: student && config.day.enabled ? classes.sectionName(p, classes.sectionOf(p)) : null,
        roles: [...s.roles],
      },
      day: { enabled: config.day.enabled, kind: slot.kind, minute: slot.gameMinute, perSecond: slot.minutesPerSecond, endsInMs: slot.end - time() },
      timetable: timetable(p),
      cup: await cupView(p),
      record: await record(p, tab === 'record'),
      staff: staffView,
    };
  };

  /* ---------------- opening it, and keeping it fresh ---------------- */

  /** Opens the planner on a tab. False when this player has no planner page (the caller falls back to chat). */
  const open = async (p: SpellBoxPlayer, tab: string = 'timetable', extra: Record<string, unknown> = {}): Promise<boolean> => {
    if (!hasScreen(p.source)) return false;
    const view = await viewFor(p, tab);
    if (sb.getPlayer(p.source)?.citizenId !== p.citizenId) return false;
    watching.set(p.source, view.tab);
    p.push('school:open', { view, ...extra });
    return true;
  };

  const due = new Set<number>();
  const refresh = (source: number) => {
    if (!watching.has(source) || due.has(source)) return;
    due.add(source);
    setTimeout(() => {
      due.delete(source);
      const p = sb.getPlayer(source);
      const tab = watching.get(source);
      if (!p || !tab) return;
      void viewFor(p, tab).then((view) => { if (watching.has(source)) p.push('school:update', view); }).catch((e: Error) => log.error('refreshing a school planner failed', e));
    }, 150);
  };
  const refreshAll = () => { for (const source of watching.keys()) refresh(source); };

  let lastSlot = '';
  /** A new slot of the day: every open planner gets the new timetable. Called with the school day's tick. */
  const tick = () => {
    if (!watching.size) return;
    const key = day.at(time()).key;
    if (key === lastSlot) return;
    lastSlot = key;
    refreshAll();
  };

  sb.on('player:unloaded', (_citizenId: string, source: number) => { watching.delete(source); screens.delete(source); });
  sb.on('account:disconnected', (source: number) => { watching.delete(source); screens.delete(source); });
  sb.on('school:classStarted', refreshAll);
  sb.on('school:classEnded', refreshAll);
  sb.on('school:houseCupWon', () => { pastCups = null; refreshAll(); });
  for (const event of ['player:lessonPassed', 'player:examRecorded', 'player:yearAdvanced', 'player:sorted', 'player:stageChanged'] as const) {
    sb.on(event, (p: SpellBoxPlayer) => refresh(p.source));
  }

  /* ---------------- callbacks from the page ---------------- */

  const answer = async (p: SpellBoxPlayer, r: Done | { ok: true; message?: string } | { ok: false; reason: string }, tab?: string, close = false): Promise<PlannerAnswer> => {
    // `p` is how they were when the call came in; the view shows them after it.
    const view = await viewFor(sb.getPlayer(p.source) ?? p, tab ?? watching.get(p.source) ?? 'timetable');
    if (watching.has(p.source)) watching.set(p.source, view.tab);
    if (!r.ok) return { ok: false, reason: r.reason, view };
    if (close) watching.delete(p.source);
    return { ok: true, ...(r.message ? { message: r.message } : {}), view, ...(close ? { close: true } : {}) };
  };

  const field = (v: unknown, key: string) => (v as Record<string, unknown> | null)?.[key];
  const str = (v: unknown, key: string, max = 64, pattern?: RegExp): string => {
    const s = field(v, key);
    if (typeof s !== 'string' || !s || s.length > max || (pattern && !pattern.test(s))) throw new Error(`bad ${key}`);
    return s;
  };
  const optional = (v: unknown, key: string, max = 64, pattern?: RegExp): string => {
    const s = field(v, key);
    if (s === undefined || s === null || s === '') return '';
    return str(v, key, max, pattern);
  };
  const text = (v: unknown, key: string, max: number): string => {
    const s = field(v, key);
    if (s === undefined || s === null) return '';
    if (typeof s !== 'string' || s.length > max) throw new Error(`bad ${key}`);
    return s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  };
  const citizen = (v: unknown) => str(v, 'citizenId', 32, CITIZEN);
  const opts = <T>(validate: (v: unknown) => T, perSecond = 6) => ({ validate, perSecond });
  /** The student a staff action is about. They have to be in play. */
  const pupil = (p: SpellBoxPlayer, citizenId: string): SpellBoxPlayer | Done => sb.getPlayerByCitizenId(citizenId) ?? { ok: false, reason: tr(p, 'staff.notHere') };
  const isDone = (x: SpellBoxPlayer | Done): x is Done => 'ok' in x;

  if (enabled) {
    // The client says its planner page is loaded; from then on the info commands open it.
    sb.callbacks.register('sb-school:screen', (p) => { screens.add(p.source); return { ok: true, key: config.planner.key }; }, { perSecond: 2 });
    sb.callbacks.register('sb-school:open', async (p, i: { tab: string }) => {
      screens.add(p.source);
      const view = await viewFor(p, i.tab || watching.get(p.source) || 'timetable');
      watching.set(p.source, view.tab);
      return { ok: true, view };
    }, opts((v) => ({ tab: optional(v, 'tab', 12, ID) }), 4));
    sb.callbacks.register('sb-school:view', async (p, i: { tab: string }) => answer(p, { ok: true }, i.tab), opts((v) => ({ tab: str(v, 'tab', 12, ID) }), 8));
    sb.callbacks.register('sb-school:close', (p) => { watching.delete(p.source); return { ok: true }; });

    /* ---- students ---- */
    sb.callbacks.register('sb-school:route', async (p, i: { place: string }) => answer(p, actions.route(p, i.place)), opts((v) => ({ place: str(v, 'place', 64, ID) })));
    sb.callbacks.register('sb-school:routeOff', async (p) => { school.clearGuide(p); return answer(p, { ok: true }); }, { perSecond: 4 });
    sb.callbacks.register('sb-school:guidance', async (p, i: { on: boolean }) => answer(p, actions.guidance(p, i.on)), opts((v) => ({ on: field(v, 'on') === true })));
    sb.callbacks.register('sb-school:pointme', (p) => actions.pointMe(p), { perSecond: 2 });
    sb.callbacks.register('sb-school:attend', async (p) => {
      const r = classes.attend(p);
      return answer(p, r.ok ? { ok: true } : r);
    }, { perSecond: 2 });
    sb.callbacks.register('sb-school:enroll', async (p, i: { subject: string }) => {
      const r = school.enroll(p, i.subject);
      return answer(p, r.ok ? { ok: true, message: tr(p, 'enroll.done', { subject: subj(p, i.subject) }) } : r, 'record');
    }, opts((v) => ({ subject: str(v, 'subject', 64, ID) })));
    // Practice and study happen in the world (the wand lesson, a book in the library): the page closes for them.
    sb.callbacks.register('sb-school:practise', async (p, i: { which: string }) => {
      const r = classes.learning.practise(p, i.which || undefined);
      return answer(p, r.ok ? { ok: true } : r, 'record', r.ok);
    }, opts((v) => ({ which: optional(v, 'which', 64, ID) }), 2));
    sb.callbacks.register('sb-school:study', async (p, i: { subject: string }) => {
      const check = classes.learning.canRead(p, i.subject);
      if (!check.ok) return answer(p, check, 'record');
      void classes.learning.read(p, i.subject).then((r) => p.notify(r.ok ? tr(p, 'study.done', { lesson: r.lesson }) : r.reason, r.ok ? 'success' : 'error')).catch((e: Error) => log.error('studying from the planner failed', e));
      return answer(p, { ok: true }, 'record', true);
    }, opts((v) => ({ subject: str(v, 'subject', 64, ID) }), 2));

    /* ---- staff and prefects: the actions check who may ---- */
    sb.callbacks.register('sb-school:classStart', async (p, i: { subject: string; lesson: string }) => answer(p, actions.startClass(actor(p), i.subject, i.lesson), 'staff'),
      opts((v) => ({ subject: str(v, 'subject', 64, ID), lesson: optional(v, 'lesson', 64, ID) }), 2));
    sb.callbacks.register('sb-school:classEnd', async (p, i: { subject: string; pass: boolean }) => answer(p, actions.endClass(actor(p), i.subject, i.pass), 'staff'),
      opts((v) => ({ subject: str(v, 'subject', 64, ID), pass: field(v, 'pass') === true }), 2));
    sb.callbacks.register('sb-school:present', async (p, i: { citizenId: string; subject: string }) => {
      const t = pupil(p, i.citizenId);
      return answer(p, isDone(t) ? t : actions.markPresent(actor(p), t, i.subject), 'staff');
    }, opts((v) => ({ citizenId: citizen(v), subject: str(v, 'subject', 64, ID) })));
    sb.callbacks.register('sb-school:passLesson', async (p, i: { citizenId: string; subject: string; lesson: string }) => {
      const t = pupil(p, i.citizenId);
      return answer(p, isDone(t) ? t : actions.passLesson(actor(p), t, i.subject, i.lesson), 'staff');
    }, opts((v) => ({ citizenId: citizen(v), subject: str(v, 'subject', 64, ID), lesson: str(v, 'lesson', 64, ID) })));
    sb.callbacks.register('sb-school:award', async (p, i: { citizenId: string; points: number; reason: string }) => {
      const t = pupil(p, i.citizenId);
      return answer(p, isDone(t) ? t : actions.points(actor(p), t, i.points, i.reason), 'staff');
    }, opts((v) => {
      const points = field(v, 'points');
      if (typeof points !== 'number' || !Number.isInteger(points) || Math.abs(points) > 100_000) throw new Error('bad points');
      return { citizenId: citizen(v), points, reason: text(v, 'reason', 160) };
    }));
    sb.callbacks.register('sb-school:detention', async (p, i: { citizenId: string; reason: string }) => {
      const t = pupil(p, i.citizenId);
      return answer(p, isDone(t) ? t : actions.detention(actor(p), t, i.reason), 'staff');
    }, opts((v) => ({ citizenId: citizen(v), reason: text(v, 'reason', 200) }), 3));
    sb.callbacks.register('sb-school:detentionClear', async (p, i: { citizenId: string }) => {
      const t = pupil(p, i.citizenId);
      return answer(p, isDone(t) ? t : actions.clearDetention(actor(p), t), 'staff');
    }, opts((v) => ({ citizenId: citizen(v) }), 3));
    sb.callbacks.register('sb-school:cupEnd', async (p) => {
      if (!actions.can.cup(actor(p))) return answer(p, { ok: false, reason: p.t('core.commands.noPermission') }, 'cup');
      const r = await cup.end(fullName(p));
      return answer(p, { ok: true, message: tr(p, 'staff.termOver', { houses: r.winners.map((h) => p.t(`core.house.${h}`)).join(' & ') }) }, 'cup');
    }, { perSecond: 1 });
  }

  return {
    open,
    hasScreen,
    refresh,
    refreshAll,
    tick,
    viewFor,
    /** The key the planner opens with by default, and whether the screen is on at all. For the client. */
    hello: (p: SpellBoxPlayer) => p.push('sb-school:planner', { enabled, key: config.planner.key }),
    /** A player's planner page came up (tests, and the client's handshake). */
    seen: (source: number) => { if (enabled) screens.add(source); },
  };
}

export type Planner = ReturnType<typeof createPlanner>;
