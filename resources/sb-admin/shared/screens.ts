/*
 * The staff screens both the in-game menu and the web panel use: players, one player, history,
 * reports, the server controls, the activity feed, plus the little dialogs they open. They only
 * ever talk to a Backend, so the same code works over game callbacks and over HTTP.
 */
import { el, glyph, language, t, type Kid } from '@spellbox/ui-kit';
import { closePickers, picker, pickerOpen, type Choice } from './picker.js';
export { closePickers } from './picker.js';
import type { ActionRecord, Activity, CharacterDetails, Context, Details, Lists, PlayerRow, ReportRecord, SearchRow } from './types.js';

/** The staff screens' own text: admin.ui.<key>, in the language of whoever is looking. */
const T = (key: string, vars?: Record<string, string | number>) => t(`admin.ui.${key}`, vars);

/* =====================================================================================
 * Little helpers
 * ===================================================================================== */

// The staff screens' names for a few glyphs that are called something else in ui-kit.
const ALIAS: Record<string, string> = { back: 'goto', server: 'tower' };

/** One of Spell-Box's glyphs (ui-kit), sized by the .ic class. */
export function icon(name: string, cls = 'ic'): SVGElement {
  return glyph(ALIAS[name] ?? name, cls);
}

const relative = new Map<string, Intl.RelativeTimeFormat | null>();
/** "5 min. ago", "in 2 days": the browser's own words for the language on screen. */
const rel = (n: number, unit: Intl.RelativeTimeFormatUnit): string => {
  const lang = language();
  let f = relative.get(lang);
  if (f === undefined) {
    try { f = new Intl.RelativeTimeFormat(lang, { numeric: 'always', style: 'short' }); } catch { f = null; }
    relative.set(lang, f);
  }
  return f ? f.format(n, unit) : `${n < 0 ? '-' : '+'}${Math.abs(n)} ${unit}`;
};

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return T('never');
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  const a = Math.abs(s), sign = s < 0 ? 1 : -1;
  if (a < 45) return T('justNow');
  if (a < 3600) return rel(sign * Math.max(1, Math.round(a / 60)), 'minute');
  if (a < 86400 * 2) return rel(sign * Math.round(a / 3600), 'hour');
  if (a < 86400 * 30 || s < 0) return rel(sign * Math.round(a / 86400), 'day');
  return new Date(iso).toLocaleDateString(language());
};
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const since = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

const KIND: Record<ActionRecord['kind'], { icon: string }> = {
  ban: { icon: 'gavel' }, warn: { icon: 'alert' }, kick: { icon: 'boot' }, note: { icon: 'note' }, edit: { icon: 'scroll' },
};
const kindName = (k: ActionRecord['kind']) => T(`kind.${k}`);
/** A house's name as this language's books have it (sb-core ships those). */
const houseName = (h: string) => { const key = `core.house.${h}`; const s = t(key); return s === key ? h : s; };

/** The server's picker lists, with safe defaults for anything an older server didn't send. */
export function listsFrom(x: Partial<Lists>): Lists {
  return {
    items: x.items ?? [], mounts: x.mounts ?? [], jobs: x.jobs ?? [], gangs: x.gangs ?? [], subjects: x.subjects ?? [], spells: x.spells ?? [], schoolRoles: x.schoolRoles ?? [], npcLooks: x.npcLooks ?? [],
    defaultJob: x.defaultJob ?? 'unemployed', defaultGang: x.defaultGang ?? 'none',
    features: x.features ?? { school: false, spells: false, leveling: false },
  };
}

export const btn = (label: string, opts: { icon?: string; kind?: 'gold' | 'ghost' | 'danger' | 'quiet'; onClick?: () => void; title?: string; disabled?: boolean } = {}) => {
  const b = el('button', { class: `sbx-btn ${opts.kind ?? 'ghost'}`, type: 'button', ...(opts.title ? { title: opts.title } : {}) }, opts.icon ? icon(opts.icon) : null, label ? el('span', {}, label) : null);
  if (opts.disabled) b.disabled = true;
  if (opts.onClick) b.addEventListener('click', () => opts.onClick!());
  return b;
};

/* =====================================================================================
 * Toasts and dialogs
 * ===================================================================================== */

let toastBox: HTMLElement | null = null;
export function toast(text: string, ok = true) {
  toastBox ??= document.body.appendChild(el('div', { class: 'sbx-toasts' }));
  const t = el('div', { class: `sbx-toast ${ok ? 'ok' : 'bad'}` }, icon(ok ? 'check' : 'alert'), el('span', {}, text));
  toastBox.append(t);
  while (toastBox.children.length > 4) toastBox.firstElementChild!.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ok ? 3800 : 6000);
}

/** Shows a result as a toast and says whether it worked. */
export const told = (r: { ok: boolean; message?: string; error?: string }) => { toast(r.ok ? r.message ?? T('done') : r.error ?? T('failed'), r.ok); return r.ok; };

export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'select' | 'chips';
  value?: string;
  placeholder?: string;
  /** For select (a dropdown) and chips. A dropdown's choices can carry a second line and a heading. */
  options?: Choice[];
  required?: boolean;
  /** For chips and dropdowns: also let them type their own. */
  free?: boolean;
  hint?: string;
  /** The choices depend on another field: a job's own ranks, what they hold when taking. */
  from?: { field: string; options: (value: string) => Choice[]; value?: (value: string) => string | undefined };
  /** Only asked while another field holds one of these values. */
  when?: { field: string; is: string[] };
}

let openDialogs = 0;
export const dialogOpen = () => openDialogs > 0 || pickerOpen();

interface Control { f: Field; row: HTMLElement; get: () => string; refresh?: (of: string) => void }

/**
 * The fields of a small form: dropdowns, chips, boxes. Fields can hang off each other (`from`,
 * `when`), so picking a job swaps the ranks and picking "take" swaps the shelf for their satchel.
 */
export function fields(list: Field[]) {
  const controls: Control[] = [];
  const now = (name: string) => controls.find((c) => c.f.name === name)?.get() ?? list.find((f) => f.name === name)?.value ?? '';
  const changed = (name: string) => {
    for (const c of controls) {
      if (c.f.from?.field === name) { c.refresh?.(now(name)); changed(c.f.name); }
      if (c.f.when?.field === name) c.row.hidden = !c.f.when.is.includes(now(name));
    }
  };
  const body = el('div', { class: 'sbx-fields' });
  for (const f of list) {
    let control: HTMLElement;
    let get: () => string;
    let refresh: Control['refresh'];
    // What a field that hangs off another starts with: the other one's first value.
    const lead = f.from ? (list.find((x) => x.name === f.from!.field)?.value ?? list.find((x) => x.name === f.from!.field)?.options?.[0]?.value ?? '') : '';
    const options = f.from ? f.from.options(lead) : f.options ?? [];
    if (f.type === 'textarea') {
      const t = el('textarea', { rows: '3', maxlength: '500', placeholder: f.placeholder ?? '' }) as HTMLTextAreaElement;
      t.value = f.value ?? '';
      control = t;
      get = () => t.value;
    } else if (f.type === 'select') {
      const p = picker({ choices: options, free: !!f.free, ...(f.value !== undefined ? { value: f.value } : {}), ...(f.placeholder ? { placeholder: f.placeholder } : {}), onChange: () => changed(f.name) });
      control = p.root;
      get = () => p.get();
      if (f.from) refresh = (of) => p.choices(f.from!.options(of), f.from!.value?.(of));
    } else if (f.type === 'chips') {
      let picked = f.value ?? options[0]?.value ?? '';
      const free = f.free ? el('input', { type: 'text', placeholder: f.placeholder ?? T('orType'), maxlength: '24' }) as HTMLInputElement : null;
      const chips = el('div', { class: 'sbx-chips' });
      const draw = (opts: Choice[]) => {
        if (!opts.some((o) => o.value === picked) && !free?.value) picked = opts[0]?.value ?? '';
        chips.replaceChildren(...opts.map((o) => {
          const c = el('button', { type: 'button', class: `sbx-chip sb-ribbon${o.value === picked && !free?.value ? ' on' : ''}` }, o.label);
          c.addEventListener('click', () => { picked = o.value; if (free) free.value = ''; chips.querySelectorAll('.sbx-chip').forEach((x) => x.classList.toggle('on', x === c)); changed(f.name); });
          return c;
        }), ...(free ? [free] : []));
      };
      draw(options);
      free?.addEventListener('input', () => { if (free.value) chips.querySelectorAll('.sbx-chip').forEach((x) => x.classList.remove('on')); });
      control = chips;
      get = () => (free?.value.trim() || picked);
      if (f.from) refresh = (of) => draw(f.from!.options(of));
    } else {
      const i = el('input', { type: f.type === 'number' ? 'number' : 'text', placeholder: f.placeholder ?? '', maxlength: '300' }) as HTMLInputElement;
      i.value = f.value ?? '';
      control = i;
      get = () => i.value;
    }
    // Not a <label>: a click on the words would press the dropdown inside it.
    const row = el('div', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, f.label), control, f.hint ? el('small', {}, f.hint) : null);
    controls.push({ f, row, get, ...(refresh ? { refresh } : {}) });
    body.append(row);
  }
  for (const c of controls) if (c.f.when) c.row.hidden = !c.f.when.is.includes(now(c.f.when.field));
  return {
    root: body,
    /** The values, or the label of the first required field left empty. Hidden fields aren't asked for. */
    read(): { values: Record<string, string> } | { missing: string } {
      const values: Record<string, string> = {};
      for (const c of controls) {
        const v = c.get().trim();
        if (c.f.required && !v && !c.row.hidden) return { missing: c.f.label };
        values[c.f.name] = v;
      }
      return { values };
    },
    focus() { (body.querySelector('.sbx-field:not([hidden]) input, .sbx-field:not([hidden]) textarea, .sbx-field:not([hidden]) .sbx-pick') as HTMLElement | null)?.focus(); },
  };
}

