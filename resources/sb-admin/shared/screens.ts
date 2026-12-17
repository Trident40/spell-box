/*
 * The staff screens both the in-game menu and the web panel use: players, one player, history,
 * reports, the server controls, the activity feed, plus the little dialogs they open. They only
 * ever talk to a Backend, so the same code works over game callbacks and over HTTP.
 */
import { el, glyph, type Kid } from '@spellbox/ui-kit';
import type { ActionRecord, Activity, CharacterDetails, Context, Details, Lists, PlayerRow, ReportRecord, SearchRow } from './types.js';

/* =====================================================================================
 * Little helpers
 * ===================================================================================== */

// The staff screens' names for a few glyphs that are called something else in ui-kit.
const ALIAS: Record<string, string> = { back: 'goto', server: 'tower' };

/** One of Spell-Box's glyphs (ui-kit), sized by the .ic class. */
export function icon(name: string, cls = 'ic'): SVGElement {
  return glyph(ALIAS[name] ?? name, cls);
}

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))}m`;
    if (f < 86400 * 2) return `in ${Math.round(f / 3600)}h`;
    return `in ${Math.round(f / 86400)}d`;
  }
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
};
export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const since = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

const KIND: Record<ActionRecord['kind'], { label: string; icon: string }> = {
  ban: { label: 'Ban', icon: 'gavel' }, warn: { label: 'Warn', icon: 'alert' }, kick: { label: 'Kick', icon: 'boot' }, note: { label: 'Note', icon: 'note' },
  edit: { label: 'Edit', icon: 'scroll' },
};

/** The server's picker lists, with safe defaults for anything an older server didn't send. */
export function listsFrom(x: Partial<Lists>): Lists {
  return {
    items: x.items ?? [], jobs: x.jobs ?? [], gangs: x.gangs ?? [], subjects: x.subjects ?? [], spells: x.spells ?? [], schoolRoles: x.schoolRoles ?? [],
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
export const told = (r: { ok: boolean; message?: string; error?: string }) => { toast(r.ok ? r.message ?? 'Done.' : r.error ?? 'That failed.', r.ok); return r.ok; };

export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'number' | 'select' | 'chips';
  value?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  required?: boolean;
  /** For chips: also let them type their own. */
  free?: boolean;
  hint?: string;
  /** For text: suggestions to pick from as they type. */
  suggest?: string[];
}

let suggestions = 0;

let openDialogs = 0;
export const dialogOpen = () => openDialogs > 0;

/** A small form in the middle of the screen. Resolves with the values, or null if they backed out. */
export function ask(title: string, fields: Field[], opts: { confirm?: string; danger?: boolean; text?: string } = {}): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    openDialogs++;
    const values: Record<string, string> = {};
    const inputs: { f: Field; get: () => string }[] = [];
    const body = el('div', { class: 'sbx-fields' });
    for (const f of fields) {
      values[f.name] = f.value ?? '';
      let control: HTMLElement;
      if (f.type === 'textarea') {
        const t = el('textarea', { rows: '3', maxlength: '500', placeholder: f.placeholder ?? '' }) as HTMLTextAreaElement;
        t.value = f.value ?? '';
        control = t;
        inputs.push({ f, get: () => t.value });
      } else if (f.type === 'select') {
        const s = el('select', {}, ...(f.options ?? []).map((o) => el('option', { value: o.value }, o.label))) as HTMLSelectElement;
        s.value = f.value ?? f.options?.[0]?.value ?? '';
        control = s;
        inputs.push({ f, get: () => s.value });
      } else if (f.type === 'chips') {
        let picked = f.value ?? f.options?.[0]?.value ?? '';
        const free = f.free ? el('input', { type: 'text', placeholder: f.placeholder ?? 'or type…', maxlength: '24' }) as HTMLInputElement : null;
        const chips = el('div', { class: 'sbx-chips' }, ...(f.options ?? []).map((o) => {
          const c = el('button', { type: 'button', class: `sbx-chip sb-ribbon${o.value === picked ? ' on' : ''}` }, o.label);
          c.addEventListener('click', () => { picked = o.value; if (free) free.value = ''; chips.querySelectorAll('.sbx-chip').forEach((x) => x.classList.toggle('on', x === c)); });
          return c;
        }), free);
        free?.addEventListener('input', () => { if (free.value) chips.querySelectorAll('.sbx-chip').forEach((x) => x.classList.remove('on')); });
        control = chips;
        inputs.push({ f, get: () => (free?.value.trim() || picked) });
      } else {
        const list = f.suggest?.length ? el('datalist', { id: `sbx-suggest-${++suggestions}` }, ...f.suggest.map((v) => el('option', { value: v }))) : null;
        const i = el('input', { type: f.type === 'number' ? 'number' : 'text', placeholder: f.placeholder ?? '', maxlength: '300', ...(list ? { list: list.id } : {}) }) as HTMLInputElement;
        i.value = f.value ?? '';
        control = list ? el('span', { class: 'sbx-suggest' }, i, list) : i;
        inputs.push({ f, get: () => i.value });
      }
      body.append(el('label', { class: 'sbx-field' }, el('span', { class: 'sbx-label' }, f.label), control, f.hint ? el('small', {}, f.hint) : null));
    }
    const err = el('div', { class: 'sbx-err' });
    const go = btn(opts.confirm ?? 'Confirm', { kind: opts.danger ? 'danger' : 'gold' });
    const cancel = btn('Cancel', { kind: 'quiet' });
    const card = el('form', { class: `sbx-dialog${opts.danger ? ' danger' : ''}` },
      el('h3', {}, title), opts.text ? el('p', { class: 'sbx-dialog-text' }, opts.text) : null, body, err, el('div', { class: 'sbx-dialog-actions' }, cancel, go));
    const veil = el('div', { class: 'sbx-veil' }, card);
    const done = (v: Record<string, string> | null) => {
      openDialogs--;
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
      for (const { f, get } of inputs) {
        const v = get().trim();
        if (f.required && !v) { err.textContent = `${f.label} is needed.`; return; }
        values[f.name] = v;
      }
      done(values);
    });
    go.type = 'submit';
    document.body.append(veil);
    (body.querySelector('input, textarea, select') as HTMLElement | null)?.focus();
  });
}

export const confirmIt = async (title: string, text: string, confirm = 'Yes', danger = false) => (await ask(title, [], { text, confirm, danger })) !== null;

/* =====================================================================================
 * Players
 * ===================================================================================== */

const house = (h: string | undefined) => (h && h !== 'Unaffiliated' ? h : '');
const pingClass = (p: number) => (p < 0 ? '' : p < 80 ? 'good' : p < 160 ? 'fair' : 'poor');

/** Report states are stamped on, in the ink that suits them. */
const STAMP: Record<string, string> = { open: 'amber', claimed: 'blue', closed: 'green' };

export function playerRow(p: PlayerRow, onOpen: (q: { source: number }) => void): HTMLElement {
  const name = p.character?.name ?? p.nickname;
  const sub = [p.character ? p.nickname : null, p.spellboxId, p.character?.job || (p.signedIn ? (p.character ? null : 'choosing a character') : 'on the login screen')].filter(Boolean).join(' · ');
  const r = el('button', { type: 'button', class: 'sbx-player', 'data-house': p.character?.house ?? 'Unaffiliated' },
    el('span', { class: 'sbx-session' }, String(p.session)),
    el('span', { class: 'sbx-who' }, el('b', {}, name), el('small', {}, sub)),
    el('span', { class: 'sbx-tags' },
      p.staff ? el('i', { class: 'tag staff sb-ribbon', title: 'Staff' }, 'Staff') : null,
      p.frozen ? el('i', { class: 'tag frozen sb-ribbon blue', title: 'Frozen' }, 'Frozen') : null,
      el('i', { class: `ping ${pingClass(p.ping)}`, title: 'Ping' }, p.ping >= 0 ? `${p.ping}ms` : '–')));
  r.addEventListener('click', () => onOpen({ source: p.source }));
  return r;
}

export function playersScreen(ctx: Context, onOpen: (q: { source?: number; accountId?: string }) => void) {
  let rows: PlayerRow[] = [];
  const filter = el('input', { type: 'search', placeholder: 'Filter by name, session, SB id, job…', class: 'sbx-search' }) as HTMLInputElement;
  const list = el('div', { class: 'sbx-list' });
  const count = el('span', { class: 'sbx-count' });
  const found = el('div', { class: 'sbx-list sbx-found' });
  const lookup = el('input', { type: 'search', placeholder: 'Username, SB id, character name, ArcaneMP id', class: 'sbx-search' }) as HTMLInputElement;

  const paint = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = rows.filter((p) => !q || [String(p.session), p.nickname, p.username, p.spellboxId, p.character?.name, p.character?.job, p.character?.citizenId]
      .some((v) => v && String(v).toLowerCase().includes(q)));
    list.replaceChildren(...(shown.length ? shown.map((p) => playerRow(p, onOpen)) : [el('div', { class: 'sbx-empty' }, rows.length ? 'Nobody matches that.' : 'Nobody is online.')]));
    count.textContent = `${rows.length} online`;
  };
  filter.addEventListener('input', paint);

  const search = async () => {
    const q = lookup.value.trim();
    if (q.length < 2) { found.replaceChildren(); return; }
    found.replaceChildren(el('div', { class: 'sbx-empty' }, 'Searching…'));
    const res: SearchRow[] = await ctx.backend.search(q).catch(() => []);
    found.replaceChildren(...(res.length ? res.map((a) => {
      const b = el('button', { type: 'button', class: 'sbx-player' },
        el('span', { class: `sbx-session ${a.online ? 'on' : 'off'}` }, a.online ? '●' : '○'),
        el('span', { class: 'sbx-who' }, el('b', {}, a.username ?? a.spellboxId), el('small', {}, [a.spellboxId, a.characters.join(', ') || 'no characters', `seen ${ago(a.lastLogin)}`].join(' · '))));
      b.addEventListener('click', () => onOpen({ accountId: a.spellboxId }));
      return b;
    }) : [el('div', { class: 'sbx-empty' }, 'No accounts match.')]));
  };
  lookup.addEventListener('keydown', (e) => { if (e.key === 'Enter') void search(); });

  const root = el('section', { class: 'sbx-screen' },
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Online'), count),
    filter, list,
    el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Any account'), el('small', { class: 'sbx-dim' }, 'online or not')),
    el('div', { class: 'sbx-inline' }, lookup, btn('', { icon: 'search', onClick: () => void search(), title: 'Search' })),
    found);
  return { root, set(r: PlayerRow[]) { rows = r; paint(); } };
}

/* =====================================================================================
 * One player
 * ===================================================================================== */

export function historyItem(ctx: Context, a: ActionRecord, onChanged: () => void, showTarget = false): HTMLElement {
  const k = KIND[a.kind];
  const active = a.kind === 'ban' ? !a.revokedAt && (!a.expiresAt || Date.parse(a.expiresAt) > Date.now()) : a.kind === 'warn' && !a.revokedAt;
  const state = a.revokedAt ? `revoked by ${a.revokedBy}${a.revokeReason ? `: ${a.revokeReason}` : ''}` :
    a.kind === 'ban' ? (a.expiresAt ? (Date.parse(a.expiresAt) > Date.now() ? `ends ${ago(a.expiresAt)}` : 'ended') : 'permanent') :
    a.kind === 'warn' ? (a.ackedAt ? 'seen' : 'not seen yet') : '';
  const revoke = active && ((a.kind === 'ban' && ctx.perms.has('admin.ban')) || (a.kind === 'warn' && ctx.perms.has('admin.warn')))
    ? btn(a.kind === 'ban' ? 'Unban' : 'Take back', {
      icon: 'undo', kind: 'quiet', onClick: async () => {
        const v = await ask(a.kind === 'ban' ? `Lift ${a.ref}?` : `Take back ${a.ref}?`, [{ name: 'reason', label: 'Why', placeholder: 'Appeal accepted, mistake…' }], { confirm: a.kind === 'ban' ? 'Lift the ban' : 'Take it back' });
        if (!v) return;
        if (told(await ctx.backend.act(a.kind === 'ban' ? 'unban' : 'revokeWarn', { ref: a.ref, reason: v.reason }))) onChanged();
      },
    }) : null;
  return el('div', { class: `sbx-hist ${a.kind}${a.revokedAt ? ' revoked' : ''}${active && a.kind === 'ban' ? ' live' : ''}` },
    el('div', { class: 'sbx-hist-ic' }, icon(k.icon)),
    el('div', { class: 'sbx-hist-body' },
      el('div', { class: 'sbx-hist-top' }, el('b', {}, k.label), showTarget ? el('span', { class: 'sbx-hist-target' }, a.targetName) : null, el('code', {}, a.ref), el('span', { class: 'sbx-dim' }, ago(a.createdAt))),
      el('div', { class: 'sbx-hist-reason' }, a.reason),
      el('div', { class: 'sbx-hist-meta' }, `by ${a.authorName}`, state ? ` · ${state}` : '')),
    revoke);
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
  const root = el('section', { class: 'sbx-screen sbx-detail' }, el('div', { class: 'sbx-empty' }, 'Loading…'));
  let current = q;

  async function load() {
    const d = await ctx.backend.details(current).catch((e) => ({ ok: false as const, error: String(e?.message ?? e) }));
    if ('ok' in d) { root.replaceChildren(el('div', { class: 'sbx-empty' }, d.error), btn('Close', { onClick: o.onClose })); return; }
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
    const name = d.character?.name ?? online?.nickname ?? d.account?.username ?? d.account?.spellboxId ?? 'Unknown';
    const isSelf = online && ctx.self === online.source;
    const can = (p: string) => ctx.perms.has(p);
    const inGame = ctx.self !== undefined;

    const head = el('header', { class: 'sbx-detail-head', 'data-house': d.character?.house ?? 'Unaffiliated' },
      el('div', { class: 'sbx-avatar' }, online ? String(online.session) : icon('user')),
      el('div', { class: 'sbx-detail-name' },
        el('h2', {}, name),
        el('div', { class: 'sbx-detail-sub' },
          glyph('flame', `sb-lamp ${online ? 'green' : 'off'}`), online ? `Online for ${since(online.connectedAt)}` : `Offline · seen ${ago(d.account?.lastLogin)}`,
          d.ban ? el('i', { class: 'tag banned sb-stamp red' }, 'Banned') : null,
          ...d.roles.map((r) => el('i', { class: 'tag staff sb-ribbon' }, r)))),
      btn('', { icon: 'close', kind: 'quiet', onClick: o.onClose, title: 'Close' }));

    const facts: [string, Kid][] = [];
    if (d.account) {
      facts.push(['Spell-Box id', copyable(d.account.spellboxId, o.copy)]);
      if (d.account.username) facts.push(['Username', d.account.username]);
      facts.push(['Account made', when(d.account.createdAt)]);
    }
    if (online) facts.push(['Nickname', online.nickname], ['Ping', online.ping >= 0 ? `${online.ping} ms` : '–'], ['Map', online.map ?? '–']);
    if (d.character) {
      facts.push(['Character', `${d.character.name} (${d.character.citizenId})`]);
      facts.push(['Life', d.character.stage === 'student' ? `Student, year ${d.character.year ?? '?'}${house(d.character.house) ? `, ${d.character.house}` : ''}` : `Graduate${house(d.character.house) ? `, ${d.character.house}` : ''}`]);
      if (d.character.job) facts.push(['Job', `${d.character.job.label}${d.character.job.gradeLabel && d.character.job.gradeLabel !== d.character.job.label ? ` · ${d.character.job.gradeLabel}` : ''}${d.character.job.onDuty ? ' (on duty)' : ''}`]);
      facts.push(['Money', Object.entries(d.character.money).map(([k, v]) => `${k} ${v}`).join(' · ')]);
      facts.push(...characterFacts(ctx, d.character));
    }
    if (d.connection) {
      if (d.connection.discord) facts.push(['Discord', d.connection.discord]);
      if (d.connection.steam) facts.push(['Steam', d.connection.steam]);
      if (d.connection.ip) facts.push(['IP', copyable(d.connection.ip, o.copy)]);
    }
    if (d.spot) facts.push(['Position', copyable(`${Math.round(d.spot.x)} ${Math.round(d.spot.y)} ${Math.round(d.spot.z)}`, o.copy)]);
    const grid = el('dl', { class: 'sbx-facts' }, ...facts.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));

    const reason = (title: string, label = 'Reason', placeholder = '') => ask(title, [{ name: 'reason', label, type: 'textarea', required: true, placeholder }]);

    const groups: [string, (HTMLElement | null)[]][] = [];
    if (online) {
      groups.push(['Talk', [
        can('admin.dm') ? btn('Message', { icon: 'mail', onClick: async () => { const v = await ask(`Message ${name}`, [{ name: 'text', label: 'Message', type: 'textarea', required: true }], { confirm: 'Send' }); if (v) await act('dm', { target, text: v.text }); } }) : null,
      ]]);
      groups.push(['Move', [
        can('admin.teleport') && inGame && !isSelf ? btn('Go to', { icon: 'pin', onClick: () => void act('goto', { target }) }) : null,
        can('admin.teleport') && inGame && !isSelf ? btn('Bring', { icon: 'bring', onClick: () => void act('bring', { target }) }) : null,
        can('admin.teleport') && !isSelf ? btn('Send back', { icon: 'back', onClick: () => void act('sendback', { target }), title: 'Back to where they were before they were moved' }) : null,
        can('admin.spectate') && inGame && !isSelf ? btn('Spectate', { icon: 'eye', onClick: () => void act('spectate', { target }) }) : null,
        can('admin.freeze') && !isSelf ? btn(online.frozen ? 'Unfreeze' : 'Freeze', { icon: 'snow', onClick: () => void act('freeze', { target, on: !online.frozen }) }) : null,
        can('admin.heal') ? btn('Heal', { icon: 'heart', onClick: () => void act('heal', { target }) }) : null,
      ]]);
      if (d.character) groups.push(...characterGroups(ctx, d.character, target!, name, act));
    }
    if (!isSelf) {
      groups.push(['Moderate', [
        can('admin.warn') ? btn('Warn', { icon: 'alert', onClick: async () => { const v = await reason(`Warn ${name}`, 'What they did', 'They see this on screen and have to acknowledge it.'); if (v) await act('warn', { target, reason: v.reason }); } }) : null,
        can('admin.kick') && online ? btn('Kick', { icon: 'boot', onClick: async () => { const v = await reason(`Kick ${name}`); if (v) await act('kick', { target, reason: v.reason }); } }) : null,
        can('admin.ban') && !d.ban ? btn('Ban', {
          icon: 'gavel', kind: 'danger', onClick: async () => {
            const v = await ask(`Ban ${name}`, [
              { name: 'duration', label: 'For', type: 'chips', free: true, placeholder: 'e.g. 10d', options: ctx.durations.map((x) => ({ value: x, label: x === 'perm' ? 'Permanent' : x })) },
              { name: 'reason', label: 'Reason', type: 'textarea', required: true, placeholder: 'They see this when they try to join.' },
            ], { confirm: 'Ban', danger: true });
            if (v) await act('ban', { target, duration: v.duration, reason: v.reason });
          },
        }) : null,
        can('admin.ban') && d.ban ? btn('Unban', {
          icon: 'undo', onClick: async () => {
            const v = await ask(`Lift ${d.ban!.ref}?`, [{ name: 'reason', label: 'Why', placeholder: 'Appeal accepted…' }], { confirm: 'Lift the ban' });
            if (v) await act('unban', { ref: d.ban!.ref, reason: v.reason });
          },
        }) : null,
        can('admin.notes') && d.account ? btn('Note', { icon: 'note', onClick: async () => { const v = await ask(`Note on ${name}`, [{ name: 'text', label: 'Note (staff only)', type: 'textarea', required: true }], { confirm: 'Save note' }); if (v) await act('note', { target: d.account!.spellboxId, text: v.text }); } }) : null,
      ]]);
    }
    const actions = el('div', { class: 'sbx-actions' }, ...groups
      .map(([title, bs]) => [title, bs.filter(Boolean)] as const)
      .filter(([, bs]) => bs.length)
      .map(([title, bs]) => el('div', { class: 'sbx-group' }, el('h4', {}, title), el('div', { class: 'sbx-btns' }, ...(bs as HTMLElement[])))));

    const banNote = d.ban ? el('div', { class: 'sbx-callout bad' }, icon('gavel'), el('div', {},
      el('b', {}, `Banned ${d.ban.expiresAt ? `until ${when(d.ban.expiresAt)}` : 'permanently'}`), el('div', {}, d.ban.reason), el('small', {}, `${d.ban.ref} · by ${d.ban.authorName} · ${ago(d.ban.createdAt)}`))) : null;

    const counts = { ban: 0, warn: 0, kick: 0, note: 0, edit: 0 };
    for (const h of d.history) if (!h.revokedAt) counts[h.kind]++;
    const history = el('div', { class: 'sbx-block' },
      el('div', { class: 'sbx-row-head' }, el('h3', {}, 'History'),
        el('span', { class: 'sbx-counts' }, ...(['warn', 'kick', 'ban', 'note', 'edit'] as const).map((k) => el('i', { class: `c ${k}` }, `${counts[k]} ${KIND[k].label.toLowerCase()}${counts[k] === 1 ? '' : 's'}`)))),
      ...(can('admin.history') || can('admin.notes') ? (d.history.length ? d.history.map((h) => historyItem(ctx, h, () => void load())) : [el('div', { class: 'sbx-empty' }, 'A clean record.')]) : [el('div', { class: 'sbx-empty' }, 'You need admin.history to see this.')]));

    const chars = d.account?.characters.length ? el('div', { class: 'sbx-block' }, el('h3', {}, 'Characters'),
      ...d.account.characters.map((c) => el('div', { class: `sbx-line${c.deleted ? ' gone' : ''}` }, el('b', {}, c.name), el('span', {}, `${c.stage}${c.job ? ` · ${c.job}` : ''}`), el('code', {}, c.citizenId), c.deleted ? el('i', { class: 'tag' }, 'deleted') : null))) : null;
    const devices = d.account?.devices.length ? el('div', { class: 'sbx-block' }, el('h3', {}, 'Linked PCs'),
      ...d.account.devices.map((dv) => el('div', { class: 'sbx-line' }, copyable(dv.arcaneId.slice(0, 12) + '…', () => o.copy(dv.arcaneId)), el('span', { class: 'sbx-dim' }, `linked ${ago(dv.linkedAt)}, seen ${ago(dv.lastSeen)}`)))) : null;

    root.replaceChildren(head, el('div', { class: 'sbx-scroll' }, banNote, actions, grid, history, chars, devices));
  }

  void load();
  return { root, reload: () => void load(), show(next: { source?: number; accountId?: string }) { current = next; root.replaceChildren(el('div', { class: 'sbx-empty' }, 'Loading…')); void load(); } };
}

/* =====================================================================================
 * Editing a character (the player card's Character, Hogwarts, Magic, Work and Money groups)
 * ===================================================================================== */

const HOUSES = ['Gryffindor', 'Hufflepuff', 'Ravenclaw', 'Slytherin'];
const GRADES = ['O', 'E', 'A', 'P', 'D', 'T'];
const exams = (ctx: Context, r: Record<string, string>) => Object.entries(r).map(([id, g]) => `${ctx.subjects.find((x) => x.id === id)?.label ?? id} ${g}`).join(' · ');
const ranked = (j: { label: string; gradeLabel: string }) => `${j.label}${j.gradeLabel && j.gradeLabel !== j.label ? ` · ${j.gradeLabel}` : ''}`;

/** The school record, level and spells, for the facts grid. */
function characterFacts(ctx: Context, c: CharacterDetails): [string, Kid][] {
  const out: [string, Kid][] = [];
  out.push(['Details', `${c.gender === 'female' ? 'Witch' : 'Wizard'} · born ${c.birthdate} · ${c.nationality}`]);
  if (c.gang && c.gang.name !== ctx.defaultGang) out.push(['Group', ranked(c.gang)]);
  if (Object.keys(c.school.owls).length) out.push(['O.W.L.s', exams(ctx, c.school.owls)]);
  if (Object.keys(c.school.newts).length) out.push(['N.E.W.T.s', exams(ctx, c.school.newts)]);
  if (c.stage === 'student' || c.school.housePoints) out.push(['House points', `${c.school.housePoints > 0 ? '+' : ''}${c.school.housePoints} earned`]);
  if (c.school.roles.length) out.push(['School roles', c.school.roles.join(', ')]);
  if (c.level) out.push(['Level', `${c.level.level} (${c.level.title}) · ${c.level.xp.toLocaleString()} XP`]);
  if (c.spells) out.push(['Spells', c.spells.length ? `${c.spells.length}: ${c.spells.join(', ')}` : 'none yet']);
  return out;
}

type Act = (action: string, input: Record<string, unknown>) => Promise<boolean>;

/** The buttons that change a character, grouped the way staff think about them. */
function characterGroups(ctx: Context, c: CharacterDetails, target: number | string, name: string, act: Act): [string, (HTMLElement | null)[]][] {
  const can = (p: string) => ctx.perms.has(p);
  const groups: [string, (HTMLElement | null)[]][] = [];
  const student = c.stage === 'student';

  groups.push(['Character', [
    can('admin.character') ? btn('Name & details', {
      icon: 'user', onClick: async () => {
        const v = await ask(`${name}'s details`, [
          { name: 'firstName', label: 'First name', value: c.firstName, required: true },
          { name: 'lastName', label: 'Last name', value: c.lastName, required: true },
          { name: 'gender', label: 'Witch or wizard', type: 'chips', value: c.gender, options: [{ value: 'female', label: 'Witch' }, { value: 'male', label: 'Wizard' }] },
          { name: 'birthdate', label: 'Birthdate', value: c.birthdate, placeholder: '1880-09-01' },
          { name: 'nationality', label: 'Nationality', value: c.nationality },
        ], { confirm: 'Save' });
        if (v) await act('charinfo', { target, ...v });
      },
    }) : null,
    can('admin.character') ? btn('Character select', {
      icon: 'door', title: 'Save their character and send them back to character select', onClick: async () => {
        if (await confirmIt(`Send ${name} to character select?`, 'Their character is saved first. They can pick it (or another) again straight away.', 'Send them')) await act('charselect', { target });
      },
    }) : null,
  ]]);

  if (can('admin.school')) {
    groups.push(['Hogwarts', [
      btn(student ? `Year ${c.year ?? '?'}` : 'Year', {
        icon: 'mortarboard', title: 'Change their school year', onClick: async () => {
          const v = await ask(`School year for ${name}`, [
            { name: 'year', label: student ? 'Year' : 'Last year reached', type: 'chips', value: String(c.year ?? 1), options: [1, 2, 3, 4, 5, 6, 7].map((y) => ({ value: String(y), label: String(y) })) },
          ], { confirm: 'Set year', text: student ? 'Their classes follow the new year. The class count towards the next year starts again.' : 'They have left Hogwarts, so this only changes their record.' });
          if (v) await act('year', { target, year: Number(v.year) });
        },
      }),
      btn('House', {
        icon: 'sorting', onClick: async () => {
          const v = await ask(`House for ${name}`, [
            { name: 'house', label: 'House', type: 'chips', value: c.house, options: [...HOUSES.map((h) => ({ value: h, label: h })), { value: 'Unaffiliated', label: 'Unsorted' }] },
          ], { confirm: 'Set house', text: 'Points they earned stay with their old house.' });
          if (v) await act('house', { target, house: v.house });
        },
      }),
      btn(student ? 'Graduate' : 'Back to Hogwarts', {
        icon: student ? 'seal' : 'tower', onClick: async () => {
          const text = student
            ? 'They leave Hogwarts now, whatever their N.E.W.T.s say. Their classes and school roles end.'
            : `They become a student again, in year ${Math.min(7, Math.max(1, c.year ?? 1))}. Their job and money stay as they are.`;
          if (await confirmIt(student ? `Graduate ${name}?` : `Send ${name} back to Hogwarts?`, text, student ? 'Graduate them' : 'Send them back')) await act('stage', { target, stage: student ? 'graduate' : 'student' });
        },
      }),
      btn('Exams', {
        icon: 'document', title: 'Set or clear an O.W.L. or N.E.W.T. result', onClick: async () => {
          const v = await ask(`Exam results for ${name}`, [
            { name: 'kind', label: 'Exam', type: 'chips', options: [{ value: 'owl', label: 'O.W.L.' }, { value: 'newt', label: 'N.E.W.T.' }] },
            { name: 'subject', label: 'Subject', type: 'select', options: ctx.subjects.map((x) => ({ value: x.id, label: x.label })) },
            { name: 'grade', label: 'Grade', type: 'chips', options: [...GRADES.map((g) => ({ value: g, label: g })), { value: 'none', label: 'Clear' }] },
          ], { confirm: 'Save result', text: [c.school.owls, c.school.newts].some((r) => Object.keys(r).length) ? `Now: ${[exams(ctx, c.school.owls) && `O.W.L.s ${exams(ctx, c.school.owls)}`, exams(ctx, c.school.newts) && `N.E.W.T.s ${exams(ctx, c.school.newts)}`].filter(Boolean).join('. ')}` : 'No results yet.' });
          if (v) await act('exam', { target, kind: v.kind, subject: v.subject, grade: v.grade });
        },
      }),
      ctx.features.school && student ? btn('House points', {
        icon: 'goblet', onClick: async () => {
          const v = await ask(`House points for ${name} (${c.house})`, [
            { name: 'op', label: 'Do', type: 'chips', options: [{ value: 'give', label: 'Award' }, { value: 'take', label: 'Take' }] },
            { name: 'points', label: 'Points', type: 'number', value: '10', required: true },
            { name: 'reason', label: 'Reason (they see it)', placeholder: 'Helping a first year find the Great Hall' },
          ], { confirm: 'Do it', text: 'Counts towards the House Cup.' });
          if (v) await act('points', { target, points: Math.abs(Number(v.points)) * (v.op === 'take' ? -1 : 1), reason: v.reason });
        },
      }) : null,
      student ? btn('School role', {
        icon: 'crown', onClick: async () => {
          const v = await ask(`School role for ${name}`, [
            { name: 'op', label: 'Do', type: 'chips', options: [{ value: 'add', label: 'Give' }, { value: 'remove', label: 'Take away' }] },
            { name: 'role', label: 'Role', type: 'chips', free: true, placeholder: 'or type one', options: [...new Set([...ctx.schoolRoles, ...c.school.roles])].map((r) => ({ value: r, label: r.replace(/_/g, ' ') })) },
          ], { confirm: 'Save', text: c.school.roles.length ? `Now: ${c.school.roles.join(', ')}` : 'No school roles yet.' });
          if (v) await act('schoolRole', { target, role: v.role, remove: v.op === 'remove' });
        },
      }) : null,
    ]]);
  }

  const magic: (HTMLElement | null)[] = [];
  if (can('admin.spells') && c.spells) {
    magic.push(btn('Spells', {
      icon: 'wand', onClick: async () => {
        const known = c.spells ?? [];
        const v = await ask(`Spells for ${name}`, [
          { name: 'op', label: 'Do', type: 'chips', options: [{ value: 'learn', label: 'Teach' }, { value: 'forget', label: 'Take away' }] },
          { name: 'spell', label: 'Spell', required: true, placeholder: 'Lumos', suggest: [...new Set([...ctx.spells, ...known])].sort() },
          { name: 'lesson', label: 'When teaching', type: 'chips', value: 'no', options: [{ value: 'no', label: 'Just unlock it' }, { value: 'yes', label: 'Play the lesson' }] },
        ], { confirm: 'Do it', text: known.length ? `Knows ${known.length}: ${known.join(', ')}` : "Doesn't know any spells yet." });
        if (v) await act('spell', { target, spell: v.spell, remove: v.op === 'forget', lesson: v.lesson === 'yes' });
      },
    }));
  }
  if (can('admin.level') && c.level) {
    magic.push(btn(`Level ${c.level.level}`, {
      icon: 'star', title: 'Set their level, or give or take XP', onClick: async () => {
        const v = await ask(`Level for ${name}`, [
          { name: 'mode', label: 'Do', type: 'chips', options: [{ value: 'set', label: 'Set level' }, { value: 'add', label: 'Give XP' }, { value: 'take', label: 'Take XP' }] },
          { name: 'value', label: 'Level or XP', type: 'number', required: true, value: String(c.level!.level) },
        ], { confirm: 'Do it', text: `Level ${c.level!.level} of ${c.level!.maxLevel} (${c.level!.title}), ${c.level!.xp.toLocaleString()} XP. Setting a level skips level-up rewards.` });
        if (v) await act('level', { target, mode: v.mode, value: Number(v.value) });
      },
    }));
  }
  if (magic.length) groups.push(['Magic', magic]);

  if (can('admin.jobs')) {
    const jobOptions = ctx.jobs.flatMap((j) => (j.grades.length ? j.grades : [{ grade: 0, label: '' }]).map((g) => ({ value: `${j.name}:${g.grade}`, label: `${j.label}${g.label && g.label !== j.label ? ` · ${g.label}` : ''}${j.grades.length > 1 ? ` (grade ${g.grade})` : ''}` })));
    const gangOptions = ctx.gangs.flatMap((j) => (j.grades.length ? j.grades : [{ grade: 0, label: '' }]).map((g) => ({ value: `${j.name}:${g.grade}`, label: `${j.label}${g.label && g.label !== j.label ? ` · ${g.label}` : ''}` })));
    const hasJob = !!c.job && c.job.name !== ctx.defaultJob;
    groups.push(['Work', [
      btn('Job', {
        icon: 'case', onClick: async () => {
          const v = await ask(`Job for ${name}`, [
            { name: 'job', label: 'Job and grade', type: 'select', value: c.job ? `${c.job.name}:${c.job.grade}` : undefined, options: jobOptions },
          ], { confirm: 'Set job', text: `Now: ${c.job ? ranked(c.job) : 'none'}. Staff can give any job, whatever its requirements.` });
          if (v) { const [job, grade] = v.job!.split(':'); await act('job', { target, job, grade: Number(grade) }); }
        },
      }),
      hasJob ? btn('Remove job', {
        icon: 'close', onClick: async () => {
          if (await confirmIt(`Take ${name}'s job away?`, `They stop being ${ranked(c.job!)} and go back to the default job.`, 'Remove job')) await act('job', { target, remove: true });
        },
      }) : null,
      hasJob ? btn(c.job!.onDuty ? 'Off duty' : 'On duty', { icon: 'clock', onClick: () => void act('duty', { target, on: !c.job!.onDuty }) }) : null,
      gangOptions.length > 1 ? btn('Group', {
        icon: 'users', title: 'Their gang or group', onClick: async () => {
          const v = await ask(`Group for ${name}`, [
            { name: 'gang', label: 'Group and rank', type: 'select', value: c.gang ? `${c.gang.name}:${c.gang.grade}` : undefined, options: gangOptions },
          ], { confirm: 'Set group' });
          if (v) { const [gang, grade] = v.gang!.split(':'); await act('gang', gang === ctx.defaultGang ? { target, remove: true } : { target, gang, grade: Number(grade) }); }
        },
      }) : null,
    ]]);
  }

  groups.push(['Money & items', [
    can('admin.money') ? btn('Money', {
      icon: 'coins', onClick: async () => {
        const v = await ask(`Money for ${name}`, [
          { name: 'op', label: 'Do', type: 'chips', options: [{ value: 'give', label: 'Give' }, { value: 'take', label: 'Take' }, { value: 'set', label: 'Set to' }] },
          { name: 'account', label: 'Account', type: 'chips', options: Object.keys(c.money).map((k) => ({ value: k, label: k === 'gringotts' ? 'Gringotts' : k[0]!.toUpperCase() + k.slice(1) })) },
          { name: 'amount', label: 'Amount', required: true, placeholder: '5g 3s 2k' },
        ], { confirm: 'Do it', text: `Now: ${Object.entries(c.money).map(([k, m]) => `${k} ${m}`).join(' · ')}` });
        if (v) await act('money', { target, account: v.account, amount: v.amount, op: v.op });
      },
    }) : null,
    can('admin.items') ? btn('Item', {
      icon: 'box', onClick: async () => {
        const v = await ask(`Items for ${name}`, [
          { name: 'op', label: 'Do', type: 'chips', options: [{ value: 'give', label: 'Give' }, { value: 'take', label: 'Take' }] },
          { name: 'item', label: 'Item', type: 'select', options: ctx.items.map((i) => ({ value: i.name, label: `${i.label} (${i.name})` })) },
          { name: 'count', label: 'How many', type: 'number', value: '1' },
        ], { confirm: 'Do it' });
        if (v) await act('item', { target, item: v.item, count: Number(v.count) || 1, take: v.op === 'take' });
      },
    }) : null,
  ]]);
  return groups;
}

