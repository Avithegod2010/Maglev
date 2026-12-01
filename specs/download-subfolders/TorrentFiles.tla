------------------------------ MODULE TorrentFiles ------------------------------
(* Sort by type for a torrent: which file decides, and the torrent stays whole.

   With sorting on, a torrent goes to the type folder of its largest chosen file, and keeps its own folder:
   Maglev/Videos/Show.S01/... Add torrent knows the files once the magnet's file list is in, and then shows the
   folder and updates it as you tick and untick files; the type it shows is passed with the add. A magnet added
   before its file list arrives (the share card, a watch, or Add before the list) shows "Sorted by type when the
   file list arrives", and Rust decides when the list arrives (engine.rs add_resolved), before any file exists.
   Its pending add, with "sort this one", is on disk. After the add you can still change which files download:
   the folder stays.

   Three files are enough: an episode (video, largest), a book (document), and a subtitle that belongs to the
   video. The list order puts the book first, so "the first file decides" would give a different answer.

   Statechart "Torrent: file list arrives". *)

EXTENDS Naturals

CONSTANTS DESIGN

Files == {"book", "ep", "srt"}
Size == [f \in Files |-> CASE f = "ep" -> 3 [] f = "book" -> 2 [] OTHER -> 1]
Kind == [f \in Files |-> IF f = "book" THEN "doc" ELSE "video"]   \* subtitles go with videos
First == "book"                                                     \* first in the torrent's list

Largest(S) == CHOOSE f \in S : \A g \in S : Size[g] <= Size[f]
Decide(S) == IF DESIGN = "firstFileDecides" /\ First \in S THEN Kind[First] ELSE Kind[Largest(S)]

VARIABLES
  screen,     \* Add torrent: "none", "list" (files shown, ticks) or "noList" (still looking for the file list)
  sel,        \* the files ticked on the screen
  shown,      \* what Save to shows: "none", "pending", "video" or "doc" (as Maglev/Videos/<torrent>, ...)
  phase,      \* the torrent: "none", "pending" (waiting for its file list), "fixed", "writing", "done"
  recSort,    \* the pending add's "sort this one"; on disk (memory in a rejected design)
  incl,       \* the files the torrent downloads; on disk
  inclAtFix,  \* ghost: the files chosen when its folder was fixed
  cat,        \* the torrent's type folder: "unset", "video", "doc" or "root" (lost its flag, rejected design)
  loc,        \* where each written file is: "none", "video", "doc" or "root"
  firstLoc,   \* ghost: where each file's first byte went
  sub         \* where a subtitle you saved for the episode went: "none" or a folder

vars == <<screen, sel, shown, phase, recSort, incl, inclAtFix, cat, loc, firstLoc, sub>>
Where == {"none", "video", "doc", "root"}

TypeOK ==
  /\ screen \in {"none", "list", "noList"} /\ sel \subseteq Files
  /\ shown \in {"none", "pending", "video", "doc"}
  /\ phase \in {"none", "pending", "fixed", "writing", "done"}
  /\ recSort \in BOOLEAN /\ incl \subseteq Files /\ inclAtFix \subseteq Files
  /\ cat \in {"unset", "video", "doc", "root"}
  /\ loc \in [Files -> Where] /\ firstLoc \in [Files -> Where] /\ sub \in Where

Init ==
  /\ screen = "none" /\ sel = {} /\ shown = "none" /\ phase = "none" /\ recSort = FALSE
  /\ incl = {} /\ inclAtFix = {} /\ cat = "unset"
  /\ loc = [f \in Files |-> "none"] /\ firstLoc = [f \in Files |-> "none"] /\ sub = "none"

\* Add torrent opens with the file list in: everything ticked. The preview asks Rust for the type.
YouOpenWithList ==
  /\ phase = "none" /\ screen = "none"
  /\ screen' = "list" /\ sel' = Files
  /\ shown' = Decide(Files)
  /\ UNCHANGED <<phase, recSort, incl, inclAtFix, cat, loc, firstLoc, sub>>

\* Add torrent opens while the magnet still looks for its file list.
YouOpenWithoutList ==
  /\ phase = "none" /\ screen = "none"
  /\ screen' = "noList" /\ shown' = "pending"
  /\ UNCHANGED <<sel, phase, recSort, incl, inclAtFix, cat, loc, firstLoc, sub>>

\* You tick or untick a file; at least one stays ticked (Add is off with none). Save to follows, unless a
\* rejected design previews from all files.
YouTick(f) ==
  /\ screen = "list" /\ phase = "none"
  /\ LET s == IF f \in sel THEN sel \ {f} ELSE sel \cup {f}
     IN /\ s # {}
        /\ sel' = s
        /\ shown' = IF DESIGN = "previewIgnoresSelection" THEN Decide(Files) ELSE Decide(s)
  /\ UNCHANGED <<screen, phase, recSort, incl, inclAtFix, cat, loc, firstLoc, sub>>

