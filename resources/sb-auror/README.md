# sb-auror ⚖️

Law and order for your town. Aurors and the Magical Law Enforcement Patrol can tie people up with Incarcerous, lead them by the arm, search them, take their wand, and then decide what happens in the **Auror Office**: a caution, a fine, a holding cell or a stretch in Azkaban. Everything goes on a criminal record that stays in the database, and wanted posters go up on your sb-billboards boards by themselves.

It needs **sb-core**. It gets a lot better with **sb-3rdeye** (all the hands-on stuff lives there), **sb-inventory** (searching and seizing), **sb-gringotts** (fines that dip into the vault) and **sb-billboards** (wanted posters).

## Who can do what

By default two jobs from `jobs.json` are law enforcement. Each power unlocks at a grade, and you can move any of them in `config/auror.json`:

| Power | Auror Office | Magical Law Enforcement Patrol |
| --- | --- | --- |
| Restrain, escort, search, holding cells, fines, records | Trainee Auror (0) | Patrol Wizard (0) |
| Take a wand | Trainee Auror (0) | Senior Patrol Wizard (1) |
| Send to Azkaban | Auror (1) | never |
| Issue warrants | Senior Auror (2) | Patrol Captain (2) |
| Pardon a case | Head of the Auror Office (3) | never |

Officers have to be on duty (`/duty`) unless you turn `dutyRequired` off. The top grade of each force is its boss: they hire, fire and promote from the usual jobs boss menu (`/boss`), or from the **Personnel** page of the Auror Office.

## On the street

Hold the 3rd eye on someone within reach:

- **Incarcerous (restrain)**: a short cast, then ropes. They can't walk, cast, or touch their satchel. If they log out tied up, they come back tied up where they were.
- **Relashio (release)**: off come the ropes.
- **Lead them by the arm**: they walk behind you until you let go.
- **Search them**: you see their purse and satchel. Contraband is at the top of the list, worst first, marked ⚠ with its class (A, B or C), and when there's more than one piece a single row seizes all of it. Senior officers can seize anything. What's seized goes to the evidence locker, and if there are open reports you're asked whether it belongs on one.
- **Confiscate their wand / Give it back**: no wand, no spells.
- **Open a case file / Check their record**: jumps straight into the Office with them picked.

Someone who's tied up can press **Space** to struggle. It takes a few seconds and works one time in five, with a breather in between. Nobody can struggle while they're being led. Officers on duty nearby (within 50 m) hear about it when someone breaks free. Don't like it? Set `restrain.struggle` to `false`.

There are commands too, for when the eye isn't handy: `/incarcerous <id>`, `/relashio <id>`, `/escort <id>`, `/search <id>`, and `/backup`, which sends a Patronus to every officer on duty and puts a marker on their map.

## The Auror Office

**F5** (or `/auror`) opens it for officers. Players can move the key under the game's Controls. Inside, **1** to **6** switch pages, **/** jumps to the search box and **Esc** closes it.

