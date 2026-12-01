# Shipping 1.2, the stepping stone

1.2 is the first release with the new updater: it checks a signed `maglev-update.json` on every release instead of trusting GitHub's tags, keeps the list of pulled releases for good, and is the version every older Maglev moves through. Everything older (0.23 to 1.1.x) keeps its own updater forever, so 1.2 must reach all of them, and every release after 1.2 must reach 1.2.

This is the checklist. Design: [designs/updater-never-strand.md](designs/updater-never-strand.md). Release mechanics: [maintaining.md](maintaining.md#releasing). Rehearsal: [updater-rehearsal.md](updater-rehearsal.md).

## 1. Before anything is merged

- [ ] **1.1.3 is out** and its own checks passed: `/releases/latest` is still `v1.1`, 1.1.3 shows in the 20 newest releases. 1.2 builds on the same `dev`, and the window and latest checks below assume 1.1.3 is the newest 1.1.x.
- [ ] **The rehearsal passed** in a throwaway fork ([updater-rehearsal.md](updater-rehearsal.md)): 1.1.2 → 1.2 on a phone, a pull reaching the phone, the window stress test, and key continuity refusing a key earlier tags don't pin. The drafting fork test is needed only before `UPDATER_DRAFT_SUPERSEDED` is switched on, not for 1.2.
- [ ] **The audit fixes are merged** into `docs/updater-never-strand` (PR #322) and its CI is green.

## 2. Keys (owner only, on your own computer)

The update keys are new and separate from the APK signing key. Follow [maintaining.md → Update key](maintaining.md#update-key):

- [ ] Run `bash scripts/create-update-keys.sh` yourself in a normal Terminal. It does the next three steps for you (secret, `UpdateKeys.kt`, encrypted key files); the steps below are what to check, or to do by hand instead.
- [ ] Make the main and backup P-256 key pairs (`openssl ecparam -name prime256v1 …`).
- [ ] Put the **main private key** in the `MAGLEV_UPDATE_KEY` secret of the `release-signing` environment: `gh secret set MAGLEV_UPDATE_KEY --env release-signing --repo Kaos599/Maglev < maglev-update-main.pem`.
- [ ] Pin **both public keys** in `modules/maglev-engine/android/src/main/java/com/maglev/engine/update/UpdateKeys.kt` (`MAIN_SPKI_B64`, `BACKUP_SPKI_B64`), one line of base64 each, in a small PR into `dev`. This is the only place the scripts read the public keys; there is no repository variable for them.
- [ ] Store the **backup private key offline only** (password manager and an offline drive), never in GitHub. Keep an offline copy of the main key too, then delete both `.pem` files.
- [ ] Locally: `node scripts/update-manifest.js keys --require` prints both keys and exits 0.

Why both: a build that carries the new updater with fewer than two keys is refused at the start of the release run. A phone pins these keys for good; every later release must be signed with one of them (key continuity), so losing both would leave every 1.2-era phone with nothing it can verify.

## 3. Pull requests, in order

1. **PR #322** (`docs/updater-never-strand` → `dev`): the design, the models, the release side (#333) and the app side (#334), plus the audit fixes. Mark it ready, wait for every check, then merge (owner approval).
2. **Keys PR** (`UpdateKeys.kt` → `dev`): from step 2. CI's **Legacy updaters still reach the next release** job runs on it.
3. **Release PR** (a `release/1.2` branch → `dev`): `npm run version:minor` (1.1.3 → 1.2, versionCode 10200), `release-notes/1.2.md` (drafted in this branch; add the other changes on `dev` since 1.1.3), the store changelogs `fastlane/metadata/android/en-US/changelogs/102000.txt`, `102001.txt`, `102003.txt`, `102004.txt` (drafted here), and the site version.
4. **`dev` → `main`**: a PR with every check green, the full CI run including the APK build and the APK set. Never cancel it. **The owner approves the merge**; nobody merges to `main` without that.

## 4. Repository variables

Set before tagging, in Settings → Secrets and variables → Actions → Variables:

- [ ] `UPDATER_STONE_TAG` stays **unset** during the 1.2 run, so 1.2 is checked like any release the old updaters must reach. Set it right after 1.2 is published (section 6): later runs then treat 1.2 as the stone, never pull or draft it, and stop treating newer tags as legacy.
- [ ] `UPDATER_DRAFT_SUPERSEDED` stays unset (off).
- [ ] No `MAGLEV_UPDATE_PUBLIC_KEYS` variable: it is no longer read. Delete it if it exists.

## 5. Tag

```sh
git switch main && git pull
git tag v1.2 && git push origin v1.2
```

`release-apk.yml` runs. What it checks, in order (any failure stops it before anything is published):

| Job | Check |
|---|---|
| Update key matches the app | `MAGLEV_UPDATE_KEY` is one of the keys `UpdateKeys.kt` pins (`update-manifest.js check-key`; prints PASS or FAIL and the public fingerprint only). It runs first, so a missing or wrong key fails in seconds, not after the build. The same check can be run by hand from Actions → "Check the update key". |
| Reuse CI APKs | The ref is a `v*` tag. Not a rehearsal build (`rehearsal-retarget.js --refuse-in-release`: repository id `1441873455`, the real URLs, certificate and package). `UpdateKeys.kt` pins two keys (`update-manifest.js keys --require`). The tag matches `app.json`. Every legacy updater (0.23 to 1.1.3) reaches `v1.2`. The release notes build. Every model passes. Then it reuses `main`'s release-signed APKs, or builds them. |
| Build and sign the update manifest | Every APK carries the pinned release certificate. `maglev-update.json` is built from the APKs (`aapt2`: versionCode, minSdk, ABI; SHA-256 and size). Legacy limits on the real APKs: minSdk 24, every APK at most 150 MB, versionCode above every earlier release. 1.1.2's window with 1.2 added. Signed with `MAGLEV_UPDATE_KEY`, whose public half must be pinned by this tree and by every earlier tag with the new updater (none yet for 1.2). Verified with the pinned keys and read through the stone's own parsing rules. |
| Publish release | The APKs match the signed manifest. A draft is created with the four APKs, the APK set, the manifest, its `.sig` and `SHA256SUMS`. GitHub's digests and sizes match the manifest. The window is checked again under the `releases` lock. Published with `make_latest=true`. The manifest downloads without a token and verifies. `/releases/latest` is `v1.2`. The window holds. |

### If the v1.2 run fails

- **It failed before publishing** (no published release for `v1.2`, at most a draft): the tag stays in git but no phone ever saw it. The key guards ignore a tag with no published release, so it blocks nothing. A repository admin deletes the tag (the ruleset's bypass allows it, `git push origin :refs/tags/v1.2`), fixes the problem on `main`, and tags the fixed commit `v1.2` again. The workflow deletes a leftover draft on its own.
- **It failed after publishing, or the post-publish check failed** (the manifest doesn't download or verify, `/releases/latest` isn't `v1.2`, the window check fails): the release is live, so follow section 8, and do not re-tag. For a failed post-publish check, first look at the release in the web UI. If the latest mark is wrong, move it by hand to the newest `v<major>.<minor>` release 0.23 to 1.0 can install (`gh api -X PATCH repos/Kaos599/Maglev/releases/<id> -f make_latest=true`). If the manifest is missing or bad, ship 1.2.1 and say in its notes that 1.2 needs the manual "Check GitHub without the update signature" once.
- **Why not a patch tag instead:** a patch tag (`v1.1.4`, `v1.2.1`) never gets the latest mark, and 0.23 to 1.0 read only the latest release. If `v1.2` never publishes, those phones stay on `v1.1` for good; only a `v<major>.<minor>` tag can carry them forward.

## 6. After publishing

Set the stone:

```sh
GH_TOKEN=$(gh auth token -u Kaos599) gh variable set UPDATER_STONE_TAG --repo Kaos599/Maglev --body v1.2
```

Then check by hand, without a token (what a phone sees):

```sh
curl -s https://api.github.com/repos/Kaos599/Maglev/releases/latest | jq -r .tag_name
# v1.2: what 0.23 to 1.0 read.

curl -s 'https://api.github.com/repos/Kaos599/Maglev/releases?per_page=20' \
  | jq -r '.[] | "\(.tag_name) draft=\(.draft) pre=\(.prerelease)"'
# v1.2 near the top, not a prerelease: what 1.1 to 1.1.3 read. `beta` takes one place.

curl -s 'https://api.github.com/repositories/1441873455/releases?per_page=100' | jq -r '.[0].tag_name'
# What 1.2 itself reads.

curl -sL -o m.json https://github.com/Kaos599/Maglev/releases/download/v1.2/maglev-update.json
curl -sL -o m.sig  https://github.com/Kaos599/Maglev/releases/download/v1.2/maglev-update.json.sig
node scripts/update-manifest.js verify --tag v1.2 --manifest m.json --sig m.sig
# Verifies with the pinned keys; lists four APKs whose sha256 match SHA256SUMS; "pulled": [].
```

- [ ] `node scripts/check-updater-reach.js latest` and `node scripts/check-updater-reach.js window` pass.
- [ ] The self-hosted F-Droid repo rebuilt after the release run (`pages.yml`, triggered by the release workflow). `https://harshdayal.dev/maglev/fdroid/repo/index-v1.json` lists versionCode `102004` (and the other ABIs).
- [ ] Obtainium: "Check for updates" on a phone that installed Maglev through it offers 1.2.
- [ ] On the Android 16 phone with 1.1.2 or 1.1.3 from GitHub: Settings → Updates → Check offers 1.2; it downloads, installs, and the next check says "You're up to date" (the signed check verified 1.2's manifest).
- [ ] The Maestro run for the tag (`e2e.yml`) is report-only; read it and note failed flows.

## 7. The 3-month clock

Phase 3 (releases that raise minSdk, cross 150 MB or use a tag old updaters can't read) may start **3 months after 1.2 is published**, not before. Write the date down in the release PR and in the design's status line. Until then every release keeps the legacy limits, and the release workflow enforces them anyway. 1.1.2's list reader stays as the crash backup in 1.2 and the three releases after it.

## 8. If 1.2 is bad

Never pull 1.2 to "undo" it: it is the stepping stone, and a pull is never undone.

- **A bug, but it updates:** ship 1.2.1 (a fix release) as soon as it is ready. 1.2's own updater finds it; 1.1 to 1.1.3 read fix releases too; 0.23 to 1.0 stay on 1.2 through the latest mark until the next `v<major>.<minor>`.
- **It can't update at all** (the signed check offers nothing, for example a key problem): the phones on 1.2 can still update through Settings → Updates → "Check GitHub without the update signature", which reads tags and GitHub's digests and still checks the APK. Fix it in 1.2.1 and say in its release notes that 1.2 needs that manual check once.
- **It must stop being offered** (data loss, a crash on start): run **Pull a release** for `v1.2` with replacement `v1.1` (the release 0.23 to 1.0 can still install; 1.1.3 for 1.1 phones stays visible). The run refuses if no `v<major>.<minor>` would be left for the latest mark, and it moves the mark to that release before it marks 1.2 a prerelease. Then ship 1.2.1 or 1.3 as the new stone: set `UPDATER_STONE_TAG` to it. Phones already on 1.2 learn the pull from the next release's manifest.
- **The backup key is lost or leaked, the main key is fine:** pin a new backup and release with the repository variable `ALLOW_BACKUP_CHANGE=1` for that one release, then delete it. Phones on 1.2 and later releases before it keep the old backup as their spare until they update. Details in [maintaining.md](maintaining.md#update-key).
- **The update key leaked:** move `MAGLEV_UPDATE_KEY` to the backup key (every 1.2 phone pins it) and make a new backup, as in [maintaining.md](maintaining.md#update-key). Nothing installs that we didn't sign; the leaked key can only hide or pull releases until then.
