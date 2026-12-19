/* sb-billboards' page: the staff panel, and the controls strip shown while placing a board or
   picking a mesh from the world. The client script drives it with Web.emit and acts on what it
   sends back; the server checks everything again. */

import { $, el, glyph, on, send, type Kid } from '@spellbox/ui-kit';
import { cleanContent, describeContent, directImageLink, linkAdvice, ratioLabel, shapeFor, SHAPES, toTexture, VIDEO_LINK, type BoardContent, type TemplateName } from '../shared/content.js';
import type { BoardModel } from '../shared/placement.js';

interface Board { id: string; model: string; label: string; area: string; centre: { x: number; y: number; z: number }; facing: number; scale: number; content: BoardContent; distance: number | null; missing: boolean; summary: string }
interface Model extends BoardModel { name: string; fromConfig: boolean; boards: number }
interface Template { name: TemplateName; label: string; hint: string; fields: Record<string, string>; size: { width: number; height: number } }
interface Data { boards: Board[]; models: Model[]; images: string[]; templates: Template[]; allowUrls: boolean; allowImageLinks: boolean; maxBoards: number; ghostMesh: boolean; lookingAt: string | null; area: string | null; undo?: string | null }

const panel = $('#panel');
const body = panel.querySelector('.tab-body') as HTMLElement;
const toastLine = panel.querySelector('.toast-line') as HTMLElement;
const undoBtn = panel.querySelector('.undo') as HTMLButtonElement;
let data: Data | null = null;
let tab: 'boards' | 'new' | 'models' = 'boards';
/** The board being edited, or null for a new one. */
let editing: Board | null = null;
/** Search text on the Boards tab; kept while the panel refreshes. */
let query = '';
/**
 * What's typed into the board form but not saved yet. Turning or raising a board from the form
 * refreshes the panel; this keeps the half-written notice from being lost when it does.
 */
let draft: { forId: string | null; content: BoardContent; label: string; scale: string; model: string } | null = null;

