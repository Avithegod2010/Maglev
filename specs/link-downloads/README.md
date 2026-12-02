# Giving a download a new link

A link download can take a new link to the same file: one you paste on its page, or one you find again in Maglev's browser with **Get a new link from the page**. A download that waits for a new link (`needs_link`) always could. A paused download can too, so you can swap a slow mirror or a link that is about to expire. **Update link** on a running download pauses it first.

Maglev checks the new link against what it saved about the file:

- **The same file**: the saved size is known and the new link has the same size, the new link can continue (it answers a range request, and has an ETag or date of its own unless the bytes vouch for it), and either the ETag or date agree or the bytes agree. The download keeps its progress and takes the new link, and the size, ETag and resume support are read again from it. It goes back to what it was doing: a paused download stays paused, and one that Update link paused runs again.
- **The overlap check**: an ETag or date belongs to one server, so a mirror on another host rarely repeats it. When the size matches but the ETag or date don't (or the saved record had none), Maglev downloads small slices of the new link from the part you already have (up to six of 64 KiB, 384 KiB at most: just before where the download stopped, then evenly spaced over every byte that is written; fewer when less is on disk) and compares them byte for byte with the part file. A download split over several connections compares only bytes already written, never the gaps. If they all match it's the same file. If any differ, the server can't give a range or a read comes up short, it is treated as another file. The slices are fetched as part of probing the link, outside the lock, while nothing writes; the decision, the swap and the state change are still one step under one lock, which first checks that the record and the bytes on disk are as they were when the slices were read.
- **A link with no ETag or date**: equal bytes are enough to keep the progress, as long as the link answers a range request with a 206 and the same total size. Such a record has no validator, so the transfer resumes with a plain `Range` and no `If-Range`. Nothing then proves "still the same file" except the link itself, so before every resume or reconnect the transfer asks it: the 206 `Content-Range` total must equal the saved size, and the same spread of slices (up to six, 384 KiB) must equal the bytes on disk. Any difference ends in `FILE_CHANGED` ("That link points to a different file") before a byte is written (the part file is kept; Start over drops it). Slices only prove the bytes they cover, so a change between them is not seen at resume. That is why, once every byte is in, the same spread is read again over the whole file: a difference ends in `CHANGED_WHILE_DOWNLOADING` ("The file changed on the server while downloading", Download again), the part is kept and the download is never reported as finished. What stays unproven is a change that falls between all the slices, both at resume and at the end. A link like this never starts a split, but a split layout the download already holds is kept: every complete segment stays and the rest is fetched with plain ranges (each 206 held to the saved total).
- **Another file, a server that can't continue from where it stopped, or a download that never knew its size but holds bytes**: nothing changes. You choose **Keep the old link** or **Start over with this link**.
- A paused download with no bytes yet takes any link.

**Start over with this link** happens in one step under one lock, and only while the download is still paused: the part file goes, and so do the name, size and ETag of the old file (a name you typed yourself stays). Then the link is bound and the download probes it, or stays paused when a rule (Wi-Fi only, battery, schedule) holds it. A transfer that finds no name probes before it writes, so the probe also happens when the rule clears.

Leaving the page, closing the browser or cancelling puts back what Update link paused: the download runs again. One you paused yourself stays paused.

A link found in the browser carries the page's cookies, which are kept in memory only. When Android closes Maglev, a download on such a link waits for a new link on restart ("Sign in again"), with its bytes. A pasted link without secrets stays paused or running as it was.

Check it:

```bash
node scripts/check-models.js specs/link-downloads
```

## States

