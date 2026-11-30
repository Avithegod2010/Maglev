# In-app updates

Maglev checks GitHub for a newer version, downloads the APK, checks it, and hands it to Android to install. Since 1.1.2 a daily background job does the check while Maglev is closed, next to the check the app runs when it opens. The model checks that the two never download at once, that nothing downloads on mobile data without you asking, that a copy signed with someone else's key never downloads at all, and that nothing installs without passing every check, whatever Android closes in between.

This folder holds four models:

| Model | What it checks | Status |
|---|---|---|
| `AppUpdater.tla` | One newer version and its screens, as Maglev 1.1.2 ships it. | what the code does |
| `ReleasePicking.tla` | Which release a check offers when many come out over time, for every updater generation. | proposed |
| `UpdateTrust.tla` | Which data the updater believes when someone tampers with or replays what GitHub serves, and signer rotation. | proposed |
| `UpdateLifecycle.tla` | One release from the check to the install and after: free space, resume, verify, every PackageInstaller outcome, pulls reaching saved finds, both liveness rules. | proposed |

The proposed design is [handbook/designs/updater-never-strand.md](../../handbook/designs/updater-never-strand.md). Until it ships, `AppUpdater.cfg` and the `PickToday*.cfg` rows are what the code does.

Check them all:

```bash
node scripts/check-models.js specs/app-updater
```

