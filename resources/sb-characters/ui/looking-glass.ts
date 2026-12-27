/*
 * "Your look": the creator step. The page frames a clear window in the middle of the screen and
 * the client script points the game camera at the player's own body behind it, so every pick
 * here lands on the real character. Panels only; the character itself is the game's.
 */

import { el, fromGame, glyph, ornament, send, t } from '@spellbox/ui-kit';

interface Category { options: string[]; count: number }
interface Schema { gender: number; categories: Record<string, Category> }
interface CreatorState { gender: number; selections: Record<string, string>; faceGear?: string; facialHair?: string; facialHairColor?: string; voice?: { tone: number; pitch: number } }
interface Caps { hex: Record<string, boolean>; facialHair: boolean; voicePreview: boolean }

interface Section {
  cat: string;
  label: string;
  /** Takes "#rrggbb" swatches too. */
  colour?: 'hair' | 'eye';
  /** Offer "Same as hair". */
  followHair?: boolean;
  /** Offer an empty choice with this label. */
  none?: string;
}
interface Tab { id: string; label: string; glyph: string; sections: Section[] }


/* Lore-friendly palettes: natural colours first, then a few a Metamorphmagus might reach for. */
const HAIR = ['#0f0b09', '#2b1d14', '#4a2f1d', '#6b4429', '#8e6a4e', '#a47a4f', '#c8a06a', '#e2c690', '#efdcb5', '#8a3b1c', '#b5541f', '#d9d3cc', '#7d7a78', '#5b2a6e', '#2b4f8c', '#c2557a'];
const EYES = ['#3b2414', '#6b4423', '#8a6a3a', '#5c7a3a', '#3f6b52', '#4f7fa8', '#7fa2bf', '#8e8f94', '#a1803a', '#6d3f7a'];

const K = 'characters.look.';
const TABS: Tab[] = [
  { id: 'build', label: `${K}tab.build`, glyph: 'figure', sections: [{ cat: 'preset', label: `${K}startingPoint` }] },
  { id: 'face', label: `${K}tab.face`, glyph: 'profile', sections: [{ cat: 'faceShape', label: `${K}faceShape` }] },
  { id: 'skin', label: `${K}tab.skin`, glyph: 'palette', sections: [{ cat: 'skin', label: `${K}tab.skin` }] },
  { id: 'hair', label: `${K}tab.hair`, glyph: 'hair', sections: [{ cat: 'hairStyle', label: `${K}style` }, { cat: 'hairColour', label: `${K}colour`, colour: 'hair' }] },
  { id: 'eyes', label: `${K}tab.eyes`, glyph: 'eye', sections: [{ cat: 'eyeColour', label: `${K}colour`, colour: 'eye' }] },
  { id: 'brows', label: `${K}tab.brows`, glyph: 'brow', sections: [{ cat: 'browShape', label: `${K}shape` }, { cat: 'browColour', label: `${K}colour`, colour: 'hair', followHair: true }] },
  { id: 'marks', label: `${K}tab.marks`, glyph: 'marks', sections: [0, 1, 2, 3].map((i) => ({ cat: `marking${i}`, label: `${K}mark${i + 1}` })) },
  { id: 'beard', label: `${K}tab.beard`, glyph: 'beard', sections: [{ cat: 'facialHair', label: `${K}style`, none: `${K}cleanShaven` }, { cat: 'facialHairColor', label: `${K}colour`, colour: 'hair', followHair: true }] },
  { id: 'glasses', label: `${K}tab.glasses`, glyph: 'face', sections: [{ cat: 'glasses', label: `${K}frames`, none: `${K}none` }] },
];
/** Labels above are locale keys; the "Finishing touches" ones the game adds are made from their names. */
const tx = (label: string) => (label.startsWith(K) ? t(label) : label);
const KNOWN = new Set(TABS.flatMap((t) => t.sections.map((s) => s.cat)));
/** Categories that take an empty string to clear. */
const CLEARABLE = new Set(['glasses', 'facialHair', 'facialHairColor']);

