# Design: a filter engine for full ad-block lists

Status: proposal, for discussion on issue #279. No code yet.

Today Maglev's browser blocks whole domains. It reads one hosts-style list (StevenBlack, about 42,000 domains), keeps it as a `DomainSet` in Kotlin, and refuses a subresource in `shouldInterceptRequest` when its host, or a parent of it, is on the list. A small fixed CSS string hides a few common ad boxes. That misses most of what EasyList and uBlock Origin's lists do: path rules (`/ads/banner*.js`), first-party scripts, exceptions (`@@`), per-site element hiding, and scriptlets that defuse anti-adblock and pop-up scripts.

This page compares ways to support real filter lists and recommends one.

## What is there today

`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

| Part | Where | What it does |
|---|---|---|
| Matcher | `KT/browser/Blocklist.kt` (`DomainSet`, `BlocklistParser`) | Hosts lines and bare `\|\|domain^` rules only. Every other rule is dropped. |
| Store | `KT/browser/BlocklistStore.kt` | Loads the downloaded list or the bundled `assets/blocklist.txt`, merges `assets/miners.txt`, swaps an immutable set atomically. Updates fetch over https, fall back to jsDelivr for GitHub raw files, refuse a list under 1,000 domains or under half the one in use, and write the list with its time inside in one atomic rename. |
| Daily job | `KT/lists/ListsUpdateWorker.kt` | WorkManager, once a day, unmetered network, with Maglev closed. Conditional requests (ETag, Last-Modified). |
| Request check | `KT/browser/MaglevBrowserView.kt` `shouldInterceptRequest` | Skips the main frame and any request to the page's own host, so first-party ads always load. Returns an empty response when blocked. |
| Element hiding | `KT/browser/PageScan.kt` `COSMETIC_JS` | One fixed stylesheet, injected with `evaluateJavascript` after the page starts, main frame only. |
| Signed sources | `utils/lists/check.ts`, `utils/lists/schema.ts` | `sources.json` with an Ed25519 signature and a serial that only goes up. It can carry `blocklistUrls` (1 to 5). |
| Settings | `app/settings/browser-blocking.tsx`, `browser-blocklists.tsx`, `browser-ad-sites.tsx` | On/off, list addresses, sites where ads are allowed. |
| Model | `specs/self-updating-parts/` (`ListUpdate.tla`) | Rules `KeepLastGood` and `TimeIsReal` for the list update. |

The WebView library is `androidx.webkit:webkit:1.14.0`. Native libraries are extracted at install (`useLegacyPackaging=true`), so a `.so` costs its compressed size in the APK.

## Goals

1. Use EasyList, EasyPrivacy and uBlock Origin's lists (filters, privacy, badware, unbreak, quick fixes) as published, with exceptions working.
2. Block by URL, request type and party, so first-party ad scripts and path rules work.
3. Hide the boxes ads leave behind (element hiding, including per-site rules).
4. Run the lists' scriptlets (`+js(...)`), so anti-adblock walls and pop-up scripts stop.
5. Lists update themselves with Maglev closed, keep the last good copy, and never leave the browser without blocking.
6. A per-site switch that turns all of it off, and a counter that stays honest.
7. Stay free, F-Droid and Accrescent friendly, and small: a few MB of APK and about 10 to 20 MB of memory while browsing, not 50.

## Non-goals

- Matching uBlock Origin rule for rule. Some uBO features need browser hooks a WebView app does not have (see "What a WebView can't do").
- HTML filtering (`##^`), `$csp`, `$header`, `$permissions`, response rewriting. uBO itself only does HTML filtering on Firefox.
- An element picker or a rule editor in the first phases. A "My filters" box can come later.
- Extensions, or a different web engine.
- Ads stitched into video streams.

## What a WebView can't do

These limits hold whatever engine we pick, so they set the ceiling.

