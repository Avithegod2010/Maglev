# Updater rehearsal in a throwaway fork

Before 1.2 ships, run the whole update path once where nothing real can break: a phone on a 1.1.2 build updates to a 1.2 build through GitHub, a signed manifest is checked, a release is pulled, and the release list fills up until 1.1.2's 20-release window is tested. Everything happens in a throwaway fork with throwaway keys, and the app under test installs as **Maglev Rehearsal** (`com.maglev.rehearsal`) next to the real app.

The owner creates the fork and every key. Nothing here touches `Kaos599/Maglev`, its secrets or its releases.

Design: [designs/updater-never-strand.md](designs/updater-never-strand.md). Models: [specs/app-updater/](../specs/app-updater/README.md). Release checklist: [release-1.2.md](release-1.2.md).

## What it proves, and what it doesn't

It proves, on a real phone and real GitHub: 1.1.2's list reader finds the stone; the stone's signed check verifies a manifest from the workflow; resume, the space check, install and the recheck work; a pull reaches the phone; the release workflow's guards (window, latest mark, manifest, key continuity) behave as the handbook says; drafting a published release does what the design needs (the 6-step fork test).

It doesn't prove: anything about 0.23 to 1.0 (rehearse them only if you want: same steps, older tags); the real signing key or the real update keys; F-Droid's or Obtainium's own behaviour beyond what step 6 of the fork test checks.

## How a rehearsal build differs: `scripts/rehearsal-retarget.js`

The updater's targets are compiled in: the repository id and URLs, the pinned APK certificate, the pinned update keys, and the package name it checks. A rehearsal build has to change all of them, including in the 1.1.2 tree, which predates any switch we could add now. So the switch is a source edit, made by one script, never an option a release build reads:

```sh
node scripts/rehearsal-retarget.js --root <checkout> --repo <you>/Maglev-rehearsal --repo-id <fork id> \
  --cert-sha256 <rehearsal certificate SHA-256> --update-keys <main spki>,<backup spki> [--dry-run]
```

It edits, and stops without writing anything if any expected line is missing:

| File | Change |
|---|---|
| `utils/update/check.ts`, `utils/update/index.ts`, `update/ReleasePicker.kt`, `update/UpdatePicker.kt` | `Kaos599/Maglev` URLs become the fork's |
| `update/UpdatePicker.kt` (1.2 only) | `REPO_ID` becomes the fork's id |
| `update/UpdateKeys.kt` (1.2 only) | pins the rehearsal update keys |
| `update/ReleaseSigner.kt` | pins only the rehearsal certificate |
| `update/AppUpdater.kt`, `utils/update/index.ts` | the package check is `com.maglev.rehearsal` |
| `scripts/update-manifest.js`, `ci.yml`, `release-apk.yml` (1.2 only) | their package checks follow |
| `app.json`, new `plugins/withRehearsal.js` | `applicationIdSuffix ".rehearsal"`, label "Maglev Rehearsal" |
| new `.rehearsal.json` | records what was changed |

Fail-closed, both ways:

- The script refuses `--repo Kaos599/Maglev`, its repository id `1441873455`, the real certificate, a checkout whose `origin` is `Kaos599/Maglev`, and any run inside GitHub Actions.
- `release-apk.yml` runs `rehearsal-retarget.js --refuse-in-release` before anything else. In `Kaos599/Maglev` it fails when `.rehearsal.json` or `plugins/withRehearsal.js` exists, or when the repository id, the release URLs, the pinned certificate or the package check differ from the real values, whoever changed them. In any other repository it only reports, so the fork can release its rehearsal builds.

## Setup (once)

### a. The fork

1. On GitHub, fork `Kaos599/Maglev` to your account as `Maglev-rehearsal`. Untick "Copy the `main` branch only": the rehearsal needs `dev` and the tags. Or: `gh repo fork Kaos599/Maglev --fork-name Maglev-rehearsal --clone=false --default-branch-only=false`.
2. In the fork: Settings → Actions → allow actions. Turn off the **Pages** workflow (Actions → Pages → Disable): the fork has no F-Droid key and no site to publish.
3. Note the fork's repository id: `gh api repos/<you>/Maglev-rehearsal --jq .id`.
4. Clone it next to your Maglev checkout: `git clone https://github.com/<you>/Maglev-rehearsal ~/Maglev-rehearsal`. Its `origin` is the fork; the retarget script checks that.

### b. Throwaway keys

All of these are for the fork only. Make them in an empty folder and delete them when the rehearsal ends. Never reuse them, never use the real ones.

