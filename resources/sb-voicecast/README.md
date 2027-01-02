# sb-voicecast

Say the incantation, cast the spell. A player says "Expelliarmus" into voice chat and their wand does the rest, gesture and all.

It's optional. Leave the folder out and nothing else changes. It needs `sb-core`, and it works best with `sb-ui` (the HUD line) and `sb-spells` (so people can only say spells they've learned). List it after those.

The full write-up is on the docs site, under Modules > sb-voicecast. The short version:

## How it works

The add-on brings its own ears. While a player is talking in voice chat (push to talk held down), a small speech model that ships with the resource listens to their microphone on their own PC, writes down what it heard and works out which incantation that was. Nothing is recorded, no audio leaves their PC, and when they aren't talking the microphone is ignored. All the server ever gets is the name of a spell.

The model reads plain English, and "Protego" isn't English, so matching is done by sound: "protigo", "pro tego" and "Protego" are all the same spell. A whole sentence never casts anything, even with an incantation in the middle of it.

That name goes to the server, which checks it before anything is cast:

- voice casting is on for the server and the player has switched it on for themselves
- the character has learned the spell (when `sb-spells` locks spells)
- the spell isn't on your `blocked` list
- they aren't tied up, in a cell or without a wand (`sb-auror`), or gravely wounded (`sb-stmungos`)
- enough time has passed since their last spoken cast
- any rule of your own says yes (see below)

If the answer is no, the wand sputters and nothing happens.

## For players

- `/voicecast` switches it on or off. So does the **F11** key (they can move it in Controls), and there's a line for it in the quick menu.
- It starts switched off, and each character remembers their own choice.
- While it's on, the HUD shows "Wand listening".
- They hold their push-to-talk key, say the incantation and let go. The spell goes off a moment later. Players on voice activation are heard whenever voice chat hears them.
- They need voice chat switched on and a microphone. If the microphone can't be opened they're told so.
- The first time they switch it on, the game asks whether this server's pages may use their microphone. They press Allow once and it's remembered for your server. A short note tells them what the prompt is for.
- While the microphone is in use the game shows its own small "Recording..." notice at the top of the screen. The wand only takes the microphone while they're talking and lets go straight after, so it shows just for the cast. Neither the prompt nor the notice is ours to restyle: they're the game's privacy signals.
- The speech model takes a few seconds to wake up the first time. The HUD line reads "Wand can't hear you" until it has.

Out of the box it knows 21 incantations: Accio, Arresto Momentum, Avada Kedavra, Confringo, Crucio, Depulso, Descendo, Diffindo, Expelliarmus, Expulso (said "Bombarda"), Flipendo, Glacius, Imperius (said "Imperio"), Incendio, Levioso, Lumos, Oppugno, Protego, Reparo, Revelio and Wingardium (said "Wingardium Leviosa"). You can teach it more, see `words` below.

The speech model is English, so incantations said with a strong accent may take a second try. `strictness` and `words` are there to tune that.

## Config

`config/voicecast.json` (written on first start):

```json
{
  "engine": "spellbox",
  "strictness": 0.7,
  "words": {},
  "microphone": "talking",
  "enabled": true,
  "mode": "toggle",
  "key": "f11",
  "onByDefault": false,
  "cooldownSeconds": 1.5,
  "blocked": [],
  "fizzle": true,
  "hud": true,
  "debug": false
}
```

- `engine`: who does the listening. `"spellbox"` is the recogniser described above. `"game"` hands the job to the game's own speech feature instead (its 21 words only, and `strictness` and `words` don't apply).
- `strictness`: how sure it has to be that a spell was said, from 0.4 to 0.95. Lower hears more and mishears more. Higher asks players to repeat themselves more often.
- `words`: more spells to listen for, or more ways to say one. The name is the one the wand casts by, the list is how it's said or commonly misheard: `{ "Stupefy": ["stupefy", "stupify"] }`. Plain letters only.
- `microphone`: `"talking"` takes the microphone only while they talk (or hold the key, in hold mode) and lets go straight after. `"open"` keeps it for as long as voice casting is switched on, which never misses the start of a word but leaves the game's "Recording..." notice up the whole time.
- `enabled`: the server's own switch. `false` refuses every spoken cast without taking the folder away.
- `mode`: `"toggle"` means the key switches voice casting on and off, and while it's on the wand listens whenever they talk in voice chat. `"hold"` means the wand listens while the voice casting key itself is held, whether or not they're talking in voice chat, so a cast needn't be heard by everyone nearby.
- `key`: the default key. `""` for no key at all (`/voicecast` still works).
- `onByDefault`: whether a character who has never touched the setting starts with it on.
- `cooldownSeconds`: the shortest gap between two spoken casts, from 0.5 to 60.
- `blocked`: spells nobody may cast by voice, like `["AvadaKedavra", "Crucio", "Imperius"]`.
- `fizzle`: play the game's failed cast when a spoken cast is refused.
- `hud`: show "Wand listening" on the HUD.
- `debug`: for setting up. Shows a toast for everything it hears, which spell it took that for and what came of it. Handy for finding the spellings to add to `words`.

## Size

The speech engine and model add about 44 MB to the resource (`dist/ui/speech/`). They're downloaded to each player with the rest of the resource, once. Both are Apache-2.0 licensed work by other people, credited in `dist/ui/speech/NOTICE.txt`.

Building from source downloads the model once into `vendor/` (about 110 MB, checked against known checksums). `SB_VOICECAST_SKIP_MODEL=1` builds without it.

## For your own resources

```ts
import { getVoiceCast, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();

// A rule of your own. Return a line of text to refuse and show it, or false for the stock message.
getVoiceCast()?.canCast((player, spell) => {
  if (inTheLibrary(player) && spell === 'Incendio') return 'Madam Pince is watching.';
});

// Someone cast by voice (after every check passed).
sb.on('player:voiceCast', (player, spell) => { /* house points for good pronunciation? */ });
```

Also `getVoiceCast()?.isOn(player)` and `setOn(player, true)`.
