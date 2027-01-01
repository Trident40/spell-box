import { getAuror, type MenuEntry, type MenuKey, type SpellBoxPlayer } from '@spellbox/sdk';

/*
 * The entries and keys sb-menu knows about out of the box: one for each screen the stock sb-*
 * resources have. Nothing here reaches into those resources. An entry runs the same chat command
 * a player would type, and it only shows when that command is registered and the player may use
 * it, so a server without sb-gringotts simply has no Gringotts line.
 *
 * Adding one for your own resource? Don't edit this file: call
 * `onMenu(sb, (menu) => menu.registerEntry({ ... }))` from your resource, or list it under
 * `entries` in config/menu.json.
 */

/** `stage` here mirrors the command's own studentsOnly / graduatesOnly, which the command list doesn't tell us. */
export const STOCK_ENTRIES: MenuEntry[] = [
  /* ---- yourself ---- */
  { id: 'satchel', section: 'you', order: 10, glyph: 'satchel', label: 'menu.entry.satchel', description: 'menu.entry.satchel.about', command: 'inventory', key: 'satchel' },
  { id: 'spellbook', section: 'you', order: 20, glyph: 'book', label: 'menu.entry.spellbook', description: 'menu.entry.spellbook.about', command: 'spells', key: 'spellbook' },
  { id: 'level', section: 'you', order: 30, glyph: 'star', label: 'menu.entry.level', key: 'level', description: 'menu.entry.level.about', command: 'level' },

  /* ---- Hogwarts ---- */
  { id: 'planner', section: 'school', order: 10, glyph: 'mortarboard', label: 'menu.entry.planner', key: 'planner', description: 'menu.entry.planner.about', command: 'school', stage: 'student' },
  { id: 'timetable', section: 'school', order: 20, glyph: 'clock', label: 'menu.entry.timetable', description: 'menu.entry.timetable.about', command: 'timetable' },
  { id: 'housecup', section: 'school', order: 30, glyph: 'goblet', label: 'menu.entry.housecup', description: 'menu.entry.housecup.about', command: 'housecup' },

  /* ---- work and coin ---- */
  { id: 'gringotts', section: 'work', order: 10, glyph: 'coins', label: 'menu.entry.gringotts', description: 'menu.entry.gringotts.about', command: 'gringotts', stage: 'graduate' },
  { id: 'job', section: 'work', order: 20, glyph: 'briefcase', label: 'menu.entry.job', key: 'jobs', description: 'menu.entry.job.about', command: 'job' },
  { id: 'jobs', section: 'work', order: 30, glyph: 'scroll', label: 'menu.entry.jobs', description: 'menu.entry.jobs.about', command: 'jobs' },
  { id: 'boss', section: 'work', order: 40, glyph: 'crown', label: 'menu.entry.boss', description: 'menu.entry.boss.about', command: 'boss', stage: 'graduate', visible: (p) => p.data.job.isBoss === true },
  { id: 'auror', section: 'work', order: 50, glyph: 'shield', label: 'menu.entry.auror', description: 'menu.entry.auror.about', command: 'auror', stage: 'graduate', visible: (p) => isOfficer(p), key: 'auror' },
  // New jobs and the darker trades go here as their screens land, for example:
  // { id: 'deliveries', section: 'work', order: 60, glyph: 'box', label: 'menu.entry.deliveries', description: 'menu.entry.deliveries.about', command: 'deliveries', stage: 'graduate' },
  // { id: 'knockturn', section: 'work', order: 70, glyph: 'lantern', label: 'menu.entry.knockturn', description: 'menu.entry.knockturn.about', command: 'knockturn', stage: 'graduate' },
  // (Add the label and description to every locales/<code>.json too, or register them from the resource itself with onMenu.)

  /* ---- help and settings ---- */
  {
    id: 'report', section: 'help', order: 10, glyph: 'megaphone', label: 'menu.entry.report', description: 'menu.entry.report.about', command: 'report',
    ask: { title: 'menu.report.title', label: 'menu.report.label', placeholder: 'menu.report.placeholder' },
  },
  { id: 'language', section: 'help', order: 20, glyph: 'globe', label: 'menu.entry.language', description: 'menu.entry.language.about', command: 'language' },
  { id: 'characters', section: 'help', order: 30, glyph: 'logout', label: 'menu.entry.characters', description: 'menu.entry.characters.about', command: 'logout', confirm: true },

  /* ---- staff ---- */
  { id: 'staff', section: 'staff', order: 10, glyph: 'gavel', label: 'menu.entry.staff', description: 'menu.entry.staff.about', command: 'admin', key: 'staff' },
];

