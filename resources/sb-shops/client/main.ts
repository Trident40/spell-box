import { createManagedView, getSpellBoxClient, catchErrors } from '@spellbox/sdk';

// Errors in this script show up in the red error box (sb-core), labelled sb-shops.
catchErrors('sb-shops');

/*
 * sb-shops client: the shop counter page. The server opens it (the 3rd eye, /shop, /myshops) with
 * a view; everything the player does goes back as a callback and comes back with a fresh view.
 * Nothing here decides anything.
 */

const URL = 'fw://resources/sb-shops/dist/ui/index.html';
const core = getSpellBoxClient();

let shop: string | null = null;

const view = createManagedView(core, {
  resource: 'sb-shops', name: 'counter', url: URL, zIndex: 16,
  onRevoked: () => hide(),
  onReset: () => { shop = null; dropGlass(); },
});

function show(data: { shop: { id: string } }) {
  if (view.id < 0 || !data?.shop?.id) return;
  shop = data.shop.id;
  view.emit('open', data);
  view.take('screen', 'shop');
}

/* ---------------- the looking glass: a live figure of the player in a clothier's page ---------------- */

type Rect = { x: number; y: number; w: number; h: number };
let preview = 0;
let yaw = -15;
const safe = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };

function showGlass(rect: Rect) {
  if (typeof AvatarPreview === 'undefined' || view.id < 0) { view.emit('glass-off'); return; }
  const anchor = { view: view.id, rect: { ...rect, visible: true } };
  if (preview && safe(() => AvatarPreview.update(preview, { anchor }), false)) return;
  preview = safe(() => AvatarPreview.create({
    subject: 'self', anchor, camera: { framing: 'full', yaw },
    light: { rig: 'studio', scale: 1.8 },
    backdrop: { color: '#232a52', gradient: '#0e1128', match: true },
    world: { margin: 0 },
  }), 0);
  if (!preview) view.emit('glass-off');
}
function dropGlass() {
  if (preview && typeof AvatarPreview !== 'undefined') safe(() => AvatarPreview.destroy(preview), false);
  preview = 0;
}
view.on('glass', ({ rect }: { rect?: Rect }) => {
  if (!shop) return;
  if (rect && rect.w > 0 && rect.h > 0) showGlass(rect); else dropGlass();
});
view.on('turn', ({ by }: { by: number }) => {
  yaw = ((yaw + Number(by || 0) + 540) % 360) - 180;
  if (preview && typeof AvatarPreview !== 'undefined') safe(() => AvatarPreview.update(preview, { camera: { framing: 'full', yaw } }), false);
});

function hide() {
  dropGlass();
  if (shop) void core.callbacks.trigger('sb-shops:close', { shop }).catch(() => {});
  shop = null;
  view.emit('close');
  view.give();
}

view.on('close', hide);

const ACTIONS: Record<string, string> = {
  buy: 'sb-shops:buy', sell: 'sb-shops:sell', stock: 'sb-shops:stock', unstock: 'sb-shops:unstock', price: 'sb-shops:price',
  want: 'sb-shops:want', till: 'sb-shops:till', staff: 'sb-shops:staff', deed: 'sb-shops:deed', sign: 'sb-shops:sign', view: 'sb-shops:view',
  tryon: 'sb-shops:tryon', order: 'sb-shops:order',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!shop) return;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: unknown }>(callback, { ...input, shop });
      if (r.view) view.emit('update', r.view);
      if (!r.ok) view.emit('refused', r.reason ? { message: r.reason } : { key: 'shops.ui.didntWork' });
      else if (r.message) view.emit('done', { message: r.message });
    } catch (e) {
      view.emit('refused', { key: (e as Error).message === 'slow down' ? 'shops.ui.oneAtATime' : 'shops.ui.wentWrong' });
    }
  });
}

core.on('shops:open', show);
// Someone else bought, sold or restocked at the counter we have open: show the shelves as they are now.
core.on('shops:refresh', (data: { shop?: { id?: string } }) => { if (shop && data?.shop?.id === shop) view.emit('refresh', data); });
// Character select (logout) closes it.
core.on('characters', () => { if (shop) hide(); });
