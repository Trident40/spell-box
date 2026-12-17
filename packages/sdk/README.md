# @spellbox/sdk

Types and helpers for building resources on [Spell-Box](https://github.com/Trident40/spell-box), the RP framework for ArcaneMP (Hogwarts Legacy).

```ts
import { coins, waitForSpellBox } from '@spellbox/sdk';

waitForSpellBox().then((sb) => {
  sb.on('player:graduated', (player) => {
    player.money.add('gringotts', coins(100), 'graduation gift');
  });
});
```

| Helper | Gives you |
| --- | --- |
| `waitForSpellBox()` / `getSpellBox()` | sb-core on the server |
| `getSpellBoxClient()` | sb-core on the client |
| `getSpellBoxUi()` | sb-ui on the client (menus, notifications) |
| `getSchool()`, `getSpells()`, `getJobs()` | the optional resources, or `undefined` if the server doesn't run them |
| `coins()`, `formatCoins()`, `parseCoins()` | Galleons, Sickles and Knuts |
| `catchErrors('my-resource')` | your client script's errors in the player's red error box |
| `reportServerError()` | send an error you caught on the server to the error box, if sb-core is running |
| `loadConfig()` from `@spellbox/sdk/config` | a `config/<name>.json` for your resource, written with defaults on first run |

Have a look at the [guide](https://github.com/Trident40/spell-box/blob/main/docs/creating-resources.md) for the full tour.
