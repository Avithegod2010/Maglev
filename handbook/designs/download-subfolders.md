# Sort downloads into folders by type

Issue: #225. Shipped in 1.3. This page is the design the code follows. Where it says "must", a pull request that breaks it will not be merged.

The model is in [specs/download-subfolders/](../../specs/download-subfolders/README.md). Read this page first, then the model's README.

## Contents

1. [The problem](#the-problem)
2. [What it does](#what-it-does)
3. [Settings](#settings)
4. [How a file's type is decided](#how-a-files-type-is-decided)
5. [Where the folders live](#where-the-folders-live)
6. [When the folder is fixed](#when-the-folder-is-fixed)
7. [Screens and the approved wording](#screens-and-the-approved-wording)
8. [Edge cases](#edge-cases)
9. [What the model guarantees](#what-the-model-guarantees)
10. [Boundary changes and where the code goes](#boundary-changes-and-where-the-code-goes)
11. [Acceptance rules](#acceptance-rules)
12. [Phone checks](#phone-checks)

## The problem

Every download lands in one folder, `Download/Maglev`. After a few weeks that folder holds films, songs, PDFs, zips and APKs mixed together. Other download managers sort by type. People ask for it (#225).

## What it does

With **Sort by type** on, each new download goes into a folder for its type inside the download folder: `Maglev/Videos`, `Maglev/Music`, `Maglev/Documents`, `Maglev/Archives`, `Maglev/Apps`, `Maglev/Images` or `Maglev/Other`.

- It is on for new installs and off for people who update from 1.2, so an update changes nothing on disk.
- You can rename any of the seven folders.
- Files you already have never move. Turning sorting on or off, or renaming a folder, never moves a file Maglev has already written, finished or not.
- A folder you pick under **Save to** for one download is used as it is. Sorting does not add a type folder under it.
- Subtitles stay next to their video.
- Add a link, Add torrent and the browser's sheets show the real folder before you press Start.

Not in this change: adding or removing types, editing which extensions go where, sorting files you already have, and sorting by anything other than type (site, date). The design leaves room for them (see [Room for later](#room-for-later)).

## Settings

One switch and seven folder names, in Settings › Storage.

| Setting | Saved as | Default | Reaches |
|---|---|---|---|
| Sort by type | `storage.sortByType.enabled` | off | Rust, through `toNativeConfig` as `NativeConfig.sort_by_type.enabled`. Shown by `nativeGetEffectiveConfig`. |
| Type folder names | `storage.sortByType.folders` (`videos`, `music`, `documents`, `archives`, `apps`, `images`, `other`) | Videos, Music, Documents, Archives, Apps, Images, Other | Rust, in the same `sort_by_type` object. |

Both settings reach Rust, so downloads added with no screen (the share card with "Add without asking", watches, quick add) are sorted too. They apply live, with no restart. The app pushes them to Rust when they change and again when it starts, so a restart cannot leave Rust with an old copy.

**Search entries** in `utils/settingsIndex.ts`. The type folder rows take their title from the folder name, which the user can change, so all seven sit under one `FocusAnchor` titled "Type folders". The coverage test then sees one row and one entry.

| Entry id | Title | Keywords |
|---|---|---|
| `storage-sort-by-type` | Sort by type | subfolders, folders, sort, organize, organise, categories, type, videos folder, music folder, documents, apps, archives, 1dm, adm |
| `storage-type-folders` | Type folders | rename folder, videos, music, documents, archives, apps, images, other |

The subtitle of both search results is "Storage".

**Backup and restore.** The settings are not tied to one phone, so Backup exports them and Restore brings them back (do not add them to `stripDeviceBound`). A backup from before 1.3 has no `sortByType`, so the defaults apply. Restore keeps every valid name and resets only the bad ones (empty, or the same as another type ignoring case) to their default, then says so. Restoring with sorting on sorts new downloads from then on and moves nothing.

**Renaming.** Tap a type folder, a sheet opens with a text field.

- The name is cleaned like the browser's subfolder name (`components/browser/saveTo.ts` `subfolderName`): no `/ \ : * ? " < > |`, no `..`, no leading dot, at most 64 characters.
- Empty after cleaning: "Enter a folder name." and Rename stays off.
- Same as another type folder, ignoring case: "Music already uses this name." and Rename stays off. Case is ignored because SD cards and some folders ignore it, and one folder per type is easier to explain.
- A folder with that name already on disk is fine. New files go in next to what is there, with free names as today.
- Renaming never renames or moves the old folder. The sheet says so.

## How a file's type is decided

One pure function, `category(name, contentType?)`, and `torrentCategory(files)`. They live once, in Rust, because Rust must decide for downloads added with no screen. The Add screens ask Rust for a preview (`sortPreview`), so what the screen shows and what the engine does come from the same code. The mock engine (dev and web only) keeps a copy.

Order:

1. The file name's extension, when it is in the table. The name is the final one: what you typed on Add a link, the video site's `<title>.<ext>`, or the server's name.
2. Otherwise the server's `Content-Type`, when it says something useful (not `application/octet-stream`, not `binary/*`).
3. Otherwise Other.

Extension comes first because servers often send `application/octet-stream` or a wrong type, and the name on screen is what the user expects to decide.

| Folder | Extensions | Content-Type |
|---|---|---|
| Videos | mp4 mkv avi mov webm m4v wmv flv ts m2ts mts mpg mpeg 3gp ogv vob divx; subtitles srt ass ssa vtt sub idx sup | `video/*` |
| Music | mp3 flac ogg oga opus wav m4a aac wma alac aiff ape mka | `audio/*` |
| Images | jpg jpeg png gif webp bmp heic heif avif svg tif tiff | `image/*` |
| Documents | pdf txt md rtf doc docx odt xls xlsx ods csv ppt pptx odp epub mobi azw3 djvu cbz cbr nfo html htm | `application/pdf`, `text/*`, `application/epub+zip`, Office types |
| Archives | zip rar 7z tar gz bz2 xz zst tgz iso img dmg | `application/zip`, `application/x-rar-compressed`, `application/x-7z-compressed`, `application/gzip`, `application/x-tar` |
| Apps | apk xapk apks apkm aab | `application/vnd.android.package-archive` |
| Other | everything else | everything else |

Rules that follow from the table:

- **Video sites.** A download from a video site is sorted by the file it makes: `.mp4`, `.webm` or `.mkv` goes to Videos, audio only (`.m4a`, `.opus`, `.mp3`) goes to Music. A stream's parts, and the two files a video site sends for one video, are written and joined in that same folder.
- **Subtitles.** A subtitle downloaded on its own (`.srt`, `.ass`, `.vtt`) goes to Videos, where the videos are. Maglev's own subtitle saves (`saveSubtitle(videoPath, …)`) go to the video's folder and never ask the sorting code. Subtitle files inside a torrent stay in the torrent's folder.
- **Disc images** (`iso`, `img`) go to Archives. `bin` and `cue` are too ambiguous and go to Other.
- **Torrents** go where their largest file goes. Largest among the files the user chose to download, and a tie goes to the file listed first. The torrent keeps its own folder: `Maglev/Videos/Show.S01/…`. A single-file torrent goes straight into the type folder: `Maglev/Videos/Film.mkv`.
- `utils/fileKind.ts` stays as it is. It picks row icons, and merging the two tables would change today's icons.

## Where the folders live

The type folder is always inside the download folder.

| The download folder is | A video goes to |
|---|---|
| The default, `Download/Maglev` | `Download/Maglev/Videos/` |
| A custom folder Maglev can write to directly | `<custom folder>/Videos/` |
| A custom folder reached only through Android's picker (SAF), or an SD card | Staged privately while it downloads. When it finishes, Maglev copies it to `<picked folder>/Videos/`, as it copies into the picked folder today. |

Sorting applies inside whichever target Maglev uses. If a direct custom folder stops working, Maglev falls back to staging as it does today (`StorageManager.activeTarget`) and sorts inside that.

**Save to wins.** When you pick a folder for one download (Add a link › Change, Add torrent › Change, the browser sheet's Subfolder, the stream sheet's Change), the file goes exactly there, and sorting adds nothing under it.

**Hide from gallery** writes one empty `.nomedia` in the download folder. Android's media scanner skips a folder that has `.nomedia` and every folder below it, so the type folders are hidden too, with no extra files. With the setting off, the media scan after a download must use the file's real path, including the type folder (`scanPaths` in `EngineHost`).

## When the folder is fixed

**The folder is fixed when the file's type is first known, and always before the first byte is written. After that it never changes.**

- Usually that is on Start, because the screen already knows the name: Add a link has looked at the link, Add torrent has the file list, the browser sheets and video sites know the name and extension.
- When the screen does not know (a magnet added before its file list arrives, a link added from the share card with no look first, a watch's magnet), Rust fixes the folder at the moment it learns the type, which is also before it creates any file:
  - a link: the first answer from the server, where Rust picks the file name today (`http_dl/driver.rs`, the first probe);
  - a magnet: when its file list arrives, in `engine.rs` `add_resolved`.
- **Whether** to sort is decided on Start, from the switch as it is then, and stored on disk with the download (`sort: true` in the link record and in the magnet's pending add). **Which name** the type folder has is read when the folder is fixed, so a rename while a magnet waits uses the new name.
- The add call carries the type the Add screen showed (`category`). When it is there, Rust uses it as it is and never classifies again, so the folder shown is the folder used. When it is not there, Rust decides when the type arrives.
- Explicit Save to is fixed on Start, as today.

Two other designs were considered and rejected.

| | Fix when the type is known (chosen) | Fix on Start only, unknown goes to Other | Download into `Maglev/`, move at the end |
|---|---|---|---|
| Problem | Needs the classifier in Rust and a stored `sort` flag. | Most magnets and share-card links would land in Other, so sorting would look broken. | Moves a file the user may have opened. A subtitle saved mid-download is left behind. A move can fail half way. The Add screen's folder is not where the file is during the download. |
| Model | `DownloadSubfolders.cfg` passes. | Not modelled: it breaks no rule, only usefulness. | `FixOnFinish.cfg` breaks `NeverMovedAfterWrite` in 4 steps. |

## Screens and the approved wording

All strings go in `constants/copy.ts` and must pass `scripts/test-copy-voice.js`. The wording below is final. Mockups are in light theme; the dark theme uses the same layout.

### Settings › Storage

![Storage with the switch off and on, scrolled to Hide from gallery, and the can't-be-used banner](download-subfolders/storage-light.png)

| Element | Text |
|---|---|
| Switch title | Sort by type |
| Switch subtitle | New downloads go into a folder for their type, like Videos or Music. |
| Section header (when on) | Type folders |
| Videos subtitle | Films, episodes, clips and subtitles |
| Music subtitle | Songs, albums, audio-only downloads |
| Documents subtitle | PDFs, books, text and office files |
| Archives subtitle | Zip, RAR, 7z and disc images |
| Apps subtitle | APK files |
| Images subtitle | Photos and pictures |
| Other subtitle | Anything else |
| Caption under the list | Only new downloads are sorted. Files you already have stay where they are. A folder you pick under Save to is used as it is. |
| Banner title | Videos folder can't be used |
| Banner body | New videos go straight into Maglev instead. Rename the folder or check it in Files. |
| Banner action | Rename |

The banner shows only for a folder Maglev found unwritable. A deleted folder is never a warning, because Maglev makes it again.

### Rename sheet

![The rename sheet: a valid name, an empty name, a name another type uses, and the Restore message](download-subfolders/rename-light.png)

| Element | Text |
|---|---|
| Title | Rename the Videos folder |
| Line under the title | Goes here: mp4, mkv, avi, mov and more. |
| Field label | Folder name |
| Help | Files already in the old folder stay there. |
| Buttons | Rename (primary), Use "Videos" (ghost, only when the name differs from the default), Cancel |
| Error, empty | Enter a folder name. |
| Error, taken | Music already uses this name. |
| After Restore with a bad name | Restored. One folder name wasn't valid, so Videos went back to its default. |

### Add screens

![Add a link sorted, with a folder you picked, with a picker folder, and Add torrent with a file list](download-subfolders/add-screens-light.png)

Every Add surface shows the real destination in its existing Save to line, and a muted line under it.

| Surface | Save to line with sorting on |
|---|---|
| Add a link (file) | `Maglev/Documents`. Updates as you edit the extension. Muted line: "Sorted by type". |
| Add a link (video site) | `Maglev/Videos`, or `Maglev/Music` for an audio-only choice. Updates when you pick a quality. |
| After Change to a folder you picked | The picked folder. Muted line: "A folder you pick is used as it is." |
| After Change to a picker-only folder | The picked folder with `/Videos`. Muted line: "Sorted by type. Copied here when the download finishes." |
| Add torrent, with the file list | `Maglev/Videos/Night.Shift.S01.1080p`. Updates when you untick files. Muted line: "Sorted by type. The largest file you ticked decides: <file name>." |
| Add torrent, magnet with no file list yet | `Maglev`, with "Folder: picked when it starts". |
| Add a link from the share card, type not known yet | `Maglev`, with "Folder: picked when it starts". |
| Browser: batch sheet | One line: "Save to Maglev, each file in its type folder." |
| Known unusable before Start | The Videos folder can't be used, so this goes to Maglev. |

### Browser sheets

![A magnet with no file list yet, the found-file sheet, the stream sheet, and the stream sheet after Change](download-subfolders/browser-sheets-light.png)

- Found-file sheet: the Default folder chip shows `Maglev/Videos`. The Subfolder chip shows `Maglev/<typed name>` and is not sorted.
- Stream sheet: `Maglev/Videos`, or `Maglev/Music` for audio only. **Change** applies to this download only, like the found-file sheet's Subfolder. After Change the line reads "Only for this download. Your default folder stays as it is." Today `SaveToRow` changes the default folder for every later download. Change it so it does not.

### Rows, detail page, search

![A finished row that fell back, its detail page, a deleted folder made again, and Settings search](download-subfolders/rows-and-search-light.png)

| Where | Text |
|---|---|
| Transfer row status line | Done · Saved to the Maglev folder (only after a fallback) |
| Detail page info banner, title | Saved to the Maglev folder |
| Detail page info banner, body | Maglev couldn't write to Videos, so it saved here. |

The row has one status line and no second line, as DESIGN.md requires. The banner goes through the existing `notice` field on `app/download/[id].tsx`.

During and after a download:

- The row and detail show nothing new while all is well. **Open folder** opens the download's own folder (the record's), which is the type folder.
- Download again, on a finished download whose file was deleted, uses the same folder as before. It is not sorted again.
- Moving a torrent's storage (`moveStorage`) is an explicit choice and is not sorted.

## Edge cases

### A type folder deleted, renamed or no longer writable

| What happened | What Maglev does | What the user sees |
|---|---|---|
| Deleted (by the user or a file manager) before a download writes to it | Makes it again when the next file needs it. | Nothing. |
| Renamed outside Maglev | Same as deleted: a new `Videos` is made for the next file. The renamed folder is the user's. Finished files that were in it show "File deleted outside Maglev", as today (`specs/download-files`). | Finished rows as today. |
| A file has taken the folder's name, or the folder can't be written | The download goes into the download folder itself (`Maglev/`), decided before its first byte. Sorting never stops a download. | The row note above, and the Storage banner. |
| Deleted or made unusable while a download writes into it | The existing errors apply (`FILES_MISSING`, `PERMISSION` with Pick folder again). Sorting adds nothing. | As today. |
| Picker-only folder, and its type folder can't be made | The copy goes into the picked folder itself. The staged file is freed only after a verified copy, as today. | The same row note. |
| Android takes back access to the picked folder | As today: the copy waits, the staged file stays, Storage says "Folder access lost" with Pick again. | As today. |
| The disk is full | `DISK_FULL` (Storage full, with Pick folder again), not the fallback. A full disk is full wherever the file goes. | As today. |

Why the fallback is the download folder: it is always visible, always the folder the user chose, and one rule. The cost is that one file is not sorted. The alternatives were worse. `Videos (1)` makes folders nobody asked for and the next file would guess again. Stopping to ask would leave a share-card or watch download waiting for a screen nobody is looking at.

### The setting changes while a download is queued or running

| Download's state | Turn sorting off | Turn sorting on | Rename a type folder |
|---|---|---|---|
| Folder already fixed (most downloads) | No change. | No change. | No change. |
| Waiting for its type (magnet without files, share-card link) | Still sorted: it was sorted on Start. | Still not sorted. | Uses the new name. |
| Finished, seeding | No change. | No change. | No change. |

This is what the Add screen said when the user pressed Start.

### Name clashes

- Two downloads with the same name in one type folder: today's free-name rule (`a (1).zip`) applies inside the type folder.
- Two torrents with the same folder name: today's free folder name (`<name> (1)/`) applies inside the type folder.
- A type folder named like a folder already in `Maglev/`: Maglev uses it and never overwrites a file in it.
- A torrent whose own folder is named `Videos` becomes `Maglev/Videos/Videos/`. That is fine and unambiguous.

### Other cases

- **Android closes Maglev while a magnet waits for its files.** The `sort` flag is stored with the pending add on disk, so it survives.
- **You change the extension on Add a link.** The preview and the folder follow the final name.
- **A redirect gives a different server name.** The folder is fixed together with the name, at the same moment, so they cannot disagree.
- **You change the files of a torrent after adding it.** The folder stays. It was fixed by the files chosen at that time.

## What the model guarantees

`specs/download-subfolders/DownloadSubfolders.tla` follows one new download from Start to its file in a folder you can see, with the switch, renames, folders broken outside Maglev, a picker folder, and Android closing Maglev at any step. A torrent is the same machine: a magnet waiting for its file list is the "waiting for its type" state.

The one thing it proves: **a download's type folder is fixed before its first byte is written, and it survives Android killing Maglev.** It also proves the rules in the list below.

Three rejected designs each break one rule. `npm run models` expects them to fail, and that is the proof the rule means something.

| Rejected design | What it does | Rule it breaks |
|---|---|---|
| `FixOnFinish.cfg` | Download into `Maglev/`, move into the type folder at the end. | `NeverMovedAfterWrite`, in 4 steps |
| `WritesWhilePending.cfg` | Start writing into `Maglev/` before the type is known. | `NoWriteBeforeFixed`, in 3 steps |
| `FolderInMemory.cfg` | Keep the fixed folder only in memory, so a restart decides again from the current names. | `FixedNeverChanges`, in 2 steps |

The model's actions and the code each one stands for. The model's README has the full table. Each action is one step under one lock in the code, or it is not a step.

| Model action | Code it must be |
|---|---|
| `YouStart` (type known) | `sortPreview` on the Add screen, then `addDownload` / `addTorrent` with `sort` and `category`. Kotlin `EngineHost` sets `sort` only when the caller gave no folder. |
| `TypeBecomesKnown` | Rust: the first probe in `http_dl/driver.rs`, or `add_resolved` in `engine.rs` for a magnet. |
| `StartWriting` | Rust: `prepare_part` (`create_dir_all`) for a link, and before `add_torrent` for a torrent. The fallback to the download folder happens here, and only here. |
| `DownloadFinishes` | Rust: the last byte. Nothing moves. |
| `CopyToFolder` | Kotlin: `EngineHost.copyOneDownload` / `copyOne`, `SafStorageManager.copyNewFileIntoTree`, `StorageManager.freeStagedDownload`. |
| `YouSaveSubtitle` | `utils/subtitles/naming.ts` `saveWithChoice`, then native `saveSubtitle(videoPath, …)`. |
| `YouTurnSortingOnOrOff`, `YouRename` | `app/settings/storage.tsx` and its rename sheet, then `toNativeConfig`. |
| `AndroidRestartsMaglev` | No Maglev code runs. The record on disk (`sort`, and the folder once fixed) is what the next start reads. |

The model does not cover: which type a name maps to (a pure function, give it its own test vectors); the free-name rules inside a type folder; the copy into a picker folder being killed half way (today it can leave a partial file, which is a separate bug with its own issue); and more than two types or more than one download at a time.

## Boundary changes and where the code goes

Change [engine-boundary.md](../engine-boundary.md) first, as the handbook asks.

| Change | Shape |
|---|---|
| `NativeConfig.sort_by_type` | `{enabled: bool, folders: {videos, music, documents, archives, apps, images, other: string}}`. Live, no restart. |
| Add options on `addDownload` and `addTorrent` | `sort: bool` and `category: string?`. Kotlin sets `sort` to the config's `enabled` only when the caller gave no folder. An explicit `folder` or `outputFolder` means `sort: false`. Both are stored with the link record and the magnet's pending add. |
| `sortPreview({name?, contentType?, files?})` | Plain value `{folder: "Videos" \| null, known: bool}`. JNI `nativeSortPreview`. |
| Snapshots | `sortedInto` (the type folder name, or null) and `sortFallback: bool`, on link downloads and torrents. Kotlin's staging copy reads `sortedInto` to copy into `<tree>/<folder>/`. |
| `getStorageStatus` | `typeFolders: [{id, name, usable}]`, for the Storage banner. Kotlin probes only folders that exist. A missing one is fine. |

Where the code goes:

- **Rust:** a classifier module (pure, with unit tests in the crate), the first probe in `http_dl/driver.rs`, `add_resolved` and `PendingAdd` in `engine.rs`, and the fallback where the folder is made.
- **Kotlin:** `EngineHost.addDownload` and `addTorrent`, `copyOneDownload` / `copyOne`, `scanPaths` with the real path, and `getStorageStatus`.
- **TypeScript:** `MaglevSettings.storage.sortByType`, `toNativeConfig`, `app/settings/storage.tsx` and a rename sheet, the Save to lines in `app/add-download.tsx`, `app/add-torrent.tsx`, `components/browser/SaveToChoice.tsx`, `SaveToRow.tsx`, `BatchSheet.tsx` and the share card, `utils/settingsIndex.ts`, and the copy in `constants/copy.ts`. Backup and restore are in `utils/backup/`.

### Room for later

The config sends folder names keyed by a type id. A later version can add `rules: [{ext, category}]` and new ids without changing the add options or the snapshots. The Rust table is the default, and user rules would be checked first.

## Acceptance rules

A pull request for this feature must keep these. Name the ones it touches in the PR body.

1. Sorting is on for new installs and off after an update, and an update changes nothing on disk.
2. Turning sorting on or off, or renaming a type folder, never moves a file Maglev has already written.
3. A folder picked under Save to is used as it is.
4. No byte is written before the download's folder is fixed (`NoWriteBeforeFixed`).
5. A fixed folder never changes, by a rename, the switch or a restart. The one exception is the fallback, and then the row says so (`FixedNeverChanges`, `FallbackOnRow`).
6. Once a byte is in a folder you can see, the file stays there (`NeverMovedAfterWrite`).
7. Sorted on Start means a type folder (or the noted fallback). Not sorted on Start means the download folder. A later change of the switch does not matter (`PromiseKept`).
8. The folder an Add screen showed is the folder used, unless it said "picked when it starts" (`ShownIsUsed`).
9. A type folder Maglev cannot use never stops or loses a download.
10. Subtitles stay next to their video.
11. A torrent goes where its largest chosen file goes and stays in its own folder.
12. Two type folders never share a name, whatever the case.
13. The switch and the names reach Rust (proved by `nativeGetEffectiveConfig`) and have search entries (`scripts/test-settings-coverage.js`).
14. `npm run models` passes, and the three rejected designs still fail as expected.

## Phone checks

Run on Android 16, with a build from the branch. Sorting is off at the start.

1. Settings › Storage › turn Sort by type on. The seven rows appear and no folder is made in Files yet.
2. Add a link to a `.pdf`. Save to reads `Maglev/Documents`. Start. After it finishes, the file is in `Download/Maglev/Documents`.
3. Add a link to an `.mp4`, then change the name to `.mp3` before Start. Save to changes to `Maglev/Music`, and the file goes there.
4. Add a link, press Change, pick a folder. Sorted by type disappears, and the file goes into that folder with no type folder under it.
5. Add a torrent with a file list. Untick the largest file and the Save to line follows the next largest. After Add, the torrent's folder is under the type folder.
6. Add a magnet with no file list. The line says "Folder: picked when it starts". When the list arrives, the files land in the right type folder.
7. Add a magnet, turn sorting off before its list arrives. It is still sorted. Do the reverse with sorting off then on: it is still not sorted.
8. Rename Videos to Films, then rename Music to "films". The second is refused with "Films already uses this name." Rename Films back with Use "Videos".
9. Start a large download, close Maglev from recents mid-way, open it. The file is still in the same folder and finishes there.
10. Delete `Maglev/Videos` in Files, then add a video. The folder is made again and nothing warns.
11. Put a file named `Videos` in `Maglev/` in place of the folder, then add a video. It saves to `Maglev/`, the row says "Done · Saved to the Maglev folder", the detail page shows the info banner, and Storage shows the "Videos folder can't be used" banner. The download is never an error.
12. Choose a custom folder through the picker, turn sorting on, and finish a download. It is copied to `<picked folder>/<Type>/`, and the staged copy is freed after the copy.
13. Turn Hide from gallery on, download a video, and open Photos. The video does not show. Turn it off, download another, and it shows.
14. Save subtitles for a finished video from Find subtitles. They sit next to the video.
15. Search Settings for "folders". Download folder, Sort by type and Type folders show, each with the subtitle "Storage", and tapping one scrolls to its row.
16. Back up, then restore after changing a name. The name returns. Restore a backup that has a bad name and the message appears.

## Good first steps

These are separate pull requests, in this order. Each one stands on its own.

1. The classifier in Rust with its tests, and the `sortPreview` call. No screen yet.
2. The boundary page and the settings: `NativeConfig.sort_by_type`, `toNativeConfig`, backup and restore, search entries. Rust accepts and shows the config.
3. The engine: `sort` and `category` on the add options, fix the folder before the first byte for links, then for magnets, and the fallback.
4. Settings › Storage: the switch, the list, the rename sheet and the banner.
5. The Save to line on the Add screens and the browser sheets, and the stream sheet's one-download Change.
6. The picker-folder copy into the type folder, the row note and the detail banner.
