# Video links: the Quick card, the playlist queue and Add multiple links

You share a video link (YouTube, Facebook, Twitch clips and so on) and a card opens at once over the app you shared from: a big picture, the title, **Download** and **More options**. Download works before the video is read. The card closes, and Maglev reads and adds the video in the background. A playlist link always opens **Choose videos**, and the picked videos are added one by one by a queue that survives Android closing Maglev. **Add multiple links** uses the same queue for a list of links of any kind (video pages, file links, magnets), with Undo for a few seconds after Add.

Every read is a yt-dlp process. The things that can go wrong are about those processes and about work that outlives the card: a read nobody waits for keeps running, a second share starts a second read, a slow site never gets read, a Download tap disappears when Android closes Maglev, a card left open adds from expired file links, a playlist is added without asking, a Stop doesn't stop, a full disk takes 24 paused downloads, a restart adds a video twice, a rate limit on one site stops links on another, or Undo removes a download you already had. The two models check each of these.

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
  state "Add a link: reading" as AddRead
  [*] --> AddRead: you tap Get info on Add a link
  AddRead --> Options: the read finds a post with photos (the screen is replaced; the read is cached, so Options doesn't read again)
  AddRead --> [*]: you leave first (the finished read opens nothing)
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
  Done --> Waiting: Try these with my account (that site's entries run again)
  Adding --> Adding: Android closes Maglev; on restart, look in Transfers first
  ReadingE --> Waiting: the site stops itself (its other entries: "stopped by the site"; other sites carry on)
  Waiting --> WaitWifi: Wi-Fi only, no Wi-Fi
  WaitWifi --> Waiting: Wi-Fi is back
  Waiting --> Undoing: Undo ("undoing" written before any remove)
  Done --> Undoing: Undo, within a few seconds of Add
  Undoing --> Undone: every download this batch added is removed (also across a restart)
```

The queue's states for a batch are the same, plus "Waiting for Wi-Fi", "undoing" and "undone". Entries that aren't videos go first, then the videos. Before an entry is marked "adding" it is looked up in Transfers: found, it is "already in Transfers" and this batch never adds or removes it.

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
| `NoAddAfterUndo` | After Undo, nothing more is added. |
| `StorageFullStopsQueue` | A full disk costs at most the one entry already past its checks (it waits in Transfers as "Storage full"). Then the queue stops, adds nothing more, and says "not added: storage full" for the rest. |
| `ProcessDeathMidAdd` | Android closing Maglev between "adding" and the engine's answer never adds an entry twice: not a video, a file link or a torrent. |
| `AllPickedAccountedFor` | When the queue ends, every picked entry has a result. |
| `ListStoppedNeverAdded` | An entry its site stopped before its turn was never added. |
| `OtherSitesUnaffected` | A rate limit or sign-in problem on one site stops only that site's entries. An entry on another site, or one that isn't a video, is never stopped by it. |
| `UndoRemovesOnlyOwn` | Undo never removes a download this batch didn't add: not one that was in Transfers before, not one added from elsewhere while the batch waited, also after Android closed Maglev at "adding". |
| `AddedIsInTransfers` | An entry that says "added" is in Transfers (outside an undo, which removes it before writing "removed"). The photos of one Instagram post are entries of one queue, so a photo is never counted as saved because another photo of the same post was. |
| `QueueFinishes` (liveness) | A running queue always ends (done, stopped, full or undone) or waits for Wi-Fi. Each entry's read has a time limit, so one stuck site can't hold it. |
| `UndoCompletes` (liveness) | An undo always finishes: the batch ends undone with nothing it added left in Transfers, even when Android closes Maglev between removes. |
| `HeldMeansNothingRuns` | A queue a restore started held (`paused` in the saved queue) adds every download paused: nothing it added runs until Start all. |
| `StartedWereAdded` | Only downloads the queue added (and has not removed) are ever started by it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

The liveness rules are checked with `FairSpec`: Maglev's own steps (a process starting, a kill landing, a site that answers, a timer, the job and the queue moving on, Undo's removes, the network callback while Wi-Fi is on, the service restarting) happen once they can. Your taps, Wi-Fi coming back, other adds and Android closing Maglev get no such promise.

The queue model checks a batch of three links: a video on site A, a video on site B and a torrent. The same rules also hold, checked by hand, with a file link in place of the site B video (183,122 states) and with two videos on site A and one on site B (856,530 states).

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `QuickCard.cfg` | The shipped card. | All rules hold in 3,835,504 states (two shares, three reads plus the job's). |
| `QuickCardLive.cfg` | The shipped card, liveness. | Holds in 69,694 states (one share). |
| `ShareDirect.cfg` | The shipped design with Download right away on: a share with no card writes its job under the lock that checks for a live job of the same link; Undo keeps an in-memory record of an add already done. One card read, so TLC stays quick (three reads already fill its time budget for the card alone). | All rules hold in 619,118 states (two shares). |
| `ShareDirectLive.cfg` | The same, liveness. | Holds in 7,393 states (one share). |
| `AddLinkHandoff.cfg` | The shipped design with the Add a link hand-off on: the screen's own read, a post with photos handed to Download options on the cached answer, and leaving before the answer. Two reads and one share. | All rules hold in 84,719 states (one share, two reads). |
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
| `PlaylistQueue.cfg` | The shipped queue (a video on site A, a video on site B, a torrent). | All rules hold in 505,392 states (the queue held or not). |
| `PlaylistQueueLive.cfg` | The shipped queue, liveness. | Both hold in 505,392 states. |
| `MemoryQueue.cfg` | The loop inside a screen. | `AllPickedAccountedFor` breaks in 3 steps: you start the queue and Android closes Maglev. |
| `QueueAfterStop.cfg` | Stop marks what's waiting but lets the current entry finish. | `StopMeansNoMoreAdds` breaks in 7 steps: an entry is added after Stop. The same entry also breaks `AllPickedAccountedFor`; the .cfg leaves that out to show the add itself. |
| `TrustsRefusal.cfg` | The queue waits for `addDownload` to refuse on a full disk (the first draft). The engine never refuses: it adds the download paused with `storage_full`. | `StorageFullStopsQueue` breaks in 13 steps: two entries are added onto a full disk. |
| `ResumeBlind.cfg` | After a restart, an entry left at "adding" is added again straight away. Safe for a torrent (the core refuses a hash it holds), not for a video or a file link. A lookup that compares the raw page link, while the engine saved it with a secret-looking query cut off, misses the same way. | `ProcessDeathMidAdd` breaks in 13 steps: the add reached the engine just before Android closed Maglev. |
| `SharedPageLink.cfg` | The photos of one Instagram post are queue entries that all carry the post's own link. The shipped queue gives each one the post link with its place in it (`?img_index=N`). | `AddedIsInTransfers` breaks in 17 steps: a photo is left at "adding" when Android closes Maglev, and after the restart the look finds another photo of the post and calls it added. |
| `IgnoresHold.cfg` | A restored queue adds its downloads without the pause. | `HeldMeansNothingRuns` breaks in 6 steps: every restored video starts at once. |
| `NoItemLimit.cfg` | An entry's read has no time limit. | `QueueFinishes` breaks: a site that never answers holds the queue for ever. |
| `WholeListStops.cfg` | The playlist rule kept for a batch: a rate limit or sign-in problem on one site stops every entry left and ends the queue. | `OtherSitesUnaffected` breaks in 6 steps: site A rate-limits and the site B video is stopped with it. |
| `UndoInMemory.cfg` | Undo writes only Stop adding and keeps the list of what to remove in the screen. | `UndoCompletes` breaks: Android closes Maglev while undoing, the batch is left stopped, and the downloads it added stay. |

## Actions and the code they stand for

Each action is one function in the code, under one lock at most. Where the code does two things in a row with another thread able to step in between, the model has two actions. `KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

The queue is written (`KT/videosites/PlaylistQueue.kt`; its lock is `VideoWork.lock`). Every step that ends entries (Stop, Undo, storage full, a site stopping itself) looks an entry at "adding" up in Transfers under the lock first: the add runs under the same lock, so none is in flight, and found means it went in (`added`), not found means it gets the ending.

| Action | Code |
|---|---|
| `YouOpenPicker`, `YouToggle` | Choose videos (Select all, Clear and Pick a range are several toggles). |
| `YouTapAdd` | `PlaylistQueue.start` (bridge `linkQueueStart` for a batch): the queue saved, synced, under the lock, before the screen closes. |
| `YouRetryWithAccount(s)` | `PlaylistQueue.retryWithAccount` (bridge `videoQueueRetryWithAccount`), for one site: under the lock, on a done queue, that site's entries that ended on `SITE_NEEDS_LOGIN` or `SIGN_IN_MISSING` and the ones it stopped go back to waiting, its entry in `stoppedSites` is cleared, and the queue runs again. Not offered when the site stopped itself for another reason (a rate limit, private browsing, the cookies file, a browser that can't share its sign-in). The account's grant is modelled in [`specs/video-sites-cookies/QueueAccount.tla`](../video-sites-cookies/QueueAccount.tla). |
| `YouStartAll` | `PlaylistQueue.startAll` (bridge `videoQueueStartAll`): under the lock the saved queue loses `paused` and the ids of the entries already `added` are taken; they are resumed after the lock is released. The add step reads `paused` from the queue it just loaded under the same lock, so an entry is either added paused and listed, or added after and running. Android closing Maglev between the flag and the resumes leaves some paused in Transfers, each resumable by hand. |
| `YouStop` | `PlaylistQueue.stop` (bridge `videoQueueStop`): under the lock, every entry left `stopped`; then `VideoSites.cancel` on the read. |
| `YouUndo` | `linkQueueUndo`: under the lock, `state = undoing` written synced before any remove, every entry left `stopped`; then `VideoSites.cancel` on the read. Idempotent: on `undoing` or `undone` it does nothing. |
| `UndoRemove`, `UndoMarkRemoved`, `UndoEnds` | The removes, one per entry at `added` that isn't `preexisting`: `EngineHost` remove (a torrent with only the data this batch fetched, a download with its partial file; a missing id is fine), then `removed` written through an update that works outside `running`; with none left, `state = undone`. `VideoWork.busy` and `nextRunning` count `undoing` as live, so after a restart the runner finishes them. |
| `YouDismiss` | `videoWorkDismiss`, refused (`INVALID_STATE`) while `undoing`. |
| `KillLands` | The read throws CANCELLED; `runEntry` returns. |
| `QueueChecksPause` | `loop`: `diskFull()` (a download paused with `storage_full`), then `storageFull` under the lock. |
| `NextEntry` | `runEntry`: the next waiting entry, every entry that isn't a video before the videos. A video is read, a file link probed, a torrent goes straight to the check. |
| `QueueWaitsNetwork`, `NetworkKick` | Wi-Fi only and no Wi-Fi: `state = waitingNetwork` under the lock (not busy, so the service may stop); the network callback the transfer rules use sets it back to running and kicks the runner. |
| `ResumeAdding` | `runEntry`: an entry at `adding` is settled first. A video page is looked up in `nativeListTorrents` by its page link (compared as the engine saves it), a file link by its `origin` mark (`<queue>:<entry>`); then `update(added)` or the entry runs again. A torrent is added again: `DUPLICATE` from the core means added. Anything that was in Transfers before was caught before `adding`, so a match is this queue's own. |
| `EntryReadAnswers`, `EntryTimeLimit` | `VideoSites.resolve` returning or throwing (the 90 s timer cancels it), then `update(failed / timeout)` under the lock. |
| `ListStopsItself(why)` | `VideoSites.resolve` throwing a code every later entry on that site would get too (`SITE_RATE_LIMITED`, `SIGN_IN_PRIVATE`, `SIGN_IN_MISSING`, `SIGN_IN_FILE_UNREADABLE`, `SIGN_IN_BROWSER_UNSUPPORTED`), then `PlaylistQueue.stopItself` under the lock while the queue runs: the entry's failure, `listStopped` for every entry left on the same site (`VideoHosts.siteOf(entry.url)`, since a rate limit names no site), the code saved in `stoppedSites`, and the runner carries on. A playlist is one site, so it ends there. `why` is `account` for `SIGN_IN_MISSING`, else `other`. |
| `SpaceCheck` | `QuickShareAdd.lowSpace(estBytes)` when the size is known, then `storageFull` under the lock. |
| `MarkAdding` | Under the lock: the entry looked up in Transfers (a torrent by its info hash, a file by its full link, a video by its page link); found, `duplicate` with `preexisting: true`; else `update(adding)`. |
| `EngineAdds` | Under the lock: the queue still runs, `EngineHost.addDownload` with `origin` (or `addTorrent`), the result saved. |
| `RunnerSeesStop` | Any `update` that finds the queue no longer running returns false, and `runEntry` returns. |
| `QueueEnds` | `loop`: no entry left, `state = done` under the lock. |
| `DiskFills` | Not Maglev: the disk fills, and a download that was running may pause with `storage_full`. |
| `WifiFlips` | Not Maglev: Wi-Fi goes or comes back. |
| `SomeoneElseAdds` | Not this queue: the same link added with Add a link or a share, before the review list or while its entry waits or is read. |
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
| `YouGetInfo`, `AddLinkAnswers`, `YouLeaveAddLink` | The Add a link screen's own read (`app/add-download.tsx`, `videoSitesOptions`; `AddLinkHandoff.cfg`). `YouGetInfo` is the read starting: a read of its own, with its own id, owned by the screen. `AddLinkAnswers` is the answer landing while the screen is open (`addRead` is not 0, the model's form of `!leftRef.current`): a post with photos is replaced by Download options through `router.replace` with `from=add-link`, `account=on` and `private=1`, and Options opens on the answer that read cached (`handoff` is fresh), so it starts no read of its own (`OneReadPerCard`), and a hand-off that is 10 minutes old is read again as everywhere else (`NoStaleHandoff`). Any other answer stays on Add a link. `YouLeaveAddLink` is the screen's cancel (`videoSitesCancel` on its read id): the read is killed, and an answer that lands after it opens nothing because `leftRef` is set (`ReadsDieOrBelong`). Android closing Maglev kills the screen and its read with the rest. A post with photos is a video-kind answer in the model, since only the kind of answer decides where the screen goes. |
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

