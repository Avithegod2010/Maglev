# Maintaining Maglev

How code moves from a branch to a release, how versions are numbered, and where builds go. Contributors only need the first section. The rest is for whoever cuts a release.

## Branches

```
feature/<area>-<task>  ─PR─▶  dev  ─PR─▶  main  ─tag─▶  release
fix/<area>-<task>
```

| Branch | What lands there | Who merges |
|---|---|---|
| `feature/…`, `fix/…` | One change. Branch from `dev`. | You open a PR against `dev`. |
| `dev` | Every accepted change. CI builds the three ABIs and the universal APK here; pull requests into `dev` build arm64-v8a only. | The maintainer, once CI is green. |
| `main` | Releases only. Reached by a PR from `dev`, never a direct push. | The maintainer, once every CI check on the PR is green. |

On a PR into `main` and on `main` itself, CI builds the three ABIs (arm64-v8a, armeabi-v7a, x86_64) plus the universal APK. A push to `main` re-signs the APKs the PR already built when nothing changed after the merge (jobs `reuse` and `sign` in `.github/workflows/ci.yml`), so the release ships the bytes the PR tested. See [Signing](#signing).

The Accrescent APK set is off: Accrescent isn't accepting new developers, and its rules forbid an app that updates itself. No pull request, push or release builds the app bundle unless asked. Start CI by hand with `accrescent: true` to build the bundle and try the set with the test key, or start the release workflow by hand from the tag with `accrescent: true` to build the APKs there (instead of reusing main's) together with the release-signed set, which is then attached as `Maglev-<tag>.apks`.

Commit messages follow Conventional Commits: `feat(browser): …`, `fix(search): …`, `docs: …`. Keep commits atomic: one concern each.

## Required checks

Add the job **Models** (`CI / Models`) as a required status check for `dev` in branch protection. **PR evidence** stays optional because it only warns.

