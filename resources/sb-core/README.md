# sb-core

The heart of Spell-Box. It holds accounts, characters, money, items, the jobs and gangs lists, permissions and the database, and it hands out the API every other `sb-*` resource (and yours) is built on.

On its own it doesn't draw anything or add much gameplay. That's on purpose: the screens, the school, wages and staff tools each live in their own resource so you can swap any of them out.

## Installing

1. Copy `sb-core` and whichever other `sb-*` resources you want into your server's `resources` folder. For the full experience that's all of them.
2. Make a MySQL (8+) or MariaDB (10.6+) database and a user for it:

   ```sql
   CREATE DATABASE spellbox CHARACTER SET utf8mb4;
   CREATE USER 'spellbox'@'localhost' IDENTIFIED BY 'something-long-and-random';
   GRANT ALL ON spellbox.* TO 'spellbox'@'localhost';
   ```

3. Start the server once. sb-core writes its `config/` folder and then complains it can't log in to MySQL. That's expected: put your details in the `database.mysql` block of `sb-core/config/core.json` and start again. Tables get created for you.
4. Make yourself the owner: join once, type `/id` to see your Spell-Box id (`SB-XXXXXX`), and put it in `core.json` under `permissions.owners`. (Or, with sb-admin running, type `sbadmin role add <your account name or SB id> owner` in the server console.)

Join the server and type `/help`.

Just messing about locally? Set `database.driver` to `"sqlite"` and you don't need a database server at all. Don't run a real server on it though, MySQL is what handles hundreds of players.

## Accounts, ids and the login screen

Every player has a **Spell-Box account** with a permanent id like `SB-7KQ2MX`. Characters, roles and everything else belong to that id, so it's what your own resources should key things on (`player.data.accountId`, or `sb.accounts.get(source)`).

ArcaneMP already proves which key file a player joined with, and that can't be faked over the network. But it's still just a file on their PC: copy it and you're them, lose it and your characters are gone. So with `accounts.login` on (the default) players see a full-screen login before character select (that's `sb-login`):

- **First visit:** pick an account name, a password and a PIN.
- **Every visit after:** just the PIN. The server already knows the PC.
- **New PC, or lost the key file:** sign in with name and password, and that PC is remembered from then on.
- **Forgot the PIN:** the password sets a new one.

Passwords and PINs are stored as salted scrypt hashes, never as text. Wrong guesses lock the account for `lockMinutes` (doubling every time it happens again, up to a day), one PC guessing at lots of names gets locked out too, and anyone who keeps at it is kicked. Easy PINs like `1234` and `0000` are refused. Only one connection per account at a time.

Turn `accounts.login` off and players go straight to character select. They still get a Spell-Box id, tied to their ArcaneMP account. Turn it on later and existing players just pick a name, password and PIN on their next join; nothing is lost.

Everyone online also gets a **session number**: 1 for the first player, 2 for the next, with numbers reused as people leave. `/id` shows yours. Staff commands take it (`/givemoney 3 purse 5g`), and so do they take a Spell-Box id.

Staff tools, from the console or in game with `admin.accounts` (`/sbaccount ...`):

| Command | What it does |
| --- | --- |
| `sbaccount info <who>` | Online or not, locked or not, linked PCs. |
| `sbaccount unlock <who>` | Clears a lockout. |
| `sbaccount reset <who>` | Wipes the password and PIN. Next time they join from a PC already linked to the account, they set new ones. |
| `sbaccount unlink <who>` | Forgets every PC linked to the account (say someone got hold of their key file). They sign in with name and password next time. |

`<who>` can be a Spell-Box id, an account name, an ArcaneMP account id or a session number.

## The error box

When a script breaks, players see it. A red box pops up in the top-left corner saying which resource broke, whether it was a client script, a server script or a UI page, and the error itself. Press **F10** (players can move it under Controls, or type `/errors`) and the error log opens: click any error and the whole report is copied, ready to paste to you on Discord. It has the error, the stack, a reference like `C-7K2M9Q`, the player's session number and Spell-Box id, their character, and the versions.

Every `sb-*` resource is hooked up already: client scripts, server scripts and every screen. The same error twenty times is one box with a `×20` on it, the boxes fade after a few seconds, and only three show at once (the rest are in the log). The boxes never take the mouse; the log only does while it's open.

**Nothing secret reaches a player.** A server error shows players a plain "something went wrong on the server" with its reference, and the full error sits in your console under that same reference. Staff (`admin.errors`) see the real message, with server paths, passwords, connection strings and IPs scrubbed out. Client errors are printed in your console too, with who had them, and a client can't flood it.

| | |
| --- | --- |
| `/testerror [server\|client\|page\|all]` | Makes a harmless test error so you can see it working (`admin.errors`). |
| `/errors` | Opens your error log. |
| `sberrors [ref]` (console) | The last errors, or one in full by its reference. |

