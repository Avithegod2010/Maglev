# Continue a download from files already in the folder

Issue: #525. Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged. The screens wait for the owner's approval of the mockups before any UI is built.

Mockups: [continue-existing-files.html](continue-existing-files.html) (open it in a browser; Dark and Light buttons at the top). Screen 3 comes in two variants, A (file list) and B (season grid, shown for a season and for 3 unrelated files); the owner picks one. The owner's decisions are under [Open questions for the owner](#open-questions-for-the-owner), each with the recommended answer, and the work units under [Work split](#work-split).

The torrent half of the check, the swap and process death are modelled in [specs/continue-existing-files/](../../specs/continue-existing-files/README.md). It builds on the Needs your choice hold modelled in [specs/torrent-folder/](../../specs/torrent-folder/README.md); read that README's last two sections first, because they explain why a folder grant alone doesn't help.

## Contents

1. [The problem](#the-problem)
2. [What Android lets Maglev do](#what-android-lets-maglev-do)
3. [The options, ranked](#the-options-ranked)
4. [Every case](#every-case)
5. [The check](#the-check)
6. [The dialog](#the-dialog)
7. [File links](#file-links)
8. [Video downloads](#video-downloads)
9. [Android closing Maglev](#android-closing-maglev)
10. [Nemesis pass](#nemesis-pass)
11. [Boundary changes and where the code goes](#boundary-changes-and-where-the-code-goes)
12. [Acceptance rules](#acceptance-rules)
13. [Phone checks](#phone-checks)
14. [Open questions for the owner](#open-questions-for-the-owner)
15. [Work split](#work-split)

## The problem

You download 5 of a season's 12 episodes with another app into `Download/Maglev/<Season>`, then add the season's torrent in Maglev. The add stops at "Needs your choice" with "Files from an earlier install are in this folder", and the only ways out are Pick a folder or Cancel. The 5 episodes are never used.

Maglev already continues from files it wrote itself: librqbit is given `overwrite: true` and its check keeps every piece that hashes right. The gap is files Maglev doesn't own. On Android 11 and later a file another app wrote, or Maglev's own earlier install wrote, belongs to another app, and Maglev can't open it by path, not even to read it.

What the owner asked for:

- Check what's there against the torrent, piece by piece. For file links, use the size and whatever the server can confirm.
- One dialog: **Continue from here** or **Use a new folder**, saying how much is there ("3 of 12 files already here (4.2 GB)").
- Never delete or overwrite a file that doesn't match without asking.
- If Maglev can't use the files, say why and offer a new folder.
- If Android closes Maglev during the check, the check starts again and nothing is lost.
- The same idea for file links and for video downloads.

## What Android lets Maglev do

Maglev declares no storage permission on Android 10 and later (`WRITE_EXTERNAL_STORAGE` only up to API 28; no `READ_EXTERNAL_STORAGE`, `READ_MEDIA_*` or `MANAGE_EXTERNAL_STORAGE`: `app.json`, `modules/maglev-engine/android/src/main/AndroidManifest.xml`). The engine opens files by path (librqbit `FilesystemStorage`, `std::fs`).

| Where the files are | How Maglev reaches it | Maglev's own files | Another app's files |
|---|---|---|---|
| Default `Download/Maglev` (public, `StorageManager.resolveDefaultDownloadDir`, a direct path) | Path, through Android's FUSE layer | Read and write | **Seen** (`stat` works; that is how `foreign_file_in` finds them) but **not opened**: read and write both fail with `EACCES`. Media types could be read with `READ_MEDIA_VIDEO`/`AUDIO`, which Maglev doesn't ask for; other types (`.srt`, `.nfo`, `.zip`) never. |
| A folder you picked in Settings, "direct" mode (path writable) | Path, plus a saved tree grant | Read and write | Path: same as above. Through the tree grant (`ContentResolver`, `DocumentsContract`): **read, write and delete**, because the document provider opens the file in its own process. |
| A folder you picked, "staging" mode | Engine writes to app-private `Staging`, then copies into the tree | — | Through the tree grant only. |
| App-private dirs (`Android/data/com.maglev/...`, staging, the fallback folder) | Path | Read and write | Can't exist: no other app can write there on Android 11+, and uninstall or Clear data empties them. |

Sources:

- Without permissions an app reads and writes only its own files in shared storage; reading other apps' media needs `READ_EXTERNAL_STORAGE` (now `READ_MEDIA_*`); writing them needs the user's consent: https://source.android.com/docs/core/storage/scoped
- A file put in `Download` by something else fails with `EACCES` for read and write, even for the same app after a reinstall: https://stackoverflow.com/questions/79066910 (CommonsWare's answer), and the media page: "If the user uninstalls and reinstalls your app ... the system considers the file to be attributed to the previously installed version": https://developer.android.com/training/data-storage/shared/media
- `ACTION_OPEN_DOCUMENT_TREE` can't pick the `Download` root but can pick a folder inside it, and then grants "any file in the selected directory and any of its sub-directories": https://developer.android.com/training/data-storage/shared/documents-files
- A tree grant does not make the path writable: FUSE checks ownership and MediaStore grants only. Found on a phone in the torrent-folder work: [specs/torrent-folder/README.md](../../specs/torrent-folder/README.md#why-there-is-no-use-same-folder-for-an-earlier-installs-files).
- `FileSystemProvider.openDocument` and `deleteDocument` run in the provider's process: https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/core/java/com/android/internal/content/FileSystemProvider.java
- `MediaStore.createWriteRequest` takes only media items, not Downloads items, so it can't cover a season with subtitles or an `.iso`: same README.

And librqbit 9.1.0 as vendored (`native/maglev-core/vendor/librqbit/src/storage/filesystem/`):

- `FilesystemStorage::init` opens every included file `read(true).write(true)` (`fs.rs`), and `OpenedFile::reopen` does the same for lazy files (`opened_file.rs`, hunk 25). There is no read-only open.
- `ensure_file_length` calls `set_len` when the length differs (hunk 26 skips only equal lengths). On a file that is **longer** than the torrent's file, that cuts its end off before any check.
- The initial check only reads. Writes start when pieces arrive.

## The options, ranked

| # | Option | Works for | Cost | Verdict |
|---|---|---|---|---|
| 1 | **Allow the folder, then take the files over.** Android's picker opens at the torrent's folder (`EXTRA_INITIAL_URI`); you tap Use this folder. For each of the other app's files, Kotlin opens it read-only through the provider and hands the descriptor to Rust, which hashes the torrent's pieces **while copying** the bytes into a temporary file Maglev owns. A file with at least one matching piece is swapped in: the original is deleted through the provider (after checking it didn't change), and the copy is renamed to the real name. From then on it is an ordinary Maglev file, and librqbit's own check and download continue as today. | Complete and partial files, media and non-media, default folder and picked folders | One extra system screen the first time. Reading and writing each file once. Free space for the largest file being taken over. No librqbit patch, no new permission. | **Recommended.** |
| 2 | Allow the folder, then hand librqbit descriptors from the provider instead of paths (`openFileDescriptor(uri, "rw")`, never `"rwt"`/`"w"`), reopened on every start. | Same | No copy and no extra space. But a librqbit storage patch (descriptor-backed `OpenedFile`, a Kotlin opener called from Rust on every open), and the files stay another app's forever: delete, move, rename, the file-health scan and seeding all need the provider path too, and a revoked grant breaks a seeding torrent. | Second. Worth it only if the copy time or space is judged too high. |
| 3 | Keep complete files in place read-only (patch `reopen` to fall back to read-only, skip writes to complete files). | Nothing, today: Maglev can't even read them by path. With a new `READ_MEDIA_VIDEO`/`AUDIO` permission, video and audio files only. | A new runtime permission prompt, a librqbit patch (read-only opens, skipped writes, pieces that straddle two files), and subtitles or archives still fail. Partial files never work. | Rejected. |
| 4 | Copy the matching data into a new Maglev folder, leave the originals. | Nothing without read access; with a grant it is option 1 without the delete, which leaves two copies of a season on the phone. | Twice the space for good. | Rejected as the default; it is what "New folder" plus a manual delete gives anyway. |
| 5 | `MANAGE_EXTERNAL_STORAGE` (All files access). | Everything | A broad permission the app has never had, for one feature. | Rejected. |

Option 1 keeps the engine as it is: after the swap the folder holds only Maglev's files, which is the case Maglev already handles. The new code is the read-through-provider copy with hashing, a small journal, and the dialog.

## Every case

"Own" is a file Maglev wrote in this install. "Other app's" includes an earlier install of Maglev. "Matches" means every piece the file can be checked on is right; "partial", some are; "doesn't match", none are.

| | Own, complete or partial, matches | Own, doesn't match | Other app's, complete or partial, matches | Other app's, doesn't match |
|---|---|---|---|---|
| **Torrent** | Today: silently reused. New: the same, plus the card line "5 ready · 7 to go". No sheet. | **Ask** after the check (Skip them / Replace / New folder). Today librqbit writes over it: rejected design `SilentOverwrite`. | The dialog before anything is read; Continue opens the picker, then the check takes them over. | Left as it is. After the check, the same ask as "own, doesn't match". |
| **File link** | Final file, same size: the sheet "Already downloaded" (Keep file / Download again), after comparing a few slices of the file with the link. A `.part` with Maglev's resume record: continues with `Range` + `If-Range` when the validator still matches, otherwise the slice check, otherwise the dialog's Download again. | New name `report (2).pdf`, as today (`unique_name`), with a notice saying why. | Same name and size: the dialog; Keep adds nothing. A shorter file: Continue only with a grant and a range server, by taking it over and comparing slices. | New name, as today. |
| **Video site** | Final file: compared by duration and picture height with what the site says (Kotlin reads its own file). Parts (`.video.part`, `.audio.part`) with a resume record that names the same video and quality: continue. | New name. | Final file: name and size only, "Maglev can't check what's in it": Keep / Download again. Never trusted silently. | New name. |
| **Stream (HLS, DASH)** | Parts with a resume record: continue from the last whole segment once one segment fetched again equals the bytes on disk. Live streams never continue. | New name. | Same as a video site's final file. Another app's half-done stream is never continued. | New name. |
| **Joined video** | Video part done and audio not: continue the audio; join when both are in. A `.mux.tmp` left by a join cut short is Maglev's and is deleted; the join runs again from the parts. | — | — | — |

## The check

For a torrent, the check is librqbit's own initial check for Maglev's files, and the take-over copy for other apps' files. Both hash the torrent's pieces with its piece hashes.

**Pieces across files.** A piece can start in one file and end in the next. The take-over reads the torrent's present files in their order inside the torrent, so a piece that spans two present files is checked whole. A piece that touches a missing file can't be checked until that file arrives. A file that has no piece it can check on its own (a small `.srt` or `.nfo` between two missing episodes) is "can't check yet": it is **not** taken over and is counted with the files that don't match, so it is never written over without your answer.

**Lengths.** Before librqbit opens anything, every existing file is looked at with `stat`. A file **longer** than the torrent's file is counted as "doesn't match" and kept out of librqbit until you answer, because librqbit's `ensure_file_length` would cut it. A shorter one is fine: growing a file loses nothing.

**Progress.** Shown, not told (mockup screens 3, 3A, 3B):

- Card: "Checking · 62%" on the left, "2.6 of 4.2 GB" on the right, and a Cancel button (✕) in the card's action slot.
- Page, variant A: one bar "2.6 GB of 4.2 GB checked", then one row per file with a Pixelarticons state: ✓ ready, ✕ different, hourglass with its own small bar while it's checked, dash while it waits, ↓ for files not here (folded into one row, "S01E06 – E12 · 7 files"). **Cancel** at the bottom.
- Page, variant B (season grid): one compact line "2 ready · 1 different · 9 to download", then one labelled tile per file with the same icons (the hourglass tile fills as it is checked), then the bar and **Cancel**. A tile's label is the part of the name that differs from the other files (common prefix and suffix stripped, so a season reads E01 … E12); when nothing is shared, the name without its extension, cut with "…" past 12 characters. No tap is needed to know which file is which.

Cancel drops the copy in flight (its temporary file is deleted; the original is untouched) and puts the torrent back in Needs your choice. A swap already past its delete finishes first; that is one rename, so Cancel waits a moment at most. Files already taken over stay Maglev's, holding the same bytes as before.

**Space.** Taking a file over needs free space for that file, once. Before each copy the free space is checked; a file that doesn't fit stops the check with the "can't use them" dialog ("3.1 GB more is needed"). Nothing already taken over is undone.

**What counts as changed.** The size and the modified time (nanoseconds) at the start of a file's copy are saved in the journal. Before the original is deleted they are read again; if either differs, the copy is dropped and the file is read again. The first and last MiB are also re-read through the descriptor and compared with the copy, which covers a file rewritten in place within the same second.

## The dialog

One idea per sheet: a title of 3 to 6 words, at most one short line (numbers and an icon), short buttons that say what happens, and anything more behind a **Details** row that is closed by default. No "provider", "hash", "piece" or "SAF" on screen.

It opens only for something you did (Add torrent, a shared magnet, Resume, the row's Choose button). A watch, a feed, a debrid hand-over or Maglev starting never opens it; those torrents wait as "Needs your choice" with a **Choose** button, as today.

| Sheet (mockup) | Title | Line | Details (closed) | Buttons, primary first |
|---|---|---|---|---|
| Torrent, files there (1) | "5 files already here" | folder icon, "4.2 GB of 21.4 GB" | "Another app saved them. Android will ask you to open this folder for Maglev. Files that differ are never changed without asking." (first two sentences only when they're another app's) | **Continue** · New folder · Not now |
| Some files differ (4) | "2 files are different" | the file names, each with ✕ | — | **Skip them** · Replace (danger) · New folder |
| Can't use them (5) | "Can't use these files" | one reason: "Not enough space · 3.1 GB more", "No access to this folder", "Storage was removed" | — | **New folder** · Not now |

Counts in sheet 1 come from names and sizes; nothing is read before Continue. With only Maglev's own files there and all matching, there is no sheet; with some differing, sheet 4 is the only question. A small file that can't be checked on its own counts as different.

Continue opens Android's folder picker at the torrent's folder (screen 2). If Maglev already has access to a folder that covers it (a folder picked in Settings, or an earlier Continue), the picker is skipped. A picked folder that doesn't contain the torrent's folder is refused with the notice "Pick The.Show.S01." and the picker opens again.

Skip them marks those files Skip; the rest downloads. Replace deletes them and downloads them fresh. **New folder** is today's Pick a folder: the picker opens inside `Download/Maglev`, and the folder holding the other app's files is refused as before.

After Continue, the card's phrase reads "5 ready · 7 to go" for the first minute of downloading (screen 8), then "Downloading" as usual.

## File links

Today a new link whose file name is taken gets `name (2).ext` (`content_disposition.rs` `unique_name`), and a `.part` left without a record is ignored. New, at the first probe (`do_probe`), before a name is picked:

1. **Maglev's resume record** (`<name>.part` + `<name>.maglev-dl.json`) for the same link (`safe_url` equal): continue. The record's validator goes in `If-Range`; a server that ignores it (answers 200) starts over, as today ("This server can't resume. Starting over."). A record with no validator uses the existing equal-slices check (`overlap_matches`) before trusting the bytes.
2. **A finished file with the same name** whose size equals `Content-Length`: compare 3 slices of 64 KiB (start, middle, end) with the link when the server answers ranges.

   Sheet 6A: title "Already downloaded", line ✓ "report.pdf · 12.4 MB", Details "Same size as the link, and 3 samples of it match. Download again saves report (2).pdf." Buttons **Keep file** · Download again. Without range support the ✓ becomes an info icon and Details says "Maglev couldn't check it."

   Keep adds a Done card ("Done · kept") when the file is Maglev's own; another app's file can't be opened by Maglev, so Keep then adds nothing and shows the notice "Kept the file already there." Download again saves `report (2).pdf`.
3. **A shorter file with the same name** (another downloader that writes in place): with a range server and a validator from this probe, sheet 6B offers it (title "Part already here", a bar "48 of 120 MB", buttons **Continue** · Start over); Continue takes the file over (the grant, as for torrents), compares the last 64 KiB before its end with the link, and resumes with `Range` + `If-Range`. Anything else: a new name, no dialog.
4. Other apps' partial formats (`.crdownload`, `.tmp`, named temp files) are never adopted: there's no record of what they hold.

## Video downloads

A video download is a video-site read (yt-dlp) that ends in one file, two parts joined by Media3 (`StreamKind::Parts`: `<name>.video.part`, `<name>.audio.part`, joined to `<name>.mux.tmp` then renamed), or an HLS/DASH stream fetched segment by segment (`TrackSide { done, bytes, total }` in the resume record).

What's missing today is a way to recognise the same video once Maglev's record is gone (removed from the list with files kept, Clear data, a reinstall). The media links are signed and change on every read, so the record's `safe_url` can't recognise it. New:

- The resume record gains `origin`: the site and video id from the read (yt-dlp's `extractor_key` and `id`, e.g. `youtube:aqz-KE-bpKQ`) and the format key (height, frame rate, sound format). A new add of the same video and quality finds the record by name, checks `origin`, and continues: plain parts by `Range` (with the slice check, since the new signed link has a new validator), stream tracks from `done`.
- `TrackSide` gains `last_len`, the byte length of the last whole segment. Before a stream track continues, segment `done - 1` is fetched again and compared with the last `last_len` bytes of the part. Different (another rendition with the same count): that track starts over. A live stream (no end list) never continues.
- A finished file of Maglev's with the same name: Kotlin reads its duration and picture height (`MediaMetadataRetriever`). Within 1 second of the site's duration and the same height: the dialog says so. Otherwise it is a different video and gets a new name.
- Another app's finished file: only its name and size are known. Never trusted silently.

The flows and their sheets:

| Case | Title | Line | Buttons, primary first |
|---|---|---|---|
| Own finished file, same length and quality | "Already downloaded" | ✓ "1080p · 9:56" | **Keep file** · Download again |
| Another app's file, same name (7B) | "Same name already here" | info icon, "Big Buck Bunny.mp4 · 412 MB"; Details: "Another app saved it, so Maglev can't check it. Download again saves Big Buck Bunny (2).mp4." | **Download again** · Keep file |
| Own parts, picture done, sound part way (7A) | "Part already here" | two rows: Picture ✓, Sound with a bar and "40%" | **Continue** · Start over |
| Own stream track part way | "Part already here" | one bar, "212 of 530 parts" | **Continue** · Start over |
| Parts of a different quality | no sheet: new name; the old parts stay | | |
| A playlist | no sheet per video: finished ones are skipped and counted on the playlist card ("3 already here"); parts continue | | |

The Quick card's one-tap Download and Download right away (share) never wait on a dialog: they add the video, and the Transfers row says "Already here · choose", which opens the same sheet.

## Android closing Maglev

| When | What is on disk | On start |
|---|---|---|
| Dialog or picker open | Nothing changed | Needs your choice, as before. |
| Hashing Maglev's own files | Nothing changed | librqbit's check runs again (the torrent is still added paused and held from the planner). |
| Copying another app's file | Maglev's temp file cut short; journal `copying` | Temp deleted, original untouched, that file is read again. |
| Copy done, original not yet deleted | Complete temp; journal `copied` with size and date | The swap carries on: look at the original again, delete it, rename. |
| Original deleted, not yet renamed | Complete temp, no original; journal `gone` | Rename the temp first, before the start-up sweep of temporary files and before librqbit restores anything. |
| Ask after the check open | Files taken over are Maglev's | The check runs again (fast: they're Maglev's files now), then the ask. |

The journal is one small JSON file per torrent under `<sessionDir>/takeover/<hash>.json`, written atomically (`write_atomic`) before each step. The model's rejected `NoJournal.cfg` shows what happens without it: the start-up sweep deletes the only copy.

## Nemesis pass

The ten hardest ways this breaks, and what the design does about each (already folded in above):

1. **librqbit cuts a longer file.** `ensure_file_length` → `set_len` on a file of Maglev's that is longer than the torrent's file loses its end before anything is checked. Fix: the `stat` pass before the add counts it as "doesn't match" and leaves it out of librqbit until you answer.
2. **The other app is still writing.** Its file changes during the copy (or in the same second). Fix: size and nanosecond date before the delete, plus re-reading the first and last MiB through the descriptor; changed means the copy is dropped and read again. Model: `NoRestat.cfg` breaks `NoBytesLost` in 6 steps.
3. **Killed between delete and rename.** Fix: journal `gone`; rename first on start. Model: `NoJournal.cfg` breaks `NoBytesLost` in 7 steps. The existing SAF temp sweep (`SafStorageManager.sweepRecordedTemps`) must skip take-over temps; they are named `.<name>.maglev-take` and listed in the journal.
4. **The file reappears before the rename** (the other app makes it again). `rename(2)` would replace it. Fix: rename only when the target is absent (`renameat2` with `RENAME_NOREPLACE`, or link + unlink where FUSE lacks it); otherwise the copy keeps its temp name and the file is counted as "doesn't match".
5. **A small file with no piece of its own** (`.srt`, `.nfo`) would be taken over unchecked, and librqbit would later rewrite it when its shared piece fails. Fix: hashing across files in torrent order; a file with nothing checkable stays put and goes into the ask.
6. **Wrong folder granted.** You tap Use this folder one level up or somewhere else. Fix: the tree's path must contain the torrent's folder (`treeToPosixPath` prefix); otherwise refused with the folder's name and the picker opens again. A grant of a parent folder is accepted and covers it.
7. **Not enough space to copy.** Fix: a free-space check per file, and the "can't use them" dialog naming how much more is needed. Files already taken over stay taken over.
8. **Continue without access.** A design that writes by path after the grant (`PathAfterGrant.cfg`) starts downloading with another app's files in place and fails on a permission error. Fix: downloading starts only after every file there is Maglev's or answered (`OnlyCheckedFiles`).
9. **A video with the same title is another video**, or a stream's playlist changed under the same name. Fix: `origin` must match before parts are reused; a finished file of Maglev's is compared by duration and height; another app's file is never trusted, only kept or skipped by you; a stream continues only when one segment fetched again equals the bytes on disk.
10. **Two transfers on one folder.** A second torrent (or the same one added twice, or a file link) could write the paths being checked. Fix: the check registers its paths in the engine's folder registry under the meta lock; an add whose paths overlap is refused with "Another transfer is using these files." The duplicate-hash refusal stays as it is.

Also checked and judged fine: the persisted-grant limit (512 per app on Android 11+; one grant per folder, and a grant of `Download/Maglev` covers all); seeding after the swap (Maglev's files by path, like any other); the media scanner (it indexes the renamed file under Maglev; the other app loses ownership of a file it no longer has).

## Boundary changes and where the code goes

| Piece | Where |
|---|---|
| `stat` pass: counts, sizes, owner, longer-than-torrent | `native/maglev-core/src/types.rs` next to `foreign_file_in`; result carried on the held record (`PendingAdd`) and in `AddResult` as `existing: { files, of, bytes, foreign, longer }`. |
| Own-files gate after librqbit's check | `engine.rs` `add_resolved`: the torrent is already added paused; the planner must not start it until the per-file result (from the chunk tracker) is known. New health tag `files_mismatch` beside `files_foreign`. |
| Take-over copy with hashing | New `native/maglev-core/src/takeover.rs`: takes a read descriptor (from JNI, `File::from_raw_fd` on a `dup`), the torrent's piece hashes and file layout, writes `.<name>.maglev-take` by path, saves the journal, reports progress. |
| Provider side | Kotlin `storage/Takeover.kt`: open read-only (`openFileDescriptor(uri, "r")`, `detachFd`), restat, `DocumentsContract.deleteDocument`, then call Rust to rename. Reuses `SafStorageManager.documentUriForPath`, `takePersistablePermission`, `pickFolder` with `EXTRA_INITIAL_URI`. |
| Answers | `resolve_files` / `resolve_held` gain `continue`, `skip_mismatch`, `replace_mismatch`. |
| File links | `http_dl/driver.rs` `do_probe` (before `unique_name`), `sidecar.rs` (`origin`, `last_len`), `stream/plan.rs` `resume_point`. |
| Video | `videosites/VideoJobs.kt` passes `origin`; `MuxJobs.kt` unchanged; `MediaMetadataRetriever` check in a new small helper. |
| UI | One sheet `components/detail/ExistingFilesSheet.tsx`; copy in `constants/copy.ts`; the card phrase in `components/transfers/model.ts`. |

## Acceptance rules

1. No file that doesn't match, or can't be checked, is written, cut or deleted without Replace.
2. Another app's file is deleted only after a complete copy of the same bytes exists and the file is unchanged since the copy started.
3. Android closing Maglev at any step loses no bytes, and the check runs again on start.
4. Downloading starts only when every file in the folder is Maglev's own or answered.
5. A background add never opens the dialog.
6. A video file from another app is never reused silently.
7. `node scripts/check-models.js specs/continue-existing-files` gives the expected result for every `.cfg`.

## Phone checks

1. With another downloader, save 2 of a 4-file torrent into `Download/Maglev/<name>`. Add the torrent: the sheet says "2 files already here". Continue, allow the folder: the card says "Checking", then downloads only the 2 missing files. The 2 files are now Maglev's (delete from Maglev works).
2. Same, but edit one byte in the middle of one file first: the sheet says "1 file is different". Skip them: that file stays as it was, byte for byte.
3. Same as 1, swipe Maglev away during the copy of a large file: on start the check resumes, nothing is missing, no `.maglev-take` file is left behind.
4. Fill the storage so the largest file doesn't fit twice: "Can't use these files", "Not enough space · … more".
5. Download a file link, remove it from the list (keep the file), add the same link: "Already downloaded".
6. Download half a video, remove it from the list keeping files, add the same video at the same quality: "Part already here", Continue finishes it with the same picture and sound.

## Open questions for the owner

Each has the recommended answer. Building can start on the recommended answers; a different answer changes only the unit named.

| # | Question | Recommended | Changes |
|---|---|---|---|
| 1 | Copy other apps' files once (option 1), or hand librqbit file handles and never copy (option 2)? | Copy. The files become Maglev's for good, and the engine stays as it is. | W3 |
| 2 | When Maglev's own files all match, continue with no sheet? | Yes: the card says "5 ready · 7 to go". | W2, W4 |
| 3 | Accept a second sheet ("2 files are different") shown only when something differs? | Yes. Folding it into the first sheet would ask before anything is known. | W4 |
| 4 | Which folder to allow in the picker: the torrent's own each time, or `Download/Maglev` once? | `Download/Maglev` once: later cases need no picker. | W3 |
| 5 | Keep file for another app's file adds no card to Transfers (Maglev can't open it). OK? | Yes, with the notice "Kept the file already there." | W5, W6 |
| 6 | Playlists: skip videos already downloaded without asking? | Yes, counted on the playlist card. | W6 |
| 7 | Checking screen: variant A (file list) or B (season grid)? | B for many files of one kind (a season fits on one screen); A when names share nothing. Recommended: B, falling back to A's list past 24 files or when no labels can be made shorter than the names. | W4 |

## Work split

| Unit | What | Effort |
|---|---|---|
| W1 | `stat` pass, counts in the hold and the add result, longer-file guard | 0.5 day |
| W2 | Own-files gate after librqbit's check, `files_mismatch`, answers Skip / Replace | 1.5 days |
| W3 | Take-over: Rust copy with hashing across files, journal, start-up recovery; Kotlin provider side, grant check, restat, delete; progress and Cancel | 3 days |
| W4 | The sheets (1, 4, 5, 6, 7 in the mockup), the checking page (variant A or B), the card phrases, copy strings; no new setting | 2 days |
| W5 | File links: record adoption, same-name finished file with slice check, shorter file take-over | 2 days |
| W6 | Video: `origin` and `last_len` in the record, part and track adoption, own finished file by duration and height, other app's file Keep / Download again, playlist skip | 2.5 days |
| W7 | Staging-mode folders: read the tree's files into staging through the provider; copy-out skips a file already there only when its hashes match (today `copyFileIntoTree` trusts an equal size) | 1.5 days |
| W8 | Model kept in step, Rust tests extended (`types.rs`, `sidecar.rs`, `plan.rs`), phone checks | 1 day |

About 14 days in all. W1 and W2 alone fix "own files that don't match get written over" and can ship first; W3 + W4 deliver the owner's season case.
