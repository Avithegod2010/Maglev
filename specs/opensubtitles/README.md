# OpenSubtitles.com key, login token, and quota

Issue #259. Check it:

```bash
node scripts/check-models.js specs/opensubtitles
```

## States

- **Key (`keyState`):** `none → checking → working | rejected`. A runtime `401`/`403` moves a `working` key straight to `rejected`, clears any active token, and turns off the provider until re-tested.
- **Login token (`tokenState`):** `none | valid | expired` (optional 24 h JWT raising free downloads from 5 to 20/day). Removed if the key is rejected or removed.
- **Allowance (`allowance`, `remaining`):** `unknown | left | exhausted` until reset (`resetAt`). Decrements on download, flips to `exhausted` on `remaining == 0` or HTTP `406`, and refills on reset.

```mermaid
stateDiagram-v2
  none --> checking: test key
  checking --> working: 200 OK
  checking --> rejected: 401 or 403
  rejected --> checking: retry
  working --> rejected: runtime 401 or 403
  working --> none: remove key
```

## Rules proved

1. **`NoDownloadWhenExhausted`**: `/download` never runs while `allowance = "exhausted"`.
2. **`RejectedNotWorking`**: a rejected key never remains marked `working`.
3. **`NoHashOnTypedOrIncomplete`**: `moviehash` is sent only for complete local files, never for typed queries or unfinished downloads.
4. **`NoRequestWithoutKeyAndConsent`**: nothing is sent without user consent and a working key.
5. **`ExhaustedHasZero` / `TokenNeedsWorkingKey`**: quota and session state stay coherent.

## Failing designs kept on purpose

| Config | Bug modelled | Rule broken |
|---|---|---|
| `DownloadExhausted.cfg` | Ignores `406` / `remaining = 0` on `/download` | `NoDownloadWhenExhausted` |
| `RejectedWorking.cfg` | Keeps `working` status after `401`/`403` | `RejectedNotWorking` |
| `HashOnTyped.cfg` | Sends `moviehash` for typed or unfinished files | `NoHashOnTypedOrIncomplete` |
| `NoConsentGate.cfg` | Sends OpenSubtitles requests without consent or working key | `NoRequestWithoutKeyAndConsent` |