36 of 36 give their expected result, in about 30 seconds. The full table is under [All results](#all-results).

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

- Several releases. One newer version is enough here. Which release a check picks, across many releases, is its own model: [Release picking](#release-picking) below. The proposed journey for one release is [Update lifecycle](#update-lifecycle).
- The 24 hour gate, the job's schedule and GitHub's rate-limit wait. They decide when a check happens, not what a check may do, so every check is allowed at any moment here.
- A download that starts on Wi-Fi and carries on when the phone switches to mobile data. The rule is about starting one; Android usually keeps Wi-Fi while a transfer runs, and the app behaved the same way before 1.1.2.
- Notices. The job and the app claim each notice through `UpdateSchedule.claimNotice`, so one version posts each notice once; that doesn't change what downloads or installs.
- "Install automatically" from the background job. It never installs on its own: an install restarts Maglev, and only the app knows whether a transfer is running.

## Release picking

`ReleasePicking.tla` checks which release a check offers when many come out over time, so that no installed copy is ever stranded.

### Goal

When GitHub holds a release this phone can install, a check offers it or a newer one, and never one the metadata says Android would refuse, or one that already failed for good here. That stays true when the tag shape, the version scheme, the minimum Android version, the APK size or the number of releases changes, when a broken release is pulled, and when the feed is gone.

### States

How the proposed picker decides, once per check, in the app and in the background job alike:

```mermaid
stateDiagram-v2
  state "Read the signed feed" as Feed
  state "Read the release list, page by page, with each release's signed manifest" as List
  state "Last resort: tags and GitHub digests" as Tags
  state "Keep what this phone can install" as Filter
  state "Offer the highest versionCode" as Offer
  state "Nothing to offer" as None
  state "Couldn't check: keep what was saved" as Failed
  state "Saved find: check again" as Recheck
  state "Install" as Install
  [*] --> Feed: daily check, or you tap Check
  Feed --> Filter: verified, serial not lower
  Feed --> List: missing, unreachable or refused
  List --> Filter: read
  List --> Tags: no signed manifest reachable
  Tags --> Filter: read
  List --> Failed: unreachable
  Filter --> Offer: something left
  Filter --> None: nothing left
  Offer --> Recheck: before an install
  Recheck --> Install: still the pick
  Recheck --> None: pulled since
  Recheck --> Failed: can't check, so wait
```

"Keep what this phone can install" means: not a draft or prerelease, not pulled, minSdk at most this phone's, an asset for one of its ABIs, a higher versionCode, not marked "can't install here", stepping stone reached.

### Rules

| Rule | In plain words |
|---|---|
| `PickersAgree` | The app and the background job offer the same release. |
| `NeverStranded` | When GitHub holds a release this phone can install, a check offers it or a newer one. |
| `NeverOfferUninstallable` | A check never offers a release the metadata already says Android would refuse: one that needs a newer Android, or whose versionCode isn't higher. |
| `NoDailyLoop` | A release that failed for good on this phone is not offered, so not downloaded, again. |
| `NeverDowngrade` | Nothing older than the installed version is offered. |
| `YankedNeverOffered` | A check never offers a pulled release. |
| `NeverInstallYanked` | A pulled release never installs, even from a find saved before it was pulled. |
| `EventuallyOffered` | Liveness: whenever an installable release is out, the network is up and some source answers, a check eventually offers it. Only the daily background check is assumed to keep running. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

Each run publishes up to 3 releases. A release is normal or has up to one or two traits: a prerelease; a tag 1.1.2 can't read; needs a newer Android; a versionCode that didn't go up; over 150 MB; refused on this phone for a reason no metadata shows. Any of them can be pulled. A windowed reader sees the newest 2, which stands for the 20 that 1.1.2 reads. `GUARD` turns on the release workflow checks of phase 0.

| Design | What it did | Result |
|---|---|---|
| `ReleasePicking.cfg` | Proposed: every release from the signed feed or the paged list, numbers from the manifest, filtered by minSdk, versionCode, pulled and "can't install here", rechecked before install, one picker. Up to two traits per release. | All rules hold in all 611,387 reachable states. |
| `PickLive.cfg` | Proposed, with the network going up and down and the feed or the API going away for good. | `EventuallyOffered` holds in all 3,056 states. |
| `PickFeedOnly.cfg` | Proposed, but nothing falls back to the API list. | `EventuallyOffered` breaks: the feed goes away, a release comes out, and every daily check fails from then on while the API list had it all along. |
| `PickToday.cfg` | Maglev 1.1.2. | `NeverStranded` breaks in 2 steps: a release comes out with a tag shape 1.1.2 doesn't read, and the check offers nothing. (It also offers releases needing a newer Android and releases whose versionCode didn't go up.) |
| `PickTodayBig.cfg` | Maglev 1.1.2, releases only over 150 MB. Only `NoDailyLoop` listed. | `NoDailyLoop` breaks in 4 steps: a 160 MB release comes out, the check offers it, the download refuses it, and the next check offers it again. Every day, for good. |
| `PickTodayGuarded.cfg` | Maglev 1.1.2 with every phase 0 release check on and no minSdk raise. | `NeverInstallYanked` breaks in 5 steps: a release comes out, the check saves it, a newer one comes out, the first is pulled, and you install the saved find. The guards keep 1.1.2 reachable; only the new updater fixes saved finds. |
| `PickTodayMinSdk.cfg` | Maglev 1.1.2 with every release check on, when minSdk is raised. | `NeverOfferUninstallable` breaks in 2 steps: the raised release comes out and an older phone is offered it. This is why a minSdk raise must use a tag old updaters can't read. |
| `PickLatestOnly.cfg` | Maglev 0.23 to 1.0: only GitHub's latest release is read. | `NeverStranded` breaks in 2 steps: a release comes out without the latest mark (every patch release), and the check offers nothing. |
| `PickStrictTags.cfg` | Proposed, but only tags shaped `v1.2` or `v1.2.3` are read. | `NeverStranded` breaks in 2 steps: a release in a new tag shape, and the check offers nothing. |
| `PickNoSdkCheck.cfg` | Proposed, but a release's minSdk isn't compared. | `NeverOfferUninstallable` breaks in 2 steps. |
| `PickTagOrder.cfg` | Proposed, but newer means a higher tag. | `NeverOfferUninstallable` breaks in 2 steps: a release whose versionCode didn't go up is offered. |
| `PickWindow.cfg` | Proposed, but only the newest releases are read, as `?per_page=20` does. | `NeverStranded` breaks in 4 steps: a normal release, two prereleases, a check: the window holds only the prereleases. |
| `PickTrustSaved.cfg` | Proposed, but a saved find installs without a recheck. | `NeverInstallYanked` breaks in 4 steps: a release, a check, the release is pulled, you install the saved find. |
| `PickDrift.cfg` | The app's picker proposed, the job's as in 1.1.2. | `PickersAgree` breaks in 2 steps: a release in a new tag shape; the app offers it, the job doesn't. |
| `PickCap150.cfg` | Proposed, but the download keeps 1.1.2's 150 MB cap. | `NeverStranded` breaks in 4 steps: a 160 MB release is offered, refused by the download, remembered as "can't install here", and the next check offers nothing though Android would install it. |
| `PickNoMemory.cfg` | Proposed, but a release Android refused here is offered again. | `NoDailyLoop` breaks in 4 steps: the release comes out, is offered, Android refuses it, and the next check offers it again. |
| `PickRememberTransient.cfg` | Proposed, but a cancelled install is remembered as "can't install here". | `NeverStranded` breaks in 4 steps: you cancel Android's confirm screen once, and the release is never offered again. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished` | No Maglev code: the maintainer tags, and `.github/workflows/release-apk.yml` publishes (proposed: with the signed manifest and feed, and the phase 0 checks as `GUARD`). |
| `ReleasePulled` | Today: marking the release a prerelease by hand. Proposed: the "pull a release" workflow run. |
| `MaglevChecks` | Today: `checkForUpdate` and `pickRelease` in `utils/update/check.ts` (app), `UpdateSchedule.runOnce` and `ReleasePicker.pick` (job). Proposed: one native picker both call. |
| `YouInstall` | `installNow` and `restoreAvailable` in `utils/update/index.ts`, `UpdateInstallReceiver`; all reach `AppUpdater.install`, where Android has the last word. |
| `NetworkChanges`, `SourcesChange` | No Maglev code: the phone's network, a deleted feed, a blocked host. |

### What the model leaves out

- The parsers, compare and asset choice. They are pure functions; the model only says whether a reader can read a release at all.
- Stepping stones, new ABIs and signer lists. Each is one more filter of the same shape as minSdk.
- Tampered data: `UpdateTrust.tla` covers it. Here every source tells the truth.
- More than 3 releases. Every counterexample above needs at most 3.

## Update trust

`UpdateTrust.tla` drops the assumption that GitHub tells the truth. Someone who can change what GitHub serves (a leaked token with write access to releases, a mirror, a stale cache) but holds none of our keys may replay an older signed feed, serve an unsigned one saying anything, or serve other bytes at the APK's address: another of our own releases, or an APK signed with their key. The maintainer may also rotate the APK signing key.

### Goal

Nothing the attacker serves makes a phone install bytes we didn't release as the offered version, a release it knows was pulled, an older version, or a foreign APK; an older signed feed is never used; and once the attack stops, the next check offers the right release again.

### States

```mermaid
stateDiagram-v2
  state "Feed arrives" as Arrives
  state "Refused: keep what was saved" as Refused
  state "Accepted: serial saved, pulls added for good" as Accepted
  state "Offer" as Offer
  state "APK on disk" as File
  state "verify(): SHA-256 and versionCode from the signed manifest, signer lineage" as Verify
  state "Android installs" as Installed
  state "Deleted; remembered only if the bytes were the release's" as Deleted
  [*] --> Arrives: a check
  Arrives --> Refused: unsigned, bad signature, or lower serial
  Arrives --> Accepted: signed by a pinned update key, serial not lower
  Accepted --> Offer
  Offer --> File: download (any bytes may arrive)
  File --> Verify: you tap Install
  Verify --> Installed: every check passes and Android agrees
  Verify --> Deleted: a check fails, or Android refuses
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverInstallUnverified` | An install goes ahead only with exactly the bytes we released as the offered version. |
| `OnlyPinnedSigner` | Only an APK whose signer lineage holds the installed copy's key installs. Android enforces this too, so it holds in every design; the designs differ in what they download first. |
| `NoRollbackFeed` | A signed feed older than the newest one accepted is never used. |
| `NeverInstallYanked` | A release pulled in any feed the app accepted never installs. |
| `NeverDowngrade` | Nothing older than the installed version installs. |
| `NeverStrandedAfterAttack` | Once the attack is over and a check has read the newest genuine feed, the newest release this phone can install is offered. Nothing the attacker said sticks. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

Up to 3 releases (2 for the rejected designs), any of them pulled, one key rotation, and an attack that starts and stops at any time.

| Design | What it did | Result |
|---|---|---|
| `UpdateTrust.cfg` | Proposed: a feed signed with a pinned update key and a serial, older feeds refused, pulls kept for good, the APK matched against the signed SHA-256 and versionCode, the signer lineage read, and only a failure of the release's own bytes remembered. | All rules hold in all 40,216 reachable states. |
| `TrustUnsigned.cfg` | Any feed is believed, as with today's unsigned API list. | `NeverStrandedAfterAttack` breaks in 5 steps: a release comes out, the attack starts, a fake feed says it was pulled, the attack stops, and the next genuine check still hides it. A fake minSdk or a fake size would stick the same way. It also breaks `NoRollbackFeed` (left out of the list so this shows). |
| `TrustNoSerial.cfg` | Signed, but an older signed feed is accepted too. | `NoRollbackFeed` breaks in 5 steps: two releases, the attack starts, the app accepts the newest feed, then an older one is replayed and accepted, hiding the newer release. |
| `TrustGithubDigest.cfg` | Signed feed, but the APK's SHA-256 comes from GitHub's `digest` and its versionCode isn't matched with the manifest (today's `verify`). | `NeverInstallUnverified` breaks in 6 steps: two releases, the attack starts, the app is offered the first, the address serves the second's APK, and it installs: GitHub's digest matches whatever was uploaded, the signer is ours, the versionCode is higher. Had the second been pulled, a pulled release would be on the phone. |
| `TrustPinExact.cfg` | The APK's current signer must be one the app knew when it was built; the lineage isn't read. | `NeverStrandedAfterAttack` breaks in 6 steps, with no attack at all: the key is rotated, a release is signed with the new key, it is offered and downloaded, `verify` refuses it, and the next check offers nothing. |
| `TrustRememberAny.cfg` | Any failed install is remembered as "can't install here". | `NeverStrandedAfterAttack` breaks in 7 steps: a release, the attack starts, the check offers it, the address serves an APK signed with the attacker's key, the attack stops, the install fails and is remembered, and the next genuine check offers nothing. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished`, `ReleasePulled` | Proposed: `release-apk.yml` and "pull a release" sign a new feed with `UPDATE_SIGNING_KEY` (`scripts/update-manifest.js`). |
| `KeyRotated` | `apksigner rotate` and `--lineage` in `plugins/withReleaseSigning.js`; the new certificate added to `ReleaseSigner.RELEASE_CERTS` a release earlier. |
| `AttackStarts`, `AttackEnds` | No Maglev code: whoever can change what GitHub serves. |
| `MaglevChecks` | Proposed: the native picker verifies the feed with `ListSignature.verifyWith` and a pinned update key, and compares `serial` with the saved one. |
| `Download` | `AppUpdater.download` and `fetch`. |
| `YouInstall` | `AppUpdater.verify` (proposed checks) and `AppUpdater.install`; Android's own signer and versionCode checks. |

