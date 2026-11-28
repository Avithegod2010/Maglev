# Ad blocker: filter lists that keep themselves current

Issue #279 asks for uBlock Origin-grade blocking in the browser. Today the browser blocks whole domains from one hosts list (StevenBlack, about 42,000 domains) plus the crypto-miner list, in `BlocklistStore` and `MaglevBrowserView.shouldInterceptRequest`. It can't block a path on a site that also serves the page, hide the empty boxes ads leave, or stop the scripts that open pop-ups and redirects on download and streaming sites.

The plan: Brave's `adblock-rust` (MPL-2.0) compiled into the Rust core Maglev already ships, fed by EasyList, EasyPrivacy and uBlock Origin's lists, compiled on the phone.

**Self-serving**, the same goal as #233: lists keep updating with no maintainer, forever. Every list comes straight from its own upstream. The update path has no Maglev server, release, CI run or maintainer action in it. CI does one job at build time: it compiles the engine for the lists bundled in the APK, in the same build as the `.so`. That engine is only for the first run and after an app update, never part of an update.

This model checks what moves between states: fetching, checking, staging, compiling, promoting, failures, process death, and the switches the user can flip at any time.

```bash
node scripts/check-models.js specs/adblock-lists
```

## States

The chart shows the chosen design (`AdblockLists.cfg`).

```mermaid
stateDiagram-v2
  state "No engine yet (requests wait, up to 8 s)" as None
  state "Engine in use, nothing running" as Idle
  state "Fetching from the next upstream address" as Fetching
  state "Compiling from pending texts, beside the engine in use" as Compiling

  [*] --> None: the process starts (a leftover "compiling" marker discards pending texts)
  None --> Idle: the current generation loads, or the CI-built engine for the bundled lists
  None --> Compiling: the loaded engine doesn't match the stored texts or your lists
  Idle --> Fetching: a list is due, Update now, overdue at start, a retry, or a list switched on
  Idle --> Compiling: a list switched off, or on and already on the phone
  Fetching --> Fetching: address down, or its answer failed a check: next address
  Fetching --> Idle: every list answered "not changed"
  Fetching --> Compiling: every list passed: staged as pending
  Fetching --> Idle: no address left (the generation in use stays; retry after backoff)
  Compiling --> Compiling: lists switched meanwhile: compile again
  Compiling --> Idle: one atomic switch promotes texts and engine; swapped in
  Compiling --> Fetching: promoted, but a list switched on isn't on the phone yet
  Compiling --> Idle: over budget or broken: pending texts discarded
  Idle --> None: Android kills the process
  Fetching --> None: Android kills the process
  Compiling --> None: Android kills the process
```

## Scriptlets: what a list may run

uBO-style lists don't only block requests. `##+js(...)` rules run named scriptlets inside the page, and `:style(...)` rules restyle it. uBO marks some scriptlets `requiresTrust`, because they can rewrite page text and responses or set cookies and storage. uBO only lets its own lists (asset keys starting `ublock-`, the `trustedListPrefixes` hidden setting) call them.

adblock-rust can gate them: `Resource.permission` and `ParseOptions.permissions` (`src/resources/mod.rs`, `src/lists.rs`). But its resource assembler gives every resource the default permission (`resource_assembler.rs`, `permission: Default::default()`), so by default any list can call any scriptlet, a custom list included.

Rules:
1. **Mark privileged scriptlets after assembly.** Every resource that uBO registers with `requiresTrust: true` gets a non-default `PermissionMask` bit. That is 34 scriptlets at uBO commit `f8827a4` (`src/js/resources/*.js`). The set is read from uBO's source when resources are frozen for a release, not from a name prefix, because the prefix is wrong both ways:
   - `prevent-clipboard-write` requires trust but has no `trusted-` prefix.
   - `replace-node-text` and `rpnt` are aliases of `trusted-replace-node-text`.
   - `trusted-prevent-xhr` does *not* require trust.
