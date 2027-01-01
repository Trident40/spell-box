import { liveKey } from '@spellbox/sdk';
import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';

catchErrors('sb-owlpost');
const core = getSpellBoxClient();
let active = false;
let session = 0;
let refresh = 0;
const view = createManagedView(core, {
  resource: 'sb-owlpost', name: 'owlpost', url: 'fw://resources/sb-owlpost/dist/ui/index.html', zIndex: 16,
  onRevoked: () => hide(),
  onReset: () => { active = false; session++; },
});

function hide() {
  active = false;
  session++;
  view.emit('owlClose');
  view.give();
}
async function load() {
  const token = ++refresh;
  const current = session;
  try {
    const data = await core.callbacks.trigger('sb-owlpost:open', {});
    if (active && current === session && token === refresh) view.emit('owlLetters', data);
  } catch {
    if (active && current === session && token === refresh) view.emit('owlAnswer', { ok: false });
  }
}
function show() {
  if (active || view.id < 0) return;
  active = true;
  view.emit('owlOpen');
  view.take('screen', 'owl post');
  void load();
}
function toggle() { if (active) hide(); else if (core.getPlayerData()) show(); }
view.on('owlClose', hide);
view.on('owlRefresh', () => { if (active) void load(); });
for (const action of ['send', 'read', 'delete', 'collect']) {
  view.on('owl-' + action, async (input: Record<string, unknown>) => {
    if (!active) return;
    const current = session;
    try {
      const result = await core.callbacks.trigger<{ ok: boolean }>('sb-owlpost:' + action, input);
      if (!active || current !== session) return;
      view.emit('owlAnswer', { ...result, action });
      if (result.ok) await load();
    } catch {
      if (active && current === session) view.emit('owlAnswer', { action, ok: false });
    }
  });
}
core.on('owlpost:open', show);
core.on('owlpost:changed', () => { if (active) void load(); });
core.on('characters', () => { if (active) hide(); });

/* ---- the key ---- */

// P by default: O belongs to the school planner. The server's config can name another, and a key
// the player picked under Controls always wins.
const DEFAULT_KEY = 'p';
let owlKey = '';
let direct = '';
function defineKey(key: string) {
  if (key === owlKey) return;
  if (typeof Keybinds !== 'undefined') {
    // Defining it again only changes the default.
    try { Keybinds.define('owlpost', { label: 'Owl Post', category: 'Spell-Box', key }); owlKey = key; return; }
    catch { /* Older game builds have only Key.bind. */ }
  }
  if (typeof Key === 'undefined') return;
  try {
    if (direct) Key.unbind(direct, 'down', toggle);
    Key.bind(key, 'down', toggle);
    direct = owlKey = key;
  } catch { /* not a key name this build knows */ }
}
if (typeof Events !== 'undefined') Events.on('keybindPressed', (id: string) => { if (id === 'owlpost') toggle(); });
// As soon as the script loads, so it's under Controls from the start.
defineKey(DEFAULT_KEY);
core.on('owlpost:key', (p: { key?: string }) => {
  if (typeof p?.key === 'string' && p.key) defineKey(p.key.toLowerCase());
});

// Read on each opening of the quick menu, after any changes in Controls.
Exports.register('spellboxKeys', () => ({
  owlpost: direct || liveKey('owlpost', owlKey || null),
}));