function copyable(text: string, copy: (t: string) => void): HTMLElement {
  const b = el('button', { type: 'button', class: 'sbx-copy', title: 'Copy' }, el('span', {}, text), icon('copy'));
  b.addEventListener('click', () => { copy(text); toast('Copied.'); });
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
  const more = btn('Load more', { kind: 'quiet', onClick: () => { offset = rows.length; void load(true); } });
  const search = el('input', { type: 'search', class: 'sbx-search', placeholder: 'Search names, reasons, ids, staff…' }) as HTMLInputElement;
  const chips = el('div', { class: 'sbx-chips' });
  const chip = (value: string, labelText: string) => {
    const c = el('button', { type: 'button', class: `sbx-chip${value === kind && !active ? ' on' : ''}` }, labelText);
    c.addEventListener('click', () => { kind = value === 'active' ? 'ban' : value; active = value === 'active'; offset = 0; paintChips(); void load(); });
    c.dataset.v = value;
    return c;
  };
  const paintChips = () => chips.querySelectorAll<HTMLElement>('.sbx-chip').forEach((c) => c.classList.toggle('on', active ? c.dataset.v === 'active' : c.dataset.v === kind));
  chips.append(chip('all', 'All'), chip('active', 'Bans in force'), chip('ban', 'Bans'), chip('warn', 'Warns'), chip('kick', 'Kicks'), chip('note', 'Notes'), chip('edit', 'Edits'));
  let timer = 0;
  search.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => { offset = 0; void load(); }, 300); });

  async function load(append = false) {
    const r = await ctx.backend.history({ kind, search: search.value.trim(), active, offset }).catch(() => ({ rows: [], total: 0 }));
    rows = append ? [...rows, ...r.rows] : r.rows;
    total = r.total;
    list.replaceChildren(...(rows.length ? rows.map((a) => historyItem(ctx, a, () => void load(), true)) : [el('div', { class: 'sbx-empty' }, 'Nothing here.')]));
    more.hidden = rows.length >= total;
  }

  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, 'History')), search, chips, list, more);
  return { root, load: () => { offset = 0; void load(); } };
}

