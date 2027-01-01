# sb-wizengamot 🏛️

Trials before the Wizengamot. When a fine on the street isn't enough, an Auror sends the case up to the court instead: it gets a file, a prosecutor, a defence, a hearing in Courtroom Ten and a verdict from the bench. The sentence goes straight back to the Auror Office, so cells, Azkaban, fines and criminal records all keep working the way they already do. Anyone who thinks they were charged unfairly can appeal, and the Chief Warlock can strike a conviction from their record.

It's optional. It needs **sb-core** and **sb-auror**. It's nicer with **sb-3rdeye** (send someone up or hold them in contempt by looking at them), **sb-billboards** (the court list on a board outside the courtroom) and **sb-owlpost** (an owl when you're charged or summoned while away).

## Who sits where

Two whitelist jobs come with it. Both need a graduate, and the top rank of each is its boss, with the usual boss menu (`/boss`) and a **Personnel** page inside the court screen to hire, promote and dismiss.

| Wizengamot | What they can do |
| --- | --- |
| Court Scribe (0) | Keep the court record |
| Interrogator (1) | Prosecute: take cases, file them, put exhibits before the court |
| Elder of the Wizengamot (2) | Preside: open a hearing, rule on objections and exhibits, give the verdict |
| Chief Warlock (3) | Hear appeals and overturn convictions. Boss. |

| Advocates' Chambers | What they can do |
| --- | --- |
| Junior Advocate (0), Advocate (1) | Defend: offer to take a case, put exhibits, object |
| Head of Chambers (2) | The same, and runs the chambers. Boss. |

Every power is a grade number in `config/court.json`, so you can move them. Officers who can fine people (by default every Auror and Patrol wizard) can also send a case up for trial.

## A case from start to finish

1. **Charges.** An officer or an Interrogator opens the court screen (**F4** or `/court`), picks the accused, ticks the charges and writes what happened. The charges are the Auror Office's own list, plus three the court adds: contempt of the Wizengamot, lying to the Wizengamot, and failing to answer a summons. The accused is told, by owl if they're away.
2. **The two sides.** An Interrogator takes the prosecution. An advocate offers to defend and the accused says yes or no on their own screen. The bench can appoint either. Both sides put exhibits before the court, and the bench admits or strikes each one.
3. **The hearing.** A presiding member opens it from the courtroom. If the accused isn't there they're summoned: a prompt offers to take them to the dock (`summons.teleport`). The bench moves the hearing through its stages (opening, plea, prosecution, defence, closing words, deliberation), can bind the accused in the chair, call for order, and throw people out. The accused enters their plea on their own screen. Either side can object, and the bench sustains or overrules. Everything lands on the court record with the time and the name.
4. **The vote.** With `verdict.mode` on `auto`, once three or more members are in court (`verdict.quorum`) the bench has to put it to a vote, and can't go against the result. `judge` leaves it to the bench alone, `vote` always asks.
5. **Verdict.** The bench ticks which charges stick and picks the sentence: a caution, a fine (their own figure, up to `sentence.maxFine`), a holding cell or Azkaban. The court can hand down longer than an officer on the street (`sentence.azkabanMultiplier`). Cleared means cleared: the ropes come off and the wand goes back. The conviction is written to their criminal record by the Auror Office, signed by the court.

If the accused never turns up, the bench can hear the case without them after `session.absentAfterMinutes`. They can only be cautioned or fined that way, and a warrant can go out with the verdict.

If the presiding member leaves mid-hearing, the court adjourns and the case goes back on the list.

## Appeals

Anyone with a conviction less than `appeals.days` old can appeal it once, from the court screen or with `/appeal <case reference> <why>`. It costs `appeals.fee`. Only a member with the `overturn` power (the Chief Warlock) can hear it. If the conviction is overturned the Auror record is pardoned, they walk free if that case is holding them, and the fine is paid back to their vault (`appeals.refundFines`).

## Setting up the courtroom

Staff with `admin.court` stand on each spot and run:

```
/courtplace bench
/courtplace dock
/courtplace prosecution
/courtplace defence
/courtplace witness
/courtplace gallery
/courtplace exit
```

Only the bench is needed for hearings to be held there. The dock is where summoned people arrive and where the chair binds them, and the exit is where people thrown out of court end up. A second courtroom is `/courtplace bench two Courtroom Two`. `/courtplace list` shows what's placed and `/courtplace remove <room> [point]` takes it away. Until a bench is placed, hearings can be opened from anywhere.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/court` | everyone | Opens the court screen (also **F4**; players move the key under the game's Controls) |
| `/appeal <case reference> <why>` | everyone | Appeals one of your convictions |
| `/order` | presiding member | Calls the courtroom to order |
| `/courtplace ...` | `admin.court` | Places or removes courtroom points |
| `/courtdismiss <case> [reason]` | `admin.court` | Strikes a stuck case from the list |

## For developers

```ts
import { getWizengamot } from '@spellbox/sdk';

const court = getWizengamot();
const filed = await court?.file({ citizenId, charges: ['theft'], summary: 'Caught at the till.' });

sb.on('wizengamot:closed', (c) => {
  if (c.verdict === 'guilty') console.log(`${c.accused} was convicted in ${c.ref}`);
});
```

The API: `powers`, `can`, `file`, `appeal`, `get`, `docket`, `casesFor`, `exhibits`, `transcript`, `sessions`, `dismiss`. Events: `wizengamot:filed`, `wizengamot:session`, `wizengamot:stage`, `wizengamot:plea`, `wizengamot:closed`.

The court leans on a few additions to sb-auror that your own resources can use too: `getAuror().charges()` lists the charge sheet, `charge()` takes a `fine` and an `as` (who signs the file) from trusted callers, `pardon(ref, by?, as?)` strikes a case, and `auror:pardoned` fires when one is struck.

## Config

`config/court.json` is written with the defaults the first time the resource starts. The ones you're most likely to touch:

| Setting | Default | What it does |
| --- | --- | --- |
| `key` | `"f4"` | Default key for the court screen |
| `court.powers` | record 0, prosecute 1, preside 2, overturn 3 | Grade each power unlocks at |
| `defence.legalAid` | `"15g"` | Paid to the defender when a case closes. `"0"` turns it off |
| `session.needsProsecutor` | `true` | No hearing without a prosecutor |
| `verdict.mode` | `"auto"` | `judge`, `vote` or `auto` |
| `sentence.maxFine` | `"2500g"` | The most the bench can fine |
| `sentence.azkabanMultiplier` | `2` | How much longer than the charge sheet the court can sentence |
| `contempt.fine` | `"25g"` | Fine for contempt of court |
| `appeals.days`, `appeals.fee` | `7`, `"10g"` | How long a conviction can be appealed, and the cost |
| `docket.public` | `true` | Whether everyone can read the court list and judgments |
| `billboards.match` | `"court"` | Boards with this in their name show the court list |
| `addJobs` | `true` | Adds the two jobs when your `jobs.json` doesn't have them |
