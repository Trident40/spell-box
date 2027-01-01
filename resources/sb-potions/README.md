# sb-potions

Herbology and Potions in one resource. Players grow plants in herb plots, gather what grows wild, and brew at cauldrons. The potions actually do something when you drink them, and everything that comes out of a plot or a cauldron is an ordinary item, so it can be sold, traded, stolen or handed to a patient.

It's optional. Leave it out and nothing else minds. Put it in and `sb-shops`, `sb-3rdeye`, `sb-leveling` and `sb-school` all pick it up by themselves.

Start it after `sb-core` and `sb-ui`.

## How it plays

**Growing.** Stand at a herb plot and use `/garden` (or look at it with the 3rd eye). Pick a seed and it goes in the ground. About 40% of the way along the plant gets thirsty: water it before it's fully grown and you get the full harvest, forget and you get one less. Dragon dung makes what's left of the growing go twice as fast. Mooncalf dung is gentler on the clock but gives one more at harvest. A ripe plant is yours alone for 30 minutes, then anybody may pick it, and after three hours it withers. Sometimes a harvest gives a seed back.

Plots come in three sizes. Dittany is happy in a small pot. A Mandrake wants a large one and an Adept to plant it. One character can have six plants in the ground at a time.

**Foraging.** Staff mark spots where something grows wild. `/forage` there gives one or two, then the spot needs ten minutes before it gives to you again.

**Brewing.** Stand at a cauldron and use `/brew`. Pick a recipe, choose one to three batches (each extra batch adds half the time) and the ingredients go in. You can walk off while it's on the fire. Come back to bottle it. A character can have two cauldrons going at once, and a batch is yours: nobody else can bottle it.

**Getting better at it.** Potions and Herbology each have five ranks: Novice, Apprentice, Journeyman, Adept, Master. You earn points by brewing, by harvesting and by passing Potions and Herbology lessons at school. Harder plants and recipes ask for a rank, and a higher rank now and then gives one bottle or one leaf more. `/potions` shows your ranks and everything you have growing, brewing and at work.

**Drinking.** Use a potion from the satchel. With `sb-3rdeye` you can also look at someone and offer them one. They get asked first.

## What ships

Eleven plants: Dittany, Knotgrass, Mallowsweet, Daisy, Valerian, Shrivelfig, Fluxweed, Asphodel, Hellebore, Chinese Chomping Cabbage and Mandrake.

Sixteen recipes:

| Potion | Rank | What it does |
| --- | --- | --- |
| Wiggenweld Potion | Novice | 60% of your health back. Treats wounds |
| Pepperup Potion | Novice | Steam from the ears, a little health. Treats colds |
| Shrinking Solution | Novice | Rather smaller for two minutes |
| Antidote to Common Poisons | Novice | A little health. Treats poison |
| Edurus Potion | Apprentice | Half the harm for a minute |
| Maxima Potion | Apprentice | Half as much again behind your spells for a minute |
| Sleeping Draught | Apprentice | Out cold for 20 seconds |
| Essence of Dittany | Apprentice | All your health back. Treats wounds, burns and bleeding |
| Blood-Replenishing Potion | Journeyman | 40% health. Treats bleeding |
| Focus Potion | Journeyman | The game's own Focus effect for 45 seconds |
| Invisibility Potion | Journeyman | Unseen for 30 seconds |
| Draught of Peace | Journeyman | Treats panic and shock |
| Thunderbrew | Adept | The game's own Thunderbrew for 30 seconds |
| Skele-Gro | Adept | A little health. Treats broken bones |
| Mandrake Restorative Draught | Master | All your health back. Treats petrification and curses |
| Felix Felicis | Master | A quarter more `sb-leveling` XP for ten minutes |

The ingredients that don't grow (Horklump juice, Ashwinder eggs, leech juice and the rest) come from the apothecary or from foraging spots.

## Setting it up in game

Everything is placed by staff with the `admin.potions` permission, standing where it should go:

| Command | What it does |
| --- | --- |
| `/potionplace plot [small\|medium\|large]` | A herb plot (medium when you don't say) |
| `/potionplace cauldron [name]` | A cauldron, with a name that floats over it |
| `/potionplace forage <item>` | A spot where that item can be gathered |
| `/potionplace list` | Everything placed, with its id |
| `/potionplace remove <id>` | Takes one away |

Every place gets a floating name so players can find it. Plots show what is growing and whether it's thirsty or ripe.

## Shops

With `sb-shops` running, the apothecary's price list gains the ingredients and a shelf of potions, and there's a new shop template, **Dogweed and Deathcap**, that sells seeds and fertiliser. Prices you've already set are never touched. A Ministry shop that was opened before only restocks what was on its list that day, so run `/shopadmin restock <shop> apothecary` once to fill the new lines in.

Brewers can sell what they make through any trade or deed shop, same as any other item.

## St Mungo's

With `sb-stmungos` running, every potion that heals goes on the Healers' list of remedies by itself, so a Healer carrying a Wiggenweld or an Essence of Dittany can treat with it. Essence of Dittany, Blood-Replenishing Potion and the Mandrake Restorative Draught can also bring round someone who has fallen (`revive` on the potion's `heal` effect says how much health they stand up with). A remedy you list yourself in `stmungos.json` wins over ours.

