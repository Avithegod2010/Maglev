# AGENTS.md: Operating Guide for AI Agents and Engineers

> **Project:** Maglev, an Android app that downloads almost any link: video pages, files and torrents
> **Stack:** React Native 0.88 + Expo SDK 58 (expo-router, Hermes, new arch) · Kotlin Expo Module · Rust (`librqbit` 9.x)
> **Integration branch:** `dev` · **Releases:** `main` (tags)
> **Rule 0:** Zero bloat, zero jargon, pure utility. **Rule 1:** Nothing is "done" until a contract proves it on real code.

---

## 1. Identity

Maglev downloads almost any link on a phone: a video page, a file, a magnet link or a torrent, in one app. It replaces a torrent client (LibreTorrent, Flud) and a download manager. It should feel minimal, quick and playful, with a retro feel that stays modern and readable for a general audience.

| Token | Value | Use |
|---|---|---|
| Void | `#05070A` | OLED background |
| Card / border | `#0D1117` / `#1F2937` | Surfaces with a 1px hairline border, no shadows |
| Accent | `#CCFF00` (lime) | Primary actions, active state, done |
| Accent 2 | `#00E5FF` (cyan) | Downloading, inbound speed |
| Danger | `#FF4D79` | Destructive actions, errors |
| Muted | `#8B949E` | Telemetry, paused |
| App icon | `#0B2A30` (deep teal) tile, pixel maglev train (lime `#A5FB48` body, cyan `#01E5EF` speed lines and rails) | Geometry and cruise sprite frames in `scripts/build-logo.py` → `assets/brand/maglev-mark.svg`, `maglev-icon.svg`, `readme-header.svg` (animated), `components/brand/markPaths.ts` (rendered by `components/brand/MaglevMark.tsx`); rasters from `node scripts/generate-icons.js`. |

Colours are reached through `useTheme()` and never written as hex outside `constants/`. The user picks one of three font styles in Settings → Interface (`fontStyle`, default **Clean**, UI only, applies live; table in `constants/fontStyles.ts`). **Clean**: Inter Bold headings, Inter Medium/SemiBold for filenames and telemetry (`tabular-nums`). **Retro**: Silkscreen headings, Space Mono filenames and telemetry. **Mono**: Space Mono Bold headings, Space Mono filenames and telemetry. Copy is always Inter, and the MAGLEV wordmark is always Silkscreen (`type.brand`, used by `HeaderBar` only). Use `type.heading`, `type.mono`, `type.body` and never a font file name. **Never use `fontFamily: 'monospace'`.** The full guide for new screens is [DESIGN.md](DESIGN.md). Use one icon family only: **Pixelarticons** (MIT), rendered through `components/PixelIcon.tsx` from `components/icons.generated.ts` (`node scripts/gen-icons.js`). Default size is 24px.

---

## 2. Repository map

```
app/                     expo-router screens (tabs, add-torrent, torrent/[id], onboarding, settings/*)
components/              UI components and PixelIcons
constants/               design tokens, theme palettes, copy, haptics
context/                 EngineContext, SettingsContext
utils/                   feature logic: search, browser, assistant, subtitles, stats, watches, updates
modules/maglev-engine/
  src/                   TS bridge (MaglevNativeBridge), mock engine (dev/web only), settings store, toNativeConfig
  android/               Kotlin: NativeCore (JNI), MaglevEngineModule, foreground service, storage, share card
native/maglev-core/      Rust: librqbit session, scheduler (pure), JNI exports, stream server
plugins/                 Expo config plugins (ABI splits, share intents, signing)
specs/                   TLA+ state machines, one folder per feature, checked by `npm run models`
handbook/                how Maglev works and how to contribute (start at handbook/README.md)
scripts/                 checks (`npm run check` explains each one), icon and licence generators
.github/workflows/       ci.yml (every push, models first, legacy updater reach on pull requests), release-apk.yml (tags), pull-release.yml (manual), check-signing-key.yml (manual)
android-test-key/        the public test signing key for CI builds (not a secret)
```

The maintainer keeps private planning notes in a gitignored folder. They are not part of the project: never cite them in code, comments, tests or docs, and write the rule itself instead.

---

## 3. Documents (read before writing code)

