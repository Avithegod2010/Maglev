# Joining video and audio

Most video-site downloads come as two files, one with the video and one with the sound. On combined-file sites when saving **Audio only**, Maglev downloads the single MP4 file and copies its sound track out into `.m4a` (no re-encoding). A video stream that downloads as one MPEG-TS track (what used to be saved as `.ts`) is rewrapped into an `.mp4` the same way. When the input(s) are in, the card says "Finishing" while Maglev writes the output into one file (no re-encoding). Then the download is done and the input part(s) are deleted. When a stream can't be rewrapped (its picture or sound can't go into an mp4, its clock jumps at an ad break, the muxer refuses), Maglev keeps its bytes as the `.ts` file and the download is done, never failed.

Writing the join straight into a shared folder such as `Download/Maglev` is slow: a 35 MB join took about 80 seconds. So Maglev now joins in its own storage and copies the finished file over. That adds a file and two steps, and Android can close Maglev between any two of them. The model checks that no order of events leaves a half-written file under the real name, deletes the parts too early, calls a download done without its file, or leaves a download failed while its `.ts` is on disk.

Check it:

```bash
node scripts/check-models.js specs/stream-join
```

## Goal

The join takes seconds, not minutes, and closing Maglev at any moment never costs you the download.

## States

The chart shows the design that ships (`StreamJoin.cfg`). "Closed" can happen from every state; Maglev starts the join again when it opens.

```mermaid
stateDiagram-v2
  state "Finishing, waiting for the join" as Waiting
  state "Joining in app storage" as JoinWork
  state "Joining in the save folder (name.mux.tmp)" as JoinDirect
  state "Copying to name.mux.tmp" as Copying
  state "Renamed to its real name" as Placed
  state "Done, parts deleted" as Done
  state "Couldn't join (Retry)" as Failed
  state "Kept as .ts" as KeptTs
  [*] --> Waiting: parts or extract source in
  Waiting --> JoinWork: Maglev claims it [room for a copy, has sound]
  Waiting --> JoinDirect: Maglev claims it [no room, has sound]
  Waiting --> Failed: no sound track (keeps part)
  Waiting --> Placed: Maglev claims it [the file is already there]
  JoinWork --> Copying: the muxer stops cleanly
  Copying --> Placed: copy synced, rename
  JoinDirect --> Placed: the muxer stops cleanly, rename
  Placed --> Done: the engine is told
  JoinWork --> Failed: an error
  JoinDirect --> Failed: an error
  Copying --> Failed: an error
  Failed --> Waiting: you tap Retry
  JoinWork --> KeptTs: a stream that can't be rewrapped (name saved, part renamed)
  JoinDirect --> KeptTs: a stream that can't be rewrapped
  Waiting --> KeptTs: a stream whose picture or sound can't go into an mp4
  JoinWork --> Waiting: Android closes Maglev
  JoinDirect --> Waiting: Android closes Maglev
  Copying --> Waiting: Android closes Maglev
```

## Rules