/** A small form in the middle of the screen. Resolves with the values, or null if they backed out. */
export function ask(title: string, list: Field[], opts: { confirm?: string; danger?: boolean; text?: string } = {}): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    openDialogs++;
    const form = fields(list);
    const err = el('div', { class: 'sbx-err' });
    const go = btn(opts.confirm ?? T('confirm'), { kind: opts.danger ? 'danger' : 'gold' });
    const cancel = btn(T('cancel'), { kind: 'quiet' });
    const card = el('form', { class: `sbx-dialog${opts.danger ? ' danger' : ''}` },
      el('h3', {}, title), opts.text ? el('p', { class: 'sbx-dialog-text' }, opts.text) : null, form.root, err, el('div', { class: 'sbx-dialog-actions' }, cancel, go));
    const veil = el('div', { class: 'sbx-veil' }, card);
    const done = (v: Record<string, string> | null) => {
      openDialogs--;
      closePickers();
      veil.classList.add('out');
      document.removeEventListener('keydown', esc, true);
      setTimeout(() => veil.remove(), 180);
      resolve(v);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(null); } };
    document.addEventListener('keydown', esc, true);
    cancel.addEventListener('click', () => done(null));
    veil.addEventListener('mousedown', (e) => { if (e.target === veil) done(null); });
    card.addEventListener('submit', (e) => {
      e.preventDefault();
      const r = form.read();
      if ('missing' in r) { err.textContent = T('needed', { field: r.missing }); return; }
      done(r.values);
    });
    go.type = 'submit';
    document.body.append(veil);
    form.focus();
  });
}

export const confirmIt = async (title: string, text: string, confirm = T('yes'), danger = false) => (await ask(title, [], { text, confirm, danger })) !== null;

/* =====================================================================================
 * Players
 * ===================================================================================== */

const house = (h: string | undefined) => (h && h !== 'Unaffiliated' ? h : '');
const pingClass = (p: number) => (p < 0 ? '' : p < 80 ? 'good' : p < 160 ? 'fair' : 'poor');

/** Report states are stamped on, in the ink that suits them. */
const STAMP: Record<string, string> = { open: 'amber', claimed: 'blue', closed: 'green' };

export function playerRow(p: PlayerRow, onOpen: (q: { source: number }) => void): HTMLElement {
  const name = p.character?.name ?? p.nickname;
  const sub = [p.character ? p.nickname : null, p.spellboxId, p.character?.job || (p.signedIn ? (p.character ? null : T('choosing')) : T('atLogin'))].filter(Boolean).join(' · ');
  const r = el('button', { type: 'button', class: 'sbx-player', 'data-house': p.character?.house ?? 'Unaffiliated' },
    el('span', { class: 'sbx-session' }, String(p.session)),
    el('span', { class: 'sbx-who' }, el('b', {}, name), el('small', {}, sub)),
    el('span', { class: 'sbx-tags' },
      p.staff ? el('i', { class: 'tag staff sb-ribbon' }, T('staff')) : null,
      p.frozen ? el('i', { class: 'tag frozen sb-ribbon blue' }, T('frozen')) : null,
      el('i', { class: `ping ${pingClass(p.ping)}`, title: T('ping') }, p.ping >= 0 ? `${p.ping}ms` : '–')));
  r.addEventListener('click', () => onOpen({ source: p.source }));
  return r;
}

/**
 * The player list. The server searches and hands back one page, so the screen costs the same
 * with 300 players online as with 3. `changed(rev)` (from the poll or the live stream) reloads
 * the page on screen only when the list really changed.
 */
export function playersScreen(ctx: Context, onOpen: (q: { source?: number; accountId?: string }) => void) {
  let offset = 0;
  let total = 0;
  let rev = -1;
  let seq = 0;
  let sig = '';
  const size = Math.max(10, ctx.pageSize || 50);
  const filter = el('input', { type: 'search', placeholder: T('players.filter'), class: 'sbx-search' }) as HTMLInputElement;
  const list = el('div', { class: 'sbx-list' });
  const count = el('span', { class: 'sbx-count' });
  const found = el('div', { class: 'sbx-list sbx-found' });
  const lookup = el('input', { type: 'search', placeholder: T('players.lookup'), class: 'sbx-search' }) as HTMLInputElement;
  const range = el('span', { class: 'sbx-dim' });
  const prev = btn('‹', { kind: 'quiet', title: T('prev'), onClick: () => { offset = Math.max(0, offset - size); void load(); } });
  const next = btn('›', { kind: 'quiet', title: T('next'), onClick: () => { offset += size; void load(); } });
  const pager = el('div', { class: 'sbx-pager', hidden: '' }, prev, range, next);

  async function load() {
    const mine = ++seq;
    const q = filter.value.trim();
    const page = await ctx.backend.players({ search: q, offset, limit: size }).catch(() => null);
    if (mine !== seq) return; // a newer search answered first
    if (!page || !Array.isArray(page.rows)) { if (!list.childElementCount) list.replaceChildren(el('div', { class: 'sbx-empty' }, T('loadFailed'))); return; }
    // Someone left and this page is now past the end: step back to the last one.
    if (!page.rows.length && page.total > 0 && offset > 0) { offset = Math.max(0, Math.floor((page.total - 1) / size) * size); return load(); }
    total = page.total;
    rev = page.rev;
    // Redrawing an unchanged page throws away hover and scroll for nothing.
    const now = JSON.stringify(page.rows.map((p) => [p.source, p.session, p.nickname, p.character?.name, p.character?.job, p.character?.house, p.frozen, p.staff, Math.round(p.ping / 25)]));
    if (now !== sig || !list.childElementCount) {
      sig = now;
      list.replaceChildren(...(page.rows.length ? page.rows.map((p) => playerRow(p, onOpen)) : [el('div', { class: 'sbx-empty' }, page.online ? T('players.noMatch') : T('players.none'))]));
    }
    count.textContent = q ? T('players.countOf', { shown: total, online: page.online }) : T('players.count', { online: page.online });
    pager.hidden = total <= size;
    range.textContent = total ? `${offset + 1}–${Math.min(total, offset + size)} / ${total}` : '';
    prev.disabled = offset <= 0;
    next.disabled = offset + size >= total;
  }
  let timer = 0;
  filter.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => { offset = 0; void load(); }, 220); });

  const search = async () => {
    const q = lookup.value.trim();
    if (q.length < 2) { found.replaceChildren(); return; }
    found.replaceChildren(el('div', { class: 'sbx-empty' }, T('searching')));
    const res: SearchRow[] = await ctx.backend.search(q).catch(() => []);
    found.replaceChildren(...(res.length ? res.map((a) => {
      const b = el('button', { type: 'button', class: 'sbx-player' },
        el('span', { class: `sbx-session ${a.online ? 'on' : 'off'}` }, a.online ? '●' : '○'),
        el('span', { class: 'sbx-who' }, el('b', {}, a.username ?? a.spellboxId), el('small', {}, [a.spellboxId, a.characters.join(', ') || T('players.noChars'), T('seen', { when: ago(a.lastLogin) })].join(' · '))));
      b.addEventListener('click', () => onOpen({ accountId: a.spellboxId }));
      return b;
    }) : [el('div', { class: 'sbx-empty' }, T('players.noAccounts'))]));
  };
  lookup.addEventListener('keydown', (e) => { if (e.key === 'Enter') void search(); });

  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, T('players.online')), count),
    filter, list, pager,
    el('div', { class: 'sbx-row-head' }, el('h2', {}, T('players.any')), el('small', { class: 'sbx-dim' }, T('players.anyHint'))),
    el('p', { class: 'sbx-hint' }, T('players.offlineHint')),
    el('div', { class: 'sbx-inline' }, lookup, btn('', { icon: 'search', onClick: () => void search(), title: T('search') })),
    found);
  return {
    root,
    load: () => void load(),
    /** The list changed on the server (or might have): reload the page on screen if so. */
    changed(now?: number) { if (now === undefined || now !== rev) void load(); },
  };
}

/* =====================================================================================
 * One player
 * ===================================================================================== */

