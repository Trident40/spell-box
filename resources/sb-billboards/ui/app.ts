/* sb-billboards' page: the staff panel, and the controls strip shown while placing a board or
   picking a mesh from the world. The client script drives it with Web.emit and acts on what it
   sends back; the server checks everything again. */

import { $, el, glyph, on, send, type Kid } from '@spellbox/ui-kit';
import { describeContent, toTexture, type BoardContent, type TemplateName } from '../shared/content.js';
import type { BoardModel } from '../shared/placement.js';

interface Board { id: string; model: string; label: string; area: string; centre: { x: number; y: number; z: number }; facing: number; scale: number; content: BoardContent; distance: number | null; missing: boolean; summary: string }
interface Model extends BoardModel { name: string; fromConfig: boolean; boards: number }
interface Template { name: TemplateName; label: string; hint: string; fields: Record<string, string>; size: { width: number; height: number } }
interface Data { boards: Board[]; models: Model[]; images: string[]; templates: Template[]; allowUrls: boolean; allowImageLinks: boolean; maxBoards: number; ghostMesh: boolean; lookingAt: string | null; area: string | null }

const panel = $('#panel');
const body = panel.querySelector('.tab-body') as HTMLElement;
const toastLine = panel.querySelector('.toast-line') as HTMLElement;
let data: Data | null = null;
let tab: 'boards' | 'new' | 'models' = 'boards';
/** The board being edited, or null for a new one. */
let editing: Board | null = null;

const fmt = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const btn = (label: string, cls: string, onClick: () => void, attrs: Record<string, string> = {}) => {
  const b = el('button', { class: `btn ${cls}`, ...attrs }, label);
  b.addEventListener('click', onClick);
  return b;
};
const field = (label: string, input: HTMLElement, hint?: string) => el('label', { class: 'field' }, el('span', {}, label), input, hint ? el('small', { class: 'hint' }, hint) : null);
const input = (value: string, attrs: Record<string, string> = {}) => { const i = el('input', { class: 'input', ...attrs }); i.value = value; return i; };
const select = (options: [string, string][], value: string) => {
  const s = el('select', { class: 'input' });
  for (const [v, l] of options) { const o = el('option', { value: v }, l); if (v === value) o.selected = true; s.append(o); }
  return s;
};

/* =====================================================================================
 * The panel
 * ===================================================================================== */

on('open', ({ data: d, note }: { data: Data; note: { ok: boolean; message: string } | null }) => {
  data = d;
  if (d.lookingAt) { editing = d.boards.find((b) => b.id === d.lookingAt) ?? null; tab = editing ? 'new' : tab; }
  else if (editing) editing = d.boards.find((b) => b.id === editing!.id) ?? null;
  if (!d.models.length && tab === 'new') tab = 'models';
  panel.hidden = false;
  panel.classList.remove('leaving');
  paint();
  toast(note);
});
on('close', () => hide());
on('picked', ({ name, model }: { name: string; model: BoardModel }) => {
  tab = 'models';
  paint();
  modelEditor({ ...model, name, fromConfig: false, boards: 0 }, true);
});

function hide() {
  if (panel.hidden) return;
  panel.classList.add('leaving');
  setTimeout(() => { panel.hidden = true; panel.classList.remove('leaving'); }, 240);
}
panel.querySelector('.close')!.addEventListener('click', () => send('close'));
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) send('close'); });
for (const t of Array.from(panel.querySelectorAll<HTMLButtonElement>('.tab'))) {
  t.addEventListener('click', () => { tab = t.dataset.tab as typeof tab; if (tab === 'new' && t.dataset.fresh !== 'no') editing = null; paint(); });
}

let toastTimer = 0;
function toast(note: { ok: boolean; message: string } | null) {
  clearTimeout(toastTimer);
  if (!note) { toastLine.hidden = true; return; }
  toastLine.hidden = false;
  toastLine.textContent = note.message;
  toastLine.className = `toast-line ${note.ok ? 'ok' : 'bad'}`;
  toastTimer = window.setTimeout(() => { toastLine.hidden = true; }, 5000);
}

function paint() {
  if (!data) return;
  const d = data;
  (panel.querySelector('.count') as HTMLElement).textContent = `${d.boards.length} of ${d.maxBoards} boards up${d.area ? ` · you're on ${d.area}` : ''}`;
  for (const t of Array.from(panel.querySelectorAll<HTMLButtonElement>('.tab'))) {
    t.classList.toggle('on', t.dataset.tab === tab);
    if (t.dataset.tab === 'new') t.textContent = editing ? 'Edit board' : 'New board';
  }
  body.replaceChildren(tab === 'boards' ? boardsTab(d) : tab === 'new' ? boardForm(d) : modelsTab(d));
}

