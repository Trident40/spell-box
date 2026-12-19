/*
 * The live half of the character creator. The page draws the panels; this drives ArcaneMP's
 * Creator on the player's own body and points a camera at it, so every pick shows up on the
 * real character straight away. Nothing is saved here: the page sends the finished look along
 * with the new character and sb-core keeps it.
 */

type Emit = (event: string, payload?: unknown) => void;
type Framing = 'body' | 'face';
export interface Frame { dist: number; height: number; pitch: number; fov: number; shift: number }

/**
 * Camera framings, measured from in-game screenshots: dist is centimetres in front of the
 * character, height is where the camera sits in centimetres above the player's origin (eyes are
 * around 70), pitch tilts it (negative looks down), fov is horizontal degrees and shift moves the
 * character sideways on screen (negative is left). Owners override these in
 * sb-characters/config/creator.json; F7 in the creator tunes them live.
 */
export const DEFAULT_FRAMES: Record<Framing, Frame> = {
  body: { dist: 340, height: 30, pitch: -5, fov: 70, shift: 0 },
  face: { dist: 200, height: 70, pitch: -3, fov: 36, shift: 0 },
};
const FRAMES: Record<Framing, Frame> = JSON.parse(JSON.stringify(DEFAULT_FRAMES));
let framing: Framing = 'body';
let hudGroups: string[] = [];
let hudHidden = false;
let wheelHeld = false;

/** The whole HUD goes while the mirror is up: minimap, quick-item diamond, the lot. */
function hideHud() {
  hudGroups = safe('hud groups', () => Hud.groups(), [] as string[]).filter((g) => safe('hideGroup', () => Hud.hideGroup(g), false));
  hudHidden = safe('hud', () => Hud.setVisible(false), false);
  // Holding the tool wheel also folds away the quick-item slot the HUD groups don't cover.
  wheelHeld = safe('tool wheel', () => { Game.setToolWheelEnabled(false); return true; }, false);
}
function showHud() {
  for (const g of hudGroups.splice(0)) safe('showGroup', () => Hud.showGroup(g), false);
  if (hudHidden) { safe('hud', () => Hud.setVisible(true), false); hudHidden = false; }
  if (wheelHeld) { safe('tool wheel', () => Game.setToolWheelEnabled(true), undefined); wheelHeld = false; }
}
const aim = (f: Frame) => safe('camera', () => CreatorPreview.setCamera(clear(f)), undefined);
/** Never put the camera closer than this, even with a wall right behind it. */
const MIN_DIST = 90;
const toRad = (d: number) => (d * Math.PI) / 180;

/**
 * Pulls the camera in front of any wall between it and the character, widening the lens so the
 * framing stays about the same. Without this a small room puts the camera inside the panelling.
 */
function clear(f: Frame): Frame {
  const pos = safe('getPosition', () => LocalPlayer.getPosition(), null);
  const rot = safe('getRotation', () => LocalPlayer.getRotation(), null);
  if (!pos || !rot) return f;
  const yaw = toRad(rot.yaw);
  const from = { x: pos.x, y: pos.y, z: pos.z + f.height };
  const reach = f.dist + 40;
  const to = { x: from.x + Math.cos(yaw) * reach, y: from.y + Math.sin(yaw) * reach, z: from.z };
  const hit = safe('lineTrace', () => World.lineTrace(from as Vec3, to as Vec3, { objectTypes: ['worldStatic', 'worldDynamic'] }), null);
  if (!hit) return f;
  const p = hit.impactPoint ?? hit.location;
  const room = Math.hypot(p.x - from.x, p.y - from.y) - 40;
  if (room >= f.dist) return f;
  const dist = Math.max(MIN_DIST, room);
  const width = Math.tan(toRad(f.fov / 2)) * f.dist;
  const fov = Math.min(100, (Math.atan(width / dist) * 360) / Math.PI);
  return { ...f, dist, fov };
}
let holding = false;
let lastGender = -1;

const safe = <T>(what: string, fn: () => T, fallback: T): T => {
  try { return fn(); } catch (e) { console.error(`[sb-characters] ${what} failed`, e); return fallback; }
};