export function historyItem(ctx: Context, a: ActionRecord, onChanged: () => void, showTarget = false): HTMLElement {
  const k = KIND[a.kind];
  const active = a.kind === 'ban' ? !a.revokedAt && (!a.expiresAt || Date.parse(a.expiresAt) > Date.now()) : (a.kind === 'warn' || a.kind === 'note') && !a.revokedAt;
  const state = a.revokedAt ? T('hist.revoked', { name: a.revokedBy ?? '?', reason: a.revokeReason || '–' }) :
    a.kind === 'ban' ? (a.expiresAt ? (Date.parse(a.expiresAt) > Date.now() ? T('hist.ends', { when: ago(a.expiresAt) }) : T('hist.ended')) : T('hist.permanent')) :
    a.kind === 'warn' ? (a.ackedAt ? T('hist.seen') : T('hist.unseen')) : '';
  const can = (p: string) => ctx.perms.has(p);
  const buttons: HTMLElement[] = [];
  if (active && a.kind === 'ban' && can('admin.ban')) {
    // Move when it ends, or keep a note about the appeal, without lifting and re-banning.
    buttons.push(btn(T('hist.change'), {
      icon: 'clock', kind: 'quiet', title: T('hist.changeHint'), onClick: async () => {
        const v = await ask(T('hist.changeTitle', { ref: a.ref }), [
          { name: 'duration', label: T('hist.newEnd'), type: 'chips', free: true, placeholder: T('ban.durationHint'), value: 'keep', options: [{ value: 'keep', label: T('hist.keep') }, ...ctx.durations.map((x) => ({ value: x, label: x === 'perm' ? T('ban.permanent') : x }))], hint: T('hist.fromNow') },
          { name: 'appeal', label: T('hist.appeal'), type: 'textarea', value: a.appealNote ?? '', placeholder: T('hist.appealHint') },
        ], { confirm: T('save') });
        if (v && told(await ctx.backend.act('banEdit', { ref: a.ref, duration: v.duration, appeal: v.appeal }))) onChanged();
      },
    }));
  }
  if (active && ((a.kind === 'ban' && can('admin.ban')) || (a.kind === 'warn' && can('admin.warn')) || (a.kind === 'note' && can('admin.notes')))) {
    const [label, title, confirm, action] = a.kind === 'ban' ? [T('unban'), T('hist.liftTitle', { ref: a.ref }), T('hist.lift'), 'unban']
      : a.kind === 'warn' ? [T('hist.takeBack'), T('hist.takeBackTitle', { ref: a.ref }), T('hist.takeBack'), 'revokeWarn']
        : [T('remove'), T('hist.removeTitle', { ref: a.ref }), T('remove'), 'removeNote'];
    buttons.push(btn(label!, {
      icon: 'undo', kind: 'quiet', onClick: async () => {
        const v = await ask(title!, [{ name: 'reason', label: T('why'), placeholder: T('hist.whyHint') }], { confirm: confirm! });
        if (v && told(await ctx.backend.act(action!, { ref: a.ref, reason: v.reason }))) onChanged();
      },
    }));
  }
  return el('div', { class: `sbx-hist ${a.kind}${a.revokedAt ? ' revoked' : ''}${active && a.kind === 'ban' ? ' live' : ''}` },
    el('div', { class: 'sbx-hist-ic' }, icon(k.icon)),
    el('div', { class: 'sbx-hist-body' },
      el('div', { class: 'sbx-hist-top' }, el('b', {}, kindName(a.kind)), showTarget ? el('span', { class: 'sbx-hist-target' }, a.targetName) : null, el('code', {}, a.ref), el('span', { class: 'sbx-dim', title: when(a.createdAt) }, ago(a.createdAt))),
      el('div', { class: 'sbx-hist-reason' }, a.reason),
      a.appealNote ? el('div', { class: 'sbx-hist-appeal' }, icon('note'), el('span', {}, `${T('hist.appeal')}: ${a.appealNote}`)) : null,
      el('div', { class: 'sbx-hist-meta' }, T('by', { name: a.authorName }), state ? ` · ${state}` : '')),
    buttons.length ? el('div', { class: 'sbx-hist-acts' }, ...buttons) : null);
}

export interface PlayerScreenOptions {
  onClose: () => void;
  /** Something changed (a kick, a ban): refresh lists. */
  onChanged: () => void;
  /** Open another player (from a report, a search). */
  onOpen: (q: { source?: number; accountId?: string }) => void;
  /** Copy text (the game's clipboard, or the browser's). */
  copy: (text: string) => void;
}

