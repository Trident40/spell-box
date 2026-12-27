# sb-ui

The UI you see while playing: the HUD, the notifications, the side menu, the text input and the progress bar. One web view, in the midnight-and-gold Spell-Box look. sb-core tells it what to show (`player.notify(...)`, `await player.ui.menu(...)` from any server script) and it sends the answers back.

## The HUD

**Top right**

- Where you are (Hogwarts Castle and the floor, Hogsmeade, the Highlands) and the castle clock, when sb-school runs the game's time.
- Your name card: name, session number, one quiet line for house and year ("Ravenclaw · Year 3"; grown-ups read as their job and whether they're on duty), and your purse in Galleons, Sickles and Knuts. `"house": { "style": "crest" }` puts a small house crest beside the line (Spell-Box's own crest art, made for the project), `"off"` shows the year alone. Money coming in or going out glints and floats off the purse. Grown-ups get their Gringotts vault underneath.
- The tracker: lines other resources keep on screen with a countdown. sb-school puts the lesson that's on there (then lunch, free time, curfew).

**Bottom middle** (clear of the game's minimap; `"vitals": "bottom-left"` puts it back in the corner)

- Your four slotted spells in a small row over the health bar, with the spell set (I to IV) beside it. A spell on cooldown dims and a hairline fills back up under it. It stands in for the game's own spell diamond, which is hidden by default (see `hideGameHud`).
- Health, straight from the game, with a pale trail when you take a hit, a glow when you heal, and a heartbeat plus red screen edges when it's low.
- Breath (stamina). Sprinting, jumping and dodging spend it, and it comes back once you stop. Run it dry and you're winded: no sprinting until you've got about a third back. It tucks itself away when full.
- Broom boost while you're on a broom, and your mount's health while you're riding one.
- A little Spell-Box mark, or your server's name.

When you go down, the screen darkens and "Gravely wounded" comes up until you're back on your feet; the card steps back and only your health stays. Everything fades out while the game's pause menu is open, and the HUD steps aside while another resource's screen is up (the satchel, a shop): any view that claims the screen through `createManagedView` counts. A side menu slides the card out of its way, and a text box dims the HUD behind it. Breath tucks itself away while you ride.

When nothing is happening (full health, full breath, not riding, nothing new in your purse or on the tracker) the meters and the card fade back after a while (`fadeWhenIdle`), and come straight back the moment anything changes.

The progress bar sits above the meters and moves up with them while you ride, so the two never overlap. The same message arriving again while its toast is still up is counted on that toast (×3) instead of stacking copies.

### Keeping it light

The game is read ten times a second only while something is moving (sprinting, catching your breath, riding, just hit); otherwise five times a second, and less while the pause menu is up. Breath is worked out from the real time between reads, so it drains and refills at the same speed whatever the frame rate. Nothing is sent to the page unless it changed, and the page updates what's already drawn instead of rebuilding it: a purse change counts the coins up without touching the crest. Every animation moves only transform and opacity, and there's no background blur behind the card (the game behind it changes every frame, so a blur would be redrawn every frame). If the page ever has to be rebuilt, it gets the meters, settings and tracker straight back.

## Voice chat

When you speak, a gold sound wave appears below your character card. If the game reports your range, you also see Whisper, Normal or Shout. The list below shows up to four nearby speakers, closest first. You only see characters in your area and virtual world who are in range and audible to you. Muted speakers stay off the list.

Both settings default to on, even with an older `config/hud.json`. Set `voice.nearby` to `false` to hide the names or `voice.show` to `false` to hide the whole indicator. These settings only affect the HUD.

## Config

`config/hud.json` is written with the defaults on first start:

```json
{
  "health": { "show": true, "numbers": true, "lowAt": 25 },
  "stamina": { "enabled": true, "max": 100, "sprintPerSecond": 12, "jumpCost": 6, "dodgeCost": 10, "regenPerSecond": 18, "regenDelay": 1.2, "windedBelow": 30 },
  "mounts": true,
  "location": true,
  "clock": true,
  "tracker": true,
  "session": true,
  "brand": { "show": true, "text": "" },
  "scale": 1,
  "vitals": "bottom-centre",
  "crests": "crests/{house}.webp",
  "house": { "style": "text" },
  "spells": "auto",
  "voice": { "show": true, "nearby": true },
  "hideGameHud": { "health": true, "spells": true, "groups": [], "useGameSettings": false },
  "fadeWhenIdle": 12
}
```

| Setting | What it does |
| --- | --- |
| `health.lowAt` | Percentage where the heartbeat and red edges start. `0` turns that off. |
| `stamina.enabled` | `false` drops the breath meter and leaves sprinting to the game. |
| `stamina.windedBelow` | After running out, the percentage you need back before you can sprint again. |
| `brand.text` | Put your server's name here. Empty shows Spell-Box. |
| `scale` | Bigger or smaller than the default, 0.6 to 1.6. The HUD already scales with screen height (and with width on narrow screens). |
| `vitals` | `"bottom-centre"` (default) or `"bottom-left"`. The game's minimap sits bottom left. |
| `crests` | Where the house crest pictures come from. The default is the crests that ship in `dist/ui/crests/` (the same art character select uses). Swap in your own files there, or point it at an address; `{house}` becomes Gryffindor, Hufflepuff, Ravenclaw or Slytherin (`{house_lower}` for lowercase). If a picture doesn't load (or it's `""`), a drawn shield shows instead. |
| `house.style` | `"text"` (default): house and year as one line under the name. `"crest"`: a small crest beside that line. `"off"`: the year only. Adults never show a house. |
| `spells` | Our row of the four slotted spells. `"auto"` (default) shows it whenever the game's own spell display is hidden, so there's always exactly one. `true` and `false` force it. |
| `hideGameHud.health` | Hide the game's own health bar (ours replaces it). On by default. |
| `hideGameHud.spells` | Hide the game's own spell diamond (our row replaces it). On by default. |
| `hideGameHud.groups` | More of the game's HUD groups to hide, by exact name. The client console lists the names when a character loads. |
| `hideGameHud.useGameSettings` | Only matters if the game has no HUD group for health or spells: switch them off through the player's own HUD options instead, and put those back when they leave. Off by default. |
| `fadeWhenIdle` | Seconds of calm before the meters and the card fade back (0 to 600). `0` keeps them at full strength. |

