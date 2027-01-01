/* =====================================================================================
 * sb-wizengamot (server): the court. Kept in its own file so it can be read in one go.
 * ===================================================================================== */

import type { AurorCase, SpellBoxPlayer } from './api.js';
import type { Result } from './types.js';

declare const Imports: { get(resourceName: string): Record<string, unknown> | undefined };

/**
 * What someone can do at the Wizengamot. `record`, `prosecute`, `preside` and `overturn` come with
 * grades of the court's own job, `defend` with the advocates' job, and `refer` with an sb-auror
 * power (officers send their arrests up for trial).
 */
export type CourtPower = 'record' | 'prosecute' | 'preside' | 'overturn' | 'defend' | 'refer';

/** Where a hearing has got to. The presiding witch or wizard moves it along. */
export type CourtStage = 'opening' | 'plea' | 'prosecution' | 'defence' | 'closing' | 'deliberation';

/** How a case ended. Trials end guilty, not guilty, dismissed or withdrawn; appeals upheld (the conviction stands) or overturned. */
export type CourtVerdict = 'guilty' | 'not_guilty' | 'dismissed' | 'withdrawn' | 'upheld' | 'overturned';

export interface CourtParty { citizenId: string; name: string }

/** A case before the Wizengamot. Money in Knuts. */
export interface CourtCase {
  /** What everyone quotes: T-7KQ2MX. */
  ref: string;
  /** A trial on charges, or an appeal against an sb-auror case file. */
  kind: 'trial' | 'appeal';
  citizenId: string;
  accused: string;
  /** Charge ids from sb-auror's config `charges`. For an appeal, the charges on the case appealed. */
  charges: string[];
  /** The prosecution's statement, or the grounds of an appeal. */
  summary: string;
  filedBy: string;
  filedByCitizenId: string | null;
  /** The sb-auror case an appeal is against (C-7KQ2MX). */
  sourceCaseRef: string | null;
  prosecutor: CourtParty | null;
  /** Null while the accused speaks for themselves. */
  defender: CourtParty | null;
  /** Who presided (or is presiding). */
  judge: string | null;
  plea: 'guilty' | 'not_guilty' | null;
  /** `session` while it's being heard. */
  status: 'filed' | 'session' | 'closed';
  stage: CourtStage | null;
  /** The courtroom it's listed (or being heard) in. */
  room: string | null;
  /** When the hearing is listed for, if the scribe set a time. */
  hearingAt: string | null;
  /** When the accused was last summoned. */
  summonedAt: string | null;
  verdict: CourtVerdict | null;
  /** The charges that stuck. */
  convicted: string[];
  sentence: { outcome: AurorCase['outcome']; fine: number; minutes: number } | null;
  /** The sb-auror case file the sentence went on. */
  aurorCaseRef: string | null;
  /** What the bench said when it closed. */
  judgment: string;
  createdAt: string;
  closedAt: string | null;
}

/** Something put before the court: a statement, or an item from the Auror Office's evidence locker. */
export interface CourtExhibit {
  /** X-7KQ2MX */
  ref: string;
  caseRef: string;
  side: 'prosecution' | 'defence';
  title: string;
  body: string;
  /** The sb-auror evidence reference (E-7KQ2MX) when it's something from the locker. */
  lockerRef: string | null;
  addedBy: string;
  at: string;
  /** Null until the bench rules on it. */
  ruling: 'admitted' | 'struck' | null;
}

/** One line of the court record. `kind` says what happened; `text` is what was said or written, when there is any. */
export interface CourtEntry {
  caseRef: string;
  at: string;
  speaker: string;
  kind: string;
  text: string;
  /** Names and numbers the line needs (a stage, a ruling, a count). */
  vars: Record<string, string | number>;
}

/** A hearing going on right now. */
export interface CourtSession {
  room: string;
  roomLabel: string;
  caseRef: string;
  judge: CourtParty;
  stage: CourtStage;
  startedAt: string;
  /** The accused isn't there: it's being heard without them. */
  absent: boolean;
  /** The chains of the chair are on. */
  chained: boolean;
}

export type CourtCaseResult = { ok: true; case: CourtCase } | { ok: false; reason: string };

/**
 * What `getWizengamot()` returns: the `wizengamot` export of sb-wizengamot. Calls that take `by`
 * check that player's powers and duty. Leave `by` out and your resource is trusted.
 */
export interface SpellBoxWizengamotApi {
  /** What this player can do at court right now. */
  powers(player: SpellBoxPlayer): CourtPower[];
  can(player: SpellBoxPlayer, power: CourtPower): boolean;
  /** Puts someone up for trial. `as` is the name on the file when there's no `by`. */
  file(input: { citizenId: string; charges: string[]; summary?: string; by?: SpellBoxPlayer; as?: string }): Promise<CourtCaseResult>;
  /** Lodges an appeal against an sb-auror case. With `by`, only the person convicted or an advocate can, and the fee is taken. An advocate (or a resource) names whose case it is with `citizenId`. */
  appeal(input: { caseRef: string; grounds: string; citizenId?: string; by?: SpellBoxPlayer }): Promise<CourtCaseResult>;
  get(ref: string): Promise<CourtCase | undefined>;
  /** Everything waiting to be heard or being heard, oldest first. */
  docket(): Promise<CourtCase[]>;
  /** One character's cases, newest first. */
  casesFor(citizenId: string): Promise<CourtCase[]>;
  exhibits(ref: string): Promise<CourtExhibit[]>;
  transcript(ref: string): Promise<CourtEntry[]>;
  /** Hearings going on right now. */
  sessions(): CourtSession[];
  /** Throws a case out without a hearing. */
  dismiss(ref: string, reason: string, by?: SpellBoxPlayer): Promise<Result>;
}

declare module './api.js' {
  interface SpellBoxEvents {
    /** sb-wizengamot: a case was put on the docket (a trial, or an appeal). */
    'wizengamot:filed': [courtCase: CourtCase];
    /** sb-wizengamot: a hearing opened, or was adjourned without a verdict. */
    'wizengamot:session': [courtCase: CourtCase, what: 'opened' | 'adjourned'];
    /** sb-wizengamot: the hearing moved on to another stage. */
    'wizengamot:stage': [courtCase: CourtCase, stage: CourtStage];
    /** sb-wizengamot: the accused answered the charges. */
    'wizengamot:plea': [courtCase: CourtCase, plea: 'guilty' | 'not_guilty'];
    /** sb-wizengamot: a case closed. `verdict` says how. */
    'wizengamot:closed': [courtCase: CourtCase];
  }
}

/** sb-wizengamot on the server, or undefined when the server doesn't run it. */
export function getWizengamot(): SpellBoxWizengamotApi | undefined {
  try { return Imports.get('sb-wizengamot')?.wizengamot as SpellBoxWizengamotApi | undefined; } catch { return undefined; }
}
