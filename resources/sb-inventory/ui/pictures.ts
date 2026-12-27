/*
 * Finding an item's picture without leaning on the network more than once.
 *
 * Every item comes with a list of places its picture might be (the server's own images folder, the
 * item's own image, up to a dozen spellings on the icon CDN for clothing). They're tried in order
 * and the first that loads wins. What was found, or that nothing was, is remembered across visits,
 * so a satchel opened for the second time asks for exactly the pictures it shows and nothing else.
 *
 * When the CDN is down or slow, the screen must not hang on it or hammer it: each try gives up
 * after a few seconds, only a handful run at once, and after a run of failures with no success the
 * host is left alone for a while. Items simply show our own drawings meanwhile.
 */

const STORE = 'sb-inventory:pictures:v1';
/** A found picture is trusted this long; "nothing found" for less, since icon sets grow. */
const FOUND_FOR = 30 * 24 * 3600_000;
const MISSING_FOR = 6 * 3600_000;
const TIMEOUT = 6000;
const AT_ONCE = 6;
/** This many failures in a row from one host, with nothing loading in between, and it gets a rest. */
const TRIP_AFTER = 8;
const REST_FOR = 5 * 60_000;
const MAX_KEPT = 1500;

type Kept = [src: string | null, at: number];
let kept: Record<string, Kept> = {};
try { kept = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, Kept>; } catch { kept = {}; }
if (!kept || typeof kept !== 'object' || Array.isArray(kept)) kept = {};

let saveTimer = 0;
const save = () => {
  if (saveTimer) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    try {
      const entries = Object.entries(kept);
      // Oldest out first when it grows past what any server's item list needs.
      if (entries.length > MAX_KEPT) kept = Object.fromEntries(entries.sort((a, b) => b[1][1] - a[1][1]).slice(0, MAX_KEPT));
      localStorage.setItem(STORE, JSON.stringify(kept));
    } catch { /* no storage here: remembered for this visit only */ }
  }, 800);
};

/** The same item can have different lists (clothing differs by house and by witch or wizard). */
const keyOf = (name: string, list: string[]) => {
  let h = 0;
  for (const u of list) for (let i = 0; i < u.length; i++) h = (h * 31 + u.charCodeAt(i)) | 0;
  return `${name}#${(h >>> 0).toString(36)}`;
};
const hostOf = (src: string) => /^https?:\/\/([^/]+)/i.exec(src)?.[1] ?? '';

const hosts = new Map<string, { fails: number; restUntil: number }>();
const resting = (host: string) => !!host && (hosts.get(host)?.restUntil ?? 0) > Date.now();
function noteResult(host: string, ok: boolean) {
  if (!host) return; // our own files: a missing one says nothing about anything else
  const h = hosts.get(host) ?? { fails: 0, restUntil: 0 };
  if (ok) h.fails = 0;
  else if (++h.fails >= TRIP_AFTER) { h.restUntil = Date.now() + REST_FOR; h.fails = 0; }
  hosts.set(host, h);
}

/**
 * What we already know: the picture's address, null when there's none to be had (for now), or
 * undefined when it hasn't been looked for.
 */
export function knownPicture(name: string, list: string[]): string | null | undefined {
  const hit = kept[keyOf(name, list)];
  if (!hit) return undefined;
  const [src, at] = hit;
  if (Date.now() - at > (src ? FOUND_FOR : MISSING_FOR)) return undefined;
  // Found on a host that's having a rest right now: don't even ask, draw our own.
  if (src && resting(hostOf(src))) return null;
  return src;
}

/** A picture that was remembered turned out not to load any more: forget it and look again next time. */
export function forgetPicture(name: string, list: string[]) {
  delete kept[keyOf(name, list)];
  save();
}

interface Search { name: string; list: string[]; found: ((src: string) => void)[] }
const searching = new Map<string, Search>();
const queue: Search[] = [];
let running = 0;

function tryOne(src: string, done: (ok: boolean) => void) {
  const img = new Image();
  let over = false;
  const end = (ok: boolean) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    img.onload = img.onerror = null;
    if (!ok) img.src = ''; // stop a request that's still hanging
    done(ok);
  };
  const timer = window.setTimeout(() => end(false), TIMEOUT);
  img.decoding = 'async';
  img.onload = () => end(img.naturalWidth > 0);
  img.onerror = () => end(false);
  img.src = src;
}

function run(s: Search) {
  running++;
  const k = keyOf(s.name, s.list);
  let skipped = false;
  const finish = (src: string | null) => {
    running--;
    searching.delete(k);
    // "Nothing" is only worth remembering when every address was really asked.
    if (src || !skipped) { kept[k] = [src, Date.now()]; save(); }
    if (src) for (const f of s.found) { try { f(src); } catch { /* one box gone, the rest still get it */ } }
    const next = queue.shift();
    if (next) run(next);
  };
  const at = (i: number) => {
    const src = s.list[i];
    if (src === undefined) return finish(null);
    const host = hostOf(src);
    if (resting(host)) { skipped = true; return at(i + 1); }
    tryOne(src, (ok) => {
      noteResult(host, ok);
      if (ok) finish(src); else at(i + 1);
    });
  };
  at(0);
}

/**
 * Looks for the first address in `list` that loads and calls `found` with it. One search per item
 * however many slots show it; `found` is never called when nothing loads.
 */
export function loadPicture(name: string, list: string[], found: (src: string) => void): void {
  const k = keyOf(name, list);
  const going = searching.get(k);
  if (going) { going.found.push(found); return; }
  const s: Search = { name, list, found: [found] };
  searching.set(k, s);
  if (running < AT_ONCE) run(s); else queue.push(s);
}
