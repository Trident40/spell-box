# sb-spells

Keeps track of which spells each character knows. Passing a lesson in sb-school teaches its spell, and when that happens the game's own spell lesson plays on the player's screen (for the spells ArcaneMP supports).

Anything else can teach spells too: a book, a quest, a shady tutor in Hogsmeade.

```ts
import { getSpells } from '@spellbox/sdk';

getSpells()?.grant(player, 'Accio');
```

## Commands

| Command | Who |
| --- | --- |
| `/spells` | Anyone: the spells you know |
| `/teachspell <id> <spell>`, `/forgetspell <id> <spell>` | `school.teach` |

## Spell locking

By default characters can only cast what they've actually learned. sb-spells uses the game's own spell locks for this, so a spell you don't know simply isn't there, same as early in the single-player game. Revoke a spell and it's locked again, taken off your spell sets, and the player is told it slipped from their memory. Switching to another character locks whatever the last one knew and the new one doesn't. If the game isn't ready for the locks yet (still loading in) they're applied as soon as it is.

When a spell is learned the game's own lesson plays. Lessons wait their turn: three spells from one book play one after another, and one learned during a cutscene or with a menu open plays when the moment is quiet.

Spell names are matched without caring about capitals, so `/teachspell 3 accio` teaches the same Accio the Charms lesson does, and nobody ends up knowing a spell twice.

`config/spells.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `lockSpells` | `true` | Turn it off to let everyone cast everything. |
| `starterSpells` | `[]` | Spells every new character already knows, like `["Lumos"]`. |

Heads up: this one hasn't been tried in game yet, so if the locks behave oddly, set `lockSpells` to `false` and let me know.
