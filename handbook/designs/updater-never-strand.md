# Never strand an installed app

Status: built for 1.2, the stepping stone. The release side (phases 0 and 1) is built: the guards, the signed manifest, "Pull a release" and the F-Droid repo changes; drafting superseded releases is in the workflow but off. The app side (phase 2) is built too (`update/UpdatePicker.kt` and its neighbours). The owner approved the simpler design (one signed manifest per release, no feed); the models check it. The open questions were decided on 2026-11-30 (see [Decisions](#decisions)). Drafting superseded releases is approved but switched on only after the fork test passes.

Goal: every version of Maglev we ship from now on keeps finding an update it can install, whatever we change later: the tag shape, the version scheme, the latest mark, the APK names and sizes, the minimum Android version, the signing key, or the repository's name. A release we pull because it is broken stops being offered, everywhere. Nobody who can change what GitHub serves, but holds none of our keys, can make a phone install bytes we didn't release, install a release it knows we pulled, or leave it stuck after they stop.

"Stranded" means one of two things:

1. GitHub holds a release this phone can install, and the updater offers nothing. The user stays on the old version until they notice and update by hand.
2. The updater offers a release that will never install (Android refuses it, or the updater's own checks do), and offers it again the next day. Nothing newer that would work is shown.

The models are in [specs/app-updater/](../../specs/app-updater/README.md): `Migration.tla` (every installed generation onto the new updater), `ReleasePicking.tla` (which release, reading manifests that may be missing), `UpdateTrust.tla` (deleted files, cleared flags, swapped bytes, a lost key), `UpdateLifecycle.tla` (one release from check to install), next to `AppUpdater.tla` (1.1.2 as shipped).

## Contents

1. [Who is out there](#who-is-out-there)
2. [Audit: what happens today](#audit-what-happens-today)
3. [What Android and GitHub actually do](#what-android-and-github-actually-do)
4. [The manifest](#the-manifest)
5. [Trust: what we believe, and why](#trust-what-we-believe-and-why)
6. [Check, pick, download, verify, install](#check-pick-download-verify-install)
7. [Legacy guards](#legacy-guards)
8. [Migration and the legacy horizon](#migration-and-the-legacy-horizon)
9. [Scaling: what we can change later](#scaling-what-we-can-change-later)
10. [Other channels: the F-Droid repo and Obtainium](#other-channels-the-f-droid-repo-and-obtainium)
11. [Release workflow](#release-workflow)
12. [Implementation plan](#implementation-plan)
13. [Policy for AGENTS.md](#policy-for-agentsmd)
14. [Decisions](#decisions)
15. [Not settled](#not-settled)
16. [Sources](#sources)

## Who is out there

Every generation of the updater stays installed somewhere, and none of them can be changed after the fact.

| Installed | Reads | Can see a release when | Limits baked in |
|---|---|---|---|
| 0.x betas before 0.23 | nothing | never | No in-app updater. |
| 0.23 to 1.0 | `GET /repos/Kaos599/Maglev/releases/latest` | it is the one `/releases/latest` returns: not a draft, not a prerelease, newest by `created_at` among those, holding the latest mark; and its tag matches `^v(\d+)\.(\d+)$` | APK `Maglev-<tag>-<abi>.apk` with a `sha256:` digest, at most 150 MB (`MAX_BYTES` in every tag's `AppUpdater.kt`). No minSdk check. |
| 1.1 to 1.1.2 | `GET /repos/Kaos599/Maglev/releases?per_page=20` | it is among the 20 newest releases that an unauthenticated list shows (drafts never are; prereleases are, and take a place; the rolling `beta` prerelease takes one for good, so 19 are left), it is not a prerelease, and its tag matches `^v(\d+)\.(\d+)(\.\d+)?$` | Same asset name, digest and 150 MB cap. No minSdk check. 1.1.2 adds the daily background job and the signer check. |
| the stepping stone and later | `GET /repositories/1441873455/releases?per_page=100`, paged, plus each release's signed `maglev-update.json` | it is not a draft or a prerelease, has a verified manifest, and isn't in any pulled list it has seen | none of the above |

"Plain tag" below means a tag 0.23 to 1.1.2 can read: `v<major>.<minor>` or `v<major>.<minor>.<patch>`. "Legacy-visible" means some old generation can see it by the table above.

## Audit: what happens today

Line numbers are on `dev` at 51ccbda. "JS" is `utils/update/check.ts` (the app's check). "Kotlin" is `modules/maglev-engine/android/src/main/java/com/maglev/engine/update/` (the background job, plus the native download and install shared by both).

Severity: **high** can strand people with something we are likely to do; **medium** strands people only after a specific change we might make; **low** costs a delay or data but recovers on its own.

### Ranked: the real stranding risks

1. **The universal APK is 110 MB and every shipped updater refuses anything over 150 MB.** `AppUpdater.kt:36` (`MAX_BYTES = 150L * 1024 * 1024`), enforced at `:129`, `:216` and `:228`. The same cap is in 1.0 and 1.1. The universal APK went from 53 MB (0.33) to 110 MB (1.0) in one release. One more jump like that and every phone that installed the universal APK, on any version from 0.23 to 1.1.2, gets `UPDATE_INVALID` every day, forever. No later code can fix it for them, and no release check stops it today. Model: `MigRelative.cfg` shows the same class of bug for a guard that only compares with the previous release. **High, cannot be fixed afterwards.**
2. **A release that needs a newer Android is offered anyway, and then nothing else is.** Neither picker knows a release's minSdk (`check.ts:108-126`, `ReleasePicker.kt:100-110`), and `verify` doesn't check it (`AppUpdater.kt:340-353`). When an Expo or React Native upgrade raises minSdk from 24, an Android 7 phone is offered the new release, downloads it, and Android refuses it. The next check picks the same release. Model: `MigRelative.cfg`, `NeverOfferUninstallable` breaks in 3 steps. **High once minSdk moves.**
3. **Any change to the tag shape makes the release invisible.** `check.ts:58` and `ReleasePicker.kt:17` accept only `^v(\d+)\.(\d+)(?:\.(\d+))?$`. The release guard checks only the previous tag's updater (`scripts/check-updater-reach.js:196-205`). Model: `MigNoDrafts.cfg` and `MigUiLatest.cfg` show how a new tag shape strands 1.1.2 and 1.0. **High if the scheme ever changes.**
4. **"Newer" is decided by the tag, but Android decides by versionCode.** `isNewer` compares tags (`check.ts:70-77`, `ReleasePicker.kt:69-75`); Android compares versionCode (`AppUpdater.kt:347`). The scheme `major*10000 + minor*100 + patch` (`scripts/bump-version.js:54`) is guarded only by `bump-version.js:27-28`. **Medium.**
5. **A pulled release still installs from a saved find.** `restoreAvailable` (`utils/update/index.ts:358-364`) re-offers a saved `available` with only `isNewer` and the skipped version checked; the saved `pending` file installs after `verify`, which knows nothing about pulls; the job's saved find does the same (`UpdateCheckWorker.kt:229-235`). Model: `LifeTrustSaved.cfg`, `NeverInstallYanked` breaks in 8 steps. No release guard can fix this for 1.1.2. **Medium.**
6. **A release Android refuses on this phone is downloaded again every day.** Nothing remembers a failed install. Today's causes: the 150 MB cap, a minSdk raise, a versionCode that didn't go up, a different signer after a lost key, and refusals no metadata predicts (Play Protect, a phone maker's install policy). Model: `PickNoMemory.cfg` (4 steps) and `LifeNoMemory.cfg` (8 steps), `NoDailyLoop`. **Medium.**
7. **The SHA-256 the app checks comes from GitHub, not from us.** The digest is whatever GitHub computed over whatever was uploaded (`check.ts:100-102`). Anyone with write access to releases (a leaked token, a compromised workflow) can replace an APK with another of our genuinely signed releases, for example one we pulled, and it passes every check: digest, signer, higher versionCode. Model: `TrustGithubDigest.cfg`, `NeverInstallUnverified` breaks in 6 steps. Android's signer check still stops anything not signed by us. **Medium.**

### Everything else checked

| Case | What happens today | Severity | Strands? |
|---|---|---|---|
| 1.10 vs 1.9, 1.2 vs 1.2.0 | Numeric per part (`check.ts:70-77`); a missing patch is 0 (`:59`). Correct. | none | no |
| Suffixed prereleases (`-beta`, `-rc`) | Tag rejected and `prerelease: true` skipped (`check.ts:111`). But the installed version itself must stay numeric: on a version like `1.3.0-beta1`, `parseVersion` (`:63-67`) returns null and a beta build never updates. | medium (if betas ship) | yes, for the beta build |
| Calendar versions | `v2027.1` parses; its versionCode 20,270,100 × 10 fits. `yyyymmdd` as one number overflows 2,100,000,000 after × 10. | medium | yes, if chosen |
| More than 20 releases between checks | Only a run of 20 releases this phone can't take hides the last good one; with the rolling `beta` prerelease in the repo, a run of 19. Model: `MigNoDrafts.cfg`, `MigBetaUncounted.cfg`. | medium | yes |
| Latest mark misuse | Matters only to 0.23 to 1.0. A release made by hand in the GitHub UI gets the mark by default. Model: `MigUiLatest.cfg`, 2 steps. | low | until the next feature release |
| Asset names | Hard-coded `Maglev-${tag}-${abi}.apk` (`check.ts:98`, `ReleasePicker.kt:85`). A rename, dropping the universal APK, or GitHub dropping `digest` hides the release. | medium | yes |
| ABI digit | `versionCode % 10` → ABI (`check.ts:15`, `ReleasePicker.kt:16`, `plugins/withAbiSplits.js`). A new ABI digit, or an unreadable versionCode, gives no update. | low today | yes |
| Key rotation | `ReleaseSigner.RELEASE_CERTS` has one digest (`ReleaseSigner.kt:29-31`). `verify` (`AppUpdater.kt:350-351`) accepts an APK whose lineage holds the installed signer, so a planned rotation works. A refactor that compares the APK's current signer with the built-in list breaks after rotation. A lost key (no lineage) means Android refuses every update; today the phone downloads and fails daily. | low | lost key only |
| Archive signers unreadable | `verify` reads `signingInfo` of the downloaded archive. A null `signingInfo` (reported on some phones for archives; `signingCertificateHistory` is null for multi-signer APKs) gives "different signer", every day. | low | yes, on such phones |
| Update ownership | `setRequestUpdateOwnership(true)` is called on every install (`AppUpdater.kt`), but Android honours it only on the first install of a package; on an update it does nothing. Harmless, but it doesn't do what the comment says. | none | no |
| Repo rename or transfer | URLs name `Kaos599/Maglev`. GitHub redirects a moved repository until someone creates a new one at the old name. | low | only if the old name is reused |
| Rate limit | 60 unauthenticated API requests an hour per IP. `ReleaseFeed.kt:94-98` waits for the reset. | low | delay only |
| API outage or `api.github.com` blocked | One source, no fallback. | low | delay only, but forever where blocked |
| Stepping stone | No concept. | medium (if we need one) | could corrupt data rather than strand |
| JS and Kotlin pickers disagree | A line-by-line copy kept in step by hand (`ReleasePicker.kt:6-11`). | medium | for the job's notices |
| Downgrade | `verify` refuses a versionCode that isn't higher (`AppUpdater.kt:347`). Android refuses too. | none | no |
| Release seen half-uploaded | The workflow publishes the release, then uploads assets. A check in between sees no asset. | low | no, next check |
| A release that breaks the updater | If a release breaks both the JS and the Kotlin updater, those phones are stranded on it. | medium | yes |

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

## The manifest

Every release carries one file, `maglev-update.json`, and its signature `maglev-update.json.sig` (base64 of the DER ECDSA signature over the file's exact bytes):

```json
{
  "schema": 1,
  "tag": "v1.3",
  "versionName": "1.3",
  "versionCode": 10300,
  "publishedAt": "2027-01-10T12:00:00Z",
  "minSdk": 24,
  "requiresFromVersionCode": 0,
  "assets": [
    { "abi": "arm64-v8a",   "name": "Maglev-v1.3-arm64-v8a.apk",   "versionCode": 103004, "sha256": "…", "size": 41943040 },
    { "abi": "armeabi-v7a", "name": "Maglev-v1.3-armeabi-v7a.apk", "versionCode": 103001, "sha256": "…", "size": 39845888 },
    { "abi": "x86_64",      "name": "Maglev-v1.3-x86_64.apk",      "versionCode": 103003, "sha256": "…", "size": 42991616 },
    { "abi": "universal",   "name": "Maglev-v1.3-universal.apk",   "versionCode": 103000, "sha256": "…", "size": 115343360 }
  ],
  "pulled": [
    { "versionCode": 10201, "tag": "v1.2.1" }
  ]
}
```

- `versionCode` (top level) is the base code, `major × 10,000 + minor × 100 + patch`. Each asset's `versionCode` is the APK's own code, base × 10 + ABI digit. Both, the `minSdk`, the `abi` and the `size` are read from the built APKs (`aapt2 dump badging`), never computed from the tag.
- `requiresFromVersionCode` is a **base** code. The phone compares it with its installed versionCode divided by 10 (rounded down), so the ABI digit never decides.
- `pulled` lists every release ever pulled, by base versionCode and tag. It only grows.
- No `signers` field. What may install is decided by the certificate pinned in the app, never by the manifest.
- Fields are only added. A reader ignores fields it doesn't know and skips a manifest whose `schema` it doesn't know.

There is no feed, no serial, no `update-feed` release and no mirror.

## Trust: what we believe, and why

### Two roots

1. **The APK signing certificate decides what can install.** Its SHA-256 is pinned in the app (`ReleaseSigner.RELEASE_CERTS`), the APK's rotation lineage is read, and Android enforces the same thing on every update, together with a higher versionCode. The models leave out these two Android rules as invariants because they hold in every design; the updater checks them first only so it never downloads what Android will refuse.
2. **The update key decides what should install.** A new ECDSA P-256 key signs every manifest. The app pins its public half and a backup public key whose private half is kept offline; when the main key is lost, the backup signs from the next release. This key can hide a release, pull one, or change its minSdk; it can never make a foreign or older APK install.

The verify code is the one the source lists already use, `SHA256withECDSA` from `java.security` (every Android level Maglev supports), in `UpdateManifest.verify`: it checks the file's exact bytes, where `ListSignature.verifyWith` checks text. `lists/sources.json` is signed with ECDSA P-256 too, not Ed25519. The update key is separate from `LISTS_SIGNING_KEY`, so a leak of one doesn't let anyone sign the other. How the key is held (a tag ruleset and an environment that needs the owner's approval) is being set up separately; this design only needs "the update key signs only in the release workflow".

### Pulls

A pull does two things at once:

- it marks the release a prerelease on GitHub, which 1.1 to 1.1.2 and the new updater both skip right away;
- it adds the release to `pulled` in every manifest signed from then on.

The phone keeps the union of the `pulled` lists from every verified manifest it has ever seen, for good. Between a pull and the next release, the prerelease flag is all the phone has; it is not signed, so it is used only to **skip** a release, never to install one. A check that sees the flag on a newer release also takes away what the phone holds for it (the saved find, its file, a confirm screen still waiting), and saves nothing (`LifeFlagOnlySkips.cfg`, 9 steps). Un-pulling a release means publishing a new one.

Taking only the newest manifest's list is not enough: someone who deletes that manifest and clears the flag brings a pulled release back (`TrustNonSticky.cfg`, 10 steps).

### What sticks

Only two things are saved across checks:

- **pulled releases**, only from verified manifests;
- **"can't install here"**, only when the bytes on disk were exactly the release's (SHA-256 matched the signed manifest) and then `verify` or Android refused them for a reason that doesn't change (minSdk, ABI, signer, `FAILURE_INCOMPATIBLE`, `FAILURE_INVALID`). A cancelled install, a full disk, `FAILURE_BLOCKED`, a network error or a mismatched download is never remembered (`PickRememberTransient.cfg`, `LifeRememberTransient.cfg`, `LifeBlockedForGood.cfg`). It is keyed by versionCode and cleared when the app is updated.

Believing unsigned manifests would let a fake "pulled" entry, a fake minSdk or a fake size stick after the attacker is gone (`TrustUnsigned.cfg`, 5 steps).

### The unsigned fallback

GitHub's API list, tags and `digest` field are not signed by us. The exact rule:

- **Never automatic.** The new updater never installs anything found only through tags and GitHub digests on its own. If no verified manifest offers anything, the check offers nothing and says why ("Couldn't verify the update information").
- **By hand only**: Settings > Updates > "Check GitHub without the update signature", behind a warning. It reads plain tags only, runs every APK check (pinned signer and lineage, package, versionCode above the installed one, minSdk, ABI, the release not in the pulled list), uses GitHub's digest for the SHA-256, and **writes nothing that sticks**: no pulled list, no "can't install here", no skip.
- **A crash backup.** The stepping stone and the three releases after it also keep 1.1.2's list reader. It runs on its own only when the new picker throws (a bug in it), never when it simply finds nothing, under the same rules as the manual path. A malformed or hostile manifest must make the new picker find nothing, never throw. The fourth release after the stone removes it.

Decided: never automatic, full stop. The model showed that even the time before a phone's first accepted manifest is not safe: someone who deletes every manifest before that first check could feed it a swapped APK through the fallback (`TrustFirstCheckFallback.cfg`, 7 steps, the same as `TrustAutoFallback.cfg`). Every phone that runs the new updater got it from a release that carried a signed manifest, so this loses nothing. Rejected: "automatic until the first signed manifest is accepted".

If both update keys are lost, phones on the new updater find nothing until you use the manual path, and a release that pins a new update key, installed by hand or through the manual path, brings them back. `TrustNoBackupKey.cfg` (3 steps) shows why the backup key exists.

### What this does not stop

- **Withholding a pull the phone hasn't seen yet.** Someone who controls what GitHub serves can clear the prerelease flag and delete every manifest signed after the pull. A phone that never saw any of those manifests can then install the pulled release, which is still a release we built and signed. There is no expiry to stop this; it needs write access to our releases.
- **A stolen update key** lets someone hide or pull releases and change minSdk. Nothing installs that we didn't sign.
- **A stolen APK key** is the same disaster as for every Android app.

## Check, pick, download, verify, install

One picker, in Kotlin, used by the background job and by the app through the native module. `ReleasePicking.cfg` and `UpdateLifecycle.cfg` check these steps.

**Check.** `GET /repositories/1441873455/releases?per_page=100` (the id survives renames and transfers), following `Link: rel="next"` until a page holds nothing newer than the installed versionCode. For each release newer than the installed one, newest first, fetch `maglev-update.json` and its signature from the release's download URL (on `github.com`, not counted against the API limit) and verify it with a pinned key. A missing manifest, a bad signature, a manifest whose `tag` or `versionCode` doesn't match the release, or a schema it doesn't know: that release is skipped and the next one is read (`PickNewestOnly.cfg` shows why the newest one alone is not enough). Add every verified manifest's `pulled` list to the saved list.

**Pick.** Keep releases that are not drafts and not prereleases (the flag only skips), not in the saved pulled list, with `minSdk <= Build.VERSION.SDK_INT`, with an asset for an ABI in `Build.SUPPORTED_ABIS` (else universal) whose `versionCode` is above the installed one and not in "can't install here", and with `requiresFromVersionCode <= installed / 10`. Offer the highest. Skip-this-version stores a versionCode.

When the newest release needs a newer Android than this phone has, the card says so once: "Maglev 3.0 needs Android 9. This phone stays on 2.4, the last version for Android 7."

**Download.** Only with the manifest's size times 2.5 free (the APK, the session's copy and the extracted app; `StorageManager.getAllocatableBytes` on API 26+); on its own only on an unmetered network; on mobile data only after a tap that shows the size; one native download for app and job; `Range` resume with `If-Range` on the ETag; stop at the manifest's size; refuse a manifest that says more than 2 GiB (GitHub's limit per file).

**Verify**, before every install, from every path:
1. SHA-256 and size equal the signed manifest's.
2. Package name is `com.maglev`.
3. versionCode equals the manifest's for that asset and is above the installed one.
4. minSdk (`applicationInfo.minSdkVersion`) is at most the phone's; the native libraries suit one of its ABIs.
5. The signer lineage (`signingCertificateHistory`, else `apkContentsSigners`, else `GET_SIGNATURES` below API 28 or when null) holds the installed copy's signer, which is in the pinned list.
6. A fresh check right before the session: the release is still the pick and not pulled. If no check can be made, wait.

**Install.** Commit with `USER_ACTION_NOT_REQUIRED` where allowed.

| Status | What Maglev does | "Can't install here"? |
|---|---|---|
| `PENDING_USER_ACTION` | Show Android's screen (a notice in the background). Keep the session id. | no |
| `SUCCESS` | Android restarts Maglev; the folder and saved finds are cleared. | no |
| `FAILURE_ABORTED` (you cancelled) | Keep the file; offer Install again. | no |
| `FAILURE_STORAGE`, `FAILURE_CONFLICT`, `FAILURE_TIMEOUT`, `FAILURE` | Keep the file; say why; try again later. | no |
| `FAILURE_BLOCKED` | Keep the file; say Android blocked it. "Install automatically" tries again at most twice; after that only your tap installs (`LifeRetryForever.cfg`). | no |
| `FAILURE_INCOMPATIBLE`, `FAILURE_INVALID`, with the release's exact bytes | Delete the file, remember the versionCode, pick again. | yes |

A check that sees the release pulled while Android's confirm screen waits abandons that session (`abandonSession`).

## Legacy guards

These are absolute limits on every release a legacy generation can see, never a comparison with the release before (`MigRelative.cfg`: a guard that only asks "did minSdk go up since the last release" lets a plain-tagged release with a raised minSdk through right after one that already raised it, in 3 steps):

- **minSdk at most 24** for every APK of a legacy-visible release. 24 is the minSdk of every release so far (`minSdk` in React Native's `gradle/libs.versions.toml`; `app.json` doesn't override it), and so the lowest Android any legacy copy can be on. The workflow reads it from each APK.
- **Every APK at most that tag's `MAX_BYTES`**: 150 MB for every tag from 0.23 to 1.1.2. The workflow reads `MAX_BYTES` from each legacy tag's `AppUpdater.kt` and uses the smallest. Warn at 90%.
- **versionCode above every earlier release's**, for every APK, whatever the tag.
- **The latest mark only on a plain `v<major>.<minor>`, normal release.** Every publish of a release with any other tag passes `make_latest: false` explicitly, including the step that turns a draft into a published release (GitHub's default is "latest" for a new non-prerelease). After every publish and every pull, the workflow calls `GET /repos/Kaos599/Maglev/releases/latest` and fails unless it returns the plain tag it intended (`MigUiLatest.cfg`: a new-shape release holding the mark leaves 0.23 to 1.0 with nothing, in 2 steps). Never tick "Set as latest release" in the web UI for a release whose tag isn't plain.
- **The 1.1.2 window**: after every publish and every pull, the 20 newest releases an unauthenticated list shows, minus the place the rolling `beta` prerelease always takes, must hold a plain, normal, unpulled release that passes the guards above. The check counts 19 places, not 20 (`MigBetaUncounted.cfg`: a check that counts 20 lets a new-tag release and a prerelease push the stone out, in 3 steps).

`scripts/check-updater-reach.js` needs two fixes for this. `make-latest <tag>` exits with an error for a tag it can't parse; it must print `false` for any tag that isn't plain `v<major>.<minor>`. And the reach check must accept a non-plain tag: then it skips "will old updaters see it" (they won't, by design) and checks instead that the release isn't legacy-visible and that the window and latest rules above still hold.

## Migration and the legacy horizon

The first release with the new updater is the **stepping stone**: a plain `v<major>.<minor>` tag with the latest mark, minSdk 24, every APK under 150 MB. Every legacy generation can reach it, and installing it puts the new updater on the phone. `Migration.cfg` checks a phone starting on each generation, through the stone, while later releases use new tags, raise minSdk or cross 150 MB.

After the stone, a release that old updaters must not see (minSdk above 24, an APK over 150 MB, a new tag scheme) gets a tag they can't read, for example `v3.0.0-a26`, as a normal release without the latest mark. A release they could install keeps a plain tag.

### The 0.23 to 1.0 horizon

They read only the latest release. As long as the mark stays on the newest plain release, they reach it, whenever they check. No horizon, provided the guards above hold.

### The 1.1 to 1.1.2 horizon

They read the 20 newest releases (`utils/update/check.ts` at v1.1.2: `per_page=20`; drafts and prereleases are skipped, and a tag they can't read gives nothing). Maglev's own repo carries one permanent rolling prerelease, tag `beta` (see `handbook/designs/nightly-beta.md`, in PR #327). They never offer it, but it is one of the 20 they read, for good, and its place in the list can be the newest. So **the usable window is 19**. Every release that isn't plain pushes the stone one place down. A phone that doesn't check before about 18 such releases come out sees only releases it can't read, and stays where it is.

**Decided: turn superseded releases back into drafts, once the fork test below passes.** The test is a precondition: until all six steps pass, nothing is drafted, and the window check alone guards 1.1.2. After every publish, the workflow turns a release after the stone back into a draft when it is superseded for every Android: a newer, unpulled, normal release needs no newer Android and no newer installed version (`requiresFromVersionCode`) than it does. The stone is never drafted. Drafts are invisible to unauthenticated readers, so the 19 places stay short: the stone, the newest release for each minSdk, and their prereleases. Three rules come with it:

- **Never draft the last release for an Android.** `MigDraftAll.cfg` drafts every older release: a prerelease comes out, the normal release before it goes to drafts, and a phone on the new updater is offered only the stone (3 steps).
- **A pull brings back what it superseded.** The model found this one: release 2, then release 3 (2 goes to drafts), then 3 is pulled. Without bringing 2 back, a phone is offered only the stone.
- **The `beta` prerelease is never drafted and never supersedes anything.** It is not a version, so it never counts as "a newer, normal release", and the workflow that drafts releases never touches it. Drafting it would not free its place for good: the next beta build publishes it again.

Without the drafts and the window check, `MigNoDrafts.cfg` strands a 1.1.2 phone after two new-tag releases. The model's window is 3, standing for 20, with the beta release in one place.

Rejected: no drafting at all, with only the window check. It works, but every non-plain release then costs one of the 19 places for good, and the window check would start refusing releases.

Fork test, a precondition for switching drafting on, in a fork with the same workflow:

1. Publish a release, then turn it into a draft: `gh api -X PATCH repos/<fork>/releases/<id> -F draft=true`. Check the call is allowed for a published release and that the tag stays.
2. Without a token: `curl -s 'https://api.github.com/repositories/<fork id>/releases?per_page=100'` and `curl -s 'https://api.github.com/repos/<fork>/releases?per_page=20'`. The draft must be absent from both.
3. Without a token: `curl -sI https://github.com/<fork>/releases/download/<tag>/<asset>`. Expect 404, so nothing can download a draft's APK.
4. `curl -s https://api.github.com/repos/<fork>/releases/latest` returns the intended plain release.
5. Turn it back into a published release with `make_latest=false`, and check `/releases/latest` again.
6. Check the F-Droid repo build and Obtainium ignore the draft.

**Keep the 1.1.2 list path as a backup.** The stone and the three releases after it keep 1.1.2's list reader as the crash backup described under [the unsigned fallback](#the-unsigned-fallback).

**Dropping a generation.** When the owner decides 0.23 to 1.1.2 are no longer worth the promises, the release notes of the release that drops them say so, and the guards stop checking them.

## Scaling: what we can change later

- **Tag grammar.** The new updater never reads the tag; the manifest's versionCode decides. New tag shapes are fine for releases legacy updaters must not see.
- **versionCode headroom.** (major × 10,000 + minor × 100 + patch) × 10 + ABI digit stays under Play's 2,100,000,000 until major 20,999. `bump-version.js` already refuses a minor or patch of 100; 1.99 is followed by 2.0. Calendar versions (`2027.1`) fit; a fourth part or `yyyymmdd` would need a new formula whose first value is above every code ever shipped, which the versionCode guard checks.
- **APK size.** No fixed cap in the new updater: signed size, free space, resume, 2 GiB ceiling, a tap on mobile data. The 150 MB guard applies only to legacy-visible releases.
- **minSdk.** The new updater offers the newest release this phone can install and says when the phone is on the last version for its Android. Never pull or draft the newest release for a given minSdk.
- **ABI.** Picked by the manifest's `abi` field, not the last digit, so a new ABI needs only a new digit and asset.
- **Signer rotation.** Rotate with `apksigner rotate` and `--lineage`, keeping the default `--rotation-min-sdk-version` (33). Phones on Android below 13 keep verifying the original key, so **the original APK signing key must be kept, and keep signing, for as long as any supported Android is below 13** (minSdk below 33). Ship the new certificate in `RELEASE_CERTS` one release before the first release signed with it.
- **Repository moves.** The API is called by repository id. Manifests and APKs come from the release's own download URLs, which GitHub redirects after a rename.
- **Stepping stones later on.** `requiresFromVersionCode`, compared on the base code. Never pull or draft a stone.

## Other channels: the F-Droid repo and Obtainium

`scripts/build-fdroid-repo.sh` (run by `pages.yml`) builds a self-hosted F-Droid repo from the newest GitHub releases. It excludes drafts but not prereleases or pulled releases, so a pulled release can stay in that repo. Change it to:

- `gh release list --exclude-drafts --exclude-pre-releases` (this also keeps the `beta` prerelease out);
- skip any release in the `pulled` list of the newest verified manifest (verify it with the same public key, in the script);
- run on every pull too, so a pulled release leaves the repo the same day.

F-Droid clients don't read our manifest; they follow the repo index and Android's own checks.

Obtainium reads GitHub releases itself. Its "include prereleases" option is off by default (beta testers turn it on and filter for `beta`; stable users never see it) (from its settings; not confirmed in its docs), so a pull reaches it; it follows the newest release it can parse, so a release with a raised minSdk is offered to an older phone and fails at Android's check. Maglev never updates itself when Obtainium installed it (`InstallSource.kt`), so this is Obtainium's behaviour, not ours. The release notes of a minSdk raise should say which Android it needs.

## Release workflow

**Phase 0 checks (no app change), in `release-apk.yml`, before publishing:**

1. Legacy guards for a plain-tagged release: every APK's minSdk at most 24, every APK at most the smallest legacy `MAX_BYTES` (150 MB), warning at 90%.
2. versionCode of every APK above every earlier release's.
3. `make_latest` from `check-updater-reach.js make-latest`, passed explicitly on every publish; `false` for any tag that isn't plain `v<major>.<minor>`.
4. After publishing: `GET /releases/latest` returns the intended plain tag, else the run fails.
5. `check-updater-reach.js`: every legacy tag since 0.23, not only the previous one, with the real asset list and sizes; per-tag `MAX_BYTES`; the window rule with 19 places (one is the `beta` prerelease's); non-plain tags handled as above; `--simulate <tag> [--size N] [--min-sdk N]`, run by CI on pull requests that touch `bump-version.js`, `withAbiSplits.js`, `utils/update/`, the update Kotlin or `release-apk.yml`.

**Phase 1 (still no app change):** build `maglev-update.json` from the APKs, with the cumulative `pulled` list; sign it with the update key in the gated environment; verify it with the public key the release pins; publish as a draft, upload every asset and the manifest, check them, then publish (with `make_latest` explicit) and assert `/releases/latest`.

**"Pull a release" (`workflow_dispatch` with the tag):** check the window and find the release for the latest mark with the pull and the un-drafting applied, before changing anything; then bring back from draft the release it had superseded, if any, put the mark on that release, and only then mark the pulled one a prerelease, so GitHub never picks a latest release of its own; add it to the pulled list used by the next manifest; rebuild the F-Droid repo; assert `/releases/latest`; check the window rule (19 places). Refuse to pull `beta`; it is not a version. Refuse to pull the stone or the newest release for some minSdk unless a replacement is named.

**Drafting superseded releases:** after every publish, as described under [the horizon](#the-11-to-112-horizon), switched on only after the fork test passes. Never drafts the stone, the last release for an Android, or `beta`.

## Implementation plan

**Phase 0: guards that protect what is already installed. No app change.** The checks above in `release-apk.yml` and `check-updater-reach.js`, and the `AGENTS.md` rules.

**Phase 1: signed manifests, no app change.** The update key and its backup; `scripts/update-manifest.js` (build, sign, verify); the workflow steps above; "pull a release"; the F-Droid repo changes. Old updaters ignore the manifest, so it can run for several releases first and be checked by hand.

**Phase 2: the new updater, shipped in the stepping stone.** Kotlin: the picker (paged API, manifests, pulled union), the free-space check, `If-Range`, the full `verify`, every install status with the `FAILURE_BLOCKED` retry limit, "can't install here", abandoning a waiting session, the "last version for Android N" text, the manual unsigned check, the 1.1.2 list reader kept as the crash backup. JS: `utils/update/` calls the native picker. Models: `ReleasePicking.cfg`, `UpdateTrust.cfg`, `UpdateLifecycle.cfg` and `Migration.cfg` become what the code does.

**Phase 3: freedom.** At least 3 months after the stone is published, releases may raise minSdk, cross 150 MB or change the tag scheme, with tags old updaters can't read. Drafting superseded releases starts with the first such release, if the fork test has passed by then.

## Policy for AGENTS.md

Already in `AGENTS.md` (true today): the legacy promises, absolute; `make_latest` explicit; never "Set as latest" in the web UI for a non-plain tag. After phase 2, add:

- Every release carries a signed `maglev-update.json` with the cumulative pulled list. The workflow refuses a release without one.
- Manifest fields are only added, never renamed or removed.
- Pull with "pull a release" only. A pull is never undone. Never pull or draft the stone or the newest release for a given minSdk.
- A release old updaters must not see (minSdk above 24, an APK over 150 MB, a new tag scheme) gets a tag they can't read and no latest mark.
- Keep the original APK signing key while any supported Android is below 13.
- The `beta` prerelease is never drafted, never marked latest, never pulled, and takes one of 1.1.2's 20 places: the window check counts 19.

**Beta channel rule.** The beta channel (`com.maglev.beta`) never publishes a file named `maglev-update.json` and never uses the stable update keys: a beta file with that name, or one signed by a stable key, could be read as the stable manifest or pass for it. Stable phones learn the pulled list only from stable releases, meaning neither a prerelease nor a draft, so nothing the beta publishes can add to, or hide from, that list.

## Decisions

Decided by the owner on 2026-11-30.

- **Unsigned fallback: never automatic, full stop.** Only the manual Settings path. Rejected: automatic until the first signed manifest is accepted (`TrustFirstCheckFallback.cfg`).
- **Drafting superseded releases: approved, switched on only after the 6-step fork test passes.** Rejected: no drafting, only the window check (each non-plain release costs a place for good).
- **The stone stays out at least 3 months before phase 3.** Rejected: leaving the date open to decide at the time (a floor in time is what gives phones that check rarely their chance).
- **1.1.2's list reader stays as the crash backup in the stone and the 3 releases after it.** Rejected: removing it on "no crash reports" (no clear end).
- **The rolling `beta` prerelease costs one of 1.1.2's 20 places for good.** It comes from the beta hosting decision in `handbook/designs/nightly-beta.md` (PR #327). The window check counts 19; `beta` is never drafted and never supersedes anything. Rejected: a separate beta repo (see that design for why).

## Not settled

- **Android's developer verification.** Not researched for this round, by the owner's choice. It could add a step to, or block, updates that Maglev installs itself. The design treats whatever it returns by its `PackageInstaller` status; `FAILURE_BLOCKED` is already handled as "for now".
- **Archive signers on Android 9 to 12.** Whether `getPackageArchiveInfo` returns a null `signingInfo` for downloaded APKs on some phones. The fallback to `GET_SIGNATURES` covers it either way.
- **Which status a signer mismatch returns** (`FAILURE_CONFLICT` or `FAILURE_INCOMPATIBLE`). With the release's exact bytes, both mean "can't install here".
- **A pull the phone hasn't seen** can be withheld by someone with write access to our releases (see above). Accepted.
- **The latest mark after the first new-tag release.** GitHub's release page will show an older plain release as "Latest". The site and README can link to the newest release directly.

## Sources

- APK Signature Scheme v2: https://source.android.com/docs/security/features/apksigning/v2
- APK Signature Scheme v3 (rotation, lineage, pre-28 behaviour): https://source.android.com/docs/security/features/apksigning/v3
- APK Signature Scheme v3.1: https://source.android.com/docs/security/features/apksigning/v3-1
- apksigner (`rotate`, `--lineage`, `--rotation-min-sdk-version`): https://developer.android.com/tools/apksigner
- `PackageInfo`: https://developer.android.com/reference/android/content/pm/PackageInfo
- `SigningInfo`: https://developer.android.com/reference/android/content/pm/SigningInfo
- `PackageManager`: https://developer.android.com/reference/android/content/pm/PackageManager
- `PackageInstaller` status codes: https://developer.android.com/reference/android/content/pm/PackageInstaller
- `PackageInstaller.SessionParams`: https://developer.android.com/reference/android/content/pm/PackageInstaller.SessionParams
- App update ownership: https://source.android.com/docs/setup/create/app-ownership
- Versioning (versionCode limit, minSdk): https://developer.android.com/studio/publish/versioning
- Android 14 minimum targetSdk for installs: https://developer.android.com/about/versions/14/behavior-changes-all
- GitHub release limits: https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases
- GitHub release assets (`digest`): https://docs.github.com/en/rest/releases/assets and https://github.blog/changelog/2025-06-03-releases-now-expose-digests-for-release-assets/
- GitHub releases API (`latest`, drafts, pagination): https://docs.github.com/en/rest/releases/releases
- GitHub rate limits: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- F-Droid security model: https://f-droid.org/docs/Security_Model/
- The Update Framework specification: https://theupdateframework.io/specification
- Obtainium: https://github.com/ImranR98/Obtainium
- Report of null archive `signingInfo` (unofficial): https://coderapp.vercel.app/answer/71415929
