export * from './types.js';
export * from './api.js';
export * from './money.js';
export * from './focus.js';
export * from './errors.js';
export * from './i18n.js';
export * from './wizengamot.js';
export * from './prophet.js';
export * from './stmungos.js';
export { SPELLBOX_VERSION } from './version.js';
export { createManagedView, type ManagedView, type ManagedViewOptions } from './view.js';
export { createDatabase, type SpellBoxDatabase, type SqlBridge } from './database.js';

import type {
  SpellBoxAdminApi, SpellBoxAurorApi, SpellBoxClientApi, SpellBoxGringottsApi, SpellBoxJobsApi, SpellBoxLevelingApi, SpellBoxBillboardsApi, SpellBoxOwlPostApi, SpellBoxSchoolApi, SpellBoxServerApi, SpellBoxShopsApi, SpellBoxSpellsApi, SpellBoxThirdEyeApi, SpellBoxUiApi,
} from './api.js';
import { createDatabase } from './database.js';
import type { SpellBoxCreaturesApi } from './api.js';

declare const Imports: { get(resourceName: string): Record<string, unknown> | undefined };
declare function setTimeout(fn: () => void, ms: number): unknown;

/** The names of the Spell-Box resources. Handy for `resourceDependencies` and `Imports.get`. */
export const RESOURCES = {
  core: 'sb-core',
  ui: 'sb-ui',
  characters: 'sb-characters',
  school: 'sb-school',
  sorting: 'sb-sorting',
  spells: 'sb-spells',
  jobs: 'sb-jobs',
  admin: 'sb-admin',
  gringotts: 'sb-gringotts',
  ministry: 'sb-ministry',
  mirrors: 'sb-mirrors',
  voiceCast: 'sb-voicecast',
  owlPost: 'sb-owlpost',
  creatures: 'sb-creatures',
  inventory: 'sb-inventory',
  leveling: 'sb-leveling',
  billboards: 'sb-billboards',
  thirdEye: 'sb-3rdeye',
  auror: 'sb-auror',
  shops: 'sb-shops',
  wizengamot: 'sb-wizengamot',
  housing: 'sb-housing',
  potions: 'sb-potions',
  prophet: 'sb-prophet',
  stMungos: 'sb-stmungos',
} as const;

function required<T>(resource: string, name: string): T {
  const value = Imports.get(resource)?.[name] as T | undefined;
  if (!value) throw new Error(`${resource} isn't running. Add it to your server and list it in resourceDependencies.`);
  return value;
}

function optional<T>(resource: string, name: string): T | undefined {
  try { return Imports.get(resource)?.[name] as T | undefined; } catch { return undefined; }
}

/** sb-core on the server. List `sb-core` in your `resourceDependencies` so it starts first. */
export function getSpellBox(): SpellBoxServerApi {
  return withOwnDatabase(required(RESOURCES.core, 'core'));
}

const prepared = new WeakMap<object, SpellBoxServerApi>();

/**
 * sb-core's API as it arrives in your resource, with `sb.database` swapped for one your resource
 * owns. Values that cross between resources lose their class methods, so the core's own Kysely
 * instance would be useless here; this one sends its SQL to sb-core instead.
 */
export function withOwnDatabase(api: SpellBoxServerApi): SpellBoxServerApi {
  const done = prepared.get(api);
  if (done) return done;
  const raw = api.database;
  const own = createDatabase(
    { dialect: raw.dialect, execute: (...a) => raw.execute(...a), reserve: () => raw.reserve(), release: (c) => raw.release(c) },
    api.logger('sb-core:db'),
  );
  const out: SpellBoxServerApi = { ...api, database: { ...own, execute: raw.execute, reserve: raw.reserve, release: raw.release }, ...tidiedOnStop(api) };
  prepared.set(api, out);
  return out;
}

/** This resource's name: the folder its bundle (dist/server.js) sits in. Undefined where that can't be told. */
function ownResourceName(): string | undefined {
  // Not every script that pulls the SDK in has a __dirname (client scripts, pages), or types for it.
  // @ts-ignore
  const dir: string | undefined = typeof __dirname === 'string' ? __dirname : undefined;
  if (!dir) return undefined;
  const parts = dir.split(/[\\/]+/).filter(Boolean);
  if (parts.at(-1) === 'dist') parts.pop();
  return parts.at(-1);
}

