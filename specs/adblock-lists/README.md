# Ad blocker: filter lists that keep themselves current

Issue #279 asks for uBlock Origin-grade blocking in the browser. Today the browser blocks whole domains from one hosts list (StevenBlack, about 42,000 domains) plus the crypto-miner list, in `BlocklistStore` and `MaglevBrowserView.shouldInterceptRequest`. It can't block a path on a site that also serves the page, hide the empty boxes ads leave, or stop the scripts that open pop-ups and redirects on download and streaming sites.

The plan is a real filter engine (Brave's `adblock-rust`, compiled into the Rust core Maglev already ships) fed by EasyList, EasyPrivacy and uBlock Origin's own lists, compiled on the phone.

It must be **self-serving**, the same goal as issue #233: the lists keep updating with no maintainer, forever. Every list comes straight from its own upstream: the list authors' servers and the mirrors they publish. No Maglev server, Maglev release, CI run or maintainer action is in the update path. The lists bundled in the APK are only for the first run, and the last resort.

This model checks the part that moves between states: fetching from mirrors, checking, compiling, swapping, failures, dead upstreams, process death, and the switches the user can flip at any time.

Check it:

```bash
node scripts/check-models.js specs/adblock-lists
```

## States

The chart shows the chosen design (`AdblockLists.cfg`).

```mermaid
stateDiagram-v2
  state "No engine yet (pages wait)" as None
  state "Engine in use, nothing running" as Idle
  state "Fetching from the next upstream address" as Fetching
  state "Compiling a new engine beside the one in use" as Compiling

  [*] --> None: the process starts
  None --> Idle: the saved engine loads, or one compiled from the APK lists
  None --> Compiling: the loaded engine doesn't hold the lists you have on
  Idle --> Fetching: a list is due (its own Expires), Update now, overdue at app start, or a list switched on
  Idle --> Compiling: a list switched off, or on and already on the phone
  Fetching --> Fetching: address down, or its answer failed the checks: try the next address
  Fetching --> Idle: every list answered "not changed" and nothing was switched
  Fetching --> Compiling: every list passed its checks
  Fetching --> Idle: no address left (last good copies stay; "Not updating" after 2 failures in a row)
  Fetching --> Compiling: no address left, but a list was switched off meanwhile
  Compiling --> Compiling: lists switched while it compiled (start again from the phone's copies)
  Compiling --> Idle: saved (temp file, sync, rename) and swapped in for the next requests
  Idle --> None: Android kills the process
  Fetching --> None: Android kills the process
  Compiling --> None: Android kills the process
```

Pages read the engine in use from the moment it loads. The Ad blocking switch and the per-site switch are read when a page starts loading and can change at any time.

## Where the lists come from

Each list has a fixed set of addresses, tried in this order. The set is compiled into the app. Nothing fetched from the network, including Maglev's signed sources file, can change it.

The addresses come from uBlock Origin's own [`assets/assets.json`](https://github.com/gorhill/uBlock/blob/master/assets/assets.json) and the EasyList licence page. Each one was fetched on 2026-11-29.

| List | Addresses, in order | Notes |
|---|---|---|
| EasyList (on) | 1. `https://ublockorigin.github.io/uAssetsCDN/thirdparties/easylist.txt`<br>2. `https://ublockorigin.pages.dev/thirdparties/easylist.txt`<br>3. `https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/thirdparties/easylist.txt`<br>4. `https://easylist.to/easylist/easylist.txt`<br>5. `https://easylist-downloads.adblockplus.org/easylist.txt` | 1–3 are uBO's copies, which carry `! Diff-Path`, so small patch updates work. 4 is the list authors' own server and 5 is eyeo's; both serve full files only. Any one organisation can disappear and EasyList still updates. |
| EasyPrivacy (on) | Same pattern: `…/thirdparties/easyprivacy.txt` on the three uBO hosts, then `https://easylist.to/easylist/easyprivacy.txt`, then `https://easylist-downloads.adblockplus.org/easyprivacy.txt` | Same as EasyList. |
| uBlock filters – Ads (on) | 1. `https://ublockorigin.github.io/uAssetsCDN/filters/filters.min.txt`<br>2. `https://ublockorigin.pages.dev/filters/filters.min.txt`<br>3. `https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/filters/filters.min.txt` | uBO's `contentURL` (`uAssets/filters/filters.txt`) uses `!#include` sub-files, which adblock-rust doesn't follow, so only the assembled `.min.txt` copies are used. Three hosts on three providers: GitHub Pages, Cloudflare Pages and jsDelivr. |
| uBlock Badware risks, Privacy, Unbreak, Quick fixes (on) | `badware.min.txt`, `privacy.min.txt`, `unbreak.min.txt`, `quick-fixes.min.txt` on the same three hosts, same order | Same as uBlock filters. |
| Peter Lowe's list (off, download only) | `https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=1&mimetype=plaintext` | Its licence isn't GPL-compatible, so it is never bundled. One upstream only, as in uBO. |
| StevenBlack hosts (optional) | `https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts`, then `https://cdn.jsdelivr.net/gh/StevenBlack/hosts@master/hosts` | Off for new installs. Kept on for anyone upgrading who has it on. |
| Your own list addresses | What you typed (https only), then its jsDelivr copy when it is a raw.githubusercontent.com address (as `BlocklistStore.fetchOrMirror` already does) | Same checks, except the title check. Redirects must stay on https. |

What survives what:
- **One upstream disappears:** every default list still has at least two other hosts.
- **uBlock Origin's project shuts down entirely:** its lists stop updating, Settings says so, and their last good copies stay in use. EasyList and EasyPrivacy keep updating from easylist.to and eyeo.
- **easylist.to and eyeo both go:** EasyList keeps updating from uBO's copies.

## What "checked" means

There is no Maglev signature to check, and there must not be one, because it would need a maintainer. Each list text is checked on its own before it can replace the copy on the phone:

1. **Address.** https only. After redirects, the final host must be one of that list's own hosts above. Your own lists: https only.
2. **Not a web page.** A `text/html` content type, or a body that starts with `<`, is refused.
3. **The right list.** One of the first 50 lines is `! Title: <expected title>`, for example `! Title: EasyList` or `! Title: uBlock filters`. Your own lists skip this check.
4. **Size.** At most 10 MB (as now). At least half the lines and half the bytes of the last good copy of the same list, which catches cut-off files and emptied lists (the rule PR #267 added).
5. **Not older.** When both the new and the stored copy have `! Last modified:` (or `! Version:`), an older one is refused. A stale CDN copy must not roll a list back. This is common: on the test day, jsDelivr served uBlock filters that were 18 hours older than GitHub Pages.
6. **It parses.** adblock-rust reports which lines it rejects. At least 90% of the rule lines must parse. The exact threshold gets set from measurements of today's lists.
7. **Patches.** A `! Diff-Path` patch must apply cleanly, and the result must match the patch's `diff name:<list> lines:<n> checksum:<first 10 hex of SHA-1>` line. Otherwise the patch is dropped and the next full fetch is used.
8. **`! Checksum:`** is only on eyeo's copies. The documented MD5 recipe didn't reproduce it on the test day, so it isn't used as a gate.

Every text that passes is stored as `filesDir/browser/lists/<id>.txt`: temp file, sync, rename. The time it passed, its source address, `ETag`, `Last-Modified`, `Expires`, `Diff-Path` and failure count are written inside the same file, so a restore can't show "updated 57 y ago" (the #233 bug). A text that fails is thrown away. The stored copy is never touched.

## When lists update

- **Due time.** Each list is due when its own `! Expires:` has passed since it last passed its checks, clamped to 1–7 days. On the test day that was EasyList 4 days on easylist.to (12 hours on eyeo), uBO's copies 5–6 days, and EasyPrivacy 4 days.
- **Patches.** Lists from uBO's hosts are also checked for a patch every 12 hours. That costs a few kilobytes: one batch patch on the test day was 6 KB for all nine uBO and EasyList files, against about 1.9 MB for a full gzipped fetch. An empty patch (404 until the next one is published) means no change.
  - The patch file names don't follow the [diffupdates](https://github.com/ameshkov/diffupdates) spec's name format, so the expiry encoded in the name isn't used. The full fetch at `Expires` remains the backstop.
- **Background job.** WorkManager unique periodic work (`maglev-lists-update`, as in PR #267), every 12 hours with a flex window. The flex window is the jitter.
  - Constraints: unmetered network unless "Update lists on mobile data" is on, and battery not low.
  - It runs with Maglev closed.
- **App start.** If any list is overdue, the same unique work is enqueued once (KEEP), within the same network rules.
- **Update now.** It is the user's own request, so it may use mobile data, as Update now does today.
- **Backoff.** A list that fails backs off on its own: 1 h, 2 h, 4 h … up to 24 h, with ±20% jitter. Other lists aren't held back.
- **Not updating.** After 2 failed checks in a row, which is several days for most lists, Settings shows "Not updating since <date of the last good copy>" with Retry. The last good copy stays in use. Nothing is shown as updated unless it really was.
- **No other traffic.** No telemetry. The update path never contacts a Maglev address.

## Rules

Each rule is an invariant in `AdblockLists.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `AlwaysFiltered` | A page never loads unfiltered because the engine is loading, compiling or failed to update. Only the Ad blocking switch or the site's own switch lets a page through. |
| `OnlyWholeEngines` | Pages only ever read a complete engine. |
| `CheckedListsOnly` | The engine in use, and the one saved, are only ever built from list texts that passed their checks. |
| `RejectKeepsLastGood` | A refused or failed update never costs a good copy the phone already had. |
| `ListOffHonoured` | Once nothing is being built, a list you switched off is not in the engine. No restart. |
| `HonestStatus` | Settings says "Not updating" exactly when the last 2 checks failed, and never otherwise. |
| `NoMaintainerPath` | No update ever fetches from a Maglev-hosted address. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it does | Result |
|---|---|---|
| `Today.cfg` | Maglev 1.1. Request threads wait 3 s for the first load of the hosts list, then carry on with an empty list (`BlocklistStore.matcher`). | `AlwaysFiltered` breaks in 2 steps: the process starts and a page opens before the list has loaded. |
| `ReplaceInPlace.cfg` | New rules are added to the engine pages are reading. | `OnlyWholeEngines` breaks in 3 steps. |
| `SwapAnyway.cfg` | A compiled engine is always swapped in when it finishes. | `ListOffHonoured` breaks in 5 steps: you switch a list off while an update fetches, and the update swaps in an engine that still has it. |
| `SkipsOn304.cfg` | An update where every list answers "not changed" stops without compiling. | `ListOffHonoured` breaks in 5 steps. |
| `NeedsRestart.cfg` | Switching a list only saves the choice. | `ListOffHonoured` breaks in 3 steps. |
| `TrustMirror.cfg` | Whatever an address returns is stored and compiled. | `CheckedListsOnly` breaks in 4 steps: a mirror returns an error page, and it becomes the engine. |
| `CheckAfterWrite.cfg` | The download is written over the stored copy, then checked, and deleted when the check fails. | `RejectKeepsLastGood` breaks in 3 steps: one bad answer and the good copy is gone. |
| `SilentWhenDead.cfg` | Settings keeps saying the lists are fine while every check fails. | `HonestStatus` breaks in 7 steps. |
| `MaglevBundle.cfg` | Phones fetch a list bundle that the maintainer or CI builds and hosts. | `NoMaintainerPath` breaks in 2 steps. Once the maintainer's server is gone (`MirrorDown("maglev")`, which never comes back), every update fails while the upstream lists are fine. |
| `AdblockLists.cfg` | Fixed upstream mirror order and per-list checks. Build beside the engine in use, save atomically, then swap. Rebuild from the phone's copies when the lists changed meanwhile, including after a failed fetch. Pages wait for the first engine. | All rules hold in 636,748 states (about 4 s). |

TLC found two bugs in the first draft of the chosen design: an update where every list answered "not changed", and a failed download, each left a switched-off list in the engine. Both are fixed, and `SkipsOn304.cfg` keeps the first one checked.

## Actions and the code they stand for

This is planned code. `KT` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/` and `RS` is `native/maglev-core/src/`.

| Action | Code |
|---|---|
| `Start` | App start, or `ListsUpdateWorker` (KT `lists/`, from PR #267), now updating filter lists. |
| `LoadEngine` | `FilterEngineStore.warm` (KT, replaces `BlocklistStore`) calls RS `adblock.rs` `load(path)` to deserialize `filesDir/browser/engine.dat`. The file starts with a header: the adblock crate version and each list's sha256.<br>A wrong header or a failed deserialize means the APK's list texts are compiled on the phone, and then a rebuild runs if your lists differ. `engine.dat` is a local cache only, never downloaded. |
| `Die` | Process death. Nothing to do: files are only ever replaced by rename. |
| `DiskBreaks` | An app update that changes the adblock crate (its saved format is a cache, not a stable format), or a damaged file. |
| `MirrorDown`, `MirrorBack` | Upstream hosts. No Maglev code. |
| `OpenPage` | `shouldInterceptRequest`, plus `ServiceWorkerClient.shouldInterceptRequest` where `SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST` is supported.<br>Until the first engine is ready, the request thread waits on the latch with no timeout. The APK lists always compile, and a release check proves it. The Ad blocking switch and `hostAllowsAds(page)` are read first, as now. |
| `StartUpdate` | `FilterEngineStore.update(dueLists)`, from the worker, Update now, the overdue check at start, or a list switch. One job at a time: `writeLock` plus unique work. |
| `NotChanged` | Every due list answered 304 to `If-None-Match` / `If-Modified-Since`, or got an empty patch, and the job's list set still equals the switched-on set. |
| `FetchGood` | `FilterListFetch.fetch(list)` tries the list's addresses in order and returns the first answer that passes "What 'checked' means". Each checked text is stored by temp file, sync and rename. |
| `FetchDown` | A network error, timeout or HTTP error on one address: the next address. |
| `FetchBad` | An answer that fails a check: the next address. Nothing is written. |
| `GiveUp` | No address left. The list's failure count goes up, its backoff grows, and after 2 in a row Settings shows "Not updating since …". The error codes stay those of `BlocklistException`. |
| `Compiled` | RS `adblock.rs` `compile(texts, resources) -> Engine`, then serialize to `engine.dat.tmp`, fsync and rename. The `Arc<Engine>` behind a `parking_lot::RwLock` is swapped. Before swapping, the job's list set is compared with the current one; if they differ, it compiles again. |
| `ToggleList` | Settings › Browser › Filter lists. A switch saves the choice and calls `update`. |
| `ToggleBlocking`, `ToggleSite` | The existing Ad blocking switch, and the per-site switch in `SiteSettingsSheet` (`adAllowHosts`). |

## What the model leaves out

- **Per-list results.** The model fetches all due lists as one. The code fetches and checks each list on its own: one list's failure, backoff or "Not updating" never holds back the others. The engine is built from the newest good copy of each list.
- **Time.** `Expires`, the 12-hour patch check, backoff and jitter only decide when `StartUpdate` happens. A rule about what an update does can't depend on when it starts.
- **Patches versus full files.** A patch that applies and matches its checksum is `FetchGood`. One that doesn't is `FetchBad`, followed by the full fetch.
- **Network and battery constraints.** They gate when the job runs, not what it does.
- **Compiling never fails** in the model. adblock-rust skips rules it can't parse instead of failing, and the parse ratio was checked before. Running out of memory is process death (`Die`).
- **The rebuild window.** A page opened while a rebuild runs still uses the old engine for about a second.
- **The engine's own matching**, cosmetic filtering and scriptlets. These are pure functions, covered by the test pages in the PR.

## On a phone

1. Fresh install, airplane mode on. Open the browser on a page with ads: ads are blocked using the lists that came in the APK. Settings › Browser › Filter lists says the lists came with the app.
2. Airplane mode off, on Wi-Fi, tap Update now. Each list shows a real update time. `adb logcat -s MaglevLists` shows only upstream hosts, never a Maglev one.
3. Block `ublockorigin.github.io` (for example with a hosts entry on a test network) and tap Update now. The uBO lists update from `ublockorigin.pages.dev`.
4. Block all three uBO hosts and run the job twice (`adb shell cmd jobscheduler run -f com.maglev <id>`). The uBO lists show "Not updating since <date>". EasyList still updates, and pages stay filtered.
5. Serve an HTML page, or a list cut to 30%, from a test mirror. The update is refused and the old time stays.
6. Start Update now, and while it runs switch uBlock filters off. When it ends, the page shows what uBlock filters was hiding, without restarting Maglev.
7. Swipe Maglev away while it compiles, then open it again: the browser filters with the last good lists.
8. Turn blocking off for one site from its site sheet. That site loads ads; other sites don't.
9. On mobile data with "Update lists on mobile data" off, run the job: nothing is fetched. Turn the switch on: it updates.
