# Video links: the Quick card and the playlist queue (1.3)

You share a video link (YouTube, Facebook, Twitch clips and so on) and a card opens at once over the app you shared from: a big picture, the title, **Download** and **More options**. Download works before the video is read. The card closes, and Maglev reads and adds the video in the background. A playlist link always opens **Choose videos**, and the picked videos are added one by one by a queue that survives Android closing Maglev.

Every read is a yt-dlp process. The things that can go wrong are about those processes and about work that outlives the card: a read nobody waits for keeps running, a second share starts a second read, a slow site never gets read, a Download tap disappears when Android closes Maglev, a playlist is added without asking, a Stop doesn't stop, a full disk fails 24 videos one by one, or a restart adds a video twice. The two models check each of these.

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
  Reading --> Slow: 60 s pass
  Slow --> Video: the late answer lands
  Slow --> Error: 3 minutes pass (the read is killed)
  Slow --> Reading: you tap Try again (the old read is killed)
  Reading --> Job: you tap Download (the job takes the read over)
  Video --> Job: you tap Download
  Job --> [*]: added, or a notification with the reason and an action
  Reading --> Options: More options (the read goes with it)
  Video --> Options: More options (re-read only if 10 min old)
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
  ReadingE --> Adding: found
  ReadingE --> Waiting: read failed, or 90 s passed (the entry's result is saved)
  Adding --> Waiting: added, or already in Maglev
  Adding --> Full: storage full (every entry left: "not added: storage full")
  Waiting --> Stopped: you tap Stop adding (the read is killed)
  Waiting --> Done: every picked entry has a result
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
| `NoReadOnBusy` | A link the server called busy (429, 503) is never read. A page or a 403 is. |
| `PlaylistAlwaysPicked` | A playlist is never added without Choose videos. |
| `NoDownloadWithoutQuality` | With "Ask each time", nothing is downloaded before you pick a quality. |
| `BackgroundEndsVisible` | A Download tap is never dropped: it ends on an added download or a notification. |
| `OneReadPerCard` | Download options never reads a link again while a fresh read of it exists. |
| `NoStaleHandoff` | No download starts from a read result 10 minutes old or older. |
| `NoBrowserLoop` | The stream-only error's way out (Maglev's browser, then the found stream) never leads back to the same error. |
| `ErrorMapping` | Every answer maps to one card, an unknown code to "Couldn't read this video", and a read never closes the card by itself. |
| `ErrorHasWayOut` | Every error card offers something besides Close. |
| `SlowSiteStillShown` (liveness) | A slow site's answer reaches the card after 60 s, unless you leave. |
| `DownloadTapEnds` (liveness) | A Download tap ends: added, or a notification says why not, even after Android closed Maglev. |
| `KilledReadsDie` (liveness) | Every read Maglev kills does die. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Queue (`PlaylistQueue.tla`):

| Rule | In plain words |
|---|---|
| `OnlyPickedAdded` | No entry you didn't tick is ever added. |
| `StopMeansNoMoreAdds` | After Stop adding, nothing more is added, not even the entry that was being read. |
| `StorageFullStopsQueue` | Once the disk is full, the queue reads and adds nothing more and says "not added: storage full" for the rest. |
| `ProcessDeathMidAdd` | Android closing Maglev between "adding" and the engine's answer never adds an entry twice. |
| `AllPickedAccountedFor` | When the queue ends, every picked entry has a result. |
| `QueueFinishes` (liveness) | A running queue always ends: done, stopped or full. Each entry's read has a 90 s limit, so one stuck site can't hold it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

The liveness rules are checked with `FairSpec`: Maglev's own steps (a process starting, a kill landing, a site that answers, a timer, the job and the queue moving on, the service restarting) happen once they can. Your taps and Android closing Maglev get no such promise.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `QuickCard.cfg` | The shipped card. | All rules hold in 1,438,774 states (two shares, three reads plus the job's). |
| `QuickCardLive.cfg` | The shipped card, liveness. | Holds in 41,764 states (one share). |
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
| `StaleHandoff.cfg` | Download options uses a read however old. | `NoStaleHandoff` breaks in 6 steps: 10 minutes pass and you tap Download. |
| `StreamToPageRead.cfg` | Today's `pickFile`: a found stream on a video-site page goes back to a read of the page. | `NoBrowserLoop` breaks in 7 steps: stream-only error, browser, play, tap the stream, the same error. |
| `UnknownCloses.cfg` | An unknown error code closes the card. | `ErrorMapping` breaks in 3 steps. |
| `PlaylistQueue.cfg` | The shipped queue. | All rules hold in 1,350 states (three entries, one unavailable). |
| `PlaylistQueueLive.cfg` | The shipped queue, liveness. | Holds in 1,350 states. |
| `MemoryQueue.cfg` | #367's loop inside a screen. | `AllPickedAccountedFor` breaks in 3 steps: you start the queue and Android closes Maglev. |
| `QueueAfterStop.cfg` | Stop marks what's waiting but lets the current entry finish. | `StopMeansNoMoreAdds` breaks in 6 steps: an entry is added after Stop. The same read also breaks `AllPickedAccountedFor` and `StorageFullStopsQueue`; the .cfg leaves those out to show the add itself. |
| `FullKeepsGoing.cfg` | A full disk fails one entry at a time. | `StorageFullStopsQueue` breaks in 3 steps. |
| `ResumeBlind.cfg` | After a restart, an entry left at "adding" is added again. | `ProcessDeathMidAdd` breaks in 8 steps: the add reached the engine just before Android closed Maglev. |
| `NoItemLimit.cfg` | An entry's read has no time limit. | `QueueFinishes` breaks: a site that never answers holds the queue for ever. |

