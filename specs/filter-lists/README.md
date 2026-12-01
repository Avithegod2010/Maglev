# Filter lists: the ad-block engine, its lists and each page

## Goal

The in-app browser blocks ads with real filter lists (EasyList, EasyPrivacy and uBlock Origin's lists, Quick fixes included) through Brave's adblock-rust in maglev-core. The design is [handbook/designs/filter-engine.md](../../handbook/designs/filter-engine.md).

These models check the parts that move between states:

- **The lists and the engine** (`FilterLists.tla`): the lists that ship in the APK, the daily update, the compile, the canaries, the swap, Android closing Maglev at any step, an app update that changes the engine's file format, and the list switches in Settings.
- **One page** (`PageBlocking.tla`): when the network check, the element-hiding CSS and the scriptlets reach each frame, and what the per-site switch does.

They check that a page never loads without an engine, never reads a half-built one, that a bad download never replaces a good list, that "Updated" moves only when a checked engine goes live, that a list switched off is gone from the next page, that scriptlets are in before the page's own scripts, and that a site switched off gets nothing.

Check it:

```bash
node scripts/check-models.js specs/filter-lists
```

## What was wrong

Today the browser blocks whole domains from one hosts list. Two of the rejected designs below are today's code:

- **The first page can load with no blocking.** `BlocklistStore.matcher()` waits at most 3 seconds for the first load, then returns the empty set. On a slow phone at a cold start, the first page loads unfiltered. `NeverEmpty` breaks in 2 steps in `Today.cfg`.
- **The element-hiding CSS comes late, and only in the top frame.** `PageScan.COSMETIC_JS` goes in with `evaluateJavascript` from `onPageStarted`. The page's scripts may run first, and ad iframes never get it. `ScriptletsFirst` breaks in 3 steps in `OnPageStarted.cfg`.

The list update itself (`ListUpdate.tla` in `specs/self-updating-parts/`) already keeps the last good list and a real "Updated" time. This model keeps those rules for the new engine, where an update ends in a compile.

## States

The lists and the engine (`FilterLists.cfg`):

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
  Active --> Rebuild: you switch a list (any update is dropped)
  Rebuild --> Testing: compiled
  Rebuild --> Rebuild: stored texts don't compile on this app version - reset to the bundled texts
  Active --> Fetching: daily job, or Update now
  Fetching --> Active: every list unchanged (304) or unreachable
  Fetching --> Active: every answer refused (cut short, HTML, too small, under half)
  Fetching --> Compiling: at least one list passed its checks (staged)
  Compiling --> Active: compile fails or runs over budget - staging deleted
  Compiling --> Testing: written and synced
  Testing --> Active: a canary fails - new engine and staging deleted
  Testing --> Active: passes - one rename promotes texts and engine, Rust swaps its pointer
  Active --> [*]: Android closes Maglev (staging is deleted at the next start)
```

At start, an `engine.bin` that is missing, fails its checksum, has another adblock-rust format, or was built from other lists than the ones switched on is not loaded. The stored texts are compiled instead, and pages wait for it.

One page (`PageBlocking.cfg`):

```mermaid
stateDiagram-v2
  state "Navigation starts (waits for an engine built from the lists switched on now)" as Nav
  state "Site off - network check lets ads through, no Maglev script" as Off
  state "Document start in each frame - CSS and scriptlets in, synchronously" as Start
  state "Page scripts run, every request checked" as Running
  [*] --> Nav
  Nav --> Off: site switched off
  Nav --> Start: site on
  Start --> Running: start script returns
  Running --> Start: a new iframe is created
  Running --> Nav: new navigation, or you flip the site switch (reload)
  Off --> Nav: new navigation, or you flip the site switch (reload)
```

## Rules

`FilterLists.tla`:

| Rule | In plain words |
|---|---|
| `NeverEmpty` | A page never loads without an engine. From the first launch on there is always one, built from the lists in the APK if nothing newer is there. |
| `NoHalfEngine` | Pages never read an engine that is still being built. |
| `KeepLastGood` | A refused, corrupt or cut-short download never replaces a stored list. The engine in use, and the one a restart would load, passed the canaries. |
| `UpdatedOnSwap` | A list's "Updated" line names the text in use. It moves only when a checked engine built from that text is swapped in. |
| `EngineMatchesTexts` | With nothing running, the engine in use is built from the texts on the phone, so "Updated" and the rules agree. |
| `ListOffNextPage` | A page that starts after a list is switched off never uses that list. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

`PageBlocking.tla`:

| Rule | In plain words |
|---|---|
| `ScriptletsFirst` | On a page with blocking on, in every frame, Maglev's CSS and scriptlets are in place before the page's own scripts start. |
| `OffMeansOff` | On a site switched off, no ad request is blocked and no Maglev CSS or scriptlet goes into any frame, ad iframes included. Miners stay blocked. |
| `PageFollowsSwitch` | The page on screen runs with the value the switch shows. |
| `TypeOK` | As above. |

Decisions in the rules:

- **A switch wins over an update.** Switching a list drops any running update and rebuilds from the texts on the phone, with no download. The update runs again at its next turn. So the wait after a switch is one compile, never a download.
- **Pages wait for the engine, they don't fall back.** A compile of all seven lists takes well under a second on a phone (to be measured in phase 1). A fallback matcher would need its own parse of the same text, which costs as much.
- **The texts in the APK are the floor.** CI compiles them with the same adblock-rust and runs the canaries, so they always build. If stored texts stop compiling after an app update, Maglev goes back to them and the daily job fetches newer ones.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `FilterLists.cfg` | List texts in the APK. An update stages each list, checks it, compiles beside the engine in use, runs the canaries, and promotes texts and engine with one rename. Pages wait for an engine built from the lists switched on now. | All rules hold in all 1,728 reachable states. |
| `Today.cfg` | Today's `BlocklistStore`: requests wait at most 3 s for the first load, then go on with what is there. | `NeverEmpty` breaks in 2 steps: Maglev starts, and a page opens before the first list has loaded. |
| `DownloadFirst.cfg` | No list text in the APK. The first launch downloads the lists. | `NeverEmpty` breaks in 2 steps: Maglev starts offline, and the first page has nothing to block with. |
| `SaveThenCheck.cfg` | A download is written over the stored list, then checked. | `KeepLastGood` breaks in 6 steps: the first engine is built, the daily job starts, and a cut-short download lands on top of the good list. |
| `NoCanary.cfg` | A new engine goes live once it compiles. | `KeepLastGood` breaks in 8 steps: the first engine is built, the daily job fetches a list that still parses but no longer blocks known ads, it compiles, and it goes live. |
| `TimeAtDownload.cfg` | "Updated" moves when the download arrives. | `UpdatedOnSwap` breaks in 6 steps: the first engine is built, the daily job fetches a newer list, and "Updated" moves while the old rules are still in use. If the compile or a canary then fails, it stays wrong. |
| `BuildInPlace.cfg` | New rules are loaded into the engine pages are reading. | `NoHalfEngine` breaks in 6 steps: the first engine is built, you switch a list, and the rebuild is half done in the engine pages read. |
| `TextsFirst.cfg` | Checked texts replace the stored ones at once, and the engine follows after its compile. Loading checks the engine's lists, not their versions. | `EngineMatchesTexts` breaks in 7 steps: the first engine is built, the daily job fetches a newer list and stores it, the compile fails, and the old engine stays in use under the new text and its "Updated" time. A kill in place of the failed compile does the same at the next start. |
| `NeedsRestart.cfg` | Switching a list only saves the choice. The engine follows at the next start. | `ListOffNextPage` breaks in 6 steps: the first engine is built, you switch the list off, and the next page still uses it. |
| `NoWaitForRebuild.cfg` | Switching a list starts a rebuild, but pages don't wait for it. | `ListOffNextPage` breaks in 6 steps: the first engine is built, you switch the list off, and a page opens while the rebuild runs. |
| `PageBlocking.cfg` | A document-start script in every frame asks Maglev synchronously and puts the CSS and scriptlets in before it returns. The answer follows the top page's switch. Flipping the switch reloads the page. | All rules hold in all 60 reachable states. |
| `OnPageStarted.cfg` | Today: one fixed stylesheet through `evaluateJavascript` from `onPageStarted`, top frame only. | `ScriptletsFirst` breaks in 3 steps: a page opens, its document is created, and its first script runs before `onPageStarted` gets to inject. The ad iframe never gets anything. |
| `AsyncReply.cfg` | The start script asks through `addWebMessageListener`, and the answer arrives by message. | `ScriptletsFirst` breaks in 3 steps: a page opens, the start script posts its question, and the page's first script runs before the answer is back. |
| `FrameOrigin.cfg` | Each frame asks with its own address. | `OffMeansOff` breaks in 4 steps: you switch the site off, open it, and the ad iframe, judged by the ad server's address, gets scriptlets. |
| `NoReload.cfg` | Flipping the site switch only saves it. | `PageFollowsSwitch` breaks in 2 steps: a page opens, and you switch the site off while it keeps running with blocking on. |

### From the earlier model

An earlier draft model for the same feature (`specs/adblock-lists/` on the `spec/adblock-engine` branch) is reused here where it still fits:

- Kept: one generation of texts and engine promoted with one rename (`TextsFirst`), a switch taking effect without a restart (`NeedsRestart`), no rules loaded into the live engine (`BuildInPlace`), and "Updated" set at the swap, not at the download (`TimeAtDownload`).
- Changed: that draft shipped an engine compiled by CI and had pages wait up to 8 s for it. Here the APK ships list texts, the phone compiles them, and pages wait for the compile with no time-out, because the texts in the APK always compile.
- Not modelled here, still open for the code: patch updates, per-list `! Expires:`, refusing an older copy from a lagging mirror, and which lists may call privileged (`trusted-*`) scriptlets. The design page covers the scriptlet rule.

## Actions and the code they stand for

There is no code yet. `KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`. Names below are the planned ones.

`FilterLists.tla`:

| Action | Code |
|---|---|
| `Start`, `Load` | `FilterStore.init` on the request-thread pool: reads the `current` pointer in `filesDir/browser/filters/`, then `filtersLoad` (JNI) on `engine.bin`, which checks its checksum and format version. On a miss it calls `filtersCompile` on the stored texts. |
| `Die` | Android ends the process. At the next start `FilterStore.init` deletes `staging/` and any `engine.new.bin`. |
| `EngineFileBreaks` | An app update with another adblock-rust format, or a damaged file. |
| `StartUpdate` | `ListsUpdateWorker` (daily, unmetered, Maglev open or closed) or Update now. |
| `Fetch` | One list's conditional request, `!#include` expansion and `!#if` evaluation, then the shape, size and shrink checks. A list that passes goes to `staging/`. |
| `CompileStep`, `CompileFails` | `filtersCompile` (JNI) on the staged and stored texts, with a time and memory budget, into `engine.new.bin`. |
| `StoredFailsToCompile` | `filtersCompile` fails on texts that compiled before: the stored generation is replaced by the texts from `assets/`. |
| `Swap`, `CanaryFails` | Write and sync, read back with `filtersLoad`, run the canaries, rename `current`, then `ArcSwap::store` in Rust. |
| `Toggle` | A switch on the Filter lists screen calls `FilterStore.setEnabled`, which cancels the update job and starts `filtersCompile` on the stored texts. |
| `OpenPage` | `shouldInterceptRequest` for the main frame calls `FilterStore.awaitCurrent()` before anything else. |
| `PageDone` | No code. |

`PageBlocking.tla`:

| Action | Code |
|---|---|
| `Navigate` | `shouldOverrideUrlLoading` or a reload: the WebView's `MaglevFilters` bridge reads the site switch for the new top page. |
| `DocCreated` | The script registered with `WebViewCompat.addDocumentStartJavaScript` calls `MaglevFilters.forUrl(location.href)` and adds the stylesheet and scriptlets before returning. |
| `PageScript` | No code: the page's own scripts. |
| `AdRequest` | `shouldInterceptRequest` calls `filtersCheck` with the top page as the source. |
| `FlipSite` | "Blocking on this site" in `SiteSettingsSheet.tsx`, then `reload()`. |
| `InjectLate`, `ReplyArrives` | Rejected designs only. |
| `Leave` | No code. |

## Out of scope

- **Several lists failing at once.** The model fetches each list on its own. A canary failure drops every staged list, because it can't tell which one broke; the next day's job tries again.
- **Patch updates and mirrors.** The model has one answer per list. Which host answers, and in what order, is in the design page.
- **Time.** The daily schedule, time-outs and the compile's budget are why every step ends. The model lets each one end at any moment.
- **Generic hiding and procedural filters.** They run after the page loads, through a `MutationObserver`. Late is fine for them, so they are not in the page model.
- **Old WebView without `DOCUMENT_START_SCRIPT`.** It falls back to `evaluateJavascript`, and scriptlets come late. That is a known limit, not a design choice.
- **Requests from service workers and WebSockets.** Covered by the design page, not by a state machine.
- **The blocked counter.** It is a number on screen, not a state.

## On a phone

1. **First launch offline** (`Today`, `DownloadFirst`, 2 steps). Install fresh, turn on airplane mode, open Maglev and open a page with ads from the browser's history or a saved file. Ads are blocked from the first page.
2. **A bad list** (`SaveThenCheck`, `NoCanary`). With a debug build pointing one list at a local server: serve a list cut in half, then a list with the ad rules removed. Neither goes live. Settings shows the old "Updated" time, and the page still blocks.
3. **Kill during an update** (`TextsFirst`). Tap Update now and `am kill` Maglev while it compiles. On reopen, pages block, and "Updated" is the time before.
4. **Switch a list off** (`NeedsRestart`, `NoWaitForRebuild`, 6 steps). Switch EasyList off and open a page EasyList blocks at once. The ad loads. Switch it back on and reload: blocked again.
5. **Scriptlets first** (`OnPageStarted`, `AsyncReply`, 3 steps). Open a page with an anti-adblock wall that uBO's lists defuse. The wall never shows.
6. **Site off** (`FrameOrigin`, `NoReload`). Switch blocking off for a site with ads in iframes. The page reloads, the ads show, including those in iframes. Switch it back on: the page reloads and they are gone.