export function playerScreen(ctx: Context, q: { source?: number; accountId?: string }, o: PlayerScreenOptions) {
  const root = el('section', { class: 'sbx-screen sbx-detail' }, el('div', { class: 'sbx-empty' }, T('loading')));
  let current = q;

  async function load() {
    const d = await ctx.backend.details(current).catch((e) => ({ ok: false as const, error: String(e?.message ?? e) }));
    if ('ok' in d) { root.replaceChildren(el('div', { class: 'sbx-empty' }, d.error), btn(T('close'), { onClick: o.onClose })); return; }
    paint(d);
  }

  const act = async (action: string, input: Record<string, unknown>) => {
    const r = await ctx.backend.act(action, input);
    told(r);
    if (r.ok) { o.onChanged(); if (!['kick', 'ban'].includes(action)) void load(); else setTimeout(() => void load(), 400); }
    return r.ok;
  };

  function paint(d: Details) {
    const online = d.live;
    const target = online ? online.source : d.account?.spellboxId;
    const name = d.character?.name ?? online?.nickname ?? d.account?.username ?? d.account?.spellboxId ?? T('unknown');
    const isSelf = online && ctx.self === online.source;
    const can = (p: string) => ctx.perms.has(p);
    const inGame = ctx.self !== undefined;

    const head = el('header', { class: 'sbx-detail-head', 'data-house': d.character?.house ?? 'Unaffiliated' },
      el('div', { class: 'sbx-avatar' }, online ? String(online.session) : icon('user')),
      el('div', { class: 'sbx-detail-name' },
        el('h2', {}, name),
        el('div', { class: 'sbx-detail-sub' },
          glyph('flame', `sb-lamp ${online ? 'green' : 'off'}`), online ? T('card.onlineFor', { time: since(online.connectedAt) }) : T('card.offline', { when: ago(d.account?.lastLogin) }),
          d.ban ? el('i', { class: 'tag banned sb-stamp red' }, T('card.banned')) : null,
          ...d.roles.map((r) => el('i', { class: 'tag staff sb-ribbon' }, r)))),
      btn('', { icon: 'close', kind: 'quiet', onClick: o.onClose, title: T('close') }));

    const facts: [string, Kid][] = [];
    if (d.account) {
      facts.push([T('f.sbid'), copyable(d.account.spellboxId, o.copy)]);
      if (d.account.username) facts.push([T('f.username'), d.account.username]);
      facts.push([T('f.created'), when(d.account.createdAt)]);
    }
    if (online) facts.push([T('f.nickname'), online.nickname], [T('ping'), online.ping >= 0 ? `${online.ping} ms` : '–'], [T('f.map'), online.map ?? '–']);
    if (d.character) {
      facts.push([T('f.character'), `${d.character.name} (${d.character.citizenId})`]);
      facts.push([T('f.life'), [d.character.stage === 'student' ? T('f.student', { year: d.character.year ?? '?' }) : T('f.graduate'), house(d.character.house) ? houseName(d.character.house) : ''].filter(Boolean).join(', ')]);
      if (d.character.job) facts.push([T('f.job'), `${ranked(d.character.job)}${d.character.job.onDuty ? ` (${T('f.onDuty')})` : ''}`]);
      facts.push([T('f.money'), Object.entries(d.character.money).map(([k, v]) => `${k} ${v}`).join(' · ')]);
      facts.push(...characterFacts(ctx, d.character));
    }
    if (d.connection) {
      if (d.connection.discord) facts.push(['Discord', d.connection.discord]);
      if (d.connection.steam) facts.push(['Steam', d.connection.steam]);
      if (d.connection.ip) facts.push(['IP', copyable(d.connection.ip, o.copy)]);
    }
    if (d.spot) facts.push([T('f.position'), copyable(`${Math.round(d.spot.x)} ${Math.round(d.spot.y)} ${Math.round(d.spot.z)}`, o.copy)]);
    const grid = el('dl', { class: 'sbx-facts' }, ...facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));

    const reason = (title: string, label = T('reason'), placeholder = '') => ask(title, [{ name: 'reason', label, type: 'textarea', required: true, placeholder }]);

    const groups: Group[] = [];
    if (online) {
      groups.push([T('g.actions'), [
        can('admin.dm') ? btn(T('a.message'), { icon: 'mail', onClick: async () => { const v = await ask(T('a.messageTitle', { name }), [{ name: 'text', label: T('a.message'), type: 'textarea', required: true }], { confirm: T('send') }); if (v) await act('dm', { target, text: v.text }); } }) : null,
        can('admin.teleport') && inGame && !isSelf ? btn(T('a.goto'), { icon: 'pin', onClick: () => void act('goto', { target }) }) : null,
        can('admin.teleport') && inGame && !isSelf ? btn(T('a.bring'), { icon: 'bring', onClick: () => void act('bring', { target }) }) : null,
        can('admin.teleport') && !isSelf ? btn(T('a.sendBack'), { icon: 'back', onClick: () => void act('sendback', { target }), title: T('a.sendBackHint') }) : null,
        can('admin.spectate') && inGame && !isSelf ? btn(T('a.spectate'), { icon: 'eye', onClick: () => void act('spectate', { target }) }) : null,
        can('admin.freeze') && !isSelf ? btn(online.frozen ? T('a.unfreeze') : T('a.freeze'), { icon: 'snow', onClick: () => void act('freeze', { target, on: !online.frozen }) }) : null,
        can('admin.heal') ? btn(T('a.heal'), { icon: 'heart', onClick: () => void act('heal', { target }) }) : null,
      ], 'tiles small']);
      if (d.character) groups.push(...characterGroups(ctx, d.character, target!, name, act));
    }
    const props = online && d.character ? characterProps(ctx, d.character, target!, act) : null;
    if (!isSelf) {
      groups.push([T('g.moderate'), [
        can('admin.warn') ? btn(T('a.warn'), { icon: 'alert', title: online ? '' : T('a.offlineWarn'), onClick: async () => { const v = await reason(T('a.warnTitle', { name }), T('a.warnWhat'), online ? T('a.warnHint') : T('a.offlineWarn')); if (v) await act('warn', { target, reason: v.reason }); } }) : null,
        can('admin.kick') && online ? btn(T('a.kick'), { icon: 'boot', onClick: async () => { const v = await reason(T('a.kickTitle', { name })); if (v) await act('kick', { target, reason: v.reason }); } }) : null,
        can('admin.ban') && !d.ban ? btn(T('a.ban'), {
          icon: 'gavel', kind: 'danger', onClick: async () => {
            const v = await ask(T('a.banTitle', { name }), [
              { name: 'duration', label: T('ban.for'), type: 'chips', free: true, placeholder: T('ban.durationHint'), options: ctx.durations.map((x) => ({ value: x, label: x === 'perm' ? T('ban.permanent') : x })) },
              { name: 'reason', label: T('reason'), type: 'textarea', required: true, placeholder: T('ban.reasonHint') },
            ], { confirm: T('a.ban'), danger: true });
            if (v) await act('ban', { target, duration: v.duration, reason: v.reason });
          },
        }) : null,
        can('admin.ban') && d.ban ? btn(T('unban'), {
          icon: 'undo', onClick: async () => {
            const v = await ask(T('hist.liftTitle', { ref: d.ban!.ref }), [{ name: 'reason', label: T('why'), placeholder: T('hist.whyHint') }], { confirm: T('hist.lift') });
            if (v) await act('unban', { ref: d.ban!.ref, reason: v.reason });
          },
        }) : null,
        can('admin.notes') && d.account ? btn(T('a.note'), { icon: 'note', onClick: async () => { const v = await ask(T('a.noteTitle', { name }), [{ name: 'text', label: T('a.noteLabel'), type: 'textarea', required: true }], { confirm: T('save') }); if (v) await act('note', { target: d.account!.spellboxId, text: v.text }); } }) : null,
      ]]);
    }
    const drawn = groups
      .map(([title, bs, look]) => [title, bs.filter(Boolean), look] as const)
      .filter(([, bs]) => bs.length)
      .map(([title, bs, look]) => el('div', { class: `sbx-group${look ? ` ${look}` : ''}` }, el('h4', {}, title), el('div', { class: 'sbx-btns' }, ...(bs as HTMLElement[]))));
    // The dropdowns (job, rank, house, year) sit right under the tiles, above the rest of the buttons.
    const tiles = drawn.findIndex((g) => g.classList.contains('tiles') && !g.classList.contains('small'));
    if (tiles > 0) drawn.unshift(...drawn.splice(tiles, 1));
    if (props) drawn.splice(tiles >= 0 ? 1 : 0, 0, el('div', { class: 'sbx-group' }, el('h4', {}, T('g.set')), props));
    const actions = el('div', { class: 'sbx-actions' }, ...drawn);

    const banNote = d.ban ? el('div', { class: 'sbx-callout bad' }, icon('gavel'), el('div', {},
      el('b', {}, d.ban.expiresAt ? T('card.bannedUntil', { date: when(d.ban.expiresAt) }) : T('card.bannedPerm')), el('div', {}, d.ban.reason),
      d.ban.appealNote ? el('div', { class: 'sbx-hist-appeal' }, icon('note'), el('span', {}, `${T('hist.appeal')}: ${d.ban.appealNote}`)) : null,
      el('small', {}, `${d.ban.ref} · ${T('by', { name: d.ban.authorName })} · ${ago(d.ban.createdAt)}`))) : null;

    const counts = { ban: 0, warn: 0, kick: 0, note: 0, edit: 0 };
    for (const h of d.history) if (!h.revokedAt) counts[h.kind]++;
    const history = el('div', { class: 'sbx-block' },
      el('div', { class: 'sbx-row-head' }, el('h3', {}, T('history')),
        el('span', { class: 'sbx-counts' }, ...(['warn', 'kick', 'ban', 'note', 'edit'] as const).map((k) => el('i', { class: `c ${k}`, title: kindName(k) }, icon(KIND[k].icon), String(counts[k]))))),
      ...(can('admin.history') || can('admin.notes') ? (d.history.length ? d.history.map((h) => historyItem(ctx, h, () => void load())) : [el('div', { class: 'sbx-empty' }, T('card.clean'))]) : [el('div', { class: 'sbx-empty' }, T('card.noHistory'))]));

    const chars = d.account?.characters.length ? el('div', { class: 'sbx-block' }, el('h3', {}, T('card.characters')),
      ...d.account.characters.map((c) => el('div', { class: `sbx-line${c.deleted ? ' gone' : ''}` }, el('b', {}, c.name), el('span', {}, `${c.stage}${c.job ? ` · ${c.job}` : ''}`), el('code', {}, c.citizenId), c.deleted ? el('i', { class: 'tag' }, T('card.deleted')) : null))) : null;
    const devices = d.account?.devices.length ? el('div', { class: 'sbx-block' }, el('h3', {}, T('card.devices')),
      ...d.account.devices.map((dv) => el('div', { class: 'sbx-line' }, copyable(dv.arcaneId.slice(0, 12) + '…', () => o.copy(dv.arcaneId)), el('span', { class: 'sbx-dim' }, T('card.device', { linked: ago(dv.linkedAt), seen: ago(dv.lastSeen) }))))) : null;

    // The few things staff look for first, before any scrolling.
    const ch = d.character;
    const stat = (ic: string, text: string, title: string) => el('span', { class: 'sbx-stat', title }, icon(ic), el('b', {}, text));
    const summary = ch ? el('div', { class: 'sbx-summary' },
      stat('mortarboard', [ch.stage === 'student' ? T('f.student', { year: ch.year ?? '?' }) : T('f.graduate'), house(ch.house) ? houseName(ch.house) : ''].filter(Boolean).join(' · '), T('f.life')),
      ch.job ? stat('case', ranked(ch.job), T('f.job')) : null,
      ...Object.entries(ch.money).map(([k, v]) => stat(k === 'purse' ? 'coins' : 'key', v, accountName(k))),
      ch.level ? stat('star', `${T('f.level')} ${ch.level.level}`, ch.level.title) : null) : null;

    root.replaceChildren(head, el('div', { class: 'sbx-scroll' }, banNote, summary, actions, grid, history, chars, devices));
  }

  void load();
  return { root, reload: () => void load(), show(next: { source?: number; accountId?: string }) { current = next; root.replaceChildren(el('div', { class: 'sbx-empty' }, T('loading'))); void load(); } };
}

/* =====================================================================================
 * Editing a character (the player card's Character, Hogwarts, Magic, Work and Money groups)
 * ===================================================================================== */

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const GRADES = ['O', 'E', 'A', 'P', 'D', 'T'];
const exams = (ctx: Context, r: Record<string, string>) => Object.entries(r).map(([id, g]) => `${ctx.subjects.find((x) => x.id === id)?.label ?? id} ${g}`).join(' · ');
const ranked = (j: { label: string; gradeLabel: string }) => `${j.label}${j.gradeLabel && j.gradeLabel !== j.label ? ` · ${j.gradeLabel}` : ''}`;

const accountName = (k: string) => (k === 'gringotts' ? 'Gringotts' : k[0]!.toUpperCase() + k.slice(1));
/** The satchel's categories, in the order staff reach for them. */
const CATEGORIES = ['food', 'potion', 'ingredient', 'tool', 'book', 'document', 'valuable', 'clothing', 'wand', 'misc'];
const categoryName = (c: string) => { const key = `admin.ui.cat.${c}`; const s = t(key); return s === key ? c[0]!.toUpperCase() + c.slice(1) : s; };

/** Every item the server has, under its kind, with the name a command would take beside it. */
export function itemChoices(ctx: Lists): Choice[] {
  const order = (c: string | undefined) => { const i = CATEGORIES.indexOf(c ?? 'misc'); return i < 0 ? CATEGORIES.length : i; };
  return [...ctx.items].sort((a, b) => order(a.category) - order(b.category) || a.label.localeCompare(b.label))
    .map((i) => ({ value: i.name, label: i.label, sub: i.name, group: categoryName(i.category ?? 'misc') }));
}
/** Brooms first, then whatever else the game lets you ride. */
export function mountChoices(ctx: Lists): Choice[] {
  return ctx.mounts.map((m) => ({ value: m.id, label: m.label, sub: m.id, group: m.broom ? T('pick.brooms') : T('pick.otherMounts') }));
}
/** Jobs (or groups) by name. The one nobody holds a rank in (unemployed) goes last. */
export const rankedChoices = (list: Lists['jobs']): Choice[] => [...list].sort((a, b) => a.label.localeCompare(b.label))
  .map((j) => ({ value: j.name, label: j.label, sub: j.grades.length > 1 ? T('pick.ranks', { count: j.grades.length }) : j.name }));
