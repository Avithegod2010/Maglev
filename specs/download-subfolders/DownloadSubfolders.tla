------------------------------ MODULE DownloadSubfolders ------------------------------
(* Sort new downloads into folders by type (Videos, Music, Documents, ...).

   The model follows one new download, from the moment you press Start to the
   moment its file sits where you can find it, plus one file you downloaded
   earlier. It checks where the new download's folder is decided and that the
   folder is kept: an explicit Save to wins, subtitles stay next to their video,
   nothing already on disk moves, a category folder Maglev can't use never
   loses a file, and turning sorting off or renaming a category while a
   download waits does what the Add screen said.

   One category is enough: every category acts the same, and "Other" is a
   category like the rest. Its folder can be renamed, so the folder has two
   possible names, CatNames = {"Videos", "Films"}. *)

CONSTANTS
  CatNames,   \* the two names the category folder can have, e.g. {"Videos", "Films"}; the first is the default
  DefaultCat, \* the name it starts with, e.g. "Videos"
  STAGED,     \* TRUE: the download folder is a picked folder Maglev can only reach through Android's picker,
              \* so files are written to private staging and copied there when they finish
  DESIGN      \* which design: "fixWhenKnown" ships; the others are rejected (see README)

VARIABLES
  sortOn,     \* the Sort by type switch in Settings > Storage; saved on disk
  catName,    \* the category folder's current name; saved on disk
  catDisk,    \* can Maglev create and write the category folder right now: "ok", "missing" (deleted, Maglev
              \* recreates it) or "unwritable" (a file took its name, or the folder lost write access)
  treeOk,     \* staging only: Maglev still has access to the picked folder (Android may revoke it)
  phase,      \* the new download: "none", "waiting" (added, its type not known yet), "fixed" (folder decided,
              \* no byte written), "writing", "copying" (staging only: finished, being copied), "done",
              \* or "stuck" (only in a rejected design)
  promise,    \* what you were told when you pressed Start: "none", "explicit" (you picked a folder),
              \* "sort" or "plain". Not stored by the app: it is what the rules hold the app to
  sortFlag,   \* the engine's own copy of "sort this one", stored with the download record (on disk in the
              \* shipped design, in memory in a rejected one)
  shown,      \* the folder the Add screen showed: "none", "later" (type not known yet), or a folder
  folder,     \* the folder decided for the download, stored with its record: "unset", "explicit", "root"
              \* (the download folder itself), a category name, or "Docs" (only in a rejected design)
  fellBack,   \* TRUE when the category folder couldn't be used and the file went to the download folder
              \* instead; the row then says so
  bytesIn,    \* where the first byte was written: "none", "staging", or a folder
  fileAt,     \* where the file is for you: "none", "staging" (private, not yet copied), or a folder
  sub,        \* where a subtitle you saved for it went: "none" or a folder
  oldAt       \* where a file you downloaded before all this sits: "root" unless something moved it

vars == <<sortOn, catName, catDisk, treeOk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* Folders you can see in a file manager.
Visible == {"root", "explicit", "Docs"} \cup CatNames
Places == {"none", "unset", "staging", "later"} \cup Visible

TypeOK ==
  /\ sortOn \in BOOLEAN
  /\ catName \in CatNames
  /\ catDisk \in {"ok", "missing", "unwritable"}
  /\ treeOk \in BOOLEAN
  /\ phase \in {"none", "waiting", "fixed", "writing", "copying", "done", "stuck"}
  /\ promise \in {"none", "explicit", "sort", "plain"}
  /\ sortFlag \in BOOLEAN
  /\ shown \in Places
  /\ folder \in Places
  /\ fellBack \in BOOLEAN
  /\ bytesIn \in Places
  /\ fileAt \in Places
  /\ sub \in Places
  /\ oldAt \in Places

Init ==
  /\ sortOn = FALSE               \* off by default, for new and existing users
  /\ catName = DefaultCat
  /\ catDisk = "ok"
  /\ treeOk = TRUE
  /\ phase = "none"
  /\ promise = "none"
  /\ sortFlag = FALSE
  /\ shown = "none"
  /\ folder = "unset"
  /\ fellBack = FALSE
  /\ bytesIn = "none"
  /\ fileAt = "none"
  /\ sub = "none"
  /\ oldAt = "root"

\* -------------------------------------------------------------------------------------------
\* Settings. You can change them at any moment, also while the download waits or runs.

YouTurnSortingOnOrOff ==
  /\ sortOn' = ~sortOn
  \* A rejected design sorts the files you already have when you turn sorting on.
  /\ oldAt' = IF DESIGN = "movesExisting" /\ ~sortOn THEN catName ELSE oldAt
  /\ UNCHANGED <<catName, catDisk, treeOk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub>>

