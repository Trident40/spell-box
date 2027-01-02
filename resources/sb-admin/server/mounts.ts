import type { SpellBoxPlayer, SpellBoxServerApi } from '@spellbox/sdk';
import type { EditActor, EditResult } from './character.js';

/*
 * Brooms and the game's other mounts, handed out by staff.
 *
 * The game keeps brooms in its own inventory, not in the satchel, and that inventory starts empty
 * every time someone connects. So what staff gave is written on the character (MOUNTS_KEY) and put
 * back each time the character is loaded. Only mounts handed out from here are ever taken away
 * again: anything another resource gave is left alone.
 */

/** The bits of the game this needs. main.ts wires it to ArcaneMP; tests pass a pretend one. */
export interface MountWorld {
  /** Every mount the game knows (its own item ids). `type` is the game's item type, when it says. */
  list(): { id: string; type?: string }[];
  /** The mounts in this player's game inventory right now, or null when it can't be read. */
  owned(source: number): string[] | null;
  /** Puts one in their inventory and makes it the one they ride. Resolves with what went wrong, or null. */
  give(source: number, id: string): Promise<string | null>;
  take(source: number, id: string): Promise<string | null>;
}

export interface Mount { id: string; label: string; broom: boolean }

/** Character metadata: the game ids of the mounts staff gave this character. */
export const MOUNTS_KEY = 'admin:mounts';

/** "Broom_EmberDash" reads as "Ember Dash Broom"; an id with no broom in it is only spaced out. */
export function mountLabel(id: string): string {
  const words = id.replace(/^(ITEM|INV|Mount)_/i, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length > 1 && /^brooms?$/i.test(words[0]!)) words.push(words.shift()!);
  return words.map((w) => (/^[a-z]/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ') || id;
}

export interface MountKit {
  sb: SpellBoxServerApi;
  world: MountWorld | undefined;
  action(name: string, perm: string, run: (actor: EditActor, input: Record<string, unknown>) => Promise<EditResult> | EditResult): void;
  needCharacter(actor: EditActor, input: Record<string, unknown>): SpellBoxPlayer | EditResult;
  /** The staff log and the player's history (an E-... edit). */
  edited(actor: EditActor, p: SpellBoxPlayer, code: string, summary: string): Promise<void>;
  label(source: number): string;
  yes(actor: EditActor, key: string, vars?: Record<string, string | number>, data?: unknown): EditResult;
  nope(actor: EditActor, key: string, vars?: Record<string, string | number>): EditResult;
  warn(message: string): void;
}

export interface Mounts {
  /** Every mount the game knows, brooms first, for the pickers. Empty when the game can't say. */
  all(): Mount[];
  /** What staff gave this character. */
  of(p: SpellBoxPlayer): string[];
  /** A mount by its id or its name, however it was typed. */
  find(typed: string): Mount | undefined;
}

const isResult = (x: unknown): x is EditResult => typeof x === 'object' && x !== null && 'ok' in x;

export function registerMounts(k: MountKit): Mounts {
  const { sb, world, action, yes, nope, label } = k;
  let cache: Mount[] | null = null;
  const all = (): Mount[] => {
    if (cache?.length) return cache;
    let raw: { id: string; type?: string }[] = [];
    try { raw = world?.list() ?? []; } catch (e) { k.warn(`couldn't read the game's mounts: ${(e as Error).message}`); }
    cache = raw.map((m) => ({ id: m.id, label: mountLabel(m.id), broom: /broom/i.test(`${m.id} ${m.type ?? ''}`) }))
      .sort((a, b) => Number(b.broom) - Number(a.broom) || a.label.localeCompare(b.label));
    return cache;
  };
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const find = (typed: string): Mount | undefined => {
    const want = squash(typed);
    if (!want) return undefined;
    const list = all();
    return list.find((m) => squash(m.id) === want) ?? list.find((m) => squash(m.label) === want)
      ?? list.find((m) => squash(m.label).includes(want) || squash(m.id).includes(want));
  };
  const saved = (p: SpellBoxPlayer): string[] => {
    const v = p.metadata.get<unknown>(MOUNTS_KEY);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  };

  /** What we put in each connection's game inventory, so a change of character can take it out again. */
  const handed = new Map<number, Set<string>>();
  const note = (source: number, id: string) => { let s = handed.get(source); if (!s) handed.set(source, s = new Set()); s.add(id); };

  /** Makes the game's inventory match what the character was given. */
  async function restore(p: SpellBoxPlayer) {
    if (!world) return;
    const want = saved(p);
    const ours = handed.get(p.source);
    const has = (id: string) => (world.owned(p.source) ?? []).some((o) => o.toLowerCase() === id.toLowerCase());
    for (const id of [...(ours ?? [])]) {
      if (want.includes(id)) continue;
      ours!.delete(id);
      if (has(id)) { const problem = await world.take(p.source, id); if (problem) k.warn(`couldn't take ${id} back from ${p.source}: ${problem}`); }
    }
    // The first one given is the one they ride, so it goes in last.
    for (const id of [...want].reverse()) {
      if (has(id)) { note(p.source, id); continue; }
      const problem = await world.give(p.source, id);
      if (problem) k.warn(`couldn't give ${id} back to ${p.source}: ${problem}`); else note(p.source, id);
    }
  }
  sb.on('player:loaded', (p: SpellBoxPlayer) => { void restore(p).catch((e) => k.warn(`restoring mounts: ${(e as Error).message}`)); });
  sb.on('account:disconnected', (source: number) => { handed.delete(source); });

  action('mount', 'admin.items', async (actor, input) => {
    const p = k.needCharacter(actor, input); if (isResult(p)) return p;
    if (!world || !all().length) return nope(actor, 'noMounts');
    const take = input.take === true;
    const typed = String(input.mount ?? '').trim().slice(0, 96);
    const mine = saved(p);
    // No name: the first broom to give, the only one they have to take.
    const m = typed ? find(typed) : take ? all().find((x) => mine.includes(x.id)) : all().find((x) => x.broom) ?? all()[0];
    if (!m) return typed ? nope(actor, 'unknown', { name: typed }) : nope(actor, 'hasnt', { who: label(p.source), what: '–' });
    const who = label(p.source);
    const inGame = (world.owned(p.source) ?? []).some((o) => o.toLowerCase() === m.id.toLowerCase());
    if (take) {
      if (!mine.includes(m.id) && !inGame) return nope(actor, 'hasnt', { who, what: m.label });
      if (inGame) { const problem = await world.take(p.source, m.id); if (problem) return nope(actor, 'gameSaid', { problem }); }
      p.metadata.set(MOUNTS_KEY, mine.filter((id) => id !== m.id));
      handed.get(p.source)?.delete(m.id);
      await k.edited(actor, p, 'mountTaken', `-${m.label}`);
      p.notify(p.t('admin.edit.mountTaken', { mount: m.label }), 'info');
      return yes(actor, 'taken', { what: m.label, who });
    }
    if (mine.includes(m.id) && inGame) return nope(actor, 'hasAlready', { who, what: m.label });
    if (!inGame) { const problem = await world.give(p.source, m.id); if (problem) return nope(actor, 'gameSaid', { problem }); }
    note(p.source, m.id);
    if (!mine.includes(m.id)) p.metadata.set(MOUNTS_KEY, [m.id, ...mine]);
    await k.edited(actor, p, 'mountGiven', `+${m.label}`);
    p.notify(p.t('admin.edit.mount', { mount: m.label }), 'success');
    return yes(actor, 'given', { what: m.label, who });
  });

  return { all, of: saved, find };
}
