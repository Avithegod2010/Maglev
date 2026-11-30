# Beta builds

Maglev Beta is a second app, `com.maglev.beta`, that installs next to the normal Maglev. It carries a nightly build of `dev` and, before a release, a release candidate (RC). Every build is published on one rolling prerelease on `Kaos599/Maglev`, tag `beta`, whose files are replaced each time. The model checks that betas never take more than that one release, that a tester can always install the next build and always walk away, that a nightly never pushes a live RC off the release, and that a check in the middle of a publish never sees a feed that names a missing file.

Check it:

```bash
node scripts/check-models.js specs/beta-channel
```

## Goal

Apps 1.1 to 1.1.2 look at the 20 newest releases only, so betas get exactly one of those places for good. A tester on the nightly ring gets each new build; a tester on "Release candidates only" gets only RCs. While an RC is up it stays up until its stable tag is out, the owner withdraws it, or a newer RC replaces it. Uninstalling Maglev Beta leaves the normal Maglev exactly as it was.

## States

The `beta` release, as the workflow (`.github/workflows/beta.yml`) moves it, in the design that ships (`BetaChannel.cfg`). A check from a phone can come at any point.

```mermaid
stateDiagram-v2
  state "No beta yet" as Empty
  state "Nightly up" as Nightly
  state "RC up (nightlies pause)" as Rc
  state "New APK uploaded, old feed still up" as Apk
  state "No feed (try again later)" as NoFeed
  state "New feed up, old files still there" as Feed
  [*] --> Empty
  Empty --> Apk: a nightly or RC run starts
  Nightly --> Apk: next nightly, or an RC
  Rc --> Apk: a newer RC, the stable tag is out, or the owner runs replace_rc
  Rc --> Rc: a nightly run skips
  Apk --> NoFeed: old feed.json deleted
  NoFeed --> Feed: new feed.json uploaded
  Feed --> Nightly: old files deleted (a nightly)
  Feed --> Rc: old files deleted (an RC)
```

On the phone, Maglev Beta's updater reads only `feed.json`, offers a build with a higher versionCode in the chosen ring, and drops any saved offer when you change the ring.

## Rules

