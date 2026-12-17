# Translating Spell-Box 🌍

Spell-Box speaks 12 languages now: English plus German, Dutch, Spanish, French, Italian, Hungarian, Polish, Portuguese (Brazil), Thai, Turkish and Norwegian (Bokmål).

Quick honesty bit: I only speak English. Everything that isn't English is a **first draft**. It should be understandable, but it won't always sound like a native speaker wrote it, and some wizarding terms might not match the official books in your language. That's where you come in. If you speak one of these, I'd love your help making it sound right ❤️

## The easy way: just tell me

Spotted something off? Post it in your language's channel on the [Spell-Box Discord](https://discord.gg/tkCjNeGZY6). Something like "in the satchel, *Bisaccia* should be *Borsa*" is perfect. A screenshot helps too.

## The hands-on way: edit the files

Every resource keeps its text in its own folder:

```
resources/sb-school/locales/en.json   <- English, the source
resources/sb-school/locales/de.json   <- German
resources/sb-school/locales/...       <- and so on
```

Each file is one flat list of `"key": "text"`. Only ever change the text on the right. Leave the keys alone.

```json
"school.class.seated": "Du setzt dich in {subject}.",
```

A few rules so nothing breaks:

- **Keep the `{placeholders}` exactly as they are.** `{name}`, `{amount}`, `{house}` and friends get swapped for real values. You can move them around in the sentence, just don't translate or rename them.
- **Plurals** look like `{count, plural, one {# point} other {# points}}`. The `#` becomes the number. Use the categories your language needs: Polish wants `one`, `few`, `many` and `other`, Thai only needs `other`, most others are fine with `one` and `other`.
- **HTML bits** like `<b>Esc</b>` or `&nbsp;` in a few UI lines stay as they are.
- **Command names stay in English.** `/timetable`, `/practice` and so on are the same on every server, so the help text mentions them as-is. You can translate the `<placeholder>` words inside them though.
- **Lore terms** should match the official Harry Potter translations in your language where there is one (house names, O.W.L./N.E.W.T., Gringotts, the Sorting Hat, money). If I got one wrong, that's the most valuable fix you can send.

Then check your work:

```sh
pnpm i18n check            # every language vs English: missing, extra or broken lines
pnpm i18n todo de          # what's still missing (or still in English) for one language
```

`check` shouts if a placeholder went missing or a plural lost its shape, so run it before you open a PR.

### Adding a whole new language

```sh
pnpm i18n add cy           # copies English into cy.json in every resource
pnpm i18n index            # makes every resource load the new file
```

Then translate away. Add the code to `LANGUAGES` in `packages/sdk/src/i18n.ts` (with its own name for the picker) and to `language.available` in `resources/sb-core/server/defaults.ts`.

## Where things stand

| Language | Code | Status | Lore terms used |
| --- | --- | --- | --- |
| English | `en` | source | |
| Deutsch | `de` | draft, needs a native check | Gryffindor, Hufflepuff, Ravenclaw, Slytherin, ZAG/UTZ, Sprechender Hut, Galleonen/Sickel/Knuts |
| Nederlands | `nl` | draft, needs a native check | Zweinstein, Griffoendor, Huffelpuf, Ravenklauw, Zwadderich, SLIJMBAL/PUIST, Goudgrijp, Galjoenen/Sikkels/Knoeten |
| Español | `es` | draft, needs a native check | TIMO/ÉXTASIS, Sombrero Seleccionador, Copa de las Casas |
| Français | `fr` | draft, needs a native check | Poudlard, Gryffondor, Poufsouffle, Serdaigle, Serpentard, BUSE/ASPIC, Choixpeau, Gallions/Mornilles/Noises |
| Italiano | `it` | draft, needs a native check | Grifondoro, Tassorosso, Corvonero, Serpeverde, G.U.F.O./M.A.G.O., Gringott, Galeoni/Falci/Zellini |
| Magyar | `hu` | draft, needs a native check | Roxfort, Griffendél, Hugrabug, Hollóhát, Mardekár, RBF/RAVASZ, Teszlek Süveg |
| Polski | `pl` | draft, needs a native check | Hogwart, SUM/OWUTEM, Tiara Przydziału, Puchar Domów, galeony/sykle/knuty |
| Português (Brasil) | `pt` | draft, needs a native check | Grifinória, Lufa-Lufa, Corvinal, Sonserina, N.O.M./N.I.E.M., Gringotes, Chapéu Seletor |
| ภาษาไทย | `th` | draft, needs a native check | กริฟฟินดอร์, ฮัฟเฟิลพัฟ, เรเวนคลอ, สลิธีริน, หมวกคัดสรร (O.W.L./N.E.W.T. kept in English for now) |
| Türkçe | `tr` | draft, needs a native check | S.B.D./F.B.S., Seçmen Şapka, Seherbaz, Binalar Kupası |
| Norsk (bokmål) | `no` | draft, needs a native check | Galtvort, Griffing, Håsblås, Ravnklo, Smygard, Flirgots, Valghatten (O.W.L./N.E.W.T. kept in English for now) |

If you've checked a language top to bottom, say so in your PR and I'll flip it to "checked" with a thank-you here 🙌

## For server owners

You don't have to touch the resources to change a line. Drop a file in sb-core's config folder:

```
sb-core/config/locales/de.json
```

with just the lines you want different:

```json
{ "jobs.payday": "Zahltag! {amount} liegen in deinem Verlies." }
```

Your lines win over the shipped ones, and they survive updates. You can even add a language Spell-Box doesn't ship this way (add its code to `language.available` in `core.json`). Players pick their language on the login screen or with `/language`.