/* ---------------- boards ---------------- */

function boardsTab(d: Data): HTMLElement {
  if (!d.boards.length) {
    return el('div', { class: 'empty-state' },
      el('div', { class: 'glyph' }, glyph('sparkle', '', true)),
      el('p', {}, 'No boards up yet.'),
      d.models.length
        ? btn('Put one up', 'btn-gold', () => { editing = null; tab = 'new'; paint(); })
        : el('p', { class: 'dim' }, 'Start in Models: pick a sign or a painting from the world to use as a board.'));
  }
  const list = el('div', { class: 'rows' });
  for (const b of d.boards) {
    const confirmBox = el('span', { class: 'confirm' });
    const row = el('div', { class: `row${b.id === d.lookingAt ? ' looked' : ''}${b.missing ? ' broken' : ''}` },
      el('div', { class: 'thumb' }, thumb(b.content)),
      el('div', { class: 'what' },
        el('div', { class: 'label' }, b.label),
        el('div', { class: 'sub' }, `${b.summary} · ${b.model}${b.missing ? ' (model missing)' : ''}`)),
      el('div', { class: 'where' }, b.distance === null ? el('span', { class: 'dim' }, b.area) : `${fmt(b.distance)} m`, el('code', {}, b.id)),
      el('div', { class: 'acts' },
        btn('Edit', 'btn-ghost sm', () => { editing = b; tab = 'new'; paint(); }),
        btn('Move', 'btn-ghost sm', () => send('move', { id: b.id }), b.missing ? { disabled: '' } : {}),
        btn('Take down', 'btn-ghost sm danger', () => {
          confirmBox.replaceChildren(el('span', {}, 'Sure? '), btn('Yes', 'btn-ghost sm danger', () => send('remove', { id: b.id })), btn('No', 'btn-ghost sm', () => confirmBox.replaceChildren()));
        }),
        confirmBox));
    list.append(row);
  }
  return el('div', {}, list, el('p', { class: 'how' }, 'Tip: look at a board and type /billboard to jump straight to it.'));
}

/** A small preview of what a board shows. */
function thumb(content: BoardContent): HTMLElement {
  if (content.kind === 'image') { const i = el('img', { src: `../../images/${content.file}`, alt: '' }); return i; }
  if (content.kind === 'url') return el('div', { class: 'thumb-web' }, 'www');
  if (content.kind === 'link') return el('img', { src: content.url, alt: '', referrerpolicy: 'no-referrer' });
  const t = toTexture(content);
  if (!('web' in t)) return el('div');
  const frame = el('iframe', { src: t.web.url, tabindex: '-1', scrolling: 'no' }) as HTMLIFrameElement;
  frame.style.width = `${t.web.width}px`;
  frame.style.height = `${t.web.height}px`;
  const k = Math.min(64 / t.web.width, 48 / t.web.height);
  frame.style.transform = `scale(${k})`;
  frame.style.left = `${(64 - t.web.width * k) / 2}px`;
  frame.style.top = `${(48 - t.web.height * k) / 2}px`;
  return el('div', { class: 'thumb-frame' }, frame);
}

/* ---------------- new / edit ---------------- */

