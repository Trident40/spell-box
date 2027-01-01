# sb-shops

Counters players walk up to and spend their Galleons at. Three kinds:

- **Ministry-stocked shops.** Staff put them up and fill the shelves from a price list. Stock never runs out and the coin leaves the economy, so they're good for basics: sweets, parchment, a Wiggenweld or two.
- **Trade shops.** Run by a job from `jobs.json` (the Apothecary, the Three Broomsticks, the Wandmaker). Anyone in that job stocks the shelves from their satchel, the higher grades set prices, and the boss takes the takings. The boss hires, promotes, demotes and lets people go from the counter's **Staff** tab (the same rules as the job's `/boss` menu in sb-jobs).
- **Deed shops.** Empty premises with a deed for sale. Whoever buys it becomes the **Proprietor**: they stock it, set the prices, take on their own staff and keep the till. They can hand the deed on to someone else for a price, or sell it back to the Ministry.

Every sale in a trade or deed shop goes into the shop's own till, less the Ministry's trading levy (5% by default). The till has a ledger, so the owner can see who sold what and who took money out.

## At the counter

Hold Left Alt and look at the counter (sb-3rdeye), or stand there and type `/shop`.

| Option | Who sees it |
| --- | --- |
| Browse the shelves | Everyone (not on empty premises) |
| Sell to the shop | Everyone, when the shop is buying something |
| Back room | The shop's staff, and staff with `admin.shops` |
| Read the deed | Everyone, on premises that are for sale |

The counter page has tabs for whatever you're allowed to do: **Shelves** (a basket, paying from your purse or your Gringotts vault), **We buy**, **Back room** (stock from your satchel, prices, the "we buy" list, the Open/Closed sign), **Till**, **Staff** and **Deed**.

Prices show as gold Galleons, silver Sickles and bronze Knuts. On the shelves, click a ware to put one in the basket, shift-click for five, right-click to take one back; the basket has a quantity box for each line and says what you'll have left (or how much you're short). The "we buy" tab has the same quantity picker with an **All** button, and the sell button shows what you'll be paid. Keys: `1`–`6` switch tabs, `/` searches the shelves, `Esc` closes. When someone else buys, sells or restocks, everyone with that counter open sees the shelves change straight away.

## What a shop is for

Besides its kind, a shop has a **type**: `general`, `clothing` or `food`. The type picks the crest and the line under the name ("Clothier", "Food and drink"). It doesn't limit what's sold: any shop can sell anything, and the shelves sort themselves by what's on them. With more than one sort of ware on the shelves you get a row of chips under the search box (Hats, Eyewear, Scarves, Gloves, Robes and cloaks, Attire, Food, Drinks, Potions and so on) to show just that sort.

A ware you can't pay for from the purse or vault you've picked is greyed and says **Can't afford**. Food and drink show what they give back (`+8%`).

## Clothiers and the looking glass 👗

Clothes are ordinary items in Spell-Box (sb-inventory makes them wearable), so a clothier is a shop whose shelves hold them. Three price lists come with sb-shops, built from the game's own gear and priced in Galleons, Sickles and Knuts:

| Price list | What's on it |
| --- | --- |
| `gladrags` | Gladrags Wizardwear: 67 pieces. Hats, spectacles, scarves, gloves, attire and a few good coats, from a 10-Sickle scarf to a 22-Galleon Aristocratic Ensemble. |
| `malkins` | Madam Malkin's Robes for All Occasions: 37 pieces. School robes and cloaks, uniforms, house scarves, silk and velvet robes, dress robes at 18 Galleons. |
| `second_hand_robes` | Second-Hand Robes: 22 well-worn pieces at well under half price. A school robe for 1 Galleon 4 Sickles. |

Every piece of clothing on the shelves has a **Try on** button. A tall looking glass stands beside the counter with your own character in it, wearing what you picked; drag the glass to turn round. You can have one piece on per slot (a hat, a scarf and a robe together), and the list under the glass takes each off again. Nothing is yours until you pay: close the counter and it all comes off. Buy something you have on and you walk out wearing it (`clothing.wearBought`), with what you had on before back in your satchel. Everything else you buy goes into the satchel like any other item.

A few things worth knowing:

