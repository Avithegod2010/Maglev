------------------------------ MODULE DownloadSubfolders ------------------------------
(* Sort by type: how one new download's folder is decided and kept.

   The model follows one new download from the moment you press Start to the moment its file sits where you can
   find it, plus one file you downloaded earlier. Around it, at any moment, you can turn the switch on or off or
   rename a type folder, a file manager can delete a type folder or put a file in its place, Android can revoke
   access to a picked folder, and Android can close and restart Maglev.

   Two types are enough: one whose folder you rename, and one whose name the first may not take. Their folder
   names come from Names; the defaults are Videos and Documents, and "Films" is a free name to rename to.

   The machine (statechart "Per-download folder"):
     none --Start, type known--> fixed --first byte--> writing --last byte--> done
     none --Start, type unknown--> pending --server answers / file list arrives--> fixed
     writing --last byte, picked folder through the picker--> copying --copied--> done
   "fixed" holds a type folder, the picked folder ("explicit"), or the download folder ("root"). The fallback
   from a type folder to the download folder happens at the first byte (or at the copy), and only then. *)

CONSTANTS
  STAGED,     \* TRUE: the download folder is a picked folder Maglev reaches only through Android's picker, so files
              \* go to private staging and are copied into it when they finish
  DESIGN      \* "ships", or a rejected design named in the README

Types == {"video", "doc"}
DefaultName == [t \in Types |-> IF t = "video" THEN "Videos" ELSE "Documents"]
Names == {"Videos", "Documents", "Films"}
Folders == {"root", "explicit"} \cup Names   \* folders you can see in a file manager

VARIABLES
  sortOn,     \* the Sort by type switch; on disk, and in Rust's saved config (the settings model checks that)
  names,      \* each type's folder name; on disk
  health,     \* per folder name: "ok", "missing" (Maglev makes it again) or "unwritable" (a file took its name,
              \* or write access is gone)
  treeOk,     \* picker folder only: Maglev still has access to it
  phase,      \* "none", "pending" (added, type not known yet), "fixed" (folder decided, no byte written),
              \* "writing", "copying" (picker folder only), "done", "stuck" (a rejected design only)
  ftype,      \* the file's real type, "none" until you press Start. The screen may not know it yet
  promise,    \* ghost: what you were told on Start: "none", "explicit", "sort" or "plain"
  recSort,    \* the download record's "sort this one"; on disk with the record (memory in a rejected design)
  folder,     \* the download record's folder: "unset" or one of Folders; on disk (memory in a rejected design)
  fixedAt,    \* ghost: the folder as first fixed, "unset" until then
  shown,      \* what the Add screen said: "none", "pending" ("sorted by type when ..."), or a folder
  fellBack,   \* TRUE when the type folder couldn't be used and the file went to the download folder
  rowNote,    \* TRUE when the row says "Done · Saved to the Maglev folder" and the detail page says why
  bytesIn,    \* where the first byte went: "none", "staging" or a folder
  fileAt,     \* where the file is for you: "none", "staging" (private) or a folder
  sub,        \* where a subtitle you saved for it went: "none" or a folder
  oldAt       \* where a file you downloaded before all this sits

vars == <<sortOn, names, health, treeOk, phase, ftype, promise, recSort, folder, fixedAt, shown, fellBack, rowNote,
          bytesIn, fileAt, sub, oldAt>>
download == <<phase, ftype, promise, recSort, folder, fixedAt, shown, fellBack, rowNote, bytesIn, fileAt, sub>>

Places == {"none", "unset", "staging", "pending"} \cup Folders

TypeOK ==
  /\ sortOn \in BOOLEAN
  /\ names \in [Types -> Names]
  /\ health \in [Names -> {"ok", "missing", "unwritable"}]
  /\ treeOk \in BOOLEAN
  /\ phase \in {"none", "pending", "fixed", "writing", "copying", "done", "stuck"}
  /\ ftype \in Types \cup {"none"}
  /\ promise \in {"none", "explicit", "sort", "plain"}
  /\ recSort \in BOOLEAN
  /\ folder \in Places
  /\ fixedAt \in Places
  /\ shown \in Places
  /\ fellBack \in BOOLEAN
  /\ rowNote \in BOOLEAN
  /\ bytesIn \in Places
  /\ fileAt \in Places
  /\ sub \in Places
  /\ oldAt \in Places