| File | Purpose |
|---|---|
| [handbook/architecture.md](handbook/architecture.md) | The three layers, how a download flows, where state lives, the service and process death. |
| [handbook/engine-boundary.md](handbook/engine-boundary.md) | The exact TS ⇄ Kotlin ⇄ Rust boundary: bridge functions, events, JNI exports, JSON shapes, error codes. Change this page **first** whenever the boundary changes. |
| [handbook/state-machines.md](handbook/state-machines.md) + [specs/](specs/) | How each feature moves between states, written as a lean TLA+ model and checked by TLC. Implement transitions 1:1 and never invent ad-hoc states. |
| [handbook/feature-map.md](handbook/feature-map.md) | Every feature: screens, code, states, model, checks. Also the list of models still wanted. |
| [handbook/testing.md](handbook/testing.md) | What every check proves, when to run it, and what CI runs. |
| [handbook/contributing-well.md](handbook/contributing-well.md) | What a good and a verifiable PR looks like. |
| [handbook/maintaining.md](handbook/maintaining.md) | Branches, versions, tags, releases, signing, store channels. |
| [DESIGN.md](DESIGN.md) | Tokens, components, patterns, copy voice, a checklist for new screens. Checked by `scripts/test-design-system.js`. |

Planned work lives in GitHub issues. History lives in git and in `release-notes/`.

---

## 4. Reality rules (non-negotiable)

These rules exist because an early phase was once marked "complete" while the engine was a simulator.

