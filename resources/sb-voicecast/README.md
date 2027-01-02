# sb-voicecast

Say the incantation, cast the spell. A player says "Expelliarmus" into voice chat and their wand does the rest, gesture and all.

It's optional. Leave the folder out and nothing else changes. It needs `sb-core`, and it works best with `sb-ui` (the HUD line) and `sb-spells` (so people can only say spells they've learned). List it after those.

The full write-up is on the docs site, under Modules > sb-voicecast. The short version:

## How it works

The hearing is done by the player's own game, on the voice chat microphone. Nothing is recorded and no audio leaves their PC. All their game ever tells us is the name of a spell.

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
- They need voice chat switched on, a microphone and the game's speech model. If any of those is missing they're told so when they switch it on.
- Push-to-talk players are only heard while they're holding their talk key.

The words are the game's own list, so a few follow the films: Expulso is said "Bombarda", Imperius is "Imperio" and Wingardium is "Wingardium Leviosa". The game knows 21 spells by voice: Accio, Arresto Momentum, Avada Kedavra, Confringo, Crucio, Depulso, Descendo, Diffindo, Expelliarmus, Expulso, Flipendo, Glacius, Imperius, Incendio, Levioso, Lumos, Oppugno, Protego, Reparo, Revelio and Wingardium. Anything else (Stupefy, for one, and spells you've added yourself) can't be cast by voice.

## Config

`config/voicecast.json` (written on first start):

```json
{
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

- `enabled`: the server's own switch. `false` refuses every spoken cast without taking the folder away.
- `mode`: `"toggle"` means the key switches listening on and off. `"hold"` means the wand only listens while the key is held, which is the safest way to stop a spell named in conversation from going off.
- `key`: the default key. `""` for no key at all (`/voicecast` still works).
- `onByDefault`: whether a character who has never touched the setting starts with it on.
- `cooldownSeconds`: the shortest gap between two spoken casts, from 0.5 to 60.
- `blocked`: spells nobody may cast by voice, like `["AvadaKedavra", "Crucio", "Imperius"]`.
- `fizzle`: play the game's failed cast when a spoken cast is refused.
- `hud`: show "Wand listening" on the HUD.
- `debug`: for setting up. Shows a toast for every word the game hears and what came of it.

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