### Hiding the game's own HUD

The game draws its HUD in named groups, and which groups exist is up to the game. sb-ui asks for the list (`Hud.groups()`), hides the ones that are named like the health bar and the spell diamond, and leaves anything named like an enemy's bar, the spell lesson, the tool wheel or the minimap alone. It holds them with `Hud.hideGroup`, which doesn't touch the player's own HUD options and is dropped by the game when they disconnect.

When a character loads, the client console says what it found:

```
[sb-ui] the game's HUD groups: Minimap, PlayerHealth, SpellLoadout, ... Hidden: PlayerHealth, SpellLoadout.
```

If nothing looked like the health bar or the spells, that line says so: pick the right names from the list and put them in `hideGameHud.groups`.

An older `hud.json` has `"hideGameHud": []`. That empty list was the old default, so it now means the new one (health and spells hidden). A list with names in it was your own choice and still hides exactly those groups and nothing else. To keep the game's HUD as it is, set `"hideGameHud": { "health": false, "spells": false }`.

## Putting things on the tracker

From the server:

```ts
player.ui.track('my-job:shift', { title: 'Shift at Honeydukes', detail: 'Restock the shelves', icon: 'briefcase', endsInMs: 20 * 60_000 });
player.ui.track('my-job:shift', null); // take it off
```

From a client script, `getSpellBoxUi().track(key, entry)` does the same. Use your resource name in the key. A line with `startsInMs` counts down to its start, then to its end, and lines drop off a moment after they end. The icon is any Spell-Box glyph by name (`bell`, `book`, `goblet`, `hourglass`, `case`, `potion`...); an unknown name shows the star.

## Making it your own

Restyle it, or throw it out and write your own. If you replace it, keep the `ui` export (`notify`, `menu`, `input`, `progress`, `cancelProgress`, `track`) and listen to sb-core's client pushes:

| Push | What to do |
| --- | --- |
| `notify` | Show a toast: `{ message, kind }` |
| `ui` | The server is waiting on a menu, input or progress bar. Answer with `getSpellBoxClient().respond(id, value)` |
| `characters` | Character select is open, hide your HUD |
| `hud:track` | A tracker line: `{ key, title, detail?, icon?, startsInMs?, endsInMs? }`, or `{ key, off: true }` |
| `hud:clock` | The game's time: `{ minute, perSecond }` (minutes after midnight, game minutes per real second) |
| `sb-ui:hud` | This resource's own config and the player's session number |

The player's data arrives through `getSpellBoxClient().onPlayerData(...)`.
