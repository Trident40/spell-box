# sb-owlpost

<div class="api-meta"><span class="tag server">Server</span><span class="tag client">Client</span></div>

Owls carry letters and parcels between characters, even when the recipient is away.

Owl Post needs `sb-core` and `sb-ui` running. Add `sb-inventory` for parcels and `sb-3rdeye` for a shortcut at each office.

Press **P** or use `/owl` or `/letters` to open Owl Post. Students and graduates can read and write anywhere. Change the key under Controls.

Use `/me` to find your own citizen ID. Only people you have exchanged letters with appear in suggestions.

Address a letter by citizen ID, even if the other character is away. You can also type the full name of someone in play or a correspondent from your saved letters. Spelling must match, ignoring case. If two names match, use the ID on their papers. Reply addresses the sender by ID.

A letter costs 3 Sickles from your purse. At an Owl Post Office, you can attach up to four stacks from your satchel. The parcel rate of 12 Sickles replaces the letter rate. Open a letter anywhere and choose **Take parcel**. Make room for the whole parcel first. Collect it before deleting the letter.

An owl announces each delivery while you play. When you return, you get one count of unread letters. At 50 letters the oldest read letter without a parcel makes way for new post. If none qualifies, the sender keeps their postage and items.

## Commands

| Command | Permission | What it does |
| --- | --- | --- |
| `/owl` | Everyone in play | Open Owl Post. |
| `/letters` | Everyone in play | Same as `/owl`. |
| `/owlpost add <label>` | `admin.owlpost` | Place an office where you stand. |
| `/owlpost remove <id>` | `admin.owlpost` | Remove a staff placement. |
| `/owlpost list` | `admin.owlpost` | List all offices and IDs. |

## Set up an office

**No offices ship by default.** Give staff `admin.owlpost` to manage them.

- Stand at the counter and run `/owlpost add West Tower`.
- Run `/owlpost list` for labels and IDs.
- Run `/owlpost remove <id>` to remove a staff placement.

Staff placements persist in the database. They appear alongside the offices you define in `config/owlpost.json`. Edit that file to remove a configured office. Staff commands leave it untouched.

## Settings

| Option | Default | What it does |
| --- | --- | --- |
| `postage.letter` | `"3s"` | Charge for a letter without a parcel. |
| `postage.parcel` | `"12s"` | Charge for a letter carrying a parcel. |
| `limits.subject` | 60 | Maximum characters in a heading. |
| `limits.body` | 1200 | Maximum characters in a letter. |
| `limits.inbox` | 50 | Letters kept per character before making room. |
| `limits.perMinute` | 4 | Letters a character can send in one minute. |
| `office.radius` | 250 | Distance from the counter in centimetres. |
| `parcel.maxStacks` | 4 | Most satchel stacks an owl can carry. |
| `offices` | `[]` | Offices defined by the server owner. |

```json
{
  "key": "p",
  "postage": { "letter": "3s", "parcel": "12s" },
  "limits": { "subject": 60, "body": 1200, "inbox": 50, "perMinute": 4 },
  "office": { "radius": 250 },
  "parcel": { "maxStacks": 4 },
  "delivery": {
    "enabled": false,
    "areas": ["Overland"],
    "maxOwls": 8,
    "lifetimeSeconds": 12,
    "cooldownSeconds": 30
  },
  "offices": []
}
```

`key` is the default key that opens Owl Post. It is P because O opens the school planner. A key a player has chosen under Controls takes priority over this setting. Use `0` for free postage. The radius is in centimetres. Each office needs a unique ID, label, area and coordinates. For example, replace the empty list with an array containing `{ "id": "west", "label": "West Tower", "area": "Overland", "x": 100, "y": 200, "z": 300 }` using your own coordinates.

## Real owls (optional)

**Requires ArcaneMP 1.20.0 or newer. This feature has not been tried in a live game.** It is off by default. To try it, copy the `delivery` section above into `config/owlpost.json`, set `enabled` to `true` and restart the resource. Existing files keep their settings.

When a new letter arrives while the recipient is playing, an owl can fly down and land beside them. They can open the letter immediately, even if the owl never lands. No office is required. Bystanders can see the owl arrive. The bird reveals neither who wrote the letter nor what it carries. Players cannot capture it. Signing in to unread letters only shows the usual notice.

| Setting under `delivery` | What it does |
| --- | --- |
| `areas` | Exact map IDs where owls may appear. Start with `Overland`. Check flight paths near walls, ceilings and slopes before adding other areas. An empty list disables flights everywhere. |
| `maxOwls` | Maximum number of simultaneous arrivals across the server, including birds about to spawn. The default is 8. |
| `lifetimeSeconds` | Each owl disappears after at most 12 seconds by default, or about three seconds after landing if sooner. |
| `cooldownSeconds` | Minimum time between arrivals for one character, normally 30 seconds. Set this to 0 to remove the delay. |

Only one owl can visit a character at a time. Extra letters arrive normally without queuing more birds. The owl leaves if the recipient moves too far away, changes location context or signs out. Older servers and servers without flying owl support keep ordinary post.

## Server API

```ts
import { getOwlPost } from '@spellbox/sdk';

const post = getOwlPost();
if (post) {
  const result = await post.send({
    from: { name: 'Ministry' }, to: player.citizenId,
    subject: 'Your licence', body: 'Your licence is ready for collection.'
  });
  if (!result.ok) console.warn(result.reason);
  const unread = await post.unread(player.citizenId);
}
```

The `owlPost` export accepts a recipient ID, body, optional subject and optional sender (citizen ID or `{ name }`). Omit the sender to use the Owl Post Office. Only a character sender can receive replies. Optional `items` are grants of `{ name, count, metadata? }`. Only use trusted server data. System post skips postage, the office check and the player send rate. Text and stack limits still apply. A system letter can exceed the cap when no read letter can be dropped.

The shared bus fires `owlpost:sent(fromIdOrNull, toId, letterId)` after storage and `owlpost:delivered(toId, unreadCount)` on arrival in play or notification at character load.

## Persistence

Owl Post takes items and requests a character save before storing a parcel. Collection claims the row before adding items and saves the character after the claim commits. A failed handover reverses partial changes. Character saves and the letter transaction use separate persistence operations. A crash between them can lose items, and a failed character save that core retries later can leave an older satchel on disk. Back up character and Owl Post tables together.