/** Officers with at least one power right now (sb-auror decides: job, grade and duty). */
function isOfficer(p: SpellBoxPlayer): boolean {
  try { return (getAuror()?.powers(p).length ?? 0) > 0; } catch { return false; }
}

/**
 * Keys of the stock resources. ArcaneMP only tells a resource about its own keybinds, so there is
 * no one place to read everybody's from: these are the defaults each resource ships with, and a
 * resource whose client exports `spellboxKeys` has its real, current key shown
 * instead. `needs` is how we know the resource is there: a command it registers, or its export.
 */
export const STOCK_KEYS: (MenuKey & { needs?: { command?: string; resource?: string } })[] = [
  // 'menu' (this resource's own key) is added in register.ts from config.
  { id: 'satchel', order: 20, label: 'menu.key.satchel', resource: 'sb-inventory', bind: 'satchel', key: 'i', needs: { command: 'inventory' } },
  { id: 'hotbar', order: 30, label: 'menu.key.hotbar', resource: 'sb-inventory', bind: 'hotbar', key: '5-9', needs: { command: 'inventory' } },
  { id: 'spellbook', order: 40, label: 'menu.key.spellbook', key: 'b', resource: 'sb-spells', bind: 'spellbook', needs: { command: 'spells' } },
  { id: 'eye', order: 50, label: 'menu.key.eye', resource: 'sb-3rdeye', bind: 'eye', key: 'lalt', hold: true, needs: { resource: 'sb-3rdeye' } },
  { id: 'auror', order: 60, label: 'menu.key.auror', resource: 'sb-auror', bind: 'auror', key: 'f5', stage: 'graduate', visible: (p) => isOfficer(p), needs: { command: 'auror' } },
  { id: 'staff', order: 70, label: 'menu.key.staff', resource: 'sb-admin', bind: 'admin', key: 'f7', permission: 'admin.panel', needs: { command: 'admin' } },
  { id: 'noclip', order: 80, label: 'menu.key.noclip', resource: 'sb-admin', bind: 'noclip', key: 'f8', permission: 'admin.noclip', needs: { command: 'noclip' } },
  { id: 'errors', order: 90, label: 'menu.key.errors', resource: 'sb-core', bind: 'errors', key: 'f10' },
  // An empty fallback hides a feature until its owner reports a binding for this character.
  { id: 'level', order: 91, label: 'menu.entry.level', key: 'l', resource: 'sb-leveling', needs: { command: 'level' } },
  { id: 'planner', order: 92, label: 'menu.entry.planner', key: '', resource: 'sb-school', stage: 'student', needs: { command: 'school' } },
  { id: 'jobs', order: 93, label: 'menu.entry.job', key: '', resource: 'sb-jobs', needs: { command: 'job' } },
  { id: 'jobwork', order: 94, label: 'jobs.eye.work', key: '', resource: 'sb-jobs', needs: { command: 'work' } },
  { id: 'owlpost', order: 95, label: 'owlpost.title', key: '', resource: 'sb-owlpost', needs: { resource: 'sb-owlpost' } },
  { id: 'crime_yield', order: 96, label: 'menu.key.yield', key: '', resource: 'sb-crime', needs: { command: 'yield' } },
  { id: 'prophet', order: 97, label: 'prophet.menu.newsroom', key: '', resource: 'sb-prophet', needs: { resource: 'sb-prophet' } },
  { id: 'court', order: 98, label: 'court.menu.label', key: '', resource: 'sb-wizengamot', needs: { resource: 'sb-wizengamot' } },
];
