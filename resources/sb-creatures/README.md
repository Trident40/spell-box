# sb-creatures

Look after a creature at its pen, calm it when it gets restless, and tame the wild ones out in the world. Stand within three metres of a pen and use `/creature` to check how much food it has left, how well groomed it is and how calm it is. All three meters start at 100%. Food runs out in four hours, grooming in eight and calm in six, even while the pen is empty.

## Care

With `sb-3rdeye`, look at the pen and choose an action. The commands work with or without it.

| Command | What happens |
| --- | --- |
| `/creature feed` | Uses one bag of `creature_feed` and fills the food meter. |
| `/creature groom` | Fills the grooming meter. |
| `/creature muck` | Cleans the pen. |

| `/creature calm` | Starts the key game. Win it and the calm meter fills. |

Stay by the pen for the four seconds it takes to finish. Only one person can work at a pen at a time. Wait one minute before repeating the same task there. With `sb-leveling`, each task awards 2 XP, up to 20 XP per character per hour before modifiers.

## The key game

Calming and taming are a little game of nerve. A ring closes around a key (W, A, S or D by default) and you press that key before the ring shuts. Get through the run and the creature trusts you. Slip too often and it has had enough. Esc backs away with no harm done.

- The order is rolled fresh every time, and never the same key three times running, so there is nothing to memorise or macro.
- A trust bar fills with every key you get right, a streak counts them while you don't slip, and paw prints show the slips you have left.
- Your character stands still while the game is up. The keys go to the game, not to your legs.
- Each species has a level. A Puffskein is `gentle` (5 keys, plenty of time, 2 slips allowed). A Graphorn is `fierce` (12 keys, fast, 1 slip). Young creatures take after their parents.
- The page plays the run and the server marks it again from the key presses before anything is handed out. Walk away mid-run and nothing happens, good or bad.

Lose at a pen and the creature stays unsettled for a minute. Calming awards 4 XP with `sb-leveling`.

## Wild creatures

Staff can mark a wild ground with `/creatureplace wild Hippogriff`. One wild creature of that species roams within 15 metres of the spot whenever a player is around. Get within 8 metres of it and use `/creature tame`, or look at it with `sb-3rdeye` and pick **Tame the creature**. It holds still while you play.

- **Win** and it walks with you for 10 minutes, then wanders off home. You get 10 XP, and the character's `creaturesTamed` count goes up by one.
- **Lose** and it bolts. Either way a new one turns up at the ground 5 minutes later.
- One creature can walk with you at a time. Nobody can catch a wild one with the Nab-Sack.

## Set up a pen

Start `sb-creatures` after `sb-core` and `sb-ui`. Give staff the `admin.creatures` permission.

1. Stand where the animal should appear. Try `/creatureplace pen Puffskein`. An unknown species brings up the game's list of species.
2. Use `/creatureplace list` to see the pen and wild ground IDs and locations.
3. Use `/creatureplace remove <id>` to take a pen or a wild ground away.

Make feed available in a shop or have an administrator with `admin.items` use `/giveitem 7 creature_feed 3` to give three bags to player 7. One bag weighs 250 g by default.

One animal appears when a player comes within 50 metres in the same area and virtual world. It disappears when the last visitor leaves. Players cannot capture it. The pen and its care times stay in `sb_creatures_pens` across restarts.

## Server settings

The first start writes `config/creatures.json`. Missing settings inherit these defaults. Your file stays as you wrote it.

```json
{
  "spawnRadius": 5000,
  "reach": 300,
  "hungerHours": 4,
  "groomingHours": 8,
  "careSeconds": 4,
  "cooldownSeconds": 60,
  "xp": { "amount": 2, "hourlyCap": 20 },
  "feedItem": "creature_feed",
  "minigame": {
    "enabled": true,
    "keys": ["w", "a", "s", "d"],
    "levels": {
      "gentle": { "prompts": 5, "ms": 1700, "misses": 2 },
      "steady": { "prompts": 7, "ms": 1350, "misses": 2 },
      "wary": { "prompts": 9, "ms": 1100, "misses": 1 },
      "fierce": { "prompts": 12, "ms": 900, "misses": 1 }
    },
    "default": "steady",
    "species": { "Puffskein": "gentle", "Hippogriff": "wary", "Graphorn": "fierce" }
  },
  "calm": { "hours": 6, "xp": 4 },
  "wild": { "roam": 1500, "reach": 800, "followMinutes": 10, "respawnMinutes": 5, "xp": 10, "maxAlive": 20 }
}
```

The key game:

- `minigame.enabled`: set it to `false` and calming and taming use the plain progress bar instead.
- `minigame.keys`: two to eight keys. A lowercase letter, a digit, `up`, `down`, `left`, `right` or `space`. `["up", "down", "left", "right"]` gives you the arrow keys.
- `minigame.levels`: `prompts` is how many keys a run has, `ms` how long each one waits, `misses` how many slips are forgiven. Add your own levels beside ours, or change ours.
- `minigame.species`: which level a species plays at. Anything not listed uses `minigame.default`. The full default list is in the file the first start writes.
- `misses` has to be lower than `prompts`, so a run can't be won without pressing anything.
- `wild.roam` can't be larger than `spawnRadius`, and `wild.maxAlive` caps how many wild creatures are out at once across the whole server.
- `wild.followMinutes`: `0` means a tamed creature stays put for a moment instead of walking with you.

A `creatures.json` from before the key game keeps working. The new settings just take their defaults.

Distances use centimetres. Keep `reach` within `spawnRadius`. Set `xp.amount` to `0` to turn off care XP. If you change `feedItem`, use an existing item ID.

To sell feed for one Sickle, add `"creature_feed": "1s"` to `catalogues.hogwarts_kitchens.items` in `sb-shops/config/shops.json`. Start the pens before the shops. Reload the shops and use `/shopadmin restock <id> hogwarts_kitchens` at an existing Ministry shop.

Placing pens and showing animals require ArcaneMP 1.20.0 or newer. On older servers you can still tend saved pens, check meters and run rounds. Animals are tame and idle within 150 cm of the pen. Movement commands can take them outside that area. The game API has no switch for invulnerability or aggression.

## Keeper rounds

With `sb-jobs`, each pen adds a stop to the `pens` pool of `creature_keeper`. Existing stops stay in place. If the job exists without a route, the module supplies a one-stop check worth one Galleon. Job rounds and hands-on care are separate. Completing a round does not spend feed or refill the meters.

## For other resources

```ts
import { getCreatures, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();
const creatures = getCreatures();
creatures?.pens();   // every pen with its hunger, grooming and calm meters
creatures?.wilds();  // every wild ground: roaming, following or away

// Run the key game for something of your own. Resolves 'won', 'lost' or 'cancelled'.
const outcome = await creatures?.play(player, { title: 'Shear the Graphorn', species: 'Graphorn' });

// Hand out your own rewards when somebody tames or calms.
sb.on('creatures:tamed', (player, { species, count }) => { /* wool, a badge, a job step */ });
sb.on('creatures:calmed', (player, { id, species }) => {});
```

`play` takes `level` instead of `species` if you want to name a level from `creatures.json` yourself.
