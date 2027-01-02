# sb-admin

Everything your staff team needs, in two places: a menu in game (F7) and a web panel you open in
your browser. Bans, warns, kicks, notes, player reports, spectating, noclip, a live console, staff
roles, server restarts. It all lands in one history per player, so the next person on shift can see
what happened before them.

## In game

Press **F7** (or type `/admin`). You get a panel on the left with tabs:

- **Main**: quick toggles for noclip, invisible, god mode and session numbers over heads, plus heal
  yourself, teleport to your map marker and copy your position.
- **Players**: everyone online with ping and job, a page at a time (50 by default), with a search
  box that also finds people who are offline by name or Spell-Box id. Click one to open their card:
  message, go to, bring, send back, spectate, freeze, heal, warn, kick, ban, note, plus everything
  to edit their character (see below). Their details and full history sit underneath. After a
  "go to", a **Return** button on Main puts you back where you were.
- **Give**: hand items, money, brooms, spells, a job, XP or house points to anyone in play, all
  picked from dropdowns of what the server has.
- **Reports**: what players sent with `/report`. Take one so the others know you've got it, then
  close it with a note (the player gets told).
- **History**: every ban, warn, kick, note and character edit, searchable. Active bans have a filter
  of their own. A ban has a **Change** button: set a new length and write an appeal note (what the
  player said, what you decided). Notes can be removed again.
- **Log**: what the rest of the staff did, live and saved, so it's still there after a restart.
  Search it by name, action or words, and filter by where it came from (game, web panel, console).
- **Server**: announcements, scheduled restarts, game time and weather.

Warnings aren't just a chat line. The player gets a big box in the middle of the screen they have to
sit through for a few seconds and then click "I understand". If they were offline, it's waiting for
them next time they join. Frozen players get a little bar at the top so they know why they can't move.

The card can also change pretty much anything about a character that's in play. **Give and take**
tiles at the top cover items, money, brooms, spells, level and house points. Under them, dropdowns
show their job and rank, group, house and year: pick something else and it changes there and then
(any job, requirements skipped). The rest is buttons: name and details, student or graduate,
O.W.L.s and N.E.W.T.s, school roles. These are overrides, so the school's rules don't get in the
way. Every change goes in the Log tab and is saved on the player's record as an edit (`E-...`) with
the before and after, so it's still there after a restart. Typed versions: `/setyear`, `/sethouse`,
`/setstage`, `/setexam`, `/removejob`, `/setname`, `/charselect`, `/setmoney`, `/takeitem`,
`/givebroom`, `/takebroom`.

