import type { ConfigSchema } from '@spellbox/sdk/config';
import { checkModel, type BoardModel } from '../shared/placement.js';

export interface BillboardsConfig {
  /** Most boards on the server. Each player's game draws 256 custom textures at most, across every resource. */
  maxBoards: number;
  /** Let staff put outside web pages (https://...) on boards. The built-in designs and images always work. */
  allowUrls: boolean;
  /** Let staff put their own pictures on boards by link (Imgur and the like). */
  allowImageLinks: boolean;
  /** Players this close (cm) get the board's mesh. 30000 is 300 m. */
  streamRange: number;
  /** Players stop drawing a board's mesh beyond this (cm). 0 never stops. */
  drawDistance: number;
  /**
   * Live pages (the designs and web pages) are only drawn for players this close (cm). Every live
   * page is a little browser running in the background, so keep it modest. Images ignore this.
   */
  webRange: number;
  /** Whether players bump into boards. */
  collision: boolean;
  /** Show the placing staff member the real mesh (with its picture) as well as the outline while they aim. */
  ghostMesh: boolean;
  /** How often House Cup boards check the standings, in seconds. 0 turns it off. */
  houseCupSeconds: number;
  /**
   * Most boards one player's game paints at once, nearest first. The game allows 256 custom
   * textures per player across every resource, so leave some room for the others.
   */
  clientBudget: number;
  /** Most live boards (designs, picture links, web pages) one player's game runs at once, nearest first. */
  maxLivePages: number;
  /** How many of their own changes each staff member can undo. */
  undoSteps: number;
  /** Board models by name. Staff can also add them in game with "Pick from the world"; those live in the database. */
  models: Record<string, BoardModel>;
}

export const DEFAULTS: BillboardsConfig = {
  maxBoards: 200,
  allowUrls: true,
  allowImageLinks: true,
  streamRange: 30000,
  drawDistance: 20000,
  webRange: 3000,
  collision: true,
  ghostMesh: true,
  houseCupSeconds: 60,
  clientBudget: 200,
  maxLivePages: 24,
  undoSteps: 20,
  models: {},
};

export const MODEL_NAME = /^[a-z0-9_-]{1,40}$/;

type Issue = { path: string[]; message: string };

export const billboardsSchema: ConfigSchema<BillboardsConfig> = {
  safeParse(raw) {
    const r = (raw ?? {}) as Partial<BillboardsConfig>;
    const c: BillboardsConfig = { ...DEFAULTS, ...r, models: {} };
    const issues: Issue[] = [];
    const num = (path: string[], v: unknown, min: number, max: number) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) issues.push({ path, message: `should be a number from ${min} to ${max}` });
    };
    const bool = (path: string[], v: unknown) => { if (typeof v !== 'boolean') issues.push({ path, message: 'should be true or false' }); };
    num(['maxBoards'], c.maxBoards, 1, 250);
    bool(['allowUrls'], c.allowUrls);
    bool(['allowImageLinks'], c.allowImageLinks);
    num(['streamRange'], c.streamRange, 100, 200000);
    num(['drawDistance'], c.drawDistance, 0, 1000000);
    num(['webRange'], c.webRange, 100, 200000);
    bool(['collision'], c.collision);
    bool(['ghostMesh'], c.ghostMesh);
    num(['houseCupSeconds'], c.houseCupSeconds, 0, 3600);
    num(['clientBudget'], c.clientBudget, 1, 250);
    num(['maxLivePages'], c.maxLivePages, 1, 128);
    num(['undoSteps'], c.undoSteps, 0, 100);
    const models = r.models ?? {};
    if (typeof models !== 'object' || Array.isArray(models)) issues.push({ path: ['models'], message: 'should be { "name": { "mesh": ..., ... } }' });
    else {
      for (const [name, m] of Object.entries(models)) {
        if (!MODEL_NAME.test(name)) { issues.push({ path: ['models', name], message: 'names are lower case letters, numbers, - and _' }); continue; }
        const ok = checkModel(m);
        if (!ok.ok) issues.push({ path: ['models', name], message: ok.reason });
        else c.models[name] = ok.model;
      }
    }
    if (issues.length) return { success: false, error: { issues } };
    return { success: true, data: c };
  },
};
