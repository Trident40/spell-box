<p align="center">
  <img src="docs/assets/logo/spellbox-logo.png" alt="Spell-Box" width="760">
</p>

<p align="center">
  <a href="https://trident40.github.io/spell-box-docs/core/server-count"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fspellbox-stats.spellbox.workers.dev%2Fbadge" alt="Servers running Spell-Box"></a>
  <a href="https://github.com/Trident40/spell-box/releases/latest"><img src="https://img.shields.io/github/v/release/Trident40/spell-box?include_prereleases&label=latest&color=c9a227" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-c9a227" alt="MIT licence"></a>
</p>

<p align="center">
  <a href="https://trident40.github.io/spell-box-docs/downloads"><b>Download</b></a> ·
  <a href="https://trident40.github.io/spell-box-docs/"><b>Docs</b></a> ·
  <a href="https://trident40.github.io/spell-box-docs/guide/installation"><b>Install guide</b></a> ·
  <a href="https://trident40.github.io/spell-box-docs/guide/changelog"><b>Changelog</b></a> ·
  <a href="https://discord.gg/tkCjNeGZY6"><b>Discord</b></a>
</p>

 
An RP framework for [ArcaneMP](https://github.com/arcane-mp) (the Hogwarts Legacy multiplayer mod). Drop it into your server's `resources` folder and you've got the base for a proper roleplay server.

I wanted something that actually *feels* like Hogwarts, not a city RP framework with a wizard hat on. So in Spell-Box every character starts out as a student. You get sorted, go to class, pick up spells as you pass lessons, win (or lose...) points for your house, and sit your O.W.L.s and N.E.W.T.s. Once you graduate you leave Hogwarts behind and grown-up life opens up, and that's where most of the game is: a job, a Gringotts vault, a shop to run, a house with a door that locks, and a choice about which side of the Ministry you'd like to be on.

Your exam results follow you too. Want to be an Auror? Better have decent N.E.W.T.s in Defence, Charms, Potions and Transfiguration.

> 🧪 **Open beta.** Spell-Box is out and servers are running it. It's still moving fast, with a new build most weeks, so keep an eye on the [changelog](https://trident40.github.io/spell-box-docs/guide/changelog) when you update. Updating never overwrites your config files.

## What's in the box

- **Accounts of its own.** Every player gets a permanent Spell-Box id (like `SB-7KQ2MX`) and, if you want it, a full-screen login with a password and PIN before character select. Lose your PC and you still have your characters.
- **Characters.** Several per account, made in a live character creator, and each one picks where to wake up when they come back.
- **School life.** The Sorting Hat (random, its questions, or the student's own choice), years 1 to 7, a school day that runs itself with bells, lunch and curfew, lessons that teach spells, house points, O.W.L.s, N.E.W.T.s and graduation. The whole of Hogwarts is paced to take a day or two of play, not weeks.
- **Adult life.** Jobs with grades, wages and a boss who hires, fires and promotes. Gringotts, shops players own and staff, homes on a mortgage, owl post, two-way mirrors, Ministry licences, the Daily Prophet, creatures to keep and tame, herbs to grow and potions to brew.
- **Law, crime and consequences.** Aurors and the Patrol, holding cells and Azkaban, trials before the Wizengamot, a Knockturn Alley underworld to chase, and St Mungo's Healers to put everyone back together afterwards.
- **Say it and cast it.** With `sb-voicecast`, players say the incantation into voice chat and their wand casts the spell. The listening happens on their own PC and no audio ever leaves it.
- **Proper wizarding money.** Galleons, Sickles and Knuts (17 Sickles to a Galleon, 29 Knuts to a Sickle). Everything's stored in Knuts so nothing ever rounds weirdly, and every coin movement is logged.
- **Staff tools that do the job.** A staff menu on F7 and a web panel: bans, warns, reports, spectate, noclip, a live console, giving items, jobs and brooms, editing a character's year, house, exams and job, and unlocking the game's own doors.
- **A dev API you'll actually enjoy.** Grab a player, give them money, set their job, listen for events, add your own options to the 3rd eye and the quick menu. Everything's typed.
- **Speaks your players' language.** English, German, Dutch, Spanish, French, Italian, Hungarian, Polish, Portuguese, Thai, Turkish and Norwegian. Everyone picks their own on the login screen or with `/language`. Want to help polish a translation? See [TRANSLATING.md](TRANSLATING.md) 🌍
- **Built for big servers.** MySQL / MariaDB with a connection pool, batched saves and proper migrations. 300 characters save in well under a tenth of a second on a stock MariaDB. (SQLite is still there for poking at things locally.)

## It's a bunch of resources, not one big blob

Spell-Box is split up into twenty-eight pieces. There's a core that holds the important stuff, and everything else is its own resource sitting on top of it. Don't like how the character screen looks? Swap out `sb-characters`. Running an adults-only server? Just leave `sb-school` out. Want your own Sorting ceremony? Leave `sb-sorting` out. Want your own job system? Bin `sb-jobs` and write yours against the same API.

| Resource | What it does |
| --- | --- |
| [`sb-core`](resources/sb-core) | The heart of it: accounts, characters, money, items, jobs data, permissions, the database and the API. Every other resource needs this one. |
| [`sb-ui`](resources/sb-ui) | The HUD (health, breath, purse, location, clock and the lesson that's on), notifications, menus, text input and progress bar. |
| [`sb-login`](resources/sb-login) | The full-screen sign-in, registration and PIN screen. |
| [`sb-characters`](resources/sb-characters) | Character select and creation. |
| [`sb-school`](resources/sb-school) | Hogwarts: classes, exams, house points and graduation. |
| [`sb-sorting`](resources/sb-sorting) | The Sorting Hat: sorts new students at random, by its questions or by their own choice, with an optional school supplies list to buy first. Leave it out to sort by hand or with your own ceremony. |
| [`sb-spells`](resources/sb-spells) | Which spells each character knows, and playing the game's spell lessons. |
| [`sb-jobs`](resources/sb-jobs) | Duty and wages, the Ministry job board, and bosses running their workplace. |
| [`sb-gringotts`](resources/sb-gringotts) | The bank: deposits, withdrawals, transfers between vaults, statements. |
| [`sb-owlpost`](resources/sb-owlpost) | Send letters from anywhere and post parcels at Owl Post Offices. |
| [`sb-voicecast`](resources/sb-voicecast) | Say the incantation into voice chat and your wand casts it. Optional, and each player switches it on for themselves. |
| [`sb-mirrors`](resources/sb-mirrors) | Exchange names, send lines offline and take written calls through a two-way mirror. |
| [`sb-ministry`](resources/sb-ministry) | Issue and check Apparition and broom licences and trade permits. |
| [`sb-creatures`](resources/sb-creatures) | Creature pens to feed, groom and calm, wild creatures to tame with a W/A/S/D key game, and stops for keeper rounds. |
| [`sb-potions`](resources/sb-potions) | Herbology and Potions: herb plots to plant, water and pick, wild ingredients to gather, and cauldrons that brew potions which really do something. Feeds the shops and gives healers their medicine. Optional. |
| [`sb-shops`](resources/sb-shops) | Shops: Ministry-stocked counters, trade shops run by a job, and deed shops players buy, staff and keep the till of. Buying, selling to the shop, a ledger and the Ministry's levy. |
| [`sb-housing`](resources/sb-housing) | Homes: houses players buy outright, on a Gringotts mortgage, or rent. A front door that really locks, keys for friends, a storage chest, and eviction when the payments stop. |
| [`sb-inventory`](resources/sb-inventory) | The satchel (I): items, clothes you wear, a hotbar, trunks, chests and the ground. Item pictures by [hogwarts-icons](https://github.com/denizwp/hogwarts-icons) by denizwp. |
| [`sb-leveling`](resources/sb-leveling) | One level per character, 1 to 100, earned by time actually spent playing (AFK doesn't count), with a proper level-up moment and `/level`. |
| [`sb-billboards`](resources/sb-billboards) | Signs, posters, notices and live boards anywhere in the world, put up by staff with a ghost outline you aim like building. Designs, your own pictures by link (GIFs too), images and web pages. |
| [`sb-3rdeye`](resources/sb-3rdeye) | Hold Left Alt and look at someone or something to see what you can do: introduce yourself, show your papers, hand over coin or items, offer a job, give house points. Other resources add their own options. |
| [`sb-auror`](resources/sb-auror) | Aurors and the Magical Law Enforcement Patrol: Incarcerous, escorting, searches, wands, holding cells, Azkaban, fines, warrants, criminal records and wanted posters, all from the Auror Office (F5). |
| [`sb-wizengamot`](resources/sb-wizengamot) | Trials before the Wizengamot: cases sent up by the Aurors, prosecution and defence, exhibits, hearings in Courtroom Ten, verdicts by the bench or by vote, and appeals (U). Optional. |
| [`sb-prophet`](resources/sb-prophet) | The Daily Prophet: reporters write stories in the newsroom, editors approve them and send editions to press, and everyone buys the paper at a newsstand or has it brought by owl. |
| [`sb-crime`](resources/sb-crime) | Life on the wrong side of the Ministry: contraband, back-alley fences, illicit brewing, binding ropes, robbery and smuggling runs, with the Aurors investigating. Adults only. |
| [`sb-stmungos`](resources/sb-stmungos) | St Mungo's Healers: the fallen lie gravely wounded until a Healer brings them round (Rennervate, Episkey or a potion), with ward beds, patient notes, a hospital dispensary and the Healer's Office (K). Optional. |
| [`sb-menu`](resources/sb-menu) | The quick menu: one key lists everything your character can open right now, plus every Spell-Box key. Other resources add their own entries. |
| [`sb-admin`](resources/sb-admin) | Staff menu (F7) and web panel: bans, warns, reports, spectate, noclip, live console, staff roles. |

`sb-core` is the only one you have to run. Every resource has a page of its own in the [docs](https://trident40.github.io/spell-box-docs/modules/) that says what it does, what it needs, and what happens if you leave it out.

None of them reach into each other's code. They only talk to `sb-core` through its public API and events, which is exactly the same API your own resources get.

## Quick look at the API

```ts
import { coins, waitForSpellBox } from '@spellbox/sdk';

waitForSpellBox().then((sb) => {
  sb.on('player:graduated', (player) => {
    player.money.add('gringotts', coins(100), 'graduation gift from the Ministry');
    player.notify('Congratulations, graduate! 🎓');
  });
});
```

## Building on Spell-Box

Spell-Box is meant to be built on. Your resources get the same typed API the built-in ones use: players, money, jobs, school records, items, events, callbacks and UI. Read **[Making your own Spell-Box resources](docs/creating-resources.md)** and have a look at [`examples/ollivanders`](examples/ollivanders), a small wand shop you can copy and make your own. The docs site goes further, with [your first resource](https://trident40.github.io/spell-box-docs/build/your-first-resource) step by step, [recipes](https://trident40.github.io/spell-box-docs/build/recipes), [replacing a module](https://trident40.github.io/spell-box-docs/build/replacing-a-module) and the full [API reference](https://trident40.github.io/spell-box-docs/api/).

## Getting it on a server

You'll need an ArcaneMP server (1.18.2 or newer), Node 22.5 or newer, and MySQL 8+ or MariaDB 10.6+. Nothing gets compiled on the server and there's no `npm install` to run.

1. Grab the latest `spell-box-x.y.z.zip` from the **[Downloads page](https://trident40.github.io/spell-box-docs/downloads)** (they're all on [GitHub Releases](https://github.com/Trident40/spell-box/releases) too).
2. Copy the `sb-*` folders from the zip's `resources` folder into your server's `resources` folder. Don't rename them.
3. Make an empty MySQL database. `sb-core` creates the tables itself.
4. Start the server once, fill in `sb-core/config/core.json`, and start it again.

Each resource writes its own `config/` folder the first time it runs. The **[install guide](https://trident40.github.io/spell-box-docs/guide/installation)** walks through all of it, and there are pages for [your first hour](https://trident40.github.io/spell-box-docs/guide/first-hour), [updating](https://trident40.github.io/spell-box-docs/guide/updating) and [troubleshooting](https://trident40.github.io/spell-box-docs/guide/troubleshooting).

Stuck, or want to show off what you've built? Come and say hi on the [Spell-Box Discord](https://discord.gg/tkCjNeGZY6).

## The server count

The badge up top counts servers running Spell-Box. About twice a day `sb-core` sends a random install id, its version and a rough player range (like `11-50`). Nothing else: no server name, address or player names. Opt out with `"counter": { "enabled": false }` in `sb-core/config/core.json`. The full details are on the [server count](https://trident40.github.io/spell-box-docs/core/server-count) page.

## Repo layout

```
resources/sb-*         the resources (this is what goes on your server)
packages/sdk           @spellbox/sdk, types + helpers for building your own resources
packages/ui-kit        the shared look (theme, fonts, house crests) bundled into the UI pages
examples/ollivanders   an example resource built on the SDK
tests/                 runs every resource together on a fake ArcaneMP host
docs/                  guides
```

## Hacking on it

You'll need Node 22+ and pnpm.

```sh
pnpm install
pnpm verify   # typecheck, tests, build and package
```

### Versions

Spell-Box has one version, and every `sb-*` resource carries it. The root `package.json` is where it lives. To bump it, run

```sh
pnpm set-version 0.3.0
```

which updates every resource's `package.json` and the SDK's `SPELLBOX_VERSION` in one go. Don't edit the numbers by hand: `pnpm verify` stops if anything has drifted. On the server, `sb-core` prints the version when it starts and warns if any `sb-*` folder next to it is from a different release.

To build the zip yourself, `pnpm verify` leaves the finished resources in `build/resources/`.

Found a bug or got an idea? Open an issue or drop it in the [Discord](https://discord.gg/tkCjNeGZY6). PRs are very welcome.

## Thanks

The item pictures in the satchel, and the plant and cauldron pictures in `sb-potions`, come from [hogwarts-icons](https://github.com/denizwp/hogwarts-icons) by [denizwp](https://github.com/denizwp). They load from denizwp's CDN when a screen opens, they aren't part of this repo, and they're not covered by our MIT licence. Cheers for letting us use them 🙏

Huge thanks to **FrozenIceZ** for providing the in-game Hogwarts coordinates.

The speech engine and model inside `sb-voicecast` are Apache-2.0 work by other people, credited in the `NOTICE.txt` that ships with it.

## License

MIT, so do what you like with it. A shout-out is always appreciated though ❤️