/** One job's own ranks, lowest first, the boss's last. */
export const gradeChoices = (list: Lists['jobs'], job: string): Choice[] => {
  const grades = [...(list.find((j) => j.name === job)?.grades ?? [])].sort((a, b) => a.grade - b.grade);
  return (grades.length ? grades : [{ grade: 0, label: '' }]).map((g) => ({ value: String(g.grade), label: g.label || T('pick.rankN', { grade: g.grade }), sub: String(g.grade) }));
};

/** The school record, level and spells, for the facts grid. */
function characterFacts(ctx: Context, c: CharacterDetails): [string, Kid][] {
  const out: [string, Kid][] = [];
  out.push([T('f.details'), `${c.gender === 'female' ? T('witch') : T('wizard')} · ${c.birthdate} · ${c.nationality}`]);
  if (c.gang && c.gang.name !== ctx.defaultGang) out.push([T('f.group'), ranked(c.gang)]);
  if (Object.keys(c.school.owls).length) out.push(['O.W.L.s', exams(ctx, c.school.owls)]);
  if (Object.keys(c.school.newts).length) out.push(['N.E.W.T.s', exams(ctx, c.school.newts)]);
  if (c.stage === 'student' || c.school.housePoints) out.push([T('f.housePoints'), `${c.school.housePoints > 0 ? '+' : ''}${c.school.housePoints}`]);
  if (c.school.roles.length) out.push([T('f.schoolRoles'), c.school.roles.join(', ')]);
  if (c.level) out.push([T('f.level'), `${c.level.level} (${c.level.title}) · ${c.level.xp.toLocaleString(language())} XP`]);
  if (c.spells) out.push([T('f.spells'), c.spells.length ? `${c.spells.length}: ${c.spells.join(', ')}` : '–']);
  if (c.mounts?.length) out.push([T('f.brooms'), c.mounts.join(', ')]);
  if (c.items?.length) out.push([T('f.satchel'), c.items.map((i) => `${i.label}${i.count > 1 ? ` × ${i.count}` : ''}`).join(', ')]);
  return out;
}

type Act = (action: string, input: Record<string, unknown>) => Promise<boolean>;

/** The buttons that change a character, grouped the way staff think about them. */
/**
 * The things about a character that are one pick from a list: job and rank, group, house, year.
 * Each is a dropdown that shows what they have now; choosing something else changes it there and then.
 */
function characterProps(ctx: Context, c: CharacterDetails, target: number | string, act: Act): HTMLElement | null {
  const can = (p: string) => ctx.perms.has(p);
  const rows: HTMLElement[] = [];
  const prop = (label: string, ...kids: (HTMLElement | null)[]) => el('div', { class: 'sbx-prop' }, el('span', { class: 'sbx-label' }, label), el('div', { class: 'sbx-prop-ctl' }, ...kids));

  /** A job (or group) and its rank, side by side. A new job starts at its lowest rank. */
  const rankedPair = (list: Lists['jobs'], now: { name: string; grade: number } | null, apply: (name: string, grade: number) => void) => {
    const rank = picker({ choices: gradeChoices(list, now?.name ?? ''), value: String(now?.grade ?? 0), onChange: (g) => apply(what.get(), Number(g) || 0) });
    const what = picker({
      choices: rankedChoices(list), ...(now ? { value: now.name } : {}),
      onChange: (name) => { const first = gradeChoices(list, name); rank.choices(first, first[0]?.value); apply(name, Number(first[0]?.value) || 0); },
    });
    return [what.root, rank.root];
  };

  if (can('admin.jobs') && ctx.jobs.length) {
    const hasJob = !!c.job && c.job.name !== ctx.defaultJob;
    const duty = hasJob ? el('button', { type: 'button', class: `sbx-switch${c.job!.onDuty ? ' on' : ''}`, title: T('f.onDuty'), 'aria-pressed': String(c.job!.onDuty) }, el('i'), el('span', {}, T('f.onDuty'))) : null;
    duty?.addEventListener('click', () => void act('duty', { target, on: !c.job!.onDuty }));
    rows.push(prop(T('f.job'), ...rankedPair(ctx.jobs, c.job, (job, grade) => void act('job', { target, job, grade })), duty));
    if (ctx.gangs.length > 1) rows.push(prop(T('f.group'), ...rankedPair(ctx.gangs, c.gang, (gang, grade) => void act('gang', gang === ctx.defaultGang ? { target, remove: true } : { target, gang, grade }))));
  }
  if (can('admin.school')) {
    const house = picker({
      choices: [...HOUSES.map((h) => ({ value: h, label: houseName(h) })), { value: 'Unaffiliated', label: T('c.unsorted') }], value: c.house,
      onChange: (h) => void act('house', { target, house: h }),
    });
    const year = picker({
      choices: [1, 2, 3, 4, 5, 6, 7].map((y) => ({ value: String(y), label: T('pick.year', { year: y }) })), value: String(c.year ?? 1),
      onChange: (y) => void act('year', { target, year: Number(y) }),
    });
    rows.push(prop(T('c.house'), house.root, year.root));
  }
  if (can('admin.character') && ctx.npcLooks.length) {
    // One they were given that has since left the list still shows, so staff see what is on them.
    const known = ctx.npcLooks.some((l) => l.id === c.npcLook);
    const look = picker({
      choices: [{ value: '', label: T('c.ownBody') }, ...ctx.npcLooks.map((l) => ({ value: l.id, label: l.label })), ...(c.npcLook && !known ? [{ value: c.npcLook, label: c.npcLook }] : [])],
      value: c.npcLook ?? '',
      onChange: (id) => void act('npclook', { target, look: id }),
    });
    rows.push(prop(T('c.npcLook'), look.root));
  }
  return rows.length ? el('div', { class: 'sbx-props' }, ...rows) : null;
}

type Group = [title: string, buttons: (HTMLElement | null)[], look?: string];

