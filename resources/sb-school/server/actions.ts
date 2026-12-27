import type { SpellBoxPlayer, SpellBoxSchoolApi, SpellBoxServerApi, SubjectDefinition, TranslationVars } from '@spellbox/sdk';
import { GUIDANCE_KEY, type Classes, type SchoolWorld } from './classes.js';
import type { SchoolConfig } from './config.js';
import { commonRoomOf } from './defaults.js';
import type { PlacesApi } from './places.js';

/** Where an active detention lives on the character. */
export const DETENTION_KEY = 'school:detention';
export interface Detention { reason: string; by: string; at: string }

/** Who is doing it: a connected player, with their character when one is in play (staff commands work without). */
export interface Actor { source: number; player?: SpellBoxPlayer | undefined }

export type Done = { ok: true; message: string } | { ok: false; reason: string };

/** How close counts as "nearby" on the staff page's student list, in cm. */
const NEAR_CM = 3000;

/**
 * What staff, prefects and students do at school, each in one place. The chat commands, the school
 * planner and the 3rd eye all call these, so the checks (who may, how many points, which class) are
 * the same whichever way someone asks. Everything is said in the asker's own language.
 */
export function createActions(deps: {
  sb: SpellBoxServerApi;
  school: SpellBoxSchoolApi;
  config: SchoolConfig;
  subjects: Record<string, SubjectDefinition>;
  classes: Classes;
  places: PlacesApi;
  world?: SchoolWorld | undefined;
}) {
  const { sb, school, config, subjects, classes, places, world } = deps;
  const tx = (source: number, key: string, vars?: TranslationVars) => sb.i18n.t(source, `school.${key}`, vars);
  const no = (source: number, key: string, vars?: TranslationVars): Done => ({ ok: false, reason: tx(source, key, vars) });
  const yes = (source: number, key: string, vars?: TranslationVars): Done => ({ ok: true, message: tx(source, key, vars) });
  const denied = (source: number): Done => ({ ok: false, reason: sb.i18n.t(source, 'core.commands.noPermission') });
  const subj = (source: number, id: string) => sb.i18n.label(source, `school.subject.${id}`, subjects[id]?.label ?? id);
  const room = (source: number, id: string) => sb.i18n.label(source, `school.place.${id}`, places.label(id));
  const houseIn = (source: number, h: string) => sb.i18n.t(source, `core.house.${h}`);
  const fullName = (p: SpellBoxPlayer) => `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`;
  const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;

  const can = {
    teach: (a: Actor) => sb.permissions.has(a.source, 'school.teach'),
    points: (a: Actor) => sb.permissions.has(a.source, 'school.points'),
    cup: (a: Actor) => sb.permissions.has(a.source, 'school.housecup'),
    prefect: (a: Actor) => !!a.player && school.isPrefect(a.player),
    /** Prefects and staff walk the corridors and hand out detention. */
    patrol: (a: Actor) => can.teach(a) || can.prefect(a),
    /** The most points this person may give or take at once. 0: none at all. */
    maxPoints: (a: Actor) => (can.points(a) ? config.maxPointsPerAward : can.prefect(a) ? config.prefects.maxPoints : 0),
    /** Anything on the staff page at all. */
    staff: (a: Actor) => can.teach(a) || can.points(a) || can.prefect(a) || can.cup(a),
  };

  const near = (a: number, b: number) => {
    const x = world?.where(a);
    const y = world?.where(b);
    return !!x && !!y && Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z) <= NEAR_CM;
  };

  const actions = {
    can,
    near,

    /* ---------------- house points ---------------- */

    /** Staff with `school.points` give or take up to `maxPointsPerAward`. What /points does. */
    staffPoints(a: Actor, target: SpellBoxPlayer, n: number, reason: string): Done {
      if (!can.points(a)) return denied(a.source);
      if (!Number.isInteger(n) || n === 0) return no(a.source, 'staff.pointsUsage');
      if (Math.abs(n) > config.maxPointsPerAward) return no(a.source, 'staff.pointsMax', { count: config.maxPointsPerAward });
      const r = school.awardPoints(target, n, reason.trim().slice(0, 120) || target.t('school.points.noReason'));
      return r.ok ? yes(a.source, 'prefect.done', { house: houseIn(a.source, target.data.school.house), points: signed(n) }) : r;
    },

    /** A prefect gives or takes a few points, never their own. What /prefect does. */
    prefectPoints(a: Actor, target: SpellBoxPlayer, n: number, reason: string): Done {
      const p = a.player;
      if (!p || !school.isPrefect(p)) return no(a.source, 'prefect.only');
      if (target.citizenId === p.citizenId) return no(a.source, 'prefect.self');
      if (!Number.isInteger(n) || n === 0) return no(a.source, 'prefect.usage');
      if (Math.abs(n) > config.prefects.maxPoints) return no(a.source, 'prefect.max', { count: config.prefects.maxPoints });
      const why = reason.trim().slice(0, 120) || target.t('school.points.noReason');
      const r = school.awardPoints(target, n, target.t('school.points.byPrefect', { reason: why, name: fullName(p) }));
      return r.ok ? yes(a.source, 'prefect.done', { house: houseIn(a.source, target.data.school.house), points: signed(n) }) : r;
    },

    /** Whichever of the two this person is allowed: staff first, else prefect. The planner and the 3rd eye use it. */
    points(a: Actor, target: SpellBoxPlayer, n: number, reason: string): Done {
      return can.points(a) ? actions.staffPoints(a, target, n, reason) : actions.prefectPoints(a, target, n, reason);
    },

    /* ---------------- detention and patrols ---------------- */

    detention(a: Actor, target: SpellBoxPlayer, reason: string): Done {
      if (!can.patrol(a)) return no(a.source, 'detention.notAllowed');
      const why = reason.trim().slice(0, 160);
      if (!why) return no(a.source, 'detention.usage');
      if (target.data.stage !== 'student') return no(a.source, 'detention.studentsOnly');
      const by = a.player ? fullName(a.player) : 'staff';
      target.metadata.set(DETENTION_KEY, { reason: why, by, at: new Date().toISOString() } satisfies Detention);
      target.notify(target.t('school.detention.given', { reason: why }), 'error');
      return yes(a.source, 'detention.done', { name: target.data.charinfo.firstName });
    },

    clearDetention(a: Actor, target: SpellBoxPlayer): Done {
      if (!can.teach(a)) return no(a.source, 'detention.staffClear');
      target.metadata.set(DETENTION_KEY, undefined);
      target.notify(target.t('school.detention.over'), 'success');
      return yes(a.source, 'detention.cleared');
    },

    /** Students out of bed after curfew, for those who patrol. */
    outOfBed(a: Actor): { ok: true; curfew: boolean; students: SpellBoxPlayer[] } | { ok: false; reason: string } {
      if (!can.patrol(a)) return { ok: false, reason: tx(a.source, 'patrol.notAllowed') };
      const students = classes.outOfBed().map((id) => sb.getPlayerByCitizenId(id)).filter((x): x is SpellBoxPlayer => !!x);
      return { ok: true, curfew: school.day().kind === 'curfew', students };
    },

    /* ---------------- teaching ---------------- */

    startClass(a: Actor, subject: string, lesson?: string): Done {
      if (!can.teach(a)) return denied(a.source);
      const r = classes.start(a.source, subject, lesson || undefined);
      return r.ok ? yes(a.source, 'staff.classStarted', { subject: subj(a.source, subject) }) : r;
    },

    endClass(a: Actor, subject: string, pass: boolean): Done {
      if (!can.teach(a)) return denied(a.source);
      const r = classes.end(subject, pass);
      if (!r.ok) return no(a.source, 'teach.notRunning', { subject: subj(a.source, subject) });
      return yes(a.source, pass ? 'staff.classEndedPassed' : 'staff.classEnded', { present: r.present, passed: r.passed });
    },

    /** Marks a student present in a running class, wherever they stand. */
    markPresent(a: Actor, target: SpellBoxPlayer, subject: string): Done {
      if (!can.teach(a)) return denied(a.source);
      const r = classes.present(target, subject, a.source);
      return r.ok ? yes(a.source, 'staff.markedPresent', { name: target.data.charinfo.firstName, subject: subj(a.source, subject) }) : r;
    },

    /** The class this professor could mark someone present in: their own live one first. */
    classFor(a: Actor, target: SpellBoxPlayer): string | null {
      const running = classes.sessions().filter((s) => target.data.school.enrolled.includes(s.subject) && !s.seats.has(target.citizenId));
      return (running.find((s) => s.kind === 'live' && s.teacherSource === a.source) ?? running.find((s) => s.kind === 'live') ?? running.find((s) => classes.sessionFor(target)?.id === s.id))?.subject ?? null;
    },

    passLesson(a: Actor, target: SpellBoxPlayer, subject: string, lessonId: string): Done {
      if (!can.teach(a)) return denied(a.source);
      const r = school.passLesson(target, subject, lessonId);
      if (!r.ok) return r;
      const lesson = subjects[subject]?.lessons.find((l) => l.id === lessonId);
      target.notify(target.t('school.learn.lessonPassed', { lesson: lesson ? sb.i18n.label(target.source, `school.lesson.${subject}.${lesson.id}`, lesson.label) : lessonId }), 'success');
      return yes(a.source, 'staff.lessonPassed');
    },

    /* ---------------- finding the way ---------------- */

    /** The place Point Me would point at: where the route leads, else the next class. */
    pointMe(p: SpellBoxPlayer): { ok: true; x: number; y: number; z: number; label: string } | { ok: false; reason: string } {
      const target = classes.guide.target(p)?.place ?? classes.nextClass(p)?.place;
      const spot = target ? places.get(target) : undefined;
      if (!spot?.position) return { ok: false, reason: target ? tx(p.source, 'pointme.unmarked', { place: room(p.source, target) }) : tx(p.source, 'pointme.nowhere') };
      return { ok: true, ...spot.position, label: room(p.source, target!) };
    },

    /** The gold route to a place: "next" (their next class), "common" (their common room) or a place id. */
    route(p: SpellBoxPlayer, where: string): Done {
      if (where === 'next') {
        const next = classes.nextClass(p);
        if (!next) return no(p.source, 'route.nothing');
        const r = school.guide(p, next.place);
        return r.ok ? yes(p.source, 'route.to', { place: room(p.source, next.place) }) : r;
      }
      const id = where === 'common' ? commonRoomOf(p.data.school.house) : where;
      const r = school.guide(p, id);
      return r.ok ? yes(p.source, 'route.to', { place: room(p.source, id) }) : r;
    },

    /** Automatic routes at every bell, on or off. */
    guidance(p: SpellBoxPlayer, on: boolean): Done {
      if (on) { p.metadata.set(GUIDANCE_KEY, undefined); return yes(p.source, 'route.on'); }
      p.metadata.set(GUIDANCE_KEY, false);
      school.clearGuide(p);
      return yes(p.source, 'route.off');
    },
  };
  return actions;
}

export type Actions = ReturnType<typeof createActions>;