function boardForm(d: Data): HTMLElement {
  if (!d.models.length) return el('div', { class: 'empty-state' }, el('p', {}, 'You need a board model first.'), btn('Go to Models', 'btn-gold', () => { tab = 'models'; paint(); }));
  const start: BoardContent = editing?.content ?? { kind: 'template', template: 'notice', fields: { title: 'Notice', body: 'Write something here.' }, animated: true };
  let content: BoardContent = JSON.parse(JSON.stringify(start));

  const modelSel = select(d.models.map((m) => [m.name, `${m.label} · ${Math.round(m.size.width)}×${Math.round(m.size.height)} cm`]), editing?.model ?? d.models[0]!.name);
  if (editing) modelSel.disabled = true;
  const label = input(editing?.label ?? '', { placeholder: 'A name for the list (optional)', maxlength: '60' });
  const scale = input(String(editing?.scale ?? 1), { type: 'number', step: '0.05', min: '0.05', max: '50' });

  const kinds: [BoardContent['kind'], string][] = [
    ['template', 'Design'],
    ...(d.allowImageLinks ? [['link', 'Picture link'] as [BoardContent['kind'], string]] : []),
    ['image', 'Server image'],
    ...(d.allowUrls ? [['url', 'Web page'] as [BoardContent['kind'], string]] : []),
  ];
  const seg = el('div', { class: 'seg' });
  const fieldsBox = el('div', { class: 'fields' });
  const preview = el('div', { class: 'preview' });

  const refreshPreview = () => {
    preview.replaceChildren();
    if (content.kind === 'image') {
      preview.append(content.file ? el('img', { src: `../../images/${content.file}`, alt: '' }) : el('div', { class: 'dim' }, 'Pick an image'));
      return;
    }
    const t = toTexture(content);
    if (!('web' in t)) return;
    const box = el('div', { class: 'preview-frame' });
    const f = el('iframe', { src: t.web.url, tabindex: '-1', scrolling: 'no' }) as HTMLIFrameElement;
    const k = Math.min(300 / t.web.width, 300 / t.web.height);
    f.style.width = `${t.web.width}px`;
    f.style.height = `${t.web.height}px`;
    f.style.transform = `scale(${k})`;
    box.style.width = `${t.web.width * k}px`;
    box.style.height = `${t.web.height * k}px`;
    box.append(f);
    preview.append(box, el('div', { class: 'dim small' }, `${t.web.width} × ${t.web.height} px${content.kind === 'template' && content.animated !== false ? ' · animated' : ''}`));
  };
  let previewTimer = 0;
  const changed = () => { clearTimeout(previewTimer); previewTimer = window.setTimeout(refreshPreview, 250); };

  const paintFields = () => {
    for (const b of Array.from(seg.querySelectorAll('button'))) b.classList.toggle('on', b.dataset.kind === content.kind);
    fieldsBox.replaceChildren();
    if (content.kind === 'template') {
      const c = content;
      const tSel = select(d.templates.map((t) => [t.name, t.label]), c.template);
      tSel.addEventListener('change', () => {
        const t = d.templates.find((x) => x.name === tSel.value)!;
        content = { kind: 'template', template: t.name, fields: {}, animated: c.animated !== false, width: t.size.width, height: t.size.height };
        paintFields(); changed();
      });
      const tpl = d.templates.find((x) => x.name === c.template)!;
      fieldsBox.append(field('Design', tSel, tpl.hint));
      for (const [key, lbl] of Object.entries(tpl.fields)) {
        const long = key === 'body';
        const i = long ? el('textarea', { class: 'input', rows: '4', maxlength: '400' }) : input('', { maxlength: '400' });
        (i as HTMLInputElement).value = c.fields[key] ?? '';
        i.addEventListener('input', () => { c.fields[key] = (i as HTMLInputElement).value; changed(); });
        fieldsBox.append(field(lbl, i));
      }
      const anim = el('label', { class: 'check' }, el('input', { type: 'checkbox' }), el('span', {}, 'Animated'));
      const box = anim.querySelector('input')!;
      box.checked = c.animated !== false;
      box.addEventListener('change', () => { c.animated = box.checked; changed(); });
      fieldsBox.append(anim);
    } else if (content.kind === 'image') {
      const c = content;
      if (!d.images.length) {
        fieldsBox.append(el('p', { class: 'dim' }, 'No images yet. Put PNG, JPEG or BMP files in sb-billboards/images/ on the server and restart the resource.'));
      } else {
        if (!c.file) c.file = d.images[0]!;
        const s = select(d.images.map((f) => [f, f]), c.file);
        s.addEventListener('change', () => { c.file = s.value; changed(); });
        fieldsBox.append(field('Image', s, 'From sb-billboards/images/. Match the picture to the board’s shape.'));
      }
    } else if (content.kind === 'link') {
      const c = content;
      const u = input(c.url ?? '', { placeholder: 'https://i.imgur.com/AbC123.png' });
      u.addEventListener('input', () => { c.url = u.value.trim(); changed(); });
      const fit = select([['cover', 'Fill the board (crops the edges)'], ['contain', 'Whole picture (may leave bars)']], c.fit ?? 'cover');
      fit.addEventListener('change', () => { c.fit = fit.value as 'cover' | 'contain'; changed(); });
      const SHAPES: [string, string, number, number][] = [['square', 'Square', 1024, 1024], ['portrait', 'Portrait (3:4)', 768, 1024], ['landscape', 'Landscape (2:1)', 1024, 512], ['wide', 'Wide (16:9)', 1280, 720]];
      const cur = SHAPES.find(([, , w, h]) => w === (c.width ?? 1024) && h === (c.height ?? 1024))?.[0] ?? 'square';
      const shape = select(SHAPES.map(([k, l]) => [k, l]), cur);
      shape.addEventListener('change', () => { const s = SHAPES.find(([k]) => k === shape.value)!; c.width = s[2]; c.height = s[3]; changed(); });
      fieldsBox.append(
        field('Picture link', u, 'Any https:// picture: PNG, JPEG, GIF (animated), WebP, SVG. Imgur links work, .gifv and short mp4/webm clips play silently on a loop. For albums, open the picture and copy its own link.'),
        el('div', { class: 'two' }, field('Fit', fit), field('Picture shape', shape, 'Match the board\u2019s shape.')));
    } else {
      const c = content;
      const u = input(c.url ?? 'https://', { placeholder: 'https://...' });
      u.addEventListener('input', () => { c.url = u.value.trim(); });
      const w = input(String(c.width ?? 1024), { type: 'number', min: '16', max: '4096' });
      const h = input(String(c.height ?? 512), { type: 'number', min: '16', max: '4096' });
      w.addEventListener('input', () => { c.width = Number(w.value); });
      h.addEventListener('input', () => { c.height = Number(h.value); });
      fieldsBox.append(field('Web page', u, 'Shown live, animations and all. Nobody can click it.'), el('div', { class: 'two' }, field('Width (px)', w), field('Height (px)', h)));
    }
    refreshPreview();
  };
  for (const [k, l] of kinds) {
    const b = el('button', { class: 'seg-btn', 'data-kind': k }, l);
    b.addEventListener('click', () => {
      if (content.kind === k) return;
      content = k === 'template' ? { kind: 'template', template: 'notice', fields: {}, animated: true }
        : k === 'image' ? { kind: 'image', file: d.images[0] ?? '' }
          : k === 'link' ? { kind: 'link', url: '', fit: 'cover', width: 1024, height: 1024 }
            : { kind: 'url', url: 'https://', width: 1024, height: 512 };
      paintFields();
    });
    seg.append(b);
  }
  paintFields();

  const go = () => {
    const out = { model: modelSel.value, content, label: label.value, scale: Number(scale.value) || 1 };
    if (!editing) return send('place', out);
    send('edit', { id: editing.id, content, label: label.value, scale: Number(scale.value) || editing.scale });
  };
  const actions: Kid[] = editing
    ? [btn('Save changes', 'btn-gold', go), btn('Move it', 'btn-ghost', () => send('move', { id: editing!.id })), btn('New board instead', 'btn-ghost', () => { editing = null; paint(); })]
    : [btn('Place in the world', 'btn-gold', go)];

  return el('div', { class: 'form' },
    el('div', { class: 'form-main' },
      editing ? el('div', { class: 'editing' }, 'Editing ', el('b', {}, editing.label), ' ', el('code', {}, editing.id)) : null,
      field('Board model', modelSel),
      el('div', { class: 'seg-wrap' }, el('span', { class: 'seg-label' }, 'Shows'), seg),
      fieldsBox,
      el('div', { class: 'two' }, field('Name', label), field('Size', scale, 'You can also resize while placing (Z / X).')),
      el('div', { class: 'actions' }, ...actions)),
    el('aside', { class: 'form-side' }, el('div', { class: 'side-label' }, 'Preview'), preview));
}

