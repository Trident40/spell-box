# sb-prophet

The Daily Prophet 📰 Reporters write the news in game, editors decide what runs, and everybody else buys a copy at a newsstand (or has an owl bring it) and reads a proper broadsheet: blackletter masthead, big headlines, columns, and photographs that never quite sit still.

It's optional. Leave it out and nothing else in Spell-Box minds.

## How an edition happens

1. A reporter opens the newsroom (`/newsroom`, or **Newsroom** in the quick menu) and writes a story: headline, a line under it, a section, the text, and up to three photographs by link.
2. They **hand it in**. It lands on the editors' desk.
3. An editor reads the proof and **approves** it, **sends it back** with a note, **edits** it, or **spikes** it.
4. On **Next edition** an editor puts the approved stories in order (the first one is the front page) and **sends it to press**.
5. Everyone in play hears that issue No. whatever is out. Writers are paid into their vault. Subscribers get their copy by owl. Newsstands start selling it.

Printed editions can't be changed, only withdrawn (see Moderation).

## The staff

sb-prophet adds a `prophet` job if your `jobs.json` doesn't have one (paste it in to change wages or titles, yours always wins):

| Grade | Title | Can |
| --- | --- | --- |
| 0 | Cub Reporter | write and hand in |
| 1 | Reporter | write and hand in |
| 2 | Special Correspondent | write and hand in |
| 3 | Sub-Editor | review, edit, approve, send to press |
| 4 | Editor-in-Chief | all of that, plus the cover price, withdrawing stories, the till, and **hiring, promoting and dismissing** from the Staff page |

Which grade can do what is `grades` in the config. The top grade can always do everything. It's an open job for graduates, so anyone can sign on as a Cub Reporter at the job board; set `"open": false` on the job in `jobs.json` if you'd rather the Editor-in-Chief picks.

## Writing

The write page is a real editor: select text and press **B** or **I**, turn a line into a **crosshead** or a **pulled quote**. **See it in print** shows the story exactly as it will look in the paper.

What gets saved is never HTML. A story is a list of paragraphs, crossheads and quotes made of plain text runs, checked on the server, so nothing a reporter types or pastes can turn into markup on someone else's screen.

Photographs are links (`https://` only). An Imgur page link is turned into the picture itself, and a GIF makes the photograph move like a proper Prophet one. Still pictures get a slow drift and a flicker so they don't look like Muggle photos. If you'd rather pictures only come from sites you trust, list them in `pictures.hosts`. `"pictures": { "enabled": false }` turns them off.

## Reading

Staff put newsstands up where they like (`/prophetadmin stand`). Hold Left Alt and look at one (sb-3rdeye), or stand there and type `/prophet`.

- Anyone can look at the **front page**: headlines and the opening of each story.
- **Buying a copy** (5 Knuts by default, from the purse, or the vault when the purse is short) puts The Daily Prophet in your satchel. Use it anywhere to read the whole thing. Arrow keys or A/D turn the pages.
- A stand also sells the last few **back issues** (`stands.backIssues`).
- **Have it brought by owl**: each new edition is delivered by sb-owlpost (or straight into the satchel when owl post isn't running) and the cover price comes out of the vault.

Sales go into the paper's till. The Editor-in-Chief moves it to their vault from the Front office page.

## Moderation

Staff with `admin.prophet` (owners and admins have it through `admin.*`) can open `/newsroom` with an editor's powers without being on the paper, and get `/prophetadmin`:

| Command | Does |
| --- | --- |
| `/prophetadmin stand [name]` | puts a newsstand where you're standing |
| `/prophetadmin stands` | lists them |
| `/prophetadmin movestand <id>` | moves one to where you're standing |
| `/prophetadmin removestand <id>` | takes one down |
| `/prophetadmin pull <issue> [story ref] [reason]` | withdraws a printed story (or the whole edition). It vanishes from every copy |
| `/prophetadmin restore <issue> [story ref]` | puts it back |
| `/prophetadmin ban <player> [reason]` | bars someone from writing for the paper |
| `/prophetadmin unban <player or citizen id>` | lets them write again |
| `/prophetadmin bans` | who's barred |
| `/prophetadmin price <amount>` | sets the cover price |
| `/prophetadmin till` | what's in the till, and how many readers take it by owl |

Spiked and withdrawn stories, new editions, bans and stands all go to the sb-admin activity log when it's running. `bannedWords` in the config is a list of words a story can't be handed in with.

## Config

`config/prophet.json` is written the first time the resource starts. Amounts take `"5k"`, `"2s"`, `"1g 3s"` or a bare number of Galleons.

```json
{
  "job": "prophet",
  "defineJob": true,
  "grades": { "write": 0, "review": 3, "publish": 3, "manage": 4 },
  "dutyRequired": false,
  "price": "5k",
  "maxPrice": "1g",
  "edition": { "minArticles": 1, "maxArticles": 12, "cooldownMinutes": 0, "announce": true },
  "article": { "headline": 90, "strap": 160, "maxChars": 6000, "maxOpen": 12 },
  "pictures": { "enabled": true, "hosts": [], "max": 3 },
  "pay": { "perArticle": "2g", "leadBonus": "1g" },
  "stands": { "reach": 350, "backIssues": 3 },
  "subscriptions": true,
  "bannedWords": [],
  "newsroom": { "key": "" }
}
```

`newsroom.key` gives staff a key for the newsroom (say `"f11"`). It's empty by default so it can't clash with anything you already run.

## For other resources

```ts
import { getProphet } from '@spellbox/sdk';

const prophet = getProphet(); // undefined when sb-prophet isn't running

// File a story. It goes on the editors' desk like any other.
await prophet?.file({
  headline: 'WANTED: the Hogsmeade pie thief',
  body: 'A reward of fifty Galleons is offered.\n\nAnyone with information should owl the Auror Office.',
  section: 'ministry',
  byline: 'Auror Office',
});

sb.on('prophet:published', (edition) => {
  console.log(`Issue No. ${edition.number}: ${edition.headline}`);
});
```

| Call | Gives you |
| --- | --- |
| `latest()` | the newest edition on sale, with its stories |
| `edition(number)` / `editions(limit)` | one edition / a list, newest first |
| `file(story)` | files a story for the editors |
| `open(player, edition?)` | opens an edition on their screen, all of it |
| `give(player, edition?)` | puts a copy in their satchel |
| `isStaff(player)` / `powers(player)` | whether they're on the paper, and what they can do right now |
| `stands()` / `price()` | the newsstands, and the current cover price in Knuts |

Events: `prophet:submitted`, `prophet:published`, `prophet:pulled`, `prophet:bought`.

## Fonts

The masthead is [UnifrakturMaguntia](https://fonts.google.com/specimen/UnifrakturMaguntia) and the headlines are [Playfair Display](https://fonts.google.com/specimen/Playfair+Display), both under the SIL Open Font License (the licence files are in `ui/type`).
