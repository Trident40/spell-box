import { liveKey } from '@spellbox/sdk';
import { createManagedView, getSpellBoxClient, getSpellBoxUi, catchErrors, createClientTranslator } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-school.
catchErrors('sb-school');

/*
 * sb-school client: the gold route to your next class (the game's own mission route, on the map,
 * minimap and compass), the Four-Point Spell when you'd rather be told which way to go, the
 * game's wand lesson when you practise a spell, and the school planner (the screen with the
 * timetable, the House Cup, your record and the staff page). The server decides everything; this
 * side only draws.
 */

const core = getSpellBoxClient();
const KEY = 'sb-school:target';
const { t } = createClientTranslator(core, locales);

const toast = (message: string, kind: 'info' | 'success' | 'error' = 'info') => {
  const ui = getSpellBoxUi();
  if (ui) ui.notify(message, kind); else console.log(`[sb-school] ${message}`);
};

interface Target { x: number; y: number; z: number; label: string }
let target: Target | null = null;

/* ---------------- Point Me ---------------- */


/** "Your wand swings to your left. The Charms Classroom is 80 m away, two floors up." */
function pointMe(to: Target): string {
  const pos = LocalPlayer.getPosition();
  const rot = LocalPlayer.getControlRotation();
  if (!pos || !rot) return t('school.pointme.trembles');
  const dx = to.x - pos.x;
  const dy = to.y - pos.y;
  const metres = Math.round(Math.hypot(dx, dy, to.z - pos.z) / 100);
  if (metres < 4) return t('school.pointme.there', { place: to.label });
  const bearing = (Math.atan2(dy, dx) * 180) / Math.PI;
  const rel = ((bearing - rot.yaw) % 360 + 540) % 360 - 180; // -180..180, positive is to the right
  const dir = t(`school.pointme.dir.${(Math.round(rel / 45) + 8) % 8}`);

  let floors = '';
  try {
    const here = Minimap.state();
    if (here.map === 'hogwarts' && here.floor !== null) {
      const there = Minimap.floorAt(to.z + 90);
      if (there !== null && there !== here.floor) {
        const n = Math.abs(there - here.floor);
        floors = t(there > here.floor ? 'school.pointme.floorsUp' : 'school.pointme.floorsDown', { count: n });
      }
    }
  } catch { /* no minimap here */ }
  if (!floors && Math.abs(to.z - pos.z) > 400) floors = t(to.z > pos.z ? 'school.pointme.above' : 'school.pointme.below');
  return t('school.pointme.swings', { dir, place: `${to.label[0]!.toUpperCase()}${to.label.slice(1)}`, metres, floors });
}

core.on('sb-school:pointme', (p: Partial<Target>) => {
  if (typeof p?.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return;
  toast(`✨ ${t('school.pointme.title')} ${pointMe({ x: p.x, y: p.y, z: p.z, label: String(p.label ?? t('school.pointme.it')) })}`);
});

/* ---------------- the gold route ---------------- */

core.on('sb-school:guide', (p: { on?: boolean; x?: number; y?: number; z?: number; label?: string; route?: string }) => {
  try {
    if (!p?.on) {
      target = null;
      if (Blips.route() === KEY) Blips.clearRoute();
      Blips.remove(KEY);
      return;
    }
    if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return;
    const label = String(p.label ?? t('school.pointme.yourClass'));
    target = { x: p.x, y: p.y, z: p.z, label };
    // A marker on the map and compass, with the distance, and the game's gold route to it.
    const marked = Blips.setMarker(KEY, p.x, p.y, p.z, undefined, label, true, true);
    const routed = marked && Blips.setRoute(KEY, String(p.route ?? label));
    if (!routed) toast(`✨ ${t('school.pointme.title')} ${pointMe(target)}`);
  } catch (e) {
    console.warn('[sb-school] could not show the route', e);
    if (target) toast(`✨ ${t('school.pointme.title')} ${pointMe(target)}`);
  }
});

/* ---------------- practice: the game's wand lesson ---------------- */

let practice: { token: number; requestId: number | null } | null = null;

const report = (token: number, status: string) => {
  core.callbacks.trigger('sb-school:practiced', { token, status }).catch(() => { /* the server times it out */ });
};

core.on('sb-school:practice', (p: { token?: number; spell?: string }) => {
  if (typeof p?.token !== 'number' || typeof p.spell !== 'string') return;
  const token = p.token;
  try {
    if (typeof SpellLearning === 'undefined' || !SpellLearning.supportedSpells().includes(p.spell)) return report(token, 'unsupported');
    if (SpellLearning.state()) return report(token, 'failed');
    const req = SpellLearning.start(p.spell);
    if (!req.started) {
      console.warn(`[sb-school] the wand lesson for ${p.spell} didn't start: ${req.reason}`);
      return report(token, 'failed');
    }
    practice = { token, requestId: req.requestId };
  } catch (e) {
    console.warn('[sb-school] practice failed to start', e);
    report(token, 'unsupported');
  }
});

Events.on('spellLearningFinished', (result) => {
  if (!practice || result.requestId !== practice.requestId) return;
  const { token } = practice;
  practice = null;
  report(token, result.status);
});

/* ---------------- the school planner ---------------- */

/*
 * O by default (players move it under Controls; the server can pick another default in
 * school.json). The server opens it too (/school, /timetable, /housecup...) and sends a fresh view
 * whenever something changes while it's open. Every button goes back as a callback and the answer
 * carries a fresh view; nothing here decides anything.
 */

const PLANNER_URL = 'fw://resources/sb-school/dist/ui/index.html';
const DEFAULT_KEY = 'o';

const view = createManagedView(core, {
  resource: 'sb-school', name: 'planner', url: PLANNER_URL, zIndex: 17,
  onRevoked: () => hidePlanner(),
  onReset: () => { plannerOpen = false; pageReady = false; },
});

let plannerOpen = false;
let plannerOn = true;
let pageReady = false;
let announced = false;

/** Tells the server this player has the planner, so /timetable and friends open it instead of filling the chat. */
function announce() {
  if (announced || !pageReady || !plannerOn || !core.getPlayerData()) return;
  announced = true;
  core.callbacks.trigger('sb-school:screen', {}).catch(() => { announced = false; });
}

function showPlanner(data: { view?: unknown; student?: unknown } | null | undefined) {
  if (view.id < 0 || !data?.view) return;
  plannerOpen = true;
  view.emit('open', data);
  view.take('screen', 'school planner');
}

function hidePlanner() {
  if (plannerOpen) void core.callbacks.trigger('sb-school:close', {}).catch(() => {});
  plannerOpen = false;
  view.emit('close');
  view.give();
}

async function openPlanner(tab = '') {
  if (!plannerOn || view.id < 0 || !core.getPlayerData()) return;
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; view?: unknown }>('sb-school:open', { tab });
    if (r?.ok) showPlanner({ view: r.view });
  } catch { /* too quick, or no character yet */ }
}