\* Add. With the list: the shown type goes with the add and Rust fixes the folder now. Without: pending.
YouAdd ==
  /\ phase = "none" /\ screen # "none"
  /\ recSort' = TRUE
  /\ IF screen = "list"
     THEN /\ incl' = sel /\ inclAtFix' = sel
          /\ cat' = IF DESIGN = "previewIgnoresSelection" THEN Decide(sel) ELSE shown
          /\ phase' = "fixed"
     ELSE /\ incl' = Files /\ phase' = "pending" /\ UNCHANGED <<inclAtFix, cat>>
  /\ screen' = "none"
  /\ UNCHANGED <<sel, shown, loc, firstLoc, sub>>

\* The file list arrives (Rust, add_resolved): the largest chosen file decides, before any file is created.
FileListArrives ==
  /\ phase = "pending"
  /\ cat' = IF recSort THEN Decide(incl) ELSE "root"
  /\ inclAtFix' = incl
  /\ phase' = "fixed"
  /\ UNCHANGED <<screen, sel, shown, recSort, incl, loc, firstLoc, sub>>

\* The files are created and written. The shipped design keeps the torrent whole in its folder; a rejected one
\* sorts each file by its own type.
StartWriting ==
  /\ phase = "fixed"
  /\ LET place(f) == IF f \notin incl THEN "none" ELSE IF DESIGN = "perFileSort" THEN Kind[f] ELSE cat
     IN /\ loc' = [f \in Files |-> place(f)]
        /\ firstLoc' = [f \in Files |-> place(f)]
  /\ phase' = "writing"
  /\ UNCHANGED <<screen, sel, shown, recSort, incl, inclAtFix, cat, sub>>

\* After the add you tick or untick files on the torrent's page. A newly chosen file is written in the torrent's
\* folder. A rejected design decides the type again and moves what is already written.
YouChangeFiles(f) ==
  /\ phase \in {"fixed", "writing", "done"}
  /\ LET s == IF f \in incl THEN incl \ {f} ELSE incl \cup {f}
         \* The rejected design decides again once files are being written.
         newCat == IF DESIGN = "resortOnChange" /\ phase # "fixed" THEN Decide(s) ELSE cat
     IN /\ s # {}
        /\ incl' = s
        /\ cat' = newCat
        /\ inclAtFix' = IF DESIGN = "resortOnChange" /\ phase # "fixed" THEN s ELSE inclAtFix
        /\ IF phase = "fixed"
           THEN UNCHANGED <<loc, firstLoc>>
           ELSE /\ loc' = [g \in Files |-> IF g \in s THEN (IF loc[g] = "none" \/ DESIGN = "resortOnChange" THEN newCat ELSE loc[g]) ELSE loc[g]]
                /\ firstLoc' = [g \in Files |-> IF firstLoc[g] = "none" /\ g \in s THEN newCat ELSE firstLoc[g]]
  /\ UNCHANGED <<screen, sel, shown, phase, recSort, sub>>

TorrentFinishes == phase = "writing" /\ phase' = "done" /\ UNCHANGED <<screen, sel, shown, recSort, incl, inclAtFix, cat, loc, firstLoc, sub>>

\* Find subtitles saves next to the episode.
YouSaveSubtitle ==
  /\ sub = "none" /\ loc["ep"] # "none" /\ phase \in {"writing", "done"}
  /\ sub' = loc["ep"]
  /\ UNCHANGED <<screen, sel, shown, phase, recSort, incl, inclAtFix, cat, loc, firstLoc>>

\* Android closes Maglev at any step. The screen is gone; the pending add is on disk.
AndroidRestartsMaglev ==
  /\ screen' = "none"
  /\ recSort' = IF DESIGN = "pendingInMemory" /\ phase = "pending" THEN FALSE ELSE recSort
  /\ UNCHANGED <<sel, shown, phase, incl, inclAtFix, cat, loc, firstLoc, sub>>

Moves == FileListArrives \/ StartWriting \/ TorrentFinishes

Next ==
  \/ YouOpenWithList \/ YouOpenWithoutList \/ (\E f \in Files : YouTick(f)) \/ YouAdd
  \/ FileListArrives \/ StartWriting \/ (\E f \in Files : YouChangeFiles(f)) \/ TorrentFinishes
  \/ YouSaveSubtitle \/ AndroidRestartsMaglev

Spec == Init /\ [][Next]_vars

\* Rules.

\* Every file of the torrent is in one folder: the torrent's own folder inside its type folder. Its subtitles too.
TorrentStaysWhole == \A f, g \in Files : (loc[f] # "none" /\ loc[g] # "none") => loc[f] = loc[g]

\* The type folder is the type of the largest file chosen when the folder was fixed.
LargestDecides == cat \in {"video", "doc"} => cat = Kind[Largest(inclAtFix)]

\* What Add torrent showed is the folder used.
ShownIsUsed == (shown \in {"video", "doc"} /\ cat # "unset") => cat = shown

\* A torrent added to be sorted is sorted, also after Android closed Maglev while it waited for its file list.
SortedWhenAsked == cat # "root"

\* A written file is never moved by sorting.
NeverMovedAfterWrite == \A f \in Files : firstLoc[f] # "none" => loc[f] \in {firstLoc[f], "none"}

\* A subtitle you save sits next to the episode.
SubtitleNextToVideo == sub # "none" => sub = loc["ep"]

\* A pending or fixed torrent always has a step on.
EveryStateHasExit == phase \in {"pending", "fixed", "writing"} => ENABLED Moves
=============================================================================