The **Give** tab hands anything to anyone in play: who, what (item, money, broom, spell, job, XP,
house points), which one, Give. Every list in the menu is a dropdown filled from what the server
really has (items from every resource, your jobs and their ranks, the spells your lessons teach,
the game's brooms), with a search box on the long ones. They're drawn by the page itself, because
the game's web view doesn't open the browser's own `<select>` lists.

Brooms live in the game's own inventory, which starts empty at every connect, so sb-admin keeps
what staff gave on the character (metadata `admin:mounts`) and puts it back when the character is
loaded. `/brooms` lists what the game has.

Spectate glides your camera along behind someone. Backspace (or `/spectate` again) stops it and puts
you back where you were.

## Web panel

Type `/panel` in game and you get a one-time link (it's on your clipboard too). Open it in your
browser and you're in, no passwords to manage. From the server console, `sbadmin web` gives you a
code with full access, handy for the very first login before anyone has a role.

It runs inside sb-admin on port **40125**, so open that port on your box (or put it behind a
reverse proxy and set `web.publicUrl`). What you get:

- **Dashboard**: players online, the 24h player chart, peak, memory and CPU, open reports, bans and
  warns today, and the latest staff actions.
- **Players**, **Reports**, **History**, **Staff activity**: the same as the menu, bigger.
- **Live console**: the server log as it happens, and you can run console commands from it (needs
  `admin.console`).
- **Staff roles**: who has which role, and add or take them away (needs `admin.roles`).
- **Server**: announce, restart in X minutes, kick everyone, game time and weather.

The panel comes in the same 12 languages as the rest of Spell-Box. It starts in your browser's
language (or the server's default if that one isn't there), and the picker in the corner remembers
what you chose.

Sessions last 12 hours, end after 2 hours of doing nothing (`web.idleMinutes`), and you're checked
again every 15 seconds, so take someone's role away and they're out of the panel straight away. One
person can be signed in from 5 browsers at most (`web.maxSessions`); the oldest one is signed out
when a sixth signs in. Asking for a new login link cancels the ones you didn't use. Login attempts
are rate limited per IP, and every login and every console command run from the panel goes in the
Log. `sbadmin web sessions` lists who's signed in and `sbadmin web signout [who]` signs them out.

What staff see follows their role: IPs, hardware ids and linked devices only show with `admin.ban`,
the Log needs `admin.history`, and nobody can act on someone whose role ranks above their own.
`admin.console` can run any console command, so treat it like full access.

## Bans

`/ban <id> <30m|6h|3d|2w|perm> <reason>`. You can ban someone who's offline by their Spell-Box id
(`SB-XXXXXX`). Every ban, warn, kick and note gets a short id like `B-7KQ2MX`, and the player sees
the ban id and when it ends when they try to join. Set `bans.appeal` to your Discord or website and
they get that link too. A ban's length can be changed later without lifting it (Change on the ban, or
the `banEdit` action), and the appeal note is kept with the ban.

Bans stick to the account, and by default also to the hardware id, so making a fresh account doesn't
get round them. If a banned player shows up on a new account, that account gets added to the ban.
`bans.matchIp` does the same with IPs (off by default, shared houses and uni networks are a thing).

The server owner can't be kicked, banned or frozen by anyone else. Nice try 😄

## Commands

The session number is the one from `/id`. Most commands also take a Spell-Box id.

| Command | Permission |
| --- | --- |
| `/admin` (or F7) | `admin.panel` |
| `/panel`: web panel login link | `admin.web` |
| `/kick <id> <reason>` | `admin.kick` |
| `/warn <id> <reason>` | `admin.warn` |
| `/ban <id> <time> <reason>`, `/unban <ban id> [reason]` | `admin.ban` |
| `/note <id> <text>` | `admin.notes` |
| `/dm <id> <message>` | `admin.dm` |
| `/announce <message>` | `admin.announce` |
| `/goto <id>`, `/return`, `/bring <id>`, `/sendback <id>`, `/tp <x> <y> <z>`, `/tpm` | `admin.teleport` |
| `/spectate <id>` | `admin.spectate` |
| `/freeze <id>` | `admin.freeze` |
| `/heal [id]` | `admin.heal` |
| `/invisible`, `/god` | `admin.ghost` |
| `/ids` | `admin.ids` |
| `/settime <hour> [minute]`, `/setweather <name>` | `admin.world` |
| `/restartin <minutes> [reason]`, `/restartin cancel` | `admin.server` |
| `/givemoney <id> purse\|gringotts <amount>` (like `5g 3s`), `/takemoney ...` | `admin.money` |
| `/setmoney <id> purse\|gringotts <amount>` | `admin.money` |
| `/giveitem <id> <item> [count]` | `admin.items` |
| `/takeitem <id> <item> [count]` | `admin.items` |
| `/givebroom <id> [broom]`, `/takebroom <id> [broom]`, `/brooms` | `admin.items` |
| `/setyear <id> <1-7>` | `admin.school` |
| `/sethouse <id> <house or none>` | `admin.school` |
| `/npclook <id> <game character or none>` | `admin.character` |
| `/setstage <id> student\|graduate` | `admin.school` |
| `/setexam <id> owl\|newt <subject> <grade or none>` | `admin.school` |
| `/removejob <id>` | `admin.jobs` |
| `/setname <id> <first name> <last name>` | `admin.character` |
| `/charselect <id>` | `admin.character` |
| `/getloc [note]` | `admin.getloc` |
| `/noclip` (or F8) | `admin.noclip` |
| `/doors [metres]` | `admin.doors` |
| `/door unlock\|lock\|reset <number>` | `admin.doors` |
| `/door held` | `admin.doors` |
| `/door area <lock id> open\|shut\|reset` | `admin.doors` |
| `/report [id] <what happened>` | everyone |

F7 and F8 are rebindable in the game's Controls.

`/getloc` prints where you stand and which way you face, written the way Spell-Box configs take a
spot, for example `"position": { "x": 1200, "y": -340, "z": 85 }, "yaw": 90`. It's on your clipboard
straight away and goes in the server console too.

### The game's own doors

Players join without a story save, so every door the story would have opened is locked for all of
them (the Hogwarts kitchens are the one people hit first). Stand at the door and type `/doors`: you
get a numbered list of the doors within 15 metres (`/doors 40` looks further), nearest first, with
whether each is locked. `/door unlock 1` unlocks the first one for everyone, `/door lock 1` locks
it, and `/door reset 1` hands it back to the game. What you choose is saved and put back after
every restart. `/door held` lists everything staff are holding.

A few places are shut by one of the game's area locks instead of a lock on the door itself. If you
know its id, `/door area <lock id> open` opens it for everyone (`shut` closes it, `reset` lets go).

Doors that belong to a home in sb-housing are left alone: the home's keys decide those.

`/noclip`: WASD moves along where the camera looks, Space up, Ctrl down, Shift fast, Alt slow.
Nobody can see you, bump into you or hurt you. Turn it off and you're put down on the ground.

Server console: `sbadmin players`, `sbadmin kick|warn <who> <reason>`, `sbadmin ban <who> <time>
<reason>`, `sbadmin unban <ban id>`, `sbadmin bans`, `sbadmin announce <text>`, `sbadmin restart
<minutes>|cancel`, `sbadmin web`, `sbadmin web sessions`, `sbadmin web signout [who]`, and `sbadmin role add|remove
<who> <role>`.

## Roles

Roles live in sb-core's `core.json`. Spell-Box ships `owner`, `admin` and a new `moderator` role
that can do the day-to-day stuff (kick, warn, notes, reports, spectate, freeze, teleport, heal,
noclip) but not ban, give money, edit characters or touch the server. Hand roles out with `sbadmin role add` or from
the web panel.

Full permission list: `admin.panel`, `admin.players`, `admin.kick`, `admin.warn`, `admin.ban`,
`admin.notes`, `admin.history`, `admin.dm`, `admin.announce`, `admin.teleport`, `admin.spectate`,
`admin.freeze`, `admin.heal`, `admin.noclip`, `admin.ghost`, `admin.ids`, `admin.money`,
`admin.items`, `admin.jobs`, `admin.character`, `admin.school`, `admin.spells`, `admin.level`, `admin.reports`, `admin.world`, `admin.server`, `admin.web`,
`admin.console`, `admin.roles`, `admin.getloc`, `admin.doors`. IPs and hardware ids only show to people with
`admin.ban`.

## Config

`config/admin.json` is written the first time the server starts:

```json
{
  "menuKey": "f7",
  "bans": { "appeal": "", "matchHardware": true, "matchIp": false, "durations": ["1h", "6h", "1d", "3d", "1w", "2w", "30d", "perm"] },
  "warns": { "holdSeconds": 6 },
  "reports": { "enabled": true, "cooldownSeconds": 60 },
  "announce": { "seconds": 12 },
  "restarts": { "times": [], "warnAt": [30, 15, 5, 1], "exit": true },
  "world": { "weather": [] },
  "web": { "enabled": true, "port": 40125, "host": "0.0.0.0", "publicUrl": "", "sessionHours": 12, "idleMinutes": 120, "maxSessions": 5 },
  "audit": { "keepDays": 180 },
  "players": { "pageSize": 50 }
}
```

`restarts.times` takes daily restart times like `["06:00", "18:00"]` (server clock). With `exit` on,
sb-admin saves everyone and stops the process at zero, so your host or process manager brings it
back up. `world.weather` is the list of weather names offered in the menus. `audit.keepDays` is how
long the Log is kept (0 keeps it for good), and `players.pageSize` is how many players one page of
the list shows.

## For other resources

```ts
import { getAdmin } from '@spellbox/sdk';

const admin = getAdmin(); // undefined if the server doesn't run sb-admin
await admin?.ban('SB-7KQ2MX', '3d', 'Exploiting the duelling club', 'AntiCheat');
const ban = admin?.banOf('SB-7KQ2MX'); // the ban in force, or null
```

Also `unban`, `kick`, `warn`, `note`, `announce`, `history` and `restart`. Every staff action fires
`admin:action` on the event bus, and new reports fire `admin:report`, so you can pipe them to a
Discord webhook or wherever you like.
