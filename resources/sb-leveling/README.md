# sb-leveling

Every character has a level, 1 to 100, and the only way up is to actually play. Not sit there. Play.

Each minute Spell-Box checks whether you were really around for it, and if you were, you get XP for it. With the default config that's about 4 hours of play to level 10, a day and a bit to 25, around 120 hours to 50 and 500 hours to the top. Early levels come quick so new players feel it straight away; the last ones are for the people who basically live on your server.

When you level up you get a proper moment for it: a gold sigil draws itself across the screen, the number lands with a burst of sparks and a little glass-bell chime, the camera glows gold for a second, and everyone standing near you sees a burst of magic go off around you. Every tenth level is a milestone and goes bigger (with your house colours in the light). Hitting a new title (Novice, Apprentice, Adept and so on) gets its own stamp.

Press **L** (players can move it in the game's Controls) or type `/level` for your own page: your level, title, how far to the next one, how long you've played, what you've earned this visit, the title ladder and a Hall of Fame (with titles, and your own place even when you're not in the top ten). Keys `1` `2` `3` (or the arrow keys) switch tabs, `Esc` or the key that opened it closes it. The page keeps itself up to date while it's open.

## How AFK farming is stopped

This was the important bit. Every minute is judged on two kinds of signal:

- **Real ones**: talking on voice, a chat line, a command, casting, using an item, opening a door or chest, looting, an emote, brewing, tending a herb plot, reading a letter, a lesson, a fight, and typing or clicking in any Spell-Box screen (the satchel, a shop, a menu). A mouse jiggler can't fake these.
- **Light ones**: walking about (the server checks your position itself) and looking around (the camera turning).

A minute with a real signal always counts. A minute with only light signals counts as long as you've done something real in the last 15 minutes (`afk.proofMinutes`). So someone flying around exploring keeps earning, but auto-walk into a wall, running in circles, a weighted key or a jiggler stops paying after a few minutes. Three quiet minutes (`afk.awayAfterMinutes`) and you're marked **away**, which shows on your XP bar. Do anything real and you're back instantly.

Voice has one exception: a mic left open next to a television or music talks for the whole minute, every minute, with nothing else going on. After `afk.proofMinutes` of that in a row the voice stops counting, until they do anything else. Ordinary conversation, with its pauses, is never affected.

