---------------------------- MODULE DownloadFiles ----------------------------
(* A finished link download (a plain file, an HLS or DASH stream, or a video-site
   download) whose file is deleted outside Maglev, for example in a file manager.

   Maglev looks at the file at its check points: the app coming to the front, the
   periodic pass of the poll loop, and opening the download's page. A check that
   finds the file gone turns the row into "File deleted outside Maglev" with
   Download again and Remove from list. A check that finds it back (restored from
   the trash) makes the row Done again. A check that can't look (storage unmounted,
   SD card out, the folder's permission revoked) changes nothing: those have their
   own states.

   One download is enough: each row is checked on its own, and rows share nothing. *)

CONSTANTS
  DESIGN      \* "checks" (DownloadFiles.cfg, shipped), "today" (Today.cfg, 1.1.1),
              \* "openStays" (OpenStays.cfg), "unknownIsMissing" (UnknownIsMissing.cfg)
              \* "resumesOld" (ResumesOld.cfg) or "noLookOnTap" (NoLookOnTap.cfg)

VARIABLES
  row,        \* what the row shows: "downloading", "done", "missing" (File deleted outside Maglev) or "removed"
  disk,       \* the file at the row's name: "none" (not written yet), "present" or "gone"
  reach,      \* the storage the file is on: "ok", or "unavailable" (unmounted, SD card out, permission revoked)
  lastCheck,  \* what the latest check saw since the file or the storage last changed:
              \* "none" (no check yet), "present", "absent" or "unknown" (could not look)
  fresh,      \* the running download started from byte 0, with no bytes kept from an earlier run
  again,      \* the running download is a Download again
  backAgain,  \* the old file came back while Download again was running
  name,       \* the name the latest finish gave the file: "orig" (the row's name), or "dup" (a free name
              \* like "a (1).mp4"). Download again starts it over at "orig".
  step        \* the last thing that happened, so the rules can talk about steps

vars == <<row, disk, reach, lastCheck, fresh, again, backAgain, name, step>>

TypeOK ==
  /\ row \in {"downloading", "done", "missing", "removed"}
  /\ disk \in {"none", "present", "gone"}
  /\ reach \in {"ok", "unavailable"}
  /\ lastCheck \in {"none", "present", "absent", "unknown"}
  /\ fresh \in BOOLEAN
  /\ again \in BOOLEAN
  /\ backAgain \in BOOLEAN
  /\ name \in {"orig", "dup"}
  /\ step \in {"add", "finish", "delete", "back", "storage", "check", "again", "remove"}

Init ==
  /\ row = "downloading"
  /\ disk = "none"
  /\ reach = "ok"
  /\ lastCheck = "none"
  /\ fresh = TRUE
  /\ again = FALSE
  /\ backAgain = FALSE
  /\ name = "orig"
  /\ step = "add"

\* What the row offers. Open, Share and Play show for a Done row. The rejected
\* "openStays" design keeps them on a missing row, as the torrent page did.
OpenOffered == row = "done" \/ (DESIGN = "openStays" /\ row = "missing")

\* The download finishes and writes its file. A free name ("a (1).mp4") is picked
\* only when a file already has the name, which happens only when the old file came
\* back while Download again was running.
Finish ==
  /\ row = "downloading"
  /\ reach = "ok"
  /\ row' = "done"
  /\ name' = IF again /\ disk = "present" THEN "dup" ELSE name
  /\ disk' = "present"
  /\ lastCheck' = "none"
  /\ again' = FALSE
  /\ step' = "finish"
  /\ UNCHANGED <<reach, fresh, backAgain>>

\* You delete the file outside Maglev (a file manager, a gallery, a cleaner app).
DeletedOutside ==
  /\ disk = "present"
  /\ row # "removed"
  /\ disk' = "gone"
  /\ lastCheck' = "none"
  /\ step' = "delete"
  /\ UNCHANGED <<row, reach, fresh, again, backAgain, name>>

\* The file comes back under its name (restored from the trash, copied back).
ComesBack ==
  /\ disk = "gone"
  /\ row # "removed"
  /\ disk' = "present"
  /\ lastCheck' = "none"
  /\ backAgain' = (backAgain \/ again)
  /\ step' = "back"
  /\ UNCHANGED <<row, reach, fresh, again, name>>

