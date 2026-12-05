# Download notifications

Not built yet. This page is the build spec. Where it says "must", a pull request that breaks it will not be merged.

The owner approved the look in the mockup, [download-notifications.html](download-notifications.html). Open it next to this page. The mockup is the source of truth for wording, action order and the bar. This page adds what the mockup can't show: where every number comes from, how often Android may be told, which notification ids exist, how they are cleaned up, the setting, and the order to build it in.

## Contents

1. [The locked decisions](#the-locked-decisions)
2. [What exists today](#what-exists-today)
3. [The notifications](#the-notifications)
4. [States and copy](#states-and-copy)
5. [Where the numbers come from](#where-the-numbers-come-from)
6. [The bar on Android 16, and older](#the-bar-on-android-16-and-older)
7. [Batches and the one sound](#batches-and-the-one-sound)
8. [Show in notifications (follow)](#show-in-notifications-follow)
9. [One per download](#one-per-download)
10. [Ids, groups and channels](#ids-groups-and-channels)
11. [Update throttle](#update-throttle)
12. [Cleanup](#cleanup)
13. [Lock screen](#lock-screen)
14. [The setting](#the-setting)
15. [Stop Maglev](#stop-maglev)
16. [Is a model worth it](#is-a-model-worth-it)
17. [Build units](#build-units)
18. [Phone checks](#phone-checks)
19. [Where this differs from the mockup](#where-this-differs-from-the-mockup)
20. [Nemesis review](#nemesis-review)

## The locked decisions

From the mockup and the owner's answers. Not reopened here.

1. **Default: one calm notification.** "3 on the way · 12.4 MB/s · about 4 min left", one bar, Pause all and Open Maglev. Expanded: up to 3 rows "name · 45%" and "+N more". No buttons per row.
2. **Standard system layout.** The Maglev mark as the small icon, the lime accent (`setColor`), Maglev's words. No `RemoteViews`, never colorized.
3. **Android 16:** the bar is a `ProgressStyle` with one slot per download, coloured by kind (torrent, video, link). Android 15 and older: one plain bar.
4. **Finishing** changes the line ("2 on the way · 1 saved"); nothing new is posted per file. When the batch is done, one notification with one sound: "All saved · 3 files", Open.
5. **Failures** keep their own notification, as today.
6. **Show in notifications** on a download gives it its own silent notification with Pause and Cancel. It goes away when the download is done. The summary leaves followed downloads out of its count.
7. **Settings › Notifications** gets a choice "Downloads in notifications": **One summary** (default) or **One per download** (a group: the summary plus one child per download, at most 5, each with Pause and Cancel). Plus a switch "Own notification for big downloads (over 1 GB)", off by default.
8. **Shut down leaves the notification.** A **Stop Maglev** row goes at the bottom of Settings and in a ⋮ menu on Transfers. It does exactly what Shut down does today.
9. **Lock screen** follows Android's own setting for hiding sensitive content.

## What exists today

Read before building. Line numbers are from `dev` at the time of writing.

| What | Where | Today |
|---|---|---|
| Foreground notification | `KT/service/Notifications.kt` `ongoing()` (194) | Title "Ubuntu.iso +2 more", text "3 downloading · ↓ 12.4 MB/s". Already a `ProgressStyle` with one 100-long segment and `setRequestPromotedOngoing(true)` while something downloads (a Live Update on Android 16). Actions Pause all, Resume all, Shut down. |
| Its data | `KT/EngineHost.kt` `summarize()` (940) → `TransferSummary` | Counts and aggregate percent over torrents plus link downloads (`downloadsAsTransfers`, 2585). Link downloads lose their id there. Video jobs that are still reading are not in it. |
| Its throttle | `KT/service/MaglevTorrentService.kt` `onSummary()` (161) | One post per 2 s at most, only when a content key changed. |
| Finished | `Notifications.notifyCompleted()` (251), from `EngineHost.announceCompletion()` and `detectDownloadCompletions()` | One notification per file on `completed` (IMPORTANCE_DEFAULT, sound), plus a group summary "3 downloads finished". `placeVideoSubtitles()` re-posts it with a note when subtitles couldn't be placed. |
| Torrent stops | `Notifications.notifyTorrentError()` (421), from `StorageHealthDriver` | `completed` channel, group `maglev_errors`. |
| Video problems | `KT/videosites/VideoNotices.kt` | `maglev_problems` channel ("Problems"). Queue progress on `transfers`. |
| Shut down | `EngineHost.shutdownFromNotification()` → `shutdownAndExit()` (694) | Stops the engine, cancels the notification, sets `user_shutdown`, tells JS, closes the app's tasks. |
| Settings → Kotlin | `toGovernance()` in `modules/maglev-engine/src/toNativeConfig.ts` → `setGovernance` → `GalleryHide.save`, `AutoRetry.save` | The pattern for a setting only Kotlin reads: it rides in the governance payload and is saved in SharedPreferences, so it is read with no JS running. |
| Settings page | `app/settings/notifications.tsx` | Two rows: Finished-download alerts (opens the `completed` channel) and, on Android 16, Live progress in status bar. |
| Speed text | `KT/service/SpeedText.kt` | Twin of `formatSpeed`. Every speed in a notification uses it. |
| A lock-screen setting in Maglev | none | Maglev has no setting of its own for hiding names. "The existing privacy setting" is Android's lock-screen setting, see [Lock screen](#lock-screen). |

`KT` is `modules/maglev-engine/android/src/main/java/com/maglev/engine`.

## The notifications

| Notification | When | Channel | Id |
|---|---|---|---|
| **Summary** | While the foreground service runs. It is the service's notification. | `transfers` (low, silent) | `ID_ONGOING` 4101, unchanged |
| **Followed** | One per followed download, while it is unfinished | `transfers` | child band, see [Ids](#ids-groups-and-channels) |
| **Child** (One per download only) | One per download, at most 5 | `transfers` | child band |
| **Batch done** | Once, when a batch ends with something saved | `completed` (default importance, the one sound) | `ID_BATCH_DONE` 4109, new |
| **Subtitle note** | A finished video whose subtitles couldn't be placed | `completed`, silent | 5000 + hash, as today |
| **Failures** | Unchanged: torrent stops, video problems, debrid stops, needs a new link | as today | as today |

Nothing else changes channel. No new channel is created, so nobody's channel choices are reset.

## States and copy

Speeds are `SpeedText.format`. "min left" is `Notifications.eta()`. The middle dot is U+00B7. "On the way" counts what the summary shows: see [Where the numbers come from](#where-the-numbers-come-from). The rows in the last column are the expanded view.

### Summary

| State | Title | Text | Bar | Actions |
|---|---|---|---|---|
| One download | `Ubuntu-24.04.iso` | `45% · 2.1 MB/s · 3 min left` | its slot | Pause all, Open Maglev |
| Several | `3 on the way · 12.4 MB/s · about 4 min left` | none (rows when expanded) | one slot each | Pause all, Open Maglev |
| Several, ETA unknown | `3 on the way · 12.4 MB/s` | | | |
| Mixed with seeding or reading | `1 on the way · 1 seeding · 1 reading` | `2.1 MB/s down · 180 KB/s up` | | Pause all, Open Maglev |
| Some finished in this batch | `2 on the way · 1 saved` | `9.1 MB/s · about 3 min left` | finished slots full | Pause all, Open |
| Everything on the way has its own notification | `2 on the way` | `Each has its own notification` | none | Pause all, Open Maglev |
| Seeding only | `Seeding 2 torrents` (as today) | `↑ 180 KB/s` (as today) | none | Pause all, Open Maglev |
| Paused by you | `Paused · 3 downloads` (as today) | `Tap Resume all to continue` (as today) | none | Resume all, Open Maglev |
| Waiting for Wi-Fi, internet, battery, charging | `Paused: waiting for Wi-Fi` (as today, by reason) | `3 downloads will go on by themselves` | none | Open Maglev |
| Waiting for VPN | `Paused: waiting for VPN` | `Turn on your VPN to go on` | none | Open Maglev |
| Storage full, scheduled pause, checking, looking for info, waiting for a slot | as today | as today | as today | Open Maglev (Pause all while something runs) |

Rows, expanded, at most 3, then `+N more`:

| Item | Row |
|---|---|
| Downloading | `Ubuntu-24.04.iso · 45%` |
| Size unknown | `Ubuntu-24.04.iso · 120 MB` (bytes so far) |
| Seeding | `Linux-mint.iso · Seeding ↑ 180 KB/s` |
| Video still being read | `youtube.com · Reading…` (the site's host) |
| Queued | `Album.zip · Waiting` |

Row order: downloading by speed (fastest first, ties to the newest), then reading, then queued, then seeding. A name longer than 40 characters is cut in the middle with "…" so the extension stays.

**Shut down is gone from the notification.** Resume all shows only while something is paused by you, as today. "Open" and "Open Maglev" both open the app on Transfers (`maglev://from/notification`, as the tap does). With exactly one item, the tap opens that item's screen, as today (`singleTorrentId`, extended to link downloads, see below).

### Followed and child

| State | Title | Text | Actions |
|---|---|---|---|
| Downloading | `Ubuntu-24.04.iso` | `45% · 2.1 MB/s · 3 min left` | Pause, Cancel |
| Paused by you | `Ubuntu-24.04.iso` | `Paused · 45%` | Resume, Cancel |
| Waiting on a rule | `Ubuntu-24.04.iso` | `Waiting for Wi-Fi · 45%` | Pause, Cancel |
| Queued | `Ubuntu-24.04.iso` | `Waiting for a free slot` | Pause, Cancel |

Tap opens the item's screen (`maglev://torrent/<id>` or `maglev://download/<id>`). A video that is still being read has no key until it becomes a download, so it is never followed and never gets a child; it stays in the summary.

**Cancel** removes the item from Maglev:

- A link download: removed with its unfinished file (`removeDownload(id, true)`). The unfinished file is only ever Maglev's.
- A torrent: removed and its files **kept** (`remove(id, false)`). A torrent can have been added onto files that were already on the phone, and one tap in the shade must never delete those. Transfers' Delete still offers "Delete files".
- On Android 12+ the Cancel action sets `setAuthenticationRequired(true)`, so on a locked phone it asks for the unlock first.

It is not offered on a finished or seeding item, because those never have a followed or child notification.

### Batch done (`completed` channel)

| Saved in the batch | Title | Text | Actions |
|---|---|---|---|
| 1 | `Ubuntu-24.04.iso` | `Saved · 1.4 GB` | Open (the file, when it is a single file, as today) |
| 2 or more | `All saved · 3 files` | names, comma-separated; expanded: up to 5 names, then `+N more` | Open (opens Transfers) |
| Some saved, some stopped or paused by you | `2 saved · 1 stopped` or `2 saved · 1 paused` | names | Open |

It auto-cancels on tap. A new batch replaces it in place and makes its sound again.

### Lock screen (public version)

| Notification | Public title | Public text |
|---|---|---|
| Summary, downloading | `3 on the way · 12.4 MB/s` | `Unlock to see more` |
| Summary, one download | `1 on the way · 2.1 MB/s` | `Unlock to see more` |
| Summary, other states | its title when it carries no name (all of them except one download, which uses the line above) | none |
| Followed, child | `1 download · 45%` | none |
| Batch done | `All saved · 3 files` or `1 file saved` | none |

No names, rows or buttons in a public version.

### Kotlin copy lives in one pure object

All notification words go in a new `DownloadNoticeText` object next to `Notifications.kt` (like `QueueText` in `VideoNotices.kt`), with no Android types, so the JVM tests in `CompletionPolicyTest.kt` and `SpeedTextTest.kt` can check them. App copy (the setting, Stop Maglev, the menu row) goes in `constants/copy.ts`, see [The setting](#the-setting).

## Where the numbers come from

A new pure function, `DownloadNoticeModel.build(...)`, replaces `summarize()` as the source for every notification (the service-lock and restart decisions keep reading `TransferSummary`, which does not change). It runs on every poll (1 s) from `pollLocked()`, after `detectCompletions` and `detectDownloadCompletions`, and it takes:

- `torrents` and `downloads` from `nativeListTorrents()`, with their ids. Link downloads keep their id here (prefix `d:`), torrents get `t:`. These are the **keys** used everywhere below.
- The reading video jobs: `VideoWork` jobs in `waiting` or `reading`. A job in `adding` is left out: it is about to appear as a `d:` download, and counting both would count it twice. Read from a copy kept in memory and refreshed when `VideoWork` writes (it already keeps `busyCache`); never read from disk on every poll.
- The followed keys, the setting, and the batch counters.

For each item it makes an `Item(key, name, kind, state, done, total, downBps, upBps, eta, followed)`:

| Field | Torrent | Link download | Reading video |
|---|---|---|---|
| kind | torrent | `video` when the download has `site`, else `link` | video |
| state | `DOWNLOADING`, `QUEUED`, `CHECKING`, `INITIALIZING`, `SEEDING`, `PAUSED` + `paused_by` | mapped as `downloadsAsTransfers` does | reading |
| done, total | `progress_bytes`, `total_bytes` | `downloaded`, `size` (0 = unknown) | 0, 0 |

Counts:

- **on the way** = items downloading, queued, checking, initializing or reading, that are not followed. INITIALIZING gets the same give-up as `summarize()` (`INIT_GIVE_UP_MS`): a torrent stuck without metadata stops counting after 10 minutes alone (see [Follow](#show-in-notifications-follow)).
- **seeding**, **reading** = as named. In the mixed title, "N on the way" excludes the reading ones, which get their own "N reading".
- **saved** = items that finished in this batch (see [Batches](#batches-and-the-one-sound)).
- **speed** = sum of `down_bps` over on-the-way items. Upload appears only in the mixed text.
- **ETA** ("about N min left") = sum of `total − done` over downloading items, divided by their summed speed. Left out when anything is queued (its time can't be known), when any downloading item has an unknown total, or when the speed is 0. With one download the text keeps the engine's own `eta_secs`, as today.
- **percent** for the Live Update chip (`setShortCriticalText`) = summed done over summed total of on-the-way items with known totals, as `downloadingPct` today.

`singleTorrentId` today ignores link downloads (they have no id in `downloadsAsTransfers`). The model's single-item tap uses the key instead, so a single link download opens its own screen.

## The bar on Android 16, and older

### Android 16 (API 36+)

`NotificationCompat.ProgressStyle` (androidx.core 1.17, already a dependency). Facts that shape the design, from `Notification.java` in Android 16:

- There is **one** progress value for the whole bar. Segments only colour it.
- More than **10 segments** and Android merges them all into one (a warning in the log, no error). Segments too short to draw make the view fall back to one segment too.
- Segment colours are adjusted for contrast against the shade.
- A group summary can't be a Live Update (`setGroupSummary` disqualifies promotion), nor can a colorized one.

So one slot per download, each with its own fill, is drawn like this:

- Each shown item gets a slot of length 100. Inside it: a **done** segment of length `pct` in the item's kind colour, then a **rest** segment of `100 − pct` in the track colour.
- `setStyledByProgress(false)` and `setProgress(max)`, so Android draws every segment in its own colour instead of fading what is "ahead".
- A done or rest part shorter than 4 is folded into its neighbour (1% shows as an empty slot, 99% as a full one) so no segment is too short to draw.
- At most **5 slots** (10 segments). With more items, the first 4 by the row order get their own slots and the 5th slot is "the rest", its fill the summed done over summed total of all the others, in the track's lighter tint.
- A reading video, or an item whose size is unknown, is one rest segment (an empty slot).
- A seeding or saved item is one done segment (a full slot). Seeding items get a slot only while something else is on the way; with only seeding there is no bar.
- One item: the same rules give one slot; its done/rest split is the bar.
- Nothing has a known percent (all reading or unknown): `setProgressIndeterminate(true)` with one segment in the torrent colour.

Colours (ARGB, kind colours from the mockup's Stats wagons):

| Part | Colour |
|---|---|
| torrent done | `#00E5FF` |
| video done | `#00A3B5` (stands in for the mockup's stripes, which a segment can't draw) |
| link done | `#5E9DA6` |
| rest (track) | `#454A4E` |
| "the rest" slot done | `#8A9196` |

The small icon is `R.drawable.ic_tile_maglev` (the mono mark), `setColor` is the lime `#CCFF00` in every theme. Android darkens the accent on a light shade by itself; the phone check confirms it stays readable. **Phone check 2 result:** from Android 12, `setColor` tints only the small icon. Action text and the plain bar use the system's own accent (`materialColorPrimary`) unless the notification is colorized, and a colorized one fills its background and can't be a Live Update. So the actions show the system colour, not lime.

**Expanded rows on Android 16.** A notification has one style, and `ProgressStyle` has no rows. The rows go in the content text, joined with line breaks, and the summary's collapsed text is left empty so the first line is the title. Whether the expanded `ProgressStyle` shows several lines of text is not documented; the phone check decides. If it shows one line only, the rows are dropped on Android 16 and the bar carries the detail (the "+N more" count moves into the title: "3 on the way · …" already says it). **Phone check 3 result:** Android 16 shows the title, about two lines of text (a third is cut with "…") and the bar, with no expand chevron, so the rows are dropped there (`ROWS_UNDER_PROGRESS_STYLE = false`). Android 15 and older keep them in big text.

The summary keeps `setRequestPromotedOngoing(true)` while something is on the way, as today. A Live Update is "expanded by default, uncollapsible", which suits the bar.

### Android 15 and older

The same builder without `ProgressStyle`: `setProgress(100, pct, pct < 0)` with the aggregate percent, and `BigTextStyle` with the rows joined by line breaks for the expanded view. `setColor` lime. One plain bar in the accent.

### Followed and child

Same rules with one slot: Android 16 gets a `ProgressStyle` with one done and one rest segment in the kind colour; older gets `setProgress`. They **don't** request promotion: one Live Update chip for the whole app, the summary's.

## Batches and the one sound

A **batch** starts when "on the way" (counting followed items too) goes from 0 to more than 0. It ends when nothing is on the way any more: nothing downloading, queued, checking, initializing (with the give-up), reading or waiting on a rule (rule-paused items "will go on by themselves", so they hold the batch open). Items you paused don't hold it open.

**Counting.** `saved` grows on the finish edge, recorded **synchronously** in `detectCompletions` and `detectDownloadCompletions` (key, name, size from the list row), using the existing `CompletionPolicy.shouldNotify` rule, so rechecks, moves and restarts still don't count. The single-file Open intent that `announceCompletion` builds on `ioScope` is attached later; while one is still being built the batch has a **pending** count above 0 and can't end. `stopped` grows when an item goes to an error state.

**Ending.** At the end of a batch with at least one saved item, **Batch done** is posted once on `completed`, with `setOnlyAlertOnce(false)` so it sounds, then the counters reset. A batch that ends with nothing saved posts nothing. `notifyCompleted` is no longer called for finishes. The subtitle note path (`placeVideoSubtitles`) keeps its own quiet notification on `completed`, because it says something about one file after its finish.

**Edge cases:**

| Case | What happens |
|---|---|
| A small file goes from queued to finished between two polls, with no batch open | The finish edge opens a batch and, nothing else being on the way, ends it on the same poll: one Batch done, as today. |
| A batch stays open for a long time (a stalled torrent, a Wi-Fi wait) | **Quiet flush:** when the oldest saved item in the open batch has waited 10 minutes, Batch done is posted for what is saved so far (one sound) and the saved list starts again. The batch itself stays open. |
| Stop Maglev, Shut down or Close when done mid-batch | `shutdownEngine()` flushes first: if anything is saved, Batch done is posted before the engine stops. |
| Android closes Maglev mid-batch | The counters were in memory and are lost. The restart starts a new batch, and finishes from before it aren't announced, exactly as today (a restart never announces a finish). |
| The open intent fails to build | The pending count drops anyway (in a `finally`); Batch done's Open then opens Transfers. |

**Who posts it.** Batch done is posted by `NoticePoster`, which belongs to `EngineHost`, not to the service, see [Update throttle](#update-throttle). The poll that ends the last batch is often the poll that stops the service, and a post queued on the service's handler would be dropped by `onDestroy` (`handler.removeCallbacksAndMessages(null)`).

## Show in notifications (follow)

**Where.** A row in each download's ⋮ menu: `DownloadMoreSheet` (link downloads) and `TorrentMoreSheet` (torrents), with the bell icon and a `Toggle`: "Show in notifications", subtitle "Gets its own notification until it's done." Shown only for an unfinished item, and only with **One summary** chosen (in One per download every download already has one).

**Stored in Kotlin.** A new `NoticeFollow` object, SharedPreferences `maglev_notice_follow`:

- `followed`: string set of keys the user turned on.
- `unfollowed`: string set of keys the user turned off while the big-download rule had them on.

A key is followed when it's in `followed`, or when the big-download switch is on, its known total is over 1 GiB (1 073 741 824 bytes) and it isn't in `unfollowed`. Unknown size never counts as big.

**It survives restarts.** It's the user's explicit choice and it's cheap: the summary and the follow notification come back after Android restarts the service.

**Leaves both sets** when the item finishes, is removed or cancelled, fails, or is no longer in the list. Pruning runs only on a poll whose list call succeeded (`isOk`), so an empty list from a half-started engine never wipes it.

**Bridge.** `setFollowed(key: string, on: boolean)` and `getFollowed(): string[]` (the effective set, rule included) in the module, the types, `MaglevMockEngine` and the boundary table in `handbook/engine-boundary.md`. The menu reads `getFollowed()` when it opens.

**Limits.** At most 5 followed notifications at once. A 6th follow is saved and shown in the summary; it gets its own notification when a slot frees, newest-followed first.

**Swiped away.** From Android 14, people can swipe away most notifications marked ongoing, the service's included. The summary already comes back on the next post, as today. A swipe is a "not now": the follow notification's delete intent (a non-exported receiver, `NoticeDismissReceiver`, because a swipe doesn't grant a background service start) puts the key in an in-memory `dismissed` set. It isn't reposted until the item finishes or the user turns follow on again, and while dismissed it counts in the summary again. The stored follow is unchanged.

**Actions.** Pause, Resume and Cancel are service actions, like Pause all, with the verb and the key in the data URI (`maglev-notice:pause:<key>`, `…:resume:…`, `…:cancel:…`) so each is its own PendingIntent whatever the extras, and request code = `(verb + key).hashCode()`. Pause can never be filled in as Cancel. They call the existing `pause`/`resume`/`pauseDownload`/`resumeDownload` and `remove(id, deleteFiles = true)`/`removeDownload(id, true)` paths and then `pollNow()`. Started before the engine is up (a tap after Android closed Maglev), they go through `engineReadyForAction` like Pause all.

## One per download

With **One per download** chosen:

- The summary sets `setGroup("maglev_downloads")` and `setGroupSummary(true)` **only while at least one child is posted**. A group summary can't be promoted, so this mode has no Live Update chip while children show; that's the trade for a list.
- Children: one per item that is on the way, the first 5 by row order. Items past 5 stay in the summary's count and rows ("+N more").
- The summary's title and rows are the same as in One summary, but its count covers only the items without a child.
- Children are built exactly like followed notifications and set `setGroup("maglev_downloads")`.
- The big-download switch and Show in notifications are hidden in this mode; the stored follows are kept for when the user switches back.

**Order when the set changes.** Android 15 and later may remove a group summary whose last child goes. The summary must never be left as a childless group summary, and must never be removed, because it is the service's notification. So:

1. Going from children to none (or switching to One summary): post the summary **without** the group first, then cancel the children.
2. Going from none to children: post the first child, then the summary with the group.

## Ids, groups and channels

| Id | What |
|---|---|
| 4101 `ID_ONGOING` | Summary (unchanged) |
| 4109 `ID_BATCH_DONE` | Batch done (new) |
| `0x0200_0000 + (key.hashCode() and 0xFFFF)` | Followed and child, one per key. Its own band, above the debrid band (`0x0100_0000`), so it can't hit a finished, feed, torrent-error, watch, video or debrid id. |

Two keys can hash to the same id. `NoticeIds` keeps a map key → id in memory; on a clash the newcomer takes the next free id in the band. After a restart the map is empty and ids may move; [Cleanup](#cleanup) removes any old one left behind.

Group `maglev_downloads` is used only in One per download. Followed notifications in One summary have no group (Android may bundle four or more of the app's notifications by itself; that's fine).

Channels: summary, followed and children on `transfers` (low, silent, no badge); batch done and the subtitle note on `completed`. The Finished-download alerts row on the settings page keeps opening `completed`, which is now the batch sound.

## Update throttle

Android drops updates above about 5 per second per app (`NotificationManagerService` keeps an estimated enqueue rate per package and drops an update above 5 per second, logging "Package enqueue rate"). It is a smoothed rate, so a burst can trip it below that. A dropped update can be the last one, which leaves a stale bar.

**One poster, one thread.** `NoticePoster` is an object owned by `EngineHost` with its own `HandlerThread` ("maglev-notices"). Every post and cancel of the summary, followed, child and batch-done notifications goes through it, from wherever the request starts: the poll, `ioScope`, the module's `scope`, a receiver, `shutdownEngine()`, the service. Callers only hand it content; it alone talks to `NotificationManager` for these ids. The service's `onSummary` hands its content to the poster instead of calling `Notifications.update`. The poster's thread lives as long as the process, so `onDestroy` can't drop a post.

- **Per notification:** the summary at most 1 post per second; followed and children at most 1 per 2 seconds. A changed content waits for its turn; the newest content replaces what was waiting.
- **Per app:** at most 4 posts in any 1-second window across all of these, leaving room for the other notices (video queue, debrid, updater). When more are due, Batch done goes first, then the summary, then children round-robin, oldest-waiting first.
- **Skip unchanged:** each notification has a content key (title, text, rows, rounded segments, actions, visibility). A post with the same key as the last one is skipped, except the keep-alive below.
- **Cancels** are never delayed and don't count towards the window (they aren't enqueues).
- **The foreground start.** `enterForeground` must post something at once. It builds from `EngineHost`'s last model when there is one, else a plain "Maglev" summary as today. The poster marks that content as unknown, so the first poll's real content is always posted.

Speeds are already rounded to 3 digits by `SpeedText`, which keeps the summary from changing on every byte.

## Cleanup

A followed or child notification isn't the service's, so Android doesn't remove it with the service. Four layers make sure none is ever left behind:

1. **Normal end.** When a key leaves the wanted set (finished, removed, cancelled, failed, paused-and-unfollowed, dismissed, mode switched, over the limit), the poster cancels its id and clears anything waiting for it. A post waiting for an id that was cancelled is dropped, so a late update can't bring a notification back.
2. **Reconcile every tick.** Each time the poster runs, it lists `activeNotifications` and cancels every id in the child band that it doesn't currently want. This also catches ids from before a restart. Reconcile is off until the first successful poll (`isOk`) after the engine starts, so a sticky restart doesn't cancel followed notifications before it knows they are still wanted.
3. **Timeout.** Followed and child notifications set `setTimeoutAfter(30 min)`. The poster reposts one unchanged for 10 minutes (keep-alive), which renews it. A notification left by a dead process that is never restarted goes within 30 minutes. A paused item on a sleeping phone holds no wake lock, so its keep-alive may not run and the notification may time out; reconcile reposts it on the next poll after the phone wakes, because it is still wanted. Force-stop from Android's app info removes all of an app's notifications by itself.
4. **Stop and shut down.** `shutdownEngine()`, the restart path that decides to stay stopped (`headlessStartLocked` → `StayStopped`) and the service's `onDestroy` cancel the whole band. `ID_BATCH_DONE` is left alone: it's a finished notice the user may still want.

The batch-done notification auto-cancels on tap. The summary goes with the service, as today.

## Lock screen

Every notification here sets `setVisibility(VISIBILITY_PRIVATE)` and a `setPublicVersion(...)` built from the public copy above. Android then follows the user's own lock-screen setting (Settings › Notifications › "Sensitive notifications" or "Show all notification content", depending on the phone): content shown means the full version; hidden means the public one. Maglev has no setting of its own for this and doesn't add one.

A Live Update on the lock screen uses the same public version when content is hidden.

## The setting

**Settings › Notifications** (`app/settings/notifications.tsx`), as the first card, above Finished-download alerts:

```
Downloads in notifications
( ) One summary
    One calm notification for everything.
( ) One per download
    A notification for each download, up to 5.

[toggle] Own notification for big downloads
         Downloads over 1 GB get their own notification.
```

The two choices are `RadioCard`s, as Interface uses. The switch is a `ListRow` with a `Toggle`, shown only with One summary chosen.

**Copy** in `constants/copy.ts`, a new `notificationsCopy` group:

| Key | Text |
|---|---|
| `downloadsTitle` | `Downloads in notifications` |
| `summaryTitle` | `One summary` |
| `summaryBody` | `One calm notification for everything.` |
| `eachTitle` | `One per download` |
| `eachBody` | `A notification for each download, up to 5.` |
| `bigTitle` | `Own notification for big downloads` |
| `bigBody` | `Downloads over 1 GB get their own notification.` |
| `followTitle` | `Show in notifications` |
| `followBody` | `Gets its own notification until it's done.` |
| `stopTitle` | `Stop Maglev` |
| `stopBody` | `Stops every download and closes Maglev.` |
| `stopConfirmTitle` | `Stop Maglev?` |
| `stopConfirmBody` | `Downloads stay stopped until you open Maglev again.` |
| `stopConfirmAction` | `Stop` |

**Saved** in `MaglevSettings`, a new section `notifications: { downloads: 'summary' | 'each'; bigOwn: boolean }`, default `{ downloads: 'summary', bigOwn: false }`. `migrateSettings` sanitizes it (anything but `'each'` is `'summary'`, anything but `true` is `false`); `mergeWithDefaults` already fills it for older saves, so the schema version stays. Backup export carries it like the other sections.

**To Kotlin** through `toGovernance()`, added to `KotlinOnlySettings` as `downloadNotices` and `bigDownloadOwnNotice`. `setGovernance` saves them with a new `NoticePrefs.save(c, rules)` (SharedPreferences `maglev_notice`, missing keys leave the saved value alone, like `GalleryHide.save`) and asks the poster (on its own thread) to redraw at once. Read headless after a restart.

**Search index** in `utils/settingsIndex.ts`, page `notifications`, page title `Notifications`:

| id | title | keywords |
|---|---|---|
| `notifications-downloads` | Downloads in notifications | notification, one summary, one per download, each download, grouped, shade, progress, calm, many notifications |
| `notifications-big-own` | Own notification for big downloads | big, large, 1 GB, own notification, follow, separate |
| `settings-stop-maglev` (route `/settings`) | Stop Maglev | stop, shut down, shutdown, quit, exit, close, kill, turn off |

## Stop Maglev

- **Settings tab:** a last section at the bottom of `app/(tabs)/settings.tsx`, one `Card` with a `ListRow` icon `power-off`, title and subtitle from the copy above.
- **Transfers:** a `more` `IconButton` ("More options") after search in the Transfers header opens a `Sheet` with one row, the same `ListRow`. Transfers has no ⋮ menu today; this adds it.
- Both open a `Dialog` (`stopConfirm*` copy, Stop is destructive). The row is a tap away from stopping every download, and unlike the notification it sits in a scrolling list, so it asks first.
- Stop calls a new module function `stopMaglev()` → `EngineHost.shutdownFromNotification()`. Same path as today's Shut down: `shutdownEngine()`, `user_shutdown`, the `onNotificationAction` `shutdown` event JS already handles, and the app's tasks closed. `specs/service-restart/` models this path and is unchanged.

## Is a model worth it

No TLA+ model. A written interleaving table instead, checked in review.

The risks are a stale notification (a post landing after its cancel), a ghost (a notification outliving its download or the process), and a lost or doubled Batch done. The design removes the interleavings rather than ordering them:

- Every post and cancel for these ids runs on the poster's one thread. Callers on other threads only enqueue. A post queued for an id that a later cancel removed is dropped on that same thread.
- The batch counters are changed only on the poll thread (finish edges, pending count, end check) and read by the poster from an immutable snapshot it is handed.
- Reconcile on every tick (after the first good poll) and the timeout heal anything left over.

| Interleaving | Outcome |
|---|---|
| Child post waiting, then the item finishes and its cancel is enqueued | The cancel removes the waiting post; nothing is posted. |
| Finish edge seen; `announceCompletion` still building the Open intent; next poll sees nothing on the way | Pending > 0, batch stays open; the poll after the intent lands ends it. |
| Last item finishes; the same poll stops the service | Batch done is enqueued on the poster's thread before `driveService`; the service's `onDestroy` can't drop it. |
| Close when done fires on the poll that ends the batch | Batch done enqueued first; `shutdownEngine()` flush finds nothing saved left, so no second sound. |
| Stop Maglev mid-batch | `shutdownEngine()` flushes Batch done, then cancels the child band; both on the poster's thread, in that order. |
| `setFollowed(on)` arrives while the item finishes | The poll prunes the key on the finish edge; the next model has no follow for it; reconcile cancels anything posted. |
| Mode switched to One summary while children show | Summary reposted without the group, then children cancelled: one thread, that order. |
| Sticky restart with followed notifications from the old process | Reconcile waits for the first good poll, then keeps the wanted ones (ids may move: the old id is cancelled, the new one posted). |

The restart and Shut down paths that do have ordering rules across process death are already in `specs/service-restart/`, and this design calls them without changing them. If a phone check finds an order the table misses, that is the trigger to write a model.

## Build units

In this order, each a PR into `dev`. Kotlin compiles only in CI.

**Unit 1: Stop Maglev.** Ships first, so the app has the action before the notification loses it.
- `MaglevEngineModule.kt` `stopMaglev`; types, `MaglevMockEngine`, `handbook/engine-boundary.md`.
- `app/(tabs)/settings.tsx` last section; Transfers header ⋮ and its sheet in `app/(tabs)/index.tsx`; the confirm dialog.
- `constants/copy.ts` stop keys; `utils/settingsIndex.ts` entry.

**Unit 2: The calm summary.**
- `DownloadNoticeText` (pure copy), `DownloadNoticeModel` (pure: items, counts, ETA, rows, slots, batch), `NoticePoster` (throttle, reconcile, keep-alive).
- `Notifications.ongoing()` rebuilt from the model: ProgressStyle slots on 36+, BigText and plain bar below, lime `setColor`, public version, Open Maglev, no Shut down.
- Batch done replaces `notifyCompleted` for finishes; subtitle note kept. `pollLocked` order: completions → model → batch done → `driveService` → `checkAutoExit`.
- `MaglevTorrentService.onSummary` hands content to the poster; `NOTIFY_MIN_INTERVAL_MS` goes.
- Extend `CompletionPolicyTest.kt` with the model's counts, ETA, slot folding (1%, 99%, 6+ items), rows and copy.
- `handbook/architecture.md` "The notification" paragraph updated.

**Unit 3: Follow.**
- `NoticeFollow` (prefs, prune, big rule, dismissed set), `NoticeIds`, follow notifications through the poster, service actions for Pause/Resume/Cancel, `NoticeDismissReceiver` in the manifest (not exported).
- Bridge `setFollowed`/`getFollowed`; the menu rows in `DownloadMoreSheet` and `TorrentMoreSheet`; copy.
- Summary count leaves followed items out.

**Unit 4: The setting and One per download.**
- `MaglevSettings.notifications`, `migrateSettings`, `toGovernance`, `KotlinOnlySettings`, `NoticePrefs`, backup.
- The settings page card; settingsIndex entries.
- Group mode in the poster with the ordering rules; big-download rule switched on by the setting.

## Phone checks

Android 16, the PR build (`com.maglev.pr`). Light and dark shade each where it says "look".

1. Unit 1: Stop Maglev from Settings and from Transfers ⋮ asks, then stops every download, closes the app, and the notification goes. Opening Maglev starts it again; downloads stay stopped as after today's Shut down.
2. Unit 2: three downloads of different kinds (a torrent, a video, a file link): one notification, title "3 on the way · …", three coloured slots with their own fill. Look in light and dark: lime icon and action text readable.
3. Expanded: do three rows and "+N more" show under a `ProgressStyle`? (Decides the fallback in [the bar](#the-bar-on-android-16-and-older).)
4. A download at 1% and one at 99%: the bar still shows separate slots (no fallback to one segment).
5. Six downloads: five slots, the last one "the rest". Look: can you tell one slot's end from its own done/rest split? (Android draws a gap between every pair of segments.)
6. A single small file with nothing else running: one Batch done with sound, as today. One finishes while others run: no sound, the line says "· 1 saved". All finish: one sound, "All saved · 3 files", Open opens Transfers. A single-file batch: Open opens the file.
7. Live Update chip shows the percent while downloading; status bar shows one chip only.
8. Lock screen with "hide sensitive content": "3 on the way · 12.4 MB/s / Unlock to see more", no names, no buttons. With content shown: full version.
9. Wi-Fi only on mobile data: "Paused: waiting for Wi-Fi / 3 downloads will go on by themselves", Open Maglev only. VPN only without VPN: the VPN text.
10. Pause all, then Resume all from the notification, as today.
11. Unit 3: follow a download: its own silent notification with Pause and Cancel, summary says one fewer on the way. Pause → Resume shows. Cancel removes it and its partial file. It finishes: its notification goes, summary says "1 saved".
12. Swipe a followed notification away: it stays away until it finishes; the summary counts it again. Swipe the summary away: it comes back within a second or two.
12a. Cancel on a followed link download from the lock screen asks to unlock first. Cancel on a followed torrent keeps its files.
13. Follow, then force-stop Maglev from Android's app info: the followed notification disappears. Kill the process with `am kill` while downloading: after the sticky restart there's exactly one followed notification, not two.
14. Big switch on, add a 2 GB torrent and a 50 MB file: only the torrent gets its own. Turn its follow off in the menu: it goes and stays off.
15. Unit 4: One per download with 7 downloads: a group, summary plus 5 children, summary "+2 more". Finish all but one: when the last child goes, the summary is still there (not removed with the group). Switch back to One summary while downloading: children go, summary stays, no flicker of the service notification.
16. Rapid changes (6 notifications updating): no "Package enqueue rate" drops in `adb logcat -s NotificationService`, and each bar ends on its true last value.

## Where this differs from the mockup

- **Shut down / Stop Maglev** gets a confirmation in the app. The notification had none; a row in a scrolling list is easier to hit by accident.
- **"A row opens that download"** (the expanded caption) can't be done in the standard layout: rows are text, and the whole notification has one tap. The tap opens Transfers, or the item when there is one.
- **Resume all on "waiting for Wi-Fi"** (mockup's paused-no-network card) is left out. Resume all only resumes what you paused; on a rule pause it would do nothing. That card shows Open Maglev only, as today.
- **The lime in light theme.** `setColor` takes one colour and the app can't know the shade's theme, so the spec gives the bright lime and relies on Android's own contrast fix for light shades. Phone check 2 looks at it; if it isn't readable, the darker lime is used everywhere.
- **The switch's name** is the owner's later wording, "Own notification for big downloads", not the mockup's "Follow big downloads automatically".
- **Finishing a long batch**: a batch held open by a stalled or waiting item flushes "N saved" after 10 minutes, so a finish is never silent for hours. One sound per flush.
- **Cancel on a torrent keeps its files.**
- **Video slot stripes** become a darker cyan: a `ProgressStyle` segment is one solid colour.
- **Expanded rows on Android 16** depend on phone check 3. Unit 2 builds both (rows in the text, and bar-only) behind one constant so the phone check only flips it. Its PR is not ready to merge until check 3 is done.

## Nemesis review

An adversarial review read this page against the code. What changed because of it:

- The poster moved from the service's handler to `EngineHost`'s own thread: a Batch done posted on the poll that stops the service would have been dropped by `onDestroy`.
- Finishes are counted synchronously with a pending count for the async Open intent; a finish outside a batch opens and closes one; a 10-minute quiet flush; a flush on shutdown; the INITIALIZING give-up.
- Cancel keeps a torrent's files and asks for the unlock on Android 12+.
- Action PendingIntents carry the verb in the data URI.
- Reconcile waits for the first good poll; timeout 30 minutes with a 10-minute keep-alive instead of 60 s/20 s, which a sleeping phone would have broken.
- Children update every 2 s, not 1 s. Cancels don't count towards the window.
- A state for "everything has its own notification"; reading video jobs are never followed; `adding` jobs aren't counted twice.
- ETA leaves out queued items and keeps the engine's ETA for one download.
- The first foreground post isn't trusted as current.
- "No model" now rests on the interleaving table, not on an unproven one-thread claim.

Kept as written: Android 14+ swipeable ongoing notifications (the platform change covers non-service ongoing notifications too; phone check 12 confirms), and extending the existing Kotlin tests (the worker rules allow extending existing tests; no new test files).
