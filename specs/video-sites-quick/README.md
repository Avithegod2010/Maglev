# Video links: the Quick card and the playlist queue (1.3)

You share a video link (YouTube, Facebook, Twitch clips and so on) and a card opens at once over the app you shared from: a big picture, the title, **Download** and **More options**. Download works before the video is read. The card closes, and Maglev reads and adds the video in the background. A playlist link always opens **Choose videos**, and the picked videos are added one by one by a queue that survives Android closing Maglev.

Every read is a yt-dlp process. The things that can go wrong are about those processes and about work that outlives the card: a read nobody waits for keeps running, a second share starts a second read, a slow site never gets read, a Download tap disappears when Android closes Maglev, a card left open adds from expired file links, a playlist is added without asking, a Stop doesn't stop, a full disk takes 24 paused downloads, or a restart adds a video twice. The two models check each of these.

Check it:

```bash
node scripts/check-models.js specs/video-sites-quick
```

## States

The card (`QuickCard.tla`, the design that passes):

```mermaid
stateDiagram-v2
  state "Checking the link…" as Checking
  state "Card: reading (Download on)" as Reading
  state "This site is taking too long" as Slow
  state "Card: the video" as Video
  state "Playlist card" as Playlist
  state "Error card" as Error
  state "The server is busy" as Busy
  state "Background job (on disk)" as Job
  state "Download options" as Options

  [*] --> Reading: you share a link on a known video host
  [*] --> Checking: you share any other link
  Checking --> Reading: the server says page, or 403
  Checking --> Busy: the server says 429 or 503 (no read)
  Reading --> Video: the read finds a video
  Reading --> Playlist: the read finds a playlist
  Reading --> Error: the read fails
  Reading --> Slow: 60 s pass (a known site)
  Reading --> Error: 20 s pass on a page the server check called a page or 403 (the read is killed)
  Slow --> Video: the late answer lands
  Slow --> Error: 3 minutes pass (the read is killed)
  Slow --> Reading: you tap Try again (the old read is killed)
  Reading --> Job: you tap Download (the job takes the read over)
  Slow --> Job: you tap Download (the job takes the read over)
  Video --> Job: you tap Download (the job reads again if the answer is 10 min old)
  Job --> [*]: added, or a notification with the reason and an action
  Reading --> Options: More options (the read goes with it)
  Slow --> Options: More options (the read goes with it)
  Video --> Options: More options (read again there if 10 min old)
  Options --> [*]: a video: Download; a playlist: Choose videos; an error or 3 minutes: Try again
  Playlist --> [*]: Choose videos (the queue below)
  Error --> [*]: Open in Maglev's browser, then the found stream opens the stream sheet
  Reading --> [*]: you close the card or share again (the read is killed)
```

The queue (`PlaylistQueue.tla`):

```mermaid
stateDiagram-v2
  state "Choose videos (all ticked)" as Picker
  state "Reading an entry" as ReadingE
  state "Adding (on disk)" as Adding
  [*] --> Picker
  Picker --> Waiting: Download N videos (the queue is written to disk)
  Waiting --> ReadingE: next entry
  ReadingE --> Adding: found, and the free space checked
  ReadingE --> Waiting: read failed, or 90 s passed (the entry's result is saved)
  ReadingE --> Full: too little free space for its size
  Adding --> Waiting: added (paused if the disk filled meanwhile), or already in Maglev
  Waiting --> Full: a download paused with storage_full (every entry left: "not added: storage full")
  Waiting --> Stopped: you tap Stop adding (the read is killed)
  Waiting --> Done: every picked entry has a result
  Done --> Waiting: Try these with my account (the entries that need your account run again)
  Adding --> Adding: Android closes Maglev; on restart, look in Transfers first
```

## Rules

Card (`QuickCard.tla`):

