# Testing

Maglev has about 190 automated checks. Almost all of them are plain Node scripts in `scripts/` that finish in under a second. You can run all of them in 10 to 15 seconds.

## Run them

```
node scripts/run-checks.js
```

`npm run check` runs the same script.

It runs what CI's JS checks job runs: `tsc --noEmit`, everything `npm test` chains, everything `npm run test:search` chains, and everything `npm run test:assistant` chains. This is the one command to run before you push. It prints one line per check with PASS, FAIL or SKIP, the seconds, and one sentence saying what the check covers. A short summary follows. It exits 1 if anything fails. A check still running after two minutes is stopped and shown as `FAIL` with `timed out`.

```
node scripts/run-checks.js --area search      only the checks for one area (tsc always runs)
node scripts/run-checks.js --area ui,settings several areas
node scripts/run-checks.js --list             the areas and how many checks each has
node scripts/run-checks.js --quiet            print only what did not pass
node scripts/run-checks.js --all              also any check CI does not run (a script in `scripts/` that no npm script chains)
node scripts/run-checks.js --no-models        skip the TLA+ models (CI runs them in their own job)
node scripts/run-checks.js --jobs 8           run more checks at once (default 4)
```

The list of checks is read from `package.json`, so a script added to `npm test` is picked up. The sentence for each check lives in a table at the top of `scripts/run-checks.js`. If you add a check, add its row there. The runner warns when a row is missing.

The one-sentence description of every check is in that table and in the output. It is not copied into this page, so there is only one place to keep current.

### Why not just `npm test`

`npm test` stops at the first script that exits non-zero and says nothing about the rest. `run-checks.js` runs every check, reads the output as well as the exit code, and lists every failure at the end. It matters for two cases:

