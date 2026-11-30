# Never strand an installed app

Status: proposed, round 2. Nothing here is built yet. The owner approves the design and the models before any code.

Goal: every version of Maglev we ship from now on keeps finding an update it can install, whatever we change later: the tag shape, the version scheme, the latest mark, the APK names and sizes, the minimum Android version, the signing key, the repository's name or host, or how many releases come out between two checks. A release we pull because it is broken stops being offered, everywhere. And nobody who can change what GitHub serves, but holds none of our keys, can make a phone install something we didn't release, roll it back, or leave it stuck after they stop.

"Stranded" means one of two things:

1. GitHub holds a release this phone can install, and the updater offers nothing. The user stays on the old version until they notice and update by hand.
2. The updater offers a release that will never install (Android refuses it, or the updater's own checks do), and offers it again the next day. Nothing newer that would work is shown.

The models are in [specs/app-updater/](../../specs/app-updater/README.md): `ReleasePicking.tla` (which release), `UpdateTrust.tla` (which data to believe), `UpdateLifecycle.tla` (one release from check to install), next to `AppUpdater.tla` (1.1.2 as shipped).

## Contents

1. [Who is out there](#who-is-out-there)
2. [Audit: what happens today](#audit-what-happens-today)
3. [What Android and GitHub actually do](#what-android-and-github-actually-do)
4. [Trust: what we believe, and why](#trust-what-we-believe-and-why)
5. [The feed and the manifest](#the-feed-and-the-manifest)
6. [Check, pick, download, verify, install](#check-pick-download-verify-install)
7. [Scaling: what we can change later without stranding anyone](#scaling-what-we-can-change-later-without-stranding-anyone)
8. [Decisions](#decisions)
9. [Migration: every generation already installed](#migration-every-generation-already-installed)
10. [Release workflow checks](#release-workflow-checks)
11. [Implementation plan](#implementation-plan)
12. [Policy for AGENTS.md](#policy-for-agentsmd)
13. [Not settled](#not-settled)
14. [Sources](#sources)

## Who is out there

Every generation of the updater stays installed somewhere, and none of them can be changed after the fact. A release has to work for all of them.

| Installed | Reads | Tag it understands | Other limits baked in |
|---|---|---|---|
| 0.x betas before 0.23 | nothing | none | No in-app updater. |
| 0.23 to 1.0 | `GET /repos/Kaos599/Maglev/releases/latest` | `^v(\d+)\.(\d+)$` | Asset `Maglev-<tag>-<abi>.apk` with a `sha256:` digest, at most 150 MB. |
| 1.1 to 1.1.2 | `GET /repos/Kaos599/Maglev/releases?per_page=20` | `^v(\d+)\.(\d+)(\.\d+)?$` | Same asset name, digest and 150 MB cap. Skips drafts and prereleases. 1.1.2 adds the daily background job (Kotlin copy of the picker) and the signer check. |
| the release that ships this design, and later | the signed feed, then the paged API | any, through the manifest | none of the above |

Whatever the new updater does, every release must keep these promises for 0.23 to 1.1.2 for as long as we support them:

- the latest mark sits on a `v<major>.<minor>` release that is not a prerelease;
- every normal release has a tag `v<major>.<minor>` or `v<major>.<minor>.<patch>`;
- every normal release carries `Maglev-<tag>-universal.apk`, `-arm64-v8a.apk`, `-armeabi-v7a.apk` and `-x86_64.apk`, each at most 150 MB, each with a GitHub `digest`;
- the versionCode of every APK is higher than in every earlier release;
- fewer than 20 releases (prereleases count) are published between two normal releases;
- no release they can see needs a newer Android than the one before it (see [minSdk](#minsdk)).

## Audit: what happens today

Line numbers are on `dev` at 51ccbda. "JS" is `utils/update/check.ts` (the app's check). "Kotlin" is `modules/maglev-engine/android/src/main/java/com/maglev/engine/update/` (the background job, plus the native download and install shared by both).

Severity: **high** can strand people with something we are likely to do; **medium** strands people only after a specific change we might make; **low** costs a delay or data but recovers on its own.

### Ranked: the real stranding risks

1. **The universal APK is 110 MB and every shipped updater refuses anything over 150 MB.** `AppUpdater.kt:36` (`MAX_BYTES = 150L * 1024 * 1024`), enforced at `:129`, `:216` and `:228`. The same cap is in 1.0 and 1.1. The universal APK went from 53 MB (0.33) to 110 MB (1.0) in one release. One more jump like that and every phone that installed the universal APK, on any version from 0.23 to 1.1.2, gets `UPDATE_INVALID` every day, forever. No later code can fix it for them, and no release check stops it today. Model: `PickTodayBig.cfg`, `NoDailyLoop` breaks in 4 steps. **High, cannot be fixed afterwards.**
2. **A release that needs a newer Android is offered anyway, and then nothing else is.** Neither picker knows a release's minSdk (`check.ts:108-126`, `ReleasePicker.kt:100-110`), and `verify` doesn't check it (`AppUpdater.kt:340-353`). When an Expo or React Native upgrade raises minSdk from 24, an Android 7 phone is offered the new release, downloads it, and Android refuses it. The next check picks the same release. Model: `PickNoSdkCheck.cfg` and `PickTodayMinSdk.cfg`, `NeverOfferUninstallable` breaks in 2 steps, even with every release guard on. **High once minSdk moves.**
3. **Any change to the tag shape makes the release invisible.** `check.ts:58` and `ReleasePicker.kt:17` accept only `^v(\d+)\.(\d+)(?:\.(\d+))?$`. The release guard checks only the previous tag's updater (`scripts/check-updater-reach.js:196-205`). Model: `PickStrictTags.cfg` and `PickToday.cfg`, `NeverStranded` breaks in 2 steps. **High if the scheme ever changes.**
4. **"Newer" is decided by the tag, but Android decides by versionCode.** `isNewer` compares tags (`check.ts:70-77`, `ReleasePicker.kt:69-75`); Android compares versionCode (`AppUpdater.kt:347`). The scheme `major*10000 + minor*100 + patch` (`scripts/bump-version.js:54`) is guarded only by `bump-version.js:27-28`. Model: `PickTagOrder.cfg`, `NeverOfferUninstallable` breaks in 2 steps. **Medium.**
5. **A pulled release still installs from a saved find.** `restoreAvailable` (`utils/update/index.ts:358-364`) re-offers a saved `available` with only `isNewer` and the skipped version checked; the saved `pending` file installs after `verify`, which knows nothing about pulls; the job's saved find does the same (`UpdateCheckWorker.kt:229-235`). Model: `PickTrustSaved.cfg` (4 steps) and `LifeTrustSaved.cfg` (8 steps), `NeverInstallYanked`. Even with every release guard on, 1.1.2 still fails this (`PickTodayGuarded.cfg`, 5 steps). **Medium.**
6. **A release Android refuses on this phone is downloaded again every day.** Nothing remembers a failed install. Today's causes: the 150 MB cap, a minSdk raise, a versionCode that didn't go up, a different signer after a lost key, and refusals no metadata predicts (Play Protect, a phone maker's install policy, the developer verification Android is rolling out; see below). Model: `PickNoMemory.cfg` and `LifeNoMemory.cfg`, `NoDailyLoop`. **Medium.**
7. **The SHA-256 the app checks comes from GitHub, not from us.** The digest is whatever GitHub computed over whatever was uploaded (`check.ts:100-102`). Anyone with write access to releases (a leaked token, a compromised workflow) can replace an APK with another of our genuinely signed releases, for example one we pulled, and it passes every check: digest, signer, higher versionCode. Model: `TrustGithubDigest.cfg`, `NeverInstallUnverified` breaks in 6 steps. Android's signer check still stops anything not signed by us. **Medium.**

### Everything else checked

| Case | What happens today | Severity | Strands? |
|---|---|---|---|
| 1.10 vs 1.9, 1.2 vs 1.2.0 | Numeric per part (`check.ts:70-77`); a missing patch is 0 (`:59`). Correct. | none | no |
| Suffixed prereleases (`-beta`, `-rc`) | Tag rejected and `prerelease: true` skipped (`check.ts:111`). But the installed version itself must stay numeric: on a version like `1.3.0-beta1`, `parseVersion` (`:63-67`) returns null and a beta build never updates. | medium (if betas ship) | yes, for the beta build |
| Calendar versions | `v2027.1` parses; its versionCode 20,270,100 × 10 fits. `yyyymmdd` as one number overflows 2,100,000,000 after × 10. | medium | yes, if chosen |
| More than 20 releases between checks | Only a run of 20 releases this phone can't take hides the last good one. Model: `PickWindow.cfg`, `NeverStranded` breaks in 4 steps. | medium (if a nightly channel starts) | yes |
| Latest mark misuse | Matters only to 0.23 to 1.0. A release made by hand in the GitHub UI gets the mark by default. Model: `PickLatestOnly.cfg`, 2 steps. | low | until the next feature release |
| Asset names | Hard-coded `Maglev-${tag}-${abi}.apk` (`check.ts:98`, `ReleasePicker.kt:85`). A rename, dropping the universal APK, or GitHub dropping `digest` hides the release. | medium | yes |
| ABI digit | `versionCode % 10` → ABI (`check.ts:15`, `ReleasePicker.kt:16`, `plugins/withAbiSplits.js`). A new ABI digit, or an unreadable versionCode, gives no update. | low today | yes |
| Key rotation | `ReleaseSigner.RELEASE_CERTS` has one digest (`ReleaseSigner.kt:29-31`). `verify` (`AppUpdater.kt:350-351`) accepts an APK whose lineage holds the installed signer, so a planned rotation works. A refactor that compares the APK's current signer with the built-in list breaks after rotation. Model: `TrustPinExact.cfg`, 6 steps. A lost key (no lineage) means Android refuses every update; today the phone downloads and fails daily. | low | lost key only |
| Archive signers unreadable | `verify` reads `signingInfo` of the downloaded archive. A null `signingInfo` (reported on some phones for archives; `signingCertificateHistory` is null for multi-signer APKs) gives "different signer", every day. | low | yes, on such phones |
| Update ownership | `setRequestUpdateOwnership(true)` is called on every install (`AppUpdater.kt`), but Android honours it only on the first install of a package; on an update it does nothing. Harmless, but it doesn't do what the comment says. | none | no |
| Repo rename or transfer | URLs name `Kaos599/Maglev`. GitHub redirects a moved repository until someone creates a new one at the old name. | low | only if the old name is reused |
| Rate limit | 60 unauthenticated API requests an hour per IP. `ReleaseFeed.kt:94-98` waits for the reset. | low | delay only |
| API outage or `api.github.com` blocked | One source, no fallback. | low | delay only, but forever where blocked |
| Stepping stone | No concept. | medium (if we need one) | could corrupt data rather than strand |
| JS and Kotlin pickers disagree | A line-by-line copy kept in step by hand (`ReleasePicker.kt:6-11`). Model: `PickDrift.cfg`, `PickersAgree` breaks in 2 steps. | medium | for the job's notices |
| Downgrade | `verify` refuses a versionCode that isn't higher (`AppUpdater.kt:347`). Android refuses too. | none | no |
| Release seen half-uploaded | The workflow publishes the release, then uploads assets. A check in between sees no asset. | low | no, next check |
| A release that breaks the updater | If a release breaks both the JS and the Kotlin updater, those phones are stranded on it. | medium | yes |
| Developer verification | Android is rolling out a requirement that apps come from verified developers (select markets from September 2026, everywhere in 2027), with an "advanced flow" for unverified ones and new `PackageInstaller` failure codes in API 36.1. If it covers sideloaded updates, every self-update could fail for reasons no metadata shows. | unknown | possibly; see [Not settled](#not-settled) |

## What Android and GitHub actually do

Researched for this round. Sources are at the end; anything marked unconfirmed was not found in official docs.

**Signing schemes.** Maglev signs with v2 and v3 (`plugins/withReleaseSigning.js`); v1 is off because minSdk is 24, the release that added v2. v3 (Android 9, API 28) adds a proof-of-rotation lineage: a chain of certificates, oldest first, each signed by the one before. Android below 28 ignores v3 and checks v2, which is signed with the original key. v3.1 (Android 13, API 33) carries the rotated signer under a block ID older Androids don't know; with `apksigner`'s default `--rotation-min-sdk-version`, phones on 28 to 32 also keep seeing the original key, and only 33+ see the new one. Android's own docs advise against rotating for Android 12 and below.

So after a rotation, depending on the phone, the archive's signer is the old key (API 24 to 32) or the new key with the old one in its history (33+). Both cases must pass `verify`, and both do when it asks "does the APK's lineage hold the installed copy's signer".

**Reading signers.** `PackageInfo.signingInfo` (API 28) is filled only with `GET_SIGNING_CERTIFICATES`. `getSigningCertificateHistory()` lists the lineage, original first; it is null for an APK with several signers. `PackageInfo.signatures` (pre-28 path) returns the oldest certificate of a rotated APK. `getPackageArchiveInfo` on a downloaded file is documented without a signing note; reports of a null `signingInfo` for archives on some 28 to 32 phones are unconfirmed, so `verify` should fall back to `GET_SIGNATURES` when it is null, and a null signer must never be remembered as "can't install here".

**Android's own checks on install.** Android refuses an update whose signer isn't the installed app's (or one it rotated to), an update whose versionCode isn't higher, and an APK whose minSdk is above the phone's. Since Android 14 it also refuses apps targeting below API 23 (Maglev targets 36). These hold whatever the updater does; the updater's job is to not download what Android will refuse.

**versionCode.** Google Play caps it at 2,100,000,000; the platform says "any positive integer" and stores a 32-bit `versionCode` plus `versionCodeMajor` (read with `getLongVersionCode()` on API 28+). We stay under Play's cap so the same numbers work in every store.

**PackageInstaller.**
- `REQUEST_INSTALL_PACKAGES` plus the user's "Install unknown apps" switch let Maglev open a session.
- A commit answers `STATUS_PENDING_USER_ACTION` (show Android's confirm screen) or a final status: `SUCCESS`, `FAILURE_ABORTED` (you cancelled), `FAILURE_BLOCKED`, `FAILURE_CONFLICT`, `FAILURE_INCOMPATIBLE`, `FAILURE_INVALID`, `FAILURE_STORAGE`, `FAILURE_TIMEOUT`, `FAILURE`. Which one a signer mismatch maps to is unconfirmed.
- No confirm screen (`setRequireUserAction(USER_ACTION_NOT_REQUIRED)`, API 31) needs all of: the `UPDATE_PACKAGES_WITHOUT_USER_ACTION` permission (Maglev has it), the installer being the installer of record or the app updating itself, and the installed app's targetSdk meeting a floor that rises every year (API 36 needs targetSdk 34+; the next release needs 35+). The docs say to always be ready for `PENDING_USER_ACTION`.
- `setRequestUpdateOwnership` (API 34) is honoured only on the first install. Once another installer owns updates, Maglev's own updates need the user's confirmation. We found no evidence that the F-Droid client, Obtainium or Accrescent claim ownership; Maglev already leaves updates to them when they installed it (`InstallSource.kt`).

**APK size.** No platform limit for sideloaded APKs was found. GitHub limits each release file to under 2 GiB and a release to 1,000 files. An install needs room for the APK, the session's copy of it, and the extracted app.

**GitHub.**
- `digest` on release assets exists since June 2025 (SHA-256, computed by GitHub from the upload). It says the file is what was uploaded, not that we uploaded it.
- `GET /releases/latest` is the newest non-draft, non-prerelease release by `created_at`.
- List endpoints page at up to 100 per page; unauthenticated calls are limited to 60 an hour per IP.
- Release downloads answer `Range` requests with `206` (checked with curl; not documented as a guarantee).

**How others do it.**
- F-Droid signs its index with a repo key built into the client. The index carries each APK's hash, the app's signing key, a timestamp and the mirror list, so any mirror can serve it. It does not yet enforce an expiry.
- TUF, the reference design for update security, adds a version number to signed metadata so a client never accepts older metadata than it has seen, and an expiry so a frozen copy eventually stops being trusted.
- Obtainium relies on Android's same-signer check.

## Trust: what we believe, and why

### Two roots

1. **The APK signing certificate decides what can install.** Its SHA-256 is pinned in the app (`ReleaseSigner.RELEASE_CERTS`), and Android enforces the same thing on every update. The updater checks it before installing only so it never hands Android a file Android will refuse. Nothing else can widen this: the manifest never lists signers the app should accept.
2. **The update key decides what should install.** A new ECDSA P-256 key (`UPDATE_SIGNING_KEY`) signs the feed and every release's manifest. Its public half is pinned in the app, together with a second, backup public key whose private half is kept offline. This key can hide a release, pull one, or change its minSdk; it can never make a foreign or older APK install, because root 1 still holds.

### Why sign the metadata at all

Without a signature, anyone who can change what GitHub serves (a leaked token with write access to releases, a workflow compromise, a stale mirror or cache) can:

- **strand phones after they leave**: a fake "pulled" flag, a fake minSdk or a fake size, once remembered, hides a release for good (`TrustUnsigned.cfg`, 5 steps);
- **install a release we pulled**: swap the APK behind a release for another of our signed releases, and GitHub's digest matches the swap (`TrustGithubDigest.cfg`, 6 steps);
- **roll a phone back to an old view**: replay an old feed in which a release was not yet pulled (`TrustNoSerial.cfg`, 5 steps).

Signing also makes mirrors safe to use: a mirror can serve a signed feed but can't change it.

### Which key, which code

The source lists already use exactly this pattern: `lists/sources.json` is signed by `pages.yml` with `LISTS_SIGNING_KEY`, an **ECDSA P-256** key (not Ed25519), verified by `ListSignature.verify` with `SHA256withECDSA` from `java.security`, which works on every Android level Maglev supports, and the app applies only a higher `serial` (`utils/lists/check.ts`).

Recommendation: **reuse the code, not the key.** Generalise `ListSignature.verifyWith` to take a public key (it already does) and pin two update keys next to `ListKeys`. Use a separate key because:

- the lists key signs on every Pages deploy from `main`; the update key should sign only in the release workflow, inside a GitHub environment that requires the owner's approval (free on public repositories);
- a leak of one must not let anyone sign the other.

Ed25519 would need a library on Android below 13; ECDSA P-256 needs nothing.

### Anti-rollback

The feed carries `serial`, a number that only goes up (the release workflow uses `yyyymmddNN` in UTC, like `sources.json`). The app saves the highest serial it accepted and refuses a lower one. It keeps every "pulled" flag it ever accepted from a signed feed, for good: un-pulling a release means publishing a new one. `NoRollbackFeed` and `NeverInstallYanked` hold in `UpdateTrust.cfg`.

### What the app may remember

Only two things stick across checks, and both come only from trusted sources:

- **pulled releases**, only from a signed feed;
- **"can't install here"**, only when the bytes on disk were exactly the release's (SHA-256 matched the signed manifest) and then `verify` or Android refused them for a reason that doesn't change (minSdk, ABI, signer, `FAILURE_INCOMPATIBLE`, `FAILURE_INVALID`, `FAILURE_BLOCKED`). A cancelled install, a full disk, a network error or a mismatched download is never remembered (`TrustRememberAny.cfg`, `PickRememberTransient.cfg`, `LifeRememberTransient.cfg`). It is keyed by versionCode and cleared when the app is updated.

### Unsigned data

GitHub's API list and `digest` are still used, only for finding releases when no signed feed is reachable. A release found that way is installed only with a signed per-release manifest (each release carries one), and every APK check still runs. If no signed manifest is reachable at all (both update keys lost, or the signing step broken for good), the app falls back to tags and GitHub digests with every check on the APK itself, and writes nothing that sticks. That is the old behaviour, so even losing both keys doesn't strand anyone; it only costs the "know before downloading" guarantees.

### What this does not stop

- **Freezing**: someone who controls what GitHub serves can keep showing a phone the last signed feed it saw, hiding releases published after it, and so withhold a pull the phone hasn't seen yet. A newer genuine release it hides is not installed; an older one it shows was genuinely released by us. TUF stops this with an expiry; we recommend against an expiry for now (see [Decisions](#decisions)).
- **A stolen update key** lets someone hide or pull releases and change minSdk. It can't install anything we didn't sign. The backup key replaces it in the next release.
- **A stolen APK key** is the same disaster as for every Android app; the rotation lineage and a release that pins the new certificate are the only way out.

## The feed and the manifest

**Per release**, `maglev-update.json` and `maglev-update.json.sig` (base64 DER signature over the exact bytes):

```json
{
  "schema": 1,
  "versionName": "1.2",
  "publishedAt": "2027-01-10T12:00:00Z",
  "minSdk": 24,
  "requiresFromVersionCode": 0,
  "assets": [
    { "abi": "arm64-v8a",   "name": "Maglev-v1.2-arm64-v8a.apk",   "versionCode": 102004, "sha256": "…", "size": 41943040 },
    { "abi": "armeabi-v7a", "name": "Maglev-v1.2-armeabi-v7a.apk", "versionCode": 102001, "sha256": "…", "size": 39845888 },
    { "abi": "x86_64",      "name": "Maglev-v1.2-x86_64.apk",      "versionCode": 102003, "sha256": "…", "size": 42991616 },
    { "abi": "universal",   "name": "Maglev-v1.2-universal.apk",   "versionCode": 102000, "sha256": "…", "size": 115343360 }
  ]
}
```

- `versionCode`, `minSdk`, `abi` and `size` are read from each built APK (`aapt2 dump badging`, `apksigner`), never computed from the tag.
- `minSdk` is per release; per asset if it ever differs.
- `requiresFromVersionCode`: a stepping stone. A phone below it is offered the newest release it can take, which brings it up to the stone, and then this one.
- No `signers` field. The release guard checks each APK's certificate against the pinned list instead.
- Fields are only added. A reader ignores fields it doesn't know. `schema` goes up only for a change an old reader would misread; a reader skips a manifest whose schema it doesn't know.

**The feed**, `feed.json` and `feed.json.sig`:

```json
{
  "schema": 1,
  "serial": 2027011001,
  "generatedAt": "2027-01-10T12:05:00Z",
  "repositoryId": 1441873455,
  "feeds": ["https://github.com/Kaos599/Maglev/releases/download/update-feed/feed.json",
            "https://<pages site>/maglev/update/feed.json"],
  "releases": [ { "tag": "v1.2", "yanked": false, "manifest": { "…": "the release's manifest, verbatim" } } ]
}
```

- Every live release is listed, so one request covers all of them; no window.
- `feeds` lists where the next feed can be found. The Pages site is the host that already serves `lists/sources.json` (`SOURCES_URL` in `utils/lists/check.ts`). The app saves the list from the newest signed feed, so a repository move or a new mirror reaches phones through the feed itself.
- The workflow rebuilds it on every release and every "pull a release" run, from the signed per-release manifests, so the feed is never the only copy of anything.

## Check, pick, download, verify, install

One picker, in Kotlin, called by the background job and by the app through the native module. The steps below are what `ReleasePicking.cfg` and `UpdateLifecycle.cfg` check.

**Check.**
1. Fetch the feeds in the saved `feeds` list, in order, until one verifies with a pinned update key and has a serial at least the saved one. Downloads from `github.com` don't count against the API limit.
2. Otherwise, the paged API list by repository id (`GET /repositories/1441873455/releases?per_page=100`, following `Link: rel="next"` until a page holds nothing newer than the installed versionCode), with each candidate's signed `maglev-update.json`.
3. Otherwise, the last-resort path above (tags and digests). If nothing is reachable, the check failed: saved finds stay as they were and nothing is installed from them until a check succeeds.

**Pick.** Keep releases that are not drafts, not prereleases, not pulled (in the feed or in the saved list), with `minSdk <= Build.VERSION.SDK_INT`, with an asset for an ABI in `Build.SUPPORTED_ABIS` (falling back to universal) whose `versionCode` is higher than the installed one and not in "can't install here", and with `requiresFromVersionCode <= installed`. Offer the highest versionCode. Skip-this-version stores a versionCode too.

When the newest release overall needs a newer Android than this phone has, the card says so once: "Maglev 3.0 needs Android 9. This phone stays on 2.4, the last version for Android 7." The same text goes under "Up to date".

**Download.**
- Only when the manifest's size plus a margin (the session's copy and the extracted app; start with 2.5 × size) fits in free space (`StorageManager.getAllocatableBytes` on API 26+, `usableSpace` below).
- On its own only on an unmetered network; on mobile data only after a tap, and the button shows the size.
- One native download for the app and the job; a second caller for the same file joins it.
- `Range` resumes from the part on disk, with `If-Range` on the ETag so a changed file starts over. The part survives Maglev closing.
- The download stops at the manifest's size; there is no other cap, beyond refusing a manifest that says more than 2 GiB (GitHub's limit).

**Verify** (before every install, from every path: the card, auto install, the notification):
1. SHA-256 equals the signed manifest's (or, on the last-resort path only, GitHub's digest).
2. File size equals the manifest's.
3. Package name is `com.maglev`.
4. versionCode equals the manifest's for that asset and is higher than the installed one.
5. The APK's minSdk (`applicationInfo.minSdkVersion`, API 24+) is at most the phone's.
6. Its native libraries are for an ABI the phone supports (universal always passes).
7. Its signer lineage (`signingCertificateHistory`, else `apkContentsSigners`, else `GET_SIGNATURES` below 28 or when null) holds the installed copy's signer, and that signer is in the pinned list.
8. The release is still the pick and not pulled: a fresh check right before the session (`UpdateLifecycle.cfg`); if no check can be made, wait.

**Install.** Commit a session with `USER_ACTION_NOT_REQUIRED` where allowed; handle every status:

| Status | What Maglev does | Remembered as "can't install here"? |
|---|---|---|
| `PENDING_USER_ACTION` | Show Android's screen (or a notice when in the background). Keep the session id. | no |
| `SUCCESS` | Android restarts Maglev; `MY_PACKAGE_REPLACED` clears the folder, the finds and the cached list. | no |
| `FAILURE_ABORTED` (you cancelled) | Keep the file; offer Install again. | no |
| `FAILURE_STORAGE`, `FAILURE_CONFLICT`, `FAILURE_TIMEOUT`, `FAILURE` | Keep the file; say why; try again later. | no |
| `FAILURE_INCOMPATIBLE`, `FAILURE_INVALID`, `FAILURE_BLOCKED` with the release's exact bytes | Delete the file, remember its versionCode, pick again. | yes |

When a check sees the release pulled while Android's confirm screen is waiting, Maglev abandons that session (`abandonSession`), so a confirm screen left open for hours can't install a pulled release once Maglev knows (`LifeTrustSaved.cfg` shows the version that doesn't).

## Scaling: what we can change later without stranding anyone

### Version numbers

- **Tag grammar.** The new updater never reads the tag; the manifest's versionCode decides. Tags can become anything, but only once 0.23 to 1.1.2 are dropped (see [Migration](#migration-every-generation-already-installed)); until then every normal release keeps `v<major>.<minor>[.<patch>]`.
- **Headroom.** versionCode = (major × 10,000 + minor × 100 + patch) × 10 + ABI digit. Play's cap of 2,100,000,000 allows major up to 20,999. No change needed.
- **minor or patch reaching 100.** `bump-version.js` refuses it today and says to bump the next part up. Keep that: 1.99 is followed by 2.0.
- **2.0** is just a higher number. **Calendar versions** (`2027.1`) fit: 2027 × 10,000 × 10 = 202,700,000. A **fourth part** or `yyyymmdd` doesn't fit this formula; it would need a new formula whose first value is above every code ever shipped, which the release guard checks.
- **Betas.** The new updater compares versionCodes, so a beta build with a non-numeric versionName updates normally.

### APK size

The new updater has no fixed cap: it trusts the signed size, checks free space, refuses above 2 GiB, resumes, and asks before using mobile data. The 150 MB cap stays a hard release check for as long as 0.23 to 1.1.2 can see a release, with a warning at 135 MB. When the universal APK can't stay under it, see [Migration](#migration-every-generation-already-installed).

### minSdk

The new updater offers the newest release this phone can install and tells the user they are on the last version for their Android. Never pull the newest release for a given minSdk. Old updaters (0.23 to 1.1.2) can't read minSdk, so a raise must be invisible to them; see [Migration](#migration-every-generation-already-installed).

### ABI

The new updater picks by the manifest's `abi` field against `Build.SUPPORTED_ABIS`, not by the versionCode's last digit, so a new ABI (riscv64) just needs a new digit and a new asset. Old updaters keep finding their own ABI's asset by name.

### Signer rotation

Rotate with `apksigner rotate` and sign with `--lineage`, keeping the default `--rotation-min-sdk-version` (33): phones on 24 to 32 keep seeing the original key, 33+ see the new one with the old one in its history. Before the first release signed with the new key, ship a release that pins both certificates. `verify` already accepts a lineage that holds the installed signer, and `TrustPinExact.cfg` shows why it must keep reading the lineage. A lost key with no lineage can't be fixed by any updater; the app should say "reinstall needed" once instead of failing daily (the "can't install here" memory does that).

### Repository moves and outages

The API is called by repository id, which survives renames and transfers. The signed feed's `feeds` list tells phones where the next feed lives, so moving the feed is a release like any other. The Pages mirror covers a blocked or down `github.com` release host for the feed; APKs still come from GitHub releases, so a long GitHub outage delays updates but strands no one. `PickFeedOnly.cfg` shows why the API fallback must stay.

### Stepping stones

`requiresFromVersionCode` in the manifest. The picker skips a release whose stone this phone hasn't reached and offers the newest release below it instead. The release workflow refuses to pull a stone.

## Decisions

### 1. Where the feed lives

| Option | Pros | Cons |
|---|---|---|
| A. Asset on a fixed `update-feed` prerelease, written by the release workflow | No new host; pulling a release is one workflow run, minutes; 0.23 to 1.1.2 ignore it | The asset is replaced in place (delete, upload), so for a moment there is none; anyone with release write access can delete it |
| B. File on `main`, served from `raw.githubusercontent.com` | Reviewed and versioned | Pulling a broken release waits for a pull request into `main` and its CI; a new allowed host |
| C. GitHub Pages, next to `lists/sources.json` | Already a host the app reads, already a signing step in `pages.yml` | Deploys only from `main`, so it lags a release |

**Recommendation: A as the primary, C as a signed mirror.** With the feed signed, where it lives decides only speed and availability, not trust. A is the fastest way to pull a release. C is filled by `pages.yml`, which copies `feed.json` and its signature from the `update-feed` release; the release workflow and the "pull a release" run trigger `pages.yml` when they finish. The app accepts whichever verified copy has the higher serial. While A is being replaced, C answers.

### 2. One native picker or two copies

**Recommendation: one, in Kotlin, used by the app and the job.** `PickDrift.cfg` is the real risk of two copies. The cost is that the release guard can't run Kotlin in Node. The guard keeps a small JavaScript version of the schema-1 rules in `scripts/update-manifest.js` and runs each release's manifest through it for every (minSdk, ABI) pair; for 0.23 to 1.1.2 it keeps loading each tag's `check.ts`, as today. A guard that disagrees with the Kotlin picker gives a wrong guard answer, not a wrong update on a phone. The 1.1.2 TypeScript picker stays in the app only until the native one ships.

### 3. A mirror

**Recommendation: yes, the Pages mirror above, for the feed only.** It costs nothing, and because the feed is signed, a mirror can delay but not lie. APKs are not mirrored: 40 to 115 MB per ABI per release would outgrow Pages' size limits, and a GitHub outage that long is a delay, not a strand.

### 4. Ed25519 or ECDSA

**ECDSA P-256 with the existing `ListSignature` code, and a new key.** See [Which key](#which-key-which-code).

### 5. Feed expiry

**Recommendation: no expiry in the first version.** An expiry stops freezing, but it means a scheduled workflow must re-sign the feed every few days, and GitHub turns scheduled workflows off after 60 days without repository activity. If that ever happens, every phone would treat the feed as expired. The cost of no expiry is small: a frozen phone can only be kept from newer releases, or shown a release we pulled after it last checked, and only by someone who already controls what GitHub serves. Revisit if a nightly channel or a second maintainer appears.

## Migration: every generation already installed

| Generation | What it needs from every release | How it moves on |
|---|---|---|
| 0.23 to 1.0 (latest only) | The latest mark on a plain `v<major>.<minor>` release they can install, under 150 MB, same asset names | They install the newest plain feature release, which carries the new updater |
| 1.1 to 1.1.2 (20 newest) | Plain tags, same asset names, under 150 MB, versionCode up, a normal release in every 20, no minSdk raise they can see | They install the newest plain release, which carries the new updater |
| The new updater | A signed feed or signed manifests | Itself |

The first release with the new updater is the **stepping stone** for everyone: a plain `v<major>.<minor>` tag with the latest mark, under 150 MB, minSdk unchanged. From then on:

- **minSdk raise.** Publish the release that raises minSdk with a tag 0.23 to 1.1.2 can't read (for example `v3.0.0-a26`, not a prerelease), without the latest mark. Old updaters never see it, so none of them downloads it every day (`PickTodayMinSdk.cfg` shows what happens otherwise, even with every guard on). Phones still on an old updater keep getting the plain stepping stone first, then the new updater takes them the rest of the way. The latest mark stays on the newest plain release.
- **APK over 150 MB.** Same move: the release that crosses 150 MB uses a tag old updaters can't read. A universal install on 1.1.2 then still finds the stepping stone (under 150 MB) and moves to the new updater from there.
- **A new tag scheme.** Same.
- **Dropping a generation.** When the owner decides 0.23 to 1.1.2 are no longer worth the promises, the release notes of the release that drops them say so, and the guard stops checking them. Until then the release guard checks every one of them on every release.

## Release workflow checks

In `.github/workflows/release-apk.yml`, before anything is published:

1. **Size**: every APK at most 150 MB while 0.23 to 1.1.2 can see the release (fail), warn at 135 MB; never over 2 GiB.
2. **versionCode**: read from each APK with `aapt2 dump badging`; higher than every APK of every earlier release (all ABIs), and under 2,100,000,000.
3. **minSdk**: read from each APK; fail when it is above the previous release's unless the `allow_minsdk_raise` input is set and the tag is one old updaters can't read.
4. **Signer**: each APK's certificate (and lineage) is in the pinned list of the app it contains and of the previous release.
5. **Manifest**: build `maglev-update.json` from the APKs, sign it in the `release-signing` environment (owner approval), verify the signature with the public key pinned in the app being released.
6. **Feed**: rebuild `feed.json` from every release's signed manifest plus the pulled flags, raise `serial`, sign, verify.
7. **Draft first**: create the release as a draft, upload every asset, the manifest and the signatures, check them through the API, then publish, then replace the feed, then trigger `pages.yml`.
8. **Reach**: `scripts/check-updater-reach.js` loads every updater since 0.23 from its tag, not only the previous one, and checks the release about to be published with its real asset list, sizes and versionCodes; reads each tag's `MAX_BYTES` from its `AppUpdater.kt`; fails when the 20 newest releases after this one would hold no normal release 1.1 to 1.1.2 can read; and runs the schema-1 rules for the new updater for every (minSdk, ABI) pair. `--simulate <tag> [--size N] [--min-sdk N]` runs the same checks on a made-up release, so a pull request that changes versioning shows which installed versions it would strand before anyone tags anything. CI runs `--simulate` on pull requests that touch `scripts/bump-version.js`, `plugins/withAbiSplits.js`, `utils/update/`, the update Kotlin or `release-apk.yml`.
9. **Pull a release** (`workflow_dispatch` with the tag): mark it a prerelease (1.1 to 1.1.2 skip it); move the latest mark to the newest plain `v<major>.<minor>` release left and check `/releases/latest`; set `yanked: true` in a new signed feed. Refuse to pull the newest release some minSdk can install, or a stepping stone, unless a replacement is named.

## Implementation plan

**Phase 0: guards that protect what is already installed. No app change.**
- `release-apk.yml`: the 150 MB check on every APK (fail) with the 135 MB warning; versionCode monotonic across all ABIs; minSdk not raised.
- `check-updater-reach.js`: every updater since 0.23, real assets, per-tag `MAX_BYTES`, the 20-release window, `--simulate`, and the CI job on versioning pull requests.
- `AGENTS.md`: the policy below.
- Models: `PickTodayGuarded.cfg` shows what these guards leave open for 1.1.2 (a pulled release from a saved find), and `PickTodayMinSdk.cfg` why minSdk must not rise before phase 3.

**Phase 1: signed metadata, still no app change.**
- New `UPDATE_SIGNING_KEY` and backup key; the `release-signing` environment.
- `scripts/update-manifest.js`: build, sign, verify a manifest; build the feed.
- The workflow publishes `maglev-update.json` and its signature on every release, and the `update-feed` release with `feed.json`; `pages.yml` mirrors it; draft-then-publish; "pull a release".
- Old updaters ignore all of it, so it can run for several releases before any app reads it, and the files can be checked by hand.

**Phase 2: the new updater (one release, the stepping stone).**
- Kotlin: one picker (feed, paged API, last resort), the free-space check, `If-Range`, the full `verify`, every install status, "can't install here", the pulled list, abandoning a waiting session, the "last version for Android N" text. `ListSignature` generalised; update keys pinned.
- JS: `utils/update/` calls the native picker; saved finds rechecked before install; skip by versionCode.
- Models: `ReleasePicking.cfg`, `UpdateTrust.cfg` and `UpdateLifecycle.cfg` become "what the code does"; `AppUpdater.cfg` stays as the record of 1.1.2.
- Phone checks: see "On a phone" in the models' README.

**Phase 3: freedom.** After the stepping stone has been out long enough (the owner decides; the release guard reports how many releases old updaters are behind), releases may raise minSdk, cross 150 MB or change the tag scheme, using the migration moves above.

## Policy for AGENTS.md

The part that is true today is already in `AGENTS.md` under "Never strand an installed app". After phase 2 ships, add:

- A release always carries a signed `maglev-update.json`, and the feed is rebuilt and signed. The workflow refuses a release without them.
- Manifest fields are only added, never renamed or removed. A change an old reader would misread raises `schema`, and the previous schema's manifest is published next to it for as long as any updater that reads it is supported.
- To pull a release, run "pull a release". Never delete a release that is the newest one some minSdk can install, or a stepping stone. A pull is never undone; publish a new release instead.
- Raising minSdk, crossing 150 MB, or a new tag scheme: only with a tag 0.23 to 1.1.2 can't read, while the latest mark stays on the newest plain release.
- The update key signs only in the release workflow, behind the owner's approval. Its backup stays offline.

## Not settled

- **Developer verification.** Whether Android's developer verification (from September 2026 in some markets, 2027 everywhere) blocks or adds a step to updates Maglev installs itself, and which new `PackageInstaller` status it returns. If it blocks them, a registration step is needed that may not be free. The design treats such a refusal as "refused here" or "failed for now" depending on its status; the right mapping needs the final docs and a phone on the new Android.
- **Archive signers on API 28 to 32.** Whether `getPackageArchiveInfo` really returns a null `signingInfo` for downloaded APKs on some phones. The fallback to `GET_SIGNATURES` covers it either way; a phone check on Android 9 to 12 would tell.
- **Which status a signer mismatch returns** (`FAILURE_CONFLICT` or `FAILURE_INCOMPATIBLE`). Both are handled the same here.
- **How long the stepping stone must be out** before phase 3. A product call, not a design one.
- **The latest mark after a minSdk raise.** Keeping it on the newest plain release keeps 0.23 to 1.0 working, but GitHub's release page then shows an older release as "Latest". The site and README can link to the newest release directly.
- **Expiry.** Recommended against for now; see decision 5.

## Sources

- APK Signature Scheme v2: https://source.android.com/docs/security/features/apksigning/v2
- APK Signature Scheme v3 (rotation, lineage, pre-28 behaviour): https://source.android.com/docs/security/features/apksigning/v3
- APK Signature Scheme v3.1: https://source.android.com/docs/security/features/apksigning/v3-1
- apksigner (`rotate`, `--lineage`, `--rotation-min-sdk-version`): https://developer.android.com/tools/apksigner
- `PackageInfo` (signingInfo, signatures, getLongVersionCode): https://developer.android.com/reference/android/content/pm/PackageInfo
- `SigningInfo`: https://developer.android.com/reference/android/content/pm/SigningInfo
- `PackageManager` (GET_SIGNING_CERTIFICATES, hasSigningCertificate, getPackageArchiveInfo): https://developer.android.com/reference/android/content/pm/PackageManager
- `PackageInstaller` status codes: https://developer.android.com/reference/android/content/pm/PackageInstaller
- `PackageInstaller.SessionParams` (setRequireUserAction, setRequestUpdateOwnership): https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams
- App update ownership: https://source.android.com/docs/setup/create/app-ownership
- API 36.1 PackageInstaller changes: https://developer.android.com/sdk/api_diff/36.1-incr/changes/android.content.pm.PackageInstaller
- Developer verification: https://android-developers.googleblog.com/2026/03/android-developer-verification.html
- Versioning (versionCode limit, minSdk): https://developer.android.com/studio/publish/versioning
- Android 14 minimum targetSdk for installs: https://developer.android.com/about/versions/14/behavior-changes-all
- GitHub release limits: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
- GitHub release assets (`digest`): https://docs.github.com/en/rest/releases/assets and https://github.blog/changelog/2025-06-03-releases-now-expose-digests-for-release-assets/
- GitHub releases API (`latest`, pagination): https://docs.github.com/en/rest/releases/releases
- GitHub rate limits: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- F-Droid security model: https://f-droid.org/docs/Security_Model/
- The Update Framework specification: https://theupdateframework.io/specification
- Obtainium: https://github.com/ImranR98/Obtainium
- Report of null archive `signingInfo` (unofficial): https://coderapp.vercel.app/answer/71415929
