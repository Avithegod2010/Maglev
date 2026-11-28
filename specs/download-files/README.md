# Download files: a finished file deleted outside Maglev

A finished link download (a plain file, an HLS or DASH stream, or a video from a video site) is a row that says Done, with Open and Share. You can delete that file with a file manager at any time, and you can bring it back from the trash. Up to 1.1.1, Maglev only checked torrents: a link download whose file was gone still said Done and offered Open, which could only fail.

Now Maglev looks at the file at its check points. A check that finds it gone turns the row into "File deleted outside Maglev" with **Download again** and **Remove from list**, and hides Open, Share and Find subtitles. A check that finds it back makes the row Done again, with no download. A check that can't look (storage unmounted, SD card out, the folder's permission revoked) changes nothing. The model checks those rules, and that Download again starts from 0 under the same name.

Check it:

```bash
node scripts/check-models.js specs/download-files
```

## States

The chart shows the design that shipped (`DownloadFiles.cfg`).

```mermaid
stateDiagram-v2
  state "Downloading" as Downloading
  state "Done (Open, Share)" as Done
  state "File deleted outside Maglev (Download again, Remove from list)" as Missing
  state "Gone from the list" as Removed

  [*] --> Downloading: you add a link
  Downloading --> Done: the file is written
  Done --> Done: a check finds the file, or can't look
  Done --> Missing: a check finds the file gone
  Missing --> Done: a check finds the file back (restored from the trash)
  Missing --> Missing: a check can't look
  Missing --> Downloading: you tap Download again, and the file is still gone (from 0, same name)
  Done --> Removed: Remove (keep or delete the file)
  Missing --> Removed: you tap Remove from list
  Removed --> [*]
```

A check is the app coming to the front, every 30th pass of the poll loop while the app is on screen, opening the download's page, or the look Download again takes before it starts. Between the deletion and the next check the row still says Done; that window is allowed.

## Rules

Each rule is an invariant (true in every state TLC reaches) or an action property (true for every step) in `DownloadFiles.tla`.

