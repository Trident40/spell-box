# sb-login

The castle gate. A full-screen sign-in page that sits over the game until the player is into their Spell-Box account, then hands over to character select. It's completely opaque on purpose: no world, no HUD, no nametags and no voice chat until you're in.

What players see:

- **First visit:** "The Book of Admittance". Pick an account name and a password, then a PIN (typed twice).
- **Coming back on the same PC:** their name and a PIN pad. Mouse or number keys, both work.
- **On a new PC:** sign in with name and password. That PC gets remembered.
- **Forgot the PIN:** password, then a new PIN.
- **Staff reset their account, or you've just switched the login on:** they keep their account and characters and just choose a password and PIN.

Wrong answers shake the card and say how many tries are left before the account locks. Their session number and Spell-Box id sit in the bottom corner, and there's a *Leave the server* link.

There's no config here. The rules (PIN length, lockouts, whether new players can register at all) live in sb-core's `core.json` under `accounts`, and so does the switch to turn the whole thing off. With it off, players see the gate for a moment while they join and then go straight in.

## Building on it

sb-login is only the page. All the checking happens in sb-core, so you can swap this resource for your own look. sb-core pushes `login` to the client with `{ screen: 'welcome' | 'pin' | 'setup' | 'done', username, spellboxId, sessionId, pin: { min, max }, passwordMin, allowRegistration }`, and listens for `spellbox:auth` with `{ id, action, username?, password?, pin? }` (actions: `register`, `signin`, `pin`, `forgot`, `setup`), answering on `spellbox:authr` with `{ id, ok, error?, field? }`.

Open `dist/ui/index.html?screen=pin` in a browser to look at a screen without the game (`welcome`, `register`, `signin`, `pin`, `forgot`, `setup`, `choosepin`, `opening`).
