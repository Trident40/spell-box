# sb-school

Hogwarts. Every new character arrives as a first year. From there it's a school day that runs itself: bells, classes in real classrooms, lunch in the Great Hall, curfew in your common room. Spells are learned in class, house points pile up, O.W.L.s and N.E.W.T.s get sat, and then it's graduation and adult life.

School is meant to be the opening chapter. With the defaults, all seven years take about 8 to 10 hours of play.

Leave this resource out and you've got an adults-only server: set `characters.startingStage` to `"graduate"` in sb-core's `core.json`.

The full write-up (every setting and command) is on the docs site, under Modules > sb-school. The short version:

## The Sorting

The school keeps each student's house, but it doesn't choose it. New students arrive unsorted, and one of three things sorts them:

- **sb-sorting**, the Sorting Hat, when the server runs it: at random, by the Hat's questions or by the student's own choice, in the character creator or in game. See its README.
- **Staff**, with `/sortplayer <id> <house>`.
- **Your own resource**: `getSchool().sort(player, house)` puts them in a house and fires `player:sorted`. The school fires `player:needsSorting` each time an unsorted student's character loads, which is where a ceremony of your own starts.

Updating from a version where the Hat lived here? `sorting` and `sortingQuiz` in `school.json` and the questions in `config/sorting.json` aren't read by sb-school any more. sb-sorting takes them over on its first start. If it isn't running, the school says so in the log at every start until you add it or delete those two lines.

## The school planner

Press **O** (or type `/school`) and the planner opens: one screen for everything that used to be read out of the chat.

- **Timetable.** The rolling day with the class that's on now and your next one picked out, where each is, a countdown to the bell, lunch and curfew. *Show me the way* puts up the gold route (what `/nextclass` does), *Point Me* casts the Four-Point Spell (`/pointme`), and there are one-click routes to your common room, the library and the Great Hall.
- **House Cup.** The four hourglasses with this term's points, who leads, the latest awards and deductions with their reasons, and what you've earned for your house this term and over all your years.
- **My record.** Your year and how far through it you are, every subject with lessons passed and what comes next, O.W.L. and N.E.W.T. grades, spells mastered, and buttons to practise a spell, study a missed lesson or enrol in an elective.
- **Staff.** Only for those who can already do these by command: professors and staff (`school.teach`, `school.points`, `school.housecup`) and prefects. Start a class from a drop-down of subjects and lessons, see who's seated, mark a student present, dismiss (with or without a pass), give or take house points from a student picked from a list with the nearby ones first, pass a lesson, hand out or lift a detention, and see who's out of bed.

Every button runs the same code as its chat command, checked on the server, so the limits are the same (50 points a go for staff, 5 for prefects, and so on). The chat commands all still work. `/timetable`, `/housecup`, `/housepoints`, `/subjects`, and `/points`, `/class` and `/transcript` typed on their own open the planner on the right page for players who have it, and answer in chat otherwise.

Players can move the key under the game's Controls. `planner.key` in `school.json` changes the default, and `planner.enabled: false` switches the screen off altogether. The planner needs sb-ui.

With sb-3rdeye running, professors and prefects looking at a student also get **Mark present**, **Give detention**, **Lift detention** and **Open in the school planner** (sb-3rdeye's own **Award / Take house points** is still there). Without sb-3rdeye nothing changes.

## The school day

A 4 hour cycle that repeats around the clock: 5 classes of 15 minutes, lunch, 5 more classes, free time, curfew. The game clock follows it (morning lessons in daylight, curfew at night) and the Great Hall tables are laid to match.

Each year is split into sections by house pairing (Gryffindor with Slytherin, Hufflepuff with Ravenclaw), and every slot the timetable rotates them through their subjects. Lessons run themselves when no professor is on. A professor can take over any of them with `/class start`.

## Getting students to class

At every bell, students get the game's gold mission route to their classroom on the map, minimap and compass. Walk into the room and you're marked present. `/pointme` casts the Four-Point Spell if you'd rather be told which way to go.

The school-day card on the HUD always answers "where should I be?": "Head to the Charms Classroom" until you're in the room, then "In your seat" with the lesson being taught, and in a free period or free time, what's next and at what time on the castle clock. `/timetable` marks the slot that's on now with ».

After the night class at curfew, students get a few minutes (the curfew grace) and the route back to their common room before they count as out of bed.

Every classroom and all four common rooms come already placed, using the game's own room data: the spot in the room and the room's actual shape, so "in class" and "in bed" mean inside the walls rather than near a dot. Nothing to set up there.

Two places aren't in that data yet: the Great Hall and the Library. Stand in each and type `/place set <id>`. It's saved to `config/places.json`, and `/getloc` output pastes straight into that file too.

Want a subject somewhere else? `/place set <id>` where you stand, or `/place use <id> <game room>` to point it at another of the game's rooms (`/place rooms` lists them: Alchemy, Muggle Studies, Music, Detention and more). `/place clear <id>` puts it back. A server that already has a `places.json` picks up the game's rooms for anything nobody had set, and keeps everything staff did set.

## Learning spells

Each spell belongs to one subject and year (Lumos in first-year Charms, Expelliarmus in second-year Defence...). Sit through the lesson to get the theory, then trace the game's own wand lesson to master it. Fumbled it? `/practice`. Missed the class? `/study <subject>` in the library.

## Moving on

Students move up a year after 4 classes, and are told how many they've done after each one ("2 of 4 classes done in year 3"; `/school` shows it too). O.W.L.s (year 5) and N.E.W.T.s (year 7) are graded from what they've mastered, then they graduate. From year 5, `/leaveschool` lets them go early.

Everyone keeps their Hogwarts record for life. Job bosses, Aurors and staff can pull it up with `/transcript <id>`, and players can hand theirs over with `/showrecord <id>`.

## Also in here

The House Cup (and the Reception Hall hourglasses fill to the real points), prefects and detention, `/outofbed` at curfew, pocket money, and the duelling table rising for Defence spell lessons.

## For developers

```ts
import { getSchool } from '@spellbox/sdk';

getSchool()?.awardPoints(player, 10, 'won the duelling club');
getSchool()?.guide(player, 'library');
const record = await getSchool()?.transcript(citizenId);
await getSchool()?.planner.open(player, 'cup');   // false when they have no planner: say it in chat instead
const latest = getSchool()?.pointsLog(10);        // this term's newest awards and deductions
```

It fires `player:sorted`, `player:needsSorting`, `player:lessonPassed`, `player:examRecorded`, `player:yearAdvanced`, `player:graduated`, `school:classStarted`, `school:classEnded` and `school:houseCupWon` on the shared bus.