// The page's own hello (the view keeps 'ready' for itself).
view.on('hello', () => { pageReady = true; announce(); });
view.on('close', hidePlanner);

/** Page events and the server callbacks they become. Every answer carries a fresh view. */
const ACTIONS: Record<string, string> = {
  tab: 'sb-school:view', route: 'sb-school:route', routeOff: 'sb-school:routeOff', guidance: 'sb-school:guidance', attend: 'sb-school:attend',
  enroll: 'sb-school:enroll', practise: 'sb-school:practise', study: 'sb-school:study',
  classStart: 'sb-school:classStart', classEnd: 'sb-school:classEnd', present: 'sb-school:present', passLesson: 'sb-school:passLesson',
  award: 'sb-school:award', detention: 'sb-school:detention', detentionClear: 'sb-school:detentionClear', cupEnd: 'sb-school:cupEnd',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!plannerOpen) return;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: unknown; close?: boolean }>(callback, input);
      // Practice and study happen out in the castle: the planner steps aside for them.
      if (r?.ok && r.close) { plannerOpen = false; view.emit('close'); view.give(); return; }
      view.emit('answer', { action: event, ...r });
    } catch (e) {
      view.emit('answer', { action: event, ok: false, key: (e as Error).message === 'slow down' ? 'school.ui.oneAtATime' : 'school.ui.wentWrong' });
    }
  });
}

// Point Me from the planner: the wand's answer shows on the page itself.
view.on('pointme', async () => {
  if (!plannerOpen) return;
  try {
    const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; x?: number; y?: number; z?: number; label?: string }>('sb-school:pointme', {});
    if (!r?.ok || typeof r.x !== 'number' || typeof r.y !== 'number' || typeof r.z !== 'number') { view.emit('answer', { action: 'pointme', ok: false, reason: r?.reason }); return; }
    view.emit('answer', { action: 'pointme', ok: true, message: `${t('school.pointme.title')} ${pointMe({ x: r.x, y: r.y, z: r.z, label: String(r.label ?? t('school.pointme.it')) })}` });
  } catch {
    view.emit('answer', { action: 'pointme', ok: false, key: 'school.ui.wentWrong' });
  }
});

core.on('school:open', showPlanner);
core.on('school:update', (v: unknown) => { if (plannerOpen) view.emit('update', v); });
// Character select (logout) closes it, and the next character says hello again.
core.on('characters', () => { announced = false; if (plannerOpen) hidePlanner(); });
core.onPlayerData(() => announce());

/* ---- the key ---- */

let plannerKey = '';
function definePlannerKey(key: string) {
  if (typeof Keybinds === 'undefined' || key === plannerKey) return;
  // Defining it again only changes the default: a key the player picked under Controls still wins.
  try { Keybinds.define('planner', { label: 'School planner', category: 'Spell-Box', key }); plannerKey = key; }
  catch (e) { console.warn(`[sb-school] couldn't set the planner key to "${key}"`, e); }
}
// As soon as the script loads, so it's under Controls from the start.
definePlannerKey(DEFAULT_KEY);

core.on('sb-school:planner', (p: { enabled?: boolean; key?: string }) => {
  plannerOn = p?.enabled !== false;
  if (!plannerOn) { if (plannerOpen) hidePlanner(); return; }
  if (typeof p?.key === 'string' && p.key) definePlannerKey(p.key.toLowerCase());
  announce();
});

/** Another Spell-Box screen has the keyboard: the key leaves it alone. */
const otherScreen = () => {
  try {
    const owner = core.focus?.report().owner ?? null;
    return !!owner && !owner.startsWith('sb-school');
  } catch { return false; }
};

if (typeof Events !== 'undefined') {
  Events.on('keybindPressed', (id: string) => {
    if (id !== 'planner') return;
    if (plannerOpen) return hidePlanner();
    if (otherScreen()) return;
    void openPlanner();
  });
}

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  planner: plannerOn ? liveKey('planner', plannerKey || DEFAULT_KEY) : null,
}));
