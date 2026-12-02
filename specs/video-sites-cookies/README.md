# Sign-in for video sites (1.3)

Some videos only open for signed-in people: private, age-restricted and members-only videos, Instagram posts, and YouTube's "Sign in to confirm you're not a bot". Today Maglev can only say "sign in in the browser and play it". With this feature the reader (yt-dlp) gets your sign-in for that one site, for that one read:

1. **Your sign-in from Maglev's browser.** Sign in to the site in Maglev's browser once. When a read says it needs a sign-in, the error offers **Use my sign-in**, and you can let Maglev use it on that site from now on.
2. **A cookies file.** Import a `cookies.txt` file (Netscape format) exported from a computer browser. Maglev keeps it encrypted, never backs it up, and shows which sites it covers.
3. **Sites that use your sign-in**, a list in Settings → Video sites, where you add, change or remove a site without visiting it.

What can go wrong is about secrets on disk and process death. Each read that uses a sign-in writes that site's cookies to a file yt-dlp can read. Android may close Maglev before the file is deleted, a yt-dlp process can write the file again after Maglev deleted it, and a background read may already run in the new process when the leftover sweep starts. Private browsing must never feed a read: private tabs get their own WebView profile, so their cookies never reach the jar a read looks at. On a WebView without profiles there is one jar for the whole app, and a marker on disk keeps the browser's sign-in blocked until a full cleanup. The model (`SignInFiles.tla`) checks the file lifecycle, both private designs and the rejected ones.

Check it:

```bash
node scripts/check-models.js specs/video-sites-cookies
```

Everything else in this page (what the screens say, the bridge, the cookie conversion) is layout, copy and pure functions, which need no model.

**Gate before any code: phone check 3.** The browser source for YouTube rests on Google accepting a sign-in inside Maglev's WebView. Run check 3 on Android 16 with a debug build that uses the real `MaglevBrowserView` user agent before PR A starts, and write the result here. If Google refuses, the browser source for `youtube.com` is cut from 1.3, the cookies-file import becomes the main path for YouTube, and its screens are designed again as the main path (owner review) before PR A.

