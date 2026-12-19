# sb-gringotts

The bank. Once you've left Hogwarts you have a vault, and this is how you use it.

Type `/gringotts` for the counter, or use the commands directly. The counter is a page with your vault and purse side by side (they update live while it's open: wages, a shop, a friend's transfer) and three tabs:

- **Counter**: deposit or withdraw, with quick amounts (1G, 10G, 50G, 100G, All) and a line under the box that says what you typed ("5 Galleons, 3 Sickles") before you commit.
- **Transfer**: their vault number (citizen id), the amount and an optional note. You get a transfer slip to check first (who it reaches, the goblins' fee, what's left in your vault) and nothing moves until you seal it. People you've paid lately are one click away.
- **Statement**: your latest vault lines with dates and the balance after each.

Money you send lands in the other person's vault straight away, even if they're offline, and they get an owl about it if they're around. The goblins take a small cut on transfers, because of course they do. A transfer either happens in full or not at all: if the other vault can't take it, the whole sum (fee included) comes back. Sending the same transfer twice by accident (a double click) is refused while the first is still being counted.

## Config

`config/gringotts.json`:

| Setting | Default | What it does |
| --- | --- | --- |
| `transferFee` | `0.01` | The goblins' cut on transfers (0.01 is 1%, at least one Knut). `0` for free transfers. |
| `maxTransfer` | `0` | Most that can be sent at once, like `"5000g"`. `0` means no limit. |

## Commands

Graduates only (students don't have a vault yet).

| Command | Does |
| --- | --- |
| `/gringotts [send\|statement]` | The counter, optionally on a tab |
| `/deposit <amount>` | Purse to vault, e.g. `/deposit 5g 3s` |
| `/withdraw <amount>` | Vault to purse |
| `/transfer <citizen id> <amount> [note]` | Send money to someone's vault, e.g. `/transfer AB12CD34 10g rent for May` |
| `/statement` | Your last few vault transactions |

## For developers

```ts
import { coins, getGringotts } from '@spellbox/sdk';

await getGringotts()?.transfer(player, 'AB12CD34', coins(25), 'rent for the flat above the Leaky Cauldron');
```

The export also has `quote(player, to, amount)` (who it would reach and what it would cost, without moving anything), `statement(player, limit)` (vault lines, newest first) and `open(player, tab)` (puts the counter on their screen). Amounts are whole Knuts; anything else is refused.

To pay someone who might be offline without going through a vault-to-vault transfer, use sb-core's `sb.money.addOffline(citizenId, account, amount, reason)`.