APK signing keystore, the same shape as `scripts/create-release-key.sh` makes:

```sh
umask 077
PASS="$(openssl rand -base64 32 | tr -d '/+=\n' | cut -c1-40)"; export PASS
keytool -genkeypair -keystore rehearsal.jks -storetype PKCS12 -alias rehearsal -keyalg RSA -keysize 4096 \
  -validity 10000 -dname "CN=Maglev Rehearsal" -storepass:env PASS -keypass:env PASS
CERT=$(keytool -list -v -keystore rehearsal.jks -alias rehearsal -storepass:env PASS \
  | sed -n 's/.*SHA256: //p' | head -1 | tr -d ':' | tr 'A-F' 'a-f')
echo "$CERT"
```

Update keys, main and backup:

```sh
openssl ecparam -name prime256v1 -genkey -noout -out update-main.pem
openssl ecparam -name prime256v1 -genkey -noout -out update-backup.pem
MAIN=$(openssl ec -in update-main.pem -pubout -outform DER | base64 | tr -d '\n')
BACKUP=$(openssl ec -in update-backup.pem -pubout -outform DER | base64 | tr -d '\n')
```

Put them in the fork (`R=<you>/Maglev-rehearsal`):

```sh
# 1.1.2's workflows read the signing key from repository secrets.
base64 -i rehearsal.jks | tr -d '\n' | gh secret set MAGLEV_KEYSTORE_B64 --repo "$R"
printf '%s' "$PASS" | gh secret set MAGLEV_KEYSTORE_PASSWORD --repo "$R"
printf '%s' "$PASS" | gh secret set MAGLEV_KEY_PASSWORD --repo "$R"
printf '%s' rehearsal | gh secret set MAGLEV_KEY_ALIAS --repo "$R"
# 1.2's workflows read them, and the update key, from the release-signing environment.
gh api -X PUT "repos/$R/environments/release-signing" > /dev/null
base64 -i rehearsal.jks | tr -d '\n' | gh secret set MAGLEV_KEYSTORE_B64 --env release-signing --repo "$R"
printf '%s' "$PASS" | gh secret set MAGLEV_KEYSTORE_PASSWORD --env release-signing --repo "$R"
printf '%s' "$PASS" | gh secret set MAGLEV_KEY_PASSWORD --env release-signing --repo "$R"
printf '%s' rehearsal | gh secret set MAGLEV_KEY_ALIAS --env release-signing --repo "$R"
gh secret set MAGLEV_UPDATE_KEY --env release-signing --repo "$R" < update-main.pem
```

Keep `update-backup.pem` aside: step 8 of the release sequence uses it.

### c. The two rehearsal builds

Both are built by the fork's own workflows from retargeted trees. The 1.1.2 tree's release workflow builds and publishes it; the 1.2 candidate's does the same with the manifest.

```sh
cd ~/Maglev-rehearsal
RET=~/OS/Maglev/scripts/rehearsal-retarget.js   # from a checkout that has the script (1.2 candidate)
ARGS=(--repo "$R" --repo-id <fork id> --cert-sha256 "$CERT" --update-keys "$MAIN,$BACKUP")

# 1.1.2. The fork's v1.1.2 tag points at the real commit; move it to the retargeted one.
git switch -c rehearsal/1.1.2 v1.1.2
node "$RET" --root . "${ARGS[@]}" --dry-run && node "$RET" --root . "${ARGS[@]}"
git add -A && git commit -m "rehearsal: retarget 1.1.2 at the fork"
git push origin rehearsal/1.1.2
git push origin :refs/tags/v1.1.2 && git tag -f v1.1.2 && git push origin v1.1.2

# 1.2 candidate: the tip of the branch that will become 1.2 (dev once docs/updater-never-strand is merged).
git fetch https://github.com/Kaos599/Maglev.git dev:upstream-dev
git switch -c rehearsal/1.2 upstream-dev
node "$RET" --root . "${ARGS[@]}"
git add -A && git commit -m "rehearsal: retarget 1.2 at the fork"
git push origin rehearsal/1.2
```

The 1.2 candidate must already be version 1.2 (`npm run version:minor` on the candidate, with `release-notes/1.2.md`), or bump it on `rehearsal/1.2` before you tag. Check the diff of each retarget commit before pushing: only the lines in the table above may change.

What to expect from the 1.1.2 tag: the fork's 1.1.2-era `release-apk.yml` finds no CI build for the commit, builds the four APKs, signs them with the rehearsal keystore and publishes `v1.1.2` without the latest mark (a fix release). If that workflow refuses for a fork-only reason, upload the four APKs from its run by hand with `gh release create v1.1.2 --repo "$R" --latest=false Maglev-v1.1.2-*.apk`: the list reader only needs the four names and GitHub's digests.

