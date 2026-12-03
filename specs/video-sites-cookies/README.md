# Sign-in for video sites (1.3)

Some videos only open for signed-in people: private, age-restricted and members-only videos, Instagram posts, and YouTube's "Sign in to confirm you're not a bot". Today Maglev can only say "sign in in the browser and play it". With this feature the reader (yt-dlp) gets your account for that one site, for that one read:

1. **Your account in Maglev's browser.** When a video needs your account, **Sign in to {site}** opens Maglev's browser at the site's sign-in page. **Signed in? Back to the video** brings you back, and **Try again with my account** reads the video again with it. If that works, Maglev asks once whether to use your account on that site automatically next time.
2. **A cookies file**, under **Other ways to sign in**, for sites that won't sign in in Maglev's browser: a `cookies.txt` file (Netscape format) exported from a computer browser. Maglev keeps it encrypted and never backs it up.
3. **Sites that use your account**, a list in Settings → Video sites. A listed site uses your account when a video needs it, with no tap. There is one mode and no source to pick: Maglev uses its browser when it's signed in to the site, otherwise the file.

The screens are the owner-approved mockups (sign-in mockups v2). This page is the spec they are built from; the UI inventory the coordinator keeps lists every surface with its copy.

What can go wrong is about secrets on disk and process death. Each read that uses your account writes that site's cookies to a file yt-dlp can read. Android may close Maglev before the file is deleted, a yt-dlp process can write the file again after Maglev deleted it, and a background read may already run in the new process when the leftover sweep starts. Private browsing must never feed a read: private tabs get their own WebView profile, so their cookies never reach the jar a read looks at. On a WebView without profiles there is one jar for the whole app, and a marker on disk keeps the browser's sign-in blocked until a full cleanup. A playlist you said yes to uses your account for that list only, and must stop using it the moment you stop using your account on the site. The models (`SignInFiles.tla`, `QueueAccount.tla`) check the file lifecycle, both private designs, the playlist's yes, and the rejected designs.

Check it:

```bash
node scripts/check-models.js specs/video-sites-cookies
```

Everything else in this page (what the screens say, the bridge, the cookie conversion) is layout, copy and pure functions, which need no model.

**Gate before any code: phone check 3. Passed (2026-12-02).** Using your YouTube account through Maglev's browser rests on Google accepting a sign-in inside Maglev's WebView. Run check 3 on Android 16 with a debug build that uses the real `MaglevBrowserView` user agent before PR A starts, and write the result here. The owner signed in to Google and YouTube inside Maglev's browser on Android 16, and Google neither refused nor warned, so **Sign in to youtube.com** stays in 1.3 and PR A goes ahead. Had Google refused, it would have been cut, the cookies file would have become the main path for YouTube, and its screens would have been designed again (owner review) before PR A.