function characterGroups(ctx: Context, c: CharacterDetails, target: number | string, name: string, act: Act): Group[] {
  const can = (p: string) => ctx.perms.has(p);
  const groups: Group[] = [];
  const student = c.stage === 'student';
  const doOptions = (...ops: [string, string][]) => ops.map(([value, key]) => ({ value, label: T(key) }));

  groups.push([T('g.character'), [
    can('admin.character') ? btn(T('c.details'), {
      icon: 'user', onClick: async () => {
        const v = await ask(T('c.detailsTitle', { name }), [
          { name: 'firstName', label: T('c.firstName'), value: c.firstName, required: true },
          { name: 'lastName', label: T('c.lastName'), value: c.lastName, required: true },
          { name: 'gender', label: T('c.gender'), type: 'chips', value: c.gender, options: [{ value: 'female', label: T('witch') }, { value: 'male', label: T('wizard') }] },
          { name: 'birthdate', label: T('c.birthdate'), value: c.birthdate, placeholder: '1880-09-01' },
          { name: 'nationality', label: T('c.nationality'), value: c.nationality },
        ], { confirm: T('save') });
        if (v) await act('charinfo', { target, ...v });
      },
    }) : null,
    can('admin.character') ? btn(T('c.charselect'), {
      icon: 'door', title: T('c.charselectHint'), onClick: async () => {
        if (await confirmIt(T('c.charselectTitle', { name }), T('c.charselectText'), T('c.charselectGo'))) await act('charselect', { target });
      },
    }) : null,
  ]]);

  if (can('admin.school')) {
    groups.push([T('g.hogwarts'), [
      btn(student ? T('c.graduate') : T('c.backToSchool'), {
        icon: student ? 'seal' : 'tower', onClick: async () => {
          const text = student ? T('c.graduateText') : T('c.backText', { year: Math.min(7, Math.max(1, c.year ?? 1)) });
          if (await confirmIt(student ? T('c.graduateTitle', { name }) : T('c.backTitle', { name }), text, student ? T('c.graduate') : T('c.backToSchool'))) await act('stage', { target, stage: student ? 'graduate' : 'student' });
        },
      }),
      btn(T('c.exams'), {
        icon: 'document', title: T('c.examsHint'), onClick: async () => {
          const now = [exams(ctx, c.school.owls) && `O.W.L. ${exams(ctx, c.school.owls)}`, exams(ctx, c.school.newts) && `N.E.W.T. ${exams(ctx, c.school.newts)}`].filter(Boolean).join('. ');
          const v = await ask(T('c.examsTitle', { name }), [
            { name: 'kind', label: T('c.exam'), type: 'chips', options: [{ value: 'owl', label: 'O.W.L.' }, { value: 'newt', label: 'N.E.W.T.' }] },
            { name: 'subject', label: T('c.subject'), type: 'select', options: ctx.subjects.map((x) => ({ value: x.id, label: x.label })) },
            { name: 'grade', label: T('c.grade'), type: 'chips', options: [...GRADES.map((g) => ({ value: g, label: g })), { value: 'none', label: T('c.clear') }] },
          ], { confirm: T('save'), text: now ? T('now', { what: now }) : T('c.noResults') });
          if (v) await act('exam', { target, kind: v.kind, subject: v.subject, grade: v.grade });
        },
      }),
      student ? btn(T('c.schoolRole'), {
        icon: 'crown', onClick: async () => {
          const v = await ask(T('c.schoolRoleTitle', { name }), [
            { name: 'op', label: T('do'), type: 'chips', options: doOptions(['add', 'give'], ['remove', 'take']) },
            { name: 'role', label: T('c.role'), type: 'chips', free: true, options: [...new Set([...ctx.schoolRoles, ...c.school.roles])].map((r) => ({ value: r, label: r.replace(/_/g, ' ') })) },
          ], { confirm: T('save'), text: c.school.roles.length ? T('now', { what: c.school.roles.join(', ') }) : '' });
          if (v) await act('schoolRole', { target, role: v.role, remove: v.op === 'remove' });
        },
      }) : null,
    ]]);
  }

  const magic: (HTMLElement | null)[] = [];
  if (can('admin.spells') && c.spells) {
    magic.push(btn(T('f.spells'), {
      icon: 'wand', onClick: async () => {
        const known = c.spells ?? [];
        const unknown = [...new Set(ctx.spells)].filter((x) => !known.includes(x)).sort();
        const v = await ask(T('c.spellsTitle', { name }), [
          { name: 'op', label: T('do'), type: 'chips', options: doOptions(['learn', 'c.teach'], ['forget', 'take']) },
          // Teaching: every spell the school's lessons teach that they don't know yet (or type any other). Taking: what they know.
          { name: 'spell', label: T('c.spell'), type: 'select', required: true, free: true, placeholder: T('pick.spell'),
            from: { field: 'op', options: (op) => (op === 'forget' ? known : unknown).map((x) => ({ value: x, label: x })) } },
          { name: 'lesson', label: T('c.whenTeaching'), type: 'chips', value: 'no', options: doOptions(['no', 'c.justUnlock'], ['yes', 'c.playLesson']), when: { field: 'op', is: ['learn'] } },
        ], { confirm: T('confirm'), text: known.length ? T('now', { what: `${known.length}: ${known.join(', ')}` }) : '' });
        if (v) await act('spell', { target, spell: v.spell, remove: v.op === 'forget', lesson: v.lesson === 'yes' });
      },
    }));
  }
  if (can('admin.level') && c.level) {
    magic.push(btn(`${T('f.level')} ${c.level.level}`, {
      icon: 'star', title: T('c.levelHint'), onClick: async () => {
        const v = await ask(T('c.levelTitle', { name }), [
          { name: 'mode', label: T('do'), type: 'chips', options: doOptions(['set', 'c.setLevel'], ['add', 'c.giveXp'], ['take', 'c.takeXp']) },
          { name: 'value', label: T('c.levelOrXp'), type: 'number', required: true, value: String(c.level!.level) },
        ], { confirm: T('confirm'), text: `${T('now', { what: `${c.level!.level} / ${c.level!.maxLevel} (${c.level!.title}), ${c.level!.xp.toLocaleString(language())} XP` })} ${T('c.levelText')}` });
        if (v) await act('level', { target, mode: v.mode, value: Number(v.value) });
      },
    }));
  }
  const pointsBtn = can('admin.school') && ctx.features.school && student ? btn(T('f.housePoints'), {
        icon: 'goblet', onClick: async () => {
          const v = await ask(T('c.pointsTitle', { name, house: houseName(c.house) }), [
            { name: 'op', label: T('do'), type: 'chips', options: doOptions(['give', 'c.award'], ['take', 'take']) },
            { name: 'points', label: T('c.points'), type: 'number', value: '10', required: true },
            { name: 'reason', label: T('c.pointsReason'), placeholder: T('c.pointsExample') },
          ], { confirm: T('confirm'), text: T('c.pointsText') });
          if (v) await act('points', { target, points: Math.abs(Number(v.points)) * (v.op === 'take' ? -1 : 1), reason: v.reason });
        },
      }) : null;

  const held = c.items ?? [];
  const mine = c.mounts ?? [];
  // Everything that is handed over or taken back, as tiles at the top of the card.
  groups.unshift([T('g.give'), [
    can('admin.items') ? btn(T('c.item'), {
      icon: 'box', onClick: async () => {
        const v = await ask(T('c.itemTitle', { name }), [
          { name: 'op', label: T('do'), type: 'chips', options: doOptions(['give', 'give'], ['take', 'take']) },
          // Giving: everything the server has. Taking: what is in their satchel, with how many.
          { name: 'item', label: T('c.item'), type: 'select', required: true, placeholder: T('pick.item'),
            from: { field: 'op', options: (op) => (op === 'take' ? held.map((i) => ({ value: i.name, label: i.label, sub: `× ${i.count}` })) : itemChoices(ctx)) } },
          { name: 'count', label: T('c.howMany'), type: 'number', value: '1' },
        ], { confirm: T('confirm'), text: T('c.itemText', { count: held.reduce((n, i) => n + i.count, 0) }) });
        if (v) await act('item', { target, item: v.item, count: Number(v.count) || 1, take: v.op === 'take' });
      },
    }) : null,
    can('admin.money') ? btn(T('f.money'), {
      icon: 'coins', onClick: async () => {
        const v = await ask(T('c.moneyTitle', { name }), [
          { name: 'op', label: T('do'), type: 'chips', options: doOptions(['give', 'give'], ['take', 'take'], ['set', 'c.setTo']) },
          { name: 'account', label: T('c.account'), type: 'chips', options: Object.keys(c.money).map((k) => ({ value: k, label: accountName(k) })) },
          { name: 'amount', label: T('c.amount'), required: true, placeholder: '5g 3s 2k', hint: T('c.amountHint') },
        ], { confirm: T('confirm'), text: T('now', { what: Object.entries(c.money).map(([k, m]) => `${k} ${m}`).join(' · ') }) });
        if (v) await act('money', { target, account: v.account, amount: v.amount, op: v.op });
      },
    }) : null,
    can('admin.items') && ctx.mounts.length ? btn(T('c.broom'), {
      icon: 'broom', onClick: async () => {
        const v = await ask(T('c.broomTitle', { name }), [
          { name: 'op', label: T('do'), type: 'chips', options: doOptions(['give', 'give'], ...(mine.length ? [['take', 'take'] as [string, string]] : [])) },
          { name: 'mount', label: T('c.broom'), type: 'select', required: true, placeholder: T('pick.broom'),
            from: { field: 'op', options: (op) => (op === 'take' ? mine.map((m) => ({ value: m, label: m })) : mountChoices(ctx)) } },
        ], { confirm: T('confirm'), text: mine.length ? T('now', { what: mine.join(', ') }) : T('c.broomText') });
        if (v) await act('mount', { target, mount: v.mount, take: v.op === 'take' });
      },
    }) : null,
    ...magic,
    pointsBtn,
  ], 'tiles']);
  return groups;
}

function copyable(text: string, copy: (t: string) => void): HTMLElement {
  const b = el('button', { type: 'button', class: 'sbx-copy', title: T('copy') }, el('span', {}, text), icon('copy'));
  b.addEventListener('click', () => { copy(text); toast(T('copied')); });
  return b;
}

/* =====================================================================================
 * History
 * ===================================================================================== */

export function historyScreen(ctx: Context) {
  let kind = 'all';
  let active = false;
  let offset = 0;
  let rows: ActionRecord[] = [];
  let total = 0;
  const list = el('div', { class: 'sbx-list' });
  const more = btn(T('more'), { kind: 'quiet', onClick: () => { offset = rows.length; void load(true); } });
  const search = el('input', { type: 'search', class: 'sbx-search', placeholder: T('history.search') }) as HTMLInputElement;
  const count = el('span', { class: 'sbx-count' });
  const chips = el('div', { class: 'sbx-chips' });
  const chip = (value: string, labelText: string) => {
    const c = el('button', { type: 'button', class: `sbx-chip sb-ribbon${value === kind && !active ? ' on' : ''}` }, labelText);
    c.addEventListener('click', () => { kind = value === 'active' ? 'ban' : value; active = value === 'active'; offset = 0; paintChips(); void load(); });
    c.dataset.v = value;
    return c;
  };
  const paintChips = () => chips.querySelectorAll<HTMLElement>('.sbx-chip').forEach((c) => c.classList.toggle('on', active ? c.dataset.v === 'active' : c.dataset.v === kind));
  chips.append(chip('all', T('all')), chip('active', T('history.active')), ...(['ban', 'warn', 'kick', 'note', 'edit'] as const).map((k) => chip(k, T(`kinds.${k}`))));
  let timer = 0;
  search.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => { offset = 0; void load(); }, 300); });

  async function load(append = false) {
    const r = await ctx.backend.history({ kind, search: search.value.trim(), active, offset }).catch(() => ({ rows: [], total: 0 }));
    rows = append ? [...rows, ...r.rows] : r.rows;
    total = r.total;
    count.textContent = total ? String(total) : '';
    list.replaceChildren(...(rows.length ? rows.map((a) => historyItem(ctx, a, () => { offset = 0; void load(); }, true)) : [el('div', { class: 'sbx-empty' }, T('nothing'))]));
    more.hidden = rows.length >= total;
  }

  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, T('history')), count), search, chips, list, more);
  return { root, load: () => { offset = 0; void load(); } };
}

/* =====================================================================================
 * Reports
 * ===================================================================================== */

