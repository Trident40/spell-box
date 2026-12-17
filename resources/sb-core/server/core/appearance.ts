import type { CharacterLook } from '@spellbox/sdk';

/*
 * Looks come from the client, so nothing here trusts them. We keep the body (face, hair, skin,
 * voice) and drop everything that isn't ours to give: worn gear, the hood, wand styles, the house
 * robe and body scale. Those belong to the inventory, the Sorting and staff tools.
 */

const HEX = /^#[0-9a-fA-F]{6}$/;
const CATEGORY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
/** Preset ids, beard pieces and GA_ ids: letters, numbers and underscores, or a colour. */
const ID = /^[A-Za-z0-9_]{1,96}$/;
const BONES = ['Head', 'Hands', 'Feet'] as const;
const MAX_PRESETS = 48;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Cleans a look from a client or the game. Null when there's nothing usable in it. */
export function sanitizeLook(input: unknown): CharacterLook | null {
  let raw: unknown = input;
  if (typeof raw === 'string') {
    if (raw.length > 32_000) return null;
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!isObj(raw) || raw.format !== 'arcanemp-look') return null;
  if (raw.gender !== 'male' && raw.gender !== 'female') return null;
  const version = Number(raw.version);
  if (!Number.isInteger(version) || version < 1 || version > 1000) return null;

  const presets: Record<string, string> = {};
  if (isObj(raw.presets)) {
    for (const [k, v] of Object.entries(raw.presets).slice(0, MAX_PRESETS)) {
      if (!CATEGORY.test(k) || typeof v !== 'string') continue;
      if (ID.test(v) || HEX.test(v)) presets[k] = v;
    }
  }

  const look: CharacterLook = { format: 'arcanemp-look', version, gender: raw.gender, presets };
  if (typeof raw.faceGear === 'string' && (raw.faceGear === '' || /^GA_[A-Za-z0-9_]{1,64}$/.test(raw.faceGear))) look.faceGear = raw.faceGear;
  if (typeof raw.facialHair === 'string' && (raw.facialHair === '' || ID.test(raw.facialHair))) look.facialHair = raw.facialHair;
  const beardColour = raw.facialHairColor;
  if (typeof beardColour === 'string' && (beardColour === '' || beardColour === 'hair' || HEX.test(beardColour))) look.facialHairColor = beardColour;
  if (isObj(raw.boneScales)) {
    const bones: Record<string, number> = {};
    for (const b of BONES) {
      const n = Number(raw.boneScales[b]);
      if (Number.isFinite(n)) bones[b] = Math.round(clamp(n, 0.75, 1.25) * 1000) / 1000;
    }
    if (Object.keys(bones).length) look.boneScales = bones;
  }
  if (isObj(raw.voice)) {
    const tone = Number(raw.voice.tone);
    const pitch = Number(raw.voice.pitch);
    if (Number.isFinite(tone) && Number.isFinite(pitch)) look.voice = { tone: tone >= 0.5 ? 1 : 0, pitch: Math.round(clamp(pitch, -2, 2)) };
  }
  if (raw.pronoun === 'witch' || raw.pronoun === 'wizard') look.pronoun = raw.pronoun;
  // sb-core always writes the character's own name over this; it's kept so a stored look reads back whole.
  if (isObj(raw.name) && typeof raw.name.first === 'string' && typeof raw.name.last === 'string') {
    look.name = { first: raw.name.first.slice(0, 40), last: raw.name.last.slice(0, 40) };
  }
  return look;
}

/** Whether two looks put the same body on screen (the name doesn't count). */
export function sameLook(a: CharacterLook | null, b: CharacterLook | null): boolean {
  if (!a || !b) return a === b;
  const { name: _a, ...x } = a;
  const { name: _b, ...y } = b;
  return canonical(x) === canonical(y);
}

/** JSON with keys sorted at every level, so key order never makes two looks "different". */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/**
 * What to hand the game: the stored body on top of what the player wears right now, so their
 * clothes (which the game takes from their inventory) stay as they are.
 */
export function lookForGame(stored: CharacterLook, current: unknown): Record<string, unknown> {
  const worn = isObj(current) ? current : {};
  const look: Record<string, unknown> = {
    ...worn,
    ...stored,
    gear: Array.isArray(worn.gear) ? worn.gear : [],
    presets: { ...stored.presets },
  };
  // Keys the stored look leaves out would otherwise keep the last character's beard or glasses.
  look.faceGear = stored.faceGear ?? '';
  look.facialHair = stored.facialHair ?? '';
  return look;
}
