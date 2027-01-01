import path from 'node:path';
import type { SpellBoxPlayer } from '@spellbox/sdk';
import { getLeveling, getShops, getThirdEye, reportServerError, RESOURCES, waitForSpellBox } from '@spellbox/sdk';
import { register, type PotionsWorld } from './register.js';
import type { Spot } from './store.js';

const resourceDir = path.resolve(__dirname, '..');
const player = (source: number) => { try { return PlayerManager.getById(source) ?? null; } catch { return null; } };
const has = (name: string) => typeof (globalThis as Record<string, unknown>)[name] !== 'undefined';

type InventoryExport = { icons?: (item: string, player?: SpellBoxPlayer) => string[] };
const inventory = (): InventoryExport | undefined => {
  try { return Imports.get(RESOURCES.inventory)?.inventory as InventoryExport | undefined; } catch { return undefined; }
};

const labels = new Map<string, TextLabel>();

/** The game, as sb-potions sees it. A missing player or API is "nothing happened", never a crash. */
const world: PotionsWorld = {
  where(source) {
    const p = player(source);
    const loc = p?.location();
    return p && loc ? { x: loc.x, y: loc.y, z: loc.z, area: loc.areaId || 'Overland', world: p.virtualWorld } : null;
  },
  heal(source, percent) {
    const p = player(source);
    if (!p) return false;
    const vitals = Pvp.getVitals(source);
    const max = vitals?.max || p.maxHealth;
    // Nothing to give back to someone who is down, or already at their best.
    if (!vitals || !(max > 0) || vitals.hp <= 0 || vitals.hp >= max) return false;
    p.setHealth(Math.min(max, Math.round(vitals.hp + (max * percent) / 100)));
    return true;
  },
  native: (source, name, seconds) => !!player(source)?.effects?.apply(name, seconds),
  damageTaken: (source, multiplier) => { player(source)?.setDamageTakenMultiplier(multiplier); },
  damageGiven: (source, multiplier) => { player(source)?.setDamageGivenMultiplier(multiplier); },
  visible: (source, on) => { player(source)?.setVisible(on); },
  scale: (source, scale) => { player(source)?.setScale(scale ?? 1, 'visual'); },
  sleep: (source, on) => { player(source)?.setRagdoll(on); },
  activity: (source, id) => { player(source)?.startActivity(id as Parameters<Player['startActivity']>[0]); },
  skin: (source, name) => { player(source)?.setSkinFx(name); },
  label(id, at: Spot, text) {
    if (!has('TextLabel')) return;
    const old = labels.get(id);
    if (text === null) { labels.delete(id); old?.destroy(); return; }
    if (old) { old.setText(text); return; }
    labels.set(id, TextLabel.create(at.x, at.y, at.z + 120, text, { fontSize: 15, style: 'shadow', color: '#f1dfa6' }, 1800, at.world));
  },
};

waitForSpellBox()
  .then((sb) => register(sb, {
    resourceDir, world,
    eye: getThirdEye,
    leveling: getLeveling,
    shops: getShops,
    mungos: () => { try { return (Imports.get('sb-stmungos') as { stmungos?: never } | undefined)?.stmungos; } catch { return undefined; } },
    icons: (item, p) => inventory()?.icons?.(item, { data: p.data } as SpellBoxPlayer) ?? [],
  }))
  .then((potions) => {
    Exports.register('potions', potions.api);
    potions.ready();
    // These forget what we told them when they restart (and may start after us): tell them again.
    Events.on('resourceStart', (name) => {
      if ([RESOURCES.thirdEye, RESOURCES.shops, RESOURCES.leveling, 'sb-stmungos'].includes(String(name) as never)) setTimeout(() => potions.refresh(String(name)), 1500);
    });
    Events.on('resourceStop', (name) => { if (String(name) === RESOURCES.potions) potions.stop(); });
  })
  .catch((e: Error) => { console.error(`[sb-potions] failed to start: ${e.message}`); reportServerError('sb-potions', e, { context: 'starting up' }); });
