# Continue from files already in the folder

A torrent's folder can already hold some of its files: Maglev's own (from a transfer removed with its files kept) or another app's (another downloader, or an earlier install of Maglev). Maglev's own files are read by librqbit's check. Another app's files can't be opened by path on Android 11 and later, so after you allow the folder in Android's picker, Maglev reads each one through the document provider, hashes the torrent's pieces while it copies the bytes into a temporary file of its own, and swaps the copy in: the original is deleted through the provider, then the copy is renamed. Files that don't match are never written over or deleted without your answer.

Design: [handbook/designs/continue-existing-files.md](../../handbook/designs/continue-existing-files.md). This model covers the torrent case: the dialog, the picker, the check and swap, your answer for files that don't match, another app changing a file meanwhile, and Android closing Maglev at any step. File links and video downloads reuse the same rules for one file and are not modelled separately.

Check it:

```bash
node scripts/check-models.js specs/continue-existing-files
```

## States

```mermaid
stateDiagram-v2
  state "Needs your choice" as Held
  state "Sheet: Continue / New folder / Not now" as Dialog
  state "Android folder picker" as Picker
  state "Checking (copy, hash, swap per file)" as Checking
  state "Sheet: Skip them / Replace / New folder" as Ask
  [*] --> Held: added, another app's files there
  [*] --> Checking: added, only Maglev's files there
  Held --> Dialog: you open it
  Dialog --> Held: Not now
  Dialog --> Picker: Continue, folder not allowed yet
  Dialog --> Checking: Continue, folder already allowed
  Picker --> Dialog: you back out
  Picker --> Checking: you allow the folder
  Checking --> Held: Cancel
  Checking --> Ask: some files don't match
  Checking --> Running: everything matches
  Ask --> Running: Skip them / Replace
  Ask --> NewFolder: New folder
  Dialog --> NewFolder: New folder
```

Per file, the swap is `none → copying → copied → gone → none` in the saved journal; Android closing Maglev deletes a `copying` temp, keeps `copied` for the next start, and renames a `gone` temp first thing (beside the name, under a free one, when another app made a file there again).

## Rules

| Rule | In plain words |
|---|---|
| `NoBytesLost` | No file's bytes are deleted while no complete copy holds them. |
| `NoSilentOverwrite` | A file that doesn't match is never written over without your answer. |
| `NeverWriteForeign` | The engine never tries to write a file it can't open. |
| `OnlyCheckedFiles` | Downloading starts only when every file there is Maglev's or you chose to skip or replace it. |
| `WaitingIsClean` | While the torrent waits for you, no copy is in flight and no original is half swapped. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `ContinueFiles.cfg` | The approved design. | All rules hold (64,828 states). |
| `NoRestat.cfg` | Deletes the other app's file without checking it is still the file that was copied. | `NoBytesLost` breaks in 6 steps: the other app rewrites the file during the copy, and the new bytes are deleted. |
| `NoJournal.cfg` | Keeps no swap record; Maglev starting deletes every leftover temporary file. | `NoBytesLost` breaks in 7 steps: Android closes Maglev after the original is deleted and before the rename, and the start-up sweep deletes the only copy. |
| `SilentOverwrite.cfg` | librqbit as it is today: files that don't match are written over. | `NoSilentOverwrite` breaks in 3 steps. |
| `CopyOverGone.cfg` | A second Continue copies whatever is at a name whose original was already deleted. | `NoBytesLost` breaks in 7 steps: another app makes a file again at the name after the delete, and its copy is written over the only copy of the original. |
| `DropUnmounted.cfg` | Start-up with the card out reads a missing original as deleted and a missing copy as renamed, and drops the entry. | `NoBytesLost` breaks in 8 steps: Android closes Maglev after a delete, the card is out at the next start, and the only copy is no longer listed. |
| `PathAfterGrant.cfg` | After you allow the folder, the engine writes the other app's files by path. | `OnlyCheckedFiles` breaks in 3 steps, and the next write is refused (`NeverWriteForeign`): a tree grant doesn't make the path writable. |

## Actions and the code they will stand for