### What the model leaves out

- Stolen keys. With the update key, someone can hide or pull releases and change minSdk, but `OnlyPinnedSigner` and `NeverDowngrade` still hold. With the APK key, nothing here helps.
- Freezing a phone on the last feed it saw: the attacker here can always serve the newest genuine feed or something older, and the rules only speak about feeds the app accepted. The design explains why there is no expiry.
- Fake minSdk and fake size: they hide a release the same way a fake pull does, so a fake pull stands for all three.
- The last-resort path on tags and digests, which `ReleasePicking.tla` covers as the API fallback.

## Update lifecycle

`UpdateLifecycle.tla` follows one release from the check to the install and after, in the proposed design. The app's check (while Maglev is open) and the daily background job (any time) both run; both download through one native call.

### Goal

A release this phone can install is found even if you never open Maglev, downloads only with room for it, on its own only on Wi-Fi, resumes after every drop, is checked again before every install, and never installs once Maglev has seen it pulled. A release Android refuses here is never downloaded again; a cancelled install is never treated as one.

### States

```mermaid
stateDiagram-v2
  state "Nothing found" as Idle
  state "Found (saved on disk)" as Found
  state "Downloading (one writer)" as Downloading
  state "Part on disk" as Part
  state "Whole file" as Done
  state "Recheck and verify()" as Verify
  state "Android's confirm screen" as Asking
  state "Installed" as Installed
  state "Can't install here" as Avoid
  [*] --> Idle
  Idle --> Found: the job's daily check, or the app's
  Found --> Idle: a check sees it pulled (file deleted, waiting session abandoned)
  Found --> Downloading: Wi-Fi and room, or you tap Download
  Downloading --> Part: connection drops, Android closes Maglev, storage runs short
  Part --> Downloading: resumed with Range
  Downloading --> Done: last piece
  Done --> Verify: you tap Install, auto install, the notification
  Verify --> Idle: pulled since
  Verify --> Part: the file changed: deleted, downloaded again
  Verify --> Asking: PENDING_USER_ACTION
  Verify --> Installed: SUCCESS
  Asking --> Installed: you tap Install
  Asking --> Done: you cancel, or storage: try again later
  Asking --> Avoid: refused for good (INCOMPATIBLE, INVALID, BLOCKED)
  Verify --> Avoid: refused for good
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverInstallUnverified` | An install goes ahead only with a file that passes `verify()` at that moment. |
| `NeverInstallYanked` | A release never installs once Maglev has seen it pulled: not from a saved find, a downloaded file, or a confirm screen left open. |
| `OneDownloadAtATime` | The app and the background job never write the file at the same time. |
| `NoMeteredAutoDownload` | Maglev never starts a download on its own on mobile data or with no network. |
| `NoDailyLoop` | After Android refused the release for good on this phone, it is never downloaded again. |
| `EventuallyOffered` | Liveness: when an installable release is out and the phone has a network, the daily check finds it, even if you never open Maglev. Only the job's check is assumed to run. |
| `EventuallyDownloaded` | Liveness: with downloads on, when Wi-Fi and free space keep coming back, a found release ends up fully downloaded, however often the connection drops. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

