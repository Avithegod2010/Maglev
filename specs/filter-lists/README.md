# Filter lists: the ad-block engine, its lists and each page

## Goal

The in-app browser blocks ads with real filter lists (EasyList, EasyPrivacy and uBlock Origin's lists, Quick fixes included) through Brave's adblock-rust in maglev-core. The design is [handbook/designs/filter-engine.md](../../handbook/designs/filter-engine.md).

These models check the parts that move between states:

- **The lists and the engine** (`FilterLists.tla`): the lists that ship in the APK, the daily update, the compile, the canaries, the swap, a compile that fails or runs out of budget, a compile that takes the process down, Android closing Maglev at any step, an app update that changes the engine's file format, the list switches in Settings, and jobs given up halfway that still finish.
- **One tab** (`PageBlocking.tla`): when the network check, the element-hiding CSS and the scriptlets reach each frame, what the per-site switch does, and what "Reload without blocking" does for one visit.

They check that a page never loads without an engine, never reads a half-built one, and never waits for ever; that a bad download never replaces a good list; that "Updated" moves only when a tested engine goes live; that a list switched off is gone from the next page and can't come back from a job that was given up; that Maglev always gets back to an engine even when a compile keeps killing it; that scriptlets are in before the page's own scripts; that a site switched off gets nothing; and that "Reload without blocking" lasts one visit.

Check it:

```bash
node scripts/check-models.js specs/filter-lists
```

## What was wrong

Today the browser blocks whole domains from one hosts list. Two of the rejected designs below are today's code:

- **The first page can load with no blocking.** `BlocklistStore.matcher()` waits at most 3 seconds for the first load, then returns the empty set. On a slow phone at a cold start, the first page loads unfiltered. `NeverEmpty` breaks in 3 steps in `Today.cfg`.
- **The element-hiding CSS comes late, and only in the top frame.** `PageScan.COSMETIC_JS` goes in with `evaluateJavascript` from `onPageStarted`. The page's scripts may run first, and ad iframes never get it. `ScriptletsFirst` breaks in 3 steps in `OnPageStarted.cfg`. Phase 2 of the code replaces it: `CosmeticBridge` registers a document-start script (`startScript`), and `PageScan` no longer carries the fixed CSS.

The list update itself (`ListUpdate.tla` in `specs/self-updating-parts/`) already keeps the last good list and a real "Updated" time. This model keeps those rules for the new engine, where an update ends in a compile.

## States

The lists and the engine (`FilterLists.cfg`). The design page has the fuller charts for owner approval.

```mermaid
stateDiagram-v2
  state "Bundled lists, no engine yet" as Bundled
  state "Compiling the stored texts (pages wait)" as Rebuild
  state "Engine in use" as Active
  state "Fetching changed lists into staging" as Fetching
  state "Compiling engine.new.bin beside the one in use" as Compiling
  state "Canaries and load test" as Testing
  [*] --> Bundled: first launch (the APK holds the list texts)
  [*] --> Active: Maglev starts and engine.bin loads
  Bundled --> Rebuild: Maglev starts
  Active --> Rebuild: you switch a list (epoch + 1, any running job is given up)
  Rebuild --> Testing: compiled
  Rebuild --> Active: a switch's rebuild fails, or a page waited one budget - switches go back
  Bundled --> Rebuild: two starts never finished compiling - the APK's texts
  Rebuild --> Bundled: the compile at start fails, or a page waited one budget - the APK's texts
  Active --> Fetching: daily job, or Update now
  Fetching --> Active: every list unchanged (304) or unreachable
  Fetching --> Active: every answer refused (cut short, HTML, too small, under half)
  Fetching --> Compiling: at least one list passed its checks (staged)
  Compiling --> Active: compile fails or runs over budget - staging deleted
  Compiling --> Testing: written and synced
  Testing --> Active: a canary fails - new engine and staging deleted
  Testing --> Active: passes and the epoch is current - one rename and the pointer swap, under one lock
  Testing --> Active: a job given up earlier finishes - stale epoch, refused
  Active --> [*]: Android closes Maglev (staging is deleted at the next start)
```

At start, an `engine.bin` that is missing, fails its checksum, has another adblock-rust format, or was built from other lists than the ones switched on is not loaded. The stored texts are compiled instead, and pages wait for it, at most one compile budget.

One tab (`PageBlocking.cfg`):

```mermaid
stateDiagram-v2
  state "Navigation starts (waits for an engine built from the lists switched on now)" as Nav
  state "Site off - network check lets ads through, no Maglev script" as Off
  state "Document start in each frame - CSS and scriptlets in, synchronously" as Start
  state "Page scripts run, every request checked" as Running
  [*] --> Nav
  Nav --> Off: site in Allowed sites, or this visit exempt
  Nav --> Start: blocking on
  Start --> Running: start script returns
  Running --> Start: a new iframe is created
  Running --> Nav: new navigation, the site switch, or Reload without blocking (reload)
  Off --> Nav: new navigation (another site ends the exemption), the site switch, or Turn it back on (reload)
```

## Rules

`FilterLists.tla`:

| Rule | In plain words |
|---|---|
| `NeverEmpty` | A page never loads without an engine. From the first launch on there is always one, built from the lists in the APK if nothing newer is there. |
| `NoHalfEngine` | Pages never read an engine that is still being built. |
| `KeepLastGood` | A refused, corrupt or cut-short download never replaces a stored list. The engine in use, and the one a restart would load, passed the canaries. |
| `UpdatedOnSwap` | A list's "Updated" line names the text in use. It moves only when a tested engine built from that text is swapped in. |
| `EngineMatchesTexts` | With nothing running, the engine in use is built from the texts on the phone, so "Updated" and the rules agree. |
| `SwitchesHold` | With nothing running, the engine in use holds exactly the lists the switches show. A job given up for a switch can't swap its engine in later. |
| `ListOffNextPage` | A page that starts after a list is switched off never uses that list. |
| `PagesOpen` (property) | A page never waits for ever: it opens, or shows "Blocking couldn't start". |
| `EngineComes` (property) | Maglev always gets back to an engine in use, even when a compile keeps taking the process down at start. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

The two properties are about what happens eventually, so `FilterLists.cfg` checks them under `LiveSpec`: weak fairness only on what Maglev does by itself (it is reopened, it loads, fetches finish, each compile ends by finishing or by its budget, a tested engine is swapped or dropped, a waiting page opens or times out). Nothing forces a kill, a failure or a switch. Android's own kills are bounded to one (`MaxKills`), or a phone that kills Maglev at every start would break any promise; kills caused by the compile itself are not bounded.

`PageBlocking.tla`:

| Rule | In plain words |
|---|---|
| `ScriptletsFirst` | On a page with blocking on, in every frame, Maglev's CSS and scriptlets are in place before the page's own scripts start. |
| `OffMeansOff` | On a page with blocking off, no ad request is blocked and no Maglev CSS or scriptlet goes into any frame, ad iframes included. Miners stay blocked. |
| `PageFollowsSwitch` | The page on screen runs with what the site switch and this visit's exemption say. |
| `OneVisitOnly` | "Reload without blocking" never changes the site switch (only you do, in Site settings), and never follows the tab to another site. |
| `TypeOK` | As above. |

Decisions in the rules:

- **A switch wins over an update.** Switching a list gives up any running job (its epoch ends) and rebuilds from the texts on the phone, with no download. The update runs again at its next turn. So the wait after a switch is one compile, never a download.
- **A job that was given up still finishes, and is refused.** A compile in Rust can't be stopped. Each job carries the epoch it started in; the rename of `current` and the pointer swap happen under one lock and only when the epoch matches.
- **Pages wait for the engine, at most one compile budget.** A compile of all seven lists should take well under a second on a phone (to be measured in phase 1). After a budget, the change is given up and the page opens on the engine in use, or, at start, Maglev drops to the APK's texts and after a second budget shows "Blocking couldn't start". A page never opens without blocking.
- **A failed rebuild after a switch puts the switches back** to the lists the engine in use was built from, and says "Couldn't apply that change".
- **The texts in the APK are the floor.** CI compiles them with the same adblock-rust and runs the canaries, so they always build, and phase 1 measures that they fit a 2 GB phone's budget. The model assumes it: a compile of the APK's texts alone never fails and never takes the process down. After two starts in a row whose compile never finished, Maglev uses them.
- **A switch during the first compile doesn't restart it.** That engine goes live, and the rebuild for the switch follows, so repeated taps can't keep a fresh install from ever getting an engine.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `FilterLists.cfg` | List texts in the APK. An update stages each list, checks it, compiles beside the engine in use, runs the canaries, and promotes texts and engine with one rename under the epoch lock. Every compile can fail; a failure puts the switches back, or at start falls back to the APK's texts. Pages wait at most one compile budget. | All rules and both properties hold in all 132,563 reachable states. |
| `Today.cfg` | Today's `BlocklistStore`: requests wait at most 3 s for the first load, then go on with what is there. | `NeverEmpty` breaks in 3 steps: Maglev starts, a page asks, and it opens before the first list has loaded. |
| `DownloadFirst.cfg` | No list text in the APK. The first launch downloads the lists. | `NeverEmpty` breaks in 3 steps: Maglev starts offline, a page asks, and it has nothing to block with. |
| `SaveThenCheck.cfg` | A download is written over the stored list, then checked. | `KeepLastGood` breaks in 6 steps: the first engine is built, the daily job starts, and a cut-short download lands on top of the good list. |
| `NoCanary.cfg` | A new engine goes live once it compiles. | `KeepLastGood` breaks in 8 steps: the first engine is built, the daily job fetches a list that still parses but no longer blocks known ads, it compiles, and it goes live. |
| `TimeAtDownload.cfg` | "Updated" moves when the download arrives. | `UpdatedOnSwap` breaks in 6 steps: the first engine is built, the daily job fetches a newer list, and "Updated" moves while the old rules are still in use. If the compile or a canary then fails, it stays wrong. |
| `BuildInPlace.cfg` | New rules are loaded into the engine pages are reading. | `NoHalfEngine` breaks in 6 steps: the first engine is built, you switch a list, and the rebuild is half done in the engine pages read. |
| `TextsFirst.cfg` | Checked texts replace the stored ones at once, and the engine follows after its compile. Loading checks the engine's lists, not their versions. | `EngineMatchesTexts` breaks in 7 steps: the first engine is built, the daily job fetches a newer list and stores it, the compile fails, and the old engine stays in use under the new text and its "Updated" time. A kill in place of the failed compile does the same at the next start. |
| `NeedsRestart.cfg` | Switching a list only saves the choice. The engine follows at the next start. | `SwitchesHold` breaks in 5 steps: the first engine is built, you switch the list off, and the engine in use still holds it with nothing running to change that. |
| `NoWaitForRebuild.cfg` | Switching a list starts a rebuild, but pages don't wait for it. | `ListOffNextPage` breaks in 7 steps: the first engine is built, you switch the list off, a page asks and opens while the rebuild runs. |
| `NoTimeOut.cfg` | This page's first draft: pages wait for the rebuild with no time-out, and a rebuild that fails after a switch is tried again with the same lists. | `PagesOpen` breaks: you switch on a list that makes the set too big for the phone, the rebuild fails and is tried again for ever, and a page waits for ever. (Without a time-out, a run of quick switches holds a page too.) |
| `NoTries.cfg` | No count of tries at start. | `EngineComes` breaks: a compile at start that takes the process down runs again at every start, and the browser never gets an engine. |
| `NoEpoch.cfg` | No epoch on jobs: a job given up for a switch still renames its generation in and swaps its engine when it ends. | `SwitchesHold` breaks in 8 steps: you switch a list off and on quickly, the second rebuild goes live, then the first one (built with the list off) finishes and replaces it. The daily update racing a switch breaks it the same way. |
| `PageBlocking.cfg` | A document-start script in every frame asks Maglev synchronously and puts the CSS and scriptlets in before it returns. The answer follows the top page's switch and this visit's exemption. Flipping either reloads the page. | All rules hold in all 216 reachable states. |
| `OnPageStarted.cfg` | Today: one fixed stylesheet through `evaluateJavascript` from `onPageStarted`, top frame only. | `ScriptletsFirst` breaks in 3 steps: a page opens, its document is created, and its first script runs before `onPageStarted` gets to inject. The ad iframe never gets anything. |
| `AsyncReply.cfg` | The start script asks through `addWebMessageListener`, and the answer arrives by message. | `ScriptletsFirst` breaks in 3 steps: a page opens, the start script posts its question, and the page's first script runs before the answer is back. |
| `FrameOrigin.cfg` | Each frame asks with its own address. | `OffMeansOff` breaks in 4 steps: you switch the site off, open it, and the ad iframe, judged by the ad server's address, gets scriptlets. |
| `NoReload.cfg` | Flipping the site switch only saves it. | `PageFollowsSwitch` breaks in 2 steps: a page opens, and you switch the site off while it keeps running with blocking on. |
| `SiteOffOnReload.cfg` | This page's first draft: "Reload without blocking" turns the site switch off. | `OneVisitOnly` breaks in 2 steps: a page opens and you reload it without blocking; the site is now off for good, though you never touched its switch. |

### From the earlier model

An earlier draft model for the same feature (`specs/adblock-lists/` on the `spec/adblock-engine` branch) is reused here where it still fits:

- Kept: one generation of texts and engine promoted with one rename (`TextsFirst`), a switch taking effect without a restart (`NeedsRestart`), no rules loaded into the live engine (`BuildInPlace`), and "Updated" set at the swap, not at the download (`TimeAtDownload`).
- Changed: that draft shipped an engine compiled by CI and had pages wait up to 8 s for it. Here the APK ships list texts, the phone compiles them, and pages wait for the compile at most one budget, with the APK's texts as the floor.
- Not modelled here, still open for the code: patch updates, per-list `! Expires:`, refusing an older copy from a lagging mirror, and which lists may call privileged scriptlets. The design page states that rule: the permission is bound to the built-in uBO list ids at parse time, never to the host a list came from, because the jsDelivr fallback serves any GitHub repository.

## Actions and the code they stand for

`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`. `FilterStore` is `KT/browser/filters/FilterStore.kt`; every step below is one function, and a function that changes the state does it under `FilterStore`'s one lock.

`FilterLists.tla`:

| Action | Code |
|---|---|
| `Start`, `Load` | `FilterStore.warm`, then `startUp` on a pool thread. It deletes every `staging-*` folder and each `gen-*` that `current` doesn't name, then, in one locked step, loads `engine.bin` (`nativeFiltersLoad`, which checks its checksum and format version) when it was built from exactly the lists switched on and nothing else has started. Otherwise it counts a try in `tries` and compiles the stored texts, or the APK's texts on the first launch and after two unfinished tries. |
| `Die` | Android ends the process. The next `startUp` deletes the staging folders. |
| `CompileKilled` | The low-memory killer or a native crash ends the process during `nativeFiltersCompile`. |
| `EngineFileBreaks` | An app update with another adblock-rust format, or a damaged file: the load answers an error and `startUp` compiles the stored texts. |
| `StartUpdate` | `ListsUpdateWorker` (daily, unmetered, Maglev open or closed) or Update now, both into `FilterStore.update`. |
| `Fetch` | `runFetch`: one list's conditional request through `FilterFetch`, then `checkList` (shape, shrink and the change cap). A list that passes goes to `staging-<epoch>/`. A first download of a list switched on that isn't on the phone is `startFetchLocked("download")`. |
| `CompileStep`, `RebuildFails` | `runCompile` (rounds in `compileRound`) with `nativeFiltersCompile`. A compile of the stored or staged texts has a budget of 10 s; a compile of the APK's texts has none (`FloorCompile`: nothing sits below it). On an error or the budget: with an engine in use, `compileFailed` puts the switches back (`revertLocked`) and the screen says "Couldn't apply that change"; with none, `startCompileLocked(floor = true)` compiles the APK's texts. A build whose APK lacks a list that is switched on fails the floor too. |
| `Swap`, `CanaryFails` | The canaries run in Rust before the compile answers. `swap` then, under the lock and only for the current epoch, promotes the staging folder (`promote`: one rename of the folder and one of `current`) and calls `nativeFiltersLoad` with the epoch. When a switch moved meanwhile, `swap` answers `behind` and `runCompile` goes round again with the switches as they are. |
| `ZombieEnds` | `swap` for an epoch that is no longer current deletes its staging folder and calls `nativeFiltersDrop`. A compile that ran over its budget does the same when it ends. |
| `Toggle` | `FilterStore.configure` saves the switches, and `applyPending` waits 500 ms for more taps, then `applySwitches`: a rebuild (`giveUpLocked`, `startCompileLocked`), or a download first for a list that isn't on the phone. |
| `RequestPage`, `OpenPage` | `FilterStore.awaitPage` (from `shouldInterceptRequest` for the main frame, before anything else) waits until `canOpenLocked`. |
| `PageTimeOut` | `awaitPage` runs out of time. With an engine in use: `giveUpLocked`, `revertLocked`, `idleLocked`, and the page opens on that engine. With none and a compile of stored texts: give it up and start the APK's texts. With the APK's texts compiling (`FloorCompile`): the model's `held`. The page is not let through, and in code it keeps waiting until that compile ends, since the compile has no limit. Only a failed floor shows "Blocking couldn't start", with Try again (`floorFailed`). |
| `PageDone` | No code. |

`PageBlocking.tla`:

| Action | Code |
|---|---|
| `Navigate` | `MaglevBrowserView` `onPageStarted` and `shouldInterceptRequest`: the view reads the site switch (`blockingOn`) and the tab's exemption for the new top page; another site (`RegistrableHost.sameSite`) clears the exemption. |
| `DocCreated` | Phase 2: not built. The element-hiding CSS still goes in late, from `onPageStarted` with `evaluateJavascript`, top frame only, and there are no scriptlets. `ScriptletsFirst` is therefore not met by the code of phase 1; the network check (`AdRequest`) and the switches are. |
| `PageScript` | No code: the page's own scripts. |
| `AdRequest` | `shouldInterceptRequest` calls `FilterStore.check` (`nativeFiltersCheck`) with the top page as the source. |
| `FlipSite` | "Blocking on this site" in the ⋮ menu (saved; Allowed sites), then a reload once the new value has reached the view. |
| `ReloadWithout`, `EndExemption` | "Reload without blocking" and "Reload with blocking" in the ⋮ menu, or "Turn it back on" on the note: `setVisitExempt`, then `reload()`. |
| `InjectLate`, `ReplyArrives` | Rejected designs only. |
| `Leave` | No code. |

## Out of scope

- **Several lists failing at once.** The model fetches each list on its own. A canary failure drops every staged list, because it can't tell which one broke; the next day's job tries again.
- **Patch updates and mirrors.** The model has one answer per list. Which host answers, and in what order, is in the design page.
- **Time.** The daily schedule, the page time-out and the compile's budget are not clocks in the model. A compile may fail or a page may time out at any moment, and fairness says each eventually ends.
- **Several zombies.** The model keeps one job that was given up at a time. Each one is refused the same way, so more add nothing.
- **Quick taps.** The screen coalesces taps over 500 ms into one rebuild; the model lets every tap through, which is harder.
- **What the user is told.** "Couldn't apply that change", "Didn't use the new version" and "Up to date" are copy on the design page, not states.
- **Generic hiding and procedural filters.** They run after the page loads, through a `MutationObserver`. Late is fine for them, so they are not in the page model.
- **Old WebView without `DOCUMENT_START_SCRIPT`.** It falls back to `evaluateJavascript`, and scriptlets come late. That is a known limit, not a design choice.
- **Requests from service workers and WebSockets.** Phase 1 doesn't check service-worker requests: the worker client gets no page, so the per-site switch could not be exact. The design page states the limit.
- **The blocked page for `$document` rules.** A page in place of the navigation, with Go back and Open anyway (this once); it holds no state beyond the visit.
- **The blocked counter.** It is a number on screen, not a state.

## On a phone

The design page lists every test for phase 1 on a real phone. These are the ones tied to a model:

1. **First launch offline** (`Today`, `DownloadFirst`, 3 steps). Install fresh, turn on airplane mode, open Maglev and open a page with ads from the browser's history or a saved file. Ads are blocked from the first page.
2. **A bad list** (`SaveThenCheck`, `NoCanary`). With a debug build pointing one list at a local server: serve a list cut in half, then a list with the ad rules removed. Neither goes live. Settings shows the old "Updated" time, and the page still blocks.
3. **Kill during an update** (`TextsFirst`). Tap Update now and `am kill` Maglev while it compiles. On reopen, pages block, and "Updated" is the time before.
4. **Switch a list off** (`NeedsRestart`, `NoWaitForRebuild`). Switch EasyList off and open a page EasyList blocks at once. The ad loads. Switch it back on and reload: blocked again.
5. **Scriptlets first** (`OnPageStarted`, `AsyncReply`, 3 steps). Open a page with an anti-adblock wall that uBO's lists defuse. The wall never shows.
6. **Site off** (`FrameOrigin`, `NoReload`). Switch blocking off for a site with ads in iframes. The page reloads, the ads show, including those in iframes. Switch it back on: the page reloads and they are gone.
7. **One visit** (`SiteOffOnReload`). "Reload without blocking" on a site, follow a link to another site (blocked), come back (blocked). Allowed sites is still empty.
8. **A switch that can't build** (`NoTimeOut`). A debug build with a tiny compile budget: switch a list on and open a page. The switch goes back with "Couldn't apply that change", and the page opens within the budget, blocked.
9. **Killed at start** (`NoTries`). A debug build with a 5 s artificial compile: delete `engine.bin`, start, `am kill` during the compile, twice. The third start uses the APK's texts, and pages block.
10. **Switch during an update** (`NoEpoch`). The same debug build: Update now, then switch EasyList off while it compiles. After both end, an EasyList ad loads, and the generation on disk has EasyList off.
