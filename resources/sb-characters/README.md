# sb-characters

Character select and creation. When someone joins (or types `/logout`) they get a full-screen page with their characters as cards, with the one they played last already picked. They can pick one (arrow keys, number keys or the mouse), delete one (it asks twice: press ✕ or `Delete`, then again before the fuse burns down), or make a new one in four steps: who they are, their look, the Sorting, and their Hogwarts letter (or a Ministry letter, if your server lets mature students skip school). *Accept & begin* goes straight on to where they'll wake up, no second click on the new card.

While the list is on its way the page shows that it is loading, and if the server doesn't answer after three tries it says so with a *Try again* button rather than an empty page.

## The looking glass

The look step turns the middle of the screen into a standing mirror and points the game camera at the player's own character, so every pick shows up on them live. Drag (or hold `Q` / `E`) to turn them round, scroll to go from full length to a close-up of the face, or hit *Surprise me*. Every change can be taken back with the undo button (or `Ctrl+Z`), and *Start over* puts back the look they started with.

What you can change comes from the game's own creator, so new options show up by themselves when ArcaneMP adds them:

- **Build**: body and the starting preset
- **Face**, **Complexion**, **Eyes**, **Brows**, **Marks**
- **Hair**: style plus colour, from the game's presets or any colour you like
- **Facial hair** and **Spectacles**
- **Voice**: voice one or two and the pitch, with a sample line
- **Finishing touches**: anything else the game offers (makeup and so on)

The finished look is sent with the new character and saved by sb-core (see its README). If the creator isn't available, say an older ArcaneMP client or another resource already has it open, the step says so and the player carries on with the look they have.

### The scene

While someone picks or makes a character they're taken somewhere nice to stand: by default a spot out in the open world with a good view, at golden hour. (Set `position` to `null` and it uses the first Floo Flame on the `floo` list that the game knows instead.) Once they pick a character they go where they chose to wake up (see below).

Want your own spot? Walk there with any character and type `/creatorspot` (needs the `admin.creator` permission, admins have it). It saves the exact place and the way you're facing to `config/creator.json`. Everything else lives in the `scene` block of that file: `enabled`, `position`, `yaw`, the `floo` list it tries, and the `hour` and `minute` players see.

### Lining up the camera

The mirror sits in the middle of the screen and the camera frames the character there. If there's a wall behind the camera it moves in and widens the lens on its own. If your character looks off (taller or shorter models, a different UI), open the creator in game and press `F7`. Drag the sliders until they stand nicely in the glass, for both *Full length* and *Close up*, then hit *Copy for creator.json* and paste the result into `config/creator.json` in this resource. It's read when the resource starts.

| Field | Means |
| --- | --- |
| `dist` | How far in front of the character the camera stands, in cm |
| `height` | How high the camera sits, in cm above the player's origin (eyes are around 70) |
| `pitch` | Tilt, in degrees. Negative looks down |
| `fov` | Horizontal field of view, in degrees. Lower is more zoomed in |
| `shift` | Moves the character left (negative) or right on screen, in cm |

The rules (slots, name checks, the house, saving) all live in sb-core and sb-school. This resource just shows the screen and passes picks along, so it's a nice one to rewrite if you want a different look.

## The Sorting Hat's questions

When sb-sorting sorts by quiz in the creator (`"mode": "quiz"`, `"when": "creation"`), the Sorting step is the Hat asking its questions one at a time. Click an answer or press its number; *Back* is the question before. After the last one the Hat thinks it over and calls the house, with the crest. They can sit under it again before moving on to the letter.

## Waking up

After picking a character, players choose where they wake up. The choices are:

- **Where you left off.** Spell-Box remembers where each character was in the open world (it notes their spot every few seconds and writes it down every minute and when they leave). Dungeons and other maps aren't remembered, so someone who logs off inside one wakes up where they last were outside.
- **Your common room**, for students who have been Sorted.
- **Any spot you set up**: a Floo Flame by its name, or an exact place. Out of the box that's Hogsmeade for everyone and the Great Hall for students.

The spot each character woke up at last time is picked for them, and number keys pick a spot straight away. If there's only one choice the screen is skipped, and someone held in a cell or Azkaban (sb-auror) skips it too, because they go back to their cell. A Floo spot only shows when the player's game can find that Floo Flame on its map. `/play <slot>` in chat wakes them where they left off, and `/play <slot> <where>` picks another spot by its id (`last`, `common_room`, or one of yours that isn't a Floo).

### The trip there

The character screen stands players somewhere out in the open world, so waking up means the game has to bring a far-off part of the map in, and that takes as long as the player's PC takes. From the moment they pick a character a "Waking up" screen covers it, and it lifts when the game says they're standing on the spot. If a move doesn't land, the open world is loaded again with them standing there, so nobody is left behind on the character screen scene. The server console says how long each wake-up took, and warns about the ones over 20 seconds.

### Setting up spots

Walk to the spot and type `/spawnspot add <id> <name>`, for example `/spawnspot add leaky_cauldron The Leaky Cauldron`. It saves the place and the way you're facing to `config/spawns.json`. `/spawnspot list` shows them and `/spawnspot remove <id>` takes one away. You need the `admin.spawns` permission (admins have it).

The rest lives in `config/spawns.json`:

| Field | Means |
| --- | --- |
| `enabled` | Show the "where will you wake up?" step. Off: everyone wakes up where they left off |
| `lastLocation` | Remember where characters were and offer it |
| `commonRooms` | Offer students their own common room |
| `loadingScreen` | Cover the screen with "Waking up" until they're standing where they wake up (default on) |
| `commonRoomSpots` | Where each house's common room spawn is (`x`, `y`, `z`, `yaw`), from the game's own room data |
| `spots` | Your spots, in the order they show (see below) |
| `sampleSeconds` | How often to note where people are (default 10) |
| `saveSeconds` | How often to write it down (default 60) |

Each spot in `spots`:

| Field | Means |
| --- | --- |
| `id` | Short name: lowercase letters, numbers and `_` |
| `label` | What players see |
| `icon` | A glyph from the ui-kit, such as `home`, `tower`, `pin`, `door`, `globe` |
| `position` | An exact place `{ "x", "y", "z" }` (wins over `floo`), or `null` |
| `yaw` | Which way they face there |
| `floo` | A Floo Flame by its map name (part of it is enough) or its id |
| `for` | `everyone`, `students` or `graduates` |
| `jobs` | Only these jobs (names from jobs.json), for example `["auror"]`. Empty: anyone |
| `permission` | Only accounts with this permission, or `null` |

Last locations are kept in their own table, `sb_character_spawns`, one row per character.

## Commands

All of these work before you've picked a character.

| Command | Does |
| --- | --- |
| `/characters` | List your characters (and open the screen) |
| `/newchar <first> <last> [male\|female] [mature] [house]` | Make a character |
| `/play <slot> [where]` | Play a character, optionally waking up somewhere else (`last`, `common_room` or a spot id) |
| `/deletechar <slot> confirm` | Delete one, for good |
| `/logout` | Back to character select |
| `/creatorspot` | (admins) Use where you stand as the character screen scene |
| `/spawnspot add <id> <name>` / `remove <id>` / `list` | (admins) Set up the spots players can wake up at |
| `/sbcheck` | Says in chat what is holding your jump, sprint, dodge or controls, and which screen (if any) has the mouse and keyboard (for bug reports) |