One release, in 2 pieces, which may be refused on this phone; "ask" or "download" mode; the network, free space and Maglev itself come and go.

| Design | What it did | Result |
|---|---|---|
| `UpdateLifecycle.cfg` | Proposed. | All safety rules hold in all 1,800 reachable states. |
| `LifecycleOffered.cfg` | Proposed, with only the job's check fair. | `EventuallyOffered` holds. |
| `LifecycleDownloaded.cfg` | Proposed, with the job's start and a running transfer fair. | `EventuallyDownloaded` holds. |
| `LifeTrustSaved.cfg` | A file downloaded before the release was pulled installs without a recheck. | `NeverInstallYanked` breaks in 8 steps: the job finds the release and downloads both pieces, the release is pulled, the job's next check sees it, and you tap Install on the file still on disk. |
| `LifeTwoWriters.cfg` | The job downloads without the shared lock. | `OneDownloadAtATime` breaks in 5 steps: the job finds the release, you open Maglev and tap Download, and the job starts its own download of the same file. |
| `LifeNoMemory.cfg` | A release Android refused here is found and downloaded again. | `NoDailyLoop` breaks in 8 steps: found, downloaded, Android refuses it, and the next check finds it and downloads it again. |
| `LifeRememberTransient.cfg` | A cancelled or failed-for-now install is remembered as "can't install here". | `EventuallyOffered` breaks: you download the release, the install fails for now (you cancel, storage), and no check ever finds it again. |
| `LifeNoJob.cfg` | No background job (Maglev 1.1.1). | `EventuallyOffered` breaks in 2 steps: a release comes out and you never open Maglev. |
| `LifeNoResume.cfg` | A dropped download starts again from zero. | `EventuallyDownloaded` breaks: you tap Download, Android closes Maglev before the last piece, and every try starts from zero again, forever. With `Range` the pieces add up. |

