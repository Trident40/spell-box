# sb-housing

Homes in Hogsmeade (or anywhere else you fancy). Staff put a notice on a front door, and players buy the place outright, take a Gringotts mortgage, or rent it. Whoever lives there gets a lock that really locks, keys to hand to friends, a storage chest and a name plate for the door.

It's optional. Leave the folder out and nothing else in Spell-Box changes.

## What it needs

- `sb-core` and `sb-ui` (always)
- `sb-3rdeye` if you want players to look at a door and pick what to do. Without it `/home` at the door opens the same page.
- `sb-inventory` for the chest
- `sb-owlpost` for the letters about missed payments
- `sb-menu` adds a **Home** entry to the quick menu

## Putting up a home

Stand at the front door and type:

```
/homeadmin create 400g 12g Number Four, High Street
```

That's the price, the rent per payment, and the name. Use `0` for "not for sale" or "not to let". Then pick how the door works:

- `/homeadmin door <id>` lists the game's own doors near you. Pick one and it is locked and unlocked for real, for everybody.
- `/homeadmin inside <id>` (stand where people should arrive indoors) gives the door a **Go inside**. Add `private` and the home gets its own world, so a whole street can share one set of rooms without anyone meeting.
- `/homeadmin chest <id>` puts the chest where you stand. Without it the chest opens from just inside the door.

`/homeadmin` on its own lists everything else (move, price, rent, rename, reach, setowner, evict, collect, goto, remove). Staff need the `admin.housing` permission.

## How paying works

Payments come out of the resident's Gringotts vault by themselves every `paymentHours` (a week, out of the box), whether they're in play or not. A miss brings an owl and a warning. After `warnings` misses that haven't been made good, the next one loses the home: a tenant is evicted, a mortgaged house goes back to Gringotts. Their things stay in the chest for `chest.keepDays` days, and they can collect them from the front door.

A server that was switched off for a month collects one payment when it comes back, not four.

## Config

`config/housing.json` is written the first time the resource starts. Every key is explained on the docs site: https://trident40.github.io/spell-box-docs/modules/sb-housing

## For developers

```ts
import { getHousing } from '@spellbox/sdk';

const housing = getHousing();
housing?.canBuy((player, home, how) => {
  if (how !== 'rent' && !player.items.count('ministry_permit')) return 'You need a Ministry permit to buy a house.';
});
```

Events: `housing:movedIn`, `housing:vacated`, `housing:payment`, `housing:paidOff`, `housing:keyChanged`, `housing:locked`, `housing:entered`, `housing:left`.
