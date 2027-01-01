# sb-inventory

Your satchel, your wardrobe and every trunk and chest in the world, all on one screen. Press **I** (rebind it under Controls, in the section with your server's name) or type `/inventory`. Since the game's own inventory is blocked, I opens ours instead.

The screen has three parts:

- **The satchel** on the left. 40 slots, a weight bar, your purse, a search box and tabs to filter by kind (food, potions, books, clothes...).
- **The Looking Glass** in the middle. A live mirror of your character with a socket for each thing you can wear: hat, face, neck, gloves, robes, attire and wand. Drag the glass to turn round, and switch between full length, waist and face.
- **The side panel** on the right. Whatever's near you: a trunk, a shared chest, or the stuff someone left lying on the ground. Drop things on the empty space to leave them there.

Under the mirror is the **hotbar**: the first five satchel slots, bound to **5 6 7 8 9** by default (1 to 4 already cast your spells). Tap a key to use whatever's in that slot without opening anything.

The game normally uses both **5–8** and **F1–F4** to switch spell sets. With the hotbar enabled, **5–8** use items without switching sets. Use **F1–F4** or the mouse wheel to switch sets. If you rebound the game's spell-set shortcuts, those custom keys are inactive while the hotbar holds the set keys. Your saved bindings stay in place.

Server owners can set `blockLoadoutKeys` to `false` in `inventory.json` to keep the game's own shortcuts active. With the original bindings, **5–8** can then both use an item and switch sets. Setting `hotbar` to `0` also leaves spell-set keys alone.

## Moving things around

| Do this | And |
| --- | --- |
| Drag | Move, stack or swap. Works between satchel, sockets, stash and ground. |
| Shift + drag | Move half the stack. |
| Shift + click (or Ctrl + click) | Quick move to the other side (satchel ↔ stash, or put it on). |
| Double-click | Use it, wear it, take it off, or pick it up. |
| Right-click | Everything else: eat, drink, read, wear, split, give, drop, or vanish it for good (*Evanesco*). |
| Hotbar key (5 to 9) | With the satchel open: over an item, put it on that hotbar slot. Anywhere else, use what's there. |
| `/` or Ctrl + F | Jump to the search box (it looks at names, kinds and descriptions). Esc clears it. |

**Tidy** (next to the search box) joins matching stacks and sorts the satchel by kind and name. The hotbar slots stay exactly as you set them. The side panel has its own buttons: **Take all** (everything that fits, and part of a stack when the whole one is too heavy), **Tidy**, and for trunks and chests **Stow matching**, which puts everything you carry that the trunk already has a stack of onto that stack.

While you drag, the weight bar shows what the drop would add and goes red if it's too much. Wrong sockets and drops that are too heavy light up red before you let go.

If someone else is looking into the same chest, or at the same things on the ground, they see your changes as you make them, and something handed to you shows up in your open satchel straight away.

When the server says no, you're told why in a plaque at the top of the screen ("That's too heavy to carry", "Luna is too far away") and the slot it was about gives a short red shake, so you're never left guessing which click didn't take.

### What the tooltip tells you

Hover anything and the parchment tooltip says what it is and what you can do with it: **Eat or drink**, **Drink**, **Read**, **Can be worn** (and where), whether one is used up each time, its weight, and which hotbar key it's on. The double-click hint and the first line of the right-click menu use the same word, so a pasty says *Eat or drink* and a spellbook says *Read*.

Two things come from whoever made the item, with nothing to set up here:

- **Illicit things.** An item whose definition or metadata says `illegal`, `illicit` or `contraband` gets a small wax-red corner in its slot and a red **Illicit** tag with a warning in the tooltip. The satchel only shows it; what happens when an Auror finds it is up to the resource that added the item.
- **Facts from metadata.** `durability`, `quality` and `uses` (numbers) and `note`, `madeBy` and `serial` (text) are shown as small lines: "Condition 80%", "Made by Ollivander". Anything else in an item's metadata is left alone.

### Giving

Right-click, **Give to…**, pick who and how many. The list is whoever is standing within `giveReach` of you, refreshed as you open it. With nobody near, the line stays on the menu, greyed out, with "No one close enough", so it's clear where giving lives. You can also look at someone with the 3rd eye and pick **Hand something over** ([sb-3rdeye](../sb-3rdeye)). `/give` still works if you'd rather type.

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

The easy way to add to it is from the satchel: staff with `admin.items` open **Keeper's tools** (the key button on the side panel) and pick **Wardrobe**. It shows what you have on right now as game ids, and lets you search the game's whole clothing list by name or id. **Make wearable** adds a piece to the file, **Give me one** adds it and puts one in your satchel, and an optional name field renames it on the way in. **Check my clothes** dresses you again and tells you what the game refused.

By command it's the same thing: put it on in game and type `/wardrobe worn`, or search with `/gearids scarf`. Then `/wardrobe add neck Neck_014 Woollen Scarf` adds it to the file for you.

The game sometimes adds a bit to the end of an id (`/wardrobe worn` might say `Outfit_002_Basic`). That's the same piece as `Outfit_002`, and either spelling works everywhere. Anything someone wears that isn't in the file yet gets added on its own, with its proper name from the game ("Common Victorian Garb"), so you'll rarely need to name things yourself.

You can also give any item in sb-core's `items.json` a `gear` field (`{ "slot": "head", "id": "Head_015" }`) and it becomes wearable. Wearables can't stack.

## Stashes and the ground

### Placing one from the screen

Staff with `admin.stashes` get a small key button at the top of the side panel. It opens **Keeper's tools**: stand where the trunk should be, give it a name, say how many slots, whether everyone gets their own or it's one shared chest, an optional weight limit, and who it's open to (a house, a job, students or graduates). **Place it here** and it's there, saved, and open on your side panel. The same card lists everything placed so far, nearest first, with a **Remove** on each (press twice; what's inside is kept).

The card only shows for staff, and the server checks the permission again on every request, so a player poking at the page gets "That's for staff."

### Or by command

Stand where you want one and type:

```
/stash add gryffindor_trunks 30 personal Your school trunk house=gryffindor stage=student
/stash add ministry_chest 50 shared Evidence locker job=auror
/stash add flat_wardrobe 40 personal Wardrobe stage=adult
```

`personal` means everyone gets their own private trunk at that spot. `shared` is one chest everyone can reach into. `job=` and `house=` lock it to a job or a house, and `stage=student` or `stage=adult` to students or to people who've left Hogwarts (so dorm trunks stay at school and grown-up storage is for grown-ups). Mix them as you like. The name is whatever you type at the end, nothing is added for you. `/stash list` shows them, `/stash remove <id>` takes one away (what's inside is kept, so putting it back with the same id brings it all back).

Stashes are saved in the database (`sb_stashes` and `sb_stash_items`). The first change to a trunk is written straight away and quick changes after it are gathered into one write a moment later, so emptying a trunk slot by slot doesn't mean a write per slot. Everything still waiting is written when the resource stops, and a character's own trunks are written and let go from memory when they log off.

### The ground

Drop something and it lies where you stood, for anyone within `ground.reach` to pick up. A pile nobody touches for `ground.minutes` is swept away; putting something on it or taking something off starts the clock again, and anyone looking at it when it goes sees it go.

Piles are saved too (`sb_ground_piles`), so **a restart no longer clears the streets**: what was lying about comes back where it was, minus anything that timed out while the server was down. Set `ground.persist` to `false` for the old behaviour. `ground.maxPiles` caps how many piles there can be at once across the server (400 by default): past that a new pile is refused with "The ground here is covered" and the thing stays in the satchel, while adding to a pile that's already there still works.

### Opening things by looking at them

With [sb-3rdeye](../sb-3rdeye) running, every placed trunk and chest gets an **Open** option on the 3rd eye, shown only to those who may open it, and things on the ground get **Look through what's lying here**. Both open the satchel with that trunk or pile on the side. Switch it off with `thirdEye: false`. Nothing shows in the world for a pile yet (no little sack on the floor), so the eye works on the spot where it was dropped.

## Item pictures 🖼️

For each item the satchel tries, in this order:

1. `images/<item>.png` in this resource's folder (drop your own in, they're git-ignored)
2. the item's `image` from `items.json`. `cdn:items/drinks/wy_bottle_of_butterbeer.webp` means "from the icon CDN"
3. for clothes, the matching picture on the icon CDN, picked by GearID, gender and house
4. our own little line icon for that slot or kind of item

