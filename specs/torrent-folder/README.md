# Torrent folder: Needs your choice

A torrent downloads into `Download/Maglev/<name>`. Two things can stand in the way. Files Maglev had verified pieces of can be deleted outside Maglev, by a file manager or the trash, sometimes while Maglev is closed. Or the folder can already hold the torrent's files from an earlier install of Maglev (a reinstall, or a build signed with another key): Android 11 and later show those files to the new install but won't let it open them for writing. Or the folder can hold a file with the same name as one of the torrent's files that is bigger than the torrent says: adding the torrent would cut it to the torrent's length before a single piece is checked, so whatever was at its end would be gone. It is most likely another file that only shares the name. A file of the same length, or a shorter one, is fine: growing a file loses nothing, and its pieces are checked. Files you chose not to download are never opened, so they never count.

Before this design Maglev handled both silently. Files from an earlier install sent the torrent to a new `<name> (1)`, `(2)` … folder, starting from zero each time (one phone reached `(3)` for a 2.2 GB torrent). Files deleted while Maglev was closed were made again, empty, the next time it started, and the torrent restarted at 0% with no message. Now Maglev stops the torrent and asks. The model checks that the folder never changes without your choice, an earlier install's files are never touched, valid pieces are never thrown away, Cancel changes nothing, the choice can always be reopened from the row, and a background check never pops up a dialog.

Check it:

```bash
node scripts/check-models.js specs/torrent-folder
```

## When the folder is checked

- When the torrent is added: by you (Add torrent, a shared magnet), or in the background (a watch, a feed, a magnet whose metadata arrives later, or a debrid job handed back to a direct torrent with Download directly).
- When you tap Resume.
- When Maglev starts or restores its torrents, **before** any file is opened. Opening the files is what made deleted ones again.
- On the file scan: Rust's own pass, when Maglev comes to the front, and every 45 seconds while Maglev stays on screen (so a file deleted in split screen shows up within a minute).

## States

The chart shows the approved design (`TorrentFolder.cfg`) for one torrent.

```mermaid
stateDiagram-v2
  state "Downloading or Paused" as Running
  state "Needs your choice (stopped)" as Choice
  state "Dialog: Use same folder (deleted files only) / Pick a folder / Cancel" as Modal
  state "Android folder picker, opened at the torrent's folder" as PickAny
  state "Rechecking" as Recheck

  [*] --> Recheck: added, folder usable
  [*] --> Modal: you add it, folder has a problem
  [*] --> Choice: added in the background, folder has a problem
  Running --> Modal: you resume, folder has a problem
  Running --> Choice: the scan or Maglev starting finds deleted files
  Choice --> Modal: you tap the row's button
  Modal --> Choice: Cancel
  Modal --> Recheck: Use same folder, files were deleted (download the missing parts again)
  Modal --> PickAny: Pick a folder
  PickAny --> Modal: you back out
  PickAny --> Modal: the chosen folder holds an earlier install's files too
  PickAny --> Modal: the chosen folder holds a bigger file of the same name
  PickAny --> Recheck: you allow access to a usable folder
  Recheck --> Running: valid pieces kept, the rest downloads
```

Needs your choice is saved, so it survives Maglev closing. The row shows "Needs your choice" with a Choose folder button that opens the torrent's page, where the choice is. The dialog says which problem it is: "Some files were deleted outside Maglev.", "Files from an earlier install are in this folder.", with one line of why: "Android doesn't let this install of Maglev change files an earlier install made.", or "A file with the same name is already here and is bigger than this one."

## Rules