## Release sequence in the fork

Set the fork's variables first: none. `UPDATER_STONE_TAG` stays unset until step 3, and `UPDATER_DRAFT_SUPERSEDED` stays unset except in the fork test.

| Step | Do | Expect |
|---|---|---|
| 1 | Release 1.1.2 (above). | `v1.1.2` published, 4 APKs, not latest. |
| 2 | On `rehearsal/1.2`: `git tag v1.2 && git push origin v1.2`. | `release-apk.yml`: tag check, not-a-rehearsal check reports the fork, `keys --require` passes, reach and notes pass, the fallback build runs, the manifest job signs `maglev-update.json` with the rehearsal main key, publish creates a draft, `check-release` passes, publish with `make_latest=true`, the public manifest download verifies, `latest` and `window` pass. |
| 3 | `gh variable set UPDATER_STONE_TAG --repo "$R" --body v1.2` | |
| 4 | Without a token: `curl -s https://api.github.com/repos/$R/releases/latest \| jq .tag_name` | `"v1.2"` |
| 5 | Download `maglev-update.json` and `.sig` from the release without a token and check them: `openssl dgst -sha256 -verify <(openssl ec -in update-main.pem -pubout) -signature <(base64 -d < maglev-update.json.sig) maglev-update.json` | `Verified OK`; the file lists the four APKs with the release's digests and `"pulled": []`. |
| 6 | Bump the candidate to 1.3 on a branch from `rehearsal/1.2`, tag `v1.3`, push. | Published, latest moves to `v1.3`, its manifest's `pulled` is still empty. |
| 7 | Actions → **Pull a release** → tag `v1.3`, confirm `v1.3`, replacement `v1.2`. | The run finds `v1.2` for the latest mark before changing anything, marks `v1.3` a prerelease, puts the mark on `v1.2`, `latest` and `window` pass. The summary lists `v1.3` as pulled. |
| 8 | Try to pull `v1.2` (no replacement). | Refused: `v1.2` is the stepping stone and the newest release for Android at minSdk 24. Nothing changes. |
| 9 | Release 1.3.1 (bump, tag `v1.3.1`). | Its manifest lists `{ "versionCode": 10300, "tag": "v1.3" }` under `pulled`. Not latest (a fix release); `latest` still `v1.2`. |
| 10 | Key continuity: make a fresh P-256 key, pin its public half as `MAIN_SPKI_B64` on a 1.4 branch (keep the rehearsal backup as `BACKUP_SPKI_B64`), put the fresh private key in the fork's `MAGLEV_UPDATE_KEY`, tag `v1.4`. | The manifest job fails at signing: `v1.2`, `v1.3` and `v1.3.1` don't pin the fresh key, so phones on them could never verify 1.4. Put `update-backup.pem` in `MAGLEV_UPDATE_KEY` and re-run the failed jobs: it signs with the backup, which every tag pins, and publishes. |

### Window stress test (19 places)

`scripts/rehearsal-window.js` adds releases 1.1 to 1.1.2 can't use (tags `v9.0-fill01`, …; refuses `Kaos599/Maglev`):

```sh
export GH_TOKEN=<token with write access to the fork>
node scripts/rehearsal-window.js --repo "$R" add 1 --beta     # the rolling beta's place
node scripts/rehearsal-window.js --repo "$R" status           # the list and the workflow's window check
node scripts/rehearsal-window.js --repo "$R" add 15
node scripts/rehearsal-window.js --repo "$R" status
```

Keep adding one at a time and run `status` each time. With `beta` counted, the check passes while the newest release 1.1.2 can install (`v1.3.1` or `v1.2`) is within 19 places and fails from the release that pushes it to place 20. Then:

- Tag one more release (`v1.5`) in that state: the manifest job's window check refuses it before signing, and nothing is published.
- `node scripts/rehearsal-window.js --repo "$R" clean --beta` removes every filler and its tag; `status` passes again.

### Drafting fork test (the design's 6 steps)

The precondition for `UPDATER_DRAFT_SUPERSEDED`. Use a release that is superseded, such as `v1.3.1` after `v1.4`:

