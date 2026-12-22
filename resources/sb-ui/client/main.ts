import { createClientTranslator, createManagedView, getSpellBoxClient, type PlayerData, type SpellBoxUiApi, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-ui.
catchErrors('sb-ui');

/*
 * sb-ui owns one web view: the HUD, toasts, the progress bar, the side menu and the text input.
 * It listens to sb-core for what to show, and exports `ui` so other client scripts can open the
 * same things. Want a different look? Replace this resource and keep the `ui` export's shape.
 */

const URL = 'fw://resources/sb-ui/dist/ui/index.html';
const core = getSpellBoxClient();
const { label } = createClientTranslator(core, {});

let nextId = 1;
const waiting = new Map<number, (v: any) => void>();
/** Menus and text boxes waiting on an answer. The view holds input for as long as there is one. */
const asking = new Set<number>();

const view = createManagedView(core, {
  resource: 'sb-ui', name: 'hud', url: URL, zIndex: 20,
  // A rebuilt page gets the card, the settings, the clock and the pause state back straight away.
  replay: ['hudConfig', 'hud', 'clock', 'paused'],
  // Input was taken away, or the page had to be rebuilt: whatever was being asked is over.
  onRevoked: () => cancelAsks(),
  onReset: () => { cancelAsks(); resync(); },
});
const emit = (event: string, payload?: unknown) => view.emit(event, payload);
const handle = (event: string, fn: (payload: any) => void) => view.on(event, fn);

const syncFocus = () => {
  if (asking.size) view.take('screen', 'menu or text box');
  else view.give();
};
function cancelAsks() {
  if (!asking.size) return;
  emit('dismiss');
  for (const id of [...asking]) settle(id, null);
}

function settle(id: number, value: unknown) {
  if (asking.delete(id)) syncFocus();
  const done = waiting.get(id);
  if (!done) return;
  waiting.delete(id);
  done(value);
}
// An answer with no number can't be matched to a question, but it does mean the page has nothing
// up any more: close whatever is still waiting so the mouse and keyboard always come back.
const answer = ({ id, value }: { id?: unknown; value?: unknown }) => {
  if (typeof id === 'number') settle(id, value ?? null);
  else cancelAsks();
};
handle('menuResult', answer);
handle('inputResult', answer);
handle('progressDone', ({ id, completed }) => settle(id, !!completed));

const ask = <T>(event: string, payload: Record<string, unknown>, takesFocus: boolean): Promise<T> => {
  const id = nextId++;
  if (takesFocus) {
    // The page shows one menu or text box at a time, so a new one answers the old one with "closed".
    // Otherwise the old one would wait forever and keep the mouse with it.
    for (const old of [...asking]) { asking.delete(old); const done = waiting.get(old); waiting.delete(old); done?.(null); }
    asking.add(id);
    syncFocus();
  }
  return new Promise<T>((resolve) => { waiting.set(id, resolve); emit(event, { ...payload, id }); });
};

const ui: SpellBoxUiApi = {
  notify: (message, kind = 'info') => emit('toast', { message, kind }),
  menu: (title, items, subtitle) => ask('menu', { title, items, subtitle }, true),
  input: (title, label, placeholder) => ask('input', { title, label, placeholder }, true),
  progress: (label, ms) => ask('progress', { label, ms }, false),
  cancelProgress: () => emit('progressCancel'),
  track: (key, entry) => track(entry ? { ...entry, key } : { key, off: true }),
};

/* ---- the game's pause menu (the Field Guide) ---- */

// The game tells us when its Field Guide closes but not when it opens, so: a key that opens it
// hides our HUD, the close event brings it back, and so does any gameplay key (which only reaches
// Key.bind when no game menu is up), in case that key press didn't open a menu after all.
let paused = false;
const setPaused = (on: boolean) => {
  if (paused === on) return;
  paused = on;
  emit('paused', { on });
};
const bindFirst = (names: string[], fn: () => void) => {
  for (const n of names) {
    try { if (Key.bind(n, 'down', fn)) return; } catch { /* not a key name this build knows */ }
  }
};
bindFirst(['escape', 'esc'], () => { if (!view.open) setPaused(true); });
bindFirst(['m'], () => { if (!view.open) setPaused(true); }); // the map page
for (const k of [['w'], ['a'], ['s'], ['d'], ['space', 'spacebar']]) bindFirst(k, () => setPaused(false));
Events.on('fieldGuideClosed', () => setPaused(false));

/* ---- what sb-core tells us ---- */

/** The server's HUD settings (sb-ui's config/hud.json), and their session number. */
interface HudSettings {
  health?: { show?: boolean; numbers?: boolean; lowAt?: number };
  stamina?: { enabled?: boolean; show?: boolean; max?: number; sprintPerSecond?: number; jumpCost?: number; dodgeCost?: number; regenPerSecond?: number; regenDelay?: number; windedBelow?: number };
  hideGameHud?: string[];
  [k: string]: unknown;
}
let session: number | null = null;
let lastData: PlayerData | null = null;
let inPlay = false;

/** The last card sent, so player data that changed something the card doesn't show (the satchel, a skill) sends nothing. */
let hudSent = '';
const sendHud = (d: PlayerData) => {
  const raw = d.job ?? { name: '', grade: 0, label: '', gradeLabel: '', onDuty: false };
  const job = { label: label(`core.job.${raw.name}`, raw.label), gradeLabel: label(`core.job.${raw.name}.${raw.grade}`, raw.gradeLabel), onDuty: raw.onDuty };
  const card = {
    name: `${d.charinfo.firstName} ${d.charinfo.lastName}`,
    house: d.school?.house ?? 'Unaffiliated', stage: d.stage, year: d.school?.year ?? 1,
    purse: d.money?.purse ?? 0, gringotts: d.money?.gringotts ?? 0,
    job: job.gradeLabel === job.label ? job.label : `${job.label}, ${job.gradeLabel}`, onDuty: job.onDuty === true,
    session,
  };
  const key = JSON.stringify(card);
  if (key === hudSent) return;
  hudSent = key;
  emit('hud', card);
};

core.onPlayerData((d: PlayerData) => {
  if (!d?.charinfo) return;
  lastData = d;
  sendHud(d);
  if (!inPlay) { inPlay = true; vitals.start(); }
});

// Job names come translated from the server's labels: a new language redraws the card.
core.onLanguage?.(() => { if (lastData) sendHud(lastData); });

core.on('sb-ui:hud', (p: { config?: HudSettings; session?: number } | null) => {
  if (!p || typeof p !== 'object') return;
  if (typeof p.session === 'number') session = p.session;
  if (p.config && typeof p.config === 'object') {
    vitals.configure(p.config);
    emit('hudConfig', { ...p.config, stamina: { show: p.config.stamina?.enabled !== false && p.config.stamina?.show !== false } });
  }
  if (lastData) sendHud(lastData);
});

/* ---- health, breath, broom and mount: read from the game a few times a second ---- */

/** The game's namespaces, if this build has them. (typeof on the name itself: they aren't always on globalThis.) */
const game = {
  LocalPlayer: () => (typeof LocalPlayer !== 'undefined' ? LocalPlayer : null),
  Broom: () => (typeof Broom !== 'undefined' ? Broom : null),
  FlyingMount: () => (typeof FlyingMount !== 'undefined' ? FlyingMount : null),
  GroundMount: () => (typeof GroundMount !== 'undefined' ? GroundMount : null),
  Minimap: () => (typeof Minimap !== 'undefined' ? Minimap : null),
  Hud: () => (typeof Hud !== 'undefined' ? Hud : null),
};
const has = (name: keyof typeof game) => game[name]() !== null;
/** Asks the game something; anything it can't answer is null. */
const read = <T>(fn: () => T): T | null => { try { const v = fn(); return v === undefined ? null : v; } catch { return null; } };
/** "BP_Thestral_Creature_C" -> "Thestral". */
const beastName = (cls: string | null) => {
  const m = /(?:BP_)?([A-Za-z]+?)(?:_Creature|_Mount|_C\b|$)/.exec(cls ?? '');
  return m?.[1] ? m[1].replace(/([a-z])([A-Z])/g, '$1 $2') : 'Mount';
};

const vitals = (() => {
  // How often the game is read. Quickly while something is moving (sprinting, catching breath,
  // riding, just took a hit), more slowly while everything is still, and slower again while the
  // game's own menu is up. Breath is worked out from the real time between reads, so a slow read or
  // a hitch in the game never changes how fast it drains or comes back.
  const FAST = 100;
  const CALM = 200;
  const AWAY = 400;
  /** The minimap's own event covers almost every move; this catches anything it misses. */
  const WHERE_EVERY = 1000;
  /** Asking sb-core who holds the screen (the satchel, a shop...). */
  const COVER_EVERY = 190;
  /** After anything changes, keep reading quickly for this long. */
  const BUSY_FOR = 2000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sent = '';
  let where = '';
  let lastStep = 0;
  let lastWhere = 0;
  let lastCover = 0;
  let busyUntil = 0;
  // Breath. Ours, not the game's: sprinting, jumps and dodges spend it, standing easy brings it back,
  // and running out holds the sprint until you've caught your breath.
  const st = { enabled: true, max: 100, sprintPerSecond: 12, jumpCost: 6, dodgeCost: 10, regenPerSecond: 18, regenDelay: 1.2, windedBelow: 30 };
  let stamina = st.max;
  let winded = false;
  let restAt = 0;
  let boostMax = 1;
  let downed = false;
  let hidden: string[] = [];
  let loggedGroups = false;
  let covered = false;

  /** Something happened: read again soon instead of waiting out a calm tick. */
  const wake = () => {
    busyUntil = Date.now() + BUSY_FOR;
    if (inPlay && timer && lastStep && Date.now() - lastStep >= FAST) { clearTimeout(timer); timer = setTimeout(step, 0); }
  };
  const spend = (n: number) => {
    if (!st.enabled || n <= 0) return;
    stamina = Math.max(0, stamina - n);
    restAt = Date.now() + st.regenDelay * 1000;
    wake();
  };
  const holdSprint = (hold: boolean) => {
    if (winded === hold) return;
    winded = hold;
    if (has('LocalPlayer')) read(() => LocalPlayer.setSprintEnabled(!hold));
  };

  const step = () => {
    timer = null;
    if (!inPlay) return;
    const now = Date.now();
    // Real time since the last read, capped so a long freeze doesn't empty or fill the meter in one go.
    const dt = lastStep ? Math.min(500, Math.max(0, now - lastStep)) : 0;
    lastStep = now;
    const info = has('LocalPlayer') ? read(() => LocalPlayer.stateInfo) : null;
    const hp = info ? read(() => info.getHealth()) : null;
    const maxHp = info ? read(() => info.getMaxHealth()) : null;
    const kneeling = info ? read(() => info.isNearDeathKneeling()) : null;

    let sprinting = false;
    if (st.enabled) {
      sprinting = has('LocalPlayer') && read(() => LocalPlayer.isSprinting()) === true;
      if (sprinting) spend((st.sprintPerSecond * dt) / 1000);
      else if (now >= restAt) stamina = Math.min(st.max, stamina + (st.regenPerSecond * dt) / 1000);
      if (stamina <= 0.01) holdSprint(true);
      else if (winded && (stamina / st.max) * 100 >= st.windedBelow) holdSprint(false);
    }

    let boost: number | null = null;
    if (has('Broom')) {
      const b = read(() => Broom.state());
      if (b && typeof b.boost === 'number' && b.mountSettled) {
        boostMax = Math.max(boostMax, b.boost);
        boost = b.boost / boostMax;
      }
    }
    let mount: { name: string; hp: number; max: number } | null = null;
    for (const fam of ['FlyingMount', 'GroundMount'] as const) {
      if (mount || !has(fam)) continue;
      const m = read(() => game[fam as 'FlyingMount' | 'GroundMount']()!.state());
      if (m?.mounted && typeof m.health === 'number' && typeof m.maxHealth === 'number' && m.maxHealth > 0) mount = { name: beastName(m.species), hp: m.health, max: m.maxHealth };
    }

    const v = {
      hp: typeof hp === 'number' ? Math.round(hp * 10) / 10 : null, maxHp: typeof maxHp === 'number' ? maxHp : null,
      stamina: st.enabled ? Math.round((stamina / st.max) * 1000) / 1000 : null, winded,
      boost: boost === null ? null : Math.round(boost * 100) / 100, mount, downed: downed || kneeling === true,
    };
    const key = JSON.stringify(v);
    if (key !== sent) { sent = key; busyUntil = now + BUSY_FOR; emit('vitals', v); }

    // Another resource's screen is up (the satchel, a shop...): the HUD steps aside until it closes.
    if (now - lastCover >= COVER_EVERY) {
      lastCover = now;
      const report = read(() => core.focus.report());
      const up = !!report?.views?.some((x) => x.resource !== 'sb-ui' && x.kind === 'screen' && (x.wants || x.granted));
      if (up !== covered) { covered = up; emit('covered', { on: up }); }
    }

    // Where they are: the minimap's own idea of it.
    if (now - lastWhere >= WHERE_EVERY && has('Minimap')) {
      lastWhere = now;
      const m = read(() => Minimap.state());
      if (m) sawWhere(m.map, m.floor ?? null);
    }

    const moving = sprinting || winded || stamina < st.max || boost !== null || mount !== null || now < busyUntil;
    timer = setTimeout(step, paused ? AWAY : moving ? FAST : CALM);
  };

  /** Only a real move is sent on: the poll and the minimap's event both land here. */
  const sawWhere = (map: unknown, floor: unknown) => {
    const w = { map: typeof map === 'string' ? map : 'none', floor: typeof floor === 'number' ? floor : null };
    const k = `${w.map}|${w.floor}`;
    if (k === where) return;
    where = k;
    emit('where', w);
  };

  Events.on('localJumped', (i: { refused?: boolean }) => { if (!i?.refused) spend(st.jumpCost); });
  Events.on('localDodged', (i: { refused?: boolean }) => { if (!i?.refused) spend(st.dodgeCost); });
  Events.on('localDowned', () => { downed = true; wake(); });
  Events.on('localDownedEnded', () => { downed = false; stamina = st.max; wake(); });

  return {
    sawWhere,
    start() {
      sent = ''; where = ''; lastStep = 0; lastWhere = 0; lastCover = 0;
      if (!timer) timer = setTimeout(step, 0);
      if (!loggedGroups && has('Hud')) {
        loggedGroups = true;
        const groups = read(() => Hud.groups());
        if (groups?.length) console.log(`[sb-ui] the game's HUD groups (for hideGameHud in config/hud.json): ${groups.join(', ')}`);
      }
    },
    /** The page was rebuilt: send everything again on the next read. */
    resync() {
      sent = ''; where = ''; lastWhere = 0;
      if (covered) emit('covered', { on: true });
      wake();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      holdSprint(false);
      stamina = st.max; downed = false; lastStep = 0;
      if (covered) { covered = false; emit('covered', { on: false }); }
    },
    configure(c: HudSettings) {
      const s = c.stamina ?? {};
      const n = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
      st.enabled = s.enabled !== false;
      st.max = n(s.max, 100, 1, 10_000);
      st.sprintPerSecond = n(s.sprintPerSecond, 12, 0, 10_000);
      st.jumpCost = n(s.jumpCost, 6, 0, 10_000);
      st.dodgeCost = n(s.dodgeCost, 10, 0, 10_000);
      st.regenPerSecond = n(s.regenPerSecond, 18, 0, 10_000);
      st.regenDelay = n(s.regenDelay, 1.2, 0, 60);
      st.windedBelow = n(s.windedBelow, 30, 0, 100);
      stamina = Math.min(stamina, st.max);
      if (!st.enabled) holdSprint(false);
      // The game's own HUD pieces the server would rather not have (our meters replace them).
      const want = Array.isArray(c.hideGameHud) ? c.hideGameHud.filter((g): g is string => typeof g === 'string') : [];
      if (has('Hud')) {
        for (const g of hidden) if (!want.includes(g)) read(() => Hud.showGroup(g));
        for (const g of want) if (!hidden.includes(g)) read(() => Hud.hideGroup(g));
      }
      hidden = want;
    },
  };
})();
Events.on('minimapChanged', (m: { map?: string; floor?: number | null }) => { if (inPlay && m) vitals.sawWhere(m.map, m.floor); });

/* ---- things the server keeps on screen ---- */

interface TrackPush { key?: string; title?: string; detail?: string; icon?: string; startsInMs?: number; endsInMs?: number; off?: boolean }
/** What's on the tracker now, in this client's own times, so a rebuilt page can be given it again. */
const tracked = new Map<string, { key: string; title: string; detail?: string; icon?: string; startsAt?: number; endsAt?: number }>();
const track = (t: TrackPush | null) => {
  if (!t || typeof t.key !== 'string') return;
  if (t.off || typeof t.title !== 'string') { tracked.delete(t.key); emit('track', { key: t.key, off: true }); return; }
  const now = Date.now();
  // The server says "in N ms" so nobody's clock has to agree with anybody else's.
  const entry = {
    key: t.key, title: t.title, detail: t.detail, icon: t.icon,
    ...(typeof t.startsInMs === 'number' && t.startsInMs > 0 ? { startsAt: now + t.startsInMs } : {}),
    ...(typeof t.endsInMs === 'number' ? { endsAt: now + Math.max(0, t.endsInMs) } : {}),
  };
  tracked.set(t.key, entry);
  if (tracked.size > 16) tracked.delete(tracked.keys().next().value!);
  emit('track', entry);
};

/** The page was rebuilt (it crashed, or the game reloaded it): give it the meters and the tracker again. */
function resync() {
  if (!inPlay) return;
  vitals.resync();
  const now = Date.now();
  for (const [k, t] of tracked) {
    if (t.endsAt !== undefined && now > t.endsAt + 1500) tracked.delete(k);
    else emit('track', t);
  }
}
core.on('hud:track', (t: TrackPush) => track(t));
core.on('hud:clock', (c: { minute?: number; perSecond?: number; off?: boolean }) => emit('clock', c && typeof c === 'object' ? c : { off: true }));

// Character select is up (logout or first join): no HUD behind it.
core.on('characters', () => { inPlay = false; lastData = null; hudSent = ''; tracked.clear(); vitals.stop(); emit('hud', { hidden: true }); cancelAsks(); });

core.on('notify', ({ message, kind }: { message?: string; kind?: 'info' | 'success' | 'error' }) => {
  if (message) ui.notify(message, kind);
});

// The server asked for something with player.ui.* and is waiting for the answer.
core.on('ui', async (req: { id?: number; kind?: string; title?: string; items?: any[]; subtitle?: string; label?: string; placeholder?: string; ms?: number }) => {
  if (typeof req?.id !== 'number') return;
  let value: unknown = null;
  if (req.kind === 'menu') value = await ui.menu(req.title ?? '', req.items ?? [], req.subtitle);
  else if (req.kind === 'input') value = await ui.input(req.title ?? '', req.label ?? '', req.placeholder);
  else if (req.kind === 'progress') value = await ui.progress(req.label ?? '', Math.min(req.ms ?? 1000, 120_000));
  core.respond(req.id, value);
});

Exports.register('ui', ui);