2. **Only uBO's own lists get that bit, like uBO does.** uBO trusts lists whose asset key starts `ublock-` (the `trustedListPrefixes` hidden setting in `src/js/background.js`). Maglev compiles a list with the trusted mask only when both of these are true, every time:
   - (a) it is one of uBO's own `ublock-*` lists (uBlock filters, Badware risks, Privacy, Unbreak, Quick fixes);
   - (b) the copy came from one of the pinned uBO path prefixes, or it is the bundled copy of that list.

   A uBO list served from anywhere else (a custom address, a host outside the prefixes) compiles with the default mask. EasyList, EasyPrivacy, any other bundled list and every custom list never get the trusted mask.

   Release check: a unit test over the frozen resources asserts that every `requiresTrust` name and alias has the bit and isn't injectable with the default mask. A test calling `trusted-set-cookie` must inject from the bundled uBlock filters, and must not inject from the same text added as a custom list. The model rule is `NoPrivilegedScriptlet`.

   With trust granted, the 705 privileged calls in uBO's lists (6.7% of their 10,546 `+js` rules on 2026-11-29, 99 of Quick fixes' 198) run as they do in uBO. Nothing is skipped.
3. **Custom lists are network-only** (`RuleTypes::NetworkOnly`). Their `##+js`, `:style`, `$redirect` and `$removeparam` rules are dropped. The warned switch **Allow scripts from this list** (off by default) turns on cosmetic rules, `+js`, `$redirect` and `$removeparam` for that list. It never grants the trusted mask: privileged scriptlets stay off even then.
4. **No generic scriptlets or styles.** A `+js` or `:style` rule with no domain is rejected in every list, uBO's included. Today's default lists contain none, so nothing is lost.
5. **Delta budget.** An update that adds more than max(200, 10%) `+js` or `:style` lines compared with the stored copy of the same list (uBO's included) is refused as a check failure (`FetchBad`). The number gets tuned from measured daily deltas: one 6-hour uBO patch on the test day changed 108 lines of uBlock filters.
6. **Risky scriptlets that aren't privileged** are allowed with their uBO limits:
   - `set-constant`, `json-prune`, `json-edit*` and `href-sanitizer` don't require trust in uBO.
   - `set-cookie` and `set-local-storage-item` only accept a fixed list of safe values (`getSafeCookieValuesFn`).
   - `rpnt` / `replace-node-text` do require trust (above).
   - These run only from the built-in lists, or from custom lists with the warned switch on.

**Resources are frozen per release.** `scriptlets.js` and the redirect resources (uBO's web-accessible resources) are copied from a pinned uBO commit at build time and never fetched. A newer list can call a scriptlet the app doesn't have, or use argument syntax the frozen code doesn't know. At injection time each list counts its rules that failed (unknown name, unparsable arguments). Settings then says "N rules need a newer Maglev" next to that list. That is real data, never an estimate.

## Script delivery

Spike this first; it is the main technical risk.

- **One static script for every page.** A single `WebViewCompat.addDocumentStartJavaScript` script, registered once for all origins (`*`), holds the frozen scriptlet bodies and a table of functions by name. It never uses `eval` or builds code from strings.
- **A synchronous, data-only call.** At document start the script calls a `@JavascriptInterface` method. That method returns `[name, args]` pairs for `location.href`, restricted to the table's names, plus the site's hide CSS. It returns data only, never code. Generic class/id selectors arrive later over `addWebMessageListener`.
- **Waiting for the engine.** `loadUrl` waits for engine-ready through a callback before navigating, so the first page gets its scriptlets.
- **Old WebViews.** When `DOCUMENT_START_SCRIPT` isn't supported, no scriptlets run. Network blocking and cosmetics still do, and Settings says "Scriptlets need a newer Android System WebView".
- **The per-site switch** turns off network blocking, scriptlets and cosmetics, on the page and in its service workers.

## Where the lists come from

The addresses come from uBO's [`assets/assets.json`](https://github.com/gorhill/uBlock/blob/master/assets/assets.json) and the EasyList pages. Every one returned 200 on 2026-11-29. Each list's addresses are compiled into the app; nothing fetched (including Maglev's signed sources file) can change them.

Pinning: the scheme, host and path prefix are pinned, and a redirect must land inside the same pinned set.

| List | Addresses in order (pinned prefix) |
|---|---|
| EasyList (on) | 1. `https://ublockorigin.github.io/uAssetsCDN/thirdparties/`<br>2. `https://ublockorigin.pages.dev/thirdparties/`<br>3. `https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/thirdparties/`<br>4. `https://easylist.to/easylist/`<br>5. `https://easylist-downloads.adblockplus.org/` |
| EasyPrivacy (on) | Same five, `easyprivacy.txt` |
| uBlock filters, Badware risks, Privacy, Unbreak, Quick fixes (on) | `…/uAssetsCDN/filters/`, `ublockorigin.pages.dev/filters/`, `cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main/filters/`, files `*.min.txt` (uBO's primary `uAssets/filters/filters.txt` uses `!#include`, which adblock-rust doesn't follow) |
| Peter Lowe's (off, download only) | `https://pgl.yoyo.org/adservers/` (licence not GPL-compatible: never bundled) |
| StevenBlack hosts (optional) | `https://raw.githubusercontent.com/StevenBlack/hosts/master/`, then `https://cdn.jsdelivr.net/gh/StevenBlack/hosts@master/`. Off for new installs, kept on for upgraders who have it on. |
| Your own lists | The address you typed, with the same prefix rule. A raw.githubusercontent.com address also gets its jsDelivr copy. Network-only unless you allow scripts. |

**Trust roots, honestly.** The three uBO addresses are one trust root: all three serve uBO's `uAssetsCDN` repository. Pinning keeps out other hosts, not a compromise of that repository.
- **EasyList and EasyPrivacy** survive the loss of any one organisation. If uBO goes, easylist.to and eyeo remain. If easylist.to and eyeo go, uBO's copies remain.
- **uBO's own lists** depend on uBO's project. If it shuts down, they stop updating, Settings shows their age, and their last good copies stay in use.
- **Peter Lowe's and StevenBlack** have one source each, the same as in uBO.

## What "checked" means

Each list is checked on its own, with no maintainer signature:

1. **Address.** https, with the final URL inside the list's pinned prefixes.
2. **Not a web page.** No `text/html` content type, and the body doesn't start with `<`.
3. **The right list.** `! Title:` matches, within the first 50 lines (custom lists skip this check).
4. **Size.** At most 10 MB. At least half the lines and bytes of the last accepted copy, unless the same smaller size has now been seen twice in a row or from two different hosts: a real shrink is accepted, a one-off truncation is not.
5. **Parse regression.** The share of rule lines adblock-rust accepts may drop at most 5 points against the last accepted copy. This replaces an absolute threshold, which could freeze a list on a syntax change.
6. **Not older.** `! Last modified` (or `! Version`) must not be older than the stored copy's.
   - Dates are parsed with `Locale.ROOT` and the fixed patterns the lists use. A date that can't be parsed skips this check.
   - A list date later than the response's HTTP `Date` header is capped at that `Date` before storing, so a future-dated copy can't freeze later copies (`DatesBounded`).
   - A stored time in the future makes the list due.
7. **Scriptlet budget.** The delta budget above.
8. **Patches.**
   - `! Diff-Path` is resolved against the list's pinned origin and path; anything that leaves it is refused.
   - The patch must apply cleanly and match `diff … checksum:` (the first 10 hex characters of the SHA-1). That catches corruption only. Whoever can change the list can change the checksum.
   - Every 10th patch is followed by a full fetch to verify. Validators (`ETag`, `Last-Modified`) are stored per address.
9. **Not a gate:** eyeo's `! Checksum:`. The documented MD5 recipe didn't reproduce it on the test day.

## One generation, promoted atomically

- **Layout.** `filesDir/browser/adblock/gen-<n>/` holds every list text plus `engine.dat`. `current` names the generation in use.
- **Update.** New texts are staged in a pending generation, and a `compiling` marker is written. The engine is compiled under a time budget (30 s) and an item budget (500,000 rules). `engine.dat` is written with a payload checksum (SHA-256 in its header, with the crate version and each list's sha256). Then one atomic rename of `current` promotes texts and engine together, the marker is removed, and the old generation is deleted.
- **A marker found at start** means a failed update: the pending generation is discarded. A crash loop on a bad list can't repeat, because that list's new version is held back until upstream changes it.
- **Storage full (ENOSPC).** Staging fails, the pending generation is deleted, and Settings says "Storage full: lists can't update". The generation in use is untouched.
- **"Updated at"** is the time the running generation was promoted, or last confirmed by a 304. It is written into the generation, so it always describes the rules in use (`HonestAge`).
- **At load:**
  1. Read `current`'s `engine.dat` and check its header and checksum.
  2. On any mismatch, load the CI-built engine for the bundled lists (always loadable; a release check proves it).
  3. Then rebuild from `current`'s texts at once if they differ from what loaded (`EngineMatchesTexts`).
- **Why a CI-built engine doesn't make updates depend on a maintainer.** It describes only the lists inside the same APK. It is built in the same CI job as the `.so` that reads it, and it is never fetched. The worst case without it is a slower first page.
- **The latch.** Requests wait at most 8 s for the first engine. After that a request is answered by the hosts-style domain set built from the same bundled lists (a cheap fallback, never "unfiltered"), and a page that loaded that way is reloaded once the engine is ready. In practice the CI engine loads in milliseconds.

## When lists update

- **Due time.** Each list is due when its own `! Expires:` has passed, clamped to 1–7 days. On the test day: EasyList 4 days (12 h on eyeo), uBO copies 5–6 days, EasyPrivacy 4 days.
- **Patches.** uBO's hosts are asked for a patch every 12 h. A 404 means no change yet. A batch patch on the test day was 6 KB for nine lists, against about 1.9 MB for full gzipped files.
- **Work names.** Two, reconciled with PR #267:
  - `maglev-lists-periodic`: periodic every 12 h with a flex window as jitter, KEEP.
  - `maglev-lists-now`: one-time, REPLACE, for Update now, overdue-at-start and a list switch.
  - Constraints: unmetered unless **Update lists on mobile data** is on, and battery not low. Update now may use mobile data.
- **Backoff.** Per list: 1 h, 2 h … up to 24 h, ±20% jitter. Jitter also applies before moving to the next address. A 429 with `Retry-After` is honoured.
- **Status by age.** Every list shows "Last updated N days ago" next to its own `! Last modified`. Over 14 days it shows a warning badge, whatever the reason. Settings has **Reset to the lists that came with the app**.
- **Who owns the copy of `enabled`.** The switches live in the app's settings store. Every change also writes `filesDir/browser/adblock/enabled.json` (atomic), and the worker reads only that file, so it never needs React Native running.
- **`sources.json`.** Its `blocklistUrls` field is retired: the filter-list path never reads it. Custom addresses it once set are migrated into "Your own lists" on first run.
- **Privacy.** Maglev sends nothing to Maglev. List hosts see your IP address when lists update, as with any browser's ad blocker. Requests carry a generic `User-Agent`, and no telemetry is sent.
- **The real check that no Maglev address is in the path** is a CI grep in `scripts/` (`test-adblock-sources`). It fails if any list address, or any code under `browser/adblock/`, contains a Maglev domain or `github.com/Kaos599`. That is a code property, so it lives in CI, not in the model.

## Rules

| Rule | In plain words |
|---|---|
| `AlwaysFiltered` | A page never loads unfiltered because the engine is loading, compiling or failed to update. |
| `OnlyWholeEngines` | Pages only ever read a complete engine. |
| `CheckedListsOnly` | No engine is built from a text that failed its checks. |
| `NoPrivilegedScriptlet` | Only a trusted list (a uBO list fetched from a pinned uBO source, or its bundled copy) ever yields a privileged scriptlet. No other text can, whatever it says. |
| `RejectKeepsLastGood` | A refused or failed update never costs a good copy the phone had. |
| `NoRollback` | A list never goes back to an older version than one already promoted. |
| `EngineMatchesTexts` | When idle, the engine holds exactly the stored texts' versions, even after a kill between steps. |
| `ListOffHonoured` | When idle, a switched-off list is not in the engine. |
| `NoForgottenList` | When idle, every switched-on list is in the engine, unless the last update failed (the backoff retries). |
| `HonestAge` | "Last updated" is the age of the generation pages are using. |
| `DatesBounded` | A stored list date is never later than the server's clock. |
| `Converges` (liveness, `Converges.cfg`) | If your lists, the process and the first upstream address stay put, the engine ends up holding exactly your lists. No Maglev address needs to be up. |

`Converges` assumes fairness: the app's own steps happen when they can, an address that is up eventually serves a good copy, and a compile doesn't fail forever. `scripts/check-models.js` supports one `PROPERTY` per `.cfg`. The liveness `.cfg`s set `LIVE = TRUE`, which drops pages, days, reset and broken disks, so the check takes about 20 s.

## Designs tried

| Design | Result |
|---|---|
| `AdblockLists.cfg`: the chosen design | All invariants hold in 3,394,512 distinct states (about 25 s). `check-models.js` prints the first TLC progress line's count, so its number is lower and varies; the figure here is TLC's final line. |
| `Converges.cfg`: liveness of the chosen design | Holds (180,816 distinct states, about 23 s). |
| `Today.cfg`: Maglev 1.1, a 3 s wait then an empty list | `AlwaysFiltered` breaks in 2 steps. |
| `ReplaceInPlace.cfg`: rules added to the live engine | `OnlyWholeEngines`, 3 steps. |
| `SwapAnyway.cfg`: swap even if the lists changed while compiling | `NoForgottenList`, 4 steps (a list switched back on goes missing). |
| `SkipsOn304.cfg`: all-304 ends the job without comparing lists | `ListOffHonoured`, 5 steps. |
| `NeedsRestart.cfg`: a switch only saves the choice | `ListOffHonoured`, 3 steps. |
| `TrustMirror.cfg`: no checks | `CheckedListsOnly`, 4 steps. |
| `CheckAfterWrite.cfg`: overwrite, then check | `RejectKeepsLastGood`, 3 steps. |
| `AllScriptsTrusted.cfg`: adblock-rust's default permissions | `NoPrivilegedScriptlet`, 4 steps: a hostile EasyList or custom text that passes every check becomes an engine that can run `trusted-set-cookie`. |
| `TrustByName.cfg`: a uBO list is trusted by its name alone, wherever the copy came from | `NoPrivilegedScriptlet`, 4 steps: a copy of "uBlock filters" from a custom address runs `trusted-set-cookie`. |
| `TextsFirst.cfg`: the earlier draft (texts stored first, load checks lists but not versions) | `EngineMatchesTexts`, 6 steps: a kill between storing and compiling leaves older rules running under newer texts. |
| `ForgetsSwitchedOn.cfg`: the earlier draft | `NoForgottenList`, 4 steps: a list switched on during an update is dropped when it ends. |
| `TimeAtDownload.cfg`: time written at download | `HonestAge`, 3 steps. |
| `AcceptsOlder.cfg`: a lagging mirror's copy accepted | `NoRollback`, 6 steps. |
| `TrustsListDate.cfg`: list date stored as is | `DatesBounded`, 3 steps. The list then freezes, because every later copy looks older. |
| `MaglevBundle.cfg`: phones fetch a maintainer- or CI-hosted bundle | `Converges` breaks: upstream stays up, the maintainer's server goes away, and the lists never converge. TLC's lasso is 7–9 steps depending on the run, so this `.cfg` pins no step count. |

## Actions and the code they stand for

This is planned code. `KT` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/adblock/` and `RS` is `native/maglev-core/src/adblock.rs`.

| Action | Code |
|---|---|
| `Start`, `LoadEngine` | `FilterEngineStore.warm`: marker check, `current` → RS `load` with header and checksum check, otherwise the APK's `bundled.dat`; rebuild if `Stale`. |
| `Die`, `DiskBreaks` | Android; an app update with a new crate; a failed checksum. |
| `MirrorDown`, `MirrorBack`, `DayPasses` | Not Maglev. |
| `OpenPage`, `PageDone` | `shouldInterceptRequest` and `ServiceWorkerClient.shouldInterceptRequest`, after the bounded latch. |
| `StartUpdate`, `Retry` | `ListsUpdateWorker` (`maglev-lists-periodic` / `maglev-lists-now`) → `FilterEngineStore.update(due)`. |
| `NotChanged` | All due lists answered 304 or an empty patch, and the engine is not `Stale`. Writes the confirmation time into `current`. |
| `FetchGood`, `FetchHostile`, `FetchFuture` | `FilterListFetch.fetch` returns a copy that passed every check. It is staged into the pending generation. Hostile content is still neutralised by rule 2 of the scriptlet rules, and future dates are capped at the HTTP `Date`. |
| `FetchDown`, `FetchBad`, `FetchStale` | The next address, after jitter. |
| `GiveUp` | Backoff for that list. The generation in use stays. |
| `Compiled` | RS `compile` (within the budgets) → `engine.dat` with checksum → rename `current` → swap the `Arc<Engine>`. If a switched-on list is still missing, fetch it. |
| `CompileFails` | Budget exceeded or an error: discard the pending generation and hold back that list's version. |
| `ResetToBundled` | Settings → Reset to the lists that came with the app. |
| `ToggleList`, `ToggleBypass` | Filter lists switches; Ad blocking and the site sheet. |

## What the model leaves out

- **Per-list results.** The model fetches all due lists as one; the code handles each list on its own.
- **Time.** Expiry, the patch interval, backoff and jitter only decide when `StartUpdate` runs.
- **Check details.** The individual checks behind `FetchBad`: size rules, parse regression, title, delta budget, patch checksum.
- **The latch fallback.** The domain set used after 8 s, and the reload. The model's pages wait.
- **Hostile scriptlets.** One boolean stands for "some text calls a privileged scriptlet".

## Limits we accept

- **The adblock crate and the scriptlet resources are frozen per release.** New scriptlets or syntax in upstream lists need a Maglev update, and Settings says "N rules need a newer Maglev".
- **List addresses are compiled in.** If an upstream moves somewhere outside its pinned prefixes, that list needs an app update. Until then it shows its age.
- **WebView blind spots.**
  - **Not visible at all:** WebSocket and WebRTC requests, request bodies, and responses. So there is no HTML filtering, no `$csp`, no `$header`, and no `$removeparam` on subresources.
  - **Request type is unreliable.** `Sec-Fetch-*` headers may not be visible in `WebResourceRequest`. The request type is inferred from `isForMainFrame`, `Accept` and the file extension. A request whose type is unknown is matched as `other`.
  - **Source URL.** It is the page URL, or the service worker's scope origin on the service-worker path.
  - **Conformance matrix.** An on-device matrix records which types are told apart, per WebView version, before release.
- **Wi-Fi only by default.** A list can be days old on a phone that never joins Wi-Fi, unless the mobile-data switch is on.
- **A compromised uBO asset host can run trusted scriptlets in Maglev.** uBO's own lists are trusted when fetched from the pinned uBO prefixes, so whoever controls uBO's `uAssetsCDN` repository or its hosts could ship rules that rewrite page text and responses or set cookies and storage. That is the same exposure uBO users carry. The generic-rule rejection and the delta budget limit how much can change at once; they don't remove the exposure.

## Licence obligations

- **NOTICE.** The NOTICE file names adblock-rust (MPL-2.0, source offered under section 3.3), EasyList and EasyPrivacy (GPLv3 option, "The EasyList authors"), and uBO's lists and resources (GPL-3.0).
- **Licence generator.** `scripts/` gets extended to cover the bundled lists and resources.
- **CI check.** A CI check confirms that each bundled list keeps its header (title, licence and homepage lines) byte for byte.

## UX

- **Site sheet.** It says what its switch turns off: blocking, scripts and hiding on this site. It also offers **Disable once** (until the tab reloads) and a plain list of what was blocked on this page.
- **Filter lists screen.** It shows an age badge per list.
- **Settings search.** Every new row gets a `utils/settingsIndex.ts` entry:
  - Filter lists
  - Update lists on mobile data
  - Reset to the lists that came with the app
  - Allow scripts from this list

## Decided

- **Trust uBO's own lists, like uBO does.** Only for a `ublock-*` list fetched from a pinned uBO prefix, or its bundled copy. The accepted risk is under "Limits we accept".

## Open questions

1. **EasyList order.** uBO's copies come first because only they support patches. easylist.to first means a full download (about 0.7 MB gzipped) each time EasyList is due.

## On a phone

1. Fresh install, airplane mode on. Ads are blocked on the first page, using the CI-built engine for the bundled lists.
2. On Wi-Fi, tap Update now. Each list shows a real time and its own `! Last modified`. `adb logcat -s MaglevLists` shows only pinned upstream hosts.
3. Block `ublockorigin.github.io` and tap Update now. The uBO lists come from `ublockorigin.pages.dev`.
4. Serve an HTML page, a 30% list, or a list with 1,000 new `+js` lines from a test mirror. Each is refused and the old time stays.
5. Add a custom list containing `example.com##+js(trusted-set-cookie, a, b)` and `##+js(set-constant, x, 1)`. Neither runs. Turn on Allow scripts from this list: `set-constant` runs, but `trusted-set-cookie` and generic `+js` never do.
6. Kill Maglev while it compiles (`adb shell am kill`). It reopens filtering with the previous generation, and Settings' time is unchanged.
7. Switch a list on during an update. When the update ends, the list is fetched and active without another tap.
8. Fill the storage and tap Update now. Settings says storage is full, and pages stay filtered.
9. On a WebView without `DOCUMENT_START_SCRIPT` (an old emulator image), Settings says scriptlets need a newer WebView.
