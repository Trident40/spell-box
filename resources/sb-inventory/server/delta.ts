/*
 * Satchel updates as changes, not whole screens.
 *
 * A full view carries every item with every picture address it might load from, and a clothing
 * item alone can list a dozen of those. Sending all of that back after every drag adds up fast,
 * so a screen that asks for it gets only what changed since the last thing it was sent: the slots
 * that differ, the sockets that differ, and the few numbers that moved. Picture lists are left off
 * an item once the screen has seen them for that item.
 *
 * Pure functions only: the server diffs with these and the client merges with the same file.
 */

/** The bits of a view this file needs to know about. Everything else is passed through as is. */
export interface DeltaItem { slot: number; name: string; icons?: string[]; [k: string]: unknown }
export interface DeltaSide { key: string; size: number; items: DeltaItem[]; weight: number; [k: string]: unknown }
export interface DeltaView {
  rev?: number;
  satchel: { size: number; items: DeltaItem[]; weight: number; maxWeight: number };
  equipment: Record<string, DeltaItem | null>;
  side: DeltaSide | null;
  [k: string]: unknown;
}

export interface ListChange { set: DeltaItem[]; clear: number[] }

export interface ViewDelta {
  rev: number;
  /** The rev this applies on top of. A screen holding anything else asks for a full view instead. */
  base: number;
  satchel?: { size: number; weight: number; maxWeight: number };
  items?: ListChange;
  equipment?: Record<string, DeltaItem | null>;
  /** A different side panel altogether (or none): sent whole. */
  side?: DeltaSide | null;
  /** The same side panel with some slots changed. */
  sideItems?: ListChange & { weight: number };
  /** Any other top-level field that changed (purse, nearby, people...). */
  rest?: Record<string, unknown>;
}

/** What was last sent to one screen, kept as one string per slot so comparing is cheap. */
export interface Snapshot {
  rev: number;
  satchelHead: string;
  satchel: Map<number, string>;
  equipment: Map<string, string>;
  sideHead: string | null;
  side: Map<number, string>;
  sideWeight: number | null;
  rest: Map<string, string>;
  /** Picture lists the screen already holds, by item name. */
  icons: Map<string, string>;
}

const LISTED = new Set(['rev', 'satchel', 'equipment', 'side']);
const iconKey = (i: DeltaItem) => (i.icons ?? []).join('\n');
const sig = (i: DeltaItem | null) => (i ? JSON.stringify(i) : '');
const bySlot = (items: DeltaItem[]) => new Map(items.map((i) => [i.slot, sig(i)]));
const sideHead = (s: DeltaSide | null) => {
  if (!s) return null;
  const { items: _items, weight: _weight, ...head } = s;
  return JSON.stringify(head);
};

function remember(icons: Map<string, string>, items: Iterable<DeltaItem | null>) {
  for (const i of items) if (i) icons.set(i.name, iconKey(i));
}

/** The snapshot for a full view that has just been sent. */
export function snapshot(v: DeltaView, rev: number): Snapshot {
  const icons = new Map<string, string>();
  remember(icons, v.satchel.items);
  remember(icons, Object.values(v.equipment));
  if (v.side) remember(icons, v.side.items);
  const rest = new Map<string, string>();
  for (const [k, val] of Object.entries(v)) if (!LISTED.has(k)) rest.set(k, JSON.stringify(val ?? null));
  const { items: _items, ...satchelHead } = v.satchel;
  return {
    rev,
    satchelHead: JSON.stringify(satchelHead),
    satchel: bySlot(v.satchel.items),
    equipment: new Map(Object.entries(v.equipment).map(([k, i]) => [k, sig(i)])),
    sideHead: sideHead(v.side),
    side: v.side ? bySlot(v.side.items) : new Map(),
    sideWeight: v.side ? v.side.weight : null,
    rest,
    icons,
  };
}

/** Leaves the picture list off an item when the screen already has the same one for that name. */
function lean(i: DeltaItem, icons: Map<string, string>): DeltaItem {
  const k = iconKey(i);
  if (icons.get(i.name) === k) { const { icons: _drop, ...rest } = i; return rest as DeltaItem; }
  icons.set(i.name, k);
  return i;
}