| Rule | In plain words |
|---|---|
| `ReadsDieOrBelong` | Every yt-dlp process still alive belongs to the card, the job or Download options, or is being killed. Closing, replacing or giving up on a card never leaves a read running. |
| `OneLiveReadPerCard` | At most one card read is alive and not being killed. A second share replaces the card. |
| `OnlyCurrentReadShown` | The card shows only the answer of the read it waits for, never one from an earlier link or try. |
| `LateAnswerReplacesSlowCard` | While the card says "This site is taking too long", its read is still running, so a late answer replaces that card. |
| `ActionsStayOn` | Download and More options stay on while the card reads, also after 60 s, and on every new card, not only the first of a run. |
| `NoReadOnBusy` | A link the server called busy (429, 503) is never read. A page or a 403 is. |
| `PlaylistAlwaysPicked` | A playlist is never added without Choose videos. |
| `NoDownloadWithoutQuality` | With "Ask each time", nothing is downloaded before you pick a quality. |
| `BackgroundEndsVisible` | A Download tap is never dropped: it ends on an added download or a notification. |
| `JobAddedOnce` | Android closing Maglev between the job's add and its "added" on disk never adds the video twice. |
| `OneReadPerCard` | Download options never reads a link again while a fresh read of it exists. |
| `OptionsShowsItsAnswer` | Download options shows the video form only for a link that is a video. A playlist goes to Choose videos, an error gets its message and Try again. |
| `NoStaleHandoff` | No download starts from a read result 10 minutes old or older: not from the card, not from Download options. |
| `NoBrowserLoop` | The stream-only error's way out (Maglev's browser, then the found stream) never leads back to the same error. |
| `ErrorMapping` | Every answer maps to one card, an unknown code to "Couldn't read this video", and a read never closes the card by itself. |
| `ErrorHasWayOut` | Every error card offers something besides Close. |
| `UndoLeavesNothing` | Download right away: after Undo on the bar, no download from that job is in Transfers and none is ever added, whatever state the job had reached. |
| `OneJobPerLink` | Download right away: at most one live job per page link, also when one link is shared twice from two apps at once. |
| `PageReadEnds` (liveness) | A guess on a page that isn't a known video site never reads for ever: it answers, fails, or gives up at about 20 s. |
| `SlowSiteStillShown` (liveness) | A slow site's answer reaches the card after 60 s, unless you leave. |
| `DownloadTapEnds` (liveness) | A Download tap, or a share the bar confirmed, ends: added, a notification says why not, or you took it back (Undo, Cancel), even after Android closed Maglev. |
| `OptionsReadEnds` (liveness) | Download options never waits for ever: its read answers, or the 3-minute limit ends it. |
| `KilledReadsDie` (liveness) | Every read Maglev kills does die. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Queue (`PlaylistQueue.tla`):

| Rule | In plain words |
|---|---|
| `OnlyPickedAdded` | No entry you didn't tick is ever added. |
| `StopMeansNoMoreAdds` | After Stop adding, nothing more is added, not even the entry that was being read. |
| `StorageFullStopsQueue` | A full disk costs at most the one entry already past its checks (it waits in Transfers as "Storage full"). Then the queue stops, adds nothing more, and says "not added: storage full" for the rest. |
| `ProcessDeathMidAdd` | Android closing Maglev between "adding" and the engine's answer never adds an entry twice. |
| `AllPickedAccountedFor` | When the queue ends, every picked entry has a result. |
| `ListStoppedNeverAdded` | An entry the list stopped itself before was never added. |
| `AddedIsInTransfers` | An entry that says "added" is in Transfers. The photos of one Instagram post are entries of one queue, so a photo is never counted as saved because another photo of the same post was. |
| `HeldMeansNothingRuns` | A queue a restore started held (`paused` in the saved queue) adds every download paused: nothing it added runs until Start all. |
| `StartedWereAdded` | Only downloads the queue added are ever started by it. |
| `QueueFinishes` (liveness) | A running queue always ends: done, stopped or full. Each entry's read has a 90 s limit, so one stuck site can't hold it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

