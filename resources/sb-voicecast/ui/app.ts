/* sb-voicecast's page. It draws nothing. It is here because a page is the one place a resource can
   reach the microphone: it keeps the last moment of sound, and when the client script says the
   player is talking it records until they stop, has the speech engine write down what was said
   (speech/worker.js, on this PC) and tells the client which spell that was, if any. */

import { on, send } from '@spellbox/ui-kit';
import { createMatcher, type Matcher } from '../match.js';
import { WORDS } from '../words.js';

interface Setup {
  /** Listen at all. Off: the microphone is let go. */
  on: boolean;
  /** The spells worth hearing right now (names the wand casts by). */
  allowed: string[];
  /** The owner's extra spells and ways of saying them. */
  words: Record<string, string[]>;
  strictness: number;
  /** "Wand listening", in the player's language. */
  label: string;
  /** Draw the plaque around the game's "Recording..." notice. */
  plaque: boolean;
  /** Keep the microphone for as long as voice casting is on, instead of only while they talk. */
  keepOpen: boolean;
}
type Mic = 'off' | 'asking' | 'ok' | 'failed';
type Engine = 'off' | 'loading' | 'ready' | 'failed';

const RATE = 16000;
/** Kept from just before they started talking, so a word isn't missing its first sound. */
const BEFORE = Math.round(RATE * 0.35);
/** Kept after they stop, for the same reason at the other end. */
const AFTER_MS = 250;
/** Longer than this and they're having a conversation, not casting. */
const LONGEST = RATE * 10;
const SHORTEST = Math.round(RATE * 0.25);

let setup: Setup = { on: false, allowed: [], words: {}, strictness: 0.7, label: '', plaque: true, keepOpen: false };
let matcher: Matcher = () => ({ id: null, closest: null, score: 0 });
let mic: Mic = 'off';
let engine: Engine = 'off';
let detail = '';

const status = () => send('vc:status', { mic, engine, detail });
const fail = (what: string, e: unknown) => { detail = `${what}: ${(e as Error)?.name ?? ''} ${(e as Error)?.message ?? e}`.trim().slice(0, 200); };

/* ---------------- the plaque ---------------- */

/*
 * While a page has the microphone the game shows its own "Recording..." notice, top centre. It
 * can't be moved or restyled, so this frames it: it shows through the window in the middle.
 * It's up exactly as long as we hold the microphone, like the notice.
 */
const plaque = document.getElementById('plaque')!;
const plaqueLabel = plaque.querySelector('.label') as HTMLElement;
let holding = false;
const showPlaque = () => plaque.classList.toggle('on', holding && setup.plaque);
// The notice is measured at 1080 lines; follow the screen from there.
const fit = () => document.documentElement.style.setProperty('--s', String(Math.max(0.6, Math.min(3, window.innerHeight / 1080))));
window.addEventListener('resize', fit);
fit();

/* ---------------- the speech engine ---------------- */

interface EngineReply { type: 'ready' | 'failed' | 'text'; n?: number; text?: string; ms?: number; message?: string; error?: string }
let post: ((message: unknown, transfer?: Transferable[]) => void) | null = null;
const waiting = new Map<number, (reply: EngineReply) => void>();
let clipNumber = 0;

function heardFromEngine(reply: EngineReply) {
  if (reply.type === 'ready') { engine = 'ready'; detail = ''; status(); return; }
  if (reply.type === 'failed') { engine = 'failed'; fail('speech engine', reply.message); status(); return; }
  if (reply.type === 'text' && typeof reply.n === 'number') { waiting.get(reply.n)?.(reply); waiting.delete(reply.n); }
}

const base = () => new URL('speech/', location.href).href;

/** Same engine on the page's own thread, for a game that won't start a worker from a resource. */
function startInPage() {
  const script = document.createElement('script');
  script.src = 'speech/worker.js';
  script.onload = () => {
    const inPage = (window as unknown as { SbSpeechEngine?: { post(m: unknown, reply: (r: EngineReply) => void): void } }).SbSpeechEngine;
    if (!inPage) { engine = 'failed'; detail = 'speech engine: did not load'; status(); return; }
    post = (message) => inPage.post(message, heardFromEngine);
    post({ type: 'load', base: base() });
  };
  script.onerror = () => { engine = 'failed'; detail = 'speech engine: speech/worker.js is missing'; status(); };
  document.head.append(script);
}

