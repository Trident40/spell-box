import { controlKey } from '@spellbox/sdk';
import type { LifeStage, MenuEntry, MenuEntryView, MenuKey, SpellBoxMenuApi, SpellBoxPlayer, SpellBoxServerApi } from '@spellbox/sdk';
import { loadConfig, type ConfigSchema } from '@spellbox/sdk/config';
import { locales } from '../locales/index.js';
import { STOCK_ENTRIES, STOCK_KEYS } from './stock.js';

/** An entry an owner adds in config/menu.json: a label and the chat command it runs. */
export interface ConfigEntry {
  id: string;
  label: string;
  description?: string;
  glyph?: string;
  section?: string;
  order?: number;
  command: string;
  stage?: LifeStage;
  permission?: string;
  confirm?: boolean;
}

export interface MenuConfig {
  /** The default key for the quick menu. Players can move it in Controls. */
  key: string;
  /** Show the Keys list beside the entries. */
  showKeys: boolean;
  /** Ids of entries (built-in or registered by a resource) this server doesn't want listed. */
  hide: string[];
  /** The server's own entries. */
  entries: ConfigEntry[];
}

const DEFAULTS: MenuConfig = { key: 'f6', showKeys: true, hide: [], entries: [] };

const ID = /^[A-Za-z0-9_:.-]{1,64}$/;
const COMMAND = /^[A-Za-z0-9_]{1,32}( [^\r\n/]{1,80})?$/;

