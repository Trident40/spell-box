import { catchErrors, createManagedView, getSpellBoxClient } from '@spellbox/sdk';

catchErrors('sb-mirrors');
const core = getSpellBoxClient();
let active = false;
let session = 0;
let pending = false;
let changed = false;
const view = createManagedView(core, {
  resource: 'sb-mirrors', name: 'mirrors', url: 'fw://resources/sb-mirrors/dist/ui/index.html',
  zIndex: 17, onRevoked: close, onReset: close,
});
function close() {
  if (!active) return;
  active = pending = changed = false;
  session++;
  view.give();
  view.emit('mirrorClosed');
  void core.callbacks.trigger('sb-mirrors:close').catch(() => {});
}
async function request(input: unknown) {
  if (!active || pending) return;
  pending = true;
  const token = session;
  let result: { ok: boolean; reason?: string; close?: boolean };
  try { result = await core.callbacks.trigger('sb-mirrors:act', input); }
  catch { result = { ok: false }; }
  if (!active || session !== token) return;
  pending = false;
  if (result?.close) {
    close();
    return;
  }
  view.emit('mirrorReply', result ?? { ok: false });
  if (changed && !pending) { changed = false; view.emit('mirrorChanged'); }
}
function show() {
  if (active) { view.emit('mirrorChanged'); return; }
  if (view.id < 0) return;
  active = true;
  view.take('screen', 'mirrors');
  view.emit('mirrorOpen');
  void request({ op: 'open' });
}
function toggle() { if (active) close(); else show(); }
view.on('mirrorRequest', request);
view.on('mirrorLeave', close);
core.on('characters', close);
core.on('mirrors:open', show);
core.on('mirrors:close', close);
core.on('mirrors:changed', () => {
  if (!active) return;
  if (pending) changed = true;
  else view.emit('mirrorChanged');
});
let direct = '';
let bound = false;
function bind(key: string, label: string) {
  if (direct) { Key.unbind(direct, 'down', toggle); direct = ''; }
  bound = !!key;
  if (!bound) return;
  try { Keybinds.define('mirrors', { label, category: 'Spell-Box', key }); }
  catch {
    if (typeof Key !== 'undefined') { Key.bind(key, 'down', toggle); direct = key; }
  }
}
core.on('mirrors:key', ({ key, label }: { key: string; label: string }) => bind(key, label));
Events.on('keybindPressed', id => { if (bound && id === 'mirrors') toggle(); });
Exports.register('spellboxKeys', () => ({ mirrors: bound ? direct || Keybinds.getKey('mirrors') : null }));
Events.on('resourceStop', name => {
  if (name !== 'sb-mirrors') return;
  if (direct) Key.unbind(direct, 'down', toggle);
  close();
  view.destroy();
});