\* Renaming changes where new downloads go. The old folder and its files stay as they are.
YouRenameCategory ==
  /\ \E n \in CatNames \ {catName} : catName' = n
  /\ UNCHANGED <<sortOn, catDisk, treeOk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* You, a file manager or Android delete the category folder, put a file with its name in its place,
\* take away write access, or fix it again. Files already inside it are the download-files model's business.
FolderChangesOutsideMaglev ==
  /\ \E s \in {"ok", "missing", "unwritable"} \ {catDisk} : catDisk' = s
  /\ UNCHANGED <<sortOn, catName, treeOk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* Android revokes Maglev's access to the picked folder (staging only).
AndroidRevokesFolder ==
  /\ STAGED /\ treeOk
  /\ treeOk' = FALSE
  /\ UNCHANGED <<sortOn, catName, catDisk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* You tap Pick again on the Storage banner and grant the same folder.
YouPickFolderAgain ==
  /\ STAGED /\ ~treeOk
  /\ treeOk' = TRUE
  /\ UNCHANGED <<sortOn, catName, catDisk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* -------------------------------------------------------------------------------------------
\* The download.

\* You press Start on Add a link, Add torrent or a browser sheet. pickedFolder: you chose a folder under
\* Save to for this download. typeKnown: the screen knows the file name or the torrent's files (FALSE for a
\* magnet added before its file list arrives, or a link added from the share card with no look first).
YouStart(pickedFolder, typeKnown) ==
  /\ phase = "none"
  /\ LET sorts == IF DESIGN = "sortBeatsSaveTo" THEN sortOn ELSE sortOn /\ ~pickedFolder
         p == IF pickedFolder /\ ~sorts THEN "explicit" ELSE IF sorts THEN "sort" ELSE "plain"
         f == CASE p = "explicit" -> "explicit"
                [] p = "plain" -> "root"
                [] typeKnown -> catName
                [] OTHER -> "unset"
     IN /\ promise' = IF pickedFolder THEN "explicit" ELSE p
        /\ sortFlag' = sorts
        /\ folder' = f
        /\ shown' = IF f = "unset" THEN "later" ELSE f
        /\ phase' = IF f = "unset" THEN "waiting" ELSE "fixed"
  /\ UNCHANGED <<sortOn, catName, catDisk, treeOk, fellBack, bytesIn, fileAt, sub, oldAt>>

\* The engine learns the type before writing a byte: a link's first answer from the server (name and
\* Content-Type), or a magnet's file list. The folder is fixed now, from the engine's stored flag.
TypeBecomesKnown ==
  /\ phase = "waiting"
  /\ LET sorts == IF DESIGN = "followsLiveSetting" THEN sortOn ELSE sortFlag
     IN folder' = IF sorts THEN catName ELSE "root"
  /\ phase' = "fixed"
  /\ UNCHANGED <<sortOn, catName, catDisk, treeOk, promise, sortFlag, shown, fellBack, bytesIn, fileAt, sub, oldAt>>

\* The first byte is written. A direct folder is created now; when the category folder can't be created or
\* written, the file goes to the download folder and the row says so. A missing folder is simply recreated.
\* With staging, bytes go to private staging and the category folder matters only for the copy.
StartWriting ==
  /\ phase = "fixed"
  /\ LET direct == ~STAGED \/ folder = "explicit"
         blocked == direct /\ folder \in CatNames /\ catDisk = "unwritable"
     IN IF blocked /\ DESIGN = "stuckOnMissingFolder"
        THEN /\ phase' = "stuck"
             /\ UNCHANGED <<catDisk, folder, fellBack, bytesIn, fileAt>>
        ELSE LET f == IF blocked THEN "root" ELSE folder
                 \* The rejected "fix on finish" design writes a sorted download into the download folder first.
                 at == CASE ~direct -> "staging"
                         [] DESIGN = "fixOnFinish" /\ f \in CatNames -> "root"
                         [] OTHER -> f
             IN /\ folder' = f
                /\ fellBack' = blocked
                /\ catDisk' = IF direct /\ folder \in CatNames /\ catDisk = "missing" THEN "ok" ELSE catDisk
                /\ bytesIn' = at
                /\ fileAt' = at
                /\ phase' = "writing"
  /\ UNCHANGED <<sortOn, catName, treeOk, promise, sortFlag, shown, sub, oldAt>>

\* The last byte is written. The rejected "fix on finish" design moves the file into its category now.
DownloadFinishes ==
  /\ phase = "writing"
  /\ fileAt' = IF DESIGN = "fixOnFinish" /\ fileAt # "staging" THEN folder ELSE fileAt
  /\ phase' = IF fileAt = "staging" THEN "copying" ELSE "done"
  /\ UNCHANGED <<sortOn, catName, catDisk, treeOk, promise, sortFlag, shown, folder, fellBack, bytesIn, sub, oldAt>>

