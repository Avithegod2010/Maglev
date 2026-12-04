# Share a video link and download at once

Issue: #421, a follow-up to #420. Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged.

The 1.3 Quick card and its background job are modelled in [specs/video-sites-quick/](../../specs/video-sites-quick/README.md). This feature reuses that job, so read that README's card section first.

## Contents

1. [The problem](#the-problem)
2. [What it does](#what-it-does)
3. [The setting](#the-setting)
4. [Which defaults a share uses](#which-defaults-a-share-uses)
5. [The confirmation](#the-confirmation)
6. [Undo and Cancel](#undo-and-cancel)
7. [Every state and its outcome](#every-state-and-its-outcome)
8. [Failure notifications](#failure-notifications)
9. [Notifications off](#notifications-off)
10. [Android closing Maglev](#android-closing-maglev)
11. [Is a model worth it](#is-a-model-worth-it)
12. [Screens and the approved wording](#screens-and-the-approved-wording)
13. [Boundary changes and where the code goes](#boundary-changes-and-where-the-code-goes)
14. [Acceptance rules](#acceptance-rules)
15. [Phone checks](#phone-checks)
16. [Open questions](#open-questions)
17. [Work split](#work-split)

## The problem

In 1.3 you share a video link and the Quick card opens over the app you shared from. Download works before the video is read, and the read and the download carry on in the background. People who always take the same quality still tap Download on every share. #420 asked for a mode where sharing is the whole action: the link is taken, the app you were in stays where it was, and Maglev does the rest.

## What it does

With **Download right away** on, sharing a link to one video on a known video site writes the background job at once and shows a small bar at the bottom of the screen for about 4 seconds: "Adding to Maglev", with **Undo** and **Open**. No card, no tap. The job reads the video and adds it with your saved defaults, exactly as a Download tap on the card does today.

Anything that needs a choice still gets one:

- A playlist link opens the card, as today.
- With Video quality set to **Ask each time**, a video link opens the card.
- A link from a web page (a browser's VIEW with `BROWSABLE`) opens the card. A web page must never be able to start a download.
- A link that is not a known video page (a channel, an unknown site, a file, a magnet) goes the way it goes today.
- With notifications off, the card opens, because a failure would otherwise have nowhere to show.

Anything that goes wrong after the bar is gone ends on a notification that says why, with one action, and a line in Transfers. Nothing ends silently.

Not in this change: a "download right away" mode for magnets and file links (that is the existing **Add without asking** in Settings › Downloads), per-site defaults, and a separate quality for shares.

## The setting

Settings › Video sites, as the first card on the page, above **Save as**. It is about shares, and the cards below it are the defaults it uses.

| Setting | Saved as | Default | Reaches |
|---|---|---|---|
| When you share a link | `browserPrefs.shareAction`: `'card'` or `'download'` | `'card'` for new installs and updates | Kotlin, through `setVideoSitePrefs` into `QuickSharePrefs` (`share_action`). The share activity reads it with no JS running. |

- It lives with the other video defaults in `utils/prefs/browser.ts`, because the same push already carries them to Kotlin (`context/SettingsContext.tsx`).
- Backup and restore carry it with the browser prefs. A backup without it reads as `'card'`.
- An unknown value reads as `'card'`.
- Choosing **Download right away** on Android 13 or later with notifications not granted asks for the permission right there. If you say no, the choice is still saved, and the caption says the card will keep opening until notifications are on (see [Notifications off](#notifications-off)).

**Search entry** in `utils/settingsIndex.ts`:

| Entry id | Title | Keywords | Subtitle |
|---|---|---|---|
| `video-sites-share-action` | When you share a link | share, quick card, skip card, download right away, one tap, instant, without asking, snaptube | Video sites |

## Which defaults a share uses

Exactly the ones the card starts on, read in Kotlin from `QuickSharePrefs` at the moment of the share:

| Setting | Used as |
|---|---|
| Save as (`videoType`) | Video or Audio. |
| Video quality (`streamQuality`) | The height for Video. The 1.3 pick rule applies unchanged: the tallest height at or below it, else the shortest one above it, else the first row (`VideoSiteInfo.pick`). |
| Sound language (`soundLanguage`) | The sound track, as on the card. |
| Audio quality, Audio format, MP3 bitrate | The audio file, through `AudioAdd.choose`, as on the card. |
| Sites that use your account | The job's `signIn` is `auto`, as a card job's is: your account only for a listed site, and only when the site asks. |

**Ask each time.** With Save as on Video and Video quality on **Ask each time**, the share opens the card. Ask each time is a promise to ask, and the 1.3 model already holds it (`NoDownloadWithoutQuality`). With Save as on Audio, Ask each time does not matter (it applies to pictures only, as on the card), so the share downloads.

Alternatives considered for Ask each time:

| Option | For | Against |
|---|---|---|
| **Open the card (recommended)** | Keeps the promise the setting makes. No new rule. | One more case where the card opens. The Settings caption says so. |
| Use 1080p | Always one step. | Breaks `NoDownloadWithoutQuality` and silently overrides a setting the user chose. |
| Grey out Download right away while Ask is on | Nothing surprising at share time. | Two settings lock each other; harder to explain than a caption. |

**When the read has only one kind.** The card already switches itself when a read has only pictures or only sound: an audio-only page (SoundCloud) saves as audio whatever Save as says, and a video with no sound saves as video. The job must do the same. Today it does not: tap Download on the card while it still reads a SoundCloud link with Save as on Video and the job ends on "Maglev can't save this video" (`VideoJobs.add` asks `VideoSiteInfo.pick` for a picture row and gets none). That is a 1.3 bug, and the first unit of this work fixes it for both the card's job and this one.

## The confirmation

### What Android allows

- A **toast** has no actions on any version, and since Android 12 a text toast is cut to two lines with the app icon next to it. It cannot carry Undo or Open.
- A **notification** can carry actions, but only a high-importance channel pops up as a heads-up. Any lower and the confirmation sits in the shade where nobody looks. A high-importance channel for every share is noisy, and the user can turn heads-up off per channel, which silently brings back the "did it work?" doubt. It also needs POST_NOTIFICATIONS before it can say anything.
- A **small bar** drawn by the share activity itself. The activity is already translucent and already floats over the app you shared from. Shrunk to a bar at the bottom of the screen, it can carry buttons, needs no permission, and goes away by itself.

### Recommendation: the bar

| Option | For | Against |
|---|---|---|
| Toast | Least work; the "Add without asking" path already uses one. | No Undo, no Open. Fails what #421 asks for. |
| Notification with Undo and Open | Survives the bar's few seconds; can update in place. | Invisible unless heads-up; needs the permission; one notification per share piles up in the shade. |
| **Bar (recommended)** | Immediate and in view. Undo and Open are right there. No permission. Same look as the card, drawn by the same code. Gone in about 4 seconds. | Maglev holds a small window on screen for those seconds, so the app behind is paused (it already is for the whole card in 1.3). Needs a phone check that taps outside the bar reach the app behind on Android 16. |

The bar:

- Sits at the bottom, inside the system bars, 16 dp from each side, and is only as tall as its content. The rest of the screen is not covered: the window is `wrap_content` with `FLAG_NOT_TOUCH_MODAL`, so a tap outside the bar goes to the app behind, and `FLAG_WATCH_OUTSIDE_TOUCH` closes the bar on that tap.
- Shows for 4 seconds. With TalkBack or another accessibility service on, it stays for `AccessibilityManager.getRecommendedTimeoutMillis(4000, FLAG_CONTENT_TEXT or FLAG_CONTENT_CONTROLS)`, and its title is announced once.
- Has a Pixelarticons tile icon (`Icon.VIDEO` from `QuickShareCard`, the same family as the card), a title, a muted line, and two text buttons, **Undo** and **Open**, each at least 44 × 44 dp.
- Shows no spinner and no animated dot. The text says what happened; the bar does not pretend to show progress.
- Back closes the bar. It never undoes.
- The bar shows only **after** the job is on disk. If writing the job fails, the bar never shows and the card opens instead, with "Couldn't add that. Try again." on it, so the share is never lost quietly.

After the bar, progress is where it is for every download: the ongoing Transfers notification and the Transfers tab. A finished download announces itself on the Completed channel as today. Nothing new is posted for a share that works.

## Undo and Cancel

**Undo** on the bar takes the share back completely, whatever the job has reached:

| Job state when Undo lands | What Undo does |
|---|---|
| `waiting` | Deletes the job file. The runner finds no file and stops. |
| `reading` | Deletes the job file, then kills the read (`VideoSites.cancel("job-<id>")`). The read's `CANCELLED` reaches `fail`, which finds no file and posts nothing. |
| `adding` | Takes `VideoWork.lock`, which the add holds, so Undo lands wholly before the add (the add finds no file and adds nothing) or wholly after it (the row below). |
| added (file gone, video in Transfers) | Removes that download and its partial files (`EngineHost.removeDownload(id, deleteFiles = true)`). The job remembers which download it added, in memory, for 30 seconds after it adds. |
| failed | Deletes the job file and its notification. |

After Undo the bar reads "Cancelled" for 1.5 seconds and closes. Nothing is posted.

Undo must be one function, `VideoJobs.cancel(c, id)`, with the job-file step under `VideoWork.lock`. The kill and the remove come after the lock is released.

**Cancel in Transfers.** Today a job that is still waiting, reading or adding shows an info banner in Transfers with no way to stop it (`VideoWork.dismiss` refuses: "It's still running."). Once shares stop asking, a wrong share has to be stoppable after the bar is gone. The live job's banner gets a **Cancel** button that calls the same `VideoJobs.cancel`. A job that already added its video is no longer a job: it is a download, removed the normal way.

## Every state and its outcome

"Card" means the 1.3 Quick card exactly as today. "Job" means a `VideoJobs` job written before the bar shows. "Notification" means the Problems channel, described in the next section.

### Decided at share time (no read yet)

| # | What was shared | Outcome |
|---|---|---|
| S1 | One video on a known video site (`VideoHosts.videoPage` matches, not a playlist), not from a web page, notifications on, quality not Ask (or Save as is Audio) | Job written; bar "Adding to Maglev". |
| S2 | A YouTube playlist link (`VideoHosts.isYouTubePlaylist`) | Card (playlist card, Choose videos). Always: a playlist always needs a choice. |
| S3 | A video that is part of a playlist (`watch?v=…&list=…`) | S1: the one video. The card's "Get the playlist" is not offered, as no card shows. |
| S4 | Video quality is Ask each time and Save as is Video | Card. |
| S5 | A link from a web page (`ACTION_VIEW` with `CATEGORY_BROWSABLE`) | Card, in its "Read this video" state, as today. |
| S6 | Any link that is not a known video page: an unknown site, a channel, a profile, a file link, a magnet, a `.torrent` | As today: the server check and the card, or Add without asking for files and magnets. This setting does not touch them. |
| S7 | Notifications off for Maglev, or the Problems channel blocked | Card, with one muted line (see [Notifications off](#notifications-off)). |
| S8 | The same link already has a live job (waiting, reading or adding) | No new job. Bar "Already adding this video" with **Open** only. |
| S9 | Several links shared in quick succession | Each one is its own share: each writes its own job, and each new bar replaces the one before (the activity is `singleTop`; `CurrentCard` closes an older one in another task). Undo on a bar applies to that bar's job only. Earlier ones can be cancelled in Transfers. |
| S10 | Writing the job fails (disk full to the point a few KB can't be written, or an I/O error) | Card with "Couldn't add that. Try again." The share is not lost. |
| S11 | The foreground service can't be started from the share (`BackgroundStart.start` refused) | Job is on disk; bar "Adding to Maglev. It starts when you open the app." (the existing `ADDED_SERVICE_LATER` wording, which this replaces for video). |

The same-link check in S8 compares page links the way the job's restart lookup does (`VideoWork.pageLinkMatches`), and it must run in the same `VideoWork.lock` step that writes the new job. Two shares of one link from two apps open two activity instances in two tasks; a check outside the lock would let both write a job.

### Decided by the job, after the bar is gone

| # | What happens | Outcome |
|---|---|---|
| J1 | The read finds a video and the add works | Added. The ongoing notification and Transfers show it. Nothing else is posted. |
| J2 | The read finds a playlist (a site other than YouTube, or a link the path rule could not tell) | Notification "This link is a playlist", body "Choose which videos to download.", action **Choose videos**. Never added without a choice (`PlaylistAlwaysPicked`). |
| J3 | The read says the page has no video (an Instagram photo post: `SITE_NO_VIDEO`) | Notification "No video in this post", "There's nothing here to download.", action **Open in Maglev's browser**. |
| J4 | The site is not one yt-dlp can read (`SITE_NOT_SUPPORTED`), or has no format Maglev can save (`SITE_NO_FORMAT`), or sends a stream only (`SITE_STREAM_ONLY`) | The 1.3 text for the code, action **Open in Maglev's browser**. |
| J5 | Needs your account (`SITE_NEEDS_LOGIN`, `SIGN_IN_MISSING` and the other sign-in codes) | The 1.3 text, action **Open**: Download options for the link, which reads again and shows the sign-in block. A rate limit (`SITE_RATE_LIMITED`) gets **Show** (nothing helps until later). |
| J6 | The read fails for an unknown reason | "Couldn't read this video", "Something went wrong on the site's side. Try again.", action **Try again** (the job reads again, past the cache). |
| J7 | The read takes more than 3 minutes | The read is killed. "<site> took too long to answer", "Try again, or open it in Maglev's browser.", action **Try again**. |
| J8 | Offline (`NETWORK`) | "You're offline", "Connect to the internet, then try again.", action **Try again**. The job does not wait for the network by itself (see [Open questions](#open-questions)). |
| J9 | The saved quality is not there | Not a failure: the pick rule takes the tallest height below it, else the shortest above it. A read with only sound saves sound; a read with only pictures saves pictures (the fix in [Which defaults a share uses](#which-defaults-a-share-uses)). Only a read with no row at all ends on "Maglev can't save this video" (J4). |
| J10 | Audio, and the video has no sound Maglev can save | Saves the video (the one-kind rule). |
| J11 | Already in Transfers (`DUPLICATE` from the engine, or a download whose page link and kind, video or audio, match) | "Already in Maglev", "It's in Transfers.", action **Show**. The job checks Transfers by page link before it adds, because the engine's own duplicate check compares file links, and a video site's file links change on every read. |
| J12 | Not enough free space for the estimated size | "Not enough space for this video", "Free up <size> to download it.", action **Free up space**. The job never adds it paused onto a full disk. |
| J13 | Wi-Fi only is on and the phone is on mobile data | The read runs (it is small, and the card reads on mobile data in 1.3 too). The download is added and waits for Wi-Fi like any other: Transfers says "Waiting for Wi-Fi". No notification: nothing failed. |
| J14 | The download folder can't be used when the job adds (the engine answers `PERMISSION` or `DISK_FULL` to the add) | "Maglev can't save to your download folder", "Pick the folder again in Storage settings.", action **Open storage settings**. A picked folder whose access was lost already falls back to staging (`StorageManager.activeTarget`), so this only shows when even that fails. |
| J15 | Video support needs an update (`VIDEO_SITES_OUTDATED`) | The 1.3 text, action **Update now**. |
| J16 | The engine can't start | "Maglev couldn't start. Open the app and try again.", action **Show**. |
| J17 | Android closes Maglev mid-read or mid-add | The job resumes after the restart and ends on J1 to J16. See [Android closing Maglev](#android-closing-maglev). |

### State table

The job's states are 1.3's. The only new transitions are the share writing a job directly, Undo and Cancel.

| From | Event | To | Shown |
|---|---|---|---|
| (none) | S1 share | `waiting` | Bar "Adding to Maglev" |
| (none) | S8 share | (none) | Bar "Already adding this video" |
| (none) | S2, S4, S5, S7 share, or S10 | (none) | Card |
| `waiting` | runner starts the read | `reading` | Transfers banner "Reading the video…" (1.3) |
| `reading` | video found | `adding` | Transfers banner (1.3) |
| `reading` | playlist, error, 3 minutes | `failed` | Notification + Transfers line |
| `adding` | added | (file deleted) | Ongoing notification |
| `adding` | duplicate, no space, add error | `failed` | Notification + Transfers line |
| `waiting`, `reading`, `adding`, `failed` | Undo on the bar, or Cancel in Transfers | (file deleted) | Bar "Cancelled", or the banner goes |
| (added within 30 s) | Undo on the bar | download removed | Bar "Cancelled" |
| `failed` | Try again on the notification | `waiting` | Notification goes |
| `reading`, `adding` | Android closes Maglev | same, other process | Nothing until the restart |

## Failure notifications

All on the existing **Problems** channel (`maglev_problems`, default importance, "A video Maglev couldn't add, and why"), through `VideoNotices.jobFailed`, one per job so a Try again replaces it in place. No new channel: a share that works posts nothing, and a share that fails is the same failure the card's job already reports.

Every failure notification has:

- the title and body from the table above (the card's error copy, `QuickShareText.errorTitle` and `errorBody`);
- a tap on the body that opens Transfers (`maglev://from/notification`), where the job's line keeps the reason and offers the same action plus Dismiss;
- exactly one action button.

Today `VideoErrorSteps.jobAction` gives no button to codes whose card answer is Close only (`SITE_PROTECTED`, `SITE_UPCOMING`, `SITE_NO_VIDEO`, `LAN_ADDRESS`, `VIDEO_SITES_UNAVAILABLE`, `SITE_RATE_LIMITED`). Those notifications would carry only a title and a body. The job's table becomes:

| Code | Button | Why |
|---|---|---|
| `SITE_NO_VIDEO` | Open in Maglev's browser | You see the post and what is on it. |
| `SITE_UPCOMING` | Try again | It may be out by the time you look. |
| `SITE_PROTECTED`, `LAN_ADDRESS`, `VIDEO_SITES_UNAVAILABLE`, `SITE_RATE_LIMITED` | Show | Nothing else helps; the Transfers line explains and can be dismissed. |
| `PERMISSION`, `DISK_FULL` from the add | Open storage settings | New code text, J14. Needs `settings/storage` in `ShareHandoff`'s route allowlist. |
| every other code | as `VideoErrorSteps.jobAction` today | |

The TypeScript twin (`videoSiteErrorAction` in `utils/videoSites.ts`) keeps the card's main and second step unchanged; the new job column lives next to it as `videoJobAction`, mirrored by `VideoErrorSteps.jobAction`, and `scripts/test-video-sites.js` keeps the two equal.

## Notifications off

Without notifications, a share that fails after the bar is gone has only a Transfers line, which nobody sees until they open Maglev. That is a silent failure. So the share checks, at the moment of the share:

- `NotificationManagerCompat.areNotificationsEnabled()`, which is false when POST_NOTIFICATIONS is denied on Android 13 and later or the app's notifications are off;
- the Problems channel exists (create it first, `VideoNotices.ensureChannel`) and its importance is not `IMPORTANCE_NONE`.

If either fails, the card opens as if the setting were **Show the card**, with one muted line under the title: "Download right away needs notifications. Turn them on in Settings." The card works as it does today.

The Settings card shows the same reason in its caption while the setting is on and notifications are off, with a **Turn on notifications** row that opens Android's notification settings for Maglev (`maglevEngine.openNotificationSettings()`).

## Android closing Maglev

Checked in the 1.3 code:

- `VideoJobs.create` writes the job with `fsync` and an atomic rename (`VideoWork.save`) before it returns, then starts the foreground service. The bar shows only after `create` returns, so a share the bar confirmed is always on disk.
- The service is `START_STICKY`. After Android closes Maglev, it restarts, `headlessStart` counts video work on disk as wanted (`VideoWork.busy`), the engine starts and `VideoWork.resume` runs every job that still has work.
- A job saved by another process at `reading` reads again (its read died with the process). One at `adding` looks in Transfers by its page link first, compared the way the engine saves it, so the video is never added twice (`JobAddedOnce`, and the rejected `JobResumeBlind`).

So the 1.3 job covers a share that Android interrupts, with two edges this design adds rules for:

- **Killed before the job is written.** No bar shows. The share did nothing and said nothing, which the user sees as no bar. This is the same as a share that never reached Maglev.
- **Force stop, or the user swipes Maglev away with "Keep working" off.** Android does not restart a force-stopped app. The job waits on disk and runs the next time Maglev starts. That is the same for card jobs in 1.3.
- **Undo after the restart.** The bar dies with the process, so there is no Undo; Cancel in Transfers works on the job on disk. The in-memory "which download did this job add" record is gone too, so a download added just before the kill is removed the normal way.

## Is a model worth it

Yes, a small extension of `QuickCard.tla`, not a new model. Three things in this design are about steps that another thread or another process can land between:

1. **The same-link check and the write.** Two shares of one link reach two activity instances. If the check and the write are two steps, both shares see "no job" and both write one.
2. **Undo against the job's add.** Undo deletes the job file while the runner may be between reading the file and adding the download. 1.3's `add` already reloads the file under the lock, and Undo must take the same lock. The model shows that "Undo before the add" leaves nothing and "Undo after the add" removes the download, with no third case.
3. **Undo and Android closing Maglev**, with the job at `adding`.

Additions to the model:

| Addition | Stands for |
|---|---|
| `YouShareDirect` | `VideoJobs.createDirect`: under `VideoWork.lock`, no live job for this link, then the job written. |
| `YouUndo` | `VideoJobs.cancel`: under the lock, the job file deleted (or the added download's id taken from the in-memory record); then the read killed and the download removed. |
| `UndoLeavesNothing` (safety) | After Undo, no download from that job exists and none is ever added. |
| `OneJobPerLink` (safety) | At most one live job per page link. |
| `BackgroundEndsVisible`, `DownloadTapEnds` | Extended to direct shares: every share the bar confirmed ends added, undone, or on a notification. |
| `DedupeOutsideLock.cfg` (rejected) | The check and the write in two steps. Expected: `OneJobPerLink` breaks with two shares of one link. |
| `UndoOnlyDeletesFile.cfg` (rejected) | Undo deletes the job file but has no record of an add already done. Expected: `UndoLeavesNothing` breaks when the add lands just before Undo. |

The read slot limit in the [open questions](#open-questions) is an in-memory gate on when a job starts its read. It changes nothing on disk, so it does not need the model.

## Screens and the approved wording

All strings go in `constants/copy.ts` (`videoSitesCopy.shareAction`, `quickShareCopy.bar`) and the Kotlin mirror `QuickShareText`, and must pass `scripts/test-copy-voice.js` and the parity check in `scripts/test-quick-share.js`. Wording below is proposed for the owner's review; the open questions say what is still a choice.

### Settings › Video sites

| Element | Text |
|---|---|
| Card label | When you share a link |
| Chip 1 | Show the card |
| Chip 2 | Download right away |
| Caption, Show the card | The card shows what you shared. Pick a quality or tap Download. |
| Caption, Download right away | Video links start downloading with the settings below. A playlist still opens the card. |
| Caption, Download right away with Video quality on Ask each time | Video quality is set to Ask each time, so video links still open the card. Pick a quality above to skip it. |
| Caption, Download right away with notifications off | Maglev needs notifications to tell you when a download can't start, so the card still opens. |
| Row under the caption, notifications off | Turn on notifications |

### The bar

| State | Title | Muted line | Buttons |
|---|---|---|---|
| Taken | Adding to Maglev | `<Site> · <what>`: "YouTube · Up to 1080p", "Instagram · Opus audio" (the same words as the card's line before a read: `QuickShareText.upTo` and `audioBeforeRead`) | Undo, Open |
| Taken, service not started | Adding to Maglev | It starts when you open the app. | Undo, Open |
| Same link already live | Already adding this video | `<Site>` | Open |
| After Undo | Cancelled | (none) | (none) |

**Open** opens Transfers (`maglev://from/notification`), where the job's banner is. The bar closes.

### Card, Download right away with Video quality on Ask each time

The card opens as usual, with one muted line under the quality chips, so the user knows why it came back and how to stop it.

| Element | Text |
|---|---|
| Muted line under the quality chips | You chose Ask each time for video quality. To download without this card, pick a quality in Settings › Video sites. |
| Text button on the same line | Change |

**Change** opens Settings › Video sites with Video quality in view. The line shows only when Download right away is on, so people who never turned it on don't see it.

### Card, notifications off

| Element | Text |
|---|---|
| Muted line under the title | Download right away needs notifications. Turn them on in Settings. |

### Transfers

| Element | Text |
|---|---|
| Button on a live job's banner | Cancel |

### Notifications

The card's error copy, per [Every state and its outcome](#every-state-and-its-outcome). New strings only:

| Code | Title | Body |
|---|---|---|
| Add answered `PERMISSION` or `DISK_FULL` | Maglev can't save to your download folder | Pick the folder again in Storage settings. |
| Button | Open storage settings | |

## Boundary changes and where the code goes

Change [engine-boundary.md](../engine-boundary.md) first, as the handbook asks.

| Change | Shape |
|---|---|
| `setVideoSitePrefs` | Takes `shareAction: 'card' \| 'download'` in its options object. Saved in `QuickSharePrefs` as `share_action`. |
| `videoWorkCancel(id)` | New. `{ok: true}` once the job is gone (or was already). Calls `VideoJobs.cancel`. The mock engine (`MaglevMockEngine.ts`) gets the same call. |
| `VideoJob` | No new fields. A live job's banner may now call `videoWorkCancel`. |

Where the code goes (`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`):

- **Kotlin:** `KT/share/QuickShareActivity.kt` (the decision at share time and the bar), a new `KT/share/QuickShareBar.kt` (the bar's view, built with `QuickShareCard`'s palette and `Icon`), `KT/share/QuickSharePrefs.kt`, `KT/share/QuickShareText.kt` (copy and `VideoErrorSteps.jobAction`), `KT/share/ShareHandoff.kt` (`settings/storage` route), `KT/videosites/VideoJobs.kt` (`createDirect`, `cancel`, the one-kind rule, the Transfers check before the add, the recent-add record, storage codes), `KT/videosites/VideoNotices.kt` (`ensureChannel` callable from the share), and the module that receives `setVideoSitePrefs` and the new `videoWorkCancel`.
- **TypeScript:** `utils/prefs/browser.ts` (`shareAction`), `context/SettingsContext.tsx` (the push), `app/settings/video-sites.tsx`, `utils/settingsIndex.ts`, `constants/copy.ts`, `utils/videoSites.ts` (`videoJobAction`), `components/transfers/VideoWorkBanners.tsx` (Cancel), `modules/maglev-engine/src/MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts`.
- **Model:** `specs/video-sites-quick/QuickCard.tla`, two new `.cfg` files and the README's tables.

## Acceptance rules

A pull request for this feature must keep these. Name the ones it touches in the PR body.

1. **Show the card** is the default for new installs and after an update. With it on, sharing behaves exactly as in 1.3.
2. A link from a web page never starts a download without a tap.
3. A playlist is never added without Choose videos (`PlaylistAlwaysPicked`).
4. With Ask each time for Video, nothing is downloaded before a quality is picked (`NoDownloadWithoutQuality`).
5. The bar shows only after the job is on disk. A job that could not be written opens the card.
6. Every share the bar confirmed ends added, undone, or on a notification with one action and a Transfers line, also after Android closed Maglev (`BackgroundEndsVisible`, `DownloadTapEnds`).
7. With notifications off or the Problems channel blocked, a share opens the card.
8. Undo leaves nothing behind, at any job state (`UndoLeavesNothing`).
9. One live job per page link (`OneJobPerLink`).
10. A job never adds a video twice, also across a restart (`JobAddedOnce`).
11. A read with only sound saves sound and a read with only pictures saves pictures, for the card's job and this one.
12. Every job failure notification has exactly one action button.
13. Every new string is in `constants/copy.ts` and its Kotlin mirror, and the copy checks pass. Icons are Pixelarticons. Every button is at least 44 × 44 dp. No spinner or animated dot on the bar.
14. `npm run models` passes, and the two new rejected designs fail as expected.

## Phone checks

Android 16, a PR build (`com.maglev.pr`). Settings › Video sites › When you share a link › Download right away. Save as Video, Video quality 1080p.

1. Share a YouTube video from the YouTube app. The bar shows "Adding to Maglev", "YouTube · Up to 1080p", and goes after about 4 seconds. YouTube stays where it was. The video appears in Transfers at 1080p or the closest below.
2. Share again and tap outside the bar at once. The tap reaches YouTube and the bar closes.
3. Share a video and tap Undo at once. "Cancelled" shows, nothing appears in Transfers, and no notification is posted.
4. Share a short clip on fast Wi-Fi and tap Undo near the end of the 4 seconds. If it was already added, it is removed with its partial file.
5. Share the same video twice within a few seconds. The second bar says "Already adding this video". One download.
6. Share three different videos quickly. Three downloads. Cancel one from its Transfers banner while it reads; the other two finish.
7. Share a YouTube playlist link. The playlist card opens.
8. Set Video quality to Ask each time and share a video. The card opens with the quality chips. Set Save as to Audio and share again: the bar shows, and an audio file is saved.
9. Share an Instagram photo post. The bar shows; then a notification "No video in this post" with Open in Maglev's browser.
10. Share a SoundCloud track with Save as on Video. An audio file is saved.
11. Share a video that needs an account, with no account listed. Notification "Needs your account" with Open; Open shows the sign-in block in Download options.
12. Turn on airplane mode and share. Notification "You're offline" with Try again. Turn it off, tap Try again; the video is added.
13. Turn on Wi-Fi only, use mobile data, share. The download waits for Wi-Fi in Transfers. No notification.
14. Deny notifications for Maglev and share. The card opens with "Download right away needs notifications. Turn them on in Settings."
15. Share a long video, then force-close Maglev from adb while the bar's job reads (`am kill`, not force-stop). Maglev's service comes back by itself and the video is added once.
16. With TalkBack on, share. "Adding to Maglev" is read, and the bar stays long enough to reach Undo.
17. Share a link from Chrome's address bar menu (a BROWSABLE VIEW). The card opens in its "Read this video" state.
18. Search Settings for "share". "When you share a link" shows under Video sites and scrolls to the card.

## Open questions

Each has a recommendation; the owner decides.

1. **Bar, notification or toast for the confirmation?** Recommend the bar: it is the only one of the three that shows Undo and Open where you are looking, without a permission. A notification is the fallback if the outside-tap check (phone check 2) fails on Android 16.
2. **Ask each time with Download right away.** Decided (owner, 2026-12-04): open the card, and show a muted line on the card saying how to skip it (pick a quality in Settings › Video sites), with a Change button. See the card copy above.
3. **How long Undo can take back an added download.** Recommend 30 seconds after the add, in memory only. After that, the download is removed the normal way.
4. **How many job reads at once.** Decided (owner, 2026-12-04): the limit follows Settings › Speed and sharing › Active downloads, the same number that caps downloads at once. Rapid shares start one yt-dlp read each, and each read is a heavy process. Reads beyond the limit wait at `waiting` (shown as "Waiting to start…" in Transfers, the 1.3 banner). The 3-minute limit starts when the read starts. The read limit and the download limit are counted separately, so a read never waits behind downloads that are already running. Lowering the setting never stops a read that has started.
5. **Should an offline share wait for the network?** Recommend no for now: it fails at once with Try again, which is honest and simple. A job that waits for the network can come later and would need the model.
6. **Where the notification sends you for "needs a choice".** #421 says the notification "opens the card". Recommend opening the screen the card would lead to (Choose videos for a playlist, Download options for an account), since those exist in the app, keep the read, and already carry the sign-in block. Re-opening the floating card from a notification would read the link again.
7. **Wi-Fi only.** Recommend letting the read use mobile data, as the card does, and only the download wait. Alternative: hold the whole job until Wi-Fi.
8. **The card's line when notifications are off.** Recommend showing it (one muted line), so the user knows why the card came back. Alternative: the Settings caption only.

## Work split

Each unit is one contract and one pull request, in this order. Units 1 and 2 can run in parallel.

| # | Unit | Files | Done when |
|---|---|---|---|
| 1 | **The job follows the read's kind, and every job failure has a button.** Fixes the 1.3 bug (audio-only read with Save as on Video). New job table (`videoJobAction` / `VideoErrorSteps.jobAction`), storage codes J14, `settings/storage` route. | `KT/videosites/VideoJobs.kt`, `KT/share/QuickShareText.kt`, `KT/share/ShareHandoff.kt`, `utils/videoSites.ts`, `constants/copy.ts`, `components/transfers/VideoWorkBanners.tsx`, `scripts/test-video-sites.js`, `scripts/test-quick-share.js` | A card Download on SoundCloud saves audio; every code maps to one button; parity checks pass. |
| 2 | **Model.** `YouShareDirect`, `YouUndo`, `UndoLeavesNothing`, `OneJobPerLink`, two rejected designs, README tables. | `specs/video-sites-quick/QuickCard.tla`, `QuickCard.cfg`, `QuickCardLive.cfg`, `DedupeOutsideLock.cfg`, `UndoOnlyDeletesFile.cfg`, `README.md` | `npm run models` passes; the two rejected designs fail on the named rule. |
| 3 | **Job: direct create, cancel, recent-add record, Transfers check before add.** `createDirect(c, url, title, quality)` (dedupe in the lock, read cache allowed), `cancel(c, id)`, the Transfers page-link check (J11). Bridge `videoWorkCancel`, and Cancel on the live banner. Follows the model from unit 2 action for action. | `KT/videosites/VideoJobs.kt`, `KT/videosites/VideoWork.kt`, the engine module, `modules/maglev-engine/src/MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts`, `handbook/engine-boundary.md`, `components/transfers/VideoWorkBanners.tsx`, `constants/copy.ts` | Cancel works on a reading job; a second job for the same link is refused under the lock. |
| 4 | **Setting.** `shareAction` pref, push, Kotlin pref, the Settings card with its captions and the permission ask, search entry, backup. | `utils/prefs/browser.ts`, `context/SettingsContext.tsx`, `KT/share/QuickSharePrefs.kt`, the module's `setVideoSitePrefs`, `app/settings/video-sites.tsx`, `utils/settingsIndex.ts`, `constants/copy.ts` | The setting round-trips to Kotlin and through backup; the coverage script passes. |
| 5 | **Share path and the bar.** The decision table S1 to S11 in `QuickShareActivity`, the notifications check, the bar (`QuickShareBar.kt`) with Undo and Open, accessibility timeout, the card's notifications-off line. | `KT/share/QuickShareActivity.kt`, `KT/share/QuickShareBar.kt` (new), `KT/share/QuickVideoFlow.kt` (the muted line), `KT/share/QuickShareText.kt`, `KT/videosites/VideoNotices.kt`, `constants/copy.ts`, `plugins/withShareIntents.js` only if the window needs a theme change | Phone checks 1 to 18 pass on Android 16. |

Unit 5 needs units 3 and 4. Unit 3 needs unit 2.
