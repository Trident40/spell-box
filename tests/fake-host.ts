import type { House } from '@spellbox/sdk';
import type { Host, HostPlayer } from '../resources/sb-core/server/host.js';

export interface FakePlayer extends HostPlayer {
  chat: string[];
  events: { name: string; payload: any }[];
  kicked?: string;
  /** What the game shows on them now, and every look sb-core handed the game. */
  look: any;
  looksSet: any[];
  /** The disguise on them (setTransmog), "" for none. */
  transmog: string;
  /** Payloads sb-core pushed to this client under one event name, oldest first. */
  pushed(event: string): any[];
}

/** A stand-in for the ArcaneMP runtime, so the whole framework runs in plain Node. */
export class FakeHost implements Host {
  readonly resourceDir: string;
  readonly hostVersion = 'test';
  readonly players = new Map<number, FakePlayer>();
  readonly exports = new Map<string, unknown>();
  private connected: ((p: HostPlayer) => void)[] = [];
  private disconnected: ((p: HostPlayer) => void)[] = [];
  private client = new Map<string, (p: HostPlayer, payload: unknown) => void>();
  private chatCommand: ((p: HostPlayer, c: string, a: string[]) => void)[] = [];
  private console: ((c: string, a: string[]) => void)[] = [];
  private appearance: ((p: HostPlayer, look: unknown) => void)[] = [];

  constructor(resourceDir: string) { this.resourceDir = resourceDir; }

  onPlayerConnected(h: (p: HostPlayer) => void) { this.connected.push(h); }
  onPlayerDisconnected(h: (p: HostPlayer) => void) { this.disconnected.push(h); }
  onClient(name: string, h: (p: HostPlayer, payload: unknown) => void) { this.client.set(name, h); }
  onChatCommand(h: (p: HostPlayer, c: string, a: string[]) => void) { this.chatCommand.push(h); }
  onConsoleCommand(h: (c: string, a: string[]) => void) { this.console.push(h); }
  onAppearanceChanged(h: (p: HostPlayer, look: unknown) => void) { this.appearance.push(h); }
  getPlayer(id: number) { return this.players.get(id); }
  getPlayers() { return [...this.players.values()]; }
  registerExport(name: string, value: unknown) { this.exports.set(name, value); }
  setInterval() { return () => {}; }

  join(id: number, accountId: string, extra: { hardwareId?: string } = {}): FakePlayer {
    let house: House = 'Unaffiliated';
    const p: FakePlayer = {
      id, accountId, nickname: `nick${id}`, ping: 40 + id, chat: [], events: [], looksSet: [], transmog: '',
      identifiers: () => ({ ip: `10.0.0.${id}`, hardwareId: extra.hardwareId ?? `hw-${accountId}`, discordId: '', discordName: '', steamId: '', epicId: '' }),
      look: { format: 'arcanemp-look', version: 3, gender: 'female', presets: { hairStyle: 'HairFemale001' }, gear: ['GA_Outfit_002', 'GA_Hat_010'] },
      getLook: () => structuredClone(p.look),
      // Like the game: a new look takes any disguise off.
      setLook: (look) => { p.looksSet.push(look); p.look = structuredClone(look); p.transmog = ''; },
      getTransmog: () => p.transmog,
      setTransmog: (id) => { p.transmog = id; },
      get house() { return house; },
      set house(h: House) { house = h; },
      emit(name, payload) { p.events.push({ name, payload }); },
      sendChat(m) { p.chat.push(m); },
      kick(r) { p.kicked = r; },
      pushed: (event) => p.events.filter((e) => e.name === 'spellbox:push' && e.payload.event === event).map((e) => e.payload.payload),
    };
    this.players.set(id, p);
    for (const h of this.connected) h(p);
    return p;
  }

  leave(id: number) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    for (const h of this.disconnected) h(p);
  }

  /** The player changed their look in game, and the game told the server. */
  async changeLook(id: number, look: any) {
    const p = this.players.get(id)!;
    p.look = look;
    for (const h of this.appearance) h(p, look);
    await flush();
  }

  async command(id: number, line: string) {
    const [command, ...args] = line.replace(/^\//, '').split(/\s+/);
    for (const h of this.chatCommand) h(this.players.get(id)!, command!, args);
    await flush();
  }

  async consoleCommand(line: string) {
    const [command, ...args] = line.split(/\s+/);
    for (const h of this.console) h(command!, args);
    await flush();
  }

  async callClient(id: number, name: string, payload: unknown) {
    this.client.get(name)?.(this.players.get(id)!, payload);
    await flush();
  }
}

/** Lets queued promise chains settle. A real MySQL needs actual round trips, so give it real time. */
const SETTLE_MS = process.env.SPELLBOX_TEST_MYSQL ? 15 : 0;
const turns = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => (SETTLE_MS ? setTimeout(r, SETTLE_MS) : setImmediate(r)));
};
export const flush = async () => {
  await turns(20);
  if (SETTLE_MS) return;
  // Some work is put off with a zero-delay timer (sb-school counts a finished class that way), and
  // setImmediate turns alone can all pass before it is due. One timer of our own queues behind it,
  // then a few more turns let whatever it started settle too.
  await new Promise((r) => setTimeout(r, 0));
  await turns(5);
};
