# In-app updates

Maglev checks GitHub for a newer version, downloads the APK, checks it, and hands it to Android to install. Since 1.1.2 a daily background job does the check while Maglev is closed, next to the check the app runs when it opens. The model checks that the two never download at once, that nothing downloads on mobile data without you asking, that a copy signed with someone else's key never downloads at all, and that nothing installs without passing every check, whatever Android closes in between.

This folder holds six models:

| Model | What it checks | Status |
|---|---|---|
| `AppUpdater.tla` | One newer version and its screens. The screens are still these; the check under them is the picker below. | what the code does |
| `Migration.tla` | A phone on any installed generation (0.23 to 1.0, 1.1 to 1.1.2, the new updater) reaching the stepping stone and moving on, while later releases use new tags, raise minSdk or cross 150 MB. | what the code does, from the stepping stone |
| `ReleasePicking.tla` | Which release the new updater offers, reading signed manifests that may be missing, with pulls from the manifests and GitHub's prerelease flag. | what the code does, from the stepping stone |
| `UpdateTrust.tla` | Deleted manifests, cleared flags, swapped APKs, a lost key, and when the unsigned fallback may run. | what the code does, from the stepping stone |
| `UpdateLifecycle.tla` | One release from the check to the install: free space, resume, verify, every PackageInstaller outcome, pulls reaching saved finds, retries after `FAILURE_BLOCKED`, both liveness rules. | what the code does, from the stepping stone |
| `UpdateHardening.tla` | The app's card from the check to the install, with 1.2's changes: the network rules on a tapped Download, one check at a time for each kind, the github.com fallback when the API can't be read (an install only for the release it names), the recheck before every install, the check time saved only on success, a way out of a lost install answer, install sessions told apart by id, a patch release failing closed through the fallback, no download loop on a refused file. | proposed for 1.2 |

