# Subtitle search: pick while sources are still searching

## Goal

With automatic subtitles on, a new video is searched on its own, and the Subtitles row on its page says "Getting subtitles…". That search decides only once every source has answered. While it runs, the row now offers **Pick now** (with Cancel beside it). Pick now opens the sheet and hands the video over to it: the automatic search stops, nothing automatic is saved while the sheet is open, and the sheet shows rows as they come. If you close the sheet without saving, the row shows what the sheet found ("Close match found", "No match yet"), never a "Getting subtitles…" with nothing running.

Find subtitles asks every subtitle source at once, and rows show as each source answers. You can pick any row that is on screen and download it while the other sources are still being asked. One line under the language chips, "Searching… 5 of 21 sources", says more may come; until a tab has rows, grey placeholder rows fade in and out. Rows that arrive while your pick downloads are kept, so if the pick fails you go back to a complete list.

When several sources have the same release (the same name, ignoring case and punctuation), it is one row that lists them all: "YIFY · Subf2m · SuperSubtitles". Download uses the best of them first and tries the next source of that row if the download fails. Rows made for this exact file come first, tagged "Fits this file" in the success colour. Rows that match only by release name (no fingerprint match) come next, tagged "Probably fits" in the same quiet colour as the rest of the row. When no row has either tag, one quiet line above the rows says "None of these are for this exact release. Timing may be off." The line never shows next to a "Probably fits" row. No other row carries a tag.

