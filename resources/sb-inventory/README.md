# sb-inventory

Your satchel, your wardrobe and every trunk and chest in the world, all on one screen. Press **I** (rebind it under Controls, in the section with your server's name) or type `/inventory`. Since the game's own inventory is blocked, I opens ours instead.

The screen has three parts:

- **The satchel** on the left. 40 slots, a weight bar, your purse, a search box and tabs to filter by kind (food, potions, books, clothes...).
- **The Looking Glass** in the middle. A live mirror of your character with a socket for each thing you can wear: hat, face, neck, gloves, robes, attire and wand. Drag the glass to turn round, and switch between full length, waist and face.
- **The side panel** on the right. Whatever's near you: a trunk, a shared chest, or the stuff someone left lying on the ground. Drop things on the empty space to leave them there.

Under the mirror is the **hotbar**: the first five satchel slots, bound to **5 6 7 8 9** by default (1 to 4 already cast your spells). Tap a key to use whatever's in that slot without opening anything.

## Moving things around

| Do this | And |
| --- | --- |
| Drag | Move, stack or swap. Works between satchel, sockets, stash and ground. |
| Shift + drag | Move half the stack. |
| Ctrl + click | Quick move to the other side (satchel ↔ stash, or put it on). |
| Double-click | Use it, wear it, take it off, or pick it up. |
| Right-click | Everything else: use, wear, split, give, drop, or vanish it for good (*Evanesco*). |

Everything is checked on the server. The page only asks; sb-core decides. Nothing gets duplicated, however fast anyone clicks, and giving takes the item out of your satchel before it reaches theirs (if their pockets are full it comes straight back).

## Clothes are items now 👗

The game's own Inventory and Gear pages are greyed out (`blockGameMenus`), so the satchel is the only way to dress. Robes, hats, scarves, the lot, are real items: you can carry them, trade them, sell them, lose them.

The first time a character plays with this, whatever they have on is turned into items and put on them (`takeWornClothes`), so nobody logs in naked. After that, what you wear is what's in your sockets and nothing else. If the game changes your clothes behind our back, you get put back into your own.

Worn clothes are **looks only** by default (`gearStats: false`): no extra defence or traits from a nice hat. Flip it to `true` if you want the game's gear stats back.

### wardrobe.json

`config/wardrobe.json` is the list of things that can be worn. It's written the first time the server starts, with a starter set (school robes, house scarves, a few hats, spectacles, Herbology gloves and so on). Each entry points at a game GearID:

```json
{
  "robe_traditional": { "label": "Traditional School Robe", "slot": "back", "id": "Back_001", "weight": 900 },
  "scarf_house": { "label": "Striped House Scarf", "slot": "neck", "id": "Neck_001", "weight": 200 }
}
```

Slots are `head`, `face`, `neck`, `hands`, `back` (robes and cloaks), `outfit` (the uniform or attire underneath) and `wand` (a wand *style*).

Don't know the id? Put it on in game and type `/wardrobe worn`, or search with `/gearids scarf`. Then `/wardrobe add neck Neck_014 Woollen Scarf` adds it to the file for you.

The game sometimes adds a bit to the end of an id (`/wardrobe worn` might say `Outfit_002_Basic`). That's the same piece as `Outfit_002`, and either spelling works everywhere. Anything someone wears that isn't in the file yet gets added on its own, with its proper name from the game ("Common Victorian Garb"), so you'll rarely need to name things yourself.

You can also give any item in sb-core's `items.json` a `gear` field (`{ "slot": "head", "id": "Head_015" }`) and it becomes wearable. Wearables can't stack.

## Stashes and the ground

Stand where you want one and type:

```
/stash add gryffindor_trunks 30 personal Your school trunk house=gryffindor stage=student
/stash add ministry_chest 50 shared Evidence locker job=auror
/stash add flat_wardrobe 40 personal Wardrobe stage=adult
```

`personal` means everyone gets their own private trunk at that spot. `shared` is one chest everyone can reach into. `job=` and `house=` lock it to a job or a house, and `stage=student` or `stage=adult` to students or to people who've left Hogwarts (so dorm trunks stay at school and grown-up storage is for grown-ups). Mix them as you like. The name is whatever you type at the end, nothing is added for you. `/stash list` shows them, `/stash remove <id>` takes one away (what's inside is kept, so putting it back with the same id brings it all back).