Models no longer holds up the other jobs: it runs next to them, so the APK build starts at once. Being required is what keeps a failing model from merging. On a pull request into `dev` it checks only the models whose inputs changed; on a pull request into `main` it checks every model (see [testing.md](testing.md#what-ci-runs)). A nightly CI run (02:17 UTC) checks every model and builds every ABI on `dev`'s tree. GitHub runs scheduled workflows only on the default branch, `main`, so the run appears under `main` with the event `schedule`, and its jobs check out `dev`. It writes the Gradle, C++ and npm caches into `main`'s scope, which is what a pull request into `main` reads; pushes to `dev` and `main` and runs by hand on them write them too (the Cargo caches only on pushes, to stay under GitHub's 10 GB cap), and each of these runs then deletes the older copies (job Prune old caches), and a closed pull request's caches are deleted by `cache-cleanup.yml`.

## Versions

Patch versions land with PR #231.

A version is `<major>.<minor>` or `<major>.<minor>.<patch>`. `app.json` holds the truth; `package.json` mirrors it as `x.y.z` because npm needs three parts.

| Command | Example | When |
|---|---|---|
| `npm run version:patch` | 1.0 → 1.0.1 | Fixes only. |
| `npm run version:minor` | 1.0.1 → 1.1 | New features. Resets the patch. |
| `npm run version:major` | 1.9 → 2.0 | Big changes. Resets minor and patch. |

All three run `scripts/bump-version.js`, which writes `expo.version` and `expo.android.versionCode` in `app.json` and the mirror in `package.json`.

### versionCode

```
versionCode = major × 10000 + minor × 100 + patch      1.0 → 10000, 1.0.1 → 10001, 1.1 → 10100
APK code    = versionCode × 10 + ABI digit              universal 0, armeabi-v7a 1, x86_64 3, arm64-v8a 4
```

The ABI digit comes from `plugins/withAbiSplits.js`. The universal APK and the app bundle (and so the Accrescent APK set) use digit 0. Android refuses to install a lower versionCode over a higher one, so never change this scheme without a migration plan. A phone that installed an arm64 APK (…4) can't move to the universal APK (…0) of the same version without reinstalling.

The in-app update check compares versions part by part: 1.0 < 1.0.1 < 1.1 = 1.1.0 < 1.10. A fix release shows no What's new card; the highlights ignore the patch on purpose.

## Releasing

1. Merge `dev` into `main` through a PR. Wait for every check, including the APK build. Don't cancel the run.
2. Write `release-notes/<version>.md` (see below). The release fails without it.
3. Tag the merge commit on `main`: `v1.1` or `v1.0.1`. Tags from 0.x were `v0.x-beta`; the updater ignores `-beta` tags.
4. Push the tag. `.github/workflows/release-apk.yml` takes over.

What the release workflow does:

| Step | Detail |
|---|---|
| Only tags | The run fails at once unless it runs for a `v*` tag; the manifest and publish jobs also require one. A run started by hand from a branch never publishes. |
| Not a rehearsal | `node scripts/rehearsal-retarget.js --refuse-in-release` fails in this repository when the tree was retargeted at a rehearsal fork, or when the updater's repository id, release URLs, pinned certificate or package check differ from the real ones. See [updater-rehearsal.md](updater-rehearsal.md). |
| Update keys | `node scripts/update-manifest.js keys --require` fails when the tree carries the new updater but `update/UpdateKeys.kt` pins fewer than two real keys. |
| Check the tag | `node scripts/bump-version.js check <tag>` refuses a tag that doesn't match `app.json`. |
| Check the notes | `node scripts/release-notes.js build <tag>` fails when `release-notes/<version>.md` is missing or malformed. |
| Legacy reach | `node scripts/check-updater-reach.js <tag>` loads the updater of every earlier tag from 0.23 on and checks it offers the release to every ABI, or, for a tag none of them reads, that none can see it. |
| Get the APKs | Reuses the APKs CI built for the same commit on `main` (that run passed its models, or skipped them because the pull request's run had checked every model on the same tree). If that run is missing, failed or expired, it checks every model (**Models (fallback build)**) and then builds them itself. |
| Manifest | In the `release-signing` environment: `scripts/update-manifest.js build` reads every release-signed APK with `aapt2` (versionCode, minSdk, ABI) and hashes it, adds every release ever pulled, then the legacy limits run on the real APKs (`check-updater-reach.js <tag> --manifest`: minSdk at most 24, every APK at most 150 MB, versionCode above every earlier release), then 1.1.2's window with this release added (`window --manifest`). Only then is it signed with `MAGLEV_UPDATE_KEY` and checked with the pinned public keys, and with the stepping stone's own parsing rules (`scripts/lib/stone-manifest.js`): a manifest the stone would read differently is refused. |
| Publish | Names the APKs `Maglev-<tag>-<abi>.apk`, checks them against the signed manifest, writes `SHA256SUMS`, and creates the release **as a draft** with the four APKs, `maglev-update.json`, its `.sig` and the notes (plus `Maglev-<tag>.apks` only on a run started by hand with `accrescent: true`). It refuses a tag that is already published. |
| Check, then publish | `update-manifest.js check-release` compares GitHub's digest and size of every APK, and the manifest's bytes, with what was built. 1.1.2's window is checked again, now under the `releases` lock that publishing and pulling share. Then the draft is published with `make_latest` passed explicitly (`true` only for `v<major>.<minor>`). GitHub keeps only one run waiting for the lock: a third run cancels the waiting one, which then has to be run again. |
| After publishing | The manifest downloads without a token and verifies; `GET /releases/latest` returns the newest `v<major>.<minor>` that 0.23 to 1.0 can install (`check-updater-reach.js latest`); 1.1.2's window still holds the newest release it can install (`window`). |
| Draft superseded releases | Off. Waits for the fork test in [the design](designs/updater-never-strand.md#the-11-to-112-horizon); switched on by the repository variable `UPDATER_DRAFT_SUPERSEDED=true`. |

When the release workflow finishes, `.github/workflows/pages.yml` rebuilds the website and the self-hosted F-Droid repo from the release APKs.

A pull request that touches versioning, the ABI split, the updater or these scripts runs the job **Legacy updaters still reach the next release** in `ci.yml`: it simulates this version, the next patch and the next minor (`check-updater-reach.js --simulate <tag>`).

## Updater rules

Every updater we shipped is still installed somewhere and can't be changed, so these rules hold for every release. AGENTS.md keeps a short list of the nevers.

**Versions and tags.** Release tags are `v<major>.<minor>` or `v<major>.<minor>.<patch>` (1.0 onward; 0.x releases were tagged `v0.x-beta`); the release workflow refuses a tag that doesn't match `app.json`. A fix release needs `release-notes/<x.y.z>.md`. The in-app updater reads the 20 most recent releases and offers the highest one it can install, so a draft, a prerelease or a tag it can't read never hides a good one. Apps from 1.1 on understand patch tags; 1.0 reads only `v<major>.<minor>`, which is why the fixes after 1.0 shipped as 1.1. Apps up to 1.0 read only GitHub's latest release, so a patch tag is published without the latest mark and the latest release is always a `v<major>.<minor>` tag. Before building, the release workflow runs `node scripts/check-updater-reach.js <tag>`. It loads the updater from the previous release tag and fails the release if apps on that version wouldn't be offered the new one. For a `v<major>.<minor>` tag it also checks every earlier updater that reads only the latest release (0.23 to 1.0). Override only on purpose, by running the workflow by hand with `allow_unreachable`.

**Never strand an installed app.** Every updater we shipped is still installed somewhere and can't be changed. A release is *legacy-visible* when 0.23 to 1.1.2 can see it: a plain tag (`v<major>.<minor>` or `v<major>.<minor>.<patch>`, minor and patch at most 99), not a draft, not a prerelease. Every legacy-visible release keeps these absolute limits, never compared with the previous release: every APK's minSdk at most 24 (none of those updaters checks minSdk); every APK at most 150 MB (the download cap in all of them); `Maglev-<tag>-universal.apk`, `-arm64-v8a.apk`, `-armeabi-v7a.apk` and `-x86_64.apk` each present with a GitHub `digest`. Every release, whatever its tag: the versionCode of every APK is above every earlier release's. The latest mark goes only on a plain `v<major>.<minor>`, normal release (0.23 to 1.0 read nothing else): pass `make_latest` explicitly on every publish, `false` for any other tag, also when a draft is published; after every publish and pull, `GET /releases/latest` must return the intended plain tag; never tick "Set as latest release" in the web UI for a release whose tag isn't plain. The 20 newest releases an unauthenticated list shows always hold a plain, normal, unpulled release within these limits (1.1 to 1.1.2 read the 20 newest; prereleases take a place, drafts don't). The rolling `beta` prerelease, once it exists, takes one of those places for good, so count 19; never draft it, mark it latest or pull it. To pull a broken release, mark it a prerelease: every updater from 1.1 skips it, and a prerelease can't be the latest. Never delete the newest release that some Android version can still install. Changing any of this needs a design first: [designs/updater-never-strand.md](designs/updater-never-strand.md).

**Signed update manifest.** Every release carries `maglev-update.json` and `maglev-update.json.sig`, built by `scripts/update-manifest.js` from the final release-signed APKs and signed with the update key (secret `MAGLEV_UPDATE_KEY` in `release-signing`, ECDSA P-256; never committed, never a file in the repo). The release workflow refuses a release without one, publishes it as a draft first, checks every file against the manifest, then publishes. Manifest fields are only added, never renamed or removed. A release old updaters must not see (minSdk above 24, an APK over 150 MB, a new tag scheme) gets a tag none of 0.23 to 1.1.2 reads and no latest mark.

**Pulls.** Pull a broken release only with the workflow **Pull a release** (`pull-release.yml`). A pull is never undone: release a new version instead. Never pull or draft the stepping stone or the newest release for a given minSdk; the workflow refuses both unless a replacement is named. The `beta` prerelease is never drafted, never marked latest, never pulled, and takes one of 1.1.2's 20 places, so the window check counts 19. Drafting superseded releases stays off (repository variable `UPDATER_DRAFT_SUPERSEDED`) until the fork test in the design passes.

## Pulling a release

When a release is broken, run **Pull a release** (`.github/workflows/pull-release.yml`, Actions → Run workflow) with the tag, typed twice. A pull can't be undone; to bring the version back, release a new one.

1. It refuses `beta`, a draft, a release already pulled, and, unless you name a replacement, the stepping stone or the newest release for some Android (no newer release needs the same or an older Android). The replacement must be a published, unpulled release that needs no newer Android. Pulling the newest release always needs one: usually the release before it. It also refuses a pull that would leave no `v<major>.<minor>` release 0.23 to 1.0 can install: release a fixed `v<major>.<minor>` first.
2. It checks 1.1.2's window would still hold the newest release those phones can install.
3. It finds the release the latest mark goes to with the pull applied, before it changes anything.
4. It puts the latest mark on the release found in step 3 first (after publishing again any release the pull brings back from draft, while drafting is on), so GitHub never has to pick one itself.
5. It marks the release a prerelease; updaters from 1.1 skip it at once. Then it checks `/releases/latest` and the window again.
6. The self-hosted F-Droid repo rebuilds when the run finishes and leaves the release out.
7. The next release's `maglev-update.json` lists it under `pulled`; phones on the new updater keep that for good. The run's summary shows the list.

Never pull by hand in the web UI: it skips the checks, and ticking "Set as latest release" on a tag that isn't `v<major>.<minor>` strands 0.23 to 1.0.

## When the GitHub API can't be reached

Phones check releases through `api.github.com`, which allows 60 requests an hour per address. When it is rate limited, down or blocked, the app reads the latest release's signed `maglev-update.json` from `github.com/<owner>/<repo>/releases/latest/download/` instead, which has no such limit, and checks it with the same pinned keys. Two things follow for releasing. The latest mark decides what that fallback sees, so keep it on the newest `v<major>.<minor>` release as [Pulling a release](#pulling-a-release) already does; a patch release without the mark is found only through the API. A pull is not visible on this path until the next release's manifest lists it, so before an install the fallback clears only the latest release itself; any other pending release waits until the API answers. So behind an `api.github.com` block a phone takes only a `v<major>.<minor>` release: a patch tag has no latest mark, so the same-tag rule fails closed and the install waits. That is intended. Every manifest must keep carrying the whole `pulled` list. A rehearsal fork retargets the owner and name with `scripts/rehearsal-retarget.js`, like the repository id.

## Update key

The update key signs every release's `maglev-update.json`. It decides which release should install: it can hide a release, pull one, or change its minSdk, but it can never make a foreign or older APK install (the APK signing key and Android decide that). It is a different key from the APK signing key and from `LISTS_SIGNING_KEY`, so a leak of one never signs for the other.

| Name | Kind | Holds |
|---|---|---|
| `MAGLEV_UPDATE_KEY` | Secret in the environment `release-signing` | The main private key, PEM (`-----BEGIN EC PRIVATE KEY-----` or `-----BEGIN PRIVATE KEY-----`). |
| `UPDATER_STONE_TAG` | Repository variable | Unset until the stepping stone (the first release with the new updater) is out; then its tag. Tags from the stone on are not legacy, and the stone is never pulled or drafted. |
| `UPDATER_DRAFT_SUPERSEDED` | Repository variable | Unset (off). Set to `true` only after the fork test passes. |

The public keys live only in `update/UpdateKeys.kt` (`MAIN_SPKI_B64`, `BACKUP_SPKI_B64`). The scripts read them from the checked-out tree and from no variable, so the release workflow can never sign with a key the app it ships doesn't pin.

**Public key format** (what the app pins): standard base64, one line with `=` padding, of the DER SubjectPublicKeyInfo of an ECDSA P-256 (prime256v1) key. It is 124 characters and starts with `MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE`, the same shape as the source list key in `lists/ListKeys.kt`. The signature file is base64 of the DER ECDSA signature (SHA-256) over the manifest's exact bytes; the app checks it with `SHA256withECDSA`.

**Make the keys** (once, on your own computer, never in CI). The easy way, from the repository root in a normal Terminal:

```sh
bash scripts/create-update-keys.sh
```

It makes both pairs, sets `MAGLEV_UPDATE_KEY` on `release-signing` from the main key, fills both public keys into `update/UpdateKeys.kt` for you to commit, and leaves the two private keys, encrypted with one password it prints once, in `~/maglev-update-keys/`. Save the files and the password in your password manager and on an offline drive, then delete the folder. It refuses to run if `UpdateKeys.kt` already pins keys or the secret is already set. The same by hand:

```sh
umask 077
openssl ecparam -name prime256v1 -genkey -noout -out maglev-update-main.pem
openssl ecparam -name prime256v1 -genkey -noout -out maglev-update-backup.pem
openssl ec -in maglev-update-main.pem -pubout -outform DER | base64 | tr -d '\n'; echo
openssl ec -in maglev-update-backup.pem -pubout -outform DER | base64 | tr -d '\n'; echo
```

The last two lines print the public keys. `node scripts/update-manifest.js public-key maglev-update-main.pem` prints the same value, a quick check that the file is right.

**Add them to GitHub:**

1. Settings → Environments → `release-signing` → Environment secrets → add `MAGLEV_UPDATE_KEY` with the whole content of `maglev-update-main.pem`. Or: `gh secret set MAGLEV_UPDATE_KEY --env release-signing --repo Kaos599/Maglev < maglev-update-main.pem`.
2. Give the two public keys to the app (`MAIN_SPKI_B64` and `BACKUP_SPKI_B64` in `update/UpdateKeys.kt`) in a pull request before the stepping stone is built.
3. Keep `maglev-update-backup.pem` offline only (a password manager entry and an offline drive), never in GitHub. Keep an offline copy of the main key too, then delete both `.pem` files from the computer.

The release workflow refuses a release:

- that carries the new updater (`update/UpdatePicker.kt`) while `UpdateKeys.kt` pins fewer than two real keys (`update-manifest.js keys --require`, the first check of the run);
- when the secret is missing, isn't a P-256 key, or its public half isn't pinned by this release's `UpdateKeys.kt`;
- when its public half isn't pinned by every earlier tag that carries the new updater (key continuity: phones on that version could never verify the release);
- when the main key signs and `UpdateKeys.kt` pins another backup than an earlier tag with the same main key does. Phones on two releases with different backups would share no spare key, so losing the main key would strand one of them.

**Changing the backup while the main key still signs** (the backup's private half is lost, or may have leaked): pin the new backup in `UpdateKeys.kt`, then set the repository variable `ALLOW_BACKUP_CHANGE` to `1` for that one release (`gh variable set ALLOW_BACKUP_CHANGE --body 1`). Signing then goes ahead with a loud warning that names the old and the new backup key (first 16 hex digits of the SHA-256 of each public key) and the tags that pin the old one. Delete the variable right after the release (`gh variable delete ALLOW_BACKUP_CHANGE`), so a later change is refused again. Phones on the older releases keep the old backup as their only spare until they update past them: if the main key is lost before then, nothing can sign an update they verify, and they need the manual path. Never set it to get past the refusal for any other reason.

**If the main key is lost or leaks:** put the backup private key into `MAGLEV_UPDATE_KEY`. Phones already trust it, so the next release verifies. Then make a new backup pair and pin its public key in the app next to the current one. Key continuity means a release can only be signed with a key every version from the stone on pins, so the backup stays the signing key for as long as phones on older versions must keep updating; a key pinned later can't take over for them. A leaked key can hide or pull releases until it is replaced, but it can't make anything install that we didn't sign.

## Release notes

One file per version in `release-notes/`, named after `expo.version` (`1.1.md`, `1.0.1.md`). Use these headings in this order and leave out the ones a release doesn't have:

```
## What's new
## What's changed
## What's fixed
```

Each section is a list of `- ` lines for people who use the app: what they can do now and where to find it, not how it was built. Don't claim anything the code doesn't do.

**Keep them short.** Someone should read a whole release's notes in under a minute.
- At most 8 lines per section, each one sentence about one thing people notice.
- Start each line with a short bold name, then the outcome: `- **Boost:** link and video downloads use Wi-Fi and mobile data together.`
- Put related changes on one line: every photo site together, every browser download fix together.
- Leave out how it works: list names, part counts, engine or library names, every setting path. Name one place to find a feature at most.
- Small things go on a last `- **Also:** …` line, or are left out. The full detail belongs in the README, the site and the handbook, not here.

- `npm test` checks the notes through `scripts/test-release-notes.js`, which fails when the file for the current version is missing or uses another heading. `node scripts/release-notes.js check [version]` runs the same version check alone.
- `node scripts/release-notes.js draft` lists the commits since the last tag, sorted into the three sections, as a starting point.

The same files feed the in-app What's new screen through `constants/releaseNotes.generated.ts`. Regenerate it with `node scripts/gen-licenses.js` after you add or edit a notes file.

## Signing

Only builds of `main`, `dev` and `v*` tags are signed with the release key. Everything else is signed with a public test key and installs as a separate app.

| Build | App id and name | Signed with |
|---|---|---|
| Push to `dev` or `main` | `com.maglev`, "Maglev" | The release key, by the job **Sign with the release key** |
| `v*` tag (`release-apk.yml`) | `com.maglev` | Reuses `main`'s release-signed APKs. Its fallback build signs with the release key |
| Pull request into `main` | `com.maglev` | The test key. `main` re-signs these bytes after the merge; nobody installs them |
| Any other pull request (forks too), any other branch | `com.maglev.pr`, "Maglev PR" | The test key |

**Where the release key lives.** The secrets are in the GitHub environment `release-signing`, not in the repository's secrets. The environment's deployment rule lets only the branches `main` and `dev` and tags `v*` use it, and a tag ruleset lets only repository admins create, move or delete `v*` tags. A repository secret would be readable by any branch whose workflow file was edited to print it; an environment secret is not.

| Secret (environment `release-signing`) | Holds |
|---|---|
| `MAGLEV_KEYSTORE_B64` | The release keystore file, base64-encoded (`base64 -i release.jks`, not a PEM key) |
| `MAGLEV_KEYSTORE_PASSWORD` | The keystore password |
| `MAGLEV_KEY_ALIAS` | The key alias |
| `MAGLEV_KEY_PASSWORD` | The key password |

**No build job sees the release key.** The jobs that run npm and Gradle sign with the test key in `android-test-key/` (its password `maglev-test` is in `ci.yml` on purpose). The job **Sign with the release key** then re-signs the finished APKs with `apksigner` (v2 and v3, no v1, the same schemes Gradle uses). It runs none of the repository's build code. Re-signing replaces only the signature: the job checks that every file inside each APK is unchanged and still 16 KB aligned. Every job that signs with the release key checks each APK it produced against the certificate pinned in `update/ReleaseSigner.kt` and fails on anything else. The job that builds with the test key fails if an APK carries any other key, so a `com.maglev.pr` build can never carry the release key.

**Why `com.maglev.pr`.** Android only installs an update signed with the same key as the installed app, and two apps with different ids live side by side. A PR build ("Maglev PR" in the launcher) installs next to the real app, with its own data and settings, and never needs anything uninstalled. `plugins/withPrBuild.js` sets it when `MAGLEV_APP_VARIANT=pr` at prebuild: only the application id changes (`applicationIdSuffix ".pr"`); the Kotlin namespace stays `com.maglev`. Both apps answer `maglev://`, `magnet:` and `.torrent` links, so with both installed Android asks which one to open. They share the public `Download/Maglev` folder if both use it. A PR build shows "built by someone else" in Settings → Updates and never downloads an update, because the test key isn't the release key.

**Check the key.** The manual workflow **Check the release signing key** (`.github/workflows/check-signing-key.yml`, Actions → Run workflow on `main` or `dev`) checks that the secrets decode to a keystore, that the password and alias open it, that the key password signs a tiny test APK, and that its certificate is the pinned one. It prints only PASS or FAIL per check and the public fingerprint. Run it once after adding the secrets to the environment, and again after deleting the repository-level copies. Run from any other branch, the environment refuses the job; that refusal is the expected result and shows the rule works.

**One-time move from repository secrets** (in this order):

1. Add the four secrets to the environment `release-signing` (Settings → Environments → `release-signing` → Environment secrets), with the same values as the repository secrets.
2. Run **Check the release signing key** on `dev`. Every row must say PASS.
3. Merge the change that moved signing into the environment. Before step 1, a push to `dev` or `main` after that merge fails at signing.
4. Delete the four repository-level secrets (Settings → Secrets and variables → Actions → Repository secrets).
5. Run **Check the release signing key** again. It must still pass, which proves the environment copies are the ones in use.

Android only installs an update signed with the same key as the installed app. Losing the keystore means every existing install has to be uninstalled before it can take a new version. The certificate fingerprint users can check is in the README under "Check the APK is genuine".

## Where builds go

| Channel | How it gets builds | Notes |
|---|---|---|
| GitHub Releases | The release workflow attaches four APKs, `maglev-update.json` with its `.sig`, and `SHA256SUMS`. | The source for every other channel. |
| Obtainium | Reads GitHub Releases directly. | No work per release. |
| Self-hosted F-Droid repo | `pages.yml` runs `scripts/build-fdroid-repo.sh` and publishes it under `/fdroid/repo` on the project site. | Refreshes after each release, after each pull and once a day. Leaves out drafts, prereleases (so `beta` too) and every release in a verified manifest's pulled list. |
| F-Droid main repo | Not listed yet. A draft recipe is in `distribution/fdroid/com.maglev.yml`, and `distribution/fdroid/NOTES.md` lists what still blocks it. | F-Droid builds from source, so a reproducible Rust build matters here. |
| Accrescent | Not listed; the build is off by default — Accrescent isn't accepting new developers, and its rules forbid self-updaters. | The release workflow started by hand with `accrescent: true` still builds a release-signed `Maglev-<tag>.apks` (base versionCode, digit 0). |

When Maglev was installed by F-Droid, Obtainium, Accrescent or another store, the in-app updater sees it (`update/InstallSource.kt`; it also knows Google Play and other stores such as Aurora Store, Galaxy Store, Amazon Appstore, Xiaomi, Huawei and Oppo) and leaves updates to that app. It never downloads or installs an update over a store-managed install.

## After a release

- Check that the release page has four APKs, `maglev-update.json`, `maglev-update.json.sig` and `SHA256SUMS`, and that it is not a draft.
- Maestro (`.github/workflows/e2e.yml`) runs only by manual dispatch for now, not on tags: its flows are out of date with the app and come back on tags once they are repaired. It never blocks a release.
- Open the in-app updater on an older build and confirm it finds the new version.

## See also

- [Contributing well](contributing-well.md): what a mergeable PR looks like.
- [Testing](testing.md): every check, what it proves and when CI runs it.
- [Architecture](architecture.md): how the app, the Kotlin module and the Rust engine fit together.