Each rule is an invariant in `TorrentFolder.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `NoSilentSwitch` | The folder never changes without your choice: it is `Download/Maglev/<name>` or the folder you picked. |
| `NoTouchForeign` | An earlier install's files are never written or deleted. |
| `KeepVerified` | A torrent never runs from zero in a folder that holds valid pieces. A choice that keeps a folder rechecks it first, so verified data is kept; only the parts of files that are really gone download again. |
| `CancelIsNoop` | While a torrent needs your choice, and after Cancel, its folder, its files and its progress stay as they were when it stopped. Nothing is moved, created or deleted. |
| `NeverStuck` | With Maglev on screen and no dialog or picker open, a torrent that needs your choice has a button on its row to reopen the choice. |
| `NoModalUninvited` | The dialog opens only on screen, for something you did. A watch, a feed, a magnet's metadata, a debrid hand-over, the scan and Maglev starting never open it. |
| `NoSilentRecreate` | Progress never drops to zero, and deleted files are never made again, without your choice, including when Maglev starts after it was closed. |
| `ChoicesWork` | A button in the choice never leads to a permission error. |
| `NeverCutLonger` | A torrent is never added to a folder that holds a bigger file of the same name, so that file is never cut short. Grants don't change this: being allowed to write the file is exactly what would cut it. |
| `CauseShown` | The row says why whenever, and only when, the torrent needs your choice. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Numbers.cfg` | The old behaviour (`pick_writable_folder`): files from an earlier install send the torrent to the first free `<name> (n)` folder. | `NoSilentSwitch` breaks in 1 step: a background or user add finds an earlier install's files and the torrent moves to `<name> (1)`, from zero. |
| `Recreate.cfg` | The old behaviour (librqbit `FilesystemStorage::init`): Maglev starts, opens every file of a running torrent, and makes the deleted ones again. | `NoSilentRecreate` breaks in 6 steps: you add it, pieces arrive, a file manager deletes the files before the next scan, you go home, Android closes Maglev, and when Maglev starts the files are back, empty, and the torrent is at 0%. Deleting them after Maglev closed gives the same result. |
| `NoGrant.cfg` | The dialog offers Use same folder for an earlier install's files too, and it starts writing at once. | `KeepVerified` breaks in 2 steps: the torrent runs from zero over files that may hold valid pieces, because Maglev can't even read them to recheck. One step later `NoTouchForeign` and `ChoicesWork` break too: the write is refused and the torrent stops on a permission error. |
| `ModalAlways.cfg` | Every check that finds a problem opens the dialog, background ones too. | `NoModalUninvited` breaks in 1 step: a watch adds a torrent while you are using Maglev and the dialog pops up. |
| `CancelHides.cfg` | Cancel also drops the row's button. | `NeverStuck` breaks in 2 steps: you add a torrent, Cancel, and nothing on screen reopens the choice. |
| `CutLonger.cfg` | Before the length check: only an earlier install's files held the torrent, and a bigger file of the same name was added over. | `NeverCutLonger` breaks in 1 step: you add the torrent and the file is cut to the torrent's length. |
| `TorrentFolder.cfg` | The approved design. | All rules hold in every reachable state. |

## Why there is no Use same folder for an earlier install's files

An earlier draft of this design offered Use same folder for those files too: Android's picker opened at the torrent's folder, you granted it, and Maglev was meant to recheck and keep the valid pieces. On a phone that was a dead end. A tree grant does **not** make the file path writable: Android's FUSE layer checks only file ownership and MediaStore grants, never document-tree grants, so `open(path, O_RDWR)` still fails with EACCES, and the engine opens files by path. Every Use same folder came back refused.

So the dialog for an earlier install's files offers only Pick a folder and Cancel. In the model, the picker refuses a folder that holds an earlier install's files (`PickerGrants`), whichever folder you walked to, and the dialog comes back with nothing changed.

Writing to those files would need the engine to take file descriptors from the document provider (`ContentResolver.openFileDescriptor(childDocumentUri, "rw")`, never `"rwt"` or `"w"`, which can truncate) through a descriptor-backed librqbit storage, reopened each time the torrent starts. That is a possible follow-up; it would bring Use same folder back for these files and change `PickerGrants` and `YouUseSameFolder` here first.

`MediaStore.createWriteRequest` and `createDeleteRequest` don't help: they accept only images, audio, video, playlists and subtitles, and throw for Downloads items and for other files such as `.epub`, `.bin` or `.iso`.

## Actions and the code they stand for

Paths are from the repository root.