Init ==
  /\ sortOn = FALSE                 \* off by default, for new and existing users
  /\ names = DefaultName
  /\ health = [n \in Names |-> "ok"]
  /\ treeOk = TRUE
  /\ phase = "none"
  /\ ftype = "none"
  /\ promise = "none"
  /\ recSort = FALSE
  /\ folder = "unset"
  /\ fixedAt = "unset"
  /\ shown = "none"
  /\ fellBack = FALSE
  /\ rowNote = FALSE
  /\ bytesIn = "none"
  /\ fileAt = "none"
  /\ sub = "none"
  /\ oldAt = "root"

\* Sets the folder and records the first fixed folder in the ghost.
Fix(f) == /\ folder' = f
          /\ fixedAt' = IF fixedAt = "unset" /\ f # "unset" THEN f ELSE fixedAt

\* -------------------------------------------------------------------------------------------
\* Settings and the world outside Maglev. Any of these can happen at any moment.

YouTurnSortingOnOrOff ==
  /\ sortOn' = ~sortOn
  /\ oldAt' = IF DESIGN = "movesExisting" /\ ~sortOn THEN names["video"] ELSE oldAt
  /\ UNCHANGED <<names, health, treeOk, download>>

\* The rename sheet refuses a name another type uses (the settings model checks the sheet).
\* A rejected design also renames the folder of a download that is fixed but has written nothing yet.
YouRename(t, n) ==
  /\ n # names[t]
  /\ \A u \in Types \ {t} : names[u] # n
  /\ names' = [names EXCEPT ![t] = n]
  /\ folder' = IF DESIGN = "renameMovesFixed" /\ phase = "fixed" /\ folder = names[t] THEN n ELSE folder
  /\ UNCHANGED <<sortOn, health, treeOk, phase, ftype, promise, recSort, fixedAt, shown, fellBack, rowNote, bytesIn,
                 fileAt, sub, oldAt>>

\* You or a file manager delete a type folder, put a file with its name in its place, take away write access, or
\* fix it again. Files already inside it are the download-files model's business.
FolderChangesOutsideMaglev(n) ==
  /\ \E s \in {"ok", "missing", "unwritable"} \ {health[n]} : health' = [health EXCEPT ![n] = s]
  /\ UNCHANGED <<sortOn, names, treeOk, download, oldAt>>

AndroidRevokesFolder ==
  /\ STAGED /\ treeOk
  /\ treeOk' = FALSE
  /\ UNCHANGED <<sortOn, names, health, download, oldAt>>

\* The Storage banner's Pick again, granting the same folder.
YouPickFolderAgain ==
  /\ STAGED /\ ~treeOk
  /\ treeOk' = TRUE
  /\ UNCHANGED <<sortOn, names, health, download, oldAt>>

\* Android closes Maglev and it starts again, at any step. Disk survives, memory is lost. The download record
\* (flag and folder) is on disk, so in the shipped design the restart changes nothing here.
AndroidRestartsMaglev ==
  /\ CASE DESIGN = "flagInMemory" /\ phase = "pending" ->
            recSort' = FALSE /\ UNCHANGED <<phase, folder, fixedAt>>
       [] DESIGN = "folderInMemory" /\ phase = "fixed" ->
            \* the restored record has no folder: it is decided again when the download resumes
            phase' = "pending" /\ folder' = "unset" /\ UNCHANGED <<recSort, fixedAt>>
       [] OTHER -> UNCHANGED <<phase, recSort, folder, fixedAt>>
  /\ UNCHANGED <<sortOn, names, health, treeOk, ftype, promise, shown, fellBack, rowNote, bytesIn, fileAt, sub, oldAt>>

\* -------------------------------------------------------------------------------------------
\* The download.

\* You press Start on Add a link, Add torrent or a browser sheet, or the share card or a watch adds one.
\* picked: you chose a folder for this download (Change, or Subfolder). known: the screen knows the file name or
\* the torrent's files. ty: the file's real type. The screen shows Rust's preview (one type check, in Rust) and
\* passes that type with the add, so Rust fixes the folder at once.
YouStart(picked, known, ty) ==
  /\ phase = "none"
  /\ LET sorts == IF DESIGN = "sortBeatsSaveTo" THEN sortOn ELSE sortOn /\ ~picked
         p == IF picked /\ ~sorts THEN "explicit" ELSE IF sorts THEN "sort" ELSE "plain"
         \* A rejected design ignores the screen's type and lets Rust look again at the server's answer.
         fixNow == known /\ DESIGN # "rustReclassifies"
         f == CASE p = "explicit" -> "explicit"
                [] p = "plain" -> "root"
                [] fixNow -> names[ty]
                [] OTHER -> "unset"
     IN /\ promise' = IF picked THEN "explicit" ELSE p
        /\ recSort' = sorts
        /\ Fix(f)
        /\ shown' = CASE p # "sort" -> f
                      [] known -> names[ty]
                      [] OTHER -> "pending"
        /\ phase' = IF f = "unset" THEN "pending" ELSE "fixed"
  /\ ftype' = ty
  /\ UNCHANGED <<sortOn, names, health, treeOk, fellBack, rowNote, bytesIn, fileAt, sub, oldAt>>

