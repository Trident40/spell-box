import type { SpellBoxPlayer } from './api.js';
import type { Result } from './types.js';

/* =====================================================================================
 * sb-stmungos (server)
 * ===================================================================================== */

/** What a Healer can be allowed to do. config/stmungos.json unlocks each one at a grade per job. */
export type HealerPower = 'treat' | 'revive' | 'admit' | 'discharge' | 'records' | 'dispensary' | 'report';

/** Why someone went down: a creature or the world, another witch or wizard's curse, or nobody knows. */
export type WoundCause = 'creature' | 'curse' | 'accident';

/** Someone lying wounded right now. */
export interface MungosCasualty {
  citizenId: string;
  name: string;
  cause: WoundCause;
  /** When they fell (ISO). */
  since: string;
  /** Seconds until they're carried to the ward by themselves. */
  secondsLeft: number;
  /** Seconds until they may ask to be taken to the ward. 0 when they already can. */
  waitLeft: number;
  position: { x: number; y: number; z: number } | null;
  /** The Healer who said they're on their way, if one has. */
  claimedBy: string | null;
}

/** Someone resting in a ward bed. */
export interface MungosPatient {
  citizenId: string;
  name: string;
  /** The bed's name ("bed-1"), or null when the hospital has no beds set up. */
  bed: string | null;
  secondsLeft: number;
  since: string;
}

/** A potion (or anything else in a satchel) a Healer can treat with. */
export interface MungosRemedy {
  item: string;
  /** Share of full health it gives back, 0 to 100. */
  heal: number;
  /** Set when it can bring round someone who's down: the share of full health they stand up with, 1 to 100. */
  revive: number | null;
  /** How long giving it takes, in ms. */
  castMs: number;
  /** Who listed it: "config" for stmungos.json, otherwise the resource. */
  source: string;
}

/** One line of a patient's notes. */
export interface MungosRecord {
  /** "T-7KQ2MX". */
  ref: string;
  citizenId: string;
  patient: string;
  /** The Healer's name, "First aid: <name>" for a passer-by, or "St Mungo's" when nobody was there. */
  healer: string;
  healerCitizenId: string | null;
  kind: 'revived' | 'treated' | 'admitted' | 'discharged';
  cause: WoundCause | null;
  /** The item used, or the spell ("episkey", "rennervate"), or null. */
  remedy: string | null;
  notes: string;
  /** What the patient was billed, in Knuts. */
  fee: number;
  createdAt: string;
}

/**
 * What `getStMungos()` returns: the `stmungos` export of sb-stmungos. Calls that take `by` check
 * that Healer's powers and reach; leave `by` out and your resource is doing it (an event, a
 * potion that wears off), with no checks and no cast time.
 */
export interface SpellBoxStMungosApi {
  /** The powers this player has right now (empty off duty, or when they aren't a Healer). */
  powers(player: SpellBoxPlayer): HealerPower[];
  can(player: SpellBoxPlayer, power: HealerPower): boolean;
  /** How many Healers are on duty. */
  healersOnDuty(): number;

  /** True while they lie wounded, waiting for a Healer. */
  isWounded(player: SpellBoxPlayer): boolean;
  /** Everyone lying wounded right now. */
  casualties(): MungosCasualty[];
  /** Everyone resting in the ward right now. */
  patients(): MungosPatient[];

  /** Brings a wounded player round where they lie. `health` is the share of full health they stand up with (25 by default). */
  revive(target: SpellBoxPlayer, by?: SpellBoxPlayer, options?: { health?: number; remedy?: string }): Promise<Result>;
  /** Gives an injured (not wounded) player health back. `heal` is a share of full health; with `remedy` it comes from the remedy. */
  treat(target: SpellBoxPlayer, by?: SpellBoxPlayer, options?: { heal?: number; remedy?: string }): Promise<Result>;
  /** Takes a wounded player to a ward bed now. */
  admit(target: SpellBoxPlayer, by?: SpellBoxPlayer): Promise<Result>;
  /** Lets a resting patient out of the ward early. */
  discharge(citizenId: string, by?: SpellBoxPlayer): Promise<Result>;

  /**
   * Leaves one player's falls to the game (its own respawn) for as long as it's on: a duelling
   * club, an arena, an event. Lasts until you switch it off or they leave.
   */
  exempt(player: SpellBoxPlayer, on: boolean): void;

  /**
   * What Healers can treat with. Anything registered shows up in a Healer's treatment menu while
   * they carry it. Registrations last until sb-stmungos restarts: register again on
   * `stmungos:ready`. An item the owner listed in config/stmungos.json wins: false then.
   */
  remedies: {
    register(item: string, remedy: { heal?: number; revive?: number | null; castMs?: number; source?: string }): boolean;
    unregister(item: string): boolean;
    get(item: string): MungosRemedy | null;
    list(): MungosRemedy[];
  };

  /** A patient's notes, newest first. */
  records(citizenId: string): Promise<MungosRecord[]>;
  /** The hospital fund in Knuts (config `fees.mode` "fund"; otherwise always 0). */
  fund(): Promise<number>;
}

declare module './api.js' {
  interface SpellBoxEvents {
    /** sb-stmungos is up (again). Register your remedies here. */
    'stmungos:ready': [];
    /** sb-stmungos: someone fell and is waiting for a Healer. */
    'stmungos:wounded': [player: SpellBoxPlayer, cause: WoundCause];
    /** sb-stmungos: someone was brought round where they lay. `by` is null when a resource or staff did it. */
    'stmungos:revived': [player: SpellBoxPlayer, by: SpellBoxPlayer | null, remedy: string | null];
    /** sb-stmungos: an injured player was treated. `healed` is the share of full health given back. */
    'stmungos:treated': [player: SpellBoxPlayer, by: SpellBoxPlayer | null, remedy: string | null, healed: number];
    /** sb-stmungos: someone woke in the ward. `why` says how they got there. */
    'stmungos:admitted': [player: SpellBoxPlayer, bed: string | null, why: 'gaveUp' | 'bledOut' | 'healer' | 'returned'];
    /** sb-stmungos: someone left the ward. `early` is a Healer or staff letting them go. */
    'stmungos:discharged': [citizenId: string, early: boolean];
  }
}