\* Staging only: the finished file is copied into the picked folder, into its category folder there. When
\* that folder can't be made, the copy goes to the picked folder itself. Without access to the picked folder
\* the copy waits (the Storage banner offers Pick again) and the staged file stays.
CopyToFolder ==
  /\ phase = "copying"
  /\ treeOk
  /\ LET blocked == folder \in CatNames /\ catDisk = "unwritable"
     IN IF blocked /\ DESIGN = "stuckOnMissingFolder"
        THEN /\ phase' = "stuck"
             /\ UNCHANGED <<catDisk, folder, fellBack, fileAt>>
        ELSE IF blocked /\ DESIGN = "freesStagingOnFail"
        THEN \* gives up on the copy and frees the staged file as if it had been copied
             /\ fileAt' = "none"
             /\ phase' = "done"
             /\ UNCHANGED <<catDisk, folder, fellBack>>
        ELSE LET f == IF blocked THEN "root" ELSE folder
             IN /\ folder' = f
                /\ fellBack' = blocked
                /\ catDisk' = IF folder \in CatNames /\ catDisk = "missing" THEN "ok" ELSE catDisk
                /\ fileAt' = f
                /\ phase' = "done"
  /\ UNCHANGED <<sortOn, catName, treeOk, promise, sortFlag, shown, bytesIn, sub, oldAt>>

\* You save a subtitle from Find subtitles. It goes next to the video, wherever the video is. A staged video
\* gets its subtitles only after the copy (the save needs the copied document).
YouSaveSubtitle ==
  /\ sub = "none"
  /\ phase \in {"writing", "done"}
  /\ fileAt \in Visible
  /\ sub' = IF DESIGN = "sortsSubtitles" THEN "Docs" ELSE fileAt
  /\ UNCHANGED <<sortOn, catName, catDisk, treeOk, phase, promise, sortFlag, shown, folder, fellBack, bytesIn, fileAt, oldAt>>

\* Android closes Maglev and it starts again. Disk survives; memory is lost. In the rejected
\* "flag in memory" design, a download still waiting for its type forgets that it was to be sorted.
AndroidRestartsMaglev ==
  /\ sortFlag' = IF DESIGN = "flagInMemory" /\ phase = "waiting" THEN FALSE ELSE sortFlag
  /\ UNCHANGED <<sortOn, catName, catDisk, treeOk, phase, promise, shown, folder, fellBack, bytesIn, fileAt, sub, oldAt>>

\* The steps the download itself can take, or that you take on it. Settings changes don't count as a way out.
DownloadMoves ==
  \/ TypeBecomesKnown \/ StartWriting \/ DownloadFinishes \/ CopyToFolder \/ YouPickFolderAgain

Next ==
  \/ YouTurnSortingOnOrOff
  \/ YouRenameCategory
  \/ FolderChangesOutsideMaglev
  \/ AndroidRevokesFolder
  \/ YouPickFolderAgain
  \/ \E picked, known \in BOOLEAN : YouStart(picked, known)
  \/ TypeBecomesKnown
  \/ StartWriting
  \/ DownloadFinishes
  \/ CopyToFolder
  \/ YouSaveSubtitle
  \/ AndroidRestartsMaglev

Spec == Init /\ [][Next]_vars

\* -------------------------------------------------------------------------------------------
\* Rules.

\* A folder you picked under Save to is where the file goes, whatever sorting says.
ExplicitWins == promise = "explicit" => folder = "explicit" /\ fileAt \in {"none", "explicit"}

\* A subtitle you save sits next to its video.
SubtitleNextToVideo == sub # "none" => sub = fileAt

\* Files you already have are never moved, whatever you do with the setting.
ExistingNeverMoved == oldAt = "root"

\* Once a byte is written in a folder you can see, the file stays in that folder. (The copy from private
\* staging into the picked folder is not a move of a file you could see.)
NeverMovedAfterWrite == bytesIn \in Visible => fileAt = bytesIn

\* A written file is never lost, and a finished one is always somewhere you can see.
NothingLost == bytesIn # "none" => fileAt # "none"
FinishedIsVisible == phase = "done" => fileAt \in Visible

\* The folder follows what was decided when you pressed Start, not a later change of the switch: a sorted
\* download lands in a category folder (or, when that folder can't be used, in the download folder with a
\* note on its row), and an unsorted one in the download folder.
PromiseKept ==
  /\ promise = "sort" => (folder \in {"unset"} \cup CatNames \/ (folder = "root" /\ fellBack))
  /\ promise = "plain" => folder = "root"

\* When the Add screen named a folder, that is the folder, unless it couldn't be used (and the row says so).
ShownIsUsed == shown \in Visible => (folder = shown \/ (folder = "root" /\ fellBack))

\* Every state of the download, other than not added and done, has a step out of it.
EveryStateHasExit == phase \notin {"none", "done"} => ENABLED DownloadMoves
=============================================================================