- **`shouldInterceptRequest` sees no request body**, and answering a main-frame POST from it drops the body ([fek.io](https://fek.io/blog/the-android-web-view-is-broken-and-google-will-not-fix-it), [Medium](https://medium.com/@pouryarezaee76/intercepting-requests-in-android-webview-8eb628b32f2a)). Blocking needs only the URL, so this matters only for `$document` rules on a POST navigation: those are let through.
- **It does not say the request type.** We guess it from `isForMainFrame`, the `Accept` header and the path's extension. tvshields checked on a TV that stylesheets, images and frames send telling `Accept` values, while scripts, fonts and XHR send `*/*` and need the extension ([tvshields architecture](https://github.com/merytech1/tvshields/blob/develop/docs/architecture.md)). So `$xmlhttprequest` rules and scripts without `.js` (`gtag/js?id=...`) fall back to `other`. Rules with no type still match.
- **It does not say which frame asked.** The source is the top page's URL. Rules scoped to an iframe's domain are judged against the top page.
- **Requests a service worker makes skip `WebViewClient`.** They go to `ServiceWorkerClientCompat.shouldInterceptRequest`, set through `ServiceWorkerControllerCompat`, which has no page URL ([velog](https://velog.io/@kmkim2689/android-webview-shouldInterceptRequest), [tauri wry #1709](https://github.com/tauri-apps/wry/issues/1709)). We check those with the worker's own origin as the source. Cromite added the same ("Block of service workers fetchs", [Cromite ADBLOCKING.md](https://github.com/uazo/cromite/blob/master/docs/ADBLOCKING.md)).
- **WebSockets and WebTransport never reach the app.** `$websocket` rules can only be applied by a scriptlet that wraps `WebSocket`.
- **No URL rewriting for subresources.** `$removeparam` gives a new URL, but a WebView can't send a subresource elsewhere without fetching it ourselves. Main-frame GET navigations can be rewritten in `shouldOverrideUrlLoading`.
- **`evaluateJavascript` runs only in the main frame and only after the page started.** `addDocumentStartJavaScript` (androidx.webkit 1.9, feature `DOCUMENT_START_SCRIPT`) runs a script in every frame whose origin matches, before the page's own scripts, and blocks loading until it returns ([webkit 1.9 notes](https://developer.android.com/jetpack/androidx/releases/webkit), [WebViewCompat](https://developer.android.com/reference/androidx/webkit/WebViewCompat)). It is fixed per WebView and origin pattern, not per URL. androidx.webkit 1.16 (May 2026) added `addJavaScriptOnEvent` with isolated worlds (`JS_INJECTION_IN_FRAME_AND_WORLD`), so our own code can run where the page can't tamper with it.

## Options

### A. Brave's adblock-rust in Rust, called over JNI (recommended)

[adblock-rust](https://github.com/brave/adblock-rust) is the engine inside Brave on Android, iOS and desktop. Version 0.13.6 came out on 2026-11-17 ([crates.io](https://crates.io/crates/adblock)), MPL-2.0. It parses ABP and uBO syntax, matches network requests with exceptions, `$important`, `$redirect`/`$redirect-rule`, `$removeparam` and `$badfilter`, returns per-URL cosmetic resources (hide selectors, procedural filters as JSON, and the scriptlet JavaScript to inject), and serializes the compiled engine to a FlatBuffers blob that loads without parsing. Brave moved the engine to FlatBuffers in 2025 and cut its memory by 75%, about 45 MB on every platform ([Brave](https://brave.com/privacy-updates/36-adblock-memory-reduction/)). In 0.13, building Brave's default lists dropped to 50 ms on desktop, with 10.3 MB in use and a 31 MB peak while building ([brave-browser #57042](https://github.com/brave/brave-browser/issues/57042)). The procedural operators uBO uses most (`:has-text`, `:upward`, `:xpath`, `:matches-css`, `:matches-path`, `:min-text-length`, `:matches-attr`) parse since adblock-rust PR #388 ([issue #293](https://github.com/brave/adblock-rust/issues/293)); the engine hands them back as JSON and the page has to run them.

Several WebView browsers already do exactly this: tvshields ([repo](https://github.com/merytech1/tvshields)), Wren ([repo](https://github.com/AndroidPoet/Wren), GPL-3.0), Arivna ([repo](https://github.com/viroaryan/arivna-browser)), Orbit (reports about 17 MB for the loaded engine on 1 GB phones, [listing](https://git.hiwiki.org/en/repo/egeeuzun/orbit)), and on desktop Zephium (WKWebView and WebView2, [repo](https://github.com/zephium-browser/Zephium)), which ships uBO's full set and its YouTube scriptlets. There is also an MPL-2.0 Kotlin wrapper to read for API shape ([adblock-rs-kt-wrapper](https://github.com/mlm-games/adblock-rs-kt-wrapper)).

Where it would live: in `native/maglev-core`, behind a new `filters` module and a few JNI calls (`filtersLoad`, `filtersCheck`, `filtersCosmetic`, `filtersHiddenIds`, `filtersCompile`). One `.so` shares std, `regex`, `serde` and `url` code with what maglev-core already links. A separate cdylib would load faster in isolation but duplicate that code.

Pros:
- Brave's own engine, kept current with uBO's syntax by people paid to do it. We write glue, not a matcher.
- Network, cosmetic and scriptlets from one engine, so phases 2 and 3 are wiring, not new engines.
- Compiled engine loads in about 1 ms from a file (measured below), so cold start costs nothing.
- Maglev already builds Rust for three ABIs in CI, with a pinned toolchain.

Cons:
- Adds about 1.1 MB per ABI to the APK (measured below) and one more Rust crate to keep up to date.
- `!#include` and `!#if` lines are not handled by the crate (no preprocessor in 0.13.6; checked the source). uBO's `filters.txt` is a list of 11 includes, and the lists have about 400 `!#if` blocks (`env_mobile`, `cap_html_filtering`, `ext_ubol`...). We must expand includes (same folder only) and evaluate `!#if` for "Chromium, mobile, no HTML filtering" before parsing.
- Scriptlets need a resources file (uBO's `scriptlets.js` and redirect files, plus [brave/adblock-resources](https://github.com/brave/adblock-resources)), built in CI. uBO's scriptlets are now ES modules, and the crate's parser for them is deprecated, so the build needs a small Node step.
- The `single-thread` feature makes the engine not `Send`. WebView calls `shouldInterceptRequest` on several threads, so we build without it. Measured: no difference in memory and under 5% in speed.

### B. A matcher written in Kotlin

Extend `BlocklistParser` into an ABP matcher in Kotlin: token index for network rules, a host map for cosmetic rules, our own scriptlet library. Ebors does this in one `FilterEngine.kt` ([Ebors](https://github.com/Tejas81052/Ebors)).

Pros:
- No new native code, no JNI calls on the request path.
- Easy to read and debug for anyone who knows Kotlin.

Cons:
- We would own a matcher for a syntax that grows every month. Every new uBO option is our bug.
- About 200,000 rules as Java objects on the heap. Each `String` plus its object headers is easily 60 to 100 bytes, so 15 to 30 MB of garbage-collected heap before indexes, with GC pauses on the request threads. adblock-rust holds the same set in about 9.5 MB.
- No compiled cache: parse on every cold start (seconds on a slow phone), or invent a binary format.
- Scriptlets and redirect resources still have to come from uBO, so the hardest part is the same as A.

### C. Run uBO-style JavaScript in each page

Inject a content script into every page that holds the rules and does the work in the page, close to how uBO Lite precompiles per-site scriptlet files.

Pros:
- No native code. Cosmetic and scriptlet parts work the same as in A.

Cons:
- JavaScript can't stop requests the browser makes for `<img>`, CSS, preloads or frames before the script runs. Network blocking, the biggest win, is lost.
- Rules live in every frame of every tab: tens of MB per tab instead of once per app.
- It adds to the main thread of every page, and pages can see and fight it.

### D. Considered and dropped

- **GeckoView with uBO as an extension.** Full uBO, but adds about 80 MB to the APK and its own memory ([tvshields comparison](https://github.com/merytech1/tvshields/blob/develop/docs/architecture.md)). Maglev's whole APK is 43 MB per ABI today.
- **Chromium's subresource filter (Bromite, Cromite).** Needs a Chromium fork. Cromite also has no CSS rules ([Cromite docs](https://uazo-cromite.mintlify.app/features/ad-blocking)).
- **DuckDuckGo's tracker list.** It is a tracker list with its own format, not EasyList or uBO.

### Side by side

| | A. adblock-rust | B. Kotlin matcher | C. page JavaScript |
|---|---|---|---|
| Network rules with paths, types, party, exceptions | yes | yes, if we write it all | no |
| Element hiding (specific and generic) | yes | yes, if we write it | yes |
| Procedural filters | parsed; we run them in JS | we write both | yes |
| Scriptlets | yes, with uBO resources | uBO resources plus our glue | yes |
| APK cost | about +1.1 MB per ABI | about +0.1 MB | about +0.1 MB |
| Memory, full list set | about 9.5 MB (native) | about 20 to 40 MB (Java heap, estimate) | per frame |
| Cold start | about 1 ms load from file | parse every time | parse every frame |
| Who keeps syntax current | Brave | us | us |
| License | MPL-2.0, fits GPLv3 | ours | GPLv3 if uBO code |

## Measured numbers

Run on 2026-11-30 on an Apple-silicon Mac (macOS arm64), adblock 0.13.6, Rust 1.100.0 (Maglev's pinned toolchain), maglev-core's release profile (`opt-level = "s"`, LTO, one codegen unit, stripped). A phone is slower; the phone numbers are estimates until measured on a device.

Lists downloaded the same day, `!#include` expanded and `!#if` evaluated for Android Chromium:

| Set | Lines | Text | gzip |
|---|---|---|---|
| A: EasyList + EasyPrivacy | 136,853 | 3.6 MB | 1.2 MB |
| B: A + uBO filters (with its 11 includes), privacy, badware, unbreak, quick fixes | 196,030 | 6.8 MB | 2.0 MB |

Set B holds about 10,600 `+js(...)` scriptlet rules, 1,700 procedural cosmetic rules, 1,460 `$redirect` rules, 137 `$removeparam` rules and 29,000 site-specific cosmetic rules.

| What | Set A | Set B |
|---|---|---|
| Compile time (parse + build), Mac | 45 ms | 64 ms (71 ms without `single-thread`) |
| Peak memory of the compile process | 42 MB | 58 MB |
| Compiled engine file | 5.8 MB (2.5 MB gzip) | 8.1 MB (3.4 MB gzip) |
| Load from file | 1 ms | 1 ms |
| Memory added after load | 7.0 MB | 9.5 MB |
| One network check (9,000 URLs, 10 passes) | 2.3 to 2.6 µs | 4.0 to 4.2 µs |
| Cosmetic resources for one URL | 27 µs | 60 to 115 µs |

Library size, built for `aarch64-linux-android` with NDK 27 as its own `.so`: **2.8 MB, 1.1 MB compressed**. Inside maglev-core it shares code, so this is an upper bound per ABI. Three ABIs plus the universal APK each add about that.

Phone estimates: mid-range Android phones run single-threaded Rust roughly 3 to 8 times slower than an M-class Mac. That gives a compile of about 0.2 to 0.6 s in the background job, 10 to 35 µs per request on the request threads (a page with 150 requests spends a few ms in total, spread over threads), and the same memory. Orbit reports about 17 MB for a loaded engine on a phone, which fits with our 9.5 MB plus the resources file.

Disk: list texts (6.8 MB), the engine in use (8.1 MB) and the previous engine kept for rollback (8.1 MB), about 23 MB in `filesDir`.

## License fit

Maglev is GPL-3.0 (`LICENSE`).

| Part | License | Fit |
|---|---|---|
| adblock-rust | MPL-2.0 | MPL-2.0 section 3.3 allows a larger work under GPL. The crate stays MPL; F-Droid builds it from source, as it already does for maglev-core. Add it to the third-party notices. |
| brave/adblock-resources | MPL-2.0 | Same as above. |
| uBO lists ([uAssets LICENSE](https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE)) and uBO scriptlets | GPL-3.0 | Same license as Maglev. Bundling and shipping them is fine with attribution and the source offer we already make. |
| EasyList, EasyPrivacy | GPL-3.0 or later, or CC BY-SA 3.0 or later ([EasyList licence](https://easylist.to/pages/licence.html)) | Take it under GPL-3.0. Credit "The EasyList authors (https://easylist.to/)". |
| StevenBlack hosts (today) | MIT | Kept as an optional list. |
| Any other list (AdGuard, Peter Lowe, regional) | varies | Check each before it goes into the default catalog. |

Nothing here costs money. Lists come from the projects' own free hosting (easylist.to, ublockorigin.github.io, GitHub raw with jsDelivr as the fallback Maglev already uses).

## How it fits together (option A)

### Network check

`shouldInterceptRequest` on a request thread:

1. Not http(s), or blocking is off for this page: let it through. The miner list stays on as today.
2. Build `Request(url, source = top page URL, type = guess, method)`. The type comes from `isForMainFrame` (`document`), the first `Accept` type (`text/css` is `stylesheet`, `image/*` is `image`, `text/html` is `subdocument`), then the path's extension, else `other`.
3. Call `filtersCheck` (JNI). The engine works out third party itself from the two domains. The current shortcut that skips the page's own host goes away: that is what lets first-party rules work.
4. Blocked with a redirect: answer with the redirect body (for example `noop.js`) and its MIME type. Blocked: an empty response, as now. A main-frame GET that hits a `$document` rule: a Maglev page that says why, with "Open anyway".
5. Not blocked: `noteNetwork` as today.

Service-worker requests go through the same check from a `ServiceWorkerClientCompat`, with the worker's origin as the source.

### Cosmetic filtering and scriptlets

The hard part is timing. Scriptlets must run before the page's own scripts, and `addDocumentStartJavaScript` takes a fixed script, not one per URL. Three ways to get the per-URL part in:

| Way | Runs before page scripts | Cost |
|---|---|---|
| A fixed start script that asks the app synchronously through `addJavascriptInterface` (`MaglevFilters.forUrl(location.href)`) and gets back the CSS, procedural JSON and scriptlet code | yes | The bridge object is visible to every frame's page script. It returns only public list data, but pages can detect Maglev. Cap the reply size and calls per frame. |
| Register a per-origin start script when a navigation starts (`shouldOverrideUrlLoading`) and remove it after | not always: the call is on the UI thread and races the new document | No bridge object. Misses redirects and iframes from other origins. |
| A start script that asks through `addWebMessageListener` and gets the answer back by message | no, the answer is asynchronous | Fine for CSS and generic hiding, too late for most scriptlets. |

Proposal: the first way for specific CSS and scriptlets, with the reply cached per origin in Kotlin (an LRU of about 64 entries) so each frame load costs one JNI call at most. The procedural filter runner and the generic hider (a `MutationObserver` that collects new class and id names and asks `filtersHiddenIds` for matching generic selectors, in batches) run in an isolated world through `addJavaScriptOnEvent` when `JS_INJECTION_IN_FRAME_AND_WORLD` is supported, so the page can't tamper with them, and talk back through a `WebMessageListener` in that world. Scriptlets have to stay in the page's world, because they patch the page's own objects. Where `DOCUMENT_START_SCRIPT` is missing (very old WebView), we fall back to today's `evaluateJavascript` in `onPageStarted` and accept that scriptlets come late.

This needs androidx.webkit 1.16 or later (we have 1.14.0). Whether a `addJavascriptInterface` object is reachable from an isolated world is not documented; it doesn't matter for this design, but it is an open question to check on a phone.

`$generichide` and `$elemhide` exceptions come back in the cosmetic resources and switch the generic hider off for that page.

### Where state lives

- **Rust**: one `ArcSwap<Engine>` (or a `RwLock` around it) in maglev-core. A swap replaces the pointer; checks in flight finish on the old engine.
- **Kotlin**: `FilterStore` replaces `BlocklistStore` for the browser, keeps the per-origin cosmetic cache, the per-site switch and the counters. `DomainSet` stays for the miner list and as the fallback described below.
- **JavaScript (React Native)**: settings screens and the signed sources file.

## Update pipeline

It reuses #267's shape: the daily WorkManager job (`ListsUpdateWorker`), conditional requests, the jsDelivr fallback, the "Updated" time written inside the file, and the rule that a bad update never replaces the good one. What changes is that an update now ends in a compile, and that the result is a binary file.

Upstream lists are not signed. EasyList and uBO publish over https only, and none of the seven lists downloaded for this page carries ABP's old `! Checksum` line. A Maglev-signed manifest of list hashes would need a Maglev server updating daily, which #267 set out to avoid. So the checks are about content:

1. **Transport**: https only, redirects stay on https, 10 MB cap per list (today's cap), conditional requests.
2. **Shape**: after `!#include` and `!#if`, the parser's count of rules must be at least a floor per list (for example 30,000 for EasyList) and the share of lines that fail to parse under 5%.
3. **Shrink**: as today, a list under half the size of the one in use from the same address is refused.
4. **Canaries**: the new engine must still block a short fixed set of known ad URLs (for example `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js` as a script from a third-party page) and must not block a fixed set of plain pages and scripts (`https://www.wikipedia.org/`, a first-party `app.js`). Zephium added the same guard after a list stopped blocking known ads ([Zephium 1.0.5](https://github.com/zephium-browser/Zephium/releases/tag/v1.0.5)).
5. **Load test**: the compiled file is written, read back and deserialized before it is used.

**Scriptlet and redirect resources are code** that runs in every page. They don't come from list hosts. They ship inside the APK, built in CI from a pinned uBO release plus brave/adblock-resources, and can be updated between releases only through the signed `sources.json` channel Maglev already has (`utils/lists/check.ts`: Ed25519 signature, serial only goes up), carrying a resources URL and its SHA-256. Lists can name only scriptlets that exist in that file, and `trusted-*` scriptlets need a permission we grant only to uBO's own lists, as uBO does.

On disk, in `filesDir/browser/filters/`:

```
lists/<id>.txt          raw list text, with "# updated-at:" inside (as today)
engine.bin              the engine in use
engine.prev.bin         the last engine that loaded and passed canaries
engine.new.bin          being written; deleted on start
meta.json               list ids, addresses, validators, engine format version
```

An app update can bring a newer adblock-rust whose binary format differs. `meta.json` holds the crate version; on a mismatch, or when `engine.bin` fails to load, Maglev compiles again from `lists/*.txt` in the background and blocks with the bundled fallback meanwhile.

**Bundled copy.** The APK carries the preprocessed text of the default lists (about 1.2 MB gzip for set A, 2.0 MB for set B; assets are compressed in the APK). It does not carry a compiled engine, because the format is tied to the crate version and the text compresses better. First launch compiles it in the background (well under a second); until then, the existing `DomainSet` of the bundled hosts list blocks, so a fresh install is never unprotected.

## Settings and screens

- **Browser › Blocking** (`browser-blocking.tsx`): "Block ads and trackers" stays the main switch. Under it, one row "Filter lists" with a count ("5 lists, updated 3 h ago").
- **Filter lists** (replaces `browser-blocklists.tsx`): a list picker with sections "Ads" (EasyList, uBO filters), "Privacy" (EasyPrivacy, uBO privacy), "Security" (uBO badware), "Fixes" (uBO unbreak and quick fixes, always on with uBO filters), "Regional" (off by default) and "Your lists" (custom https addresses, as today). Each row: name, rule count, updated time, a switch. "Update now" for all.
- **Per site** (`SiteSettingsSheet.tsx`): today's "allow ads on this site" becomes "Blocking on this site": on, off. Off stops network blocking, element hiding and scriptlets for that site, and reloads it. The blocked counter shows "12 blocked on this page".
- **Something broke**: a "Reload without blocking" item in the page menu, which turns it off for the site, so a broken checkout is one tap away.
- **Settings › Updates**: the ad list row becomes "Filter lists", with the same "Updated" line.
- Later: "Element hiding" and "Scriptlets" as advanced switches, a "My filters" text box.

Copy rules from `constants/copy.ts` apply: plain words, no "Shields", no brand names other than the lists' own.

## State machines

Both need a TLA+ model in `specs/filter-lists/` before code, following [state-machines.md](../state-machines.md). These sketches are for the owner to approve first.

### List lifecycle

```mermaid
stateDiagram-v2
  state "Engine in use (passed its checks), previous kept" as InUse
  state "Fetching changed lists" as Fetching
  state "Fetched, checking shape and size" as Fetched
  state "Compiling engine.new.bin" as Compiling
  state "Compiled, canaries and load test" as Testing
  state "Swapping: engine.bin to engine.prev.bin, new to engine.bin" as Swapping
  state "Fallback: bundled hosts list, compiling bundled lists" as Fallback
  [*] --> Fallback: first launch, or engine.bin missing or wrong format
  [*] --> InUse: engine.bin loads
  Fallback --> InUse: bundled lists compiled and tested
  InUse --> Fetching: daily job, Update now, list picker change
  Fetching --> InUse: every list unchanged (304), or network error
  Fetching --> Fetched: at least one list changed
  Fetched --> InUse: refused (too small, shrank by half, too many bad lines); old list text kept
  Fetched --> Compiling: passes
  Compiling --> InUse: compile fails or Android kills Maglev; engine.new.bin deleted at next start
  Compiling --> Testing: written and synced
  Testing --> InUse: canary fails; new list text rolled back to the copy the engine was built from
  Testing --> Swapping: passes
  Swapping --> InUse: both renames done, pointer swapped in Rust
  InUse --> InUse: engine.bin fails to load at start: engine.prev.bin renamed back
```

Rules to prove:

| Rule | In plain words |
|---|---|
| `AlwaysBlocking` | While blocking is on, some engine or the fallback set is in use. Never nothing. |
| `KeepLastGood` | The engine in use passed the shape, size, canary and load checks. A failed or killed update leaves it. |
| `TextMatchesEngine` | The list texts on disk are the ones the engine in use was built from, or the next compile will rebuild from them (so a format change can always recompile). |
| `TimeIsReal` | Each list's "Updated" time is when that text passed its checks. |
| `NoHalfSwap` | A request check never sees a half-written engine (the swap is one pointer store after a synced file). |

Designs to reject in the model: compiling straight over `engine.bin` (a kill leaves a broken file and no blocking until a recompile), swapping before the canaries (a list that stopped blocking ads goes live), keeping no previous engine (a file that won't load at start leaves only the fallback for a day).

### Per page

```mermaid
stateDiagram-v2
  state "Navigation starts" as Nav
  state "Site off: no checks, no scripts" as Off
  state "Document start: specific CSS and scriptlets in" as Start
  state "Loading: requests checked" as Loading
  state "Ready: generic hider and procedural runner watching" as Ready
  [*] --> Nav
  Nav --> Off: site is on the off list, or blocking is off
  Nav --> Start: blocking on; start script asks forUrl(url)
  Start --> Loading
  Loading --> Ready: DOMContentLoaded
  Ready --> Ready: new nodes: generic selectors asked in batches
  Loading --> Nav: redirect or new navigation
  Ready --> Nav: new navigation
  Off --> Nav: new navigation
  Ready --> Nav: user turns blocking off for the site (reload)
  Off --> Nav: user turns blocking on for the site (reload)
```

| Rule | In plain words |
|---|---|
| `OffMeansOff` | On a site that is off, no request is blocked for ads (miners still are) and no Maglev filter script runs. |
| `EngineConsistentPerPage` | One page's checks may span an engine swap, but never mix the per-site switch's old and new value: the switch only changes with a reload. |
| `CountIsHonest` | The page counter counts each blocked request once, and resets on navigation. |

## Phases

Each phase ships on its own, behind the main switch, and is tested on a phone before the next starts.

**Phase 1: network rules (the biggest win).** adblock-rust in maglev-core, JNI calls, `!#include` and `!#if` preprocessing, the update pipeline above with compile, canaries and rollback, request type guessing, first-party matching, `$redirect` resources (redirects only: they are small files and carry no scriptlets), service-worker requests, `$document` block page for GET navigations, the list picker. Default lists: EasyList, EasyPrivacy, uBO filters, uBO privacy, uBO badware, uBO unbreak, uBO quick fixes. StevenBlack becomes optional. TLA+ model for the list lifecycle first. Rough size: 3 to 4 weeks of work.

**Phase 2: element hiding.** The document-start script with the sync bridge for specific selectors, a stylesheet with `display:none!important`, the generic hider for class and id selectors with a `MutationObserver`, `$generichide` and `$elemhide`, and our own runner for procedural filters in an isolated world (written for Maglev under GPL-3.0; uBO's procedural runner is also GPL-3.0 and could be adapted). Bump androidx.webkit to 1.16+. Per-page model. Rough size: 2 to 3 weeks.

**Phase 3: scriptlets.** Resources built in CI from a pinned uBO release and brave/adblock-resources, shipped in the APK, updated through the signed sources file. Scriptlets injected at document start in the page's world, `trusted-*` only from uBO lists, a per-site off that covers them. A `WebSocket` wrapper scriptlet for `$websocket` rules. Main-frame `$removeparam` in `shouldOverrideUrlLoading`. Rough size: 2 to 3 weeks, then ongoing upkeep as uBO adds scriptlets.

## Risks

| Risk | What we do |
|---|---|
| Site breakage from first-party and cosmetic rules (the lists are tuned for uBO in desktop Chromium) | Ship uBO's unbreak and quick fixes. The per-site off switch and "Reload without blocking" are in phase 1, not later. Filters for `env_mobile` are applied. |
| A list update stops blocking, or blocks everything | Shape and shrink checks, canaries, previous engine kept. |
| A scriptlet bug or a malicious resource runs in every page | Resources never come from list hosts. They are in the APK or signed by Maglev's key. `trusted-*` gated. |
| Anti-adblock arms race (the owner's worry on #279) | That is the lists' maintainers' job; daily updates pick up their fixes. Maglev's part is to apply lists faithfully and update daily. |
| adblock-rust changes its API or binary format | Pin the version exactly like other crates in maglev-core. Recompile from list text on a format change. |
| Memory on 2 GB phones | About 10 MB for set B. Regional lists off by default. Compile only in the background job, where its 40 to 60 MB peak is short. |
| Request-thread latency | Checks are microseconds; cosmetic replies cached per origin. Measure on a slow phone in phase 1 before turning it on by default. |
| The sync JS bridge lets pages detect Maglev | It returns only public list data, with size and rate caps. Revisit if WebView gains per-URL start scripts. |
| uBO syntax adblock-rust lacks (`:remove()`, `:style()`, `:watch-attr`, `:matches-media`, HTML filters) | Those rules are dropped at parse; count them in the "bad lines" share, which should stay low. |
| F-Droid build | adblock-rust has only crates.io dependencies, built from source like the rest of maglev-core. The CI Node step for resources runs on tagged sources and its output is committed, so F-Droid needs no network. |

## Recommendation

Option A: Brave's adblock-rust 0.13.6 inside maglev-core, called over JNI, built without the `single-thread` feature.

It is the only option that gives network rules, element hiding and scriptlets from one engine that someone else keeps current, and its costs are measured and small: about 1.1 MB of APK per ABI, about 9.5 MB of memory for EasyList, EasyPrivacy and all of uBO's main lists, a 1 ms load from the compiled file and a few microseconds per request. It is MPL-2.0, which sits inside a GPL-3.0 app without trouble, and the lists it reads are GPL-3.0 already. Other WebView browsers ship the same design today.

Start with phase 1 only. It fixes most of what #279 asks for (first-party ad scripts and path rules) with the least new risk, and it reuses #267's update shape. Phase 2 and 3 follow after phone checks show phase 1 is fast and doesn't break sites.

Open questions for the owner:

1. Default lists: the seven above, or EasyList and EasyPrivacy only, with uBO's lists one tap away? (Set A costs 7 MB of memory, set B 9.5 MB.)
2. Bundle set B's text in the APK (+2.0 MB) or set A's (+1.2 MB), with the rest downloaded on first Wi-Fi?
3. Is a detectable `MaglevFilters` bridge object acceptable for phase 2 and 3, given the timing it buys?
4. Keep StevenBlack as an optional list, or drop it once EasyList and EasyPrivacy are in?
