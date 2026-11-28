# Ad blocker: filter lists and the engine pages read

Issue #279 asks for uBlock Origin-grade blocking in the browser. Today the browser blocks whole domains from one hosts list (StevenBlack, about 42,000 domains) plus the crypto-miner list, in `BlocklistStore` and `MaglevBrowserView.shouldInterceptRequest`. It can't block a path on a site that also serves the page, hide the empty boxes ads leave, or stop the scripts that open pop-ups and redirects on download and streaming sites.

The plan is a real filter engine (Brave's `adblock-rust`, compiled into the Rust core Maglev already ships) fed by EasyList, EasyPrivacy and uBlock Origin's own lists. That means lists that update every day, an engine that has to be compiled from them, and a browser that keeps loading pages while that happens. This model checks the part that moves between states: the lists, the compiled engine, updates, failures, process death, and the switches the user can flip at any time.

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
  state "Downloading lists" as Downloading
  state "Compiling a new engine beside the one in use" as Compiling

  [*] --> None: the process starts
  None --> Idle: the saved engine loads, or the APK one if it can't be read
  None --> Compiling: the loaded engine doesn't hold the lists you have on
  Idle --> Downloading: daily job, Update now, or a list switched on that isn't on the phone
  Idle --> Compiling: a list switched off, or on and already on the phone
  Downloading --> Idle: every list answered "not changed" and nothing was switched
  Downloading --> Compiling: the lists arrived and passed their checks
  Downloading --> Idle: a download failed (the engine in use stays)
  Downloading --> Compiling: a download failed but a list was switched off meanwhile
  Compiling --> Compiling: lists were switched while it compiled (start again from the phone's copies)
  Compiling --> Idle: saved (temp file, sync, rename) and swapped in for the next requests
  Idle --> None: Android kills the process
  Downloading --> None: Android kills the process
  Compiling --> None: Android kills the process
```

Pages read the engine in use from the moment it loads. The Ad blocking switch and the per-site switch are read when a page starts loading and can change at any time.

## Rules

Each rule is an invariant in `AdblockLists.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `AlwaysFiltered` | A page never loads unfiltered because the engine is loading, compiling or failed to update. Only the Ad blocking switch or the site's own switch lets a page through. |
| `OnlyWholeEngines` | Pages only ever read a complete engine, and the disk only ever holds a complete one (or one it can't read and ignores). |
| `CheckedListsOnly` | An engine is only built from list texts that passed their checks or came in the APK. |
| `ListOffHonoured` | Once nothing is being built, a list you switched off is not in the engine. No restart. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it does | Result |
|---|---|---|
| `Today.cfg` | Maglev 1.1. Request threads wait 3 s for the first load of the hosts list, then carry on with an empty list (`BlocklistStore.matcher`). A load that throws leaves the list empty too. | `AlwaysFiltered` breaks in 2 steps: the process starts and a page opens before the list has loaded. |
| `ReplaceInPlace.cfg` | New rules are added to the engine pages are reading, or it is cleared and refilled. | `OnlyWholeEngines` breaks in 3 steps: a download finishes and pages read a half-built engine. |
| `SwapAnyway.cfg` | A compiled engine is always swapped in when it finishes. | `ListOffHonoured` breaks in 5 steps: you switch a list off while an update downloads, and the update swaps in an engine that still has it. |
| `SkipsOn304.cfg` | An update where every list answers "not changed" stops without compiling. | `ListOffHonoured` breaks in 5 steps: you switch a list off during the download, every server says 304, and the old engine stays. |
| `NeedsRestart.cfg` | Switching a list only saves the choice; the engine follows at the next start or daily update. | `ListOffHonoured` breaks in 3 steps. |
| `AdblockLists.cfg` | Build beside the engine in use, save atomically, then swap. Rebuild from the phone's copies when the lists changed meanwhile, including after a failed download. Pages wait for the first engine. | All rules hold in 26,688 states. |

Two of these were found by TLC while writing the model, not planned: a 304-only update and a failed download both ended the job with a switched-off list still in the engine.

## Actions and the code they stand for

Planned code. `KT` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/`, `RS` is `native/maglev-core/src/`.

| Action | Code |
|---|---|
| `Start` | App start or the WorkManager job (`FilterListWorker`, unique periodic work, 24 h, unmetered unless the user allows mobile data). |
| `LoadEngine` | `FilterEngineStore.warm` (KT, replaces `BlocklistStore`) calls `RS/adblock.rs` `load(path)`: deserialize `filesDir/browser/engine.dat`. The file starts with a header: adblock crate version, list ids and their sha256. A wrong header or a failed deserialize counts as unreadable: fall back to the engine built from the APK's list texts and start a rebuild if the user's lists differ. |
| `Die` | Process death. Nothing to do: the saved engine is only ever replaced by rename. |
| `DiskBreaks` | An app update that changes the adblock crate (its serialized format is a cache, not a stable format), or a damaged file. |
| `OpenPage` | `shouldInterceptRequest` (and `ServiceWorkerClient.shouldInterceptRequest` where `SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST` is supported). Until the first engine is ready the request thread waits on the latch with no timeout; the APK engine is always loadable, which a release check proves. The Ad blocking switch and `hostAllowsAds(page)` are read first, as now. |
| `StartUpdate` | `FilterEngineStore.update`, from the worker, from Update now, or from a list switch. One job at a time (`writeLock` plus unique work). |
| `NotChanged` | Every list answered 304 to `If-None-Match` / `If-Modified-Since` (as `BlocklistStore.fetch` does now) and the job's list set still equals the switched-on set. |
| `DownloadOk` | Each list passes its checks: https only, at most 10 MB, an `[Adblock Plus` or `! Title:` header, and at least half as many rules as the copy it replaces (an HTML error page or a cut-off file fails). Checked texts are written to `filesDir/browser/lists/<id>.txt` by temp file, sync and rename. |
| `DownloadFails` | `BlocklistException` NETWORK, HTTP_STATUS, LIST_TOO_LARGE, LIST_INVALID or BLOCKED. Settings shows the plain-English message and the date of the lists in use. |
| `Compiled` | `RS/adblock.rs` `compile(texts, resources) -> Engine`, serialize to `engine.dat.tmp`, fsync, rename, then swap the `Arc<Engine>` behind a `parking_lot::RwLock` (already a dependency). Before swapping, compare the job's list set with the current one; if they differ, compile again. |
| `ToggleList` | Settings > Browser > Filter lists. A switch saves the choice and calls `update`, which compiles from the phone's copies or downloads a list that isn't there yet. |
| `ToggleBlocking`, `ToggleSite` | The existing Ad blocking switch and the per-site switch in `SiteSettingsSheet` (`adAllowHosts`). |

## What the model leaves out

- Per-list results. The model treats a download as all or nothing. The code checks each list on its own and builds from the new copy of each list that passed and the previous copy of each list that failed, so one broken list never holds back the others. Settings names the list that failed.
- Compiling can't fail in the model. `adblock-rust` skips rules it can't parse instead of failing, and the texts were checked before. Running out of memory or a crash is process death (`Die`), which the model has.
- The short window while a rebuild runs: a page opened then still uses the old engine, so a list you just switched off may apply for about a second more.
- The engine's own matching, cosmetic filtering and scriptlets. They are pure functions of the engine and the request; the browser contract tests and the test pages below cover them.
- Pop-up and redirect gating (`PopupRules`). It keeps working beside the engine, unchanged.
- The blocked counter. It counts requests the engine actually answered with an empty or replacement response, plus pop-ups blocked, as now. Hidden page elements aren't counted.
- Two lists and one site. More lists add states, not new orders of events.

## On a phone

1. Fresh install, airplane mode on. Open the browser on a page with ads: ads are blocked with the lists that came in the APK. Settings > Browser > Filter lists says the lists came with the app.
2. Airplane mode off, tap Update now. The date changes. Open the page again: still blocked, no blank or unfiltered load during the update.
3. Start Update now, and while it runs, switch uBlock filters off. When it ends, the page shows what uBlock filters was hiding, without restarting Maglev.
4. Turn airplane mode on and tap Update now. Settings says the update failed and still shows the earlier date. Pages stay filtered.
5. While an update is compiling, swipe Maglev away. Open it again: the browser opens and filters with the last good lists.
6. Turn blocking off for one site from its site sheet. That site loads ads; other sites don't.
7. Install an APK whose adblock crate version changed. The browser filters at once (APK lists), and the user's extra lists are back after a moment, without a download.
