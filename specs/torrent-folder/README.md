# Torrent folder: Needs your choice

A torrent downloads into `Download/Maglev/<name>`. Two things can stand in the way. Files Maglev had verified pieces of can be deleted outside Maglev, by a file manager or the trash, sometimes while Maglev is closed. Or the folder can already hold the torrent's files from an earlier install of Maglev (a reinstall, or a build signed with another key): Android 11 and later show those files to the new install but won't let it open them for writing.

Today Maglev handles both silently. Files from an earlier install send the torrent to a new `<name> (1)`, `(2)` … folder, starting from zero each time (one phone reached `(3)` for a 2.2 GB torrent). Files deleted while Maglev was closed are made again, empty, the next time it starts, and the torrent restarts at 0% with no message. Now Maglev stops the torrent and asks. The model checks that the folder never changes without your choice, an earlier install's files are never touched without your grant, valid pieces are never thrown away, Cancel changes nothing, the choice can always be reopened from the row, and a background check never pops up a dialog.

Check it:

```bash
node scripts/check-models.js specs/torrent-folder
```

## When the folder is checked

- When the torrent is added: by you (Add torrent, a shared magnet), or in the background (a watch, a feed, a magnet whose metadata arrives later).
- When you tap Resume.
- When Maglev starts or restores its torrents, **before** any file is opened. Opening the files is what makes deleted ones again today.
- On the periodic file scan, and when Maglev comes to the front (the scan that exists today).

## States

The chart shows the approved design (`TorrentFolder.cfg`) for one torrent.

```mermaid
stateDiagram-v2
  state "Downloading or Paused" as Running
  state "Needs your choice (stopped)" as Choice
  state "Dialog: Use same folder / Pick a folder / Cancel" as Modal
  state "Android folder picker, at the torrent's folder" as PickSame
  state "Android folder picker, anywhere" as PickAny
  state "Rechecking" as Recheck

  [*] --> Recheck: added, folder usable
  [*] --> Modal: you add it, folder has a problem
  [*] --> Choice: added in the background, folder has a problem
  Running --> Modal: you resume, folder has a problem
  Running --> Choice: the scan or Maglev starting finds deleted files
  Choice --> Modal: you tap the row's button
  Modal --> Choice: Cancel
  Modal --> Recheck: Use same folder, files were deleted (download the missing parts again)
  Modal --> PickSame: Use same folder, files are from an earlier install
  Modal --> PickAny: Pick a folder
  PickSame --> Modal: you back out
  PickAny --> Modal: you back out
  PickSame --> Recheck: you allow access
  PickAny --> Recheck: you allow access to a usable folder
  PickAny --> Modal: the chosen folder has a problem too
  Recheck --> Running: valid pieces kept, the rest downloads
```

Needs your choice is saved, so it survives Maglev closing. The row shows "Needs your choice" with a button that opens the dialog. The dialog says which problem it is: "Some files were deleted outside Maglev" or "These files are from an earlier install of Maglev".

## Rules

Each rule is an invariant in `TorrentFolder.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `NoSilentSwitch` | The folder never changes without your choice: it is `Download/Maglev/<name>` or the folder you picked. |
| `NoTouchForeign` | An earlier install's files are never written or deleted without your grant. |
| `KeepVerified` | A torrent never runs from zero in a folder that holds valid pieces. A choice that keeps a folder rechecks it first, so verified data is kept; only the parts of files that are really gone download again. |
| `CancelIsNoop` | While a torrent needs your choice, and after Cancel, its folder, its files and its progress stay as they were when it stopped. Nothing is moved, created or deleted. |
| `NeverStuck` | With Maglev on screen and no dialog or picker open, a torrent that needs your choice has a button on its row to reopen the choice. |
| `NoModalUninvited` | The dialog opens only on screen, for something you did. A watch, a feed, a magnet's metadata, the scan and Maglev starting never open it. |
| `NoSilentRecreate` | Progress never drops to zero, and deleted files are never made again, without your choice, including when Maglev starts after it was closed. |
| `ChoicesWork` | A button in the choice never leads to a permission error. |
| `CauseShown` | The row says why whenever, and only when, the torrent needs your choice. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Numbers.cfg` | Today (`pick_writable_folder`): files from an earlier install send the torrent to the first free `<name> (n)` folder. | `NoSilentSwitch` breaks in 1 step: a background or user add finds an earlier install's files and the torrent moves to `<name> (1)`, from zero. |
| `Recreate.cfg` | Today (librqbit `FilesystemStorage::init`): Maglev starts, opens every file of a running torrent, and makes the deleted ones again. | `NoSilentRecreate` breaks in 6 steps: you add it, pieces arrive, a file manager deletes the files before the next scan, you go home, Android closes Maglev, and when Maglev starts the files are back, empty, and the torrent is at 0%. Deleting them after Maglev closed gives the same result. |
| `NoGrant.cfg` | Use same folder, for an earlier install's files, starts writing at once without asking Android for the folder. | `KeepVerified` breaks in 2 steps: the torrent runs from zero over files that may hold valid pieces, because Maglev can't even read them to recheck. One step later `NoTouchForeign` and `ChoicesWork` break too: the write is refused and the torrent stops on a permission error, and Use same folder would do the same again. |
| `ModalAlways.cfg` | Every check that finds a problem opens the dialog, background ones too. | `NoModalUninvited` breaks in 1 step: a watch adds a torrent while you are using Maglev and the dialog pops up. |
| `CancelHides.cfg` | Cancel also drops the row's button. | `NeverStuck` breaks in 2 steps: you add a torrent, Cancel, and nothing on screen reopens the choice. |
| `TorrentFolder.cfg` | The approved design. | All rules hold in all 364 reachable states. |