| Action | Code (planned) |
|---|---|
| `Init` | `engine/add.rs` `add_resolved`: the `stat` pass (`existing_in`) and `foreign_file_in`; `hold_for_choice` for another app's files; for Maglev's own files, the torrent is added paused with a `gate` and the planner leaves it alone. |
| `YouOpenDialog`, `YouCancel`, `YouContinue`, `YouNewFolder` | `components/detail/ExistingFilesSheet.tsx`; Continue is `continueTakeOver` in `app/torrent/[id].tsx`, then `EngineHost.takeOverFiles`. |
| `YouStopCheck` | Cancel: `cancel_take_over` sets the run's flag; `take_over` drops every copy not yet swapped and leaves the torrent held. |
| `PickerGrants`, `PickerBack` | `pickFolder` in `MaglevEngineModule.kt` with `EXTRA_INITIAL_URI`, then the grant check. |
| `StartCopy`, `FinishCopy` | `engine/takeover.rs` `take_over` calls `takeover.rs` `copy_and_hash` with read descriptors from `storage/Takeover.kt` (`Io.open`); the journal (`takeover.rs` `Journal`) is written with `write_atomic` before each step. |
| `SwapOut`, `SwapIn` | `takeover.rs` `unchanged` (size, date, first and last MiB through a fresh descriptor), then `Takeover.kt` `Io.delete`; `takeover.rs` `rename_no_replace`. |
| `SwapAside` | `rename_no_replace` fails with a file at the name: `takeover.rs` `put_aside` renames the copy to the first free name (`A (1).mkv`), `kept_aside` names it on the "files are different" sheet. Start-up does the same for a `gone` entry (`recover_journal`, also run at the start of every take-over). |
| `CheckOwn` | librqbit's initial check, torrent added paused and held from the planner (`engine/tick.rs` leaves a gated torrent out of the plan). |
| `CheckDone` | `engine/gate.rs` `run_gates` / `judge_gate`: once the check has ended, a file with no verified piece and some byte that isn't zero is a mismatch and sets `files_mismatch`; otherwise the gate opens and the planner starts the torrent. |
| `YouReplace`, `YouSkipThem`, `DeleteReplaced` | `resolve_files` `replace_mismatch` / `skip_mismatch` (`engine/add.rs`); `resolve_held` for another app's files. |
| `Write` | librqbit writing pieces. |
| `OtherAppChanges`, `OtherAppMakesFile` | Another app. No Maglev code runs. A `gone` entry is never copied again (`take_over_inner` skips it), and a copy is opened with `create_new`, so nothing is written over a copy at the temporary name. |
| `StorageGoes`, `StorageBack` | A card taken out or put back. `recover_journal` keeps an entry as it is while its folder can't be seen. |
| `AndroidClosesMaglev`, `MaglevStarts` | Process death; `MaglevEngine::new` runs `takeover::recover` on `<sessionDir>/takeover/*.json` before the session starts, and Kotlin starts the take-over again (`EngineHost.resumeTakeOvers`, from `take_overs_waiting`: a run in progress, or a held torrent with a saved record left). |

## What the model leaves out

- The journal has one more step than the model: `deleting`, written before the last look at the original, so the look (`unchanged`) and the delete through the provider follow each other with no save between. On start, `deleting` with the original still there goes back to `copied` (the delete may not have happened, so the original is looked at again first); with the original gone it is `gone`. The model's `SwapOut` is the look, the delete and the `gone` record as one step.
- The gap that is left: between the look and the provider's delete (one provider call), the other app can still write the file, and those new bytes would be deleted. The document provider has no "delete only if unchanged", so the code can only keep that window as short as it is; the model treats look and delete as one step and doesn't show it.
- A file the other app changed between its copy and its delete is copied again up to twice, then left as it is and asked about; the model reads it again without a limit.
- The provider failing to open a file (the grant taken back, the provider busy) is not modelled: it stops the run as "No access" and drops every copy whose original is still there, the same end as `YouStopCheck`. It is never read as the file having changed, so a matching file is never left out as different.

- A folder picked in Settings in staging mode: before a torrent that has its file list starts, `EngineHost.readTreeFilesIn` reads the folder's same-named files into staging through the provider (`SafStorageManager.readIntoStaging`: never over a staged file, never a longer file, temp name then rename) and rechecks, so the same check runs on them. The torrent is added with `keep_missing_files`, so librqbit makes no empty staging file for a file that isn't there yet; a staged file that is there was Maglev's before this add and is never replaced. Nothing in the folder is written, cut or deleted, which is why the model has no step for it. The copy-out later skips a file already in the folder only when SHA-256 of both match (`sameBytes`); a different file of the same size keeps its name and the copy gets a free name.
- Pieces across files and files with nothing checkable: folded into each file's `Data` value ("can't check yet" is treated as "mismatch"). A file is taken over only when most of its checked pieces match (`CopyResult::is_match`); pieces of only zeros are not counted, since an unfilled file matches any torrent's zero pieces. Fewer matching pieces is "mismatch" here.
- A file of zeros with no verified piece is `blank`, not a mismatch: a torrent that made the file and never wrote to it leaves exactly that, and writing over it loses nothing. Without this a torrent stopped half way would ask about every file it had made but not filled.
- The saved `files_mismatch` question is kept across Android closing Maglev instead of checking again, and its answers don't look at the files once more. The model's check-again and look-again steps are needed for another app's files, whose bytes can change under Maglev; Maglev's own files only change if you change them yourself.
- Free space: a copy that doesn't fit is the "can't use them" dialog, which changes nothing on disk.
- Removing the torrent: `delete` cancels a run in progress, which cleans up when it ends, or runs `takeover::forget` (a copy whose original is gone is put in place first, the other copies are deleted, the record goes). Adding the same torrent again puts any record left straight before anything is copied.
- More than one torrent, and the folder registry that keeps two transfers off the same paths. Two take-overs of one file (two torrents, or a torrent and a file link) are kept apart by `takeover::claim` on each file's real path, and each run's temporary copy carries its torrent's id (`run_tag`).
- File links: one file, the same order (copy, compare, record, rename to the part's name, look again, delete). The record is saved before the rename, so Android closing Maglev between them leaves a record and this download's temporary copy, which the next Continue copies again and Start over removes; a part without a record would be refused by every later Continue. Two Continues of one file at once are kept apart by `takeover::claim` on the download and the path, each run has its own temporary name, a part already at the name is removed only when it is provably Maglev's leftover copy, and the copy is never removed once the original is gone.
