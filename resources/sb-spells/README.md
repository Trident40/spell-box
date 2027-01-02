# sb-spells

Keeps track of which spells each character knows. Passing a lesson in sb-school teaches its spell, and when that happens the game's own spell lesson plays on the player's screen (for the spells ArcaneMP supports).

Anything else can teach spells too: a book, a quest, a shady tutor in Hogsmeade.

```ts
import { getSpells } from '@spellbox/sdk';

getSpells()?.grant(player, 'Accio');
```

## The spellbook

Press **B** or type `/spells` to open the spellbook. While you’re riding a broom or getting on or off it, the spellbook shortcut stays inactive so **B** can dismount you. You can still type `/spells`. This check does not cover creature mounts. One chapter per subject that teaches spells, plus "Learned elsewhere" for anything a book, a quest or a tutor taught. Spells you know are sealed in wax; the rest are still faint, with the lesson that teaches them and where you stand: ready to learn in class, taught in a later year, not one of your subjects, or (once you've left) taught at Hogwarts.

Inside: ↑ ↓ change chapter, ← → switch between all / learned / to learn, any letter starts a search, Esc closes.

The key is a normal keybind, so players can move it in the game's Controls. `key` in `spells.json` picks the default. It isn't F8 because that's the staff noclip key.

The seals carry the spell's first letter, drawn by the page. No game artwork is used.

Other resources can open it with `getSpells()?.open(player)`.

## Commands

| Command | Who |
| --- | --- |
| `/spells` | Anyone: opens the spellbook (and still lists what you know in chat) |
| `/teachspell <id> <spell>`, `/forgetspell <id> <spell>` | `school.teach` |

## Spell locking

By default characters can only cast what they've actually learned. sb-spells uses the game's own spell locks for this, so a spell you don't know simply isn't there, same as early in the single-player game. Revoke a spell and it's locked again, taken off your spell sets, and the player is told it slipped from their memory. Switching to another character locks whatever the last one knew and the new one doesn't. If the game isn't ready for the locks yet (still loading in) they're applied as soon as it is.

When a spell is learned the game's own lesson plays. Lessons wait their turn: three spells from one book play one after another, and one learned during a cutscene or with a menu open plays when the moment is quiet.

Spell names are matched without caring about capitals, so `/teachspell 3 accio` teaches the same Accio the Charms lesson does, and nobody ends up knowing a spell twice. `/teachspell 3 all` teaches every spell the lessons teach (and the starter spells) in one go.

`config/spells.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `lockSpells` | `true` | Turn it off to let everyone cast everything. |
| `starterSpells` | `[]` | Spells every new character already knows, like `["Lumos"]`. |
| `key` | `"b"` | The default spellbook key. Players can move it in Controls. F9, F12 and Escape can't be used. |

If the locks ever behave oddly on your server, set `lockSpells` to `false` and open an issue.
