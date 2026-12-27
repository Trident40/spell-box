# sb-crime

The wrong side of wizarding law. Illicit ingredients and potions, fences who buy and sell them in back alleys, binding ropes, robbery and smuggling runs. Everything it does leaves a trail for [sb-auror](../sb-auror): contraband shows up in a search, and crimes turn into reports in the Auror Office.

It's optional, and it does nothing until staff put the first fence down. It needs sb-core and sb-ui. Ropes, robbery and crime reports need [sb-auror](../sb-auror) running. The hands-on options live on sb-3rdeye, with a chat command for each as a fallback.

**Adults only.** Out of the box only graduated characters can take part. Students can't deal, brew, tie anyone up, be tied up, rob or run crates, and they can't drink the potions. Set `adultsOnly` to `false` if your server wants it otherwise. Aurors and the Patrol can't take part while they're on duty.

## Contraband

Twelve illicit goods ship with the module, each with a Ministry class. Class A is the worst.

| | Class | A fence pays | A fence sells it for |
| --- | --- | --- | --- |
| Dried Billywig Stings | C | 10 Sickles | 1 Galleon |
| Doxy Venom | C | 1 Galleon | 2 Galleons |
| Essence of Nightshade | C | 1 Galleon | 2 Galleons |
| Venomous Tentacula Seeds | C | 2 Galleons | 3 Galleons 8 Sickles |
| Occamy Eggshell | B | 4 Galleons | 6 Galleons |
| Acromantula Venom | B | 6 Galleons | 9 Galleons |
| Billywig Fizz (brewed) | C | 3 Galleons | |
| Bootleg Felix Felicis (brewed) | B | 16 Galleons | |
| Draught of Living Death (brewed) | A | 26 Galleons | |
| Erumpent Horn | B | 25 Galleons | |
| Cursed Artefact | A | 40 Galleons | 60 Galleons |
| Hand of Glory | A | 60 Galleons | 90 Galleons |

Change the list, the classes and the prices under `goods` in `config/crime.json`. Any other resource can flag its own items too, with `getCrime().flag()` or straight on the Office with `getAuror().contraband.flag()`.

When an officer searches someone, contraband is at the top of the list with a warning mark and its class, and one row seizes the lot.

## Setting it up

Nothing is placed by default. Staff with `admin.crime` stand where they want something and type:

```
/crimeplace fence <id> [label]        a fence: buys, sells and hands out smuggling runs
/crimeplace still <id> [label]        a hidden cauldron
/crimeplace gather <id> <item>        a spot where a raw ingredient can be picked
/crimeplace drop <id> [label]         where smuggled crates are delivered
/crimeplace remove <id>
/crimeplace list
/crimeplace market                    what fences are paying right now
```

Each place gets a 3rd eye zone. A smuggling run needs at least one drop point well away from the fence (30 m by default).

## Fences

Hold the 3rd eye on a fence and pick **Have a quiet word**, or stand there and type `/fence`. The counter has two pages, **They buy** and **They sell** (keys `1` and `2`, `Esc` closes).

- **Prices drop as more is sold.** Every one sold makes the next worth 4% less, down to 35% of the full price. The market is shared by the whole server and remembered over restarts. It recovers at six sales an hour. The counter shows what they're paying right now and what a stack fetches in total.
- **Fences take turns.** With more than one fence placed, only `openAtOnce` of them deal at a time, and the dealing moves on every `rotateMinutes`. Set `hours` to keep them to the night.
- **They sell** binding ropes and the raw goods with a `sell` price. Finished potions have to be brewed.
- Coin goes through the purse with a reason on the ledger, like every other payment.
- Now and then a deal gets noticed and the Office gets a report (`reportChance`, 5%).

## Gathering and brewing

A gather spot gives one or two of its ingredient after a short progress bar, then it's picked clean for that character for five minutes. `/gather` does the same as the 3rd eye option.

At a hidden cauldron (**Use the cauldron**, or `/brew`) the page lists the recipes and what you're holding for each. Light the fire and stay close: when the timer runs out the ingredients are used up and the bottles land in your satchel. Each recipe has a chance of being ruined, which costs the ingredients and gives nothing. Walk away, or press **Leave it**, and nothing is used.

| Recipe | Needs | Time | Ruined |
| --- | --- | --- | --- |
| Billywig Fizz | 2 Dried Billywig Stings | 30 s | 10% |
| Bootleg Felix Felicis | 1 Occamy Eggshell, 1 Venomous Tentacula Seeds | 60 s | 25% |
| Draught of Living Death | 2 Essence of Nightshade, 1 Acromantula Venom | 90 s | 30% |

Drinking one gives a line of flavour text. Game effects are off by default because the game's effect names aren't documented. If you know one that works on your server, name it under `brewing.effects` and sb-crime applies it for the seconds you give.

## Binding ropes

A **Binding Rope** is bought from a fence and used up when it ties someone. Hold the 3rd eye on a character and pick **Tie them up**, or `/tie <id>`.

Nobody gets tied up out of the blue:

- The other character is **asked**, and has 20 seconds to say yes. No answer is a no, and no rope is used.
- The question is skipped when they have their **hands up** (**Y**, or `/yield`, which lasts two minutes or until they press it again), or when they've been knocked down.
- Set `restraint.allowForce` to `true` if your server wants ropes to work on anyone.

A rope uses sb-auror's restraint, so a roped character can't walk, cast or open their satchel, and can struggle with **Space** the same way. It differs from Incarcerous in three ways: it falls away by itself after five minutes, anyone can cut it (**Cut them loose**, or `/untie <id>`), and it doesn't give anyone an officer's powers.

The limits, all in `config/crime.json`:

| | Default |
| --- | --- |
| Longest anyone stays roped | 5 minutes |
| Wait before the same character can tie someone again | 10 minutes |
| After the rope comes off, nobody can tie them again for | 30 minutes |
| Places where ropes and robbery don't work | Hogwarts (any region with `hogwarts` or `hog_` in its name) |

Tying someone who agreed to it isn't a crime. Tying someone who had their hands up or was down files an "unlawful binding" report.

## Robbery

With someone roped, **Go through their satchel** (or `/rob <id>`) opens a menu of what can be taken:

- **Coin**, once: half their purse at most, and never more than 15 Galleons.
- **Two items** at most. Wands, papers, clothes and gear can't be taken.
- The same victim can't be robbed again by anyone for two hours, or by the same robber for a day. The robber waits 20 minutes before robbing anyone else.
- It only works on a rope. Someone an Auror has tied up isn't fair game.

The victim is told what they lost, staff see it in the sb-admin activity log, and the Office gets a robbery report with a description of the robber.

## Smuggling

At a fence, **Ask about a delivery** (or `/smuggle`) hands over a **Sealed Crate** and names a drop point. A marker goes on the map and a timer on the tracker. Carry it there inside eight minutes and **Hand over the crate** (or `/smuggle` again at the drop) for 12 Galleons plus 4 Sickles for every 100 m between the two, 40 Galleons at most.

- The crate is contraband. An officer who searches the runner sees it and can seize it, which ends the run.
- 90 seconds in, there's an even chance somebody talks: officers on duty get a report and a marker where the runner was at that moment.
- Late, or without the crate, the run fails and nothing is paid. There's a 20 minute wait between runs either way.
- A crate left over after a disconnect or restart is removed at the next login.

## What the Office sees

Every crime report carries what happened, where, when and what a witness could say: "A witch with red hair", never a name. Officers work them on the **Investigations** page of the Auror Office.

sb-crime also adds six charges for officers to pick, unless your `auror.json` already has a charge with the same id: possession of Non-Tradeable Goods, trading in them, brewing illicit potions, smuggling, unlawfully binding a witch or wizard, and robbery.

## Keys

| Key | Does | Change it |
| --- | --- | --- |
| **Y** | Hands up, and down again. | Controls, or `restraint.yieldKey` in `crime.json` |
| `1` `2`, Esc | At a fence: switch pages, close. | |

## Config

`config/crime.json` is written the first time the server starts. The ones you'll most likely touch are here.

| Setting | Default | What it does |
| --- | --- | --- |
| `adultsOnly` | `true` | Only graduated characters take part. |
| `blockOnDuty` | `true` | Officers on duty can't take part. |
| `safeZones.regions` | `["hogwarts", "hog_"]` | No ropes or robbery where the region name contains one of these. |
| `goods` | 12 goods | What's illegal, its class, and what fences pay and charge. |
| `fences.rotateMinutes` / `openAtOnce` / `hours` | `45` / `1` / all day | When and where fences deal. |
| `fences.dropPerSale` / `floor` / `recoverPerHour` | `0.04` / `0.35` / `6` | How the market moves. |
| `brewing.recipes` | 3 recipes | What goes in, how long it takes, how often it's ruined. |
| `restraint.maxSeconds` / `cooldownSeconds` / `protectMinutes` | `300` / `600` / `30` | The rope limits. |
| `restraint.allowForce` | `false` | Ropes work without asking. |
| `robbery.maxCoin` / `maxCoinShare` / `maxItems` | `"15g"` / `0.5` / `2` | The most one robbery takes. |
| `smuggling.pay` / `minutes` / `tipChance` | `"12g"` / `8` / `0.5` | The run. |

Every part has its own `enabled` switch (`gather`, `brewing`, `fences`, `restraint`, `robbery`, `smuggling`).

## For developers

```ts
import { getCrime } from '@spellbox/sdk';

const crime = getCrime();   // undefined when sb-crime isn't running
crime?.flag('demiguise_pelt', 2, { value: coins(8) });   // Class B, and fences pay 8 Galleons
```

The export has `allowed`, `inSafeZone`, `flag`, `isContraband`, `goods`, `priceOf`, `fences`, `tie` and `smuggling`.

`getCrime()` from `@spellbox/sdk` flags your own items, reads the market and tells you whether a character is allowed to take part. Events on the bus: `crime:robbed`, `crime:brewed`, `crime:fenced`, `crime:smuggled`.

Two migrations come with it and run on their own: `001_places` (the fences, cauldrons, gather spots and drop points) and `002_market` (how much of each thing has been sold lately). Cooldowns live on the character, under the `crime` metadata key.