| Check 3 result | Date | Build |
|---|---|---|
| Passed: signed in to Google and YouTube in Maglev's browser on Android 16; Google did not refuse or warn | 2026-12-02 | Debug build, real `MaglevBrowserView` user agent |

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Keep the existing code `SITE_NEEDS_LOGIN` for "this read needs your account". Add `SITE_SIGN_IN_REFUSED` for "a read used your account and the site still refused it", and `SITE_BLOCKED_WITH_SIGN_IN` for "a read used an account that looks valid and YouTube still blocked it". | `SITE_NEEDS_LOGIN` is already in Kotlin, TS, the card, the copy and `test-video-sites`. The next step differs for each: the first offers to sign in, the second says your account can't watch this video, and the third must not ask you to sign in again, because a sign-in won't fix it (YouTube may also want PO tokens or a solved n-challenge, which Maglev doesn't send; see [YouTube](#youtube)). |
| 2 | The browser's sign-in is read from the **live** jar of the WebView's **Default profile** at every read. Maglev never stores a copy of browser cookies. | No second copy of the secrets to protect. The jar is always the newest: when YouTube rotates its cookies while you browse in Maglev's browser, the next read gets the rotated ones. Signing out in the browser (or clearing its data) stops it at once. |
| 3 | Cookies come out of the jar with `CookieManagerCompat.getCookieInfo` (androidx.webkit 1.6+, Maglev ships 1.14.0), after `CookieManager.flush()`. Without `WebViewFeature.GET_COOKIE_INFO` Maglev's browser can't share its sign-in on this phone: every **Sign in to {site}** button is hidden, and a read that would need the browser ends on the permanent `SIGN_IN_BROWSER_UNSUPPORTED`, which points to Other ways to sign in. `SIGN_IN_UNAVAILABLE` is only for temporary failures. | `getCookieInfo` returns Set-Cookie lines built by Chromium's `BuildCookieAttributesLine`, so a Netscape line can be written without guessing. It includes HttpOnly cookies: Chromium's `GetCookieListAsyncHelper` asks with `CookieOptions::MakeAllInclusive()`. `getCookie` returns only `name=value` pairs: a fallback built on it would invent the domain, path and flags and merge same-named cookies of different hosts, so there is none. A missing feature never comes back by trying again, so it gets its own code and never says "Try again". `flush()` puts the jar on disk before the read, so a rotation the page just made survives Android closing Maglev during the read (Seal and YTDLnis both flush first). |
| 4 | Only cookies whose domain is the site or one of its subdomains go into the file. "The site" is `RegistrableHost.of(host)` (the Kotlin rule the browser already uses), then the [alias table](#sites-aliases-and-extractors). A site that is a shared hosting suffix (`github.io`, `blogspot.com` …) is refused with `SIGN_IN_BAD_SITE`. When a read asks for an account, the site is the one **the extractor that asked** belongs to, not the link's. | Never the whole jar. There is no parent above a registrable domain, so "the site and its subdomains" is everything a site's own pages can set for it. One rule in Kotlin, not a third copy: headless reads need it with no JS, and the TS `SLD` set already differs from Kotlin's `SECOND_LEVEL`. A shared hosting suffix would cover every user's site under it. A blog page with an embedded YouTube video asks for your YouTube account, not the blog's. |
| 5 | The cookies file given to yt-dlp is a fresh temp file per read, never the stored import. The sweep lists `run/` and deletes every file that is not a live record of this run. | yt-dlp writes its whole cookie jar back to the `--cookies` path when it closes (`YoutubeDL.close` → `save_cookies` → `cookiejar.save()`), creating the file again if Maglev deleted it. A yt-dlp process that outlives its read (a kill that lands while it closes; youtubedl-android's interrupt path calls `process.destroy()` and returns without waiting) can do that after its record is gone, so a sweep that went only by ledger names would never find the file. |
| 6 | The imported cookies file is kept in `noBackupFilesDir`, **encrypted** with AES-256-GCM. The key lives in the Android Keystore (alias `maglev_signin`, `PURPOSE_ENCRYPT \| PURPOSE_DECRYPT`, no user authentication, no unlocked-device requirement), the same pattern `DebridTokenStore` uses for debrid keys. | `noBackupFilesDir` keeps it out of Auto Backup and device transfer. Encryption is defence in depth for a file that can hold long-lived sessions for many sites: a copy of the file off the phone (a rooted phone, a forensic image) can't be read without the non-exportable key. Headless reads run while the phone is locked, so the key must not need an unlock or a user check. Not `androidx.security:security-crypto` (deprecated) and not `expo-secure-store` (a headless start has no JS). The honest limit: Maglev's WebView jar is not encrypted by Maglev, so this protects the imported file, not the browser. |
| 7 | The WebView's data folder (`app_webview/`, which also holds the private profiles) is excluded from Auto Backup and device transfer. | Auto Backup includes everything under `getDir()`, and the WebView keeps its cookie database in `app_webview/`. Without this, a sign-in made in Maglev's browser would go to the user's Google Drive backup. This also drops Search's site-check clearances from backups; they are tied to the phone's address anyway. Backups made before 1.3 already hold the jar; the 1.3 release notes say so. |
| 8 | **One mode: when a video needs it.** A listed site is read without your account first and again with it only when the site asks. There is no "Every time" mode, for any site. | yt-dlp's own guidance for YouTube: "By using your account with yt-dlp, you run the risk of it being banned … Use it only when necessary." One mode for every site keeps the list a plain yes or no, and a shared link, playlist page or subtitle fetch never carries the account unless the site asked. |
| 9 | **No source to pick.** For each read, Maglev uses its browser when the browser is signed in to the site, otherwise the cookies file when it covers the site, otherwise whatever the browser has for the site (see [Where your account comes from](#where-your-account-comes-from)). No bridge function takes a `source`. | A choice the user can't judge ("Maglev's browser" or "Cookies file") is a setting that can only be wrong. The browser is the newest source when it's signed in; the file is for sites that won't sign in there. |
| 10 | Cookies from private browsing are never used. **Main design:** each private WebView calls `WebViewCompat.setProfile(view, "private-<n>")` before anything else, when `WebViewFeature.MULTI_PROFILE` is supported; reads use only the Default profile; profiles of ended private sessions are deleted at the next start. Maglev's sign-in tab is always a normal tab. **Fallback** (no `MULTI_PROFILE`, or `setProfile` threw): a marker on disk, a live Kotlin count of private views, and a full cleanup (every cookie removed) that alone clears the marker. While the marker is set the browser's sign-in is refused (`SIGN_IN_PRIVATE`); an imported file still works. | With profiles a private session's cookies never enter the jar a read looks at, so private browsing no longer blocks your account, and a private visit no longer signs you out of a site (today's per-host wipe expires the site's cookies in the shared jar). Without profiles Maglev can't tell a private cookie from a normal one, and today's per-host wipe misses hosts it never noted, so only removing every cookie makes the marker true again. The model shows an in-memory marker, a cleanup that ignores views opened during it, a cleanup that began while a view was open, the per-host wipe, and a write that skips the epoch check all leak. |
| 11 | The site list, what Maglev knows about each site's sign-in, the sites you said No to, the playlists you said yes to, and the imported file live in Kotlin (`noBackupFilesDir/signin/`), not in the kv store. TS reads and changes them through the bridge. Each site has one entry. | Rule 6: a setting must reach the code it controls. The Quick card, its background job and the playlist queue read after Android closed Maglev, with no JS running, so Kotlin must own them. They are not in Maglev's settings backup either, because they say which sites you are signed in to. |
| 12 | File fetches don't carry cookies in 1.3. The read uses your account; Maglev's own downloader fetches the file links as today. | The read is what sites lock. yt-dlp puts a per-format `cookies` field in its JSON when it has cookies (`_calc_headers`), and `trim` already drops it (not in `FORMAT_KEYS`), so no cookie crosses the bridge or reaches the read cache. Carrying cookies into Rust and into saved download state is a bigger surface; see [What is not done](#what-is-not-done). |
| 13 | "Stop and sign out" also expires the site's **auth domains** (for `youtube.com`: `google.com`, `accounts.google.com`, `accounts.youtube.com`), and its caption says it signs you out of YouTube and Google (Gmail too) in Maglev's browser. | YouTube signs itself back in from the Google session (the `accounts.youtube.com` redirect) when the page loads, so expiring only `youtube.com` cookies would leave you signed in. |
| 14 | Saved Quick card jobs keep only `auto` or `off`. A playlist queue keeps `auto` or `off`, its `usedSite`, and, when you left **Use my account for these N videos** on or tapped **Try these with my account**, **grants** in `signin/grants.json`: at most one per queue and site, however often you tap. Each entry re-checks the list and the grant, and picks its source again, when it reads, and again under the lock when it writes the cookies file; an `auto` read of a job re-checks the list there too. A queue's grants end with the queue (done, stopped or dismissed: `SignInGrants.revokeQueue`), when you tap **Stop using my account** on its card on Transfers, or when you stop using your account on the site. | A job or queue saved with "use my account" as a plain flag would keep sending the account after you stopped using it on the site or signed out. The grant is yes for that list only, kept where the stop can reach it under the same lock as the write (model `QueueAccount.tla`). A grant that outlived its queue would be a yes you can neither see nor take back, so it ends with the queue, and a running queue's card can take it back. |
| 15 | `classify` reads only yt-dlp's `ERROR:` lines; the rotation check reads only its `WARNING:` lines, and only for `youtube.com`. | A read with your account leaves out `--no-warnings` so the rotation warning reaches stderr. Without the split, an unrelated failure (an HTTP 403, "Requested format is not available") whose stderr also holds a warning with "cookies" or "sign in" would be classified as a sign-in failure. yt-dlp's rotation warning is YouTube's only, so the stale flag is YouTube's only. |
| 16 | "Maglev knows you're signed in" means: for `youtube.com`, yt-dlp's auth-cookie check passes on the jar and the stale flag is clear; for any other site, you came back through **Signed in? Back to the video** from Maglev's own sign-in tab for that site, a cookie for the site appeared while the tab was open that wasn't there when its first page loaded, and the jar still has cookies for it (the "signed in here" record); for a site the readable cookies file covers, the file. Cookies from visiting a site never count. The record goes when any clear removes the site's cookies (`SignInCookies.expire`), and when a read that used the browser for the site ends on `SITE_SIGN_IN_REFUSED` or `SIGN_IN_MISSING`. | A visit leaves cookies on most sites, so "the jar has cookies" says nothing about a sign-in. Saying "Signed in" from them would be a fabricated value (reality rule 2). Only YouTube has a check Maglev can make; for every other site the honest signal is that you said so in Maglev's own sign-in tab, and that the sign-in left a cookie behind. Tapping the bar without signing in leaves no new cookie, so nothing is recorded. A record that outlived a sign-out, a cleared cookie or an expired session would say "Signed in here" while you're signed out, so every clear and every refused read drops it, and the row says "Not signed in yet", the honest answer when Maglev can't tell. |
| 17 | **Only copy keyed by a known code reaches the user.** Screens, the card, notifications, toasts, Copy details and accessibility labels show the text Maglev's copy holds for the error's code, with one fixed fallback. Never a native `message`, never a code string, never yt-dlp's own text. | yt-dlp's stderr can hold cookie lines, account names and paths; a native message is English written for logs. See [Copy only from codes](#copy-only-from-codes) for the eight places that leak today and the check that keeps them closed. |

Sources for these decisions are in [Sources](#sources).

## States

A read of one link (Kotlin, `VideoSites.resolve`), the design that passes:

```mermaid
stateDiagram-v2
  state "Reading without your account" as Plain
  state "Picking where the account comes from" as Pick
  state "Checking the private marker" as Check
  state "Taking the site's cookies" as Taking
  state "Writing the site's cookies file" as Writing
  state "Reading with your account" as Signed
  state "Needs your account" as Needs
  state "Your account can't watch this" as Refused
  state "Blocked even with your account" as Blocked
  state "Private browsing is on" as Private
  state "Can't use Maglev's browser" as Unsupported
  state "Nothing for this site" as Missing
  [*] --> Plain: signIn off or auto
  [*] --> Pick: signIn on (Try again with my account, Use my account)
  Plain --> [*]: the video
  Plain --> Pick: the site asks, and the site is listed or this queue has a grant for it (auto)
  Plain --> Needs: the site asks, no list entry, no grant
  Pick --> Check: the browser (signed in, or nothing else covers the site)
  Pick --> Taking: the cookies file covers the site
  Pick --> Unsupported: the browser would be needed and GET_COOKIE_INFO is missing
  Check --> Private: the marker is set (fallback only)
  Check --> Taking: the marker is clear (epoch noted)
  Taking --> Missing: no cookies for the site
  Taking --> Writing: the lines are built, the name recorded first
  Writing --> Private: the marker was set or the epoch moved since the check
  Writing --> Needs: what allowed the read is gone (an auto read: the site left the list; a queue entry: the list entry and the grant)
  Writing --> Signed: the file is written (0600)
  Signed --> [*]: the video (the file is deleted)
  Signed --> Refused: the site still asks, and the account looks stale or can't watch it (the file is deleted)
  Signed --> Blocked: YouTube still blocks, and the account looks valid (the file is deleted)
```

The cookies file and the private marker (`SignInFiles.tla`):

```mermaid
stateDiagram-v2
  state "Recorded in signin/run.json" as Recorded
  state "File on disk, yt-dlp reading" as Running
  state "Left behind by a closed run" as Left
  state "Written back by a yt-dlp that outlived its read" as Late
  [*] --> Recorded: reserve (sweeps first)
  Recorded --> Running: write (marker clear, epoch unchanged, still allowed)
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

A playlist's yes (`QueueAccount.tla`):

```mermaid
stateDiagram-v2
  state "No grant" as None
  state "Granted for this list and site" as Granted
  [*] --> None: Download N videos with Use my account off
  [*] --> Granted: Download N videos with Use my account on (grant written before the queue)
  None --> Granted: Try these with my account
  Granted --> None: Stop using my account (the site's sheet or the queue's card), or the queue is done, stopped or dismissed
```

## Where your account comes from

`SignInSources.pick(site)` in Kotlin, at every read that uses your account, in this order:

1. **Maglev's browser, signed in:** `GET_COOKIE_INFO` is supported, the private marker is clear, and Maglev knows the browser is signed in to the site (decision 16, without the file part).
2. **The cookies file:** it covers the site. Private browsing doesn't matter. If it can't be decrypted, the read ends on `SIGN_IN_FILE_UNREADABLE`.
3. **Maglev's browser, whatever it has:** the jar has at least one cookie for the site. This is what makes **Try again with my account** work for someone who signed in in Maglev's browser by browsing, without the sign-in tab.
4. Otherwise: `SIGN_IN_BROWSER_UNSUPPORTED` when steps 1 and 3 were skipped for a missing `GET_COOKIE_INFO`; `SIGN_IN_PRIVATE` when they were skipped for the marker; else `SIGN_IN_MISSING`.

| Source | What it is | Stored by Maglev |
|---|---|---|
| `browser` | The site's cookies in Maglev's browser: the Default profile's jar, never a private profile | Nothing. Read live at each read. |
| `file` | The site's lines from your imported cookies file | `signin/cookies.enc`, AES-256-GCM, Keystore key `maglev_signin` |

The source is reported back in the read answer (`signIn.source`) and in a sign-in error's `details.source`, so `SIGN_IN_MISSING` can say which place had nothing.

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

`SHARED_HOSTS` (hosting suffixes from the public suffix list's private part that a video link may use): `github.io`, `gitlab.io`, `blogspot.com`, `netlify.app`, `vercel.app`, `pages.dev`, `web.app`, `firebaseapp.com`, `appspot.com`, `herokuapp.com`, `neocities.org`, `glitch.me`. `RegistrableHost.of("alice.github.io")` is `github.io`, so a link there gets `SIGN_IN_BAD_SITE` instead of an account that would cover every `github.io` site.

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

The site goes back in the error's details (`details.site`), and TS uses that site for every later call (`signInStatus`, Try again with my account, Sign in to {site}, the next-time question).

**Sign-in pages, extra URLs, auth cookie names and auth domains.**

| Site | Sign-in page | Extra URLs read for cookies | Auth cookie names (never dropped by the cap) | Auth domains (expired by Stop and sign out) |
|---|---|---|---|---|
| `youtube.com` | `https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F` | `https://music.youtube.com/` | `LOGIN_INFO`, `SID`, `HSID`, `SSID`, `APISID`, `SAPISID`, `__Secure-1PSID`, `__Secure-3PSID`, `__Secure-1PAPISID`, `__Secure-3PAPISID` | `google.com`, `accounts.google.com`, `accounts.youtube.com` |
| any other | the video page, or `https://{site}/` when the page belongs to another site (the embedded case) | none | none known | none |

## Flows

### A video needs your account

Where: Add a link (`app/add-download.tsx`), Download options (`app/download-options.tsx`), Choose videos (`app/choose-videos.tsx`), the Quick card (`share/QuickVideoFlow.kt`). The same error block is used on the three screens; the card has its own small version with the same buttons and rules.

1. The read ends on `SITE_NEEDS_LOGIN` with `details.site`. The screen calls `signInStatus(details.site)` and builds the block from its `known`, `browser.available` and `privateActive` (helper `signInBlock(status, code)` in `utils/signIn.ts`; the card uses the same rules in `QuickShareText`).
2. **Maglev can't tell you're signed in** (`known` false; mockup frame 1): title **This video needs your account**, body "{site} only shows this video to people who are signed in.", then **Sign in to {site}** (filled) with the caption "Opens Maglev's browser. Come back here when you're done.", then **Try again with my account** (for people who know they're already signed in in Maglev's browser). Add a link also shows **Paste another link** under these.
3. **Maglev knows you're signed in** (`known` true; frame 3): the same title and body, the line **Signed in to {site}**, then **Try again with my account** (filled) and **Sign in with another account**. For YouTube this shows whenever the auth-cookie check passes; for other sites only after you came back through the sign-in tab's **Signed in? Back to the video** (or when the cookies file covers the site).
4. **Try again with my account** reads again with `signIn: "on"` and `fresh: true`. **Sign in to {site}** and **Sign in with another account** open the sign-in tab (below).
5. **When the read with your account works** and the site is neither listed nor declined (`signInStatus.listed` and `.declined` false), the screen shows the question above the formats (frame 4): **Use your account on {site} automatically next time?** with **Yes** and **No**, and for `youtube.com` the risk line "Using your account for lots of downloads can get it limited or banned by YouTube." **Yes** calls `signInAddSite(site)`. **No** calls `signInDeclineSite(site)` and hides it; it never comes back for this site. Leaving the screen without an answer asks again after the next read with your account that works. On the Quick card the same question sits above Download after it worked.
6. **Phone limits** (frame 9). Without `GET_COOKIE_INFO` (`browser.available` false) no **Sign in to {site}** button is shown anywhere: step 2's buttons become **Other ways to sign in** (filled; opens Settings → Sites that use your account with Other ways to sign in open) and **Try again with my account** only when the cookies file covers the site. On a fallback WebView with private browsing on (the `privateBrowsing` setting on and `browserPrivateIsolation().profiles` false), **Sign in to {site}** first asks: title "Private browsing is on", body "On this phone, signing in only lasts until you leave the browser.", with **Close** and **Open settings** (Settings → Browser → Privacy and site data). This dialog is the only place TS reads the private-browsing setting; every read decision is Kotlin's marker.

### The sign-in tab

Frame 2. `openSignInTab(site, pageUrl)` in `utils/signIn.ts` opens Maglev's browser on top of the screen that asked, at the site's sign-in page (the table above).

- The tab is always a **normal** tab, never a private one, even with private browsing on. With profiles it can't leak into private tabs or take their cookies. With private browsing on, the bar adds one muted line above its button: "This tab isn't private, so you stay signed in. Your private tabs stay private." (On a fallback WebView with private browsing on, step 6's dialog comes first and no tab opens.)
- A fixed bar at the bottom: **Signed in? Back to the video**. It stays while you move between the site's pages. When the tab's first page has finished loading, the tab calls `signInBeginTab(site)`: Kotlin notes which cookies (domain and name) the jar holds for the site, keeps the note in memory and answers a `tabToken`. Tapping the bar calls `signInRecordTab(site, tabToken)`, closes the tab, returns to the screen that opened it, and that screen calls `signInStatus(site)` again. Kotlin records "signed in here" (and for `youtube.com` clears the stale flag) only when the jar now has a sign-in cookie for the site that the note didn't: for a site with known auth cookie names (`SignInSites.authCookieNames`) one of those names, and for any other site a new cookie that has an expiry and is Secure or HttpOnly, so a login page's own CSRF or consent cookie doesn't count; then frame 1 becomes frame 3. Otherwise it records nothing, the screen stays on frame 1, and the row stays "Not signed in yet". A tap before the first page loaded, or after Android closed Maglev (the note is gone), records nothing. The note is taken after the first load, not when the tab opens, so the cookies the sign-in page itself sets on a first visit don't count as a sign-in.
- **One sign-in tab per site.** Opening it again for the same site focuses that tab and loads the sign-in page in it (and takes a new note); the tab keeps `signInFor: {site}` in the tab list (`components/browser/useTabs.ts`), and loses it when you close the tab or tap the bar.
- **Pop-ups.** A page in the sign-in tab that opens a window on your tap (`window.open` with a user gesture, the way "Continue with Google" or "Log in with Apple" open) skips the pop-up prompt and opens as a child tab that inherits `signInFor` and the bar; the one-tab-per-site rule allows this child. `MaglevBrowserView`'s `onCreateWindow` already gets `isUserGesture`; the new part is passing the opener tab to JS so `useTabs` can give the child its `signInFor`. A window opened without a tap still meets the pop-up prompt. These sign-ins may still fail: the child tab has no `window.opener`, so the first page never hears back, and Google refuses its sign-in inside a WebView (see [What is not done](#what-is-not-done)).
- **From the Quick card** Maglev has no screen under the browser. Like More options' `holder`, the card asks Kotlin for a one-shot **sign-in ticket** (`SignInTickets.issue(site)`: 128 random bits, kept in memory for 2 minutes, mapped to the site the card already has from `details.site`) and opens `maglev://download-options?url=<link>&signInTicket=<ticket>`. Download options calls `router.setParams({signInTicket: undefined})` first, so a remount or the read after Back to the video never fires it again, then `signInTakeTicket(ticket)`; for an answer `{site}` it opens the sign-in tab for that site on top. **Back to the video** then lands on Download options, which reads again. `redirectSystemPath` in `app/+native-intent.tsx` drops every other `signIn…` parameter from a `maglev://` link, the way it drops `from`; a web page can send a `maglev://` link but can't make a ticket Kotlin issued, so it can't open the sign-in tab. A ticket lost to Android closing Maglev just opens Download options without the tab, where the read shows the block.
- `openSignInTab(site, pageUrl)` always pushes the `/browser` stack screen (`router.push('/browser', {signInFor})`), even with the Browse tab on, so Back to the video returns to the screen that opened it.
- The system Back button closes the tab like the bar, without `signInRecordTab`.

### Download options

A **Your account** row with two chips, **Don't use** and **Use my account** (frame 4), shown when the read used your account (the answer's `signIn.used`), the site is listed, or `known` is true. It starts on **Use my account** when the read used it. Changing it reads again with `signIn: "off"` or `"on"` and `fresh: true`, with "Checking the video again…" above the list while it reads. There is no caption naming a source.

### The Quick card, its background job, the playlist queue

They read with `signIn: "auto"`, so a listed site works with no tap. A job written to disk keeps `signIn` as `"auto"` or `"off"` only (decision 14); a Download options read with `"on"` is saved as `"auto"`. After Android closes Maglev, the job or queue reads again and the Kotlin list (and the queue's grant) decides, with no JS.

The card's sign-in error has the same buttons and rules as steps 2 and 3, with no switch: **Sign in to {site}** opens Download options with the sign-in tab on top, through a sign-in ticket (see [The sign-in tab](#the-sign-in-tab)); ✕ closes the card. In the background the job's notification is titled with the card title ("Needs your account") and has one action, **Open**, which opens Download options for the video (`maglev://download-options?url=`).

**Choose videos** (frame 6). When reading the playlist needed your account (the playlist answer's `signIn.used`) and the site isn't listed, above **Download N videos**:

- **Use my account for these {n} videos**, a switch, on: every video in this list uses your account when it needs it. `videoQueueStart` gets `useAccount: true` and `usedSite`; Kotlin writes the grant before the queue (decision 14).
- **Also use it on {site} next time**, a switch, off: when on, Download N videos also calls `signInAddSite(site)`.
- For `youtube.com`, the risk line under them.

With the first switch off, entries that need your account end on `SITE_NEEDS_LOGIN`.

**Transfers** (frame 7):

- A failed Quick card job with a sign-in code shows a banner: the card title for its code ("Needs your account"), the video's title under it, and **Open**, which opens Download options for that video (the code's table below). `SITE_RATE_LIMITED` has no action.
- A queue's entries that ended on `SITE_NEEDS_LOGIN` or `SIGN_IN_MISSING` say **Needs your account** (lock icon, warning tone), and each keeps the site from its error (`details.site`, the site of the extractor that asked, which can differ from the playlist's). When any do, the queue card shows **Try these with my account**: `videoQueueRetryWithAccount(id)` writes one grant per site those entries need, sets the queue's `signIn` to `auto`, and runs only those entries again, with your account. This is the usual way to reach it: a public playlist reads without your account, so Choose videos shows no switch, and its age-restricted entries end here. If the retry is refused, the card shows "Couldn't run these again." (`queueRetryFailed`).
- An entry that never ran because the list stopped itself says **The list stopped**; the queue card's line is "The list stopped. {reason}". An entry you stopped keeps today's "Not added: you stopped". A list stops itself when every later video would fail the same way (the "Stops itself" rows below): the entry whose read stopped it keeps its own label, the rest say The list stopped, and the queue ends as done, not as stopped by you (`ListStopsItself` in `specs/video-sites-quick/PlaylistQueue.tla`). **Try these with my account** is offered only when entries need your account and the list didn't stop itself for another reason: after `SIGN_IN_MISSING` it runs the stopped entries too; after a rate limit, private browsing, an unreadable file or a browser that can't share its sign-in it isn't offered, since running the list again at once would fail the same way (and, for a rate limit, works against the account-risk rule).
- A running queue that has a grant shows **Stop using my account** on its card (`videoQueueStopAccount(id)` → `SignInGrants.revokeQueue`): that queue's grant goes, the list is untouched, and the entries left read without your account unless the site is listed. This is the only way to take back a yes for a playlist on a site that isn't listed (it has no Settings row). Added after the second review; the v2 mockups don't draw it.

What each code does:

| Code | Queue entry label | Queue | Notification title and action | Transfers banner action |
|---|---|---|---|---|
| `SITE_NEEDS_LOGIN` | Needs your account | Goes on | Needs your account · **Open** | **Open** |
| `SITE_SIGN_IN_REFUSED` | Your account can't watch this | Goes on | Your account can't watch this · **Open** | **Open** |
| `SITE_BLOCKED_WITH_SIGN_IN` | YouTube blocked it | Goes on | YouTube blocked it · **Open** | **Open** |
| `SITE_RATE_LIMITED` | Too many videos for now | Stops itself; reason "YouTube is limiting your account for up to an hour." | Too many videos for now · none | none |
| `SIGN_IN_PRIVATE` | Private browsing is on | Stops itself; reason "Private browsing is on." | Private browsing is on · **Open** | **Open** |
| `SIGN_IN_MISSING` | Needs your account | Stops itself; reason "Maglev isn't signed in to {site}." | Needs your account · **Open** | **Open** |
| `SIGN_IN_FILE_UNREADABLE` | Import your cookies file again | Stops itself; reason "Import your cookies file again." | Import your cookies file again · **Open** | **Open** |
| `SIGN_IN_BROWSER_UNSUPPORTED` | Can't use Maglev's browser | Stops itself; reason "Maglev's browser can't share its sign-in on this phone." | Can't use Maglev's browser · **Open** | **Open** |
| `SIGN_IN_UNAVAILABLE` | Couldn't use your account | Goes on (it can be temporary) | Couldn't use your account · **Open** | **Open** |

**Open** always lands on Download options for that video, which reads again and shows the code's block. `ErrorStep.OPEN` in `QuickShareText.kt` and `'open'` in `VideoSiteErrorStep` carry it. A queue's summary line counts entries by label ("3 need your account").

### Settings → Video sites → Sites that use your account

Frames 10 to 13.

- Video sites gets one row, **Sites that use your account** (caption: "None yet", "youtube.com" or "youtube.com and 2 more"), which opens `app/settings/video-sites-sign-in.tsx`.
- That page: the intro, one row per site, **Add a site**, and a collapsed **Other ways to sign in** row (caption "For sites that won't sign in here").
- **A site row** shows only the site and its status (`status` from `signInSites`):

  | Status | Shown when | Tone |
  |---|---|---|
  | **Signed in** | `youtube.com`, the auth-cookie check passes and the stale flag is clear | normal |
  | **Not signed in** | `youtube.com`, otherwise | warning, with the warning icon |
  | **Signed in here** | another site, recorded by `signInRecordTab` and the jar still has cookies for it | normal |
  | **Not signed in yet** | another site, otherwise | warning, with the warning icon |
  | **Uses your cookies file** | the browser isn't signed in by the rules above and the readable file covers the site | normal |
  | **Turn off private browsing to use it** | the fallback marker is set and the file doesn't cover the site | warning, with the warning icon |

  Visit cookies never make a row say signed in (decision 16). On a phone where private browsing blocks it, every row the file doesn't cover says so.
- **Tapping a site** opens a short sheet (`components/settings/SignInSiteSheet.tsx`): its status, **Sign in to {site}** (hidden without `GET_COOKIE_INFO`) and **Stop using my account**.
- **Stop using my account** asks (frame 12): "Stop using your account on {site}?" with **Stop, stay signed in**, **Stop and sign out** and **Cancel**. Under Stop and sign out: for `youtube.com` "Also signs you out of YouTube and Google (Gmail too) in Maglev's browser.", for other sites "Also signs you out of {site} in Maglev's browser." Stay signed in removes the site from the list; Maglev's browser stays signed in. Sign out also expires the site's cookies (and its auth domains) in Maglev's browser.
- **Add a site** opens a sheet with one field, **Site** ("youtube.com", or a link: Kotlin keeps the site part), and **Add**, which calls `signInAddSite`. A bad entry shows its error under the field. Adding a site that is already listed opens its sheet instead of making a second entry.
- **Other ways to sign in** opens in place (frame 11): "If a site won't let you sign in in Maglev's browser, you can bring your sign-in from a computer as a cookies file.", three numbered steps ("On a computer, sign in to the site in Chrome or Firefox." / "Use a browser add-on that saves a "cookies.txt" file." / "Send the file to your phone and tap Import here."), then **Import a cookies file** with the caption "Maglev keeps it encrypted on this phone and never backs it up."
- After an import the button becomes a row: **Cookies file** · "Covers vimeo.com and nebula.tv. Imported 2 Dec." with **Replace** (the file picker again) and **Remove** (calls `signInRemoveCookies()`). When the file can't be decrypted any more, the row's caption is "Import your cookies file again" in warning tone, with Replace and Remove.
- **Import errors are inline**: a file Maglev can't use shows why, in red, right under the button (the `importErr…` copy for its `COOKIES_FILE_*` code; never the native message). A good import shows "Imported cookies for {n} sites." under the row, and only when the file covers `youtube.com`, the YouTube tip under that.
- Import uses `expo-document-picker` with `copyToCacheDirectory: false`, so no copy of the file is left in the app's cache, and hands the `content://` address to `signInImportCookies`. Kotlin refuses any other scheme.
- Opened from **Open cookies file** or **Other ways to sign in** on an error, the page opens with Other ways to sign in expanded (`?other=1`).

### Settings → Browser → Privacy and site data (fallback phones only)

Frame 13. When `browserPrivateIsolation().profiles` is false, turning **Private browsing** off asks first: "Turn off private browsing?" / "On this phone, turning it off signs you out of every site in Maglev's browser. You'll need to sign in again to use your account." with **Turn off and sign out** and **Keep it on**. Turn off sets the setting off; the private views close, and when the last one closes Kotlin's full cleanup removes every cookie (and every "signed in here" record). Keep it on closes the dialog. Phones with profiles turn it off with no dialog.

## Copy

All TS copy lives in `constants/copy.ts` under `signInCopy`; the card's and notifications' copy lives in `QuickShareText.kt` (Kotlin), mirrored in `quickShareCopy.video.errorTitles` and checked by `test-video-sites`. `{site}` is the site, `{n}` a count.

| Key | Text |
|---|---|
| `needsTitle` | This video needs your account |
| `needsTitleShort` | Needs your account |
| `needsBody` | {site} only shows this video to people who are signed in. |
| `signInTo` | Sign in to {site} |
| `signInToCaption` | Opens Maglev's browser. Come back here when you're done. |
| `tryWithAccount` | Try again with my account |
| `signedInTo` | Signed in to {site} |
| `anotherAccount` | Sign in with another account |
| `otherWays` | Other ways to sign in |
| `otherWaysCaption` | For sites that won't sign in here |
| `askNextTime` | Use your account on {site} automatically next time? |
| `yes` / `no` | Yes / No |
| `ytRisk` | Using your account for lots of downloads can get it limited or banned by YouTube. |
| `optionsRow` | Your account |
| `optionsDontUse` / `optionsUse` | Don't use / Use my account |
| `checkingAgain` | Checking the video again… |
| `tabBar` | Signed in? Back to the video |
| `tabNotPrivate` | This tab isn't private, so you stay signed in. Your private tabs stay private. |
| `privateSignInTitle` | Private browsing is on |
| `privateSignInBody` | On this phone, signing in only lasts until you leave the browser. |
| `openSettings` / `close` | Open settings / Close |
| `queueUseAccount` | Use my account for these {n} videos |
| `queueNextTime` | Also use it on {site} next time |
| `queueTryWithAccount` | Try these with my account |
| `queueListStopped` | The list stopped |
| `queueListStoppedLine` | The list stopped. {reason} |
| `queueNeedAccount` | {n} need your account |
| `queueRetryFailed` | Couldn't run these again. |
| `queueStopAccount` | Stop using my account (the running queue's card; same words as `stopUsing`) |
| `settingsRow` | Sites that use your account |
| `settingsRowNone` | None yet |
| `settingsRowMore` | {site} and {n} more |
| `pageIntro` | When a video needs it, Maglev uses your account for that site only. It gives the downloader a copy of that site's sign-in for one download, then deletes the copy. |
| `statusSignedIn` / `statusNotSignedIn` | Signed in / Not signed in |
| `statusSignedInHere` / `statusNotYet` | Signed in here / Not signed in yet |
| `statusFile` | Uses your cookies file |
| `statusPrivate` | Turn off private browsing to use it |
| `addSite` / `siteField` / `add` | Add a site / Site / Add |
| `siteBad` | That isn't a site Maglev can use your account on. Try something like youtube.com. (`SIGN_IN_BAD_SITE`) |
| `stopUsing` | Stop using my account |
| `removeTitle` | Stop using your account on {site}? |
| `removeKeep` / `removeSignOut` / `cancel` | Stop, stay signed in / Stop and sign out / Cancel |
| `removeSignOutCaption` | Also signs you out of {site} in Maglev's browser. |
| `removeSignOutCaptionGoogle` | Also signs you out of YouTube and Google (Gmail too) in Maglev's browser. |
| `otherIntro` | If a site won't let you sign in in Maglev's browser, you can bring your sign-in from a computer as a cookies file. |
| `otherStep1` / `otherStep2` / `otherStep3` | On a computer, sign in to the site in Chrome or Firefox. / Use a browser add-on that saves a "cookies.txt" file. / Send the file to your phone and tap Import here. |
| `importRow` | Import a cookies file |
| `importCaption` | Maglev keeps it encrypted on this phone and never backs it up. |
| `fileRow` | Cookies file |
| `fileCovers` | Covers {list}. Imported {date}. |
| `fileUnreadable` | Import your cookies file again |
| `imported` | Imported cookies for {n} sites. |
| `importErrUnreadable` | Maglev couldn't open that file. (`COOKIES_FILE_UNREADABLE`) |
| `importErrTooBig` | That file is too big for a cookies file. (`COOKIES_FILE_TOO_BIG`) |
| `importErrJson` | This is a JSON cookies file. Export it as cookies.txt (Netscape format) instead. (`COOKIES_FILE_JSON`) |
| `importErrNotNetscape` | This isn't a cookies.txt file. Export it in Netscape format. (`COOKIES_FILE_NOT_NETSCAPE`) |
| `importErrEmpty` | That file has no cookies Maglev can use. They may have run out. (`COOKIES_FILE_EMPTY`) |
| `replace` / `removeFile` | Replace / Remove |
| `openCookiesFile` | Open cookies file |
| `ytRotation` | For YouTube, export from a private window: sign in, go to youtube.com/robots.txt in the same tab, export, then close the window. Otherwise YouTube signs the copy out. |
| `privateOffTitle` | Turn off private browsing? |
| `privateOffBody` | On this phone, turning it off signs you out of every site in Maglev's browser. You'll need to sign in again to use your account. |
| `privateOffYes` / `privateOffNo` | Turn off and sign out / Keep it on |

`{list}` is up to three sites joined with commas and "and", then "and {n} more". `{date}` is the short date (`2 Dec`). `ytRisk` shows under the next-time question and under Choose videos' switches for `youtube.com`. `ytRotation` shows only in the import result, and only when the file covers `youtube.com`.

## Settings and their search entries

| Setting | Stored | Reaches | settingsIndex entry |
|---|---|---|---|
| A site in the list | `signin/sites.json` (Kotlin) | `VideoSites.resolve` reads it at every read, foreground or headless | `video-sites-sign-in` "Sites that use your account", page `video-sites`, keywords: sign in, signed in, login, log in, account, cookies, private video, age-restricted, age, members, members-only, bot, confirm, youtube, instagram |
| Add a site | same | same | `video-sites-sign-in-add` "Add a site", page `video-sites-sign-in`, page title "Sites that use your account", keywords: sign in, login, account, site, add |
| The imported cookies file | `signin/cookies.enc` (Kotlin) | `SignInCookies.collect` | `video-sites-sign-in-other` "Other ways to sign in", same page, keywords: cookies, cookies.txt, cookies file, netscape, export, computer, desktop, browser add-on, extension, file, import, replace, remove. It points at the **Other ways to sign in** row, which is always there, and a search hit opens it. |
| The next-time answer (Yes / No) | `signin/sites.json` (`declined`) | the question on the error screens and the card | none: not a Settings row; Yes shows up as a listed site |
| Download options' Your account row | per read only; a saved job keeps `auto` or `off` | the read of that download | none: not a Settings page |

`scripts/test-settings-coverage.js` gets two `ALLOW` lines: `"video-sites-sign-in: s.site": "one row per site in the list"` and `"video-sites-sign-in: Cookies file": "only after an import; search lands on Other ways to sign in"`. The site sheet lives in `components/settings/`, so its buttons are not Settings rows.

## Bridge

All new functions are `AsyncFunction`s in `MaglevEngineModule.kt` (a new `signInFunctions()` part, like `videoSitesFunctions()`), resolve an `EngineResult`, run off the main thread, and never return a cookie name or value. The mock engine answers `VIDEO_SITES_UNAVAILABLE`. No function takes a mode or a source.

### Changed

| Function | Change |
|---|---|
| `videoSitesResolve(url, readId?, fresh?, signIn?)` | `signIn`: `"auto"` (default), `"on"` or `"off"`. The answer gains `signIn` (below). |
| `videoSitesOptions(url, readId, takeOver?, fresh?, since?, signIn?)` | Same. A take-over keeps the card's read as it is; a different `signIn` is a new read. |
| `videoSitesResolvePlaylist(url, start?, readId?, signIn?)` | Same. Private playlists need it. |
| `videoSitesSubtitles(url, languages, downloadId, signIn?)` | Same (`"auto"` or `"off"`); the subtitles read follows the site list. |
| `videoQueueStart(queue)` | `queue.signIn` (`"auto"` or `"off"`), `queue.usedSite` (the site the playlist read used your account for, or null) and `queue.useAccount` (Use my account for these N videos). With `useAccount`, Kotlin writes the queue's grant for `usedSite` to `signin/grants.json` before it writes the queue. `useAccount` without a `usedSite` is refused with `INVALID_ARGUMENT` and nothing is written (never a queue that silently has no grant). |

The read answer: `{ ok: true, json, readAt?, signIn: SignInUse }`:

```ts
type SignInUse = {
  used: boolean;                       // the answer came from a read with your account
  site: string;                        // "youtube.com"
  source: 'browser' | 'file' | null;   // null when not used
  stale: boolean;                      // youtube.com only: yt-dlp warned that the account cookies were rotated
};
```

**Joining and caching.** A read that is still running is joined when its **join key** matches: `url + "\u0000" + mode + "\u0000" + startSource`, where `startSource` is `-` for `off` and `auto` (an `auto` read always starts without your account) and the picked source for `on`. An `auto` read that then reads again with your account (the site asked) starts a new `Read` with its own join key (`on`). The **cache key** is what was actually used: `url + "\u0000" + (used ? source : "-")`. A read with your account is cached only in `signin/reads/` (see [Files](#files)).

### New

| Function | Answer | Errors |
|---|---|---|
| `signInStatus(siteOrUrl)` | `SignInStatus` | `SIGN_IN_BAD_SITE` |
| `signInSites()` | `{ sites: SignInSite[], file: CookiesFileInfo \| null }` | none |
| `signInAddSite(siteOrUrl)` | `{ site }`. Adds the site, or does nothing if it is listed; takes it off the declined list. Empties the read cache of reads with your account. | `SIGN_IN_BAD_SITE` |
| `signInDeclineSite(site)` | `{}`. The next-time question's **No**: the site goes on the declined list and the question never shows for it again. | `SIGN_IN_BAD_SITE` |
| `signInBeginTab(site)` | `{ tabToken }`. The sign-in tab's first page has loaded: Kotlin notes the (domain, name) of each cookie the jar holds for the site (`getCookieInfo` on the URLs `collect` asks), in memory under a random token. Opening the tab again for the site replaces the note. | `SIGN_IN_BAD_SITE`, `SIGN_IN_BROWSER_UNSUPPORTED` |
| `signInRecordTab(site, tabToken)` | `{ recorded }`. The sign-in tab's **Signed in? Back to the video**: when the jar now holds a cookie for the site that the note didn't, records "signed in here" for the site and for `youtube.com` clears the stale flag (`recorded: true`); otherwise, or when the note is gone (an unknown token, Android closed Maglev), records nothing. The note is dropped either way. | `SIGN_IN_BAD_SITE` |
| `signInTakeTicket(ticket)` | `{ site: string \| null }`. Download options opened from the Quick card's **Sign in to {site}**: the site the card's ticket was issued for, once (the ticket is deleted), or null for an unknown, used or expired ticket (2 minutes). | none |
| `signInRemoveSite(site, signOut)` | `{ signedOut }`: how many cookie names were expired. Removes the site and every queue grant for it, under `SignInFiles.lock`. With `signOut`, also expires the cookies of the site and of its auth domains in the Default jar through `SignInCookies.expire`, the function `clearCookies` uses too (each host the jar has cookies for under them, host-only and `Domain=` forms, `/` and each directory), which drops the "signed in here" record of each site it touches. Empties the read cache of reads with your account. | none |
| `signInImportCookies(contentUri)` | `{ sites: string[], cookies: number, skipped: number }`. Replaces any earlier file. | `COOKIES_FILE_UNREADABLE`, `COOKIES_FILE_TOO_BIG`, `COOKIES_FILE_JSON`, `COOKIES_FILE_NOT_NETSCAPE`, `COOKIES_FILE_EMPTY`, `SIGN_IN_UNAVAILABLE` (Keystore refused) |
| `signInRemoveCookies()` | `{}`. Removes the whole file. | `SIGN_IN_UNAVAILABLE` |
| `videoQueueRetryWithAccount(id)` | `{}`. For a queue that is done: writes one grant per site the entries need (`SignInGrants.grant`, `SignInFiles.lock`; each entry that ended on `SITE_NEEDS_LOGIN` or `SIGN_IN_MISSING` kept its `details.site`, and one with none uses the playlist page's site), then, under `VideoWork.lock`, sets the queue's `signIn` to `auto` and every such entry, and every entry the list stopped after `SIGN_IN_MISSING`, back to waiting, and runs the queue again. A queue you stopped, that filled the disk, or that stopped itself for another reason is not offered it. Screens show `queueRetryFailed` for any refusal. | `INVALID_STATE` (not done, stopped by you, full, stopped itself for another reason, or no entry to run) |
| `videoQueueStopAccount(id)` | `{}`. **Stop using my account** on a running queue's card: `SignInGrants.revokeQueue(id)` under `SignInFiles.lock`. The site list is untouched. | `INVALID_STATE` (not running, or no grant) |
| `browserPrivateIsolation()` | `{ profiles: boolean }`: true when private views get their own profile. `privateSession.wipe` skips its per-host wipe when true (private cookies never reach the Default jar), which ends today's "a private visit signs you out" problem. | none |

```ts
type SignInStatusWord = 'signedIn' | 'notSignedIn' | 'signedInHere' | 'notSignedInYet' | 'file' | 'private';
type SignInStatus = {
  site: string;
  listed: boolean;
  declined: boolean;                       // you answered No to the next-time question
  known: boolean;                          // Maglev knows you're signed in (decision 16)
  status: SignInStatusWord;                // the row's status (Settings table above)
  browser: { available: boolean; found: boolean; signedIn: boolean | null; here: boolean };
  file: { covers: boolean; unreadable: boolean };
  privateActive: boolean;                  // the fallback marker is set
  stale: boolean;                          // youtube.com only
};
type SignInSite = { site: string; status: SignInStatusWord; addedAt: number };
type CookiesFileInfo = { importedAt: number; sites: string[]; cookies: number; unreadable: boolean };
```

`browser.available` is `GET_COOKIE_INFO`. `browser.found` is "the jar has at least one cookie for the site"; it never makes `known` or `status` say signed in on its own. `browser.signedIn` is known only for `youtube.com`: true when the Default jar holds `LOGIN_INFO` and one of `SAPISID`, `__Secure-1PAPISID`, `__Secure-3PAPISID` for `.youtube.com`, the check yt-dlp makes (`_has_auth_cookies` in `yt_dlp/extractor/youtube/_base.py`); null for every other site. `browser.here` is the `signInRecordTab` record and `found` together. The record is written only when a new cookie appeared during the tab (see [The sign-in tab](#the-sign-in-tab)) and dropped by `SignInCookies.expire` (Stop and sign out, `clearCookies`, the private wipe), by `BrowserData.clear` (every record), and by a read that used the browser for the site and ended on `SITE_SIGN_IN_REFUSED` or `SIGN_IN_MISSING`.

The private cleanup is Kotlin's own (see [Private browsing](#private-browsing-kotlin)); there is no TS call for it. No new events: the settings page and the error screens call `signInStatus` or `signInSites` when they come to the front.

## Error codes, messages and actions

Kotlin sends `details.site` and, for `SIGN_IN_MISSING`, `details.source`. Screens never show the native `message` (decision 17): TS builds the text from `signInCopy` and the code, Kotlin from `QuickShareText` and the code. A screen shows the block's title, its body, then its buttons in the order listed (the first is filled).

| Code | Sent by | Title (also the card's and the notification's title) | Body | Buttons |
|---|---|---|---|---|
| `SITE_NEEDS_LOGIN` | Kotlin (yt-dlp) | This video needs your account (card: Needs your account) | {site} only shows this video to people who are signed in. | See [A video needs your account](#a-video-needs-your-account): Sign in to {site} + Try again with my account, or (signed in) Try again with my account + Sign in with another account |
| `SITE_SIGN_IN_REFUSED` | Kotlin (yt-dlp) | Your account can't watch this | Your {site} account can't watch this video. It may be for members only or private. | Close, Sign in with another account |
| `SITE_BLOCKED_WITH_SIGN_IN` | Kotlin (yt-dlp) | YouTube blocked it | YouTube blocked this video even with your account. Signing in again won't help. Try again later. | Close, Try again (reads once more with the same account) |
| `SITE_RATE_LIMITED` | Kotlin (yt-dlp) | Too many videos for now | YouTube is limiting your account or connection for up to an hour. Try again later. | Close |
| `SIGN_IN_PRIVATE` | Kotlin | Private browsing is on | Turn off private browsing to use your account. On this phone, turning it off also signs you out of every site in Maglev's browser. | Open settings (Privacy and site data), Close |
| `SIGN_IN_BROWSER_UNSUPPORTED` | Kotlin | Can't use Maglev's browser | Maglev's browser can't share its sign-in on this phone. | Other ways to sign in, Close |
| `SIGN_IN_MISSING` (`source: file`) | Kotlin | Not in your cookies file | The cookies file you imported has nothing for {site}. | Open cookies file, Close |
| `SIGN_IN_MISSING` (`source: browser`) | Kotlin | This video needs your account | {site} only shows this video to people who are signed in. | As `SITE_NEEDS_LOGIN` with `known` false |
| `SIGN_IN_FILE_UNREADABLE` | Kotlin | Import your cookies file again | Maglev can't open the cookies file you imported any more. | Open cookies file, Close |
| `SIGN_IN_UNAVAILABLE` | Kotlin | Couldn't use your account | Maglev couldn't use your account just now. Try again. | Try again, Close |
| `SIGN_IN_BAD_SITE` | Kotlin | (inline under the field) | That isn't a site Maglev can use your account on. Try something like youtube.com. | none |
| `COOKIES_FILE_UNREADABLE` | Kotlin | (inline under Import) | Maglev couldn't open that file. | none |
| `COOKIES_FILE_TOO_BIG` | Kotlin | (inline) | That file is too big for a cookies file. | none |
| `COOKIES_FILE_JSON` | Kotlin | (inline) | This is a JSON cookies file. Export it as cookies.txt (Netscape format) instead. | none |
| `COOKIES_FILE_NOT_NETSCAPE` | Kotlin | (inline) | This isn't a cookies.txt file. Export it in Netscape format. | none |
| `COOKIES_FILE_EMPTY` | Kotlin | (inline) | That file has no cookies Maglev can use. They may have run out. | none |

**Open cookies file** and **Other ways to sign in** open Settings → Sites that use your account with Other ways to sign in expanded. **Open settings** for `SIGN_IN_PRIVATE` goes to Settings → Browser → Privacy and site data, which asks before turning private browsing off (frame 13).

`SIGN_IN_UNAVAILABLE` covers only what can pass: a temporary Keystore error (`KeyStoreException`, `ProviderException`, an I/O error), a site over the cookie cap with no auth-name entry, and an unexpected failure while collecting. A missing `GET_COOKIE_INFO` is `SIGN_IN_BROWSER_UNSUPPORTED`.

The lock icon goes with every sign-in title except `SITE_RATE_LIMITED` and `SITE_BLOCKED_WITH_SIGN_IN` (clock) and `SIGN_IN_BROWSER_UNSUPPORTED` (warning).

### Copy only from codes

Rule (decision 17): what a person sees or hears is copy Maglev holds for a known code, with one fixed fallback (`VIDEO_SITE_MESSAGES.SITE_FAILED` in TS, `QuickShareText.errorBody(null, …)` in Kotlin). This covers screens, the card, notifications, toasts, banners, Copy details and accessibility labels. Never a native `message`, never a code string (`SIGN_IN_MISSING`), never yt-dlp's text (`ERROR: [youtube] …`). The debug log may hold a code, never yt-dlp's text.

The places that break it today, all fixed by PR B (TS) or PR A (Kotlin):

| # | Where | What leaks | Fix |
|---|---|---|---|
| 1 | `utils/videoSites.ts` `videoSiteErrorMessage(code, message)` | Returns the native `message` before the code's copy | Takes the code (and `details`) only; unknown code → the fallback |
| 2 | `context/EngineContext.tsx`, the `INTERNAL` wrap of a thrown engine call | `e.message` becomes the result's `message`, which screens show | The wrap puts `e.message` in `debugMessage` only; screens map `INTERNAL` to the fallback |
| 3 | `app/choose-videos.tsx` `startError` | `res.message \|\| C.startFailed` | The code's copy, else `C.startFailed` |
| 4 | `components/transfers/model.ts`, the held line | `t.error.message` | The copy for `t.error.code`, else "Something went wrong" |
| 5 | `components/subtitles/SubtitleSheet.tsx` banners and the folder toast | `state.error.message`, `r.message` | The copy for the code |
| 6 | Accessibility labels built from an error (the error blocks, banners and card) | Whatever text the block got | The label is built from the same code copy as the visible text |
| 7 | Kotlin debug log: `Log.w(TAG, "…${t.message}")` in `PlaylistQueue`, `VideoJobs`, `QuickVideoFlow`, `SubtitleStaging` | A raw `YoutubeDLException` message is yt-dlp's whole stderr, which on a read with your account can hold cookie values | Log the code only (`(t as? VideoSitesException)?.code ?: t.javaClass.simpleName`); a raw `YoutubeDLException` never reaches them (see [Redaction](#redaction-signinredactscrubtext-values)) |
| 8 | `share/QuickShareText.errorBody(code)` | Has no site or source, so the card can't build `{site}` text and is tempted to show the native message | `errorBody(code, site, source)` |

**The check.** A scan for `.message` can't tell an engine result's message from any other, and misses it once it passes through state or a helper. So the native text gets a name nothing else has, and the type checker finds every reader:

- **Rule T (types).** In `MaglevEngine.types.ts`, `EngineResult`'s error field `message` is renamed `debugMessage` (the bridge fills it as before). `npx tsc --noEmit` then flags every old `.message` read of a result, including reads through state (`startError`) and helpers (`model.ts`), and each is rewritten to code copy. `scripts/test-copy-voice.js` then fails on any `debugMessage` read in `app/`, `components/`, `context/` and `utils/`, except in an allow list that names each file and why: `utils/crashLog.ts` (the debug log, which writes it after `DebugLogRedactor`), and the torrent and engine screens that show Rust's own plain-English message today (`app/engine-error.tsx` and any other PR B finds, each read only for a Rust code). A file that shows a video-site or sign-in result is never on the list.
- **Rule C (copy values).** In the same script: every string exported from `constants/copy.ts`, every value of `VIDEO_SITE_MESSAGES`, and every value on the right of `->` in `QuickShareText.errorTitle` and `errorBody` fails if it matches `/\b[A-Z]+_[A-Z_]+\b/` (a code), `/ERROR:/` or `/\[[a-z]+(:[a-z]+)?\]/` (an extractor tag). The `when` keys (`"SITE_NEEDS_LOGIN" -> …`) are codes on purpose and are not scanned.
- **Rule K (Kotlin).** In the same script: in `videosites/` and `share/`, a `\.message\b` inside a `Log.` call or inside a `setContentTitle(` or `setContentText(` call fails.

| Leak | Caught by |
|---|---|
| 1 `videoSiteErrorMessage` | T (the function no longer takes a message; a `debugMessage` read in `utils/` fails) |
| 2 `EngineContext` wrap | T (the wrap writes only `debugMessage`, which no screen may read) |
| 3 `choose-videos` `startError` | T (`res.message` no longer type-checks) |
| 4 `transfers/model.ts` held line | T |
| 5 `SubtitleSheet` banners and toast | T |
| 6 accessibility labels | T (a label built from the result's text has to read `debugMessage`); phone check 34 with TalkBack |
| 7 Kotlin `Log.w(…t.message)` | K |
| 8 `QuickShareText.errorBody` | C (its values hold no code or yt-dlp text) and K (notification text never takes `.message`) |

### How Kotlin tells them apart (`VideoSites.classify(stderr, use)`)

The text is first scrubbed (`SignInRedact.scrub`, below), then split into lines. `errors` = the lines starting with `ERROR:`; when there are none (a crash with no yt-dlp line), the whole text. `warnings` = the lines starting with `WARNING:`. `classify` looks only at `errors`. In this order:

1. `unsupported url` → `SITE_NOT_SUPPORTED`; no-video hints → `SITE_NO_VIDEO`; DRM hints → `SITE_PROTECTED` (as today).
2. `rate-limited by youtube` → `SITE_RATE_LIMITED`. yt-dlp: "…has been rate-limited by YouTube for up to an hour."
3. `--cookies` → sign-in. This is yt-dlp's own hint, appended by `raise_login_required` (`_login_hint`: "Use --cookies-from-browser or --cookies for the authentication") and by the YouTube extractor to every playability reason containing "sign in" (`_youtube_login_hint`). It covers "Sign in to confirm you're not a bot", "Sign in to confirm your age", "Private video. Sign in if you've been granted access to this video" and "This video is only available for registered users". It is checked before the unavailable hints, so a private video now offers your sign-in; a removed video has no such hint and stays `SITE_UNAVAILABLE`.
4. The unavailable hints → `SITE_UNAVAILABLE`; the upcoming hints → `SITE_UPCOMING` (as today).
5. The remaining login hints (`login`, `log in`, `sign in`, `members-only`, `join this channel`, `confirm your age`, `age-restricted`) → sign-in. The bare word `cookies` is removed from `LOGIN_HINTS`.
6. Anything else → `SITE_FAILED` (`VIDEO_SITES_OUTDATED` on the built-in copy, as today).

"Sign-in" then becomes:

- `SITE_NEEDS_LOGIN` when the read used no account.
- `SITE_BLOCKED_WITH_SIGN_IN` when the read used one, the site is `youtube.com`, the lines sent hold yt-dlp's auth cookies (`LOGIN_INFO` and a `SAPISID`), `warnings` has no `account cookies are no longer valid`, and the error is not about the account (no `members-only`, `join this channel`, `private video`, `granted access`).
- `SITE_SIGN_IN_REFUSED` otherwise.

The site is the extractor's site (see [Sites, aliases and extractors](#sites-aliases-and-extractors)), sent as `details.site`.

**Stale (`youtube.com` only).** After a read with your account on `youtube.com`, success or failure, `warnings` holding `account cookies are no longer valid` (yt-dlp: "The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.") sets `signIn.stale: true` and the stored `ytStale` flag, until a later read with your account has no such warning or you come back through the sign-in tab (`signInRecordTab`). A `SITE_SIGN_IN_REFUSED` on `youtube.com` sets it too. While it is set, `known` is false and YouTube's status is **Not signed in**, so the error offers **Sign in to youtube.com** first. Other sites have no stale flag: yt-dlp has no such warning for them. Instead, a read that used the browser for another site and ends on `SITE_SIGN_IN_REFUSED` or `SIGN_IN_MISSING` drops that site's "signed in here" record, so the next block offers **Sign in to {site}** first instead of **Try again with my account** in a loop. For a members-only video this also drops a record that was true; Maglev can't tell the two apart on those sites, and "Not signed in yet" is the honest answer then.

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

## How a read uses your account (Kotlin)

No `CookieManager` call is ever made while holding `SignInFiles.lock`, and nothing under the lock waits for the main thread. `EngineHost`'s start calls `CookieManager.getInstance()` once on the main thread (a warm-up), so that later calls from worker threads in a headless start never need the main thread to start WebView.

0. `SignInGrants.allows(context, site, need)`, under the lock, decides whether this read may use your account. `need` is `explicit` (`signIn: "on"`: you tapped it), `listed` (an `auto` read: the site must be in `sites.json`) or `grant(queueId)` (a queue entry: the site listed or the queue's grant). No: the read ends on `SITE_NEEDS_LOGIN`. Then `SignInSources.pick(context, site)`, holding no lock, decides the source (see [Where your account comes from](#where-your-account-comes-from)); it reads the jar and the file, never the list or the grants.
1. `PrivateMarker.forRead(context)`, under the lock, for the browser source: reads `private.json` and returns `{epoch, dirty}`. With `dirty` the read ends at once on `SIGN_IN_PRIVATE`.
2. `SignInCookies.collect(context, site, source)`, holding no lock:
   - **Browser:** requires `WebViewFeature.isFeatureSupported(GET_COOKIE_INFO)` (step 0 never picks the browser without it; `SIGN_IN_BROWSER_UNSUPPORTED`). Calls `CookieManager.getInstance().flush()` (the Default profile's jar; never `ProfileStore.getProfile` on a private name, which would block deleting it). Then, for each of the page URL (scheme, host and path only), `https://{site}/`, `https://www.{site}/`, `https://m.{site}/` and the site's extra URLs, `CookieManagerCompat.getCookieInfo(CookieManager.getInstance(), u)`. Each string is `name=value; domain=…; path=…; expires=…; secure; httponly; samesite=…`. Keep the first of each (domain, path, name).
   - **File:** decrypts `cookies.enc` and keeps the lines whose domain is the site or a subdomain. `AEADBadTagException`, `KeyPermanentlyInvalidatedException` or a missing key: deletes `cookies.enc`, sets `unreadable: true` in `cookies.json`, ends on `SIGN_IN_FILE_UNREADABLE`. Any other Keystore or I/O error: `SIGN_IN_UNAVAILABLE`, the file is kept.
   - **Filter:** keep a cookie only when its domain without the leading dot equals the site or ends with `.{site}`. Drop a cookie whose name is empty or whose name or value has a tab, CR or LF (it can't be written as one Netscape line). Drop one whose expiry has passed.
   - **Cap: 500 cookies.** Over it, the site's auth cookie names are kept first, then the rest by most specific domain and longest path until 500. A site with no auth-name entry that is over the cap ends on `SIGN_IN_UNAVAILABLE` rather than dropping cookies at random.
3. **Netscape line** (tab-separated, LF, one header line `# Netscape HTTP Cookie File`): `domain`, `TRUE` if the domain starts with `.` else `FALSE`, `path` (default `/`), `TRUE` if `secure` else `FALSE`, expiry in epoch seconds (the HTTP date parsed, `0` when there is none), `name`, `value`. An `httponly` cookie's line starts with `#HttpOnly_`, which yt-dlp reads (`YoutubeDLCookieJar._HTTPONLY_PREFIX`). SameSite and Partitioned have no field in the format and are dropped. Maglev writes only lines it built itself, so yt-dlp's "skipping cookie file entry" warning, which prints the whole line with its value, can't fire.
4. `SignInFiles.reserve` → `write(…, epoch)` → yt-dlp → `release` (see [Files](#files)). `write` refuses for the browser source unless the marker is still clear **and** the epoch is the one step 1 returned, and checks `need` again: `listed` re-reads `sites.json`, `grant(queueId)` re-reads `sites.json` and `grants.json`, `explicit` needs nothing more; a `need` no longer met writes nothing and ends on `SITE_NEEDS_LOGIN`. So a stop that lands after step 0 is honoured for a background job's `auto` read as well as for a queue entry. The request gets `--cookies <absolute path>`. A read with your account leaves out `--no-warnings`, so the rotation warning reaches stderr; everything else is as today. The cookies go to yt-dlp only through the file path, never on the command line (`--add-header Cookie:` would put them in the process list and in `YoutubeDLResponse.command`).
5. `--cookies-from-browser` is not used. It reads a desktop browser's profile folder (Chrome, Firefox and others); Maglev's WebView is not one of them, and on Android there is no such profile to read.

### Redaction (`SignInRedact.scrub(text, values)`)

youtubedl-android throws `YoutubeDLException(err)` with yt-dlp's whole stderr as the message. Every message and stderr from a read with your account is scrubbed before anything else sees it: each cookie value of 4 or more characters is replaced by `…`, and any line starting with a cookie domain from the file is removed. No read calls `Log.*` with yt-dlp's text, only with its code. The existing logs that print `t.message` (`PlaylistQueue`, `VideoJobs`, `QuickVideoFlow`, `SubtitleStaging`) change to log the code only (leak point 7 in [Copy only from codes](#copy-only-from-codes)), and PR A never lets a raw `YoutubeDLException` reach them. `DebugLogRedactor` already removes `Cookie:` and `Set-Cookie:` header values; nothing new reaches it.

### Private browsing (Kotlin)

**With profiles** (`WebViewFeature.isFeatureSupported(MULTI_PROFILE)`):

- `MaglevBrowserView` creates each private WebView and calls `WebViewCompat.setProfile(webView, name)` on the main thread before anything else touches it (no `loadUrl`, no `evaluateJavascript`). `name` is `private-<process id>-<n>`, a new `n` each time the number of private views goes from 0 to 1, so a later private session in the same process starts empty.
- When the `privateMode` prop changes on a view that has already loaded a page, the view builds a new WebView (the path the renderer-crash recovery already uses) with the right profile and loads the current address in it.
- If `setProfile` throws, that view is not used for private browsing: it falls back to the marker (below) before it loads anything.
- `PrivateProfiles.sweep`, at `EngineHost`'s start before any WebView exists in the process: `ProfileStore.getInstance().getAllProfileNames()`, then `deleteProfile(name)` for every name starting with `private-`. A throw (a living WebView uses it, or it was loaded) leaves it for the next start.
- When the last private view is destroyed (or leaves private mode), `PrivateProfiles.viewClosed(name)` posts `deleteProfile(name)` to the main thread, so it runs after that view's WebView is destroyed. A throw leaves the profile for `sweep` and for "Clear browsing data", which deletes every `private-*` profile that no live private view uses (`PrivateProfiles.deleteUnused`). The live session's profile is never deleted while a view uses it.
- `privateSession.wipe` skips its per-host wipe (`browserPrivateIsolation().profiles`).

**Fallback** (no `MULTI_PROFILE`, or a view whose `setProfile` threw): `private.json` is `{epoch, dirty}` and Kotlin keeps a live count of private views in memory.

| Step | Function (under `SignInFiles.lock` unless said) | What it does |
|---|---|---|
| Mark | `PrivateMarker.mark`, from creating a private view (or `setPrivateMode(true)`), before any page loads | count + 1, `epoch + 1`, `dirty = true`, written and synced. Writes only; waits on nothing else. |
| Unmark | `PrivateMarker.unmark`, from `setPrivateMode(false)` and the view's destroy | count − 1. At 0 with `dirty`, starts the cleanup. |
| Begin | `PrivateMarker.beginCleanup`, at count 0 with `dirty`, and at `EngineHost`'s start with `dirty` | Returns a token (the epoch) only when the count is 0, else none. Then posts the removal to the main thread. |
| Remove | `BrowserData.clear(cookies = true)` on the main thread, no lock | `CookieManager.removeAllCookies`, then `flush`. Signs you out of every site in Maglev's browser, and drops every "signed in here" record (`SignInStore.dropAllHere`), as every clear of the browser's cookies does. |
| Clear | `PrivateMarker.clear(token)`, in the removal's callback | `dirty = false` only with a token, a count of 0, and the epoch still equal to the token. |

`signInStatus.privateActive` is `dirty`. On such a phone, turning private browsing off in Privacy and site data asks first (frame 13, [Privacy and site data](#settings--browser--privacy-and-site-data-fallback-phones-only)).

## Files

Everything sits in `noBackupFilesDir/signin/` (mode 0700). Auto Backup and device transfer always skip `noBackupFilesDir`.

| Path | What | Lifetime |
|---|---|---|
| `sites.json` | `{v:1, sites:[{site, addedAt}], here:{<site>: at}, declined:[site], ytStale}`, one entry per site, written to a temp file and renamed. `here` is the "signed in here" record per site; `declined` the sites you answered No for; `ytStale` YouTube's stale flag. The sign-in tab's notes (`signInBeginTab`) are in memory only. | A site until you remove it; `here` until any clear of the site's cookies (`SignInCookies.expire`, `BrowserData.clear`) or a refused read with the browser; `declined` until you add the site |
| `grants.json` | `[{queue, site, at}]`: the playlists you said yes to, at most one entry per queue and site, synced on each change | Until the queue is done, stopped or dismissed (`revokeQueue`), you tap Stop using my account on its card, or you stop using your account on the site; the sweep at `EngineHost`'s start drops any grant whose queue isn't running (a start or a retry killed half way, a revoke owed) |
| `cookies.enc` | The imported lines, AES-256-GCM (12-byte IV then ciphertext and tag, as `DebridTokenStore.pack`), key `maglev_signin` in the Android Keystore | Until you remove or replace it; deleted only on `AEADBadTagException`, `KeyPermanentlyInvalidatedException` or a missing key |
| `cookies.json` | `{importedAt, sites, cookies, unreadable}` (no values); an import stages both files as `cookies.enc.new` and `cookies.json.new` first and then moves them, and the next read rolls a half move forward or drops an unfinished stage | With `cookies.enc`; kept with `unreadable: true` after the file was deleted as unreadable, until you import again or remove it |
| `private.json` | `{epoch, dirty}`, the fallback private marker | `dirty` until a full cleanup clears it for the current epoch |
| `run.json` | The ledger: `[{name, proc, at}]`, synced on each change | Until its read releases, or a sweep |
| `run/<128-bit random hex>.txt` | The cookies file of one read, 0600 (`Os.chmod(path, 384)`, octal 600, right after creating it and before any byte is written) | From `write` to `release`; at most until the next sweep |
| `reads/` | The read cache for reads with your account (same format as `files/video-reads/`) | 30 minutes, as today; emptied when the site list or the file changes |

### One read's file, step by step (each one function under `SignInFiles.lock`)

| Step | Function | What it does |
|---|---|---|
| Check | `PrivateMarker.forRead(context): {epoch, dirty}` | Browser source only. `dirty` → `SIGN_IN_PRIVATE`. |
| Reserve | `SignInFiles.reserve(context): String` | Sweeps first. Picks a fresh name, appends `{name, proc, at}` to `run.json`, syncs it (`FileOutputStream.fd.sync()`), and only then returns the name. `proc` is this process's random id (the same idea as `VideoJobs.PROC`). |
| Allow | `SignInGrants.allows(context, site, need)` | Step 0: `explicit` yes; `listed` reads `sites.json`; `grant(queueId)` reads `sites.json` and `grants.json`. |
| Write | `SignInFiles.write(context, name, lines, source, epoch, need)` | For `source == browser`, reads `private.json`; unless `dirty` is false and the epoch equals the one Check returned, writes nothing and throws `SIGN_IN_PRIVATE`. Then checks `need` as Allow does; not met: writes nothing and throws `SITE_NEEDS_LOGIN`. Otherwise creates the file, chmods it 0600, writes the lines and closes it. |
| Grant | `SignInGrants.grant(context, queueId, site)`, from `videoQueueStart` (before the queue is written) and `videoQueueRetryWithAccount` (once per site) | Adds the grant unless that queue already has one for that site, and syncs `grants.json`. |
| Revoke | `SignInGrants.revoke(context, site)` inside `signInRemoveSite` | Removes the site's grants and syncs `grants.json`, in the same lock section as the site's removal from `sites.json`. |
| Revoke a queue | `SignInGrants.revokeQueue(context, queueId)`, from `PlaylistQueue` after it marks the queue done, from `videoQueueStop` and `videoWorkDismiss` after their `VideoWork.lock` step, and from `videoQueueStopAccount` | Removes that queue's grants and syncs `grants.json`. Each caller's `VideoWork` step comes first; Android closing Maglev in between leaves a grant for a queue that doesn't run, which nothing can use and the next start's sweep drops. |
| Grant sweep | `SignInGrants.sweep(context)`, only at `EngineHost`'s start, before Maglev takes any bridge call or resumes a queue | Reads which queues are running (`VideoWork.lock`, released), then under `SignInFiles.lock` drops every grant whose queue isn't one of them. Never from `grant`: a sweep there could drop another start's grant written a moment before its queue file. |
| Release | `SignInFiles.release(context, name)` | In the read's `finally`: deletes the file, then removes the record and syncs `run.json`. |
| Sweep | `SignInFiles.sweep(context)` | From `EngineHost`'s start and from every `reserve`: lists `run/` and deletes every file whose name is not in a record with this run's `proc`, then drops the records of other runs. |

A record with no file (killed between Reserve and Write, or between Release's two deletes) costs nothing: the sweep removes it. A file yt-dlp writes back after its record is gone is deleted by the next sweep (model rule `SweepFindsEveryFile`). A running read's file always has a record of this run, so no sweep deletes it (`LiveFileKept`).

## YouTube

yt-dlp's wiki ([Extractors → Exporting YouTube cookies](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)) says two things:

- "By using your account with yt-dlp, you run the risk of it being banned (temporarily or permanently). Be mindful with the request rate and amount of downloads you make with an account. Use it only when necessary, or consider using a throwaway account." And the note: cookies are "only necessary for content that requires an account to access, such as private playlists, age-restricted videos and members-only content".
- "YouTube rotates account cookies frequently on open YouTube browser tabs as a security measure." To export cookies that keep working, sign in in a private window, open `https://www.youtube.com/robots.txt` in that same tab, export, then close the private window "so that the session is never opened in the browser again".

What Maglev does:

1. **Recommended: sign in in Maglev's browser** (if check 3 passes). Maglev never exports a copy: each read gets the jar's current cookies (decision 2). Rotation is what the browser does to keep its own copy current, and the browser *is* the source here, so a rotation in Maglev's browser is picked up by the next read. yt-dlp itself never rotates: rotation runs in the page's script, and yt-dlp only checks that the cookies still sign it in (`_request_webpage` → the "no longer valid" warning).
2. **A YouTube cookies file is allowed.** `ytRotation` (the robots.txt tip) shows in the import result when the file covers `youtube.com`. When yt-dlp warns that the cookies were rotated, the stale flag makes YouTube's status **Not signed in**.
3. **Account risk:** the only mode is when a video needs it (decision 8), `ytRisk` shows under the next-time question and under Choose videos' switches, and `SITE_RATE_LIMITED` says plainly when YouTube limits the account. The wiki's rate limits: about 300 videos an hour as a guest, about 2000 with an account ([Common YouTube Errors](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#this-content-isnt-available-try-again-later)).
4. **Cookies are not always enough.** YouTube may also want a PO token or a solved n-challenge, which Maglev doesn't send (see [What is not done](#what-is-not-done)). A read whose sign-in looks valid and still gets "Sign in to confirm…" ends on `SITE_BLOCKED_WITH_SIGN_IN`, which never tells you to sign in again. Phone check 4 records the exact yt-dlp line when this happens.
5. **Google's sign-in page in a WebView** is the gate at the top of this page. Google refuses OAuth ("Sign in with Google" on other sites) in embedded WebViews (`disallowed_useragent`). The YouTube sign-in at `accounts.google.com/ServiceLogin?service=youtube` is a first-party sign-in, which one open-source app reports working in an Android WebView in 2026; Seal and YTDLnis show no evidence either way.
6. **Sign out** expires `youtube.com` and its auth domains (decision 13), so YouTube can't sign itself back in from the Google session.

## Privacy rules and where each is enforced

| Rule | Where |
|---|---|
| Cookies are never logged | `SignInRedact.scrub` before `classify`; no `Log.*` of yt-dlp text on a read with your account; no bridge function returns a cookie |
| Never in debug logs, crash reports or the share sheet | Same; only copy keyed by a code reaches the user, Copy details included ([Copy only from codes](#copy-only-from-codes)); Kotlin logs codes, never `t.message`; `signInSites` reports names and counts only, and DebugLog's settings dump lists the number of sites, not their names |
| Never in backups | `signin/` is in `noBackupFilesDir`; `app_webview/` (the Default jar and the private profiles) is excluded in `plugins/withBackupRules.js` (both the `full-backup-content` and `data-extraction-rules` lists, domain `root`); the read cache of reads with your account is in `signin/reads/`, not `files/video-reads/`; Maglev's own settings backup doesn't include the list |
| Temp file 0600, app-private, deleted after the read | `SignInFiles.write`, `release` |
| Leftovers and written-back files swept | `SignInFiles.sweep` lists `run/` (model rules `SweepFindsEveryFile`, `LiveFileKept`) |
| Imported file in `noBackupFilesDir`, encrypted | `SignInStore` (decision 6) |
| Only the target site's cookies | `SignInCookies.collect` filter (decision 4) |
| Private browsing cookies never used | Private profiles, Default-profile reads, the sign-in tab always normal; fallback `PrivateMarker` + `SignInFiles.write` (model rules `NoPrivateCookiesUsed`, `MarkerTruthful`) |
| A playlist uses your account only while you allow it | `SignInGrants` (grants end with the queue, its card's stop or the site's stop) + `SignInFiles.write` (model `QueueAccount.tla`, rules `NoAccountAfterStop`, `YesKept`) |

## The models

### The cookies file and private browsing (`SignInFiles.tla`)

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

### A playlist's yes (`QueueAccount.tla`)

| Rule | In plain words |
|---|---|
| `NoAccountAfterStop` | Once Stop using my account returns (on the site's sheet or the queue's card), no cookies file is written for a queue entry (a read already running finishes with the file it has). |
| `YesKept` | A running queue you said yes to, and didn't stop, still has that yes on disk after Android closes Maglev. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Bounds: 2 entries, 1 kill, every entry needs your account. A run with 3 entries and 2 kills also passes (1,332 states).

One queue and one site are enough. Each grant names its queue, and the only steps that drop grants are `revokeQueue` (that queue's), `revoke` (the site's, the stop you asked for) and the sweep, which runs only at `EngineHost`'s start, before any start or retry can run. So no step for one queue drops another's grant. A retry that grants several sites grants each the same way as the one modelled.

| Design | What it did | Result |
|---|---|---|
| `QueueAccount.cfg` | The grant is written before the queue; each entry checks the list and the grant when its read needs the account and again in `SignInFiles.write`; Stop using removes the site and its grants in one lock section, the queue card's stop removes the queue's grant, and the queue's end revokes it. | All rules hold in all 292 reachable states. |
| `QueueSavedOn.cfg` | "Use my account" saved as a plain flag in the queue file (decision 14 before the grant). | `NoAccountAfterStop` breaks in 5 steps: you start with yes, an entry checks, you stop using your account, and the write still sees the flag. |
| `QueueCheckOnce.cfg` | The entry checks once, when its read needs the account; the write trusts it. | `NoAccountAfterStop` breaks in 5 steps: the stop lands between the check and the write. |
| `GrantAfterQueue.cfg` | The queue is written first, the grant after it. | `YesKept` breaks in 3 steps: Android closes Maglev between the two, and the queue runs again with no yes. |

| Action | Code | Lock |
|---|---|---|
| `YouStart(yes)` | `videoQueueStart`: `SignInGrants.grant`, then (`StartSecondHalf`) `PlaylistQueue.start` | `SignInFiles.lock`, then `VideoWork.lock` |
| `YouRetry`, `RetrySecondHalf` | `videoQueueRetryWithAccount`: `SignInGrants.grant`, then `PlaylistQueue.retryWithAccount` | `SignInFiles.lock`, then `VideoWork.lock` |
| `YouAddSite` | `signInAddSite` | `SignInFiles.lock` |
| `YouStop` | `signInRemoveSite` (`sites.json` and `SignInGrants.revoke`), only for a listed site | `SignInFiles.lock` |
| `YouStopQueue` | `videoQueueStopAccount` (`SignInGrants.revokeQueue`) | `SignInFiles.lock` |
| `NextEntry(e)` | `PlaylistQueue.runEntry`: `update(reading)` | `VideoWork.lock` |
| `Check` | `SignInGrants.allows(…, grant(queueId))`; `SignInSources.pick` runs after it with no lock and touches neither the list nor the grants, so it has no step | `SignInFiles.lock` |
| `Write` | `SignInFiles.write(…, grant(queueId))` | `SignInFiles.lock` |
| `ReadEnds` | `SignInFiles.release`, then the result written | `SignInFiles.lock`, then `VideoWork.lock` |
| `QueueEnds` | `PlaylistQueue` marks the queue done (Stop adding and dismiss end it the same way here) | `VideoWork.lock` |
| `RevokeQueue` | `SignInGrants.revokeQueue`, right after | `SignInFiles.lock` |
| `AndroidKills`, `Restart` | Android; `EngineHost`'s start runs `SignInGrants.sweep` (drops grants of queues that aren't running) | `SignInFiles.lock` |

The queue's own transitions are in [`specs/video-sites-quick/PlaylistQueue.tla`](../video-sites-quick/PlaylistQueue.tla): `YouRetryWithAccount` (done → running, not offered after a self-stop for another reason) and `ListStopsItself` (running → done, the entries left `listStopped`).

## What is not done

- **File fetches with cookies.** A site whose file links themselves need cookies (rare: most send signed CDN links) still fails on the fetch with the link-download error. A follow-up can keep the per-format `cookies` field in memory and hand it to the downloader.
- **The browser's user agent for yt-dlp.** Some sites tie a sign-in to the browser that made it. yt-dlp's YouTube clients set their own user agents, so overriding it there would break reads. Not sent in 1.3.
- **Signing in from the Quick card itself.** The card opens Download options with Maglev's browser on top; it has no web view of its own.
- **Several accounts per site, and a separate sign-in session for Maglev's reader.** One jar, one account per site. "Sign in with another account" replaces the one in Maglev's browser.
- **Checking a sign-in on sites other than YouTube.** Maglev trusts your **Signed in? Back to the video** when a new cookie for the site appeared in the tab; it can't tell a signed-in cookie from a visit cookie there, so a site that sets a new cookie later on a page without a sign-in is still recorded.
- **Sign-in with Google, Apple or Facebook pop-ups.** "Continue with Google/Apple/Facebook" on another site (Vimeo, Patreon, SoundCloud, Twitch) opens a pop-up that can't report back to the page in Maglev's browser, and Google refuses its sign-in in a WebView. Use the site's own email and password, or Other ways to sign in. YouTube's own sign-in is not a pop-up and is not affected.
- **Choosing where your account comes from**, an "Every time" mode, and removing one site from the cookies file. Maglev picks the source; the mode is always "when a video needs it"; the file is replaced or removed whole.
- **A stale flag for sites other than YouTube.** yt-dlp warns about rotated cookies only for YouTube.
- **Exporting cookies** from Maglev.
- **PO tokens, the n-challenge solver and other YouTube workarounds.** A read they would fix ends on `SITE_BLOCKED_WITH_SIGN_IN`.
- **Cookies on a deeper path.** `getCookieInfo` is asked for `/`, the page's path and the extra URLs only, so a cookie set with a deeper `path=` on another page is missed. YouTube's sign-in cookies are on `/`.
- **Pasting a cookies file from the clipboard.** Import is by file only.
- **On WebViews without profiles,** turning private browsing off signs you out of every site in Maglev's browser (the full cleanup), and signing in while private browsing is on isn't offered. With profiles, private browsing no longer touches your normal sign-ins.

## Possible trims for 1.3

The owner's v2 review already cut the source choice, the Every time mode, Remove from the file and the stale flag outside YouTube. What could still go, if 1.3 needs less:

- The **cookies-file import** as a whole, if check 3 passes. 1.3 would ship the browser sign-in with profile isolation, the list, and the error flow; Other ways to sign in would wait. If check 3 fails, the import is the main path and can't be trimmed.
- The **"signed in here" record**: other sites would always say "Not signed in yet" and always show frame 1's buttons. It costs one bridge call and one map in `sites.json`.
- **Download options' Your account row**: Try again with my account already covers the first read; the row only lets you switch back.

## Implementation, in three pull requests

Each has one owner and its own files; no file is in two of them. **A, B and C land together**: the codes and copy are mirrored between Kotlin (A) and `VIDEO_SITE_MESSAGES` / `signInCopy` plus `test-video-sites` (B), so one without the other fails CI's mirror checks; and B's **Other ways to sign in**, **Open cookies file** and **Open settings** buttons, and A's card, open `app/settings/video-sites-sign-in.tsx?other=1`, which is C's, so B without C has buttons that go nowhere. C is built on B's branch (it needs `signInCopy` and the types); the three merge into `feature/video-sites-quick` back to back, or as one merge of a shared branch. The models (`QueueAccount.tla`, the `ListStopsItself` and retry steps in `PlaylistQueue.tla`) are already in this spec PR. Every screen follows the owner-approved v2 mockups, plus the queue card's **Stop using my account**. Phone check 3 has passed (see the top of this page), so A can start.

**A. Kotlin engine** (`feature/video-sites-sign-in-engine`)

| File | What |
|---|---|
| new `videosites/signin/SignInFiles.kt` | `reserve`, `write` (marker, epoch and grant checks), `release`, `sweep`, and the `lock` |
| new `videosites/signin/PrivateMarker.kt` | `forRead`, `mark`, `unmark`, `beginCleanup`, `clear`, sharing `SignInFiles.lock` |
| new `videosites/signin/SignInGrants.kt` | `grant` (one per queue and site), `allows(site, need)`, `revoke`, `revokeQueue`, `sweep` (start only) on `grants.json` |
| new `videosites/signin/SignInTickets.kt` | the Quick card's one-shot sign-in tickets (in memory, 2 minutes) and the sign-in tab's cookie notes (`signInBeginTab`, `signInRecordTab`) |
| new `videosites/signin/SignInSources.kt` | `pick` (the four steps), `known` and the status word |
| new `videosites/signin/SignInSites.kt` | the alias, `SHARED_HOSTS`, extractor, sign-in page, extra-URL, auth-name and auth-domain tables; `siteOf` on top of `RegistrableHost.of` |
| new `videosites/signin/SignInCookies.kt` | `collect`, the `getCookieInfo` conversion, the filter and cap, the YouTube signed-in check, and `expire` (shared with `clearCookies`; drops the `here` record of each site it touches) |
| new `videosites/signin/SignInStore.kt` | `sites.json` (list, `here` and `dropAllHere`, `declined`, `ytStale`), `cookies.enc` and `cookies.json` (Keystore key spec, error sorting), the import parser (header, CRLF, `#HttpOnly_`, 7 fields, numeric expiry, 2 MB and 5000-line caps, JSON detection) |
| new `videosites/signin/SignInRedact.kt` | `scrub` |
| new `browser/PrivateProfiles.kt` | the feature check, profile names, `sweep` |
| `videosites/VideoSites.kt` | `signIn` on `resolve`, `resolvePlaylist`, `fetchSubtitles`; the join and cache keys; `signin/reads/`; `classify` on `ERROR:` lines; the YouTube stale check on `WARNING:` lines; dropping `here` after a refused or missing browser read; `details.site` and `details.source`; the new codes; the bare `cookies` hint removed; `VideoSitesTest.kt`: the unit table |
| `videosites/VideoJobs.kt`, `PlaylistQueue.kt`, `SubtitleStaging.kt` | `auto`/`off`, `usedSite` (required with `useAccount`), each entry's `details.site`, the grant id, `retryWithAccount` (a grant per site, `signIn` to `auto`), `revokeQueue` after the end, Stop adding and dismiss, `stopItself` (done, with `listStopped` entries and the reason), the per-code table; logs carry codes, never `t.message` |
| `share/QuickVideoFlow.kt`, `share/QuickShareText.kt` | the card's sign-in block (frames 1, 3, 5, 8, 9), the next-time question above Download, `errorTitle`/`errorBody(code, site, source)`, `ErrorStep.OPEN`, the notification action **Open**, the sign-in ticket link `maglev://download-options?url=&signInTicket=` |
| `browser/MaglevBrowserView.kt` | `setProfile` before the first load, the rebuild when `privateMode` changes after a load, the fallback `mark`/`unmark`; `onCreateWindow` passes the opener tab with a tapped pop-up so a sign-in tab's child skips the prompt |
| `browser/BrowserData.kt` | the cleanup's callback calls `PrivateMarker.clear`; every cookie clear calls `SignInStore.dropAllHere` |
| `MaglevEngineModule.kt` | `signInFunctions()` (with `signInBeginTab`, `signInRecordTab`, `signInTakeTicket`), `videoQueueRetryWithAccount`, `videoQueueStopAccount`, `browserPrivateIsolation`, the new parameters; `clearCookies` goes through `SignInCookies.expire` so it drops `here` |
| `EngineHost.kt` | the `CookieManager` warm-up on the main thread, `PrivateProfiles.sweep`, `SignInFiles.sweep`, `SignInGrants.sweep`, the fallback cleanup when the marker is set |
| `plugins/withBackupRules.js` | exclude `app_webview/` |

**B. TS bridge, flows and screens** (`feature/video-sites-sign-in-ui`)

| File | What |
|---|---|
| `modules/maglev-engine/src/MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts` | the functions and types above; `EngineResult.message` renamed `debugMessage` (rule T), every reader rewritten to code copy |
| `utils/videoSites.ts` | the new codes and copy, `'open'` step, `details.site`/`details.source`; `videoSiteErrorMessage(code, details)` with no native message (leak 1) |
| new `utils/signIn.ts` | `signInBlock`, `openSignInTab`, `signInPageFor`, the status-word copy map |
| `constants/copy.ts` | `signInCopy`; the queue's `listStopped` label next to "Not added: you stopped" |
| `context/EngineContext.tsx` | the `INTERNAL` wrap writes only `debugMessage` (leak 2) |
| `app/+native-intent.tsx` | `redirectSystemPath` drops every `signIn…` parameter but `signInTicket` from `maglev://` links |
| `app/add-download.tsx`, `app/download-options.tsx`, `app/choose-videos.tsx` | the error block, the next-time question, the Your account row, the sign-in ticket (`setParams` first, then `signInTakeTicket`), Choose videos' two switches (no `useAccount` without `usedSite`), `startError` from codes (leak 3) |
| new `components/videoSites/SignInBlock.tsx` | the shared error block (frames 1, 3, 8, 9) and its accessibility labels (leak 6) |
| `components/transfers/VideoWorkBanners.tsx`, `components/transfers/model.ts` | the job banner with **Open**, queue labels, **Try these with my account** (only when allowed; `queueRetryFailed`), **Stop using my account** on a running granted queue, the held line from codes (leak 4) |
| `components/subtitles/SubtitleSheet.tsx` | banners and the folder toast from codes (leak 5) |
| `app/browser.tsx`, `components/browser/useTabs.ts`, `components/browser/TabWebView.tsx`, new `components/browser/SignInBar.tsx` | the sign-in tab: always the `/browser` stack screen, always normal, `signInFor`, one per site, `signInBeginTab` after the first load, the bottom bar and its private line, a tapped pop-up's child tab inheriting `signInFor` |
| `utils/browser/privateSession.ts`, `utils/browser/privateHosts.ts` | skip the per-host wipe when `browserPrivateIsolation().profiles` |
| `scripts/test-video-sites.js`, `scripts/test-copy-voice.js` | the mirrors; rules T, C and K from [Copy only from codes](#copy-only-from-codes) |

**C. Settings and docs** (`feature/video-sites-sign-in-settings`, built on B's branch, lands with A and B)

| File | What |
|---|---|
| `app/settings/video-sites.tsx` | the Sites that use your account row |
| new `app/settings/video-sites-sign-in.tsx` | the page: status rows, Add a site, Other ways to sign in (collapsed, `?other=1`), the cookies-file row, inline import errors |
| new `components/settings/SignInSiteSheet.tsx`, `components/settings/AddSiteSheet.tsx` | the site sheet with the Stop dialog (frame 12); the Add a site sheet |
| `app/settings/browser-privacy.tsx` | the "Turn off private browsing?" dialog on fallback phones (frame 13) |
| `utils/settingsIndex.ts`, `scripts/test-settings-coverage.js` | the three entries; the two `ALLOW` lines |
| `handbook/feature-map.md` | the Video sites row and its models |
| `release-notes/1.3.md` | the line decision 7 promises: backups made before 1.3 may hold Maglev's browser sign-ins; 1.3's backups don't |

## Phone checks

On Android 16, with a release-signed build unless said. **Owner** marks a check that needs the owner to sign in with a personal account; the rest need no account or a throwaway one. The frames are the v2 mockups.

1. Share a YouTube age-restricted video while signed out. The card says "Needs your account" with **Sign in to youtube.com** (caption "Opens Maglev's browser. Come back here when you're done.") and **Try again with my account**, and no switch.
2. On Add a link, the same link: frame 1 with **Paste another link** under the two buttons. **Sign in to youtube.com** opens a normal tab at Google's YouTube sign-in page, with "Signed in? Back to the video" fixed at the bottom; it stays while you move between pages.
3. **Gate, before PR A. Owner. Passed 2026-12-02 on Android 16: Google accepted the sign-in with no refusal or warning.** In a debug build with the real `MaglevBrowserView` user agent, open `https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F` and sign in. Expected: Google accepts the sign-in and youtube.com shows the account. If Google refuses, write its exact words in the table at the top of this page; the cookies file becomes the main path.
4. **Owner.** Sign in in that tab and tap **Signed in? Back to the video**: Add a link shows frame 3 ("Signed in to youtube.com", **Try again with my account** filled, **Sign in with another account**). Try again: the video reads, and "Use your account on youtube.com automatically next time?" shows with the YouTube risk line. Tap **No**. Settings → Video sites → Sites that use your account still says None yet. Force-stop Maglev, read another age-restricted video with Try again: the question doesn't come back. If it ends on "YouTube blocked it", copy the yt-dlp line from a debug build's log into the PR (the PO-token case).
5. **Owner.** After clearing Maglev's data, repeat check 4 and tap **Yes**: `youtube.com` appears with "Signed in". Sign in again through the tab and repeat: still one `youtube.com` row.
6. **Owner.** Share another age-restricted video: the card reads it with no tap, and Download finishes. Share a normal video: it reads without your account, and Download options' Your account row shows Don't use.
7. **Owner.** A members-only or private video the account can't watch: "Your account can't watch this", "Your youtube.com account can't watch this video. It may be for members only or private.", **Close** then **Sign in with another account**.
8. Tap Download on the card for an age-restricted video, swipe Maglev away from recents while it reads, and open Maglev. The job finishes or fails with a reason. `run-as com.maglev ls no_backup/signin/run/` is empty after the start, and `run.json` has no record of the old run.
9. While a read with your account runs, `run-as com.maglev ls -l no_backup/signin/run/` shows one file with `-rw-------`; it is gone when the read ends. The file holds only `youtube.com` lines (`run-as com.maglev cat` during a slow read).
10. Turn on private browsing, open youtube.com in a private tab and sign in there with a throwaway account. While that tab is open, with `youtube.com` listed and Maglev's normal browser signed out of YouTube, share an age-restricted video. (The debug log's start line says `profiles: true`.) Expected: the read never succeeds with the private account; it ends on "This video needs your account" (or "Your account can't watch this" if visit cookies were sent), and any `run/` file seen during the read has no cookie from the private tab.
11. Turn on private browsing, open a private tab, swipe Maglev away, then share a video from a listed site (Maglev starts headless). The read uses your normal account, and `run-as com.maglev ls app_webview/` shows the old private profile gone after the start.
12. Settings → Sites that use your account → **Other ways to sign in** opens in place with the three steps. Import a desktop `cookies.txt` (Netscape): the button becomes "Cookies file · Covers … Imported {date}." with Replace and Remove. `run-as com.maglev ls cache/` has no copy of it, and `no_backup/signin/cookies.enc` is not readable text.
13. Import a JSON cookies export, then a random text file: each shows its own reason in red right under the button, no toast, and nothing is stored.
14. With a file covering `youtube.com` from a throwaway account and Maglev's browser signed out of YouTube, read an age-restricted video with Try again with my account: it works from the file with no choice asked. The import result showed the robots.txt tip; importing a file without `youtube.com` shows no tip.
15. With private browsing on, tap Sign in to youtube.com: the tab is a normal one, and the bar shows "This tab isn't private, so you stay signed in. Your private tabs stay private." above its button. Tap Sign in to youtube.com again from the error: the same tab comes to the front, not a second one.
16. Stop using `youtube.com` with **Stop and sign out** (caption "Also signs you out of YouTube and Google (Gmail too) in Maglev's browser."). Reload youtube.com in Maglev's browser: signed out, and accounts.google.com is signed out too. Other sites stay signed in. **Stop, stay signed in** on another site leaves Maglev's browser signed in to it.
17. Settings search: "cookies", "login", "age restricted" and "members" each find Sites that use your account; "cookies.txt" finds Other ways to sign in, and opening it lands on that row, expanded and highlighted.
18. `adb shell bmgr backupnow com.maglev` (or a Google backup check), then inspect: no `app_webview/`, no `no_backup/` content in the backup set.
19. Share the debug log after a failed read with your account: no cookie value, no `run/` path content, no site names from the list, and no yt-dlp `ERROR:` text (codes only).
20. Any site via the any-site fallback that asks for an account (an Instagram post): frame 1 with **Sign in to instagram.com** first. Visit instagram.com without signing in: its status stays "Not signed in yet". Sign in through the tab and come back: "Signed in to instagram.com", and after Yes its row says "Signed in here". **Owner** if it needs a personal account.

20b. On a site Maglev's browser isn't signed in to (vimeo.com), tap **Sign in to vimeo.com**, let the page load, and tap **Signed in? Back to the video** without signing in: the block stays on frame 1 and, if the site is listed, its row stays "Not signed in yet". Then sign in through the tab and come back ("Signed in here"); clear the site's cookies (Stop and sign out, or Clear browsing data): the row says "Not signed in yet" again. Sign in again, sign out with the site's own log-out link, and read a video that needs the account with **Try again with my account**: after the refusal the row says "Not signed in yet" and the next block offers **Sign in to vimeo.com** first.

21. Cold start straight into a private tab (private browsing on, open Maglev from a shared link to the browser), then share a listed site's video so a headless read runs. Expected: the read never uses the private tab's cookies; it uses the normal account.
22. A read with your account that fails for an unrelated reason (airplane mode mid-read, or a format that isn't there) does not say "Your account can't watch this".
23. **Owner.** After "Stop and sign out" for `youtube.com`, open youtube.com and wait for the page to finish loading: still signed out (check 16, after a full load).
24. Lock the phone and let a background job with a file-source account read. Expected: it reads with the file while locked.
25. Fallback WebView (an older WebView APK on an emulator, or the fallback forced in a debug build), private browsing on: Sign in to {site} shows "Private browsing is on" / "On this phone, signing in only lasts until you leave the browser." with Close and Open settings. A read that needs the browser ends on "Private browsing is on" with Open settings. In Privacy and site data, turning private browsing off asks "Turn off private browsing?"; **Turn off and sign out** signs Maglev's browser out of every site, `private.json` shows `dirty: false`, and the rows say "Not signed in" / "Not signed in yet". On Android 16 the switch turns off with no dialog.
26. Kill Maglev with `adb shell am kill com.maglev` during a read with your account, wait a minute, open Maglev, and `run-as com.maglev ls no_backup/signin/run/`. Expected: empty.
27. Share a third-party page with an embedded YouTube video that needs an account. Expected: the block names youtube.com, not the third-party site.
28. **Owner.** With a cookies file from a browser that kept the YouTube session open, read until yt-dlp warns that the cookies were rotated. Expected: YouTube's row says "Not signed in" in warning tone, and the next error offers **Sign in to youtube.com** first.
29. In a debug build that reports no `GET_COOKIE_INFO`: no **Sign in to {site}** button anywhere; a read that needs the browser ends on "Can't use Maglev's browser" with **Other ways to sign in**, which opens the settings page with that section expanded.
30. From the Quick card's sign-in block, **Sign in to youtube.com** opens Download options with the sign-in tab on top; Back to the video lands on Download options, which reads again. With the card's job in the background, the notification says "Needs your account" with one action, **Open**, which opens Download options for the video.
31. **Owner.** A members-only playlist: Choose videos shows "Use my account for these N videos" (on), "Also use it on youtube.com next time" (off) and the risk line. Download: entries use the account, and the site is not added to the list. Repeat with the first switch off: entries say "Needs your account", and **Try these with my account** runs only those, with your account.
32. A queue that stops itself (private browsing on a fallback WebView, or a rate limit): the entries left say "The list stopped", the card's line gives the reason, and **Try these with my account** is not offered. Tap Stop adding on another queue: its entries say "Not added: you stopped".
33. A failed card job with "Needs your account": Transfers shows its banner with the video's title and **Open**, which opens Download options for it.
34. Provoke each error on each screen and on the card (airplane mode, a removed video, an age-restricted video signed out): no text shows a code (`SIGN_IN_…`), `ERROR:`, `[youtube]` or other yt-dlp text, Copy details included; TalkBack reads the same text as the screen.
35. In the sign-in tab for a site that offers "Continue with Google" (vimeo.com), tap it: the pop-up opens as a tab with the bar and no pop-up prompt. Write in the PR what happened (expected: Google refuses, or the first page never hears back). The site's own email and password sign-in in the same tab works.
36. From a web page in Maglev's browser, tap a link to `maglev://download-options?url=<an age-restricted video>&signInSite=youtube.com&signInTicket=abc`: Download options opens with no sign-in tab. From the card, **Sign in to youtube.com** opens the tab once; going back to Download options, rotating the phone, or the read after Back to the video never opens it again. With the Browse tab on, Back to the video still lands on Download options.
37. A public YouTube playlist with an age-restricted entry, Maglev's browser signed in to YouTube and `youtube.com` not listed: Choose videos shows no account switch; the entry ends "Needs your account"; **Try these with my account** runs it with your account and it is added.
38. Start a long playlist with "Use my account for these N videos" on (`youtube.com` not listed). While it runs, its card shows **Stop using my account**; tap it: the next entries that need the account end "Needs your account", and `run-as com.maglev cat no_backup/signin/grants.json` has no entry for the queue. Run another such queue to the end: its grant is gone when it is done.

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