The liveness rules are checked with `FairSpec`: Maglev's own steps (a process starting, a kill landing, a site that answers, a timer, the job and the queue moving on, the service restarting) happen once they can. Your taps and Android closing Maglev get no such promise.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `QuickCard.cfg` | The shipped card. | All rules hold in 3,835,504 states (two shares, three reads plus the job's). |
| `QuickCardLive.cfg` | The shipped card, liveness. | Holds in 69,694 states (one share). |
| `ShareDirect.cfg` | The shipped design with Download right away on: a share with no card writes its job under the lock that checks for a live job of the same link; Undo keeps an in-memory record of an add already done. One card read, so TLC stays quick (three reads already fill its time budget for the card alone). | All rules hold in 619,118 states (two shares). |
| `ShareDirectLive.cfg` | The same, liveness. | Holds in 7,393 states (one share). |
| `DedupeOutsideLock.cfg` | The share checks "is a job for this link live?" in one step and writes its job in another. | `OneJobPerLink` breaks: two shares of one link both check, then both write. |
| `UndoOnlyDeletesFile.cfg` | Undo deletes the job file but keeps no record of an add already done. | `UndoLeavesNothing` breaks: the job adds just before you tap Undo, and the download stays. |
| `DropWithoutKill.cfg` | Closing the card stops listening but leaves yt-dlp running (1.2's `resolve` has no process id). | `ReadsDieOrBelong` breaks in 2 steps: you share a link and close the card. |
| `KillOnce.cfg` | `destroyProcessById` is called once. | `ReadsDieOrBelong` breaks in 3 steps: you close the card before the process started, the call misses, the process starts. |
| `CardPerShare.cfg` | No `singleTop` and no `CurrentCard`: each share opens its own card. | `OneLiveReadPerCard` breaks in 2 steps: two shares, two reads. |
| `AnyAnswerShown.cfg` | Reads carry no id. | `OnlyCurrentReadShown` breaks in 4 steps: the first link's answer lands on the second link's card. |
| `DropLateAnswer.cfg` | A hard 30 s limit that drops the read. | `LateAnswerReplacesSlowCard` breaks in 2 steps: a slow site can never be read. |
| `ReadOn429.cfg` | The quiet read also runs after 429 or 503. | `NoReadOnBusy` breaks in 2 steps. |
| `ArmedDownload.cfg` | Download while reading is held in the card's memory and acts on whatever comes back. | `PlaylistAlwaysPicked` breaks in 4 steps: the link is a playlist and every video is added. |
| `OneTapAnyPlaylist.cfg` | The playlist card adds the whole list. | `PlaylistAlwaysPicked` breaks in 4 steps. |
| `SilentJob.cfg` | The background job lives in memory. | `BackgroundEndsVisible` breaks in 3 steps: you tap Download and Android closes Maglev. |
| `ReadsAgain.cfg` | More options always reads again. | `OneReadPerCard` breaks in 2 steps. |
| `OptionsAssumeVideo.cfg` | Download options opens the video form whatever its read answers (the first draft of this model). | `OptionsShowsItsAnswer` breaks in 4 steps: More options while reading, and the link is a playlist. |
| `StaleHandoff.cfg` | Download options uses a read however old. | `NoStaleHandoff` breaks in 6 steps: 10 minutes pass and you tap Download. |
| `CardNeverStale.cfg` | The card's answer never goes stale (the first draft). | `NoStaleHandoff` breaks in 5 steps: the card sits open 10 minutes and you tap Download. |
| `SlowDisables.cfg` | Download and More options turn off on "This site is taking too long" (the first draft). | `ActionsStayOn` breaks in 2 steps. |
| `OneJobEver.cfg` | The job never goes back to "none", so Download works once per run (the first draft). | `ActionsStayOn` breaks in 4 steps: share, Download, share again, the first job ends. |
| `JobResumeBlind.cfg` | After a restart, a job left at "adding" adds again (the first draft had no step for this). | `JobAddedOnce` breaks in 7 steps: the add reached the engine just before Android closed Maglev. |
| `StreamToPageRead.cfg` | Today's `pickFile`: a found stream on a video-site page goes back to a read of the page. | `NoBrowserLoop` breaks in 7 steps: stream-only error, browser, play, tap the stream, the same error. |
| `UnknownCloses.cfg` | An unknown error code closes the card. | `ErrorMapping` breaks in 3 steps. |
| `PlaylistQueue.cfg` | The shipped queue. | All rules hold in 8,636 states (three entries, one unavailable; the queue held or not). |
| `PlaylistQueueLive.cfg` | The shipped queue, liveness. | Holds in 8,636 states. |
| `MemoryQueue.cfg` | #367's loop inside a screen. | `AllPickedAccountedFor` breaks in 3 steps: you start the queue and Android closes Maglev. |
| `QueueAfterStop.cfg` | Stop marks what's waiting but lets the current entry finish. | `StopMeansNoMoreAdds` breaks in 9 steps: an entry is added after Stop. The same entry also breaks `AllPickedAccountedFor`; the .cfg leaves that out to show the add itself. |
| `TrustsRefusal.cfg` | The queue waits for `addDownload` to refuse on a full disk (the first draft). The engine never refuses: it adds the download paused with `storage_full`. | `StorageFullStopsQueue` breaks in 15 steps: two entries are added onto a full disk. |
| `ResumeBlind.cfg` | After a restart, an entry left at "adding" is added again. A lookup that compares the raw page link, while the engine saved it with a secret-looking query cut off, misses the same way. | `ProcessDeathMidAdd` breaks in 15 steps: the add reached the engine just before Android closed Maglev. |
| `SharedPageLink.cfg` | The photos of one Instagram post are queue entries that all carry the post's own link. The shipped queue gives each one the post link with its place in it (`?img_index=N`). | `AddedIsInTransfers` breaks in 17 steps: a photo is left at "adding" when Android closes Maglev, and after the restart the look finds another photo of the post and calls it added. |
| `IgnoresHold.cfg` | A restored queue adds its downloads without the pause. | `HeldMeansNothingRuns` breaks in 8 steps: every restored video starts at once. |
| `NoItemLimit.cfg` | An entry's read has no time limit. | `QueueFinishes` breaks: a site that never answers holds the queue for ever. |

## Actions and the code they stand for

Each action is one function in the code, under one lock at most. Where the code does two things in a row with another thread able to step in between, the model has two actions. `KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

The queue is written (`KT/videosites/PlaylistQueue.kt`; its lock is `VideoWork.lock`):

| Action | Code |
|---|---|
| `YouOpenPicker`, `YouToggle` | Choose videos (Select all, Clear and Pick a range are several toggles). |
| `YouTapDownload` | `PlaylistQueue.start`: the queue saved under the lock. |
| `YouRetryWithAccount` | `PlaylistQueue.retryWithAccount` (bridge `videoQueueRetryWithAccount`): under the lock, on a done queue, the queue's `signIn` becomes `auto`, the entries that ended on `SITE_NEEDS_LOGIN` or `SIGN_IN_MISSING` and the ones the list stopped go back to waiting, and the queue runs again. Not offered when the list stopped itself for another reason (a rate limit, private browsing, the cookies file, a browser that can't share its sign-in). The account's grant is modelled in [`specs/video-sites-cookies/QueueAccount.tla`](../video-sites-cookies/QueueAccount.tla). |
| `YouStartAll` | `PlaylistQueue.startAll` (bridge `videoQueueStartAll`): under the lock the saved queue loses `paused` and the ids of the entries already `added` are taken; they are resumed after the lock is released. The add step reads `paused` from the queue it just loaded under the same lock, so an entry is either added paused and listed, or added after and running. Android closing Maglev between the flag and the resumes leaves some paused in Transfers, each resumable by hand. |
| `YouStop` | `PlaylistQueue.stop`: under the lock, every entry left `stopped`; then `VideoSites.cancel` on the read. |
| `KillLands` | The read throws CANCELLED; `runEntry` returns. |
| `QueueChecksPause` | `loop`: `diskFull()` (a download paused with `storage_full`), then `storageFull` under the lock. |
| `NextEntry` | `runEntry`: `update(reading)` under the lock. |
| `ResumeAdding` | `runEntry`: an entry at `adding` is looked up in `nativeListTorrents` by its page link (compared as the engine saves it), then `update(added)` or `update(reading)`. Only this runner adds that entry, so nothing changes between the look and the write. |
| `EntryReadAnswers`, `EntryTimeLimit` | `VideoSites.resolve` returning or throwing (the 90 s timer cancels it), then `update(failed / timeout)` under the lock. |
| `ListStopsItself(why)` | `VideoSites.resolve` throwing a code every later entry would get too (`SITE_RATE_LIMITED`, `SIGN_IN_PRIVATE`, `SIGN_IN_MISSING`, `SIGN_IN_FILE_UNREADABLE`, `SIGN_IN_BROWSER_UNSUPPORTED`), then `PlaylistQueue.stopItself` under the lock while the queue runs: the entry's failure, `listStopped` for every entry left, the reason saved, `state = done`. `why` is `account` for `SIGN_IN_MISSING`, else `other`. |
| `SpaceCheck` | `QuickShareAdd.lowSpace(estBytes)` when the size is known, then `storageFull` under the lock. |
| `MarkAdding` | `update(adding)` under the lock. |
| `EngineAdds` | Under the lock: the queue still runs, `EngineHost.addDownload`, the result saved. |
| `RunnerSeesStop` | Any `update` that finds the queue no longer running returns false, and `runEntry` returns. |
| `QueueEnds` | `loop`: no entry left, `state = done` under the lock. |
| `DiskFills` | Not Maglev: the disk fills, and a download that was running may pause with `storage_full`. |
| `AndroidKillsMaglev`, `MaglevRestarts` | Android does these. The restart is `RestartPolicy` starting the service, then `VideoWork.resume`. |

The card is `KT/share/QuickVideoFlow.kt` (drawn by `QuickShareCard.renderVideo`) and its job is `KT/videosites/VideoJobs.kt`, with the same rule of one function per action:

| Action | Code |
|---|---|
| `YouShare` | `KT/share/QuickShareActivity.onCreate` and `onNewIntent` (`launchMode="singleTop"` from `plugins/withShareIntents.js`), with a `CurrentCard` holder that finishes the older card and kills its read. The host and path list comes from `constants/videoHosts.json`. |
| `YouClose`, `YouTryAgain` | `QuickShareActivity.onDestroy` calls `QuickVideoFlow.kill`; `QuickVideoFlow.tryAgain` kills the old read and starts a fresh one. |
| `ProcessStarts`, `KillerTries` | `KT/videosites/VideoSites.resolve`: `YoutubeDL.execute(request, processId, null)`; the kill calls `YoutubeDL.destroyProcessById(processId)` and repeats every 200 ms until `execute` returns. |
| `ReadAnswers` | `execute` returning, or throwing `YoutubeDL.CanceledException` after a kill (no card for that). The built info comes from `KT/videosites/VideoSiteInfo.kt`. |
| `PageGiveUp` | `QuickVideoFlow.pageGiveUp`, the timer a read of an unlisted page (`via` "page") gets in place of the 60 s and 3-minute ones. The card's wait ends at the deadline even when another caller shares the read (the card drops only its own hold, and a late answer is ignored because `readId` is 0); the Add a link screen races its wait against the same deadline. The error also names the site: a listed one by its own name, any other from the page address the read settled on (`VideoHosts.displayName`). |
| `SixtySecondsPass`, `HardLimit`, `OptionsHardLimit` | `QuickVideoFlow.sixtySeconds` and `hardLimit`, timers started after `VideoSites.prepare` (yt-dlp's init) returns; Download options' timer comes with that screen. |
| `ServerAnswers` | `QuickShareAdd.askServer` (`EngineHost.probeUrl`). A page or a 403 comes back as an error with no final URL, so the quiet read reads the shared link; busy shows the busy card. |
| `YouPickQuality`, `YouTapDownload` | `QuickVideoFlow.pickQuality` and `download`. Download calls `VideoJobs.create` (fsync, then `VideoSites.handOver` of a running read) before the card closes; a card answer 10 minutes old is written as a job with no answer (`waiting`), so the job reads again. |
| `JobStartsRead`, `JobHardLimit`, `JobAdds`, `JobLooksUp` | `VideoJobs.startRead`, `read` (its 3-minute timer), `add` and `lookUp`, one runner thread per job under the foreground service. `add` is the add and the result written under `VideoWork.lock`; endings post on the "Problems" channel and keep a line on Transfers, the post made under the same lock as the saved failure (and only while the job still exists), so a Cancel lands wholly before or after it. `read` checks that the job still exists and reserves its read in one `VideoWork.lock` step, so a Cancel between `startRead` and the reservation stops the read before it starts. `lookUp` runs for a job saved at `adding` by an earlier process, and compares page links the way `ResumeAdding` does. |
| `YouTapMoreOptions`, `OptionsReadsAgain`, `YouDownloadFromOptions`, `YouRetryOptions`, `YouLeaveOptions` | The Download options screen (`app/download-options.tsx`, `videoSitesOptions`): it joins the card's running read, or takes the card's answer with its age and reads again (with `fresh`, past the 10-minute read cache) when it's stale. `YouTapMoreOptions` is `QuickVideoFlow.moreOptions` (the card's hold moves to an options id under `readsLock`) and then, in the screen's call, `VideoSites.resolve` with `takeOver`: the claim of the reservation, the hand-over to the screen's id and the cache read are one step under one lock, so a cancel lands before it (the read never starts) or after it (the read dies). `OptionsHardLimit` is the screen's timer, counted from the card's read start (`since`), plus `VideoSites.limitRead`, which kills the read at the same limit inside the engine. |
| `YouChooseVideos` | The playlist card's Choose videos. |
| `YouOpenBrowser`, `YouTapFoundStream` | The error's Open in Maglev's browser; `app/browser.tsx` `pickFile` and `utils/browser/mediaHit.ts` send `item.stream` to `StreamSheet`. |
| `CardGoesStale`, `HandoffGoesStale` | No code: time passes. The card and Download options keep the time their answer came. |
| `YouShareDirect` | `QuickShareActivity` with Download right away on and a quality set: `VideoJobs.createDirect`, which checks for a live job of the same page link (`VideoWork.pageLinkMatches`) and writes the new one in one `VideoWork.lock` step, then starts the service. The bar (`KT/share/QuickShareBar.kt`) shows only after it returns. A card on screen is replaced, as with any share. |
| `ShareWrites` | No code: the rejected design's second step. |
| `YouUndo`, `YouCancel` | `VideoJobs.cancel` (Undo on the bar; Cancel on a live job's banner in Transfers, bridge `videoWorkCancel`): under the lock, the job file deleted, or the added download's id taken from the in-memory record; after the lock, `VideoSites.cancel` on the read and `EngineHost.removeDownload(id, deleteFiles = true)`. |
| `BarCloses` | The bar's timer (4 s, or the accessibility timeout, never more than 30 s), a tap outside it, Back, or Open. |
| `RecordExpires` | No code: 30 s pass after the add (`VideoJobs.RECENT_ADD_MS`). |
| `AndroidKillsMaglev` | Android does this. The bar and the in-memory record die with it; Cancel in Transfers still works on the job on disk. |
| `Done` | No code. Nothing more happens. |

## What the model leaves out

- **Seconds.** 8 s, 20 s (an unlisted page), 60 s, 3 minutes, 90 s and 10 minutes are events, not clocks: "Still reading" at 8 s, "This site is taking too long" at 60 s, the hard limit at 3 minutes, 90 s per queue entry, and a read result goes stale after 10 minutes.
- **The format pick.** Which quality, sound language and sound tier a video gets is a pure function (`VideoSiteInfo`), checked against format lists, not here.
- **yt-dlp's own redirects and embeds.** The host is checked against private addresses before a read. `probe_url` gives no final URL for a page or a 403, so the quiet read reads the shared link, and redirects yt-dlp follows aren't guarded. A known gap.
- **What the engine does, as `dev` has it.** `addDownload` on a full disk answers Ok and the download waits paused with `storage_full` (so the queue and the job check before they add). A page link with a secret-looking query is saved without that query, so a lookup by page link compares the link the same way. No engine change is assumed.
- **The read lock** (`YtDlpInstall.reading`) and the yt-dlp updater waiting on it. A kill that lands releases the lock, which `KilledReadsDie` covers.
- **The read slot limit.** A job at `waiting` starts its read only while fewer reads than Active downloads run. It is an in-memory gate on when a read starts and changes nothing on disk.
- **Several jobs at once.** The model follows one job at a time: a new Download waits in the model until the last job ended. Jobs share nothing but the engine, and the app never makes you wait. So a share with no card while a job is live stands for a second share of the same page link; shares of other links each get their own job.
- **Subtitles.** They're fetched at add time and copied next to the video when it finishes; a failure never touches the video's states. Their staging (`SubtitleStaging`) is one lock for the folder's state; a fetch marker with no running fetch (the app was killed) counts as failed.
- **The single-video card's own adds while it's open** (Add a link in the app). That screen adds directly and has no background step.
