# sb-stmungos 💚

St Mungo's Hospital for Magical Maladies and Injuries, staffed by your players. When someone goes down they don't just pop back up somewhere: they lie **gravely wounded**, every Healer on duty gets the call and a marker on their map, and somebody has to come and bring them round. If nobody makes it in time they wake up in a ward bed instead, a bit poorer.

It's optional. It needs **sb-core** and **sb-ui**. It's a lot nicer with **sb-3rdeye** (the hands-on healing lives there), **sb-inventory** (potions), **sb-gringotts** (ward fees that dip into the vault) and **sb-auror** (curse wounds get reported, and nobody escapes custody by fainting).

## The job

It uses the `healer` job that already ships in `jobs.json`, so there's nothing to add:

| Grade | Title | Can |
| --- | --- | --- |
| 0 | Trainee Healer | Bring people round, treat wounds, read and write patient notes, draw from the stores |
| 1 | Healer | All of that, plus send people to the ward, let them out early, and report curse wounds to the Aurors |
| 2 | Healer-in-Charge | All of that, plus the **Staff** page: take people on, set grades, dismiss |

Every power sits at a grade you can move in `config/stmungos.json` (`staff`), and you can list more than one job there. Healers have to be on duty (`/duty`) unless you turn `dutyRequired` off.

Trying it out on your own? `/setjob <id> healer 2` skips the N.E.W.T. requirements.

## Going down

When a character falls (a creature, a duel, a long drop) they stay where they fell and get the wounded screen: what happened, how long they've got, and how many Healers know about it.

- Healers on duty are told, and the patient is marked on their map. One of them can say **I'm on my way** in the Healer's Office, and the patient sees who's coming.
- After a wait (2 minutes when a Healer is on duty, 20 seconds when nobody is) the patient can press **E** or type `/ward` to be carried to a ward bed.
- After 5 minutes they're carried there anyway.
- Logging out while wounded doesn't get you out of it. You wake in the ward when you come back.

Students are looked after too. They wake in the **hospital wing** rather than St Mungo's, and they aren't charged. Set `wounded.students` to `false` if you'd rather the school stayed as it was, or `wounded.enabled` to `false` to keep the game's own respawn and only use the healing side.

Someone tied up or in custody with sb-auror is never whisked away to a bed. They come round where they lay, still in ropes.

## Healing

Hold the 3rd eye on someone within reach:

- **Bring round**: for the gravely wounded. *Rennervate* needs nothing but a wand: 8 seconds, and they stand up at a quarter health. A potion is quicker and does more.
- **Treat wounds**: for anyone who's hurt but standing. *Episkey* gives back 30% and needs 45 seconds before you can cast it again. Potions have no wait.
- **Examine**: how they're doing, and what got them.
- **Send to the ward**: have a wounded patient carried to a bed.
- **Patient notes**: jumps into the Office with their file open.

No eye handy? `/rennervate <id>` and `/episkey <id>` do the same.

Out of the box three potions count as remedies:

| Item | Heals | Brings round at |
| --- | --- | --- |
| Wiggenweld Potion | 40% | can't |
| Essence of Dittany | 70% | 50% |
| Blood-Replenishing Potion | 100% | 80% |

Change them, or add your own, under `remedies`.

**First aid**: when no Healer is on duty, anyone carrying a remedy that can bring someone round may use it on the wounded. So a friend with a phial of dittany can save you the trip. (`firstAid` turns this off, or lets it work while Healers are about too.)

## The Healer's Office

**K** (or `/healer`) opens it for Healers. Players can move the key under the game's Controls. Inside, **1** to **5** switch pages, **/** jumps to the search box and **Esc** closes it.

- **The wounded**: everyone waiting, what got them, how far away they are and how long until they're carried off. Plus what you're carrying.
- **The ward**: the beds and who's in them, with a button to let someone out early (they leave in full health).
- **Patient notes**: everyone St Mungo's has treated. Search by name or reference, add your notes to a visit, and send curse wounds on to the Auror Office. The report names the patient, never who did it. That's the Aurors' job to find out.
- **The stores**: draw Wiggenweld, dittany and Blood-Replenishing Potion for your rounds, at cost, up to five of each.
- **Staff** (Healer-in-Charge only): who's in town, set grades, dismiss, and offer someone a place.

## The ward

Staff set the beds up in game. Stand where you want it and type:

```
/mungoplace bed <name> [label]     a ward bed at St Mungo's (add as many as you like)
/mungoplace wing <name> [label]    a bed in the Hogwarts hospital wing, for students
/mungoplace exit                   where patients are let out
/mungoplace remove <name>
/mungoplace list
```

A patient rests for 45 seconds and leaves at 60% health. They can't wander off while they rest. Until you place a bed, patients wake wherever the game normally respawns them, so put at least one down.

`/mend <id>` is the staff fix-all: full health, on their feet and out of the ward.

Both need the `admin.stmungos` permission.

## Money

- Waking in the ward costs **10 Galleons**, purse first, then the vault. What someone can't pay is let go.
- Being healed by a Healer is free by default (`fees.revive`, `fees.treat`).
- The hospital pays its Healers on top of their wage: **6 Galleons** for bringing someone round, **2** for treating them, once per patient every ten minutes so nobody farms a friend.
- `fees.mode` is `"vanish"` (the money leaves the game) or `"fund"` (it goes into the hospital fund, which the Healer-in-Charge can see on the ward page).

## Brewing your own

If you run a potions resource, it can teach St Mungo's new remedies without touching the config:

```ts
import { getStMungos, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();
const teach = () => getStMungos()?.remedies.register('murtlap_essence', { heal: 25, revive: null, castMs: 1500, source: 'my-potions' });
teach();
sb.on('stmungos:ready', teach);   // St Mungo's started after you, or restarted
```

Want Healers to brew or buy everything? Set `"dispensary": {}` and the stores close.

Other resources can also call `revive`, `treat`, `admit`, `discharge`, ask `isWounded`, and use `exempt()` to keep their own arenas or duels out of it. Events: `stmungos:wounded`, `stmungos:revived`, `stmungos:treated`, `stmungos:admitted`, `stmungos:discharged`.

## Config

`config/stmungos.json` is written with the defaults the first time the resource starts. The ones people change most:

```json
{
  "key": "k",
  "wounded": { "bleedOutSeconds": 300, "waitSeconds": 120, "waitSecondsNoHealers": 20, "students": true },
  "ward": { "restSeconds": 45, "health": 60 },
  "fees": { "ward": "10g", "students": false, "mode": "vanish" },
  "pay": { "revive": "6g", "treat": "2g", "cooldownMinutes": 10 }
}
```

The full list is on the docs site.
