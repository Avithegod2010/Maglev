# Sign-in for video sites (1.3)

Some videos only open for signed-in people: private, age-restricted and members-only videos, Instagram posts, and YouTube's "Sign in to confirm you're not a bot". Today Maglev can only say "sign in in the browser and play it". With this feature the reader (yt-dlp) gets your sign-in for that one site, for that one read:

1. **Your sign-in from Maglev's browser.** Sign in to the site in Maglev's browser once. When a read says it needs a sign-in, the error offers **Use my sign-in**, and you can let Maglev use it on that site from now on.
2. **A cookies file.** Import a `cookies.txt` file (Netscape format) exported from a computer browser. Maglev keeps it encrypted, never backs it up, and shows which sites it covers.
3. **Sites that use your sign-in**, a list in Settings → Video sites, where you add, change or remove a site without visiting it.

What can go wrong is about secrets on disk and process death. Each read that uses a sign-in writes that site's cookies to a file yt-dlp can read; Android may close Maglev before the file is deleted, and a background read may already run in the new process when the leftover sweep starts. Android also has one cookie jar for the whole app, so cookies from a private browsing session sit in the same jar as your normal ones until Maglev wipes them. The model (`SignInFiles.tla`) checks the file lifecycle and the private-browsing marker.

Check it:

```bash
node scripts/check-models.js specs/video-sites-cookies
```