```mermaid
stateDiagram-v2
  state "Downloading" as Running
  state "Paused" as Paused
  state "Paused by a rule" as Held
  state "Checking the link" as Checking
  state "Keep the old link or start over?" as Ask
  state "Needs a new link" as NeedsLink
  state "That link points to a different file" as Changed
  state "The file changed while downloading" as ChangedAtEnd
  [*] --> Running
  Running --> Paused: you pause, or tap Update link
  Running --> Held: a rule holds downloads
  Held --> Running: the rule clears (probes first after Start over)
  Paused --> Running: you resume, or leave after Update link
  Running --> NeedsLink: the server refuses the link
  Paused --> Checking: you paste a link, or use one found in the browser
  Checking --> Paused: same file, it was paused
  Checking --> Running: same file, Update link paused it
  Checking --> Ask: another file, can't continue, bytes differ, or size unknown
  Ask --> Paused: Keep the old link, or you edit the link
  Ask --> Checking: Start over with this link
  Checking --> Running: start over, probes the new link
  Checking --> Held: start over while a rule holds it
  NeedsLink --> Checking: you paste a link
  Checking --> Changed: another file, it needed a link
  Changed --> Running: Start over
  Running --> ChangedAtEnd: no ETag or date, and the finished bytes differ from the link
  ChangedAtEnd --> Running: Download again
  Paused --> NeedsLink: Android closed Maglev, the link needed a browser cookie
```

## Rules

