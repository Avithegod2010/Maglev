# Nightly and beta builds with full diagnostics

Status: proposed. A plan only. Nothing here is built. The owner chooses among the options below, then the model in [What needs a model](#what-needs-a-model) is written and approved, then code.

Goal: people who want to help can run a build of `dev` from last night, or a release candidate, next to their normal Maglev. When something breaks, they tap one button and get a file that explains what happened, which they send by hand. Nothing leaves the phone on its own. The stable app, its updater, its users on 0.23 to 1.1.2, and the F-Droid, Obtainium and Accrescent listings see no change at all.

## Contents

1. [What exists today](#what-exists-today)
2. [Hard limits this plan must respect](#hard-limits-this-plan-must-respect)
3. [Decision 1: channel model](#decision-1-channel-model)
4. [Decision 2: where the builds live](#decision-2-where-the-builds-live)
5. [Decision 3: version codes](#decision-3-version-codes)
6. [Decision 4: signing](#decision-4-signing)
7. [Decision 5: full diagnostics](#decision-5-full-diagnostics)
8. [Cadence and triggers](#cadence-and-triggers)
9. [How testers install and update](#how-testers-install-and-update)
10. [Notes, feedback and phone testing](#notes-feedback-and-phone-testing)
11. [What needs a model](#what-needs-a-model)
12. [Phases](#phases)
13. [Costs](#costs)
14. [Open questions for the owner](#open-questions-for-the-owner)
15. [Sources](#sources)

## What exists today

Diagnostics already in the app. All of them are local, and the user shares them by hand.

| What | Where | What it holds | Limits |
|---|---|---|---|
| Crash log | `utils/crashLog.ts`, shown in About and on the route error screen | The last 20 JS errors (global handler and error boundary): time, version, screen, name, message, stack (4 KB). Redacted on write and again on copy. "Copy details" puts a plain report on the clipboard. | JS only. A Kotlin crash, a Rust panic, a native crash or an ANR leaves nothing. |
| Debug log | `DebugLog.kt`, About › Export debug log | Version and versionCode, device, Android version, settings with secrets removed (`DebugLogRedactor.redactConfig`), the last 2,000 logcat lines of our own process, redacted, at most 2 MB. Shared through the share sheet after a warning dialog. | logcat is a small ring buffer in RAM. A crash before the export, a restart or a busy hour pushes the useful lines out. Only what was logged at the time is there. |
| Engine logs | `native/maglev-core/src/android_log.rs` | The core's `tracing` events at info and above, to logcat under `MaglevCore`. | Debug and trace levels are dropped. Nothing is kept on disk. |
| Engine error screen | `app/engine-error.tsx` | "Copy details" for a failed engine start. | One screen. |
| Bug report | `buildIssueUrl` in `utils/update/check.ts` | Opens `bug.yml` with version, Android and device filled in. | No attachment; the user has to export the log separately. |
| Trace lines | `debug/pencil-trace` branch, `utils/debugTrace.ts` | `MaglevTrace: #seq +ms tag msg` to logcat, for one tap investigation. Marked "not for merge". | Logs in release builds too, so it can't ship as it is. |
| Restart reason | `RestartEntry.kt` | Reads `ApplicationExitInfo` to tell a user-requested stop from a kill. | Used for one decision, not stored. |

The privacy promise these must keep: the README says "no ads, no analytics SDKs and no account", SECURITY.md treats "Maglev sending data anywhere you did not ask it to" as a vulnerability, and the PR template asks for "no tracking, analytics or new network calls the user didn't ask for". The plan below keeps every one of these, in beta builds too.

## Hard limits this plan must respect

1. **The 20-release window.** Apps 1.1 to 1.1.2 read `GET /repos/Kaos599/Maglev/releases?per_page=20` and pick from that page (`utils/update/check.ts:10`, and the Kotlin copy in 1.1.2). They skip prereleases, but a prerelease still takes one of the 20 places. One nightly a day as a release on this repository would push the stepping-stone release out of their window in under three weeks, and they would never be offered an update again. So **no nightly or beta is ever a release, prerelease or draft-turned-published on `Kaos599/Maglev`.** The design in PR #322 lists this as a promise for as long as 0.23 to 1.1.2 are supported: "fewer than 20 releases (prereleases count) are published between two normal releases".
2. **Pages is nearly full.** `pages.yml` already builds the self-hosted F-Droid repo from the last 5 releases, three ABIs each, about 630 MB of APKs, inside a site limit of 1 GB. There is no room for nightly APKs there.
3. **The stable updater only accepts `com.maglev`.** `AppUpdater.kt` refuses an archive whose package isn't `com.maglev` and pins the release certificate in `ReleaseSigner.RELEASE_CERTS`. A build with another app id or another key needs its own values here, or its updater either turns itself off (foreign signer) or downloads a stable APK every day and refuses it (wrong package).
4. **Schedules.** A `schedule` trigger runs only from the default branch, which is `main`, and GitHub turns schedules off in a public repository after 60 days with no activity.
5. **No paid services, no telemetry.** Crash reporting services, hosted log stores and paid runners are out, including free tiers that collect data.
6. **The stable app gets zero overhead.** Full diagnostics are compiled out of release builds, not just switched off.

## Decision 1: channel model

### Option A: a separate app, `com.maglev.beta`, installed next to Maglev

One extra app id carries both nightlies and release candidates. It is labelled "Maglev Beta" with a marked icon, so the two are never confused in the launcher, the share sheet or the notification shade. The PR builds being added in a parallel change (`com.maglev.pr` with a committed test key) prove the mechanics: every authority, notification channel, WorkManager name and share target must already derive from the app id for those to install side by side.

Pros:
- The stable app is untouched. Stable users can't see a beta by any path, because the beta lives under a different package that the stable updater refuses.
- Version codes are independent (see [Decision 3](#decision-3-version-codes)). A nightly can never block a stable update or force a downgrade.
- Going back is free: uninstall Maglev Beta. Nothing to migrate, no data loss in the stable app.
- The beta can run newer database and settings migrations without risk to the user's real library.
- Obtainium and the F-Droid beta repo treat it as its own app, so their stable entries stay clean.

Cons:
- It starts empty. Testers don't test on their real library unless they import a backup (`app/settings/backup.tsx` already exports and imports settings, feeds and history; the beta can import a stable backup, never the other way round).
- Two apps can both be the handler for magnet links and shared URLs. Android shows a chooser. The label "Maglev Beta" has to be clear there.
- Two engines on one phone: if a user sets a fixed listen port in both, the second can't bind. The default is a random port (`listen_port: 0` in `config.rs`), so only a manual setting collides. The beta should use its own default download folder (`Download/Maglev Beta`) so the two never write the same files.
- It doesn't test the real upgrade path from the user's installed version. That path is tested by the stable release checks and by the phone checks, not by betas.

### Option B: same app id, opt-in beta channel in the stable updater

The updater gets a "Beta updates" switch. With it on, it also offers nightlies or release candidates.

Pros:
- Testers run the beta on their real data and real downloads.
- One app in the launcher.

Cons:
- Android never installs a lower versionCode over a higher one. Once a phone takes a nightly, it can't go back to stable until stable passes that code. Leaving the beta means waiting or uninstalling, and uninstalling deletes the library. Every scheme to fit nightlies between stable codes (patch slots 50 to 99, for example) eats the patch range and breaks if a fix release needs those numbers.
- A beta's forward-only migrations run on the user's real library. A bad nightly can damage the data the user cares about most.
- Betas would have to be signed with the release key, which then signs every nightly from `dev` (see [Decision 4](#decision-4-signing)).
- The channel switch lives inside the updater, which is the most safety-critical code in the app and already being redesigned in PR #322. Adding a channel there adds states that must never strand anyone.
- Obtainium users following `Kaos599/Maglev` with "include prereleases" on would pick betas up only if they are hosted there, which limit 1 forbids. F-Droid and Accrescent can't carry them at all.
- 1.1 to 1.1.2 can't learn a channel switch. Only versions after the switch ships would have it.

### Recommendation: A

A separate `com.maglev.beta` app. It keeps every stable promise by construction, needs no change to the stable updater, and lets a tester walk away at any time. Real data comes in through a one-way backup import. If the owner later wants real-library testing, that is a release candidate offered to stable users as a normal patch release, not a channel.

Nightly and release candidate are two rings inside the one beta app (Settings › Developer › "Get every nightly" or "Release candidates only"), not two more app ids. A third app (`com.maglev.nightly`) adds another launcher icon and another set of handlers for little gain.

## Decision 2: where the builds live

| Option | Pros | Cons |
|---|---|---|
| A. Releases on a separate public repository, `Kaos599/Maglev-beta` | Free, no size cap that matters (2 GiB per file), public downloads with no login. Obtainium can follow it. Has its own Pages site for an F-Droid beta repo. Can't touch the stable window. Old nightlies can be deleted freely. | One more repository. The workflow in `Kaos599/Maglev` needs a token that can write releases there (a fine-grained token limited to that one repository, kept in an environment, or a GitHub App installed on it). Tokens expire and need renewing. |
| B. Releases on `Kaos599/Maglev` | No new repository | Forbidden by limit 1. |
| C. Pages on `Kaos599/Maglev` | Already a host the app reads | Forbidden by limit 2 (no room), and Pages deploys only from `main`. |
| D. Actions artifacts | Already used for phone tests (`scripts/device/fetch-apk.sh`) | Need a GitHub login to download, expire after 7 to 90 days, come zipped. Fine for the owner, useless for testers and updaters. |
| E. The self-hosted F-Droid repo, as a second "beta" repo on the same Pages | One place for F-Droid clients | Same space problem as C. |

**Recommendation: A**, with D kept for the owner's own phone checks. `Maglev-beta` holds:
- one release per build: tag `nightly-<yyyymmdd>-<n>` or `rc-<version>-<n>`, assets `MaglevBeta-<tag>-arm64-v8a.apk` and `MaglevBeta-<tag>-universal.apk`, a `SHA256SUMS`, and `diagnostics-symbols.zip` (see [Decision 5](#decision-5-full-diagnostics));
- the beta feed (`feed.json` and its signature, the same format as PR #322's feed but signed with the beta update key) on a fixed `beta-feed` release, mirrored on that repository's Pages;
- later, an F-Droid beta repo on that repository's Pages, built from the last 3 nightlies and the last RC, arm64 only.

Retention: keep the last 14 nightlies and every RC of the two newest versions. A cleanup step deletes older releases and their tags.

## Decision 3: version codes

With a separate app id, the beta's codes only have to grow within the beta app. They never interact with stable codes.

| Option | Formula | Notes |
|---|---|---|
| A. Time based | `(days * 100 + n) * 10 + abiDigit`, where `days` counts UTC days from a fixed start day set once in the workflow and `n` is the build's number that UTC day (0 to 99) | Always grows while time does. 2126 is still only about 365 million. RCs and nightlies share one sequence, so a later build always wins, whatever ring it is. The workflow reads the last code from the beta feed and refuses a code that isn't higher. |
| B. Workflow run number | `run_number * 10 + abiDigit` | Simple, but restarts if the workflow file is renamed or moved, and a second workflow (RCs) needs its own range. |
| C. Stable base plus build number | `stableBase * 1000 + build` | Ties the beta to the stable scheme for no gain, and overflows if the stable base grows. |

**Recommendation: A.** `versionName` carries the meaning: `1.2-nightly.20261201.0+<short sha>` or `1.2-rc.1+<short sha>`. The beta app's updater compares versionCodes only (as PR #322's updater does), never versionNames, so the suffix is safe. The ABI digit stays as in `plugins/withAbiSplits.js` (arm64 4, universal 0).

If the owner chooses Option B in Decision 1 instead, the codes must fit below the next stable code and above the current one. That is possible only with reserved patch slots and is the main reason B is not recommended.

## Decision 4: signing

| Option | Pros | Cons |
|---|---|---|
| A. The release key, from the `release-signing` environment (which already allows `dev`) | No new key. | Every nightly from `dev` is signed by the key that every stable user trusts. A compromised dependency or workflow change that lands on `dev` could sign a `com.maglev` APK with that key, and that APK installs over every stable copy. Today the key signs only reviewed releases; nightly signing multiplies its use by 30 a month. The stable `ReleaseSigner` would also call a beta build "release". |
| B. A separate beta key, in a new `beta-signing` environment limited to `dev` and `rc/*` tags | A leaked or misused beta key can only reach `com.maglev.beta` installs. The stable trust root is unchanged. | One more key to keep and back up. Testers who sideload must trust a second certificate, published in the beta repository's README. |
| C. The committed test key used for PR builds | Nothing to keep secret | Anyone can sign with it, so anyone could ship an "update" to every tester. Not acceptable for something people install and keep. |

**Recommendation: B.** The beta app pins the beta certificate in its own `ReleaseSigner` list (a build-time value, so the stable list stays exactly one certificate) and accepts only `com.maglev.beta` archives. If PR #322's signed feed ships, the beta feed is signed with a separate beta update key too, never the stable update key, so a beta workflow can't sign anything a stable app believes.

The beta key gets the same rotation rule as the release key: sign with `--lineage` when it changes. Losing it means testers uninstall and reinstall, which costs them only beta data.

## Decision 5: full diagnostics

### What a full diagnostics build records

Everything below stays in the app's private storage, is redacted when it's written (so nothing raw ever sits on disk), and leaves the phone only when the user shares it.

| Part | How | Redaction |
|---|---|---|
| Rotating log file | One `DiagLog` sink in Kotlin: `files/diag/app-<n>.log`, 2 MB per file, 5 files. JS lines arrive in batches through the native module (one call per 250 ms or 100 lines, not one per line). Rust writes `files/diag/core-<n>.log` itself through a second `tracing` writer next to `android_log.rs`, so no JNI call per line. Files older than 7 days are deleted. | `DebugLogRedactor.redact` in Kotlin, and the same rules ported to Rust (`redact.rs`) with a shared test table so they can't drift. |
| Log levels | Info and above by default. Trace mode adds debug and trace from all three layers. | Same. |
| Trace mode | Settings › Developer › Trace mode, only in beta builds. Turns on debug levels and structured trace lines (`MaglevTrace` from the pencil-trace branch, made build-gated). It also logs every state-machine transition by its model action name (`StartDownload`, `PauseAll`, ...), so a trace can be read against the action table in each `specs/<feature>/README.md`. Turns itself off after 24 hours. | Values in transitions are ids and states, never names or URLs. |
| Crash capture | JS: the existing crash log, kept. Kotlin: `Thread.setDefaultUncaughtExceptionHandler` writes the stack to `files/diag/crash-*.txt`, then calls the previous handler. Rust: `std::panic::set_hook` writes the panic message and location, then the previous hook. On the next start, `ApplicationExitInfo` (API 30+) adds the reason for every death since the last start: ANR, low memory, native crash, killed by the system. Its trace (`getTraceInputStream`) is copied for ANRs on API 30+ and for native crashes on API 31+ (a tombstone protobuf, kept as is). | Stacks are code locations, no user data. Messages go through redact. |
| StrictMode | Thread and VM policies with `penaltyLog`, beta only, logged into the diag file so disk reads on the main thread and leaked closeables show up. | Paths in StrictMode messages go through redact. |
| Network log | One line per request: host, method, status, bytes, time to first byte, total time, which part of the app made it. No path, query, headers or body. The browser's page loads are not logged, only Maglev's own downloads, searches, update and list checks. | Host only. A tracker passkey lives in the path, so the path is never written. |
| Engine snapshot | At export time: each transfer's id, kind, state, error code, part count and speed; no names, no URLs, no hashes. Free space, network type and whether it's metered, battery optimisation status, notification permission, number of folder grants. | Ids are local row numbers, not infohashes. |
| Performance | On demand, from Settings › Developer: a Hermes sampling profile for 30 seconds, saved as a `.cpuprofile`. Whether the Hermes sampling profiler is reachable in a non-debug build of our React Native version has to be checked against the RN source before this is promised; if it isn't, this row falls back to timing marks around the slow screens. | A CPU profile has function names only. |
| Symbols | The workflow keeps the unstripped `libmaglev_core.so` and the Hermes source map for each beta build as `diagnostics-symbols.zip` on the beta release, so the owner can symbolicate a stack later. Testers never need it. | Build output, no user data. |

### Share diagnostics

Settings › Developer › Share diagnostics, and a "Share diagnostics" button on the crash and engine error screens in beta builds. It builds one zip in the cache folder:

- `summary.txt`: app version, versionCode, git sha, build ring, device maker and model, Android version and API level, ABI, install source, trace mode on or off;
- `settings.json`: the effective settings through `redactConfig` (secrets removed);
- `logs/`: the app and core log files;
- `crashes/`: crash files, exit reasons and their traces;
- `snapshot.json`: the engine snapshot;
- `network.log`;
- `profile.cpuprofile` if one was taken.

Before the share sheet opens, the user sees the list of files and sizes and the same warning the debug log uses today ("can include file names and website addresses"). The zip goes to whatever app they choose. There is no upload endpoint, no server and no network call. Files older than one hour are removed from the cache.

### Keeping release builds at zero cost

One build flag, `MAGLEV_DIAGNOSTICS=full`, set only by the beta workflow:

- Kotlin: `BuildConfig.DIAGNOSTICS_FULL`, a constant, so R8 removes the dead branches and the StrictMode setup.
- JS: an inlined constant (an Expo config `extra` value read once, or a Babel define). Metro and Hermes drop the dead code; the trace calls become no-ops.
- Rust: a cargo feature `diag-full`. Off in release, so the file writer and the debug levels are not even compiled.
- Settings › Developer exists only when the flag is on. `utils/settingsIndex.ts` lists its rows only in that build.

The stable app keeps exactly what it has now: crash log, debug log export, Copy details. Two cheap pieces could move to stable later if the owner wants (Kotlin and Rust crash capture into the existing crash log, and `ApplicationExitInfo` reasons in the debug log export). Both are local, both cost nothing until a crash. That is a separate decision; this plan doesn't assume it.

### Privacy text

The privacy page and README gain one sentence: "Beta builds keep a more detailed log on the phone. It is never sent anywhere; you share it yourself if you want to." The beta repository's README says the same, and the first launch of a beta shows it once.

### The other option, for completeness

Full diagnostics in stable builds behind a hidden toggle. Pros: a stable user with a rare bug can turn it on. Cons: the code ships to everyone, the zero-overhead rule breaks, and the attack surface of the stable app grows (more files with more detail). Not recommended; the two cheap pieces above cover most of the gain.

## Cadence and triggers

**Nightly.** A new workflow, `nightly.yml`, on `main` (schedules run only from the default branch), building `dev`:

1. Triggers: `workflow_run` when `ci.yml` finishes successfully on a push to `dev`; a `schedule` at 03:30 UTC as a fallback; and `workflow_dispatch`.
2. A first, cheap job reads the beta feed. It stops if `dev`'s head is the sha of the last nightly, or if the last nightly is less than 20 hours old (the `workflow_run` path then waits for the next day). This keeps it to at most one nightly a day and none on a quiet day.
3. Builds arm64-v8a and universal with `com.maglev.beta`, the beta key and `MAGLEV_DIAGNOSTICS=full`.
4. Publishes to `Maglev-beta`: release, assets, symbols, the updated signed beta feed, then prunes old nightlies.

Because the main trigger is `workflow_run`, a pause in activity just means no nightlies, which is correct. The 60-day schedule shutdown doesn't matter while `dev` gets pushes; the release checklist in `handbook/maintaining.md` gains a line to re-enable it after a long break.

**Release candidates.** `workflow_dispatch` on the same workflow with `ring: rc` and a version, or a tag `rc/<version>-<n>` on the commit that will become the release. Same build, ring "rc", versionName `1.2-rc.1`. A stable tag follows when the RC has run on testers' phones for the agreed time (open question) with no new crash reports.

## How testers install and update

| Path | Who | How |
|---|---|---|
| In-app updater of Maglev Beta | Most testers | The beta app's updater reads only the beta feed, never `Kaos599/Maglev`. Same download, verify and install steps as stable; the ring setting filters nightlies out for "RC only". |
| Obtainium | People who already use it | Add `https://github.com/Kaos599/Maglev-beta`. With "Filter release titles" set to `^rc-` they follow RCs only. Obtainium installs the beta app next to stable because the app id differs. |
| F-Droid beta repo | Droid-ify and Neo Store users | Phase 3: the beta repository's Pages hosts an F-Droid repo with its own index key. Users add it as a second repo. |
| adb | The owner and phone checks | `scripts/device/fetch-apk.sh` gains a `--beta` option that downloads the latest nightly from `Maglev-beta` (no login needed), then `adb install`. |

The official F-Droid build and Accrescent never carry betas.

## Notes, feedback and phone testing

- **Notes.** A nightly's notes are generated: the `dev` commits since the previous nightly (`git log --oneline prev..head`, Conventional Commit subjects), grouped by type, plus a link to the compare view. An RC's notes are the draft of `release-notes/<version>.md`, so testers read what stable users will read and can say when it's wrong. The beta app shows them in "What's new" as stable does.
- **Feedback.** A new issue template, `beta.yml` ("Beta report"): build (versionName, prefilled from the app), ring, Android version, what happened, steps, and a required "Diagnostics attached" checkbox with a note to drag the zip into the issue. The beta app's "Report a problem" opens this template instead of `bug.yml`. GitHub accepts zip attachments up to 25 MB; the zip stays well under that because logs are capped at about 20 MB raw and compress about ten to one. Issues get a `beta` label so they never mix with stable bugs.
- **Phone testing.** Phone checks (through the sub-agent workflow) run against the latest nightly instead of an Actions artifact when the change is already on `dev`. A failing check attaches Share diagnostics output from the phone (`adb pull` from the cache folder after the share step), which replaces reading logcat by hand. Trace mode is turned on for the check, and the trace's action names are compared against the feature's model.

## What needs a model

Per `handbook/state-machines.md`, the beta updater and the channel setting move between states, so they need a model before code. The sketch below is what the owner approves first. With Option A most of the danger is ruled out by the app id; the model makes that explicit and checks the beta app's own ring switch.

States: which apps are installed (`stable`, `beta`, each with a versionCode or none), which releases exist on each host, the beta app's ring (`nightly` or `rc`), and what each updater offers.

```tla
---- MODULE BetaChannel ----
EXTENDS Naturals, FiniteSets

CONSTANTS StableCodes, BetaCodes, Rings   \* e.g. {101020, 101030}, {1, 2, 3}, {"nightly", "rc"}

VARIABLES
  stableInstalled,   \* 0 or a stable versionCode
  betaInstalled,     \* 0 or a beta versionCode
  ring,              \* the beta app's ring setting
  published,         \* set of [app |-> "stable"|"beta", code |-> n, ring |-> r, host |-> "main"|"beta"]
  offeredStable,     \* what the stable updater offers, or 0
  offeredBeta        \* what the beta updater offers, or 0

\* Actions: PublishStable, PublishNightly, PublishRc, CheckStable, CheckBeta,
\*          InstallStable, InstallBeta, SwitchRing, UninstallBeta, ImportBackup

\* Rules
StableNeverSeesBeta  == offeredStable = 0 \/ \E r \in published : r.app = "stable" /\ r.code = offeredStable
NoBetaOnMainHost     == \A r \in published : r.app = "beta" => r.host = "beta"
NeverDowngrade       == /\ offeredStable # 0 => offeredStable > stableInstalled
                        /\ offeredBeta   # 0 => offeredBeta   > betaInstalled
RingRespected        == offeredBeta # 0 /\ ring = "rc" =>
                          \E r \in published : r.app = "beta" /\ r.code = offeredBeta /\ r.ring = "rc"
BetaNeverTouchesStable == \* installing or removing the beta leaves stableInstalled unchanged (an action property)
  [][betaInstalled' # betaInstalled => stableInstalled' = stableInstalled]_<<stableInstalled, betaInstalled>>
NeverStrandedBeta    == \* a beta newer than the installed one, in the chosen ring, is eventually offered
  TRUE  \* written as the liveness property from ReleasePicking.tla, with fairness on CheckBeta
====
```

Designs to try and keep as failing `.cfg` files:

- `BetaOnMainRepo.cfg`: nightlies published as prereleases on `Kaos599/Maglev` with the 1.1 to 1.1.2 picker and its 20-item window. Expected to fail `NeverStranded` from `ReleasePicking.tla` once 20 nightlies land between two stable releases.
- `SameAppIdChannel.cfg`: Option B. Expected to fail `NeverDowngrade` (or strand the user) when a tester turns beta off while on a nightly code higher than the newest stable.
- `RingSwitchKeepsOffer.cfg`: switching from "nightly" to "rc" keeps a saved nightly offer. Expected to fail `RingRespected`; the fix is to drop saved offers on a ring change.

The model lives in `specs/beta-channel/`, reusing the release and window definitions from `specs/app-updater/ReleasePicking.tla` once PR #322 lands.

## Phases

| Phase | What | Needs |
|---|---|---|
| 0 | Owner chooses the options. Model `specs/beta-channel/` written and approved. | This document |
| 1 | `com.maglev.beta` variant on top of the `com.maglev.pr` mechanism: app id, label, icon mark, default folder, `ReleaseSigner` list and `PACKAGE` from build values. `beta-signing` environment and key. `Maglev-beta` repository and write token. `nightly.yml` publishing arm64 and universal with generated notes. No in-app beta updater yet: testers use Obtainium or adb. | Owner creates the repository, key and token |
| 2 | Diagnostics: build flag, `DiagLog` sink, Rust file writer and `redact.rs`, Kotlin and Rust crash capture, `ApplicationExitInfo`, StrictMode, Settings › Developer, Share diagnostics, `beta.yml` template. Privacy text. | Phase 1 |
| 3 | Beta updater reading the beta feed (after PR #322's feed format is settled), ring setting, RC trigger, F-Droid beta repo on the beta Pages, `fetch-apk.sh --beta`. | PR #322 decisions |
| 4 | Trace mode with model action names, network log, Hermes profile (if verified), symbols upload. | Phase 2 |

Each phase is its own pull request into `dev`, with its own phone check.

## Costs

All free. The repositories are public, so standard GitHub-hosted runners cost no minutes.

- **CI time.** A `dev` push today takes about 12 minutes from start to finish (JS checks, Rust tests, one Rust Android ABI, Gradle build). A nightly with two outputs (arm64 and universal) needs the arm64 and the other Rust ABIs for the universal APK, so roughly 25 to 35 runner minutes, at most once a day: about 750 to 1,000 runner minutes a month. RCs add a few runs per release.
- **Storage.** About 43 MB (arm64) plus 116 MB (universal) plus about 30 MB of symbols per build. Keeping 14 nightlies is about 2.7 GB on `Maglev-beta` releases, which GitHub doesn't charge for. The beta Pages F-Droid repo holds 4 arm64 APKs, about 170 MB of its own 1 GB.
- **Owner time.** Renewing the write token once a year (fine-grained tokens expire), keeping the beta key backed up, re-enabling the schedule after a long break, and triaging `beta` issues.
- **Tester phones.** Logs at most 20 MB, cleaned after 7 days.

## Open questions for the owner

1. App id: `com.maglev.beta` with nightly and RC rings inside it (recommended), or two apps, or the same app id?
2. Is a second public repository, `Kaos599/Maglev-beta`, acceptable? If not, the only other free public host with room is a separate Pages site, which can't host many APKs.
3. A separate beta signing key in its own environment (recommended), or the release key?
4. Which ABIs for nightlies: arm64 and universal (recommended), or all four?
5. How long must an RC run on testers' phones before the stable tag?
6. Should the two cheap diagnostics (Kotlin and Rust crash capture, `ApplicationExitInfo` reasons) also go into the stable app?
7. Trace mode switching itself off after 24 hours: right length?
8. Who can be a tester: anyone who finds the beta repository, or only people the owner points to it? (Public releases are public; there is no free way to limit downloads.)
9. Should beta issues live in `Kaos599/Maglev` with a `beta` label (recommended) or in `Maglev-beta`?

## Sources

- GitHub, scheduled workflows are disabled in public repositories after 60 days with no activity, and run only from the default branch: https://docs.github.com/en/actions/writing-workflows/choosing-when-your-workflow-runs/events-that-trigger-workflows#schedule and https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/disabling-and-enabling-a-workflow
- Obtainium GitHub source, "include prereleases" and "filter release titles by regular expression": https://github.com/ImranR98/Obtainium/blob/main/lib/app_sources/github.dart
- `ApplicationExitInfo.getTraceInputStream`, ANR traces from API 30 and native tombstones from API 31: https://developer.android.com/reference/android/app/ApplicationExitInfo
- `StrictMode`: https://developer.android.com/reference/android/os/StrictMode
- GitHub Pages limits (1 GB site): https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
- Release asset limits (2 GiB per file): https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases#storage-and-bandwidth-quotas
- Code in this repository: `utils/update/check.ts`, `modules/maglev-engine/android/src/main/java/com/maglev/engine/update/AppUpdater.kt` and `ReleaseSigner.kt`, `DebugLog.kt`, `utils/crashLog.ts`, `native/maglev-core/src/android_log.rs`, `.github/workflows/pages.yml`, `scripts/build-fdroid-repo.sh`.
- The updater design this plan sits next to: PR #322, `handbook/designs/updater-never-strand.md`.
