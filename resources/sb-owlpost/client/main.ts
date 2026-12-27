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

let bound = false;
if (typeof Keybinds !== 'undefined') {
  try {
    Keybinds.define('owlpost', { label: 'Owl Post', category: 'Spell-Box', key: 'o' });
    Events.on('keybindPressed', (id: string) => { if (id === 'owlpost') toggle(); });
    bound = true;
  } catch { /* Older game builds have only Key.bind. */ }
}
if (!bound && typeof Key !== 'undefined') Key.bind('o', 'down', toggle);
