import type { GearSlot } from '@spellbox/sdk';

/** The six slots the game itself dresses. `wand` is handled through the wand's style. */
export type ClothSlot = Exclude<GearSlot, 'wand'>;
export const CLOTH_SLOTS: readonly ClothSlot[] = ['head', 'face', 'neck', 'hands', 'back', 'outfit'];

export interface Spot { x: number; y: number; z: number; area: string }

export interface Worn {
  /** GearID per slot, null for an empty one. */
  gear: Record<ClothSlot, string | null>;
  /** The wand's style, '' when the game hasn't said yet. */
  wand: string;
}

/**
 * The bits of ArcaneMP sb-inventory uses. main.ts fills it in with the real game; tests use a
 * pretend one. Everything takes the game's connection number (`player.source`).
 */
export interface InventoryGame {
  /** Where the player stands, or null while they load or travel. */
  where(source: number): Spot | null;
  /** What the game says they wear right now, or null before their game has reported it. */
  worn(source: number): Worn | null;
  /**
   * Makes the player wear exactly this, and own no other clothing in the game's own inventory, so
   * nothing can be put on from the game's menus. Resolves with problems the game reported, if any.
   */
  dress(source: number, gear: Record<ClothSlot, string | null>, wand: string | null): Promise<string[]>;
  /** false: worn gear is looks only (no offence, defence or traits). true: the game's own stats. */
  setGearStats(source: number, on: boolean): void;
  /** Their game reported a gear change (from our dress, or from anything else). */
  onGearChanged(handler: (source: number) => void): void;
  /** Every gear id the game knows, for /gearids. Empty when the game can't list them. */
  gearIds(): string[];
}
