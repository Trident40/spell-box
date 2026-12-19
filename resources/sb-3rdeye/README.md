# sb-3rdeye 👁️

Hold **Left Alt** and a little eye opens in the middle of your screen. Look at something and, if there's anything you can do with it, the eye wakes up (gold iris, a slow ring of runes) and the options slide out beside it. **Click** to open the menu, then click one, or press its number.

It works on other players, NPCs, beasts, props, the map's own placed objects (benches, chests, doors) and plain spots in the world. Your resources add the options; sb-3rdeye handles the eye, the ray, the menu, the distance checks and the security.

Out of the box it already does a fair bit with other players, so a server has something on day one.

## What you can do to other players

Look at someone within a couple of metres:

| Option | Who sees it | What happens |
| --- | --- | --- |
| **Introduce yourself** | Everyone | They're told your name. Good manners, and how names get around in RP. |
| **Show your papers** | Everyone | A little card pops up on their screen: your name, where you're from, your house and year (students) or your job (graduates), and your level if sb-leveling is running. |
| **Give coin** | Anyone with coin in their purse | Type an amount (`2g 5s`) and it goes purse to purse. Capped at 100 Galleons a go by default, and if they walk off while you're counting it out, it stays with you. |
| **Hand something over** | Anyone with something in their satchel (needs sb-inventory) | Pick an item, say how many. Goes through sb-inventory's own give, so weight limits apply and nothing can be duplicated. |
| **Offer them a job** | Bosses (needs sb-jobs) | They get the job offer and can say yes or no. |
| **Manage employee** | Bosses, looking at their own staff | Promote, demote or let them go. |
| **Award / Take house points** | Prefects (up to 5) and staff with `school.points` (up to 50) (needs sb-school) | Pick how many, say why, done. Goes on the House Cup record. |
| **Who is this? (staff)** | Staff with `admin.lookup` | Session number, Spell-Box id, citizen id, year or job, purse. Works from further away. |

Introductions and papers have a short cooldown per pair, so nobody can spam someone's screen. While it runs the option stays on the list, greyed out, with "Give it a moment" underneath. Every one of these can be switched off in config, or all of them at once if you'd rather bring your own.

## Controls

