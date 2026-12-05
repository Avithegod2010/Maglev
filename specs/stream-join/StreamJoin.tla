------------------------------ MODULE StreamJoin ------------------------------
(* Joining a video download's separate video and audio parts into one file.

   Most video-site downloads come as two parts. When both are in, the engine
   waits ("Finishing") until the app has joined them into one mp4 and says so.
   Then the engine marks the download done and deletes the parts.

   The join writes a file of the same size as the two parts together, sample
   by sample. Writing that straight into a shared folder such as
   Download/Maglev is slow, so the design joins into the app's own storage
   first and moves the finished file over. That adds files and steps, and
   Android can close Maglev between any two of them. The rules below must
   hold anyway: nobody sees a half-written file under the real name, the
   parts stay until the joined file is in place, and the engine never calls a
   download done without its file.

   A video stream that downloaded as one MPEG-TS track goes the same way
   ("remux"): its one file is rewrapped into an mp4. When that can't be done
   (the picture or sound can't go into an mp4, the clock jumps at an ad
   break, the muxer refuses), the engine keeps the bytes as a .ts file and the
   download is done, never failed. The engine first saves the .ts name, then
   renames the part to it, then saves again; Android can close Maglev between
   those too.

   One download is enough: the joins of two downloads use different files and
   never touch each other's. *)

CONSTANTS
  DESIGN  \* "viaWork" (the design that ships), "directOnly" (Maglev 1.1),
          \* "muxIntoFinal", "deletePartsEarly" or "tsNameNotKept" (all rejected)

VARIABLES
  app,      \* "up" or "closed"
  engine,   \* the engine's record, saved on disk: "finishing", "done" or "failed"
  parts,    \* the downloaded input(s) in the save folder: "present" or "gone"
  work,     \* the output file in the app's own storage: "none", "partial" or "complete"
  destTmp,  \* the temporary name in the save folder (<name>.mux.tmp): "none", "partial" or "complete"
  final,    \* the file under its real name in the save folder: "none", "partial" or "complete"
  job,      \* the app's join/extract job, in memory, so gone when Maglev closes:
            \* "idle", "claimed", "muxing", "copying", "placing" or "telling"
  route,    \* where this job writes, in memory: "work" (app storage) or "direct" (the save folder)
  mode,     \* "join" (video + audio parts -> mp4), "extract" (single file -> m4a audio track)
            \* or "remux" (a single MPEG-TS stream -> mp4, else kept as .ts)
  hasSound, \* TRUE when the output can be written: a two-part join, an extract source with an audio track,
            \* a remux whose picture and sound fit an mp4. FALSE otherwise.
  tsName,   \* the engine's record, saved: TRUE once a failed remux has chosen its .ts name
  ts        \* the kept stream under its .ts name in the save folder: "none" or "complete" (one rename)

vars == <<app, engine, parts, work, destTmp, final, job, route, mode, hasSound, tsName, ts>>

Files == {"none", "partial", "complete"}

TypeOK ==
  /\ app \in {"up", "closed"}
  /\ engine \in {"finishing", "done", "keptTs", "failed"}
  /\ parts \in {"present", "gone"}
  /\ work \in Files
  /\ destTmp \in Files
  /\ final \in Files
  /\ job \in {"idle", "claimed", "muxing", "copying", "placing", "telling", "tellingFail", "savingTs"}
  /\ route \in {"work", "direct"}
  /\ mode \in {"join", "extract", "remux"}
  /\ hasSound \in BOOLEAN
  /\ tsName \in BOOLEAN
  /\ ts \in {"none", "complete"}

\* Input file(s) are in and the engine waits for the join or audio copy.
Init ==
  /\ app = "up"
  /\ engine = "finishing"
  /\ parts = "present"
  /\ work = "none"
  /\ destTmp = "none"
  /\ final = "none"
  /\ job = "idle"
  /\ route = "direct"
  /\ mode \in {"join", "extract", "remux"}
  /\ hasSound \in IF mode = "join" THEN {TRUE} ELSE BOOLEAN
  /\ tsName = FALSE
  /\ ts = "none"

\* The app notices the download is waiting and starts a job. It first clears
\* what an earlier, interrupted job of this download left behind. A non-empty
\* file under the real name means an earlier job finished before Maglev was
\* closed, so the job goes straight to telling the engine.
\* With "viaWork" the free-space check picks the route: both answers are tried.
AppClaimsJoin ==
  /\ app = "up"
  /\ engine = "finishing"
  /\ job = "idle"
  /\ work' = "none"
  /\ destTmp' = "none"
  /\ IF final # "none"
       THEN /\ job' = "telling"
            /\ UNCHANGED route
       ELSE /\ job' = "claimed"
            /\ \E room \in BOOLEAN :
                 route' = IF DESIGN \in {"viaWork", "deletePartsEarly"} /\ room THEN "work" ELSE "direct"
  /\ UNCHANGED <<app, engine, parts, final, mode, hasSound, tsName, ts>>

\* The muxer opens its output and starts writing samples.
MuxStarts ==
  /\ app = "up"
  /\ job = "claimed"
  /\ parts = "present"
  /\ hasSound
  /\ job' = "muxing"
  /\ IF DESIGN = "muxIntoFinal"
       THEN /\ final' = "partial"
            /\ UNCHANGED <<work, destTmp>>
       ELSE IF route = "work"
       THEN /\ work' = "partial"
            /\ UNCHANGED <<destTmp, final>>
       ELSE /\ destTmp' = "partial"
            /\ UNCHANGED <<work, final>>
  /\ UNCHANGED <<app, engine, parts, route, mode, hasSound, tsName, ts>>

\* Single-file audio extraction finds no audio track: fails cleanly and keeps the source part for Retry.
\* A remux whose picture or sound can't go into an mp4 (canRewrap) is checked before writing anything too:
\* the app tells the engine it failed, and the engine keeps the .ts.
NoSoundTrack ==
  /\ app = "up"
  /\ job = "claimed"
  /\ parts = "present"
  /\ mode \in {"extract", "remux"}
  /\ ~hasSound
  /\ work' = "none"
  /\ destTmp' = "none"
  /\ IF mode = "remux"
       THEN /\ job' = "tellingFail"
            /\ UNCHANGED engine
       ELSE /\ engine' = "failed"
            /\ job' = "idle"
  /\ UNCHANGED <<app, parts, final, route, mode, hasSound, tsName, ts>>

\* The input is not there (it went before Android closed Maglev). The job reports a failure without writing.
PartMissing ==
  /\ app = "up"
  /\ job = "claimed"
  /\ parts = "gone"
  /\ IF mode = "remux"
       THEN /\ job' = "tellingFail"
            /\ UNCHANGED engine
       ELSE /\ engine' = "failed"
            /\ job' = "idle"
  /\ UNCHANGED <<app, parts, work, destTmp, final, route, mode, hasSound, tsName, ts>>

\* The muxer stops cleanly: its output is complete.
\* "deletePartsEarly" frees the parts' space at this point.
MuxEnds ==
  /\ app = "up"
  /\ job = "muxing"
  /\ IF DESIGN = "muxIntoFinal"
       THEN /\ final' = "complete"
            /\ job' = "telling"
            /\ UNCHANGED <<work, destTmp>>
       ELSE IF route = "work"
       THEN /\ work' = "complete"
            /\ job' = "copying"
            /\ UNCHANGED <<destTmp, final>>
       ELSE /\ destTmp' = "complete"
            /\ job' = "placing"
            /\ UNCHANGED <<work, final>>
  /\ parts' = IF DESIGN = "deletePartsEarly" /\ route = "work" THEN "gone" ELSE parts
  /\ UNCHANGED <<app, engine, route, mode, hasSound, tsName, ts>>

\* The joined file is copied from app storage to the temporary name in the save folder.
CopyStarts ==
  /\ app = "up"
  /\ job = "copying"
  /\ destTmp = "none"
  /\ destTmp' = "partial"
  /\ UNCHANGED <<app, engine, parts, work, final, job, route, mode, hasSound, tsName, ts>>

\* The copy is complete and synced; the file in app storage is deleted.
CopyEnds ==
  /\ app = "up"
  /\ job = "copying"
  /\ destTmp = "partial"
  /\ destTmp' = "complete"
  /\ work' = "none"
  /\ job' = "placing"
  /\ UNCHANGED <<app, engine, parts, final, route, mode, hasSound, tsName, ts>>

\* One rename in the same folder: the file appears under its real name whole, or not at all.
RenameIntoPlace ==
  /\ app = "up"
  /\ job = "placing"
  /\ final' = destTmp
  /\ destTmp' = "none"
  /\ job' = "telling"
  /\ UNCHANGED <<app, engine, parts, work, route, mode, hasSound, tsName, ts>>

\* The app tells the engine the join is done. The engine checks the file is
\* there, marks the download done and deletes the parts and any temporary name.
EngineHearsDone ==
  /\ app = "up"
  /\ job = "telling"
  /\ final # "none"
  /\ engine' = "done"
  /\ parts' = "gone"
  /\ destTmp' = "none"
  /\ job' = "idle"
  /\ UNCHANGED <<app, work, final, route, mode, hasSound, tsName, ts>>

\* Joining fails (an unreadable part, a full disk, a remux whose clock jumps
\* at an ad break or that the muxer refuses). The job deletes what it wrote
\* and tells the engine. A join or extract shows the error with Retry; a
\* remux goes on to keep the .ts.
JoinFails ==
  /\ app = "up"
  /\ job \in {"muxing", "copying", "placing"}
  /\ work' = "none"
  /\ destTmp' = "none"
  /\ final' = IF DESIGN = "muxIntoFinal" THEN "none" ELSE final
  /\ IF mode = "remux"
       THEN /\ job' = "tellingFail"
            /\ UNCHANGED engine
       ELSE /\ engine' = "failed"
            /\ job' = "idle"
  /\ UNCHANGED <<app, parts, route, mode, hasSound, tsName, ts>>

\* keep_as_ts, first step: the engine chooses the .ts name and saves the list
\* while the download still waits. A name saved by an earlier try is reused.
EngineSavesTsName ==
  /\ app = "up"
  /\ job = "tellingFail"
  /\ engine = "finishing"
  /\ ~tsName
  /\ tsName' = TRUE
  /\ UNCHANGED <<app, engine, parts, work, destTmp, final, job, route, mode, hasSound, ts>>

\* keep_as_ts, second step, one lock: the part is renamed to the .ts name and
\* the record finishes in memory. The list is saved after the lock, so on disk
\* the engine still waits until EngineSavesKeptTs.
EngineRenamesToTs ==
  /\ app = "up"
  /\ job = "tellingFail"
  /\ engine = "finishing"
  /\ tsName
  /\ parts = "present"
  /\ parts' = "gone"
  /\ ts' = "complete"
  /\ job' = "savingTs"
  /\ UNCHANGED <<app, engine, work, destTmp, final, route, mode, hasSound, tsName>>

EngineSavesKeptTs ==
  /\ app = "up"
  /\ job = "savingTs"
  /\ engine' = "keptTs"
  /\ job' = "idle"
  /\ UNCHANGED <<app, parts, work, destTmp, final, route, mode, hasSound, tsName, ts>>

\* After a restart between the rename and the save: no part, but the saved
\* .ts name points at the file already in place. The engine finishes from it.
EngineFindsTs ==
  /\ DESIGN # "tsNameNotKept"
  /\ app = "up"
  /\ job = "tellingFail"
  /\ engine = "finishing"
  /\ tsName
  /\ parts = "gone"
  /\ ts = "complete"
  /\ engine' = "keptTs"
  /\ job' = "idle"
  /\ UNCHANGED <<app, parts, work, destTmp, final, route, mode, hasSound, tsName, ts>>

\* Neither the part nor a kept .ts: nothing to keep, so it fails like a join
\* with a missing part.
EngineHasNothingToKeep ==
  /\ app = "up"
  /\ job = "tellingFail"
  /\ engine = "finishing"
  /\ tsName
  /\ parts = "gone"
  \* "tsNameNotKept": the engine looks only for the part, as if no .ts name had been saved.
  /\ (ts = "none" \/ DESIGN = "tsNameNotKept")
  /\ engine' = "failed"
  /\ job' = "idle"
  /\ UNCHANGED <<app, parts, work, destTmp, final, route, mode, hasSound, tsName, ts>>

YouRetry ==
  /\ app = "up"
  /\ engine = "failed"
  /\ engine' = "finishing"
  /\ UNCHANGED <<app, parts, work, destTmp, final, job, route, mode, hasSound, tsName, ts>>

\* Android can close Maglev at any moment, even with a foreground service
\* running (low memory, or you force-stop it). Files stay; the job is lost.
AndroidKillsMaglev ==
  /\ app = "up"
  /\ app' = "closed"
  /\ job' = "idle"
  /\ UNCHANGED <<engine, parts, work, destTmp, final, route, mode, hasSound, tsName, ts>>

MaglevStarts ==
  /\ app = "closed"
  /\ app' = "up"
  /\ UNCHANGED <<engine, parts, work, destTmp, final, job, route, mode, hasSound, tsName, ts>>

Next ==
  \/ AppClaimsJoin
  \/ NoSoundTrack
  \/ PartMissing
  \/ MuxStarts
  \/ MuxEnds
  \/ CopyStarts
  \/ CopyEnds
  \/ RenameIntoPlace
  \/ EngineHearsDone
  \/ JoinFails
  \/ EngineSavesTsName
  \/ EngineRenamesToTs
  \/ EngineSavesKeptTs
  \/ EngineFindsTs
  \/ EngineHasNothingToKeep
  \/ YouRetry
  \/ AndroidKillsMaglev
  \/ MaglevStarts

Spec == Init /\ [][Next]_vars

\* Rules.

\* Nothing under the real name is ever half written: a gallery, a file
\* manager or the app's own "already joined" check only ever sees a whole file.
NoHalfFileVisible == final # "partial"

\* The parts are deleted only once the joined file is in place under its real
\* name, or (a remux that couldn't be done) once the bytes are under the .ts name.
NoLostOutput == parts = "gone" => (final = "complete" \/ ts = "complete")

\* The engine never calls the download done without its file.
DoneMeansFile == engine = "done" => final = "complete"

\* A finished download leaves no temporary files behind.
NoLeftoverWhenDone == engine = "done" => (work = "none" /\ destTmp = "none")

\* An extract source without a sound track never finishes as done and keeps its source part for Retry.
NoSoundNeverDone == (mode = "extract" /\ ~hasSound) => engine # "done"

NoSoundKeepsPart == (mode = "extract" /\ ~hasSound) => parts = "present"
\* A download never ends failed while its bytes are kept as a .ts file.
NeverFailedWithTs == engine = "failed" => ts = "none"

\* A remux never ends failed while its bytes are on disk: it is done as an mp4
\* or kept as a .ts. Failed is left only for input that is gone altogether.
RemuxFailsOnlyWithoutBytes == (mode = "remux" /\ engine = "failed") => (parts = "gone" /\ ts = "none")

\* A kept .ts is a whole file, and it is the only output: no mp4 beside it.
KeptTsMeansFile == engine = "keptTs" => (ts = "complete" /\ final = "none" /\ parts = "gone")

\* A join or extract never makes a .ts, and a done mp4 has no .ts beside it.
TsOnlyForRemux == ts = "complete" => mode = "remux"
DoneHasNoTs == engine = "done" => ts = "none"
=============================================================================
