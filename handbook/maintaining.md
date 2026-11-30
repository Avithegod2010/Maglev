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
| `dev` | Every accepted change. CI builds one ABI (arm64-v8a) here to keep runs short. | The maintainer, once CI is green. |
| `main` | Releases only. Reached by a PR from `dev`, never a direct push. | The maintainer, once every CI check on the PR is green. |

On a PR into `main` and on `main` itself, CI builds the three ABIs (arm64-v8a, armeabi-v7a, x86_64) plus the universal APK and the app bundle for the Accrescent APK set. A push to `main` re-signs the APKs and bundle the PR already built when nothing changed after the merge (jobs `reuse` and `sign` in `.github/workflows/ci.yml`), so the release ships the bytes the PR tested. See [Signing](#signing).

Commit messages follow Conventional Commits: `feat(browser): …`, `fix(search): …`, `docs: …`. Keep commits atomic: one concern each.

## Required checks

Add the job **Models** (`CI / Models`) as a required status check for `dev` in branch protection. **PR evidence** stays optional because it only warns.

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
| Check the tag | `node scripts/bump-version.js check <tag>` refuses a tag that doesn't match `app.json`. |
| Check the notes | `node scripts/release-notes.js build <tag>` fails when `release-notes/<version>.md` is missing or malformed. |
| Get the APKs | Reuses the APKs CI built for the same commit on `main`. If that run is missing, failed or expired, it builds them itself. |
| Publish | Names the APKs `Maglev-<tag>-<abi>.apk`, writes `SHA256SUMS`, attaches `Maglev-<tag>.apks` when the signed APK set exists, and creates the GitHub release with the notes. |

When the release workflow finishes, `.github/workflows/pages.yml` rebuilds the website and the self-hosted F-Droid repo from the release APKs.

## Release notes

One file per version in `release-notes/`, named after `expo.version` (`1.1.md`, `1.0.1.md`). Use these headings in this order and leave out the ones a release doesn't have:

```
## What's new
## What's changed
## What's fixed
```

Each section is a list of `- ` lines for people who use the app: what they can do now and where to find it, not how it was built. Don't claim anything the code doesn't do.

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
| Beta builds (`beta.yml`: nightly from `dev`, release candidates) | `com.maglev.beta`, "Maglev Beta" | The beta key, by the job **Sign with the beta key** in the `beta-signing` environment. Never the release key |

**Where the release key lives.** The secrets are in the GitHub environment `release-signing`, not in the repository's secrets. The environment's deployment rule lets only the branches `main` and `dev` and tags `v*` use it, and a tag ruleset lets only repository admins create, move or delete `v*` tags. A repository secret would be readable by any branch whose workflow file was edited to print it; an environment secret is not.

| Secret (environment `release-signing`) | Holds |
|---|---|
| `MAGLEV_KEYSTORE_B64` | The release keystore file, base64-encoded (`base64 -i release.jks`, not a PEM key) |
| `MAGLEV_KEYSTORE_PASSWORD` | The keystore password |
| `MAGLEV_KEY_ALIAS` | The key alias |
| `MAGLEV_KEY_PASSWORD` | The key password |

**No build job sees the release key.** The jobs that run npm and Gradle sign with the test key in `android-test-key/` (its password `maglev-test` is in `ci.yml` on purpose). The job **Sign with the release key** then re-signs the finished APKs with `apksigner` (v2 and v3, no v1, the same schemes Gradle uses) and builds the Accrescent APK set from the bundle with `bundletool`. It runs none of the repository's build code. Re-signing replaces only the signature: the job checks that every file inside each APK is unchanged and still 16 KB aligned. Every job that signs with the release key checks each APK it produced against the certificate pinned in `update/ReleaseSigner.kt` and fails on anything else. The job that builds with the test key fails if an APK carries any other key, so a `com.maglev.pr` build can never carry the release key.

**Why `com.maglev.pr`.** Android only installs an update signed with the same key as the installed app, and two apps with different ids live side by side. A PR build ("Maglev PR" in the launcher) installs next to the real app, with its own data and settings, and never needs anything uninstalled. `plugins/withPrBuild.js` sets it when `MAGLEV_APP_VARIANT=pr` at prebuild: only the application id changes (`applicationIdSuffix ".pr"`); the Kotlin namespace stays `com.maglev`. Both apps answer `maglev://`, `magnet:` and `.torrent` links, so with both installed Android asks which one to open. They share the public `Download/Maglev` folder if both use it. A PR build shows "built by someone else" in Settings → Updates and never downloads an update, because the test key isn't the release key.

**Check the key.** The manual workflow **Check the release signing key** (`.github/workflows/check-signing-key.yml`, Actions → Run workflow on `main` or `dev`) checks that the secrets decode to a keystore, that the password and alias open it, that the key password signs a tiny test APK, and that its certificate is the pinned one. It prints only PASS or FAIL per check and the public fingerprint. Run it once after adding the secrets to the environment, and again after deleting the repository-level copies. Run from any other branch, the environment refuses the job; that refusal is the expected result and shows the rule works.

**One-time move from repository secrets** (in this order):

1. Add the four secrets to the environment `release-signing` (Settings → Environments → `release-signing` → Environment secrets), with the same values as the repository secrets.
2. Run **Check the release signing key** on `dev`. Every row must say PASS.
3. Merge the change that moved signing into the environment. Before step 1, a push to `dev` or `main` after that merge fails at signing.
4. Delete the four repository-level secrets (Settings → Secrets and variables → Actions → Repository secrets).
5. Run **Check the release signing key** again. It must still pass, which proves the environment copies are the ones in use.

Android only installs an update signed with the same key as the installed app. Losing the keystore means every existing install has to be uninstalled before it can take a new version. The certificate fingerprint users can check is in the README under "Check the APK is genuine".

## Beta builds

Maglev Beta (`com.maglev.beta`, `plugins/withBetaBuild.js`, `MAGLEV_APP_VARIANT=beta`) installs next to the real app with its own data, its own default folder (`Download/Maglev Beta`), the Night Train launcher icon by default (`plugins/withAppIcons.js` enables that alias; the name lives in `APP_NAME` in `plugins/withBetaBuild.js`) and its own key. `.github/workflows/beta.yml` builds it:

- **Nightly**: every day at 03:30 UTC (and by hand), from `dev`, arm64 only. It builds nothing when `dev` hasn't moved since the last nightly, or while a release candidate is up.
- **Release candidate**: push a tag `rc/<version>-<n>` (for example `rc/1.2-1`) on the commit that will become the release, or run the workflow by hand with ring `rc` and a version. Every ABI. It refuses a version whose `v<version>` tag already exists.
- **Withdraw an RC**: run the workflow by hand with ring `nightly` and `replace_rc`. Otherwise an RC stays up until its `v<version>` tag is published or a newer RC replaces it.

Every build replaces the files on **one** prerelease, tag `beta`, which is never deleted, never marked latest, and whose title is `Maglev Beta <versionName>`. Apps 1.1 to 1.1.2 read only the 20 newest releases, so betas must never take a second place: never create another beta release by hand. `scripts/build-fdroid-repo.sh` skips prereleases, so the beta never reaches the self-hosted F-Droid repo. versionCodes are time based (`scripts/beta/plan.js`: days since 2026-11-01 × 100 + the build's number that day, then × 10 + the ABI digit), so a later build always has a higher code whatever its ring. The rules are checked by `specs/beta-channel`.

Older builds stay as the run's `beta-signed` artifact for 90 days. The `beta` release holds the APKs, `SHA256SUMS`, `feed.json` with `feed.json.sig` (ECDSA P-256 over the file's bytes, with the beta update key), and `<name>-diagnostics-symbols.zip` (the unstripped `libmaglev_core.so` per ABI and the Hermes source map) for reading a crash stack later.

**One-time setup** (the owner, before the first run):

1. Settings → Environments → New environment `beta-signing`. Deployment branches and tags: selected, `main` (scheduled runs always carry the default branch), `dev`, and tags `rc/*`. A run from any other ref then fails at the job **Sign with the beta key**, which is the expected result.
2. In a normal Terminal (not through an AI assistant): `bash scripts/create-beta-key.sh`. It creates the beta keystore and the beta update key in your home folder, stores five secrets (`MAGLEV_BETA_KEYSTORE_B64`, `MAGLEV_BETA_KEYSTORE_PASSWORD`, `MAGLEV_BETA_KEY_ALIAS`, `MAGLEV_BETA_KEY_PASSWORD`, `MAGLEV_BETA_UPDATE_KEY_PEM`) and the variable `MAGLEV_BETA_CERT_SHA256` in that environment, and prints the certificate fingerprint and the update public key. Save both files and the password in your password manager.
3. Merge `beta.yml` into `main` (schedules only run from the default branch), then run **Beta builds** by hand once with ring `nightly`. It creates the `beta` release.
4. Check the release is marked "Pre-release", not "Latest", and that `/releases/latest` still shows the newest stable release.

If a run stops part way through publishing, the `beta` release can be left with files but no `feed.json`. Every later run then fails at **Read feed.json** instead of guessing what is up. Re-run the stopped run's failed jobs; it finishes what it started. If its artifacts are gone, upload `feed.json` and `feed.json.sig` from the last good run's `beta-signed` artifact to the release by hand.

If the beta key is ever lost, make a new one with the script; testers uninstall Maglev Beta and install it again, which costs them only beta data. GitHub turns off a schedule after 60 days without activity in the repository; after a long break, turn it back on under Actions → Beta builds.

## Where builds go

| Channel | How it gets builds | Notes |
|---|---|---|
| GitHub Releases | The release workflow attaches four APKs, the APK set and `SHA256SUMS`. | The source for every other channel. |
| Obtainium | Reads GitHub Releases directly. | No work per release. |
| Self-hosted F-Droid repo | `pages.yml` runs `scripts/build-fdroid-repo.sh` and publishes it under `/fdroid/repo` on the project site. | Refreshes after each release and once a day. |
| F-Droid main repo | Not listed yet. A draft recipe is in `distribution/fdroid/com.maglev.yml`, and `distribution/fdroid/NOTES.md` lists what still blocks it. | F-Droid builds from source, so a reproducible Rust build matters here. |
| `beta` prerelease | `beta.yml` replaces its files with every nightly and release candidate (Maglev Beta, `com.maglev.beta`). | One release for good. Prerelease, never latest; the F-Droid repo script skips it. |
| Accrescent | Takes the signed APK set (`Maglev-<tag>.apks`), built on `main` with the release key. | The set uses the base versionCode (digit 0). |

When Maglev was installed by F-Droid, Obtainium, Accrescent or another store, the in-app updater sees it (`update/InstallSource.kt`; it also knows Google Play and other stores such as Aurora Store, Galaxy Store, Amazon Appstore, Xiaomi, Huawei and Oppo) and leaves updates to that app. It never downloads or installs an update over a store-managed install.

## After a release

- Check that the release page has four APKs and `SHA256SUMS`.
- Check the Maestro run (`.github/workflows/e2e.yml`). It runs on the tag push (`v*`) and by manual dispatch, not on a push to `main`, and it never blocks a release, so a failure there is easy to miss.
- Open the in-app updater on an older build and confirm it finds the new version.

## See also

- [Contributing well](contributing-well.md): what a mergeable PR looks like.
- [Testing](testing.md): every check, what it proves and when CI runs it.
- [Architecture](architecture.md): how the app, the Kotlin module and the Rust engine fit together.
