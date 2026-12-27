/*
 * What the server sends the school planner page: plain data, already in the player's language.
 * The page (ui/app.ts) draws it and nothing more; times are "milliseconds from now" so the page's
 * own clock can count them down.
 */

export const PLANNER_TABS = ['timetable', 'cup', 'record', 'staff'] as const;
export type PlannerTab = typeof PLANNER_TABS[number];

export interface PlannerRow {
  key: string;
  kind: 'class' | 'lunch' | 'free' | 'curfew';
  /** Castle time at the start: "08:45". */
  time: string;
  startsInMs: number;
  endsInMs: number;
  /** on now, the next lesson of theirs, or further off. */
  state: 'now' | 'next' | 'later';
  /** Their lesson in this slot (a name), or null. */
  subject: string | null;
  subjectId: string | null;
  /** Where it is, as a name. */
  place: string | null;
  /** The topic, or who's teaching. */
  detail: string | null;
  seated: boolean;
}

export interface PlannerStudent { citizenId: string; name: string; house: string; year: number; near: boolean; session: string }

export interface PlannerView {
  tab: PlannerTab;
  /** The four houses' names in the player's language. */
  houses: Record<string, string>;
  me: { citizenId: string; name: string; house: string; year: number; student: boolean; section: string | null; roles: string[] };
  day: { enabled: boolean; kind: 'class' | 'lunch' | 'free' | 'curfew'; minute: number; perSecond: number; endsInMs: number };
  timetable: {
    rows: PlannerRow[];
    /** The hero card: the class to be at now, or the next one. */
    next: { label: string; place: string; startsInMs: number; now: boolean; seated: boolean; topic: string | null; marked: boolean } | null;
    /** Where the gold route leads right now, if one is showing. */
    route: string | null;
    /** Automatic routes at each bell. */
    guidance: boolean;
    /** Other places to be shown the way to. */
    places: { id: string; label: string; icon: string }[];
    specials: string[];
    teaching: { subject: string; teacher: string }[];
  };
  cup: {
    standings: { house: string; points: number }[];
    mine: { house: string; term: number; allTime: number } | null;
    recent: { house: string; name: string; points: number; reason: string; agoMs: number; mine: boolean }[];
    past: { winners: string[]; date: string; points: number }[];
    canEnd: boolean;
  };
  record: {
    student: boolean;
    year: number;
    graduatedAt: string | null;
    progress: { count: number; total: number } | null;
    attended: number | null;
    late: number;
    detention: { reason: string; by: string } | null;
    subjects: {
      id: string; label: string; core: boolean; enrolled: boolean; passed: number; total: number;
      /** The next lesson to learn, as a name. */
      next: string | null; owl: string | null; newt: string | null; canEnroll: boolean;
    }[];
    practise: { id: string; label: string; spell: string }[];
    spells: string[];
    lessons: number;
  };
  staff: null | {
    teach: boolean;
    patrol: boolean;
    cup: boolean;
    maxPoints: number;
    subjects: { id: string; label: string; lessons: { id: string; label: string; year: number }[] }[];
    running: { subject: string; label: string; lesson: string | null; teacher: string; kind: 'auto' | 'live'; mine: boolean; minutes: number; seated: { citizenId: string; name: string; house: string; late: boolean }[] }[];
    students: PlannerStudent[];
    curfew: boolean;
    outOfBed: { citizenId: string; name: string; house: string }[];
    detentions: { citizenId: string; name: string; house: string; reason: string; by: string }[];
  };
}

/** What every page action gets back: how it went, and a fresh view. */
export type PlannerAnswer = { ok: boolean; message?: string; reason?: string; view: PlannerView; close?: boolean };
