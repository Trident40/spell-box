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
}
type Mic = 'off' | 'asking' | 'ok' | 'failed';
type Engine = 'off' | 'loading' | 'ready' | 'failed';

const RATE = 16000;
/** Kept from just before they started talking, so a word isn't missing its first sound. */
const BEFORE = Math.round(RATE * 0.35);
/** Kept after they stop, for the same reason at the other end. */
const AFTER_MS = 250;
/** Longer than this and they're having a conversation, not casting. */
const LONGEST = RATE * 6;
const SHORTEST = Math.round(RATE * 0.25);

let setup: Setup = { on: false, allowed: [], words: {}, strictness: 0.7 };
let matcher: Matcher = () => ({ id: null, closest: null, score: 0 });
let mic: Mic = 'off';
let engine: Engine = 'off';
let detail = '';

const status = () => send('vc:status', { mic, engine, detail });
const fail = (what: string, e: unknown) => { detail = `${what}: ${(e as Error)?.name ?? ''} ${(e as Error)?.message ?? e}`.trim().slice(0, 200); };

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

async function openMic() {
  if (mic === 'ok' || mic === 'asking') return;
  mic = 'asking';
  status();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this game client has no microphone access for pages');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    // Switched off while the game was still asking.
    if (!setup.on) { closeMic(); return; }
    audio = new AudioContext();
    const down = makeDownsampler(audio.sampleRate);
    const source = audio.createMediaStreamSource(stream);
    tap = audio.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => take(down(e.inputBuffer.getChannelData(0)));
    // It has to lead somewhere to run, so it leads to a silent end.
    const silent = audio.createGain();
    silent.gain.value = 0;
    source.connect(tap);
    tap.connect(silent);
    silent.connect(audio.destination);
    if (audio.state !== 'running') await audio.resume().catch(() => undefined);
    mic = 'ok';
    detail = '';
  } catch (e) {
    closeMic();
    mic = 'failed';
    fail('microphone', e);
  }
  status();
}

function closeMic() {
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
  clip = null;
  try { tap?.disconnect(); } catch { /* already gone */ }
  tap = null;
  for (const track of stream?.getTracks() ?? []) { try { track.stop(); } catch { /* already gone */ } }
  stream = null;
  void audio?.close().catch(() => undefined);
  audio = null;
  ringAt = 0;
  ringFull = false;
  if (mic !== 'failed') mic = 'off';
}

/* ---------------- talking ---------------- */

function begin() {
  if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; if (clip) return; }
  if (!setup.on || mic !== 'ok') return;
  const before = ringFull ? new Float32Array([...ring.subarray(ringAt), ...ring.subarray(0, ringAt)]) : ring.slice(0, ringAt);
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
  if (!parts || tooLong || clipLength < SHORTEST + BEFORE / 2) {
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
  };
  const forms: Record<string, string[]> = {};
  for (const id of setup.allowed) {
    const list = [...(WORDS[id] ?? []), ...(Array.isArray(setup.words[id]) ? setup.words[id]! : [])].filter((f) => typeof f === 'string');
    if (list.length) forms[id] = list;
  }
  matcher = createMatcher(forms, setup.strictness);
  if (setup.on) {
    startEngine();
    void openMic();
  } else {
    closeMic();
    status();
  }
});

on('vc:talk', (e: { on?: boolean } | null) => { if (e?.on) begin(); else end(); });

send('ready');
status();