export function createCreator(emit: Emit) {
  /*
   * Undo: the look as it stood before each change, newest last. "Start over" goes back to the
   * look the mirror opened with. Looks are the game's own export, so undo is exact.
   */
  const HISTORY = 40;
  let history: string[] = [];
  let first: string | null = null;
  const snapshot = (): string | null => {
    const look = safe('exportLook', () => Creator.exportLook(), null);
    return look ? JSON.stringify(look) : null;
  };
  const tellHistory = () => emit('creatorHistory', { undo: history.length, changed: history.length > 0 || (first !== null && snapshot() !== first) });
  /** Notes the look before a change, skipping repeats (cycling fast can ask twice before the game has caught up). */
  const remember = () => {
    const now = snapshot();
    if (!now || history[history.length - 1] === now) return;
    history.push(now);
    if (history.length > HISTORY) history.shift();
    emit('creatorHistory', { undo: history.length, changed: true });
  };
  const restore = (look: string) => { safe('importLook', () => Creator.importLook(look), false); };

  const sendSchema = () => {
    const schema = safe('getSchema', () => Creator.getSchema(), null);
    const state = safe('getState', () => Creator.getState(), null);
    if (schema) lastGender = schema.gender;
    emit('creatorSchema', { schema, state });
  };

  Events.on('creatorChanged', (state) => {
    if (!holding) return;
    emit('creatorState', { state });
    // A full-body preset can switch the body, and every option list with it.
    if (state.gender !== lastGender) sendSchema();
  });

  const api = {
    get active() { return holding; },

    open(body: 'male' | 'female') {
      if (holding) { sendSchema(); return; }
      const caps = safe('getCapabilities', () => Creator.getCapabilities(), null);
      if (!caps?.session || !caps.patch || !caps.schema || !caps.preview) {
        emit('creatorUnavailable', { reason: 'old' });
        return;
      }
      if (Creator.isActive() || !safe('begin', () => Creator.begin(), false)) {
        emit('creatorUnavailable', { reason: 'busy' });
        return;
      }
      holding = true;
      framing = 'body';
      history = [];
      first = snapshot();
      aim(FRAMES.body);
      hideHud();
      safe('freeze', () => CreatorPreview.freeze(false), undefined);
      emit('creatorReady', {
        hex: { hairColour: caps.hairColourHex, browColour: caps.browColourHex, eyeColour: caps.eyeColourHex },
        facialHair: caps.facialHair,
        voice: true,
        voicePreview: caps.voicePreview,
      });
      sendSchema();
      if ((Creator.getSchema()?.gender === 1 ? 'female' : 'male') !== body) api.body(body);
    },

    patch(patch: Record<string, string>) {
      if (!holding) return;
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(patch ?? {})) if (typeof k === 'string' && typeof v === 'string') clean[k] = v;
      if (!Object.keys(clean).length) return;
      remember();
      safe('applyPatch', () => Creator.applyPatch(clean), 0);
    },

    /** One step back. */
    undo() {
      if (!holding) return;
      const look = history.pop();
      if (look) restore(look);
      tellHistory();
    },

    /** Back to the look the mirror opened with. Undo brings the new one back. */
    reset() {
      if (!holding || !first) return;
      remember();
      restore(first);
      emit('creatorHistory', { undo: history.length, changed: false });
    },

    /** Switches the body. The option lists are per body, so the page gets a fresh schema after. */
    body(gender: 'male' | 'female') {
      if (!holding) return;
      const look = safe('exportLook', () => Creator.exportLook(), null);
      if (!look || look.gender === gender) return;
      remember();
      // The other body's presets don't fit this one, so let the game pick its defaults for them.
      safe('importLook', () => Creator.importLook({ ...look, gender, presets: {}, facialHair: '' }), false);
    },

    rotate(degrees: number) {
      if (holding && Number.isFinite(degrees)) safe('rotate', () => CreatorPreview.rotate(Math.max(-45, Math.min(45, degrees))), undefined);
    },

    frame(name: Framing) {
      const f = FRAMES[name];
      if (!f) return;
      framing = name;
      if (holding) aim(f);
    },

    /** Framings from the server's config/creator.json. */
    setFrames(frames: Partial<Record<Framing, Partial<Frame>>> | undefined) {
      for (const name of ['body', 'face'] as const) {
        const f = frames?.[name];
        if (!f) continue;
        for (const k of Object.keys(FRAMES[name]) as (keyof Frame)[]) {
          if (typeof f[k] === 'number' && Number.isFinite(f[k])) FRAMES[name][k] = f[k]!;
        }
      }
    },

    /** Live tuning from the F7 panel. */
    tune(name: Framing, f: Partial<Frame>) {
      api.setFrames({ [name]: f });
      api.frame(name);
      emit('creatorFrames', { frames: FRAMES, framing });
    },
    frames() { emit('creatorFrames', { frames: FRAMES, framing }); },

    voice(v: { tone?: number; pitch?: number }) {
      if (!holding) return;
      remember();
      safe('setVoice', () => Creator.setVoice(v), false);
      safe('previewVoice', () => Creator.previewVoice(), false);
    },

    /** The look as it stands, for the new character. */
    look() {
      return holding ? safe('exportLook', () => Creator.exportLook(), null) : null;
    },

    /**
     * Belt and braces once a character is in play: end any creator session still open (ours or
     * one left by a reload), hand the camera back and show the HUD.
     */
    release() {
      if (holding) { api.close(true); return; }
      const caps = safe('getCapabilities', () => Creator.getCapabilities(), null);
      if (caps?.sessionHolder === 'script' && Creator.isActive()) safe('commit', () => Creator.commit(), false);
      safe('restoreCamera', () => CreatorPreview.restoreCamera(), undefined);
      showHud();
    },

    /** keep: the character was made, so leave the look on. Otherwise put the old one back. */
    close(keep: boolean) {
      if (!holding) return;
      holding = false;
      history = []; first = null;
      safe(keep ? 'commit' : 'cancel', () => (keep ? Creator.commit() : Creator.cancel()), false);
      safe('restoreCamera', () => CreatorPreview.restoreCamera(), undefined);
      showHud();
    },
  };
  return api;
}
