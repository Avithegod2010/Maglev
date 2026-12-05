# State-machine models

Each folder here is a small TLA+ model of one Maglev feature that moves between states: what can happen, in any order, and the rules that must hold whatever happens. A program called TLC tries every reachable state and reports any order of events that breaks a rule.

Why Maglev asks for these and how to write one: [handbook/state-machines.md](../handbook/state-machines.md).

## Run the models

You need Java 11 or newer (`java -version`). Nothing else: the first run downloads TLC (`tla2tools.jar` v1.7.4 from the [tlaplus release](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4)) into `.cache/tla/`, which git ignores, and checks its sha256 before running it.

```bash
npm run models                                     # every model
node scripts/check-models.js specs/share-handoff   # one folder
node scripts/check-models.js specs/share-handoff/AllStore.cfg   # one design
```

One line per `.cfg`:

```
PASS share-handoff/AllStore.cfg 872 states (0.8s)
PASS share-handoff/StoreWins.cfg LatestShown breaks, as expected, after 4 steps (0.7s)
```

When a result differs from what the `.cfg` expects, the line says `FAIL`, the command prints TLC's counterexample, and it exits with 1. CI runs the same command.

## In CI

TLC reads only a model's `.cfg` and the `.tla` files in its folder, so the same files give the same result. CI remembers each model that passed by a hash of those files, the TLC jar, `scripts/check-models.js` and the Java version, and `--skip-unchanged` runs only the models with no such pass:

- A changed `.tla` runs every `.cfg` in its folder again, rejected designs included, so the reason each was rejected stays checked.
- A new or changed `.cfg` runs only itself.
- A README or `code-paths.txt` change runs nothing. A pull request that changes only docs skips the Models job.

| Run | Models |
|---|---|
| Pull request into dev, push to dev, run by hand with `compare_to` | Only the models whose inputs changed (`--skip-unchanged`) |
| Pull request into main (the release), main, nightly, run by hand | Every model |

### The code a model stands for

Each folder's `code-paths.txt` lists the files its README's action table maps to, one path per line from the repository root (a line ending in `/` is a whole folder, `#` starts a comment). TLC never reads the app's code, so a code change can't make a model fail; what can happen is the code drifting from the action table. When a pull request changes a listed file, CI writes a warning on it that names the model (`node scripts/check-models.js --mapped-code <base>`). The warning never fails the run: read the action table and update the model if it no longer holds. Every model run fails when a listed path no longer exists, so update the list when you move or rename the file.

### Time limit

A model gets 5 minutes. A model that needs longer says so among its leading comment lines, for example `\* timeout: 600` (at most 900 seconds). Raise it for that one model only: the limit is what keeps the models small.

Not tried yet, because each needs a measured before-and-after run in CI: TLC's `-lncheck final` for the liveness models (check liveness once at the end instead of periodically) and `-noGenerateSpecTE` (no trace-explorer files for the expected failures).

## A spec folder

```
specs/<feature>/
  <Feature>.tla      the model: variables, actions, rules
  <Design>.cfg       one per design: the constants, and which rules to check
  README.md          the feature, a state chart, the rules, the designs tried, and the code each action maps to
  code-paths.txt     the files the README's action table maps to, one per line
```

- A `.cfg` checks the `.tla` named on its second line as `\* module: <Name>`, else the `.tla` with the same name, else the only `.tla` in its folder. A folder with helper modules needs the `module:` line.
- The first line of every `.cfg` says what TLC should find:
  - `\* expect: pass`: no rule breaks.
  - `\* expect: fail LatestShown in 4 steps`: this rule breaks, on a shortest path of 4 steps. Use it for a design you tried and rejected, so the reason stays checked. The step count is optional; when it's there, it must match.
- Every `.cfg` lists at least one rule under `INVARIANTS` (or `PROPERTIES`). One with none fails, because TLC would pass it without checking anything.
- Keep constants small, such as two links and one magnet. A model that TLC finishes in a few seconds gets run; a slow one gets skipped.

Start from [`_template/`](_template/). It is a working model, so `npm run models` checks it too.

## Models