The satchel remembers what it found: once a picture has loaded (or none of the addresses had one), that's kept on the player's machine, so the next time the satchel opens it asks for exactly the pictures it shows and nothing else. If the CDN is slow or down, each try gives up after a few seconds, only a few run at once, and after a run of failures it's left alone for five minutes. Items show our own line icons meanwhile and nothing hangs.

The pictures come from **[hogwarts-icons](https://github.com/denizwp/hogwarts-icons) by [denizwp](https://github.com/denizwp)**. Huge thanks to them for putting it together and letting us use it. They're loaded straight from their CDN when the satchel opens and nothing is copied into this repo. Set `icons.cdn` to `""` if you'd rather not use them (or point it at your own mirror).

## Config

`config/inventory.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `maxWeight` | `25000` | How much a character can carry, in grams. `0` means no limit. Worn clothes don't count. |
| `hotbar` | `5` | How many of the first satchel slots are the hotbar (0 to 10). |
| `blockLoadoutKeys` | `true` | Reserve the hotbar keys for items and switch spell sets with F1–F4 or the wheel. |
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
| `ground.persist` | `true` | Keep what's on the ground through a restart. `false`: a restart clears it. |
| `ground.maxPiles` | `400` | Most piles on the ground at once, server-wide. |
| `thirdEye` | `true` | Add "Open" to placed trunks and chests and "Look through what's lying here" to the ground, when sb-3rdeye is running. |

## Commands

| Command | Who | Does |
| --- | --- | --- |
| `/inventory` | everyone | Open the satchel (I does too). |
| `/give <id> <slot> [count]` | everyone | Hand something to someone close by. On the screen: right-click, **Give to…**. |
| `/stash add\|remove\|list` | `admin.stashes` | Place, remove and list trunks and chests. On the screen: **Keeper's tools**. |
| `/gearids [filter]` | `admin.items` | The game's clothing ids. On the screen: **Keeper's tools**, Wardrobe. |
| `/wardrobe add <slot> <GearID> <label>` | `admin.items` | Make something wearable. On the screen: **Keeper's tools**, Wardrobe. |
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

inv.refresh(player);                // your resource changed their satchel: show it if it's open
inv.sweepGround();                  // clear timed-out piles now instead of at the next sweep
await inv.flush();                  // write every trunk and pile that's waiting to be saved
```

The screen talks to the server through callbacks (`sb-inventory:open`, `move`, `quick`, `use`, `unequip`, `give`, `drop`, `destroy`, `side`, `sort`, `takeAll`, `stow` and `close`). Staff tools add `stashes`, `stashPlace`, `stashRemove`, `wardrobe`, `wardrobeAdd` and `wardrobeCheck`, each checked against `admin.stashes` or `admin.items` on the server. A screen that opens with `{ diff: true }` gets only what changed after each action (`delta`) instead of the whole view, and `inventory:delta` pushes while it's open. Without that flag every reply carries the whole `view`, as before.

### Items that present themselves well

The satchel shows whatever the public item definition says, so a new item needs no code here:

- `category` picks the filter tab, the fallback icon and the word for using it (`food`: eat or drink, `potion`: drink, `book` and `document`: read, anything else usable: use).
- `usable` with `consume` adds "One is used up each time".
- `gear` makes it wearable and shows its slot.
- `description` is the tooltip's text; `image` its picture.
- `illegal: true`, `illicit: true` or `contraband: true`, on the definition or in one item's metadata, flags it red. In the view the screen gets, that's `illicit: true` on the item.

### How the server keeps it honest

Every request a page can send is checked for shape first (slots are whole numbers in range, counts are 1 or more, side keys match `ground:g12` or `stash:some_id`) and rate limited per player. After that:

- **One action at a time per player.** Requests from one screen run one after the other, so a double drag or a macro can't act twice on the same stack.
- **Nobody is handed things after they've gone.** Anything that had to wait (a trunk loading from the database) checks the character is still the one on that connection before it touches a satchel. Someone who logs off halfway through a move keeps what they had, and the trunk keeps the rest.
- **Take, then put, then put back.** Every move takes the item out of one place before it goes into the other, and puts it back exactly where it was if the other side says no. A swap across two boxes only goes ahead when both fit.
- **Reach and weight on every path.** Trunks and piles are checked for distance (and map) on every request, not only when they were opened, and every way into a satchel or a weight-limited trunk is weighed: drag, quick move, take all, stow, give, and the piece coming off when clothes are swapped.
- **Items the server forgot stay put.** If an item's definition was removed from `items.json` while some were still in a trunk, they can be seen but not moved, so they can't fall into a hole. Put the definition back and they work again.
