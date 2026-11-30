# In-app updates

Maglev checks GitHub for a newer version, downloads the APK, checks it, and hands it to Android to install. Since 1.1.2 a daily background job does the check while Maglev is closed, next to the check the app runs when it opens. The model checks that the two never download at once, that nothing downloads on mobile data without you asking, that a copy signed with someone else's key never downloads at all, and that nothing installs without passing every check, whatever Android closes in between.

Check it:

```bash
node scripts/check-models.js specs/app-updater
```

## Goal

A copy that can't install a release says so before it downloads anything. A release-signed copy finds a new version within a day even if you never open Maglev, and downloads it only on Wi-Fi unless you tap Download.

## States

What the Updates screen shows, in the design that ships (`AppUpdater.cfg`). Android can close Maglev from every state; when it opens again it starts from the top, restoring a file already downloaded as Ready and a version already found as Available.

```mermaid
stateDiagram-v2
  state "Built by someone else" as Foreign
  state "Updates come from a store" as Managed
  state "Checking" as Checking
  state "Up to date / Couldn't check" as Settled
  state "Available" as Available
  state "Tell me (notice posted)" as Waiting
  state "Waiting for Wi-Fi" as Wifi
  state "Downloading" as Downloading
  state "Couldn't download" as DlFailed
  state "Ready" as Ready
  state "Installing" as Installing
  state "Allow installs / Confirm" as Asks
  state "Didn't install" as InFailed
  state "Skipped" as Skipped
  [*] --> Managed: a store installed Maglev
  [*] --> Foreign: signed with another key
  [*] --> Settled: Maglev opens
  Settled --> Checking: daily check, or you tap Check
  Checking --> Available: a newer version
  Available --> Waiting: mode Tell me
  Available --> Downloading: Wi-Fi, or you tap Download
  Available --> Wifi: mobile data
  Wifi --> Downloading: Wi-Fi is back
  Downloading --> Ready: file checked
  Downloading --> DlFailed: network, or the checks failed
  DlFailed --> Checking: next daily check
  Ready --> Installing: you tap Install, or auto when nothing transfers
  Installing --> Asks: Android needs you
  Asks --> Installing: you tap Install
  Installing --> InFailed: checks or Android refuse
  InFailed --> Checking: next daily check
  Available --> Skipped: you skip it
  InFailed --> Skipped: you skip it
```

The background job has no screen. It saves what it found, posts "available" (Tell me) or downloads on an unmetered network and posts "ready" with an Install button, and the app takes that over when it opens.

## Rules

