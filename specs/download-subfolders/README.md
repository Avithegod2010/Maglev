# Download subfolders: sort new downloads by type

With **Sort by type** on (Settings › Storage, off by default), a new download goes into a folder for its type inside the download folder: Videos, Music, Documents, Archives, Apps, Images or Other. You can rename those folders. A folder you pick for one download is used as it is, subtitles stay next to their video, and nothing already on disk moves.

Five small models, one per machine. Each has the design that ships and the rejected designs that break its rules.

Check them:

```bash
node scripts/check-models.js specs/download-subfolders
```

| Model | Machine |
|---|---|
| `DownloadSubfolders.tla` | One download's folder: decided, fixed and kept, with renames, the switch, broken folders and restarts around it. |
| `TypeFolderSettings.tla` | The switch and the folder names: the rename sheet, Backup and Restore, and the path from the Storage screen to Rust. |
| `StagedCopy.tla` | A picked folder reached only through Android's picker: staging, the copy into the type folder, and freeing staging. |
| `FolderHealth.tla` | One type folder: deleted, taken by a file, unwritable, or on full storage, and what you see. |
| `TorrentFiles.tla` | A torrent: which file decides, the magnet whose file list hasn't arrived, and files chosen after the add. |

## When the folder is fixed

**When the file's type is first known, always before the first byte. It never changes after that**, except for one case: the type folder can't be written at the first byte, and then the file goes to the download folder and its row says so.