| Rule | In plain words |
|---|---|
| `OneWriter` | At most one transfer writes the part file. |
| `WriterOnlyWhenRunning` | Only a running download has a transfer. |
| `PartMatchesLink` | The bytes on disk belong to the file the download's link points at: the size is known and equal on both sides, and the ETag or date agree or the overlap slices equal the bytes on disk. One exception is kept on purpose: `needs_link` still uses the old comparison, which trusts a record that never knew its size or ETag (see below). |
| `ProgressKeptOnMismatch` | A link to another file never costs progress. Only Start over and Restart drop it. |
| `ChoiceOnlyForPaused` | The choice is only open on a paused download, never on `needs_link`. |
| `ChoiceMatchesField` | The choice names the link on screen. Editing the link closes it, so Start over binds the link you see. |
| `WriteNeedsProbe` | A transfer never writes a started-over file it hasn't probed, even when a rule held it in between. |
| `StartOverTookEffect` | Start over never answers OK without having moved the download on. |
| `NothingPendingWhenClosed` | When Android closes Maglev, no check, choice, browser hand-off or "run it again after" is left waiting. |
| `NeedsLinkUnchanged` | `needs_link` behaves as before: the same file queues with its bytes; another file is `FILE_CHANGED` with its bytes kept until Restart. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `LinkRefresh.cfg` | The design above. | All rules hold in all 213,608 reachable states. |
| `BareNoRecheck.cfg` | A link with no ETag or date keeps its bytes after the overlap, then resumes with a plain Range and never looks at the file again. | `PartMatchesLink` breaks in 5 steps: some bytes, pause, a link to the same file with no ETag or date whose slices equal the bytes, resume, and the file on that link has changed: the new bytes are written after the old. |
| `NoPauseFirst.cfg` | Update link on a running download without pausing it. | `OneWriter` breaks in 4 steps: you give another file's link, the choice opens, you tap Start over, and a new transfer starts while the old one still writes. |
| `NoRecheck.cfg` | The engine applies a checked link without looking at the state again. | `OneWriter` breaks in 6 steps: you pause, give another file's link, tap Start over, resume while it is checked, and the restart starts a second transfer. |
| `WipesOnMismatch.cfg` | Another file drops the bytes before asking, the way `FILE_CHANGED` does. | `ProgressKeptOnMismatch` breaks in 4 steps: some bytes, pause, another file's link, and the progress is gone before you chose. |
| `SavesPending.cfg` | The browser hand-off and "run it again after" are saved to disk. | `NothingPendingWhenClosed` breaks in 2 steps: you open the page in the browser and Android closes Maglev. |
| `KeepsName.cfg` | Start over keeps the file name (the first version of this feature). | `WriteNeedsProbe` breaks in 6 steps: a rule holds the download, you give another file's link, tap Start over, it stays paused for the rule, the rule clears, and the transfer writes without a probe (no size, no ETag, no resume). |
| `TwoLocks.cfg` | Start over wipes under one lock and moves on under another (the first version). | `StartOverTookEffect` breaks in 7 steps: you pause, give another file's link, tap Start over, resume between the two halves, and the move is a no-op that answers OK. |
| `StaleChoice.cfg` | The choice keeps the link it opened for while you edit the field (the first version). | `ChoiceMatchesField` breaks in 4 steps: you pause, paste link A, the choice opens, you type link B, and Start over would bind A. |
| `TrustsUnknown.cfg` | A paused record that never knew its size takes any link and keeps its bytes (`link_matches(None, None, _)` is true; the first version). | `PartMatchesLink` breaks in 4 steps: bytes from a server that sent no size, pause, another file's link, and the old bytes are continued from the new file. |
| `SizeOnly.cfg` | Keep the bytes for any link of the same size, with no ETag or byte comparison (the quick answer to a mirror on another host). | `PartMatchesLink` breaks in 4 steps: some bytes, pause, another file's link of that size, and the old bytes are continued from the other file. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `Probe` | `native/maglev-core/src/http_dl/driver.rs` `do_probe`, from the `Probe` effect, or from `transfer` when the record has no name |
| `ResumeWrite` | `driver.rs` `transfer`: `recheck_bare` before the first request and after every break or stall of a record with no validator (`run_parts` does it before a split layout goes on), and the strict total in `judge_get`; `finish_checked` reads the spread again at the end (`ChangedAtEnd`) |
| `Write`, `LinkExpires` | `driver.rs` `transfer` (bytes) and the `Auth` event (`needs_link`) |
| `RuleHolds`, `RuleClears` | governance: `GovBlock` and `GovClear` in `http_dl/machine.rs` |
| `YouPause`, `YouResume` | `driver.rs` `pause`, `resume` |
| `YouTapUpdateOnRunning` | `app/download/[id].tsx` `startUpdateLink`: pauses a downloading download and remembers to run it again (memory only) |
| `YouGiveLink`, `YouEditField` | `app/download/[id].tsx` `applyLink`; any change to the field closes the choice |
| `YouOpenPage`, `YouUseFoundLink` | `[id].tsx` `linkFromPage` opens the browser with `relink=<id>` (`utils/browser/openBrowser.ts`); `components/browser/useRelinkHandOff.ts` keeps it in memory; `components/browser/FoundDownload.tsx` "Use this link for …" sends the page's headers and cookies |
| `YouLeave` | `[id].tsx` on leaving the page and on Cancel; `useRelinkHandOff` when the browser loses focus, its tab closes, or the offer is cancelled |
| `YouGiveLink`, `YouUseFoundLink` also run the probe (`probe`) | `driver.rs` `refresh_url`: `probe_request`, then `OverlapPlan::take` and `overlap_matches` (ranged GETs of the slices, compared with the part file) before any lock is taken for the swap |
| `CheckEnds` | `driver.rs` `refresh_url`: compares and binds under the lock with the transition in the same lock (`dispatch_if`), for the same file and for `start_over`; `paused_link_fit` reads what the probe found, and `OverlapPlan::still_holds` refuses the swap when the record or the part file moved |
| `StartOverMovesOn` | Only the rejected `TwoLocks` design. |
| `YouKeepOld`, `YouStartOver` | `components/transfers/RelinkChoice.tsx`; Start over is `refreshDownloadUrl` with `restart: true` and the link the choice shows |
| `YouRestart` | `driver.rs` `retry` after `FILE_CHANGED`, unchanged |
| `AndroidKillsMaglev`, `YouOpenMaglev` | Android does these. On restart a record whose link needed a cookie gets `SecretsLost` and waits for a new link. |

## What the model leaves out

- Video streams (HLS and DASH). They take a new link only when they need one, as before. Update link is offered on plain files only.
- `needs_link` with a record that never knew its size or ETag keeps the old comparison, which accepts any link. It was asked to stay as it was; `PartMatchesLink` names it as the one exception, and the stricter comparison is the fix if it should change.
- The size and ETag comparison itself (`link_matches`, `paused_link_fit`, Rust unit tests) and how the slices are chosen (`overlap_slices`, `complete_ranges`). The model only needs "the probe vouched for the file" or "it did not".
- A local-network host the user allowed: the same host, or one of its pinned addresses, keeps the permission across a new link (`driver.rs`, tested in Rust).