- **The Undo window.** Undo is offered for about 8 s after Add; the model lets you tap it at any time before the batch is dismissed.
- **Another add of the same link at the worst moment.** The model lets the same link be added from elsewhere until its entry is marked "adding". In the second between that mark and the engine's answer, or between an undo's remove and its "removed" on disk, an add from elsewhere followed by Android closing Maglev could be taken for the batch's own. File links and videos avoid it when the look-up uses the `origin` mark; a torrent by hash cannot tell.
- **Seconds.** 8 s, 20 s (an unlisted page), 60 s, 3 minutes, 90 s and 10 minutes are events, not clocks: "Still reading" at 8 s, "This site is taking too long" at 60 s, the hard limit at 3 minutes, 90 s per queue entry, and a read result goes stale after 10 minutes.
- **The format pick.** Which quality, sound language and sound tier a video gets is a pure function (`VideoSiteInfo`), checked against format lists, not here.
- **yt-dlp's own redirects and embeds.** The host is checked against private addresses before a read. `probe_url` gives no final URL for a page or a 403, so the quiet read reads the shared link, and redirects yt-dlp follows aren't guarded. A known gap.
- **What the engine does, as `dev` has it.** `addDownload` on a full disk answers Ok and the download waits paused with `storage_full` (so the queue and the job check before they add). A page link with a secret-looking query is saved without that query, so a lookup by page link compares the link the same way. The core refuses a second torrent with a hash it holds. The one engine change assumed: `addDownload` saves an `origin` string with the download and lists it, so a file link is found by its batch mark.
- **The read lock** (`YtDlpInstall.reading`) and the yt-dlp updater waiting on it. A kill that lands releases the lock, which `KilledReadsDie` covers.
- **The read slot limit.** A job at `waiting` starts its read only while fewer reads than Active downloads run. It is an in-memory gate on when a read starts and changes nothing on disk.
- **Several jobs at once.** The model follows one job at a time: a new Download waits in the model until the last job ended. Jobs share nothing but the engine, and the app never makes you wait. So a share with no card while a job is live stands for a second share of the same page link; shares of other links each get their own job.
- **Subtitles.** They're fetched at add time and copied next to the video when it finishes; a failure never touches the video's states. Their staging (`SubtitleStaging`) is one lock for the folder's state; a fetch marker with no running fetch (the app was killed) counts as failed.
- **The single-video card's own adds while it's open** (Add a link in the app). That screen adds directly and has no background step. Its read and its one hand-off, a post with photos opened on Download options, are modelled by `AddLinkHandoff.cfg` (the actions table); the rest of the screen is not.
