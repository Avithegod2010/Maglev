------------------------------ MODULE StagedCopy ------------------------------
(* Sort by type with a picked folder Maglev reaches only through Android's picker.

   Such a download is written to private staging. When it finishes, Kotlin copies it into the type folder fixed
   for it inside the picked folder (or, when that folder can't be made, into the picked folder itself, with a
   note on the row), checks the copy's size, marks it copied, and only then frees the staged file. Android can
   revoke access to the picked folder or close Maglev in the middle of any step.

   Today's copy creates the document, then writes it. A copy cut by a restart leaves a partial document behind,
   and the next try takes a free name beside it ("a (1).mp4"). The shipped design records the created document
   on disk before writing and deletes that partial one on the next try.

   Statechart "Picker folder: staging and copy". *)

CONSTANTS DESIGN

VARIABLES
  staged,     \* the staged file: "kept" or "freed"
  treeOk,     \* Maglev still has access to the picked folder
  typeDir,    \* the type folder inside it: "ok", "missing" (made again) or "unwritable"
  main,       \* the document at the file's own name: "none", "partial" or "complete"
  alt,        \* a document at a free name beside it ("a (1).mp4"): "none", "partial" or "complete"
  into,       \* where the copy went: "none", "type" or "picked" (the picked folder itself, the fallback)
  rowNote,    \* the row says "Done · Saved to the Maglev folder" (here: in the picked folder) and the detail says why
  step,       \* the copy in progress: "idle", "writingMain", "writingAlt"; memory
  started,    \* the created document recorded on disk before writing: "none", "main", "alt"
  copied      \* the copied marker, on disk (memory in a rejected design)

vars == <<staged, treeOk, typeDir, main, alt, into, rowNote, step, started, copied>>
Docs == {"none", "partial", "complete"}

TypeOK ==
  /\ staged \in {"kept", "freed"} /\ treeOk \in BOOLEAN
  /\ typeDir \in {"ok", "missing", "unwritable"}
  /\ main \in Docs /\ alt \in Docs
  /\ into \in {"none", "type", "picked"} /\ rowNote \in BOOLEAN
  /\ step \in {"idle", "writingMain", "writingAlt"}
  /\ started \in {"none", "main", "alt"} /\ copied \in BOOLEAN

Init ==
  /\ staged = "kept" /\ treeOk = TRUE /\ typeDir = "ok"
  /\ main = "none" /\ alt = "none" /\ into = "none" /\ rowNote = FALSE
  /\ step = "idle" /\ started = "none" /\ copied = FALSE

\* The copy starts: pick the folder, create the document (at a free name when the name is taken), record it.
\* Before that, a partial document this copy recorded earlier is deleted.
CopyStarts ==
  /\ ~copied /\ treeOk /\ step = "idle" /\ staged = "kept"
  /\ LET cleanMain == IF started = "main" /\ DESIGN # "noCleanup" THEN "none" ELSE main
         cleanAlt == IF started = "alt" /\ DESIGN # "noCleanup" THEN "none" ELSE alt
         dir == IF typeDir = "unwritable" THEN "picked" ELSE "type"
     IN /\ into' = dir
        /\ rowNote' = (dir = "picked")
        /\ typeDir' = IF typeDir = "missing" THEN "ok" ELSE typeDir
        /\ IF cleanMain = "none"
           THEN /\ main' = "partial" /\ alt' = cleanAlt /\ step' = "writingMain"
                /\ started' = IF DESIGN = "noCleanup" THEN started ELSE "main"
           ELSE /\ cleanAlt = "none"
                /\ main' = cleanMain /\ alt' = "partial" /\ step' = "writingAlt"
                /\ started' = IF DESIGN = "noCleanup" THEN started ELSE "alt"
  /\ UNCHANGED <<staged, treeOk, copied>>

\* The last byte is copied and the size matches: the marker is saved, the record of the started copy cleared.
CopyVerified ==
  /\ step # "idle" /\ treeOk
  /\ IF step = "writingMain" THEN main' = "complete" /\ UNCHANGED alt ELSE alt' = "complete" /\ UNCHANGED main
  /\ copied' = TRUE /\ step' = "idle" /\ started' = "none"
  /\ UNCHANGED <<staged, treeOk, typeDir, into, rowNote>>

\* Access goes while copying: the copy fails and deletes only the document it created itself (today's rule).
CopyFails ==
  /\ step # "idle" /\ ~treeOk
  /\ IF step = "writingMain" THEN main' = "none" /\ UNCHANGED alt ELSE alt' = "none" /\ UNCHANGED main
  /\ step' = "idle" /\ started' = "none"
  /\ UNCHANGED <<staged, treeOk, typeDir, into, rowNote, copied>>

\* The staged file goes only after a verified copy. A rejected design frees it as soon as the copy starts.
FreeStaged ==
  /\ staged = "kept"
  /\ IF DESIGN = "freeBeforeVerify" THEN step # "idle" \/ copied ELSE copied
  /\ staged' = "freed"
  /\ UNCHANGED <<treeOk, typeDir, main, alt, into, rowNote, step, started, copied>>

AndroidRevokesFolder == treeOk /\ treeOk' = FALSE /\ UNCHANGED <<staged, typeDir, main, alt, into, rowNote, step, started, copied>>
YouPickFolderAgain == ~treeOk /\ treeOk' = TRUE /\ UNCHANGED <<staged, typeDir, main, alt, into, rowNote, step, started, copied>>

\* A file manager deletes the type folder, puts a file in its place, or fixes it, before the copy creates it.
FolderChangesOutsideMaglev ==
  /\ step = "idle" /\ main = "none" /\ alt = "none"
  /\ \E s \in {"ok", "missing", "unwritable"} \ {typeDir} : typeDir' = s
  /\ UNCHANGED <<staged, treeOk, main, alt, into, rowNote, step, started, copied>>

\* Android closes Maglev at any step and it starts again. The copy in progress is gone; disk stays.
AndroidRestartsMaglev ==
  /\ step' = "idle"
  /\ copied' = IF DESIGN = "markerInMemory" THEN FALSE ELSE copied
  /\ UNCHANGED <<staged, treeOk, typeDir, main, alt, into, rowNote, started>>

Moves == CopyStarts \/ CopyVerified \/ CopyFails \/ FreeStaged \/ YouPickFolderAgain

Next ==
  \/ CopyStarts \/ CopyVerified \/ CopyFails \/ FreeStaged
  \/ AndroidRevokesFolder \/ YouPickFolderAgain \/ FolderChangesOutsideMaglev \/ AndroidRestartsMaglev

Spec == Init /\ [][Next]_vars

\* Rules.

\* The staged file is freed only when a complete copy exists: nothing is ever lost.
NothingLost == staged = "freed" => (main = "complete" \/ alt = "complete")

\* One finished download, one copy in your folder.
OneCopy == ~(main = "complete" /\ alt = "complete")

\* Once copied, no partial document is left in your folder.
NoPartialLeft == copied => (main # "partial" /\ alt # "partial")

\* When the copy went to the picked folder instead of the type folder, the row says so.
FallbackOnRow == into = "picked" => rowNote

\* Until the staged file is freed there is always a step out: copy, finish, free, or Pick again.
EveryStateHasExit == staged = "kept" => ENABLED Moves
=============================================================================