/* ---------------- models ---------------- */

function modelsTab(d: Data): HTMLElement {
  const top = el('div', { class: 'models-top' },
    el('p', { class: 'how' }, 'A model is a mesh from the game that can carry a picture: a sign, a painting, a poster. Aim at one in the world to copy it.'),
    btn('Pick from the world', 'btn-gold', () => send('pick')));
  const list = el('div', { class: 'rows' });
  for (const m of d.models) {
    list.append(el('div', { class: 'row' },
      el('div', { class: 'what' },
        el('div', { class: 'label' }, m.label, m.fromConfig ? el('span', { class: 'tag sb-ribbon dim' }, 'config') : null),
        el('div', { class: 'sub mono' }, m.mesh)),
      el('div', { class: 'where' }, `${Math.round(m.size.width)}×${Math.round(m.size.height)} cm`, el('span', { class: 'dim' }, `${m.boards} board${m.boards === 1 ? '' : 's'}`)),
      el('div', { class: 'acts' }, m.fromConfig ? el('span', { class: 'dim small' }, 'Edit in config/billboards.json') : btn('Edit', 'btn-ghost sm', () => modelEditor(m, false)))));
  }
  const editorSlot = el('div', { class: 'model-editor-slot' });
  return el('div', {}, top, d.models.length ? list : el('div', { class: 'empty-state' }, el('div', { class: 'glyph' }, glyph('sparkle', '', true)), el('p', {}, 'No models yet. Pick a sign or a painting from the world to start.')), editorSlot);
}