1. **No simulation in release builds.** The mock engine (`MaglevMockEngine.ts`) runs only under `__DEV__` or on web. If the native engine fails to load in release, the app shows "The downloader didn't start". It never shows fake data.
2. **No fabricated values in the bridge.** No hardcoded files, peers, trackers, sizes or speeds. Unknown is shown as unknown (for example `eta: -1`, shown as "—").
3. **Checks are the definition of done.** `npm run test:contracts` exits 1 while any P0 check fails. Work is "done" only with a green CI run.
4. **CI is the compiler.** Rust and Gradle need not be installed locally. CI rejects a `.so` under 3 MB, a `.so` without librqbit symbols, or a `.so` without 16 KB page alignment.
5. **Native binaries are never committed.** `jniLibs/` is gitignored. CI builds the binaries on every push.
6. **Settings must reach the code they control.** Every user-facing setting is persisted (expo-sqlite kv-store) and reaches the code it controls: Rust through `toNativeConfig` (proved by `nativeGetEffectiveConfig`), Kotlin through `toGovernance`, or the screen itself for UI-only settings such as the font style. A toggle that does nothing must not ship.
7. **Settings must be searchable.** Every user-facing setting row gets an entry in `utils/settingsIndex.ts` (title = the visible label, with keywords people would type). `ListRow` and `ChipGroup` already wrap themselves in `FocusAnchor` by title, so a search result scrolls to and highlights the row. `scripts/test-settings-coverage.js` fails on a row with no entry and on an entry with no row.
8. **Never close silently on what another app sends.** A share, link or file handed to Maglev ends on something the user can see: a card, an add, the app, or at worst the "No link" card with Copy details. Only a `maglev://` route Maglev can't read may close without a word. Every known hand-off shape is a row in `scripts/device/test-share-handoffs.sh`; run it before a release, and add a row for each new shape a report brings.
9. **Errors are plain English and recoverable.** Each error code in [handbook/engine-boundary.md](handbook/engine-boundary.md) maps to a message and an action (Retry, Recheck, Pick folder again, Open settings).
10. **State machines first.** A new feature, or a change to how one moves between states, starts with a model in `specs/<feature>/` (copy `specs/_template/`). Its rules (invariants) are the PR's acceptance rules, and `npm run models` must pass. Layout, copy and pure functions need no model.
11. **Comments stand on their own.** Explain why in the comment itself. Don't cite planning documents outside this repository.
12. **Three layers.** TypeScript for screens and copy, Kotlin for Android and work that runs with no screen open (background jobs, timers, notification actions, the updater), Rust for transfer decisions. See [handbook/architecture.md](handbook/architecture.md#the-three-layers).

---

## 5. Anti-slop creed

Work containing any of the following is rejected:

1. `// Heading`-style labels, version strings in headers, or fake status displays (`● CORE OK`, pulsing dots).
2. Cryptic codes or raw info-hashes on consumer screens. Hashes belong only under Detail → "Copy magnet".
3. Pipeline jargon. Say "Add torrent", "Settings", "Resume", "Pieces", "Waiting for Wi-Fi", "Storage full".
4. Desktop artifacts such as "Save configuration" buttons or SaaS avatars.
5. Touch targets under 44×44 px. Use `hitSlop` when the visual element is smaller.
6. Marketing claims in release notes or About that the code does not prove. Release notes longer than 8 short lines per section, or lines that explain how a feature is built; see [handbook/maintaining.md](handbook/maintaining.md#release-notes).
7. Mixed icon families or system `monospace`.

---

## 6. Android platform rules

- **Storage:** default to `Download/Maglev`, which is visible in file managers. A custom folder goes through the SAF picker, using direct POSIX writes when possible and otherwise staging plus copy-on-complete. Never request `MANAGE_EXTERNAL_STORAGE` in the Play build.
- **Permissions** are requested during onboarding, each with a reason screen. `POST_NOTIFICATIONS` is requested on API 33+. Battery optimization goes through the system settings intent. Every denial must have a recovery path.
- **Foreground service:** type `specialUse` on API 34+ (no 6-hour cap) and `dataSync` below it. A future Play build flips back to `dataSync` and its `onTimeout` handling. The service runs only while there is work (see [handbook/architecture.md](handbook/architecture.md)), restarts headless after process death, and offers Pause all / Resume all / Shut down. On API 36+ the notification is a promoted Live Update while downloading.
- **Release APKs:** universal, arm64-v8a, armeabi-v7a and x86_64, all from one build (`plugins/withAbiSplits.js`). No x86.

---

## 7. Git workflow

- Branch from `dev` as `feature/<area>-<task>` or `fix/<area>-<task>`. Open the pull request against `dev`. `main` holds releases, tagged.
- **Versions are `<major>.<minor>` for a feature release and `<major>.<minor>.<patch>` for a fix release.** Bump with `npm run version:patch` (fixes only), `npm run version:minor` or `npm run version:major`. Release tags are `v<major>.<minor>` or `v<major>.<minor>.<patch>` and must match `app.json`; a fix release needs `release-notes/<x.y.z>.md`. The versionCode scheme: [handbook/maintaining.md](handbook/maintaining.md#versions).
- **Release and updater rules live in one place: [handbook/maintaining.md](handbook/maintaining.md#updater-rules)** (design: [handbook/designs/updater-never-strand.md](handbook/designs/updater-never-strand.md)). Changing any of them needs a design first. The hard nevers:
  - Never strand an installed app. Every legacy-visible release (a plain tag, not a draft, not a prerelease) keeps minSdk at most 24, every APK at most 150 MB, and the four `Maglev-<tag>-<abi>.apk` files each with a GitHub `digest`. Every APK's versionCode stays above every earlier release's.
  - Never put the latest mark on anything but a plain `v<major>.<minor>` normal release. Pass `make_latest` explicitly on every publish, and never tick "Set as latest release" in the web UI for another tag.
  - Never pull a release by hand: only with the workflow **Pull a release**. A pull is never undone. Never pull or draft the stepping stone, the newest release for a minSdk, or the `beta` prerelease (which is also never marked latest). Never delete the newest release that some Android version can still install.
  - Never rename or remove a field of `maglev-update.json`; fields are only added. Never commit `MAGLEV_UPDATE_KEY` or any signing key, and never override `allow_unreachable` except on purpose.
- **Keep the original APK signing key** while any supported Android is below 13 (minSdk below 33): after a rotation those phones still verify the original key.
- Use Conventional Commits: `feat|fix|refactor|test|docs|ci(<scope>): …`. Keep commits atomic.
- **Release signing:** only builds of `main`, `dev` and `v*` tags get the release key. Its secrets (`MAGLEV_KEYSTORE_B64`, `MAGLEV_KEYSTORE_PASSWORD`, `MAGLEV_KEY_ALIAS`, `MAGLEV_KEY_PASSWORD`) live in the GitHub environment `release-signing`, open only to those refs. Build jobs never see them: they sign with the public test key in `android-test-key/` (`plugins/withReleaseSigning.js`), and the job **Sign with the release key** in `ci.yml` re-signs pushes to `dev` and `main` with `apksigner` (v2+v3) and builds the APK set; `main` re-signs the PR's own build. Pull requests (forks too) and other branches build `com.maglev.pr`, "Maglev PR" (`plugins/withPrBuild.js`, `MAGLEV_APP_VARIANT=pr`), which installs next to the real app: test those with `--package com.maglev.pr` and never uninstall `com.maglev`. Every release-signed APK is checked against the certificate in `update/ReleaseSigner.kt`. `check-signing-key.yml` (manual) checks the secrets. Details: [handbook/maintaining.md](handbook/maintaining.md#signing).

---

## 8. Working with several agents

If you split work across several AI agents:

1. **Spec first.** Write the model (`specs/`), the boundary change ([handbook/engine-boundary.md](handbook/engine-boundary.md)) or the acceptance rules before any agent writes code.
2. **One owner per file.** Give each agent one scope and an explicit list of files it owns. Two agents never edit the same file at once.
3. **Ground unfamiliar APIs.** Check every library API against its real source or docs (librqbit, expo-modules-core, expo-router) and cite the URL.
4. **Review everything.** Read the whole diff, run the checks, and wait for CI before calling it done. A human who opens the PR has read every line.

---

## 9. Before you call it done

```bash
npm run check        # every check, one line each, with what it covers
npx tsc --noEmit     # types
npm run models       # when you touched a model or a feature's states (needs Java 11+)
```

The whole process, from spec sheet to device test and evidence, is [handbook/verifying.md](handbook/verifying.md). CI runs these (the models first; nothing else runs if they fail) plus the Rust tests and an APK build. [handbook/testing.md](handbook/testing.md) explains each one and how to read a failure.
