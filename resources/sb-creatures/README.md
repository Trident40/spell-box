# sb-creatures

Look after a creature at its pen. Stand within three metres and use `/creature` to check how much food it has left and how well groomed it is. Both meters start at 100%. Food runs out in four hours and grooming drops to zero in eight hours, even while the pen is empty.

## Care

With `sb-3rdeye`, look at the pen and choose an action. The commands work with or without it.

| Command | What happens |
| --- | --- |
| `/creature feed` | Uses one bag of `creature_feed` and fills the food meter. |
| `/creature groom` | Fills the grooming meter. |
| `/creature muck` | Cleans the pen. |

Stay by the pen for the four seconds it takes to finish. Only one person can work at a pen at a time. Wait one minute before repeating the same task there. With `sb-leveling`, each task awards 2 XP, up to 20 XP per character per hour before modifiers.

## Set up a pen

Start `sb-creatures` after `sb-core` and `sb-ui`. Give staff the `admin.creatures` permission.

1. Stand where the animal should appear. Try `/creatureplace pen Puffskein`. An unknown species brings up the game's list of species.
2. Use `/creatureplace list` to see the pen IDs and locations.
3. Use `/creatureplace remove <id>` to take a pen away.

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
  "feedItem": "creature_feed"
}
```

Distances use centimetres. Keep `reach` within `spawnRadius`. Set `xp.amount` to `0` to turn off care XP. If you change `feedItem`, use an existing item ID.

To sell feed for one Sickle, add `"creature_feed": "1s"` to `catalogues.hogwarts_kitchens.items` in `sb-shops/config/shops.json`. Start the pens before the shops. Reload the shops and use `/shopadmin restock <id> hogwarts_kitchens` at an existing Ministry shop.

Placing pens and showing animals require ArcaneMP 1.20.0 or newer. On older servers you can still tend saved pens, check meters and run rounds. Animals are tame and idle within 150 cm of the pen. Movement commands can take them outside that area. The game API has no switch for invulnerability or aggression.

## Keeper rounds

With `sb-jobs`, each pen adds a stop to the `pens` pool of `creature_keeper`. Existing stops stay in place. If the job exists without a route, the module supplies a one-stop check worth one Galleon. Job rounds and hands-on care are separate. Completing a round does not spend feed or refill the meters.

Server scripts can read the current pens and meters with `getCreatures()?.pens()` from `@spellbox/sdk`.