- On Start, when the screen knows the name or the torrent's files: Add a link after it looked at the link, Add torrent with the file list, the browser's sheets, video sites. The screen shows Rust's preview, and the add carries that type, so what you saw is what is used.
- Otherwise when Rust learns the type: a link's first answer from the server (`http_dl/driver.rs`, where the first probe picks the name), or a magnet's file list (`engine.rs` `add_resolved`). Both happen before a file is created.
- Whether to sort is decided on Start and kept on disk with the download (the link record, the magnet's pending add). The folder, once fixed, is kept on disk with it too.

## States

### One download's folder (`DownloadSubfolders.cfg`, `Staged.cfg`)

```mermaid
stateDiagram-v2
  state "Not added" as None
  state "Waiting for its type" as Pending
  state "Folder fixed, nothing written" as Fixed
  state "Downloading" as Writing
  state "Copying into your folder" as Copying
  state "Done" as Done
  [*] --> None
  None --> Fixed: Start, type known (type folder, your folder, or Maglev/)
  None --> Pending: Start, type not known yet
  Pending --> Fixed: the server answers, or the file list arrives (Rust)
  Fixed --> Writing: first byte (a type folder that can't be written: Maglev/, with a note)
  Writing --> Done: last byte
  Writing --> Copying: last byte, picker folder
  Copying --> Copying: no access, Pick again
  Copying --> Done: copied into the type folder (or the picked folder, with a note)
  Done --> [*]
```

A rename, the switch, a type folder deleted or broken outside Maglev, and Android restarting Maglev can happen in every state. None of them moves a file or changes a fixed folder.

### The switch and the names (`TypeFolderSettings.cfg`)

```mermaid
stateDiagram-v2
  state "Saved, Rust up to date" as Settled
  state "Saved, not pushed yet" as Saved
  state "Rename sheet open" as Sheet
  [*] --> Settled
  Settled --> Saved: you flip the switch, or Restore a backup
  Settled --> Sheet: you tap a type folder
  Sheet --> Sheet: you type (empty or taken: Rename is off)
  Sheet --> Saved: Rename (a free name only)
  Sheet --> Settled: Cancel
  Saved --> Settled: the app pushes to Rust
  Saved --> Saved: Android closes the app, you open it (pushed on start)
```

### The copy into a picker folder (`StagedCopy.cfg`)

```mermaid
stateDiagram-v2
  state "Staged, not copied" as Staged
  state "Copying (document recorded)" as Copying
  state "Copied, staging kept" as Copied
  state "Staging freed" as Freed
  [*] --> Staged
  Staged --> Copying: copy starts (a partial one from before is deleted first)
  Copying --> Copied: size checked, marker saved
  Copying --> Staged: no access: the copy deletes its document
  Copying --> Staged: Android closes Maglev
  Copied --> Freed: staging freed
  Freed --> [*]
```

### A type folder (`FolderHealth.cfg`)

```mermaid
stateDiagram-v2
  state "Works" as Ok
  state "Deleted" as Missing
  state "Can't be written" as Blocked
  [*] --> Ok
  Ok --> Missing: deleted outside Maglev
  Ok --> Blocked: a file took its name, or access went
  Missing --> Ok: the next first byte makes it again (nothing shown)
  Blocked --> Blocked: a first byte goes to Maglev/, with a note; Storage shows a banner
  Blocked --> Missing: Rename on the banner (a new folder)
  Blocked --> Ok: fixed outside Maglev
```

A full disk is "Storage full" as today, wherever the folder is.

### A torrent (`TorrentFiles.cfg`)

```mermaid
stateDiagram-v2
  state "Add torrent, file list in" as List
  state "Add torrent, still looking" as NoList
  state "Waiting for the file list" as Pending
  state "Folder fixed" as Fixed
  state "Downloading" as Writing
  [*] --> List
  [*] --> NoList
  List --> List: you tick or untick files (Save to follows the largest)
  List --> Fixed: Add (the shown type goes with it)
  NoList --> Pending: Add
  Pending --> Fixed: the file list arrives: the largest chosen file decides
  Fixed --> Writing: files created inside Maglev/<type>/<torrent>/
  Writing --> Writing: you change files on its page (the folder stays)
```

## Rules

| Model | Rule | In plain words |
|---|---|---|
| DownloadSubfolders | `ExplicitWins` | A folder you picked for this download is where the file goes. |
| | `SubtitleNextToVideo` | A subtitle you save sits next to its video. |
| | `ExistingNeverMoved` | Files you already have never move. |
| | `NoWriteBeforeFixed` | No byte is written before the folder is fixed. |
| | `FixedNeverChanges` | A fixed folder never changes, by a rename, the switch or a restart. The only exception is the fallback, and then the row says so. |
| | `NeverMovedAfterWrite` | Once a byte is in a folder you can see, the file stays there. |
| | `NothingLost` | A written file is never lost. |
| | `FinishedIsVisible` | A finished file is in a folder you can see. |
| | `PromiseKept` | Sorted on Start means a type folder (or the fallback, noted); not sorted means the download folder. A later flip changes nothing. |
| | `ShownIsUsed` | The folder the Add screen showed is the one used, unless it said "when the file list arrives", or the fallback (noted). |
| | `FallbackOnRow` | The fallback always shows on the row. |
| | `EveryStateHasExit` | Every state but not added and done has a step out. |
| TypeFolderSettings | `NamesUnique` | No two types share a folder, whatever the case. |
| | `NamesNotEmpty` | No type folder has an empty name. |
| | `EngineHoldsLastPush` | Rust holds what the app last pushed, across any restart. |
| | `SettledMatches` | When the app has nothing left to push, Rust uses exactly what Storage shows. |
| | `EveryStateHasExit` | A change waiting to be pushed always can be. |
| StagedCopy | `NothingLost` | Staging is freed only when a complete copy exists. |
| | `OneCopy` | One download, one copy in your folder. |
| | `NoPartialLeft` | Once copied, no partial document is left. |
| | `FallbackOnRow` | A copy into the picked folder instead of the type folder shows on the row. |
| | `EveryStateHasExit` | Until staging is freed there is a step out (copy, free, or Pick again). |
| FolderHealth | `BannerOnlyWhenUnwritable` | Storage warns only about a folder it found unwritable. A deleted one is never an error. |
| | `FullIsStorageFull` | A full disk is Storage full, never the fallback. |
| | `MissingIsRecreated` | A deleted type folder is made again; the file goes into it. |
| | `NeverErrorForSorting` | Sorting never puts a download into an error. |
| | `EveryStateHasExit` | A download waiting on its first byte, or on Storage full, can go on. |
| TorrentFiles | `NeverMovedAfterWrite` | A written file is never moved. |
| | `TorrentStaysWhole` | A torrent's files, its subtitles included, stay in its one folder. |
| | `LargestDecides` | The type is that of the largest file chosen when the folder was fixed. |
| | `ShownIsUsed` | What Add torrent showed is the folder used. |
| | `SortedWhenAsked` | A torrent added to be sorted is sorted, also after a restart while it waited for its file list. |
| | `SubtitleNextToVideo` | A subtitle you save sits next to the episode. |
| | `EveryStateHasExit` | A pending, fixed or downloading torrent can go on. |

Every model also checks `TypeOK`.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `DownloadSubfolders.cfg` | Ships, writing straight to the folder. | All rules hold in 33,372 states. |
| `Staged.cfg` | Ships, with a picker folder (staging, then copy). | All rules hold in 59,616 states. |
| `FixOnFinish.cfg` | Download into `Maglev/`, move into the type folder at the end. | `NeverMovedAfterWrite` breaks in 4 steps. |
| `SortsSubtitles.cfg` | A subtitle you save is sorted by its own type. | `SubtitleNextToVideo` breaks in 3 steps. |
| `MovesExisting.cfg` | Turning sorting on sorts what's already there. | `ExistingNeverMoved` breaks in 1 step. |
| `SortBeatsSaveTo.cfg` | Sorting applies to a folder you picked. | `ExplicitWins` breaks in 2 steps. |
| `FollowsLiveSetting.cfg` | A download waiting for its type reads the switch when the type arrives. | `PromiseKept` breaks in 4 steps: on, add a magnet, off, its files arrive, unsorted. |
| `FlagInMemory.cfg` | "Sort this one" only in memory. | `PromiseKept` breaks in 4 steps, with a restart instead of the flip. |
| `FolderInMemory.cfg` | The fixed folder only in memory; a restart decides again. | `FixedNeverChanges` breaks in 2 steps. |
| `RenameMovesFixed.cfg` | A rename also renames the folder of a fixed download with nothing written. | `FixedNeverChanges` breaks in 3 steps. |
| `RustReclassifies.cfg` | Rust ignores the type the screen showed and reads the server's answer again. | `ShownIsUsed` breaks in 3 steps. |
| `WritesWhilePending.cfg` | Writing starts in `Maglev/` before the type is known. | `NoWriteBeforeFixed` breaks in 3 steps. |
| `SilentFallback.cfg` | The fallback says nothing on the row. | `FallbackOnRow` breaks in 4 steps. |
| `StuckOnUnwritable.cfg` | An unwritable type folder stops the download. | `EveryStateHasExit` breaks in 4 steps. |
| `FreesStagingOnFail.cfg` | A copy that can't make the type folder gives up and frees staging. | `NothingLost` breaks in 6 steps. |
| `CopyReadsCurrentName.cfg` | The staged copy reads the folder name at copy time. | `FixedNeverChanges` breaks in 6 steps: on, add, write, rename, finish, copy into the new name. |
| `TypeFolderSettings.cfg` | Ships. | All rules hold in 6,200 states. |
| `SettingsNoDuplicateCheck.cfg` | The sheet accepts a name another type uses. | `NamesUnique` breaks in 4 steps. |
| `SettingsCaseSensitive.cfg` | The clash check minds case. | `NamesUnique` breaks in 4 steps ("documents" beside "Documents"). |
| `SettingsRestoreTrustsClashes.cfg` | Restore keeps a backup's clashing names. | `NamesUnique` breaks in 1 step. |
| `SettingsNoPushOnStart.cfg` | The app pushes to Rust only on a change. | `SettledMatches` breaks in 3 steps: flip, Android closes the app before the push, open. |
| `SettingsConfigInMemory.cfg` | Rust keeps the config in memory. | `EngineHoldsLastPush` breaks in 3 steps. |
| `StagedCopy.cfg` | Ships. | All rules hold in 34 states. |
| `CopyNoCleanup.cfg` | Today's copy: a restart mid-copy leaves a partial document. | `NoPartialLeft` breaks in 4 steps. |
| `CopyMarkerInMemory.cfg` | The copied marker in memory. | `OneCopy` breaks in 5 steps. |
| `CopyFreeBeforeVerify.cfg` | Staging freed when the copy starts. | `NothingLost` breaks in 2 steps. |
| `FolderHealth.cfg` | Ships. | All rules hold in 294 states. |
| `HealthBannerOnMissing.cfg` | Storage warns about a deleted folder. | `BannerOnlyWhenUnwritable` breaks in 2 steps. |
| `HealthFallbackOnFull.cfg` | A full disk is treated as unwritable. | `FullIsStorageFull` breaks in 2 steps. |
| `HealthNoRecreate.cfg` | A deleted folder is not made again. | `MissingIsRecreated` breaks in 2 steps. |
| `HealthErrorOnUnwritable.cfg` | An unwritable folder is a download error. | `NeverErrorForSorting` breaks in 2 steps. |
| `TorrentFiles.cfg` | Ships. | All rules hold in 1,134 states. |
| `TorrentPerFileSort.cfg` | Each file of a torrent sorted by its own type. | `TorrentStaysWhole` breaks in 3 steps. |
| `TorrentFirstFileDecides.cfg` | The first file in the list decides. | `LargestDecides` breaks in 2 steps. |
| `TorrentPreviewIgnoresSelection.cfg` | Save to previews from all files, not the ticked ones. | `ShownIsUsed` breaks in 3 steps. |
| `TorrentResortOnChange.cfg` | Changing files after the add decides again and moves files. | `NeverMovedAfterWrite` breaks in 4 steps. |
| `TorrentPendingInMemory.cfg` | The pending magnet keeps "sort this one" in memory. | `SortedWhenAsked` breaks in 4 steps. |

## Actions and the code they stand for

Planned code; nothing is built yet.

| Action | Code |
|---|---|
| `YouStart`, `YouAdd`, `YouTick` | `app/add-download.tsx`, `app/add-torrent.tsx`, `components/browser/FoundDownload.tsx`, `StreamSheet.tsx`, `BatchSheet.tsx`, the share card, watches. The preview is the new `sortPreview` call; the add passes `sort` and `category`. Kotlin `EngineHost.addDownload` / `addTorrent` set `sort` only when the caller gave no folder. |
| `TypeBecomesKnown`, `FileListArrives` | Rust: `http_dl/driver.rs` first probe; `engine.rs` `add_resolved` for a magnet. |
| `StartWriting`, `FirstByte` | Rust: `prepare_part` (`create_dir_all`), and before `add_torrent` for a torrent. The fallback happens here. |
| `CopyToFolder`, `CopyStarts`, `CopyVerified`, `CopyFails`, `FreeStaged` | Kotlin `EngineHost.copyOneDownload` / `copyOne`, `SafStorageManager.copyNewFileIntoTree` / `copyFileIntoTree`, `StorageManager.freeStagedDownload`, `markCopied`. |
| `YouSaveSubtitle` | `utils/subtitles/naming.ts` `saveWithChoice` → native `saveSubtitle(videoPath, …)`. It never asks the sorting code. |
| `YouTurnSortingOnOrOff`, `YouFlipSwitch`, `YouOpenRename`, `YouType`, `YouTapRename`, `YouCancel`, `YouRename` | `app/settings/storage.tsx` and its rename sheet. |
| `YouRestoreBackup` | `utils/backup/import.ts`. |
| `AppPushes`, `YouOpenApp` | `toNativeConfig` → `applyConfig`, on change and on start. |
| `YouOpenStorage`, `YouRenameFromBanner` | `app/settings/storage.tsx` reading `getStorageStatus().typeFolders`. |
| `YouChangeFiles` | The torrent page's file list (`setIncludedFiles`). |
| `FolderChangesOutsideMaglev`, `StorageFillsOrFrees`, `AndroidRevokesFolder`, `AndroidRestartsMaglev`, `AndroidClosesApp` | You, a file manager or Android do these. No Maglev code runs. |
| `YouPickFolderAgain` | The Storage banner's Pick again. |

## What the models leave out

- Files already inside a type folder when it is deleted or renamed outside Maglev: `specs/download-files` covers a finished file deleted outside Maglev.
- Two downloads with the same name, or two torrents with the same folder name: today's free-name rules apply inside the type folder unchanged.
- Which type a file name or `Content-Type` maps to. That is a pure function, checked by its own vectors.
- More than two types, more than one download at a time, and more than three files in a torrent. Every type acts the same, and the rules are about one download's own steps.
- The partly written copy of a document on a picker folder is modelled as one step per document; a copy of a multi-file torrent repeats the same steps per file.
