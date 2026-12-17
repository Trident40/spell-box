import type { ItemDefinition, ItemSlot } from '@spellbox/sdk';

/** Anything that holds items in numbered slots: the satchel, a trunk, a pile on the ground. */
export interface Box {
  readonly size: number;
  /** Grams; 0 means no limit. */
  readonly maxWeight: number;
  list(): ItemSlot[];
  at(slot: number): ItemSlot | null;
  take(slot: number, count?: number): ItemSlot | null;
  put(item: { name: string; count: number; metadata?: Record<string, unknown> }, slot?: number): number | null;
  move(from: number, to: number, count?: number): boolean;
}

const sameMeta = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A box kept as a plain array (trunks, stashes, the ground). Same rules as the satchel in sb-core:
 * stacks merge when name and metadata match, wearables never stack, half a stack can't swap.
 */
export class SlotList implements Box {
  constructor(
    public items: ItemSlot[],
    readonly size: number,
    readonly maxWeight: number,
    private readonly def: (name: string) => ItemDefinition | undefined,
    private readonly changed: () => void,
  ) {}

  list(): ItemSlot[] { return this.items.map((s) => ({ ...s, metadata: { ...s.metadata } })); }

  at(slot: number): ItemSlot | null {
    const s = this.items.find((x) => x.slot === slot);
    return s ? { ...s, metadata: { ...s.metadata } } : null;
  }

  take(slot: number, count?: number): ItemSlot | null {
    const s = this.items.find((x) => x.slot === slot);
    const n = count ?? s?.count ?? 0;
    if (!s || !Number.isInteger(n) || n < 1 || n > s.count) return null;
    s.count -= n;
    if (s.count === 0) this.items = this.items.filter((x) => x !== s);
    this.changed();
    return { slot, name: s.name, count: n, metadata: { ...s.metadata } };
  }

  put(item: { name: string; count: number; metadata?: Record<string, unknown> }, slot?: number): number | null {
    const def = this.def(item.name);
    const metadata = { ...(item.metadata ?? {}) };
    if (!def || !Number.isInteger(item.count) || item.count < 1) return null;
    if (!def.stack && item.count !== 1) return null;
    const target = slot
      ?? (def.stack ? this.items.find((s) => s.name === item.name && sameMeta(s.metadata, metadata))?.slot : undefined)
      ?? this.free();
    if (target === null || target === undefined || !Number.isInteger(target) || target < 1 || target > this.size) return null;
    const there = this.items.find((x) => x.slot === target);
    if (there) {
      if (!def.stack || there.name !== item.name || !sameMeta(there.metadata, metadata)) return null;
      there.count += item.count;
    } else {
      this.items.push({ slot: target, name: item.name, count: item.count, metadata });
      this.items.sort((a, b) => a.slot - b.slot);
    }
    this.changed();
    return target;
  }

  move(from: number, to: number, count?: number): boolean {
    if (from === to || !Number.isInteger(to) || to < 1 || to > this.size) return false;
    const a = this.items.find((x) => x.slot === from);
    if (!a) return false;
    const n = count ?? a.count;
    if (!Number.isInteger(n) || n < 1 || n > a.count) return false;
    const b = this.items.find((x) => x.slot === to);
    if (!b) {
      if (n === a.count) a.slot = to;
      else { a.count -= n; this.items.push({ slot: to, name: a.name, count: n, metadata: { ...a.metadata } }); }
    } else if (b.name === a.name && this.def(a.name)?.stack && sameMeta(a.metadata, b.metadata)) {
      b.count += n;
      a.count -= n;
      if (a.count === 0) this.items = this.items.filter((x) => x !== a);
    } else {
      if (n !== a.count) return false;
      b.slot = from;
      a.slot = to;
    }
    this.items.sort((x, y) => x.slot - y.slot);
    this.changed();
    return true;
  }

  private free(): number | null {
    const used = new Set(this.items.map((s) => s.slot));
    for (let i = 1; i <= this.size; i++) if (!used.has(i)) return i;
    return null;
  }
}

/** A satchel (sb-core's player.items) seen as a Box. */
export function satchelBox(items: {
  list(): ItemSlot[]; size(): number; at(slot: number): ItemSlot | null; take(slot: number, count?: number): ItemSlot | null;
  put(item: { name: string; count: number; metadata?: Record<string, unknown> }, slot?: number): number | null; move(from: number, to: number, count?: number): boolean;
}, maxWeight: number): Box {
  return {
    size: items.size(),
    maxWeight,
    list: () => items.list(),
    at: (s) => items.at(s),
    take: (s, n) => items.take(s, n),
    put: (i, s) => items.put(i, s),
    move: (a, b, n) => items.move(a, b, n),
  };
}