The pencil turns the sheet into an edit mode: "Search for" with Cancel, the name field (the same words the row showed), "Use the file name instead", the language chips, and one Search button where the Download bar was. The rows and the Download bar are hidden while you edit. Search starts a new search; Cancel or Back gives the list back as it was: the search keeps running and a chosen row stays chosen. Only Back from the list closes the sheet. On the list the Download bar is always in the same place. Until a row is chosen it is greyed out: "Download" while sources are still answering, "Pick a subtitle" once they are done. Once a row is chosen it reads "Download <Language> subtitle". When every source has answered, one line under the rows says "N sources · k found · m didn't answer" (the last part only when some didn't). If nothing was found, the sheet says "No <Language> subtitles found" with Edit name, Other language and, when some sources are off, "Turn on k more sources". It has no Download bar then.

For a season pack, Use best match shows as soon as one episode has a sure match. It never waits for the other episodes, and it never saves an episode you skipped or already picked by hand.

The models check that the row always offers the sheet while the automatic search runs, that the automatic search and the sheet never both write a subtitle for one video, that a row on screen can always be picked, that nothing a source found goes missing, that the row downloaded is the row you tapped, that a release found by several sources keeps every one of them on its row, that a pick never carries over into a new search or a reopened sheet, that Back leaves the edit mode before it closes the sheet, that the edit mode can always be opened and owns the sheet while it is open, that the Download bar is always on the list, can be tapped only for a chosen row and is gone when nothing was found, and that the end of the search is always said.

Check it:

```bash
node scripts/check-models.js specs/subtitle-search
```

## What was wrong

The bug report: subtitles were already found, but none could be picked until every search was done.

**The automatic search (the reported bug).** In `components/subtitles/rowModel.ts`, a `queued` or `searching` run offered only Cancel, and in `SubtitlesRow.tsx` Cancel skips subtitles for the video. The runner (`run` in `components/subtitles/useSubtitleRequests.ts`) fingerprints the video and then awaits `searchSubtitles` with no progress callback. It decides only when the slowest source has answered or timed out, and a season pack's episodes go two at a time. So while it ran, there was no way to see or pick what had been found. `PickableWhileAuto` breaks in 1 step in `AutoToday.cfg`.

**The sheet.** The model and the code show three faults in the sheet. Its state machine already accepted a tap and a download while searching, so `PickableWhenShown` holds in `Today.cfg`. What failed was the rest of the pick:

- **Answers that landed during a pick were thrown away.** `sheetMachine.ts` ignored a search update unless the sheet was searching or showing results. The search sends each source's answer once. Any rows found while your pick downloaded, or while the name question was open, never reached the list. If the pick failed, or you chose Cancel at the name question, the list stayed incomplete. The sheet never learned the search had ended: "didn't respond" and "No subtitles found" never showed, and a tab with no rows kept its loading placeholders. `NothingFoundIsLost` breaks in 6 steps.
- **Nothing said more rows were coming.** The "Asked n of N sources" line went away as soon as the first row showed. Meanwhile the list kept reordering as sources answered, because a late match can rank above the rows already there.
- **Back from the name field closed the whole sheet** (1.1.2). The reducer has an `editing` flag, and only Search or Use file name cleared it. The sheet's `onRequestClose` is `close()`. So the first Back hid the keyboard, and the second closed the sheet with your search in it. `BackLeavesEditFirst` breaks in 2 steps in `BackClosesSheet.cfg`.
- **The Download button could be tapped before any row was chosen.** `DownloadOnlyWhenChosen` breaks in 1 step in `DownloadAlwaysShown.cfg`. The shipped bar is greyed out and not tappable until a row is chosen.
- **The bottom of the sheet was blank while it searched** (1.1.2 to 1.1.3). The bar was only drawn once a row was chosen, so the sheet looked stuck. The first 1.1.2 version drew a bar with no reason on it, which looked like a step you had missed. The bar is now always drawn, and while it is off its label says why. `BarAlwaysOnList` breaks in 1 step in `BarHidden.cfg`.
- **The end of a search said nothing.** Once every source had answered, the "Asked" line went away and nothing offered a search with another name.

The 1.1.3 sheet then worked, but said things too often and left room for things that were not there:

- **A reserved gap under the name.** About 180 px stayed empty under "Searching for" so the Search and Cancel buttons would not move the list. Editing now happens in its own mode instead.
- **Editing sat over the list.** With the field open, the rows, the end line and a greyed Download bar were all still under it, and two buttons (Search, Download) competed. `EditOwnsSheet` breaks in 1 step in `UnderField.cfg`.
- **The field changed the name.** It opened on the typing form, so "The Social Reckoning (2026)" turned into "The Social Reckoning 2026". It now opens on the words the row shows; `parseTyped` reads "(2026)" as the year either way.
- **"Out of sync" said four times.** A card, a "May be out of sync" header and an "Out of sync" tag on every row. Now one line, and only rows that fit carry a tag.
- **The same release three times.** Each source's copy was its own row. Merged rows must still list every source: `NothingFoundIsLost` breaks in 3 steps in `DropsSources.cfg`, where a merge keeps only the first source.
- **A dead bar on No results.** "No subtitles found" showed six stacked items and a greyed bar that could never turn on. `NoDeadBar` breaks in 3 steps in `DeadBar.cfg`.
- **A Hindi search listed "…_track5_[eng]".** Subtitle Cat lists one download per language, most of them machine translations of the original. It finds the original from a "-orig.srt" file name, which missed "[eng]-orig.srt", so every language counted as the original. Any row whose own name ends in another language's tag is now left out of the search, whatever the source.
- **The "Other…" list.** Back closed the whole sheet instead of going back to it, and the last language row sat under the list's Back button.
- **A save left the search running.** When a save closed the sheet, the sources still being asked carried on to the end, using data and parsing pages on the same thread that handles your taps. `QuietAfterClose` breaks in 6 steps in `Today.cfg` (TLC reports `NothingFoundIsLost` first, at the same depth).

The native side doesn't serialise anything. `saveSubtitle`, `unzipSubtitles` and `subtitleHash` each run on Kotlin's `Dispatchers.IO` pool (`EngineHost.ioScope`), so a save never waits behind a search. Searches don't touch native code at all: they are `fetch` calls from JS.

Each source gets at most 8 seconds (`guarded` in `utils/subtitles/search.ts`), and all sources are asked in parallel. A single sheet search that takes 45 seconds to 2 minutes therefore points elsewhere. Either it is a season pack's episode runs, which go two at a time, or the JS thread is too busy for its own timers to fire on time. If the second, taps would wait too. A phone trace answers which; see "On a phone", step 6.

## States

The automatic search and the sheet for one video (`AutoHandOver.cfg`):

```mermaid
stateDiagram-v2
  state "Waiting / Getting subtitles… (Pick now, Cancel)" as Auto
  state "Sheet open: the sheet owns the video" as Sheet
  state "Close match found (Pick one)" as NeedsPick
  state "No match yet" as None
  [*] --> Auto: automatic subtitles ask for a new video
  Auto --> Saved: the automatic search finds one that fits
  Auto --> NeedsPick: only close matches
  Auto --> None: nothing found
  Auto --> Sheet: you tap Pick now (the automatic search stops)
  Sheet --> Saved: you pick a row and it saves
  Sheet --> NeedsPick: you close it, rows were found
  Sheet --> None: you close it, every source said nothing
  Sheet --> Auto: you close it before anything came (it searches again)
  Saved --> [*]
```

While the sheet is open, the runner starts no search and no save for the video. A write is the one part nobody can stop. If the automatic save's write is already under way when the sheet opens, the sheet's Download waits for it to end. If you close the sheet while its own write is under way, the runner waits for that.

The sheet on its own (`SubtitleSearch.cfg`):

```mermaid
stateDiagram-v2
  state "Searching: Searching… n of N sources, rows or placeholders, Download greyed" as Searching
  state "Done: N sources · k found · m didn't answer, Pick a subtitle greyed" as Done
  state "No results: heading, detail, Edit name, Other language, Turn on more sources; no bar" as Nothing
  state "Chosen: Download <Language> subtitle" as Chosen
  state "Editing: Search for, the field, Use the file name instead, chips, Search; no rows, no bar" as Editing
  state "Downloading your pick (its row's sources in turn)" as Downloading
  state "Name taken: Replace, Keep both, Cancel" as Name
  state "Saved: toast, the sheet closes" as Saved
  [*] --> Searching: you open Find subtitles
  [*] --> Editing: Edit name on the Subtitles row
  Searching --> Searching: a source answers (a release already listed adds the source to its row)
  Searching --> Done: the last source answers, k > 0
  Searching --> Nothing: the last source answers, nothing found
  Searching --> Chosen: you tap a row
  Done --> Chosen: you tap a row
  Chosen --> Chosen: you tap another row, a source answers
  Searching --> Editing: the pencil
  Done --> Editing: the pencil
  Chosen --> Editing: the pencil (the row stays chosen, hidden)
  Nothing --> Editing: the pencil or Edit name
  Editing --> Searching: Search or Use the file name instead (a new search)
  Editing --> Searching: Cancel or Back (the list as it was, the search goes on)
  Chosen --> Downloading: you tap the Download bar
  Downloading --> Name: a file with that name is already there
  Name --> Downloading: Replace or Keep both
  Downloading --> Saved: the phone writes the file
  Downloading --> Chosen: every source of the row fails (error line)
  Name --> Chosen: Cancel
  Saved --> [*]: the sources still asked are cancelled
  Searching --> [*]: Back or close (the search is cancelled)
  Done --> [*]: Back or close
  Chosen --> [*]: Back or close
  Nothing --> [*]: Back or close
```

Editing goes back to whichever list state you left: Searching, Done, Chosen or No results (the chart draws one arrow for them). The search keeps running while you edit. Sources keep answering during Downloading and the name question too. Their rows are in the list when the pick comes back to it. While a pick runs, the rows, the language chips and the pencil are off.

Three decisions for the edit mode:

- **The chosen row stays while you edit.** Opening the edit mode changes nothing in the list; it is only hidden. Cancel or Back gives the same list and the same choice. Only a new search drops the choice, because its rows are new.
- **The edit mode owns the sheet.** The rows and the Download bar are hidden, and Search takes the bar's place. So there is one main action at a time, and a pick never starts with the field open.
- **The field keeps the words it showed.** It opens on the row's text, "(2026)" included. Typing that back unchanged searches by the file name, as before.

Use best match (`BestMatch.cfg`): each episode's own search ends in saved (a result that fits), or in "waiting for you" with or without a sure best match. The button takes the sure ones of that moment. It checks each episode is still waiting before saving it.

## Rules

`AutoHandOver.tla`:

| Rule | In plain words |
|---|---|
| `PickableWhileAuto` | While the automatic search is queued or searching, the row offers the sheet. |
| `OneWriter` | The automatic search and the sheet never write a subtitle for the video at the same time. |
| `NoAutoSaveUnderSheet` | The automatic search never starts a save while the sheet is open for the video. |
| `NoStuckGetting` | After the sheet closes, the row says "Getting subtitles…" only while a search or its write is really going, and "Waiting" only when the runner is free to start one. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

`SubtitleSearch.tla`:

| Rule | In plain words |
|---|---|
| `PickableWhenShown` | Any row on screen can be tapped whenever no pick is running and the edit mode is off, whatever the other sources are doing. |
| `NothingFoundIsLost` | Once no pick is running, the sheet shows what every source has said: no rows that came in are missing, a source that finished never still counts as being asked, and every source that found a release is listed on that release's row, even when another source found it first. |
| `ResultsNeverDisappear` | A row you tapped stays on screen and stays the one chosen, however the list reorders as sources answer. |
| `PickIsWhatYouTapped` | The row being downloaded is the row you tapped. |
| `NoStalePick` | A running pick always belongs to the search and the video on screen. A new search or a reopened sheet never inherits one. |
| `SavedToItsVideo` | Every subtitle is written next to the video its search was for. |
| `OnePickAtATime` | While a pick runs, no row can be tapped and no second download starts. One search saves at most one subtitle. |
| `SearchGoesOnDuringPick` | A pick never stops the search. The sources still being asked keep answering. |
| `QuietAfterClose` | A closed sheet asks no source. It costs no data, and no late answer can reach the next sheet. |
| `EditableWhenListShows` | Whenever no pick runs, the edit mode is on or the pencil (or Edit name, with nothing found) turns it on. |
| `BackLeavesEditFirst` | From the edit mode, Back (or Cancel) gives the list back. It never closes the sheet. Checked on every step (a `PROPERTY`). |
| `DownloadOnlyWhenChosen` | The Download bar can be tapped only while a row on screen is chosen and no pick runs. |
| `BarAlwaysOnList` | Whenever the list shows (no pick, edit mode off, not "nothing found"), the Download bar is on screen, greyed out until a row is chosen, so the bottom of the sheet is never blank. |
| `EditOwnsSheet` | In the edit mode the Search button is on screen, and no Download bar and no tappable row are. |
| `NoDeadBar` | With nothing found there is no Download bar. |
| `EndIsSaid` | Once every source has answered, no pick runs and the edit mode is off, the end line shows under the rows, or the nothing-found state. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

`BestMatch.tla`:

| Rule | In plain words |
|---|---|
| `OneFilePerEpisode` | An episode never gets two subtitle files on its own. A second one needs your Keep both. |
| `NothingSavedAfterSkip` | After you skip the pack, Use best match writes nothing more for it. |
| `OnlyFinishedEpisodes` | Use best match works only on episodes whose own search has ended. |
| `TypeOK` | As above. |

Two decisions are in the rules:

- **One pick at a time, by refusing the second.** While a pick downloads, the rows are off. Replacing a running pick would race its save: the first file may already be on its way to disk when you tap the second. A download takes a few seconds, so waiting costs little.
- **Searching goes on during a pick and stops at a save.** If the pick fails, the rest of the list is ready. A save closes the sheet with a toast, so nothing is left to choose. The remaining sources are cancelled, so they use no more data.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `AutoHandOver.cfg` | The row offers Pick now while automatic. Opening the sheet cancels the automatic search and holds the video. The sheet's Download waits for any write under way. Closing hands back what the sheet found. | All rules hold in all 95 reachable states. |
| `AutoToday.cfg` | The row before this fix: a queued or searching run offers only Cancel. | `PickableWhileAuto` breaks in 1 step: automatic subtitles ask for a new video, and the row offers nothing but Cancel. |
| `AutoNoAbort.cfg` | The sheet holds the video, so no new automatic run starts, but it leaves the running automatic search alone. | `NoAutoSaveUnderSheet` breaks in 4 steps: the video is asked for, the search starts, you tap Pick now, and the search finds a match that fits and starts saving under the open sheet. On the same path `OneWriter` breaks after 8 steps: you also pick a row, it downloads, and the two writes overlap. |
| `AutoNoWait.cfg` | The sheet cancels the automatic search but doesn't wait for a write already under way. | `OneWriter` breaks in 7 steps: the automatic search finds a fit and its write starts, you tap Pick now, rows show, you tap Download subtitle, the download ends, and the sheet's write starts beside the automatic one. |
| `SubtitleSearch.cfg` | Answers are kept during a pick. A release found by several sources is one row listing them all, and rows are picked by release. A pick is refused a new search, and a close detaches it. A save or a close cancels the search. The edit mode hides the list and the bar and has its own Search; Back leaves it first. The Download bar is on the list, can be tapped only for a chosen row, and is gone when nothing was found. The end line says when every source has answered. | All rules hold in all 4,465 reachable states. |
| `Today.cfg` | The sheet before this fix. Answers that land during a pick are dropped, and a save closes the sheet without cancelling the search. | `NothingFoundIsLost` breaks in 6 steps: you open the sheet, one source answers, you tap its row and Download, the other source answers, and the download fails. The second source's rows never show, and the sheet still says it is asking. `QuietAfterClose` also breaks in 6 steps: the same, but the save works, and the sheet closes with a source still being asked. |
| `WaitsForAll.cfg` | The behaviour the bug report describes: rows show, but a tap counts only once every source is done. | `PickableWhenShown` breaks in 2 steps: you open the sheet and one source answers with a row while another is still asked. |
| `ByIndex.cfg` | The sheet remembers the position you tapped, not the row. | `ResultsNeverDisappear` breaks in 4 steps: you open the sheet, one source answers, you tap its row, and a second source's row ranks above it. The chosen position now holds the other row. |
| `PickSurvives.cfg` | A running pick carries on through a new search, or through closing and reopening the sheet. | `NoStalePick` breaks in 5 steps: you open the sheet, a source answers, you tap its row and Download, then search again with a typed name. The download still running belongs to the old search. |
| `BackClosesSheet.cfg` | The 1.1.2 sheet's Back: nothing but a search leaves the name field, so Back from it closes the sheet. (Kept: the edit mode must keep this rule.) | `BackLeavesEditFirst` breaks in 2 steps: you open the sheet with the name field open (Edit name, or the pencil after opening), and Back closes the whole sheet. |
| `BarHidden.cfg` | The sheet before this change: the Download bar is drawn only once a row is chosen. | `BarAlwaysOnList` breaks in 1 step: you open the sheet, and the bottom is blank while it searches. |
| `UnderField.cfg` | The 1.1.3 sheet: the rows, the end line and the Download bar stay under the open name field. | `EditOwnsSheet` breaks in 1 step: you open the sheet with Edit name, and the greyed Download bar sits under the field next to Search. |
| `DeadBar.cfg` | The 1.1.3 nothing-found state, with a greyed "No subtitles found" bar. | `NoDeadBar` breaks in 3 steps: you open the sheet, and both sources answer with nothing. |
| `DropsSources.cfg` | Copies of one release merge into one row, but only the first source is kept on it. | `NothingFoundIsLost` breaks in 3 steps: you open the sheet, one source finds a release, and a second source finds the same one. Its find is nowhere on screen. |
| `DownloadAlwaysShown.cfg` | The Download subtitle button can be tapped before a row is chosen. | `DownloadOnlyWhenChosen` breaks in 1 step: you open the sheet, and the button is there before any row. |
| `BestMatch.cfg` | The bulk checks each episode is still waiting before saving it, and skipping the pack cancels its downloads. | All rules hold in all 126 reachable states. |
| `BestMatchNoRecheck.cfg` | The bulk saves every episode it took at the tap without looking again, and a skip leaves its downloads running. | `NothingSavedAfterSkip` breaks in 5 steps: an episode's search ends with a sure match, you tap Use best match, you skip the pack, and the bulk still downloads and writes the file. |

## Actions and the code they stand for

`AutoHandOver.tla`. The hand-over registry is in `utils/subtitles/requests.ts`: `holdVideo`, `isHeld`, `beginWrite`, `isWriting`, `writesDone` and `handBack`.

| Action | Code |
|---|---|
| `AutoAsks` | `useSubtitleRequests` asks for every new transfer when automatic subtitles are on (`askSubtitles` with `byRunner`). |
| `RunnerStarts` | The runner's loop starts `run` for a run `planRun` allows. It now also skips a video that `isHeld` (its sheet is open) or `isWriting` (a write is under way). `run` registers its controller with the video's path (`registerRun`). |
| `RunnerDecides` | `run`: `searchSubtitles`, then `outcomeFromRanked`. Before an automatic save it checks `isHeld` and `isWriting` again. If either is set, the run goes back to queued instead of saving. Otherwise it saves inside `beginWrite`. |
| `RunnerWriteEnds` | `downloadAndSave` resolves, `endWrite` runs, and `setRun` writes `saved`. |
| `YouOpenSheet` | The row's Pick now (`rowModel`, `waiting`, action `pick`, Cancel as `extra`) opens `SubtitleSheet`. So do the card icon and a searching episode row (`episodeStart`). The sheet's `targetKey` effect calls `holdVideo`, which aborts the automatic run for that video; its `finally` puts the run back to queued. |
| `SheetFindsRows`, `SheetSearchEnds` | The sheet's own search, `SourceAnswers` in `SubtitleSearch.tla`. |
| `YouTapDownload`, `OtherWriteEnded` | The sheet's download effect awaits `writesDone`, then wraps `downloadAndSave` in `beginWrite`. |
| `SheetDownloadEnds`, `SheetWriteEnds` | As `DownloadEnds` and `SaveEnds` below. A save calls `markSaved`. |
| `YouCloseSheet` | The cleanup of the `holdVideo` effect: `handBackOf` (in `sheetMachine.ts`) turns the sheet's last state into needs-pick, none or queued. `handBack` writes it, but only over a queued or searching run, and the card state follows (`recordState`). Then the hold is released, which wakes the runner. |
| `LateWriteEnds` | The download effect's aborted branch records the save. `endWrite` runs when `downloadAndSave` settles, so the runner waits for it. |
| `Done` | No code. |

Use best match also leaves a held or writing episode alone: `valid` in `bulkSave.ts` checks `isHeld` and `isWriting`, and its save runs inside `beginWrite`.

`SubtitleSearch.tla`. The sheet is `components/subtitles/SubtitleSheet.tsx`, and its rules are in `components/subtitles/sheetMachine.ts` (`sheetReducer`).

| Action | Code |
|---|---|
| `YouOpen` | `SubtitleSheet` effect on `targetKey`: dispatches `OPEN` (`startSearch`) and bumps `runKey`, which cancels any earlier search. `OPEN` with `editName` (the Subtitles row's Edit name) opens with the field open (`edit`). |
| `SourceAnswers` | `searchSubtitles` in `utils/subtitles/search.ts` asks every provider in parallel through `guarded` (8 s each) and calls `onUpdate` after each one. It leaves out a row whose own name ends in another language's tag (`namedForOtherLanguage` in `utils/subtitles/languages.ts`). The sheet's search effect dispatches `SEARCH_UPDATE`. The reducer keeps the rows and source states during `downloading` and `name-taken`, without moving the phase or the selection. A late row can rank above others (`rankCandidates`). `rowsOf` runs `mergeRows` (`sheetMachine.ts`): copies with the same language, hearing-impaired flag and `squash`ed release name become one `SheetRow`, whose `sources` lists every copy, best first. That is `listed` in the model. |
| `YouTapRow` | A row's `PressableScale` sends `SELECT` with `rowKey` (`providerId:id` of its best copy), accepted while the list shows (`showsList`) and the edit mode is off. `selectedRow` finds the row holding that copy (`rowHas`), so a better copy joining the row later keeps the choice. Rows are disabled while `downloading`. |
| `YouTapDownload` | The Download bar renders while `showsDownload(state)`: on the list, outside the edit mode, not on "nothing found". It is enabled only when `canDownload(state)`, so only with a `selectedRow`. Its label names the row's language. It sends `DOWNLOAD` and bumps `dlKey`. The download effect reads the target and the selected row once, at its start. |
| `DownloadEnds` | The download effect tries the row's `sources` in order: `downloadAndSave` in `components/subtitles/flow.ts` calls `downloadAndPrepare` (15 s). A failed download moves to the next source; a save-stage error (`isSaveStageError`) or a success stops. When every source failed, `DOWNLOAD_FAILED` returns to `searching` or `results` (`listPhase`) with the error line. The model has the whole loop as one download. |
| `SaveEnds` | `downloadAndSave` calls `saveWithChoice`, then `maglevEngine.saveSubtitle` (Kotlin `MaglevEngineModule` `saveSubtitle`, on `EngineHost.ioScope`). The result is `SAVED`, `NAME_TAKEN`/`COPIES_FULL` or `DOWNLOAD_FAILED`. On `saved`, the phase effect shows the toast, bumps `runKey` (cancels the search) and closes. |
| `YouAnswerNameQuestion` | `CHOOSE` with `replace`, `keep-both` or `cancel`. Cancel returns to `listPhase`. |
| `YouOpenField` | The pencil, and Edit name in the nothing-found state, send `EDIT_NAME` with the row's own words (`searchText` plain form), accepted while the list shows (`showsList`). With `editing` on, `SubtitleSheet` renders only the edit mode: "Search for" and Cancel, the field, "Use the file name instead", the chips and Search. The end line renders from `searchDone` with rows on screen: `searchEndLine`. With no rows, the nothing-found state shows instead. |
| `YouSearchAgain` | `SEARCH_NAME` (Search, or the keyboard's search key through `onSubmitEditing`), `USE_FILE_NAME` and `RETRY_SEARCH` (also sent on coming back from Settings with other sources on). `send` bumps `runKey`. All three are accepted only while the list shows, and the pencil is off while downloading. Each clears `editing`. |
| `YouBack` | The Modal's `onRequestClose` (Android Back) and the edit mode's Cancel. Back first leaves the "Other…" language list if it is open. While `editing`, it dispatches `CANCEL_EDIT`, which clears `editing` and the draft and leaves the phase, the rows, the search and `selectedKey` as they are. Otherwise it calls `close()`. |
| `YouClose` | `close()`: forgets the card's "getting" state, dispatches `CLOSE`, bumps `runKey` (cancels the search) and `dlKey` (stops waiting for the download). The X, a swipe down, a tap outside and Not now. |
| `LateSaveEnds` | The download effect's aborted branch: a save the phone finished after the sheet closed records the saved state and the toast for its own target. |
| `Done` | No code. Every search the model allows is used. |

`BestMatch.tla`:

| Action | Code |
|---|---|
| `SearchEnds` | `run` in `components/subtitles/useSubtitleRequests.ts`: `searchSubtitles` for one episode, then `outcomeFromRanked`. A fits result is saved at once. Otherwise the run is `needs-pick` and keeps `toStored` candidates. |
| `YouTapUseBestMatch` | Use best match on the Subtitles row or the status sheet: `useSeasonBulk().start` in `components/subtitles/bulkSave.ts`. It takes `qualifyingRuns` (`utils/subtitles/season.ts`) at the tap. |
| `BulkStarts` | `runBulk`'s `one` in `utils/subtitles/season.ts` calls `deps.valid`. `valid` in `bulkSave.ts` checks the epoch, not skipped, and the run still `needs-pick`. |
| `BulkSaveEnds` | `deps.save` in `bulkSave.ts` calls `downloadAndSave` with the normal choice. A taken name is `stay`. A save is marked (`markSaved`) only if the run is still valid. |
| `BulkEnds` | `runBulk` returns, and `bulkOnce` clears `active` and writes the result line. |
| `YouPickByHand` | An episode row opens `SubtitleSheet` for that file (`onOpenEpisode` on the torrent page). Its save calls `markSaved`. |
| `YouSkip` | `skipSubtitles` in `utils/subtitles/requests.ts` marks the pack skipped and calls `abortKey`. That cancels the bulk's downloads, which register through `registerRun`. |
| `Done` | No code. |

## Out of scope

- **The default selection.** A row in "Fits this file" is chosen for you until you tap one. It may move as better rows arrive, and once you tap, it stays. The model has only your taps.
- **Language tabs.** The model is one tab. A tab change clears the selection, so it is off while a pick runs, like the rows.
- **Time.** The 8-second limit per source and the 15-second limit per download are why every source ends. The model lets a source answer or fail at any moment, which covers both.
- **A save the phone is already writing when you reopen the sheet and pick again.** The native write takes milliseconds. If it lands first, the second save gets the name question, which is the designed way to get a second file.
- **What the automatic search found so far.** The runner still decides only when every source has answered, and the row doesn't count results while it runs. Pick now runs the sheet's own search, which streams. Making the runner stream (for "n found so far") is a separate change.
- **Cancel.** Cancel (skip) works as before; the model doesn't need it, because a skipped run is never touched by the runner or by `handBack`.
- **A queued episode of a season pack.** It may have no file yet, so its row in See all still doesn't open the sheet. A searching episode does.
- **Two open sheets for one video.** Only one sheet shows at a time. The hold counts, so it would stay correct anyway.
- **How fast the phone is.** If the JS thread is too busy, taps and timers both wait. The model can't see that, and a phone trace can.
- **A dropped tap on the pencil.** On 1.1.2, one tap on the pencil after rows had rendered was often lost, and a second tap was needed. That is the rendering layer (touch handling while the list re-renders), not a state the model has: `YouOpenField` is enabled in every such state, which `EditableWhenListShows` checks. A Maestro flow guards it instead: it opens the sheet, waits for rows, taps the pencil once, and asserts the name field shows.
- **The keyboard.** The first Back with the keyboard up only hides the keyboard. Android does that before the sheet hears Back. The model's `YouBack` is the Back the sheet receives.
- **The default selection and the bar.** A default row (see above) counts as chosen, so the Download bar can show before you tap. The model has only your taps.
- **Trying the next source of a merged row.** It happens inside one pick, so the model's `DownloadEnds` covers it: the pick as a whole ends saved, taken or failed.
- **The "Other…" language list.** It sits on top of the sheet and changes only the tab, so the model leaves it out. Back leaves it first, before the edit mode or the sheet.
- **Which sources didn't answer.** The end line counts them; the per-source list ("X isn't responding") is no longer shown in the sheet.

## On a phone

The automatic search first (the reported bug). Turn on Settings → Subtitles → Get subtitles for new videos, with many sources on.

A. **Pick now** (`AutoToday`, 1 step). Add a video torrent. Once it has bytes on disk, open its page: the Subtitles row says "Getting subtitles…" with **Pick now** and Cancel under it, both at least 44 dp. Tap Pick now. The sheet opens and rows show as sources answer. Pick an early row and download it: the sheet closes with the toast, and the row says "<language> · fits this release".
B. **No automatic save under the sheet** (`AutoNoAbort`, 4 steps). As A, but leave the sheet open without picking until "Asked N of N". No toast and no subtitle file appear on their own while the sheet is open (check the folder, or watch for the toast).
C. **Close without a save.** As A, then close the sheet once rows have shown. The row says "Close match found" with Pick one, not "Getting subtitles…". Do it again on another video and close the sheet before any row shows: the row says "Waiting for the file" or "Getting subtitles…", and the automatic search really runs again (a toast or "Close match found" follows on its own).
D. **One writer** (`AutoNoWait`, 7 steps). Hard to hit on cue. Pick a video whose automatic search usually finds a fit, tap Pick now the moment the row changes, and pick a row at once. Expect at most the "A subtitle with this name already exists" question, never two files for one pick.
E. **Season pack.** In See all, tap an episode that says it is searching. Its sheet opens and its automatic search stops. Close the sheet: the list comes back, and that episode shows what the sheet found.

Then the sheet on its own. The paths TLC found, turned into steps. Use a show or movie where some sources answer quickly and others are slow (many sources on in Settings → Subtitles → Sources).

0. **Searching** (`BarHidden`, 1 step). Open Find subtitles. Under the chips, one plain line says "Searching… n of N sources", with no dot or spinner beside it. Until rows come, grey placeholder rows fade slowly in and out (they hold still with Remove animations on). The bottom shows a greyed "Download" bar at once. Nothing sits between the "Searching for" name and the chips.
1. **Pick while searching** (`WaitsForAll`, 2 steps). As soon as the first rows show, and the "Searching…" line is still there, tap a row. It is selected at once, and the bar reads "Download <Language> subtitle". Tap it: the subtitle saves and the sheet closes with a toast.
2. **Nothing found is lost** (`Today`, 6 steps). Tap an early row and Download. While it downloads, let more sources answer. Make the download fail by turning on airplane mode right after tapping Download, then turn it off. The list comes back with the error line, with the rows that arrived during the download, and once every source is done the end line shows.
3. **The name question mid-search.** Save an English subtitle for a video. Open Find subtitles again and, while sources are still asked, pick another English row. At "A subtitle with this name already exists", tap Cancel. The list is back, complete, and still counting.
4. **What you tap is what you get** (`ByIndex`, 4 steps). Tap a row low in the list while sources are still answering. Watch it as later rows arrive above it: the highlight moves with your row and stays on it, and Download downloads that release.
5. **A new search or a close during a download** (`PickSurvives`, 5 steps). Tap a row and Download. While it downloads, the pencil and the chips are greyed out. Close the sheet with Back. If the download hadn't finished, nothing is saved and the card's subtitle icon clears. Reopen the sheet: it starts a fresh search, with no row selected.
6. **The search stops when you save** (`QuietAfterClose`). Pick an early row and save it while sources are still asked. The sheet closes. With `adb logcat` (or a network log), no more subtitle-site requests follow the toast.
7. **The edit mode** (`UnderField`, 1 step; `BackClosesSheet`, 2 steps). Wait for rows, choose one, then tap the pencil once (it leans right, mirrored). The sheet shows only "Search for" with Cancel, the field with a small clear button, "Use the file name instead", the chips and one Search button. No rows and no Download bar. The field holds exactly the name the row showed, "(2026)" included. Press Back: the keyboard hides. Press Back again: the list is back, still counting, with the same row chosen. Press Back once more: the sheet closes. Open it again, tap the pencil, change the name and press the keyboard's search key: a new search runs. Tap the pencil, then Cancel: the list is back. Also open the sheet from the Subtitles row's Edit name: Back leaves the edit mode, not the sheet.
8. **Download only when chosen** (`DownloadAlwaysShown`, 1 step). Once every source has answered and nothing is chosen, the bar reads "Pick a subtitle" and can't be tapped. Tap a row: it reads "Download <Language> subtitle". Tap a row in another language tab: the label changes.
9. **The end line and out of sync**. Wait until every source has answered. One line under the rows says "N sources · k found · m didn't answer", or "N sources · k found" when every source answered. There is no "Search another name" link and no separate "didn't respond" line. On a video where no row fits by fingerprint or release name, one line above the rows says "None of these are for this exact release. Timing may be off." with only "Timing may be off." in the warning colour. No card, no "May be out of sync" header, no tag on the rows. On a video where some rows fit, they come first with a green "Fits this file". Rows that match by release name only follow, tagged "Probably fits" in the muted row colour (no timing line then). The other rows have no tag.
10. **Duplicates** (`DropsSources`, 3 steps). Turn on YIFY, Subf2m and SuperSubtitles and search a recent film. A release that two or three of them have shows once, with "YIFY · Subf2m · SuperSubtitles" under it. Pick it and download: it saves. To see the next source tried, block the first source's site (for example with a hosts entry or a firewall app) and download again: it still saves, from the next source.
11. **No results** (`DeadBar`, 3 steps). Tap the pencil, type a name nothing has ("zzqqxx nothing") and search. The sheet shows "No English subtitles found", one line 'for "zzqqxx nothing" · N sources' (with "· m didn't answer" if some didn't), and small buttons Edit name and Other language. "Turn on k more sources" shows only when some sources are off in Settings. There is no Download bar. Edit name opens the edit mode.
12. **The "Other…" list.** Tap Other…. Scroll to the bottom: the last language row is fully visible above Back. Press the phone's Back: the sheet is back on the list, not closed. Pick a language: its tab shows.
13. **The wrong-language row.** With Subtitle Cat on, search The Social Reckoning (2026) (or any film whose Subtitle Cat page has an "[eng]" original) on the Hindi tab. No row whose name ends in "[eng]" shows under Hindi. The English tab still lists it.
14. **Use best match** (`BestMatchNoRecheck`, 5 steps). Add a season pack with automatic subtitles. Open See all while episodes are still searching. Use best match shows as soon as one episode has a sure match, and tapping it saves those episodes while the others keep searching. Then the skip path: add a pack from Search, tap Use best match, and while it says "Saving 1 of k" tap Skip subtitles in the Search tab's message. Nothing more is saved for the pack.