/* =====================================================================================
 * Reports
 * ===================================================================================== */

export function reportsScreen(ctx: Context, onOpen: (q: { source?: number; accountId?: string }) => void) {
  let all = false;
  const list = el('div', { class: 'sbx-list' });
  const toggle = el('label', { class: 'sbx-toggle' }, el('input', { type: 'checkbox' }), el('span', {}, 'Show closed'));
  (toggle.firstChild as HTMLInputElement).addEventListener('change', (e) => { all = (e.target as HTMLInputElement).checked; void load(); });

  const item = (r: ReportRecord) => el('div', { class: `sbx-report ${r.status}` },
    el('div', { class: 'sbx-report-top' }, el('code', {}, r.ref), el('i', { class: `tag ${r.status} sb-stamp ${STAMP[r.status] ?? 'dim'}` }, r.status === 'claimed' ? `taken by ${r.handlerName}` : r.status), el('span', { class: 'sbx-dim' }, ago(r.createdAt))),
    el('div', { class: 'sbx-report-who' },
      linkTo(r.reporterName, () => onOpen({ accountId: r.reporterId })),
      r.targetName ? el('span', { class: 'sbx-dim' }, ' about ') : null,
      r.targetName ? linkTo(r.targetName, () => (r.targetId ? onOpen({ accountId: r.targetId }) : undefined)) : null),
    el('p', {}, r.message),
    r.note ? el('div', { class: 'sbx-report-note' }, icon('note'), r.note) : null,
    el('div', { class: 'sbx-btns' },
      r.status === 'open' ? btn('Take it', { icon: 'flag', onClick: async () => { if (told(await ctx.backend.act('report', { ref: r.ref, status: 'claimed' }))) void load(); } }) : null,
      r.status !== 'closed' ? btn('Close', { icon: 'check', kind: 'gold', onClick: async () => {
        const v = await ask(`Close ${r.ref}`, [{ name: 'note', label: 'What you did (the player sees this)', type: 'textarea', placeholder: 'Spoke to them, warned them…' }], { confirm: 'Close report' });
        if (v && told(await ctx.backend.act('report', { ref: r.ref, status: 'closed', note: v.note }))) void load();
      } }) : btn('Reopen', { icon: 'undo', kind: 'quiet', onClick: async () => { if (told(await ctx.backend.act('report', { ref: r.ref, status: 'open' }))) void load(); } })));

  async function load() {
    const rows = await ctx.backend.reports(all).catch(() => []);
    list.replaceChildren(...(rows.length ? rows.map(item) : [el('div', { class: 'sbx-empty' }, all ? 'No reports yet.' : 'No open reports. All quiet.')]));
  }
  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Reports'), toggle),
    el('p', { class: 'sbx-hint' }, 'Players send these with /report. Take one so other staff know you have it.'), list);
  return { root, load: () => void load() };
}