/** "makeupLips" -> "Makeup lips", "type12" -> "Detail 12". */
const humanise = (cat: string) => (/^type(\d+)$/.test(cat) ? t('characters.look.detail', { n: cat.slice(4) }) : cat.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace(/ (\w)/g, (_m, c: string) => ` ${c.toLowerCase()}`));
const isHex = (v: string | undefined) => !!v && /^#[0-9a-f]{6}$/i.test(v);

export interface LookingGlass {
  element: HTMLElement;
  /** The body changed in step one (Witch/Wizard pick): tell the mirror. */
  setBody(body: 'male' | 'female'): void;
  key(e: KeyboardEvent): boolean;
  destroy(): void;
}

export function lookingGlass(opts: { body: 'male' | 'female'; header: HTMLElement; actions: HTMLElement; error: HTMLElement }): LookingGlass {
  let caps: Caps | null = null;
  let schema: Schema | null = null;
  let state: CreatorState | null = null;
  let tab = 'build';
  let framing: 'body' | 'face' = 'body';
  let voice = { tone: 0, pitch: 0 };
  let status: 'waiting' | 'ready' | 'unavailable' = 'waiting';

  const tabs = el('nav', { class: 'lg-tabs' });
  const panelBody = el('div', { class: 'lg-sections' });
  const panelTitle = el('h3');
  const panel = el('aside', { class: 'lg-panel frame' }, el('div', { class: 'lg-panel-head' }, panelTitle, ornament()), panelBody, opts.error, opts.actions);
  const window_ = el('div', { class: 'lg-window' });
  const veil = el('div', { class: 'lg-veil' }, el('div', { class: 'lg-sigil' }), el('p', {}, t('characters.look.polishing')));
  const toolbar = el('div', { class: 'lg-toolbar' });
  const root = el('div', { class: 'looking-glass' },
    el('div', { class: 'lg-top' }, opts.header),
    tabs, window_, veil, toolbar, panel);

  /* ---------- what the client says ---------- */

  // Not the kit's `on`: that never unsubscribes, and this step comes and goes.
  const offs: (() => void)[] = [];
  const listen = (name: string, fn: (d: any) => void) => {
    const h = (e: Event) => { if (fromGame(e)) fn((e as CustomEvent).detail); };
    window.addEventListener(name, h); // check-rules: guarded
    offs.push(() => window.removeEventListener(name, h));
  };

  listen('creatorReady', (c: Caps) => { caps = c; status = 'ready'; paint(); });
  listen('creatorUnavailable', ({ reason }: { reason: string }) => { status = 'unavailable'; unavailableReason = reason; paint(); });
  listen('creatorSchema', (p: { schema: Schema | null; state: CreatorState | null }) => {
    schema = p.schema; state = p.state ?? state;
    if (state?.voice) voice = { ...state.voice };
    paint();
  });
  listen('creatorState', (p: { state: CreatorState }) => { state = p.state; if (state.voice) voice = { ...state.voice }; paintSelections(); });
  let unavailableReason = '';

  // In a plain browser (or a server without the creator) nothing ever answers.
  const giveUp = setTimeout(() => { if (status === 'waiting') { status = 'unavailable'; unavailableReason = 'old'; paint(); } }, 4000);
  offs.push(() => clearTimeout(giveUp));
  send('creatorOpen', { body: opts.body });

  /* ---------- turning and framing ---------- */

  let dragging = false;
  let lastX = 0;
  let pending = 0;
  let raf = 0;
  const flushRotate = () => { raf = 0; if (pending) { send('creatorRotate', { degrees: pending }); pending = 0; } };
  const rotate = (deg: number) => { pending += deg; if (!raf) raf = requestAnimationFrame(flushRotate); };
  window_.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; window_.setPointerCapture(e.pointerId); window_.classList.add('grabbing'); });
  window_.addEventListener('pointermove', (e) => { if (!dragging) return; rotate((lastX - e.clientX) * 0.45); lastX = e.clientX; });
  const endDrag = () => { dragging = false; window_.classList.remove('grabbing'); };
  window_.addEventListener('pointerup', endDrag);
  window_.addEventListener('pointercancel', endDrag);
  window_.addEventListener('wheel', (e) => { setFraming(e.deltaY < 0 ? 'face' : 'body'); }, { passive: true });

  const setFraming = (f: 'body' | 'face') => {
    if (framing === f) return;
    framing = f;
    send('creatorFrame', { framing: f });
    if (tuner) paintTuner();
    toolbar.querySelectorAll<HTMLButtonElement>('[data-frame]').forEach((b) => b.classList.toggle('on', b.dataset.frame === f));
  };

  const turnBtn = (label: string, deg: number) => {
    const b = el('button', { class: 'lg-round', type: 'button', title: t(deg < 0 ? 'characters.look.turnLeft' : 'characters.look.turnRight') }, label);
    let held = 0;
    const stop = () => { clearInterval(held); held = 0; };
    b.addEventListener('pointerdown', () => { rotate(deg); held = window.setInterval(() => rotate(deg), 40); });
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointerleave', stop);
    return b;
  };
  const frameToggle = el('div', { class: 'toggle lg-frames' });
  for (const [f, label] of [['body', t('characters.look.fullLength')], ['face', t('characters.look.closeUp')]] as const) {
    const b = el('button', { type: 'button', class: f === framing ? 'on' : '', 'data-frame': f }, label);
    b.onclick = () => setFraming(f);
    frameToggle.append(b);
  }
  const dice = el('button', { class: 'btn btn-ghost lg-dice', type: 'button', title: t('characters.look.fateTitle') }, glyph('dice'), el('span', {}, t('characters.look.surprise')));
  dice.onclick = () => randomise();
  // Undo and start over: every pick, a body swap or a roll of the dice can be taken back.
  const undo = el('button', { class: 'lg-round lg-undo', type: 'button', title: `${t('characters.look.undo')} (Ctrl+Z)`, 'aria-label': t('characters.look.undo'), disabled: '' }, glyph('undo')) as HTMLButtonElement;
  undo.onclick = () => send('creatorUndo');
  const restart = el('button', { class: 'lg-round lg-restart', type: 'button', title: t('characters.look.startOver'), 'aria-label': t('characters.look.startOver'), disabled: '' }, glyph('refresh')) as HTMLButtonElement;
  restart.onclick = () => send('creatorReset');
  listen('creatorHistory', (h: { undo: number; changed: boolean }) => {
    undo.disabled = !(h.undo > 0);
    restart.disabled = !(h.changed || h.undo > 0);
  });
  toolbar.append(
    el('div', { class: 'lg-group' }, turnBtn('⟲', -6), frameToggle, turnBtn('⟳', 6)),
    el('div', { class: 'lg-group' }, undo, restart, dice),
    el('div', { class: 'hint lg-hint' }, t('characters.look.dragHint'), ' ', el('kbd', {}, 'Q'), ' ', el('kbd', {}, 'E'), ' · ', el('kbd', {}, 'Ctrl'), '+', el('kbd', {}, 'Z'), ' ', t('characters.look.toUndo')));

  /* ---------- painting ---------- */

  const available = (s: Section) => {
    if (s.cat === 'facialHair' || s.cat === 'facialHairColor') return !!caps?.facialHair && (schema?.categories[s.cat]?.count ?? 0) > 0;
    return (schema?.categories[s.cat]?.count ?? 0) > 0;
  };
  const extraCats = () => Object.keys(schema?.categories ?? {}).filter((c) => !KNOWN.has(c) && (schema!.categories[c]!.count > 0));
  const visibleTabs = (): Tab[] => {
    const list = TABS.filter((t) => t.sections.some(available));
    const extra = extraCats();
    if (extra.length) list.push({ id: 'more', label: `${K}tab.more`, glyph: 'sparkle', sections: extra.map((c) => ({ cat: c, label: humanise(c) })) });
    list.push({ id: 'voice', label: `${K}tab.voice`, glyph: 'music', sections: [] });
    return list;
  };

  function paint() {
    root.classList.toggle('ready', status === 'ready' && !!schema);
    veil.hidden = status === 'ready' && !!schema;
    if (status === 'unavailable') {
      veil.replaceChildren(el('div', { class: 'lg-sigil still' }),
        el('p', {}, t(unavailableReason === 'busy' ? 'characters.look.busy' : 'characters.look.unavailable')),
        el('small', {}, t('characters.look.carryOn')));
      panelTitle.textContent = t('characters.create.stepLook');
      tabs.replaceChildren();
      panelBody.replaceChildren(el('p', { class: 'lg-empty' }, t('characters.look.nothingHere')));
      return;
    }
    if (!schema) return;
    const list = visibleTabs();
    if (!list.some((t) => t.id === tab)) tab = list[0]!.id;
    tabs.replaceChildren(...list.map((t) => {
      const b = el('button', { type: 'button', class: `lg-tab${t.id === tab ? ' on' : ''}`, title: tx(t.label) }, el('i', {}, glyph(t.glyph)), el('span', {}, tx(t.label)));
      b.onclick = () => { tab = t.id; paint(); };
      return b;
    }));
    const current = list.find((t) => t.id === tab)!;
    panelTitle.textContent = tx(current.label);
    if (current.id === 'voice') { paintVoice(); return; }
    panelBody.replaceChildren(...(current.id === 'build' ? [bodyPicker()] : []), ...current.sections.filter(available).map(section));
    paintSelections();
    if (tab === 'face' || tab === 'eyes' || tab === 'brows' || tab === 'glasses' || tab === 'marks') setFraming('face');
    if (tab === 'build') setFraming('body');
  }

  function bodyPicker() {
    const toggle = el('div', { class: 'toggle' });
    const now = schema?.gender === 1 ? 'female' : 'male';
    for (const [g, label] of [['female', t('characters.look.feminine')], ['male', t('characters.look.masculine')]] as const) {
      const b = el('button', { type: 'button', class: g === now ? 'on' : '' }, label);
      b.onclick = () => { if (g !== now) send('creatorBody', { gender: g }); };
      toggle.append(b);
    }
    return el('section', { class: 'lg-section' }, el('header', {}, el('span', {}, t('characters.look.body'))), toggle,
      el('p', { class: 'lg-note' }, t('characters.look.bodyNote')));
  }

  function section(s: Section): HTMLElement {
    const cat = schema!.categories[s.cat]!;
    const count = el('em', { class: 'lg-count' });
    const prev = el('button', { class: 'lg-step', type: 'button', title: t('characters.look.previous') }, '‹');
    const next = el('button', { class: 'lg-step', type: 'button', title: t('characters.look.next') }, '›');
    prev.onclick = () => cycle(s, -1);
    next.onclick = () => cycle(s, 1);
    const grid = el('div', { class: 'lg-grid' });
    if (s.none) grid.append(tile(s.cat, '', tx(s.none), 'none'));
    cat.options.forEach((id, i) => grid.append(tile(s.cat, id, String(i + 1).padStart(2, '0'))));
    const parts: HTMLElement[] = [el('header', {}, el('span', {}, tx(s.label)), el('div', { class: 'lg-cycle' }, prev, count, next)), grid];

    if (s.colour) {
      const hexOk = s.cat === 'facialHairColor' ? true : !!caps?.hex[s.cat];
      const swatches = el('div', { class: 'lg-swatches' });
      if (s.followHair) swatches.append(swatch(s.cat, 'hair', t('characters.look.sameAsHair')));
      if (hexOk) {
        for (const c of s.colour === 'eye' ? EYES : HAIR) swatches.append(swatch(s.cat, c));
        const picker = el('input', { type: 'color', class: 'lg-picker', title: t('characters.look.mixOwn') }) as HTMLInputElement;
        // Dragging round the colour wheel fires dozens of inputs: send at most one per frame.
        let hue = 0;
        picker.oninput = () => { if (!hue) hue = requestAnimationFrame(() => { hue = 0; choose(s.cat, picker.value); }); };
        swatches.append(el('label', { class: 'lg-swatch custom', title: t('characters.look.mixOwn') }, picker, '+'));
      }
      if (swatches.childElementCount) parts.push(el('div', { class: 'lg-sub' }, t('characters.look.orOwnColour')), swatches);
    }
    const sec = el('section', { class: 'lg-section', 'data-cat': s.cat }, ...parts);
    (sec as any).count = count;
    return sec;
  }

  function tile(cat: string, id: string, label: string, extra = '') {
    const b = el('button', { type: 'button', class: `lg-tile ${extra}`.trim(), 'data-cat': cat, 'data-id': id, title: id || label }, label);
    b.onclick = () => choose(cat, id);
    return b;
  }
  function swatch(cat: string, value: string, title = value) {
    const b = el('button', { type: 'button', class: `lg-swatch${value === 'hair' ? ' follow' : ''}`, 'data-cat': cat, 'data-id': value, title });
    if (value !== 'hair') b.style.setProperty('--c', value);
    else b.textContent = '≋';
    b.onclick = () => choose(cat, value);
    return b;
  }

  const selected = (cat: string): string => {
    if (!state) return '';
    if (cat === 'glasses') return state.faceGear ?? state.selections.glasses ?? '';
    if (cat === 'facialHair') return state.facialHair ?? '';
    if (cat === 'facialHairColor') return state.facialHairColor ?? '';
    return state.selections[cat] ?? '';
  };

  function paintSelections() {
    panelBody.querySelectorAll<HTMLElement>('[data-cat][data-id]').forEach((b) => {
      const v = selected(b.dataset.cat!);
      b.classList.toggle('on', isHex(v) ? b.dataset.id!.toLowerCase() === v.toLowerCase() : b.dataset.id === v);
    });
    panelBody.querySelectorAll<HTMLElement>('section[data-cat]').forEach((sec) => {
      const cat = sec.dataset.cat!;
      const opts = schema?.categories[cat]?.options ?? [];
      const v = selected(cat);
      const i = opts.indexOf(v);
      (sec as any).count.textContent = i >= 0 ? `${i + 1} / ${opts.length}`
        : isHex(v) || v === 'hair' ? t('characters.look.ownColour')
          : v === '' && CLEARABLE.has(cat) ? t('characters.look.none')
            : cat === 'preset' ? t('characters.look.yourOwn') : t('characters.look.toTry', { count: opts.length }); // the game stops naming a preset once you change anything
    });
    if (tab === 'voice') paintVoice();
  }

  function choose(cat: string, id: string) {
    if (id === '' && !CLEARABLE.has(cat)) return;
    // Show it straight away; the game's answer (creatorState) settles it.
    if (state) {
      if (cat === 'facialHair') state.facialHair = id;
      else if (cat === 'facialHairColor') state.facialHairColor = id;
      else if (cat === 'glasses') state.faceGear = id;
      else state.selections[cat] = id;
    }
    send('creatorPatch', { patch: { [cat]: id } });
    paintSelections();
  }

  function cycle(s: Section, dir: number) {
    const opts = [...(s.none ? [''] : []), ...(schema?.categories[s.cat]?.options ?? [])];
    if (!opts.length) return;
    const i = opts.indexOf(selected(s.cat));
    choose(s.cat, opts[(i + dir + opts.length) % opts.length]!);
  }

  function paintVoice() {
    const tone = el('div', { class: 'toggle' });
    for (const [n, label] of [[0, t('characters.look.voice1')], [1, t('characters.look.voice2')]] as const) {
      const b = el('button', { type: 'button', class: voice.tone === n ? 'on' : '' }, label);
      b.onclick = () => { voice.tone = n; send('creatorVoice', voice); paintVoice(); };
      tone.append(b);
    }
    const pitch = el('input', { type: 'range', min: '-2', max: '2', step: '1', class: 'lg-range' });
    pitch.value = String(voice.pitch);
    pitch.onchange = () => { voice.pitch = Number(pitch.value); send('creatorVoice', voice); };
    const hear = el('button', { class: 'btn btn-ghost', type: 'button' }, glyph('music'), el('span', {}, t('characters.look.hearIt')));
    hear.onclick = () => send('creatorVoice', voice);
    panelBody.replaceChildren(
      el('section', { class: 'lg-section' }, el('header', {}, el('span', {}, t('characters.look.tone'))), tone),
      el('section', { class: 'lg-section' }, el('header', {}, el('span', {}, t('characters.look.pitch')), el('em', { class: 'lg-count' }, t(`characters.look.pitch${voice.pitch + 2}`))),
        pitch, el('div', { class: 'lg-scale' }, el('span', {}, t('characters.look.deep')), el('span', {}, t('characters.look.bright')))),
      caps?.voicePreview ? hear : el('p', { class: 'lg-note' }, t('characters.look.voiceNote')),
    );
  }

  function randomise() {
    if (!schema) return;
    const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
    const patch: Record<string, string> = {};
    for (const [cat, c] of Object.entries(schema.categories)) {
      if (!c.count || cat === 'preset') continue;
      if (cat.startsWith('marking')) continue; // a random scar is rarely what anyone wanted
      if (cat === 'glasses' || cat === 'facialHair') {
        // Most people don't wear spectacles, and not everyone has a beard.
        patch[cat] = Math.random() < 0.7 ? '' : pick(c.options);
        continue;
      }
      if (cat === 'browColour' || cat === 'facialHairColor') { patch[cat] = 'hair'; continue; }
      patch[cat] = pick(c.options);
    }
    if (!caps?.facialHair) { delete patch.facialHair; delete patch.facialHairColor; }
    send('creatorPatch', { patch });
  }

  /* ---------- F7: line the camera up (server owners) ---------- */

  type Frame = { dist: number; height: number; pitch: number; fov: number; shift: number };
  let frames: Record<'body' | 'face', Frame> | null = null;
  let tuner: HTMLElement | null = null;
  listen('creatorFrames', (p: { frames: Record<'body' | 'face', Frame> }) => { frames = p.frames; if (tuner) paintTuner(); });
  const RANGES: Record<keyof Frame, [number, number, number]> = { dist: [30, 1500, 5], height: [-100, 250, 1], pitch: [-45, 45, 1], fov: [10, 100, 1], shift: [-300, 300, 1] };

  function paintTuner() {
    if (!tuner || !frames) return;
    const f = frames[framing];
    const rows = (Object.keys(RANGES) as (keyof Frame)[]).map((k) => {
      const [lo, hi, step] = RANGES[k];
      const input = el('input', { type: 'range', min: String(lo), max: String(hi), step: String(step), class: 'lg-range' });
      input.value = String(f[k]);
      const out = el('output', {}, String(f[k]));
      input.oninput = () => { out.textContent = input.value; send('creatorTune', { framing, frame: { [k]: Number(input.value) } }); };
      return el('label', {}, k, input, out);
    });
    const copy = el('button', { class: 'btn btn-gold', type: 'button' }, t('characters.look.copyForConfig'));
    copy.onclick = () => { send('copyText', { text: JSON.stringify({ camera: frames }, null, 2) }); copy.textContent = t('characters.look.copied'); };
    const close = el('button', { class: 'btn btn-ghost', type: 'button' }, t('characters.look.close'));
    close.onclick = () => toggleTuner();
    tuner.replaceChildren(
      el('h4', {}, el('span', {}, t('characters.look.mirrorCamera')), el('span', {}, t(framing === 'body' ? 'characters.look.fullLength' : 'characters.look.closeUp'))),
      ...rows,
      el('small', {}, t('characters.look.pasteHint')),
      el('div', { class: 'row' }, close, copy));
  }
  function toggleTuner() {
    if (tuner) { tuner.remove(); tuner = null; return; }
    tuner = el('div', { class: 'lg-tune' });
    root.append(tuner);
    send('creatorFrames');
    paintTuner();
  }

  paint();

  return {
    element: root,
    setBody(body) { send('creatorBody', { gender: body }); },
    key(e) {
      if (e.key === 'F7') { toggleTuner(); return true; }
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return false;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { if (!undo.disabled) send('creatorUndo'); return true; }
      const k = e.key.toLowerCase();
      if (k === 'q') { rotate(-12); return true; }
      if (k === 'e') { rotate(12); return true; }
      return false;
    },
    destroy() { for (const off of offs.splice(0)) off(); if (raf) cancelAnimationFrame(raf); },
  };
}