- Trying on is drawn with the game's cosmetic slots, so it shows **on top of** what you're already wearing in that slot. A hat over a bare head looks right; a robe over a robe can clip. Take your own off first for a clean look.
- The live figure needs a game that can draw one. When it can't, an engraved figure stands in the glass and the buttons still work (other players still see the piece on you).
- In a price list, clothing is written by its **GearID** (`"Head_020": "5g"`). sb-shops knows the 120 pieces on its own lists; for anything else make it wearable in sb-inventory first (`/wardrobe add`) and use either its GearID or its item name. A GearID nobody knows is left off the shelf with a line in the console.
- Turn the whole thing off with `"clothing": { "tryOn": false }`.

## Food and drink 🍺

Four more price lists: `three_broomsticks` (Butterbeer, pumpkin juice, Gillywater, cherry syrup and soda, hot chocolate, mulled mead, Firewhisky, stew, shepherd's pie, pasties, treacle tart), `hogs_head` (a shorter, cheaper, rougher list), `honeydukes` (a dozen sweets) and `hogwarts_kitchens` (plain food for a few Knuts, for a counter inside the castle).

sb-shops also makes all of it **usable**. Use a Butterbeer from the satchel or the hotbar and a short bar runs ("Drinking Butterbeer…"); let it finish and the bottle is gone, you get a little health back and a line about how it went down. Walk off before the bar fills and nothing is used up. A Bertie Bott's bean might be toffee. It might be earwax.

Spell-Box has no hunger or thirst, so that's all food does: `heal` is a share of full health (Butterbeer 8, a bowl of stew 20, a Wiggenweld Potion 60) and `seconds` is how long the bar takes. Both are per item under `consumables.items`:

```json
"consumables": {
  "enabled": true,
  "items": {
    "butterbeer": { "kind": "drink", "heal": 12, "seconds": 2 },
    "firewhisky": { "kind": "drink", "heal": 6, "seconds": 3, "ofAge": true },
    "my_meat_pie": { "kind": "food", "heal": 15, "seconds": 4 },
    "pepper_imp": false
  }
}
```

You only write the ones you want to change: everything else keeps its shipped numbers. `false` makes sb-shops leave an item alone (for a resource of your own that handles it), and `"enabled": false` does that for all of them. Any usable item from `items.json` can go on the list. `"ofAge": true` keeps it from students, at the counter and in the satchel: Firewhisky ships that way.

## Ready-made shops

`/shopadmin create` now starts with a list of shops that are ready to go: **Gladrags Wizardwear**, **Madam Malkin's Robes for All Occasions**, **Second-Hand Robes**, **The Three Broomsticks**, **The Hog's Head**, **Honeydukes**, **The Hogwarts Kitchens**, **Scrivenshaft's Quill Shop** and **J. Pippin's Potions**. Stand where the counter should be, pick one, confirm the name, done. `/shopadmin create gladrags` skips the menu.

They come without a place on the map on purpose: Spell-Box doesn't ship coordinates for Hogsmeade, so you put each one where your server wants it. They're all Ministry-stocked out of the box, so a fresh server has working shops the minute they're placed. "Something else" at the bottom of the list is the old flow (kind, price list or job or deed price) with two more questions: what the shop is for, and for trade and deed shops, who supplies it.

Add your own under `templates`, or take one of ours off the list with `"hogs_head": false`.

## Running a clothier or a pub

A trade or deed shop can have a **supplier**: one of the price lists. Its Manager and Proprietor (or the job's boss) then get **Order from …** in the Back room. Stock is paid for from the till at trade price (`wholesale`, 60% of the list price by default) and goes straight onto the shelves; a line that's new goes on sale at the list price, and you set your own from there. The order is in the till's ledger as a stock order.

So a tailor's on the high street works like this: staff put up a deed shop of type `clothing` supplied by `malkins`, a player buys the deed, pays a float into the till, orders a dozen robes, and sells them at whatever the street will bear. Everything else is as before: tills, staff, the "we buy" list, the Open/Closed sign and the Ministry's levy all work the same for every type. The Three Broomsticks job from `jobs.json` can run a `food` trade shop supplied by `three_broomsticks` in exactly the same way.

`/shopadmin supplier <id> <list|none>` changes a shop's supplier and `/shopadmin type <id> <general|clothing|food>` what it's for. `"wholesale": 0` turns ordering off everywhere.

## Who can do what

| | Shop Assistant | Shopkeeper | Manager | Proprietor / boss |
| --- | --- | --- | --- | --- |
| Put stock on the shelves, take it back | ✓ | ✓ | ✓ | ✓ |
| Set prices and the "we buy" list, turn the sign | | ✓ | ✓ | ✓ |
| See the till and its ledger, pay money in | | | ✓ | ✓ |
| Order stock from the supplier (paid from the till) | | | ✓ | ✓ |
| Take someone on, promote, demote, let go (below their own grade) | | | ✓ | ✓ (trade bosses: in-play staff, via sb-jobs) |
| Take money out of the till, hand on or sell the deed | | | | ✓ |

Every sale, payout and deed change is written to the database together with its ledger line, in one transaction, so the till and its history always agree. A deed can only have one offer out at a time.

In trade shops the grades come from the job: grade 0 is an assistant, higher grades are shopkeepers, and the job's `isBoss` grade is the boss. Staff with `admin.shops` can run any shop's shelves and staff, but can't empty anyone's till.

New staff always start as Shop Assistant and have to accept the offer. Anyone can hand in their notice from the Staff tab.

## Selling to a shop

The "we buy" list is how crafting and brewing plug in: someone brews ten Edurus Potions, sells them to the Apothecary at the price it's offering, and the Apothecary puts them on sale. The shop pays out of its till (Ministry shops pay out of thin air), and a line can have a limit ("wants 10") or take any amount.

## Commands

| Command | Who |
| --- | --- |
| `/shop` | Opens the counter you're standing at |
| `/myshops` | The shops you work in. Managers and up get the till and staff from anywhere |
| `/shopadmin create [ready-made]` | Puts up a shop where you stand: one of the ready-made ones, or "Something else" (asks the kind, the price list, job or deed price, what it's for, its supplier and the name) |
| `/shopadmin type <id> <general\|clothing\|food>`, `supplier <id> <list\|none>` | What a shop is for, and which price list a trade or deed shop orders from |
| `/shopadmin restock <id> [list]` | Adds every line of a price list that a Ministry shop doesn't have yet. Prices already on its shelves are left alone |
| `/shopadmin list`, `open <id>` | Every shop; open any shop's back room from anywhere |
| `/shopadmin move <id>`, `rename <id> <name>`, `reach <id> <cm>`, `price <id> <amount>` | Change a shop put up in game |
| `/shopadmin setowner <id> <player>`, `evict <id>` | Give a deed to someone, or take it back (they get the till and the full deed price, the shelves are cleared) |
| `/shopadmin remove <id>` | Take a shop down (evict its Proprietor first) |

All `/shopadmin` commands need the `admin.shops` permission.

## Config

`config/shops.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `levy` | `0.05` | The Ministry's cut of every sale in trade and deed shops (0 to 0.5). `0` turns it off. |
| `deedRefund` | `0.5` | How much of the deed price the Ministry pays back when a Proprietor sells up. |
| `maxDeeds` | `1` | How many deeds one character can hold. |
| `reach` | `300` | How close to the counter you have to stand, in cm. |
| `maxPrice` | `"10000g"` | The most anything can cost. |
| `maxListings` | `80` | Lines on a shop's shelves (and on its "we buy" list). Shelves filled from a price list can go over it. |
| `defaultDeedPrice` | `"500g"` | What a new deed costs when staff don't say. |
| `shipped` | `true` | Keep the price lists, ready-made shops and food effects that come with sb-shops even when this file doesn't list them, so an update can bring new ones. Yours always win by name. |
| `wholesale` | `0.6` | What a trade or deed shop pays its supplier, as a share of the list price. `0` turns ordering off. |
| `clothing.tryOn` | `true` | The looking glass: customers can try clothes on at the counter. |
| `clothing.wearBought` | `true` | Something bought while it was being tried on is put on straight away (needs sb-inventory). |
| `consumables.enabled` | `true` | sb-shops makes its food and drink usable. `false` leaves that to another resource. |
| `consumables.items` | 25 things | Per item: `{ "kind": "food" \| "drink" \| "potion", "heal": 8, "seconds": 3, "ofAge": false }`. `heal` is percent of full health. `false` takes an item off the list. |
| `catalogues` | Three clothiers, the Three Broomsticks, the Hog's Head, Honeydukes, the Hogwarts Kitchens, Scrivenshaft's, J. Pippin's Potions | Price lists: `{ "label": "...", "items": { "chocolate_frog": "7s", "Head_020": "5g" } }`. A key is an item name, or a GearID for clothing. |
| `templates` | Nine ready-made shops | What `/shopadmin create` offers: `{ "label", "kind", "type", "catalogue" \| "job" \| "deedPrice" }`. `false` takes one of ours off the list. |
| `shops` | `[]` | Shops written into config instead of put up in game: `{ "id", "label", "kind", "type", "spot": { "area", "x", "y", "z" }, "catalogue", "job" \| "deedPrice", "reach" }`. `catalogue` fills a Ministry shop's shelves, and is the supplier of a trade or deed shop. Use `/getloc` at the counter for the spot. |

Prices take Galleons, Sickles and Knuts: `"1g 2s 10k"`, `"7s"`, or a plain number of Galleons.

The starter price lists sell things sb-core's `items.json` doesn't have, so sb-shops adds them: a dozen Honeydukes sweets (Bertie Bott's Every Flavour Beans, Pepper Imps, Acid Pops, Sugar Quills, Liquorice Wands, Fizzing Whizzbees, Drooble's gum, Peppermint Toads, Chocoballs), Cauldron Cakes, Pumpkin Pasties, treacle tart, bread and cheese, stew, shepherd's pie, Gillywater, mulled mead, Firewhisky, cherry syrup and soda, hot chocolate, tea, a Bottle of Ink, Edurus and Maxima Potions, and the clothes on the three clothiers' lists. An item of the same name in your `items.json` always wins, and a piece of clothing that sb-inventory's wardrobe already has is used as it is.

## Updating from 0.2.36

Nothing in `config/shops.json` needs changing, and nothing in it is rewritten.

- The new price lists, ready-made shops and food effects are there after the update even though your file doesn't mention them (`shipped`). If your file has a price list with the same name as one of ours (`honeydukes`, `three_broomsticks`...), yours is used exactly as you wrote it, so it won't grow the new sweets or drinks by itself: add lines to it, or delete it from your file to get ours.
- Shops that are already up keep their shelves, prices, tills and staff. They count as `general` until you say otherwise with `/shopadmin type`. To put new lines on a Ministry shop that's already open, use `/shopadmin restock <id>` (or `restock <id> <list>` to add another list's lines).
- Butterbeer, pumpkin juice, Chocolate Frogs and Wiggenweld Potions that players already carry become usable. If another resource of yours already calls `sb.items.useable` for them, set `consumables.enabled` to `false` or take those items off the list with `false`.
- `maxListings` is 80 on a fresh install. Your file keeps whatever it says (40 if you never touched it); raise it if your shopkeepers want longer shelves.
- One new database column (`sb_shops.type`), added by a migration when the resource starts.

## For developers

```ts
import { coins, getShops } from '@spellbox/sdk';

const shops = getShops();

// Only Aurors can buy restraints.
shops?.canBuy((player, shop, item) => (item === 'restraints' && player.data.job.name !== 'auror' ? 'Ministry issue only.' : undefined));

// Hufflepuffs get 10% off at Honeydukes.
shops?.priceModifier((player, shop, _item, price) => (shop.id === 'honeydukes' && player.data.school.house === 'Hufflepuff' ? price * 0.9 : price));

// A cauldron that fills its shop's shelves.
shops?.addStock('pippins', 'edurus_potion', 3, coins(2));
```

| Export | What it does |
| --- | --- |
| `list()`, `get(id)` | Every shop, or one, as a plain copy: kind, owner, staff, stock, the "we buy" list, the till |
| `rankOf(player, id)` | -1 nobody, 0 assistant, 1 shopkeeper, 2 manager, 3 Proprietor or boss |
| `open(player, id, tab?)` | Opens the counter on their screen from anywhere |
| `addStock(id, item, count, price?)`, `removeStock(id, item, count)`, `setPrice(id, item, price)` | Change the shelves |
| `addCatalogue(id, { label, items, template? })` | Add lines to a Ministry price list (or start a new one) from another resource. Prices the owner already set are left alone. Returns how many lines were new |
| `payTill(id, amount, reason)` | Pay into a till (or take from it, with a negative amount) |
| `canBuy(check)` | Return a reason to stop a sale |
| `priceModifier(fn)` | Change what a customer pays |

Events on the bus: `shop:purchased` (player, shopId, lines, total), `shop:sold` (player, shopId, item, count, total) and `shop:deedChanged` (shopId, owner, previous).
