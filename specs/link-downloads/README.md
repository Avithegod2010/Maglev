# Giving a download a new link

A link download can take a new link to the same file: one you paste on its page, or one you find again in Maglev's browser with **Get a new link from the page**. A download that waits for a new link (`needs_link`) always could. A paused download can too, so you can swap a slow mirror or a link that is about to expire. **Update link** on a running download pauses it first.

Maglev checks the new link (size, and the ETag or date when the server sends one):

- **The same file**: the download keeps its progress and takes the new link. It goes back to what it was doing: a paused download stays paused, and one that Update link paused runs again.
- **Another file, or a server that can't continue from where it stopped**: nothing changes. You choose **Keep the old link** or **Start over with this link** (from 0; the old bytes are deleted).

The model checks that the old transfer and a new one never write the same file, that progress is never lost to a link you didn't pick, that nothing waits half done after Android closes Maglev, and that `needs_link` works as before.

Check it:

```bash
node scripts/check-models.js specs/link-downloads
```

## States

```mermaid
stateDiagram-v2
  state "Downloading" as Running
  state "Paused" as Paused
  state "Checking the link" as Checking
  state "Keep the old link or start over?" as Ask
  state "Needs a new link" as NeedsLink
  state "The file changed on the server" as Changed
  [*] --> Running
  Running --> Paused: you pause, or tap Update link
  Paused --> Running: you resume
  Running --> NeedsLink: the server refuses the link
  Paused --> Checking: you paste a link, or use one found in the browser
  Checking --> Paused: same file, it was paused
  Checking --> Running: same file, Update link paused it
  Checking --> Ask: another file
  Ask --> Paused: Keep the old link
  Ask --> Checking: Start over with this link
  Checking --> Running: start over, still paused
  Ask --> Running: you resume (the choice closes)
  NeedsLink --> Checking: you paste a link
  Checking --> Running: same file, it needed a link
  Checking --> Changed: another file, it needed a link
  Changed --> Running: Restart
  Checking --> Running: you resumed meanwhile, so the link is refused
```

## Rules

| Rule | In plain words |
|---|---|
| `OneWriter` | At most one transfer writes the part file. |
| `WriterOnlyWhenRunning` | Only a running download has a transfer. |
| `PartMatchesLink` | The bytes on disk always belong to the file the download's link points at. |
| `ProgressKeptOnMismatch` | A link to another file never costs progress. Only Start over and Restart drop it. |
| `ChoiceOnlyForPaused` | The "Keep the old link / Start over" choice is only open on a paused download, never on `needs_link`. |
| `NothingPendingWhenClosed` | When Android closes Maglev, no check, choice, browser hand-off or "run it again after" is left waiting. The download stays paused with its progress. |
| `NeedsLinkUnchanged` | `needs_link` behaves as before: the same file queues with its bytes; another file is `FILE_CHANGED` with its bytes kept until Restart. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `LinkRefresh.cfg` | Update link pauses a running download first; the engine looks at the state again when the check ends and only changes a download that is still paused (or still needs a link); another file asks; the hand-off lives in memory only. | All rules hold in all 1,404 reachable states. |
| `NoPauseFirst.cfg` | Update link on a running download without pausing it. | `OneWriter` breaks in 4 steps: you give a link to another file, the choice opens, you tap Start over, and the new transfer starts while the old one still writes. |
| `NoRecheck.cfg` | The engine applies a checked link without looking at the state again. | `OneWriter` breaks in 6 steps: you pause, give another file's link, tap Start over, resume while it is checked, and the restart starts a second transfer. |
| `WipesOnMismatch.cfg` | Another file on a paused download drops its bytes before asking, the way `FILE_CHANGED` does. | `ProgressKeptOnMismatch` breaks in 4 steps: you download some bytes, pause, give another file's link, and the progress is gone before you chose. |
| `SavesPending.cfg` | The browser hand-off and "run it again after" are saved to disk. | `NothingPendingWhenClosed` breaks in 2 steps: you open the page in the browser and Android closes Maglev. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `Write`, `LinkExpires` | `native/maglev-core/src/http_dl/driver.rs` `transfer` (bytes) and the `Auth` event (`needs_link`) |
| `YouPause`, `YouResume` | `driver.rs` `pause`, `resume` |
| `YouTapUpdateOnRunning` | `app/download/[id].tsx` `startUpdateLink`: pauses a downloading download, remembers to run it again (`resumeAfter`, memory only), then shows the link field |
| `YouGiveLink` | `app/download/[id].tsx` `applyLink` → `refreshDownloadUrl` → `driver.rs` `refresh_url` |
| `YouOpenPage`, `YouLeaveBrowser` | `app/download/[id].tsx` `linkFromPage` opens the browser with `relink=<id>` (`utils/browser/openBrowser.ts`); `components/browser/useRelinkHandOff.ts` keeps it in the screen's memory and ends it when the download stops waiting |
| `YouUseFoundLink` | `components/browser/FoundDownload.tsx`: "Use this link for …" → `refreshDownloadUrl` |
| `CheckEnds` | `driver.rs` `refresh_url`: probes, then looks at the state again under the lock before it binds the link (`start_over` the same) |
| `YouKeepOld`, `YouStartOver` | `components/transfers/RelinkChoice.tsx` on the download page (`keepOldLink`, `startOver`) and in the browser's sheet; Start over is `refreshDownloadUrl` with `restart: true` |
| `YouRestart` | `driver.rs` `retry` after `FILE_CHANGED`, unchanged |
| `AndroidKillsMaglev`, `YouOpenMaglev` | Android does these. No Maglev code runs; the hand-off and the choice were only in memory, and a paused download is restored paused. |

## What the model leaves out

- Video streams (HLS and DASH). They take a new link only when they need one, as before; Update link is offered on plain files.
- Governance pauses (Wi-Fi only, battery and the rest). They act like your pause here: the download stays paused with the new link, and the rule still decides when it runs.
- The size and ETag check itself (`link_matches`, Rust unit tests). The model only needs "same file" or "another file".