| Check 3 result | Date | Build |
|---|---|---|
| Not run yet | | |

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Keep the existing code `SITE_NEEDS_LOGIN` for "this read needs a sign-in". Add `SITE_SIGN_IN_REFUSED` for "a read used your sign-in and the site still refused it", and `SITE_BLOCKED_WITH_SIGN_IN` for "a read used a sign-in that looks valid and YouTube still blocked it". | `SITE_NEEDS_LOGIN` is already in Kotlin, TS, the card, the copy and `test-video-sites`. The next step differs for each: the first offers your sign-in, the second asks you to sign in again, and the third must not ask you to sign in again, because a sign-in won't fix it (YouTube may also want PO tokens or a solved n-challenge, which Maglev doesn't send; see [YouTube](#youtube)). |
| 2 | The browser source reads the **live** jar of the WebView's **Default profile** at every read. Maglev never stores a copy of browser cookies. | No second copy of the secrets to protect. The jar is always the newest: when YouTube rotates its cookies while you browse in Maglev's browser, the next read gets the rotated ones. Signing out in the browser (or clearing its data) stops the sign-in at once. |
| 3 | Cookies come out of the jar with `CookieManagerCompat.getCookieInfo` (androidx.webkit 1.6+, Maglev ships 1.14.0), after `CookieManager.flush()`. Without `WebViewFeature.GET_COOKIE_INFO` the browser source is not offered: the read ends on `SIGN_IN_UNAVAILABLE`, and the cookies file still works. | `getCookieInfo` returns Set-Cookie lines built by Chromium's `BuildCookieAttributesLine`, so a Netscape line can be written without guessing. It includes HttpOnly cookies: Chromium's `GetCookieListAsyncHelper` asks with `CookieOptions::MakeAllInclusive()`. `getCookie` returns only `name=value` pairs: a fallback built on it would invent the domain, path and flags and merge same-named cookies of different hosts, so there is none. `flush()` puts the jar on disk before the read, so a rotation the page just made survives Android closing Maglev during the read (Seal and YTDLnis both flush first). |
| 4 | Only cookies whose domain is the site or one of its subdomains go into the file. "The site" is `RegistrableHost.of(host)` (the Kotlin rule the browser already uses), then the [alias table](#sites-aliases-and-extractors). A site that is a shared hosting suffix (`github.io`, `blogspot.com` …) is refused with `SIGN_IN_BAD_SITE`. When a read asks for a sign-in, the site is the one **the extractor that asked** belongs to, not the link's. | Never the whole jar. There is no parent above a registrable domain, so "the site and its subdomains" is everything a site's own pages can set for it. One rule in Kotlin, not a third copy: headless reads need it with no JS, and the TS `SLD` set already differs from Kotlin's `SECOND_LEVEL`. A shared hosting suffix would cover every user's site under it. A blog page with an embedded YouTube video asks for YouTube's sign-in, not the blog's. |
| 5 | The cookies file given to yt-dlp is a fresh temp file per read, never the stored import. The sweep lists `run/` and deletes every file that is not a live record of this run. | yt-dlp writes its whole cookie jar back to the `--cookies` path when it closes (`YoutubeDL.close` → `save_cookies` → `cookiejar.save()`), creating the file again if Maglev deleted it. A yt-dlp process that outlives its read (a kill that lands while it closes; youtubedl-android's interrupt path calls `process.destroy()` and returns without waiting) can do that after its record is gone, so a sweep that went only by ledger names would never find the file. |
| 6 | The imported cookies file is kept in `noBackupFilesDir`, **encrypted** with AES-256-GCM. The key lives in the Android Keystore (alias `maglev_signin`, `PURPOSE_ENCRYPT \| PURPOSE_DECRYPT`, no user authentication, no unlocked-device requirement), the same pattern `DebridTokenStore` uses for debrid keys. | `noBackupFilesDir` keeps it out of Auto Backup and device transfer. Encryption is defence in depth for a file that can hold long-lived sessions for many sites: a copy of the file off the phone (a rooted phone, a forensic image) can't be read without the non-exportable key. Headless reads run while the phone is locked, so the key must not need an unlock or a user check. Not `androidx.security:security-crypto` (deprecated) and not `expo-secure-store` (a headless start has no JS). The honest limit: Maglev's WebView jar is not encrypted by Maglev, so this protects the imported file, not the browser. |
| 7 | The WebView's data folder (`app_webview/`, which also holds the private profiles) is excluded from Auto Backup and device transfer. | Auto Backup includes everything under `getDir()`, and the WebView keeps its cookie database in `app_webview/`. Without this, a sign-in made in Maglev's browser would go to the user's Google Drive backup. This also drops Search's site-check clearances from backups; they are tied to the phone's address anyway. Backups made before 1.3 already hold the jar; the 1.3 release notes say so. |
| 8 | A site in the list is used **when a video needs it** by default: Maglev reads without your sign-in first and reads again with it only when the site asks. **Every time** is a choice per site, **not offered for `youtube.com`**. | yt-dlp's own guidance for YouTube: "By using your account with yt-dlp, you run the risk of it being banned … Use it only when necessary." With Every time on YouTube, every shared link, playlist page and subtitle fetch would carry the account. Sites where a signed-in read gives more (Instagram) can be set to Every time. |
| 9 | YouTube: the recommended way is to sign in in Maglev's browser (if check 3 passes). Importing a YouTube cookies file is allowed, with the robots.txt export tip; using your YouTube sign-in shows the account-risk line. See [YouTube](#youtube). | The rotation problem in yt-dlp's wiki is about a copy of cookies taken from a browser that keeps using them. Decision 2 never takes a copy: each read gets the jar's current cookies. |
| 10 | Cookies from private browsing are never used. **Main design:** each private WebView calls `WebViewCompat.setProfile(view, "private-<n>")` before anything else, when `WebViewFeature.MULTI_PROFILE` is supported; the browser source reads only the Default profile; profiles of ended private sessions are deleted at the next start. **Fallback** (no `MULTI_PROFILE`, or `setProfile` threw): a marker on disk, a live Kotlin count of private views, and a full cleanup (every cookie removed) that alone clears the marker. While the marker is set the browser source refuses (`SIGN_IN_PRIVATE`); an imported file still works. | With profiles a private session's cookies never enter the jar a read looks at, so private browsing no longer blocks your sign-in, and a private visit no longer signs you out of a site (today's per-host wipe expires the site's cookies in the shared jar). Without profiles Maglev can't tell a private cookie from a normal one, and today's per-host wipe misses hosts it never noted, so only removing every cookie makes the marker true again. The model shows an in-memory marker, a cleanup that ignores views opened during it, a cleanup that began while a view was open, the per-host wipe, and a write that skips the epoch check all leak. |
| 11 | The site list and the imported file live in Kotlin (`noBackupFilesDir/signin/`), not in the kv store. TS reads and changes them through the bridge. Each site has one entry: signing in to it again, or setting it again, changes that entry in place. | Rule 6: a setting must reach the code it controls. The Quick card's background job and the playlist queue read after Android closed Maglev, with no JS running, so Kotlin must own the list. It is not in Maglev's settings backup either, because it says which sites you are signed in to. |
| 12 | File fetches don't carry cookies in 1.3. The read uses your sign-in; Maglev's own downloader fetches the file links as today. | The read is what sites lock. yt-dlp puts a per-format `cookies` field in its JSON when it has cookies (`_calc_headers`), and `trim` already drops it (not in `FORMAT_KEYS`), so no cookie crosses the bridge or reaches the read cache. Carrying cookies into Rust and into saved download state is a bigger surface; see [What is not done](#what-is-not-done). |
| 13 | "Sign out" also expires the site's **auth domains** (for `youtube.com`: `google.com`, `accounts.google.com`, `accounts.youtube.com`), and its copy says it signs you out of Google in Maglev's browser. | YouTube signs itself back in from the Google session (the `accounts.youtube.com` redirect) when the page loads, so expiring only `youtube.com` cookies would leave you signed in. |
| 14 | Saved jobs and playlist queues keep only `auto` or `off`. After a restart they ask the site list again. | A job or queue saved with "use my sign-in" would keep sending the account after you removed the site from the list or signed out. The list is the one place that says yes. |
| 15 | `classify` reads only yt-dlp's `ERROR:` lines; the rotation check reads only its `WARNING:` lines. | A signed read leaves out `--no-warnings` so the rotation warning reaches stderr. Without the split, an unrelated failure (an HTTP 403, "Requested format is not available") whose stderr also holds a warning with "cookies" or "sign in" would be classified as a sign-in failure and tell you to sign in again. |

Sources for these decisions are in [Sources](#sources).

## States

A read of one link (Kotlin, `VideoSites.resolve`), the design that passes:

```mermaid
stateDiagram-v2
  state "Reading without sign-in" as Plain
  state "Checking the private marker" as Check
  state "Taking the site's cookies" as Taking
  state "Writing the site's cookies file" as Writing
  state "Reading with your sign-in" as Signed
  state "Needs a sign-in" as Needs
  state "Your sign-in didn't work" as Refused
  state "Blocked even with your sign-in" as Blocked
  state "Private browsing is on" as Private
  state "Nothing saved for this site" as Missing
  [*] --> Plain: signIn off, or auto and the site isn't set to Every time
  [*] --> Check: signIn on, or auto and the site is set to Every time
  Plain --> [*]: the video
  Plain --> Check: the site asks for a sign-in, and that site is in your list (auto)
  Plain --> Needs: the site asks for a sign-in, and it isn't in your list
  Check --> Private: browser source and the marker is set (fallback only)
  Check --> Taking: file source, or the marker is clear (epoch noted)
  Taking --> Missing: no cookies for the site in the chosen place
  Taking --> Writing: the lines are built, the name recorded first
  Writing --> Private: the marker was set or the epoch moved since the check
  Writing --> Signed: the file is written (0600)
  Signed --> [*]: the video (the file is deleted)
  Signed --> Refused: the site still asks, and the sign-in looks stale or isn't one (the file is deleted)
  Signed --> Blocked: YouTube still blocks, and the sign-in looks valid (the file is deleted)
  Needs --> Check: you tap Use my sign-in
  Needs --> [*]: you tap Sign in in Maglev's browser, then come back
```

The cookies file and the private marker (`SignInFiles.tla`):

```mermaid
stateDiagram-v2
  state "Recorded in signin/run.json" as Recorded
  state "File on disk, yt-dlp reading" as Running
  state "Left behind by a closed run" as Left
  state "Written back by a yt-dlp that outlived its read" as Late
  [*] --> Recorded: reserve (sweeps first)
  Recorded --> Running: write (marker clear, epoch unchanged)
  Recorded --> [*]: write refused, then release
  Running --> [*]: release
  Recorded --> Left: Android closes Maglev
  Running --> Left: Android closes Maglev
  Left --> [*]: the next sweep deletes it
  [*] --> Late: yt-dlp saves its jar after release or after a kill
  Late --> [*]: the next sweep lists run/ and deletes it
```

The private marker (fallback only):

```mermaid
stateDiagram-v2
  state "Clear: the jar has no private cookies" as Clear
  state "Set: the jar may hold private cookies" as Set
  state "Cleanup running" as Cleaning
  Clear --> Set: a private view opens (count + 1, epoch + 1)
  Set --> Set: a private view opens or closes
  Set --> Cleaning: beginCleanup (a token only when the count is 0)
  Cleaning --> Clear: removeAllCookies done, a token, count 0, epoch unchanged
  Cleaning --> Set: no token, a view is open, or the epoch moved
```

## Where the sign-in comes from

| Source | What it is | Stored by Maglev | Used when |
|---|---|---|---|
| `browser` | The site's cookies in Maglev's browser: the Default profile's jar, never a private profile | Nothing. Read live at each read. | `GET_COOKIE_INFO` is supported, the private marker is clear, and the jar has at least one cookie for the site. |
| `file` | The site's lines from your imported cookies file | `signin/cookies.enc`, AES-256-GCM, Keystore key `maglev_signin` | The file covers the site and can be decrypted. Private browsing doesn't matter. |

When a read asks for a sign-in (`signIn: "on"`) and the site isn't in the list, the source is `browser` if the jar has cookies for the site, else `file` if the file covers it, else `SIGN_IN_MISSING`. A site in the list uses the source set for it.

## Sites, aliases and extractors

All three tables live in `videosites/signin/SignInSites.kt` and are pure.

**From a host to a site.** `site = ALIASES[RegistrableHost.of(host)] ?: RegistrableHost.of(host)`. Refused with `SIGN_IN_BAD_SITE`: an empty result, an IP address, `localhost`, a single label, and a site in `SHARED_HOSTS`.

| Alias (registrable host) | Site |
|---|---|
| `youtu.be` | `youtube.com` |
| `youtube-nocookie.com` | `youtube.com` |
| `twitter.com` | `x.com` |
| `fb.watch`, `fb.com` | `facebook.com` |
| `instagr.am` | `instagram.com` |
| `redd.it` (also `v.redd.it`, `i.redd.it`) | `reddit.com` |
| `b23.tv` | `bilibili.com` |
| `nico.ms` | `nicovideo.jp` |

Subdomains need no alias: `music.youtube.com`, `m.youtube.com`, `vm.tiktok.com`, `vt.tiktok.com`, `clips.twitch.tv` and `old.reddit.com` already give their site.

`SHARED_HOSTS` (hosting suffixes from the public suffix list's private part that a video link may use): `github.io`, `gitlab.io`, `blogspot.com`, `netlify.app`, `vercel.app`, `pages.dev`, `web.app`, `firebaseapp.com`, `appspot.com`, `herokuapp.com`, `neocities.org`, `glitch.me`. `RegistrableHost.of("alice.github.io")` is `github.io`, so a link there gets `SIGN_IN_BAD_SITE` instead of a sign-in that would cover every `github.io` site.

**From the extractor that asked to a site.** yt-dlp's error line starts with the extractor's name in brackets (`ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm your age`). The part before any `:` is looked up here; with no entry (including `generic`), the site comes from the link.

| Extractor | Site |
|---|---|
| `youtube` (`youtube:tab`, `youtube:playlist` …) | `youtube.com` |
| `instagram` | `instagram.com` |
| `twitter` | `x.com` |
| `facebook` | `facebook.com` |
| `reddit` | `reddit.com` |
| `tiktok` | `tiktok.com` |
| `vimeo` | `vimeo.com` |
| `twitch` | `twitch.tv` |
| `dailymotion` | `dailymotion.com` |
| `bilibili`, `biliintl` | `bilibili.com`, `bilibili.tv` |
| `niconico` | `nicovideo.jp` |
| `patreon` | `patreon.com` |
| `soundcloud` | `soundcloud.com` |

The site goes back in the error's details (`details.site`), and TS uses that site for every later call (`signInStatus`, Use my sign-in, the switch, Sign in in Maglev's browser).

**Extra URLs, auth cookie names and auth domains.**

| Site | Extra URLs read for cookies | Auth cookie names (never dropped by the cap) | Auth domains (expired by Sign out) |
|---|---|---|---|
| `youtube.com` | `https://music.youtube.com/` | `LOGIN_INFO`, `SID`, `HSID`, `SSID`, `APISID`, `SAPISID`, `__Secure-1PSID`, `__Secure-3PSID`, `__Secure-1PAPISID`, `__Secure-3PAPISID` | `google.com`, `accounts.google.com`, `accounts.youtube.com` |
| any other | none | none known | none |

## Flows

### A read needs a sign-in

Where: Add a link (`app/add-download.tsx`), Download options (`app/download-options.tsx`), Choose videos (`app/choose-videos.tsx`), the Quick card (`share/QuickVideoFlow.kt`).

1. The read ends on `SITE_NEEDS_LOGIN` with `details.site`. The screen calls `signInStatus(details.site)`. The screen never reads the private-browsing setting; only Kotlin's marker decides.
2. **The marker is set** (`privateActive`, fallback WebViews only) and the file doesn't cover the site: `privateOn` with **Open settings** (to Settings → Browser → Privacy and site data) and **Close**. Turning private browsing off closes the private views; when the last one closes, Kotlin runs the full cleanup, which clears the marker.
3. **A sign-in is there** (`browser.found` or `file.covers`): the message, then **Use my sign-in** (filled) and **Sign in in Maglev's browser**. Under them a switch, off by default: **Use my sign-in on {site} next time too**, with `ytRisk` under it for `youtube.com`. Use my sign-in reads again with `signIn: "on"` and `fresh: true`; when the switch is on it first calls `signInSetSite(site, "needed", source)`.
4. **No sign-in yet**: the message, then **Sign in in Maglev's browser** (filled) and **Paste another link** (or **Close** on the card).
5. **Sign in in Maglev's browser** opens a new normal (not private) tab at the site's sign-in page (`signInPageFor(site, pageUrl)` in `utils/signIn.ts`): for `youtube.com` `https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F`, for every other site the video page itself, or `https://{site}/` when the page belongs to another site (the embedded case). With profiles, a normal tab can be opened while private browsing is on. On a fallback WebView with private browsing on, the button shows step 2's message instead.
6. When the screen is back in front, it calls `signInStatus(site)` again. With a sign-in now found it shows **Try again with my sign-in** (filled) instead of step 4's buttons.
7. A read with your sign-in that the site still refuses ends on `SITE_SIGN_IN_REFUSED`: **Sign in in Maglev's browser** and **Close**. One that YouTube blocks while the sign-in looks valid ends on `SITE_BLOCKED_WITH_SIGN_IN`: **Try again** and **Close**, never "sign in again".

The background job's notification (`VideoJobs`) for `SITE_NEEDS_LOGIN` gets the action **Sign in**, which opens Download options for the link (`maglev://download-options?url=`), where steps 2 to 7 run. A new `ErrorStep.SIGN_IN` in `QuickShareText.kt` and `'signIn'` in `VideoSiteErrorStep` carry it.

### Download options

A **Sign-in** row with two chips, **Don't use** and **Use my sign-in**, shown when `signInStatus` says a sign-in is there, the site is in the list, or the read used one. It starts on **Use my sign-in** when the read used one (the answer's `signIn.used`) or the site is set to Every time. Changing it reads again with `signIn: "off"` or `"on"` and `fresh: true`. The caption names the source: "Uses your youtube.com sign-in from Maglev's browser." or "… from your cookies file."

### The Quick card, its background job, the playlist queue

They read with `signIn: "auto"`, so a site in the list works with no tap. A job written to disk keeps `signIn` as `"auto"` or `"off"` only (decision 14); a Download options read with `"on"` is saved as `"auto"`. A playlist queue keeps one `signIn` (`"auto"` or `"off"`) and `usedSite` (the site the playlist read used a sign-in for, or null) for all its entries. After Android closes Maglev, the job or queue reads again and the Kotlin site list decides, with no JS.

Choose videos, when the playlist read used your sign-in and that site isn't in the list, shows `queueNeedsList` and the switch `nextTimeToo` above Start, on by default. With the switch off, entries that need a sign-in end on `SITE_NEEDS_LOGIN`.

What each code does:

| Code | Queue entry | Queue | Job notification |
|---|---|---|---|
| `SITE_NEEDS_LOGIN` | Fails with the code | Goes on | Title "Sign-in needed", action **Sign in** (Download options) |
| `SITE_SIGN_IN_REFUSED` | Fails with the code | Goes on | Title "Sign-in didn't work", action **Sign in** (Download options) |
| `SITE_BLOCKED_WITH_SIGN_IN` | Fails with the code | Goes on | Title "YouTube blocked it", action **Try again** |
| `SITE_RATE_LIMITED` | Fails with the code | Stops adding: every entry left gets `stopped`; the queue notice is the code's message | Title "Too many videos for now", no action |
| `SIGN_IN_PRIVATE` | Fails with the code | Stops adding (every later entry of the site would fail the same way) | Title "Private browsing is on", action **Open settings** (Privacy and site data) |
| `SIGN_IN_MISSING` | Fails with the code | Stops adding | Title "Not signed in", action **Sign in** (Download options) |
| `SIGN_IN_FILE_UNREADABLE` | Fails with the code | Stops adding | Title "Cookies file can't be opened", action **Open settings** (Sites that use your sign-in) |
| `SIGN_IN_UNAVAILABLE` | Fails with the code | Goes on (it can be temporary) | Title "Couldn't use your sign-in", action **Try again** |

A queue's summary line on Transfers counts failed entries by code ("3 need a sign-in").

### Settings → Video sites → Sites that use your sign-in

- Video sites gets a card with **Sites that use your sign-in** (caption: "None yet", "youtube.com" or "youtube.com and 2 more"), which opens `app/settings/video-sites-sign-in.tsx`.
- That page: an intro line, one row per site, **Add a site**, and a **Cookies file** card.
- A site row's title is the site. Its caption is the mode and the source, then the status: "When a video needs it · Maglev's browser · Signed in".
- Tapping a site opens a sheet (`components/settings/SignInSiteSheet.tsx`). It has two chip groups: **Use my sign-in** (When a video needs it / Every time; for `youtube.com` only When a video needs it, shown as a caption, not chips) and **Sign-in from** (Maglev's browser / Cookies file; Cookies file is disabled when the file doesn't cover the site). Below them: **Sign in in Maglev's browser** and **Remove**. Each change calls `signInSetSite` at once; there is no Save button.
- **Remove** asks: "Stop using your sign-in on {site}?" with **Stop using it**, **Stop, and sign out in Maglev's browser** and **Cancel**. For `youtube.com` the sign-out caption says it also signs you out of Google in Maglev's browser.
- **Add a site** opens the same sheet with a **Site** text field first ("youtube.com", or a link: Kotlin keeps the site part). The sheet's **Add** button calls `signInSetSite` and closes it. Adding a site that is already in the list opens its entry instead of making a second one.
- The **Cookies file** card holds **Import a cookies file** and the help line `importCaption`. Once a file is imported, a **Cookies file** row shows what it covers and when it was imported. Tapping that row opens `components/settings/CookiesFileSheet.tsx`, with one line per site (each with **Remove from the file**), **Replace with another file** and **Remove the file**. When the file can't be decrypted, the row says `fileUnreadable` and the sheet offers **Import again** and **Remove the file**.
- Import uses `expo-document-picker` with `copyToCacheDirectory: false`, so no copy of the file is left in the app's cache, and hands the `content://` address to `signInImportCookies`. Kotlin refuses any other scheme.

## Copy

All copy lives in `constants/copy.ts` under `signInCopy` (TS) and in `QuickShareText.kt` for the card and notifications (Kotlin). `{site}` is the site.

| Key | Text |
|---|---|
| `useMySignIn` | Use my sign-in |
| `tryAgainWithSignIn` | Try again with my sign-in |
| `signInInBrowser` | Sign in in Maglev's browser |
| `nextTimeToo` | Use my sign-in on {site} next time too |
| `queueNeedsList` | Some of these videos need your sign-in. Maglev uses it only for sites in Sites that use your sign-in. |
| `privateOn` | Turn off private browsing to use your sign-in from Maglev's browser. |
| `openSettings` | Open settings |
| `optionsRow` | Sign-in |
| `optionsDontUse` / `optionsUse` | Don't use / Use my sign-in |
| `optionsFromBrowser` | Uses your {site} sign-in from Maglev's browser. |
| `optionsFromFile` | Uses your {site} sign-in from your cookies file. |
| `settingsRow` | Sites that use your sign-in |
| `settingsRowNone` | None yet |
| `pageIntro` | When a video needs you to be signed in, Maglev reads it with your sign-in for that site. Only that site's cookies go to the reader, only for that read, and they are deleted right after. |
| `modeLabel` | Use my sign-in |
| `modeNeeded` / `modeAlways` | When a video needs it / Every time |
| `modeYouTubeOnly` | Only when a video needs it. YouTube may block an account that downloads a lot. |
| `sourceLabel` | Sign-in from |
| `sourceBrowser` / `sourceFile` | Maglev's browser / Cookies file |
| `statusSignedIn` | Signed in |
| `statusNotSignedIn` | Not signed in |
| `statusFound` | Sign-in saved in Maglev's browser |
| `statusNothing` | Nothing saved for this site |
| `statusStale` | Your sign-in stopped working. Sign in again. |
| `statusPrivate` | Waiting for private browsing to end |
| `statusFileUnreadable` | Your cookies file can't be opened |
| `addSite` | Add a site |
| `siteField` | Site |
| `siteBad` | That isn't a site Maglev can use your sign-in on. Try something like youtube.com. |
| `removeTitle` | Stop using your sign-in on {site}? |
| `removeKeep` | Stop using it |
| `removeSignOut` | Stop, and sign out in Maglev's browser |
| `removeSignOutCaption` | Also removes {site}'s cookies from Maglev's browser. |
| `removeSignOutCaptionGoogle` | Also signs you out of YouTube and Google in Maglev's browser. |
| `fileCard` | Cookies file |
| `importRow` | Import a cookies file |
| `importCaption` | A cookies.txt file exported from a computer browser. Maglev keeps it encrypted on this phone, never backs it up, and gives the reader only the cookies of the site it reads. |
| `fileCovers` | Covers {list}. Imported {date}. |
| `imported` | Imported cookies for {n} sites. |
| `replaceAsk` | Replace the cookies file you imported before? |
| `replace` / `removeFile` / `removeFromFile` / `importAgain` | Replace with another file / Remove the file / Remove from the file / Import again |
| `fileUnreadable` | Your cookies file can't be opened on this phone any more. Import it again. |
| `ytRisk` | YouTube may block an account that downloads a lot. Use your sign-in only for videos that need it. |
| `ytRotation` | For YouTube, export from a private window: sign in, go to youtube.com/robots.txt in the same tab, export, then close the window. Otherwise YouTube signs the copy out. |

`{list}` is up to three sites, then "and {n} more". `{date}` is the short date (`2 Dec`). `ytRisk` shows under the switch in step 3 and in the site sheet for `youtube.com`. `ytRotation` shows under `importCaption` always, in the import result when the file covers `youtube.com`, and in the Cookies file sheet.

## Settings and their search entries

| Setting | Stored | Reaches | settingsIndex entry |
|---|---|---|---|
| A site in the list, its mode and source | `signin/sites.json` (Kotlin) | `VideoSites.resolve` reads it at every read, foreground or headless | `video-sites-sign-in` "Sites that use your sign-in", page `video-sites`, keywords: sign in, signed in, login, log in, account, cookies, private video, age-restricted, age, members, members-only, bot, confirm, youtube, instagram |
| Add a site | same | same | `video-sites-sign-in-add` "Add a site", page `video-sites-sign-in`, page title "Sites that use your sign-in", keywords: sign in, login, account, site, cookies, add |
| The imported cookies file | `signin/cookies.enc` (Kotlin) | `SignInCookies.collect` | `video-sites-cookies-import` "Import a cookies file", page `video-sites-sign-in`, keywords: cookies, cookies.txt, netscape, export, computer, desktop, browser extension, file, import, sign in, login; and `video-sites-cookies-file` "Cookies file", same page, keywords: cookies, cookies.txt, remove, replace, sites. This entry points at the **Cookies file card**, which is always there, not at the row that exists only after an import. |
| Download options' Sign-in row | per read only; a saved job keeps `auto` or `off` | the read of that download | none: not a Settings page |

`scripts/test-settings-coverage.js` gets one `ALLOW` line for the per-site rows: `"video-sites-sign-in: s.site": "one row per site in the list"`. The two sheets live in `components/settings/`, so their chip groups are not Settings rows.

## Bridge

All new functions are `AsyncFunction`s in `MaglevEngineModule.kt` (a new `signInFunctions()` part, like `videoSitesFunctions()`), resolve an `EngineResult`, run off the main thread, and never return a cookie name or value. The mock engine answers `VIDEO_SITES_UNAVAILABLE`.

### Changed

| Function | Change |
|---|---|
| `videoSitesResolve(url, readId?, fresh?, signIn?)` | `signIn`: `"auto"` (default), `"on"` or `"off"`. The answer gains `signIn` (below). |
| `videoSitesOptions(url, readId, takeOver?, fresh?, since?, signIn?)` | Same. A take-over keeps the card's read as it is; a different `signIn` is a new read. |
| `videoSitesResolvePlaylist(url, start?, readId?, signIn?)` | Same. Private playlists need it. |
| `videoSitesSubtitles(url, languages, downloadId, signIn?)` | Same (`"auto"` or `"off"`); the subtitles read follows the site list. |
| `videoQueueStart(queue)` | `queue.signIn` (`"auto"` or `"off"`) and `queue.usedSite`, kept with the queue on disk. |

The read answer: `{ ok: true, json, readAt?, signIn: SignInUse }`:

```ts
type SignInUse = {
  used: boolean;                       // the answer came from a read with your sign-in
  site: string;                        // "youtube.com"
  source: 'browser' | 'file' | null;   // null when not used
  stale: boolean;                      // yt-dlp warned that YouTube's account cookies are no longer valid
};
```

**Joining and caching.** A read that is still running is joined when its **join key** matches: `url + "\u0000" + mode + "\u0000" + startSource`, where `startSource` is decided when the read starts: `off` → `-`; `on` → the source chosen for the site; `auto` → the source when the list says Every time, else `-`. An `auto` read that then reads again with a sign-in (the site asked) starts a new `Read` with its own join key (`on`). The **cache key** is what was actually used: `url + "\u0000" + (used ? source : "-")`. A read with a sign-in is cached only in `signin/reads/` (see [Files](#files)).

### New

| Function | Answer | Errors |
|---|---|---|
| `signInStatus(siteOrUrl)` | `SignInStatus` | `SIGN_IN_BAD_SITE` |
| `signInSites()` | `{ sites: SignInSite[], file: CookiesFileInfo \| null }` | none |
| `signInSetSite(siteOrUrl, mode, source)` | `{ site }`; adds the site or changes its one entry in place. `mode`: `"needed"` or `"always"` (`"always"` is refused for `youtube.com` with `INVALID_ARGUMENT`); `source`: `"browser"` or `"file"`. Empties the read cache of reads with a sign-in. | `SIGN_IN_BAD_SITE`, `INVALID_ARGUMENT` |
| `signInRemoveSite(site, signOut)` | `{ signedOut }`: how many cookie names were expired. With `signOut`, the cookies of the site and of its auth domains in the Default jar are expired the way `clearCookies` does it (each host the jar has cookies for under them, host-only and `Domain=` forms, `/` and each directory). Empties the read cache of reads with a sign-in. | none |
| `signInImportCookies(contentUri)` | `{ sites: string[], cookies: number, skipped: number }`. Replaces any earlier file; a site in it that is already in the list keeps its entry. | `COOKIES_FILE_UNREADABLE`, `COOKIES_FILE_TOO_BIG`, `COOKIES_FILE_JSON`, `COOKIES_FILE_NOT_NETSCAPE`, `COOKIES_FILE_EMPTY`, `SIGN_IN_UNAVAILABLE` (Keystore refused) |
| `signInRemoveCookies(site?)` | `{ file: CookiesFileInfo \| null }`. A site removes its lines; null removes the file. A listed site whose source was `file` and is no longer covered falls back to `browser`. | `SIGN_IN_UNAVAILABLE` |
| `browserPrivateIsolation()` | `{ profiles: boolean }`: true when private views get their own profile. `privateSession.wipe` skips its per-host wipe when true (private cookies never reach the Default jar), which ends today's "a private visit signs you out" problem. | none |

```ts
type SignInStatus = {
  site: string;
  listed: { mode: 'needed' | 'always'; source: 'browser' | 'file' } | null;
  browser: { found: boolean; signedIn: boolean | null; available: boolean };  // available: GET_COOKIE_INFO
  file: { covers: boolean; unreadable: boolean };
  privateActive: boolean;                                 // the fallback marker is set
};
type SignInSite = {
  site: string; mode: 'needed' | 'always'; source: 'browser' | 'file';
  browserFound: boolean; signedIn: boolean | null; fileCovers: boolean; stale: boolean; addedAt: number;
};
type CookiesFileInfo = { importedAt: number; sites: string[]; cookies: number; unreadable: boolean };
```

`signedIn` is known only for `youtube.com`: true when the Default jar holds `LOGIN_INFO` and one of `SAPISID`, `__Secure-1PAPISID`, `__Secure-3PAPISID` for `.youtube.com`, the check yt-dlp makes (`_has_auth_cookies` in `yt_dlp/extractor/youtube/_base.py`). It looks only at `youtube.com` cookies, because those are the ones a read sends. For every other site it is null, and the screens say "Sign-in saved in Maglev's browser" or "Nothing saved for this site", never "Signed in".

The private cleanup is Kotlin's own (see [Private browsing](#private-browsing-kotlin)); there is no TS call for it, and `signInPrivateEpoch` / `signInPrivateCleared` from the first draft are gone.

No new events: the settings page and the error screens call `signInStatus` or `signInSites` when they come to the front.

## Error codes, messages and actions

Kotlin sends the message with `{site}` filled in and the site in `details.site`; `VIDEO_SITE_MESSAGES` holds the same text with "this site" for a missing message.

| Code | Sent by | Message | Buttons |
|---|---|---|---|
| `SITE_NEEDS_LOGIN` | Kotlin (yt-dlp) | This site only shows the video to signed-in people. | See [A read needs a sign-in](#a-read-needs-a-sign-in): Use my sign-in + Sign in in Maglev's browser, or Sign in in Maglev's browser + Paste another link |
| `SITE_SIGN_IN_REFUSED` | Kotlin (yt-dlp) | {site} didn't take your sign-in for this video. Sign in again in Maglev's browser, or check that your account can watch it. | Sign in in Maglev's browser, Close |
| `SITE_BLOCKED_WITH_SIGN_IN` | Kotlin (yt-dlp) | YouTube blocked this video even with your sign-in. Signing in again won't help; YouTube sometimes wants more than Maglev can send. Try again later. | Try again, Close |
| `SITE_RATE_LIMITED` | Kotlin (yt-dlp) | YouTube is limiting this account or connection for up to an hour. Try again later. | Close |
| `SIGN_IN_PRIVATE` | Kotlin | Turn off private browsing to use your sign-in from Maglev's browser. | Open settings, Close |
| `SIGN_IN_MISSING` | Kotlin | Maglev's browser isn't signed in to {site}. / Your cookies file has nothing for {site}. | Sign in in Maglev's browser, Close |
| `SIGN_IN_FILE_UNREADABLE` | Kotlin | Your cookies file can't be opened on this phone any more. Import it again. | Open settings, Close |
| `SIGN_IN_UNAVAILABLE` | Kotlin | Maglev couldn't use your sign-in just now. Try again. | Try again, Close |
| `SIGN_IN_BAD_SITE` | Kotlin | That isn't a site Maglev can use your sign-in on. Try something like youtube.com. | (inline under the field) |
| `COOKIES_FILE_UNREADABLE` | Kotlin | Maglev couldn't open that file. | (toast) |
| `COOKIES_FILE_TOO_BIG` | Kotlin | That file is too big for a cookies file. | (toast) |
| `COOKIES_FILE_JSON` | Kotlin | This is a JSON cookies file. Export it as cookies.txt (Netscape format) instead. | (toast) |
| `COOKIES_FILE_NOT_NETSCAPE` | Kotlin | This isn't a cookies.txt file. Export it in Netscape format. | (toast) |
| `COOKIES_FILE_EMPTY` | Kotlin | That file has no cookies Maglev can use. They may have run out. | (toast) |

`SIGN_IN_UNAVAILABLE` covers: `GET_COOKIE_INFO` not supported, a temporary Keystore error (`KeyStoreException`, `ProviderException`, an I/O error), a site over the cookie cap with no auth-name entry, and an unexpected failure while collecting. Open settings for `SIGN_IN_PRIVATE` goes to Settings → Browser → Privacy and site data; for `SIGN_IN_FILE_UNREADABLE` to Sites that use your sign-in.

The card's titles (`QuickShareText.errorTitle`): `SITE_SIGN_IN_REFUSED` "Sign-in didn't work", `SITE_BLOCKED_WITH_SIGN_IN` "YouTube blocked it", `SITE_RATE_LIMITED` "Too many videos for now", `SIGN_IN_PRIVATE` "Private browsing is on", `SIGN_IN_MISSING` "Not signed in", `SIGN_IN_FILE_UNREADABLE` "Cookies file can't be opened", `SIGN_IN_UNAVAILABLE` "Couldn't use your sign-in". The lock icon goes with all of them except `SITE_RATE_LIMITED` and `SITE_BLOCKED_WITH_SIGN_IN` (clock).

### How Kotlin tells them apart (`VideoSites.classify(stderr, use)`)

The text is first scrubbed (`SignInRedact.scrub`, below), then split into lines. `errors` = the lines starting with `ERROR:`; when there are none (a crash with no yt-dlp line), the whole text. `warnings` = the lines starting with `WARNING:`. `classify` looks only at `errors`. In this order:

1. `unsupported url` → `SITE_NOT_SUPPORTED`; no-video hints → `SITE_NO_VIDEO`; DRM hints → `SITE_PROTECTED` (as today).
2. `rate-limited by youtube` → `SITE_RATE_LIMITED`. yt-dlp: "…has been rate-limited by YouTube for up to an hour."
3. `--cookies` → sign-in. This is yt-dlp's own hint, appended by `raise_login_required` (`_login_hint`: "Use --cookies-from-browser or --cookies for the authentication") and by the YouTube extractor to every playability reason containing "sign in" (`_youtube_login_hint`). It covers "Sign in to confirm you're not a bot", "Sign in to confirm your age", "Private video. Sign in if you've been granted access to this video" and "This video is only available for registered users". It is checked before the unavailable hints, so a private video now offers your sign-in; a removed video has no such hint and stays `SITE_UNAVAILABLE`.
4. The unavailable hints → `SITE_UNAVAILABLE`; the upcoming hints → `SITE_UPCOMING` (as today).
5. The remaining login hints (`login`, `log in`, `sign in`, `members-only`, `join this channel`, `confirm your age`, `age-restricted`) → sign-in. The bare word `cookies` is removed from `LOGIN_HINTS`.
6. Anything else → `SITE_FAILED` (`VIDEO_SITES_OUTDATED` on the built-in copy, as today).

"Sign-in" then becomes:

- `SITE_NEEDS_LOGIN` when the read used no sign-in.
- `SITE_BLOCKED_WITH_SIGN_IN` when the read used one, the site is `youtube.com`, the lines sent hold yt-dlp's auth cookies (`LOGIN_INFO` and a `SAPISID`), `warnings` has no `account cookies are no longer valid`, and the error is not about the account (no `members-only`, `join this channel`, `private video`, `granted access`).
- `SITE_SIGN_IN_REFUSED` otherwise.

The site is the extractor's site (see [Sites, aliases and extractors](#sites-aliases-and-extractors)), sent as `details.site`.

**Stale.** After a read with a sign-in, success or failure, `warnings` holding `account cookies are no longer valid` (yt-dlp: "The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.") sets `signIn.stale: true` and the site's `stale` flag, until a later read with a sign-in has no such warning. `SITE_SIGN_IN_REFUSED` sets it too.

**Unit table** (in the existing `modules/maglev-engine/android/src/test/java/com/maglev/engine/videosites/VideoSitesTest.kt`, written with PR A, not now):

| stderr | used sign-in | Expected |
|---|---|---|
| `ERROR: [youtube] x: Sign in to confirm your age. … Use --cookies-from-browser or --cookies …` | no | `SITE_NEEDS_LOGIN`, site `youtube.com` |
| the same | yes, auth cookies present, no rotation warning | `SITE_BLOCKED_WITH_SIGN_IN` |
| the same, plus `WARNING: [youtube] The provided YouTube account cookies are no longer valid …` | yes | `SITE_SIGN_IN_REFUSED`, stale |
| `WARNING: [youtube] … cookies are no longer valid …` then `ERROR: [youtube] x: Requested format is not available` | yes | `SITE_FAILED` (not a sign-in), stale |
| `WARNING: … sign in …` then `ERROR: unable to download video data: HTTP Error 403: Forbidden` | yes | `SITE_FAILED` |
| `ERROR: [youtube] x: Private video. Sign in if you've been granted access … --cookies …` | no | `SITE_NEEDS_LOGIN` |
| `ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader` | no | `SITE_UNAVAILABLE` |
| `ERROR: [generic] … ` then embedded `ERROR: [youtube] x: Sign in to confirm … --cookies …` | no | `SITE_NEEDS_LOGIN`, site `youtube.com` |
| `ERROR: [instagram] x: … login required … --cookies …` | no | `SITE_NEEDS_LOGIN`, site `instagram.com` |
| `ERROR: [youtube] x: This video is only available to members … join this channel …` | yes | `SITE_SIGN_IN_REFUSED` |
| `ERROR: [youtube] x: … has been rate-limited by YouTube for up to an hour` | either | `SITE_RATE_LIMITED` |
| a stderr whose only mention of cookies is in a `WARNING:` line, with an `ERROR:` network failure | no | `SITE_FAILED` |

## How a read uses a sign-in (Kotlin)

No `CookieManager` call is ever made while holding `SignInFiles.lock`, and nothing under the lock waits for the main thread. `EngineHost`'s start calls `CookieManager.getInstance()` once on the main thread (a warm-up), so that later calls from worker threads in a headless start never need the main thread to start WebView.

1. `PrivateMarker.forRead(context)`, under the lock, for the browser source: reads `private.json` and returns `{epoch, dirty}`. With `dirty` the read ends at once on `SIGN_IN_PRIVATE`.
2. `SignInCookies.collect(context, site, source)`, holding no lock:
   - **Browser:** requires `WebViewFeature.isFeatureSupported(GET_COOKIE_INFO)`, else `SIGN_IN_UNAVAILABLE`. Calls `CookieManager.getInstance().flush()` (the Default profile's jar; never `ProfileStore.getProfile` on a private name, which would block deleting it). Then, for each of the page URL (scheme, host and path only), `https://{site}/`, `https://www.{site}/`, `https://m.{site}/` and the site's extra URLs, `CookieManagerCompat.getCookieInfo(CookieManager.getInstance(), u)`. Each string is `name=value; domain=…; path=…; expires=…; secure; httponly; samesite=…`. Keep the first of each (domain, path, name).
   - **File:** decrypts `cookies.enc` and keeps the lines whose domain is the site or a subdomain. `AEADBadTagException`, `KeyPermanentlyInvalidatedException` or a missing key: deletes `cookies.enc`, sets `unreadable: true` in `cookies.json`, ends on `SIGN_IN_FILE_UNREADABLE`. Any other Keystore or I/O error: `SIGN_IN_UNAVAILABLE`, the file is kept.
   - **Filter:** keep a cookie only when its domain without the leading dot equals the site or ends with `.{site}`. Drop a cookie whose name is empty or whose name or value has a tab, CR or LF (it can't be written as one Netscape line). Drop one whose expiry has passed.
   - **Cap: 500 cookies.** Over it, the site's auth cookie names are kept first, then the rest by most specific domain and longest path until 500. A site with no auth-name entry that is over the cap ends on `SIGN_IN_UNAVAILABLE` rather than dropping cookies at random.
3. **Netscape line** (tab-separated, LF, one header line `# Netscape HTTP Cookie File`): `domain`, `TRUE` if the domain starts with `.` else `FALSE`, `path` (default `/`), `TRUE` if `secure` else `FALSE`, expiry in epoch seconds (the HTTP date parsed, `0` when there is none), `name`, `value`. An `httponly` cookie's line starts with `#HttpOnly_`, which yt-dlp reads (`YoutubeDLCookieJar._HTTPONLY_PREFIX`). SameSite and Partitioned have no field in the format and are dropped. Maglev writes only lines it built itself, so yt-dlp's "skipping cookie file entry" warning, which prints the whole line with its value, can't fire.
4. `SignInFiles.reserve` → `write(…, epoch)` → yt-dlp → `release` (see [Files](#files)). `write` refuses for the browser source unless the marker is still clear **and** the epoch is the one step 1 returned. The request gets `--cookies <absolute path>`. A read with a sign-in leaves out `--no-warnings`, so the rotation warning reaches stderr; everything else is as today. The cookies go to yt-dlp only through the file path, never on the command line (`--add-header Cookie:` would put them in the process list and in `YoutubeDLResponse.command`).
5. `--cookies-from-browser` is not used. It reads a desktop browser's profile folder (Chrome, Firefox and others); Maglev's WebView is not one of them, and on Android there is no such profile to read.

### Redaction (`SignInRedact.scrub(text, values)`)

youtubedl-android throws `YoutubeDLException(err)` with yt-dlp's whole stderr as the message. Every message and stderr from a read with a sign-in is scrubbed before anything else sees it: each cookie value of 4 or more characters is replaced by `…`, and any line starting with a cookie domain from the file is removed. A read with a sign-in never calls `Log.*` with yt-dlp's text, only with its code. The existing logs that print `t.message` (`PlaylistQueue`, `VideoJobs`, `QuickVideoFlow`) stay safe only while every exception that reaches them is a `VideoSitesException` with fixed text; PR A never lets a raw `YoutubeDLException` reach them. `DebugLogRedactor` already removes `Cookie:` and `Set-Cookie:` header values; nothing new reaches it.

### Private browsing (Kotlin)

**With profiles** (`WebViewFeature.isFeatureSupported(MULTI_PROFILE)`):

- `MaglevBrowserView` creates each private WebView and calls `WebViewCompat.setProfile(webView, name)` on the main thread before anything else touches it (no `loadUrl`, no `evaluateJavascript`). `name` is `private-<process id>-<n>`, a new `n` each time the number of private views goes from 0 to 1, so a later private session in the same process starts empty.
- When the `privateMode` prop changes on a view that has already loaded a page, the view builds a new WebView (the path the renderer-crash recovery already uses) with the right profile and loads the current address in it.
- If `setProfile` throws, that view is not used for private browsing: it falls back to the marker (below) before it loads anything.
- `PrivateProfiles.sweep`, at `EngineHost`'s start before any WebView exists in the process: `ProfileStore.getInstance().getAllProfileNames()`, then `deleteProfile(name)` for every name starting with `private-`. A throw (a living WebView uses it, or it was loaded) leaves it for the next start.
- `privateSession.wipe` skips its per-host wipe (`browserPrivateIsolation().profiles`).

**Fallback** (no `MULTI_PROFILE`, or a view whose `setProfile` threw): `private.json` is `{epoch, dirty}` and Kotlin keeps a live count of private views in memory.

| Step | Function (under `SignInFiles.lock` unless said) | What it does |
|---|---|---|
| Mark | `PrivateMarker.mark`, from creating a private view (or `setPrivateMode(true)`), before any page loads | count + 1, `epoch + 1`, `dirty = true`, written and synced. Writes only; waits on nothing else. |
| Unmark | `PrivateMarker.unmark`, from `setPrivateMode(false)` and the view's destroy | count − 1. At 0 with `dirty`, starts the cleanup. |
| Begin | `PrivateMarker.beginCleanup`, at count 0 with `dirty`, and at `EngineHost`'s start with `dirty` | Returns a token (the epoch) only when the count is 0, else none. Then posts the removal to the main thread. |
| Remove | `BrowserData.clear(cookies = true)` on the main thread, no lock | `CookieManager.removeAllCookies`, then `flush`. Signs you out of every site in Maglev's browser. |
| Clear | `PrivateMarker.clear(token)`, in the removal's callback | `dirty = false` only with a token, a count of 0, and the epoch still equal to the token. |

`signInStatus.privateActive` is `dirty`. Settings → Browser → Privacy and site data on such a phone says, under Private browsing: "On this phone, turning private browsing off also signs you out of every site in Maglev's browser."

## Files

Everything sits in `noBackupFilesDir/signin/` (mode 0700). Auto Backup and device transfer always skip `noBackupFilesDir`.

| Path | What | Lifetime |
|---|---|---|
| `sites.json` | `{v:1, sites:[{site, mode, source, stale, addedAt}]}`, one entry per site, written to a temp file and renamed | Until you remove the site |
| `cookies.enc` | The imported lines, AES-256-GCM (12-byte IV then ciphertext and tag, as `DebridTokenStore.pack`), key `maglev_signin` in the Android Keystore | Until you remove or replace it; deleted only on `AEADBadTagException`, `KeyPermanentlyInvalidatedException` or a missing key |
| `cookies.json` | `{importedAt, sites, cookies, unreadable}` (no values) | With `cookies.enc`; kept with `unreadable: true` after the file was deleted as unreadable, until you import again or remove it |
| `private.json` | `{epoch, dirty}`, the fallback private marker | `dirty` until a full cleanup clears it for the current epoch |
| `run.json` | The ledger: `[{name, proc, at}]`, synced on each change | Until its read releases, or a sweep |
| `run/<128-bit random hex>.txt` | The cookies file of one read, 0600 (`Os.chmod(path, 384)`, octal 600, right after creating it and before any byte is written) | From `write` to `release`; at most until the next sweep |
| `reads/` | The read cache for reads with a sign-in (same format as `files/video-reads/`) | 30 minutes, as today; emptied when the site list, a source or the file changes |

### One read's file, step by step (each one function under `SignInFiles.lock`)

| Step | Function | What it does |
|---|---|---|
| Check | `PrivateMarker.forRead(context): {epoch, dirty}` | Browser source only. `dirty` → `SIGN_IN_PRIVATE`. |
| Reserve | `SignInFiles.reserve(context): String` | Sweeps first. Picks a fresh name, appends `{name, proc, at}` to `run.json`, syncs it (`FileOutputStream.fd.sync()`), and only then returns the name. `proc` is this process's random id (the same idea as `VideoJobs.PROC`). |
| Write | `SignInFiles.write(context, name, lines, source, epoch)` | For `source == browser`, reads `private.json`; unless `dirty` is false and the epoch equals the one Check returned, writes nothing and throws `SIGN_IN_PRIVATE`. Otherwise creates the file, chmods it 0600, writes the lines and closes it. |
| Release | `SignInFiles.release(context, name)` | In the read's `finally`: deletes the file, then removes the record and syncs `run.json`. |
| Sweep | `SignInFiles.sweep(context)` | From `EngineHost`'s start and from every `reserve`: lists `run/` and deletes every file whose name is not in a record with this run's `proc`, then drops the records of other runs. |

A record with no file (killed between Reserve and Write, or between Release's two deletes) costs nothing: the sweep removes it. A file yt-dlp writes back after its record is gone is deleted by the next sweep (model rule `SweepFindsEveryFile`). A running read's file always has a record of this run, so no sweep deletes it (`LiveFileKept`).

## YouTube

yt-dlp's wiki ([Extractors → Exporting YouTube cookies](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)) says two things:

- "By using your account with yt-dlp, you run the risk of it being banned (temporarily or permanently). Be mindful with the request rate and amount of downloads you make with an account. Use it only when necessary, or consider using a throwaway account." And the note: cookies are "only necessary for content that requires an account to access, such as private playlists, age-restricted videos and members-only content".
- "YouTube rotates account cookies frequently on open YouTube browser tabs as a security measure." To export cookies that keep working, sign in in a private window, open `https://www.youtube.com/robots.txt` in that same tab, export, then close the private window "so that the session is never opened in the browser again".

What Maglev does:

1. **Recommended: sign in in Maglev's browser** (if check 3 passes). Maglev never exports a copy: each read gets the jar's current cookies (decision 2). Rotation is what the browser does to keep its own copy current, and the browser *is* the source here, so a rotation in Maglev's browser is picked up by the next read. yt-dlp itself never rotates: rotation runs in the page's script, and yt-dlp only checks that the cookies still sign it in (`_request_webpage` → the "no longer valid" warning).
2. **A YouTube cookies file is allowed.** `ytRotation` (the robots.txt tip) shows under the import help, in the import result and in the file sheet. The stale flag ("Your sign-in stopped working. Sign in again.") shows when yt-dlp warns that the cookies were rotated.
3. **Account risk:** the only mode for `youtube.com` is When a video needs it (decision 8), `ytRisk` shows under the next-time switch and in the site sheet, and `SITE_RATE_LIMITED` says plainly when YouTube limits the account. The wiki's rate limits: about 300 videos an hour as a guest, about 2000 with an account ([Common YouTube Errors](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#this-content-isnt-available-try-again-later)).
4. **Cookies are not always enough.** YouTube may also want a PO token or a solved n-challenge, which Maglev doesn't send (see [What is not done](#what-is-not-done)). A read whose sign-in looks valid and still gets "Sign in to confirm…" ends on `SITE_BLOCKED_WITH_SIGN_IN`, which never tells you to sign in again. Phone check 4 records the exact yt-dlp line when this happens.
5. **Google's sign-in page in a WebView** is the gate at the top of this page. Google refuses OAuth ("Sign in with Google" on other sites) in embedded WebViews (`disallowed_useragent`). The YouTube sign-in at `accounts.google.com/ServiceLogin?service=youtube` is a first-party sign-in, which one open-source app reports working in an Android WebView in 2026; Seal and YTDLnis show no evidence either way.
6. **Sign out** expires `youtube.com` and its auth domains (decision 13), so YouTube can't sign itself back in from the Google session.

## Privacy rules and where each is enforced

| Rule | Where |
|---|---|
| Cookies are never logged | `SignInRedact.scrub` before `classify`; no `Log.*` of yt-dlp text on a read with a sign-in; no bridge function returns a cookie |
| Never in debug logs, crash reports or the share sheet | Same; error cards' Copy details use the fixed messages; `signInSites` reports names and counts only, and DebugLog's settings dump lists the number of sites, not their names |
| Never in backups | `signin/` is in `noBackupFilesDir`; `app_webview/` (the Default jar and the private profiles) is excluded in `plugins/withBackupRules.js` (both the `full-backup-content` and `data-extraction-rules` lists, domain `root`); the read cache with a sign-in is in `signin/reads/`, not `files/video-reads/`; Maglev's own settings backup doesn't include the list |
| Temp file 0600, app-private, deleted after the read | `SignInFiles.write`, `release` |
| Leftovers and written-back files swept | `SignInFiles.sweep` lists `run/` (model rules `SweepFindsEveryFile`, `LiveFileKept`) |
| Imported file in `noBackupFilesDir`, encrypted | `SignInStore` (decision 6) |
| Only the target site's cookies | `SignInCookies.collect` filter (decision 4) |
| Private browsing cookies never used | Private profiles, Default-profile reads; fallback `PrivateMarker` + `SignInFiles.write` (model rules `NoPrivateCookiesUsed`, `MarkerTruthful`) |

## The model (`SignInFiles.tla`)

| Rule | In plain words |
|---|---|
| `NoPrivateCookiesUsed` | No cookies file ever holds a private session's cookies. |
| `SweepFindsEveryFile` | Every cookies file on disk is in the ledger, or was written back by yt-dlp since the last sweep, so the next sweep deletes it. |
| `LiveFileKept` | A running read's file is never deleted under it. |
| `MarkerTruthful` | While the fallback marker is clear, the Default jar holds no private cookies. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Bounds in every cfg: 2 reads, 1 kill, 2 private views opened, 1 open at a time, 2 private cookies.

| Design | What it did | Result |
|---|---|---|
| `SignInFiles.cfg` | Private views in their own profile; the sweep lists `run/` and keeps only this run's live records; yt-dlp may write a file back once after its read ends. | All rules hold in all 36,144 reachable states. |
| `Marker.cfg` | The fallback: marker on disk; checked before the jar read and again, with the epoch, before the write; a live view count; only a full cleanup with a token clears it. | All rules hold in all 314,431 reachable states. A run with 2 kills, 3 views opened and 2 open at a time also passes (2,060,082 states). |
| `FileFirst.cfg` | The file is written, then recorded. | `SweepFindsEveryFile` breaks in 3 steps: a file on disk that nothing recorded. |
| `SweepAll.cfg` | The sweep deletes every file in `run/`. | `LiveFileKept` breaks in 5 steps: a sweep from another read's reserve deletes a running read's file. |
| `LedgerSweep.cfg` | The sweep deletes only what older runs recorded (the first draft). | `SweepFindsEveryFile` breaks in 7 steps: a read releases, yt-dlp writes its file back, and the sweep never looks at it. |
| `MemoryMarker.cfg` | The private flag lives in memory. | `NoPrivateCookiesUsed` breaks in 7 steps: a private page sets a cookie, Android closes Maglev, and a headless read uses the jar. |
| `ClearAlways.cfg` | The cleanup clears the marker whatever happened meanwhile. | `NoPrivateCookiesUsed` breaks in 12 steps: a cleanup begins, a private view opens, its page sets a cookie after the removal, the view closes, the cleanup clears the marker, and a read uses the jar. |
| `NoViewCount.cfg` | No live view count. | `NoPrivateCookiesUsed` breaks in 9 steps: a private view is open when the cleanup begins, its page sets a cookie after the removal, the marker is cleared, and a read uses the jar. |
| `HostWipe.cfg` | Today's per-host wipe counts as the cleanup. | `NoPrivateCookiesUsed` breaks in 10 steps: a private page sets a cookie for a host the wipe never noted, the wipe clears the marker, and a read uses the jar. |
| `CheckOnWrite.cfg` | The jar is read without a marker check, and the write checks only the marker. | `NoPrivateCookiesUsed` breaks in 10 steps: a read takes private cookies, the private view closes, a cleanup clears the marker, and the write sees it clear. |

| Action | Code | Lock |
|---|---|---|
| `ForRead(p)` | `PrivateMarker.forRead` | `SignInFiles.lock` |
| `JarRead(p)` | `SignInCookies.collect` (`flush`, `getCookieInfo` on the Default profile) | none |
| `Reserve(p)` | `SignInFiles.reserve` (its sweep is the same lock section) | `SignInFiles.lock` |
| `Write(p)` | `SignInFiles.write` | `SignInFiles.lock` |
| `Release(p)` | `SignInFiles.release`, in `VideoSites.run` / `resolvePlaylist` / `fetchSubtitles`'s `finally` | `SignInFiles.lock` |
| `YtDlpWriteBack(p)` | yt-dlp's process saving its jar (no Maglev code) | none |
| `Sweep` | `SignInFiles.sweep` | `SignInFiles.lock` |
| `PrivateOn` | Profiles: `WebViewCompat.setProfile`. Fallback: `PrivateMarker.mark` | Fallback: `SignInFiles.lock` |
| `PrivatePage` | The WebView itself (no Maglev code): a private page sets a cookie | none |
| `PrivateOff` | `PrivateMarker.unmark` | `SignInFiles.lock` |
| `ProfileDelete` | `PrivateProfiles.sweep` (`ProfileStore.deleteProfile`) | main thread, no lock |
| `WipeBegin` | `PrivateMarker.beginCleanup` | `SignInFiles.lock` |
| `WipeEnd` | `CookieManager.removeAllCookies` in `BrowserData.clear` | main thread, no lock |
| `WipeClear` | `PrivateMarker.clear(token)` | `SignInFiles.lock` |
| `AndroidKills` | Android, no code: what the code must survive | |
| `Done` | Every read has ended; nothing more needs to happen | |

The model's private part covers the browser source only; the file source never reads the jar. A view that switches design mid-run (its `setProfile` threw) is the fallback design for that view.

## What is not done

- **File fetches with cookies.** A site whose file links themselves need cookies (rare: most send signed CDN links) still fails on the fetch with the link-download error. A follow-up can keep the per-format `cookies` field in memory and hand it to the downloader.
- **The browser's user agent for yt-dlp.** Some sites tie a sign-in to the browser that made it. yt-dlp's YouTube clients set their own user agents, so overriding it there would break reads. Not sent in 1.3.
- **Signing in from the Quick card itself.** The card opens Maglev's browser; it has no web view of its own.
- **Several accounts per site, and a separate sign-in session for Maglev's reader.** One jar, one sign-in per site.
- **Telling "signed in" from "has cookies" on sites other than YouTube.**
- **Exporting cookies** from Maglev.
- **PO tokens, the n-challenge solver and other YouTube workarounds.** A read they would fix ends on `SITE_BLOCKED_WITH_SIGN_IN`.
- **Cookies on a deeper path.** `getCookieInfo` is asked for `/`, the page's path and the extra URLs only, so a cookie set with a deeper `path=` on another page is missed. YouTube's sign-in cookies are on `/`.
- **Pasting a cookies file from the clipboard.** Import is by file only.
- **On WebViews without profiles,** ending private browsing signs you out of every site in Maglev's browser (the full cleanup). With profiles, private browsing no longer touches your normal sign-ins.

## Possible trims for 1.3

The review called these over-built for a first release. They stay in this spec; the owner decides.

- The **Sign-in from** chips for each site (one source per site could be picked automatically: the browser when it has cookies, else the file).
- **Remove from the file** for one site (Replace and Remove the file would remain).
- The **Every time** mode (already hidden for YouTube).
- The **stale** flag on sites other than YouTube (yt-dlp's rotation warning is YouTube's only).
- The **cookies-file import** as a whole, if check 3 passes: 1.3 could ship browser sign-in with profile isolation, the site list with the mode fixed to When a video needs it, and the error flow. If check 3 fails, the import is the main path and can't be trimmed.

(The `getCookie` fallback the review also listed is already dropped, decision 3.)

## Implementation, in three pull requests

Each has one owner and its own files. **A and B land together**: the `SITE_NEEDS_LOGIN` message and the new codes are mirrored between Kotlin (A) and `VIDEO_SITE_MESSAGES` plus `test-video-sites` (B), so one without the other fails CI's mirror checks. Merge them into `feature/video-sites-quick` back to back, or as one merge of a shared branch. **C depends on B's `constants/copy.ts`** (`signInCopy`), not only on B's types. The card's sign-in buttons and switch in A, and every screen in B and C, need the owner's approval of the mockups first (see the UI inventory the coordinator keeps). Phone check 3 runs before A starts.

**A. Kotlin engine** (`feature/video-sites-sign-in-engine`)

- New `videosites/signin/SignInFiles.kt`: `reserve`, `write`, `release`, `sweep`, and the `lock`.
- New `videosites/signin/PrivateMarker.kt`: `forRead`, `mark`, `unmark`, `beginCleanup`, `clear`, sharing `SignInFiles.lock`.
- New `browser/PrivateProfiles.kt`: the feature check, profile names, `sweep`.
- New `videosites/signin/SignInSites.kt`: the alias, `SHARED_HOSTS`, extractor, extra-URL, auth-name and auth-domain tables, and `siteOf` on top of `RegistrableHost.of`.
- New `videosites/signin/SignInCookies.kt`: `collect`, the `getCookieInfo` conversion, the filter and cap, the YouTube signed-in check, and `expire` (shared with `clearCookies`).
- New `videosites/signin/SignInStore.kt`: `sites.json`, `cookies.enc` and `cookies.json` (Keystore key spec, error sorting), the import parser (header, CRLF, `#HttpOnly_`, 7 fields, numeric expiry, 2 MB and 5000-line caps, JSON detection).
- New `videosites/signin/SignInRedact.kt`.
- `videosites/VideoSites.kt`: the `signIn` parameter on `resolve`, `resolvePlaylist` and `fetchSubtitles`; the join and cache keys; `signin/reads/`; `classify(stderr, use)` on `ERROR:` lines; the stale check on `WARNING:` lines; `details.site`; the new codes; the bare `cookies` hint removed. `VideoSitesTest.kt`: the unit table above.
- `videosites/VideoJobs.kt`, `PlaylistQueue.kt`, `SubtitleStaging.kt`: keep `auto`/`off` and `usedSite`; the per-code table.
- `share/QuickVideoFlow.kt`, `share/QuickShareText.kt`: the card's sign-in buttons, switch and copy; `ErrorStep.SIGN_IN`; the notification actions.
- `browser/MaglevBrowserView.kt`: `setProfile` before the first load, rebuilding the WebView when `privateMode` changes after a load, the fallback `mark`/`unmark`.
- `browser/BrowserData.kt`: the cleanup's callback calls `PrivateMarker.clear`.
- `MaglevEngineModule.kt`: `signInFunctions()`, `browserPrivateIsolation`, and the new parameters.
- `EngineHost.kt`: the `CookieManager` warm-up on the main thread, `PrivateProfiles.sweep`, `SignInFiles.sweep`, and the fallback cleanup when the marker is set.
- `plugins/withBackupRules.js`: exclude `app_webview/`.

**B. TS bridge and screens** (`feature/video-sites-sign-in-ui`)

- `modules/maglev-engine/src/MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts`: the functions and types above.
- `utils/videoSites.ts`: the new codes, messages and `'signIn'` step; `details.site`.
- New `utils/signIn.ts`: `signInPageFor`, status helpers.
- `constants/copy.ts`: `signInCopy`.
- `app/add-download.tsx`, `app/download-options.tsx`, `app/choose-videos.tsx`, `components/transfers/VideoWorkBanners.tsx`: the error flow, the Sign-in row, `queueNeedsList`.
- `utils/browser/privateSession.ts` / `privateHosts.ts`: skip the per-host wipe when `browserPrivateIsolation().profiles`.
- `components/browser/useTabs.ts`, `components/browser/TabWebView`: Sign in in Maglev's browser opens a normal tab.
- `app/settings/browser-privacy.tsx`: the fallback line under Private browsing.

**C. Settings and docs** (`feature/video-sites-sign-in-settings`, after B's copy and types merge)

- `app/settings/video-sites.tsx`: the row.
- New `app/settings/video-sites-sign-in.tsx`, `components/settings/SignInSiteSheet.tsx` and `components/settings/CookiesFileSheet.tsx`.
- `utils/settingsIndex.ts`: the four entries.
- `scripts/test-settings-coverage.js`: the `ALLOW` line.
- `handbook/feature-map.md`: the Video sites row and its model.

## Phone checks

On Android 16, with a release-signed build unless said. **Owner** marks a check that needs the owner to sign in with a personal account; the rest need no account or a throwaway one.

1. Share a YouTube age-restricted video while signed out. The card says "Sign-in needed" and offers Sign in in Maglev's browser.
2. On the add screen, the same link: Sign in in Maglev's browser opens a new tab at Google's YouTube sign-in page.
3. **Gate, before PR A. Owner.** In a debug build with the real `MaglevBrowserView` user agent, open `https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F` and sign in. Expected: Google accepts the sign-in and youtube.com shows the account. If Google refuses, write its exact words in the table at the top of this page; the cookies file becomes the main path.
4. **Owner.** Back on the add screen: Try again with my sign-in. The age-restricted video reads and downloads. Settings → Video sites → Sites that use your sign-in still says None yet (the switch was off). If it ends on "YouTube blocked it", copy the yt-dlp line from the debug log into the PR (the PO-token case).
5. **Owner.** Repeat with the switch on. `youtube.com` appears with "When a video needs it · Maglev's browser · Signed in". Sign in again in the browser and repeat: still one `youtube.com` row.
6. **Owner.** Share another age-restricted video. The card reads it with no tap, and Download finishes. Then share a normal video: it reads without your sign-in (Download options' Sign-in row shows Don't use).
7. **Owner.** A members-only or private video the account can't watch ends on "youtube.com didn't take your sign-in for this video".
8. **Owner.** Tap Download on the card for an age-restricted video, swipe Maglev away from recents while it reads, and open Maglev. The job finishes or fails with a reason. `run-as com.maglev ls no_backup/signin/run/` is empty after the start, and `run.json` has no record of the old run.
9. While a read with a sign-in runs, `run-as com.maglev ls -l no_backup/signin/run/` shows one file with `-rw-------`; it is gone when the read ends. The file holds only `youtube.com` lines (`run-as com.maglev cat` during a slow read).
10. Turn on private browsing, open youtube.com in a private tab and sign in there with a throwaway account. While that tab is open, with `youtube.com` in the list and Maglev's normal browser signed out of YouTube, share an age-restricted video. (Android 16's WebView supports profiles; the debug log's start line says `profiles: true`.) Expected: the read ends on "Not signed in", `run-as com.maglev ls no_backup/signin/run/` stays empty throughout, and no cookies file is ever written.
11. Turn on private browsing, open a private tab, swipe Maglev away, then share a video from a listed site (Maglev starts headless). With profiles: the read uses your normal sign-in, and `run-as com.maglev ls app_webview/` shows the old private profile gone after the start. On a fallback WebView: it ends on "Private browsing is on".
12. Import a desktop `cookies.txt` (Netscape) through Settings → Import a cookies file. The row lists its sites. `run-as com.maglev ls cache/` has no copy of it, and `no_backup/signin/cookies.enc` is not readable text.
13. Import a JSON cookies export and a random text file: each gives its own toast, and nothing is stored.
14. With a file covering `youtube.com` from a throwaway account, set `youtube.com`'s source to Cookies file and read an age-restricted video. It works; the import shows the robots.txt tip.
15. Remove `youtube.com` from the file. The site's source falls back to Maglev's browser, and its row shows that.
16. Remove `youtube.com` with "Stop, and sign out in Maglev's browser". Reload youtube.com in Maglev's browser: you are signed out, and accounts.google.com is signed out too. Other sites stay signed in.
17. Settings search: "cookies", "login", "age restricted" and "members" each find Sites that use your sign-in; "cookies.txt" finds Import a cookies file; "cookies file" lands on the Cookies file card before any import. Each opens and highlights its target.
18. `adb shell bmgr backupnow com.maglev` (or a Google backup check), then inspect: no `app_webview/`, no `no_backup/` content in the backup set.
19. Share the debug log after a failed read with a sign-in: no cookie value, no `run/` path content, and no site names from the list.
20. Any site via the any-site fallback that asks for a sign-in (for example an Instagram post): the same buttons appear, and Use my sign-in works after signing in to Instagram in Maglev's browser. **Owner** if it needs a personal account.
21. Cold start straight into a private tab (private browsing on, open Maglev from a shared link to the browser), then share a listed site's video so a headless read runs. Expected: the read never uses the private tab's cookies (profiles: it uses the normal sign-in; fallback: "Private browsing is on").
22. A read with your sign-in that fails for an unrelated reason (turn on airplane mode mid-read, or a format that isn't there) does not say "Sign-in didn't work".
23. **Owner.** After "Stop, and sign out" for `youtube.com`, open youtube.com and wait for the page to finish loading: still signed out (check 16, after a full load).
24. Lock the phone and let a background job with a file-source sign-in read. Expected: it reads with the file while locked.
25. With private browsing left on, trigger the sign-in error on a fallback WebView (or force the fallback in a debug build). Expected: Open settings goes to Privacy and site data; turning private browsing off and coming back, Try again with my sign-in works.
26. Kill Maglev with `adb shell am kill com.maglev` during a read with a sign-in, wait a minute, open Maglev, and `run-as com.maglev ls no_backup/signin/run/`. Expected: empty.
27. Share a third-party page with an embedded YouTube video that needs a sign-in. Expected: the error offers your sign-in on youtube.com, not on the third-party site.
28. **Owner.** With a cookies file from a browser that kept the YouTube session open, read until yt-dlp warns that the cookies were rotated. Expected: the site row shows "Your sign-in stopped working. Sign in again."
29. Build with a WebView that lacks `MULTI_PROFILE` if one can be installed (an older WebView APK on an emulator); otherwise force the fallback in a debug build. Turn private browsing off after a private session: Maglev's browser is signed out of every site, and `private.json` shows `dirty: false`.

## Sources

- Android `CookieManager.getCookie`: returns "the cookies as a string, using the format of the 'Cookie' HTTP request header" — https://developer.android.com/reference/android/webkit/CookieManager#getCookie(java.lang.String)
- Android `CookieManager.flush` — https://developer.android.com/reference/android/webkit/CookieManager#flush()
- Chromium WebView `CookieManager::GetCookie` and `GetCookieInfo`, both via `GetCookieListAsyncHelper` with `net::CookieOptions::MakeAllInclusive()` (HttpOnly included) — https://chromium.googlesource.com/chromium/src/+/main/android_webview/browser/cookie_manager.cc
- Chromium `CanonicalCookie::BuildCookieAttributesLine` (domain, path, expires, secure, httponly, partitioned, samesite) — https://chromium.googlesource.com/chromium/src/+/main/net/cookies/canonical_cookie.cc
- androidx.webkit `CookieManagerCompat.getCookieInfo`, added in 1.6.0, needs `WebViewFeature.GET_COOKIE_INFO` — https://developer.android.com/reference/androidx/webkit/CookieManagerCompat
- androidx.webkit `ProfileStore` (1.9.0+, `@UiThread`, `MULTI_PROFILE`; `deleteProfile` throws while a living WebView uses the profile or after `getOrCreateProfile`/`getProfile` loaded it, and some data is deleted asynchronously; `getAllProfileNames` includes the default) — https://developer.android.com/reference/androidx/webkit/ProfileStore
- androidx.webkit `Profile` (`DEFAULT_PROFILE_NAME = "Default"`, can't be deleted; `getCookieManager` is `@AnyThread`) — https://developer.android.com/reference/androidx/webkit/Profile
- androidx.webkit `WebViewCompat.setProfile` (`@UiThread`, `MULTI_PROFILE`; "should be called before doing anything else with WebView other than attaching it to the view hierarchy"; creates the profile; throws after a navigation, after `evaluateJavascript`, or when already set) — https://developer.android.com/reference/androidx/webkit/WebViewCompat
- `WebViewFeature` (`GET_COOKIE_INFO`, `MULTI_PROFILE`) — https://developer.android.com/reference/androidx/webkit/WebViewFeature. The minimum WebView version for `MULTI_PROFILE` is not in the docs.
- yt-dlp FAQ, "How do I pass cookies to yt-dlp?" (Netscape format, first line `# HTTP Cookie File` or `# Netscape HTTP Cookie File`, newline format) — https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp
- yt-dlp wiki, exporting YouTube cookies (account risk, rotation, the robots.txt step) — https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies
- yt-dlp `YoutubeDLCookieJar` (load, `#HttpOnly_`, 7 fields, skipped-line warning that prints the line, save) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/cookies.py
- yt-dlp writes the jar back on close (`close` → `save_cookies`) and puts a per-format `cookies` field in the info JSON (`_calc_headers`) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/YoutubeDL.py
- yt-dlp `raise_login_required` and `_login_hint` — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/common.py
- yt-dlp YouTube: `_youtube_login_hint`, `_has_auth_cookies`, the "no longer valid … rotated" warning — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_base.py; the playability reasons ("sign in" gets the hint; rate limit) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_video.py
- youtubedl-android 0.18.1 `executeImpl` (stderr becomes `YoutubeDLException(err)`; `--no-cache-dir` added; the interrupt path destroys the process without waiting) — https://github.com/yausername/youtubedl-android/blob/0.18.1/library/src/main/java/com/yausername/youtubedl_android/YoutubeDL.kt
- Android Keystore (non-exportable keys, user-authentication-bound keys) — https://developer.android.com/privacy-and-security/keystore; `KeyPermanentlyInvalidatedException` "only occurs for keys which are authorized to be used only if the user has been authenticated" — https://developer.android.com/reference/android/security/keystore/KeyPermanentlyInvalidatedException. Maglev's key needs no user authentication, so this exception is not expected; it stays in the delete list for safety.
- Auto Backup: `getDir()` included, `getNoBackupFilesDir()` always excluded, `root` domain — https://developer.android.com/identity/data/autobackup
- `Os.chmod` — https://developer.android.com/reference/android/system/Os#chmod(java.lang.String,%20int)
- expo-document-picker `copyToCacheDirectory` (default true copies into the cache) — https://docs.expo.dev/versions/latest/sdk/document-picker/
- Google refuses OAuth in embedded WebViews — https://developers.google.com/identity/siwg/best-practices ; a 2026 report of the YouTube `ServiceLogin` sign-in working in an Android WebView — https://github.com/SanuSanal/YouPipe/blob/main/docs/account.md
- Maglev's existing Keystore pattern: `modules/maglev-engine/android/src/main/java/com/maglev/engine/debrid/DebridTokenStore.kt` (branch `feature/debrid-core`)
