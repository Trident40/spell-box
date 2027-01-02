# Making your own Spell-Box resources

So you want to build something on top of Spell-Box? Nice. This is the guide I wish existed when I started poking at ArcaneMP resources.

The short version: your resource depends on `sb-core`, you grab the API with `waitForSpellBox()`, and from then on you've got players, money, jobs, the school record, items, events, callbacks and the UI. Everything's typed, so your editor will tell you what's there.
  
Worth knowing up front: Spell-Box itself is a handful of resources (`sb-core`, `sb-ui`, `sb-characters`, `sb-school`, `sb-spells`, `sb-jobs`, `sb-admin`) and the built-in ones use the exact same API you do. There's no secret back door. If you can see a built-in resource do something, yours can too.

The quickest way to get going is to copy [`examples/ollivanders`](../examples/ollivanders) (a little wand shop) and start changing things.

## 1. Set up

```sh
mkdir my-resource && cd my-resource
npm init -y
npm i -D @spellbox/sdk @hogwartsmp/types esbuild typescript @types/node
```

Your `package.json` needs a `mafiahub` block so ArcaneMP knows how to load it, and sb-core has to start first:

```json
"mafiahub": {
  "serverScripts": ["dist/server.js"],
  "resourceDependencies": [{ "name": "sb-core" }]
}
```

Using menus or notifications? Add `{ "name": "sb-ui" }` too, since that's what draws them.

Build with esbuild (bundle everything, CommonJS for the server):

```sh
esbuild server/main.ts --bundle --platform=node --target=node22 --format=cjs --outfile=dist/server.js
```

Drop the folder next to the `sb-*` ones in your server's `resources` and you're away.

## 2. Say hello

```ts
import { waitForSpellBox } from '@spellbox/sdk';

waitForSpellBox().then((sb) => {
  sb.on('player:loaded', (player) => {
    const { firstName } = player.data.charinfo;
    player.notify(player.data.stage === 'student'
      ? `Welcome back to Hogwarts, ${firstName}!`
      : `Good to see you, ${firstName}.`);
  });
});
```

