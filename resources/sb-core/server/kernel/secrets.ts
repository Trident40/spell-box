import crypto from 'node:crypto';

/*
 * Passwords and PINs are stored as scrypt hashes with their own random salt, never as text.
 * Format: scrypt$N$r$p$salt$hash (base64). The parameters are stored so they can be raised later
 * without breaking older hashes.
 */

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

const scrypt = (secret: string, salt: Buffer, n: number, r: number, p: number) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(secret.normalize('NFKC'), salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key)));
  });

export async function hashSecret(secret: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(secret, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** A hash nobody can match. Checked against when an account doesn't exist, so a miss takes as long as a hit. */
let decoy: Promise<string> | undefined;

export async function verifySecret(secret: string, stored: string | null | undefined): Promise<boolean> {
  const target = stored ?? await (decoy ??= hashSecret(crypto.randomBytes(24).toString('hex')));
  const parts = target.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash!, 'base64');
  const key = await scrypt(secret, Buffer.from(salt!, 'base64'), Number(n), Number(r), Number(p));
  return !!stored && key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A readable random id like SB-7KQ2MX (no 0/O or 1/I to mix up when read aloud). */
export function newSpellBoxId(): string {
  let id = 'SB-';
  for (let i = 0; i < 6; i++) id += ID_CHARS[crypto.randomInt(ID_CHARS.length)];
  return id;
}

/** PINs anyone would guess first: one digit repeated, or a straight run up or down (1234, 9876). */
export function isSimplePin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const d = [...pin].map(Number);
  const step = d[1]! - d[0]!;
  return Math.abs(step) === 1 && d.every((x, i) => i === 0 || x - d[i - 1]! === step);
}