/**
 * `sb.every` and `sb.on` hand sb-core a function that lives in your resource. Stop or restart your
 * resource on its own and sb-core would keep calling it ("The function belongs to a resource that
 * has stopped") until it noticed. So the ones your resource adds are kept here and taken back off
 * sb-core the moment your resource stops.
 */
function tidiedOnStop(api: SpellBoxServerApi): Pick<SpellBoxServerApi, 'every' | 'on'> {
  const mine = new Set<() => void>();
  const keep = (off: () => void) => {
    const undo = () => { mine.delete(undo); try { off(); } catch { /* sb-core went first */ } };
    mine.add(undo);
    return undo;
  };
  const name = ownResourceName();
  const events = (globalThis as { Events?: { on?: (event: string, handler: (name: unknown) => void) => void } }).Events;
  if (name && typeof events?.on === 'function') {
    try { events.on('resourceStop', (stopped) => { if (String(stopped) === name) for (const undo of [...mine]) undo(); }); } catch { /* no such event here */ }
  }
  return {
    every: (ms, fn) => keep(api.every(ms, fn)),
    on: ((event: string, handler: (...args: any[]) => void) => keep(api.on(event, handler))) as SpellBoxServerApi['on'],
  };
}

/**
 * Waits for sb-core to finish starting (it connects to the database first), then hands you the API.
 * Use this in your resource's entry point:
 *
 *   waitForSpellBox().then((sb) => { ... });
 */
export function waitForSpellBox(timeoutMs = 60_000): Promise<SpellBoxServerApi> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const api = optional<SpellBoxServerApi>(RESOURCES.core, 'core');
      if (api) return resolve(withOwnDatabase(api));
      if (Date.now() - started > timeoutMs) return reject(new Error('sb-core did not start in time. Check its log for errors.'));
      setTimeout(attempt, 100);
    };
    attempt();
  });
}

/** sb-core on the client. */
export function getSpellBoxClient(): SpellBoxClientApi {
  return required(RESOURCES.core, 'client');
}

/** sb-ui on the client, or undefined when the server runs a different UI. */
export function getSpellBoxUi(): SpellBoxUiApi | undefined {
  return optional(RESOURCES.ui, 'ui');
}

/** sb-school on the server, or undefined when the server doesn't run it. */
export function getSchool(): SpellBoxSchoolApi | undefined {
  return optional(RESOURCES.school, 'school');
}

/** sb-sorting (the Sorting Hat) on the server, or undefined when the server leaves it out and sorts its own way. */
export function getSorting(): import('./api.js').SpellBoxSortingApi | undefined {
  return optional(RESOURCES.sorting, 'sorting');
}

/** sb-spells on the server, or undefined when the server doesn't run it. */
export function getSpells(): SpellBoxSpellsApi | undefined {
  return optional(RESOURCES.spells, 'spells');
}

/** sb-jobs on the server, or undefined when the server doesn't run it. */
export function getJobs(): SpellBoxJobsApi | undefined {
  return optional(RESOURCES.jobs, 'jobs');
}

/** sb-gringotts on the server, or undefined when the server doesn't run it. */
export function getGringotts(): SpellBoxGringottsApi | undefined {
  return optional(RESOURCES.gringotts, 'gringotts');
}

/** Read the pens when sb-creatures is running. */
export function getCreatures(): SpellBoxCreaturesApi | undefined {
  return optional(RESOURCES.creatures, 'creatures');
}

/** Owl Post is optional. Server resources can post notices without charging a player. */
export function getOwlPost(): SpellBoxOwlPostApi | undefined {
  return optional(RESOURCES.owlPost, 'owlPost');
}

/** sb-leveling on the server, or undefined when the server doesn't run it. */
export function getLeveling(): SpellBoxLevelingApi | undefined {
  return optional(RESOURCES.leveling, 'leveling');
}

/** sb-3rdeye on the server, or undefined when the server doesn't run it. */
export function getThirdEye(): SpellBoxThirdEyeApi | undefined {
  return optional(RESOURCES.thirdEye, 'eye');
}

/** sb-admin on the server, or undefined when the server doesn't run it. */
export function getAdmin(): SpellBoxAdminApi | undefined {
  return optional(RESOURCES.admin, 'admin');
}

/** sb-billboards on the server, or undefined when the server doesn't run it. */
export function getBillboards(): SpellBoxBillboardsApi | undefined {
  return optional(RESOURCES.billboards, 'billboards');
}

/** sb-auror on the server, or undefined when the server doesn't run it. */
export function getAuror(): SpellBoxAurorApi | undefined {
  return optional(RESOURCES.auror, 'auror');
}

