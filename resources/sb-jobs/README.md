# sb-jobs

Going on duty and getting paid. Every few minutes everyone with a paying job gets their wages in their Gringotts vault (jobs with `dutyRequired` only pay while you're on duty).

The jobs themselves live in sb-core's `jobs.json`, so every resource sees the same list. The default set is properly wizarding: the Auror Office, Magical Law Enforcement, St Mungo's, the Ministry, Gringotts, an apothecary, a wandmaker, the Three Broomsticks and Hogwarts staff.

## Running a workplace

Every job has a top grade marked `isBoss` (Head of the Auror Office, the Landlord of the Three Broomsticks, and so on). Bosses get `/boss`, a menu with their staff who are in town: promote or demote them to any grade below their own, let them go, or hire someone new. A job offer pops up for the other player to accept or turn down, so nobody gets hired by surprise.

## The job board

Jobs marked `"open": true` in `jobs.json` go on the Ministry job board (`/jobs`). Anyone who meets the requirements can sign up at the lowest grade. Out of the box that's the Patrol, the Ministry, the apothecary, the wandmaker and the Three Broomsticks. The Auror Office, St Mungo's and Gringotts hire through their bosses.

## Config

`config/jobs.json` has one setting: `paycheckMinutes` (default 15).

## Commands

| Command | Who |
| --- | --- |
| `/duty` | Graduates: on or off duty |
| `/job` | Your job and wages |
| `/jobs` | The Ministry job board |
| `/applyjob <job>` | Sign up for a job on the board |
| `/quitjob` | Hand in your notice |
| `/boss` | Bosses: manage your staff |
| `/hire <id>`, `/promote <id> <grade>`, `/fire <id>` | Bosses |
| `/setjob <id> <job> <grade>`, `/setgang <id> <gang> <grade>` | `admin.jobs` |
