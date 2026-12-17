import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../kernel/log.js';

/**
 * The public "servers running Spell-Box" count. About twice a day sb-core tells the counter it's
 * still here, with three things and nothing else:
 *
 *   id  a random install id made on first boot (data/install-id), not tied to anything
 *   v   the Spell-Box version
 *   p   roughly how many players are on: 0, 1-10, 11-50, 51-100, 101-250 or 250+
 *
 * No server name, address, player names or config. Turn it off with `"counter": { "enabled": false }`
 * in config/core.json. A failed ping is never an error: the counter is nice to have, nothing more.
 */
export const PLAYER_BUCKETS = ['0', '1-10', '11-50', '51-100', '101-250', '250+'] as const;

export function playerBucket(n: number): (typeof PLAYER_BUCKETS)[number] {
  if (n <= 0) return '0';
  if (n <= 10) return '1-10';
  if (n <= 50) return '11-50';
  if (n <= 100) return '51-100';
  if (n <= 250) return '101-250';
  return '250+';
}

export interface CounterOptions {
  enabled: boolean;
  url: string;
  resourceDir: string;
  version: string;
  playerCount: () => number;
  log: Logger;
  now?: () => number;
  fetch?: typeof globalThis.fetch;
  random?: () => number;
}

const FIRST_PING_MS = 2 * 60_000;
const EVERY_MS = 12 * 60 * 60_000;

export class ServerCounter {
  private readonly now: () => number;
  private nextAt: number;
  private sending = false;
  private id: string | null = null;

  constructor(private readonly o: CounterOptions) {
    this.now = o.now ?? Date.now;
    // A couple of minutes after boot, so a server stuck in a crash loop barely shows up.
    this.nextAt = this.now() + FIRST_PING_MS;
  }

  get active(): boolean {
    return this.o.enabled && /^https:\/\//.test(this.o.url) && typeof (this.o.fetch ?? globalThis.fetch) === 'function';
  }

  /** Called every few minutes; sends a ping when one is due. */
  tick(): void {
    if (!this.active || this.sending || this.now() < this.nextAt) return;
    // Spread pings out a little so a batch of servers restarted together don't all line up.
    const jitter = Math.floor((this.o.random ?? Math.random)() * 30 * 60_000);
    this.nextAt = this.now() + EVERY_MS + jitter;
    void this.send();
  }

  installId(): string {
    if (this.id) return this.id;
    const file = path.join(this.o.resourceDir, 'data', 'install-id');
    try {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (/^[a-f0-9]{32}$/.test(saved)) return (this.id = saved);
    } catch { /* first boot */ }
    this.id = crypto.randomBytes(16).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, this.id + '\n');
    } catch (e) {
      this.o.log.debug(`counter: couldn't save data/install-id (${(e as Error).message}), using a new id this run`);
    }
    return this.id;
  }

  payload(): { id: string; v: string; p: string } {
    return { id: this.installId(), v: this.o.version, p: playerBucket(this.o.playerCount()) };
  }

  async send(): Promise<boolean> {
    if (!this.active) return false;
    this.sending = true;
    try {
      const f = this.o.fetch ?? globalThis.fetch;
      const res = await f(this.o.url.replace(/\/+$/, '') + '/ping', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(this.payload()),
        signal: AbortSignal.timeout(10_000),
      });
      this.o.log.debug(`counter: ping answered ${res.status}`);
      return res.ok;
    } catch (e) {
      this.o.log.debug(`counter: ping failed (${(e as Error).message})`);
      return false;
    } finally {
      this.sending = false;
    }
  }
}
