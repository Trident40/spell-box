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

By default characters can only cast what they've actually learned. sb-spells uses the game's own spell locks for this, so a spell you don't know simply isn't there, same as early in the single-player game. Revoke a spell and it's locked again and taken off your spell sets.

`config/spells.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `lockSpells` | `true` | Turn it off to let everyone cast everything. |
| `starterSpells` | `[]` | Spells every new character already knows, like `["Lumos"]`. |

Heads up: this one hasn't been tried in game yet, so if the locks behave oddly, set `lockSpells` to `false` and let me know.