function startEngine() {
  if (engine !== 'off') return;
  engine = 'loading';
  status();
  try {
    const worker = new Worker('speech/worker.js');
    let answered = false;
    worker.onmessage = (e) => { answered = true; heardFromEngine(e.data as EngineReply); };
    worker.onerror = (e) => {
      if (answered) return;
      // It never got going: no workers here. Try again without one.
      worker.terminate();
      post = null;
      fail('worker', e);
      startInPage();
    };
    post = (message, transfer) => worker.postMessage(message, transfer ?? []);
    post({ type: 'load', base: base() });
  } catch {
    startInPage();
  }
}

/* ---------------- the microphone ---------------- */

let stream: MediaStream | null = null;
let audio: AudioContext | null = null;
let tap: ScriptProcessorNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;

/** The last BEFORE samples, always, as a ring. */
const ring = new Float32Array(BEFORE);
let ringAt = 0;
let ringFull = false;

/** The clip being recorded, or null. */
let clip: Float32Array[] | null = null;
let clipLength = 0;
let tooLong = false;
let stopTimer: ReturnType<typeof setTimeout> | null = null;

/** Bring the sound card's rate (usually 48000) down to the 16000 the model wants. */
function makeDownsampler(from: number) {
  const step = from / RATE;
  let position = 0;
  let sum = 0;
  let count = 0;
  return (input: Float32Array): Float32Array => {
    const out = new Float32Array(Math.ceil(input.length / step) + 1);
    let n = 0;
    for (let i = 0; i < input.length; i++) {
      sum += input[i]!;
      count++;
      position++;
      if (position >= step) {
        out[n++] = sum / count;
        sum = 0;
        count = 0;
        position -= step;
      }
    }
    return out.subarray(0, n);
  };
}

function take(samples: Float32Array) {
  if (clip) {
    if (clipLength + samples.length > LONGEST) tooLong = true;
    else { clip.push(samples.slice()); clipLength += samples.length; }
  }
  for (let i = 0; i < samples.length; i++) {
    ring[ringAt++] = samples[i]!;
    if (ringAt === BEFORE) { ringAt = 0; ringFull = true; }
  }
}

/** The sound card side: made once, kept. It holds no microphone by itself. */
function ensureAudio(): AudioContext {
  if (audio) return audio;
  audio = new AudioContext();
  const down = makeDownsampler(audio.sampleRate);
  tap = audio.createScriptProcessor(4096, 1, 1);
  tap.onaudioprocess = (e) => { if (source) take(down(e.inputBuffer.getChannelData(0))); };
  // It has to lead somewhere to run, so it leads to a silent end.
  const silent = audio.createGain();
  silent.gain.value = 0;
  tap.connect(silent);
  silent.connect(audio.destination);
  return audio;
}

/** An ask is with the game and hasn't come back yet. */
let asking = false;
/** They want the microphone right now (talking, or it's kept open). */
let wantMic = false;

async function openMic() {
  wantMic = true;
  if (stream || asking) return;
  asking = true;
  const started = Date.now();
  mic = 'asking';
  status();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this game client has no microphone access for pages');
    const got = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    asking = false;
    // Let go, or switched off, while the game was still asking.
    if (!wantMic || !setup.on) {
      for (const track of got.getTracks()) track.stop();
      mic = setup.on ? 'ok' : 'off';
      status();
      return;
    }
    stream = got;
    const ctx = ensureAudio();
    source = ctx.createMediaStreamSource(got);
    source.connect(tap!);
    if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    mic = 'ok';
    detail = '';
    holding = true;
    showPlaque();
    send('vc:mic', { ms: Date.now() - started });
  } catch (e) {
    asking = false;
    releaseMic();
    mic = 'failed';
    fail('microphone', e);
  }
  status();
}

/** Give the microphone back. The game's "recording" notice goes with it. */
function releaseMic() {
  wantMic = false;
  holding = false;
  showPlaque();
  try { source?.disconnect(); } catch { /* already gone */ }
  source = null;
  for (const track of stream?.getTracks() ?? []) { try { track.stop(); } catch { /* already gone */ } }
  stream = null;
  ringAt = 0;
  ringFull = false;
}

