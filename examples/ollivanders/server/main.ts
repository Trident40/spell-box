/**
 * Ollivanders: a tiny wand shop built on Spell-Box.
 *
 * It shows off most of what a resource needs:
 *   - adding your own items without touching items.json
 *   - a chat command, with a students-only check done for you
 *   - opening a menu and a progress bar and awaiting the answer
 *   - taking money (in Knuts, via coins()) and giving items
 *   - remembering things on the character with metadata
 *   - reacting to Spell-Box events (graduation)
 *   - a callback your own client UI could call
 */
import { coins, formatCoins, waitForSpellBox, type SpellBoxPlayer, type SpellBoxServerApi } from '@spellbox/sdk';

interface Wand { id: string; wood: string; core: string; length: string; flex: string; price: number }

const WANDS: Wand[] = [
  { id: 'wand_holly', wood: 'Holly', core: 'phoenix feather', length: '11"', flex: 'unyielding', price: coins(7) },
  { id: 'wand_yew', wood: 'Yew', core: 'dragon heartstring', length: '13½"', flex: 'rigid', price: coins(8, 5) },
  { id: 'wand_willow', wood: 'Willow', core: 'unicorn hair', length: '10¼"', flex: 'swishy', price: coins(6, 12) },
  { id: 'wand_vine', wood: 'Vine', core: 'dragon heartstring', length: '10¾"', flex: 'supple', price: coins(7, 3, 20) },
];

// sb-core connects to the database before it's ready, so wait for it rather than grabbing it at load.
waitForSpellBox().then(open).catch((e: Error) => console.error(`[ollivanders] ${e.message}`));

function open(sb: SpellBoxServerApi) {
  // 1. Our own items. If the server owner already put one in items.json theirs wins, which is what you want.
  for (const w of WANDS) {
    sb.items.define(w.id, {
      label: `${w.wood} wand`, weight: 30, stack: false, usable: false, consume: false,
      description: `${w.length}, ${w.core} core, ${w.flex}.`,
    });
  }

  // 2. A command. graduatesOnly / studentsOnly / permission checks are handled by Spell-Box.
  sb.commands.register('ollivanders', { help: 'Visit Ollivanders and find your wand' }, async (player) => {
    if (!player) return;
    await visit(player);
  });

  // 3. Events. Graduates get a little something by owl.
  sb.on('player:graduated', (player) => {
    player.money.add('gringotts', coins(10), 'Ollivanders graduation voucher');
    player.notify('An owl from Ollivanders: "Congratulations! 10 Galleons are waiting in your Gringotts vault."', 'info');
  });

  // 4. A callback, for when you build your own client-side UI:
  //    getSpellBoxClient().callbacks.trigger('ollivanders:stock')
  sb.callbacks.register('ollivanders:stock', () =>
    WANDS.map((w) => ({ id: w.id, name: `${w.wood}, ${w.core}`, price: w.price, priceText: formatCoins(w.price) })),
  );

  console.log(`[ollivanders] open for business (Spell-Box ${sb.version})`);
}

async function visit(player: SpellBoxPlayer) {
  const owned = player.metadata.get<string>('ollivanders:wand');
  if (owned) {
    player.notify("Mr Ollivander peers at you. \"I never forget a wand. You already have yours.\"");
    return;
  }

  // 5. A menu. Resolves with the value they picked, or null if they walked out.
  const pick = await player.ui.menu('Ollivanders', [
    ...WANDS.map((w) => ({
      label: `${w.wood}, ${w.core}`,
      description: `${w.length}, ${w.flex} · ${formatCoins(w.price)}`,
      value: w.id,
    })),
    { label: 'Leave the shop', value: 'leave' },
  ], 'Makers of fine wands since long before you were born');

  const wand = WANDS.find((w) => w.id === pick);
  if (!wand) return;

  // 6. Money is always Knuts. remove() refuses (and returns false) if they can't afford it.
  if (player.money.get('purse') < wand.price) {
    player.notify(`That wand is ${formatCoins(wand.price)}. Your purse is a little light.`, 'error');
    return;
  }

  // 7. A progress bar. False means they cancelled or left.
  const done = await player.ui.progress('Mr Ollivander is measuring you', 4000);
  if (!done) return;

  if (!player.money.remove('purse', wand.price, `Ollivanders: ${wand.wood} wand`)) return;
  if (!player.items.add(wand.id, 1)) {
    player.money.add('purse', wand.price, 'Ollivanders refund: pockets full');
    player.notify('Your pockets are full. Mr Ollivander hands your money back.', 'error');
    return;
  }

  // 8. Metadata sticks to the character and saves with them.
  player.metadata.set('ollivanders:wand', wand.id);
  player.notify(`The ${wand.wood.toLowerCase()} wand chooses you. Curious... very curious.`, 'success');
}