| Rule | In plain words |
|---|---|
| `NoOpenWhenMissing` | Open, Share and Play are never offered while Maglev knows the file is missing. |
| `DoneOnlyIfThere` | A row never says Done after a check found its file absent. Before the next check it may. |
| `BackClears` | After a check that finds the file back, the row is no longer "File deleted outside Maglev". No download runs for that. |
| `FromZero` | Download again never reuses bytes from the earlier run. It starts from 0. |
| `SameName` | Download again keeps the file's name. A free name ("a (1).mp4") only when the old file came back while it ran. |
| `ChecksOnlyLook` | A check never deletes, moves or writes a file. |
| `UnknownChangesNothing` | A check that can't look changes nothing: "can't check" is never "missing", and never "back". |
| `MissingOnlyAfterAbsent` | "File deleted outside Maglev" appears only after a check that found the file absent. |
| `RemoveKeepsFile` | Remove from list never touches the file. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Today.cfg` | Maglev 1.1.1. The checks look at torrents only. | `DoneOnlyIfThere` breaks in 3 steps: the file is written, you delete it, a check runs and the row still says Done with Open. |
| `OpenStays.cfg` | The row learns the file is missing but keeps Open and Share, as the torrent page did in 1.1.1. | `NoOpenWhenMissing` breaks in 3 steps. |
| `UnknownIsMissing.cfg` | A check that can't look counts the file as missing. | `UnknownChangesNothing` breaks in 3 steps: the SD card comes out and the row says the file was deleted. |
| `ResumesOld.cfg` | Download again works like Retry and keeps the bytes the record held. | `FromZero` breaks in 4 steps. |
| `NoLookOnTap.cfg` | Download again trusts the row and starts at once. | `SameName` breaks in 6 steps: the file comes back from the trash, you tap Download again before the next check, and the new file is "a (1).mp4". |
| `DownloadFiles.cfg` | Checks set and clear the state, a check that can't look changes nothing, Download again looks first, then starts from 0 under the same name. | All rules hold in all 116 reachable states. |

## Actions and the code they stand for

Kotlin files are under `modules/maglev-engine/android/src/main/java/com/maglev/engine/`.

| Action | Code |
|---|---|
| `Finish` | Rust `http_dl/driver.rs`: `Effect::RenamePart` (`finish_files`, which picks a free name only when the name is taken), then for a custom folder in staging mode Kotlin's `EngineHost.copyStagedDownloads` copies it into the chosen folder and remembers the document it created (`StorageManager.markCopiedUri`). |
| `DeletedOutside`, `ComesBack`, `StorageChanges` | No code. A file manager, the trash, an SD card, a revoked folder permission. |
| `Check` | `EngineHost.checkDownloadFiles` runs `storage/DownloadFileCheck.look` for every finished download and keeps `missingDownloads`; `EngineHost.withFileMissing` puts `file_missing` on those rows in `onTelemetry` and `listTorrents`. It runs from `EngineHost.scanFileHealth` (the app coming to the front through `onForegroundHealth`, and the download page calling `maglevEngine.scanFileHealth()` when it opens) and on every 30th poll while the app is on screen (`pollLocked`). `look` answers present, absent or unknown: the file at `folder/name`, else the document in `StorageManager.copiedUri`, after making sure the folder (or the chosen tree) can be read at all. |
| `DownloadAgain` | The row's Download again (`utils/downloadCopy.ts` `downloadActions`, kind `downloadAgain`) calls `retryDownload`. `EngineHost.retryDownload` sees a finished download and runs `downloadAgain`: `look` once more (present clears the state and answers `INVALID_STATE`, unknown answers `STORAGE_UNAVAILABLE`), then `StorageManager.clearCopied`, then `nativeRetryDownload`. Rust `DownloadManager::redownload` refuses when the file is at its path, drops the part file, sidecar and stream parts, zeroes `held`, size, validator and timing, keeps the name, and sends `Event::UserRedownload` (`machine.rs`: `Finished` → `Resolving` with a probe). |
| `Remove` | Remove from list calls `removeDownload(id, false)`, the same Undo path as any Remove that keeps the file. |
| `Gone` | No code. The row is gone. |

## What the model leaves out

- **Video-site downloads.** Download again fetches the saved link again. A video site's link is signed and its audio link lives in memory only, so after a restart (or once the link expired) the download ends in "Link expired · Update", and Update reads the page again with yt-dlp (the same path a download that needs a new link takes). Before the link expires it simply downloads again.
- **Torrents.** They have their own file-health scan in Rust (`file_health.rs`, `specs/torrents`). This model covers link downloads only. A torrent that is "Files missing" now hides Open, Share and Play too, on the card, the page and the file sheet.
- **Downloads that aren't finished.** A running or paused download writes a part file; a part file deleted outside Maglev is another matter, and nothing here changes it.
- **The whole folder gone.** When the folder itself is gone (the SD card is out, or the folder was deleted), Maglev can't tell a deleted file from an unreachable one, so it changes nothing; Storage shows the folder problem.
- **Files a reinstall left behind.** After Maglev is reinstalled, Android may hide files it saved before, and they can read as missing. The same holds for torrents.
- **Persistence.** The state is kept in memory. After Android closes Maglev the row says Done until the first check, which runs when the app comes to the front.
- **Remove and delete file.** A missing file has nothing to delete, so its Remove sheet offers only Remove from list.

## On a phone

1. Download `https://proof.ovh.net/files/10Mb.dat` to the default folder. When it says Done, delete `Download/Maglev/10Mb.dat` with a file manager. Come back to Maglev: within a second or two the row says "File deleted outside Maglev", with Download again on the card. The download page shows Download again and Remove from list, and no Open or Share.
2. Tap Download again. The row downloads from 0% and ends as Done with the name `10Mb.dat`, not `10Mb (1).dat`.
3. Delete it again, then restore it from the file manager's trash (or copy a file with that name back). Come back to Maglev: the row says Done again, and nothing downloads.
4. Set a custom download folder on an SD card or in a folder that uses copy-on-complete. Download a file, delete its copy in the chosen folder, come back: "File deleted outside Maglev". Then take the SD card out (or revoke the folder in Android's settings) with a Done download whose file is there: the row stays Done.
5. Download a video from a video site, delete it, tap Download again. It downloads again, or after a restart says "Link expired · Update"; Update reads the page and downloads it.
6. Torrent: delete the folder of a finished torrent, come back. The row says Files missing; the torrent page shows the banner with its choices and no Open, Share or Play, and a file's sheet has no Open or Share.
