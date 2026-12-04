# Design: a filter engine for full ad-block lists

Status: design agreed, screens approved, state charts waiting for approval (issue #279). No code yet. Phase 1 (network rules) ships alone as 1.4, after the 1.2 updater and the 1.3 beta channel. Element hiding and scriptlets follow in later 1.4.x releases.

Today Maglev's browser blocks whole domains. It reads one hosts-style list (StevenBlack, about 42,000 domains), keeps it as a `DomainSet` in Kotlin, and refuses a subresource in `shouldInterceptRequest` when its host, or a parent of it, is on the list. A small fixed CSS string hides a few common ad boxes. That misses most of what EasyList and uBlock Origin's lists do: path rules (`/ads/banner*.js`), first-party scripts, exceptions (`@@`), per-site element hiding, and scriptlets that defuse anti-adblock and pop-up scripts.

This page compares ways to support real filter lists, recommends one, and sets out the phases, the screens and the state machines for it.

## Decisions

| # | Decision |
|---|---|
| 1 | Engine: Brave's adblock-rust inside maglev-core (option A below). |
| 2 | Default lists: all seven on by default. EasyList, EasyPrivacy, and uBlock Origin's filters, privacy, badware, unbreak and quick fixes. |
| 3 | The APK carries the text of all seven lists (about +2.0 MB), so blocking works from the first launch, offline. |
| 4 | The document-start bridge (`addDocumentStartJavaScript` plus a JavaScript interface) is accepted for phase 2, although pages can detect it. |
| 5 | StevenBlack's hosts list stays, as an optional list that is off by default. It is not in the APK. |
| 6 | Phase 1 (network rules only) ships alone as 1.4. Element hiding and scriptlets come in later 1.4.x releases. |
| 7 | Whether to also ship a CI-compiled engine (about +3.4 MB before the network-only cut) is decided after the first-launch compile is measured on a phone. |
| 8 | The Filter lists screen shows "Updated" only. There is no "Checked" line. |
| 9 | Settings › Blocking and the Filter lists screen are approved as mocked (sections Ads, Privacy, Security, Fixes, Hosts; one plain line per list; "Updated"; "Update now"; "Applying changes"). |
| 10 | Per-site control lives in the browser's ⋮ menu. There is no shield in the address bar; the padlock stays and opens Site settings. |
| 11 | The blocked page for `$document` rules ships in phase 1. |
| 12 | First launch waits silently, with no note. The time-out and fallback below make sure the wait always ends. |
| 13 | The list of sites where blocking is off is called **Allowed sites** everywhere (it replaces "Sites allowed to show ads"). |
| 14 | Existing custom list addresses keep working after the update. |

## What is there today

`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

| Part | Where | What it does |
|---|---|---|
| Matcher | `KT/browser/Blocklist.kt` (`DomainSet`, `BlocklistParser`) | Hosts lines and bare `\|\|domain^` rules only. Every other rule is dropped. |
| Store | `KT/browser/BlocklistStore.kt` | Loads the downloaded list or the bundled `assets/blocklist.txt`, merges `assets/miners.txt`, swaps an immutable set atomically. Updates fetch over https, fall back to jsDelivr for GitHub raw files, refuse a list under 1,000 domains or under half the one in use, and write the list with its time inside in one atomic rename. |
| Daily job | `KT/lists/ListsUpdateWorker.kt` | WorkManager, once a day, unmetered network, with Maglev closed. Conditional requests (ETag, Last-Modified). |
| Request check | `KT/browser/MaglevBrowserView.kt` `shouldInterceptRequest` | Skips the main frame and any request to the page's own host, so first-party ads always load. Returned an empty 204 when blocked (now a network error, see "How a blocked load is answered"). |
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
- **Requests a service worker makes skip `WebViewClient`.** They go to `ServiceWorkerClientCompat.shouldInterceptRequest(request)`, set once per process through `ServiceWorkerControllerCompat` ([velog](https://velog.io/@kmkim2689/android-webview-shouldInterceptRequest), [tauri wry #1709](https://github.com/tauri-apps/wry/issues/1709)). That call gets no WebView and no page URL, only the request. So the per-site switch can't be applied exactly to worker requests: the best a check can do is judge them by the worker's own origin, which is right for a site's own worker and wrong for a worker an ad iframe registered on a site you turned off. Cromite blocks worker fetches the same way ("Block of service workers fetchs", [Cromite ADBLOCKING.md](https://github.com/uazo/cromite/blob/master/docs/ADBLOCKING.md)). Phase 1 did not check worker requests. Maglev now does: a `ServiceWorkerClient` is set once for the Default profile and once for each private profile, the first time a browser view uses it, and it runs the same check as a page's requests. The page is the `Referer` (or `Origin`) the worker sends. Blocking applies only when every open browser view has it on for that site, so Allowed sites, the main switch and a tab's "Reload without blocking" let a worker's requests through too. A worker that sends neither header is judged by the pages the open views show: blocking applies only if it is on for all of them. Worker blocks are not added to a tab's "N blocked" count, because a worker belongs to no single tab.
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
- The `single-thread` feature makes the engine not `Send` or `Sync`. WebView calls `shouldInterceptRequest` on several threads, so we build without it. `single-thread` is a default feature, so this means `default-features = false` plus `embedded-domain-resolver` and `full-regex-handling` named again, or domain parsing and regex matching change without a word. The `Cargo.toml` line is pinned in phase 1 with a compile-time `fn assert_sync<T: Sync>()` check on `Engine`. Measured: no difference in memory and under 5% in speed.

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

**To re-measure.** These numbers parse every rule type. Phase 1 parses network rules only (see Phases), which cuts compile time, peak memory and the engine file before anything else is measured. Every figure below, and every estimate built on it (APK size of a pre-built engine, memory, disk), is re-measured for the network-only parse, on a Mac and on a 2 GB phone, and recorded in the phase 1 PR.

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

Disk: list texts (6.8 MB) and the engine in use (8.1 MB), about 15 MB in `filesDir`. During an update, the staged texts and new engine add up to the same again for a moment.

Load: `Engine::deserialize(&mut self, &[u8])` takes a slice, so `engine.bin` is read into memory first. Whether the engine then copies from it is not documented, so budget twice the file size for the moment of load until it is measured. adblock-rust also says its serialized format is a cache only, with no promise across minor versions, which is why a different crate version always means a recompile from the texts.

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

1. Not http(s), or blocking is off for this page (the site is in Allowed sites, or this visit is exempt): let it through. The miner list stays on as today.
2. Build `Request(url, source = top page URL, type = guess, method)`. The type comes from `isForMainFrame` (`document`), then the first `Accept` type (`text/css` is `stylesheet`, `image/*` is `image`), then the path's extension, else `other`. `text/html` counts as `subdocument` only for a request that is not the main frame and whose `Sec-Fetch-Dest` header, when WebView passes it, says `iframe` or `frame`; otherwise it is `other`. Without that guard, a `fetch()` that asks for HTML would be hit by `$subdocument` rules, so a wrong guess could over-block, not only under-block.
3. Call `filtersCheck` (JNI). The engine works out third party itself from the two domains. The current shortcut that skips the page's own host goes away: that is what lets first-party rules work.
4. Blocked: the load fails as a network error (see "How a blocked load is answered" below). A `$redirect` or `$redirect-rule` match instead gets its resource (`noop.js` and the rest, from the scriptlet resources) as a 200 with the right type and `Access-Control-Allow-Origin`, so a cross-origin `fetch` or a `crossorigin` script gets the harmless body instead of a CORS error. Pages wait for these stubs, so they must load.
5. A main-frame GET that hits a `$document` rule (a scam site on uBO badware, or a tracking redirect on EasyPrivacy): Maglev shows its blocked page instead, for link taps and typed addresses only. It says what was stopped (the address), why (the list, in one plain sentence) and gives two ways out: **Go back** (the one lime button) and **Open anyway**, which opens this address once and blocks it again next time. A POST navigation is let through, because answering it from `shouldInterceptRequest` drops the body.
6. Not blocked: `noteNetwork` as today.

Service-worker requests go through the same check (see "What a WebView can't do" for how their site is found).

#### How a blocked load is answered

| Request | Answer | What the page sees |
|---|---|---|
| Script, XHR or `fetch()`, image, font, anything else that is not a frame | `WebResourceResponse(null, null, FailingStream())`: a stream whose `available()` throws | WebView ends the load as `net::ERR_FAILED` before any headers. `fetch()` rejects with "Failed to fetch", XHR fires `onerror`, scripts and images fire `onerror`. This is what a desktop blocker does, and what blocker test pages (they probe hosts with `fetch(url, {mode: 'no-cors'})`) count as blocked. |
| A `$redirect` match | The stub, 200, its own MIME type | Loads normally. |
| A frame (`Sec-Fetch-Dest: iframe`/`frame`, or an `Accept` led by `text/html`) | Empty 204 | The frame stays blank. A failed frame would show WebView's "Webpage not available" page inside the site. |
| The main frame | A blank page with Maglev's blocked page over it | Unchanged. |

Until this change every block was an empty 204. That is a success: `fetch()` resolved and a script's `onload` fired, so blocker test pages scored Maglev low while it was blocking. A response with no stream (`WebResourceResponse(null, null, null)`, what DuckDuckGo and ABP's WebView use) becomes a synthetic 404: scripts and images fail, but `fetch()` still resolves. The throwing stream is not documented API, but it has been in Chromium's `InputStreamUtil` for years. If a WebView version ever handles it badly, `BLOCK_AS_NETWORK_ERROR` in `MaglevBrowserView.kt` switches back to the 404. Each such load logs one line from WebView: "Got exception when calling available()". Blocked sub-resources reach `onReceivedError`; it returns early for anything but the main frame, so they never count as a failed page. Throwing from `shouldInterceptRequest` itself would crash the app, so the failure is always in the stream.

### Cosmetic filtering and scriptlets (phases 2 and 3)

The hard part is timing. Scriptlets must run before the page's own scripts, and `addDocumentStartJavaScript` takes a fixed script, not one per URL. Three ways to get the per-URL part in:

| Way | Runs before page scripts | Cost |
|---|---|---|
| A fixed start script that asks the app synchronously through `addJavascriptInterface` (`MaglevFilters.forUrl(location.href)`) and gets back the CSS, procedural JSON and scriptlet code | yes | The bridge object is visible to every frame's page script. It returns only public list data, but pages can detect Maglev. Cap the reply size and calls per frame. |
| Register a per-origin start script when a navigation starts (`shouldOverrideUrlLoading`) and remove it after | not always: the call is on the UI thread and races the new document | No bridge object. Misses redirects and iframes from other origins. |
| A start script that asks through `addWebMessageListener` and gets the answer back by message | no, the answer is asynchronous | Fine for CSS and generic hiding, too late for most scriptlets. |

Decided: the first way for specific CSS and scriptlets, with the reply cached per origin in Kotlin (an LRU of about 64 entries) so each frame load costs one JNI call at most. The procedural filter runner and the generic hider (a `MutationObserver` that collects new class and id names and asks `filtersHiddenIds` for matching generic selectors, in batches) run in an isolated world through `addJavaScriptOnEvent` when `JS_INJECTION_IN_FRAME_AND_WORLD` is supported, so the page can't tamper with them, and talk back through a `WebMessageListener` in that world. Scriptlets have to stay in the page's world, because they patch the page's own objects. Where `DOCUMENT_START_SCRIPT` is missing (very old WebView), we fall back to today's `evaluateJavascript` in `onPageStarted` and accept that scriptlets come late.

This needs androidx.webkit 1.16 or later (we have 1.14.0). The bump lands with phase 2, not phase 1, so a WebView library regression can't hold up the network rules.

Before the phase 2 page model is approved, a spike on a phone answers what the docs don't:
- whether the `addJavascriptInterface` object exists when the start script runs, in every frame;
- whether `about:blank`, `srcdoc` and `data:` frames match `allowedOriginRules`, and what `location.href` gives `forUrl` in an opaque-origin frame;
- whether a JavaScript interface object is reachable from an isolated world.

Known and accepted: `forUrl` is the bridge's one method, and any frame can call it with any URL, so a page can read the public list data for other sites. It never returns anything else.

`$generichide` and `$elemhide` exceptions come back in the cosmetic resources and switch the generic hider off for that page.

### Where state lives

- **Rust**: one `ArcSwap<Engine>` in maglev-core. A swap replaces the pointer; checks in flight finish on the old engine.
- **Kotlin**: `FilterStore` replaces `BlocklistStore` for the browser. It owns the epoch, the swap lock, the compile budget, the tries count, the per-site switch, the per-visit exemption, the counters and (phase 2) the per-origin cosmetic cache. `DomainSet` stays for the miner list only.
- **JavaScript (React Native)**: settings screens and the signed sources file.

### Jobs, the epoch and the swap lock

A compile is a blocking JNI call that can't be cancelled half way. So "give up a job" never means stopping it; it means making sure it can't land.

- `FilterStore` holds one epoch counter. Every job (the daily update, Update now, a rebuild after a switch, the compile at start) reads the epoch when it starts and carries it.
- A switch, a page time-out, or a failure that reverts the switches adds one to the epoch. Every running job is now stale.
- At the end of a job, the rename of `current` and the `ArcSwap::store` happen together under one lock, and only when the job's epoch still equals the current one. A stale job deletes its staging and engine file and ends. That closes the race where a daily update compiled before you switched a list off finishes after the rebuild for the switch and puts the list back.
- Quick taps on the Filter lists screen are coalesced: `FilterStore.setEnabled` waits 500 ms after the last tap and starts one rebuild.

### When a compile fails

Every compile can fail: a text the parser rejects, a set of lists too big for the phone's time or memory budget, or the process killed while compiling. None of these may leave pages waiting for ever, and none may load a page without blocking.

| When | What happens | What you see |
|---|---|---|
| An update's compile fails or a canary fails | The staged texts and new engine are deleted. The engine and texts in use stay. | Nothing changes. After Update now: "Didn't use the new version of EasyList, kept the copy on your phone." |
| A rebuild after a switch fails | The switches go back to the lists the engine in use was built from. That engine stays. | "Couldn't apply that change" with the list named, and the switch moves back. |
| A page has waited one compile budget (about 10 s, set from the phase 1 phone measurement) with an engine in use | The change being applied is given up (epoch +1, switches back) and the page opens on the engine in use. | The same "Couldn't apply that change". |
| The compile at start fails (stored texts don't build on this app version, or are too big) | Maglev goes back to the texts in the APK and compiles those. The daily job fetches newer ones. | Nothing; first launch and start wait silently. |
| A page has waited one budget at start | Maglev drops to the APK's texts at once. If those are what is already compiling and the page waits a second budget, it shows "Blocking couldn't start" with Try again and Go back. | Silence for the first budget, then the plain page. Never a page without blocking. |
| The process dies during the compile at start, again and again | `filesDir/browser/filters/tries` is written before each compile at start and cleared when an engine goes live. After two starts that never finished, the APK's texts are used. | Nothing. |
| The daily update's compile keeps getting the process killed | After two killed updates in a row, the daily job stops until the app is updated or you tap Update now. On a phone where `ActivityManager.isLowRamDevice()` is true, the daily compile also waits until Maglev has been running for a while, so it doesn't start in a process the low-memory killer is about to take. | Nothing. |

The texts in the APK are the floor: CI compiles them with the same adblock-rust and runs the canaries, and the phase 1 measurement must show they fit the budget on a 2 GB phone. If they don't, low-RAM phones get a smaller default set (EasyList, EasyPrivacy, uBO filters) and the floor is that set.

## Update pipeline

It reuses #267's shape: the daily WorkManager job (`ListsUpdateWorker`), conditional requests, the jsDelivr fallback, the "Updated" time written inside the file, and the rule that a bad update never replaces the good one. What changes is that an update now ends in a compile, and that the result is a binary file.

Upstream lists are not signed. EasyList and uBO publish over https only, and none of the seven lists downloaded for this page carries ABP's old `! Checksum` line. A Maglev-signed manifest of list hashes would need a Maglev server updating daily, which #267 set out to avoid. So the checks are about content:

1. **Transport**: https only, redirects stay on https, 10 MB cap per list (today's cap), conditional requests.
2. **Shape**: after `!#include` and `!#if`, the parser's count of rules must be at least a floor per list (for example 30,000 for EasyList) and the share of lines that fail to parse under 5%.
3. **Shrink**: as today, a list under half the size of the one in use from the same address is refused.
4. **Change cap**: a list whose new text adds or removes more than 5% of its rules in one update, plus 1% for every day since the copy in use was updated, is held back, and the old one is kept. The copy that came with the APK is exempt: it is as old as the build, so its first update is whatever the list became since. A held change is not an error and shows nothing. A sample of the diff (the first 50 added and removed rules) goes into the debug log, so a report can show what changed. The same change is accepted once it has been served by the list's own host for three days in a row; real list rewrites are rare and stay, while a hijacked list is usually put right faster than that.
5. **Canaries**: the new engine must still block a short fixed set of known ad URLs (for example `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js` as a script from a third-party page) and must not block a fixed set of plain pages and scripts (`https://www.wikipedia.org/`, a first-party `app.js`). Zephium added the same guard after a list stopped blocking known ads ([Zephium 1.0.5](https://github.com/zephium-browser/Zephium/releases/tag/v1.0.5)).
6. **Load test**: the compiled file is written, read back and deserialized before it is used.

**The fallback is pinned.** jsDelivr serves any GitHub repository, so a copy from it is only taken at a fixed commit at least 24 hours old: Maglev asks GitHub's commits API for the newest commit of that file older than a day (`GET /repos/{owner}/{repo}/commits?path=…&until=…&per_page=1`, 60 unauthenticated requests an hour, which seven lists a day stay far under) and fetches `cdn.jsdelivr.net/gh/{owner}/{repo}@{sha}/{path}`. If that lookup fails too, the update waits for the next day. A copy from the fallback is never accepted over the change cap.

What these checks don't catch: one targeted rule, such as an exception that lets one tracker through, or a `$document` rule against one site. That is the same trust every uBO user puts in the lists' hosts. In phase 1 the worst such a rule can do is unblock something, or show the blocked page with Open anyway.

**Scriptlet and redirect resources are code** that runs in every page (phase 3). They don't come from list hosts. They ship inside the APK, built in CI from a pinned uBO release plus brave/adblock-resources, and can be updated between releases only through the signed `sources.json` channel Maglev already has (`utils/lists/check.ts`: Ed25519 signature, serial only goes up), carrying a resources URL and its SHA-256. Lists can name only scriptlets that exist in that file. Privileged scriptlets (the ones uBO marks `requiresTrust`, which can rewrite page text or set cookies) get their own permission bit when the resources are built. The uBO lists that may use that bit are fetched at run time from uBO's hosts over HTTPS and are not pinned, so the bit alone doesn't stop a compromised list; the build therefore converts only a reviewed allowlist of privileged scriptlets with a small blast radius (`TRUSTED_ALLOWED` in the build script: cookies, storage items, JSON constants, clicks, `trusted-prevent-dom-bypass`), and the rest are not in the APK. The set is read from uBO's source, not guessed from the `trusted-` prefix: some privileged ones have no prefix (`prevent-clipboard-write`, the `rpnt` alias), and one with the prefix is not privileged (`trusted-prevent-xhr`). **The permission is bound to the list id, never to a host.** Maglev sets it at parse time for the uBO lists in its own built-in catalog, whose ids it assigns; it is never read from a URL, because the jsDelivr fallback serves any GitHub repository and a custom list or a fork there looks the same by host. EasyList, EasyPrivacy, StevenBlack and every address you add compile with permission 0. A test list with a custom id that calls `trusted-set-cookie` must get nothing.

On disk, in `filesDir/browser/filters/`:

```
gen-<n>/lists/<id>.txt  one generation: the list texts, with "# updated-at:" inside (as today)
gen-<n>/engine.bin      and the engine compiled from exactly those texts, with a checksum and the crate version
current                 names the generation in use; replaced with one atomic rename, under the swap lock
tries                   compiles started at start since the last engine went live
staging-<epoch>/        a job's checked texts and engine.new.bin; deleted at every start and when the job is stale
```

An update builds the next generation in its staging folder, and the rename of `current` promotes texts and engine together. Android can close Maglev at any step: the old generation is whole until the rename, and the new one after it. The previous generation is deleted once the new one has loaded.

There is no `engine.prev.bin`. The texts are the backup: when `engine.bin` is missing, fails its checksum, or has another crate's format (after an app update), Maglev compiles the stored texts again, and pages wait for it. If the stored texts no longer compile on the new crate, Maglev goes back to the texts in the APK, and the daily job fetches newer ones.

**Bundled copy.** The APK carries the preprocessed text of all seven default lists (2.0 MB gzip; assets are compressed in the APK). CI compiles them with the same adblock-rust as the APK and runs the canaries on the result, so they always build. The APK does not carry a compiled engine for now: its format is tied to the crate version, and the text compresses better. First launch compiles the texts before the first page loads, silently; that should take well under a second on a phone, and phase 1 measures it. If it doesn't, decision 7 is taken with the numbers. The first page waits for it, so a fresh install, even offline, never browses unblocked. Today's code does not hold that: `BlocklistStore.matcher()` waits 3 seconds, then lets requests through with an empty set.

**"Updated".** A list's "Updated" line moves only when an engine built from a new text passes its canaries and is swapped in. A 304, a refused download or a failed compile leaves it. There is no "Checked" line (decision 8). So that Update now never looks dead, it ends with a short result line on the Filter lists screen that is not stored and is not a time:

| Result | Line |
|---|---|
| Every list answered 304 | "Up to date" |
| At least one list went live | the new "Updated" times are the answer; no extra line |
| A host didn't answer | "Couldn't update 2 lists" banner with the host and "Blocking still uses the copies on your phone", and Try again (as mocked) |
| A list was refused (checks, change cap, canaries) | "Didn't use the new version of EasyList. Blocking still uses the copy on your phone." |

## Settings and screens

The screens are approved as mocked. In plain words:

- **Browser › Blocking** (`browser-blocking.tsx`): "Ad blocking" stays the main switch. Under it, "Filter lists" with a one-line summary ("7 lists on, updated 3 h ago") and "Allowed sites" with a count. The hint under them says per-site blocking is in the page's ⋮ menu. With the main switch off, the rows below dim and say why. No blocked-today counter in phase 1; the count is per page.
- **Filter lists** (replaces `browser-blocklists.tsx`): sections Ads (EasyList, uBlock Origin filters), Privacy (EasyPrivacy, uBlock Origin privacy), Security (uBlock Origin badware), Fixes (uBlock Origin unbreak, quick fixes) and Hosts (StevenBlack, off, "Not on your phone until you turn it on"). Each row: name, one plain line on what it blocks, "Updated", a switch. "Update now" at the bottom, and the result line above. A switch rebuilds the engine from the texts on the phone at once, with no download; while it runs, the top line says "Applying changes. A page you open now waits until it's done." Switching on StevenBlack downloads it first and shows "Downloading" on its row; pages keep the current engine until it is in. A failed first download turns its switch back off and says so on the row. Custom addresses you added before 1.4 appear under Hosts with the same row and a Remove action.
- **Allowed sites** (replaces `browser-ad-sites.tsx`, "Sites allowed to show ads"): the sites where "Blocking on this site" is off. Remove puts blocking back for that site.
- **Page ⋮ menu** (`app/browser.tsx`): "Reload without blocking" with "For when this page looks broken." It reloads the page with blocking off **for this visit only**: the exemption is kept for the tab while it stays on the site, and ends when the tab goes to another site. A note at the bottom of the page says "Blocking is off for this visit" with "Turn it back on". While a visit is exempt, the same menu item reads "Reload with blocking". The menu's Site settings row shows "Blocking on · 12 blocked here".
- **Site settings** (`SiteSettingsSheet.tsx`, opened from the padlock or the ⋮ menu): "Blocking on this site", on or off, saved. Off adds the site to Allowed sites, stops network blocking (and later element hiding and scriptlets) for that site, and reloads it. Its line reads "12 blocked on this page", or "Off. Ads and trackers load here."
- **Blocked page**: see the network check, step 5.
- **First launch**: no note. The first page waits silently for the first engine (see "When a compile fails" for how the wait ends).
- **Settings › Updates**: the ad list row becomes "Filter lists", with the same "Updated" line.
- Later: "Element hiding" and "Scriptlets" as advanced switches, a "My filters" text box, regional lists.

Every new row (Filter lists, each list switch, Update now, Allowed sites, Blocking on this site) gets an entry in `utils/settingsIndex.ts`, as AGENTS rule 7 requires. Copy rules from `constants/copy.ts` apply: plain words, no "Shields", no brand names other than the lists' own.

## Moving existing settings

1.4 changes what three saved settings mean. Each one is moved once, at the first start of 1.4, by a migration in `utils/prefs/browser.ts`, and checked on a phone (see phase 1 phone checks).

| Today | After 1.4 |
|---|---|
| `allowAdsHosts` ("Sites allowed to show ads") | Every host becomes a site with "Blocking on this site" off, in Allowed sites. Nothing you fixed breaks again. |
| `blocklistUrls` equal to the default (StevenBlack only, never touched) | Dropped. You get the seven lists, and StevenBlack is off, as on a fresh install: it was the default, not your choice. |
| `blocklistUrls` you changed (added addresses, or removed StevenBlack) | Every address stays, as a list under Hosts that is on, StevenBlack included if it was there. They are parsed as hosts files (adblock-rust's hosts format), not ABP, so `0.0.0.0 example.com` lines keep working. They never get the scriptlet permission. |
| `sources.json` `blocklistUrls` (the signed default) | Read by 1.3 and older only. 1.4 ignores it, so an old signed file can't put StevenBlack back as the default. |

## State machines

The TLA+ models are in [`specs/filter-lists/`](../../specs/filter-lists/), following [state-machines.md](../state-machines.md): what each rule means, the designs tried and rejected, and phone checks. `node scripts/check-models.js specs/filter-lists` runs them. These three charts are for the owner to approve before code.

### 1. A list's life: bundled, updating, in use

```mermaid
stateDiagram-v2
  state "In the APK (bundled text, version of the build)" as Bundled
  state "In use - text and engine in the current generation" as InUse
  state "Fetching (conditional request, https only)" as Fetching
  state "Staged - passed transport, shape, shrink and change-cap checks" as Staged
  state "Compiled into engine.new.bin, beside the one in use" as Compiled
  state "Verified - read back, loads, canaries pass" as Verified
  [*] --> Bundled: install or app update
  Bundled --> InUse: first launch compiles it (pages wait silently)
  InUse --> Fetching: daily job (Maglev open or closed), or Update now
  Fetching --> InUse: 304 - nothing changes, Update now says Up to date
  Fetching --> InUse: host didn't answer - old text kept, Couldn't update
  Fetching --> InUse: refused (cut short, HTML, too small, under half, over the change cap) - old text kept
  Fetching --> Staged: passes
  Staged --> InUse: compile fails or runs over budget - staging deleted
  Staged --> Compiled: compiled with the other lists
  Compiled --> InUse: a canary fails - rolled back, staging deleted
  Compiled --> Verified: passes
  Verified --> InUse: epoch still current - one rename promotes texts and engine, Updated moves
  Verified --> InUse: you switched a list meanwhile - stale epoch, deleted, tried again later
  Staged --> InUse: Android closes Maglev - staging deleted at next start
  InUse --> Bundled: stored texts don't compile after an app update - back to the APK's
```

### 2. The engine: at start and when lists change

```mermaid
stateDiagram-v2
  state "No engine (pages wait silently)" as None
  state "Loading engine.bin (about 1 ms)" as Loading
  state "Compiling the stored texts" as Rebuild
  state "Compiling the APK's texts" as Floor
  state "In use" as InUse
  state "Rebuilding for a switch (next page waits)" as Switch
  [*] --> None: Maglev starts
  None --> Loading: current generation found
  None --> Rebuild: no usable engine.bin - tries + 1
  None --> Floor: two starts in a row never finished compiling
  Loading --> InUse: checksum, crate version and lists match
  Loading --> Rebuild: missing, damaged, other format, or other lists
  Rebuild --> InUse: compiled, canaries pass, swapped - tries cleared
  Rebuild --> Floor: compile fails, or a page waited one budget
  Floor --> InUse: compiled and swapped (CI proves these build)
  Floor --> Floor: a page waited a second budget - it shows Blocking couldn't start
  InUse --> Switch: you switch a list (500 ms after the last tap) - epoch + 1
  Switch --> Switch: another switch - epoch + 1, start again
  Switch --> InUse: compiled and swapped under the lock
  Switch --> InUse: compile fails, or a page waited one budget - switches go back, Couldn't apply that change
  InUse --> InUse: an update is swapped in (pages don't wait)
  InUse --> [*]: Android closes Maglev
```

Pages read the engine through one `ArcSwap` in Rust, so a check in flight finishes on the engine it started with, and the next one sees the new engine whole. A switch made while the first engine is still compiling doesn't restart it: that engine goes live, and the rebuild for the switch follows.

### 3. One page: network, element hiding, scriptlets

```mermaid
stateDiagram-v2
  state "Navigation - main-frame request waits (at most one budget) for an engine built from the lists on now" as Nav
  state "Blocking off - site in Allowed sites, or this visit exempt; miners still blocked, no Maglev script" as Off
  state "Blocked page - Go back, or Open anyway (this once)" as Stopped
  state "Document start, each frame - start script asks MaglevFilters.forUrl, adds CSS and scriptlets, returns" as Start
  state "Page scripts run, every request checked by the engine" as Running
  state "Loaded - generic hider and procedural runner watch new nodes" as Watching
  [*] --> Nav
  Nav --> Off: blocking off, or off for this site or this visit
  Nav --> Stopped: a $document rule matches a GET link tap or typed address
  Stopped --> Nav: Open anyway, or Go back
  Nav --> Start: blocking on
  Start --> Running: start script returns (WebView waited for it)
  Running --> Start: a new iframe is created
  Running --> Watching: DOMContentLoaded
  Watching --> Watching: new nodes - generic selectors asked in batches
  Running --> Nav: redirect or new navigation
  Watching --> Nav: new navigation (another site ends a visit exemption)
  Off --> Nav: new navigation
  Watching --> Nav: Reload without blocking, or Blocking on this site (reload)
  Off --> Nav: Turn it back on, or Blocking on this site (reload)
```

The bridge answers with the switch of the page the WebView shows, not of the frame's own address, so an ad iframe on a site you switched off gets nothing. Phase 1 has the Nav, Off, Blocked page and Running states (network only). Phase 2 adds Start with CSS and Watching. Phase 3 adds scriptlets to Start.

### Rules the models prove

| Rule | In plain words |
|---|---|
| `NeverEmpty` | A page never loads without an engine. From the first launch on there is always one, built from the lists in the APK if nothing newer is there. |
| `NoHalfEngine` | Pages never read an engine that is still being built. |
| `KeepLastGood` | A refused, corrupt or cut-short download never replaces a stored list, and the engine in use passed the canaries. |
| `UpdatedOnSwap` | A list's "Updated" line moves only when a verified engine built from its new text is swapped in. |
| `EngineMatchesTexts` | With nothing running, the engine in use is built from the texts on the phone. |
| `SwitchesHold` | With nothing running, the engine in use holds exactly the lists the switches show. A job given up for a switch can't swap its engine in later. |
| `ListOffNextPage` | A page that starts after a list is switched off never uses that list. |
| `PagesOpen` | A page never waits for ever: it opens, or shows "Blocking couldn't start". Checked as a liveness property, with fairness only on what Maglev does by itself. |
| `EngineComes` | Maglev always gets back to an engine in use, even when a compile keeps taking the process down at start. |
| `ScriptletsFirst` | In every frame of a page with blocking on, Maglev's CSS and scriptlets are in before the page's own scripts start. |
| `OffMeansOff` | On a page with blocking off, no ad request is blocked and no Maglev CSS or scriptlet goes into any frame. |
| `PageFollowsSwitch` | The page on screen runs with what the site switch and this visit's exemption say. |
| `OneVisitOnly` | "Reload without blocking" never changes the site switch and never follows the tab to another site. |

Rejected designs, each kept as a `.cfg` that must fail: today's 3-second wait (`Today`), no lists in the APK (`DownloadFirst`), writing a download over the stored list before checking it (`SaveThenCheck`), no canaries (`NoCanary`), "Updated" at download time (`TimeAtDownload`), rules loaded into the live engine (`BuildInPlace`), texts promoted before their engine (`TextsFirst`), a switch that waits for a restart (`NeedsRestart`) or doesn't hold the next page (`NoWaitForRebuild`), this page's first draft with no time-out and a failed rebuild retried with the same lists (`NoTimeOut`), no count of tries at start (`NoTries`), no epoch on jobs (`NoEpoch`), today's late main-frame-only CSS (`OnPageStarted`), an asynchronous bridge (`AsyncReply`), frames judged by their own address (`FrameOrigin`), a site switch without a reload (`NoReload`), and "Reload without blocking" that turns the site switch off (`SiteOffOnReload`).

### The earlier draft (#300)

PR #300 modelled the same feature in `specs/adblock-lists/`. Kept from it: one generation of texts and engine promoted by one rename, the scriptlet permission rule (uBO's `requiresTrust` set, only for uBO's own lists, now bound to their ids), list switches that apply without a restart, and "Updated" set at the swap. Changed: #300 shipped an engine compiled by CI and let pages wait up to 8 s for it; here the APK ships the texts (smaller, and not tied to the crate's format) and pages wait for the phone's compile, at most one budget, with the APK's texts as the floor. Its notes on update sources (uBO's CDN order, patches, `! Expires:`, refusing an older copy from a lagging mirror) still apply to phase 1 and are not repeated here.

## Phases

Each phase lands on `dev` behind the main switch, goes out on the beta channel, and passes its phone checks before the next one starts.

**Phase 1: network rules (1.4).** In this order, so the riskiest number is known first:
1. Measure: adblock-rust in maglev-core, compiled for network rules only, on a 2 GB phone. Compile time, peak RSS, `engine.bin` size and load RSS, cold. These numbers set the compile budget, the low-RAM default set and decision 7.
2. The engine behind the main switch on the beta channel: `handbook/engine-boundary.md` updated first with `filtersLoad`, `filtersCheck`, `filtersCompile` and their error codes; adblock-rust 0.13.6 without `single-thread` (the `Cargo.toml` line above); the seven lists preprocessed (`!#include`, `!#if` for Android Chromium) and bundled; CI compiles them and runs the canaries on every build, and the `.so` still passes the size and 16 KB page checks.
3. Switches and updates: the Filter lists screen, the update pipeline (staging, checks, change cap, compile, canaries, epoch, generation swap, "Updated"), the failure handling above, the migration.
4. Per site: Allowed sites, "Blocking on this site", "Reload without blocking" for one visit, the blocked page.

What phase 1 parses and does:
- Network rules only: the parse keeps network filters and drops cosmetic and scriptlet rules (`ParseOptions` rule types; the exact name in 0.13.6 is checked against the crate's source when the code is written). Stored texts stay whole, so 1.4.x recompiles them with cosmetics on, as it does on any format change.
- Exceptions, `$important`, `$badfilter`, request types, party, first-party matching (the shortcut that skips the page's own host goes).
- `$redirect` and `$redirect-rule` as plain blocks.
- `$document` rules for GET navigations, with the blocked page.
- Pages wait for the first engine. The ad `DomainSet` goes; the miner list stays.

Cut from phase 1, with the reason:

| Cut | Why | When |
|---|---|---|
| Cosmetic and scriptlet parsing | Phase 1 can't use them; parsing them costs compile time, memory and engine size on every phone. | 1.4.x (phase 2 and 3) |
| `$redirect` resources | They are the scriptlet resources build (CI Node step, uBO files). | Phase 3 |
| Service-worker requests | The worker client has no page, so the per-site switch can't be exact (see "What a WebView can't do"). Today's code doesn't check them either. | Later, with that limit written in Settings |
| androidx.webkit 1.16 | Only phase 2 needs it; a WebView library regression must not hold up network rules. | Phase 2 |
| Regional lists and adding new kinds of lists ("Your lists") | Not in the approved screens. Existing custom addresses keep working (see "Moving existing settings"), and today's "Add list address" stays as it is. | Later |
| A per-day blocked counter | The count is per page. | Later |

Kept in phase 1 though the review listed it as a possible cut: the `$document` blocked page (decision 11), and StevenBlack as an optional list (approved in the screens).

Rough size: 3 to 4 weeks.

**Phase 2: element hiding (1.4.x).**
- The opaque-frame and bridge spike above, on a phone, before the page model is approved.
- androidx.webkit 1.14 to 1.16 or later.
- The document-start script and the `MaglevFilters` bridge for specific CSS, with a per-origin reply cache (about 64 entries), size and rate caps.
- A stylesheet with `display:none!important`, `$generichide` and `$elemhide`.
- The generic hider (class and id selectors through a `MutationObserver`) and our procedural filter runner, in an isolated world where `JS_INJECTION_IN_FRAME_AND_WORLD` exists.
- Fallback to `evaluateJavascript` in `onPageStarted` on WebViews without `DOCUMENT_START_SCRIPT`.
- Rough size: 2 to 3 weeks.

Phase 2 as built (`CosmeticBridge.kt`, `CosmeticScripts.kt`, `nativeFiltersCosmetic`, `nativeFiltersHiddenIds`; see [engine-boundary.md](../engine-boundary.md)), and where it differs from the plan above:
- androidx.webkit goes to 1.18.0, the newest stable (the plan said 1.16 or later).
- The specific CSS is a constructed stylesheet (`adoptedStyleSheets`), with a `<style>` element as the fallback. It needs no `documentElement` at document start and the page's Content-Security-Policy doesn't hold it back.
- adblock-rust 0.13.6 supports the `:remove()`, `:style()`, `:remove-attr()` and `:remove-class()` actions and the procedural operators `:has-text`, `:matches-attr`, `:matches-css` (with `-before` and `-after`), `:matches-path`, `:min-text-length`, `:upward` and `:xpath`; the runner implements all of them. The risks table lists `:remove()` and `:style()` as unsupported; that was wrong for this version.
- It does not parse `$elemhide` or `$specifichide`: only `$generichide` exists in its network options. Those rules are bad lines and do nothing, so the plan's "`$generichide` and `$elemhide`" is `$generichide` only.
- The engine file's header is `MGLVFLT2`: a file from phase 1 holds no cosmetic rules, is refused, and the engine is compiled again from the stored texts.
- The old fixed ad-box stylesheet in `PageScan` is gone; the lists replace it.

**Phase 3: scriptlets (1.4.x).**
- Resources built in CI from a pinned uBO release and brave/adblock-resources, shipped in the APK, updated only through the signed sources file.
- Scriptlets through the same start script, in the page's world. Privileged ones only for the uBO lists in Maglev's built-in catalog, by list id.
- `$redirect` served with its resource body and `Access-Control-Allow-Origin`.
- A `WebSocket` wrapper scriptlet for `$websocket` rules. Main-frame `$removeparam` in `shouldOverrideUrlLoading`.
- Rough size: 2 to 3 weeks, then upkeep as uBO adds scriptlets.

Phase 3 as built (see [engine-boundary.md](../engine-boundary.md)), and what is not done:
- Resources: `scripts/build-filter-resources.js` builds `filter-resources.json` in CI from uBO 1.77.4's redirect resources (read as text, never run), uBO 1.77.4's scriptlets (below) and brave/adblock-resources `dist/resources.json`, both pinned to a commit in `scripts/filter-resources.lock.json`. Rust keeps them (`nativeFiltersResources`) and gives them to every engine compiled or loaded.
- uBO's own scriptlets (`set-constant`, `abort-on-property-read`, `json-prune` and the rest): the build fetches uBO's scriptlet module graph (`src/js/resources/scriptlets.js` and the 34 files it imports) at the pinned commit, checks each file against its SHA-256 in the lock, and imports it in a child Node that may only read that folder (`--permission`). Each registered scriptlet becomes a resource holding its function's source, the way Brave builds them: `name.js` as a `template` (callable from `+js(...)`, never a redirect body), `name.fn` helpers as `fn/javascript` dependencies, `requiresTrust` as permission bit 1. adblock-rust calls each one as `fn("arg", ...)` with JSON-quoted arguments, after its helpers, each call in its own try/catch; Rust wraps the whole in one function that declares the `scriptletGlobals` object uBO's scriptlets read. uBO 1.77.4 registers 99 scriptlets and 54 helpers, 34 of them privileged. The build keeps the 7 privileged ones on the reviewed allowlist and leaves out the other 27 (`trusted-create-html`, `trusted-replace-*`, the `*-edit-*` and `trusted-prune-*` families, `trusted-set-attr`, `prevent-clipboard-write` and the rest) and the 4 helpers only they need: 72 scriptlets and 50 helpers ship. A `+js(...)` rule that names a dropped one injects nothing. The 19 kept ones uBO runs in its extension's isolated world (`remove-class`, `set-cookie`, `set-local-storage-item`, `trusted-click-element`, ...) touch only the DOM, cookies and storage, so they run in the page's world, as in Brave. The redirect index, every redirect file and Brave's file are pinned by SHA-256 in the lock too; a missing redirect file fails the build unless the pinned commit answers 404 for it and the lock doesn't name it.
- Scriptlets run in the page's world through the same start script, with `(0, eval)` and a `<script>` element as the fallback, inside one strict-mode function that starts with uBO's GPL-3.0 notice.
- Privileged scriptlets: `ListSpec.trusted` is true only for the five uBO list ids (`FilterCatalog.trustedIds`); adblock-rust's `PermissionMask` bit 1 is the trusted permission, and a custom list never has it.
- `$redirect` answers with the resource body, `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin` (`RedirectResponse`).
- `$websocket`: the start script wraps `window.WebSocket` and asks `MaglevFilters.blockSocket`; judged by the frame's address as the source.
- Main-frame `$removeparam` in `shouldOverrideUrlLoading` (GET, blocking on, loads the stripped address).
- Licences: uBO (GPL-3.0) matches Maglev's GPL-3.0; brave/adblock-resources is MPL-2.0 (section 3.3 allows it inside a GPL-3.0 work); both are in About through `scripts/gen-licenses.js`.

Known limits of phase 3:
- A page whose Content-Security-Policy forbids both `eval` and inline scripts gets no scriptlets (its CSS still applies). The `(0, eval)` and `<script>` fallback is also something a page can notice. Left as it is for now; a per-URL start script would fix both if WebView gains one.

## Phase 1 phone checks

Phase 1 is done when each of these passes on a real phone (Android 16, plus one 2 GB phone for the measurements) and the evidence is in the PR. Maestro flows are stale, so these are device scripts under `scripts/device/` or written steps with logcat output.

1. **Measure.** Compile time, peak RSS (`dumpsys meminfo`), `engine.bin` size and the RSS after load, on a 2 GB phone, cold, with and without the engine file in the page cache. Recorded in the PR; they set the budget and decision 7.
2. **First launch offline** (`Today`, `DownloadFirst`). Fresh install, airplane mode, open a saved page with ads. Ads are blocked from the first page, and the wait shows nothing.
3. **Type guessing.** A test page served with `adb reverse` loads an image, a script with and without `.js`, a stylesheet, a font, an XHR, a `fetch()` asking for HTML, and an iframe. A debug log of each `filtersCheck` input is compared with the expected table.
4. **Breakage corpus.** 30 common sites, before and after, with first-party matching on: the main content loads on each, and the count of blocked first-party requests is recorded per site.
5. **A bad list** (`SaveThenCheck`, `NoCanary`). A debug build points one list at a local server: a list cut in half, a list with the ad rules removed, and a list with 10% of its rules changed. None goes live, the old "Updated" stays, Update now shows "Didn't use the new version", and pages still block.
6. **Killed and broken at start** (`NoTries`, `TextsFirst`). `am kill` during Update now; during the compile at start (a debug build with a 5 s artificial compile); and with a corrupt `engine.bin`. Each time pages open within the budget with blocking, and after two killed starts the APK's texts are used.
7. **A switch that can't build** (`NoTimeOut`). A debug build with a tiny compile budget: switch a list on. The switch goes back with "Couldn't apply that change", and a page opened meanwhile opens within the budget, blocked.
8. **Switch during an update** (`NoEpoch`). A debug build with a 5 s artificial compile: tap Update now, then switch EasyList off while it compiles. After both end, a page EasyList blocks shows its ad, and the generation on disk has EasyList off.
9. **Switch a list off** (`NeedsRestart`, `NoWaitForRebuild`). Switch EasyList off and open a page EasyList blocks at once. The ad loads. Switch it back on and reload: blocked again.
10. **Per site** (`NoReload`, `SiteOffOnReload`). "Blocking on this site" off: the page reloads with ads, the site is in Allowed sites, and it is still off after a restart. "Reload without blocking": the page reloads with ads and the note; a link to another site is blocked; coming back to the first site is blocked again.
11. **Blocked page.** A badware test address from a link tap shows the page; Go back returns; Open anyway opens it once; the next visit is blocked again. A POST form to it is let through.
12. **Update now feedback.** With nothing new upstream, Update now ends with "Up to date".
13. **Migration.** Install 1.3 with two Allowed sites, then 1.3 with a changed list address, then 1.3 untouched; update each to 1.4. The sites are in Allowed sites, the custom address is on under Hosts and still blocks its hosts, and the untouched install has the seven lists with StevenBlack off.
14. **APK.** CI shows the `.so` sizes and 16 KB alignment, and the APK size difference with the bundled lists.

## Risks

| Risk | What we do |
|---|---|
| Site breakage from first-party rules (the lists are tuned for uBO in desktop Chromium) | Ship uBO's unbreak and quick fixes, on by default. Allowed sites and "Reload without blocking" are in phase 1. Filters for `env_mobile` are applied. The breakage corpus measures it before release. |
| A list update stops blocking, or blocks everything | Shape, shrink and change-cap checks, canaries, and one generation promoted only after they pass. |
| A hijacked list host or GitHub account | The change cap refuses mass changes; the fallback is pinned to a day-old commit; targeted single rules are an accepted risk (see the update pipeline). |
| A scriptlet bug or a malicious resource runs in every page | Resources never come from list hosts. They are in the APK or signed by Maglev's key. Privileged scriptlets only for the built-in uBO list ids. |
| Anti-adblock arms race | That is the lists' maintainers' job; daily updates pick up their fixes. Maglev's part is to apply lists faithfully and update daily. |
| adblock-rust changes its API or binary format | Pin the version exactly like other crates in maglev-core. Recompile from list text on a format change; fall back to the APK's texts if that fails. |
| The first page waits too long on a slow phone | Silent wait, bounded by the budget, then the APK's texts, then "Blocking couldn't start". Measured in phase 1; decision 7 if it is over about a second. |
| Memory on 2 GB phones | Network-only parse. The daily compile waits on low-RAM phones until the process has been up a while, and stops after two killed updates. If the seven lists don't fit, low-RAM phones default to three. A compile peaks at 40 to 60 MB on a Mac before the cut (to re-measure). |
| Many catalog lists on at once (about 700,000 rules in all, a rough figure for the lists uBlock Origin offers; not measured) | Memory grows with the rule count, and Brave's 45 MB figure is for a far smaller set. Each list is capped at 10 MiB, the compile has a time budget and a failed or killed compile keeps the engine in use, so the cost is a slower compile and more memory, not a broken browser. Measure on a 2 GB phone with every list on before raising the cap or turning more lists on by default. |
| Request-thread latency | Checks are microseconds; measured on a slow phone in phase 1. |
| The bridge lets pages detect Maglev (phase 2) | Accepted. It returns only public list data, with size and rate caps. Revisit if WebView gains per-URL start scripts. |
| uBO syntax adblock-rust lacks (`:remove()`, `:style()`, `:watch-attr`, `:matches-media`, HTML filters) | Those rules are dropped at parse; count them in the "bad lines" share, which should stay low. |
| F-Droid build | adblock-rust has only crates.io dependencies, built from source like the rest of maglev-core. The phase 3 CI Node step for resources runs on tagged sources and its output is committed, so F-Droid needs no network. |

## Recommendation

Option A: Brave's adblock-rust 0.13.6 inside maglev-core, called over JNI, built without the `single-thread` feature.

It is the only option that gives network rules, element hiding and scriptlets from one engine that someone else keeps current, and its costs are measured and small (to re-measure for the network-only parse): about 1.1 MB of APK per ABI plus 2.0 MB of bundled lists, about 9.5 MB of memory for all seven lists with every rule type, a 1 ms load from the compiled file and a few microseconds per request. It is MPL-2.0, which sits inside a GPL-3.0 app without trouble, and the lists it reads are GPL-3.0 already. Other WebView browsers ship the same design today.

## Open questions

1. Decision 7, after the phase 1 measurement: ship a CI-compiled engine for the bundled lists so the first page doesn't wait?
2. The compile budget (about 10 s) and whether low-RAM phones need the smaller default set: both from the same measurement.

To check on a phone, not for the owner: the phase 2 spike list above, the real cost of `deserialize`, and whether WebView passes `Sec-Fetch-Dest` to `shouldInterceptRequest`.