Everything else in this page (what the screens say, the bridge, the cookie conversion) is layout, copy and pure functions, which need no model.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Keep the existing code `SITE_NEEDS_LOGIN` for "this read needs a sign-in" and add `SITE_SIGN_IN_REFUSED` for "a read used your sign-in and the site still refused". | `SITE_NEEDS_LOGIN` is already in Kotlin, TS, the card, the copy and `test-video-sites`. A second code is needed because the next step differs: the first offers your sign-in, the second asks you to sign in again. |
| 2 | The browser source reads the **live** WebView jar at every read. Maglev never stores a copy of browser cookies. | No second copy of the secrets to protect. The jar is always the newest: when YouTube rotates its cookies while you browse in Maglev's browser, the next read gets the rotated ones. Signing out in the browser (or clearing its data) stops the sign-in at once. |
| 3 | Cookies come out of the jar with `CookieManagerCompat.getCookieInfo` (androidx.webkit 1.6+, Maglev ships 1.14.0), which gives each cookie's domain, path, expiry and flags. `CookieManager.getCookie` is the fallback when the WebView lacks `GET_COOKIE_INFO`. | `getCookie` returns only `name=value; name=value` (no domain, path or expiry). `getCookieInfo` returns Set-Cookie lines built by Chromium's `BuildCookieAttributesLine`, so a Netscape line can be written without guessing. Both include HttpOnly cookies: Chromium's `GetCookieListAsyncHelper` asks with `CookieOptions::MakeAllInclusive()`. |
| 4 | Only cookies whose domain is the site or one of its subdomains go into the file. "The site" is the registrable domain (`www.youtube.com` → `youtube.com`, `bbc.co.uk` stays `bbc.co.uk`), with a small alias table (`youtu.be` → `youtube.com`). | Never the whole jar. There is no parent above a registrable domain, so "the site and its subdomains" is everything a site's own pages can set for it. The rule for the registrable domain is the one `utils/browser/privateHosts.ts` already uses (2 labels, 3 under a country pair such as `co.uk`), written again in Kotlin so headless reads need no JS. |
| 5 | The cookies file given to yt-dlp is a fresh temp file per read, never the stored import. | yt-dlp writes its whole cookie jar back to the `--cookies` file when it closes (`YoutubeDL.close` → `save_cookies` → `cookiejar.save()`), so a stored file passed directly would be rewritten by every read. |
| 6 | The imported cookies file is kept in `noBackupFilesDir`, **encrypted** with an AES-GCM key held in the Android Keystore (alias `maglev_signin`), the same way `DebridTokenStore` keeps debrid keys. | `noBackupFilesDir` keeps it out of Auto Backup and device transfer. Encryption is defence in depth for a file that can hold long-lived sessions for many sites: a copy of the file off the phone (a rooted phone, a forensic image) can't be read without the non-exportable key, and a restore onto another phone yields a file that won't open, which Maglev drops. Not `androidx.security:security-crypto` (deprecated) and not `expo-secure-store` (a headless start has no JS). The honest limit: Maglev's own WebView jar is not encrypted by Maglev, so this protects the imported file, not the browser. |
| 7 | The WebView's data folder (`app_webview/`) is excluded from Auto Backup and device transfer. | Auto Backup includes everything under `getDir()`, and the WebView keeps its cookie database in `app_webview/`. Without this, a sign-in made in Maglev's browser would go to the user's Google Drive backup. This also drops Search's site-check clearances from backups; they are tied to the phone's address anyway. |
| 8 | A site in the list is used **when a video needs it** by default: Maglev reads without your sign-in first and reads again with it only when the site asks. **Every time** is a choice per site. | yt-dlp's own guidance for YouTube: "By using your account with yt-dlp, you run the risk of it being banned … Use it only when necessary." The default sends an account as little as possible. Sites where a signed-in read gives more (Instagram) can be set to Every time. |
| 9 | YouTube: the recommended way is to sign in in Maglev's browser. Importing a YouTube cookies file is allowed, with a line on rotation; using your YouTube sign-in shows the account-risk line. See [YouTube](#youtube). | The rotation problem in yt-dlp's wiki is about a copy of cookies taken from a browser that keeps using them. Decision 2 never takes a copy: each read gets the jar's current cookies. |
| 10 | Cookies from private browsing are never used. A marker on disk is set the moment a private tab starts and cleared only when the private-session wipe finishes **and** no private tab started since the wipe began. While it is set, the browser source refuses (`SIGN_IN_PRIVATE`); an imported file still works. | One jar: Maglev can't tell a private cookie from a normal one. The model shows that an in-memory flag (lost when Android closes Maglev, while the jar keeps the cookies) and a wipe that clears the marker unconditionally (a private tab opened during the wipe) both leak. |
| 11 | The site list and the imported file live in Kotlin (`noBackupFilesDir/signin/`), not in the kv store. TS reads and changes them through the bridge. | Rule 6: a setting must reach the code it controls. The Quick card's background job and the playlist queue read after Android closed Maglev, with no JS running, so Kotlin must own the list. It is not in Maglev's settings backup either, because it says which sites you are signed in to. |
| 12 | File fetches don't carry cookies in 1.3. The read uses your sign-in; Maglev's own downloader fetches the file links as today. | The read is what sites lock. yt-dlp puts a per-format `cookies` field in its JSON when it has cookies (`_calc_headers`), and `trim` already drops it (not in `FORMAT_KEYS`), so no cookie crosses the bridge or reaches the read cache. Carrying cookies into Rust and into saved download state is a bigger surface; see [What is not done](#what-is-not-done). |

Sources for these decisions are in [Sources](#sources).

## States

A read of one link (Kotlin, `VideoSites.resolve`), the design that passes:

```mermaid
stateDiagram-v2
  state "Reading without sign-in" as Plain
  state "Reading with your sign-in" as Signed
  state "Writing the site's cookies file" as Writing
  state "Needs a sign-in" as Needs
  state "Your sign-in didn't work" as Refused
  state "Private browsing is on" as Private
  state "Nothing saved for this site" as Missing
  [*] --> Plain: signIn off, or auto and the site isn't set to Every time
  [*] --> Writing: signIn on, or auto and the site is set to Every time
  Plain --> [*]: the video
  Plain --> Writing: the site asks for a sign-in, and the site is in your list
  Plain --> Needs: the site asks for a sign-in, and it isn't in your list
  Writing --> Private: from Maglev's browser while the private marker is set
  Writing --> Missing: no cookies for the site in the chosen place
  Writing --> Signed: the file is written (0600), its path recorded first
  Signed --> [*]: the video (the file is deleted)
  Signed --> Refused: the site still asks (the file is deleted)
  Needs --> Signed: you tap Use my sign-in
  Needs --> [*]: you tap Sign in in Maglev's browser, then come back
```

The cookies file and the private marker (`SignInFiles.tla`):

```mermaid
stateDiagram-v2
  state "Recorded in signin/run.json" as Recorded
  state "File on disk, yt-dlp reading" as Running
  state "Left behind by a closed run" as Left
  [*] --> Recorded: reserve
  Recorded --> Running: write (marker not set)
  Recorded --> [*]: write refused (marker set), then release
  Running --> [*]: release after yt-dlp exits
  Recorded --> Left: Android closes Maglev
  Running --> Left: Android closes Maglev
  Left --> [*]: the next run's sweep deletes it
```

## Where the sign-in comes from

| Source | What it is | Stored by Maglev | Used when |
|---|---|---|---|
| `browser` | The site's cookies in Maglev's browser (the shared WebView jar) | Nothing. Read live at each read. | The private marker is not set and the jar has at least one cookie for the site. |
| `file` | The site's lines from your imported cookies file | `signin/cookies.enc`, AES-GCM, Keystore key `maglev_signin` | The file covers the site. Private browsing doesn't matter. |

When a read asks for a sign-in (`signIn: "on"`) and the site isn't in the list, the source is `browser` if the jar has cookies for the site, else `file` if the file covers it, else `SIGN_IN_MISSING`. A site in the list uses the source set for it.

## Flows

### A read needs a sign-in

Where: Add a link (`app/add-download.tsx`), Download options (`app/download-options.tsx`), Choose videos (`app/choose-videos.tsx`), the Quick card (`share/QuickVideoFlow.kt`).

1. The read ends on `SITE_NEEDS_LOGIN`. The screen calls `signInStatus(url)`.
2. **Private browsing is on** (`prefs.privateBrowsing`, or `privateActive` from the status) and the file doesn't cover the site: the private message and **Close**. Leaving the browser runs the wipe, which clears the marker; Try again then works.
3. **A sign-in is there** (`browser.found` or `file.covers`): the message, then **Use my sign-in** (filled) and **Sign in in Maglev's browser**. Under them a switch, off by default: **Use my sign-in on youtube.com next time too**. Use my sign-in reads again with `signIn: "on"` and `fresh: true`; when the switch is on it first calls `signInSetSite(site, "needed", source)`.
4. **No sign-in yet**: the message, then **Sign in in Maglev's browser** (filled) and **Paste another link** (or **Close** on the card).
5. **Sign in in Maglev's browser** opens a new tab at the site's sign-in page (`signInPageFor(site, pageUrl)` in `utils/signIn.ts`): for `youtube.com` `https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F`, for every other site the video page itself. If private browsing is on, the button is replaced by step 2's message: a sign-in made in a private tab is wiped when you leave.
6. When the screen is back in front, it calls `signInStatus(url)` again. With a sign-in now found it shows **Try again with my sign-in** (filled) instead of step 4's buttons.
7. A read with your sign-in that the site still refuses ends on `SITE_SIGN_IN_REFUSED`: **Sign in in Maglev's browser** and **Close**.

The background job's notification (`VideoJobs`) for `SITE_NEEDS_LOGIN` gets the action **Sign in**, which opens Download options for the link (`maglev://download-options?url=`), where steps 2 to 7 run. A new `ErrorStep.SIGN_IN` in `QuickShareText.kt` and `'signIn'` in `VideoSiteErrorStep` carry it.

### Download options

A **Sign-in** row with two chips, **Don't use** and **Use my sign-in**, shown when `signInStatus` says a sign-in is there, the site is in the list, or the read used one. It starts on **Use my sign-in** when the read used one (the answer's `signIn.used`) or the site is set to Every time. Changing it reads again with `signIn: "off"` or `"on"` and `fresh: true`. The caption names the source: "Uses your youtube.com sign-in from Maglev's browser." or "… from your cookies file."

### The Quick card, its background job, the playlist queue

They read with `signIn: "auto"`, so a site in the list works with no tap. A job written to disk keeps `signIn` (`"auto"`, `"on"` or `"off"`) in its JSON, and a playlist queue keeps one `signIn` for all its entries (from Choose videos: `"on"` when the playlist read used a sign-in, else `"auto"`). After Android closes Maglev, the job reads again with the same value, and the Kotlin site list decides, with no JS.

### Settings → Video sites → Sites that use your sign-in

- Video sites gets a card with **Sites that use your sign-in** (caption: "None yet", "youtube.com" or "youtube.com and 2 more"), which opens `app/settings/video-sites-sign-in.tsx`.
- That page: an intro line, one row per site, **Add a site**, and a **Cookies file** card.
- A site row's title is the site. Its caption is the mode and the source, then the status: "When a video needs it · Maglev's browser · Signed in".
- Tapping a site opens a sheet (`components/settings/SignInSiteSheet.tsx`). It has two chip groups: **Use my sign-in** (When a video needs it / Every time) and **Sign-in from** (Maglev's browser / Cookies file; Cookies file is disabled when the file doesn't cover the site). Below them: **Sign in in Maglev's browser** and **Remove**. Each change calls `signInSetSite` at once; there is no Save button.
- **Remove** asks: "Stop using your sign-in on youtube.com?" with **Stop using it**, **Stop, and sign out in Maglev's browser** and **Cancel**.
- **Add a site** opens the same sheet with a **Site** text field first ("youtube.com", or a link: Kotlin keeps the site part). The sheet's **Add** button calls `signInSetSite` and closes it.
- The **Cookies file** card holds **Import a cookies file**. Once a file is imported, a **Cookies file** row shows what it covers and when it was imported. Tapping that row opens `components/settings/CookiesFileSheet.tsx`, with one line per site (each with **Remove from the file**), **Replace with another file** and **Remove the file**.
- Import uses `expo-document-picker` with `copyToCacheDirectory: false`, so no copy of the file is left in the app's cache, and hands the `content://` address to `signInImportCookies`. Kotlin refuses any other scheme.

## Copy

All copy lives in `constants/copy.ts` under `signInCopy` (TS) and in `QuickShareText.kt` for the card and notifications (Kotlin). `{site}` is the registrable domain.

| Key | Text |
|---|---|
| `useMySignIn` | Use my sign-in |
| `tryAgainWithSignIn` | Try again with my sign-in |
| `signInInBrowser` | Sign in in Maglev's browser |
| `nextTimeToo` | Use my sign-in on {site} next time too |
| `privateOn` | Private browsing is on, so Maglev won't use your sign-in from its browser. Leave the browser, then try again. |
| `privateSignInWiped` | Private browsing is on. A sign-in made there is wiped when you leave the browser. Turn it off in Settings → Browser → Privacy and site data first. |
| `optionsRow` | Sign-in |
| `optionsDontUse` / `optionsUse` | Don't use / Use my sign-in |
| `optionsFromBrowser` | Uses your {site} sign-in from Maglev's browser. |
| `optionsFromFile` | Uses your {site} sign-in from your cookies file. |
| `settingsRow` | Sites that use your sign-in |
| `settingsRowNone` | None yet |
| `pageIntro` | When a video needs you to be signed in, Maglev reads it with your sign-in for that site. Only that site's cookies go to the reader, only for that read, and they are deleted right after. |
| `modeLabel` | Use my sign-in |
| `modeNeeded` / `modeAlways` | When a video needs it / Every time |
| `sourceLabel` | Sign-in from |
| `sourceBrowser` / `sourceFile` | Maglev's browser / Cookies file |
| `statusSignedIn` | Signed in |
| `statusNotSignedIn` | Not signed in |
| `statusFound` | Sign-in saved in Maglev's browser |
| `statusNothing` | Nothing saved for this site |
| `statusStale` | Your sign-in stopped working. Sign in again. |
| `statusPrivate` | Waiting for private browsing to end |
| `addSite` | Add a site |
| `siteField` | Site |
| `siteBad` | That isn't a site address. Try something like youtube.com. |
| `removeTitle` | Stop using your sign-in on {site}? |
| `removeKeep` | Stop using it |
| `removeSignOut` | Stop, and sign out in Maglev's browser |
| `removeSignOutCaption` | Also removes {site}'s cookies from Maglev's browser. |
| `fileCard` | Cookies file |
| `importRow` | Import a cookies file |
| `importCaption` | A cookies.txt file exported from a computer browser. Maglev keeps it encrypted on this phone, never backs it up, and gives the reader only the cookies of the site it reads. |
| `fileCovers` | Covers {list}. Imported {date}. |
| `imported` | Imported cookies for {n} sites. |
| `replaceAsk` | Replace the cookies file you imported before? |
| `replace` / `removeFile` / `removeFromFile` | Replace with another file / Remove the file / Remove from the file |
| `fileUnreadable` | Your cookies file couldn't be opened on this phone. Import it again. |
| `ytRisk` | YouTube may block an account that downloads a lot. Use your sign-in only for videos that need it. |
| `ytRotation` | YouTube signs out a copied sign-in when the browser it came from keeps using it. Export it from a private window and close that window right after. |

`{list}` is up to three sites, then "and {n} more". `{date}` is the short date (`2 Dec`). The YouTube lines show under the switch in step 3 and in the site sheet when the site is `youtube.com` (`ytRisk`), and in the import result and the Cookies file sheet when the file covers `youtube.com` (`ytRotation`).

## Settings and their search entries

| Setting | Stored | Reaches | settingsIndex entry |
|---|---|---|---|
| A site in the list, its mode and source | `signin/sites.json` (Kotlin) | `VideoSites.resolve` reads it at every read, foreground or headless | `video-sites-sign-in` "Sites that use your sign-in", page `video-sites`, keywords: sign in, signed in, login, log in, account, cookies, private video, age-restricted, age, members, members-only, bot, confirm, youtube, instagram |
| Add a site | same | same | `video-sites-sign-in-add` "Add a site", page `video-sites-sign-in`, page title "Sites that use your sign-in", keywords: sign in, login, account, site, cookies, add |
| The imported cookies file | `signin/cookies.enc` (Kotlin) | `SignInCookies.forRead` | `video-sites-cookies-import` "Import a cookies file", page `video-sites-sign-in`, keywords: cookies, cookies.txt, netscape, export, computer, desktop, browser extension, file, import, sign in, login; and `video-sites-cookies-file` "Cookies file", same page, keywords: cookies, cookies.txt, remove, replace, sites |
| Download options' Sign-in row | per download, in the job or queue JSON | the read of that download | none: not a Settings page |

`scripts/test-settings-coverage.js` gets one `ALLOW` line for the per-site rows: `"video-sites-sign-in: s.site": "one row per site in the list"`. The two sheets live in `components/settings/`, so their chip groups are not Settings rows.

## Bridge

All new functions are `AsyncFunction`s in `MaglevEngineModule.kt` (a new `signInFunctions()` part, like `videoSitesFunctions()`), resolve an `EngineResult`, run off the main thread, and never return a cookie name or value. The mock engine answers `VIDEO_SITES_UNAVAILABLE`.

### Changed

| Function | Change |
|---|---|
| `videoSitesResolve(url, readId?, fresh?, signIn?)` | `signIn`: `"auto"` (default), `"on"` or `"off"`. The answer gains `signIn` (below). |
| `videoSitesOptions(url, readId, takeOver?, fresh?, since?, signIn?)` | Same. A take-over keeps the card's read as it is; a different `signIn` is a new read. |
| `videoSitesResolvePlaylist(url, start?, readId?, signIn?)` | Same. Private playlists need it. |
| `videoSitesSubtitles(url, languages, downloadId, signIn?)` | Same; the subtitles read uses the download's sign-in. |
| `videoQueueStart(queue)` | `queue.signIn` (`"auto"` or `"on"`), kept with the queue on disk. |

The read answer: `{ ok: true, json, readAt?, signIn: SignInUse }`:

```ts
type SignInUse = {
  used: boolean;                       // the answer came from a read with your sign-in
  site: string;                        // "youtube.com"
  source: 'browser' | 'file' | null;   // null when not used
  stale: boolean;                      // yt-dlp said YouTube's account cookies are no longer valid
};
```

Reads with and without a sign-in are separate: they are joined and cached under `url + "\u0000" + (used ? source : "-")`, and a read with a sign-in is cached only in `signin/reads/` (see [Files](#files)).

### New

| Function | Answer | Errors |
|---|---|---|
| `signInStatus(url)` | `SignInStatus` | `SIGN_IN_BAD_SITE` |
| `signInSites()` | `{ sites: SignInSite[], file: CookiesFileInfo \| null }` | none |
| `signInSetSite(siteOrUrl, mode, source)` | `{ site }`; adds or changes. `mode`: `"needed"` or `"always"`; `source`: `"browser"` or `"file"`. Clears the read cache of reads with a sign-in. | `SIGN_IN_BAD_SITE` |
| `signInRemoveSite(site, signOut)` | `{ signedOut }`: how many cookie names were expired. With `signOut`, the site's cookies in the jar are expired the way `clearCookies` does it (each host the jar has cookies for under the site, host-only and `Domain=` forms, `/` and each directory). Clears the read cache of reads with a sign-in. | none |
| `signInImportCookies(contentUri)` | `{ sites: string[], cookies: number, skipped: number }`. Replaces any earlier file. | `COOKIES_FILE_UNREADABLE`, `COOKIES_FILE_TOO_BIG`, `COOKIES_FILE_JSON`, `COOKIES_FILE_NOT_NETSCAPE`, `COOKIES_FILE_EMPTY`, `SIGN_IN_UNAVAILABLE` (Keystore refused) |
| `signInRemoveCookies(site?)` | `{ file: CookiesFileInfo \| null }`. A site removes its lines; null removes the file. A listed site whose source was `file` and is no longer covered falls back to `browser`. | `SIGN_IN_UNAVAILABLE` |
| `signInPrivateEpoch()` | `{ epoch }`: the private marker's epoch. | none |
| `signInPrivateCleared(epoch)` | `{ cleared }`: clears the private marker only when `epoch` is still current. | none |

```ts
type SignInStatus = {
  site: string;
  listed: { mode: 'needed' | 'always'; source: 'browser' | 'file' } | null;
  browser: { found: boolean; signedIn: boolean | null };  // signedIn: null when Maglev can't tell for this site
  file: { covers: boolean };
  privateActive: boolean;                                 // the private marker is set
};
type SignInSite = {
  site: string; mode: 'needed' | 'always'; source: 'browser' | 'file';
  browserFound: boolean; signedIn: boolean | null; fileCovers: boolean; stale: boolean; addedAt: number;
};
type CookiesFileInfo = { importedAt: number; sites: string[]; cookies: number; unreadable: boolean };
```

`signedIn` is known only for `youtube.com`: true when the jar holds `LOGIN_INFO` and one of `SAPISID`, `__Secure-1PAPISID`, `__Secure-3PAPISID` for `.youtube.com`, the check yt-dlp makes (`_has_auth_cookies` in `yt_dlp/extractor/youtube/_base.py`). For every other site it is null, and the screens say "Sign-in saved in Maglev's browser" or "Nothing saved for this site", never "Signed in".

Private wipe (`utils/browser/privateHosts.ts` `wipe`, wired in `app/_layout.tsx` and the browser): read `signInPrivateEpoch()` before taking the host snapshot; after the wipe, when `pending()` is empty (including the early return when it was already empty), call `signInPrivateCleared(epoch)`.

No new events: the settings page and the error screens call `signInStatus` or `signInSites` when they come to the front.

## Error codes, messages and actions

Kotlin sends the message with `{site}` filled in; `VIDEO_SITE_MESSAGES` holds the same text with "this site" for a missing message.

| Code | Sent by | Message | Buttons |
|---|---|---|---|
| `SITE_NEEDS_LOGIN` | Kotlin (yt-dlp) | This site only shows the video to signed-in people. | See [A read needs a sign-in](#a-read-needs-a-sign-in): Use my sign-in + Sign in in Maglev's browser, or Sign in in Maglev's browser + Paste another link |
| `SITE_SIGN_IN_REFUSED` | Kotlin (yt-dlp) | {site} didn't take your sign-in for this video. Sign in again in Maglev's browser, or check that your account can watch it. | Sign in in Maglev's browser, Close |
| `SITE_RATE_LIMITED` | Kotlin (yt-dlp) | YouTube is limiting this account or connection for up to an hour. Try again later. | Close |
| `SIGN_IN_PRIVATE` | Kotlin | Private browsing is on, so Maglev won't use your sign-in from its browser. Leave the browser, then try again. | Try again, Close |
| `SIGN_IN_MISSING` | Kotlin | Maglev's browser isn't signed in to {site}. / Your cookies file has nothing for {site}. | Sign in in Maglev's browser, Close |
| `SIGN_IN_UNAVAILABLE` | Kotlin | Maglev couldn't use your sign-in just now. Try again. | Try again, Close |
| `SIGN_IN_BAD_SITE` | Kotlin | That isn't a site address. Try something like youtube.com. | (inline under the field) |
| `COOKIES_FILE_UNREADABLE` | Kotlin | Maglev couldn't open that file. | (toast) |
| `COOKIES_FILE_TOO_BIG` | Kotlin | That file is too big for a cookies file. | (toast) |
| `COOKIES_FILE_JSON` | Kotlin | This is a JSON cookies file. Export it as cookies.txt (Netscape format) instead. | (toast) |
| `COOKIES_FILE_NOT_NETSCAPE` | Kotlin | This isn't a cookies.txt file. Export it in Netscape format. | (toast) |
| `COOKIES_FILE_EMPTY` | Kotlin | That file has no cookies Maglev can use. They may have run out. | (toast) |

The card's titles (`QuickShareText.errorTitle`): `SITE_SIGN_IN_REFUSED` "Sign-in didn't work", `SITE_RATE_LIMITED` "Too many videos for now", `SIGN_IN_PRIVATE` "Private browsing is on", `SIGN_IN_MISSING` "Not signed in", `SIGN_IN_UNAVAILABLE` "Couldn't use your sign-in". The lock icon goes with all of them except `SITE_RATE_LIMITED` (clock).

### How Kotlin tells them apart (`VideoSites.classify(message, usedSignIn)`)

The message is first scrubbed (`SignInRedact.scrub`, below). In this order:

1. `unsupported url` → `SITE_NOT_SUPPORTED`; no-video hints → `SITE_NO_VIDEO`; DRM hints → `SITE_PROTECTED` (as today).
2. `rate-limited by youtube` → `SITE_RATE_LIMITED`. yt-dlp: "…has been rate-limited by YouTube for up to an hour."
3. `--cookies` anywhere → sign-in. This is yt-dlp's own hint, appended by `raise_login_required` (`_login_hint`: "Use --cookies-from-browser or --cookies for the authentication") and by the YouTube extractor to every playability reason containing "sign in" (`_youtube_login_hint`). It covers "Sign in to confirm you're not a bot", "Sign in to confirm your age", "Private video. Sign in if you've been granted access to this video" and "This video is only available for registered users". It is checked before the unavailable hints, so a private video now offers your sign-in; a removed video has no such hint and stays `SITE_UNAVAILABLE`.
4. The unavailable hints → `SITE_UNAVAILABLE`; the upcoming hints → `SITE_UPCOMING` (as today).
5. The remaining login hints (`login`, `log in`, `sign in`, `members-only`, `join this channel`, `confirm your age`, `age-restricted`) → sign-in.
6. Anything else → `SITE_FAILED` (`VIDEO_SITES_OUTDATED` on the built-in copy, as today).

"Sign-in" is `SITE_NEEDS_LOGIN` when the read used no sign-in and `SITE_SIGN_IN_REFUSED` when it did. A read with a sign-in that succeeds while stderr has `account cookies are no longer valid` (yt-dlp: "The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.") answers normally with `signIn.stale: true`, and the site's `stale` flag is set until a later read with a sign-in succeeds without it. `SITE_SIGN_IN_REFUSED` sets it too.

## How a read uses a sign-in (Kotlin)

1. `SignInCookies.forRead(context, url, source)` builds the lines under `SignInFiles.lock`:
   - **Browser:** for each of the page URL (scheme, host and path only), `https://{site}/`, `https://www.{site}/`, `https://m.{site}/` and the site's extra URLs (`youtube.com`: `https://music.youtube.com/`), call `CookieManagerCompat.getCookieInfo(CookieManager.getInstance(), u)` when `WebViewFeature.isFeatureSupported(GET_COOKIE_INFO)`. Each string is `name=value; domain=…; path=…; expires=…; secure; httponly; samesite=…`. Keep the first of each (domain, path, name).
   - **Fallback** (no `GET_COOKIE_INFO`): `CookieManager.getCookie(u)` gives `name=value` pairs only. Each becomes domain `.{site}`, include-subdomains TRUE, path `/`, secure TRUE, expiry 0 (session). Lost: the real domain, path, expiry and flags; the cookies go to every subdomain of the site, never outside it.
   - **File:** the stored lines whose domain is the site or a subdomain.
   - **Filter:** keep a cookie only when its domain without the leading dot equals the site or ends with `.{site}`. Drop a cookie whose name is empty or whose name or value has a tab, CR or LF (it can't be written as one Netscape line). Drop one whose expiry has passed. At most 500 cookies.
2. **Netscape line** (tab-separated, LF, one header line `# Netscape HTTP Cookie File`): `domain`, `TRUE` if the domain starts with `.` else `FALSE`, `path` (default `/`), `TRUE` if `secure` else `FALSE`, expiry in epoch seconds (the HTTP date parsed, `0` when there is none), `name`, `value`. An `httponly` cookie's line starts with `#HttpOnly_`, which yt-dlp reads (`YoutubeDLCookieJar._HTTPONLY_PREFIX`). SameSite and Partitioned have no field in the format and are dropped. Maglev writes only lines it built itself, so yt-dlp's "skipping cookie file entry" warning, which prints the whole line with its value, can't fire.
3. `SignInFiles.reserve` → `write` → yt-dlp → `release` (see [Files](#files)). The request gets `--cookies <absolute path>`. A read with a sign-in leaves out `--no-warnings`, so the rotation warning reaches stderr; everything else is as today. The cookies go to yt-dlp only through the file path, never on the command line (`--add-header Cookie:` would put them in the process list and in `YoutubeDLResponse.command`).
4. `--cookies-from-browser` is not used. It reads a desktop browser's profile folder (Chrome, Firefox and others); Maglev's WebView is not one of them, and on Android there is no such profile to read.

### Redaction (`SignInRedact.scrub(text, values)`)

youtubedl-android throws `YoutubeDLException(err)` with yt-dlp's whole stderr as the message. Every message and stderr from a read with a sign-in is scrubbed before anything else sees it: each cookie value of 4 or more characters is replaced by `…`, and any line starting with a cookie domain from the file is removed. A read with a sign-in never calls `Log.*` with yt-dlp's text, only with its code. `DebugLogRedactor` already removes `Cookie:` and `Set-Cookie:` header values; nothing new reaches it.

## Files

Everything sits in `noBackupFilesDir/signin/` (mode 0700). Auto Backup and device transfer always skip `noBackupFilesDir`.

| Path | What | Lifetime |
|---|---|---|
| `sites.json` | `{v:1, sites:[{site, mode, source, stale, addedAt}]}`, written to a temp file and renamed | Until you remove the site |
| `cookies.enc` | The imported lines, AES-GCM (12-byte IV then ciphertext, as `DebridTokenStore.pack`), key `maglev_signin` in the Android Keystore; plus `cookies.json` `{importedAt, sites, cookies}` (no values) | Until you remove or replace it; dropped when it can't be decrypted (the row then says `fileUnreadable`) |
| `private.json` | `{epoch, dirty}`, the private marker | `dirty` until a wipe clears it for the current epoch |
| `run.json` | The ledger: `[{name, proc, at}]`, synced on each change | Until its read releases, or the next run's sweep |
| `run/<128-bit random hex>.txt` | The cookies file of one read, 0600 (`Os.chmod(path, 384)`, octal 600, right after creating it and before any byte is written) | From `write` to `release`; at most until the next start's sweep |
| `reads/` | The read cache for reads with a sign-in (same format as `files/video-reads/`) | 30 minutes, as today; emptied when the site list, a source or the file changes |

### One read's file, step by step (each one function under `SignInFiles.lock`)

| Step | Function | What it does |
|---|---|---|
| Reserve | `SignInFiles.reserve(context): String` | Sweeps first if this run hasn't. Picks a fresh name, appends `{name, proc, at}` to `run.json`, syncs it (`FileOutputStream.fd.sync()`), and only then returns the name. `proc` is this process's random id (the same idea as `VideoJobs.PROC`). |
| Write | `SignInFiles.write(context, name, lines, source)` | For `source == browser`, reads `private.json`; if `dirty`, writes nothing and throws `SIGN_IN_PRIVATE`. Otherwise creates the file, chmods it 0600, writes the lines and closes it. |
| Release | `SignInFiles.release(context, name)` | In the read's `finally`, after `YoutubeDL.execute` has returned (so yt-dlp's process has exited and can't write the file back after this): deletes the file, then removes the record and syncs `run.json`. |
| Sweep | `SignInFiles.sweep(context)` | Once per run, from `EngineHost`'s start and from the first `reserve`: for each record whose `proc` isn't this run's, deletes `run/<name>` and then the record. It deletes only names found in the ledger, never by listing `run/` and never by pattern. |
| Mark | `PrivateMarker.mark(context)` | From `MaglevBrowserView.setPrivateMode(true)`, before any private page loads: `epoch + 1`, `dirty = true`, synced. |
| Epoch | `PrivateMarker.epoch(context)` | `signInPrivateEpoch`. |
| Clear | `PrivateMarker.clear(context, epoch)` | `signInPrivateCleared`: `dirty = false` only when `epoch` is still current. |

A file name not in the ledger can only appear if a run wrote a file before recording it, which the order above rules out. A record with no file (killed between Reserve and Write, or between Release's two deletes) costs nothing: the sweep removes it.

## YouTube

yt-dlp's wiki ([Extractors → Exporting YouTube cookies](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)) says two things:

- "By using your account with yt-dlp, you run the risk of it being banned (temporarily or permanently). Be mindful with the request rate and amount of downloads you make with an account. Use it only when necessary, or consider using a throwaway account." And the note: cookies are "only necessary for content that requires an account to access, such as private playlists, age-restricted videos and members-only content".
- "YouTube rotates account cookies frequently on open YouTube browser tabs as a security measure." To export cookies that keep working, sign in in a private window, open `https://www.youtube.com/robots.txt` in that same tab, export, then close the private window "so that the session is never opened in the browser again".

What Maglev does:

1. **Recommended: sign in in Maglev's browser.** Maglev never exports a copy: each read gets the jar's current cookies (decision 2). Rotation is what the browser does to keep its own copy current, and the browser *is* the source here, so a rotation in Maglev's browser is picked up by the next read. yt-dlp itself never rotates: rotation runs in the page's script, and yt-dlp only checks that the cookies still sign it in (`_request_webpage` → the "no longer valid" warning).
2. **A YouTube cookies file is allowed**, with `ytRotation` shown on import and in the file sheet, and the stale flag ("Your sign-in stopped working. Sign in again.") when yt-dlp warns that the cookies were rotated.
3. **Account risk:** the default mode is When a video needs it (decision 8), `ytRisk` shows under the next-time switch and in the site sheet for `youtube.com`, and `SITE_RATE_LIMITED` says plainly when YouTube limits the account. The wiki's rate limits: about 300 videos an hour as a guest, about 2000 with an account ([Common YouTube Errors](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#this-content-isnt-available-try-again-later)).
4. **Google's sign-in page in a WebView.** Google refuses OAuth ("Sign in with Google" on other sites) in embedded WebViews (`disallowed_useragent`). The YouTube sign-in at `accounts.google.com/ServiceLogin?service=youtube` is a first-party sign-in, which open-source apps report working in an Android WebView in 2026. Phone check 3 confirms it on Android 16. If Google refuses it there, the cookies file is the way, and the sign-in button for `youtube.com` gets a caption pointing to it. That needs no change to this spec's bridge.

## Privacy rules and where each is enforced

| Rule | Where |
|---|---|
| Cookies are never logged | `SignInRedact.scrub` before `classify`; no `Log.*` of yt-dlp text on a read with a sign-in; no bridge function returns a cookie |
| Never in debug logs, crash reports or the share sheet | Same; error cards' Copy details use the fixed messages; `signInSites` reports names and counts only, and DebugLog's settings dump lists the number of sites, not their names |
| Never in backups | `signin/` is in `noBackupFilesDir`; `app_webview/` is excluded in `plugins/withBackupRules.js` (both the `full-backup-content` and `data-extraction-rules` lists, domain `root`); the read cache with a sign-in is in `signin/reads/`, not `files/video-reads/`; Maglev's own settings backup doesn't include the list |
| Temp file 0600, app-private, deleted after the read | `SignInFiles.write`, `release` |
| Leftovers swept after process death, by recorded path only | `SignInFiles.sweep` (model rules `NoStrayFile`, `CleanAfterSweep`, `LiveFileKept`) |
| Imported file in `noBackupFilesDir`, encrypted | `SignInStore` (decision 6) |
| Only the target site's cookies | `SignInCookies.forRead` filter (decision 4) |
| Private browsing cookies never used | `PrivateMarker` + `SignInFiles.write` (model rule `NoPrivateCookiesUsed`) |

## The model (`SignInFiles.tla`)

| Rule | In plain words |
|---|---|
| `NoPrivateCookiesUsed` | No cookies file is written from the browser while the jar may hold a private session's cookies. |
| `NoStrayFile` | Every cookies file on disk is in the ledger, so the sweep can always find it. |
| `LiveFileKept` | A running read's file is never deleted under it. |
| `CleanAfterSweep` | Once this run has swept, every cookies file on disk belongs to a read of this run that hasn't ended. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

| Design | What it did | Result |
|---|---|---|
| `SignInFiles.cfg` | Ledger record before the file; the sweep deletes only older runs' records; the marker is on disk; a wipe clears it only for the epoch it read. | All rules hold in all 3,873 reachable states (2 reads, 1 kill, 2 private sessions). |
| `FileFirst.cfg` | The file is written, then recorded. | `NoStrayFile` breaks in 1 step; Android closing Maglev in between leaves a file nothing will ever delete. |
| `SweepAll.cfg` | The start sweep deletes every recorded file. | `LiveFileKept` breaks in 3 steps: a background read starts before the sweep, and the sweep deletes its file. |
| `MemoryMarker.cfg` | The private flag lives in memory. | `NoPrivateCookiesUsed` breaks in 5 steps: a private tab sets cookies, Android closes Maglev, and a headless read uses the jar before any wipe. |
| `ClearAlways.cfg` | The wipe clears the marker when it ends, whatever happened meanwhile. | `NoPrivateCookiesUsed` breaks in 8 steps: a wipe starts, you open a private tab before it ends, its cookies arrive after the wipe's snapshot, the wipe clears the marker, and a read uses the jar. |

| Action | Code |
|---|---|
| `Reserve(p)` | `SignInFiles.reserve` |
| `Write(p)` | `SignInFiles.write` |
| `Release(p)` | `SignInFiles.release`, in `VideoSites.run` / `resolvePlaylist` / `fetchSubtitles`'s `finally` |
| `Sweep` | `SignInFiles.sweep` |
| `PrivateOn` | `MaglevBrowserView.setPrivateMode(true)` → `PrivateMarker.mark` |
| `PrivatePage` | The WebView itself (no Maglev code): a private page sets cookies |
| `PrivateOff` | You leave the browser |
| `WipeBegin` | `privateSession.wipe` → `signInPrivateEpoch()`, then the host snapshot |
| `WipeEnd` | `clearCookies` of the snapshot, then `signInPrivateCleared(epoch)` |
| `AndroidKills` | Android, no code: what the code must survive |
| `Done` | Every read has ended; nothing more happens |

The model's private part covers the browser source only; the file source never reads the jar.

## What is not done

- **File fetches with cookies.** A site whose file links themselves need cookies (rare: most send signed CDN links) still fails on the fetch with the link-download error. A follow-up can keep the per-format `cookies` field in memory and hand it to the downloader.
- **The browser's user agent for yt-dlp.** Some sites tie a sign-in to the browser that made it. yt-dlp's YouTube clients set their own user agents, so overriding it there would break reads. Not sent in 1.3.
- **Signing in from the Quick card itself.** The card opens Maglev's browser; it has no web view of its own.
- **Several accounts per site, and a separate sign-in session for Maglev's reader.** One jar, one sign-in per site.
- **Telling "signed in" from "has cookies" on sites other than YouTube.**
- **Exporting cookies** from Maglev.
- **PO tokens and other YouTube workarounds.**
- **Private browsing on a site you're signed in to signs you out of it** when you leave the browser (the private wipe expires the site's cookies). That is how private browsing works today; the settings row then says "Nothing saved for this site".

## Implementation, in three pull requests

Each has one owner and its own files. B and C code against the bridge types in this page; the mock engine answers `VIDEO_SITES_UNAVAILABLE` until A lands.

**A. Kotlin engine** (`feature/video-sites-sign-in-engine`)

- New `videosites/signin/SignInFiles.kt`: `reserve`, `write`, `release`, `sweep`, and the `lock`.
- New `videosites/signin/PrivateMarker.kt`: `mark`, `epoch`, `clear`, sharing `SignInFiles.lock`.
- New `videosites/signin/SignInCookies.kt`: `forRead`, `siteOf`, the alias and extra-URL tables, the `getCookieInfo` conversion and fallback, the filter, the YouTube signed-in check, and `expire` (shared with `clearCookies`).
- New `videosites/signin/SignInStore.kt`: `sites.json`, `cookies.enc` (Keystore), the import parser (header, CRLF, `#HttpOnly_`, 7 fields, numeric expiry, 2 MB and 5000-line caps, JSON detection).
- New `videosites/signin/SignInRedact.kt`.
- `videosites/VideoSites.kt`: the `signIn` parameter on `resolve`, `resolvePlaylist` and `fetchSubtitles`; the read key; `signin/reads/`; `classify(message, usedSignIn)`; the stale warning; the new codes.
- `videosites/VideoJobs.kt`, `PlaylistQueue.kt`, `SubtitleStaging.kt`: keep and pass `signIn`.
- `share/QuickVideoFlow.kt`, `share/QuickShareText.kt`: the card's sign-in buttons, switch and copy; `ErrorStep.SIGN_IN`; the notification action.
- `browser/MaglevBrowserView.kt`: `setPrivateMode(true)` → `PrivateMarker.mark`.
- `MaglevEngineModule.kt`: `signInFunctions()` and the new parameters.
- `EngineHost.kt`: `SignInFiles.sweep` at start.
- `plugins/withBackupRules.js`: exclude `app_webview/`.

**B. TS bridge and screens** (`feature/video-sites-sign-in-ui`)

- `modules/maglev-engine/src/MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts`: the functions and types above.
- `utils/videoSites.ts`: the new codes, messages and `'signIn'` step.
- New `utils/signIn.ts`: `signInPageFor`, status helpers.
- `constants/copy.ts`: `signInCopy`.
- `app/add-download.tsx`, `app/download-options.tsx`, `app/choose-videos.tsx`, `components/transfers/VideoWorkBanners.tsx`: the error flow and the Sign-in row.
- `utils/browser/privateHosts.ts` and its wiring in `app/_layout.tsx` and `app/browser.tsx`: epoch, then cleared.

**C. Settings and docs** (`feature/video-sites-sign-in-settings`, after B's types merge)

- `app/settings/video-sites.tsx`: the row.
- New `app/settings/video-sites-sign-in.tsx`, `components/settings/SignInSiteSheet.tsx` and `components/settings/CookiesFileSheet.tsx`.
- `utils/settingsIndex.ts`: the four entries.
- `scripts/test-settings-coverage.js`: the `ALLOW` line.
- `handbook/feature-map.md`: the Video sites row and its model.

## Phone checks

On Android 16, with a release-signed build. **Owner** marks a check that needs the owner to sign in with a personal account; the rest need no account or a throwaway one.

1. Share a YouTube age-restricted video while signed out. The card says "Sign-in needed" and offers Sign in in Maglev's browser.
2. On the add screen, the same link: Sign in in Maglev's browser opens a new tab at Google's YouTube sign-in page.
3. **Owner.** Sign in there with a YouTube account. Google accepts the sign-in in Maglev's browser. If Google refuses, note the page's exact words.
4. **Owner.** Back on the add screen: Try again with my sign-in. The age-restricted video reads and downloads. Settings → Video sites → Sites that use your sign-in still says None yet (the switch was off).
5. **Owner.** Repeat with the switch on. `youtube.com` appears with "When a video needs it · Maglev's browser · Signed in".
6. **Owner.** Share another age-restricted video. The card reads it with no tap, and Download finishes. Then share a normal video: it reads without your sign-in (Download options' Sign-in row shows Don't use).
7. **Owner.** A members-only or private video the account can't watch ends on "youtube.com didn't take your sign-in for this video".
8. **Owner.** Tap Download on the card for an age-restricted video, swipe Maglev away from recents while it reads, and open Maglev. The job finishes or fails with a reason. `run-as com.maglev ls no_backup/signin/run/` is empty after the start, and `run.json` has no record of the old run.
9. While a read with a sign-in runs, `run-as com.maglev ls -l no_backup/signin/run/` shows one file with `-rw-------`; it is gone when the read ends. The file holds only `youtube.com` lines (`run-as com.maglev cat` during a slow read).
10. Turn on private browsing, open youtube.com in a private tab, and while that tab is open share an age-restricted video with `youtube.com` in the list. The read ends on "Private browsing is on". Leave the browser, try again: no private cookies are used (the account stays signed in only if the private tab never visited YouTube; otherwise it ends on Not signed in).
11. Turn on private browsing, open a private tab, swipe Maglev away, then share a video from a listed site (Maglev starts headless). The read ends on "Private browsing is on" until Maglev's UI has opened once and the wipe has run.
12. Import a desktop `cookies.txt` (Netscape) through Settings → Import a cookies file. The row lists its sites. `run-as com.maglev ls cache/` has no copy of it, and `no_backup/signin/cookies.enc` is not readable text.
13. Import a JSON cookies export and a random text file: each gives its own toast, and nothing is stored.
14. With a file covering `youtube.com` from a throwaway account, set `youtube.com`'s source to Cookies file and read an age-restricted video. It works; the import shows the rotation line.
15. Remove `youtube.com` from the file. The site's source falls back to Maglev's browser, and its row shows that.
16. Remove a site with "Stop, and sign out in Maglev's browser". Open the site in Maglev's browser: you are signed out. Other sites stay signed in.
17. Settings search: "cookies", "login", "age restricted" and "members" each find Sites that use your sign-in; "cookies.txt" finds Import a cookies file. Each opens the row and highlights it.
18. `adb shell bmgr backupnow com.maglev` (or a Google backup check), then inspect: no `app_webview/`, no `no_backup/` content in the backup set.
19. Share the debug log after a failed read with a sign-in: no cookie value, no `run/` path content, and no site names from the list.
20. Any site via the any-site fallback that asks for a sign-in (for example an Instagram post): the same buttons appear, and Use my sign-in works after signing in to Instagram in Maglev's browser. **Owner** if it needs a personal account.

## Sources

- Android `CookieManager.getCookie`: returns "the cookies as a string, using the format of the 'Cookie' HTTP request header" — https://developer.android.com/reference/android/webkit/CookieManager#getCookie(java.lang.String)
- Chromium WebView `CookieManager::GetCookie` and `GetCookieInfo`, both via `GetCookieListAsyncHelper` with `net::CookieOptions::MakeAllInclusive()` (HttpOnly included) — https://chromium.googlesource.com/chromium/src/+/main/android_webview/browser/cookie_manager.cc
- Chromium `CanonicalCookie::BuildCookieAttributesLine` (domain, path, expires, secure, httponly, partitioned, samesite) — https://chromium.googlesource.com/chromium/src/+/main/net/cookies/canonical_cookie.cc
- androidx.webkit `CookieManagerCompat.getCookieInfo`, added in 1.6.0, needs `WebViewFeature.GET_COOKIE_INFO` — https://developer.android.com/reference/androidx/webkit/CookieManagerCompat
- yt-dlp FAQ, "How do I pass cookies to yt-dlp?" (Netscape format, first line `# HTTP Cookie File` or `# Netscape HTTP Cookie File`, newline format) — https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp
- yt-dlp wiki, exporting YouTube cookies, account risk and rotation — https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies
- yt-dlp `YoutubeDLCookieJar` (load, `#HttpOnly_`, 7 fields, skipped-line warning that prints the line, save) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/cookies.py
- yt-dlp writes the jar back on close (`close` → `save_cookies`) and puts a per-format `cookies` field in the info JSON (`_calc_headers`) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/YoutubeDL.py
- yt-dlp `raise_login_required` and `_login_hint` — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/common.py
- yt-dlp YouTube: `_youtube_login_hint`, `_has_auth_cookies`, the "no longer valid … rotated" warning — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_base.py; the playability reasons ("sign in" gets the hint; rate limit) — https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/_video.py
- youtubedl-android 0.18.1 `executeImpl` (stderr becomes `YoutubeDLException(err)`; `--no-cache-dir` added) — https://github.com/yausername/youtubedl-android/blob/0.18.1/library/src/main/java/com/yausername/youtubedl_android/YoutubeDL.kt
- Auto Backup: `getDir()` included, `getNoBackupFilesDir()` always excluded, `root` domain — https://developer.android.com/identity/data/autobackup
- `Os.chmod` — https://developer.android.com/reference/android/system/Os#chmod(java.lang.String,%20int)
- expo-document-picker `copyToCacheDirectory` (default true copies into the cache) — https://docs.expo.dev/versions/latest/sdk/document-picker/
- Google refuses OAuth in embedded WebViews — https://developers.google.com/identity/siwg/best-practices ; a 2026 report of the YouTube `ServiceLogin` sign-in working in an Android WebView — https://github.com/SanuSanal/YouPipe/blob/main/docs/account.md
- Maglev's existing Keystore pattern: `modules/maglev-engine/android/src/main/java/com/maglev/engine/debrid/DebridTokenStore.kt` (branch `feature/debrid-core`)
