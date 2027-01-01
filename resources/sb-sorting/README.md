# sb-sorting

The Sorting Hat. It decides which house a new student belongs to, and it's optional: leave this resource out and new students arrive unsorted, for staff to sort with `/sortplayer` or for a Sorting ceremony of your own (see sb-school's README).

It needs `sb-core`, `sb-ui` and `sb-school`. List it after `sb-school`.

The full write-up is on the docs site, under Modules > sb-sorting. The short version:

## How students are sorted

`config/sorting.json` (written on first start):

```json
{
  "mode": "random",
  "when": "creation",
  "quiz": { "questions": 6, "shuffle": true },
  "supplies": {
    "required": false,
    "items": [
      { "item": "quill", "count": 1 },
      { "item": "parchment", "count": 1 },
      { "item": "ink_bottle", "count": 1 }
    ]
  }
}
```

`mode` is how the Hat decides:

- `"random"`: the Hat picks. The default.
- `"quiz"`: the Hat asks a few questions and sorts them by their answers. Nobody knows their house until the Hat calls it.
- `"choice"`: they pick their own house.
- `"off"`: this resource sorts nobody. The same as leaving it out, without taking the folder away.

`when` is where it happens:

- `"creation"`: in the character creator, so they arrive already in a house. The default.
- `"arrival"`: they arrive unsorted, are told the Hat is waiting, and sit under it in game by typing `/sort`.

## The Hat's questions

The questions are in `config/questions.json`. Every answer has a `houses` entry saying how many points it's worth to which house, like `{ "Ravenclaw": 1 }`, and the most points wins. `quiz.questions` is how many each sitting asks, drawn at random from the file (0 asks all of them). The scoring stays on the server, so the house a character gets is the one the Hat called. The shipped questions are translated into every language; a question you rewrite shows as you wrote it.

## School supplies first

Set `supplies.required` to `true` and nobody is sorted until they carry everything in `supplies.items`. Sorting then always happens in game (`/sort`), whatever `when` says, because nobody has a satchel in the character creator.

- New students are told what they're still missing when they arrive, and `/supplies` shows the list with what they have.
- `/sort` with something missing shows the list instead of the Hat.
- The Hat only looks: nothing is taken from their satchel.
- Every `item` has to exist on your server (sb-core's `items.json`) and be on sale somewhere. The three shipped ones are in sb-shops' stationery catalogue.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/sort` | unsorted characters | Opens the Sorting Hat's screen. Where students choose, `/sort <house>` works too. |
| `/supplies` | everyone | The supplies list and what you're carrying. |

Staff re-sort with sb-school's `/sortplayer <id> <house>`.

## Updating from before the split

The Hat used to live in sb-school. On its first start sb-sorting reads the old `sorting` and `sortingQuiz` from `sb-school/config/school.json` and the questions from `sb-school/config/sorting.json`, and writes its own config from them, so the Hat carries on as you had it (`"staff"` becomes `"off"`). It says what it took over in the log. After that only its own two files count.

## For other resources

```ts
import { getSorting } from '@spellbox/sdk';

const sorting = getSorting();          // undefined when the server leaves sb-sorting out
sorting?.mode();                       // 'random' | 'quiz' | 'choice' | 'off'
sorting?.when();                       // 'creation' | 'arrival'
sorting?.supplies(player);             // [{ item, label, need, have }]
sorting?.hasSupplies(player);          // nothing missing?
sorting?.open(player);                 // the same as them typing /sort
```

The sorting itself goes through sb-school (`getSchool().sort(player, house)`), so `player:sorted` fires exactly as it does for staff.

## The sitting screen

Use `/sort` with an unsorted student. If the satchel is missing supplies, the list shows how many of each item you have and ticks off completed lines. Close it, collect the missing items and use `/sort` again.

Put on the Hat to start a random or quiz sitting. Click an answer or press 1 to 6. Back lets you change an earlier answer. In choice mode, pick a banner and confirm. Use Tab and Enter to operate the buttons. The server decides the result. Close or Esc returns you to the game without undoing a completed sorting.
