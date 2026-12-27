# sb-menu

The quick menu. One key (**F6** out of the box) opens a small hub that lists everything your character can open right now: satchel, spellbook, school planner, Gringotts, your job, the Auror Office, report to staff, language, character select and so on, with the Spell-Box keys listed beside it. No more remembering chat commands.

It's optional. Take it out and every other resource carries on as before; put it in and it only lists what your server actually runs.

## Using it

- **F6** or `/menu` opens it. The key is a normal keybind, so players can move it in the game's Controls.
- Arrow keys move, Enter opens, Esc closes. Start typing to filter.
- "Character select" wants a second press, so nobody logs out by accident.

Picking an entry closes the menu and runs the same chat command you'd have typed (`/job`, `/gringotts`...), so every rule that command has still applies.

## What shows up

sb-menu ships with a table of entries for the stock `sb-*` resources (`server/stock.ts`). An entry is only listed when:

- its command is registered (so the resource is running),
- the player may use it (permission, student or graduate),
- and for a few, something more: "Your staff" needs a boss, "Auror Office" needs an officer with powers.

## Adding your own entry

From your resource (server side):

```ts
import { onMenu } from '@spellbox/sdk';

onMenu(sb, (menu) => menu.registerEntry({
  id: 'honeydukes:orders',
  label: 'honeydukes.menu.orders',       // a locale key you registered, or plain text
  description: 'honeydukes.menu.ordersAbout',
  glyph: 'food',
  section: 'work',                       // you, school, work, help, staff, or your own heading
  order: 60,
  stage: 'graduate',
  visible: (player) => player.data.job.name === 'honeydukes',
  command: 'orders',                     // or clientEvent, event, onSelect
}));
```

`onMenu` runs now if sb-menu is up and again whenever it starts, so start order doesn't matter, and it does nothing on a server without sb-menu. Don't list sb-menu in your `resourceDependencies` unless you really can't live without it.

One of these says what the entry does:

| Field | What happens |
| --- | --- |
| `command` | Runs that chat command as the player. Hidden if nobody registered the command or they can't use it. |
| `clientEvent` | Pushed to the player's client: `getSpellBoxClient().on('your:event', ...)`. |
| `event` | Fired on the server bus: `sb.on('your:event', (player) => ...)`. |
| `onSelect` | Your function, on the server. |

Add `ask: { title, label }` to ask for a line of text first (that's how "Report to staff" works), and `confirm: true` for a second press.

No code? Owners can add simple entries in `config/menu.json` instead (see below).

## Keys

The Keys list shows the Spell-Box keys this player has. ArcaneMP only tells a resource about its own keybinds, so there's no one place to read them all from. What you see is:

- the default key of each stock resource that's running, and
- the real, current key for any resource whose client script exports `spellboxKeys` (sb-menu and sb-spells do).

So a key a player moved may still show its default here, and the note under the list says so. To have yours shown properly:

```ts
// server
onMenu(sb, (menu) => menu.registerKey({ id: 'honeydukes:till', label: 'Open the till', key: 'k', resource: 'honeydukes', bind: 'till' }));

// client: the keys you're on right now
Exports.register('spellboxKeys', () => ({ till: Keybinds.getKey('till') }));
```

## Config

`config/menu.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `key` | `"f6"` | The default key. Players can move it in Controls. F9, F12 and Escape can't be used. F1 to F4 are the game's spell sets and M is its map, so avoid those. |
| `showKeys` | `true` | Show the Keys list. |
| `hide` | `[]` | Entry ids you don't want listed, like `["housecup", "jobs"]`. |
| `entries` | `[]` | Your own entries: `{ "id": "rules", "label": "Server rules", "command": "rules", "glyph": "scroll", "section": "help" }`. Also takes `description`, `order`, `stage`, `permission` and `confirm`. |

Built-in ids: `satchel`, `spellbook`, `level`, `planner`, `timetable`, `housecup`, `gringotts`, `job`, `jobs`, `boss`, `auror`, `report`, `language`, `characters`, `staff`.

## Commands

| Command | Who |
| --- | --- |
| `/menu` | Anyone with a character: opens the quick menu |
