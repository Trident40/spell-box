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

## Config

`config/jobs.json` has one setting: `paycheckMinutes` (default 15).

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
