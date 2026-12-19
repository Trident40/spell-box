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
  onReset: () => { shop = null; },
});

function show(data: { shop: { id: string } }) {
  if (view.id < 0 || !data?.shop?.id) return;
  shop = data.shop.id;
  view.emit('open', data);
  view.take('screen', 'shop');
}

function hide() {
  if (shop) void core.callbacks.trigger('sb-shops:close', { shop }).catch(() => {});
  shop = null;
  view.emit('close');
  view.give();
}

view.on('close', hide);

const ACTIONS: Record<string, string> = {
  buy: 'sb-shops:buy', sell: 'sb-shops:sell', stock: 'sb-shops:stock', unstock: 'sb-shops:unstock', price: 'sb-shops:price',
  want: 'sb-shops:want', till: 'sb-shops:till', staff: 'sb-shops:staff', deed: 'sb-shops:deed', sign: 'sb-shops:sign', view: 'sb-shops:view',
};
for (const [event, callback] of Object.entries(ACTIONS)) {
  view.on(event, async (input: Record<string, unknown>) => {
    if (!shop) return;
    try {
      const r = await core.callbacks.trigger<{ ok: boolean; reason?: string; message?: string; view?: unknown }>(callback, { ...input, shop });
      if (r.view) view.emit('update', r.view);
      if (!r.ok) view.emit('error', r.reason ? { message: r.reason } : { key: 'shops.ui.didntWork' });
      else if (r.message) view.emit('done', { message: r.message });
    } catch (e) {
      view.emit('error', { key: (e as Error).message === 'slow down' ? 'shops.ui.oneAtATime' : 'shops.ui.wentWrong' });
    }
  });
}

core.on('shops:open', show);
// Someone else bought, sold or restocked at the counter we have open: show the shelves as they are now.
core.on('shops:refresh', (data: { shop?: { id?: string } }) => { if (shop && data?.shop?.id === shop) view.emit('refresh', data); });
// Character select (logout) closes it.
core.on('characters', () => { if (shop) hide(); });