function closeMic() {
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
  clip = null;
  releaseMic();
  if (mic !== 'failed') mic = 'off';
}

/* ---------------- talking ---------------- */

function begin() {
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; if (clip) return; }
  if (!setup.on || mic === 'failed' || mic === 'off') return;
  // Not kept open: take the microphone now, for as long as they talk. What's said before it
  // answers is lost, which is why the first ask is made early (see vc:setup).
  if (!setup.keepOpen) void openMic();
  const before = !stream ? new Float32Array(0) : ringFull ? new Float32Array([...ring.subarray(ringAt), ...ring.subarray(0, ringAt)]) : ring.slice(0, ringAt);
  clip = [before];
  clipLength = before.length;
  tooLong = false;
}

function end() {
  if (!clip || stopTimer) return;
  stopTimer = setTimeout(finish, AFTER_MS);
}

function finish() {
  stopTimer = null;
  const parts = clip;
  clip = null;
  if (!setup.keepOpen) releaseMic();
  if (!parts || tooLong || clipLength < SHORTEST) {
    if (tooLong) send('vc:missed', { text: '', why: 'long' });
    return;
  }
  if (engine !== 'ready' || !post) { send('vc:missed', { text: '', why: 'engine' }); return; }

  // Quiet at both ends, and brought up to a level the model is used to.
  const pad = Math.round(RATE * 0.3);
  const samples = new Float32Array(clipLength + pad * 2);
  let at = pad;
  let peak = 0;
  for (const part of parts) {
    samples.set(part, at);
    at += part.length;
    for (let i = 0; i < part.length; i++) { const v = Math.abs(part[i]!); if (v > peak) peak = v; }
  }
  if (peak < 0.003) { send('vc:missed', { text: '', why: 'silent' }); return; }
  const gain = Math.min(20, 0.8 / peak);
  if (gain > 1.05) for (let i = pad; i < pad + clipLength; i++) samples[i]! *= gain;

  const n = ++clipNumber;
  waiting.set(n, (reply) => {
    const text = (reply.text ?? '').trim();
    if (!text) { send('vc:missed', { text: '', why: reply.error ? 'engine' : 'nothing', ms: reply.ms }); return; }
    const match = matcher(text);
    if (match.id) send('vc:heard', { id: match.id, text, score: match.score, ms: reply.ms });
    else send('vc:missed', { text, closest: match.closest, score: match.score, ms: reply.ms });
  });
  post({ type: 'clip', n, samples }, [samples.buffer]);
}

/* ---------------- the client script's word ---------------- */

on('vc:setup', (next: Partial<Setup> | null) => {
  if (!next || typeof next !== 'object') return;
  setup = {
    on: next.on === true,
    allowed: Array.isArray(next.allowed) ? next.allowed.filter((s) => typeof s === 'string') : [],
    words: next.words && typeof next.words === 'object' ? next.words : {},
    strictness: typeof next.strictness === 'number' ? next.strictness : 0.7,
    label: typeof next.label === 'string' ? next.label : '',
    plaque: next.plaque !== false,
    keepOpen: next.keepOpen === true,
  };
  if (setup.label) plaqueLabel.textContent = setup.label;
  showPlaque();
  const forms: Record<string, string[]> = {};
  for (const id of setup.allowed) {
    const list = [...(WORDS[id] ?? []), ...(Array.isArray(setup.words[id]) ? setup.words[id]! : [])].filter((f) => typeof f === 'string');
    if (list.length) forms[id] = list;
  }
  matcher = createMatcher(forms, setup.strictness);
  if (setup.on) {
    startEngine();
    if (setup.keepOpen) void openMic();
    else if (mic === 'off' || mic === 'failed') {
      // The first ask of a session can take many seconds (the game finds the device and says yes).
      // Pay that now, then let go: after it, taking the microphone when they talk is quick.
      void openMic().then(() => { if (!clip && !stopTimer && !setup.keepOpen) releaseMic(); });
    } else if (!clip && !stopTimer) releaseMic();
  } else {
    closeMic();
    status();
  }
});

on('vc:talk', (e: { on?: boolean } | null) => { if (e?.on) begin(); else end(); });

send('ready');
status();