- **Case file**: pick the suspect (anyone in town, or a citizen id or case reference for someone who isn't), tick the charges, add notes, and choose: caution, fine, holding cell or Azkaban. The fine, the cell time and the Azkaban time add up as you tick, and nothing is filed until you've checked the sentence sheet. Fines come out of the purse first and then the vault, even for someone who isn't in town (split across both if neither covers it alone). Anything they can't pay is noted on the case. Someone who isn't in town can be cautioned or fined, but not locked up: the Office offers to issue a warrant instead.
- **Wanted**: open warrants as parchment posters. Issue a new one with a reason and an optional reward, or withdraw one. Filing a case against someone serves their warrants.
- **Records**: search everyone on file by name, citizen id or case / warrant reference, in town or not. A record shows every case and warrant, with totals over the whole record (fines, what's still owed, Azkaban sentences). Heads of the Office can pardon a case here: it stays on file, marked as pardoned, and lets them out if they're still inside.
- **Custody**: everyone in a cell or Azkaban, how long they've got left, and a button to let them out early.
- **Investigations**: open crime reports and the evidence locker (see below).
- **Personnel** (the head of a force only): who's in town from the force, with their rank and duty. Set anyone below you to another rank, dismiss them, or offer someone in town a post at the lowest rank (they answer on their own screen, and the usual job requirements apply).

## Cells and Azkaban

Time only counts down while the prisoner is in town, so nobody waits out their sentence by logging off. Anyone who wanders too far gets pulled back, and told so. When the time's up they're let out at the release point. Someone let out early while they're away (a pardon, the Custody page) is walked to the release point, with their wand back, the next time they arrive.

Staff set the places up in game. Stand where you want it and type:

```
/aurorplace azkaban                 where Azkaban prisoners are kept
/aurorplace release                 where people are let out
/aurorplace cell <name> [label]     a holding cell (add as many as you like)
/aurorplace remove <name>
/aurorplace list
```

Until Azkaban and a release point exist, the Office won't send anyone there and says so. A holding cell goes to whichever one is emptiest.

Staff with `admin.auror` also get `/release <id>` (out of custody, ropes off, wand back) and `/clearrecord <id or citizen id>` (pardons every case on their record and closes their warrants).

## Wanted posters

If sb-billboards is running, every board whose name contains `wanted` shows the open warrants as posters, and a "no one is wanted" notice when there aren't any. Change the word with `billboards.match`.

## Investigations

Crimes leave a report by themselves. sb-crime files one for a robbery, an unlawful binding, a smuggling tip-off and the odd back-alley deal, and any resource can file its own with `getAuror().report()`. A report says what happened, where, when, and what a witness could say about who did it. It never names anyone.

On the Investigations page, officers with the `records` power read the open reports, write one up themselves, link a suspect, attach evidence from the locker, and open a case file from a report. Filing that case closes the report as charged, with the case reference on it. A report can also be closed without charges, with a line saying why. Officers who can issue warrants can destroy a piece of evidence, or hand it back to its owner when they're in town. Contraband is never handed back.

The Office keeps 60 reports open at most (`investigations.maxOpen`). Past that, the oldest goes cold.

Seizing contraband pays a small bounty by class: 1, 3 or 8 Galleons, into the officer's vault, or the Ministry treasury with `search.bounty.payTo: "treasury"`. One bounty per officer and suspect every 30 minutes.

Other resources can tie someone with an ordinary rope where Incarcerous would be wrong: `restrain(target, undefined, { kind: 'rope', maxSeconds: 300 })`. It holds the same way, has a time limit, and anyone may cut it.

## Config

`config/auror.json` is written the first time the server starts. The bits you'll most likely touch:

| Setting | Default | What it does |
| --- | --- | --- |
| `key` | `"f5"` | Opens the Office. F9 and F12 can't be used. |
| `dutyRequired` | `true` | Only work while on duty. |
| `forces` | auror, mlep | Which jobs are law enforcement and the grade each power unlocks at. |
| `reach` | `250` | How close you have to be for hands-on stuff, in cm. |
| `restrain.castMs` | `1500` | How long Incarcerous takes. |
| `restrain.struggle` / `breakChance` / `struggleCooldown` | `true` / `0.2` / `30` | Struggling free. |
| `restrain.keepOnLogout` | `true` | Logging out doesn't untie you. |
| `search.contraband` | `["dark_artefact"]` | Items any officer can seize. |
| `search.seizeAnythingFrom` | `2` | Grade that can seize anything. `-1` for nobody. |
| `search.bounty` | on, `"officer"`, `"1g"` / `"3g"` / `"8g"`, 30 min | What seizing contraband pays by class (`classC`, `classB`, `classA`), who gets it (`payTo`), and the wait per suspect (`cooldownMinutes`). |
| `investigations.enabled` / `maxOpen` | `true` / `60` | Crime reports and the evidence locker. |
| `cells.maxMinutes` / `defaultMinutes` | `15` / `5` | Holding cell limits. |
| `azkaban.maxMinutes` | `60` | Longest Azkaban sentence. |
| `fines.max` | `"1000g"` | Biggest fine on one case. |
| `fines.mode` | `"vanish"` | `"vanish"` takes fines out of the game, `"treasury"` keeps them in a Ministry treasury the Office can see. |
| `fines.fromVault` | `true` | Take the rest from Gringotts when the purse runs dry. |
| `charges` | 18 charges | Every charge with its fine and Azkaban minutes. Add your own. |
| `warrants.maxReward` | `"500g"` | Biggest reward on a warrant. |
| `billboards.enabled` / `match` | `true` / `"wanted"` | Posters on sb-billboards boards. |
| `backup.seconds` | `180` | How long a backup marker stays on the map. |

## For developers

```ts
import { getAuror } from '@spellbox/sdk';

const auror = await getAuror();
if (auror && auror.isRestrained(player)) { /* ... */ }
const record = await auror?.record(citizenId);
```

The export has `powers`, `can`, `isRestrained`, `restrain`, `release`, `escort`, `stopEscort`, `hasWand`, `takeWand`, `returnWand`, `charge`, `custody`, `prisoners`, `free`, `warrant`, `closeWarrant`, `wanted`, `record`, `treasury`, `restraint`, `contraband` (`flag`, `unflag`, `get`, `list`), `addCharge`, `report`, `reports`, `closeReport` and `evidence`. Events on the bus: `auror:restrained`, `auror:released`, `auror:charged`, `auror:custody`, `auror:freed`, `auror:warrant`, `auror:backup`, `auror:reported`, `auror:reportClosed`, `auror:seized`.

Migrations `008_reports` and `009_evidence` add the two tables and run on their own.

Every officer action also lands in the sb-admin activity log.