const configSchema: ConfigSchema<MenuConfig> = {
  safeParse(raw) {
    const c = { ...DEFAULTS, ...(raw as Partial<MenuConfig> | null) };
    const issues: { path: PropertyKey[]; message: string }[] = [];
    const bad = (path: PropertyKey[], message: string) => { issues.push({ path, message }); };
    const key = typeof c.key === 'string' ? c.key.toLowerCase() : '';
    if (!/^[a-z0-9_]{1,24}$/.test(key)) bad(['key'], 'should be a key name like "f6" or "m"');
    else if (['f9', 'f12', 'escape'].includes(key)) bad(['key'], 'the game keeps f9, f12 and escape for itself: pick another key');
    if (typeof c.showKeys !== 'boolean') bad(['showKeys'], 'should be true or false');
    if (!Array.isArray(c.hide) || c.hide.some((x) => typeof x !== 'string')) bad(['hide'], 'should be a list of entry ids like ["housecup"]');
    const entries: ConfigEntry[] = [];
    if (!Array.isArray(c.entries)) bad(['entries'], 'should be a list');
    else c.entries.forEach((e, i) => {
      const at = (f: string) => ['entries', i, f];
      if (!e || typeof e !== 'object') return bad(['entries', i], 'should be an object with id, label and command');
      const optional = (f: 'description' | 'glyph' | 'section' | 'permission') => { if (e[f] !== undefined && (typeof e[f] !== 'string' || e[f].length > 120)) bad(at(f), 'should be text'); };
      if (typeof e.id !== 'string' || !ID.test(e.id)) bad(at('id'), 'should be a short id like "rules"');
      if (typeof e.label !== 'string' || !e.label.trim() || e.label.length > 60) bad(at('label'), 'should be the text players see (up to 60 characters)');
      if (typeof e.command !== 'string' || !COMMAND.test(e.command.replace(/^\//, ''))) bad(at('command'), 'should be a chat command like "rules" (no slash needed)');
      (['description', 'glyph', 'section', 'permission'] as const).forEach(optional);
      if (e.order !== undefined && (typeof e.order !== 'number' || !Number.isFinite(e.order))) bad(at('order'), 'should be a number');
      if (e.stage !== undefined && e.stage !== 'student' && e.stage !== 'graduate') bad(at('stage'), 'should be "student" or "graduate"');
      if (e.confirm !== undefined && typeof e.confirm !== 'boolean') bad(at('confirm'), 'should be true or false');
      entries.push({ ...e, command: String(e.command ?? '').replace(/^\//, '') });
    });
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: { key: controlKey('menu.key', key, DEFAULTS.key), showKeys: c.showKeys, hide: [...new Set(c.hide)], entries } };
  },
};

function fromValue(raw: unknown): MenuConfig {
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

declare const Imports: { get(resource: string): Record<string, unknown> | undefined } | undefined;

export interface MenuOptions {
  resourceDir: string;
  /** Replace config/menu.json (tests). */
  config?: unknown;
  /** Whether another resource is running (tests). The default asks the server for its exports. */
  running?: (resource: string) => boolean;
}

/** One section of the menu as the page draws it. */
export interface MenuSectionView { id: string; label: string; entries: MenuEntryView[] }
/** A key as the page draws it. The client swaps in the key the player really has it on, when it can find out. */
export interface MenuKeyView { id: string; label: string; key: string; hold: boolean; resource: string | null; bind: string }
/** Everything the page needs. */
export interface MenuView {
  me: { name: string; line: string; house: string };
  sections: MenuSectionView[];
  /** Empty when `showKeys` is off. */
  keys: MenuKeyView[];
  /** The quick menu's own default key. */
  key: string;
}

export interface Menu {
  api: SpellBoxMenuApi;
  config: MenuConfig;
  /** Tells every resource that the menu is up, so they can add their entries. */
  ready(): void;
}

/** Sections we name ourselves, in the order they're shown. Anything else sits between `work` and `help`. */
const SECTIONS = ['you', 'school', 'work', 'help', 'staff', 'more'];
const sectionRank = (id: string) => {
  const i = SECTIONS.indexOf(id);
  return i < 0 ? 2.5 : i;
};

/**
 * sb-menu: the quick menu. One key opens a hub listing everything this character can open right
 * now. Resources add entries through the `menu` export; the stock sb-* screens are already in the
 * table in stock.ts. An entry is a label and something to run, and the menu never decides anything
 * beyond who gets to see it.
 */
export function register(sb: SpellBoxServerApi, options: MenuOptions): Menu {
  const log = sb.logger('sb-menu');
  const config = options.config !== undefined
    ? fromValue(options.config)
    : loadConfig(options.resourceDir, 'menu', configSchema, DEFAULTS, (m) => log.info(m));
  sb.i18n.register('sb-menu', locales);

  const running = options.running ?? ((resource: string) => {
    try { return Object.keys((typeof Imports !== 'undefined' ? Imports?.get(resource) : undefined) ?? {}).length > 0; } catch { return false; }
  });

  /* ---- the registry ---- */

  const entries = new Map<string, MenuEntry>();
  const keys = new Map<string, MenuKey & { needs?: { command?: string; resource?: string } }>();
  for (const e of STOCK_ENTRIES) entries.set(e.id, e);
  for (const k of STOCK_KEYS) keys.set(k.id, k);
  keys.set('menu', { id: 'menu', order: 10, label: 'menu.key.menu', key: config.key, resource: 'sb-menu', bind: 'menu' });
  for (const e of config.entries) entries.set(e.id, { ...e });

  const clean = <T extends { id: string }>(what: string, x: T | undefined): x is T => {
    if (x && typeof x === 'object' && typeof x.id === 'string' && ID.test(x.id)) return true;
    log.warn(`ignored a ${what} with no usable id (letters, digits and : . _ - only, up to 64)`);
    return false;
  };

  /* ---- who sees what ---- */

  /** The text itself when it isn't a locale key anyone registered. */
  const text = (p: SpellBoxPlayer, s: string | undefined) => (s ? sb.i18n.t(p.source, s) : '');
  const commandOf = (e: { command?: string }) => (e.command ?? '').trim().replace(/^\//, '').split(/\s+/)[0]!.toLowerCase();

  /** Stage, permission and the entry's own check. A check that throws hides the entry rather than breaking the menu. */
  const allowed = (p: SpellBoxPlayer, x: { id: string; stage?: LifeStage; permission?: string; visible?: (player: SpellBoxPlayer) => boolean }) => {
    if (x.stage && p.data.stage !== x.stage) return false;
    if (x.permission && !sb.permissions.has(p.source, x.permission)) return false;
    if (typeof x.visible === 'function') {
      try { if (!x.visible(p)) return false; } catch (e) { log.warn(`"${x.id}" is hidden: its visible() check failed (${(e as Error).message})`); return false; }
    }
    return true;
  };

  const usable = (p: SpellBoxPlayer) => new Set(sb.commands.list(p.source).map((c) => c.name.toLowerCase()));

  const visibleEntries = (p: SpellBoxPlayer, commands = usable(p)) => [...entries.values()]
    .filter((e) => !config.hide.includes(e.id))
    // A command nobody registered (the resource isn't installed) or one they may not use: no entry.
    .filter((e) => !e.command || commands.has(commandOf(e)))
    .filter((e) => e.command || e.clientEvent || e.event || typeof e.onSelect === 'function')
    .filter((e) => allowed(p, e))
    .sort((a, b) => sectionRank(a.section ?? 'more') - sectionRank(b.section ?? 'more')
      || (a.section ?? 'more').localeCompare(b.section ?? 'more') || (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));

  const visibleKeys = (p: SpellBoxPlayer, commands = usable(p)) => (config.showKeys ? [...keys.values()] : [])
    .filter((k) => !k.needs?.command || commands.has(k.needs.command))
    .filter((k) => !k.needs?.resource || running(k.needs.resource))
    .filter((k) => allowed(p, k))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));

  const entryView = (p: SpellBoxPlayer, e: MenuEntry, shownKeys: Set<string>): MenuEntryView => ({
    id: e.id, label: text(p, e.label), description: text(p, e.description), glyph: e.glyph ?? 'sparkle',
    section: e.section ?? 'more', confirm: e.confirm === true, key: e.key && shownKeys.has(e.key) ? e.key : null,
  });

  /** "Ravenclaw · Year 3" for a student, "Barkeep · The Three Broomsticks" once they have left. */
  const line = (p: SpellBoxPlayer) => {
    const d = p.data;
    if (d.stage === 'student') {
      return d.school.house === 'Unaffiliated'
        ? p.t('menu.me.unsorted', { year: d.school.year })
        : p.t('menu.me.student', { house: sb.i18n.t(p.source, `core.house.${d.school.house}`), year: d.school.year });
    }
    const job = sb.i18n.label(p.source, `core.job.${d.job.name}`, d.job.label);
    const grade = sb.i18n.label(p.source, `core.job.${d.job.name}.${d.job.grade}`, d.job.gradeLabel);
    return grade && grade !== job ? `${grade} · ${job}` : job;
  };

  const view = (p: SpellBoxPlayer): MenuView => {
    const commands = usable(p);
    const shownKeys = visibleKeys(p, commands);
    const keyIds = new Set(shownKeys.map((k) => k.id));
    const sections: MenuSectionView[] = [];
    for (const e of visibleEntries(p, commands)) {
      const id = e.section ?? 'more';
      let s = sections.find((x) => x.id === id);
      if (!s) sections.push(s = { id, label: SECTIONS.includes(id) ? p.t(`menu.section.${id}`) : text(p, id), entries: [] });
      s.entries.push(entryView(p, e, keyIds));
    }
    const c = p.data.charinfo;
    return {
      me: { name: `${c.firstName} ${c.lastName}`, line: line(p), house: p.data.school.house },
      sections,
      keys: shownKeys.map((k) => ({ id: k.id, label: text(p, k.label), key: k.key, hold: k.hold === true, resource: k.resource ?? null, bind: k.bind ?? k.id })),
      key: config.key,
    };
  };

  /* ---- picking an entry ---- */

  /** One line, no slash games: what a player types after a command, tidied. */
  const answer = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);

  const run = async (p: SpellBoxPlayer, id: string, e: MenuEntry): Promise<void> => {
    let typed: string | undefined;
    if (e.ask) {
      const got = await p.ui.input(text(p, e.ask.title), text(p, e.ask.label), e.ask.placeholder ? text(p, e.ask.placeholder) : undefined);
      typed = got ? answer(got) : '';
      if (!typed) return; // closed the box, or left it empty
    }
    // A chat command runs on their own client, exactly as if they had typed it.
    if (e.command) p.push('menu:run', { command: `${e.command.trim().replace(/^\//, '')}${typed ? ` ${typed}` : ''}` });
    if (e.clientEvent) p.push(e.clientEvent, typed === undefined ? { entry: id } : { entry: id, text: typed });
    if (e.event) sb.emit(e.event, p, typed);
    if (typeof e.onSelect === 'function') await e.onSelect(p, typed);
  };

  sb.callbacks.register('sb-menu:open', (p) => view(p), { perSecond: 4 });

  sb.callbacks.register<{ id: string }, { ok: boolean }>('sb-menu:run', (p, input) => {
    // Only what this player can see right now, however the request was put together.
    const e = visibleEntries(p).find((x) => x.id === input.id);
    if (!e) return { ok: false };
    void run(p, e.id, e).catch((err) => { sb.errors.report(err, { source: p.source, resource: 'sb-menu', context: `menu entry ${e.id}` }); });
    return { ok: true };
  }, {
    perSecond: 4,
    validate: (i) => {
      const id = (i as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !ID.test(id)) throw new Error('bad entry');
      return { id };
    },
  });

  const open = (p: SpellBoxPlayer) => p.push('menu:open', view(p));

  sb.commands.register('menu', { help: 'menu.help.menu' }, (p) => open(p!));
  // The client makes the keybind with the server's default key as soon as a character is in play.
  sb.on('player:loaded', (p) => p.push('menu:key', { key: config.key }));

  const api: SpellBoxMenuApi = {
    registerEntry(entry) {
      if (!clean('menu entry', entry)) return;
      if (typeof entry.label !== 'string' || !entry.label) { log.warn(`menu entry "${entry.id}" has no label: ignored`); return; }
      if (!entry.command && !entry.clientEvent && !entry.event && typeof entry.onSelect !== 'function') {
        log.warn(`menu entry "${entry.id}" has nothing to run (command, clientEvent, event or onSelect): ignored`);
        return;
      }
      entries.set(entry.id, { ...entry });
    },
    removeEntry: (id) => entries.delete(id),
    registerKey(key) {
      if (!clean('menu key', key)) return;
      if (typeof key.label !== 'string' || typeof key.key !== 'string' || !key.label || !key.key) { log.warn(`menu key "${key.id}" needs a label and a key: ignored`); return; }
      keys.set(key.id, { ...key });
    },
    removeKey: (id) => keys.delete(id),
    entries: (p) => { const shown = new Set(visibleKeys(p).map((k) => k.id)); return visibleEntries(p).map((e) => entryView(p, e, shown)); },
    open,
  };

  return { api, config, ready: () => sb.emit('menu:ready') };
}