Stashes are saved in the database (`sb_stashes` and `sb_stash_items`). Things on the ground aren't: they vanish after `ground.minutes` untouched, or when the server restarts.

## Item pictures 🖼️

For each item the satchel tries, in this order:

1. `images/<item>.png` in this resource's folder (drop your own in, they're git-ignored)
2. the item's `image` from `items.json`. `cdn:items/drinks/wy_bottle_of_butterbeer.webp` means "from the icon CDN"
3. for clothes, the matching picture on the icon CDN, picked by GearID, gender and house
4. our own little line icon for that slot or kind of item

The pictures come from **[hogwarts-icons](https://github.com/denizwp/hogwarts-icons) by [denizwp](https://github.com/denizwp)**. Huge thanks to them for putting it together and letting us use it. They're loaded straight from their CDN when the satchel opens and nothing is copied into this repo. Set `icons.cdn` to `""` if you'd rather not use them (or point it at your own mirror).

## Config

`config/inventory.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `maxWeight` | `25000` | How much a character can carry, in grams. `0` means no limit. Worn clothes don't count. |
| `hotbar` | `5` | How many of the first satchel slots are the hotbar (0 to 10). |
| `gearStats` | `false` | `false`: clothes are looks only. `true`: they keep the game's stats and traits. |
| `blockGameMenus` | `true` | Grey out the game's own Inventory and Gear pages. |
| `mirrorLight` | `1.8` | How brightly your character is lit in the Looking Glass. `1` is the game's own studio light. |
| `takeWornClothes` | `true` | On a character's first load, turn what they're wearing into items. |
| `giveReach` | `400` | How close you have to be to hand something over, in cm. |
| `stashReach` | `250` | Default reach for stashes placed with `/stash`, in cm. |
| `icons.cdn` | `"https://cdn.tools.deniz.cyou/icons/"` | Where item pictures load from. `""` turns it off. |
| `ground.enabled` | `true` | Let people drop things on the ground. |
| `ground.reach` | `250` | How close a pile has to be to see it, in cm. |
| `ground.minutes` | `30` | Untouched piles vanish after this long. |
| `ground.slots` | `30` | How much fits in one pile. |

## Commands

| Command | Who | Does |
| --- | --- | --- |
| `/inventory` | everyone | Open the satchel (I does too). |
| `/give <id> <slot> [count]` | everyone | Hand something to someone close by. |
| `/stash add\|remove\|list` | `admin.stashes` | Place, remove and list trunks and chests. |
| `/gearids [filter]` | `admin.items` | The game's clothing ids. |
| `/wardrobe add <slot> <GearID> <label>` | `admin.items` | Make something wearable. |
| `/wardrobe worn` | `admin.items` | What you've got on right now, as GearIDs. |
| `/wardrobe check` | `admin.items` | Put your satchel clothes on you again and say in chat exactly what the game refused. |

## For developers

Anything you add with `player.items.add` or `sb.items.define` shows up in the satchel on its own. Slot-level moves live on the player too: `player.items.at(slot)`, `take(slot, count)`, `put(item, slot)` and `move(from, to, count)`.

If you need the satchel itself, it exports this:

```ts
const inv = Imports('sb-inventory');

inv.equipment(player);              // { back: 'robe_traditional', neck: 'scarf_house' }
inv.equip(player, 12);              // put on what's in satchel slot 12
inv.unequip(player, 'head');        // back into the satchel
inv.weight(player);                 // grams

// A stash your resource opens itself, like a Gringotts vault or a shop's back room
inv.defineStash({ id: 'vault_713', label: 'Vault 713', personal: true, slots: 20 });
await inv.openStash(player, 'vault_713');
inv.closeStash(player, 'vault_713'); // when they walk away from the counter
```