| Rule | In plain words |
|---|---|
| `NoHalfFileVisible` | Nothing under the real name is ever half written. A gallery, a file manager, or Maglev's own "already joined" check after a restart only ever sees a whole file. |
| `NoLostOutput` | The parts are deleted only once the joined file is in place under its real name, or, for a stream that couldn't be rewrapped, once its bytes are under the `.ts` name. |
| `DoneMeansFile` | The engine never calls the download done without its file. |
| `NoLeftoverWhenDone` | A finished download leaves no temporary file behind, in app storage or in the save folder. |
| `NoSoundNeverDone` | An audio extraction from a video without a sound track never finishes as done. |
| `NoSoundKeepsPart` | An audio extraction failure for a missing sound track keeps `<name>.part` on disk so Retry stays safe. |
| `NeverFailedWithTs` | A download never ends failed while its bytes are kept as a `.ts` file. |
| `RemuxFailsOnlyWithoutBytes` | A stream rewrap ends failed only when its downloaded file is gone altogether; otherwise it is done as an mp4 or as a `.ts`. |
| `KeptTsMeansFile` | A download kept as `.ts` has the whole `.ts` file, no mp4 beside it, and no part left. |
| `TsOnlyForRemux`, `DoneHasNoTs` | Only a stream rewrap ever makes a `.ts`, and a done mp4 has none beside it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `StreamJoin.cfg` | When the save folder is shared storage and there is room for one more copy, join in app storage, copy to `<name>.mux.tmp` in the save folder, sync, rename. Otherwise join into `<name>.mux.tmp` in the save folder and rename. A stream that can't be rewrapped: save its `.ts` name, rename the part to it, save again. | All rules hold in all 202 reachable states (joins, audio copies and stream rewraps). |
| `DirectOnly.cfg` | Maglev 1.1: always join into `<name>.mux.tmp` in the save folder and rename. | All rules hold in all 89 reachable states. It was safe, only slow, which is why it stays as the fallback when there is no room. |
| `MuxIntoFinal.cfg` | Join straight into the file under its real name. | `NoHalfFileVisible` breaks in 2 steps: Maglev claims the join, the muxer starts writing. If Android closes Maglev now, the next start sees a file under the real name and reports it as joined. |
| `DeletePartsEarly.cfg` | Join in app storage, then delete the parts to free space before the copy. | `NoLostOutput` breaks in 3 steps: Maglev claims the join, the muxer starts, the muxer stops and the parts go. If Android closes Maglev during the copy, the leftover cleanup deletes the only copy. |
| `TsNameNotKept.cfg` | A stream that can't be rewrapped renames its part to `.ts` without saving the `.ts` name first. | `NeverFailedWithTs` breaks in 9 steps: the rewrap can't be done, the part is renamed to `.ts`, and Android closes Maglev before the list is saved. The next start finds the saved wait, no part and no name to look for, and fails the download while its `.ts` sits in the folder. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `AppClaimsJoin` | `EngineHost.runPendingMuxes`: `muxTracker.claim` hands out the wait once; `StreamMuxer.sweepWork` clears leftover join files once per process, before any join starts. `MuxRunner.run` reports a non-empty file under the real name as joined. `StreamMuxer.mux(context, ...)` picks the route from `isAppStorage` and `roomForWork` (`StatFs`), and deletes this download's work file and `<name>.mux.tmp` before writing. |
| `MuxStarts`, `MuxEnds` | `StreamMuxer.writeJoin`, into the work file (`viaWork`) or into `<name>.mux.tmp` (`mux(video, audio, output)`). |
| `CopyStarts`, `CopyEnds` | `StreamMuxer.copyDurably`, then `work.delete()` in `viaWork`. |
| `RenameIntoPlace` | `tmp.renameTo(output)` in `viaWork` and in `mux(video, audio, output)`. Same folder, so one atomic rename. |
| `EngineHearsDone` | `nativeFinishMux` → `finish_mux` → `finish_files` in `native/maglev-core/src/http_dl/driver.rs`: checks the file is there, then `remove_stream_parts` deletes the parts and `<name>.mux.tmp`. |
| `JoinFails` | The `catch` blocks in `viaWork` and `mux` delete the work file and `<name>.mux.tmp`; `MuxRunner.run` reports the failure (`nativeFinishMux(id, false, ...)`). A join or audio copy becomes `MUX_FAILED`; a stream rewrap goes on to `keep_as_ts`. For a rewrap this also covers `timeJumps` in `writeJoin` and anything `Mp4Muxer` throws. |
| `NoSoundTrack` | For an audio copy, `writeExtractAudio` finding no sound. For a stream rewrap, `canRewrap` refusing the picture or sound in `writeJoin` before anything is written. |
| `PartMissing` | `MuxRunner.run`: "A downloaded part is missing", reported without starting the muxer. |
| `EngineSavesTsName` | `keep_as_ts` in `native/maglev-core/src/http_dl/driver/stream_run.rs`: picks a free `.ts` name into `ts_fallback` while the download still waits, then `save()`. A name saved by an earlier try is reused. |
| `EngineRenamesToTs`, `EngineSavesKeptTs` | `keep_as_ts`: `dispatch_if` clears the wait and steps `HashOk`; `finish_files` renames `<name>.part` to the saved `.ts` name, all under one lock. The list is saved after the lock. |
| `EngineFindsTs` | `finish_files`: no part, but the file under the saved `.ts` name is there, so the download finishes from it. |
| `EngineHasNothingToKeep` | `keep_as_ts` returns false (no part, no `.ts`) and `finish_mux` steps `MuxFailed`. |
| `YouRetry` | Retry on the card: `retryDownload`, which puts the download back into `verifying`. |
| `AndroidKillsMaglev`, `MaglevStarts` | Android does these. No Maglev code runs; they are what the code has to survive. |

## Saving sound as MP3

An MP3 conversion is the "extract audio" wait with a different writer: the downloaded file waits in Finishing, `Mp3Route.convert` writes the MP3 into app storage or into `<name>.mux.tmp` (decoding with `MediaCodec`, encoding in the Rust core), then the same copy, sync and rename puts it in place. No state or step is added, so the rules above cover it: a half-made MP3 never sits under its real name, the source stays until the engine is told, and closing Maglev mid-conversion converts again. The one new thing is cancelling: a download that is removed stops listing in the poll, and the conversion sees that between chunks and deletes its temp file.

## What the model leaves out

- Which `.ts` name is free. The engine picks one that no file has (`Film 1080p (1).ts` when `Film 1080p.ts` is taken) and the model treats the name as one file.
- How a stream comes to wait for a rewrap. The probe sets `remux_to_mp4` only for one MPEG-TS track of an HLS video stream, never for an audio save; a download saved before the field existed loads without it and finishes as `.ts` by the plain rename, outside this model.
- Several downloads joining at once. Each uses its own work file (named after the download id) and its own `<name>.mux.tmp`, so they never touch each other's files.
- Removing the download in the middle of a join. Rust deletes the parts and `<name>.mux.tmp`; the join then fails or the engine refuses the report, and `MuxRunner` deletes the file it made. Same as before this change.
- The engine refusing the report (`NOT_REPORTED`). `MuxRunner` deletes the file this run made, and the next poll joins again. The parts are still there, so no rule is at stake.
- A chosen folder without a direct path. Those downloads are saved in app storage and copied into the folder after they are done; the join itself takes the save-folder route there, because the parts are already in app storage.
- Power loss. The copy and the save-folder join are synced to disk once before the rename, so a rename never points at an empty file, but the model has no disk cache.