\* Rust learns the type before writing a byte: a link's first answer from the server, or a magnet's file list
\* (the torrent model checks which file decides). It fixes the folder from the record's flag. In the rejected
\* "rustReclassifies" design it may read the server's answer differently from what the screen showed.
TypeBecomesKnown ==
  /\ phase = "pending"
  /\ LET sorts == IF DESIGN = "followsLiveSetting" THEN sortOn ELSE recSort
     IN \E seen \in (IF DESIGN = "rustReclassifies" THEN Types ELSE {ftype}) :
          Fix(IF sorts THEN names[seen] ELSE "root")
  /\ phase' = "fixed"
  /\ UNCHANGED <<sortOn, names, health, treeOk, ftype, promise, recSort, shown, fellBack, rowNote, bytesIn, fileAt,
                 sub, oldAt>>

\* The first byte. Written straight to the folder, or to private staging for a picker folder. A missing type
\* folder is made again. An unwritable one sends the file to the download folder, with a note on its row.
\* The rejected "writesWhilePending" design starts writing into the download folder before the type is known.
StartWriting ==
  \/ /\ phase = "fixed"
     /\ LET direct == ~STAGED \/ folder = "explicit"
            blocked == direct /\ folder \in Names /\ health[folder] = "unwritable"
        IN IF blocked /\ DESIGN = "stuckOnUnwritable"
           THEN /\ phase' = "stuck"
                /\ UNCHANGED <<health, folder, fellBack, rowNote, bytesIn, fileAt>>
           ELSE LET f == IF blocked THEN "root" ELSE folder
                    at == CASE ~direct -> "staging"
                            [] DESIGN = "fixOnFinish" /\ f \in Names -> "root"
                            [] OTHER -> f
                IN /\ folder' = f
                   /\ fellBack' = blocked
                   /\ rowNote' = (blocked /\ DESIGN # "silentFallback")
                   /\ health' = IF direct /\ folder \in Names /\ health[folder] = "missing"
                                THEN [health EXCEPT ![folder] = "ok"] ELSE health
                   /\ bytesIn' = at
                   /\ fileAt' = at
                   /\ phase' = "writing"
     /\ UNCHANGED <<sortOn, names, treeOk, ftype, promise, recSort, fixedAt, shown, sub, oldAt>>
  \/ /\ DESIGN = "writesWhilePending" /\ phase = "pending" /\ bytesIn = "none"
     /\ bytesIn' = IF STAGED THEN "staging" ELSE "root"
     /\ fileAt' = bytesIn'
     /\ UNCHANGED <<sortOn, names, health, treeOk, phase, ftype, promise, recSort, folder, fixedAt, shown, fellBack,
                    rowNote, sub, oldAt>>

\* The last byte. The rejected "fix on finish" design moves the file into its type folder now.
DownloadFinishes ==
  /\ phase = "writing"
  /\ fileAt' = IF DESIGN = "fixOnFinish" /\ fileAt # "staging" THEN folder ELSE fileAt
  /\ phase' = IF fileAt = "staging" THEN "copying" ELSE "done"
  /\ UNCHANGED <<sortOn, names, health, treeOk, ftype, promise, recSort, folder, fixedAt, shown, fellBack, rowNote,
                 bytesIn, sub, oldAt>>