const PARAMS = ['Diffuse Map', 'Diffuse', 'BaseColor', 'Base Color', 'Albedo', 'Texture'];

function modelEditor(m: Model, fresh: boolean) {
  const slot = body.querySelector('.model-editor-slot') as HTMLElement | null;
  if (!slot) return;
  const name = input(m.name, { maxlength: '40', placeholder: 'shop_sign' });
  if (!fresh) name.disabled = true;
  const label = input(m.label, { maxlength: '40' });
  const mesh = input(m.mesh, { class: 'input mono' });
  const slotIn = input(String(m.slot), { type: 'number', min: '0', max: '255' });
  const param = input(m.parameter, { list: 'params' });
  const list = el('datalist', { id: 'params' }, ...PARAMS.map((p) => el('option', { value: p })));
  const w = input(String(m.size.width), { type: 'number', step: '0.1' });
  const h = input(String(m.size.height), { type: 'number', step: '0.1' });
  const dpt = input(String(m.size.depth), { type: 'number', step: '0.1' });
  const pivot = input(String(m.pivotUp), { type: 'number', step: '0.1' });
  const face = input(String(m.faceYaw), { type: 'number', step: '1' });
  const material = input(m.material ?? '', { class: 'input mono', placeholder: 'optional /Game/.../MI_X.MI_X' });
  const turn = (by: number) => { face.value = String(((Number(face.value) || 0) + by + 540) % 360 - 180); };
  const save = () => send('saveModel', {
    name: name.value.trim(),
    model: {
      label: label.value.trim(), mesh: mesh.value.trim(), slot: Number(slotIn.value) || 0, parameter: param.value.trim() || 'Diffuse Map',
      size: { width: Number(w.value), height: Number(h.value), depth: Number(dpt.value) }, pivotUp: Number(pivot.value), faceYaw: Number(face.value) || 0,
      ...(material.value.trim() ? { material: material.value.trim() } : {}),
    },
  });
  const remove = el('span', { class: 'confirm' });
  slot.replaceChildren(el('div', { class: 'model-editor' },
    el('h3', {}, fresh ? 'New model' : `Edit ${m.label}`),
    fresh ? el('p', { class: 'how' }, 'Copied from the world. Check the name, then save. If the picture doesn’t show on boards, try the other texture names, or slot 1.') : null,
    el('div', { class: 'two' }, field('Name (for configs)', name), field('Label', label)),
    field('Mesh', mesh),
    el('div', { class: 'two' }, field('Material slot', slotIn), field('Texture name', param, '"Diffuse Map" on signs, "Diffuse" on paintings.')), list,
    el('div', { class: 'three' }, field('Width cm', w), field('Height cm', h), field('Depth cm', dpt)),
    el('div', { class: 'two' }, field('Pivot above bottom (cm)', pivot), el('div', { class: 'field' }, el('span', {}, 'Front faces (deg)'), el('div', { class: 'inline' }, face, btn('Flip', 'btn-ghost sm', () => turn(180)), btn('Turn 90°', 'btn-ghost sm', () => turn(90))))),
    field('Material override', material, 'Only for a mesh whose own material has no picture slot.'),
    el('div', { class: 'actions' }, btn('Save model', 'btn-gold', save),
      !fresh && !m.fromConfig ? btn('Remove', 'btn-ghost danger', () => remove.replaceChildren(el('span', {}, 'Sure? '), btn('Yes', 'btn-ghost sm danger', () => send('removeModel', { name: m.name })), btn('No', 'btn-ghost sm', () => remove.replaceChildren()))) : null,
      remove)));
  slot.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* =====================================================================================
 * The tool strip (placing and picking)
 * ===================================================================================== */

const tool = $('#tool');
const reticle = $('#reticle');
const chips = tool.querySelector('.chips') as HTMLElement;
const note = tool.querySelector('.note') as HTMLElement;
const keys = tool.querySelector('.keys') as HTMLElement;
let noteTimer = 0;

const only = (...xs: (Node | null)[]) => xs.filter((x): x is Node => !!x);
const key = (k: string, what: string) => el('span', { class: 'k' }, el('kbd', {}, k), what);

on('placing', ({ model, editing: id, keys: labels }: { model: string; editing: string | null; keys: { place: string; cancel: string } }) => {
  hide();
  tool.hidden = false; reticle.hidden = false;
  tool.className = 'placing';
  (tool.querySelector('.tool-kind') as HTMLElement).textContent = id ? 'Moving' : 'Placing';
  (tool.querySelector('.tool-name') as HTMLElement).textContent = model;
  keys.replaceChildren(
    key(labels.place, 'put it up'), key('Shift + ' + labels.place, 'and another'), key('Wheel / Q E', 'turn'), key('Z X', 'size'),
    key('R F', 'raise / lower'), key('G', 'snap on/off'), key('T', 'reset'), key('Alt', 'hold to walk'), key(labels.cancel, 'cancel'));
  note.hidden = true;
});
on('picking', ({ keys: labels }: { keys: { place: string; cancel: string } }) => {
  hide();
  tool.hidden = false; reticle.hidden = false;
  tool.className = 'picking';
  (tool.querySelector('.tool-kind') as HTMLElement).textContent = 'Pick a model';
  (tool.querySelector('.tool-name') as HTMLElement).textContent = 'Aim at a sign, a painting or a poster';
  chips.replaceChildren();
  keys.replaceChildren(key(labels.place, 'use this one'), key('Alt', 'hold to walk'), key(labels.cancel, 'cancel'));
  note.hidden = true;
});
on('toolOff', () => { tool.hidden = true; reticle.hidden = true; });

const SURFACE: Record<string, string> = { wall: 'On the wall', floor: 'Standing', ceiling: 'Hanging', free: 'In the air' };
on('aim', (a: { surface: string; free: boolean; scale: number; spin: number; lift: number; width: number; height: number; distance: number | null }) => {
  const bad = a.surface === 'free' && !a.free;
  tool.classList.toggle('bad', bad);
  chips.replaceChildren(...only(
    el('span', { class: `chip sb-ribbon surface ${bad ? 'bad' : ''}` }, bad ? 'Nothing to stick to' : SURFACE[a.surface] ?? a.surface),
    el('span', { class: 'chip sb-ribbon' }, `${a.width} × ${a.height} cm`),
    a.spin ? el('span', { class: 'chip sb-ribbon' }, `turned ${a.spin > 0 ? '+' : ''}${fmt(a.spin)}°`) : null,
    a.lift ? el('span', { class: 'chip sb-ribbon' }, `${a.lift > 0 ? 'up' : 'down'} ${fmt(Math.abs(a.lift))} cm`) : null,
    a.free ? el('span', { class: 'chip sb-ribbon on' }, 'snap off') : null,
    a.distance !== null ? el('span', { class: 'chip sb-ribbon dim' }, `${a.distance} m away`) : null,
  ));
});
on('pickAim', (p: { mesh: string | null; actor?: string; size?: { w: number; h: number }; entity?: string | null }) => {
  tool.classList.toggle('bad', !p.mesh);
  chips.replaceChildren(...only(p.mesh
    ? el('span', { class: 'chip sb-ribbon mono' }, p.mesh.split('/').pop()!.split('.')[0]!)
    : el('span', { class: 'chip sb-ribbon bad' }, p.entity === 'worldObject' ? "That's a spawned object, not part of the world" : 'Nothing pickable here'),
  p.size ? el('span', { class: 'chip sb-ribbon' }, `${p.size.w} × ${p.size.h} cm`) : null));
});
on('aimNote', ({ ok, message }: { ok: boolean; message: string }) => {
  clearTimeout(noteTimer);
  note.hidden = false;
  note.textContent = message;
  note.className = `note ${ok ? 'ok' : 'bad'}`;
  noteTimer = window.setTimeout(() => { note.hidden = true; }, 3500);
});

// Used by tests and the docs screenshots in a normal browser.
(window as unknown as { __describe?: typeof describeContent }).__describe = describeContent;

// Tell the client script we're listening; until then everything it sends is held back.
send('ready');