| Folder | Feature |
|---|---|
| [`app-updater/`](app-updater/) | The in-app updater and its daily background check: one download at a time, none on mobile data unasked, none for a copy signed with another key, and every install checked. |
| [`self-updating-parts/`](self-updating-parts/) | yt-dlp and the ad block list updating themselves: checksum, swap under a lock, test run and rollback; the list in use and its update time. |
| [`share-handoff/`](share-handoff/) | How a shared link, a magnet or a notification tap reaches the right screen when Android closes, rebuilds or updates Maglev in between. |
| [`service-restart/`](service-restart/) | How the foreground service, `EngineHost` and `RestartPolicy` behave across process death, **Shut down**, **Pause all**, **Resume all**, and schedule holds. |
| [`transfer-rules/`](transfer-rules/) | How governance rule tags (Wi-Fi, VPN, battery, schedule, storage) pause and resume transfers alongside user pauses and "Resume anyway". |
| [`pause-taps/`](pause-taps/) | Quick Pause and Resume taps on a Transfers row or a torrent's screen: no tap is dropped, the button flips at once, and the last tap wins. |
| [`torrents/`](torrents/) | How Rust's scheduler assigns download and seed slots, parks finished torrents, enforces seed limits and file-health tags, and skips moving torrents. |
| [`download-files/`](download-files/) | How a finished link download behaves when its file is deleted outside Maglev, comes back, or can't be reached: "File deleted outside Maglev", Download again and Remove from list. |
| [`download-subfolders/`](download-subfolders/) | Sort by type, in one model: a download's type folder is fixed before its first byte is written and survives Android closing Maglev. A magnet waiting for its file list is the same machine. Design: [handbook/designs/download-subfolders.md](../handbook/designs/download-subfolders.md). |
| [`link-downloads/`](link-downloads/) | Giving a paused or `needs_link` download a new link, pasted or found again in the browser: the same file keeps its progress only when its size and ETag were known, another file asks Keep the old link or Start over, Start over probes before it writes, never two transfers on one file, and nothing waits after Android closes Maglev. |
| [`torrent-folder/`](torrent-folder/) | How a torrent whose files were deleted outside Maglev, belong to an earlier install, or would cut a bigger file of the same name, stops in "Needs your choice" instead of switching folders or starting over silently. |
| [`continue-existing-files/`](continue-existing-files/) | Continuing a torrent from files already in its folder: another app's files are copied through the document provider, checked and swapped in; nothing that doesn't match is written over without your answer, and Android closing Maglev mid-swap loses nothing. Design: [handbook/designs/continue-existing-files.md](../handbook/designs/continue-existing-files.md). |
| [`download-timing/`](download-timing/) | How the detail row and Timing sheet agree for transfers that finish in under a second, in seconds, or in hours. |
| [`subtitle-search/`](subtitle-search/) | Picking a subtitle while sources are still being asked, the name field and Back, the Download bar and the end-of-search line, the sheet taking a video over from automatic subtitles, and Use best match for a season pack. |
| [`found-stream-headers/`](found-stream-headers/) | Which User-Agent a stream found in the browser is probed and downloaded with: each captured one once on 401/403, one native re-read of the player frame last, and the download uses the pair that worked. |
| [`boost-mode/`](boost-mode/) | Planned (issue #515): Boost, Wi-Fi and mobile data together. Nothing stays on mobile data once a VPN or roaming is known, the mobile data limit holds across Android closing Maglev, a part refused on mobile data is never written by two tasks, mobile data is let go when idle or at the limit, nothing is uploaded over mobile data, and private torrents stay on Wi-Fi. Design: [handbook/designs/boost-mode.md](../handbook/designs/boost-mode.md). |
| [`debrid/`](debrid/) | Planned (issue #286): how one torrent sent to your own debrid account moves from the cache check to the finished file, and what happens when a slot is full, an add's answer is lost, Android closes Maglev, the token is revoked, a link expires or you disconnect. |
| [`browser-redirects/`](browser-redirects/) | Which automatic cross-site redirects the browser blocks for a configured site. |
| [`redirect-chooser/`](redirect-chooser/) | How stopped destinations stay with their tab and how the selected destination survives new attempts. |
| [`filter-lists/`](filter-lists/) | The browser's ad-block engine: list texts in the APK, the daily update with canaries and one atomic swap, list switches that apply on the next page, and when CSS and scriptlets reach each frame. |
| [`video-sites-quick/`](video-sites-quick/) | 1.3's video links: the Quick card opens at once, every read it stops waiting for is killed, a second share replaces it, a late answer replaces "taking too long", a Download tap ends on an add or a notification, Download options reuses a fresh read, the stream-only error doesn't loop, and the playlist queue survives Stop, a full disk and Android closing Maglev. |
| [`video-sites-cookies/`](video-sites-cookies/) | 1.3's sign-in for video sites: the cookies file a read hands yt-dlp is recorded before it is written and swept after Android closes Maglev, private browsing never feeds a read (private profiles, or a marker on older WebViews), and a playlist you said yes to stops using your account the moment you stop using it on the site. |
| [`stats-rollup/`](stats-rollup/) | Planned (issue #503): Stats folds detail older than a year into monthly totals. A finish, the rollup, a restore and Forget history never count a download twice or lose one, even when Android closes Maglev mid-write. Design: [handbook/designs/stats-revamp.md](../handbook/designs/stats-revamp.md). |
| [`_template/`](_template/) | Pausable downloads. The example to copy, with one design that passes and one that was rejected. |