/** sb-crime on the server, or undefined when the server doesn't run it. */
export function getCrime(): import('./api.js').SpellBoxCrimeApi | undefined {
  return optional('sb-crime', 'crime');
}

/** sb-shops on the server, or undefined when the server doesn't run it. */
export function getShops(): SpellBoxShopsApi | undefined {
  return optional(RESOURCES.shops, 'shops');
}

/** sb-potions on the server, or undefined when the server doesn't run it. */
export function getPotions(): import('./api.js').SpellBoxPotionsApi | undefined {
  return optional(RESOURCES.potions, 'potions');
}

/**
 * Runs `add` with sb-potions' API now if it is up, and again whenever it (re)starts, so it doesn't
 * matter which of you starts first. Does nothing on a server without sb-potions.
 *
 *   onPotions(sb, (potions) => potions.defineRecipe('draught_of_purity', { makes: 'draught_of_purity', count: 1, inputs: { unicorn_hair: 1 }, seconds: 120, level: 3 }));
 */
export function onPotions(sb: SpellBoxServerApi, add: (potions: import('./api.js').SpellBoxPotionsApi) => void): void {
  const run = () => { const potions = getPotions(); if (potions) add(potions); };
  try { run(); } catch { /* sb-potions isn't up yet: potions:ready brings us back */ }
  sb.on('potions:ready', run);
}

/** sb-stmungos on the server, or undefined when the server doesn't run it. */
export function getStMungos(): import('./stmungos.js').SpellBoxStMungosApi | undefined {
  return optional(RESOURCES.stMungos, 'stmungos');
}

/**
 * Sends an error you caught on the server to sb-core's error reporter (server console with a
 * reference, and the red box for `source` or for staff). Safe to call when sb-core isn't running:
 * then it does nothing and returns ''. Most errors don't need this: commands, callbacks, event
 * listeners and `sb.logger(...).error(msg, err)` are reported already.
 */
export function reportServerError(resource: string, error: unknown, options: { source?: number; context?: string } = {}): string {
  try {
    const api = optional<SpellBoxServerApi>(RESOURCES.core, 'core');
    return api?.errors?.report(error, { resource, ...options }) ?? '';
  } catch { return ''; }
}

/* ---------------- sb-menu ---------------- */

/** sb-menu (the quick menu) on the server, or undefined when the server doesn't run it. */
export function getMenu(): import('./api.js').SpellBoxMenuApi | undefined {
  return optional('sb-menu', 'menu');
}

/**
 * Runs `add` with the quick menu's API now if sb-menu is up, and again whenever it (re)starts, so
 * it doesn't matter which of you starts first. Does nothing on a server without sb-menu.
 *
 *   onMenu(sb, (menu) => menu.registerEntry({ id: 'honeydukes:orders', label: 'Sweet orders', glyph: 'food', section: 'work', command: 'orders' }));
 */
export function onMenu(sb: SpellBoxServerApi, add: (menu: import('./api.js').SpellBoxMenuApi) => void): void {
  const run = () => { const menu = getMenu(); if (menu) add(menu); };
  try { run(); } catch { /* sb-menu isn't up yet: menu:ready brings us back */ }
  sb.on('menu:ready', run);
}

/* ---------------- sb-housing ---------------- */

/** sb-housing on the server, or undefined when the server doesn't run it. */
export function getHousing(): import('./api.js').SpellBoxHousingApi | undefined {
  return optional(RESOURCES.housing, 'housing');
}

/* ---------------- sb-prophet ---------------- */

/** sb-prophet on the server, or undefined when the server doesn't run it. */
export function getProphet(): import('./prophet.js').SpellBoxProphetApi | undefined {
  return optional(RESOURCES.prophet, 'prophet');
}

/** Two-way mirrors are optional. */
export function getMirrors(): import('./api.js').SpellBoxMirrorsApi | undefined {
  return optional(RESOURCES.mirrors, 'mirrors');
}

/** sb-voicecast (spoken incantations) on the server, or undefined when the server doesn't run it. */
export function getVoiceCast(): import('./api.js').SpellBoxVoiceCastApi | undefined {
  return optional(RESOURCES.voiceCast, 'voicecast');
}

export function getMinistry(): import('./api.js').SpellBoxMinistryApi | undefined {
  return optional(RESOURCES.ministry, 'ministry');
}
export * from './keys.js';