export function reportsScreen(ctx: Context, onOpen: (q: { source?: number; accountId?: string }) => void) {
  let all = false;
  const list = el('div', { class: 'sbx-list' });
  const toggle = el('label', { class: 'sbx-toggle' }, el('input', { type: 'checkbox' }), el('span', {}, T('reports.showClosed')));
  (toggle.firstChild as HTMLInputElement).addEventListener('change', (e) => { all = (e.target as HTMLInputElement).checked; void load(); });

  const item = (r: ReportRecord) => el('div', { class: `sbx-report ${r.status}` },
    el('div', { class: 'sbx-report-top' }, el('code', {}, r.ref), el('i', { class: `tag ${r.status} sb-stamp ${STAMP[r.status] ?? 'dim'}` }, r.status === 'claimed' ? t('admin.menu.reportTaken', { name: r.handlerName ?? '?' }) : T(`reports.${r.status}`)), el('span', { class: 'sbx-dim', title: when(r.createdAt) }, ago(r.createdAt))),
    el('div', { class: 'sbx-report-who' },
      linkTo(r.reporterName, () => onOpen({ accountId: r.reporterId })),
      r.targetName ? el('span', { class: 'sbx-dim' }, ' → ') : null,
      r.targetName ? linkTo(r.targetName, () => (r.targetId ? onOpen({ accountId: r.targetId }) : undefined)) : null),
    el('p', {}, r.message),
    r.note ? el('div', { class: 'sbx-report-note' }, icon('note'), r.note) : null,
    el('div', { class: 'sbx-btns' },
      r.status === 'open' ? btn(t('admin.menu.reportTake'), { icon: 'flag', onClick: async () => { if (told(await ctx.backend.act('report', { ref: r.ref, status: 'claimed' }))) void load(); } }) : null,
      r.status !== 'closed' ? btn(T('close'), { icon: 'check', kind: 'gold', onClick: async () => {
        const v = await ask(T('reports.closeTitle', { ref: r.ref }), [{ name: 'note', label: T('reports.closeNote'), type: 'textarea', placeholder: T('reports.closeHint') }], { confirm: T('reports.closeGo') });
        if (v && told(await ctx.backend.act('report', { ref: r.ref, status: 'closed', note: v.note }))) void load();
      } }) : btn(T('reports.reopen'), { icon: 'undo', kind: 'quiet', onClick: async () => { if (told(await ctx.backend.act('report', { ref: r.ref, status: 'open' }))) void load(); } })));

  async function load() {
    const rows = await ctx.backend.reports(all).catch(() => []);
    list.replaceChildren(...(rows.length ? rows.map(item) : [el('div', { class: 'sbx-empty' }, all ? T('nothing') : t('admin.menu.reportsNone'))]));
  }
  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, t('admin.menu.tab.reports')), toggle),
    el('p', { class: 'sbx-hint' }, T('reports.hint')), list);
  return { root, load: () => void load() };
}

const linkTo = (text: string, go: () => void) => { const a = el('button', { type: 'button', class: 'sbx-link' }, text); a.addEventListener('click', go); return a; };

/* =====================================================================================
 * Give: anything the server has, to anyone in play
 * ===================================================================================== */

interface GiveKind { id: string; icon: string; label: string; fields: Field[]; run: (v: Record<string, string>) => [action: string, input: Record<string, unknown>] }

/** What this staff member can hand out on this server, each with the form that asks for it. */
function giveKinds(ctx: Context): GiveKind[] {
  const can = (p: string) => ctx.perms.has(p);
  const kinds: GiveKind[] = [];
  if (can('admin.items') && ctx.items.length) kinds.push({
    id: 'item', icon: 'box', label: T('c.item'),
    fields: [
      { name: 'item', label: T('c.item'), type: 'select', required: true, placeholder: T('pick.item'), options: itemChoices(ctx) },
      { name: 'count', label: T('c.howMany'), type: 'chips', free: true, placeholder: T('give.other'), value: '1', options: ['1', '5', '10', '25', '100'].map((n) => ({ value: n, label: n })) },
    ],
    run: (v) => ['item', { item: v.item, count: Number(v.count) || 1 }],
  });
  if (can('admin.money')) kinds.push({
    id: 'money', icon: 'coins', label: T('f.money'),
    fields: [
      { name: 'account', label: T('c.account'), type: 'chips', options: ['purse', 'gringotts'].map((k) => ({ value: k, label: accountName(k) })) },
      { name: 'amount', label: T('c.amount'), type: 'chips', free: true, placeholder: '5g 3s 2k', value: '10g', options: ['1g', '10g', '50g', '100g', '1000g'].map((n) => ({ value: n, label: n })), hint: T('c.amountHint') },
    ],
    run: (v) => ['money', { account: v.account, amount: v.amount, op: 'give' }],
  });
  if (can('admin.items') && ctx.mounts.length) kinds.push({
    id: 'mount', icon: 'broom', label: T('c.broom'),
    fields: [{ name: 'mount', label: T('c.broom'), type: 'select', required: true, placeholder: T('pick.broom'), options: mountChoices(ctx) }],
    run: (v) => ['mount', { mount: v.mount }],
  });
  if (can('admin.spells') && ctx.features.spells) kinds.push({
    id: 'spell', icon: 'wand', label: T('c.spell'),
    fields: [
      { name: 'spell', label: T('c.spell'), type: 'select', required: true, free: true, placeholder: T('pick.spell'), options: [...new Set(ctx.spells)].sort().map((x) => ({ value: x, label: x })) },
      { name: 'lesson', label: T('c.whenTeaching'), type: 'chips', value: 'no', options: [{ value: 'no', label: T('c.justUnlock') }, { value: 'yes', label: T('c.playLesson') }] },
    ],
    run: (v) => ['spell', { spell: v.spell, lesson: v.lesson === 'yes' }],
  });
  if (can('admin.jobs') && ctx.jobs.length) kinds.push({
    id: 'job', icon: 'case', label: T('f.job'),
    fields: [
      { name: 'job', label: T('f.job'), type: 'select', options: rankedChoices(ctx.jobs) },
      { name: 'grade', label: T('c.rank'), type: 'select', from: { field: 'job', options: (job) => gradeChoices(ctx.jobs, job) } },
    ],
    run: (v) => ['job', { job: v.job, grade: Number(v.grade) || 0 }],
  });
  if (can('admin.level') && ctx.features.leveling) kinds.push({
    id: 'xp', icon: 'star', label: 'XP',
    fields: [{ name: 'value', label: 'XP', type: 'chips', free: true, placeholder: T('give.other'), value: '500', options: ['100', '500', '1000', '5000', '25000'].map((n) => ({ value: n, label: n })) }],
    run: (v) => ['level', { mode: 'add', value: Number(v.value) }],
  });
  if (can('admin.school') && ctx.features.school) kinds.push({
    id: 'points', icon: 'goblet', label: T('f.housePoints'),
    fields: [
      { name: 'points', label: T('c.points'), type: 'chips', free: true, placeholder: T('give.other'), value: '10', options: ['5', '10', '25', '50'].map((n) => ({ value: n, label: n })) },
      { name: 'reason', label: T('c.pointsReason'), placeholder: T('c.pointsExample') },
    ],
    run: (v) => ['points', { points: Math.abs(Number(v.points)), reason: v.reason }],
  });
  return kinds;
}

/** Whether this staff member can hand anything out at all (the Give tab is hidden when not). */
export const canGive = (ctx: Context) => giveKinds(ctx).length > 0;

/**
 * One screen to hand things out: who, what kind of thing, which one, how much. Everything is
 * picked from what the server really has, and the screen stays put so ten people can be given
 * the same thing one after another.
 */
export function giveScreen(ctx: Context, onChanged: () => void) {
  const kinds = giveKinds(ctx);
  let kind = kinds[0];
  let form = kind ? fields(kind.fields) : null;
  let busy = false;
  const who = picker({ choices: [], placeholder: T('give.nobody') });
  const formBox = el('div', { class: 'sbx-give-form' });
  const done = el('div', { class: 'sbx-list sbx-give-done' });
  const tiles = el('div', { class: 'sbx-tiles' }, ...kinds.map((k) => {
    const b = el('button', { type: 'button', class: `sbx-tile${k === kind ? ' on' : ''}`, 'data-kind': k.id }, icon(k.icon), el('span', {}, k.label));
    b.addEventListener('click', () => { kind = k; tiles.querySelectorAll('.sbx-tile').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
    return b;
  }));
  const go = btn(T('give'), { kind: 'gold', icon: 'check', onClick: () => void give() });
  function draw() {
    form = kind ? fields(kind.fields) : null;
    formBox.replaceChildren(...(form ? [form.root] : []));
  }

  async function give() {
    if (busy || !kind || !form) return;
    const target = who.get();
    if (!target) { toast(T('give.pickSomeone'), false); return; }
    const r = form.read();
    if ('missing' in r) { toast(T('needed', { field: r.missing }), false); return; }
    const [action, input] = kind.run(r.values);
    busy = true; go.disabled = true;
    try {
      const res = await ctx.backend.act(action, { ...input, target: Number(target) });
      told(res);
      if (res.ok) {
        done.prepend(el('div', { class: 'sbx-act' }, icon('check'), el('span', { class: 'sbx-act-text' }, res.message)));
        while (done.children.length > 6) done.lastElementChild!.remove();
        onChanged();
      }
    } finally { busy = false; go.disabled = false; }
  }

  async function load() {
    const page = await ctx.backend.players({ limit: 200 }).catch(() => null);
    const rows = (page?.rows ?? []).filter((p) => p.character);
    // Yourself first: most of the time staff are kitting themselves out.
    rows.sort((a, b) => Number(b.source === ctx.self) - Number(a.source === ctx.self) || a.character!.name.localeCompare(b.character!.name));
    who.choices(rows.map((p) => ({ value: String(p.source), label: p.source === ctx.self ? `${p.character!.name} (${T('give.you')})` : p.character!.name, sub: `#${p.session} · ${p.nickname}` })), who.get() || String(rows[0]?.source ?? ''));
  }

  draw();
  const root = el('section', { class: 'sbx-screen sbx-give' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, T('give.title'))),
    el('p', { class: 'sbx-hint' }, T('give.hint')),
    ...(kinds.length ? [
      el('div', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, T('give.who')), who.root),
      el('div', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, T('give.what')), tiles),
      formBox,
      el('div', { class: 'sbx-btns sbx-give-go' }, go),
      done,
    ] : [el('div', { class: 'sbx-empty' }, T('give.nothing'))]));
  return { root, load: () => void load(), /** Open on one player (from their card). */ target(source: number) { void load().then(() => who.set(String(source))); } };
}