The design is [handbook/designs/updater-never-strand.md](../../handbook/designs/updater-never-strand.md). The stepping stone release carries the code these four models check: the design each calls "proposed" is the one built (`DESIGN = "proposed"` in their passing `.cfg` files). `AppUpdater.tla` still models the screens; its check, download and install actions now reach the code named under [Update lifecycle](#update-lifecycle).

Check them all:

```bash
node scripts/check-models.js specs/app-updater
```

59 of 59 give their expected result, in about two and a half minutes. The full table is under [All results](#all-results).

Liveness rules are written as "if the network keeps coming back, then ...", and only the daily check is assumed fair (strongly: WorkManager runs it again when the network returns). TLC's liveness counterexamples are not always the shortest, so liveness rows give no step count. Rules that hold by construction are left out and said so: Android's own refusal of a foreign signer or a lower versionCode (every design), and `NeverInstallUnverified` in `UpdateLifecycle.tla` (every install path runs `verify()` there; `AppUpdater.tla` and `UpdateTrust.tla` check it where it can fail).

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
  Available --> Checking: daily recheck, or you tap Check again
  Waiting --> Checking: daily recheck, or you tap Check again
  Wifi --> Checking: daily recheck, or you tap Check again
  Available --> Waiting: mode Tell me
  Available --> Downloading: Wi-Fi, or you tap Download
  Available --> Wifi: mobile data
  Wifi --> Downloading: Wi-Fi is back
  Downloading --> Ready: file checked
  Downloading --> DlFailed: network, or the checks failed
  DlFailed --> Checking: next daily check
  Ready --> Installing: you tap Install, or auto when nothing transfers
  Ready --> Checking: waiting for your tap, daily recheck, or you tap Check again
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
| `AppUpdater.cfg` | Check the installed signer against the release key before anything else, and route the background job's download through the same native call as the app's, which lets one thread write and makes a second caller for the same release join it. A find waiting on the card can be checked again. | All rules hold in all 9,531 reachable states. |
| `Today.cfg` | Maglev 1.1.1: no signer check before the download, no background job. | `ForeignNeverDownloads` breaks in 4 steps: a release is out, Maglev opens, it checks and finds it, and you tap Download. The checks refuse the file only after the whole download, and the next day's check offers it again. (In "Download on Wi-Fi" mode it starts without the tap.) |
| `NaiveWorker.cfg` | As shipped, but the background job downloads on its own instead of through the app's lock. | `OneDownloadAtATime` breaks in 3 steps: the job starts downloading while Maglev is closed, you open Maglev and it shows the version the job found, and you tap Download: a second download writes the same file. |
| `TrustRestore.cfg` | As shipped, but a file checked before Maglev closed is installed without checking it again. | `RestoreNeverSkipsVerify` breaks in 4 steps: the job downloads the file while Maglev is closed and it passes, you open Maglev and it restores the file as Ready, and you tap Install: it goes to Android without the checks. Had the file changed on disk, or had you installed a newer version by hand in between, nothing would catch it. |

An earlier version of the shipped design also failed `EveryStateHasAnExit`: after the install permission screen had been tried once, and after an install that failed because the file had gone bad, the card's only button did nothing until Maglev restarted. Skip now works from both, Install works from the permission card, and the daily check starts over from a failed install.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouOpenMaglev` | `utils/update/index.ts` `startUpdates`: `loadSource` (`getInstallSource`, whose `signer` comes from `ReleaseSigner.check`) dispatches `managed` or `foreign`; then `adoptBackgroundUpdate` (`takeBackgroundUpdate`), the `restore` of `pending`, `cleanupUpdates` and `restoreAvailable`. A foreign copy clears `pending` and `available` and deletes the folder. |
| `YouOrMaglevCheck`, `CheckReturns` | `checkNow` and `onActive` (the 24 h gate, now also from `downloadFailed` and `installFailed`; a find waiting on the card, in Available, Waiting, Waiting for Wi-Fi or Ready, goes through `recheckFind`, which keeps it while it is still the pick and otherwise drops it with the machine's `stale` event; "Check again" on the update card is `recheckNow`, the same path without the 24 h gate and the network rules, shown only in those states and disabled while it runs); `runCheck` asks the native picker (`checkUpdate`, `UpdatePicker.check`). Only without a native module (dev, web) does it read the list itself with `pickRelease` in `check.ts`. |
| `AppRoutes` | `routeFound`: `route` with `autoDownloadAllowed` from `rules.ts`. |
| `WifiReturns` | `startWifiWatch` listens to `onNetworkChanged` and calls `pollWifi`; `syncUpdateSchedule` also asks the job for one run on the next unmetered network (`UpdateSchedule.apply`, `UNIQUE_WIFI`). |
| `YouTapDownload` | `downloadNow` (network rules, then `runDownload`). |
| `StartDownload`, `DownloadEnds` | `AppUpdater.download`: refuses `MANAGED` and `FOREIGN_BUILD` first; one `FutureTask` writes, a caller for the same SHA-256 joins it, a caller for another waits. `runDownload` returns a file that already passes at once, and `verify` deletes one that fails. |
| `AppGetsFile` | `runDownload` in `index.ts`: `downloaded` or `downloadFailed` (`UPDATE_INVALID` clears `pending` and `available`). |
| `AppRoutesReady` | `routeReady` with `safeToInstall`. |
| `YouTapInstall`, `PermissionReturned`, `InstallerAnswers` | `installNow`, `onActive`'s `permissionReturned`, the `onUpdateResult` listener; all go through `AppUpdater.install`, which runs `verify` before it opens a session. |
| `YouTapInstallOnNotice` | `UpdateInstallReceiver.startInstall` → `AppUpdater.install`. |
| `YouSkip`, `YouDismissFailure` | `skipThisVersion`, `dismissDownloadFailure`. |
| `JobRuns` | `UpdateCheckWorker` → `UpdateSchedule.runOnce`: stops for a store install, a foreign copy, checking turned off or the network rules; `UpdatePicker.check` (the same picker as the app), then a notice, a wait for Wi-Fi, or `AppUpdater.download` and a "ready" notice. |
| `NetworkChanges`, `ReleasePublished`, `FileGoesStale`, `AndroidKillsMaglev` | No Maglev code: the network, the maintainer, you installing a version by hand, and Android. They are what the code has to survive. |

## What the model leaves out

- Several releases. One newer version is enough here. Which release a check picks, across many releases, is its own model: [Release picking](#release-picking) below. The proposed journey for one release is [Update lifecycle](#update-lifecycle).
- The 24 hour gate, the job's schedule and GitHub's rate-limit wait. They decide when a check happens, not what a check may do, so every check is allowed at any moment here.
- A download that starts on Wi-Fi and carries on when the phone switches to mobile data. The rule is about starting one; Android usually keeps Wi-Fi while a transfer runs, and the app behaved the same way before 1.1.2.
- Notices. The job and the app claim each notice through `UpdateSchedule.claimNotice`, so one version posts each notice once; that doesn't change what downloads or installs.
- "Install automatically" from the background job. It never installs on its own: an install restarts Maglev, and only the app knows whether a transfer is running.

## Migration

`Migration.tla` moves a phone from whichever generation it is on onto the new updater, and keeps it updating while later releases do what old updaters can't handle.

### Goal

Every generation reaches the stepping stone and is never offered a release its updater or Android will refuse, whatever later releases do, as long as the release workflow's legacy guards are absolute, the latest mark stays on plain `v<major>.<minor>` releases even when GitHub moves it on its own, and 1.1.2's window always holds a release it can install, counting the place the rolling `beta` prerelease always takes.

### States

```mermaid
stateDiagram-v2
  state "0.23 to 1.0: latest release only" as Latest
  state "1.1 to 1.1.2: 20 newest, one is beta" as Window
  state "The new updater" as New
  state "Stepping stone installed" as Stone
  [*] --> Latest
  [*] --> Window
  [*] --> New
  Latest --> Stone: the latest mark is on a plain release within the guards
  Window --> Stone: a plain release within the guards is in the 19 places beta leaves
  New --> Stone: signed manifest
  Stone --> New: every later release, any tag, any minSdk, any size
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverStranded` | Every generation is offered something when there is a release it can reach, and the new updater is offered the newest of them. |
| `NeverOfferUninstallable` | No generation is offered a release its own updater (the 150 MB cap) or Android (minSdk) will refuse. |
| `NoDailyLoop` | A release that failed for good on this phone is not offered again. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

Release 1 is the stone. Up to 3 more (2 for the rejected designs) may have a new tag shape, be a prerelease, need a newer Android, be over 150 MB, or (in the passing designs and `MigMarkAfter.cfg`) carry a fix-release tag `v<major>.<minor>.<patch>` that 1.1 to 1.1.2 read and 0.23 to 1.0 don't; two of those at once. Any release can be pulled, the stone only with a replacement. The latest mark is a release GitHub holds: when its holder is pulled or drafted GitHub moves it to a normal release of its own choosing, and the workflow puts it back on the newest plain `v<major>.<minor>` release. A pull or a drafting checks everything first, then makes its GitHub calls one at a time (`todo`): a phone can check between two calls, and the run can stop after any of them and never make the rest. A publish checks the window with nothing drafted, and drafts afterwards only when the window and the mark still hold with the drafting applied. The window is 3, standing for 20; the rolling `beta` prerelease (`BETA = TRUE`) takes one place in every design, at the newest end, which is the worst case, leaving 2 for versioned releases, standing for 19. The beta release is never a draft, never offered and never marked latest, so it is not one of the model's releases. With `BETA = TRUE` and `WINDOW = 3` the phone sees exactly what it saw before with `WINDOW = 2`, so every earlier result and state count is unchanged. The phone starts below the stone, on any generation.

| Design | What it did | Result |
|---|---|---|
| `Migration.cfg` | Proposed: absolute legacy guards, latest mark only on plain normal releases, superseded releases back to drafts (never the stone or the last release for an Android), a pull brings back what it superseded, 1.1.2's window checked on every publish and pull, and a pull or a drafting refused before it changes anything when no release would be left for the latest mark. A pull brings back first, then moves the mark, then sets the flag; a drafting moves the mark first, then drafts. | All rules hold in all 678,670 reachable states. |
| `MigWindowOnly.cfg` | As proposed, but nothing goes back to drafts: the window check alone guards 1.1.2. This is the release workflow until drafting is switched on after the fork test. | All rules hold in all 297,532 reachable states. The cost is not a stranded phone: the window check refuses a release once 18 releases 1.1.2 can't use sit above the newest one it can. |
| `MigRelative.cfg` | The guards compare with the previous release. The window is 4 here (3 places): with 2 places the window check before publishing refuses the plain release that shows the bug. | `NeverOfferUninstallable` breaks in 3 steps: a new-tag release raises minSdk, then a plain-tagged one with the same minSdk passes "didn't go up", and a 1.1.2 phone on Android 7 is offered it. |
| `MigNoDrafts.cfg` | Nothing goes back to drafts and nothing checks 1.1.2's window. | `NeverStranded` breaks in 3 steps: two new-tag releases after the stone, and a 1.1.2 phone's window holds only releases it can't read. |
| `MigDraftAll.cfg` | Every older release after the stone goes to drafts. | `NeverStranded` breaks in 5 steps: a normal release, then a prerelease; the drafting moves the mark and drafts the normal one though nothing replaced it, and the new updater is offered only the stone. |
| `MigUiLatest.cfg` | The latest mark can land on a new-tag release (ticked by hand). | `NeverStranded` breaks in 2 steps: a new-tag release takes the mark, and 0.23 to 1.0 are offered nothing. |
| `MigBetaUncounted.cfg` | The window check forgets the beta release and counts all 20 places as free. | `NeverStranded` breaks in 3 steps: a new-tag release, then a prerelease; the check still finds the stone in 3 places, but with beta in one of them a 1.1.2 phone sees only the two it can't use. |
| `MigMarkAfter.cfg` | A pull sets the prerelease flag first and only then looks for the release that should hold the latest mark (the first version of "Pull a release"). | `NeverStranded` breaks in 3 steps: a fix release `v<major>.<minor>.<patch>`, then the stone is pulled with it as the replacement; no plain `v<major>.<minor>` is left, so GitHub moves the mark to the fix release, which 0.23 to 1.0 can't read, and they are offered nothing. The window check passes, since 1.1.2 reads fix releases. |
| `MigMarkLast.cfg` | Every check still comes first, but a run hides releases before it moves the mark: a pull sets the flag, then moves the mark, then brings back what it superseded; a drafting drafts, then moves the mark (the first version of both workflows). | `NeverStranded` breaks in 4 steps: a plain release takes the mark, a new-tag release supersedes it, the drafting drafts it, GitHub moves the mark to the new-tag release, and a 0.23 to 1.0 phone that checks before the mark is put back on the stone is offered nothing. If the run stops there, it stays that way. |

The first run of `Migration.cfg` failed in 4 steps: release 2, release 3 (2 goes to drafts), 3 is pulled, and the new updater is offered only the stone. A pull now brings back from draft the release it had superseded.

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished` | `release-apk.yml` with `scripts/check-updater-reach.js`: the legacy guards on the real APKs (`--manifest`), `make_latest` passed on every publish, the `/releases/latest` assertion (`latest`), the window check with 19 places before and after publishing (`window`). Then drafting superseded releases, off until the fork test passes (repository variable `UPDATER_DRAFT_SUPERSEDED`): `plan-drafts` (never the stone or `beta`) refuses, before anything is drafted, a drafting that leaves no release for the mark or no release from the stone on in the window; the step then moves the mark (`latest --print-intended --drafts`) and only then drafts. |
| `ReleasePulled` | `pull-release.yml`: refuses `beta`, and the stone or the newest release for an Android without a replacement, and any pull that would leave no plain `v<major>.<minor>` release 0.23 to 1.0 can install (`pull-check`); plans what comes back from draft with the pull applied (`plan-undrafts --assume-pulled`, only while drafting is on; only releases below the pulled one); checks the window and finds the release for the latest mark with both applied (`window` and `latest --print-intended`, `--assume-pulled --undrafts`) before changing anything. |
| `GitHubCall` | The calls of those two steps, in order: a pull publishes the planned drafts again, puts the mark on the intended release, then sets the prerelease flag; a drafting puts the mark on the intended release, then drafts. `latest` and `window` check again at the end. |
| `RunStops` | A failed or cancelled step. A release run that stops after creating its own draft deletes it (`if: failure() \|\| cancelled()`), so no unchecked draft is left for a pull to publish. |
| `MaglevChecks` | 0.23 to 1.0: `checkForUpdate` at each tag. 1.1 to 1.1.2: `pickRelease` in `utils/update/check.ts` and `ReleasePicker.pick`. The new updater: `UpdatePicker.check` (`modules/maglev-engine/android/.../update/UpdatePicker.kt`), reached from `runCheck` in `utils/update/index.ts` and from `UpdateSchedule.runOnce`. |
| `YouInstall` | `AppUpdater.install`; Android has the last word. |

`WindowOk` asks for any installable release in the window, because every model release is the stone or later and installing one moves the phone to the new updater. Before the stone that isn't true, so the code asks for more: the newest release 0.23 to 1.1.2 can install must be in the 19 places, whatever order GitHub lists releases in. `plan-drafts` also asks that this release is the stone or later: a release from before the stone would pass, but drafting the last one after it (the stone's replacement, once the stone is pulled) leaves 1.1.2 phones with nothing. A pull doesn't ask for that, because pulling a broken stone falls back to the release before it on purpose.

### What the model leaves out

- Saved finds in 1.1 to 1.1.2: they install a pulled release without a recheck (`LifeTrustSaved.cfg` shows the shape). No release guard can fix that for them.
- A release Android refuses on one phone for reasons no metadata shows still loops on 1.1.2, which has no memory. Nothing on our side can fix that.
- versionCode: always up here, as the guard makes it.
- Each call in `todo` stands for one GitHub call per release. A drafting of several releases is one call in the model; since the mark moves first, a run that stops half way through them leaves fewer drafts, which is safe.
- Drafts a failed release run leaves: the run deletes its own draft when it fails, and `plan-undrafts` only brings back releases below the pulled one, so such a draft is never published by a pull.

## Release picking

`ReleasePicking.tla` checks which release the new updater offers when it reads the paged release list and each release's signed manifest, and some manifests are missing (not uploaded, deleted, or failing their signature, which look the same to the phone).

### Goal

When a release with a verified manifest is installable here, the newest of them is offered, even if the newest release's manifest is gone. A pulled release is never offered, from the moment it is pulled. A release refused for good here isn't offered again, and a cancelled install doesn't count as one.

### States

```mermaid
stateDiagram-v2
  state "Read the release list, page by page" as List
  state "Fetch and verify each newer release's manifest" as Manifests
  state "Add every pulled list to the saved one" as Pulled
  state "Keep what this phone can install" as Filter
  state "Offer the highest versionCode" as Offer
  state "Nothing to offer" as None
  state "Couldn't check: keep what was saved" as Failed
  [*] --> List: daily check, or you tap Check
  List --> Manifests
  List --> Failed: unreachable
  Manifests --> Pulled: missing or unverified ones are skipped
  Pulled --> Filter: not a prerelease, not pulled, minSdk, ABI, versionCode, not "can't install here", stone reached
  Filter --> Offer: something left
  Filter --> None: nothing left
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverStranded` | When a release with a verified manifest is installable here, the newest of them (or something newer) is offered. |
| `NeverOfferUninstallable` | Nothing the manifest says Android will refuse is offered. |
| `NoDailyLoop` | A release refused for good here is not offered again. |
| `YankedNeverOffered` | A pulled release is never offered. |
| `NeverInstallYanked` | A pulled release is never installed. |
| `EventuallyOffered` | Liveness: if the network keeps coming back, again and again the newest installable release is what is offered. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

`PickersAgree` is gone: one picker serves the app and the job, so it holds by construction.

### Designs tried

Up to 3 releases, each normal, needing a newer Android, or refused here for a reason no metadata shows; any manifest can be missing at publish, deleted later or put back; any release can be pulled.

| Design | What it did | Result |
|---|---|---|
| `ReleasePicking.cfg` | Proposed. | All rules hold in all 140,522 reachable states. |
| `PickLive.cfg` | Proposed, with the network coming and going and the check strongly fair. | `EventuallyOffered` holds in all 5,076 states. |
| `PickWeakCheck.cfg` | Proposed, but the check only runs if the network stays up (weak fairness). | `EventuallyOffered` breaks: the network drops every time it comes back, before the check runs. WorkManager's network constraint is what makes the job wait for the network instead. |
| `PickNewestOnly.cfg` | Only the newest release's manifest is read. | `NeverStranded` breaks in 3 steps: a release with its manifest, a newer one whose manifest is missing, and the check offers nothing. |
| `PickNoFlagSkip.cfg` | GitHub's prerelease flag is ignored; only signed pulled lists count. | `YankedNeverOffered` breaks in 3 steps: a release, it is pulled, and before the next release lists it, the check offers it. |
| `PickNoMemory.cfg` | A release refused here is offered again. | `NoDailyLoop` breaks in 4 steps. |
| `PickRememberTransient.cfg` | A cancelled install is remembered as "can't install here". | `NeverStranded` breaks in 4 steps: you cancel Android's confirm screen once, and the release is never offered again. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished` | `release-apk.yml`, job "Build and sign the update manifest": `scripts/update-manifest.js build` (every field from the release-signed APKs, the cumulative pulled list from every verified manifest plus every versioned prerelease), `sign`, `verify`; the publish job uploads it to a draft, `check-release` compares GitHub's digests and bytes, then publishes and checks the manifest downloads and verifies without a token. |
| `ReleasePulled` | `pull-release.yml`: the prerelease flag now; the next `update-manifest.js build` adds the release to `pulled`. |
| `ManifestLost`, `ManifestRestored` | No Maglev code: a failed upload, a deletion, a re-upload. |
| `MaglevChecks` | `UpdatePicker.checkSigned`: `ReleaseFeed.fetchUrl` on `GET /repositories/1441873455/releases?per_page=100`, following `Link: rel="next"` while a page holds a newer release; `manifestOf` fetches `maglev-update.json` and `.sig` from the release's download URLs and checks them with `UpdateManifest.verify` (`SHA256withECDSA` over the file's exact bytes, the keys in `UpdateKeys.pinned()`); `UpdateStore.addPulled` saves the union; `UpdatePicker.pick` skips drafts, prereleases, pulled releases, a higher minSdk, `requiresFromVersionCode`, and APK versionCodes in `UpdateStore.cantInstall`. |
| `YouInstall` | `AppUpdater.install`: `UpdatePicker.recheck` (a fresh check), then `verify`. A refusal for good with the signed bytes is `UpdateStore.rememberCantInstall`, from `verify` or from `UpdateInstallReceiver` on `FAILURE_INCOMPATIBLE` and `FAILURE_INVALID`; a cancel (`FAILURE_ABORTED`) is never remembered. |
| `NetworkChanges` | No Maglev code. |

### What the model leaves out

- Older generations: `Migration.tla`. Tampering: `UpdateTrust.tla`.
- The parsers, the ABI choice and stepping stones: pure functions and one more filter each. The code tries the phone's ABIs in order, then universal, so a refusal remembered for one APK doesn't hide the release's other APKs.
- Paging. The model reads every manifest; the code reads 100 releases a page, newest first, and stops at the first page with nothing newer than the installed version. A newer release is missed only behind a full page of 100 older releases published after it.
- More than 3 releases: every counterexample above needs at most 3.

## Update trust

`UpdateTrust.tla` drops the assumption that GitHub tells the truth. Someone who can change what GitHub serves (a leaked token with write access to releases, a stale cache) but holds none of our keys may delete manifests, clear the prerelease flag a pull set, and serve another of our releases at an APK's address. The maintainer may lose the main update key.

### Goal

Nothing the attacker does makes a phone install bytes we didn't release as the offered version, or a release it knew was pulled; once the attack is over and repaired, the next check offers the right release; losing one key hides nothing.

### States

```mermaid
stateDiagram-v2
  state "Manifests read" as Read
  state "Verified: pulled lists added for good" as Verified
  state "Nothing verifiable: offer nothing" as Nothing
  state "Offer" as Offer
  state "APK on disk" as File
  state "verify(): SHA-256 from the signed manifest" as Verify
  state "Installed" as Installed
  state "Deleted" as Deleted
  [*] --> Read: a check
  Read --> Verified: signed with the main or backup key
  Read --> Nothing: none verifies (no automatic unsigned fallback)
  Verified --> Offer
  Offer --> File: download (any of our releases may arrive)
  File --> Verify: you tap Install
  Verify --> Installed: bytes are the offered release's, not pulled, versionCode higher
  Verify --> Deleted: anything else
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverInstallUnverified` | An install goes ahead only with exactly the bytes we released as the offered version. |
| `NeverInstallYanked` | A release the phone ever knew was pulled never installs. |
| `NeverStrandedAfterRepair` | Once the attack is over and repaired, a check offers the newest release we want installed. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Left out, because they hold in every design: Android refuses an APK signed with another key and a versionCode that isn't higher, so `OnlyPinnedSigner` and `NeverDowngrade` can't fail here. There is no feed, so `NoRollbackFeed` is gone; the pulled union plays its part.

### Designs tried

Up to 3 releases (2 for most rejected designs), pulls, one lost key, and an attack that starts, deletes and clears things, and ends with the maintainer putting them back.

| Design | What it did | Result |
|---|---|---|
| `UpdateTrust.cfg` | Proposed: signed manifests with a backup key, the pulled union kept for good, the APK matched with the signed SHA-256, no automatic unsigned fallback. | All rules hold in all 277,552 reachable states. |
| `TrustUnsigned.cfg` | Manifests believed without a signature. | `NeverStrandedAfterRepair` breaks in 5 steps: a release, the attack starts, a fake manifest says it was pulled, the attack ends, and the release stays hidden for good. |
| `TrustNonSticky.cfg` | The pulled list comes from the newest verified manifest only. | `NeverInstallYanked` breaks in 10 steps: release 1, it is pulled, release 2 lists the pull, the attack clears the flag, a check learns of the pull, the attack deletes release 2's manifest, the next check reads only release 1's list, and release 1 installs. |
| `TrustGithubDigest.cfg` | The APK's SHA-256 comes from GitHub's digest. | `NeverInstallUnverified` breaks in 6 steps: two releases, the attack starts, release 1 is offered, release 2's APK is served at its address, and it installs. Had release 2 been pulled, a pulled release would be on the phone. |
| `TrustAutoFallback.cfg` | When no verified manifest offers anything, the check falls back to tags and digests on its own. | `NeverInstallUnverified` breaks in 7 steps: a release, the attack deletes its manifest, the check falls back, a second release comes out, the first's address serves the second's APK, and it installs. |
| `TrustFirstCheckFallback.cfg` | The automatic fallback is allowed until the first signed manifest is accepted. | `NeverInstallUnverified` breaks in 7 steps, the same way: the attack only has to delete the manifests before the phone's first check. |
| `TrustNoBackupKey.cfg` | One update key, no backup. | `NeverStrandedAfterRepair` breaks in 3 steps: the key is lost, a release comes out unsigned, and the check offers nothing. |
| `TrustUnpinnedKey.cfg` | The workflow signs with whatever key it holds and checks it only against the keys the new release pins or a repository variable, never against the keys the installed apps pin (the first version of the release side: a stone with placeholder keys passed with keys from a variable). | `NeverStrandedAfterRepair` breaks in 2 steps: a release comes out signed with a key no installed phone pins, and the check offers nothing. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `ReleasePublished`, `ReleasePulled` | `release-apk.yml`, "pull a release", `scripts/update-manifest.js`. The signing key: the keys come only from `UpdateKeys.kt` in the tagged tree (no variable); `keys --require` refuses a tree with the new updater that pins fewer than two keys; `sign` refuses a key this tree doesn't pin or any earlier tag with the new updater doesn't pin (`tagsNotPinning` in `scripts/lib/releases.js`), and, while the main key signs, a tree whose backup differs from the one an earlier tag pins (`tagsWithOtherBackup`), unless `ALLOW_BACKUP_CHANGE=1` is set for that release. `keys --require` also refuses a pinned key that isn't an ECDSA P-256 public key. |
| `KeyLost` | No code: the backup key's public half is already pinned; the workflow switches to it. |
| `AttackStarts`, `DeleteManifest`, `ClearFlag`, `AttackEndsAndRepaired` | No Maglev code: whoever can change what GitHub serves, and the maintainer putting things back. |
| `MaglevChecks` | `UpdatePicker.check`. GitHub's prerelease flag on a newer release only takes things away (the offer, its file, a waiting confirm screen) and is never written to the pulled list. It reads tags and GitHub's digests (`checkUnsigned`, 1.1.2's list reader in `ReleasePicker`) only when `checkSigned` throws, never when it finds nothing; a build with no update key in `UpdateKeys` finds nothing and says so. The manual "Check GitHub without the update signature" (`checkUpdateUnsigned`) is not modelled as a check, since it is something you choose; neither unsigned path writes the pulled list or "can't install here", and neither installs without a tap. |
| `Download`, `YouInstall` | `AppUpdater.download` (stops at the signed size), `AppUpdater.verify` (SHA-256 and size from the offer the picker remembered for that hash, `UpdateStore.offerFor`), `AppUpdater.install` (the recheck first). |

### What the model leaves out

- Both keys lost: phones then find nothing on their own until the manual path is used.
- Withholding a pull the phone has never seen: the attacker can clear the flag and delete every later manifest. The design accepts it.
- Signer rotation: Android enforces the lineage; the design keeps the original key while any supported Android is below 13.
- The manual unsigned path: you choose it, after a warning. `AppUpdater.verify` still refuses there an APK whose versionCode isn't the tag's, or that belongs to a release the phone knows was pulled, in every mode.
- The manifest format: the stone's parser skips an asset or pulled entry it can't read instead of the whole file, and the release workflow reads every new manifest with a port of those rules (`scripts/lib/stone-manifest.js`). Parsing is not a state.
- A failed manifest download for a release at or below the installed version: it is skipped rather than failing the check, since it can't be the offer and newer manifests carry the whole pulled list.

## Update lifecycle

`UpdateLifecycle.tla` follows one release from the check to the install and after, as the stepping stone's code does it. The app's check (while Maglev is open) and the daily background job (any time) both run; both download through one native call.

### Goal

A release this phone can install is found even if you never open Maglev, downloads only with room for it, on its own only on Wi-Fi, resumes after every drop, is checked again before every install, and never installs once Maglev has seen it pulled. A release Android refuses here for good is never downloaded again; a cancel or a `FAILURE_BLOCKED` is not treated as one, and automatic installs stop after two `FAILURE_BLOCKED` answers.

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
  Found --> Idle: a check sees it pulled, by the prerelease flag or a signed list (file deleted, waiting session abandoned)
  Found --> Downloading: Wi-Fi and room, or you tap Download
  Downloading --> Part: connection drops, Android closes Maglev, storage runs short
  Part --> Downloading: resumed with Range
  Downloading --> Done: last piece
  Done --> Verify: you tap Install, auto install (at most 2 tries after BLOCKED), the notification
  Verify --> Idle: pulled since
  Verify --> Part: the file changed: deleted, downloaded again
  Verify --> Asking: PENDING_USER_ACTION
  Verify --> Installed: SUCCESS
  Asking --> Installed: you tap Install
  Asking --> Done: you cancel, BLOCKED, storage: try again later
  Asking --> Avoid: refused for good (INCOMPATIBLE, INVALID)
  Verify --> Avoid: refused for good
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverInstallYanked` | A release never installs once Maglev has seen it pulled: not from a saved find, a downloaded file, or a confirm screen left open. GitHub's prerelease flag counts as seeing it: until the next release's signed list names the pull, the flag is all a phone has. |
| `OneDownloadAtATime` | The app and the background job never write the file at the same time. |
| `NoMeteredAutoDownload` | Maglev never starts a download on its own on mobile data or with no network. |
| `NoDailyLoop` | After Android refused the release for good on this phone, it is never downloaded again. |
| `BoundedRetry` | "Install automatically" stops after two `FAILURE_BLOCKED` answers; only your tap installs after that. |
| `EventuallyOffered` | Liveness: if the network keeps coming back, the daily check finds an installable release, even if you never open Maglev. |
| `EventuallyDownloaded` | Liveness: with downloads on, when Wi-Fi and free space keep coming back, a found release ends up fully downloaded, however often the connection drops. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

### Designs tried

One release, in 2 pieces, which may be refused on this phone; "ask", "download" or "auto" mode; the network, free space and Maglev itself come and go.

| Design | What it did | Result |
|---|---|---|
| `UpdateLifecycle.cfg` | Proposed. | All safety rules hold in all 7,992 reachable states. |
| `LifecycleOffered.cfg` | Proposed, with only the job's check fair. | `EventuallyOffered` holds. |
| `LifecycleDownloaded.cfg` | Proposed, with the job's start and a running transfer fair. | `EventuallyDownloaded` holds. |
| `LifeTrustSaved.cfg` | A file downloaded before the release was pulled installs without a recheck. | `NeverInstallYanked` breaks in 8 steps: the job finds and downloads the release, it is pulled, the job's next check sees it, and you tap Install on the file still on disk. |
| `LifeFlagOnlySkips.cfg` | A check that sees the pull only through GitHub's prerelease flag skips the release, but acts on nothing else until a signed list names it (the first version of the stone's code). | `NeverInstallYanked` breaks in 9 steps: the job finds and downloads the release, you tap Install on its notice and Android's confirm screen opens, the release is pulled, the job's next check skips it but leaves the screen, and you tap Install there. |
| `LifeTwoWriters.cfg` | The job downloads without the shared lock. | `OneDownloadAtATime` breaks in 5 steps. |
| `LifeNoMemory.cfg` | A release Android refused here is found and downloaded again. | `NoDailyLoop` breaks in 8 steps. |
| `LifeRetryForever.cfg` | Automatic installs keep retrying after `FAILURE_BLOCKED`. | `BoundedRetry` breaks in 9 steps: the release downloads, two taps get `FAILURE_BLOCKED`, you open Maglev, and auto install tries a third time. |
| `LifeBlockedForGood.cfg` | `FAILURE_BLOCKED` is treated as a refusal for good. | `EventuallyOffered` breaks: one block, and a release Android would install later is never found again. |
| `LifeRememberTransient.cfg` | A cancelled install is remembered as "can't install here". | `EventuallyOffered` breaks the same way after one cancel. |
| `LifeNoJob.cfg` | No background job (Maglev 1.1.1). | `EventuallyOffered` breaks: a release comes out and you never open Maglev. |
| `LifeNoResume.cfg` | A dropped download starts again from zero. | `EventuallyDownloaded` breaks: Android closes Maglev before the last piece, every time, and every try starts from zero. |

### Actions and the code they stand for

| Action | Code |
|---|---|
| `AppChecks`, `JobChecks` | `UpdatePicker.check`, from `runCheck` in `utils/update/index.ts` (`checkNow`, or `recheckFind` while a find waits on the card, daily or from "Check again"; never during the app's own download or Android's confirm screen) and from `UpdateSchedule.runOnce`. A pull seen, by a signed list or by GitHub's prerelease flag on a newer release (`UpdatePicker.flagged`, never saved to `UpdateStore`): `UpdatePicker.dropPulled` abandons a session waiting on the confirm screen (`PackageInstaller.abandonSession`, the id saved by `UpdateStore.setSession`), deletes that release's files unless they are downloading (`AppUpdater.deleteRelease`) and drops the job's find; `dropPulled` in `index.ts` drops the app's saved `pending` and `available`. |
| `YouTapDownload`, `AppAutoDownloads`, `JobDownloads` | `AppUpdater.download`: 2.5 times the signed size free (`freeBytes`, `StorageManager.getAllocatableBytes` on API 26+), the shared `FutureTask` lock. Automatic only on an unmetered network (`autoDownloadAllowed`); the card's Download button shows the size. |
| `Progress`, `DownloadStops` | `AppUpdater.fetch`: `Range` from the `.part` file, `If-Range` on the ETag saved next to it (`.part.etag`; a weak or missing ETag starts over), stopping at the signed size. |
| `YouInstall`, `MaglevAutoInstalls` | `installNow` and `routeReady` in `utils/update/index.ts`, `UpdateInstallReceiver`; all reach `AppUpdater.install`: `UpdatePicker.recheck`, `verify`, `createSession`, `commit`. `UpdateInstallReceiver` counts `FAILURE_BLOCKED` per release (`UpdateStore.addBlocked`); `install` with `silent` refuses once it reaches `UpdateStore.RETRY_LIMIT` (2), and a tap still installs. Only a signed find installs without a tap. |
| `YouAnswerConfirm` | Android's confirm screen; `UpdateInstallReceiver` gets the status. |
| `ReleasePublished`, `ReleasePulled`, `YouOpenMaglev`, `AndroidClosesMaglev`, `NetworkChanges`, `SpaceChanges`, `FileGoesBad` | No Maglev code: the maintainer, you, Android, the network, other apps filling storage. |

### What the model leaves out

- The screens: `AppUpdater.tla` has them for 1.1.2.
- Tampered bytes: `UpdateTrust.tla`.
- The seconds between the recheck and the session commit, and a pull while the confirm screen is open but before any check.
- Which of the two signals a check sees: `rel = "pulled"` gives it only what the prerelease flag gives, which arrives first. The flag is never saved; `UpdateTrust.tla` covers clearing it.
- Several releases: `ReleasePicking.tla`.

## Update hardening

`UpdateHardening.tla` follows the app's Updates card from a check to the install, with what 1.2 changes. It is what 1.2 is built to; the code follows it.

### Goal

The network rules hold for a tapped Download as well, and Wi-Fi only makes a tap wait for Wi-Fi instead of failing. Checks never overlap. When GitHub's API can't be read (rate-limited, failing, or inside a rate-limit wait Maglev remembers), a check falls back to the signed manifest of the latest release on github.com, so a phone is not stranded by the API alone. From that fallback an install goes ahead only for the very release it names, so a pulled release never installs, even before a signed list names the pull, and a patch release fails closed. No failure is a dead end, a result for an abandoned install session never touches the current one, and a file that failed its checks is not downloaded again on its own for 24 hours, then is.

### How it works

- **Tapped Download.** Wi-Fi only on mobile data: Waiting for Wi-Fi, which downloads when Wi-Fi is back. VPN only without a VPN: "Couldn't download" (`BLOCKED`) with Open settings, Try again, Check and Later. Offline: "Couldn't download" with the same ways out.
- **Checks never overlap.** Each check runs under a key: `auto`, `manual`, `recheck:auto`, `recheck:manual` (and `unsigned`, not modelled here). A check with the same key as one running or waiting joins it, and `auto` joins `manual`. Any other mix waits and runs after the running one. The card's Checking belongs to the check it waits for; another check's result only updates the saved pulled list and takes away a pulled release. Only an automatic check routes a find, and the daily check of a find shown as Available routes it.
- **Where a check reads.** The API's list of releases and every signed manifest first. When the API can't be read, `releases/latest/download/maglev-update.json` and its `.sig` from github.com. A verified fallback manifest can give a find, and its signed `pulled` list joins the saved pulled list. When both fail, the check fails and says when to retry.
- **The check time** is saved only by a check that worked. A github.com read that offers nothing doesn't count, because a patch release never holds the latest mark and can't be seen there. A failed automatic check may run again after an hour.
- **The recheck before every install.** API first: still the pick, not pulled by a signed list or by the prerelease flag. Else github.com: if its latest is newer than the file, the file is superseded (deleted, and a check finds the newer release); if its tag is this release's, the install goes; anything else, an older latest or a patch release, is "Check first". With neither source answering: "Check first", in plain words with when to retry. There is no grace period.
- **A pull** sets the prerelease flag at once, which the API shows and which moves github.com's latest mark back to an older release. The pull reaches a signed pulled list only in the next release's manifest. A pulled release is never the latest, so the fallback never lets it through.
- **A patch release** (x.y.z) never holds the latest mark. While the API is blocked, the fallback never names it, so it never installs that way: the install waits for the API.
- **Install sessions have ids.** A new install, for example from the "ready" notification while Android's confirm screen still waits, abandons the earlier session. A late `ABORTED` for the abandoned session is ignored by the receiver and by the app. A check that learns the release of an open session is pulled abandons that session, whatever the card shows by then.
- **A lost install answer.** Installing with no live session, seen when Maglev comes back or by the check every 2 minutes while it stays open on Installing: the card goes back to Ready, asking, and says the install didn't finish.
- **A file that fails its checks** (wrong size, SHA-256 or signer): the refusal is saved with its own 24 hour time, the find stays, and the card says the download failed, with Later but no Try again. Later goes back to Idle, since the failure dropped the find; the next check finds the release again and, while the entry lasts, holds it on Available for a tap. Automatic routing skips that release until its entry expires; a tap can still download it. After it expires, the next automatic route downloads it again. A file that fails its checks at install time is refused the same way: deleted, the find kept, no recheck.

### States

```mermaid
stateDiagram-v2
  state "Up to date / Couldn't check" as Settled
  state "Checking" as Checking
  state "Available / Tell me" as Available
  state "Waiting for Wi-Fi" as Wifi
  state "Downloading" as Downloading
  state "Couldn't download" as DlFailed
  state "Ready" as Ready
  state "Installing" as Installing
  state "Didn't install / Check first" as InFailed
  [*] --> Settled
  Settled --> Checking: Check, or the daily check (joins, or waits for, one running)
  Checking --> Available: a find, from the API or from github.com
  Checking --> Settled: nothing newer, or neither source answers
  Available --> Downloading: Download, or the daily check's route on Wi-Fi (not for a file refused in the last 24 hours)
  Available --> Wifi: Download under Wi-Fi only on mobile data, or the route on mobile data
  Wifi --> Downloading: Wi-Fi is back
  Available --> DlFailed: Download under VPN only without a VPN, or offline
  Downloading --> Ready: file verified
  Downloading --> DlFailed: connection lost, or the file failed its checks (no Try again)
  DlFailed --> Downloading: Try again (connection lost)
  DlFailed --> Available: Later
  DlFailed --> Settled: Later, when the file failed its checks (the find is dropped)
  InFailed --> Settled: Later, when the file failed its checks
  Ready --> Installing: Install (on its own only in "Install automatically"), after the recheck
  Ready --> Checking: the recheck says pulled or superseded
  Ready --> InFailed: Check first, or the file fails its checks
  Installing --> Installing: Install on the notification: the old session is abandoned
  Installing --> Ready: no session is live when Maglev comes back, or at the 2 minute check
  Installing --> InFailed: Android refuses the current session for now, or you cancel
  InFailed --> Installing: Try again
  InFailed --> Checking: Check
```

### Rules

| Rule | In plain words |
|---|---|
| `NeverInstallPulledKnown` | Maglev never installs a release that a verified signed pulled list it has read, from the API or from github.com, names as pulled. A check that learns it while an install session is open abandons the session. |
| `NeverInstallPulled` | Stronger: no install starts for a release that is pulled at the moment of the recheck, even one only the prerelease flag marks so far. |
| `PatchNeverViaFallback` | A patch release never installs through the github.com fallback; while the API is blocked it waits. |
| `NeverInstallWithoutTapInAsk` | In "Tell me" and "Download, then ask", no install starts without a tap: Install on the card or the notification, or Try again. |
| `OldResultIgnored` | A result for another install session never changes the current install's state. |
| `NoSilentDeadEnd` | Every failure, and an install whose answer never came, has a way out: Try again, Check, Open settings, Later, or the card going back to Ready. |
| `SingleFlight` | Checks never overlap: at most one runs, the others join it or wait. |
| `CheckingIsRunning` | The card says Checking only while the check it waits for runs or waits to run. |
| `NoStaleRoute` | Check by hand never ends in an automatic route. |
| `NetworkRulesHold` | No download starts against the network rules, tapped or not, and none starts on its own on mobile data. |
| `WifiOnlyWaits` | A tap on mobile data under Wi-Fi only waits for Wi-Fi; it is not a failure. |
| `TryAgainHasAFind` | "Couldn't download" always has a find behind it, for Later and Download. |
| `NoRefusedAutoDownload` | A release whose file failed its checks is not downloaded again on its own while its 24 hour entry lasts. |
| `CheckTimeMeansSuccess` | The saved time of the last check is always a check that worked, so a failed check never holds the daily check back for a day. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

Three canaries are not rules. TLC breaking each proves a path exists: `CanaryNeverUpdates` (with the API gone for good, a newer signed release is still found and installed through github.com: `NotStrandedByApi`), `CanarySupersedeStrands` (with the API gone, a file the fallback supersedes is dropped and the phone still installs the newer release), and `CanaryRefusedNeverRetried` (a refused release is downloaded on its own again once its entry expires).

### Designs tried

Up to two newer releases, any of them a patch release, any of them pulled; "ask", "download" or "auto" mode; Wi-Fi only and VPN only on or off; the network, a VPN, the API and github.com come and go.

All of that at once is tens of millions of states, so the rules are checked in three passing runs, each a scope (a TLC `CONSTRAINT`) that finishes in under 20 seconds. The network rules don't depend on whether GitHub answers or on how many releases there are, and the fallback and pulls don't depend on the network rules. The passing runs also leave out of each state's fingerprint (a `VIEW`) the history only the canaries read.

| Design | What it did | Result |
|---|---|---|
| `UpdateHardening.cfg` | Proposed: one release, every network rule, every mode, GitHub always answering. | All rules hold in all 1,894,422 reachable states. |
| `HardeningSources.cfg` | Proposed: one release, every mode, no network rule, the API and github.com coming and going. | All rules hold in all 1,083,636 reachable states. |
| `HardeningTwoReleases.cfg` | Proposed: two releases in "Install automatically", the API and github.com coming and going; no network rule or mobile data, one check waiting at most, no refused file. | All rules hold in all 1,809,720 reachable states. |
| `HardNotStrandedByApi.cfg` | Proposed, with api.github.com never answering. | `CanaryNeverUpdates` breaks in 6 steps, as it should: a release comes out, a check reads it from github.com, it downloads and installs. |
| `HardSupersedeReachesNewer.cfg` | Proposed, with api.github.com never answering. | `CanarySupersedeStrands` breaks in 10 steps, as it should: release 1 downloads, release 2 comes out, you tap Install, github.com's latest is newer so the file is superseded, the check finds release 2, it downloads and installs. |
| `HardRefusedRetried.cfg` | Proposed. | `CanaryRefusedNeverRetried` breaks in 8 steps, as it should: the file fails its checks, the next check runs, the entry expires, and the route downloads the release again. |
| `HardNoFallback.cfg` | The API only (the stepping stone), with api.github.com never answering. | The canary holds in all 5,940 states: nothing newer is ever found. This is the strand the fallback fixes. |
| `HardFallbackNotNewer.cfg` | The fallback lets an install go when github.com's latest is not newer than the file. | `NeverInstallPulled` breaks in 6 steps: a release downloads, it is pulled (only the flag so far), the latest mark moves back to an older release whose manifest predates the pull, and you tap Install while the API can't be read. |
| `HardPatchViaFallback.cfg` | The same rule, seen from a patch release. | `PatchNeverViaFallback` breaks in 6 steps: a patch release sits above the latest mark and installs through github.com. |
| `HardBlockedFails.cfg` | A tapped Download under Wi-Fi only on mobile data fails as `BLOCKED` (1.1.x). | `WifiOnlyWaits` breaks in 4 steps. |
| `HardTwoFlights.cfg` | A check of another kind starts at once beside the one running. | `SingleFlight` breaks in 6 steps: your Check again runs behind the card and the daily check starts beside it. |
| `HardJoinAcrossKinds.cfg` | Check by hand joins any check running. | `NoStaleRoute` breaks in 9 steps: the daily check runs behind the card, a download you tapped fails, you tap Check, and the automatic run's result is routed (in "Tell me", a notice) instead of shown. |
| `HardStampOnAttempt.cfg` | The check time is saved when a check starts. | `CheckTimeMeansSuccess` breaks in 2 steps: the check fails, and the next automatic check waits a day. |
| `HardNoWayOut.cfg` | An install whose answer never comes stays on Installing. | `NoSilentDeadEnd` breaks in 6 steps. |
| `HardRetryGoneFind.cfg` | A download that fails its checks forgets the find but still shows "Couldn't download". | `TryAgainHasAFind` breaks in 4 steps. |
| `HardRetryRefused.cfg` | Routing ignores the refused entry. | `NoRefusedAutoDownload` breaks in 7 steps: the file fails its checks, the next daily check picks the same release and downloads it again. |
| `HardAutoRetryInstall.cfg` | After "Check first", the install retries on its own once GitHub answers. | `NeverInstallWithoutTapInAsk` breaks in 8 steps, in "Download, then ask": you tap Install offline, get "Check first", and when the network is back the install starts without you. |
| `HardKeepSessionOnPull.cfg` | A check that learns the release is pulled leaves an open install session. | `NeverInstallPulledKnown` breaks in 11 steps: you tap Install while a check runs behind the card, the release is pulled and a later release lists it, the check returns, and Android installs it. |
| `HardNoSessionIds.cfg` | An install result is applied whichever session it is for. | `OldResultIgnored` breaks in 7 steps: you tap Install, Android's confirm screen waits, you tap Install on the notification (the first session is abandoned), and its late `ABORTED` fails the new install. |

An earlier draft of this design let an install through the fallback when github.com's latest was not newer than the file, and, with neither source answering, for a verified file while the last check was under 24 hours old. Both let a release pulled only by its flag install, so both are gone (`HardFallbackNotNewer.cfg` keeps the first).

### Actions and the code they stand for

| Action | Code |
|---|---|
| `YouCheck`, `AppAutoChecks`, `NextCheckStarts` | `checkNow`, `recheckFind` and `onActive` in `utils/update/index.ts`, through `singleFlight(key, …)`: the same key joins, `auto` joins `manual`, anything else waits for the running check. The automatic one runs after the 24 hour gate (`autoCheckDue`) or an hour after a failed one, under `networkAllows`. |
| `CheckWorks`, `CheckFails` | `runCheck` → `UpdatePicker.check`: `ReleaseFeed` on the API, else the latest release's signed manifest from github.com; `UpdateStore.addPulled` for every verified `pulled` list, then `dropPulled`, which abandons a session whose release is pulled; `lastCheckAt` written only for a check that worked. A failure carries `retryAt`. |
| `YouTapDownload`, `WifiReturns` | `downloadNow` with `networkAllows` and `blockReason` from `rules.ts`; `startWifiWatch` and `pollWifi`, which skip a refused file. |
| `DownloadEnds` | `runDownload`: `downloaded`, or `downloadFailed`; `UPDATE_INVALID` calls `refuse(sha256)` (`addRefused`, one 24 hour entry per SHA-256) and keeps the find. |
| `YouTapInstall`, `YouTapInstallOnNotice`, `AppRoutesReady`, `AppAutoInstalls`, `Install` | `installNow`, `routeReady`, `UpdateInstallReceiver`; all reach `AppUpdater.install`: `UpdatePicker.recheck` (API; else github.com: newer is `UPDATE_SUPERSEDED`, same tag goes, else `CHECK_FIRST`; else `CHECK_FIRST`), `verify` (a file that fails it is refused through `afterInstallFailed` and `refuse`, with no recheck), then a new session, abandoning a waiting one. |
| `AndroidInstalls`, `AndroidFails`, `OldResultArrives`, `ResultLost`, `AppResumes` | `UpdateInstallReceiver` and `onUpdateResult`, both comparing the result's session id with the current one; on `AppState` active, or at `armInstallWatch`'s 2 minute check while Maglev stays open, with Installing and no live session, the card goes back to Ready and asks (`installStalled`). |
| `YouDismiss`, `YouOpenSettings` | "Later" on a failure card (`dismissFailure`: back to Idle when the failure dropped the find); "Open settings" on `BLOCKED` by VPN only. |
| `ReleasePublished`, `ReleasePulled`, `NetworkChanges`, `VpnChanges`, `ApiChanges`, `WebChanges`, `DayPasses`, `RefusedExpires`, `HourPasses`, `FileGoesBad` | No Maglev code: the maintainer, the network, GitHub, time and storage. |

### What the model leaves out

- The background job, Android closing Maglev and skipping a version: `AppUpdater.tla` and `UpdateLifecycle.tla`.
- The manual unsigned check: `UpdateTrust.tla`. Its key, `unsigned`, never joins or overlaps another check either.
- Tampered manifests and bytes: `UpdateTrust.tla`. Every manifest read here verifies.
- Which release a check picks across minSdk, ABIs and "can't install here": `ReleasePicking.tla`.
- The rate-limit wait's length, the retry time on the card and the order waiting checks run in: they are when, not what.
- `"offline"` stands for neither source answering, whatever the reason.
- A result kept while Maglev is closed and replayed when it comes back (it can still install, fail or drop the find), the permission screens (`needsPermission`, and `needsUser`, which also comes when the confirm screen can't open and falls back to a notification), and the 30 minute cap on an install whose session is still live. A lost answer is modelled only as a session that ended with no result.
- Liveness. The three canaries check reachability: a path exists for the phone to update with the API gone, past a superseded file, and after a refused file's entry expires.

## All results

`node scripts/check-models.js specs/app-updater`, 59 of 59 as expected:

| Model | .cfg | Expected | Result |
|---|---|---|---|
| AppUpdater | `AppUpdater.cfg` | pass | 9,531 states |
| AppUpdater | `Today.cfg` | fail | `ForeignNeverDownloads`, 4 steps |
| AppUpdater | `NaiveWorker.cfg` | fail | `OneDownloadAtATime`, 3 steps |
| AppUpdater | `TrustRestore.cfg` | fail | `RestoreNeverSkipsVerify`, 4 steps |
| Migration | `Migration.cfg` | pass | 678,670 states |
| Migration | `MigWindowOnly.cfg` | pass | 297,532 states |
| Migration | `MigRelative.cfg` | fail | `NeverOfferUninstallable`, 3 steps |
| Migration | `MigNoDrafts.cfg` | fail | `NeverStranded`, 3 steps |
| Migration | `MigDraftAll.cfg` | fail | `NeverStranded`, 5 steps |
| Migration | `MigUiLatest.cfg` | fail | `NeverStranded`, 2 steps |
| Migration | `MigBetaUncounted.cfg` | fail | `NeverStranded`, 3 steps |
| Migration | `MigMarkAfter.cfg` | fail | `NeverStranded`, 3 steps |
| Migration | `MigMarkLast.cfg` | fail | `NeverStranded`, 4 steps |
| ReleasePicking | `ReleasePicking.cfg` | pass | 140,522 states |
| ReleasePicking | `PickLive.cfg` | pass (liveness) | 5,076 states |
| ReleasePicking | `PickWeakCheck.cfg` | fail | `EventuallyOffered` |
| ReleasePicking | `PickNewestOnly.cfg` | fail | `NeverStranded`, 3 steps |
| ReleasePicking | `PickNoFlagSkip.cfg` | fail | `YankedNeverOffered`, 3 steps |
| ReleasePicking | `PickNoMemory.cfg` | fail | `NoDailyLoop`, 4 steps |
| ReleasePicking | `PickRememberTransient.cfg` | fail | `NeverStranded`, 4 steps |
| UpdateTrust | `UpdateTrust.cfg` | pass | 277,552 states |
| UpdateTrust | `TrustUnsigned.cfg` | fail | `NeverStrandedAfterRepair`, 5 steps |
| UpdateTrust | `TrustNonSticky.cfg` | fail | `NeverInstallYanked`, 10 steps |
| UpdateTrust | `TrustGithubDigest.cfg` | fail | `NeverInstallUnverified`, 6 steps |
| UpdateTrust | `TrustAutoFallback.cfg` | fail | `NeverInstallUnverified`, 7 steps |
| UpdateTrust | `TrustFirstCheckFallback.cfg` | fail | `NeverInstallUnverified`, 7 steps |
| UpdateTrust | `TrustNoBackupKey.cfg` | fail | `NeverStrandedAfterRepair`, 3 steps |
| UpdateTrust | `TrustUnpinnedKey.cfg` | fail | `NeverStrandedAfterRepair`, 2 steps |
| UpdateLifecycle | `UpdateLifecycle.cfg` | pass | 7,992 states |
| UpdateLifecycle | `LifecycleOffered.cfg` | pass (liveness) | 7,992 states |
| UpdateLifecycle | `LifecycleDownloaded.cfg` | pass (liveness) | 7,992 states |
| UpdateLifecycle | `LifeTrustSaved.cfg` | fail | `NeverInstallYanked`, 8 steps |
| UpdateLifecycle | `LifeFlagOnlySkips.cfg` | fail | `NeverInstallYanked`, 9 steps |
| UpdateLifecycle | `LifeTwoWriters.cfg` | fail | `OneDownloadAtATime`, 5 steps |
| UpdateLifecycle | `LifeNoMemory.cfg` | fail | `NoDailyLoop`, 8 steps |
| UpdateLifecycle | `LifeRetryForever.cfg` | fail | `BoundedRetry`, 9 steps |
| UpdateLifecycle | `LifeBlockedForGood.cfg` | fail | `EventuallyOffered` |
| UpdateLifecycle | `LifeRememberTransient.cfg` | fail | `EventuallyOffered` |
| UpdateLifecycle | `LifeNoJob.cfg` | fail | `EventuallyOffered` |
| UpdateLifecycle | `LifeNoResume.cfg` | fail | `EventuallyDownloaded` |
| UpdateHardening | `UpdateHardening.cfg` | pass | 1,894,422 states |
| UpdateHardening | `HardeningSources.cfg` | pass | 1,083,636 states |
| UpdateHardening | `HardeningTwoReleases.cfg` | pass | 1,809,720 states |
| UpdateHardening | `HardNotStrandedByApi.cfg` | fail (canary) | `CanaryNeverUpdates`, 6 steps |
| UpdateHardening | `HardSupersedeReachesNewer.cfg` | fail (canary) | `CanarySupersedeStrands`, 10 steps |
| UpdateHardening | `HardRefusedRetried.cfg` | fail (canary) | `CanaryRefusedNeverRetried`, 8 steps |
| UpdateHardening | `HardNoFallback.cfg` | pass (the canary holds: stranded) | 5,940 states |
| UpdateHardening | `HardFallbackNotNewer.cfg` | fail | `NeverInstallPulled`, 6 steps |
| UpdateHardening | `HardPatchViaFallback.cfg` | fail | `PatchNeverViaFallback`, 6 steps |
| UpdateHardening | `HardBlockedFails.cfg` | fail | `WifiOnlyWaits`, 4 steps |
| UpdateHardening | `HardTwoFlights.cfg` | fail | `SingleFlight`, 6 steps |
| UpdateHardening | `HardJoinAcrossKinds.cfg` | fail | `NoStaleRoute`, 9 steps |
| UpdateHardening | `HardStampOnAttempt.cfg` | fail | `CheckTimeMeansSuccess`, 2 steps |
| UpdateHardening | `HardNoWayOut.cfg` | fail | `NoSilentDeadEnd`, 6 steps |
| UpdateHardening | `HardRetryGoneFind.cfg` | fail | `TryAgainHasAFind`, 4 steps |
| UpdateHardening | `HardRetryRefused.cfg` | fail | `NoRefusedAutoDownload`, 7 steps |
| UpdateHardening | `HardAutoRetryInstall.cfg` | fail | `NeverInstallWithoutTapInAsk`, 8 steps |
| UpdateHardening | `HardKeepSessionOnPull.cfg` | fail | `NeverInstallPulledKnown`, 11 steps |
| UpdateHardening | `HardNoSessionIds.cfg` | fail | `OldResultIgnored`, 7 steps |

## Out of scope

- Store installs (F-Droid, Obtainium, Accrescent, Play): Maglev never updates itself there (`ManagedNeverDownloads` in `AppUpdater.tla`). The self-hosted F-Droid repo's contents are a script, covered in the design.
- Android's developer verification: not researched yet; its refusals are handled by their `PackageInstaller` status.
- A stolen APK signing key; both update keys lost.
- The release workflow's own steps (signing, draft then publish, the assertions). They are scripts with one order, checked by CI, not states that interleave. Two runs never interleave either: publishing and pulling share the `releases` lock, and the window is checked again under it.

## On a phone

When the new updater is built, on an Android 16 phone with a release build installed, and a fork whose releases you control:

1. Publish a release whose signed manifest says `minSdk` 37. The check offers the previous release, or says up to date with "the last version for Android 16"; it never downloads the new one.
2. Delete the newest release's `maglev-update.json`. The check offers the release before it.
3. Let the check find a release and download it; pull it; open Maglev with "Install automatically" on. It doesn't install; the card goes back to up to date and the file is gone.
4. Start an install, leave Android's confirm screen open, pull the release (only the prerelease flag; no newer release yet), and let the next daily background check run. The confirm screen's session is abandoned and the "ready" notice goes.
5. Clear the prerelease flag of a pulled release that a later manifest lists. It is still never offered.
6. Replace a release's APK with another release's APK. The install is refused and not remembered: the next check offers the release again.
7. Delete every manifest. The check offers nothing and says it couldn't verify the update information; nothing downloads until you use "Check GitHub without the update signature".
8. Start a download on Wi-Fi, turn Wi-Fi off half way, turn it back on. The download resumes where it stopped.
9. Fill storage until less than 2.5 times the release's size is free. No download starts; the card says there isn't enough space.
10. Cancel Android's confirm screen. The card offers Install again, and the next day's check still offers the release.
11. Rename the fork. The check still works.
12. In the fork, with drafting on, pull the release that holds the latest mark while it supersedes an older one. The run publishes the older one again, moves the mark, and only then sets the prerelease flag: `GET /releases/latest` returns the old holder or the intended release at every point of the run, never one GitHub picked.