1. `gh api -X PATCH repos/$R/releases/<id> -F draft=true`. The call succeeds for a published release; `git ls-remote origin refs/tags/v1.3.1` still shows the tag.
2. Without a token: `curl -s "https://api.github.com/repositories/<fork id>/releases?per_page=100"` and `curl -s "https://api.github.com/repos/$R/releases?per_page=20"`. `v1.3.1` is in neither.
3. Without a token: `curl -sI https://github.com/$R/releases/download/v1.3.1/Maglev-v1.3.1-arm64-v8a.apk`. 404.
4. `curl -s https://api.github.com/repos/$R/releases/latest`. The intended plain release (`v1.4`, or `v1.2` if 1.4 isn't plain).
5. `gh api -X PATCH repos/$R/releases/<id> -F draft=false -f make_latest=false`, then `/releases/latest` again: unchanged.
6. F-Droid and Obtainium: run `scripts/build-fdroid-repo.sh` locally with `GITHUB_REPOSITORY=$R` against the fork while the release is a draft (it must leave it out), and add the fork to Obtainium on a spare profile: it must not list the draft.

Then set `UPDATER_DRAFT_SUPERSEDED=true` in the fork, release once more, and check the run's drafting step: it drafts only superseded releases, never `v1.2` or `beta`, and `latest` and `window` pass after it.

## Phone steps

On the Android 16 phone, with USB debugging, next to the real Maglev. The rehearsal app is "Maglev Rehearsal"; it never touches `com.maglev`. Use `--package com.maglev.rehearsal` with the device scripts.

| # | Do | Expect |
|---|---|---|
| 1 | Before step 2 of the release sequence: `adb install Maglev-v1.1.2-arm64-v8a.apk` from the fork's `v1.1.2` release. Open it, Settings → Updates → Check. | "You're up to date". The phone has 1.1.2's updater. |
| 2 | After step 2: Check again. | 1.2 is offered (1.1.2's list reader, by tag and GitHub's digest). |
| 3 | Download. Halfway, turn Wi-Fi off, then on. | The download continues where it stopped. |
| 4 | Install. | Android's confirm screen, then Maglev Rehearsal 1.2 (`adb shell dumpsys package com.maglev.rehearsal \| grep versionName` shows 1.2). |
| 5 | Check. | "You're up to date": the signed check verified the 1.2 manifest. |
| 6 | After step 6 (1.3): Check. Download, don't install. | 1.3 offered, downloaded, Install waiting. |
| 7 | After step 7 (pull 1.3): tap "Check again" on the 1.3 card. Then repeat steps 6 and 7 on a fresh 1.3-like release and tap Install instead. | "Check again": the card goes and the check says up to date (only 1.3's prerelease flag says it is pulled so far). Install: nothing installs, since the check right before the install no longer picks it, and the file is deleted. Left alone instead, the next daily background check deletes the file and the "ready" notice, and the app drops the card at its next daily check. |
| 8 | After step 9 (1.3.1): Check. Tap "Skip this version" on the 1.3.1 card. | 1.3.1 offered; its signed list names 1.3 as pulled, and the phone keeps that. |
| 9 | Delete `maglev-update.json` and `.sig` from `v1.3.1`, clear the prerelease flag on `v1.3` in the web UI, Check. Then upload the two files again (`gh release upload --clobber`) and put the flag back. | Nothing offered, and it says it couldn't verify the update information: 1.3 stays hidden although GitHub now shows it as a normal release, because the pull is remembered. Before step 9 of the release sequence this can't pass: until a signed list names the pull, the flag is all the phone has. |
| 10 | Check, install. | 1.3.1 offered (a Check you tap ignores the skip) and installed. |
| 11 | Delete `maglev-update.json` from the newest release, Check. | It offers nothing newer and says it couldn't verify the update information. Settings → Updates → "Check GitHub without the update signature" finds it, says so, and still checks the file before installing. Upload the manifest again afterwards (`gh release upload --clobber`). |
| 12 | Fill storage until less than 2.5 times the APK's size is free, then Check and Download. | No download starts; the card says there isn't enough space. |
| 13 | Window: `adb uninstall com.maglev.rehearsal`, install the 1.1.2 rehearsal APK again, fill the window to 18 unusable releases, Check. | 1.1.2 still offers the newest release it can install. At 19 it offers nothing, which is what the window check exists to prevent. |

## Clean up

- Delete the fork (Settings → Delete this repository), and every key file: `rehearsal.jks`, `update-main.pem`, `update-backup.pem`.
- Uninstall Maglev Rehearsal from the phone: `adb uninstall com.maglev.rehearsal`. Never uninstall `com.maglev`.
- Nothing from the rehearsal branches ever goes to `Kaos599/Maglev`; the release workflow refuses it anyway.