/* =====================================================================================
 * Server controls
 * ===================================================================================== */

export interface ServerState { restart: { in: number; reason: string } | null; clock: { hour: number; minute: number; weather: string; timeScale: number } | null }

export function serverScreen(ctx: Context, refresh: () => void) {
  const can = (p: string) => ctx.perms.has(p);
  const restartInfo = el('div', { class: 'sbx-callout' });
  const clockInfo = el('div', { class: 'sbx-dim' });
  const blocks: HTMLElement[] = [];

  if (can('admin.announce')) {
    const tx = el('textarea', { rows: '2', maxlength: '400', placeholder: t('admin.menu.announcePlaceholder') }) as HTMLTextAreaElement;
    const left = el('small', { class: 'sbx-dim' });
    tx.addEventListener('input', () => { left.textContent = tx.value.length > 300 ? String(400 - tx.value.length) : ''; });
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('megaphone'), t('admin.menu.announceTitle')), tx,
      el('div', { class: 'sbx-btns' }, btn(t('admin.menu.announceSend'), { kind: 'gold', icon: 'megaphone', onClick: async () => { if (tx.value.trim() && told(await ctx.backend.act('announce', { text: tx.value }))) { tx.value = ''; left.textContent = ''; } } }), left)));
  }
  if (can('admin.server')) {
    const mins = [1, 5, 15, 30, 60];
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('power'), T('server.restart')), restartInfo,
      el('div', { class: 'sbx-btns' }, ...mins.map((m) => btn(`${m} min`, { onClick: async () => {
        const v = await ask(T('server.restartTitle', { minutes: m }), [{ name: 'reason', label: T('server.restartReason'), placeholder: T('server.restartHint') }], { confirm: T('confirm') });
        if (v && told(await ctx.backend.act('restart', { minutes: m, reason: v.reason }))) refresh();
      } })), btn(T('cancel'), { kind: 'quiet', icon: 'undo', onClick: async () => { if (told(await ctx.backend.act('cancelRestart', {}))) refresh(); } })),
      el('p', { class: 'sbx-hint' }, T('server.restartText')),
      el('div', { class: 'sbx-btns' }, btn(T('server.kickAll'), { kind: 'danger', icon: 'boot', onClick: async () => {
        const v = await ask(`${T('server.kickAll')}?`, [{ name: 'reason', label: T('reason'), placeholder: T('server.restartHint') }], { confirm: T('server.kickAll'), danger: true });
        if (v) told(await ctx.backend.act('kickall', { reason: v.reason }));
      } }))));
  }
  if (can('admin.world')) {
    const hour = el('input', { type: 'number', min: '0', max: '23', placeholder: 'hh' }) as HTMLInputElement;
    const minute = el('input', { type: 'number', min: '0', max: '59', placeholder: 'mm' }) as HTMLInputElement;
    const weather = picker({ choices: ctx.weather.map((w) => ({ value: w, label: w })), value: '', free: true, placeholder: T('server.weather') });
    const presets: [string, number][] = [['dawn', 6], ['noon', 12], ['dusk', 19], ['night', 23]];
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('sun'), T('server.world')), clockInfo,
      el('div', { class: 'sbx-inline' }, hour, el('span', {}, ':'), minute, btn(T('server.setTime'), { onClick: async () => { if (told(await ctx.backend.act('time', { hour: Number(hour.value), minute: Number(minute.value || 0) }))) refresh(); } })),
      el('div', { class: 'sbx-btns' }, ...presets.map(([n, h]) => btn(T(`server.${n}`), { kind: 'quiet', onClick: async () => { if (told(await ctx.backend.act('time', { hour: h, minute: 0 }))) refresh(); } }))),
      el('div', { class: 'sbx-inline' }, weather.root, btn(T('server.setWeather'), { onClick: async () => { if (weather.get().trim() && told(await ctx.backend.act('weather', { weather: weather.get() }))) refresh(); } })),
      el('p', { class: 'sbx-hint' }, T('server.schoolClock'))));
  }
  if (!blocks.length) blocks.push(el('div', { class: 'sbx-empty' }, T('server.nothing')));

  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, t('admin.menu.tab.server'))), ...blocks);
  return {
    root,
    set(s: ServerState) {
      restartInfo.textContent = s.restart ? t('admin.menu.restart', { minutes: Math.ceil(s.restart.in / 60), reason: s.restart.reason }) : T('server.noRestart');
      restartInfo.classList.toggle('warn', !!s.restart);
      clockInfo.textContent = s.clock ? `${T('server.gameTime')} ${String(s.clock.hour).padStart(2, '0')}:${String(s.clock.minute).padStart(2, '0')}${s.clock.weather ? ` · ${s.clock.weather}` : ''}` : '';
    },
  };
}

/* =====================================================================================
 * The audit log
 * ===================================================================================== */

/** What they did, in the reader's language when the line carries a code we know. */
const verb = (a: Activity) => {
  if (!a.code) return a.action;
  const key = `admin.log.${a.code}`;
  const s = t(key);
  return s === key ? a.action : s;
};

export function activityLine(a: Activity): HTMLElement {
  return el('div', { class: 'sbx-act' },
    el('span', { class: `via ${a.via}`, title: T(`via.${a.via}`) }, a.via === 'web' ? 'web' : a.via === 'console' ? 'con' : 'game'),
    el('span', { class: 'sbx-act-text' }, el('b', {}, a.by), ` ${verb(a)}`, a.target ? el('b', {}, ` ${a.target}`) : null, a.detail ? el('span', { class: 'sbx-dim' }, ` · ${a.detail}`) : null),
    el('span', { class: 'sbx-dim', title: when(a.at) }, ago(a.at)));
}

/** Everything staff did, from the database: searchable, a page at a time, new lines on top as they happen. */
export function activityScreen(ctx: Context) {
  let rows: Activity[] = [];
  let total = 0;
  let via = '';
  let seq = 0;
  const list = el('div', { class: 'sbx-list' });
  const count = el('span', { class: 'sbx-count' });
  const search = el('input', { type: 'search', class: 'sbx-search', placeholder: T('log.search') }) as HTMLInputElement;
  const more = btn(T('more'), { kind: 'quiet', onClick: () => void load(true) });
  const chips = el('div', { class: 'sbx-chips' }, ...(['', 'game', 'web', 'console'] as const).map((v) => {
    const c = el('button', { type: 'button', class: `sbx-chip sb-ribbon${v === via ? ' on' : ''}` }, v ? T(`via.${v}`) : T('all'));
    c.addEventListener('click', () => { via = v; chips.querySelectorAll('.sbx-chip').forEach((x) => x.classList.toggle('on', x === c)); void load(); });
    return c;
  }));
  const filtered = () => !!search.value.trim() || !!via;

  async function load(append = false) {
    const mine = ++seq;
    const r = await ctx.backend.activity({ search: search.value.trim(), via, offset: append ? rows.length : 0 }).catch(() => null);
    if (mine !== seq) return;
    const got = r && Array.isArray(r.rows) ? r : { rows: [] as Activity[], total: 0 };
    rows = append ? [...rows, ...got.rows] : got.rows;
    total = got.total;
    count.textContent = total ? String(total) : '';
    list.replaceChildren(...(rows.length ? rows.map(activityLine) : [el('div', { class: 'sbx-empty' }, filtered() ? T('nothing') : T('log.quiet'))]));
    more.hidden = rows.length >= total;
  }
  let timer = 0;
  search.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => void load(), 300); });

  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, T('log.title')), count),
    el('p', { class: 'sbx-hint' }, T('log.hint')),
    search, chips, list, more);
  return {
    root,
    load: () => load(),
    /** A line that just happened: on top, unless a search is narrowing the list. */
    prepend(a: Activity) {
      if (filtered()) return;
      list.querySelector('.sbx-empty')?.remove();
      rows.unshift(a);
      total++;
      count.textContent = String(total);
      list.prepend(activityLine(a));
    },
  };
}