TLC's liveness counterexamples are not always the shortest, so the liveness rows give no step count.

### Actions and the code they stand for

| Action | Code |
|---|---|
| `AppChecks`, `JobChecks` | Proposed: the native picker, from `utils/update/index.ts` and `UpdateSchedule.runOnce`. A pull seen deletes the file (`AppUpdater.cleanup`) and abandons a waiting session (`PackageInstaller.abandonSession`). |
| `YouTapDownload`, `AppAutoDownloads`, `JobDownloads` | `AppUpdater.download`, with the free-space check against the manifest's size and the shared `FutureTask` lock. |
| `Progress`, `DownloadStops` | `AppUpdater.fetch`: `Range` from the `.part` file, `If-Range` on the ETag. |
| `YouInstall` | `AppUpdater.install`: recheck, `verify`, `createSession`, `commit`. |
| `YouAnswerConfirm` | Android's confirm screen; `UpdateInstallReceiver` gets the status. |
| `ReleasePublished`, `ReleasePulled`, `YouOpenMaglev`, `AndroidClosesMaglev`, `NetworkChanges`, `SpaceChanges`, `FileGoesBad` | No Maglev code: the maintainer, you, Android, the network, other apps filling storage. |

### What the model leaves out

- The screens. `AppUpdater.tla` has them for 1.1.2; the proposal changes what happens behind them, not their order.
- Tampered bytes: `UpdateTrust.tla`. Here a downloaded file is the release's until `FileGoesBad`.
- The few seconds between the recheck and the session commit, and a pull that happens while the confirm screen is open but before any check: Maglev can't know about it yet.
- Several releases: `ReleasePicking.tla`.