\* Picker folder only: copy into the record's folder inside the picked folder; when that type folder can't be
\* made, into the picked folder itself, with the note. Without access the copy waits and the staged file stays.
\* The staged-copy model checks the copy's own steps (a restart mid-copy, the copied marker, freeing staging).
CopyToFolder ==
  /\ phase = "copying"
  /\ treeOk
  /\ LET target == IF DESIGN = "copyReadsCurrentName" /\ folder \in Names THEN names[ftype] ELSE folder
         blocked == target \in Names /\ health[target] = "unwritable"
     IN IF blocked /\ DESIGN = "stuckOnUnwritable"
        THEN /\ phase' = "stuck"
             /\ UNCHANGED <<health, folder, fellBack, rowNote, fileAt>>
        ELSE IF blocked /\ DESIGN = "freesStagingOnFail"
        THEN /\ fileAt' = "none" /\ phase' = "done"
             /\ UNCHANGED <<health, folder, fellBack, rowNote>>
        ELSE LET f == IF blocked THEN "root" ELSE target
             IN /\ folder' = f
                /\ fellBack' = blocked
                /\ rowNote' = (blocked /\ DESIGN # "silentFallback")
                /\ health' = IF target \in Names /\ health[target] = "missing"
                             THEN [health EXCEPT ![target] = "ok"] ELSE health
                /\ fileAt' = f
                /\ phase' = "done"
  /\ UNCHANGED <<sortOn, names, treeOk, ftype, promise, recSort, fixedAt, shown, bytesIn, sub, oldAt>>

\* You save a subtitle from Find subtitles. It goes next to the video wherever the video is and never asks the
\* sorting code. A staged video gets its subtitles after the copy (the save needs the copied document).
YouSaveSubtitle ==
  /\ sub = "none"
  /\ ftype = "video"
  /\ phase \in {"writing", "done"}
  /\ fileAt \in Folders
  /\ sub' = IF DESIGN = "sortsSubtitles" THEN names["doc"] ELSE fileAt
  /\ UNCHANGED <<sortOn, names, health, treeOk, phase, ftype, promise, recSort, folder, fixedAt, shown, fellBack,
                 rowNote, bytesIn, fileAt, oldAt>>

\* The download's own steps and yours on it. Settings and the outside world don't count as a way out.
DownloadMoves ==
  \/ TypeBecomesKnown \/ StartWriting \/ DownloadFinishes \/ CopyToFolder \/ YouPickFolderAgain

Next ==
  \/ YouTurnSortingOnOrOff
  \/ \E t \in Types, n \in Names : YouRename(t, n)
  \/ \E n \in Names : FolderChangesOutsideMaglev(n)
  \/ AndroidRevokesFolder
  \/ YouPickFolderAgain
  \/ AndroidRestartsMaglev
  \/ \E picked, known \in BOOLEAN, ty \in Types : YouStart(picked, known, ty)
  \/ TypeBecomesKnown
  \/ StartWriting
  \/ DownloadFinishes
  \/ CopyToFolder
  \/ YouSaveSubtitle

Spec == Init /\ [][Next]_vars

\* -------------------------------------------------------------------------------------------
\* Rules.

\* A folder you picked under Save to is where the file goes, whatever sorting says.
ExplicitWins == promise = "explicit" => folder = "explicit" /\ fileAt \in {"none", "explicit"}

\* A subtitle you save sits next to its video.
SubtitleNextToVideo == sub # "none" => sub = fileAt

\* Files you already have never move.
ExistingNeverMoved == oldAt = "root"

\* No byte is written before the download's folder is fixed.
NoWriteBeforeFixed == bytesIn # "none" => fixedAt # "unset"

\* Once fixed, the folder never changes: not by a rename, the switch or a restart. The one exception is the
\* fallback to the download folder when the type folder can't be used, and then the row says so.
FixedNeverChanges == fixedAt # "unset" => (folder = fixedAt \/ (folder = "root" /\ fellBack))

\* Once a byte is in a folder you can see, the file stays in that folder.
NeverMovedAfterWrite == bytesIn \in Folders => fileAt = bytesIn

\* A written file is never lost, and a finished one is in a folder you can see.
NothingLost == bytesIn # "none" => fileAt # "none"
FinishedIsVisible == phase = "done" => fileAt \in Folders

\* A download sorted on Start ends in a type folder or, with a note, the download folder; one not sorted on
\* Start ends in the download folder. A later change of the switch doesn't matter.
PromiseKept ==
  /\ promise = "sort" => (folder \in {"unset"} \cup Names \/ (folder = "root" /\ fellBack))
  /\ promise = "plain" => folder = "root"

\* What the Add screen showed is the folder used, unless it said "pending", or the type folder couldn't be used.
\* (While the folder is not fixed yet nothing is used; the screen then said "pending" in the shipped design.)
ShownIsUsed == (shown \in Folders /\ folder # "unset") => (folder = shown \/ (folder = "root" /\ fellBack))

\* The fallback always shows on the row.
FallbackOnRow == fellBack => rowNote

\* Every state other than not added and done has a step out of it.
EveryStateHasExit == phase \notin {"none", "done"} => ENABLED DownloadMoves
=============================================================================
