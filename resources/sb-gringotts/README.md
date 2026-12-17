# sb-gringotts

The bank. Once you've left Hogwarts you have a vault, and this is how you use it.

Type `/gringotts` for the counter (a menu: deposit, withdraw, send money, statement), or use the commands directly. Money you send lands in the other person's vault straight away, even if they're offline, and they get an owl about it if they're around. The goblins take a small cut on transfers, because of course they do.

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
| `/gringotts` | The counter menu |
| `/deposit <amount>` | Purse to vault, e.g. `/deposit 5g 3s` |
| `/withdraw <amount>` | Vault to purse |
| `/transfer <citizen id> <amount>` | Send money to someone's vault |
| `/statement` | Your last few vault transactions |

## For developers

```ts
import { coins, getGringotts } from '@spellbox/sdk';

await getGringotts()?.transfer(player, 'AB12CD34', coins(25), 'rent for the flat above the Leaky Cauldron');
```

To pay someone who might be offline without going through a vault-to-vault transfer, use sb-core's `sb.money.addOffline(citizenId, account, amount, reason)`.