const fmt = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const btn = (label: Kid, cls: string, onClick: () => void, attrs: Record<string, string> = {}) => {
  const b = el('button', { class: `btn ${cls}`, type: 'button', ...attrs }, label);
  b.addEventListener('click', onClick);
  return b;
};
const field = (label: string, input: HTMLElement, hint?: Kid) => el('label', { class: 'field' }, el('span', {}, label), input, hint ? el('small', { class: 'hint' }, hint) : null);
const input = (value: string, attrs: Record<string, string> = {}) => { const i = el('input', { class: 'input', ...attrs }); i.value = value; return i; };
const select = (options: [string, string][], value: string) => {
  const s = el('select', { class: 'input' });
  for (const [v, l] of options) { const o = el('option', { value: v }, l); if (v === value) o.selected = true; s.append(o); }
  return s;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/* =====================================================================================
 * The panel
 * ===================================================================================== */

on('open', ({ data: d, note }: { data: Data; note: { ok: boolean; message: string } | null }) => {
  const wasOpen = !panel.hidden;
  data = d;
  if (d.lookingAt && !wasOpen) { editing = d.boards.find((b) => b.id === d.lookingAt) ?? null; tab = editing ? 'new' : tab; }
  else if (editing) editing = d.boards.find((b) => b.id === editing!.id) ?? null;
  if (!d.models.length && tab === 'new') tab = 'models';
  panel.hidden = false;
  panel.classList.remove('leaving');
  paint(wasOpen);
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
undoBtn.addEventListener('click', () => { if (data?.undo) send('undo'); });
window.addEventListener('keydown', (e) => {
  if (panel.hidden) return;
  if (e.key === 'Escape') { send('close'); return; }
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
  // Ctrl+Z undoes your last board change, unless you're undoing typing in a box.
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && data?.undo) { e.preventDefault(); send('undo'); return; }
  if (e.key === '/' && !typing && tab === 'boards') { e.preventDefault(); (body.querySelector('.search') as HTMLInputElement | null)?.focus(); }
});
for (const t of Array.from(panel.querySelectorAll<HTMLButtonElement>('.tab'))) {
  t.addEventListener('click', () => {
    const to = t.dataset.tab as typeof tab;
    if (to === 'new' && tab === 'new' && editing) { editing = null; draft = null; }
    tab = to;
    paint();
  });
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

let paintedTab: 'boards' | 'new' | 'models' | null = null;
/** Redraws the open tab. A refresh of the same tab keeps where you'd scrolled to. */
function paint(keepScroll = false) {
  if (!data) return;
  const d = data;
  const scroll = keepScroll && paintedTab === tab ? body.scrollTop : 0;
  const full = d.boards.length / Math.max(1, d.maxBoards);
  const count = panel.querySelector('.count') as HTMLElement;
  count.replaceChildren(el('span', {}, `${d.boards.length} of ${d.maxBoards} boards up`));
  if (d.area) count.append(el('span', { class: 'dim' }, ` · you're on ${d.area}`));
  const meter = panel.querySelector('.meter i') as HTMLElement;
  meter.style.width = `${Math.min(100, full * 100)}%`;
  meter.parentElement!.classList.toggle('high', full >= 0.9);
  undoBtn.hidden = !d.undo;
  undoBtn.title = d.undo ? `Undo: ${d.undo} (Ctrl+Z)` : '';
  (undoBtn.querySelector('.what') as HTMLElement).textContent = d.undo ?? '';
  for (const t of Array.from(panel.querySelectorAll<HTMLButtonElement>('.tab'))) {
    t.classList.toggle('on', t.dataset.tab === tab);
    if (t.dataset.tab === 'new') t.textContent = editing ? 'Edit board' : 'New board';
  }
  body.classList.toggle('instant', paintedTab === tab && keepScroll);
  body.replaceChildren(tab === 'boards' ? boardsTab(d) : tab === 'new' ? boardForm(d) : modelsTab(d));
  body.scrollTop = scroll;
  paintedTab = tab;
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
  const shown = el('span', { class: 'dim small' });
  const search = input(query, { class: 'input search', placeholder: 'Find a board by name, what it shows, model or id  ( / )', spellcheck: 'false' });
  const fill = () => {
    const q = query.trim().toLowerCase();
    const match = q ? d.boards.filter((b) => `${b.label} ${b.summary} ${b.model} ${b.id} ${b.area}`.toLowerCase().includes(q)) : d.boards;
    shown.textContent = q ? `${match.length} of ${d.boards.length}` : '';
    list.replaceChildren(...(match.length ? match.map((b) => boardRow(d, b)) : [el('p', { class: 'dim none' }, 'No board matches that.')]));
  };
  search.addEventListener('input', () => { query = search.value; fill(); });
  fill();
  return el('div', {},
    el('div', { class: 'list-top' }, search, shown),
    list,
    el('p', { class: 'how' }, 'Tip: look at a board and type /billboard to jump straight to it. Ctrl+Z undoes your last change.'));
}

function boardRow(d: Data, b: Board): HTMLElement {
  const confirmBox = el('span', { class: 'confirm' });
  const acts = el('div', { class: 'acts' },
    btn('Edit', 'btn-ghost sm', () => { editing = b; draft = null; tab = 'new'; paint(); }),
    btn('Move', 'btn-ghost sm', () => send('move', { id: b.id }), b.missing ? { disabled: '' } : { title: 'Pick it up and put it somewhere else' }),
    btn('Copy', 'btn-ghost sm', () => send('copy', { id: b.id }), b.missing || d.boards.length >= d.maxBoards ? { disabled: '' } : { title: 'Place another board just like this one' }),
    btn('Take down', 'btn-ghost sm danger', () => {
      acts.classList.add('asking');
      confirmBox.replaceChildren(el('span', {}, 'Take it down?'),
        btn('Yes', 'btn-ghost sm danger', () => send('remove', { id: b.id })),
        btn('No', 'btn-ghost sm', () => { confirmBox.replaceChildren(); acts.classList.remove('asking'); }));
    }),
    confirmBox);
  return el('div', { class: `row${b.id === d.lookingAt ? ' looked' : ''}${b.missing ? ' broken' : ''}` },
    el('div', { class: 'thumb' }, thumb(b.content)),
    el('div', { class: 'what' },
      el('div', { class: 'label' }, b.label),
      el('div', { class: 'sub' }, `${b.summary} · ${b.model}${b.missing ? ' (model missing)' : ''}`)),
    el('div', { class: 'where' }, b.distance === null ? el('span', { class: 'dim' }, b.area) : `${fmt(b.distance)} m`, el('code', {}, b.id)),
    acts);
}

/**
 * A small picture of what a board shows. Designs are drawn as little cards in CSS rather than a
 * live copy of the board page each, so a long list stays light; pictures load lazily.
 */
function thumb(content: BoardContent): HTMLElement {
  if (content.kind === 'image') return el('img', { src: `../../images/${content.file}`, alt: '', loading: 'lazy', decoding: 'async' });
  if (content.kind === 'url') return el('div', { class: 'mini mini-web' }, el('i'), el('i'), el('i'), el('span', {}, content.url.replace(/^https:\/\/(www\.)?/, '').split('/')[0]!.slice(0, 14)));
  if (content.kind === 'link') {
    if (VIDEO_LINK.test(content.url)) return el('div', { class: 'mini mini-clip' }, el('span', {}, '\u25B6'));
    const img = el('img', { src: directImageLink(content.url), alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(el('div', { class: 'mini mini-broken', title: "This picture didn't load" }, '!')));
    return img;
  }
  const f = content.fields;
  const words = (f.title ?? f.name ?? f.headline ?? '').slice(0, 28);
  return el('div', { class: `mini mini-${content.template}` },
    content.template === 'housecup' ? el('div', { class: 'bars' }, el('i'), el('i'), el('i'), el('i')) : null,
    content.template === 'wanted' ? el('b', {}, 'Wanted') : null,
    content.template === 'prophet' ? el('b', {}, 'Prophet') : null,
    el('span', {}, words));
}

/* ---------------- new / edit ---------------- */

function boardForm(d: Data): HTMLElement {
  if (!d.models.length) return el('div', { class: 'empty-state' }, el('p', {}, 'You need a board model first.'), btn('Go to Models', 'btn-gold', () => { tab = 'models'; paint(); }));
  const forId = editing?.id ?? null;
  const kept = draft && draft.forId === forId ? draft : null;
  const start: BoardContent = kept?.content ?? editing?.content ?? { kind: 'template', template: 'notice', fields: { title: 'Notice', body: 'Write something here.' }, animated: true };
  let content: BoardContent = clone(start);

  const modelSel = select(d.models.map((m) => [m.name, `${m.label} · ${Math.round(m.size.width)}×${Math.round(m.size.height)} cm`]), kept?.model ?? editing?.model ?? d.models[0]!.name);
  if (editing) modelSel.disabled = true;
  const label = input(kept?.label ?? editing?.label ?? '', { placeholder: 'A name for the list (optional)', maxlength: '60' });
  const scale = input(kept?.scale ?? String(editing?.scale ?? 1), { type: 'number', step: '0.05', min: '0.05', max: '50' });
  const keepDraft = () => { draft = { forId, content: clone(content), label: label.value, scale: scale.value, model: modelSel.value }; };

  const kinds: [BoardContent['kind'], string][] = [
    ['template', 'Design'],
    ...(d.allowImageLinks ? [['link', 'Picture link'] as [BoardContent['kind'], string]] : []),
    ['image', 'Server image'],
    ...(d.allowUrls ? [['url', 'Web page'] as [BoardContent['kind'], string]] : []),
  ];
  const seg = el('div', { class: 'seg', role: 'tablist' });
  const fieldsBox = el('div', { class: 'fields' });
  const preview = el('div', { class: 'preview' });
  const problem = el('div', { class: 'problem', role: 'alert' });
  const primary = btn(editing ? 'Save changes' : 'Place in the world', 'btn-gold', () => go());

  /** Same checks the server makes, as you type, so the button only lights up when it'll work. */
  const validate = () => {
    const r = cleanContent(content, { allowUrls: d.allowUrls, allowImageLinks: d.allowImageLinks, images: d.images });
    const sc = Number(scale.value);
    const reason = !r.ok ? r.reason : !(sc >= 0.05 && sc <= 50) ? 'Size is 0.05 to 50.' : '';
    problem.textContent = reason;
    problem.hidden = !reason;
    primary.disabled = !!reason;
    return !reason;
  };

  const refreshPreview = () => {
    preview.replaceChildren();
    if (content.kind === 'image') {
      preview.append(content.file ? el('img', { src: `../../images/${content.file}`, alt: '' }) : el('div', { class: 'dim' }, 'Pick an image'));
      return;
    }
    if (content.kind === 'link' && !content.url) { preview.append(el('div', { class: 'preview-empty' }, glyph('sparkle', '', true), el('span', {}, 'Paste a picture link to see it here.'))); return; }
    if (content.kind === 'url' && !/^https:\/\/.{3,}/i.test(content.url)) { preview.append(el('div', { class: 'preview-empty' }, el('span', {}, 'Type a web address to see it here.'))); return; }
    const t = toTexture(content);
    if (!('web' in t)) return;
    const box = el('div', { class: 'preview-frame loading' });
    const f = el('iframe', { src: t.web.url, tabindex: '-1', scrolling: 'no' }) as HTMLIFrameElement;
    f.addEventListener('load', () => box.classList.remove('loading'));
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
  const changed = () => { keepDraft(); validate(); clearTimeout(previewTimer); previewTimer = window.setTimeout(refreshPreview, 300); };
  label.addEventListener('input', keepDraft);
  scale.addEventListener('input', () => { keepDraft(); validate(); });

  const paintFields = () => {
    for (const b of Array.from(seg.querySelectorAll('button'))) { const on = b.dataset.kind === content.kind; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    fieldsBox.replaceChildren();
    if (content.kind === 'template') {
      const c = content;
      const tSel = select(d.templates.map((t) => [t.name, t.label]), c.template);
      tSel.addEventListener('change', () => {
        const t = d.templates.find((x) => x.name === tSel.value)!;
        // Carry over what fits: a heading stays a heading when you try another design.
        const carried: Record<string, string> = {};
        for (const k of Object.keys(t.fields)) if (c.fields[k]) carried[k] = c.fields[k]!;
        content = { kind: 'template', template: t.name, fields: carried, animated: c.animated !== false, width: t.size.width, height: t.size.height };
        paintFields(); changed();
      });
      const tpl = d.templates.find((x) => x.name === c.template)!;
      fieldsBox.append(field('Design', tSel, tpl.hint));
      for (const [key, lbl] of Object.entries(tpl.fields)) {
        const long = key === 'body';
        const i = long ? el('textarea', { class: 'input', rows: '4', maxlength: '400' }) : input('', { maxlength: '400' });
        (i as HTMLInputElement).value = c.fields[key] ?? '';
        const left = el('small', { class: 'hint count-left' });
        const count = () => { const n = (i as HTMLInputElement).value.length; left.textContent = n > 300 ? `${400 - n} left` : ''; };
        i.addEventListener('input', () => { c.fields[key] = (i as HTMLInputElement).value; count(); changed(); });
        count();
        fieldsBox.append(field(lbl, i, left));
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
      fieldsBox.append(linkFields(content, changed));
    } else {
      const c = content;
      const u = input(c.url ?? 'https://', { placeholder: 'https://...', spellcheck: 'false' });
      u.addEventListener('input', () => { c.url = u.value.trim(); changed(); });
      const w = input(String(c.width ?? 1024), { type: 'number', min: '16', max: '4096' });
      const h = input(String(c.height ?? 512), { type: 'number', min: '16', max: '4096' });
      w.addEventListener('input', () => { c.width = Number(w.value); changed(); });
      h.addEventListener('input', () => { c.height = Number(h.value); changed(); });
      fieldsBox.append(field('Web page', u, 'Shown live, animations and all. Nobody can click it. Some sites refuse to be shown inside another page.'), el('div', { class: 'two' }, field('Width (px)', w), field('Height (px)', h)));
    }
    validate();
    refreshPreview();
  };
  for (const [k, l] of kinds) {
    const b = el('button', { class: 'seg-btn', type: 'button', role: 'tab', 'data-kind': k }, l);
    b.addEventListener('click', () => {
      if (content.kind === k) return;
      content = k === 'template' ? { kind: 'template', template: 'notice', fields: {}, animated: true }
        : k === 'image' ? { kind: 'image', file: d.images[0] ?? '' }
          : k === 'link' ? { kind: 'link', url: '', fit: 'cover', width: 1024, height: 1024 }
            : { kind: 'url', url: 'https://', width: 1024, height: 512 };
      keepDraft();
      paintFields();
    });
    seg.append(b);
  }
  paintFields();

  const go = () => {
    if (!validate()) return;
    const out = { model: modelSel.value, content, label: label.value, scale: Number(scale.value) || 1 };
    draft = null;
    if (!editing) return send('place', out);
    send('edit', { id: editing.id, content, label: label.value, scale: Number(scale.value) || editing.scale });
  };
  const actions: Kid[] = editing
    ? [primary, btn('Move it', 'btn-ghost', () => send('move', { id: editing!.id })), btn('Copy', 'btn-ghost', () => send('copy', { id: editing!.id }), d.boards.length >= d.maxBoards ? { disabled: '' } : {}), btn('New board instead', 'btn-ghost', () => { editing = null; draft = null; paint(); })]
    : [primary];

  return el('div', { class: 'form' },
    el('div', { class: 'form-main' },
      editing ? el('div', { class: 'editing' }, 'Editing ', el('b', {}, editing.label), ' ', el('code', {}, editing.id)) : null,
      editing ? nudges(editing) : null,
      field('Board model', modelSel),
      el('div', { class: 'seg-wrap' }, el('span', { class: 'seg-label' }, 'Shows'), seg),
      fieldsBox,
      el('div', { class: 'two' }, field('Name', label), field('Size', scale, editing ? 'Keeps its middle where it is.' : 'You can also resize while placing (Z / X).')),
      el('div', { class: 'actions' }, ...actions),
      problem),
    el('aside', { class: 'form-side' }, el('div', { class: 'side-label' }, 'Preview'), preview));
}

/** Turn or raise a board where it hangs, without picking it up. Applies at once. */
function nudges(b: Board): HTMLElement {
  const nudge = (p: { turn?: number; lift?: number }) => send('edit', { id: b.id, ...p });
  return el('div', { class: 'nudges' },
    el('span', { class: 'seg-label' }, 'Adjust where it hangs'),
    el('div', { class: 'nudge-row' },
      btn('\u21BA 15°', 'btn-ghost sm', () => nudge({ turn: 15 }), { title: 'Turn left 15°' }),
      btn('\u21BB 15°', 'btn-ghost sm', () => nudge({ turn: -15 }), { title: 'Turn right 15°' }),
      btn('Turn round', 'btn-ghost sm', () => nudge({ turn: 180 }), { title: 'Face the other way' }),
      el('span', { class: 'sep' }),
      btn('\u2191 10 cm', 'btn-ghost sm', () => nudge({ lift: 10 }), { title: 'Raise' }),
      btn('\u2193 10 cm', 'btn-ghost sm', () => nudge({ lift: -10 }), { title: 'Lower' }),
      el('span', { class: 'dim small facing' }, `facing ${Math.round(b.facing)}°`)));
}

/* ---------------- picture links: check them as you paste ---------------- */

let probeToken = 0;
/** Loads a picture link off-screen to see whether it works and how big it is. */
function probe(url: string, done: (r: { ok: true; width: number; height: number } | { ok: false; slow?: boolean }) => void): void {
  const token = ++probeToken;
  let settled = false;
  const finish = (r: Parameters<typeof done>[0]) => { if (settled || token !== probeToken) return; settled = true; clearTimeout(timer); done(r); };
  const timer = window.setTimeout(() => finish({ ok: false, slow: true }), 10000);
  if (VIDEO_LINK.test(url)) {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata';
    v.onloadedmetadata = () => finish({ ok: true, width: v.videoWidth, height: v.videoHeight });
    v.onerror = () => finish({ ok: false });
    v.src = url;
  } else {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => finish({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => finish({ ok: false });
    img.src = url;
  }
}

function linkFields(c: Extract<BoardContent, { kind: 'link' }>, changed: () => void): HTMLElement {
  const u = input(c.url ?? '', { placeholder: 'https://i.imgur.com/AbC123.png', spellcheck: 'false' });
  const fit = select([['cover', 'Fill the board (crops the edges)'], ['contain', 'Whole picture (may leave bars)']], c.fit ?? 'cover');
  fit.addEventListener('change', () => { c.fit = fit.value as 'cover' | 'contain'; changed(); });
  const cur = SHAPES.find((s) => s.width === (c.width ?? 1024) && s.height === (c.height ?? 1024))?.name ?? 'square';
  const shape = select(SHAPES.map((s) => [s.name, s.label]), cur);
  // Once someone picks a shape by hand, a newly pasted link doesn't override it.
  let shapeTouched = !!c.url;
  const setShape = (name: string) => { const s = SHAPES.find((x) => x.name === name)!; c.width = s.width; c.height = s.height; shape.value = name; changed(); };
  shape.addEventListener('change', () => { shapeTouched = true; setShape(shape.value); });

  const status = el('div', { class: 'link-status', 'aria-live': 'polite' });
  const advice = el('ul', { class: 'advice' });
  let typing = 0;
  const check = () => {
    const url = directImageLink(c.url ?? '');
    advice.replaceChildren(...linkAdvice(url).map((a) => el('li', {}, a)));
    if (!/^https:\/\/.{3,}/i.test(url)) { status.className = 'link-status'; status.replaceChildren(); return; }
    status.className = 'link-status checking';
    status.replaceChildren(el('span', { class: 'dot' }), 'Checking the link…');
    probe(url, (r) => {
      if (!r.ok) {
        status.className = 'link-status bad';
        status.replaceChildren(r.slow ? 'That link is taking a long time to load. It may be slow for players too.' : "That link didn't load as a picture. Copy the picture's own address (right-click it, Copy image address).");
        return;
      }
      const best = shapeFor(r.width, r.height);
      status.className = 'link-status ok';
      const kids: Kid[] = [el('span', { class: 'tick' }, '\u2713'), `Loads fine · ${r.width} × ${r.height} (${ratioLabel(r.width, r.height)})`];
      if (!shapeTouched) setShape(best.name);
      else if (shape.value !== best.name) kids.push(' ', btn(`Use ${best.label}`, 'btn-ghost sm', () => { setShape(best.name); check(); }));
      status.replaceChildren(...kids.filter((k): k is Node | string => !!k));
    });
  };
  u.addEventListener('input', () => {
    c.url = u.value.trim();
    changed();
    clearTimeout(typing);
    typing = window.setTimeout(check, 400);
  });
  if (c.url) check();
  return el('div', { class: 'fields' },
    field('Picture link', u, 'Any https:// picture: PNG, JPEG, GIF (animated), WebP, SVG. Imgur links work; .gifv and short mp4/webm clips play silently on a loop. For albums, open the picture and copy its own link.'),
    status, advice,
    el('div', { class: 'two' }, field('Fit', fit), field('Picture shape', shape, 'Picked from the picture when you paste it.')));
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
  tool.classList.toggle('air', a.free);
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
