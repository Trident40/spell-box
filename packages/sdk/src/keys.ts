/** Controls rejects these even when Key.bind accepts them. Keep legacy servers bootable. */
export function controlKey(setting: string, key: string, fallback: string): string {
  if (!/^(?:esc(?:ape)?|f(?:9|1[2-9]|2[0-4])|wheel(?:up|down)?)$/i.test(key.trim())) return key;
  console.warn('[' + setting + '] Controls cannot bind "' + key + '". Using ' + (fallback || 'unbound') + ' instead.');
  return fallback;
}

declare const Keybinds: { getKey(id: string): string | null };

/** Read in the owning resource. A null result means the player cleared both bindings. */
export function liveKey(id: string, fallback: string | null): string | null {
  try { return Keybinds.getKey(id); } catch { return fallback; }
}