## How Use same folder works for an earlier install's files

Checked against the Android and AOSP sources below. In short: it works, and valid pieces stay in place, but the writes can't use the plain file path.

1. Use same folder opens `ACTION_OPEN_DOCUMENT_TREE` with `EXTRA_INITIAL_URI` set to the document URI `DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Download/Maglev/<name>")` (for a single-file torrent, `primary:Download/Maglev`). Android 11+ blocks only the `Download` folder itself, the storage root and `Android/`; its subfolders can be granted. A bare tree URI is not accepted as the initial location.
2. You tap "Use this folder" and Allow. Maglev takes the persistable grant.
3. A grant does **not** make the file path writable. Android's FUSE layer checks only file ownership and MediaStore grants, never document-tree grants, so `open(path, O_RDWR)` still fails with EACCES. Maglev opens each existing file through the grant instead: `ContentResolver.openFileDescriptor(childDocumentUri, "rw")`. The document provider opens it with full storage access, so it works on another install's files, and returns a real file descriptor (not a pipe) that supports `pread`, `pwrite` at any offset and `ftruncate`. The descriptor goes to the Rust engine. Mode `"rw"`, never `"rwt"` or `"w"`, which can truncate the file and destroy the pieces.
4. The engine rechecks the existing files through those descriptors, keeps the valid pieces and downloads the rest into the same files.