| Action | Default |
| --- | --- |
| Open the eye | Hold **Left Alt** (players can change it in the game's Controls, under your server's name) |
| Open the menu | **Left-click** |
| Pick | Click it, or **1 to 9**, or **↑/↓** (or W/S, Tab) then **Enter**. **Home**/**End** jump to the first or last. Greyed-out options are skipped. |
| Close | Let go of Alt, **Esc**, **right-click**, or click anywhere else |

Look at something that has options but is too far off and the eye half wakes, with **Draw nearer** and roughly how many metres. Walk away from someone with the menu open and the options you're now out of reach for grey out, then come back as you return.

While the eye is open only casting is held off, so the click doesn't also throw a spell. You can still walk and look about. The eye stays shut while the satchel, a menu or the chat has your keyboard, and before a character is loaded.

## Config

`config/3rdeye.json`, written with the defaults the first time the server starts:

| Setting | Default | What it does |
| --- | --- | --- |
| `key` | `"lalt"` | The default eye key (`lalt`, `g`, `mouse4`...). Players can rebind it. |
| `mode` | `"hold"` | `"hold"` the key, or `"toggle"` it with a press. |
| `selectKey` | `"mouse1"` | Opens the menu on what you're looking at. |
| `rayLength` | `1500` | How far the eye sees, in cm (15 m). |
| `defaultDistance` | `300` | How close you have to be for an option that doesn't say, in cm. |
| `traceIntervalMs` | `50` | How often the eye looks again. |
| `idleTraceMs` | `250` | With the camera still, the eye only traces this often (a moving camera traces every `traceIntervalMs`). |
| `traceCharacters` | `true` | Also trace character bodies. Leave it on, or you can only see players you're duelling. |
| `freezeMovement` | `false` | Stop the player walking while the eye is open. |
| `zoneGridCm` | `25` | How far your aim has to move before zones are checked again. |
| `resolvePerSecond` | `20` | How many "what's here?" questions a player can ask a second. |
| `distanceToleranceCm` | `150` | Slack on the server's distance check. |
| `canInteractTimeoutMs` | `250` | A `canInteract` slower than this counts as no. |
| `debug` | `false` | Log what people look at and pick to the server console. |
| `interactions.enabled` | `true` | All the built-in player options, on or off. |
| `interactions.reach` | `250` | How close you have to be for them, in cm. |
| `interactions.introduce` / `papers` / `coin` / `items` / `jobs` / `housePoints` / `staffLookup` | `true` | Each one on its own. |
| `interactions.maxCoin` | `"100g"` | Most coin in one hand-over. `0` for no limit. |
| `interactions.prefectMaxPoints` | `5` | Most points a prefect can give or take at once. |
| `interactions.staffMaxPoints` | `50` | Same for staff. |
| `interactions.cooldownSeconds` | `20` | Before you can introduce yourself or show papers to the same person again. |

## Adding your own options

On the server, after Spell-Box is up:

```ts
import { getThirdEye } from '@spellbox/sdk';

const eye = getThirdEye();   // undefined if the server doesn't run sb-3rdeye

eye?.addGlobalNpc([
  { name: 'greet', label: 'Say hello', icon: 'chat', distance: 250,
    onSelect: ({ player }) => player.notify('They nod back.') },
], { resource: 'my-resource' });
```

Always pass `{ resource: '<your resource name>' }`. Your options then go away by themselves when your resource stops or restarts, so you never end up with doubles.

Add `sb-3rdeye` to your `resourceDependencies` if you rely on it, or call `getThirdEye()` once you need it and skip it when it's not there.

### Targets

| Call | Puts options on |
| --- | --- |
| `addGlobalPlayer(options, meta)` | Every other player (never yourself) |
| `addGlobalNpc` / `addGlobalBeast` / `addGlobalObject` / `addGlobalCharacter` | Every NPC, beast, world object, scripted character |
| `addEntity(ids, options, meta)` | Particular entities, by network id |
| `addModel(models, options, meta)` | World objects by mesh path (`meta.match`: `'exact'` or `'contains'`) |
| `addLevelObject(keys, options, meta)` | The map's own placed objects. Turn on `/3rdeye debug`, look at one, and its key shows in the server console. |
| `addSphereZone({ center, radius, areaId? }, options, meta)` | Any surface you look at inside a sphere |
| `addBoxZone({ center, size, heading?, areaId? }, options, meta)` | Any surface inside a (turned) box |
| `add(target, options, meta)` | The general form behind all of those |

Every call returns an id. `remove(id)`, `removeOption(id, name)` and `removeResource(name)` take things away. With `meta.id` set, adding again under the same id replaces the old one.

### An option

```ts
{
  name: 'search',              // unique within this call
  label: 'Search the crate',   // what the menu says
  icon: 'search',              // a built-in glyph, an emoji, or an image URL
  distance: 200,               // cm, default config.defaultDistance
  order: 0,                    // lower first, then alphabetical
  args: { loot: 'common' },    // anything, handed back to you
  canInteract: (ctx) => true,  // hide it unless this says yes (can be async, keep it quick)
  disabled: (ctx) => ctx.player.money.get('purse') < 5 ? 'Not enough coin' : false,
                               // show it greyed out with this reason (a locale key or text), or true
  onSelect: (ctx) => { ... },  // runs on the server
  serverEvent: 'my:event',     // sb.on('my:event', (ctx) => ...)
  clientEvent: 'my:open',      // pushed to their client: getSpellBoxClient().on('my:open', ({ option, args, hit }) => ...)
}
```

`icon` can be any of Spell-Box's hand-inked glyphs by name (`wave`, `coins`, `satchel`, `potion`, `key`, `paw` and the rest: the full list is in `packages/ui-kit/src/glyphs.data.ts` and on the docs site under Glyphs & badges).

### What `ctx` holds

| Field | What it is |
| --- | --- |
| `player` | The Spell-Box player doing the looking |
| `target` | When it's another player: their Spell-Box player. Otherwise `null`. |
| `entity` | `{ type, id, position, modelPath }` of what's under the eye, or `null` for zones and level objects |
| `hit` | `{ entity, levelObject, location }` from the eye's ray |
| `distance` | Player to target in cm, measured on the server |
| `registrationId`, `option`, `args` | Which option this is |

`canInteract` runs when they look (to decide what to show) and again when they pick (in case things changed). If it throws or takes longer than `canInteractTimeoutMs`, the option stays hidden.

`disabled` runs after `canInteract` says yes. Use it when the player should know the option exists but can't use it right now: the row stays, greyed out, with your reason under it, and can't be picked (if a client tries anyway, the server tells them the reason). It can be a function (sync or async), a string, or `true`. If it is too slow to answer, the option is greyed out rather than let through. The SDK's `EyeOption` type doesn't list `disabled` yet, so add it with a cast (`as EyeOption`) until it does.

Options keep the order you registered them in between looks, however long each `canInteract` takes; the menu then sorts by `order` and label.

### A request and an answer

`canInteract` sees both players, so each side can see something different:

```ts
const asked = new Map<string, string>(); // who was asked -> who asked

eye?.addGlobalPlayer([
  { name: 'duel', label: 'Challenge to a duel', icon: 'wand',
    canInteract: ({ target }) => !!target && !asked.has(target.citizenId),
    onSelect: ({ player, target }) => {
      asked.set(target!.citizenId, player.citizenId);
      target!.notify(`${player.data.charinfo.firstName} challenges you. Look at them and accept.`);
      setTimeout(() => asked.delete(target!.citizenId), 30_000);
    } },
  { name: 'accept', label: 'Accept the duel', icon: 'shield',
    canInteract: ({ player, target }) => asked.get(player.citizenId) === target?.citizenId,
    onSelect: ({ player, target }) => { asked.delete(player.citizenId); startDuel(target!, player); } },
], { resource: 'my-duels' });
```

### Turning it off for someone

```ts
eye.setPlayerEnabled(player, false);   // cuffed, in a cutscene, mid-duel
eye.setPlayerEnabled(player, true);
```

### Client-only options

For purely cosmetic things that need no server, a client script can add options only that player sees:

```ts
const eye = Imports.get('sb-3rdeye')?.eye;
eye?.addLocal({ type: 'global', entityType: 'beast' }, [
  { name: 'admire', label: 'Admire', icon: 'paw', onSelect: () => Game.notify('What a magnificent beast.') },
], { resource: 'my-resource' });
```

They're checked on that client only, so never put anything that changes the game behind one without checking it again on the server. The client export also has `removeLocal(id)`, `setEnabled(on, holder)` (hold the eye shut while your own screen is open), `isActive()` and `close()`.

## Security

- The client only ever says "I'm looking at X, at this spot". The server checks X exists, isn't you, and is within reach of where the server sees you, then runs `canInteract` and sends back only what passed.
- When you pick, the server starts over: the target still exists and still matches, the distance from the server's own positions, and `canInteract` again. Only then does `onSelect` run. A client can only pick something the server offered it on its last look, once.
- Looks are rate limited per player, and need a character in play.
- The client only asks the server about things something is registered for (the server sends it a short summary of the kinds: player, NPC, level objects, zones...). Sweeping the eye across bare floor with no zones registered sends nothing.
- Your own handlers still own their rules (can they afford it, is there room in their satchel). The built-in ones check everything again after every question they ask, because people walk off.

## Console and staff

| | |
| --- | --- |
| `3rdeye list` (console) or `/3rdeye list` (staff, `admin.3rdeye`) | Everything registered: id, kind, resource, options |
| `3rdeye debug` / `/3rdeye debug` | Logs what people look at and pick, including level object keys |

## If the eye doesn't show

- The server console should say `[sb-3rdeye] ready`.
- Check nothing else on the player's machine uses Left Alt, or set `key` to something else (`"g"`, `"mouse4"`), or `mode` to `"toggle"`.
- The eye stays shut while chat, the satchel or any Spell-Box menu has the keyboard.
- Nothing on someone? Turn on `/3rdeye debug`, look at them, and watch the console. `0 option(s)` means nothing matched (too far, or every `canInteract` said no).