Switches live under `errors` in `core.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `enabled` | `true` | The whole thing on or off. |
| `show` | `"everyone"` | Who sees the red boxes: `everyone`, `staff` or `off`. The console still gets every error. |
| `serverDetail` | `"staff"` | Who sees the real text of server errors. `everyone` shows it (scrubbed) to players too. |
| `serverErrorsToStaff` | `true` | Server errors that aren't any one player's (a timer, startup) go to staff who are online. |
| `logClientErrors` | `true` | Print players' client and page errors in the console. |
| `fadeSeconds` | `12` | How long a box stays. `0` keeps it until the log is opened. |
| `maxOnScreen` | `3` | Boxes at once. |

Your own resources get it with one line at the top of the client script, `catchErrors('my-resource')` from the SDK. Server side, commands, callbacks, `sb.on` listeners and `sb.logger(...).error(msg, err)` are reported for you; anything else you catch can go through `sb.errors.report(err, { source })`.

## The server count

About twice a day sb-core tells the public Spell-Box counter it's still running. It sends a random install id (made on first start, kept in `data/install-id`), the Spell-Box version and a rough player range like `11-50`. That's it: no server name, address, player names or config. The console says it's on once at start-up. To opt out, put this in `config/core.json` and restart:

```json
"counter": { "enabled": false }
```

A counter that's down never bothers your server: the ping just gives up quietly.

## Config files

| File | What's in it |
| --- | --- |
| `core.json` | Database, the login screen (`accounts`), the error box (`errors`), character limits, starting money and stage, money accounts, the default job, roles and owners. |
| `items.json` | Every item: label, weight, whether it stacks or can be used. |
| `jobs.json` | Jobs, their grades and pay, and what you need to get them (N.E.W.T.s for Aurors, that kind of thing). |
| `gangs.json` | Same idea as jobs, for gangs. |

sb-core never overwrites these once they exist, so updating won't nuke your changes. Break a file and it tells you exactly which field is wrong when the server starts.

### Money

Galleons, Sickles and Knuts (1 Galleon = 17 Sickles = 493 Knuts). Anywhere config asks for money you can write a plain number (that's Galleons) or spell it out: `"25g"`, `"5s"`, `"2g 8s 14k"`. Under the hood it's all whole Knuts, and every coin that moves is logged in `sb_money_log`.

Every character has a **purse** (what they carry) and a **Gringotts vault**, which opens once they leave Hogwarts. Anything paid into a student's vault lands in their purse instead.

### When the database has a bad moment

Saves that fail because the connection dropped or two writes collided are tried again on their own. If a character still can't be saved when their player leaves or the server stops, what was unsaved is written to `unsaved-characters.json` in sb-core's folder and put back the next time the database answers (at start-up, or within a minute). You don't need to touch that file; if it is still there after a start, the log says why.

`sb_money_log` grows for ever unless you set `economy.moneyLogDays` in `core.json` (for example `90`). The default, `0`, keeps everything.

### Looks

Each character keeps their own face, hair, skin and voice (the `appearance` column, made in the character creator). sb-core puts it back on every time the character is played and leaves their clothes alone, since those come from their gear. Characters made before this existed keep whatever look they have the first time they're played.

Looks only change through code (`player.appearance.set`, for a barber or a mirror). If you'd rather keep changes the game itself reports, set `characters.keepGameLookChanges` to `true` in `core.json`. It's off because a tampered client could otherwise rewrite its own face for good.

### NPC looks

A character can be played in the body of one of the game's own characters (a goblin, a ghost, Professor Fig) instead of the one made in the creator. It's off until you turn it on in `core.json`:

```json
"characters": {
  "npcLooks": {
    "enabled": true,
    "allowed": ["EleazarFig", "GerboldOllivander"],
    "creator": []
  }
}
```

`allowed` is what staff can hand out (the sb-admin player card, or `/npclook`), by the game's own character id. `"*"` lets staff give any id the game knows. `creator` is the short list every player may pick for themselves while making a character; leave it empty and nobody sees the choice.

The game forgets a disguise when the player leaves, so sb-core saves the choice with the character and puts it back on whenever they load or the game redraws them. While it's on, the game draws that character whole: worn gear and cosmetics don't show. From code it's `player.npcLook.get()`, `.set(id)` and `.clear()`, the `player:npcLookChanged` event, and `sb.npcLooks.list()`.

## Commands

| Command | Does |
| --- | --- |
| `/help` | Every command you're allowed to use, from every resource |
| `/me` | Your character at a glance |

Server console: `spellbox save` saves everyone now, `spellbox players` lists who's in play.

`sbmodules` prints the start-up summary again: version, database, which sb-* modules are running, which failed to start and which optional ones aren't installed.

`sbcheck` (or `sbcheck <session>`) asks players' clients what has their mouse and keyboard and prints the answer: which screen is open, whether a closed page still has a text box focused, whether some resource holds a control lock. That's the one to run when someone says their cursor is stuck. If a client notices the problem itself after a character loads, it shows up here on its own as a warning.

## For developers

Everything is in [`@spellbox/sdk`](../../packages/sdk) and the [guide](../../docs/creating-resources.md). The short version:

```ts
import { coins, waitForSpellBox } from '@spellbox/sdk';

waitForSpellBox().then((sb) => {
  sb.items.useable('butterbeer', (player) => {
    player.metadata.set('thirst', 0);
  });

  sb.callbacks.register('shop:buy', (player, item: string) => {
    return player.money.remove('purse', coins(0, 3, 10), `bought ${item}`) && player.items.add(item, 1);
  });
});
```

Put `sb-core` in your resource's `resourceDependencies` so it starts first.