- **A check can print FAIL and still exit 0.** The reality contracts (`test-p3-reality-contracts.js`) exit 1 only when a P0 contract fails. A failing P1 or P2 contract prints a red line and exits 0, so `npm test` and the CI step pass. The runner treats a line that starts with `FAIL`, `❌` or `not ok` as a failure even when the exit code is 0, and marks it `[exit 0 but printed FAIL]`.
- **A check can skip part of itself.** See [Checks that skip](#checks-that-skip).

## Which checks for which change

Run the area that matches what you touched, then the full run before you open the PR.

| You changed | Run | Notes |
|---|---|---|
| Search screen, providers, sources, sort and filter | `--area search` | Includes the provider parsers, which run on recorded pages with no network |
| Browser, found files, tabs, history, bookmarks | `--area browser` | Kotlin is never compiled here. These read the Kotlin source as text |
| Transfers list, cards, swipe, filters | `--area transfers` | |
| Add flows, link downloads, share and quick share | `--area downloads` | |
| Torrent files, trackers, file health, remove files | `--area torrents` | |
| Native boundary, engine start and restart, foreground service, stream server | `--area engine` | The Rust and Kotlin sides are compiled only by CI |
| Settings pages, setting rows, the settings index | `--area settings` | A new row needs an entry in `utils/settingsIndex.ts` or `test-settings-coverage` fails |
| Theme, copy, fonts, motion, haptics, components | `--area ui` | `test-design-system` and `test-copy-voice` are the strict ones |
| Assistant | `--area assistant` | |
| Subtitles | `--area subtitles` | |
| Stats | `--area stats` | |
| Feeds and follow rules | `--area feeds` | |
| Watches | `--area watch` | |
| In-app updater | `--area updates` | |
| Version, plugins, manifest, release notes, icons, website | `--area build` | |

A check can belong to more than one area. `--list` shows the areas.

Speed: `tsc` takes about eight seconds and is the slowest. `test-browser-found-files` and `test-p3-reality-contracts` take about a second each. Every other check runs in under a second on a laptop. All of them in a row take about 30 seconds, and four at a time (the default) take 10 to 15.

## What the checks look like

There are four kinds. Knowing which one failed tells you where to look.

1. **Pure logic.** Imports a TypeScript module and calls it with known inputs: formatters, state machines, parsers, scoring, date and gate rules. Most of `utils/` is covered this way. Node 22.18 or newer runs the `.ts` source directly by stripping types, so there is no build step.
2. **Fixture parsers.** Search and subtitle providers run on recorded pages in `scripts/fixtures/`. No network. If a site changes its markup, the live app breaks and these still pass until someone records a new page.
3. **Source checks.** Reads files as text and asserts that the wiring is there: a Kotlin function exists, a JNI name matches on all three sides, a screen reads from a token, a setting reaches `toNativeConfig`. Kotlin and Rust are never compiled on a dev machine, so this is how the app side of the boundary is guarded between CI builds. They fail when code moves. Update the check in the same PR as the move.
4. **Repo rules.** Walk the whole tree: `test-design-system` (no hex outside `constants/`, no `fontFamily: 'monospace'`), `test-copy-voice`, `test-settings-coverage`, `test-route-guards`, `test-manifest-permissions`, `test-bundle-slim`.

### The reality contracts

`test-p3-reality-contracts.js` (also `npm run test:contracts`) is the check for "nothing is done until a contract proves it on real code". It runs named contracts (`C-ENG-1`, `C-PERM-1`, and so on) at three severities. P0 failures exit 1. P1 and P2 failures print but exit 0. Run it with `--only=P0`, `--only=P1` or `--only=P2` to narrow it. It also calls `test-search.js` as one of its contracts.

It skips what it cannot see on a dev machine: the compiled `.so` is gitignored, so the "real engine, not a simulator" size check is skipped locally and enforced by CI (see below).

## What CI runs

| Workflow | When | Job | What it runs |
|---|---|---|---|
| `ci.yml` | every push to `main` and `dev` (not for markdown, `docs/`, `screens/` or LICENSE changes), every pull request, manual, and nightly at 02:17 UTC on `dev`'s tree | **Models** | Installs Java and runs `scripts/check-models.js` (see [Models](#models)): every model on pull requests into `main`, on `main`, by hand and nightly; elsewhere only the models whose inputs changed since they last passed. Runs side by side with the other jobs; only **Sign with the release key** waits for it. Skipped on a push to `main` whose tree is exactly the pull request's (the pull request's run checked every model), and on a docs-only pull request |
| | | **Rust tests** | `cargo test` on `native/maglev-core` without the JNI feature, and on the TLS verifier shim. The job first fetches the seven filter lists the APK carries (`scripts/build-filter-lists.js`) and the filter tests compile them and run the canaries. Clippy runs but does not block |
| | | **JS checks** | `node scripts/run-checks.js --no-models --quiet` (tsc, `npm test` and `npm run test:assistant` in one parallel runner that also fails on a printed FAIL), `npm run test:search` (the offline search-provider fixtures), `npm run check:bridge`, `npm run check:exports`, and `node scripts/eval-assistant/run.js --fake` (a scripted model, no key, no network). Skipped only on a push to `main` that reuses the pull request's build |
| | | **Rust Android** | Builds `libmaglev_core.so` for each ABI (arm64-v8a only for `com.maglev.pr` builds, all three otherwise), or reuses the one built from the same `native/` and build workflow. Fails on a `.so` under 3 MB, a `.so` with fewer than 5 `librqbit` or `dht` strings, or a `.so` without 16 KB page alignment |
| | | **Build APK** | Prebuild and release build signed with the public test key, a check that every APK carries the test key and the expected app id (`com.maglev.pr` for pull requests into `dev` and other branches, `com.maglev` for `dev`, `main` and pull requests into `main`), a check that the build made exactly the APKs it should (arm64-v8a only for `com.maglev.pr` builds, no universal APK; all three ABIs plus the universal APK for pushes to `dev` and `main`, pull requests into `main` and the nightly run), versionCode check (base × 10 + ABI digit), a check that every `libpython.zip.so` (yt-dlp's Python runtime) was rewritten without its dead entries by `scripts/slim-python-runtime.py` and still holds what yt-dlp needs, then the Kotlin unit tests (`:maglev-engine:testDebugUnitTest`). Every Gradle call goes through `scripts/ci/gradle-retry.sh`, which runs it again (up to three times, with `--refresh-dependencies`) only when a dependency download failed |
| | | **Build app bundle (Accrescent APK set)** | Off unless CI is started by hand with `accrescent: true` (Accrescent isn't accepting new developers, and its rules forbid self-updaters): the app bundle, its versionCode and package, and a trial `bundletool build-apks` with the test key |
| | | **Sign with the release key** | Pushes to `dev` and `main` only, in the `release-signing` environment: re-signs the test-signed `com.maglev` build with the release key, checks every APK against the certificate pinned in `ReleaseSigner.kt` and that no file inside changed. See [maintaining.md](maintaining.md#signing) |
| | | **Reuse pull request APKs** | On a push to `main`, finds the pull request's own CI run when the tree is identical, so **Sign with the release key** re-signs its APKs and bundle instead of building again. Not a test |
| | | **What changed** | Pull requests into `dev` (and runs by hand with `compare_to`): when only docs changed (`.md`, `docs/`, `screens/`, `handbook/`, LICENSE), Models, Rust tests, Rust Android and Build APK skip themselves (a job skipped by its condition reports success, so main's required checks still report). JS checks always run. Also warns on each changed file a model's `code-paths.txt` lists |
| | | **CI result** | Every run: fails when any job failed or was cancelled (or, on a push to `dev` or `main`, when nothing was signed), passes when every job passed or was skipped by its condition. One check to read per commit |
| | | **Legacy updaters still reach the next release** | Pull requests that touch versioning, the ABI split, the updater or the release scripts: simulates this version, the next patch and the next minor against every legacy updater (`check-updater-reach.js --simulate`) |
| `e2e.yml` | manual (tag runs are off until the flows are repaired) | **Maestro flows** | The flows in `.maestro/` on an API 34 x86_64 emulator, against the APK CI built. Report-only: a failing flow warns and writes a summary but never turns the run red |
| `audit.yml` | Mondays 04:17 UTC, manual, and pull requests that change a lockfile | **cargo audit**, **npm audit** | Known advisories in Rust and npm dependencies. npm fails on high severity, production dependencies only |
| `release-apk.yml` | a `v*` tag, manual | **Reuse CI APKs**, **Build Android APK**, **Build and sign the update manifest**, **Publish release** | Fails unless the ref is a `v*` tag; refuses a rehearsal build (`rehearsal-retarget.js --refuse-in-release`) and a tree with the new updater that pins fewer than two update keys (`update-manifest.js keys --require`). Checks the tag against `app.json` (`bump-version.js check`), that every legacy updater reaches it, that the release notes build, then reuses main's APKs, or runs every model (**Models (fallback build)**) and builds them. The manifest job (in `release-signing`) builds and signs `maglev-update.json` and runs the legacy limits and 1.1.2's window on the real APKs. Signing refuses a key that any tag with the new updater doesn't pin, and the manifest must read the same through the stone's parsing rules. Publish checks under the `releases` lock that the signed pulled list holds every release pulled so far, creates a draft, checks every file against the manifest, checks the window again, publishes with `make_latest` explicit, and checks `/releases/latest` and the window. A run that stops before publishing deletes its own draft, and a re-run refuses to replace a draft that drafting made because a newer release supersedes it. Reused APKs must carry the pinned release certificate and `com.maglev`; the fallback build runs in the `release-signing` environment |
| `pull-release.yml` | manual | **Pull** | After `check-updater-reach.js pull-check`, plans what comes back from draft (only while drafting is on), checks the window and finds where the latest mark goes with the pull and the plan applied, and refuses when either fails. Then it publishes the planned drafts again, puts the latest mark on that release, marks the broken release a prerelease, and checks again |
| `check-signing-key.yml` | manual | **Check the release signing key** | That the `release-signing` secrets decode, open, sign a test APK, and give the pinned certificate. PASS or FAIL only, never a value |
| `pr-evidence.yml` | every pull request: opened, edited, new commits, ready for review | **PR evidence** | Warns, never blocks, when the description leaves an evidence section empty. See [the PR evidence check](#the-pr-evidence-check) |

**APK builds are opt-in on pull requests into `dev`.** The Rust Android build and **Build APK** skip on a pull request into `dev` (or any base except `main`) unless the pull request has the label `build-apk`. Adding the label starts a new run that builds the `com.maglev.pr` APK for a phone. **CI result** counts the skipped jobs as passed. Pushes to `dev` and `main`, pull requests into `main` (main requires the **Build APK** check) and the nightly run always build. A run started by hand has an `apk` input, on by default, so you can build a phone APK from any branch; turn it off to run the other jobs only. Because every label change starts a run, add `build-apk` before you push your last commit when you can.

**Models** runs at the same time as the other jobs, so the APK build starts at once. A failing model still fails the run, and `CI / Models` is a required check, so the pull request can't merge; **Sign with the release key** waits for it, so nothing is signed with the release key after a failing model. On a push to `main` it is skipped when **Reuse pull request APKs** found the pull request's run (identical tree, and a pull request into `main` checks every model); when `main` builds for itself it runs every model. The release workflow runs the models only before its fallback build: reused APKs come from `main`'s successful run. The job stops after 15 minutes, and TLC stops after 5 minutes on one model.

Which models CI runs:

| Run | Models |
|---|---|
| Pull request into `main`, push to `main` that builds, started by hand, nightly | Every model (`node scripts/check-models.js`) |
| Pull request into `dev` or another branch, push to `dev`, started by hand with `compare_to` | `--skip-unchanged`: only the models whose inputs changed since they last passed |

A model's inputs are its `.cfg`, every `.tla` in its folder, the TLC jar, `check-models.js` itself and the Java version; TLC reads nothing else, so the same inputs give the same result. A changed `.tla` runs every `.cfg` in its folder again, rejected designs included; a changed `.cfg` runs only itself; a README runs nothing. A run where a model passed leaves a marker named by the hash of its inputs in `.cache/models/passed/`. The nightly run and the pull request into `main` still run every model. CI keeps `.cache/models` with `actions/cache`: each run restores the newest copy its branch can read (its own, its base branch's, or `main`'s) and saves a new one when it passes. A pull request's copy stays in its own scope, so it can never make `dev` or `main` skip a model.

The Rust and Kotlin tests, the APK build, the signing check and the `.so` gate run only in CI. Nobody installs Rust or Gradle locally. If CI reports a compiler error, fix it from the log.

### Checks CI does not run

Two checks exist that no npm script that CI runs chains, so CI never runs them. You need to run them yourself:

- **`test-ux-027`** is chained only by `npm run test:update`.
- **`test-browser-tabs-native`** is listed in no npm script.

`node scripts/run-checks.js --all` runs them. `test-ux-027` and `test-browser-tabs-native` currently fail, because the code they read moved and the checks weren't updated. CI doesn't run them, so they don't block a pull request. Fix or delete a stale check you find; don't leave it red and unlisted.

## Drift checks

These two are checks, not tests, and need no device or toolchain. Both exit 1 and print one line per problem.

- `npm run check:bridge` compares the three sides of the native bridge. Every Kotlin `external fun` must have its Rust `Java_...` symbol and the other way round. Every `Function`/`AsyncFunction` a Kotlin module declares must be used from TypeScript, and every native method TypeScript calls must be declared in Kotlin. The mock engine needs no check: `tsc` already makes it implement the same interface as the real bridge.
- `npm run check:exports` lists exported symbols that nothing references. Delete the export, or add it to the `ALLOW` list at the top of `scripts/check-dead-exports.js` with a reason.

## Reading a failure

A check prints `ok  <what it asserted>` for each assertion and `FAIL <what it asserted>` for each failure, then a count and exit code 1. The FAIL text is the assertion's own name, so read it as a sentence: `FAIL held redirect: !request.hasGesture()` means a source check looked for that text in the Kotlin file and did not find it.

`run-checks.js` collects those lines under **Failures** with the command to rerun just that check:

```
Failures

test-browser-tabs-native (exit 1), reproduce with: node scripts/test-browser-tabs-native.js
  FAIL handleNewWindow: gesture emits onNewWindow gesture true
```

To find what to fix:

1. Rerun the one script. Its full output has the assertions around the failure.
2. Open the script and search for the FAIL text. The assertion shows which file it reads and what it expects.
3. Decide which side is wrong. A source check that fails after you moved code usually needs the check updated. A state machine or fixture check that fails usually means your change broke the behaviour.
4. If a check complains about Node, use Node 22.18 or newer.

To read logs for FAIL lines, use `grep -n FAIL`.

## Checks that skip

A check can skip part of itself when the machine cannot see something it needs. Today that is the compiled `.so`, which is gitignored: the "real engine, not a simulator" size check is skipped locally and enforced by CI (see above).

`run-checks.js` shows these as `SKIP` with the reason and ends with a list. `SKIP` here means "part of this check did not run". Everything else in the same script still ran and passed, because a script that failed would be `FAIL`.

## Models

State machines are modelled in TLA+ under `specs/`. `npm run models` (script `scripts/check-models.js`) downloads `tla2tools.jar` once into `.cache/tla/`, verifies its checksum, and runs TLC on every `.cfg` file under `specs/`. Each cfg's first line says whether it should pass or should fail on a named rule (and, optionally, after how many steps), and the run fails when the result differs. It needs Java 11 or newer and says so if Java is missing. Offline, it needs the jar already in `.cache/tla/`. `run-checks.js` runs it first when Java 11 or newer is installed and stops if it fails; without Java it prints one line and goes on. CI runs it in the job **Models** of `ci.yml` (see [What CI runs](#what-ci-runs) for which models each run checks), and a release runs it before its fallback build.

It runs several models at once and prints the results in file order. Each model gets its own Java process (TLC keeps its state in static fields and ends with `System.exit`, so models can't share one); each process gets its own temporary folder, because TLC copies the standard modules there before parsing. A heavy model (over 10 seconds last time, or one expected to pass with no time yet) gets half the cores as TLC workers, every other model one. The heaviest start first, by the times in `.cache/models/timings.json`. A model expected to fail that ran on several workers keeps that result only when it is exactly the expected rule and step count; anything else is decided again on one worker, where TLC's search order is fixed, so the reported path is the shortest.

```
npm run models                                       every model
node scripts/check-models.js specs/<feature>         one folder (or one .cfg)
node scripts/check-models.js --skip-unchanged        what CI runs on pull requests into dev
node scripts/check-models.js --must-pass             only the must-pass models
node scripts/check-models.js --mapped-code origin/dev  run nothing; warn on changed files a model's code-paths.txt lists
node scripts/check-models.js --jobs 2                use 2 cores (default: all)
```

Run it when you change a state machine or add a feature that moves between states. See [state-machines.md](state-machines.md) for when a change needs a model and how to write one.

## End-to-end and phone checks

These are not part of `run-checks.js`. They need a device.

- **Maestro flows** (`.maestro/`, 21 flows). Each drives the real app: onboarding, adding a magnet, pause and resume, search and add, transfers filters and removal, every Settings screen, a settings round trip through a restart, feeds, the browser's found files. `.maestro/README.md` lists each flow. CI runs them when started by hand from Actions (tag runs are off until the flows are repaired). To run them on a phone: `npm run e2e:phone`. **This clears the app's data and deletes downloads on that device.** Use a spare phone or an emulator.
- **Device checks** (`scripts/device/`). `test-link-faults.sh` breaks link downloads on purpose (dropped parts, short bodies, servers that refuse extra connections, no range support) and checks each file's SHA-256. `test-service-restart.sh` checks that the service comes back after Android kills the app. They run over `adb` and delete only files they made.
- **Performance snapshot** (`scripts/perf/measure.sh <label>`). Cold start, scroll jank, idle CPU and memory on a device. Run it before and after a change you think affects speed.
- **Assistant eval** (`npm run eval:assistant`). Runs the real Assistant code against a real model over 25 scenarios. Needs an OpenRouter key in `.env.local`. With `--fake` it uses a scripted model and needs neither a key nor a network, and CI runs that form.

### Reading a PR build over adb (no screenshots)

**Debug levels.** A pull request into `dev` (or any base but `main`) builds an APK with the `build-apk` label, and a second label picks how much debugging that APK carries. Adding or removing a level label starts a new run.

| Label | Level | What the `com.maglev.pr` APK has |
|---|---|---|
| `apk-debug-off` | 0 | No debug hooks: no receiver, no WebView inspection. Closest to the release. |
| none (the default) | 1 | The state dump, WebView DevTools and the PR-only logs, as before. |
| `apk-debug-trace` | 2 | Level 1, plus the `ui` section in the dump and one `MaglevDebug` log line for each screen, sheet or keyboard change. |

With both level labels, the higher one wins (trace). A pull request into `main` always builds the real `com.maglev` with no hooks, whatever its labels. CI reads the finished APK's manifest and fails the build when the receiver or the level 2 marker does not match the level.

Every APK CI builds for a pull request whose base is not `main` (dev, feature branches, forks), and every run started by hand, is this `com.maglev.pr` build (`MAGLEV_APP_VARIANT=pr` in `ci.yml`). Pull requests into `main`, pushes to `dev` and `main` and releases build the real `com.maglev` with no hooks. Builds of `com.maglev.pr` carry debug hooks that the released app does not have. `plugins/withPrBuild.js` adds them to the manifest, so a build without `MAGLEV_APP_VARIANT=pr` has no receiver and no marker.

- **State dump.** Only the shell can send the broadcast (the receiver needs `android.permission.DUMP`).

  ```
  adb shell am broadcast -a com.maglev.pr.DEBUG_DUMP -n com.maglev.pr/com.maglev.engine.debug.DebugDumpReceiver
  adb shell cat /sdcard/Android/data/com.maglev.pr/files/debug/state.json
  ```

  The file holds the version, transfers (id, name, state, progress and total bytes, speeds, error code), the video and link queues, Boost status, network state, the engine's settings with secrets removed, the found files of the tab on screen, notification channels, active notifications and the last warnings and errors. Web addresses lose their queries. Cookies, tokens, debrid keys, sign-in data and browsing history are never in it. Logcat tag `MaglevDebug` gets a one-line summary. The same text prints from `adb shell dumpsys activity service com.maglev.pr/com.maglev.engine.service.MaglevTorrentService` while that service is running.
- **Screen and sheets (level 2 only).** The dump gains a `ui` object: `route` (the route pattern, for example `/torrent/[id]`, never the address with its ids), `params` (every value is `[redacted]` except short choices under the keys `tab`, `section` and `range`), `screenTitle` (only on a screen with no dynamic part), `sheets` (the open sheets, dialogs and cards by name, top one last; the name is the `testID` or just `sheet`, `dialog` or `card`), `keyboard` (`open` or `closed`), `focused` (the accessibility label of the focused input, or null) and `at` (when anything last changed, in ms). Run the dump command above, then read `state.json`. Sheets and dialogs report through `useOverlayTracking`, so a new one needs nothing extra; give it a `testID` to get a useful name. Labels that look like an address or a file name show as `[hidden]`. Below level 2 the app never sends this and the dump has no `ui`.
- **WebView.** Pages can be inspected over USB: open `chrome://inspect` on a computer, or `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` and read `http://localhost:9222/json`.
- **Screen text.** `adb exec-out uiautomator dump /dev/tty` lists what is on screen. It can lag the screen, so take a fresh screenshot before a tap.

A PR that changes something on screen should list the steps a reviewer can repeat on a phone. See [contributing-well.md](contributing-well.md).

## The npm scripts

| Script | What it runs |
|---|---|
| `npm test` | All unit, source and contract checks, one after another, stopping at the first failure |
| `npm run test:assistant` | The 27 Assistant checks. Run it separately: CI does, and the prompt has a 2,400-token budget |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:contracts` | The reality contracts only |
| `npm run test:search` | The ten search and source checks (CI runs all of them) |
| `npm run test:update` | Updater checks, including `test-ux-027` |
| `npm run test:manifest-permissions` | The release manifest asks only for permissions Maglev uses on purpose |
| `npm run test:version`, `test:feeds`, `test:rates`, `test:format`, `test:trackers`, `test:error-actions`, `test:admission`, `test:remove-files`, `test:tracker-edit`, `test:follow`, `test:done-actions`, `test:url-download`, `test:font-style`, `test:search-title-lines` | One check each, for a quick loop while you work |
| `npm run models` | TLA+ model checks (needs Java) |
| `npm run check` | `scripts/run-checks.js` |
| `npm run check:bridge` | `scripts/check-bridge.js`, the native bridge name check (see [Drift checks](#drift-checks)) |
| `npm run check:exports` | `scripts/check-dead-exports.js`, the dead export check |
| `npm run eval:assistant` | The Assistant eval above |
| `npm run e2e:phone` | The Maestro flows on a phone |

Before you push, run `npm run check` and `npx tsc --noEmit`, plus `npm run models` when you touched a model or a feature's states. CI runs the models next to the other jobs; a failing model fails the run and blocks the merge.

## The PR evidence check

Every pull request runs `scripts/check-pr-evidence.js` (workflow **PR evidence**). It warns, and never blocks, when:
- "How a reviewer can check it" is empty;
- "Screens" is empty, or says "none", while the change touches `app/`, `components/`, `constants/`, `assets/` or Android resources;
- "Rules this keeps" is empty while the change touches `specs/`, code named in a model's actions table, or carries the `needs-model` label.

Edit the description and the check runs again. Drafts and bot PRs are skipped. Run it locally with `PR_BODY="$(cat body.md)" node scripts/check-pr-evidence.js --files changed.txt`.
