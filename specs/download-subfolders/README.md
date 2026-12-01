# Download subfolders: sort new downloads by type

With **Sort by type** on (Settings › Storage, off by default), a new download goes into a folder for its type inside the download folder: Videos, Music, Documents, Archives, Apps, Images or Other. You can rename those folders. The model follows one new download and one file you already had. It checks where the new download's folder is decided and that the folder then stays put. The risk it covers: a file that lands somewhere other than the Add screen said, a subtitle separated from its video, a file Maglev moves after you could see it, or a file lost because a category folder was deleted or can't be written.

Check it:

```bash
node scripts/check-models.js specs/download-subfolders
```

## When the folder is fixed

The folder is fixed **when the file's type is known, before the first byte is written**, and never changes after that:

- on Start, when the screen already knows the name (Add a link after its look at the link, Add torrent with the file list, the browser's sheets, video-site downloads);
- otherwise when the engine learns it: a link's first answer from the server (the name and `Content-Type`), or a magnet's file list. Both happen before Rust creates a file.

Whether to sort is decided on Start and stored with the download, on disk. The category folder's name is read when the folder is fixed.

## States

The chart shows the design that passes (`DownloadSubfolders.cfg`, and `Staged.cfg` for a folder reached only through Android's picker).

```mermaid
stateDiagram-v2
  state "Not added" as None
  state "Waiting for the file list or the server" as Waiting
  state "Folder decided, nothing written" as Fixed
  state "Downloading" as Writing
  state "Copying into your folder" as Copying
  state "Done" as Done
  [*] --> None
  None --> Fixed: you press Start, the type is known
  None --> Waiting: you press Start, the type is not known yet
  Waiting --> Fixed: the server answers, or the magnet's files arrive
  Fixed --> Writing: the first byte is written (category folder, or the download folder if it can't be used)
  Writing --> Done: the last byte is written
  Writing --> Copying: the last byte is written (picked folder through the picker)
  Copying --> Copying: access to the folder is gone, Pick again on the banner
  Copying --> Done: copied into the category folder, or into the picked folder if it can't be used
  Done --> [*]
```

Settings changes, renames, a category folder deleted or made unwritable outside Maglev, and Android restarting Maglev can happen in any state. None of them moves a file.

## Rules

| Rule | In plain words |
|---|---|
| `ExplicitWins` | A folder you picked under Save to is where the file goes, whatever sorting says. |
| `SubtitleNextToVideo` | A subtitle you save sits next to its video. |
| `ExistingNeverMoved` | Files you already have never move, whatever you do with the setting. |
| `NeverMovedAfterWrite` | Once a byte is written in a folder you can see, the file stays in that folder. |
| `NothingLost` | A written file is never lost. |
| `FinishedIsVisible` | A finished file is always in a folder you can see in a file manager. |
| `PromiseKept` | A download sorted on Start ends in a category folder (or, when that folder can't be used, in the download folder with a note on its row). One not sorted on Start ends in the download folder. Turning the switch off or on later doesn't change that. |
| `ShownIsUsed` | When the Add screen named a folder, the file goes there, unless that folder can't be used, and then the row says so. |
| `EveryStateHasExit` | Every state of the download, other than not added and done, has a step out of it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `DownloadSubfolders.cfg` | Fix the folder when the type is known, before the first byte. Store "sort this one" on disk with the download. A category folder that can't be used sends the file to the download folder, with a note. | All rules hold in all 528 reachable states. |
| `Staged.cfg` | The same, with a picked folder reached only through Android's picker: write to private staging, then copy into the category folder there. | All rules hold in all 912 reachable states. |
| `FixOnFinish.cfg` | Download into the download folder, move into the category folder when it finishes. | `NeverMovedAfterWrite` breaks in 4 steps: you turn sorting on, start a video, it writes into Maglev/, it finishes and moves to Maglev/Videos. A subtitle saved while it downloaded stays behind, and a player you opened it in loses it. |
| `SortsSubtitles.cfg` | A subtitle you save is sorted by its own type, like any file. | `SubtitleNextToVideo` breaks in 3 steps. |
| `MovesExisting.cfg` | Turning sorting on also sorts the files already there. | `ExistingNeverMoved` breaks in 1 step. |
| `SortBeatsSaveTo.cfg` | Sorting applies even to a folder you picked under Save to. | `ExplicitWins` breaks in 2 steps. |
| `FollowsLiveSetting.cfg` | A download waiting for its type reads the switch when the type arrives. | `PromiseKept` breaks in 4 steps: you turn sorting on, add a magnet, turn sorting off, its files arrive, and it lands unsorted although Add torrent said "sorted by type". |
| `FlagInMemory.cfg` | The engine keeps "sort this one" in memory only. | `PromiseKept` breaks in 4 steps: the same, with Android restarting Maglev instead of you turning the switch off. |
| `StuckOnMissingFolder.cfg` | A category folder Maglev can't write stops the download until it works again. | `EveryStateHasExit` breaks in 4 steps. |
| `FreesStagingOnFail.cfg` | With staging, a copy that can't make the category folder gives up and frees the staged file. | `NothingLost` breaks in 6 steps. |

## Actions and the code they stand for

Planned code; nothing is built yet.

| Action | Code |
|---|---|
| `YouStart` | `app/add-download.tsx` `start` / `startSite`, `app/add-torrent.tsx` `doAdd`, `components/browser/FoundDownload.tsx`, `StreamSheet.tsx`, `BatchSheet.tsx`, the share card and watches. Kotlin `EngineHost.addDownload` / `addTorrent` set `sort: true` only when the caller gave no folder and the setting is on. |
| `TypeBecomesKnown` | Rust: `http_dl/driver.rs` where the first probe picks the name (`rec.name` is empty), and `engine.rs` `add_resolved` for a magnet whose files arrived. |
| `StartWriting` | Rust: `http_dl/driver.rs` `prepare_part` (`create_dir_all`), librqbit creating a torrent's files. The fallback to the download folder happens here. |
| `DownloadFinishes` | Rust reports `finished`. |
| `CopyToFolder` | Kotlin `EngineHost.copyOneDownload` / `copyOne` into `<tree>/<category>/`. |
| `YouSaveSubtitle` | `utils/subtitles/naming.ts` `saveWithChoice` → native `saveSubtitle(videoPath, …)`. It never asks the sorting code. |
| `YouTurnSortingOnOrOff`, `YouRenameCategory` | `app/settings/storage.tsx`, reaching Rust through `toNativeConfig`. |
| `YouPickFolderAgain` | The Storage banner's Pick again. |
| `FolderChangesOutsideMaglev`, `AndroidRevokesFolder`, `AndroidRestartsMaglev` | You, a file manager or Android do these. No Maglev code runs. |

## What the model leaves out

- Files already inside a category folder when it is deleted or renamed outside Maglev. That is a finished file deleted outside Maglev, which `specs/download-files` covers.
- Storage full. Sorting doesn't change which disk a file goes to, so admission and `DISK_FULL` work as before.
- Two downloads with the same name, or two torrents with the same folder name. The free-name rules that exist today (`a (1).zip`, `<name> (1)/`) apply inside the category folder unchanged.
- Which category a file belongs to. That is a pure function of its name, `Content-Type` or file list, checked by its own vectors, not a state.
- More than one category. Every category acts the same way.
