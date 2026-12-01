------------------------------ MODULE FolderHealth ------------------------------
(* Sort by type: one type folder's health, as Maglev finds it, and what you see.

   Outside Maglev, a type folder can be deleted, a file can take its name, its write access can go, and the
   storage can fill up. Maglev looks at the folder only when a download writes its first byte, and when you open
   Settings > Storage. A missing folder is simply made again and never mentioned. A folder Maglev can't write
   sends the download to the download folder, with a note on its row, and Storage shows a banner with Rename
   until it works again. A full disk is "Storage full" as today, never the fallback: the download folder is on
   the same storage.

   Statechart "Type folder health". *)

CONSTANTS DESIGN

VARIABLES
  folder,     \* the type folder: "ok", "missing" or "unwritable"
  full,       \* the storage is full
  screen,     \* "storage" (Settings > Storage is open) or "other"
  probed,     \* what Storage found when it last looked: "ok", "missing", "unwritable" or "none"
  banner,     \* Storage shows "Videos folder can't be used"
  dl,         \* the next download's first byte: "waiting", "inType", "inRoot" (fallback), "storageFull" (paused,
              \* Storage full, Retry), or "error" (a rejected design only)
  seenFull,   \* ghost: the storage was full when the download last tried to write
  seenFolder  \* ghost: the type folder's state when the download last tried to write

vars == <<folder, full, screen, probed, banner, dl, seenFull, seenFolder>>

TypeOK ==
  /\ folder \in {"ok", "missing", "unwritable"} /\ full \in BOOLEAN
  /\ screen \in {"storage", "other"} /\ probed \in {"ok", "missing", "unwritable", "none"}
  /\ banner \in BOOLEAN /\ dl \in {"waiting", "inType", "inRoot", "storageFull", "error"}
  /\ seenFull \in BOOLEAN /\ seenFolder \in {"ok", "missing", "unwritable", "none"}

Init == folder = "ok" /\ full = FALSE /\ screen = "other" /\ probed = "none" /\ banner = FALSE
        /\ dl = "waiting" /\ seenFull = FALSE /\ seenFolder = "none"

FolderChangesOutsideMaglev ==
  /\ \E s \in {"ok", "missing", "unwritable"} \ {folder} : folder' = s
  /\ UNCHANGED <<full, screen, probed, banner, dl, seenFull, seenFolder>>

StorageFillsOrFrees == full' = ~full /\ UNCHANGED <<folder, screen, probed, banner, dl, seenFull, seenFolder>>

\* You open Settings > Storage: Maglev looks at each type folder that exists (a missing one is fine).
YouOpenStorage ==
  /\ screen = "other"
  /\ screen' = "storage" /\ probed' = folder
  /\ banner' = (folder = "unwritable" \/ (DESIGN = "bannerOnMissing" /\ folder = "missing"))
  /\ UNCHANGED <<folder, full, dl, seenFull, seenFolder>>

YouLeaveStorage == screen = "storage" /\ screen' = "other" /\ banner' = FALSE
                   /\ UNCHANGED <<folder, full, probed, dl, seenFull, seenFolder>>

\* The banner's Rename: the type gets a new, free name, so the folder Maglev uses is a new one (not there yet).
YouRenameFromBanner ==
  /\ banner
  /\ folder' = "missing" /\ probed' = "missing" /\ banner' = FALSE
  /\ UNCHANGED <<full, screen, dl, seenFull, seenFolder>>

\* The download's first byte. Order: a full disk is Storage full; a missing folder is made; an unwritable one
\* sends the file to the download folder. Rejected designs fail instead, or treat a full disk as unwritable.
FirstByte ==
  /\ dl \in {"waiting", "storageFull"}
  /\ seenFull' = full /\ seenFolder' = folder
  /\ CASE full /\ DESIGN = "fallbackOnFull" -> dl' = "inRoot" /\ UNCHANGED folder
       [] full -> dl' = "storageFull" /\ UNCHANGED folder
       [] folder = "missing" /\ DESIGN = "noRecreate" -> dl' = "inRoot" /\ UNCHANGED folder
       [] folder = "missing" -> dl' = "inType" /\ folder' = "ok"
       [] folder = "unwritable" /\ DESIGN = "errorOnUnwritable" -> dl' = "error" /\ UNCHANGED folder
       [] folder = "unwritable" -> dl' = "inRoot" /\ UNCHANGED folder
       [] OTHER -> dl' = "inType" /\ UNCHANGED folder
  /\ UNCHANGED <<full, screen, probed, banner>>

\* Another download comes along: the next first byte is checked afresh.
NextDownload == dl \in {"inType", "inRoot"} /\ dl' = "waiting" /\ seenFull' = FALSE /\ seenFolder' = "none"
                /\ UNCHANGED <<folder, full, screen, probed, banner>>

Moves == FirstByte \/ StorageFillsOrFrees

Next ==
  \/ FolderChangesOutsideMaglev \/ StorageFillsOrFrees \/ YouOpenStorage \/ YouLeaveStorage
  \/ YouRenameFromBanner \/ FirstByte \/ NextDownload

Spec == Init /\ [][Next]_vars

\* Rules.

\* Storage shows the banner only for a folder it found unwritable; a deleted folder is never an error.
BannerOnlyWhenUnwritable == banner => probed = "unwritable"

\* A deleted type folder is made again; the download goes into it, not into the fallback.
MissingIsRecreated == (dl = "inRoot" /\ ~seenFull) => seenFolder = "unwritable"

\* A full disk is Storage full, never the fallback (the fallback is on the same storage).
FullIsStorageFull == (dl = "inRoot") => ~seenFull

\* Sorting never puts a download into an error.
NeverErrorForSorting == dl # "error"

\* A download waiting on its first byte, or paused for Storage full, always has a way on (Retry once space is freed).
EveryStateHasExit == dl \in {"waiting", "storageFull", "error"} => ENABLED FirstByte
=============================================================================