| Action | Code |
|---|---|
| `Add` | `native/maglev-core/src/engine.rs` `add_resolved`, for direct adds (`add_torrent_with`), `run_pending` once a magnet's metadata arrives, and a debrid job's Download directly (`debrid/jobs.rs` `hand_to_torrent` → `add_torrent_unchecked`). `foreign_file_in` (`src/types.rs`) finds an earlier install's files; `hold_for_choice` then keeps the torrent out of the session as a pending entry tagged `files_foreign`, with its `.torrent` in `<sessionDir>/held/`. The add answers `needsChoice: 'files_foreign'`; only Add torrent goes on to the torrent's page, where the dialog opens. The background adds drop that answer. |
| `PiecesArrive` | librqbit writing pieces. |
| `YouPause`, `YouResume` | `engine.rs` `pause`, `resume_with`. Resume sets `files_missing` and answers `FILES_MISSING` when files are gone; `app/torrent/[id].tsx` then opens the dialog for that tap. Only a Resume that failed because files are gone or are an earlier install's opens it (`resumeFailedOnFiles` in `components/transfers/resumeRules.ts`); any other failure leaves the dialog shut, even if a scan finds a problem a moment later. |
| `YouPauseAll` | Kotlin `EngineHost.pauseAll` skips torrents held by a file tag (`heldByRule` leaves out `files_foreign` with the others), and `engine.rs` `pause` keeps a held torrent's `files_foreign` hold in `paused_by`, so Pick a folder still starts it. |
| `FilesDeletedOutside` | A file manager or the trash. No Maglev code runs. |
| `ScanFindsMissing` | `engine.rs` `scan_file_health` / `scan_one` and `files_missing`. Kotlin `EngineHost` runs it when the app comes to the front and every 45 s while it stays there (`startForegroundScans`), on the IO pool so user actions on the control thread never wait behind it. A 45 s pass is skipped while another scan or a choice answer runs, and Rust skips a scan that starts while another runs (`scanning`). |
| `MaglevStarts` | `MaglevEngine::new`: `lost_while_closed_all` reads librqbit's `session.json`, `<hash>.torrent` and `<hash>.bitv` before the session starts, tags `files_missing` with `lost_files`, and passes the torrents in `SessionOptions::hold_on_restore` (vendored patch, hunk 27), so librqbit restores them paused and leaves their missing files missing. A missing or cut-short `.bitv` for a torrent that had data counts every absent included file as lost, never as "no data"; a file that can't be looked at still never counts. The check stays cheap: only included files with verified pieces are looked at, a deleted torrent folder settles the torrent with one look, and past a fixed number of looks a torrent whose first such file is there is taken as fine. Saved `.torrent` copies in `held/` that no record reads any more are deleted here too. |
| `YouGoHome`, `YouOpenMaglev`, `AndroidClosesMaglev` | Android does these. Only what is saved survives: the health tag survives, the dialog and the picker don't. |
| `YouTapRow` | The row's Choose folder button and accessibility action (`components/TransferCard.tsx`, `torrentCardAction` kind `choose`), which open the torrent's page; the page opens the dialog for a torrent that needs a choice when you open it. |
| `YouUseSameFolder` | Deleted files only: `engine.rs` `resolve_files("again")`, which forgets only the missing files' data. |
| `YouPickFolder`, `PickerGrants`, `PickerBack` | `pickFolder(<the torrent's folder>)` in `MaglevEngineModule.kt` (`startFolderPicker` with `EXTRA_INITIAL_URI` from `SafStorageManager.documentUriForPath`; `cancelled` is the back-out), then `resolve_files("folder")` for a torrent in the session or `resolve_held` for a held one. |
| `YouCancel` | Closes the dialog. No engine call. |

### Where the code and the model line up

One step of the model is one lock section in the engine, or work done with no lock held:

- `Add` with a problem is `hold_for_choice`: one `meta` lock section writes the pending entry, the health tag and `paused_by` together; the `.torrent` is written to `held/` before it, with no lock held.
- `PickerGrants` is `resolve_held` (held torrent) or the `folder` branch of `resolve_files`. The refusals (the same folder, an earlier install's files, a folder Maglev can't write, a torrent a debrid job still fetches) all happen before any engine lock is taken, so a refused pick changes nothing, as in the model. The switch itself is one `meta` lock section in `resolve_held`, which re-checks that the torrent is still held with the same `.torrent`, so two answers at once can't both add it; the add then runs as a pending add (`spawn_pending`), with no lock held across it. The task is registered under the `pending_tasks` lock, so a Remove either aborts it or ran first, and `run_pending` checks that the record still waits for this same add before adding anything. A second answer after the switch is told "This torrent already has a folder." The type folder recorded when the torrent was held is kept through that add.
- `YouPauseAll` on a held torrent is one `meta` lock section in `pause` that leaves `paused_by` as it is.
- `MaglevStarts` is the check in `MaglevEngine::new`, which runs before the session exists, so nothing else can see the torrent between the check and the hold.
- `ScanFindsMissing` is one `scan_file_health` pass; the `scanning` flag makes it the only one running. Its verdict for a torrent is written under the tick lock, and only if the torrent's handle is still the one it judged and the tag is still the one it read: a Recheck or Pick a folder adds the torrent back (a new handle) under that lock, so a stale verdict can't undo their answer.

