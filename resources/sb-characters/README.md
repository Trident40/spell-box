# sb-characters

Character select and creation. When someone joins (or types `/logout`) they get a full-screen page with their characters as cards. They can pick one, delete one (it asks twice), or make a new one in four steps: who they are, their look, the Sorting, and their Hogwarts letter (or a Ministry letter, if your server lets mature students skip school).

## The looking glass

The look step turns the middle of the screen into a standing mirror and points the game camera at the player's own character, so every pick shows up on them live. Drag (or hold `Q` / `E`) to turn them round, scroll to go from full length to a close-up of the face, or hit *Surprise me*.

What you can change comes from the game's own creator, so new options show up by themselves when ArcaneMP adds them:

- **Build**: body and the starting preset
- **Face**, **Complexion**, **Eyes**, **Brows**, **Marks**
- **Hair**: style plus colour, from the game's presets or any colour you like
- **Facial hair** and **Spectacles**
- **Voice**: voice one or two and the pitch, with a sample line
- **Finishing touches**: anything else the game offers (makeup and so on)

The finished look is sent with the new character and saved by sb-core (see its README). If the creator isn't available, say an older ArcaneMP client or another resource already has it open, the step says so and the player carries on with the look they have.

### The scene

While someone picks or makes a character they're taken somewhere nice to stand: by default a spot out in the open world with a good view, at golden hour. (Set `position` to `null` and it uses the first Floo Flame on the `floo` list that the game knows instead.) Once they pick a character they go straight back to where they were.

Want your own spot? Walk there with any character and type `/creatorspot` (needs the `admin.creator` permission, admins have it). It saves the exact place and the way you're facing to `config/creator.json`. Everything else lives in the `scene` block of that file: `enabled`, `position`, `yaw`, the `floo` list it tries, and the `hour` and `minute` players see.

### Lining up the camera

The mirror sits in the middle of the screen and the camera frames the character there. If there's a wall behind the camera it moves in and widens the lens on its own. If your character looks off (taller or shorter models, a different UI), open the creator in game and press `F7`. Drag the sliders until they stand nicely in the glass, for both *Full length* and *Close up*, then hit *Copy for creator.json* and paste the result into `config/creator.json` in this resource. It's read when the resource starts.

| Field | Means |
| --- | --- |
| `dist` | How far in front of the character the camera stands, in cm |
| `height` | How high the camera sits, in cm above the player's origin (eyes are around 70) |
| `pitch` | Tilt, in degrees. Negative looks down |
| `fov` | Horizontal field of view, in degrees. Lower is more zoomed in |
| `shift` | Moves the character left (negative) or right on screen, in cm |

The rules (slots, name checks, the house, saving) all live in sb-core and sb-school. This resource just shows the screen and passes picks along, so it's a nice one to rewrite if you want a different look.

## Commands

All of these work before you've picked a character.

| Command | Does |
| --- | --- |
| `/characters` | List your characters (and open the screen) |
| `/newchar <first> <last> [male\|female] [mature] [house]` | Make a character |
| `/play <slot>` | Play a character |
| `/deletechar <slot> confirm` | Delete one, for good |
| `/logout` | Back to character select |
| `/creatorspot` | (admins) Use where you stand as the character screen scene |
| `/sbcheck` | Says in chat what is holding your jump, sprint, dodge or controls, and which screen (if any) has the mouse and keyboard (for bug reports) |