This needs engine work: librqbit's storage opens files by path today (`FilesystemStorage::init`). The torrent's files must be opened from descriptors Kotlin hands over, each time the torrent starts (descriptors don't survive a restart; the grant does). That boundary change goes in [handbook/engine-boundary.md](../../handbook/engine-boundary.md) first.

A shortcut to test on a phone before choosing: `MediaStore.getMediaUri(context, childDocumentUri)` copies the tree grant onto the file's MediaStore entry, which FUSE does honour, so the plain path might open for writing. The AOSP code does this on Android 12+ but not in Android 11's original MediaProvider (an updated Android 11 may have it), the grant is per file, and it is lost on reboot. Unproven on a device, so the model doesn't rely on it.

`MediaStore.createWriteRequest` and `createDeleteRequest` (the system "Allow Maglev to modify this file?" dialog) don't help: they accept only images, audio, video, playlists and subtitles, and throw for Downloads items and for other files such as `.epub`, `.bin` or `.iso`. An app also can't list another app's non-media files in `Download` without all-files access, which the Play build can't ask for. The document picker is the only route.

If opening a descriptor fails (an OEM picker that misbehaves, a provider that returns no descriptor), the fallback is to keep the torrent in Needs your choice with Pick a folder; the model treats that as backing out. Copying valid pieces into new files Maglev owns would also work, but needs double the space, so it isn't the first choice.

## Actions and the code they stand for

Paths are from the repository root. Today's code is named where the action exists; "new" marks what the design adds.

| Action | Code |
|---|---|
| `Add` | `native/maglev-core/src/engine.rs` `add_resolved` (direct adds, and `run_pending` once a magnet's metadata arrives). New: the folder check replaces `pick_writable_folder` (`src/types.rs`); a problem adds the torrent paused with a new health tag. Who added it reaches the engine with the add, so a background add (watch, feed) never opens the dialog. |
| `PiecesArrive` | librqbit writing pieces. New: in a granted folder it writes through descriptors from Kotlin. |
| `YouPause`, `YouResume` | `engine.rs` `pause`, `resume_with`. New: resume checks the folder and returns the problem instead of `FILES_MISSING`. |
| `FilesDeletedOutside` | A file manager or the trash. No Maglev code runs. |
| `ScanFindsMissing` | `engine.rs` `scan_one` and `files_missing` (sets `files_missing` today; see [`specs/torrents/`](../torrents/), `HealthTriggers`). |
| `MaglevStarts` | Engine start in `engine.rs` and librqbit's session restore (`SessionPersistenceConfig::Json`, `FilesystemStorage::init`). New: before a restored torrent's storage is opened, check its files against the saved verified bytes; deleted files stop it in Needs your choice instead of being made again. |
| `YouGoHome`, `YouOpenMaglev`, `AndroidClosesMaglev` | Android does these. Only what is saved survives: the health tag survives, the dialog and the picker don't. |
| `YouTapRow` | New: the row's Needs your choice button in `app/(tabs)/index.tsx` and the detail screen. |
| `YouUseSameFolder` | Deleted files: `engine.rs` `resolve_files("again")`, which forgets only the missing files' data. Earlier install: new picker call in `MaglevEngineModule.kt` (`startFolderPicker` with `EXTRA_INITIAL_URI`). |
| `YouPickFolder`, `PickerGrants`, `PickerBack` | `MaglevEngineModule.kt` `startFolderPicker` / `handlePickResult` (`cancelled` is the back-out), then `resolve_files("folder")` with a recheck. New: the chosen folder is checked again. |
| `YouCancel` | New: closes the dialog. No engine call. |

## What the model leaves out

- **More than one torrent.** Each torrent's folder is checked on its own; two torrents share nothing here but the dialog, which shows one at a time.
- **Which files.** "Missing" means at least one included file with verified bytes is gone. Use same folder downloads again only those files; the others keep their pieces. The model folds that into one disk value.
- **Moving files on Pick a folder.** The torrent switches to the chosen folder and rechecks what is there; files still in the old folder stay where they are, not moved or deleted. **Decided:** Pick a folder never asks a second question. Moving is rarely possible (deleted files are gone; an earlier install's files can't be read without another grant) and would need twice the space across volumes. Instead the torrent page shows one line, "The old files are still in <old folder>.", with an Open folder link, so the user can tidy up themselves.
- **An earlier install's files appearing later.** After a reinstall the app's own records are gone, so a torrent can't meet its own files as foreign except at add. The model allows foreign files in the default folder and in the folder you pick, before the torrent is added.
- **Files deleted while the picker is open, or the grant being revoked later.** A revoked grant shows up on the next check as an earlier install's files again, which leads back to Needs your choice.
- **Storage full, the storage being unplugged, and moving storage.** Covered by `storage_unavailable` and [`specs/torrents/`](../torrents/).
- **Remove torrent.** It works as today from any state.

## Sources

- Access restrictions for `ACTION_OPEN_DOCUMENT_TREE` on Android 11+: https://developer.android.com/training/data-storage/shared/documents-files
- Files another app created in `Download` need the Storage Access Framework; files of an uninstalled earlier version are not owned by the new install: https://developer.android.com/training/data-storage/shared/media
- `ExternalStorageProvider.shouldBlockDirectoryFromTree` (exact match on `Download`, root and `Android`): https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/packages/ExternalStorageProvider/src/com/android/externalstorage/ExternalStorageProvider.java
- `FileSystemProvider.openDocument` (write modes open a real file in the provider's process): https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/core/java/com/android/internal/content/FileSystemProvider.java
- MediaProvider FUSE checks, `getMediaUri` grant copy, `createRequest` media-only: https://android.googlesource.com/platform/packages/providers/MediaProvider/+/refs/heads/main/src/com/android/providers/media/MediaProvider.java
- DocumentsUI `EXTRA_INITIAL_URI` handling: https://android.googlesource.com/platform/packages/apps/DocumentsUI/+/refs/heads/main/src/com/android/documentsui/picker/ActionHandler.java
- Subfolders of `Download` can be granted: https://commonsware.com/R/pages/chap-scoped-006

## What is built

Everything in the chart, with one exception. Use same folder for an earlier install's files uses the fallback described above: the picker opens at the torrent's folder, but Maglev can't write to those files by their path, so choosing that same folder comes back refused and the dialog then offers only Pick a folder (the model's PickerBack). Writing through file descriptors from the grant (`openFileDescriptor(childDocumentUri, "rw")`, handed to an fd-backed librqbit storage and reopened each time the torrent starts) is a follow-up.

## On a phone

1. Install a build, add a multi-file torrent, let it reach 20%. Uninstall, install a build signed with another key, add the same torrent. The dialog says the files are from an earlier install. Use same folder opens Android's picker inside `Download/Maglev/<name>`; Use this folder, Allow. The torrent rechecks and continues from about 20%, in the same folder. No `<name> (1)` folder appears. Until the fd-backed writes land, the same folder comes back refused and the dialog offers only Pick a folder; picking another folder adds the torrent there.
2. Same as 1, but back out of the picker: the dialog comes back. Cancel: the row says Needs your choice and the torrent stays stopped; nothing in the folder changed. Tap the row's button: the dialog opens again.
3. Same as 1, but add the torrent from a watch or a feed while Maglev is on screen: no dialog; the row says Needs your choice.
4. Download a torrent part way, close Maglev (swipe it away and stop the service), delete the folder in a file manager, open Maglev. The torrent shows Needs your choice, and the folder was not made again. Use same folder: the deleted files download again from zero in the same folder.
5. With Maglev open, delete one of a torrent's files in a file manager. Within a scan (or on returning to Maglev) the row says Needs your choice, without a dialog. The dialog's Use same folder downloads only that file again; the other files keep their progress.
6. Pick a folder for a torrent whose files were deleted, and choose a folder that holds a copy of them: the torrent rechecks there and continues.
