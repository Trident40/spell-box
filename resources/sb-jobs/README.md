# sb-jobs

Going on duty and getting paid. Every few minutes everyone with a paying job gets their wages in their Gringotts vault (jobs with `dutyRequired` only pay while you're on duty).

The jobs themselves live in sb-core's `jobs.json`, so every resource sees the same list. The default set is properly wizarding: the Auror Office, Magical Law Enforcement, St Mungo's, the Ministry, Gringotts, an apothecary, a wandmaker, the Three Broomsticks and Hogwarts staff.

## Running a workplace

Every job has someone in charge: grades marked `isBoss`, and always the top grade of every job (Head of the Auror Office, the Landlord of the Three Broomsticks, and so on), even if `jobs.json` forgot to mark it. Bosses get `/boss`, the staff page: the whole team, in town or not, with who's on duty and when the others were last seen. Promote or demote anyone below you a grade at a time, let them go (it asks twice), or take on someone in town. A job offer pops up for the other player to accept or turn down, so nobody gets hired by surprise; it's checked against the job's requirements before it's sent, and one offer per person at a time.

Staff who are away can be managed too: the change waits in the staff book and lands the next time they play, with an owl saying who did it. A promotion keeps people on duty.

## The job board

Jobs marked `"open": true` in `jobs.json` go on the Ministry job board (`/jobs`), pinned up as notices with the starting grade and pay. Each one says whether you qualify, and if not, exactly what you're missing (an O.W.L., a N.E.W.T., a level). Anyone who meets the requirements can sign up at the lowest grade. Out of the box that's the Patrol, the Ministry, the apothecary, the wandmaker and the Three Broomsticks. The Auror Office, St Mungo's and Gringotts hire through their bosses.

## Your post

`/job` opens your post: go on or off duty, your wages and a countdown to the next ones, and the ranks of your workplace. While you're on duty the HUD shows it, with the time to your next wages.

## Rounds of work

Seven working jobs come with actual work to do: the Hogwarts caretaker's staff, the Hogsmeade street sweepers, Scourgify & Shine Window Cleaners, the Hogwarts greenhouses, the Owl Post Office, the Hogsmeade Shopkeepers' Guild and the magical creature keepers. All seven are on the job board, pay a wage, and have three grades with the top one in charge.

A **round** is a handful of stops drawn at random from a pool of points in the world. Start one from the Rounds tab of the job page (`J`), from the job's own desk on the 3rd eye, or with `/round`. The next stop is marked on the map and shown on the HUD tracker. Walk there and hold the work key (`H`), pick the option on the 3rd eye, or type `/work`: a short bar fills, and the next stop comes up. The last stop pays the round's piece-work into the vault, on top of the wage. Owl post rounds start at the post office counter and run against the clock; late parcels pay half.

What keeps it honest: you have to be on duty, the server checks where you're standing and how long the bar ran, the stops are random, there's a pause between rounds, and there's a cap on rounds and on piece-work per hour. Nothing happens while you're tied up, held, or marked away. A round is dropped unpaid if you go off duty, change job or leave it for too long.

Students can do the caretaker's and the greenhouse rounds as paid chores, without holding the job: half the piece-work, no wage, not during a lesson and not after curfew (both need sb-school). `students` in the config changes all of that.

### Routes

The work is plain data in `config/routes.json`, written with the shipped routes on first start: per job an `about` line, `pools` of points and the `rounds` that draw from them. Positions are world centimetres, what `/getloc` prints.

Where the game's own data gives a spot, the pool ships with it: the castle classrooms and corridors (caretaker), the castle windows (window cleaner), the greenhouse beds, the beast pens and the paddock (creature keeper). There are no coordinates for Hogsmeade anywhere, so those pools ship empty and the page says "No route laid out yet": the sweeper's `streets`, the window cleaner's `shopfronts`, the owl post's `office` and `doors`, the shop assistant's `errands`, and every job's `desk`. Staff with `admin.jobs` fill them standing on the spot:

```
/jobpoint add hogsmeade_sweeper streets Outside the Three Broomsticks
/jobpoint list hogsmeade_sweeper
/jobpoint remove hogsmeade_sweeper streets <id>
```

Placed points are kept in the database and merged with the file. The pool `@shops` is every shop counter sb-shops knows about: restocking and parcel rounds use it, so they have somewhere to go as soon as there are shops.

Other resources can give a job its work through the export: `getJobs()?.tasks.register(job, route, resourceName)`. It fires `jobs:roundStarted`, `jobs:pointDone`, `jobs:roundFinished` and `jobs:roundAbandoned`.

### Servers set up before 0.2.37

sb-core only writes its `config/jobs.json` on a first start, so an existing server doesn't get the seven jobs by itself. sb-jobs says so in the console and writes them, ready to paste, to `sb-jobs/config/jobs-to-add.json`. Copy the entries into sb-core's `config/jobs.json` and restart.

### The books

The job page shows what you earned today (wages and piece-work) and how many rounds you did. Bosses get "Rounds this week" on the staff page: who did how many rounds, and what it paid. Days are the server's UTC days.

## Config

`config/jobs.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `paycheckMinutes` | `15` | How often wages are paid. |
| `key` | `"j"` | Opens the job page. `""` for no key. Players can rebind it. |
| `workKey` | `"h"` | Does the task at the stop you're standing at. |
| `tasks.enabled` | `true` | Rounds of work on or off. |
| `tasks.cooldownSeconds` | `45` | Pause between two rounds. |
| `tasks.holdSeconds` | `6` | How long the bar takes at a stop (a round can set its own). |
| `tasks.reach` | `400` | How close you have to stand, in cm (a point can set its own `radius`). |
| `tasks.maxRoundsPerHour` | `10` | Paid rounds per hour, per character. |
| `tasks.maxBonusPerHour` | `"60g"` | Piece-work per hour, per character. |
| `tasks.roundMinutes` | `20` | A round left alone this long is dropped. |
| `tasks.lateShare` | `0.5` | Share of the piece-work a late timed round still pays. |
| `tasks.payInto` | `"gringotts"` | Or `"purse"`. |
| `tasks.clip` | the game's crouch | The animation played while the bar fills. `""` for none. |
| `students.chores` | `true` | Students may do rounds as chores. |
| `students.jobs` | `["hogwarts_caretaker", "greenhouse"]` | Which jobs' rounds. |
| `students.payPercent` | `50` | Their share of the piece-work. |
| `students.duringClass` | `false` | Allowed while a lesson is on. |
| `students.duringCurfew` | `false` | Allowed after curfew. |

A config file from before these settings keeps working: whatever is missing takes its default.

## Commands

| Command | Who |
| --- | --- |
| `/duty` | Graduates with a post: on or off duty |
| `/job` | Your post, wages and duty (page) |
| `/jobs` | The Ministry job board (page) |
| `/applyjob <job>` | Sign up for a job on the board |
| `/quitjob` | Hand in your notice |
| `/boss` | Bosses: the staff page |
| `/hire <id>`, `/promote <id> <grade>`, `/fire <id>` | Bosses. `<id>` is a session number. `/promote` and `/fire` also take a citizen id for staff who are away (`/hire` needs them in town) |
| `/setjob <id> <job> <grade>`, `/setgang <id> <gang> <grade>` | `admin.jobs` |
| `/round [name]`, `/round list`, `/round stop` | Start a round, see what's on offer, or drop the one you're on |
| `/work` | Do the task at the stop you're standing at (same as the work key) |
| `/jobpoint add <job> <pool> [name]`, `remove <job> <pool> <id>`, `list [job] [pool]` | `admin.jobs`: task points, placed where you stand |

## Keys

`J` opens the job page and `H` works at a stop. Both are set in the config and can be rebound by each player in the game's key settings.
