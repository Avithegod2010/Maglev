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
  state "Dialog: Continue from here / Use a new folder" as Dialog
  state "Android folder picker" as Picker
  state "Checking (copy, hash, swap per file)" as Checking
  state "Ask: Leave them out / Replace them / Use a new folder" as Ask
  [*] --> Held: added, another app's files there
  [*] --> Checking: added, only Maglev's files there
  Held --> Dialog: you open it
  Dialog --> Held: Not now
  Dialog --> Picker: Continue, folder not allowed yet
  Dialog --> Checking: Continue, folder already allowed
  Picker --> Dialog: you back out
  Picker --> Checking: you allow the folder
  Checking --> Held: Stop
  Checking --> Ask: some files don't match
  Checking --> Running: everything matches
  Ask --> Running: Leave them out / Replace them
  Ask --> NewFolder: Use a new folder
  Dialog --> NewFolder: Use a new folder
```

Per file, the swap is `none → copying → copied → gone → none` in the saved journal; Android closing Maglev deletes a `copying` temp, keeps `copied` for the next start, and renames a `gone` temp first thing.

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
| `ContinueFiles.cfg` | The approved design. | All rules hold (8,975 states). |
| `NoRestat.cfg` | Deletes the other app's file without checking it is still the file that was copied. | `NoBytesLost` breaks in 6 steps: the other app rewrites the file during the copy, and the new bytes are deleted. |
| `NoJournal.cfg` | Keeps no swap record; Maglev starting deletes every leftover temporary file. | `NoBytesLost` breaks in 7 steps: Android closes Maglev after the original is deleted and before the rename, and the start-up sweep deletes the only copy. |
| `SilentOverwrite.cfg` | librqbit as it is today: files that don't match are written over. | `NoSilentOverwrite` breaks in 3 steps. |
| `PathAfterGrant.cfg` | After you allow the folder, the engine writes the other app's files by path. | `OnlyCheckedFiles` breaks in 3 steps, and the next write is refused (`NeverWriteForeign`): a tree grant doesn't make the path writable. |

## Actions and the code they will stand for

| Action | Code (planned) |
|---|---|
| `Init` | `engine.rs` `add_resolved`: the `stat` pass and `foreign_file_in`; `hold_for_choice` for another app's files. |
| `YouOpenDialog`, `YouCancel`, `YouContinue`, `YouNewFolder` | `components/detail/ExistingFilesSheet.tsx`. |
| `PickerGrants`, `PickerBack` | `pickFolder` in `MaglevEngineModule.kt` with `EXTRA_INITIAL_URI`, then the grant check. |
| `StartCopy`, `FinishCopy` | `takeover.rs` (copy with hashing) fed a read descriptor by `storage/Takeover.kt`; the journal written with `write_atomic` before each step. |
| `SwapOut`, `SwapIn` | `Takeover.kt` restat and `DocumentsContract.deleteDocument`; `takeover.rs` rename without replace. |
| `CheckOwn` | librqbit's initial check, torrent added paused and held from the planner. |
| `CheckDone`, `YouReplace`, `YouSkipThem`, `DeleteReplaced` | `resolve_files` / `resolve_held` answers; `files_mismatch`. |
| `Write` | librqbit writing pieces. |
| `OtherAppChanges` | Another app. No Maglev code runs. |
| `AndroidClosesMaglev`, `MaglevStarts` | Process death; `MaglevEngine::new` reads `<sessionDir>/takeover/*.json` before the session starts. |

## What the model leaves out

- Pieces across files and files with nothing checkable: folded into each file's `Data` value ("can't check yet" is treated as "mismatch").
- Free space: a copy that doesn't fit is the "can't use them" dialog, which changes nothing on disk.
- More than one torrent, and the folder registry that keeps two transfers off the same paths.