A client is only believed as the sole witness for so long. If for 30 minutes in a row (`afk.trustMinutes`) the only sign of life is the client itself saying "I clicked something", with no chat line, no command, no cast, not a step taken and no voice heard by the server, its word stops counting until the server sees something itself. That is what stops a modified client that just sends reports. (One that also walks its character about is not caught: wandering for half an hour without casting is ordinary play, and explorers shouldn't pay for it.)

## XP from jobs, lessons and other things

Other resources can give XP with a reason, and anything a player can repeat comes with an hourly cap per source, so one task can't be ground to the top. When a cap is reached the note above the bar says **No XP this time**. Server owners can set their own numbers:

```json
"xpCaps": { "sources": { "sb-jobs:rounds": 300 }, "total": 900 }
```

`sources` wins over what the resource asks for (`0` uncaps it); `total` is a ceiling over all capped sources together, per character per hour. Time XP is never capped.

The client sends a small report once a minute (look, movement, voice, actions), but movement only counts when the server saw you move too, numbers are clamped, and reports are rate-limited. Commands, item use, lessons and the game's own events (doors, loot, casts, fights) are seen by the server directly.

## The game's own level

The game has its own level and XP bar, and it shows up in places (the pause menu, health). With `native.mirror` on (the default) Spell-Box puts your level on it too, spread over the game's shorter ladder, so a level 100 character is at the game's top level and their health grows as they level. The game's own level-up banner is kept quiet so ours is the one you see.

## Config

`config/leveling.json` (written with the defaults on first start):

| Setting | Default | What it does |
| --- | --- | --- |
| `maxLevel` | `100` | The top level. |
| `hoursToMax` | `500` | Hours of active play from level 1 to the top. |
| `curve` | `2` | How steep the climb is. `1` makes every level take as long; higher makes early levels quicker and late ones longer. |
| `xpPerMinute` | `10` | XP for each active minute. |
| `titles` | Fledgling (1) ... Legendary (100) | Titles by the level they start at. |
| `afk.awayAfterMinutes` | `3` | Quiet minutes before you're marked away. |
| `afk.proofMinutes` | `15` | How long walking and looking keep counting after your last real action. |
| `afk.lookSeconds` | `4` | Seconds of camera movement in a minute that count as looking around. |
| `afk.moveMetres` | `3` | How far you have to move in a minute for it to count. |
| `afk.trustMinutes` | `30` | Minutes in a row a client is believed when it's the only one saying its player did something. |
| `xpCaps.sources` | `{}` | Your own hourly cap for one XP source, by name. |
| `xpCaps.total` | `0` | Hourly ceiling over all capped sources together. `0` for none. |
| `native.mirror` | `true` | Show the level on the game's own level and XP bar too. |
| `celebration.effect` | `"auto"` | The burst everyone nearby sees. `"auto"` picks a magic effect from the game's catalog, `""` turns it off, or put an effect path. Use `/levelfx list` and `/levelfx <number>` to try them. |
| `celebration.effectScale` | `1` | Size of that burst (milestones are bigger anyway). |
| `celebration.sound` | `""` | A game sound event played where you stand, heard nearby. |
| `celebration.chime` | `0.6` | Volume of the level-up chime on your screen (0 to 1). |
| `celebration.announceEvery` | `10` | Tell the whole server in chat when someone reaches a multiple of this. `0` for never. |
| `celebration.glow` | `true` | The gold camera glow. |
| `bar` | `true` | The thin XP bar along the bottom of the screen. |
| `rewards` | `{}` | Rewards by level, see below. |

Rewards look like this:

```json
"rewards": {
  "10": { "purse": "5g", "message": "The Ministry has heard of you." },
  "25": { "items": { "chocolate_frog": 3 } },
  "50": { "gringotts": "100g" }
}
```

They're given once, when the level is reached, and each one is listed on the level-up screen.

## Commands

| Command | Who | Does |
| --- | --- | --- |
| `/level` | everyone | Your level page |
| `/leveltop` | everyone | The top ten in chat |
| `/givexp <id> <amount> [reason]` | `admin.leveling` | Give XP (negative takes it away) |
| `/setlevel <id> <level>` | `admin.leveling` | Put someone at the start of a level |
| `/levelfx [list \| <number> \| <path>]` | `admin.leveling` | Play the level-up on yourself, with any effect from the game's catalog |

Admins have `admin.leveling` already (`admin.*`).

## Jobs that need a level

Any job or gang in sb-core's `jobs.json` can ask for one:

```json
"curse_breaker": { "label": "Curse-Breaker", "open": true, "requires": { "stage": "graduate", "level": 20 }, "grades": { ... } }
```

## For developers

The level is stored on the character (metadata key `leveling`: `{ level, xp, minutes }`), and there's a leaderboard table `sb_leveling` for lookups and the Hall of Fame.

To keep the once-a-minute check cheap, time XP goes onto the character every five minutes rather than every minute (rewriting the character re-sends all of it to their client and queues a save). A level change, XP from `addXp` and staff changes go on at once, so `level` in metadata is always current for job requirements. The leaderboard row is written when they leave and the next load takes whichever is further along, so logging out between batches loses nothing. Always read XP through `getLeveling().get(player)`, not from metadata.

```ts
import { getLeveling } from '@spellbox/sdk';

const leveling = getLeveling();

// Give XP for something your resource does. It goes through modifiers and plays the level-up if they cross one.
leveling?.addXp(player, 250, 'Delivered the owl post');

// Anything a player can repeat: name the source and cap it per hour.
const r = leveling?.addXp(player, 40, player.t('jobs.round.done'), { source: 'sb-jobs:rounds', hourlyCap: 300 });
// r.gained is what landed, r.capped says the cap held some back, r.capLeft what's left this hour.
leveling?.xpLeft(player, 'sb-jobs:rounds', 300);   // ask before they start
leveling?.touch(player);                           // they did something in your lesson or job: counts as active

// Double XP weekend.
const stop = leveling?.addModifier((player, amount) => amount * 2);

// Unlock something at a level, and say so on the level-up screen.
leveling?.onLevelUp((player, level) => {
  if (level === 30) { player.items.add('apparition_licence', 1); return 'You can now sit your Apparition test'; }
});

leveling?.get(player);         // { level, xp, into, needed, progress, title, next, activeMinutes, away, ... }
await leveling?.top(10);       // the Hall of Fame
await leveling?.lookup('AB12CD34'); // anyone's level, online or not
```

Events on the bus: `player:xpGained`, `player:levelChanged` and `player:awayChanged`. On the client, `Imports.get('sb-leveling').leveling.get()` gives you the level this player last heard about.
