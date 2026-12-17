import { getSpellBoxClient, getSpellBoxUi, catchErrors, createClientTranslator } from '@spellbox/sdk';
import { locales } from '../locales/index.js';

// Errors in this script show up in the red error box (sb-core), labelled sb-school.
catchErrors('sb-school');

/*
 * sb-school client: the gold route to your next class (the game's own mission route, on the map,
 * minimap and compass), the Four-Point Spell when you'd rather be told which way to go, and the
 * game's wand lesson when you practise a spell. The server decides everything; this side only draws.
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