function listChange(was: Map<number, string>, now: DeltaItem[], icons: Map<string, string>): ListChange | null {
  const set: DeltaItem[] = [];
  const seen = new Set<number>();
  for (const i of now) {
    seen.add(i.slot);
    if (was.get(i.slot) !== sig(i)) set.push(lean(i, icons));
  }
  const clear = [...was.keys()].filter((s) => !seen.has(s));
  return set.length || clear.length ? { set, clear } : null;
}

/**
 * What changed between the snapshot and the new view. Returns the delta and the snapshot to keep
 * for next time (the old one is not touched, so a delta that never arrives costs nothing).
 */
export function diffView(prev: Snapshot, v: DeltaView, rev: number): { delta: ViewDelta; next: Snapshot } {
  const icons = new Map(prev.icons);
  const next = snapshot(v, rev);
  next.icons = icons;
  const delta: ViewDelta = { rev, base: prev.rev };

  if (next.satchelHead !== prev.satchelHead) {
    delta.satchel = { size: v.satchel.size, weight: v.satchel.weight, maxWeight: v.satchel.maxWeight };
  }
  const items = listChange(prev.satchel, v.satchel.items, icons);
  if (items) delta.items = items;

  for (const [k, i] of Object.entries(v.equipment)) {
    if (prev.equipment.get(k) !== sig(i)) (delta.equipment ??= {})[k] = i ? lean(i, icons) : null;
  }

  if (next.sideHead !== prev.sideHead) {
    delta.side = v.side ? { ...v.side, items: v.side.items.map((i) => lean(i, icons)) } : null;
  } else if (v.side) {
    const change = listChange(prev.side, v.side.items, icons);
    if (change || v.side.weight !== prev.sideWeight) {
      delta.sideItems = { ...(change ?? { set: [], clear: [] }), weight: v.side.weight };
    }
  }

  for (const [k, val] of Object.entries(v)) {
    if (LISTED.has(k)) continue;
    const s = next.rest.get(k)!;
    if (prev.rest.get(k) !== s) (delta.rest ??= {})[k] = val;
  }
  return { delta, next };
}

/** Puts picture lists back on items that came without them. */
function fill(i: DeltaItem, icons: Map<string, string[]>): DeltaItem {
  if (i.icons) { icons.set(i.name, i.icons); return i; }
  return { ...i, icons: icons.get(i.name) ?? [] };
}

function applyList(items: DeltaItem[], change: ListChange, icons: Map<string, string[]>): DeltaItem[] {
  const by = new Map(items.map((i) => [i.slot, i]));
  for (const s of change.clear) by.delete(s);
  for (const i of change.set) by.set(i.slot, fill(i, icons));
  return [...by.values()].sort((a, b) => a.slot - b.slot);
}

/** Remembers every picture list in a full view, so later deltas can leave them off. */
export function learnIcons(v: DeltaView, icons: Map<string, string[]>): void {
  const all = [...v.satchel.items, ...Object.values(v.equipment), ...(v.side?.items ?? [])];
  for (const i of all) if (i?.icons) icons.set(i.name, i.icons);
}

/**
 * The client's side: the new full view, or null when the delta doesn't follow on from what we hold
 * (then ask for a full one).
 */
export function applyDelta<V extends DeltaView>(v: V, d: ViewDelta, icons: Map<string, string[]>): V | null {
  if ((v.rev ?? -1) !== d.base) return null;
  const out = { ...v, rev: d.rev } as V;
  if (d.satchel || d.items) {
    out.satchel = { ...v.satchel, ...(d.satchel ?? {}), items: d.items ? applyList(v.satchel.items, d.items, icons) : v.satchel.items };
  }
  if (d.equipment) {
    out.equipment = { ...v.equipment };
    for (const [k, i] of Object.entries(d.equipment)) out.equipment[k] = i ? fill(i, icons) : null;
  }
  if (d.side !== undefined) out.side = d.side ? { ...d.side, items: d.side.items.map((i) => fill(i, icons)) } : null;
  else if (d.sideItems && v.side) {
    out.side = { ...v.side, weight: d.sideItems.weight, items: applyList(v.side.items, d.sideItems, icons) };
  }
  if (d.rest) Object.assign(out, d.rest);
  return out;
}
