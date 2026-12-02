# Device checks

Scripts that run against a real phone over adb. They never install, uninstall, clear data or change settings,
and they delete only the files they created.

They test `com.maglev` by default. A pull request build is `com.maglev.pr` ("Maglev PR"), which installs next to the
real app; pass `--package com.maglev.pr` to test it (`MAGLEV_PACKAGE=com.maglev.pr` for `scripts/perf/measure.sh`).
Never uninstall `com.maglev` to make room for a test build: nothing needs it.

## test-link-faults.sh

Checks link downloads against `faultserver.py`, a small server on this Mac that breaks downloads on purpose.
The phone and the Mac must be on the same Wi-Fi; set `MAGLEV_HOST_IP` if `en0` is not the right address.

    scripts/device/test-link-faults.sh

Every file is checked by SHA-256 against the bytes the server sent. What each row proves:

- **baseline**: 4 parts land at the right offsets.
- **drop30 / short**: a part whose connection is cut, or whose body ends early, resumes from its own offset.
- **cap3-limit2**: a server that accepts 2 connections and refuses the rest with 429 (like proof.ovh.net).
  The accepted parts keep going and the refused ones wait; it fails if Maglev falls back to one connection.
- **plain / noheadrange**: servers without range support get one connection and a correct file.
- **1 MB / 9 MB**: the 8 MiB split threshold.
- **speed**: with each connection capped at 3 MB/s, 4 parts must be at least 3x faster than 1.

Run it before a release; it takes a few minutes.

## test-share-handoffs.sh

Replays every known way another app hands a link to the share card, exactly as that app sends it, and checks the
card shows up. Soul Browser, for one, sends no action at all: just the link and a type. Turn "Add without asking" off
first; the script only opens the card and presses Back, so nothing is added.

    scripts/device/test-share-handoffs.sh

Every row must end on a card except an unreadable `maglev://` route, the only hand-off allowed to close without a
word. When a report's Copy details shows a new shape, add it as a row. Run it before a release; it takes under a minute.

## fetch-apk.sh

Downloads the APK a CI run built, for testing on a phone. It takes the unzipped arm64 artifact (one file, about a quarter
of the zip) and fetches it in 8 parallel byte ranges, because GitHub's artifact storage throttles a single connection.
Runs from before that artifact existed fall back to the `apks` zip and keep only the APK asked for.

    scripts/device/fetch-apk.sh --pr 311          # newest green CI run on the PR's head commit
    scripts/device/fetch-apk.sh --run 46301547286 --abi universal

It prints the APK's path and never installs; `adb install -r <path>` keeps the app's data. It also says which app the
APK is when the Android SDK is installed: a pull request or branch build is `com.maglev.pr` and installs next to the real
app; a build of `dev` or `main` is `com.maglev` with the release key and updates it. A pull request into `main` has no
APK to fetch, because `main` re-signs it; it says so.