## Actions and the code they stand for

The code is still to be written; these are the places it goes. `KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

| Action | Code |
|---|---|
| `YouShare` | `KT/share/QuickShareActivity.onCreate` and `onNewIntent` (`launchMode="singleTop"` from `plugins/withShareIntents.js`), with a `CurrentCard` holder that finishes the older card and kills its read. The host and path list comes from `constants/videoHosts.json`. |
| `YouClose`, `YouTryAgain` | `QuickShareActivity` `finish()` / `onDestroy` and the Try again action: both call the read's kill. |
| `ProcessStarts`, `KillerTries` | `KT/videosites/VideoSites.resolve`: `YoutubeDL.execute(request, processId, null)`; the kill calls `YoutubeDL.destroyProcessById(processId)` and repeats every 200 ms until `execute` returns. |
| `ReadAnswers` | `execute` returning, or throwing `YoutubeDL.CanceledException` after a kill (no card for that). The built info comes from `KT/videosites/VideoSiteInfo.kt`. |
| `SixtySecondsPass`, `HardLimit` | Timers on the card, started after `ensureInit` finishes. |
| `ServerAnswers` | `QuickShareAdd.askServer` (`EngineHost.probeUrl`): page and 403 read the probe's final URL; busy shows the busy card. |
| `YouPickQuality`, `YouTapDownload` | The card's chips and Download. Download writes the job to `VideoJobs` (fsync) before the card closes. |
| `JobStartsRead`, `JobHardLimit`, `JobAdds` | `VideoJobs`, run by the foreground service; endings post on the "Problems" channel and keep a line on Transfers. |
| `YouTapMoreOptions`, `OptionsReadsAgain`, `YouDownloadFromOptions`, `YouLeaveOptions` | The read cache keyed by link (10-minute freshness) and the Download options screen. |
| `YouChooseVideos` | The playlist card's Choose videos. |
| `YouOpenBrowser`, `YouTapFoundStream` | The error's Open in Maglev's browser; `app/browser.tsx` `pickFile` and `utils/browser/mediaHit.ts` send `item.stream` to `StreamSheet`. |
| `TenMinutesPass` | No code: time passes. |
| Queue: `YouOpenPicker`, `YouToggle`, `YouTapDownload`, `YouStop` | Choose videos (Select all, Clear, Pick a range are several toggles) and Stop adding. |
| Queue: `NextEntry`, `EntryReadAnswers`, `EntryTimeLimit`, `EngineAdds`, `QueueEnds`, `ResumeAdding` | `PlaylistQueue` in Kotlin under the foreground service; each result written to disk before the next step. |
| Queue: `DiskFills` | The engine's `storage_full` pause, which the queue listens for. |
| `AndroidKillsMaglev`, `MaglevRestarts` | Android does these. The restart is `RestartPolicy` starting the service, which resumes jobs and queues from disk. |
| `Done` | No code. Nothing more happens. |

## What the model leaves out

- **Seconds.** 8 s, 60 s, 3 minutes, 90 s and 10 minutes are events, not clocks: "Still reading" at 8 s, "This site is taking too long" at 60 s, the hard limit at 3 minutes, 90 s per queue entry, and a read result goes stale after 10 minutes.
- **The format pick.** Which quality, sound language and sound tier a video gets is a pure function (`VideoSiteInfo`), checked against format lists, not here.
- **yt-dlp's own redirects and embeds.** The host is checked against private addresses before a read, and a read after a server check uses the probe's final URL. Redirects that yt-dlp follows inside the page aren't guarded. A known gap.
- **The read lock** (`YtDlpInstall.reading`) and the yt-dlp updater waiting on it. A kill that lands releases the lock, which `KilledReadsDie` covers.
- **Several jobs at once.** One job is enough: jobs don't share state except the engine.
- **Subtitles.** They're fetched at add time and copied next to the video when it finishes; a failure never touches the video's states.
- **The single-video card's own adds while it's open** (Add a link in the app). That screen adds directly and has no background step.