\* The storage goes away or comes back (SD card out or in, permission revoked or given again).
StorageChanges ==
  /\ row # "removed"
  /\ reach' = IF reach = "ok" THEN "unavailable" ELSE "ok"
  /\ lastCheck' = "none"
  /\ step' = "storage"
  /\ UNCHANGED <<row, disk, fresh, again, backAgain, name>>

\* A check point: the app comes to the front, the periodic pass, or you open the
\* download's page. It only looks: it never deletes, moves or writes a file. Only a
\* finished row is judged; a running download's part file is another matter.
Check ==
  /\ row # "removed"
  /\ LET seen == IF reach = "unavailable" THEN "unknown"
                 ELSE IF disk = "present" THEN "present"
                 ELSE "absent"
     IN /\ lastCheck' = seen
        /\ row' = IF row \notin {"done", "missing"} THEN row
                  ELSE CASE DESIGN = "today" -> row
                         [] DESIGN = "unknownIsMissing" ->
                              IF seen = "present" THEN "done" ELSE "missing"
                         [] OTHER ->
                              CASE seen = "present" -> "done"
                                [] seen = "absent"  -> "missing"
                                [] OTHER            -> row
  /\ step' = "check"
  /\ UNCHANGED <<disk, reach, fresh, again, backAgain, name>>

\* Download again on a missing row. The shipped design drops every byte the record
\* held and starts from 0 under the same name. The rejected "resumesOld" design
\* keeps the record's bytes, as a plain Retry of a failed download does.
DownloadAgain ==
  /\ row = "missing"
  \* Maglev looks once more when you tap it and starts only when the file is still absent.
  \* Finding it back is a check (the row turns Done); not being able to look starts nothing.
  \* The rejected "noLookOnTap" design trusts the row and starts at once.
  /\ DESIGN = "noLookOnTap" \/ (reach = "ok" /\ disk = "gone")
  /\ row' = "downloading"
  /\ again' = TRUE
  /\ backAgain' = FALSE
  /\ fresh' = (DESIGN # "resumesOld")
  /\ name' = "orig"
  /\ step' = "again"
  /\ UNCHANGED <<disk, reach, lastCheck>>

\* Remove from list. The file, if it is there, stays.
Remove ==
  /\ row \in {"done", "missing"}
  /\ row' = "removed"
  /\ step' = "remove"
  /\ UNCHANGED <<disk, reach, lastCheck, fresh, again, backAgain, name>>

\* The row is gone from the list. Nothing more happens to it.
Gone ==
  /\ row = "removed"
  /\ UNCHANGED vars

Next ==
  \/ Finish
  \/ DeletedOutside
  \/ ComesBack
  \/ StorageChanges
  \/ Check
  \/ DownloadAgain
  \/ Remove
  \/ Gone

Spec == Init /\ [][Next]_vars

\* Rules: the invariants hold in every state TLC can reach; the two properties hold for every step.

\* Open, Share and Play are never offered while Maglev knows the file is missing.
NoOpenWhenMissing == OpenOffered => row # "missing"

\* A row never says Done after a check found its file absent. Between the deletion and
\* the next check (one check interval) it still does; that is allowed.
DoneOnlyIfThere == lastCheck = "absent" => row # "done"

\* The file coming back clears the state at the next check, with no download.
BackClears == lastCheck = "present" => row # "missing"

\* Download again never reuses bytes from the earlier run: it starts from 0.
FromZero == row = "downloading" => fresh

\* Download again keeps the file's name. A free name ("a (1).mp4") only when the old file
\* came back while it ran, so two files would otherwise share one name.
SameName == name = "dup" => backAgain

\* A check never deletes, moves or writes a file.
ChecksOnlyLook == [][step' = "check" => disk' = disk]_vars

\* A check that could not look (storage unmounted, SD card out, permission revoked) changes
\* nothing: "can't check" is never "missing", and never "back" either.
UnknownChangesNothing == [][(step' = "check" /\ lastCheck' = "unknown") => row' = row]_vars

\* "File deleted outside Maglev" appears only after a check that found the file absent.
MissingOnlyAfterAbsent == [][(row # "missing" /\ row' = "missing") => lastCheck' = "absent"]_vars

\* Remove from list never touches the file.
RemoveKeepsFile == [][step' = "remove" => disk' = disk]_vars
=============================================================================