The debrid store's lock and the engine's `inner` lock are never held while the engine or librqbit is called: `refuse_folder_change_if_debrid_owns` asks the debrid store before the engine takes any lock, and `hand_to_torrent` adds the torrent with the job store's lock released.

## What the model leaves out

- **More than one torrent.** Each torrent's folder is checked on its own; two torrents share nothing here but the dialog, which shows one at a time.
- **Which files.** "Missing" means at least one included file with verified bytes is gone. Use same folder downloads again only those files; the others keep their pieces. The model folds that into one disk value.
- **Moving files on Pick a folder.** The torrent switches to the chosen folder and rechecks what is there; files still in the old folder stay where they are, not moved or deleted. Pick a folder never asks a second question. Moving is rarely possible (deleted files are gone; an earlier install's files can't be read) and would need twice the space across volumes. Instead the torrent page shows one line, "The old files are still in <old folder>.", with an Open folder button, so you can tidy up yourself.
- **An earlier install's files appearing later.** After a reinstall the app's own records are gone, so a torrent can't meet its own files as foreign except at add. The model allows foreign files in the default folder and in the folder you pick, before the torrent is added.
- **Files deleted while the picker is open.** The next scan finds them, which leads back to Needs your choice.
- **Storage full, the storage being unplugged, and moving storage.** Covered by `storage_unavailable` and [`specs/torrents/`](../torrents/).
- **Remove torrent.** It works as before from any state; a held torrent's saved `.torrent` is removed with it.

## Sources

- Access restrictions for `ACTION_OPEN_DOCUMENT_TREE` on Android 11+: https://developer.android.com/training/data-storage/shared/documents-files
- Files another app created in `Download` need the Storage Access Framework; files of an uninstalled earlier version are not owned by the new install: https://developer.android.com/training/data-storage/shared/media
- `FileSystemProvider.openDocument` (write modes open a real file in the provider's process): https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/core/java/com/android/internal/content/FileSystemProvider.java
- MediaProvider FUSE checks and `createRequest` media-only: https://android.googlesource.com/platform/packages/providers/MediaProvider/+/refs/heads/main/src/com/android/providers/media/MediaProvider.java
- DocumentsUI `EXTRA_INITIAL_URI` handling: https://android.googlesource.com/platform/packages/apps/DocumentsUI/+/refs/heads/main/src/com/android/documentsui/picker/ActionHandler.java

## On a phone

1. Install a build, add a multi-file torrent, let it reach 20%. Uninstall, install a build signed with another key, add the same torrent from Add torrent. The dialog says the files are from an earlier install, with one line of why, and offers Pick a folder and Cancel only. No `<name> (1)` folder appears.
2. Same as 1, Pick a folder: the picker opens inside `Download/Maglev`. Choose the torrent's own folder (or the folder that holds it, which leads to the same `<name>` folder): refused with "That folder holds the old files. Pick a different folder.", and the dialog comes back. Choose another folder: the torrent is added there and downloads; the page says "The old files are still in …" and Open folder opens it.
3. Same as 1, but back out of the picker: the dialog comes back. Cancel: the row says Needs your choice and the torrent stays stopped; nothing in the folder changed. Tap the row's Choose folder button: the page opens with the dialog.
4. Same as 1, but add the torrent from a watch or a feed while Maglev is on screen, or send it to a debrid service and tap Download directly: no dialog; the row says Needs your choice.
5. Download a torrent part way, close Maglev (swipe it away and stop the service), delete the folder in a file manager, open Maglev. The torrent shows Needs your choice, and the folder was not made again. Use same folder: the deleted files download again from zero in the same folder.
6. With Maglev open in split screen beside a file manager, delete one of a torrent's files. Within 45 seconds the row says Needs your choice, without a dialog. The dialog's Use same folder downloads only that file again; the other files keep their progress.
7. Pick a folder for a torrent whose files were deleted, and choose a folder that holds a copy of them: the torrent rechecks there and continues.