const linkTo = (text: string, go: () => void) => { const a = el('button', { type: 'button', class: 'sbx-link' }, text); a.addEventListener('click', go); return a; };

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
    const t = el('textarea', { rows: '2', maxlength: '400', placeholder: 'Everyone sees this on screen and in chat.' }) as HTMLTextAreaElement;
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('megaphone'), 'Announce'), t,
      el('div', { class: 'sbx-btns' }, btn('Announce', { kind: 'gold', icon: 'megaphone', onClick: async () => { if (t.value.trim() && told(await ctx.backend.act('announce', { text: t.value }))) t.value = ''; } }))));
  }
  if (can('admin.server')) {
    const mins = [1, 5, 15, 30, 60];
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('power'), 'Restart'), restartInfo,
      el('div', { class: 'sbx-btns' }, ...mins.map((m) => btn(`${m} min`, { onClick: async () => {
        const v = await ask(`Restart in ${m} minute${m === 1 ? '' : 's'}?`, [{ name: 'reason', label: 'Reason (for the log)', placeholder: 'Update, config change…' }], { confirm: 'Schedule it' });
        if (v && told(await ctx.backend.act('restart', { minutes: m, reason: v.reason }))) refresh();
      } })), btn('Cancel', { kind: 'quiet', icon: 'undo', onClick: async () => { if (told(await ctx.backend.act('cancelRestart', {}))) refresh(); } })),
      el('p', { class: 'sbx-hint' }, 'Players get warned on screen as it gets close. At zero everyone is saved and the server restarts.'),
      el('div', { class: 'sbx-btns' }, btn('Kick everyone', { kind: 'danger', icon: 'boot', onClick: async () => {
        const v = await ask('Kick everyone?', [{ name: 'reason', label: 'Reason', required: true, value: 'Server maintenance' }], { confirm: 'Kick everyone', danger: true });
        if (v) told(await ctx.backend.act('kickall', { reason: v.reason }));
      } }))));
  }
  if (can('admin.world')) {
    const hour = el('input', { type: 'number', min: '0', max: '23', placeholder: 'hh' }) as HTMLInputElement;
    const minute = el('input', { type: 'number', min: '0', max: '59', placeholder: 'mm' }) as HTMLInputElement;
    const weather = el('input', { type: 'text', placeholder: 'Weather name', list: 'sbx-weather' }) as HTMLInputElement;
    const dl = el('datalist', { id: 'sbx-weather' }, ...ctx.weather.map((w) => el('option', { value: w })));
    const presets: [string, number][] = [['Dawn', 6], ['Noon', 12], ['Dusk', 19], ['Night', 23]];
    blocks.push(el('div', { class: 'sbx-block' }, el('h3', {}, icon('sun'), 'World'), clockInfo,
      el('div', { class: 'sbx-inline' }, hour, el('span', {}, ':'), minute, btn('Set time', { onClick: async () => { if (told(await ctx.backend.act('time', { hour: Number(hour.value), minute: Number(minute.value || 0) }))) refresh(); } })),
      el('div', { class: 'sbx-btns' }, ...presets.map(([n, h]) => btn(n, { kind: 'quiet', onClick: async () => { if (told(await ctx.backend.act('time', { hour: h, minute: 0 }))) refresh(); } }))),
      el('div', { class: 'sbx-inline' }, weather, dl, btn('Set weather', { onClick: async () => { if (weather.value.trim() && told(await ctx.backend.act('weather', { weather: weather.value }))) refresh(); } })),
      el('p', { class: 'sbx-hint' }, 'If sb-school runs the school day, its clock takes the time back at its next tick.')));
  }
  if (!blocks.length) blocks.push(el('div', { class: 'sbx-empty' }, 'Nothing here for your role.'));

  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Server')), ...blocks);
  return {
    root,
    set(s: ServerState) {
      restartInfo.textContent = s.restart ? `Restart in ${Math.ceil(s.restart.in / 60)} min (${s.restart.reason}).` : 'No restart scheduled.';
      restartInfo.classList.toggle('warn', !!s.restart);
      clockInfo.textContent = s.clock ? `Game time ${String(s.clock.hour).padStart(2, '0')}:${String(s.clock.minute).padStart(2, '0')}${s.clock.weather ? ` · weather ${s.clock.weather}` : ''}` : '';
    },
  };
}