Why wait? sb-core connects to the database before it's ready, which can take a moment. `waitForSpellBox()` resolves as soon as it's up. (`getSpellBox()` also exists if you know it's already running, like inside an event handler.)

## 3. The player

`sb.getPlayer(source)` (or `getPlayerByCitizenId`) gives you the live character. `player.data` is everything about them, read-only:

| Field | What's in it |
| --- | --- |
| `citizenId` | Their permanent character id. Use this in your own tables, never the server id. |
| `charinfo` | Name, birthdate, gender, nationality. |
| `stage` | `'student'` or `'graduate'`. This is a big one in Spell-Box, lots of things depend on it. |
| `school` | House, year, classes, lessons passed, O.W.L. and N.E.W.T. results, house points, school roles. Kept forever as their record. |
| `job` / `gang` | Name, grade, label, wages, on duty, boss. |
| `money` | `purse` and `gringotts`, in Knuts. |
| `items` | Their inventory slots. |
| `metadata` | A free-for-all bag for your stuff. |
| `appearance` | Their look from the character creator (face, hair, skin, voice), or `null` for very old characters. |

To *change* things, use the methods. They validate, save, sync to the client and fire events for you:

```ts
player.setJob('auror', 0);          // { ok: false, reason: 'You need at least E in your Defence...' }
player.setDuty(true);
player.items.add('butterbeer', 2);
player.metadata.set('myresource:lastVisit', Date.now());

// A barber: change the hair, keep the rest. Clothes aren't part of a look.
const look = player.appearance.get();
if (look) player.appearance.set({ ...look, presets: { ...look.presets, hairStyle: 'HairFemale040' } });
```

Prefix your metadata keys with your resource name (`ollivanders:wand`) so you don't stomp on anyone else's.

## 4. Money

Money in the wizarding world is Galleons, Sickles and Knuts: 1 Galleon is 17 Sickles, 1 Sickle is 29 Knuts. Spell-Box stores everything as whole Knuts so nothing ever rounds. The SDK has helpers so you never have to do the maths:

```ts
import { coins, formatCoins, parseCoins } from '@spellbox/sdk';

const price = coins(2, 8);                    // 2 Galleons, 8 Sickles -> 1218 Knuts
formatCoins(price);                           // "2 Galleons, 8 Sickles"
formatCoins(price, 'short');                  // "2G 8S"
parseCoins('5g 3s');                          // 2552

if (player.money.remove('purse', price, 'Honeydukes: sweets')) { /* paid */ }
player.money.add('gringotts', coins(50), 'Ministry bonus');
```

Always pass a reason. Every coin that moves goes in the money log, and server owners will thank you when they're chasing down a dupe.

Need to pay someone who might be offline (rent, a shop sale, an owl-post delivery)? `await sb.money.addOffline(citizenId, 'gringotts', coins(5), 'rent')` works whether they're in play or not, and `sb.money.history(citizenId)` reads their log.

Students don't have a Gringotts vault yet. Anything you pay into `gringotts` for a student lands in their purse instead.

## 5. Your own items

No need to ask server owners to edit `items.json`:

```ts
sb.items.define('sugar_quill', { label: 'Sugar Quill', weight: 10, stack: true, usable: true, consume: true });

sb.items.useable('sugar_quill', (player) => {
  player.notify('Sweet. Nobody noticed you chewing it in class.');
  // return false to cancel (the item won't be used up)
});
```

If an owner already has an item with that name in `items.json`, theirs wins and `define` returns false. That's on purpose: owners get the final say.

## 6. Commands

```ts
sb.commands.register('owl', { help: '/owl <message>', graduatesOnly: true }, (player, args) => {
  player!.notify(`Your owl flies off with: ${args.join(' ')}`);
});
```

Options: `permission` (like `'school.teach'`), `studentsOnly`, `graduatesOnly`, and `preLogin` for commands that work before a character is picked. Spell-Box checks them before your handler runs, so you don't have to. `/help` lists commands from every resource.

## 7. Asking the player things

Open UI from the server and just `await` the answer:

```ts
const choice = await player.ui.menu('The Leaky Cauldron', [
  { label: 'A room for the night', description: '1 Galleon', value: 'room' },
  { label: 'Butterbeer', description: '2 Sickles', value: 'butterbeer' },
]);

const name = await player.ui.input('Name your owl', 'Name');
const finished = await player.ui.progress('Brewing...', 5000);
```

A menu only ever gives you back a value you offered (or `null` if they closed it). Answers only count from the player you asked. If they disconnect, everything resolves to `null` / `false`. So you can trust what comes back.

sb-ui is what actually draws these. If a server runs without it, menus time out to `null` after two minutes, so always handle the "no answer" case.

Something that should stay on screen for a while (a shift, a delivery, a countdown) goes on the HUD's tracker instead. It doesn't wait for an answer:

```ts
player.ui.track('ollivanders:order', { title: 'Wand order', detail: 'Collect it from the counter', icon: 'hourglass', endsInMs: 10 * 60_000 });
player.ui.track('ollivanders:order', null); // done
```

## 8. Events

```ts
sb.on('player:graduated', (player) => { /* they've left Hogwarts (sb-school) */ });
sb.on('player:lessonPassed', (player, subject, lesson) => { /* sb-school */ });
sb.on('player:spellLearned', (player, spell) => { /* sb-spells */ });
sb.on('school:houseCupWon', (winners, standings) => { /* end of term (sb-school) */ });
sb.on('player:moneyChanged', (player, account, balance, delta, reason) => { /* ... */ });
sb.on('player:jobChanged', (player, job, previous) => { /* ... */ });
```

The full list is `SpellBoxEvents` in the SDK, and your editor will autocomplete it. A listener that throws gets logged and won't break anyone else's.

You can fire your own on the same bus, so other people can build on *your* resource: `sb.emit('honeydukes:sold', player, item)`. Prefix them with your resource name.

## 9. Talking to your own client UI

If you build your own client script, register a callback on the server:

```ts
sb.callbacks.register('honeydukes:stock', (player) => getStock(), { perSecond: 2 });
```

...and call it from the client:

```ts
import { getSpellBoxClient } from '@spellbox/sdk';
const stock = await getSpellBoxClient().callbacks.trigger('honeydukes:stock');
```

Going the other way, push something to one player's client and listen for it there:

```ts
player.push('honeydukes:restocked', { item: 'sugar_quill' });          // server
getSpellBoxClient().on('honeydukes:restocked', ({ item }) => { ... }); // client
```

And to pop a notification or a menu from client code, use sb-ui's export: `getSpellBoxUi()?.notify('Sweets!')`.

Callbacks are rate limited per player (5 a second unless you say otherwise) and only work once the player has picked a character (use `registerPreLogin` for ones that don't need a character). Pass `validate` to check the input, which is worth doing because clients can send anything:

```ts
sb.callbacks.register('honeydukes:buy', buy, {
  validate: (i) => { if (typeof i !== 'string' || i.length > 40) throw new Error('bad item'); return i; },
});
```

### Your own web view (and the mouse)

If your resource draws its own screen, make the view with `createManagedView` instead of `Web.createView`. Please don't call `Web.focusView` or `Game.lockControls` yourself. One forgotten unfocus and the player is standing there with a cursor on screen and a character that won't move, and it's miserable to track down.

```ts
import { createManagedView, getSpellBoxClient } from '@spellbox/sdk';

const view = createManagedView(getSpellBoxClient(), {
  resource: 'honeydukes', name: 'shop', zIndex: 30,
  url: 'fw://resources/honeydukes/dist/ui/index.html',
  onRevoked: () => view.emit('close'),   // sb-core took the mouse back, so close your screen
});

view.on('buy', ({ item }) => { ... });   // from the page (payload already parsed)
view.emit('stock', stock);               // to the page (held until the page says 'ready')

view.take('screen', 'sweet shop');       // the mouse and keyboard are yours
view.give();                             // ...and back to the game. Calling it twice is fine.
```

What you get for that:

- Only one view has input at a time. If two are open, the higher `zIndex` wins and the other gets it back afterwards.
- When the last screen closes, every Spell-Box view is unfocused (and again a few times, in case the game missed it).
- `'gate'` instead of `'screen'` is for things that only exist before a character is in play, like a login. Those lose input the moment a character loads, even if they forgot to close.
- If your page uses `@spellbox/ui-kit` it also tells the client about keys and clicks. A page that still gets them after closing is unfocused again, and rebuilt if it keeps happening.

Your page has to send `ready` once it has loaded (`send('ready')` from ui-kit), same as ours do.

If a player says their cursor is stuck, type `sbcheck` in the server console (or `sbcheck 3` for session 3). It asks their client and prints which view has input, whether a text box still has the keyboard, and whether some resource holds a control lock. Players can type `/sbcheck` in chat for the same thing.

### When something breaks

Put this at the very top of your client script:

```ts
import { catchErrors } from '@spellbox/sdk';
catchErrors('honeydukes');
```

From then on anything you `console.error`, any `Events.on` handler that throws and any timer that throws shows up in the player's red error box (top-left, sb-core draws it), labelled `honeydukes`, and in your server console. Errors in a page built on `@spellbox/ui-kit` and opened with `createManagedView` are caught for you, nothing to add.

On the server there's usually nothing to do: errors in your commands, callbacks, `sb.on` listeners and anything you log with `sb.logger('honeydukes').error('restock failed', err)` are reported already. For one you catch yourself, `sb.errors.report(err, { source: player.source, context: 'restock' })` shows it to that player. Players who aren't staff only ever see a plain message and a reference for server errors; the real thing stays in your console.

Want to see it? `/testerror` makes a harmless one.

## 10. Using the other Spell-Box resources

The optional resources have their own APIs. They come back `undefined` when a server doesn't run that resource, so check:

```ts
import { coins, getGringotts, getJobs, getSchool, getSpells } from '@spellbox/sdk';

getSchool()?.awardPoints(player, 5, 'helped a lost first year');
getSpells()?.grant(player, 'Alohomora');
await getGringotts()?.transfer(player, 'AB12CD34', coins(10), 'my share of the Butterbeer');
getJobs()?.apply(player, 'three_broomsticks');
```

If your resource can't work without one, list it in `resourceDependencies` as well.

`getShops()` is handy for anything that makes or sells things. A brewing station can put what it brews straight on a shop's shelves, and you can stop sales or change prices:

```ts
import { coins, getShops } from '@spellbox/sdk';

getShops()?.addStock('pippins', 'edurus_potion', 3, coins(2));
getShops()?.canBuy((player, shop, item) => (item === 'firewhisky' && player.data.stage !== 'graduate' ? 'Not until you leave Hogwarts.' : undefined));
```

### Putting things on the 3rd eye

The nicest way to let players use your stuff in the world is usually the 3rd eye: they hold Left Alt, look at your shopkeeper or your cauldron, and your options are right there.

```ts
import { getThirdEye } from '@spellbox/sdk';

getThirdEye()?.addModel('Cauldron', [
  { name: 'brew', label: 'Brew something', icon: 'potion', clientEvent: 'honeydukes:brew' },
], { resource: 'honeydukes', match: 'contains' });
```

`onSelect` runs on the server and gets `{ player, target, entity, hit, distance, args }`. The full list of targets and options is in [sb-3rdeye's readme](../resources/sb-3rdeye/README.md).

## 11. Replacing a built-in resource

This is the whole point of the split. Say you want your own character creator:

1. Remove `sb-characters` from your server.
2. In yours, show your screen when `account:connected` fires (and for anyone in `sb.getConnected()` without a character when you start).
3. Call `sb.characters.list / create / select / remove / logout` from pre-login callbacks.

The rules still apply because they live in sb-core. Want to change what a new character starts with? Use a creation hook. They run before the character is saved. Return a string to refuse it, otherwise return the draft:

```ts
sb.characters.onCreate((draft, input) => {
  if (input.lastName.toLowerCase() === 'voldemort') return 'We do not say that name here.';
  draft.items.push({ slot: 1, name: 'chocolate_frog', count: 3, metadata: {} });
  return draft;
});
```

The hook gets a third argument too, `source`: the connection making the character. They have no character in play yet, so that's how you tie the hook to something they did beforehand.

That `return draft` matters: your resource gets a copy, so changes only land if you hand it back. Same with `player.updateSchool((s) => { s.year = 3; return s; })`.

Need your own tables? Run migrations against the shared database (it's a [Kysely](https://kysely.dev) instance):

```ts
await sb.database.migrate('honeydukes', {
  '0001_stock': {
    async up(db) {
      await db.schema.createTable('honeydukes_stock')
        .addColumn('item', 'varchar(48)', (c) => c.primaryKey())
        .addColumn('count', 'integer', (c) => c.notNull())
        .execute();
    },
  },
});
```

Each migration runs once and is tracked per owner. Never edit one that's shipped; add a new one. Then query with `sb.database.db` like any Kysely instance. And `sb.console.register('honeydukes', (args) => ...)` gives you server console commands.

One thing that bit me: ArcaneMP *copies* objects when it passes them between resources. Only their own properties go across (no class methods or getters), promises inside them can't be copied at all, and changing a copy doesn't change the original. That's why `sb.database.db` is a Kysely instance that lives in *your* resource (the SDK builds it in `waitForSpellBox()` and sends the SQL over to sb-core). If you export your own API for other resources, build it from plain objects and arrow functions rather than class instances.

## A few house rules

- **Never trust the client.** Prices, amounts, who gets what: work it out on the server.
- **Key everything on `citizenId`**, not the server id (that changes every join) or Steam/Discord ids (clients can fake those).
- **Lore matters.** It's Galleons, not dollars, and a Gringotts vault, not a bank account. Players notice.
- **Prefix your names**: metadata keys, callback names and item names. Use something like `myresource:thing`.

Built something cool? Open a PR to add it to the list in the README 🦉