## Config

`config/potions.json` is written on first start. The plants, recipes, potions and items ship underneath it, so an update can bring new ones without touching your file. To change one, write it under `plants`, `recipes`, `potions` or `items` with the same name and yours wins. `false` removes it. `"shipped": false` drops everything that ships and leaves only yours.

| Key | Default | What it is |
| --- | --- | --- |
| `reach` | 300 | How close you stand to a place, in cm |
| `labels` | true | Floating names over plots, cauldrons and spots |
| `art.cdn` | the hogwarts-icons CDN | Where the growth and cauldron pictures come from. `""` draws our own |
| `garden.maxPlots` | 6 | Plants one character can have in the ground |
| `garden.speed` | 1 | 2 grows everything twice as fast |
| `garden.thirstyAt` | 0.4 | How far along a plant gets thirsty |
| `garden.parchedLoss` | 1 | What an unwatered plant gives less of |
| `garden.claimMinutes` | 30 | How long a ripe plant is its planter's alone |
| `garden.witherMinutes` | 180 | How long a ripe plant stands before it withers. 0 is never |
| `garden.seedBack` | 0.35 | Chance a harvest gives a seed back |
| `fertilisers` | dragon dung, mooncalf dung | `speed` and `bonus` per item |
| `brewing.maxBrews` | 2 | Cauldrons one character can have on the fire |
| `brewing.maxBatches` | 3 | Batches in one go |
| `brewing.speed` | 1 | 2 brews everything twice as fast |
| `brewing.bonusPerRank` | 0.05 | Chance of one bottle more, per rank |
| `forage` | 4 s, 10 min, 1 to 2 | `seconds`, `cooldownMinutes`, `min`, `max` |
| `drinkSeconds` | 2 | How long a potion takes to drink |
| `skill.ranks` | 0, 30, 90, 210, 450 | Points where each rank starts |
| `skill.brew` / `harvest` / `lesson` | 10 / 6 / 15 | Points for a batch, a harvest, a lesson |
| `xp.brew` / `harvest` / `hourlyCap` | 6 / 3 / 60 | `sb-leveling` XP |

A potion is a list of effects:

```json
"potions": {
  "firewhisky_tonic": {
    "effects": [
      { "type": "heal", "percent": 20 },
      { "type": "damageGiven", "multiplier": 1.2, "seconds": 30 },
      { "type": "cure", "tags": ["cold"] }
    ]
  }
}
```

The kinds are `heal`, `native` (one of the game's own timed potion effects, by name), `damageTaken`, `damageGiven`, `invisible`, `scale`, `sleep`, `activity`, `skin`, `xp` and `cure`. `cure` does nothing to the body. It says what the potion treats, which is what a hospital resource listens for.

## For other resources

```ts
import { getPotions, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();
const potions = getPotions(); // undefined when sb-potions isn't running

// Which potions mend a broken bone?
potions?.treats('bones'); // [{ item: 'skele_gro', cures: ['bones'], ... }]

// A healer gives a patient a bottle out of their own satchel.
await potions?.administer(healer, patient, 'skele_gro');

// Or the ward has its own stock: just the effect, no bottle.
await potions?.apply(patient, 'skele_gro', { by: healer });

// Know when somebody has been treated, however the potion reached them.
sb.on('potions:cured', (player, tags, item, by) => {
  if (tags.includes('bones')) mendBones(player);
});
```

| Export | What it does |
| --- | --- |
| `list()`, `get(item)`, `treats(tag)` | Potions as plain copies: effects, what they cure, the recipe that makes them |
| `recipes()`, `plants()` | Everything that can be brewed and grown |
| `apply(target, item, { by? })` | The potion takes hold. Nothing is taken from anyone |
| `administer(from, target, item)` | Takes one bottle from `from` and gives the effect to `target`. The bottle goes back when it can't work |
| `drink(player, item)` | What using it from the satchel does. True when it was drunk |
| `active(player)`, `clear(player, item?)` | Potions at work on someone, and ending them early |
| `skill(player, craft)`, `addSkill(player, craft, points)` | Ranks in `'potions'` and `'herbology'` |
| `definePotion(item, potion)`, `defineRecipe(id, recipe)`, `definePlant(id, plant)` | Add your own. The items must exist first (`sb.items.define`) |
| `registerEffect(type, handler)` | A new kind of effect. Return a function and it runs when the effect ends |

So a creature resource can define `unicorn_hair` as an item and a recipe that uses it, and it turns up in every cauldron. Do it inside `onPotions(sb, (potions) => { ... })` and it doesn't matter which of you starts first, or if sb-potions restarts.

Events on the bus: `potions:ready` (sb-potions has started), `potions:brewed` (player, recipe, item, count), `potions:harvested` (player, plant, item, count), `potions:drunk` (player, item, by) and `potions:cured` (player, tags, item, by). `by` is whoever gave it, or null when they drank it themselves.

## Thanks

The plant and cauldron pictures on the two screens, and the item pictures, come from [hogwarts-icons](https://github.com/denizwp/hogwarts-icons) by [denizwp](https://github.com/denizwp). They load from denizwp's CDN when a screen opens and aren't part of this repo. When a picture is missing, or you set `art.cdn` to `""`, the screens draw their own.
