# Never strand an installed app

Status: proposed. Nothing here is built yet. The owner approves the design and the model before any code.

Goal: every version of Maglev we ship from now on keeps finding an update it can install, whatever we change later: the tag shape, the version scheme, the latest mark, the APK names, the minimum Android version, the signing key, the repository's name, or how many releases come out between two checks. And a release we pull because it is broken stops being offered, everywhere.

"Stranded" means one of two things:

1. GitHub holds a release this phone can install, and the updater offers nothing. The user stays on the old version until they notice and update by hand.
2. The updater offers a release Android will refuse (too new an Android, a versionCode that isn't higher, another signer). The phone downloads 40 to 115 MB, the install fails, and the next daily check offers it again. Nothing newer that would work is ever shown.

The model for this is [specs/app-updater/ReleasePicking.tla](../../specs/app-updater/ReleasePicking.tla). Its README section ["Release picking"](../../specs/app-updater/README.md#release-picking) has the rules and the counterexamples.

## Who is out there

Every generation of the updater stays installed somewhere, and none of them can be changed after the fact. A release has to work for all of them.

| Installed | Reads | Tag it understands | Other limits baked in |
|---|---|---|---|
| 0.x betas before 0.23 | nothing | none | No in-app updater. |
| 0.23 to 1.0 | `GET /repos/Kaos599/Maglev/releases/latest` | `^v(\d+)\.(\d+)$` | Asset `Maglev-<tag>-<abi>.apk` with a `sha256:` digest, at most 150 MB. |
| 1.1 to 1.1.2 | `GET /repos/Kaos599/Maglev/releases?per_page=20` | `^v(\d+)\.(\d+)(\.\d+)?$` | Same asset name, digest and 150 MB cap. Skips drafts and prereleases. 1.1.2 adds the daily background job (Kotlin copy of the picker) and the signer check. |
| 1.2 and later | what this design proposes | any, through the manifest | none of the above, if this design ships |

So whatever 1.2 does, the release process must keep these promises forever, for 0.23 to 1.1.2:

- the latest mark sits on a `v<major>.<minor>` release that is not a prerelease;
- every normal release has a tag `v<major>.<minor>` or `v<major>.<minor>.<patch>`;
- every normal release carries `Maglev-<tag>-universal.apk`, `-arm64-v8a.apk`, `-armeabi-v7a.apk` and `-x86_64.apk`, each at most 150 MB, each with a GitHub `digest`;
- fewer than 20 releases (prereleases count) are published between two normal releases.

## Audit: what happens today

Line numbers are on `dev` at 51ccbda. "JS" is `utils/update/check.ts` (the app's check). "Kotlin" is `modules/maglev-engine/android/src/main/java/com/maglev/engine/update/` (the background job, plus the native download and install shared by both).

Severity: **high** can strand people with something we are likely to do; **medium** strands people only after a specific change we might make; **low** costs a delay or data but recovers on its own.

### Ranked: the real stranding risks

1. **The universal APK is 110 MB and every shipped updater refuses anything over 150 MB.** `AppUpdater.kt:36` (`MAX_BYTES = 150L * 1024 * 1024`), enforced at `:129`, `:216` and `:228`. The same cap is in 1.0 and 1.1. The universal APK went from 53 MB (0.33) to 110 MB (1.0) in one release. One more jump like that and every phone that installed the universal APK, on any version from 0.23 to 1.1.2, gets `UPDATE_INVALID` after the size check, every day, forever. No later code can fix it for them, and no release check stops it today. **High, strands, cannot be fixed retroactively.**
2. **A release that needs a newer Android is offered anyway, and then nothing else is.** Neither picker knows a release's minSdk (`check.ts:108-126`, `ReleasePicker.kt:100-110`), and `verify` doesn't check it (`AppUpdater.kt:340-353`). When an Expo or React Native upgrade raises minSdk from 24, an Android 7 phone is offered the new release, downloads it, and Android refuses it with `INSTALL_FAILED_OLDER_SDK`. The next check picks the same release (it is still the highest), so the phone never sees a later fix on the old line. Model: `PickNoSdkCheck.cfg`, `NeverOfferUninstallable` breaks in 2 steps. **High once minSdk moves.**
3. **Any change to the tag shape makes the release invisible.** `check.ts:58` and `ReleasePicker.kt:17` accept only `^v(\d+)\.(\d+)(?:\.(\d+))?$`. `v2.0.0.1`, `2.0`, `v2.0-rc1`, `v2027.1.0` with a suffix, or a lowercase rename all read as "no update" with no error. The release guard checks only the previous tag's updater (`scripts/check-updater-reach.js:196-205`), so 1.1 and 1.1.1 apps are not checked once 1.2 exists. Model: `PickStrictTags.cfg`, `NeverStranded` breaks in 2 steps. **High if the scheme ever changes.**
4. **"Newer" is decided by the tag, but Android decides by versionCode.** `isNewer` compares tags (`check.ts:70-77`, `ReleasePicker.kt:69-75`); Android compares versionCode (`AppUpdater.kt:347`). The scheme `major*10000 + minor*100 + patch` (`scripts/bump-version.js:54`) is guarded only by `bump-version.js:27-28` (minor and patch at most 99). A hand edit of `app.json`, a calendar version, or a fourth number gives a release whose tag is higher but whose code isn't, and the phone downloads it daily and never installs it. Model: `PickTagOrder.cfg` and `PickToday.cfg`, `NeverOfferUninstallable` breaks in 2 steps. **Medium.**
5. **A pulled release still installs from a saved find.** There is no yank. The only lever is marking the release a prerelease, which pickers skip at the next check (`check.ts:111`). But `restoreAvailable` (`utils/update/index.ts:358-364`) re-offers a saved `available` with only `isNewer` and the skipped version checked (`:347`), the saved `pending` file installs after `verify` (which knows nothing about yanks), and the job's saved find does the same (`UpdateCheckWorker.kt:229-235`). In "Install automatically" mode a broken release can install after we pulled it. Model: `PickTrustSaved.cfg`, `NeverInstallYanked` breaks in 4 steps. **Medium.**

### Everything else checked

| Case | What happens today | Severity | Strands? |
|---|---|---|---|
| 1.10 vs 1.9, 1.2 vs 1.2.0 | Numeric per part (`check.ts:70-77`); a missing patch is 0 (`:59`). Correct. | none | no |
| Suffixed prereleases (`-beta`, `-rc`) | Tag rejected by the parser and `prerelease: true` skipped (`check.ts:111`). Correct, but the installed version itself must stay numeric: `parseVersion` (`:63-67`) on a version like `1.3.0-beta1` returns null, so `isNewer` is false for every release and a beta build never updates. | medium (if betas ship) | yes, for the beta build |
| Calendar versions | `v2027.1` parses; its versionCode 20,270,100 × 10 fits. Fine as long as it stays two or three numbers below 100 after the first. `yyyymmdd` as one number overflows Android's limit of 2,100,000,000 after × 10. | medium | yes, if chosen |
| 2.0 | Parses, compares higher, code 20000. Fine. | none | no |
| More than 20 releases between checks | Newest first, so only a run of 20 releases none of which this phone can take (prereleases, nightlies, releases needing a newer Android) hides the last good one. Model: `PickWindow.cfg`, `NeverStranded` breaks in 4 steps. `check.ts:10`, `ReleasePicker.kt:13`. | medium (if a nightly channel starts) | yes |
| Drafts | The unauthenticated list omits drafts. | none | no |
| Latest mark misuse | Matters only to 0.23 to 1.0. The workflow sets it from `make-latest` (`release-apk.yml:360-362`); a release made by hand in the GitHub UI gets the mark by default. A patch tag as latest hides every update from those apps until the next `vX.Y`. | low | yes, until the next feature release |
| Asset names | Hard-coded `Maglev-${tag}-${abi}.apk` (`check.ts:98`, `ReleasePicker.kt:85`), `browser_download_url` and a `sha256:` digest required (`check.ts:100-102`). A rename, dropping the universal APK, an AAB or `.apks` only, or GitHub ever dropping the `digest` field hides the release. | medium | yes |
| ABI digit | `versionCode % 10` → `{4: arm64-v8a, 1: armeabi-v7a, 3: x86_64, 0: universal}` (`check.ts:15`, `ReleasePicker.kt:16`, `plugins/withAbiSplits.js`). A new ABI (riscv64) with a new digit, or an unreadable versionCode (`index.ts:177` passes `-1`, `UpdateCheckWorker.kt:172` passes null), gives no ABI and so no update. | low today, medium with a new ABI | yes |
| versionCode at 100 | `bump-version.js:27-28` refuses minor or patch above 99. 1.99 → 2.0 is the only way on. | low | no, while the script is used |
| Key rotation | `ReleaseSigner.RELEASE_CERTS` has one digest (`ReleaseSigner.kt:29-31`). A v3 rotation keeps the old cert in the lineage, which both `isForeign` and `verify` (`AppUpdater.kt:350-351`) accept, so a planned rotation works. A lost key (new key, no lineage) means Android refuses every update: today the phone downloads, `verify` says "different signer", and the next day it downloads again. | low (lost key only) | yes, but Android forces a reinstall anyway |
| Repo rename or transfer | URLs name `Kaos599/Maglev` (`check.ts:10`, `ReleasePicker.kt:13`). GitHub redirects a renamed or moved repository, API included, until someone creates a new repository at the old name. | low | only if the old name is reused |
| Rate limit | 60 unauthenticated API requests an hour per IP. `ReleaseFeed.kt:94-98` waits for GitHub's reset (at most a day), and the ETag saves the body, not the request. On a shared carrier IP the check can be late. | low | no, delay only |
| API outage or `api.github.com` blocked | One source, no fallback. Check fails, retried next day. | low | delay only, but forever where the API host is blocked |
| Stepping stone | No concept. If 2.0 can only migrate data from 1.9, a phone on 1.5 is offered 2.0 directly. | medium (if we ever need one) | could corrupt data rather than strand |
| JS and Kotlin pickers disagree | They are a line-by-line copy kept in step by hand (`ReleasePicker.kt:6-11`). Today they match. A change to one only is caught by review. The app's check wins when it opens; until then the job may post or fetch the wrong version. Model: `PickDrift.cfg`, `PickersAgree` breaks in 2 steps. | medium | for the job's notices, until the app opens |
| Downgrade | `isNewer` is strict, and `verify` refuses a versionCode that isn't higher (`AppUpdater.kt:347`). Android refuses too. | none | no |
| Skip | Skipping hides only that version; the next higher one is offered; a manual check ignores it (`index.ts:127-129`, `machine.ts:99`, `UpdateCheckWorker.kt:177`). | none | no |
| Release seen half-uploaded | The workflow publishes the release, then uploads assets. A check in between sees no asset for its ABI and offers the previous release, or nothing. | low | no, next check |
| Installed version unreadable | `installedVersion()` falls back to `'0.0'` (`index.ts:88`), so every release looks newer and `verify` stops the downgrade. The job stops (`UpdateCheckWorker.kt:165`). | low | no |
| A release that breaks the updater | If a release crashes the JS updater, the Kotlin job still runs, because it doesn't depend on JS. If it breaks both, those phones are stranded on it for good. | medium | yes |

## What the design must hold

These are the rules in the model, in plain words:

- **NeverStranded:** when GitHub holds a release this phone can install, a check offers one.
- **NeverOfferUninstallable:** a check never offers a release Android would refuse.
- **NeverDowngrade:** nothing older than the installed version is offered.
- **YankedNeverOffered:** a check never offers a pulled release.
- **NeverInstallYanked:** a pulled release never installs, even from a find saved before it was pulled.
- **PickersAgree:** the app and the background job offer the same release.

## Approach A: a manifest on every release, a feed that lists them, and tags only as a fallback

Every release carries a small JSON file that says, in numbers, everything the picker needs. The picker reads numbers, never the tag shape, so the tag can change freely for 1.2 and later.

**Per-release manifest**, `maglev-update.json`, attached to every release by the workflow:

```json
{
  "schema": 1,
  "versionName": "1.2",
  "versionCode": 10200,
  "minSdk": 24,
  "publishedAt": "2027-01-10T12:00:00Z",
  "requiresFromVersionCode": 0,
  "signers": ["c8e15bd47fb39fb2248d8b501a677e61be564d52ba535e31a1608564e35df3c4"],
  "assets": [
    { "abi": "arm64-v8a",   "name": "Maglev-v1.2-arm64-v8a.apk",   "versionCode": 102004, "sha256": "…", "size": 41943040 },
    { "abi": "armeabi-v7a", "name": "Maglev-v1.2-armeabi-v7a.apk", "versionCode": 102001, "sha256": "…", "size": 39845888 },
    { "abi": "x86_64",      "name": "Maglev-v1.2-x86_64.apk",      "versionCode": 102003, "sha256": "…", "size": 42991616 },
    { "abi": "universal",   "name": "Maglev-v1.2-universal.apk",   "versionCode": 102000, "sha256": "…", "size": 115343360 }
  ]
}
```

- `versionCode` per asset is read from the built APK (`aapt2 dump badging`), not computed, so it is what Android will compare.
- `minSdk` likewise.
- `requiresFromVersionCode`: a stepping stone. A phone below it is not offered this release; it is offered the newest release it can take, which brings it up to the stone, and then this one.
- `signers`: the release key digests. A copy whose own signer isn't in the list (and isn't in the lineage) is told "reinstall needed" once, instead of downloading every day.
- Fields are only ever added. A reader ignores fields it doesn't know. `schema` goes up only for a change an old reader would misread, and an old reader skips a manifest whose schema it doesn't know and falls back to the tag (below), so it is never worse off than 1.1.2.

**The feed**, `feed.json`, one file listing every live release's manifest plus `yanked` flags, attached to one fixed release with the tag `update-feed`. That release is created once, marked a prerelease, and never moves:

- 0.23 to 1.1.2 ignore it: its tag doesn't parse and it is a prerelease. Created once, it falls out of their 20-release window and stays out.
- It is fetched from `https://github.com/Kaos599/Maglev/releases/download/update-feed/feed.json`, which redirects to `release-assets.githubusercontent.com`. Both hosts are already allowed (`AppUpdater.kt:30-34`). Downloads from github.com don't count against the 60-an-hour API limit (checked: the response has no `x-ratelimit` headers).
- One request covers every release, however many there are. No window.
- The workflow rebuilds it on every release and on a "pull a release" run (below), from the per-release manifests, so the feed is never the only copy of anything.

**How a 1.2 picker decides** (one function, run on the feed, or on the API list when the feed is missing):

1. Get the feed. On failure, get `GET /repositories/1441873455/releases?per_page=100` (the numeric id survives a rename and a transfer) and follow the `Link: rel="next"` pages until a page holds nothing newer than the installed versionCode. Use each release's `maglev-update.json` when it has one; otherwise parse the tag with a tolerant parser: `^v?(\d+)(\.\d+){1,3}$`, numbers compared part by part, a missing part is 0, anything with a suffix ignored, and use the asset name pattern as today.
2. Keep releases that are not drafts, not prereleases, not yanked, with `minSdk <= Build.VERSION.SDK_INT`, with an asset for an ABI this phone supports (`Build.SUPPORTED_ABIS`, falling back to universal) whose `versionCode` is higher than the installed one, with `requiresFromVersionCode <= installed`, and with the installed signer in `signers` or its lineage.
3. Offer the highest by versionCode. Skip-this-version compares versionCode too.
4. Before installing a saved find (`pending`, `available`, or the job's), check the feed again. If it is now yanked, or no longer the pick, drop it. If the feed can't be read, wait; don't install blind.
5. `verify` also checks the APK's minSdk and compares its versionCode with the manifest's. The size cap becomes the manifest's size, with a hard ceiling of 1 GB.
6. When a download fails `verify` for minSdk, versionCode or signer, remember that versionCode as "can't install here" and pick again, so even a wrong manifest can't cause a daily download loop.

**One picker, not two.** The app calls the native picker (`ReleasePicker.pick`) through the module, so the app and the job run one implementation. `check.ts` keeps a TypeScript copy only for dev builds without the native module and for the release guard; the guard loads each tag's copy.

**Pulling a release** (`workflow_dispatch` "pull a release" with the tag):

1. Mark the GitHub release a prerelease. 1.1 to 1.1.2 skip it at their next check. A prerelease can't hold the latest mark, so if it held it, the run sets the mark on the newest `v<major>.<minor>` release left (and checks `/releases/latest` afterwards), so 0.23 to 1.0 stop seeing it too.
2. Set `yanked: true` for it in `feed.json`. 1.2 and later drop it, including saved finds, at the next check.
3. Refuse to pull the newest release that some minSdk can install, or a stepping stone, unless a replacement for it is named.

**Release workflow changes**: publish as a draft, upload every asset and the manifest, rebuild the feed, then publish (no half-uploaded window); generate `maglev-update.json` from the built APKs; fail when any APK is over 150 MB (the cap of every shipped updater), when the versionCode isn't higher than every earlier release's, when minSdk went up without the `allow_minsdk_raise` input, or when the release isn't reachable by every updater generation (below).

**`check-updater-reach.js` changes**:

- Load every updater since 0.23 from its tag, not just the previous one, and check each against the release about to be published, with its real asset list, sizes and versionCodes (run it in the publish job, after the build, as well as before).
- Read each tag's `MAX_BYTES` from its `AppUpdater.kt` and fail an asset that is over it.
- Fail when the 20 newest releases after this one would hold no normal release that 1.1 to 1.1.2 can read.
- `--simulate <tag>` runs the same checks on a made-up tag, so a pull request that wants to change the version scheme shows which installed versions it would strand before anyone tags anything. CI runs it on pull requests that touch `scripts/bump-version.js`, `utils/update/`, the update Kotlin or `release-apk.yml`.

Pros:
- The picker never depends on the tag's shape again. 1.2 and later survive any tag change, calendar versions, a fourth number, asset renames, a new ABI, and a minSdk raise.
- It knows before downloading whether Android will take the file: minSdk, versionCode, signer.
- One request, no window, no API rate limit, and a second source when it fails.
- A real yank that also reaches saved finds.
- Stepping stones become possible.

Cons:
- More moving parts in the release workflow: the manifest, the feed release, the pull-a-release run. A broken feed must never be worse than no feed, so the API path stays and is tested by the guard.
- `feed.json` is replaced in place (delete, then upload). For a second there is no feed; the picker falls back to the API.
- The feed is trusted for the choice, not for safety: the APK's SHA-256 still has to match, Android still checks the signer, and `verify` still refuses a lower versionCode. A tampered feed can at most offer a different, genuinely signed, newer release, or hide one.
- 0.23 to 1.1.2 are not helped. The promises listed above still bind every release.

## Approach B: keep reading tags, harden the picker, and learn from failed installs

No new files on releases. The picker changes in place.

- Tolerant tag parser (`^v?(\d+)(\.\d+){1,3}$`), numeric compare, suffixes ignored.
- `per_page=100` and `Link` pagination by repository id.
- No way to know minSdk or versionCode before downloading. Instead, when `verify` or Android refuses a download for minSdk, versionCode or signer, store that versionCode as "can't install here" and offer the next highest release.
- Yank by marking the release a prerelease only; saved finds are re-checked against the list before install.
- Same release guard changes (every updater, size cap, simulate).

Pros:
- Much smaller change: two picker functions and one stored list. Nothing new in the release workflow beyond the guard.
- No second source to keep in step with the releases.

Cons:
- Every phone that can't take a release downloads it once (40 to 115 MB) to find out. With minSdk raised, that's every Android 7 user, once per release on the new line.
- The tag stays the contract. A future scheme the tolerant parser doesn't foresee strands 1.2 and later the same way.
- Still one source on the rate-limited API, with no fallback.
- No stepping stones.
- The versionCode stays inferred from `versionCode % 10` and the tag, so a new ABI or a scheme change still hides releases.

## Recommendation

**Approach A**, with B's "remember what failed to install" kept inside it as the last line of defence (step 6). The tag shape and the versionCode formula are exactly the things the owner wants to be free to change, and A is the only option that takes them out of the picker's hands. The cost is in the release workflow, which runs once per release and fails loudly; B's cost lands on users' data plans and fails silently.

Two things should land before any of A, because they protect every version already installed and need no app change:

1. A release check that fails when any APK is over 150 MB (risk 1).
2. The policy below in `AGENTS.md`.

Open questions for the owner:

- The feed as an asset on a fixed `update-feed` release, or as a file on `main` served from `raw.githubusercontent.com`? The release asset needs no pull request to pull a release (fast) and no new allowed host. The file on `main` is reviewed and versioned, but pulling a broken release then waits for a pull request into `main` and its CI.
- Should 1.2's app call the native picker (one implementation, as proposed), or keep two copies checked by `scripts/test-update-native.js`? One implementation is safer; two keep the TypeScript one testable in Node.
- A mirror of `feed.json` on GitHub Pages for places that block `github.com`'s API host? It costs nothing but it is a third copy to keep current.

## Policy for changing versions (proposed text for AGENTS.md)

The part that is true today is already in `AGENTS.md` under "Never strand an installed app". After Approach A ships, add:

- A release always carries `maglev-update.json`. The workflow refuses one without it.
- Manifest fields are only added, never renamed or removed. A change an old reader would misread raises `schema`, and the previous schema's manifest is published next to it for as long as any updater that reads it is supported.
- To pull a release, run "pull a release". Never delete a release that is the newest one some minSdk can install, or a stepping stone.
- Raising minSdk: run the release with `allow_minsdk_raise`, and keep the last release for the old minSdk published and not pulled.
- Changing the tag shape for 1.2 and later is allowed once A ships, but every normal release still also carries the old shape's promises above, for 0.23 to 1.1.2, unless the owner decides to drop them. Dropping 0.23 to 1.0 means they stay on the last `v<major>.<minor>` release they read; dropping 1.1 to 1.1.2 means the same for theirs. Write the cutoff in the release notes of the release that makes it.

## Implementation, when approved

1. `.github/workflows/release-apk.yml`: 150 MB check on every APK (first, on its own); draft-then-publish; build `maglev-update.json` from `aapt2 dump badging` of each APK; rebuild and upload `feed.json` to `update-feed`; new `allow_minsdk_raise` input; new "pull a release" dispatch.
2. `scripts/check-updater-reach.js`: every updater since 0.23, real assets, per-tag `MAX_BYTES`, the 20-release window for 1.1 to 1.1.2, versionCode monotonic, `--simulate`; a CI job on pull requests that touch versioning.
3. New `scripts/update-manifest.js`: write and check a manifest, build the feed.
4. `utils/update/check.ts`: manifest and feed types, tolerant tag parser, pick by versionCode with minSdk, ABI, signer, yank and stepping-stone filters; feed URL plus repository-id API fallback with pagination.
5. `ReleasePicker.kt`: the same, and exported to JS so the app uses it. `ReleaseFeed.kt`: fetch the feed first, then the paged API; ETag per URL.
6. `AppUpdater.kt`: `verify` checks minSdk and the manifest's versionCode; the size cap comes from the manifest, at most 1 GB; a "can't install here" list by versionCode.
7. `utils/update/index.ts` and `UpdateCheckWorker.kt`: re-check a saved find against the feed before install; skip by versionCode; "reinstall needed" for a signer not in `signers`.
8. `specs/app-updater/`: the shipped design moves from `PickToday.cfg` to `ReleasePicking.cfg`; README tables updated.
9. `AGENTS.md` and `handbook/maintaining.md`: the policy above, the pull-a-release steps.
10. Release notes for 1.2: none of this is visible unless something goes wrong, so one line.

How to check it on a phone, when built: see "On a phone" in the model's README.
