/*
 * sb-prophet (server): the Daily Prophet. Kept in its own file; index.ts exports it with the rest.
 */
import type { Result } from './types.js';
import type { SpellBoxPlayer } from './api.js';

/** The sections a story can be filed under. */
export type ProphetSection = 'news' | 'ministry' | 'hogwarts' | 'sport' | 'society' | 'opinion' | 'notices';

/** Where a story is: being written, on the editors' desk, sent back, waiting for print, in print, turned down, or taken out of print. */
export type ProphetStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'published' | 'spiked' | 'pulled';

/** A story without its text. */
export interface ProphetArticleInfo {
  /** A short reference people can read out, like P-7KQ2M. */
  ref: string;
  headline: string;
  strap: string;
  section: ProphetSection;
  byline: string;
  /** Citizen id of the writer, or '' for a story a resource filed. */
  authorId: string;
  status: ProphetStatus;
  /** The edition it was printed in, once it has been. */
  edition: number | null;
}

export interface ProphetEditionInfo {
  number: number;
  /** The front page headline. */
  headline: string;
  publishedAt: string;
  publishedBy: string;
  /** The cover price, in Knuts. */
  price: number;
  /** Copies sold at newsstands and delivered by owl. */
  sold: number;
  /** Taken off sale by the Editor-in-Chief or server staff. */
  pulled: boolean;
  /** Its stories in page order (the ones still in print). */
  articles: ProphetArticleInfo[];
}

export interface ProphetStandInfo { id: string; label: string; area: string; x: number; y: number; z: number; reach: number }

/** A story another resource hands to the paper. The text is plain: a blank line starts a new paragraph. */
export interface ProphetWireStory {
  headline: string;
  body: string;
  strap?: string;
  section?: ProphetSection;
  /** Who it's credited to. Default "Daily Prophet staff". */
  byline?: string;
  pictures?: { url: string; caption?: string }[];
}

export interface SpellBoxProphetApi {
  /** The newest edition still on sale, or null before the first one. */
  latest(): Promise<ProphetEditionInfo | null>;
  edition(number: number): Promise<ProphetEditionInfo | null>;
  /** Editions, newest first, without their stories. */
  editions(limit?: number): Promise<Omit<ProphetEditionInfo, 'articles'>[]>;
  /** Files a story straight onto the pile for the next edition. An editor still decides whether it runs. */
  file(story: ProphetWireStory): Promise<{ ok: true; ref: string } | { ok: false; reason: string }>;
  /** Opens an edition on their screen, all of it, whether they bought it or not. Default: the newest. */
  open(player: SpellBoxPlayer, edition?: number): Promise<Result>;
  /** Puts a copy in their satchel. Default: the newest. */
  give(player: SpellBoxPlayer, edition?: number): Promise<Result>;
  /** On the paper's staff (whatever their grade, on duty or not). */
  isStaff(player: SpellBoxPlayer): boolean;
  /** What they may do in the newsroom right now: write, review, publish, manage, staff, till, mod. */
  powers(player: SpellBoxPlayer): string[];
  stands(): ProphetStandInfo[];
  /** What the next edition will cost, in Knuts. */
  price(): number;
}

declare module './api.js' {
  interface SpellBoxEvents {
    /** sb-prophet: a reporter handed a story in (or a resource filed one). */
    'prophet:submitted': [article: ProphetArticleInfo];
    /** sb-prophet: an edition went to press. */
    'prophet:published': [edition: ProphetEditionInfo];
    /** sb-prophet: a printed story (or, with `articleRef` null, a whole edition) was taken out of print. */
    'prophet:pulled': [edition: number, articleRef: string | null, reason: string];
    /** sb-prophet: someone bought a copy. `standId` is null for a delivery by owl. */
    'prophet:bought': [player: SpellBoxPlayer | null, edition: number, price: number, standId: string | null];
  }
}
