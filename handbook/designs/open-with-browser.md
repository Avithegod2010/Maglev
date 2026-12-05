# Open with Maglev for web links

Issue: #508. Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged. Mockup: [open-with-browser.html](open-with-browser.html).

## Contents

1. [The problem](#the-problem)
2. [What Android counts as a browser](#what-android-counts-as-a-browser)
3. [The options](#the-options)
4. [Recommendation](#recommendation)
5. [The manifest](#the-manifest)
6. [Where an opened link goes](#where-an-opened-link-goes)
7. [Turning it on and off](#turning-it-on-and-off)
8. [Maglev as the default browser](#maglev-as-the-default-browser)
9. [Edge cases](#edge-cases)
10. [Copy](#copy)
11. [Settings search entry](#settings-search-entry)
12. [Assumptions the phone checks confirm](#assumptions-the-phone-checks-confirm)
13. [Is a model worth it](#is-a-model-worth-it)
14. [Work split](#work-split)
15. [Phone checks](#phone-checks)
16. [Open questions](#open-questions)
17. [Sources](#sources)

## The problem

From Android 12 on, a plain web link (`ACTION_VIEW` of an `http` or `https` address) only goes to browsers and to apps verified for that site. A chat app's "Open with" for `https://files.example.org/app.zip` lists Chrome and Firefox, never Maglev. Maglev's typed download filter (`application/*`, `video/*`, …) still works for browsers that hand a download over with its type (#171), and Share and the "Download with Maglev" text-selection entry still work, but the plain link has no way in. The comment above the Kiwi picker filter in `plugins/withShareIntents.js` already says so.

Maglev has had a full browser since 1.4 (the Browser tab, on by default). So the honest fix is to let Android see it as one.

## What Android counts as a browser

Read from AOSP `main` (see [Sources](#sources)):

- **Web link resolution.** A filter counts as "handles all web links" when `IntentFilter.handleAllWebDataURI()` is true: the filter has `CATEGORY_APP_BROWSER`, or it has `ACTION_VIEW`, `CATEGORY_BROWSABLE`, an `http` or `https` scheme and **no host**. For an unverified link, Android keeps only those matches (`CrossProfileIntentResolverEngine`).
- **Default browser role.** `BrowserRoleBehavior` queries `VIEW` + `BROWSABLE` + data `http:` with `MATCH_DEFAULT_ONLY`, and keeps exported matches with `handleAllWebDataURI`. So the filter also needs `DEFAULT`, must list `http` (https alone fails that probe), and must carry **no mime type** (the probe has none, so a typed filter never matches).
- **Disabled components** are not matched by either query (no `MATCH_DISABLED_COMPONENTS`).
- **The role is requestable.** `roles.xml` does not mark BROWSER `requestable="false"`, so `RoleManager.createRequestRoleIntent(ROLE_BROWSER)` should work where the role is shown. Not used in this design (see [Open questions](#open-questions)). `RoleManager.isRoleHeld(ROLE_BROWSER)` tells Maglev whether it is the default (API 29+).
- **Other browsers** (Firefox, DuckDuckGo, Fulguris, Kiwi) all use one filter with `VIEW`, `DEFAULT`, `BROWSABLE`, schemes and nothing else, and keep typed filters separate. None toggles it at runtime; Firefox toggles only launcher aliases, as Maglev does for app icons.

## The options

The owner approved "Maglev declares a browser filter". What is open is when it is on.

### A. Off by default, a switch turns it on

- Pros: nobody sees Maglev in their browser list unless they asked. No change at all for people who don't care.
- Cons: #508 is not fixed for anyone who doesn't find the switch, which is almost everyone: the reporter would have to know that a Browser setting fixes a download problem. Breaks "defaults must just work".

### B. Follows the Browser tab (on while the tab is shown)

- Pros: on by default for new installs and updates (the tab is on by default in 1.4). No extra setting. Ties the claim "Maglev is a browser" to the browser being visible.
- Cons: the tie is wrong in both directions. Hiding the tab does not remove the browser (links still open in the `/browser` screen), and #508 is mostly about **file** links, which go to the share card and never need the tab. Someone who hides the tab because they browse elsewhere still wants "Open with → Maglev" for a `.zip`. And Maglev silently vanishing from "Open with" because of a tab-bar change is hard to trace.

### C. On by default, its own switch (B's default without the tie)

- Pros: fixes #508 out of the box, like B. The switch names exactly what it does. Hiding the tab changes nothing here.
- Cons: one more setting. Maglev appears in every browser list on the phone, including Settings › Default apps › Browser, without being asked. That is how every browser behaves, and it changes no link tap unless the user picks Maglev, except in the rare case in [Edge cases](#edge-cases).

## Recommendation

**C.** It is B's behaviour (on by default, just works) with a switch that does one thing, in Settings › Browser › General under a new section "Links from other apps". If the owner prefers no new setting, B is the fallback; A is not recommended.

## The manifest

`plugins/withShareIntents.js`, `applyQuickShareManifest` adds one `<activity-alias>` that targets the share card:

```xml
<activity-alias
    android:name="com.maglev.OpenWebLink"
    android:targetActivity="com.maglev.engine.share.QuickShareActivity"
    android:exported="true"
    android:enabled="true">
  <intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="http" />
    <data android:scheme="https" />
  </intent-filter>
</activity-alias>
```

Rules:

- No `host`, no `mimeType`, no `path` in this filter. Any of them stops Android counting it as a browser.
- No `CATEGORY_APP_BROWSER` / `MAIN` filter. That would put Maglev in "browser app" pickers that launch it with no link; not needed for either goal.
- `android:enabled="true"` in the manifest: on with no code run, for new installs and for updates, before the app is ever opened.
- Fully qualified alias name, like the app-icon aliases, so the PR build (`com.maglev.pr`) and the beta build resolve the same class.
- An alias, not a second filter on `QuickShareActivity`: an alias can be switched off on its own, and it has its own component name. That second point matters for Firefox and its forks: their download prompt (`DownloadsFeature.getDownloaderApps`) drops every component that answers a plain sample page, keyed by package + activity name. The alias is dropped; `QuickShareActivity`, which answers the typed download, stays in the list (#171, #507). The existing typed and Kiwi filters on `QuickShareActivity` are unchanged.
- `scripts/test-quick-share.js` gains a shape check: exactly one filter on the alias, these two schemes, both categories, no host, path or type.

## Where an opened link goes

`QuickShareActivity` knows it was opened through the alias from `componentName.className == "com.maglev.OpenWebLink"` (the activity's own component name, read again after `onNewIntent` → `recreate()`). It must fold that into the one trust flag the activity already has:

```kotlin
val viaAlias = componentName.className == OPEN_WEB_LINK
val fromBrowser = viaAlias || (original.action == Intent.ACTION_VIEW && original.hasCategory(Intent.CATEGORY_BROWSABLE))
```

An "Open with" from a chat app usually carries no `BROWSABLE`, so checking the category alone is not enough. `fromBrowser` gates four things today, and all four must apply to alias links: a video page waits for a tap, a magnet is never sent to a debrid service without a tap, Add without asking is ignored, and the server is never asked what an unclear link is. The reason is that a web page can start this same intent (an `intent://` link after a tap), and so can any app with an explicit intent. The component name is not a trust boundary; it only ever makes the card stricter.

Classification for alias links is stricter than for shares, because the link is the whole URL, not text to search:

- **Magnet** only when the scheme itself is `magnet:`. That cannot reach the alias (it is http/https only), so an alias link is never a magnet, even with `magnet:?xt=…` in its query.
- **Torrent** only when the **path** ends in `.torrent`. `ShareClassify`'s `TORRENT_URL` also accepts `https://site/view?f=a.torrent`; for alias links that is a page (L4).
- **File** uses the existing path rule (`lastSegment` drops the query), so `?f=a.zip` is already a page.

| # | The link | What happens | Why |
|---|---|---|---|
| L1 | Path ends in `.torrent` | Today's torrent card | Same as a share. |
| L2 | Path ends in a known file extension (`ShareClassify.FILE_EXTENSIONS`), **or** the intent carries a mime type or a file name extra (a download manager hand-off sent to the alias by name, see Kiwi below) | Today's file card: name, size, Saves to, **Download** and **Open in Maglev** | The case #508 is about. |
| L3 | One video's page on a known site (`VideoHosts.videoPage`) | Today's video card for a page link (nothing read until a tap), plus a new **Open in Maglev's browser** line | Someone who picked Maglev for this link most likely wants it; the new line covers watching. |
| L4 | Anything else (a page, or an address that says nothing) | Straight into Maglev's browser, through `ShareHandoff` as `maglev://browser?url=` + `Uri.encode(url)` (the same call Find videos makes), so `source=link` applies the link-tap rules. It opens in a new tab, or in the active tab when that one is blank, as every outside link does. No card. | A browser that asks on every page tap is a bad browser. A link that turns out to be a file is caught by the browser's own download handling, which ends in Add a link. |

Not chosen: **always ask** (a card with "Open page / Download" for every link). It adds a tap to every page for people who made Maglev their default browser, and the table already gets file and video links right without asking. Not chosen: **probe the server** for L4 as shares do, because a page can trigger this intent and must not make Maglev send requests by itself; loading the page in the browser is what the user asked for.

Builder notes:

- L4 is decided before `QuickShareCard` is built: the activity calls `launchApp(…)` and finishes without `setContentView` for a card, so no card shows. The translucent window may still flash for a frame; phone check 5 watches for it, and if it shows, L4 sets an empty `View` as the magnet debrid path does.
- L3's extra line is a third `VButton(CardAction.OPEN_BROWSER, QuickShareText.OPEN_IN_BROWSER, primary = false)` in `QuickVideoFlow`'s `Phase.PAGE_LINK` state, added only when the flow was started with a new `viaAlias` flag. `QuickShareCard.renderVideo` already draws any list of buttons.
- The comment in `app/+native-intent.tsx` above the shared-link branch ("No VIEW filter exists for http(s)") becomes wrong and must be rewritten: plain links now arrive through the card and the store, never as MainActivity's intent data.

L4 reuses the "Find videos on this page" route, so it opens in the Browser tab when the tab is shown and in the `/browser` screen otherwise (`shareBrowserRoute`). The tab limit applies as today: at the cap, the existing "too many tabs" notice shows and no tab opens, same as Find videos.

## Turning it on and off

- **Pref.** `browserPrefs.openLinksFromApps: boolean`, default `true`, in `utils/prefs/browser.ts`. Backup already carries the whole browser prefs blob (`utils/backup/format.ts` `PREF_KEYS.browser`, restored through `updateBrowserPrefs`). A **missing** field (prefs saved before this feature, or a backup from an older version) reads as `true`. A field that is present but not a boolean reads as `true` too, matching how every other browser pref is parsed; an unreadable blob already resets all browser prefs, which is a bigger event than this switch.
- **Native.** A new `OpenLinks` object in `modules/maglev-engine/.../share/` and two module functions:
  - `setOpenLinks(on: Boolean)`: `COMPONENT_ENABLED_STATE_DEFAULT` for on (the manifest says enabled), `COMPONENT_ENABLED_STATE_DISABLED` for off, flag `DONT_KILL_APP`. Skips the call when the state already matches. Runs at once, not on leaving the foreground as app icons do: this alias has no launcher entry, so there is nothing to flash. No `SYNCHRONOUS` flag: it blocks on a disk write and the in-memory state is already live for the next resolution.
  - `openLinksState()`: `{ on, isDefault }`, from `getComponentEnabledSetting` and `RoleManager.isRoleHeld(ROLE_BROWSER)` (false below API 29).
  - Both catch everything and never crash the app; a failed switch puts the toggle back and shows "Couldn't change this. Try again."
- **Reconcile on every change of the pref, and at start.** One subscriber on the browser prefs calls `setOpenLinks(prefs.openLinksFromApps)` when the app starts and whenever the value changes, whoever changed it: the switch, or a restore in the same session. That covers a restored backup, a cleared app and a reinstall without waiting for the next start.
- **When Android sees it.** Link resolution reads the live component state, so the next "Open with" is right. Android broadcasts the package change about one second later; the default-browser screen and the role system act on that broadcast.

## Maglev as the default browser

- **Becoming default** is Android's choice: Settings › Default apps › Browser, or "Always" on a chooser. This design adds no button for it.
- **Every link tap then comes to Maglev** and follows the table above: pages open in the browser, file and video links get the card. That is the point of picking it.
- **Turning the switch off while Maglev is default.** The settings row shows an extra line ("Maglev is your default browser…") while `isDefault` is true. Tapping off needs no confirm. Android then removes Maglev from the role (RoleController drops a holder that no longer qualifies) and picks a fallback: the only other browser if there is one, else the phone's configured default, else none. With none, the next link tap shows Android's chooser. A notice says "Maglev is no longer your default browser." with **Undo**, which turns the switch back on. Undo does not give the role back; the user picks Maglev again in Settings if they want that. The notice says nothing about which browser, because Maglev cannot know.
- **Turning it back on** never makes Maglev default by itself, with one exception: if Maglev is the only browser on the phone, Android's own fallback may give it the role. That is correct.

## Edge cases

- **Phone with no default browser and one other browser.** Android normally makes the only browser default, so adding Maglev changes no tap. If the role is somehow empty, links now show a chooser where they opened directly before. Rare; the Undo-able switch covers it.
- **Android 7 to 11** (minSdk 24). The filter makes Maglev a browser there too. With a default browser set, nothing changes; without one, Maglev is one more entry in the chooser.
- **Kiwi's download manager picker** (#89) probes `VIEW http://test.com/file.rar` with no type and no `BROWSABLE`. The existing picker filter and the alias (it has `DEFAULT`) both match, so Kiwi may list Maglev twice and remember whichever entry the user picks, by name. Not cosmetic if the alias is picked: (a) downloads then reach the alias, which is why L2 also takes any alias intent that carries a mime type or a file name extra, so they still get the file card; (b) turning the switch off disables the remembered component and Kiwi's hand-off fails until the user picks Maglev again in Kiwi. The `DEFAULT` category cannot be dropped (the browser role needs it). Phone check 14 picks each entry, downloads, then flips the switch. If (b) is confirmed, the settings caption for the off state mentions it.
- **Android 7 to 11 choosers** can show Maglev twice for a plain `.zip` link for the same reason (picker filter and alias). Phone check 15.
- **Firefox and forks, "Open links in apps".** They skip browsers when offering "Open in app", so Maglev is not offered for every page they load.
- **Custom Tabs.** Maglev declares no Custom Tabs service, so apps that open links in a Custom Tab keep using another browser. Out of scope.
- **Private browsing.** A link opens under the browser's current private setting, like a typed address. Firefox's `private_browsing_mode` extra is not honoured: Maglev has one private switch for the whole browser, not private tabs, and no other browser sends it.
- **VPN only.** The rule is for downloads; the browser does not follow it today. A page opened this way loads like any page you type. Anything you download from the card or the page waits for the VPN, as now.
- **Browser tab hidden.** L4 opens the `/browser` screen. The switch is not tied to the tab.
- **PR and beta builds next to the real app.** Each is its own browser entry. Expected on test phones.
- **Back.** L4 starts Maglev's main screen with `FLAG_ACTIVITY_NEW_TASK` from the card, so whether Back from the first page returns to the chat app depends on Android's task order. Phone check 5 decides; if Back lands on the home screen instead, that is how Find videos behaves today and is accepted for this release.
- **Maglev's own outside links.** About, Updates, debrid and Support open `https` addresses with `Linking.openURL`. With Maglev as the default browser they open in Maglev's own browser (through L4). That is correct for a default browser; nothing loops, because L4 never fires another VIEW. Phone check 16.
- **A web page or another app sends a link to the alias.** Both can: a page in Chrome can fire an `intent://…;package=com.maglev;scheme=https;end` link after a tap, and any app can send an explicit intent. The result is at worst a page opened in Maglev's browser with link-tap rules, or a card that waits for a tap. Nothing is added and no request is sent without a tap except loading the page itself. Phone check 17. (Unchanged and out of scope: an explicit intent straight to `QuickShareActivity`, without the alias or `BROWSABLE`, still gets today's server check for an unclear link.)
- **Old Firefox forks.** Current Firefox drops browsers from its download list by package and activity name, so `QuickShareActivity` stays. An older fork that drops by package name only would lose Maglev from its download prompt. Phone check 13 uses the oldest fork the project still answers issues for.

## Copy

Browser settings strings live in `constants/browserSettingsCopy.ts` (kept apart from `copy.ts` on purpose; it is in `constants/` and the settings search reads its titles):

```ts
headers: {
  // …
  otherApps: 'Links from other apps',
},
general: {
  // …
  openLinks: 'Open links from other apps',
  openLinksSubtitle: 'Shows Maglev when you tap Open with on a link.',
  openLinksCaption: "Pages open in Maglev's browser. File and video links open a card where you can download them.",
  openLinksDefaultNote: 'Maglev is your default browser. If you turn this off, Android uses another browser or asks you which one to use.',
  openLinksOffNotice: 'Maglev is no longer your default browser.',
  openLinksFailed: "Couldn't change this. Try again.",
  undo: 'Undo', // exists
},
```

The video card's new line reuses `QuickShareText.OPEN_IN_BROWSER` ("Open in Maglev's browser"). No other new card text.

## Settings search entry

`utils/settingsIndex.ts`, next to the other `browser-general` rows:

```ts
e(
  "browser-open-links",
  "Open links from other apps",
  "browser-general",
  "Browser · General",
  ["open with", "default browser", "browser app", "links", "open links", "other apps", "chooser", "1dm", "download manager", "make default"],
  "Links from other apps",
  { lead: ["open with", "default browser"] },
),
```

## Assumptions the phone checks confirm

Read from AOSP source, not yet seen on a phone: the activity's `componentName` is the alias when opened through it (checks 3, 5, 19); a disabled alias leaves "Open with" at once and the role within seconds (checks 9, 10); the role falls back to the only other browser or to a chooser (check 10). If the first fails, the alias becomes a separate tiny activity class with the same filter that forwards to the card with an explicit intent; the design is otherwise unchanged.

## Is a model worth it

No. The new part is one decision made once per intent before anything runs (the table), and one component switch with no lock or process-death window: Android stores the state, and the start-up reconcile repairs any gap. The hand-off to the app reuses `ShareHandoff`, already modelled in `specs/share-handoff/`, unchanged. The share card's server check (`specs/share-card/`) is skipped for these links, not changed.

## Work split

| # | Unit | Files | Done when |
|---|---|---|---|
| 1 | **Alias and switch.** The alias in the manifest plugin, the shape check, `OpenLinks` with `setOpenLinks` / `openLinksState`, types, mock engine. | `plugins/withShareIntents.js`, `scripts/test-quick-share.js`, `KT/share/OpenLinks.kt` (new), `KT/share/MaglevQuickShareModule.kt`, `modules/maglev-engine/src/` types and mock | Prebuilt manifest has the alias; the shape check passes; CI compiles. |
| 2 | **Routing.** Alias detection and rows L1 to L4 in `QuickShareActivity`; the extra line on the page-link video card when opened through the alias. | `KT/share/QuickShareActivity.kt`, `KT/share/QuickVideoFlow.kt`, `app/+native-intent.tsx` (comment only) | Phone checks 3 to 8 and 17 to 19 pass. |
| 3 | **Setting.** Pref, start-up reconcile, the section on Browser › General with caption, default note, notice with Undo, failure toast, search entry. | `utils/prefs/browser.ts`, `app/settings/browser-general.tsx`, `constants/browserSettingsCopy.ts`, `utils/settingsIndex.ts`, the app start-up where settings load | Phone checks 1, 2, 9 to 12 pass; `npm test` passes. |

Units 2 and 3 need unit 1 and can run in parallel.

## Phone checks

Android 16, a PR build (`com.maglev.pr`), Chrome as default browser unless a step says otherwise.

1. Fresh install, never opened: long-press a link in a chat app (or any app that offers "Open with" for a link). Maglev is listed.
2. Settings › Default apps › Browser lists Maglev.
3. Open `https://releases.ubuntu.com/…/ubuntu-…iso` with Maglev: the file card shows name and size; nothing is added before Download.
4. Same with Settings › Downloads › Add without asking on: the card still shows.
5. Open a news article with Maglev: it opens in a new Browser tab, no card. Back returns to the chat app.
6. Hide the Browser tab and repeat 5: it opens in the browser screen.
7. Open a Vimeo video page with Maglev: the video card shows "A link to a video page"; nothing is read before a tap; Open in Maglev's browser opens it in the browser.
8. Open `https://proof.ovh.net/files/10Mb.dat` with Maglev: it opens in the browser, the browser's download handling offers it, and it ends in Add a link.
9. Turn the switch off: Maglev is gone from "Open with" at once and from Default apps › Browser within a few seconds. Turn it on: back.
10. Make Maglev the default browser. Tap a link in a chat app: it comes to Maglev. The settings row shows the default note. Turn the switch off: the notice shows; the next link tap goes to another browser or shows Android's chooser. Undo turns the switch on.
11. Back up with the switch off, clear the app, restore: the switch is off and Maglev is not in "Open with".
12. Turn on private browsing, open a page with Maglev: it loads privately.
13. Firefox: start a download of an `.apk` and a `.zip`. Maglev is still offered in Firefox's download prompt (#171 still fixed). Repeat in Fennec with "Downloads managed by another app" on.
14. Kiwi: External download manager lists Maglev; note once or twice. Pick each entry in turn and download a `.zip` and a link with no extension: each ends on the file card. Then turn the switch off and download again; note whether Kiwi's hand-off still works.
15. Android 11 or older (any test phone or emulator): with no default browser, tap a `.zip` link; note how many Maglev entries the chooser shows.
16. With Maglev as default browser: Settings › About › a project link opens in Maglev's browser.
17. From a test page in Chrome, tap an `intent://` link to `com.maglev` with an `https` page and one with a `.zip`: the page opens in Maglev's browser; the `.zip` shows the card and nothing is added.
18. Open with Maglev, from a chat app, `https://example.com/view?f=a.torrent` and `https://example.com/go?u=magnet:?xt=urn:btih:…`: both open as pages, with a debrid service connected and set as default.
19. Force-stop Maglev, then open a page with Maglev (cold start): it opens in the browser. Open a second link while a file card is showing: the card is replaced by the new link's result.

## Open questions

1. **C or B?** C adds a setting; B ties the switch to the Browser tab. Recommended: C.
2. **A video page (L3): card or browser?** Recommended: card, with Open in Maglev's browser. If Maglev as default browser should feel like a plain browser, L3 could open the browser instead and rely on Find videos.
3. **A "Make Maglev your default browser" button** (`createRequestRoleIntent(ROLE_BROWSER)`)? Not in this design. It would make sense once the browser is ready to be someone's main browser.

## Sources

- Android 12 web intent resolution: https://developer.android.com/about/versions/12/behavior-changes-all#web-intent-resolution
- `IntentFilter.handleAllWebDataURI`: https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/core/java/android/content/IntentFilter.java
- Browser role qualification and fallback: https://android.googlesource.com/platform/packages/modules/Permission/+/refs/heads/main/PermissionController/role-controller/java/com/android/role/controller/behavior/BrowserRoleBehavior.java
- Roles, requestable: https://android.googlesource.com/platform/packages/modules/Permission/+/refs/heads/main/PermissionController/res/xml/roles.xml
- Holder re-check on package change: `RoleService.java`, `RoleControllerServiceImpl.java` in the same repo.
- `setComponentEnabledSetting`, `DONT_KILL_APP`, `SYNCHRONOUS`: https://developer.android.com/reference/android/content/pm/PackageManager
- `RoleManager.isRoleHeld`: https://developer.android.com/reference/android/app/role/RoleManager
- `<activity-alias>`: https://developer.android.com/guide/topics/manifest/activity-alias-element
- Firefox manifest: https://github.com/mozilla-firefox/firefox/blob/main/mobile/android/fenix/app/src/main/AndroidManifest.xml
- Firefox download app list: https://github.com/mozilla-firefox/firefox/blob/main/mobile/android/android-components/components/feature/downloads/src/main/java/mozilla/components/feature/downloads/DownloadsFeature.kt
- Fulguris, DuckDuckGo, Kiwi manifests on GitHub (Slion/Fulguris, duckduckgo/Android, kiwibrowser/src.next).
