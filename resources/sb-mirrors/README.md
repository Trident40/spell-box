# sb-mirrors

Carry a two-way mirror and use the item, choose the mirror in the quick menu or type `/mirror`. Students and graduates can both use it. **Calls carry writing only.** The glass rings and opens a shared correspondence when answered. Voice chat stays local and unchanged.

## Set up mirrors

Start `sb-mirrors` after `sb-core` and `sb-ui` and before `sb-shops` if installed. No other resource is required. The first start creates `config/mirrors.json` and migrates the database. Existing item definitions take precedence. The default `two_way_mirror` weighs 250 g, takes its own slot and stays in the satchel after use.

Staff with `admin.items` can give one with `/giveitem 7 two_way_mirror 1`. To sell mirrors for one Galleon, add this entry to `catalogues.hogwarts_kitchens.items` in `sb-shops/config/shops.json` and restock the shop. Installing mirrors leaves all catalogues alone.

```json
"two_way_mirror": "1g"
```

## Using the glass

* Find your citizen ID beneath the glass. Enter a friend's ID and an optional private alias under Contacts, then save. You can also type `/mirror add <citizenId>`. Saving an address alone reveals no name. A signed line identifies its writer. Select a contact and use the back arrow to edit its alias.
* Use `/mirror exchange <sessionId>` within three metres. Both players must have mirrors in the same area and world. Acceptance within 30 seconds saves both names.
* Enter an ID and choose **Write a line**, or select a contact. Seal the line to send it. Delivery works offline. Open Correspondence for the latest 25 lines, choose Older for earlier pages or select a line to reply. Only incoming lines on the requested page become read.
* Choose **Call** in a conversation. The recipient must have saved you and be online with a mirror. A ring leaves their controls alone. Use the glass or `/mirror answer`, `/mirror decline` and `/mirror end`. Esc closes the glass and leaves the call running. Reopen to return. Each player can take one call at a time.
* Remove forgets a contact. Block stops messages and calls in both directions and ends the current call. Removing a blocked contact preserves the block until you unblock. A missing address and a blocked delivery both report that the mirror is unavailable.
* Mirrors start unbound. Set a nonempty `key` to enable rebinding under Controls and show the binding in the Keys list of `sb-menu`. The quick menu entry works even without a binding. Times appear in your local time.

## Configuration

```json
{
  "item": "two_way_mirror",
  "key": "",
  "reachCm": 300,
  "exchangeSeconds": 30,
  "ringSeconds": 25,
  "callMinutes": 15,
  "messageChars": 240,
  "messagesPerMinute": 12,
  "callsPerMinute": 4,
  "contactLimit": 80,
  "inboxLimit": 200,
  "retentionDays": 30
}
```

Use a lowercase item ID and game key name. Numeric settings take positive integers. Reach and exchange time govern introductions. Ringing and connected calls have separate time limits. The server checks the length of each line and limits sends and calls per character over a rolling minute. Saved and blocked addresses share the contact limit.

Only unread incoming lines count toward the inbox limit. Opening a page immediately makes room. A full inbox refuses delivery and tells the sender. **Unread lines never expire.** Read lines leave both histories after the retention period measured from opening. Cleanup runs at startup and every minute. Contacts and lines persist in `sb_mirrors_contacts` and `sb_mirrors_lines`. Calls end on disconnect, loss of a mirror or resource stop.

## Server API

```ts
import { getMirrors, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();
const mirrors = getMirrors();
mirrors?.open(player);    // Result
mirrors?.current(player); // MirrorCall snapshot or undefined
mirrors?.end(player);     // Result

sb.on('mirrors:ringing', call => {});
sb.on('mirrors:connected', call => {});
sb.on('mirrors:ended', (call, reason) => {});
sb.on('mirrors:delivered', (recipientId, lineId) => {});
```

The optional `mirrors` export returns snapshots with `id`, `caller`, `callee`, `phase` and `expiresAt` (epoch milliseconds). Both parties use citizen IDs. End reasons are `decline`, `timeout`, `hangup`, `unavailable` and `stop`. Events contain no message text.