/* =====================================================================================
 * Activity
 * ===================================================================================== */

export function activityLine(a: Activity): HTMLElement {
  return el('div', { class: 'sbx-act' },
    el('span', { class: `via ${a.via}`, title: a.via }, a.via === 'web' ? 'web' : a.via === 'console' ? 'con' : 'game'),
    el('span', { class: 'sbx-act-text' }, el('b', {}, a.by), ` ${a.action}`, a.target ? el('b', {}, ` ${a.target}`) : null, a.detail ? el('span', { class: 'sbx-dim' }, ` · ${a.detail}`) : null),
    el('span', { class: 'sbx-dim' }, ago(a.at)));
}

export function activityScreen(ctx: Context) {
  const list = el('div', { class: 'sbx-list' });
  const root = el('section', { class: 'sbx-screen' }, el('div', { class: 'sbx-row-head' }, el('h2', {}, 'Staff activity'), el('small', { class: 'sbx-dim' }, 'since the last restart')), list);
  return {
    root,
    async load() {
      const rows = await ctx.backend.activity().catch(() => []);
      list.replaceChildren(...(rows.length ? rows.map(activityLine) : [el('div', { class: 'sbx-empty' }, 'Quiet so far.')]));
    },
    prepend(a: Activity) { list.querySelector('.sbx-empty')?.remove(); list.prepend(activityLine(a)); while (list.children.length > 200) list.lastElementChild!.remove(); },
  };
}
