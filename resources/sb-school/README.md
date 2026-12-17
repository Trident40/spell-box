# sb-school

Hogwarts. Every new character arrives as a first year and gets sorted. From there it's a school day that runs itself: bells, classes in real classrooms, lunch in the Great Hall, curfew in your common room. Spells are learned in class, house points pile up, O.W.L.s and N.E.W.T.s get sat, and then it's graduation and adult life.

School is meant to be the opening chapter. With the defaults, all seven years take about 8 to 10 hours of play.

Leave this resource out and you've got an adults-only server: set `characters.startingStage` to `"graduate"` in sb-core's `core.json`.

The full write-up (every setting and command) is on the docs site, under Modules > sb-school. The short version:

## The school day

A 4 hour cycle that repeats around the clock: 5 classes of 15 minutes, lunch, 5 more classes, free time, curfew. The game clock follows it (morning lessons in daylight, curfew at night) and the Great Hall tables are laid to match.

Each year is split into sections by house pairing (Gryffindor with Slytherin, Hufflepuff with Ravenclaw), and every slot the timetable rotates them through their subjects. Lessons run themselves when no professor is on. A professor can take over any of them with `/class start`.

## Getting students to class

At every bell, students get the game's gold mission route to their classroom on the map, minimap and compass. Walk into the room and you're marked present. `/pointme` casts the Four-Point Spell if you'd rather be told which way to go.

For that, sb-school needs to know where the rooms are. Stand in each one and type `/place set <id>` (a subject id, `great_hall`, `library` or `common_<house>`). It's saved to `config/places.json`. `/getloc` output pastes straight into that file too.

## Learning spells

Each spell belongs to one subject and year (Lumos in first-year Charms, Expelliarmus in second-year Defence...). Sit through the lesson to get the theory, then trace the game's own wand lesson to master it. Fumbled it? `/practice`. Missed the class? `/study <subject>` in the library.

## Moving on

Students move up a year after 4 classes. O.W.L.s (year 5) and N.E.W.T.s (year 7) are graded from what they've mastered, then they graduate. From year 5, `/leaveschool` lets them go early.

Everyone keeps their Hogwarts record for life. Job bosses, Aurors and staff can pull it up with `/transcript <id>`, and players can hand theirs over with `/showrecord <id>`.

## Also in here

The House Cup (and the Reception Hall hourglasses fill to the real points), prefects and detention, `/outofbed` at curfew, pocket money, and the duelling table rising for Defence spell lessons.

## For developers

```ts
import { getSchool } from '@spellbox/sdk';

getSchool()?.awardPoints(player, 10, 'won the duelling club');
getSchool()?.guide(player, 'library');
const record = await getSchool()?.transcript(citizenId);
```

It fires `player:sorted`, `player:lessonPassed`, `player:examRecorded`, `player:yearAdvanced`, `player:graduated`, `school:classStarted`, `school:classEnded` and `school:houseCupWon` on the shared bus.