## All results

`node scripts/check-models.js specs/app-updater`, 36 of 36 as expected:

| Model | .cfg | Expected | Result |
|---|---|---|---|
| AppUpdater | `AppUpdater.cfg` | pass | 9,477 states |
| AppUpdater | `Today.cfg` | fail | `ForeignNeverDownloads`, 4 steps |
| AppUpdater | `NaiveWorker.cfg` | fail | `OneDownloadAtATime`, 3 steps |
| AppUpdater | `TrustRestore.cfg` | fail | `RestoreNeverSkipsVerify`, 4 steps |
| ReleasePicking | `ReleasePicking.cfg` | pass | 611,387 states |
| ReleasePicking | `PickLive.cfg` | pass (liveness) | 3,056 states |
| ReleasePicking | `PickFeedOnly.cfg` | fail | `EventuallyOffered` |
| ReleasePicking | `PickToday.cfg` | fail | `NeverStranded`, 2 steps |
| ReleasePicking | `PickTodayBig.cfg` | fail | `NoDailyLoop`, 4 steps |
| ReleasePicking | `PickTodayGuarded.cfg` | fail | `NeverInstallYanked`, 5 steps |
| ReleasePicking | `PickTodayMinSdk.cfg` | fail | `NeverOfferUninstallable`, 2 steps |
| ReleasePicking | `PickLatestOnly.cfg` | fail | `NeverStranded`, 2 steps |
| ReleasePicking | `PickStrictTags.cfg` | fail | `NeverStranded`, 2 steps |
| ReleasePicking | `PickNoSdkCheck.cfg` | fail | `NeverOfferUninstallable`, 2 steps |
| ReleasePicking | `PickTagOrder.cfg` | fail | `NeverOfferUninstallable`, 2 steps |
| ReleasePicking | `PickWindow.cfg` | fail | `NeverStranded`, 4 steps |
| ReleasePicking | `PickTrustSaved.cfg` | fail | `NeverInstallYanked`, 4 steps |
| ReleasePicking | `PickDrift.cfg` | fail | `PickersAgree`, 2 steps |
| ReleasePicking | `PickCap150.cfg` | fail | `NeverStranded`, 4 steps |
| ReleasePicking | `PickNoMemory.cfg` | fail | `NoDailyLoop`, 4 steps |
| ReleasePicking | `PickRememberTransient.cfg` | fail | `NeverStranded`, 4 steps |
| UpdateTrust | `UpdateTrust.cfg` | pass | 40,216 states |
| UpdateTrust | `TrustUnsigned.cfg` | fail | `NeverStrandedAfterAttack`, 5 steps |
| UpdateTrust | `TrustNoSerial.cfg` | fail | `NoRollbackFeed`, 5 steps |
| UpdateTrust | `TrustGithubDigest.cfg` | fail | `NeverInstallUnverified`, 6 steps |
| UpdateTrust | `TrustPinExact.cfg` | fail | `NeverStrandedAfterAttack`, 6 steps |
| UpdateTrust | `TrustRememberAny.cfg` | fail | `NeverStrandedAfterAttack`, 7 steps |
| UpdateLifecycle | `UpdateLifecycle.cfg` | pass | 1,800 states |
| UpdateLifecycle | `LifecycleOffered.cfg` | pass (liveness) | 1,800 states |
| UpdateLifecycle | `LifecycleDownloaded.cfg` | pass (liveness) | 1,800 states |
| UpdateLifecycle | `LifeTrustSaved.cfg` | fail | `NeverInstallYanked`, 8 steps |
| UpdateLifecycle | `LifeTwoWriters.cfg` | fail | `OneDownloadAtATime`, 5 steps |
| UpdateLifecycle | `LifeNoMemory.cfg` | fail | `NoDailyLoop`, 8 steps |
| UpdateLifecycle | `LifeRememberTransient.cfg` | fail | `EventuallyOffered` |
| UpdateLifecycle | `LifeNoJob.cfg` | fail | `EventuallyOffered` |
| UpdateLifecycle | `LifeNoResume.cfg` | fail | `EventuallyDownloaded` |