| Rule | In plain words |
|---|---|
| `OneBetaSlot` | Betas take exactly one release on `Kaos599/Maglev`, for good, so 1.1 to 1.1.2 keep 19 of their 20 places. |
| `FeedNamesAFile` | Whenever `feed.json` names a build, that build's APK is on the release. A check mid-publish sees the old feed or no feed, never one that points at a missing file. |
| `NightlyNeverReplacesLiveRc` | A nightly never replaces a release candidate whose stable tag isn't out yet, unless the owner withdraws the RC by hand. |
| `CodesAlwaysGrow` | Every build on the feed has a higher versionCode than every build before it, whatever its ring, so Android always lets a tester install the next one. |
| `NeverDowngrade` | The beta updater offers only a build newer than the one installed. |
| `RingRespected` | With "Release candidates only", the beta updater offers only release candidates. |
| `LeavingBetaIsFree` | When you stop testing, the normal app runs a stable build. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `BetaChannel.cfg` | A separate app id, one rolling `beta` release edited in place, the APK uploaded before the feed, time-based versionCodes checked against the feed, nightlies pause while an RC is up, a ring change drops a saved offer. | All rules hold in all 12,408 reachable states. |
| `BetaReleasePerBuild.cfg` | Every build as its own prerelease on `Kaos599/Maglev`. | `OneBetaSlot` breaks in 7 steps: one nightly is published, a second nightly uploads its APK to a new release. A nightly a day would push the stepping-stone release out of 1.1 to 1.1.2's window in under three weeks. |
| `SameAppIdChannel.cfg` | No second app: a beta switch in the normal app's updater. | `LeavingBetaIsFree` breaks in 8 steps: you turn the beta on, a nightly is published, the updater offers it, you install it, you turn the beta off. The phone stays on the nightly, because Android won't install the lower stable code over it, until a stable release passes it. |
| `RingSwitchKeepsOffer.cfg` | Switching to "Release candidates only" keeps an offer already made. | `RingRespected` breaks in 7 steps: you join, a nightly is published, the updater offers it, you switch to release candidates only, and the nightly is still offered. |
| `NoRcPause.cfg` | The nightly run doesn't look for an RC on the release. | `NightlyNeverReplacesLiveRc` breaks in 9 steps: an RC is published, the next nightly replaces it before its stable tag is out, and "RC only" testers lose it. |
| `PerRingCodes.cfg` | Each ring numbers its own builds (two workflows' run numbers), with no check against the feed. | `CodesAlwaysGrow` breaks in 9 steps: nightly 1 is published, then RC 1 gets the same code. Testers on the nightly can't install the RC. |
| `FeedFirst.cfg` | The run replaces `feed.json` before it uploads the new APK. | `FeedNamesAFile` breaks in 3 steps: a run starts, deletes the old feed, uploads the new one, and the APK it names isn't there yet. |

The window side of `OneBetaSlot` (that 1.1 to 1.1.2 still reach the stepping-stone release with one place taken) is checked by the app updater's own model in the updater redesign; this model only checks that betas never take a second place.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `NightlyRuns` | `.github/workflows/beta.yml`, job `plan`: ring `nightly` from the schedule or by hand. It reads `feed.json` on the `beta` release; while it names an RC whose `v<version>` tag doesn't exist it stops with "Skipped: RC … is up", unless the run was started by hand with `replace_rc`. |
| `RcRuns` | `beta.yml`, job `plan`: ring `rc` from a `rc/<version>-<n>` tag or by hand with a version. It refuses a version whose stable tag already exists. |
| `StartBuild` (code check) | `beta.yml`, job `plan`: the versionCode is `(days * 100 + n) * 10 + abiDigit` from a fixed start day, and the run refuses a code that is not higher than the one in `feed.json`. |
| `UploadApk`, `RemoveFeed`, `UploadFeed`, `DeleteOldFiles` | `beta.yml`, job `publish`, in that order: create the release once if it's missing, move the tag, upload APK, `SHA256SUMS` and symbols under their new names, `--clobber` `feed.json`, delete the previous build's files, then set the title and notes. |
| `OwnerTagsStable` | The owner publishing `v<version>` (`release-apk.yml`). No beta code. |
| `BetaChecks`, `YouInstallBeta`, `YouSwitchRing` | Not built yet. The beta app's updater reads `feed.json` in the updater redesign's manifest shape and is the next step after that redesign lands. Today testers update through Obtainium or `adb`, and the normal updater turns itself off in Maglev Beta (it is signed with another key and has another package name). |
| `YouJoinBeta`, `YouLeaveBeta` | Installing and uninstalling Maglev Beta. `plugins/withBetaBuild.js` gives it its own app id, so nothing it does reaches `com.maglev`. |
| `StableUpdates` | The normal app's updater (`utils/update/`, `AppUpdater.kt`). It skips prereleases and refuses any package but `com.maglev`. |

## What the model leaves out

- Two workflow runs at once. `beta.yml` has one concurrency group without cancelling, so runs queue.
- The 20-hour gap between nightlies and the "dev hasn't moved" check. They decide whether a run builds, not what a build may do to the release.
- The feed's signature and the APK checks. The beta updater will reuse the stable updater's download and verify steps, which the app updater model checks.
- Several phones. Each phone acts alone against the same release.
- Wall-clock time. Each build moves time forward by one step, which is all the time-based code needs: a later build gets a higher code.

## On a phone

These are the counterexamples above, repeated against what ships. Use a phone with the normal Maglev installed.

1. Install Maglev Beta from the `beta` release (or Obtainium with the settings in the README). Check the launcher shows "Maglev Beta" with the Night Train icon next to "Maglev", and that Settings > Appearance > App icon lists Night Train first and selected, and that a download in the beta lands in `Download/Maglev Beta`.
2. Uninstall Maglev Beta. Open Maglev: every download, setting and the updater's state are as before.
3. While an RC is on the `beta` release, run the workflow by hand with ring `nightly`: it stops with "Skipped: RC … is up" and the release is unchanged. Run it again with `replace_rc`: the nightly replaces the RC.
4. During a publish (watch the run's `publish` job), fetch `feed.json` from the release a few times: each time it is either the old feed, missing, or the new feed whose APK is already listed on the release.
