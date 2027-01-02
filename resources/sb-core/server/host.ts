/**
 * The only file that touches ArcaneMP globals. Everything else talks to `Host`, so the
 * whole framework runs under a fake host in tests.
 */
import type { House } from '@spellbox/sdk';

export interface HostPlayer {
  readonly id: number;
  /** Proven by the server; the only identifier safe for ownership and bans. */
  readonly accountId: string;
  readonly nickname: string;
  /** Round trip in ms, or -1 when the game doesn't know yet. */
  readonly ping: number;
  house: House;
  /** What the game reports about the connection. Only `accountId` is proven; these are for staff to read and for bans. */
  identifiers(): HostIdentifiers;
  emit(eventName: string, payload: unknown): void;
  sendChat(message: string): void;
  kick(reason: string): void;
  /** The worn look as plain ids (LookJson), or null with no live appearance. */
  getLook(): unknown | null;
  /** Puts a look on the player. The game drops ids it doesn't know. */
  setLook(look: unknown): void;
  /** The game character this player is disguised as, or "" for their own body. */
  getTransmog(): string;
  /** Disguises the player as a game character for everyone ("" takes it off). Lasts for the session. */
  setTransmog(characterId: string): void;
}

export interface HostIdentifiers {
  ip: string;
  hardwareId: string;
  discordId: string;
  discordName: string;
  steamId: string;
  epicId: string;
}

export interface Host {
  readonly resourceDir: string;
  readonly hostVersion: string;
  onPlayerConnected(handler: (player: HostPlayer) => void): void;
  onPlayerDisconnected(handler: (player: HostPlayer) => void): void;
  /** The game accepted a new look for a player (their own creator, gear changes, setLook). */
  onAppearanceChanged(handler: (player: HostPlayer, look: unknown) => void): void;
  onClient(eventName: string, handler: (player: HostPlayer, payload: unknown) => void): void;
  onChatCommand(handler: (player: HostPlayer, command: string, args: string[]) => void): void;
  onConsoleCommand(handler: (command: string, args: string[]) => void): void;
  getPlayer(id: number): HostPlayer | undefined;
  getPlayers(): HostPlayer[];
  registerExport(name: string, value: unknown): void;
  setInterval(handler: () => void, ms: number): () => void;
  /** Another resource finished starting / is stopping. Optional: without them the core only knows what is installed. */
  onResourceStarted?(handler: (resourceName: string) => void): void;
  onResourceStopped?(handler: (resourceName: string) => void): void;
}

function wrap(p: Player): HostPlayer {
  return {
    get id() { return p.id; },
    get accountId() { return p.accountId; },
    get nickname() { return p.nickname; },
    get ping() { try { return p.ping; } catch { return -1; } },
    identifiers() {
      const read = (f: () => string) => { try { return f() || ''; } catch { return ''; } };
      return {
        ip: read(() => p.ip), hardwareId: read(() => p.hardwareId), discordId: read(() => p.discordId),
        discordName: read(() => p.discordName), steamId: read(() => p.steamId), epicId: read(() => p.epicId),
      };
    },
    get house() { return p.house; },
    set house(value: House) { p.house = value; },
    emit(eventName, payload) { p.emit(eventName, JSON.stringify(payload ?? null)); },
    sendChat(message) { p.sendChat(message); },
    kick(reason) { p.kick(reason); },
    getLook() { return p.getLook(); },
    setLook(look) { p.setLook(look as never); },
    getTransmog() { return typeof p.getTransmog === 'function' ? p.getTransmog() || '' : ''; },
    setTransmog(characterId) { p.setTransmog(characterId); },
  };
}

export function createArcaneHost(resourceDir: string): Host {
  return {
    resourceDir,
    hostVersion: ExecutionEnvironment.modVersion,
    onPlayerConnected: (h) => { Events.on('playerConnected', (p) => h(wrap(p))); },
    onPlayerDisconnected: (h) => { Events.on('playerDisconnected', (p) => h(wrap(p))); },
    onAppearanceChanged: (h) => { Events.on('playerAppearanceChanged', (p, look) => { if (look) h(wrap(p), look); }); },
    onClient: (name, h) => { Events.onClient(name, (p, payload) => h(wrap(p), payload)); },
    onChatCommand: (h) => { Events.on('chatCommand', (p, _message, command, args) => h(wrap(p), command, args)); },
    onConsoleCommand: (h) => { Events.on('consoleCommand', (command, args) => h(command, args)); },
    getPlayer: (id) => { const p = PlayerManager.getById(id); return p ? wrap(p) : undefined; },
    getPlayers: () => PlayerManager.getAll().map(wrap),
    registerExport: (name, value) => { Exports.register(name, value); },
    setInterval: (h, ms) => { const t = setInterval(h, ms); return () => clearInterval(t); },
    onResourceStarted: (h) => { Events.on('resourceStart', (name) => h(name)); },
    onResourceStopped: (h) => { Events.on('resourceStop', (name) => h(name)); },
  };
}