| Rule | In plain words |
|---|---|
| `NeverInstallUnverified` | An install goes ahead only with a file that passes all four checks (SHA-256, package name, a higher versionCode, the installed app's signer) at that moment, on every path: the card, auto install, and the notification's Install button. |
| `ForeignNeverDownloads` | A copy signed with another key never downloads an update, so it never spends 40 to 115 MB on a file Android would refuse. |
| `ManagedNeverDownloads` | A copy installed by a store never downloads an update either. |
| `NoMeteredAutoDownload` | Maglev never starts a download on its own on mobile data or with no network. Only a tap on Download does. |
| `OneDownloadAtATime` | The app and the background job never write the update file at the same time. |
| `RestoreNeverSkipsVerify` | A file left from before Maglev closed is checked again before it is installed. |
| `EveryStateHasAnExit` | Whatever the Updates screen shows, a button, a check or a running download can move it on without restarting Maglev. Only "Built by someone else" and "Updates come from a store" stay. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `AppUpdater.cfg` | Check the installed signer against the release key before anything else, and route the background job's download through the same native call as the app's, which lets one thread write and makes a second caller for the same release join it. | All rules hold in all 9,477 reachable states. |
| `Today.cfg` | Maglev 1.1.1: no signer check before the download, no background job. | `ForeignNeverDownloads` breaks in 4 steps: a release is out, Maglev opens, it checks and finds it, and you tap Download. The checks refuse the file only after the whole download, and the next day's check offers it again. (In "Download on Wi-Fi" mode it starts without the tap.) |
| `NaiveWorker.cfg` | As shipped, but the background job downloads on its own instead of through the app's lock. | `OneDownloadAtATime` breaks in 3 steps: the job starts downloading while Maglev is closed, you open Maglev and it shows the version the job found, and you tap Download: a second download writes the same file. |
| `TrustRestore.cfg` | As shipped, but a file checked before Maglev closed is installed without checking it again. | `RestoreNeverSkipsVerify` breaks in 4 steps: the job downloads the file while Maglev is closed and it passes, you open Maglev and it restores the file as Ready, and you tap Install: it goes to Android without the checks. Had the file changed on disk, or had you installed a newer version by hand in between, nothing would catch it. |

An earlier version of the shipped design also failed `EveryStateHasAnExit`: after the install permission screen had been tried once, and after an install that failed because the file had gone bad, the card's only button did nothing until Maglev restarted. Skip now works from both, Install works from the permission card, and the daily check starts over from a failed install.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouOpenMaglev` | `utils/update/index.ts` `startUpdates`: `loadSource` (`getInstallSource`, whose `signer` comes from `ReleaseSigner.check`) dispatches `managed` or `foreign`; then `adoptBackgroundUpdate` (`takeBackgroundUpdate`), the `restore` of `pending`, `cleanupUpdates` and `restoreAvailable`. A foreign copy clears `pending` and `available` and deletes the folder. |
| `YouOrMaglevCheck`, `CheckReturns` | `checkNow` and `onActive` (the 24 h gate, now also from `downloadFailed` and `installFailed`); `runCheck` asks `fetchReleases` (`ReleaseFeed.fetch`: ETag, rate-limit wait) and picks with `pickRelease` in `check.ts`. |
| `AppRoutes` | `routeFound`: `route` with `autoDownloadAllowed` from `rules.ts`. |
| `WifiReturns` | `startWifiWatch` listens to `onNetworkChanged` and calls `pollWifi`; `syncUpdateSchedule` also asks the job for one run on the next unmetered network (`UpdateSchedule.apply`, `UNIQUE_WIFI`). |
| `YouTapDownload` | `downloadNow` (network rules, then `runDownload`). |
| `StartDownload`, `DownloadEnds` | `AppUpdater.download`: refuses `MANAGED` and `FOREIGN_BUILD` first; one `FutureTask` writes, a caller for the same SHA-256 joins it, a caller for another waits. `runDownload` returns a file that already passes at once, and `verify` deletes one that fails. |
| `AppGetsFile` | `runDownload` in `index.ts`: `downloaded` or `downloadFailed` (`UPDATE_INVALID` clears `pending` and `available`). |
| `AppRoutesReady` | `routeReady` with `safeToInstall`. |
| `YouTapInstall`, `PermissionReturned`, `InstallerAnswers` | `installNow`, `onActive`'s `permissionReturned`, the `onUpdateResult` listener; all go through `AppUpdater.install`, which runs `verify` before it opens a session. |
| `YouTapInstallOnNotice` | `UpdateInstallReceiver.startInstall` → `AppUpdater.install`. |
| `YouSkip`, `YouDismissFailure` | `skipThisVersion`, `dismissDownloadFailure`. |
| `JobRuns` | `UpdateCheckWorker` → `UpdateSchedule.runOnce`: stops for a store install, a foreign copy, checking turned off or the network rules; `ReleaseFeed.fetch`, `ReleasePicker.pick` (a copy of `pickRelease`), then a notice, a wait for Wi-Fi, or `AppUpdater.download` and a "ready" notice. |
| `NetworkChanges`, `ReleasePublished`, `FileGoesStale`, `AndroidKillsMaglev` | No Maglev code: the network, the maintainer, you installing a version by hand, and Android. They are what the code has to survive. |

## What the model leaves out

- Several releases. One newer version is enough here. Which release a check picks, across many releases, is its own model: [Release picking](#release-picking) below.
- The 24 hour gate, the job's schedule and GitHub's rate-limit wait. They decide when a check happens, not what a check may do, so every check is allowed at any moment here.
- A download that starts on Wi-Fi and carries on when the phone switches to mobile data. The rule is about starting one; Android usually keeps Wi-Fi while a transfer runs, and the app behaved the same way before 1.1.2.
- Notices. The job and the app claim each notice through `UpdateSchedule.claimNotice`, so one version posts each notice once; that doesn't change what downloads or installs.
- "Install automatically" from the background job. It never installs on its own: an install restarts Maglev, and only the app knows whether a transfer is running.

## Release picking

A second model, `ReleasePicking.tla`, checks which release a check offers when many come out over time, so that no installed copy is ever stranded. The design it checks is proposed, not built: [handbook/designs/updater-never-strand.md](../../handbook/designs/updater-never-strand.md) has the audit, the two approaches and the plan. Until that ships, `PickToday.cfg` is what the code does.

### Goal

When GitHub holds a release this phone can install, a check offers one, and never one Android would refuse. That stays true when the tag shape, the version scheme, the minimum Android version or the number of releases changes, and when a broken release is pulled.

### States

How the proposed picker decides, once per check, in the app and in the background job alike:

```mermaid
stateDiagram-v2
  state "Read feed.json" as Feed
  state "Read the release list, page by page" as List
  state "Use each release's manifest, else its tag" as Read
  state "Keep what this phone can install" as Filter
  state "Offer the highest versionCode" as Offer
  state "Nothing to offer" as None
  state "Couldn't check" as Failed
  state "Saved find: check the feed again" as Recheck
  state "Install" as Install
  [*] --> Feed: daily check, or you tap Check
  Feed --> Read: read
  Feed --> List: missing or unreachable
  List --> Read: read
  List --> Failed: unreachable
  Read --> Filter: not a draft or prerelease, not pulled, minSdk, ABI, versionCode, signer, stepping stone
  Filter --> Offer: something left
  Filter --> None: nothing left
  Offer --> Recheck: before an install from a saved find
  Recheck --> Install: still the pick
  Recheck --> None: pulled since
  Recheck --> Failed: feed unreachable, so wait
```

### Rules

| Rule | In plain words |
|---|---|
| `PickersAgree` | The app and the background job offer the same release. |
| `NeverStranded` | When GitHub holds a release this phone can install, a check offers one. |
| `NeverOfferUninstallable` | A check never offers a release Android would refuse: one that needs a newer Android, or whose versionCode isn't higher. Offering one means a full download every day that never installs. |
| `NeverDowngrade` | Nothing older than the installed version is offered. |
| `YankedNeverOffered` | A check never offers a pulled release. |
| `NeverInstallYanked` | A pulled release never installs, even from a find saved before it was pulled. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

Each run publishes up to 3 releases, each with a tag 1.1.2 can or can't read, normal or prerelease, for this phone's Android or a newer one, with a versionCode that went up or didn't; any of them can be pulled. A windowed reader sees the newest 2, which stands for the 20 that 1.1.2 reads.

| Design | What it did | Result |
|---|---|---|
| `ReleasePicking.cfg` | Proposed: every release read from the feed or the paged list, numbers from the manifest, filtered by minSdk, versionCode and pulled, a saved find checked again before install, one picker for app and job. | All rules hold in all 121,768 reachable states. |
| `PickToday.cfg` | Maglev 1.1.2: the 20 newest releases, `v1.2` or `v1.2.3` tags only, newer by tag, no minSdk check, saved finds trusted. | `NeverOfferUninstallable` breaks in 2 steps: a release comes out whose versionCode didn't go up (as 1.100 and 2.0 would share 20000), and the check offers it. Android refuses it, and the next check offers it again. |
| `PickStrictTags.cfg` | Proposed, but only tags shaped `v1.2` or `v1.2.3` are read. | `NeverStranded` breaks in 2 steps: the maintainer tags a release in a new shape (`v2.0.0.1`, `2.0`) and the check offers nothing. |
| `PickNoSdkCheck.cfg` | Proposed, but a release's minSdk isn't compared. | `NeverOfferUninstallable` breaks in 2 steps: a release that needs a newer Android comes out and an older phone is offered it. |
| `PickTagOrder.cfg` | Proposed, but newer means a higher tag, not a higher versionCode. | `NeverOfferUninstallable` breaks in 2 steps, the same way as `PickToday.cfg`. |
| `PickWindow.cfg` | Proposed, but only the newest releases are read, as `?per_page=20` does. | `NeverStranded` breaks in 4 steps: a normal release, then two prereleases, then a check. The window holds only the prereleases, so the release the phone could install is never seen. |
| `PickTrustSaved.cfg` | Proposed, but a find saved before a release was pulled installs without checking again. | `NeverInstallYanked` breaks in 4 steps: a release comes out, the check saves it, the maintainer pulls it, and you install it from the saved find. |
| `PickDrift.cfg` | The app's picker as proposed, the background job's still as in 1.1.2. | `PickersAgree` breaks in 2 steps: a release with a new tag shape comes out, and the app offers it while the job doesn't. |
| `PickLatestOnly.cfg` | Maglev 0.23 to 1.0: only GitHub's latest release is read. | `NeverStranded` breaks in 2 steps: a release comes out without the latest mark (every patch release), and the check offers nothing. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished` | No Maglev code: the maintainer tags, and `.github/workflows/release-apk.yml` publishes (with the manifest and the feed, once built). |
| `ReleasePulled` | No Maglev code yet: today, marking the release a prerelease by hand; proposed, the "pull a release" workflow run. |
| `MaglevChecks` | Today: `checkForUpdate` and `pickRelease` in `utils/update/check.ts` (app), `UpdateSchedule.runOnce` and `ReleasePicker.pick` (job). Proposed: one native picker both call. |
| `YouInstall` | `installNow` and `restoreAvailable` in `utils/update/index.ts`, `UpdateInstallReceiver`; all reach `AppUpdater.install`, where Android has the last word. |

### What the model leaves out

- The tag parser, numeric compare and asset choice themselves. They are pure functions; the model only says whether a reader can read a release at all.
- Stepping stones, signer lists, new ABIs and the 150 MB cap. Each is one more filter of the same shape as minSdk, so it adds states but no new order of events.
- The feed being briefly missing while it is replaced, rate limits and outages. They decide whether a check runs, not what it may pick; the proposed picker waits instead of installing blind.
- More than 3 releases. Every counterexample above needs at most 3.

### On a phone

When the proposed picker is built, on an Android 16 phone with a release build installed:

1. Publish a test release in a fork whose manifest says `minSdk` 37. The check offers the previous release, or says up to date; it never downloads the new one.
2. Publish a normal release, then 20 prereleases. The check still offers the normal one.
3. Let the check find a release, mark it pulled, open Maglev with "Install automatically" on. It doesn't install; the card goes back to up to date.
4. Rename the fork. The check still works.
