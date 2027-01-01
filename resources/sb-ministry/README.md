# sb-ministry

Issue and check Apparition licences, broom licences and trade permits. Start `sb-ministry` after `sb-core` and `sb-ui`. It uses the existing Ministry job. With `sb-jobs`, the department head keeps the usual `/boss` page. The optional quick menu lists personal papers and the clerk’s register. There is no default key.

## Licences

- `/licences` — View your latest papers, status and issue and expiry dates in UTC. Expired papers can be renewed. Students may hold a broom licence. The other two require graduation by default. Inventory items such as `apparition_licence` and `hogsmeade_permit` grant no licence.
- `/ministry` — An officer of the Ministry on duty at grade 1 or higher selects a nearby applicant and a type. You cannot issue to yourself. Both must stay within three metres in the same area and world. The applicant sees issuer, price and term and has 60 seconds to accept. Payment is refunded if saving fails. Grade 2 or higher may revoke an active paper with a written reason. The holder is notified. The head qualifies at any grade threshold.
- `/checklicences <sessionId>` — An on-duty Auror with records access can inspect a nearby character without consent. The holder is notified. Only type, status and expiry are shown. Requires `sb-auror`. The same action appears in `sb-3rdeye` when available.

| Licences | Pay and accept | days | graduatesOnly |
| --- | --- | --- | --- |
| Apparition licence | 1g | 365 | true |
| Broom licence | 5s | 90 | false |
| Trade permit | 10s | 90 | true |

## Written Apparition exam

The applicant answers three shuffled questions about destination, determination and deliberation. All three must be correct by default. A failed exam costs nothing. Wait two minutes before retrying. A pass lasts 30 minutes and is consumed on successful issue. Renewal follows the same rules.

## config/ministry.json

```json
{
  "job": "ministry",
  "issueGrade": 1,
  "revokeGrade": 2,
  "requireDuty": true,
  "reachCm": 300,
  "offerSeconds": 60,
  "account": "purse",
  "exam": { "pass": 3, "cooldownSeconds": 120, "validMinutes": 30 },
  "types": {
    "apparition": { "fee": "1g", "days": 365, "graduatesOnly": true },
    "broom": { "fee": "5s", "days": 90, "graduatesOnly": false },
    "trade": { "fee": "10s", "days": 90, "graduatesOnly": true }
  }
}
```

The first start creates the file and tables. Existing settings are preserved. Set grades and duty, distance in centimetres, offer time in seconds, and the payment account (`purse` or `gringotts`). Use nonnegative coin strings for fees, positive whole days for terms and 1–3 for the pass mark. Expiry is measured from issue in 24-hour days. The register retains previous issues and revocation reasons.

## API

The optional `ministry` export serves synchronous snapshots. Until a character loads, `has` returns false and `list` is empty. The list includes the last paper of each kind even when expired or revoked. Use `has` for access checks. Other resources decide how to enforce a licence. This module adds no movement or flight controls.

```ts
import { getMinistry, waitForSpellBox } from '@spellbox/sdk';

const sb = await waitForSpellBox();
const ministry = getMinistry();
const allowed = ministry?.has(player, 'broom') ?? false;
const papers = ministry?.list(player) ?? [];
ministry?.open(player);

sb.on('ministry:exam', (citizenId, passed) => {});
sb.on('ministry:issued', (holder, record) => {});
sb.on('ministry:revoked', (citizenId, kind, recordId) => {});
```

- `LicenceKind` → `apparition`, `broom`, `trade`
- `Licence` → `id`, `citizenId`, `kind`, `issuerId`, `issuedAt`, `expiresAt`, `revokedAt` (Unix, ms)
- SQL → `sb_ministry_licences`, `sb_ministry_current`, `sb_ministry_tests`
