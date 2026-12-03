# Download subfolders: sort new downloads by type

With **Sort by type** on (Settings › Storage; on for new installs, off after an update from 1.2), a new download goes into a folder for its type inside the download folder: Videos, Music, Documents, Archives, Apps, Images or Other. You can rename those folders. A folder you pick for one download is used as it is, subtitles stay next to their video, and nothing already on disk moves.

One small model: one download's folder. It has the design that ships and three rejected designs, each of which breaks one rule. The design to build from is [handbook/designs/download-subfolders.md](../../handbook/designs/download-subfolders.md).

Check them:

```bash
node scripts/check-models.js specs/download-subfolders
```


## When the folder is fixed

**When the file's type is first known, always before the first byte. It never changes after that**, except for one case: the type folder can't be written at the first byte, and then the file goes to the download folder and its row says so.

- On Start, when the screen knows the name or the torrent's files: Add a link after it looked at the link, Add torrent with the file list, the browser's sheets, video sites. The screen shows Rust's preview, and the add carries that type, so what you saw is what is used.
- Otherwise when Rust learns the type: a link's first answer from the server (`http_dl/driver.rs`, where the first probe picks the name), or a magnet's file list (`engine.rs` `add_resolved`). Both happen before a file is created.
- Whether to sort is decided on Start and kept on disk with the download (the link record, the magnet's pending add). The folder, once fixed, is kept on disk with it too.

## The machine (`DownloadSubfolders.cfg`, `Staged.cfg`)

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

## Rules

| Rule | In plain words |
|---|---|
| `ExplicitWins` | A folder you picked for this download is where the file goes. |
| `SubtitleNextToVideo` | A subtitle you save sits next to its video. |
| `ExistingNeverMoved` | Files you already have never move. |
| `NoWriteBeforeFixed` | No byte is written before the folder is fixed. |
| `FixedNeverChanges` | A fixed folder never changes, by a rename, the switch or a restart. The only exception is the fallback, and then the row says so. |
| `NeverMovedAfterWrite` | Once a byte is in a folder you can see, the file stays there. |
| `NothingLost` | A written file is never lost. |
| `FinishedIsVisible` | A finished file is in a folder you can see. |
| `PromiseKept` | Sorted on Start means a type folder (or the fallback, noted); not sorted means the download folder. A later flip changes nothing. |
| `ShownIsUsed` | The folder the Add screen showed is the one used, unless it said "picked when it starts", or the fallback (noted). |
| `FallbackOnRow` | The fallback always shows on the row. |
| `EveryStateHasExit` | Every state but not added and done has a step out. |

The model also checks `TypeOK`.

## Designs tried

| Design | What it does | Result |
|---|---|---|
| `DownloadSubfolders.cfg` | Ships, writing straight to the folder. | All rules hold in 33,372 states. |
| `Staged.cfg` | Ships, with a picker folder (staging, then copy). | All rules hold in 59,616 states. |
| `FixOnFinish.cfg` | Download into `Maglev/`, move into the type folder at the end. | `NeverMovedAfterWrite` breaks in 4 steps. |
| `WritesWhilePending.cfg` | Writing starts in `Maglev/` before the type is known. | `NoWriteBeforeFixed` breaks in 3 steps. |
| `FolderInMemory.cfg` | The fixed folder only in memory; a restart decides again. | `FixedNeverChanges` breaks in 2 steps. |

## Actions and the code they stand for

The code the actions stand for:

| Action | Code |
|---|---|
| `YouStart` | `app/add-download.tsx`, `app/add-torrent.tsx`, `components/browser/FoundDownload.tsx`, `StreamSheet.tsx`, `BatchSheet.tsx`, the share card, watches. The preview is the new `sortPreview` call; the add passes `sort` and `category`. Kotlin `EngineHost.addDownload` / `addTorrent` set `sort` only when the caller gave no folder. |
| `TypeBecomesKnown`, `FileListArrives` | Rust: `http_dl/driver.rs` first probe; `engine.rs` `add_resolved` for a magnet. |
| `StartWriting`, `FirstByte` | Rust: `prepare_part` (`create_dir_all`), and before `add_torrent` for a torrent. The fallback happens here. |
| `CopyToFolder`, `CopyStarts`, `CopyVerified`, `CopyFails`, `FreeStaged` | Kotlin `EngineHost.copyOneDownload` / `copyOne`, `SafStorageManager.copyNewFileIntoTree` / `copyFileIntoTree`, `StorageManager.freeStagedDownload`, `markCopied`. |
| `YouSaveSubtitle` | `utils/subtitles/naming.ts` `saveWithChoice` → native `saveSubtitle(videoPath, …)`. It never asks the sorting code. |
| `YouTurnSortingOnOrOff`, `YouRename` | `app/settings/storage.tsx` and its rename sheet. |
| `FolderChangesOutsideMaglev`, `AndroidRevokesFolder`, `AndroidRestartsMaglev` | You, a file manager or Android do these. No Maglev code runs. |

## What the model leaves out

- The switch and rename sheet, Backup and Restore, and the push to Rust. They are plain settings; the model only needs the switch and a rename as things that can happen at any moment.
- A torrent's file choice. A magnet waiting for its file list is the "waiting for its type" state here. Which file decides is a pure function with its own test vectors.
- A type folder's health in detail, and the copy into a picker folder being killed half way. Today that copy can leave a partial file, which is a separate bug.
- Files already inside a type folder when it is deleted or renamed outside Maglev: `specs/download-files` covers a finished file deleted outside Maglev.
- Two downloads with the same name, or two torrents with the same folder name: today's free-name rules apply inside the type folder unchanged.
- Which type a file name or `Content-Type` maps to.
- More than two types, and more than one download at a time. Every type acts the same, and the rules are about one download's own steps.