## Out of scope

- Store installs (F-Droid, Obtainium, Accrescent, Play): Maglev never updates itself there (`ManagedNeverDownloads` in `AppUpdater.tla`). Android's update ownership is honoured only on a first install, so Maglev's own sessions can't take ownership from them.
- Android's developer verification, until its final rules are published: the design treats its refusals by their `PackageInstaller` status.
- A stolen APK signing key.
- The release workflow's own steps (signing, draft-then-publish, the reach check). They are scripts with one order, checked by CI, not states that interleave.

## On a phone

When the proposed updater is built, on an Android 16 phone with a release build installed, and a fork whose releases and feed you control:

1. Publish a release whose signed manifest says `minSdk` 37. The check offers the previous release, or says up to date with "the last version for Android 16"; it never downloads the new one.
2. Publish a normal release, then 20 prereleases. The check still offers the normal one.
3. Let the check find a release and download it; pull it; open Maglev with "Install automatically" on. It doesn't install; the card goes back to up to date and the file is gone.
4. Start an install, leave Android's confirm screen open, pull the release, tap Check in Maglev. The confirm screen's session is abandoned.
5. Replace `feed.json` with an older signed one, then with one edited by hand. Both are refused; the card keeps what it had.
6. Replace a release's APK with another release's APK. The download is refused before the install and is not remembered: the next check offers the release again.
7. Delete `feed.json` from the `update-feed` release. The next check still finds releases through the API list.
8. Start a download on Wi-Fi, turn Wi-Fi off half way, turn it back on. The download resumes from where it stopped (the progress bar doesn't restart at zero).
9. Fill storage until less than the release's size is free. No download starts; the card says there isn't enough space.
10. Cancel Android's confirm screen. The card offers Install again, and the next day's check still offers the release.
11. Rename the fork. The check still works.
